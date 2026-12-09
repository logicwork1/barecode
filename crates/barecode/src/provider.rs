use anyhow::{Context, Result, bail, ensure};
use reqwest::{
    StatusCode, Url,
    blocking::{Client, Response},
    redirect::Policy,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read},
    time::Duration,
};

use crate::{Channel, Settings, trace::Attempt};
use std::path::Path;

const RESPONSE_LIMIT: u64 = 4 * 1024 * 1024;
const OPENAI: &str = "https://api.openai.com/v1/responses";

fn tool(native: bool) -> Value {
    let spec = json!({ "name": "bash", "description": "Run Bash from the workspace. Returns output and exit status.",
        "parameters": {"type":"object", "additionalProperties":false, "required":["command"], "properties":{
            "command":{"type":"string"}, "timeout_s":{"type":"integer", "minimum":1,"maximum":120} }} });
    if native {
        let mut result = spec;
        result["type"] = json!("function");
        result["strict"] = json!(false);
        result
    } else {
        json!({"type":"function", "function":spec})
    }
}

#[derive(Default)]
pub struct Usage {
    pub input: Option<u64>,
    pub output: Option<u64>,
    pub cached: Option<u64>,
}
pub struct Turn {
    pub message: Value,
    pub usage: Usage,
}
struct NativeRound {
    message: Value,
    items: Vec<Value>,
}

pub struct Provider {
    client: Client,
    endpoint: Url,
    mode: String,
    model: String,
    key: String,
    session: String,
    rounds: HashMap<String, NativeRound>,
}

fn compatible_url(base: &str) -> Result<Url> {
    let url = Url::parse(base).context("invalid API base")?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    ensure!(
        url.host_str().is_some()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none()
            && (url.scheme() == "https" || (loopback && url.scheme() == "http")),
        "use HTTPS or loopback HTTP for the API base"
    );
    Ok(Url::parse(&format!(
        "{}/chat/completions",
        base.trim_end_matches('/')
    ))?)
}

impl Provider {
    pub fn new(settings: &Settings) -> Result<Self> {
        let mut client = Client::builder()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(120));
        let (endpoint, env, mode) = match settings.provider.as_str() {
            "compatible" => {
                client = client.no_proxy();
                (
                    compatible_url(&settings.api_base)?,
                    "BARECODE_API_KEY",
                    "compatible",
                )
            }
            "openai" => (Url::parse(OPENAI)?, "OPENAI_API_KEY", "openai"),
            "chatgpt" => (Url::parse(OPENAI)?, "", "chatgpt"),
            _ => bail!("unknown provider"),
        };
        let key = if mode == "chatgpt" {
            String::new()
        } else if settings.key.is_empty() {
            std::env::var(env).unwrap_or_default()
        } else {
            settings.key.clone()
        };
        Ok(Self {
            client: client.build()?,
            endpoint,
            mode: mode.into(),
            model: settings.model.clone(),
            key,
            session: uuid::Uuid::new_v4().to_string(),
            rounds: HashMap::new(),
        })
    }

    pub fn ask(
        &mut self,
        system: &str,
        history: &[Value],
        channel: &mut impl Channel,
        trace_dir: Option<&Path>,
        turn: usize,
    ) -> Result<Turn> {
        let native = self.mode != "compatible";
        let plan = self.mode == "chatgpt";
        let data = if native {
            let input = self.native_input(history);
            let mut data = json!({"model":self.model,"instructions":system,"input":input,"tools":[tool(true)],
                "tool_choice":"auto","parallel_tool_calls":false,"store":false,
                "include":["reasoning.encrypted_content"],"stream":true,"prompt_cache_key":self.session});
            if plan {
                data["reasoning"] = json!({"effort":"medium"});
            }
            data
        } else {
            let messages = std::iter::once(json!({"role":"system","content":system}))
                .chain(history.iter().cloned())
                .collect::<Vec<_>>();
            json!({"model":self.model,"messages":messages,"tools":[tool(false)],"tool_choice":"auto"})
        };
        for attempt in 0..if plan { 2 } else { 1 } {
            let key = if plan {
                channel.token(attempt > 0)?
            } else {
                self.key.clone()
            };
            ensure!(
                self.mode == "compatible" || !key.is_empty(),
                "connect ChatGPT or provide an OpenAI API key"
            );
            let mut request = self.client.post(self.endpoint.clone()).json(&data);
            if !key.is_empty() {
                request = request.bearer_auth(key);
            }
            if native {
                request = request
                    .header("Accept", "text/event-stream")
                    .header("session_id", &self.session);
            }
            let trace = Attempt::start(trace_dir, turn, attempt + 1, self.endpoint.as_str(), &data);
            let response = match request.send() {
                Ok(response) => response,
                Err(e) => {
                    let message = if e.is_timeout() {
                        "model request timed out"
                    } else {
                        "could not reach the model provider"
                    };
                    if let Some(trace) = trace {
                        trace.finish(None, None, vec![], Some(message));
                    }
                    bail!("{message}");
                }
            };
            let status = response.status();
            if !status.is_success() {
                // Provider error bodies can echo a credential. Keep status and a safe description only.
                let detail = if status == StatusCode::UNAUTHORIZED {
                    "Provider refused authorization"
                } else {
                    "Provider returned an HTTP error"
                };
                if let Some(trace) = trace {
                    trace.finish(Some(status.as_u16()), None, vec![], Some(detail));
                }
                if plan && attempt == 0 && status == StatusCode::UNAUTHORIZED {
                    continue;
                }
                if native
                    && status == StatusCode::FORBIDDEN
                    && json_response(response)
                        .ok()
                        .as_ref()
                        .and_then(|v| v.pointer("/error/code"))
                        .and_then(Value::as_str)
                        == Some("unsupported_country_region_territory")
                {
                    bail!(
                        "OpenAI does not support this network region. Check system network settings."
                    );
                }
                bail!(
                    "model provider returned HTTP {}. Check the connection, model access, or usage limits.",
                    status.as_u16()
                );
            }
            let mut events = Vec::new();
            let capture_events = trace.is_some();
            let decoded = if native {
                completed_response(response, capture_events, &mut events)
            } else {
                json_response(response)
            };
            if let Some(trace) = trace {
                trace.finish(
                    Some(status.as_u16()),
                    decoded.as_ref().ok(),
                    events,
                    decoded
                        .is_err()
                        .then_some("Could not read a complete provider response"),
                );
            }
            return if native {
                self.parse_native(decoded?)
            } else {
                parse_chat(decoded?)
            };
        }
        bail!("ChatGPT authorization was refused")
    }

    fn native_input(&mut self, history: &[Value]) -> Vec<Value> {
        let mut items = Vec::new();
        let mut retained = HashMap::new();
        for m in history {
            if m["role"] == "tool" {
                items.push(json!({"type":"function_call_output","call_id":m["tool_call_id"],"output":m["content"]}));
            } else if let Some(calls) = m["tool_calls"].as_array() {
                let id = calls
                    .first()
                    .and_then(|c| c["id"].as_str())
                    .unwrap_or_default();
                if let Some(round) = self.rounds.remove(id).filter(|round| &round.message == m) {
                    items.extend(round.items.iter().cloned());
                    retained.insert(id.into(), round);
                } else {
                    if let Some(text) = m["content"].as_str() {
                        items.push(json!({"role":"assistant","content":text}));
                    }
                    for call in calls {
                        items.push(json!({"type":"function_call","call_id":call["id"],"name":call["function"]["name"],"arguments":call["function"]["arguments"]}));
                    }
                }
            } else {
                items.push(m.clone());
            }
        }
        self.rounds = retained;
        items
    }

    fn parse_native(&mut self, reply: Value) -> Result<Turn> {
        ensure!(
            reply["status"] == "completed",
            "OpenAI did not complete the response"
        );
        let mut native_items = Vec::new();
        let mut calls = Vec::new();
        let mut text = Vec::new();
        for item in reply["output"]
            .as_array()
            .context("invalid OpenAI output")?
        {
            let keys: &[&str] = match item["type"].as_str() {
                Some("reasoning") if item["encrypted_content"].is_string() => {
                    &["type", "summary", "encrypted_content"]
                }
                Some("message") if item["role"] == "assistant" => {
                    for block in item["content"].as_array().into_iter().flatten() {
                        if let Some(s) = match block["type"].as_str() {
                            Some("output_text") => block["text"].as_str(),
                            Some("refusal") => block["refusal"].as_str(),
                            _ => None,
                        } {
                            text.push(s);
                        }
                    }
                    &["type", "role", "content", "phase"]
                }
                Some("function_call") => {
                    let (id, name, args) = (
                        item["call_id"].as_str().context("missing tool call ID")?,
                        item["name"].as_str().context("missing tool name")?,
                        item["arguments"]
                            .as_str()
                            .context("missing tool arguments")?,
                    );
                    calls.push(json!({"type":"function","id":id,"function":{"name":name,"arguments":args}}));
                    &["type", "call_id", "name", "arguments"]
                }
                _ => continue,
            };
            native_items.push(Value::Object(
                item.as_object()
                    .unwrap()
                    .iter()
                    .filter(|(k, _)| keys.contains(&k.as_str()))
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect(),
            ));
        }
        let mut message =
            json!({"role":"assistant","content": (!text.is_empty()).then(|| text.join("\n")) });
        if let Some(id) = calls
            .first()
            .and_then(|c| c["id"].as_str())
            .map(str::to_owned)
        {
            message["tool_calls"] = json!(calls);
            self.rounds.insert(
                id,
                NativeRound {
                    message: message.clone(),
                    items: native_items,
                },
            );
        }
        Ok(Turn {
            message,
            usage: Usage {
                input: reply.pointer("/usage/input_tokens").and_then(Value::as_u64),
                output: reply
                    .pointer("/usage/output_tokens")
                    .and_then(Value::as_u64),
                cached: reply
                    .pointer("/usage/input_tokens_details/cached_tokens")
                    .and_then(Value::as_u64),
            },
        })
    }
}

fn json_response(response: Response) -> Result<Value> {
    let mut data = Vec::new();
    response.take(RESPONSE_LIMIT + 1).read_to_end(&mut data)?;
    ensure!(
        data.len() as u64 <= RESPONSE_LIMIT,
        "model response exceeded limit"
    );
    serde_json::from_slice(&data).context("invalid JSON response from provider")
}

fn completed_response(response: Response, capture: bool, events: &mut Vec<Value>) -> Result<Value> {
    // Responses sign-in streams even when there are no tool calls. Do not execute partial items.
    if response
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .is_some_and(|h| h.contains("application/json"))
    {
        return json_response(response);
    }
    let mut input = BufReader::new(response.take(RESPONSE_LIMIT + 1));
    let mut total = 0;
    let mut event = String::new();
    loop {
        let mut line = String::new();
        let n = input.read_line(&mut line)?;
        total += n as u64;
        ensure!(
            total <= RESPONSE_LIMIT,
            "model response stream exceeded limit"
        );
        if line.trim_start().starts_with('{') && total == n as u64 {
            input.read_to_string(&mut line)?;
            ensure!(
                line.len() as u64 <= RESPONSE_LIMIT,
                "model response exceeded limit"
            );
            return Ok(serde_json::from_str(&line)?);
        }
        if let Some(data) = line.strip_prefix("data:") {
            if !event.is_empty() {
                event.push('\n');
            }
            event.push_str(data.trim());
        } else if line.trim().is_empty() && !event.is_empty() {
            if event != "[DONE]" {
                let v: Value = serde_json::from_str(&event).context("invalid OpenAI stream")?;
                if capture {
                    if matches!(v["type"].as_str(), Some("response.failed" | "error")) {
                        events.push(json!({"type": v["type"]}));
                    } else {
                        events.push(v.clone());
                    }
                }
                match v["type"].as_str() {
                    Some("response.completed") => return Ok(v["response"].clone()),
                    Some("response.incomplete" | "response.failed" | "error") => {
                        bail!("OpenAI did not complete the response")
                    }
                    _ => {}
                }
            }
            event.clear();
        }
        if n == 0 {
            bail!("OpenAI stream ended before completion");
        }
    }
}

fn parse_chat(reply: Value) -> Result<Turn> {
    let choice = &reply["choices"][0];
    ensure!(
        matches!(
            choice["finish_reason"].as_str(),
            Some("stop" | "tool_calls") | None
        ),
        "model stopped without completing"
    );
    let mut message = choice["message"].clone();
    ensure!(message["role"] == "assistant", "invalid model reply");
    message
        .as_object_mut()
        .unwrap()
        .retain(|k, _| ["role", "content", "tool_calls"].contains(&k.as_str()));
    if message.get("tool_calls").is_some_and(Value::is_null) {
        message.as_object_mut().unwrap().remove("tool_calls");
    }
    Ok(Turn {
        message,
        usage: Usage {
            input: reply
                .pointer("/usage/prompt_tokens")
                .and_then(Value::as_u64),
            output: reply
                .pointer("/usage/completion_tokens")
                .and_then(Value::as_u64),
            cached: reply
                .pointer("/usage/prompt_tokens_details/cached_tokens")
                .and_then(Value::as_u64),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    #[test]
    fn native_history_keeps_reasoning_only_for_an_unchanged_round() -> Result<()> {
        let mut provider = Provider::new(&Settings {
            cwd: PathBuf::new(),
            context_path: PathBuf::new(),
            trace_dir: None,
            task: String::new(),
            resume: false,
            prior_messages: Vec::new(),
            provider: "chatgpt".into(),
            model: "fixture".into(),
            api_base: String::new(),
            key: String::new(),
            max_turns: 1,
        })?;
        let turn = provider.parse_native(json!({"status":"completed","output":[
            {"type":"reasoning","id":"never-replay-id","encrypted_content":"original","summary":[]},
            {"type":"function_call","id":"never-replay-id","call_id":"c1","name":"bash","arguments":"{}"}]}))?;
        let mut history = vec![
            turn.message,
            json!({"role":"tool","tool_call_id":"c1","content":"ok"}),
        ];
        let items = provider.native_input(&history);
        assert_eq!(items[0]["encrypted_content"], "original");
        assert!(items[0].get("id").is_none());
        history[0]["content"] = json!("model-edited");
        let items = provider.native_input(&history);
        assert_eq!(items[0]["content"], "model-edited");
        assert!(items.iter().all(|x| x["type"] != "reasoning"));
        assert_eq!(items[2]["type"], "function_call_output");
        Ok(())
    }
}
