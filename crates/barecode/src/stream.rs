use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{collections::BTreeMap, io::BufRead};

// The HTTP reader is bounded by the provider before it reaches this scanner.
struct Frames<R> {
    reader: R,
    line: String,
    done: bool,
}
impl<R: BufRead> Frames<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            line: String::new(),
            done: false,
        }
    }
    fn next(&mut self) -> Result<Option<Value>> {
        if self.done {
            return Ok(None);
        }
        let mut data = String::new();
        loop {
            self.line.clear();
            let n = self.reader.read_line(&mut self.line)?;
            if let Some(field) = self.line.strip_prefix("data:") {
                if !data.is_empty() {
                    data.push('\n');
                }
                let field = field.strip_prefix(' ').unwrap_or(field);
                data.push_str(field.trim_end_matches(['\r', '\n']));
            }
            if n == 0 || self.line.trim().is_empty() {
                if n == 0 || data == "[DONE]" {
                    self.done = true;
                }
                if data == "[DONE]" || (n == 0 && data.is_empty()) {
                    return Ok(None);
                }
                if !data.is_empty() {
                    return Ok(Some(
                        serde_json::from_str(&data).context("invalid provider stream event")?,
                    ));
                }
            }
        }
    }
}

pub fn responses(
    reader: impl BufRead,
    visit: &mut impl FnMut(&Value, Option<&str>),
) -> Result<Value> {
    let mut frames = Frames::new(reader);
    while let Some(event) = frames.next()? {
        let kind = event["type"].as_str();
        let delta = (kind == Some("response.output_text.delta"))
            .then(|| event["delta"].as_str())
            .flatten();
        visit(&event, delta);
        match kind {
            Some("response.completed") => return Ok(event["response"].clone()),
            Some("response.incomplete" | "response.failed" | "error") => {
                bail!("OpenAI did not complete the response")
            }
            _ => {}
        }
    }
    bail!("OpenAI stream ended before completion")
}

#[derive(Default)]
struct Call {
    id: String,
    name: String,
    arguments: String,
}

pub fn chat(reader: impl BufRead, visit: &mut impl FnMut(&Value, Option<&str>)) -> Result<Value> {
    let mut frames = Frames::new(reader);
    let (mut content, mut usage, mut finish) = (String::new(), Value::Null, None);
    let mut calls = BTreeMap::<u64, Call>::new();
    let mut metadata = serde_json::Map::new();
    while let Some(event) = frames.next()? {
        if !event["error"].is_null() || event["type"] == "error" {
            visit(&event, None);
            bail!("gateway returned a stream error");
        }
        for key in [
            "id",
            "created",
            "model",
            "system_fingerprint",
            "service_tier",
        ] {
            if let Some(value) = event.get(key) {
                metadata.insert(key.into(), value.clone());
            }
        }
        if !event["usage"].is_null() {
            usage = event["usage"].clone();
        }
        let choice = event["choices"]
            .as_array()
            .and_then(|a| a.iter().find(|c| c["index"].as_u64().unwrap_or(0) == 0));
        let delta = choice
            .and_then(|c| c.pointer("/delta/content"))
            .and_then(Value::as_str);
        visit(&event, delta);
        if let Some(text) = delta {
            content.push_str(text);
        }
        if let Some(c) = choice {
            if let Some(reason) = c["finish_reason"].as_str() {
                finish = Some(reason.to_string());
            }
            for piece in c
                .pointer("/delta/tool_calls")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                let index = piece["index"]
                    .as_u64()
                    .context("tool call delta is missing its index")?;
                ensure!(index < 8, "too many streamed tool calls");
                let call = calls.entry(index).or_default();
                if let Some(id) = piece["id"].as_str() {
                    call.id.push_str(id);
                }
                if let Some(name) = piece.pointer("/function/name").and_then(Value::as_str) {
                    call.name.push_str(name);
                }
                if let Some(args) = piece.pointer("/function/arguments").and_then(Value::as_str) {
                    call.arguments.push_str(args);
                }
            }
        }
    }
    let finish = finish.context("gateway stream ended before a complete reply")?;
    let mut msg =
        json!({"role":"assistant","content": if content.is_empty() {None} else {Some(content)}});
    if finish == "tool_calls" {
        ensure!(
            !calls.is_empty(),
            "gateway did not return a complete tool call"
        );
        let mut complete = Vec::new();
        for call in calls.into_values() {
            ensure!(
                !call.id.is_empty()
                    && !call.name.is_empty()
                    && serde_json::from_str::<Value>(&call.arguments).is_ok(),
                "gateway did not return valid tool arguments"
            );
            complete.push(json!({"id":call.id,"type":"function","function":{"name":call.name,"arguments":call.arguments}}));
        }
        msg["tool_calls"] = json!(complete);
    } else {
        ensure!(
            calls.is_empty(),
            "gateway stream stopped with an unfinished tool call"
        );
    }
    metadata.insert(
        "choices".into(),
        json!([{"index":0,"finish_reason":finish,"message":msg}]),
    );
    if !usage.is_null() {
        metadata.insert("usage".into(), usage);
    }
    Ok(Value::Object(metadata))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    #[test]
    fn responses_emits_only_visible_deltas_before_final() -> Result<()> {
        let mut deltas = String::new();
        let feed = b"data: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"hidden\"}\r\n\r\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"hello\"}\r\n\r\ndata: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\"}}\r\n\r\n";
        let end = responses(Cursor::new(feed), &mut |_, delta| {
            if let Some(text) = delta {
                deltas.push_str(text);
            }
        })?;
        assert_eq!(deltas, "hello");
        assert_eq!(end["status"], "completed");
        Ok(())
    }
    #[test]
    fn gateway_assembles_tool_arguments_and_refuses_unfinished_streams() -> Result<()> {
        let chunks = [
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"x","function":{"name":"bash","arguments":"{\"command\":"}}]}}]}),
            json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\":\"}"}}]},"finish_reason":"tool_calls"}]}),
            json!({"choices":[],"usage":{"prompt_tokens":12}}),
        ];
        let feed = chunks
            .iter()
            .map(|data| format!("data: {data}\n\n"))
            .collect::<String>();
        assert!(
            chat(
                Cursor::new(format!("data: {}\n\n", chunks[0])),
                &mut |_, _| {}
            )
            .is_err()
        );
        let reply = chat(Cursor::new(feed), &mut |_, _| {})?;
        assert_eq!(
            reply["choices"][0]["message"]["tool_calls"][0]["function"]["arguments"],
            "{\"command\":\":\"}"
        );
        assert_eq!(reply["usage"]["prompt_tokens"], 12);
        Ok(())
    }
}
