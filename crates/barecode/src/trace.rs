use serde_json::{Value, json};
use std::fs::{self, Permissions};
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

pub struct Attempt {
    file: PathBuf,
    record: Value,
    clock: Instant,
}

impl Attempt {
    pub fn start(
        dir: Option<&Path>,
        turn: usize,
        attempt: usize,
        url: &str,
        body: &Value,
    ) -> Option<Self> {
        let dir = dir?;
        fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(dir)
            .ok()?;
        let trace = Self {
            file: dir.join(format!("{turn:04}-{attempt:02}.json")),
            record: json!({"turn": turn, "attempt": attempt,
                "startedAtMs": SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis(),
                "request": {"method":"POST", "url":url, "body":body}, "response":null}),
            clock: Instant::now(),
        };
        trace.save();
        Some(trace)
    }

    pub fn finish(
        mut self,
        status: Option<u16>,
        body: Option<&Value>,
        events: Vec<Value>,
        error: Option<&str>,
    ) {
        self.record["response"] = json!({"status": status, "durationMs": self.clock.elapsed().as_millis(),
            "body": body, "events": events, "error": error});
        self.save();
    }

    fn save(&self) {
        let Some(dir) = self.file.parent() else {
            return;
        };
        let Ok(mut tempfile) = tempfile::NamedTempFile::new_in(dir) else {
            return;
        };
        if tempfile
            .as_file()
            .set_permissions(Permissions::from_mode(0o600))
            .is_ok()
            && serde_json::to_writer(&mut tempfile, &self.record).is_ok()
            && tempfile.flush().is_ok()
        {
            let _ = tempfile.persist(&self.file);
        }
    }
}
