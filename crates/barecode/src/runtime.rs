use anyhow::Result;
use serde_json::{Value, json};
use std::io::{ErrorKind, Read};
use std::os::fd::AsRawFd;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicI32, Ordering};
use std::thread;
use std::time::{Duration, Instant};

const OUTPUT: usize = 16 * 1024;
static GROUP: AtomicI32 = AtomicI32::new(0);

fn kill_group(pid: i32) {
    if pid > 0 {
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
}

pub fn cancel_process_group() {
    kill_group(GROUP.load(Ordering::SeqCst));
}

fn drain(reader: &mut os_pipe::PipeReader, out: &mut Vec<u8>, omitted: &mut usize) -> Result<()> {
    let mut buf = [0; 8192];
    for _ in 0..8 {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                let keep = n.min(OUTPUT - out.len());
                out.extend_from_slice(&buf[..keep]);
                *omitted += n - keep;
            }
            Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted) => break,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

pub fn bash(cwd: &Path, command: &str, seconds: u64) -> Result<Value> {
    let (mut reader, writer) = os_pipe::pipe()?;
    // Never wait indefinitely on a pipe kept open by a detached child.
    let fd = reader.as_raw_fd();
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags == -1 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } == -1 {
        return Err(std::io::Error::last_os_error().into());
    }
    // The opt-in benchmark build can confine tool execution without confining model requests.
    #[cfg(all(target_os = "macos", feature = "bench-sandbox"))]
    let mut builder = if let Some(profile) = std::env::var_os("BARECODE_BENCH_PROFILE") {
        let mut sandbox = Command::new("/usr/bin/sandbox-exec");
        sandbox.arg("-f").arg(profile).arg("/bin/bash");
        sandbox
    } else {
        Command::new("/bin/bash")
    };
    #[cfg(not(all(target_os = "macos", feature = "bench-sandbox")))]
    let mut builder = Command::new("/bin/bash");
    builder
        .args(["--noprofile", "--norc", "-c", command])
        .current_dir(cwd)
        .env_clear()
        .stdin(Stdio::null())
        .stdout(writer.try_clone()?)
        .stderr(writer)
        .process_group(0);
    for name in ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"] {
        if let Some(value) = std::env::var_os(name) {
            builder.env(name, value);
        }
    }
    let mut child = builder.spawn()?;
    drop(builder);
    let pid = child.id() as i32;
    GROUP.store(pid, Ordering::SeqCst);
    let expire = Instant::now() + Duration::from_secs(seconds);
    let mut out = Vec::new();
    let mut omitted = 0;
    let result = (|| -> Result<_> {
        loop {
            drain(&mut reader, &mut out, &mut omitted)?;
            if let Some(status) = child.try_wait()? {
                return Ok((false, status));
            }
            if Instant::now() >= expire {
                kill_group(pid);
                return Ok((true, child.wait()?));
            }
            thread::sleep(Duration::from_millis(12));
        }
    })();
    kill_group(pid);
    GROUP.store(0, Ordering::SeqCst);
    if result.is_err() {
        let _ = child.wait();
    }
    let (timeout, status) = result?;
    drain(&mut reader, &mut out, &mut omitted)?;
    Ok(
        json!({"status": if timeout { "timeout" } else { "exited" }, "exit_code": status.code(),
        "output": String::from_utf8_lossy(&out), "omitted_bytes": omitted}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bash_limits_output_and_times_out() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let reply = bash(dir.path(), "printf '%020000d' 0", 2)?;
        assert_eq!(reply["output"].as_str().unwrap().len(), OUTPUT);
        assert_eq!(reply["omitted_bytes"], 20000 - OUTPUT);
        assert_eq!(bash(dir.path(), "sleep 5", 1)?["status"], "timeout");
        Ok(())
    }
}
