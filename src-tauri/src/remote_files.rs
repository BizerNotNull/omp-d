//! Read-only preview of one file on an SSH workspace host.

use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::process::Command;

const PREVIEW_LIMIT: u64 = 1024 * 1024;
const ERROR_LIMIT: u64 = 64 * 1024;
const PREVIEW_TIMEOUT: Duration = Duration::from_secs(15);

/// Absolute POSIX path without `.`/`..` segments or control characters.
fn validate(path: &str) -> Result<(), String> {
    let invalid = !path.starts_with('/') || path.len() > 4096
        || path.chars().any(char::is_control)
        || path.split('/').skip(1).any(|part| part.is_empty() || part == "." || part == "..");
    if invalid {
        return Err("Enter an absolute remote file path.".into());
    }
    Ok(())
}

pub async fn read(destination: String, path: String) -> Result<String, String> {
    validate(&path)?;
    tokio::time::timeout(PREVIEW_TIMEOUT, async {
        let args = ["cat".to_owned(), path.clone()];
        let (ssh_args, script) = crate::ssh::command(&destination, "/", &args)?;
        let mut command = Command::new("ssh");
        command.args(&ssh_args).arg(script)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command.spawn().map_err(|error| format!("Cannot run ssh: {error}"))?;
        let stdout = child.stdout.take().ok_or("Remote file stdout is unavailable")?;
        let stderr = child.stderr.take().ok_or("Remote file stderr is unavailable")?;
        let mut bytes = Vec::new();
        stdout.take(PREVIEW_LIMIT + 1).read_to_end(&mut bytes).await.map_err(|error| error.to_string())?;
        let mut errors = Vec::new();
        stderr.take(ERROR_LIMIT).read_to_end(&mut errors).await.map_err(|error| error.to_string())?;
        let status = child.wait().await.map_err(|error| error.to_string())?;
        if bytes.len() as u64 > PREVIEW_LIMIT {
            return Err("The remote file exceeds the 1 MiB preview limit.".into());
        }
        if !status.success() {
            let message = String::from_utf8_lossy(&errors);
            let message = message.trim();
            return Err(if message.is_empty() { "Cannot read the remote file.".into() } else { message.to_owned() });
        }
        if bytes.contains(&0) {
            return Err("Binary remote files cannot be previewed.".into());
        }
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }).await.map_err(|_| "Reading the remote file timed out.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::validate;

    #[test]
    fn accepts_only_absolute_remote_paths() {
        for path in ["/srv/a.md", "/srv/目录/b.txt"] {
            assert!(validate(path).is_ok(), "{path}");
        }
        for path in ["", "srv/a.md", "/srv/../secret", "/srv//b", "/srv/./b", "C:/a", "/srv/a\nb"] {
            assert!(validate(path).is_err(), "{path:?}");
        }
    }
}
