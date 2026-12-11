//! Read-only Git queries for an SSH workspace.
//!
//! The same porcelain formats as `git_status` are executed on the host and
//! parsed locally, so branch names, rename detection, encoding and conflict
//! rules stay identical. Nothing from the remote filesystem is opened here.

use std::process::{Output, Stdio};
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::process::Command;

use crate::git_status::{self, GitChanges, GitChangedFile, GitStatus};

const OUTPUT_LIMIT: u64 = 4 * 1024 * 1024;
const ERROR_LIMIT: u64 = 64 * 1024;
const QUERY_TIMEOUT: Duration = Duration::from_secs(20);

async fn read(reader: impl tokio::io::AsyncRead + Unpin, limit: u64) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader.take(limit + 1).read_to_end(&mut bytes).await.map_err(|error| error.to_string())?;
    if bytes.len() as u64 > limit {
        return Err("Remote Git output exceeds the size limit".into());
    }
    Ok(bytes)
}

/// Run one command on the host without a local shell or read of its filesystem.
async fn run(destination: &str, cwd: &str, args: &[&str]) -> Result<Output, String> {
    let args: Vec<String> = args.iter().map(|arg| (*arg).to_owned()).collect();
    let (ssh_args, script) = crate::ssh::command(destination, cwd, &args)?;
    let mut command = Command::new("ssh");
    command.args(&ssh_args).arg(script)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command.spawn().map_err(|error| format!("Cannot run ssh: {error}"))?;
    let stdout = child.stdout.take().ok_or("Remote Git stdout is unavailable")?;
    let stderr = child.stderr.take().ok_or("Remote Git stderr is unavailable")?;
    let (stdout, stderr, status) = tokio::try_join!(
        read(stdout, OUTPUT_LIMIT),
        read(stderr, ERROR_LIMIT),
        async { child.wait().await.map_err(|error| error.to_string()) },
    )?;
    Ok(Output { status, stdout, stderr })
}

fn process_error(output: &Output) -> String {
    let message = String::from_utf8_lossy(&output.stderr);
    let message = message.trim();
    if message.is_empty() {
        format!("Git on the SSH host exited unsuccessfully ({})", output.status)
    } else {
        format!("Git on the SSH host failed: {message}")
    }
}

fn remote_root(bytes: &[u8]) -> Result<String, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "Git root is not valid UTF-8")?;
    let text = text.strip_suffix('\n').ok_or("Git returned an invalid repository root")?;
    let text = text.strip_suffix('\r').unwrap_or(text);
    // Remote paths are POSIX absolute paths; they are shown, never opened locally.
    if !text.starts_with('/') || text.contains(['\0', '\n']) {
        return Err("Git returned an invalid repository root".into());
    }
    Ok(text.to_owned())
}

struct RemoteSnapshot {
    root: String,
    base: String,
    status: GitStatus,
    files: Vec<GitChangedFile>,
}

async fn snapshot(destination: &str, cwd: &str) -> Result<Option<RemoteSnapshot>, String> {
    let status = run(destination, cwd, &["git", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"]).await?;
    if !status.status.success() {
        if status.status.code() == Some(128) && status.stderr.starts_with(b"fatal: not a git repository (or any ") {
            return Ok(None);
        }
        return Err(process_error(&status));
    }
    let (mut counts, unborn) = git_status::parse_status(&status.stdout)?;
    let root_output = run(destination, cwd, &["git", "rev-parse", "--show-toplevel"]).await?;
    if !root_output.status.success() {
        return Err(process_error(&root_output));
    }
    let root = remote_root(&root_output.stdout)?;
    let base = if unborn {
        let output = run(destination, &root, &["git", "hash-object", "-t", "tree", "/dev/null"]).await?;
        if !output.status.success() {
            return Err(process_error(&output));
        }
        let id = String::from_utf8(output.stdout).map_err(|_| "Invalid Git empty tree ID")?;
        let id = id.trim().to_owned();
        if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("Invalid Git empty tree ID".into());
        }
        id
    } else {
        "HEAD".to_owned()
    };
    let output = run(destination, &root, &[
        "git", "--literal-pathspecs", "diff", "--raw", "--numstat", "-z", "--no-relative",
        "--no-ext-diff", "--no-textconv", "--find-renames", &base, "--",
    ]).await?;
    if !output.status.success() {
        return Err(process_error(&output));
    }
    let mut files = git_status::parse_tracked_changes(&output.stdout)?;
    for file in files.values() {
        counts.additions = counts.additions.checked_add(file.additions.unwrap_or(0))
            .ok_or("Git additions overflowed")?;
        counts.deletions = counts.deletions.checked_add(file.deletions.unwrap_or(0))
            .ok_or("Git deletions overflowed")?;
    }
    let mut records = status.stdout.split(|byte| *byte == 0);
    while let Some(record) = records.next() {
        if record.starts_with(b"2 ") {
            records.next();
        } else if let Some(path) = record.strip_prefix(b"? ") {
            let path = String::from_utf8(path.to_vec()).map_err(|_| "Git path is not valid UTF-8")?;
            git_status::validate_path(&path)?;
            files.insert(path.clone(), GitChangedFile {
                path, status: "untracked".into(), additions: None, deletions: None, source: None,
            });
        } else if record.starts_with(b"u ") {
            let path = record.splitn(11, |byte| *byte == b' ').nth(10).ok_or("Invalid Git conflict path")?;
            let path = String::from_utf8(path.to_vec()).map_err(|_| "Git path is not valid UTF-8")?;
            git_status::validate_path(&path)?;
            files.insert(path.clone(), GitChangedFile {
                path, status: "conflicted".into(), additions: None, deletions: None, source: None,
            });
        }
    }
    Ok(Some(RemoteSnapshot { root, base, status: counts, files: files.into_values().collect() }))
}

pub async fn status(destination: String, cwd: String) -> Result<Option<GitStatus>, String> {
    tokio::time::timeout(QUERY_TIMEOUT, snapshot(&destination, &cwd))
        .await.map_err(|_| "Remote Git status timed out".to_string())?
        .map(|value| value.map(|value| value.status))
}

/// Changed files with tracked line counts. Untracked line totals stay unknown:
/// counting them would open every new remote file.
pub async fn changes(destination: String, cwd: String) -> Result<Option<GitChanges>, String> {
    tokio::time::timeout(QUERY_TIMEOUT, snapshot(&destination, &cwd))
        .await.map_err(|_| "Remote Git changes timed out".to_string())?
        .map(|value| value.map(|value| GitChanges { root: value.root, files: value.files }))
}

pub async fn diff(destination: String, cwd: String, path: String) -> Result<String, String> {
    tokio::time::timeout(QUERY_TIMEOUT, async {
        git_status::validate_path(&path)?;
        let snapshot = snapshot(&destination, &cwd).await?.ok_or("Not a Git repository")?;
        let file = snapshot.files.iter().find(|file| file.path == path)
            .ok_or("The requested path is not in the changed-file list")?;
        let mut args = vec!["git", "--literal-pathspecs", "diff"];
        if file.status == "untracked" {
            args.extend(["--no-index", "--no-ext-diff", "--no-textconv", "--no-color"]);
            let output = run(&destination, &snapshot.root, &[&args[..], &["--", "/dev/null", &path]].concat()).await?;
            if !output.status.success() && output.status.code() != Some(1) {
                return Err(process_error(&output));
            }
            return Ok(String::from_utf8_lossy(&output.stdout).into_owned());
        }
        args.extend(["--no-ext-diff", "--no-textconv", "--no-relative", "--no-color", "--find-renames", &snapshot.base, "--"]);
        if let Some(source) = &file.source {
            args.push(source);
        }
        args.push(&path);
        let output = run(&destination, &snapshot.root, &args).await?;
        if !output.status.success() {
            return Err(process_error(&output));
        }
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    }).await.map_err(|_| "Remote Git diff timed out".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_relative_roots_and_unsafe_paths_before_any_ssh_call() {
        assert!(remote_root(b"/srv/repo\n").is_ok());
        assert!(remote_root(b"srv/repo\n").is_err());
        assert!(remote_root(b"/srv/\0repo\n").is_err());
        assert!(git_status::validate_path("../secret").is_err());
    }
}
