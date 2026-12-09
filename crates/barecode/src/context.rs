use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

const LIMIT: usize = 4 * 1024 * 1024;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Transcript {
    messages: Vec<Value>,
}

pub struct ContextFile {
    path: PathBuf,
    messages: Vec<Value>,
}

pub enum Edit {
    None,
    Applied,
    Rejected,
}

pub fn call_id(call: &Value) -> Option<&str> {
    let id = call.get("id")?.as_str()?;
    if id.is_empty() || id.len() > 200 || call.get("type")?.as_str()? != "function" {
        return None;
    }
    call.pointer("/function/name")?.as_str()?;
    call.pointer("/function/arguments")?.as_str()?;
    Some(id)
}

pub fn valid(messages: &[Value]) -> bool {
    if messages.len() > 1800 {
        return false;
    }
    let mut pending = HashSet::new();
    for msg in messages {
        let Some(obj) = msg.as_object() else {
            return false;
        };
        let keys = |allowed: &[&str]| obj.keys().all(|k| allowed.contains(&k.as_str()));
        let content = msg.get("content");
        match msg.get("role").and_then(Value::as_str) {
            Some("user")
                if pending.is_empty()
                    && keys(&["role", "content"])
                    && content.and_then(Value::as_str).is_some() => {}
            Some("assistant") if pending.is_empty() && keys(&["role", "content", "tool_calls"]) => {
                if let Some(calls) = msg.get("tool_calls") {
                    let Some(calls) = calls.as_array() else {
                        return false;
                    };
                    if calls.is_empty()
                        || calls.len() > 8
                        || content.is_some_and(|x| !x.is_null() && !x.is_string())
                    {
                        return false;
                    }
                    for call in calls {
                        let Some(id) = call_id(call) else {
                            return false;
                        };
                        if !pending.insert(id) {
                            return false;
                        }
                    }
                } else if content.and_then(Value::as_str).is_none() {
                    return false;
                }
            }
            Some("tool")
                if keys(&["role", "tool_call_id", "content"])
                    && content.and_then(Value::as_str).is_some() =>
            {
                if !msg
                    .get("tool_call_id")
                    .and_then(Value::as_str)
                    .is_some_and(|id| pending.remove(id))
                {
                    return false;
                }
            }
            _ => return false,
        }
    }
    pending.is_empty()
}

impl ContextFile {
    pub fn new(path: PathBuf, initial: Value) -> Result<Self> {
        Self::create(path, vec![initial])
    }

    pub fn resume(path: PathBuf, initial: Value, mut fallback: Vec<Value>) -> Result<(Self, bool)> {
        match fs::symlink_metadata(&path) {
            Ok(_) => {
                let mut ctx = Self {
                    path,
                    messages: Vec::new(),
                };
                ctx.messages = ctx
                    .read_edited()
                    .map_err(|e| anyhow::anyhow!("could not resume saved context: {e}"))?;
                ensure!(
                    ctx.messages.len() < 1800 && valid(std::slice::from_ref(&initial)),
                    "cannot append to saved context"
                );
                ctx.messages.push(initial);
                ctx.publish()?;
                Ok((ctx, false))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                ensure!(
                    !fallback.is_empty(),
                    "saved context and recoverable chat history are missing"
                );
                fallback.push(initial);
                Ok((Self::create(path, fallback)?, true))
            }
            Err(e) => Err(e.into()),
        }
    }

    pub fn fork(source: &Path, target: PathBuf) -> Result<()> {
        let input = Self {
            path: source.into(),
            messages: Vec::new(),
        };
        Self::create(target, input.read_edited()?)?;
        Ok(())
    }

    fn create(path: PathBuf, messages: Vec<Value>) -> Result<Self> {
        ensure!(valid(&messages), "invalid initial context");
        ensure!(
            !path.exists(),
            "context file already exists; start with a new path"
        );
        let dir = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(dir)?;
        let ctx = Self { path, messages };
        ctx.publish()?;
        Ok(ctx)
    }

    pub fn messages(&self) -> &[Value] {
        &self.messages
    }

    pub fn append(&mut self, round: Vec<Value>) -> Result<Edit> {
        ensure!(valid(&round), "invalid new model turn");
        let (past, edit) = match self.read_edited() {
            Ok(messages) if messages != self.messages => (Some(messages), Edit::Applied),
            Ok(_) => (None, Edit::None),
            Err(_) => (None, Edit::Rejected),
        };
        if let Some(past) = past {
            self.messages = past;
        }
        ensure!(
            self.messages.len() + round.len() <= 1800,
            "context message limit reached"
        );
        self.messages.extend(round);
        self.publish()?;
        Ok(edit)
    }

    fn read_edited(&self) -> Result<Vec<Value>> {
        let mut f = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&self.path)?;
        let metadata = f.metadata()?;
        ensure!(
            metadata.is_file() && metadata.len() <= LIMIT as u64,
            "invalid context file size or type"
        );
        let mut bytes = Vec::new();
        (&mut f).take((LIMIT + 1) as u64).read_to_end(&mut bytes)?;
        ensure!(bytes.len() <= LIMIT, "context limit reached");
        let edit: Transcript = serde_json::from_slice(&bytes)?;
        ensure!(valid(&edit.messages), "invalid context messages");
        Ok(edit.messages)
    }

    fn publish(&self) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(&serde_json::json!({"messages": self.messages}))?;
        ensure!(
            bytes.len() <= LIMIT,
            "context file limit reached; keep fewer messages"
        );
        let parent = self
            .path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        file.as_file()
            .set_permissions(fs::Permissions::from_mode(0o600))?;
        file.write_all(&bytes)?;
        file.write_all(b"\n")?;
        file.persist(&self.path)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn edits_retain_current_turn_and_reject_broken_or_privileged_roles() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("context.json");
        let mut c = ContextFile::new(path.clone(), json!({"role":"user","content":"initial"}))?;
        let round = || {
            vec![
                json!({"role":"assistant","content":null,"tool_calls":[{"type":"function","id":"c1","function":{"name":"bash","arguments":"{}"}}]}),
                json!({"role":"tool","tool_call_id":"c1","content":"result"}),
            ]
        };
        fs::write(&path, r#"{"messages":[{"role":"user","content":"kept"}]}"#)?;
        assert!(matches!(c.append(round())?, Edit::Applied));
        assert_eq!(c.messages()[0]["content"], "kept");
        assert_eq!(c.messages()[2]["content"], "result");
        for invalid in [
            r#"{"messages":[{"role":"system","content":"not retained"}]}"#,
            r#"{"messages":[{"role":"tool","tool_call_id":"c1","content":"unpaired"}]}"#,
        ] {
            fs::write(&path, invalid)?;
            assert!(matches!(
                c.append(vec![json!({"role":"assistant","content":"next"})])?,
                Edit::Rejected
            ));
        }
        Ok(())
    }

    #[test]
    fn resume_preserves_the_model_working_copy_and_recovers_legacy_history() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("context.json");
        let mut first =
            ContextFile::new(path.clone(), json!({"role":"user","content":"original"}))?;
        fs::write(
            &path,
            r#"{"messages":[{"role":"user","content":"edited"}]}"#,
        )?;
        assert!(matches!(
            first.append(vec![json!({"role":"assistant","content":"answer"})])?,
            Edit::Applied
        ));
        drop(first);
        let follow = json!({"role":"user","content":"follow-up"});
        let fallback = vec![
            json!({"role":"user","content":"legacy"}),
            json!({"role":"assistant","content":"old answer"}),
        ];
        let (resumed, recovered) =
            ContextFile::resume(path.clone(), follow.clone(), fallback.clone())?;
        assert!(!recovered);
        assert_eq!(
            resumed.messages(),
            &[
                json!({"role":"user","content":"edited"}),
                json!({"role":"assistant","content":"answer"}),
                follow.clone()
            ]
        );
        let (old, recovered) = ContextFile::resume(
            dir.path().join("old/context.json"),
            follow.clone(),
            fallback.clone(),
        )?;
        assert!(recovered);
        assert_eq!(old.messages()[0]["content"], "legacy");
        assert_eq!(old.messages().last(), Some(&follow));
        fs::write(&path, b"broken context")?;
        assert!(ContextFile::resume(path.clone(), follow, fallback).is_err());
        assert_eq!(fs::read(path)?, b"broken context");
        Ok(())
    }
}
