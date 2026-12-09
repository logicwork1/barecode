use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}

fn accept(listener: &TcpListener) -> Result<TcpStream> {
    let expires = Instant::now() + Duration::from_secs(8);
    loop {
        match listener.accept() {
            Ok((stream, _)) => return Ok(stream),
            Err(error)
                if error.kind() == std::io::ErrorKind::WouldBlock && Instant::now() < expires =>
            {
                thread::sleep(Duration::from_millis(5))
            }
            Err(error) => return Err(error).context("did not receive model request"),
        }
    }
}

fn payload(stream: &mut TcpStream) -> Result<Value> {
    stream.set_read_timeout(Some(Duration::from_secs(4)))?;
    let mut reader = BufReader::new(stream);
    let mut size = None;
    loop {
        let mut header = String::new();
        if reader.read_line(&mut header)? == 0 || header.trim().is_empty() {
            break;
        }
        if let Some(n) = header.to_ascii_lowercase().strip_prefix("content-length:") {
            size = Some(n.trim().parse()?);
        }
    }
    let mut body = vec![0; size.context("missing request body")?];
    reader.read_exact(&mut body)?;
    Ok(serde_json::from_slice(&body)?)
}

fn respond(mut socket: TcpStream, message: Value, finish: &str) -> Result<()> {
    let data = json!({"choices":[{"message":message,"finish_reason":finish}], "usage":{"prompt_tokens":70,"completion_tokens":8,"prompt_tokens_details":{"cached_tokens":6}}}).to_string();
    write!(
        socket,
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        data.len(),
        data
    )?;
    Ok(())
}

#[test]
fn model_edits_context_with_bash_and_reads_it_next_turn() -> Result<()> {
    let repo = tempfile::tempdir()?;
    let context = repo.path().join("episode/context.json");
    let listener = TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let base = format!("http://{}/v1", listener.local_addr()?);
    let path = context.display().to_string();
    let command = format!(
        "printf %s {} > {}; test -z \"${{OPENAI_API_KEY+x}}\" && printf checked",
        quote(r#"{"messages":[{"role":"user","content":"替换后的上文"}]}"#),
        quote(&path)
    );
    let server = thread::spawn(move || -> Result<()> {
        let mut first = accept(&listener)?;
        let before = payload(&mut first)?;
        assert_eq!(before["tools"].as_array().unwrap().len(), 1);
        assert_eq!(before["tools"][0]["function"]["name"], "bash");
        assert!(
            before["messages"][0]["content"]
                .as_str()
                .unwrap()
                .contains(&path)
        );
        assert_eq!(before["messages"][1]["content"], "Original task");
        respond(
            first,
            json!({"role":"assistant","content":null,"tool_calls":[{"id":"edit","type":"function",
            "function":{"name":"bash","arguments":json!({"command":command}).to_string()}}]}),
            "tool_calls",
        )?;
        let mut second = accept(&listener)?;
        let after = payload(&mut second)?;
        assert_eq!(after["messages"][1]["content"], "替换后的上文");
        assert_eq!(after["messages"][2]["tool_calls"][0]["id"], "edit");
        let output: Value =
            serde_json::from_str(after["messages"][3]["content"].as_str().unwrap())?;
        assert_eq!(output["output"], "checked");
        assert_eq!(output["exit_code"], 0);
        respond(second, json!({"role":"assistant","content":"完成"}), "stop")
    });
    let out = Command::new(env!("CARGO_BIN_EXE_barecode"))
        .args([
            "Original task",
            "--provider",
            "compatible",
            "--model",
            "fixture",
            "--api-base",
            &base,
            "--cwd",
            repo.path().to_str().unwrap(),
            "--context-path",
            context.to_str().unwrap(),
            "--allow-host-shell",
        ])
        .env("OPENAI_API_KEY", "fixture-not-for-shell")
        .env_remove("BARECODE_API_KEY")
        .output()?;
    server.join().expect("provider assertions passed")?;
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "完成");
    assert!(String::from_utf8_lossy(&out.stderr).contains("context edit applied"));
    let state: Value = serde_json::from_slice(&std::fs::read(context)?)?;
    assert_eq!(state["messages"][3]["content"], "完成");
    Ok(())
}

#[test]
fn cli_creates_renames_forks_and_deletes_sessions_without_touching_workspace() -> Result<()> {
    let state = tempfile::tempdir()?;
    let workspace = tempfile::tempdir()?;
    std::fs::write(workspace.path().join("keep.txt"), "keep")?;
    let invoke = |args: &[&str]| -> Result<String> {
        let out = Command::new(env!("CARGO_BIN_EXE_barecode"))
            .env("XDG_STATE_HOME", state.path())
            .args(args)
            .output()?;
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        Ok(String::from_utf8(out.stdout)?.trim().into())
    };
    let id = invoke(&[
        "sessions",
        "new",
        "--cwd",
        workspace.path().to_str().unwrap(),
    ])?;
    invoke(&["sessions", "rename", &id, "和本地文件相关"])?;
    let root = state.path().join("barecode/sessions");
    let original = root.join(&id).join("context.json");
    let messages = json!({"messages":[{"role":"user","content":"before fork"}]});
    std::fs::write(&original, messages.to_string())?;
    let fork = invoke(&["sessions", "fork", &id])?;
    assert_ne!(id, fork);
    let copied: Value =
        serde_json::from_slice(&std::fs::read(root.join(&fork).join("context.json"))?)?;
    assert_eq!(messages, copied);
    let listed: Vec<Value> = serde_json::from_str(&invoke(&["sessions", "list", "--json"])?)?;
    assert!(
        listed
            .iter()
            .any(|m| m["id"] == id && m["name"] == "和本地文件相关")
    );
    assert!(
        listed
            .iter()
            .any(|m| m["id"] == fork && m["forked_from"] == id)
    );
    invoke(&["sessions", "delete", &fork, "--yes"])?;
    assert!(!root.join(fork).exists());
    assert!(original.exists());
    assert_eq!(
        std::fs::read_to_string(workspace.path().join("keep.txt"))?,
        "keep"
    );
    Ok(())
}
