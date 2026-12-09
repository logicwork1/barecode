use anyhow::{Context, Result, bail, ensure};
use clap::{Parser, Subcommand};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, IsTerminal, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use uuid::Uuid;

use crate::context::ContextFile;

#[derive(Clone, Serialize, Deserialize)]
pub struct SessionMeta {
    pub id: Uuid,
    pub name: String,
    pub workspace: PathBuf,
    pub forked_from: Option<Uuid>,
}

pub struct Session {
    pub meta: SessionMeta,
    dir: PathBuf,
    _lock: File,
}

fn root() -> Result<PathBuf> {
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state")))
        .context("set XDG_STATE_HOME or HOME to store sessions")?;
    ensure!(
        state.is_absolute(),
        "session state directory must be absolute"
    );
    let dir = state.join("barecode/sessions");
    fs::DirBuilder::new()
        .mode(0o700)
        .recursive(true)
        .create(&dir)?;
    ensure!(
        fs::symlink_metadata(&dir)?.is_dir(),
        "session store is not a directory"
    );
    Ok(dir)
}

fn lock(dir: &Path) -> Result<File> {
    ensure!(
        fs::symlink_metadata(dir)?.is_dir(),
        "invalid session directory"
    );
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dir.join(".lock"))?;
    let status = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    ensure!(status == 0, "session is in use by another Barecode process");
    Ok(file)
}

fn metadata(dir: &Path) -> Result<SessionMeta> {
    ensure!(
        fs::symlink_metadata(dir)?.is_dir(),
        "invalid session directory"
    );
    let file = dir.join("session.json");
    let stat = fs::symlink_metadata(&file)?;
    ensure!(
        stat.is_file() && stat.len() <= 16 * 1024,
        "invalid session metadata"
    );
    let meta: SessionMeta = serde_json::from_slice(&fs::read(file)?)?;
    ensure!(
        dir.file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| Uuid::parse_str(n).ok())
            == Some(meta.id),
        "session ID does not match its directory"
    );
    Ok(meta)
}

fn validate_name(name: &str) -> Result<String> {
    let name = name.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 100 && !name.chars().any(char::is_control),
        "enter a non-empty session name of up to 100 characters"
    );
    Ok(name.into())
}

impl Session {
    pub fn create(workspace: PathBuf, name: String, parent: Option<Uuid>) -> Result<Self> {
        let name = validate_name(&name)?;
        ensure!(workspace.is_absolute(), "workspace path must be absolute");
        let id = Uuid::new_v4();
        let dir = root()?.join(id.to_string());
        fs::DirBuilder::new().mode(0o700).create(&dir)?;
        let created = (|| -> Result<Self> {
            let session = Self {
                _lock: lock(&dir)?,
                dir: dir.clone(),
                meta: SessionMeta {
                    id,
                    name,
                    workspace,
                    forked_from: parent,
                },
            };
            session.save()?;
            Ok(session)
        })();
        if created.is_err() {
            let _ = fs::remove_dir_all(dir);
        }
        created
    }

    pub fn open(id: Uuid) -> Result<Self> {
        let dir = root()?.join(id.to_string());
        let lock = lock(&dir).context("could not open session")?;
        let meta = metadata(&dir)?;
        Ok(Self {
            meta,
            dir,
            _lock: lock,
        })
    }

    fn save(&self) -> Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(&self.dir)?;
        serde_json::to_writer_pretty(&mut file, &self.meta)?;
        file.write_all(b"\n")?;
        file.persist(self.dir.join("session.json"))?;
        Ok(())
    }

    pub fn context_path(&self) -> PathBuf {
        self.dir.join("context.json")
    }

    pub fn set_name(&mut self, name: &str) -> Result<()> {
        self.meta.name = validate_name(name)?;
        self.save()
    }

    pub fn fork(&self, name: Option<String>) -> Result<Self> {
        let name = name.unwrap_or_else(|| {
            format!(
                "{} (Fork)",
                self.meta.name.chars().take(92).collect::<String>()
            )
        });
        let target = Self::create(self.meta.workspace.clone(), name, Some(self.meta.id))?;
        if let Err(error) = ContextFile::fork(&self.context_path(), target.context_path()) {
            let _ = fs::remove_dir_all(&target.dir);
            return Err(error)
                .context("could not copy the source context; send a message before forking");
        }
        Ok(target)
    }

    fn delete(self) -> Result<()> {
        Ok(fs::remove_dir_all(&self.dir)?)
    }
}

#[derive(Parser)]
#[command(name = "barecode sessions", about = "Manage local CLI sessions")]
struct Commands {
    #[command(subcommand)]
    action: Action,
}

#[derive(Subcommand)]
enum Action {
    New {
        #[arg(long, default_value = ".")]
        cwd: PathBuf,
        #[arg(long, default_value = "New conversation")]
        name: String,
    },
    List {
        #[arg(long)]
        json: bool,
    },
    Rename {
        id: Uuid,
        name: String,
    },
    Fork {
        id: Uuid,
        #[arg(long)]
        name: Option<String>,
    },
    Delete {
        id: Uuid,
        #[arg(long)]
        yes: bool,
    },
}

pub fn commands() -> Result<()> {
    let args = std::iter::once(std::ffi::OsString::from("barecode sessions"))
        .chain(std::env::args_os().skip(2));
    match Commands::parse_from(args).action {
        Action::New { cwd, name } => {
            let cwd = cwd.canonicalize().context("could not open workspace")?;
            ensure!(cwd.is_dir(), "workspace must be a directory");
            println!("{}", Session::create(cwd, name, None)?.meta.id);
        }
        Action::List { json } => {
            let mut sessions = fs::read_dir(root()?)?
                .filter_map(|item| item.ok().and_then(|item| metadata(&item.path()).ok()))
                .collect::<Vec<_>>();
            sessions.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
            if json {
                println!("{}", serde_json::to_string_pretty(&sessions)?);
            } else {
                for s in sessions {
                    println!(
                        "{}\t{}\t{}",
                        s.id,
                        crate::visible(&s.name),
                        crate::visible(&s.workspace.display().to_string())
                    );
                }
            }
        }
        Action::Rename { id, name } => Session::open(id)?.set_name(&name)?,
        Action::Fork { id, name } => println!("{}", Session::open(id)?.fork(name)?.meta.id),
        Action::Delete { id, yes } => {
            let session = Session::open(id)?;
            if !yes {
                if !io::stdin().is_terminal() {
                    bail!("confirm non-interactive deletion with --yes");
                }
                eprint!(
                    "Delete conversation {}? [y/N] ",
                    crate::visible(&session.meta.name)
                );
                io::stderr().flush()?;
                let mut input = String::new();
                io::stdin().read_line(&mut input)?;
                if !matches!(input.trim().to_ascii_lowercase().as_str(), "y" | "yes") {
                    return Ok(());
                }
            }
            session.delete()?;
        }
    }
    Ok(())
}
