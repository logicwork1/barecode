mod context;
mod provider;
mod runtime;
mod sessions;
mod stream;
mod trace;

use anyhow::{Context, Result, bail, ensure};
use clap::Parser;
use context::{ContextFile, Edit, call_id};
use serde::Deserialize;
use serde_json::{Value, json};
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    cwd: PathBuf,
    context_path: PathBuf,
    #[serde(default)]
    trace_dir: Option<PathBuf>,
    task: String,
    #[serde(default)]
    resume: bool,
    #[serde(default)]
    prior_messages: Vec<Value>,
    provider: String,
    model: String,
    #[serde(default)]
    api_base: String,
    #[serde(default)]
    key: String,
    #[serde(default = "default_turns")]
    max_turns: usize,
}
fn default_turns() -> usize {
    24
}

trait Channel {
    fn emit(&mut self, kind: &str, data: Value);
    fn approve(&mut self, command: &str, timeout: u64, cwd: &Path) -> Result<bool>;
    fn token(&mut self, force: bool) -> Result<String>;
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BashCall {
    command: String,
    #[serde(default = "default_timeout")]
    timeout_s: u64,
}
fn default_timeout() -> u64 {
    30
}

fn execute(s: Settings, channel: &mut impl Channel) -> Result<String> {
    ensure!(
        s.cwd.is_dir() && s.context_path.is_absolute(),
        "a workspace and absolute context path are required"
    );
    ensure!(
        !s.task.trim().is_empty() && !s.model.trim().is_empty() && (1..=200).contains(&s.max_turns),
        "invalid task, model or turn limit"
    );
    let mut provider = provider::Provider::new(&s)?;
    let initial = json!({"role":"user", "content":s.task});
    let (mut ctx, recovered) = if s.resume {
        ContextFile::resume(s.context_path.clone(), initial, s.prior_messages)?
    } else {
        (ContextFile::new(s.context_path.clone(), initial)?, false)
    };
    if recovered {
        channel.emit("meter", json!("context restored from saved chat messages"));
    }
    let system = include_str!("prompt.md")
        .replace("{workspace}", &s.cwd.display().to_string())
        .replace("{context}", &s.context_path.display().to_string());
    channel.emit("context", json!(s.context_path));
    let started = Instant::now();
    let (mut total_in, mut total_out, mut total_cached) = (0u64, 0u64, 0u64);
    for turn in 1..=s.max_turns {
        channel.emit("phase", json!({"phase":"requesting", "turn":turn}));
        let response = provider.ask(
            &system,
            ctx.messages(),
            channel,
            s.trace_dir.as_deref(),
            turn,
        );
        if s.trace_dir.is_some() {
            channel.emit("trace", json!(turn));
        }
        let provider::Turn { message, usage } = response?;
        total_in = total_in.saturating_add(usage.input.unwrap_or(0));
        total_out = total_out.saturating_add(usage.output.unwrap_or(0));
        total_cached = total_cached.saturating_add(usage.cached.unwrap_or(0));
        let meter = format!(
            "turn {turn} | last input {} tok | observed in/out/cached {total_in}/{total_out}/{total_cached} tok | {:.1}s",
            usage.input.map_or("?".into(), |n| n.to_string()),
            started.elapsed().as_secs_f64()
        );
        channel.emit("meter", json!(meter));
        let text = message["content"].as_str().unwrap_or_default();
        let Some(calls) = message.get("tool_calls") else {
            ensure!(
                !text.trim().is_empty(),
                "model returned no final text or tool call"
            );
            ctx.append(vec![message.clone()])?;
            return Ok(text.into());
        };
        let calls = calls.as_array().context("invalid tool calls")?;
        ensure!(
            !calls.is_empty() && calls.len() <= 8,
            "invalid number of tool calls"
        );
        let mut round = vec![message.clone()];
        for call in calls {
            round.push(json!({"role":"tool","tool_call_id":call_id(call).context("invalid tool call")?, "content":""}));
        }
        ensure!(context::valid(&round), "invalid model tool round");
        if !text.trim().is_empty() {
            channel.emit("message", json!(text));
        }
        for (call, result) in calls.iter().zip(round.iter_mut().skip(1)) {
            let valid = call["function"]["name"] == "bash";
            let command = call["function"]["arguments"]
                .as_str()
                .and_then(|raw| serde_json::from_str::<BashCall>(raw).ok())
                .filter(|x| {
                    valid
                        && !x.command.trim().is_empty()
                        && !x.command.as_bytes().contains(&0)
                        && x.command.len() <= 64 * 1024
                        && (1..=120).contains(&x.timeout_s)
                });
            let mut output = match command {
                Some(c) if channel.approve(&c.command, c.timeout_s, &s.cwd)? => {
                    channel.emit("phase", json!({"phase":"command", "turn":turn}));
                    runtime::bash(&s.cwd, &c.command, c.timeout_s)?
                }
                Some(_) => json!({"status":"denied by operator"}),
                None => json!({"status":"invalid bash call"}),
            };
            channel.emit("tool", output.clone());
            output["meter"] = json!(meter);
            result["content"] = json!(serde_json::to_string(&output)?);
        }
        match ctx.append(round)? {
            Edit::Applied => channel.emit("meter", json!("context edit applied")),
            Edit::Rejected => {
                channel.emit("meter", json!("context edit ignored: invalid transcript"))
            }
            Edit::None => {}
        }
    }
    bail!("model turn budget reached before a final response; prior edits remain")
}

fn write_event(kind: &str, data: Value) {
    let mut stdout = io::stdout().lock();
    let _ = writeln!(stdout, "{}", json!({"type":kind,"data":data}));
    let _ = stdout.flush();
}
fn read_control() -> Result<Value> {
    let mut input = String::new();
    ensure!(
        io::stdin().lock().read_line(&mut input)? != 0,
        "desktop control channel closed"
    );
    serde_json::from_str(&input).context("invalid desktop control message")
}
struct Desktop {
    sequence: u64,
}
impl Channel for Desktop {
    fn emit(&mut self, kind: &str, data: Value) {
        write_event(kind, data);
    }
    fn approve(&mut self, command: &str, timeout: u64, _cwd: &Path) -> Result<bool> {
        self.sequence += 1;
        self.emit(
            "approval",
            json!({"id":self.sequence,"command":command,"timeout":timeout}),
        );
        let reply = read_control()?;
        Ok(reply["id"] == self.sequence && reply["allow"] == true)
    }
    fn token(&mut self, force: bool) -> Result<String> {
        self.emit("token_request", json!({"force":force}));
        let reply = read_control()?;
        if let Some(error) = reply["error"].as_str() {
            bail!("{error}");
        }
        Ok(reply["token"]
            .as_str()
            .context("no ChatGPT token from desktop")?
            .into())
    }
}

fn visible(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_control() && c != '\n' && c != '\t' {
                c.escape_default().to_string()
            } else {
                c.to_string()
            }
        })
        .collect()
}
struct Terminal {
    auto: bool,
}
impl Channel for Terminal {
    fn emit(&mut self, kind: &str, data: Value) {
        if let Some(text) = data.as_str() {
            eprintln!("[barecode/{kind}] {}", visible(text));
        }
    }
    fn approve(&mut self, command: &str, timeout: u64, cwd: &Path) -> Result<bool> {
        eprintln!(
            "[barecode/bash] {timeout}s in {}:\n{}",
            cwd.display(),
            visible(command)
        );
        if self.auto {
            return Ok(true);
        }
        eprint!("Run on this host? [y/N] ");
        io::stderr().flush()?;
        let mut input = String::new();
        io::stdin().read_line(&mut input)?;
        Ok(matches!(
            input.trim().to_ascii_lowercase().as_str(),
            "y" | "yes"
        ))
    }
    fn token(&mut self, _: bool) -> Result<String> {
        bail!("use the desktop for ChatGPT sign-in or CLI with an API key")
    }
}

#[derive(Parser)]
#[command(version, about)]
struct Cli {
    task: String,
    #[arg(long)]
    cwd: Option<PathBuf>,
    #[arg(
        long,
        conflicts_with = "context_path",
        help = "Continue an existing CLI session"
    )]
    session: Option<uuid::Uuid>,
    #[arg(long)]
    model: String,
    #[arg(long, default_value="openai", value_parser=["openai", "compatible"])]
    provider: String,
    #[arg(long, default_value = "https://api.openai.com/v1")]
    api_base: String,
    #[arg(long, default_value_t = 24)]
    max_turns: usize,
    #[arg(long)]
    context_path: Option<PathBuf>,
    #[arg(
        long,
        help = "Run host commands without confirmation; this is not a sandbox"
    )]
    allow_host_shell: bool,
}
fn cli() -> Result<()> {
    use std::io::IsTerminal;
    let args = Cli::parse();
    ensure!(
        args.allow_host_shell || io::stdin().is_terminal(),
        "command confirmation requires a terminal; see --allow-host-shell"
    );
    let session = if let Some(id) = args.session {
        Some(sessions::Session::open(id)?)
    } else if args.context_path.is_none() {
        let cwd = args
            .cwd
            .as_deref()
            .unwrap_or_else(|| Path::new("."))
            .canonicalize()
            .context("could not open workspace")?;
        let name: String = args
            .task
            .lines()
            .next()
            .unwrap_or("")
            .trim()
            .chars()
            .filter(|c| !c.is_control())
            .take(100)
            .collect();
        Some(sessions::Session::create(
            cwd,
            if name.is_empty() {
                "New conversation".into()
            } else {
                name
            },
            None,
        )?)
    } else {
        None
    };
    let cwd = if let Some(session) = &session {
        if let Some(dir) = &args.cwd {
            ensure!(
                dir.canonicalize()? == session.meta.workspace,
                "selected directory does not match the saved session workspace"
            );
        }
        eprintln!("[barecode/session] {}", session.meta.id);
        session.meta.workspace.clone()
    } else {
        args.cwd
            .as_deref()
            .unwrap_or_else(|| Path::new("."))
            .canonicalize()
            .context("could not open workspace")?
    };
    let path = if let Some(session) = &session {
        session.context_path()
    } else {
        args.context_path.expect("single-use context path")
    };
    let resume = session.is_some()
        && match fs::symlink_metadata(&path) {
            Ok(_) => true,
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return Err(e.into()),
        };
    let s = Settings {
        cwd,
        context_path: std::path::absolute(path)?,
        trace_dir: None,
        task: args.task,
        resume,
        prior_messages: Vec::new(),
        provider: args.provider,
        model: args.model,
        api_base: args.api_base,
        key: String::new(),
        max_turns: args.max_turns,
    };
    let finished = execute(
        s,
        &mut Terminal {
            auto: args.allow_host_shell,
        },
    )?;
    println!("{}", visible(&finished));
    Ok(())
}

fn main() {
    #[cfg(all(target_os = "macos", feature = "bench-sandbox"))]
    if std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--bench-sandbox-supported")
    {
        println!("bench-sandbox");
        return;
    }
    let desktop = std::env::args_os()
        .nth(1)
        .is_some_and(|s| s == "--desktop-worker");
    let mut signals = signal_hook::iterator::Signals::new([
        signal_hook::consts::SIGINT,
        signal_hook::consts::SIGTERM,
    ])
    .expect("register interrupt handler");
    std::thread::spawn(move || {
        if signals.forever().next().is_some() {
            runtime::cancel_process_group();
            if desktop {
                write_event(
                    "stopped",
                    json!("Run stopped. Any previous file edits remain."),
                );
            }
            std::process::exit(130);
        }
    });
    let result = if desktop {
        read_control()
            .and_then(|config| Ok(serde_json::from_value::<Settings>(config)?))
            .and_then(|s| execute(s, &mut Desktop { sequence: 0 }))
            .map(|text| write_event("final", json!(text)))
    } else if std::env::args_os().nth(1).is_some_and(|s| s == "sessions") {
        sessions::commands()
    } else {
        cli()
    };
    if let Err(e) = result {
        if desktop {
            write_event("error", json!(e.to_string()));
        } else {
            eprintln!("barecode: {}", visible(&e.to_string()));
        }
        std::process::exit(1);
    }
}
