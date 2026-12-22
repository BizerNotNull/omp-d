//! Read, preview, save, and download files on an SSH workspace host.
//!
//! Every remote operation is a single non-interactive `ssh` call that runs a
//! small POSIX shell probe. No extra tooling is required beyond the usual
//! remote userland (`sh`, `ls`, `grep`, `wc`, `head`, `tail`, `tr`, `od`,
//! `base64`, `mktemp`, and `sha256sum`/`shasum`/`cksum` for file versions).

use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const PREVIEW_TIMEOUT: Duration = Duration::from_secs(20);
const SAVE_TIMEOUT: Duration = Duration::from_secs(60);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(900);
const ERROR_LIMIT: u64 = 64 * 1024;
const STDOUT_LIMIT: u64 = 16 * 1024 * 1024;
const ENTRY_LIMIT: usize = 5000;
const DIRECTORY_LIMIT: usize = 2000;
const SAVE_LIMIT: usize = 8 * 1024 * 1024;

static PREVIEW_SCRIPT: LazyLock<String> =
    LazyLock::new(|| include_str!("remote_preview.sh").replace("\r\n", "\n"));
static SAVE_SCRIPT: LazyLock<String> =
    LazyLock::new(|| include_str!("remote_save.sh").replace("\r\n", "\n"));
static DOWNLOAD_SCRIPT: LazyLock<String> =
    LazyLock::new(|| include_str!("remote_download.sh").replace("\r\n", "\n"));

static DOWNLOAD_SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// A resolved view of one remote file, directory, or image.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub path: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entries: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truncated: Option<bool>,
    pub offset: u64,
    pub next: u64,
    pub size: u64,
    pub first_line: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteDirectories {
    dirs: Vec<String>,
    truncated: bool,
}

struct Header {
    kind: String,
    path: String,
    size: u64,
    offset: u64,
    first_line: u64,
    version: Option<String>,
}

struct RemoteOutput {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    status: std::process::ExitStatus,
}

fn clean_segments(rest: &str) -> bool {
    rest.split('/')
        .all(|part| !part.is_empty() && part != "." && part != "..")
}

/// Absolute POSIX path or `~`-relative path without empty, `.`, or `..` segments.
fn validate(path: &str) -> Result<(), String> {
    let valid = !path.is_empty()
        && path.len() <= 4096
        && !path.chars().any(char::is_control)
        && (if path == "/" || path == "~" || path == "~/" {
            true
        } else if let Some(rest) = path.strip_prefix("~/") {
            clean_segments(rest)
        } else if let Some(rest) = path.strip_prefix('/') {
            clean_segments(rest)
        } else {
            false
        });
    if valid {
        Ok(())
    } else {
        Err("Enter an absolute remote file path.".into())
    }
}

fn validate_page(offset: Option<u64>, line: Option<u64>) -> Result<(), String> {
    if offset.is_some_and(|value| value > i64::MAX as u64) {
        return Err("Enter a valid remote byte offset.".into());
    }
    if line.is_some_and(|value| value == 0 || value > i64::MAX as u64) {
        return Err("Enter a one-based remote line number.".into());
    }
    Ok(())
}

fn validate_version(version: &str) -> Result<(), String> {
    let valid = !version.is_empty()
        && version.len() <= 128
        && version
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, ':' | '-' | '_'));
    if valid {
        Ok(())
    } else {
        Err("Reload the remote file before saving.".into())
    }
}

fn resolved_path(raw: &str) -> Result<String, String> {
    if !raw.starts_with('/') || raw.chars().any(char::is_control) {
        return Err("The remote host returned an invalid path.".into());
    }
    let trimmed = raw.trim_end_matches('/');
    Ok(if trimmed.is_empty() {
        "/".to_owned()
    } else {
        trimmed.to_owned()
    })
}

fn field_str(field: &[u8]) -> Result<&str, String> {
    std::str::from_utf8(field).map_err(|_| "The remote host returned an invalid preview.".to_string())
}

fn parse_header(bytes: &[u8]) -> Result<(Header, &[u8]), String> {
    let mut fields: [&[u8]; 6] = [&[]; 6];
    let mut rest = bytes;
    for field in fields.iter_mut() {
        let index = rest
            .iter()
            .position(|&byte| byte == b'\n')
            .ok_or_else(|| "The remote host returned an incomplete preview.".to_string())?;
        *field = &rest[..index];
        rest = &rest[index + 1..];
    }
    let parse = |field: &[u8]| -> Result<u64, String> {
        field_str(field)?
            .parse::<u64>()
            .map_err(|_| "The remote host returned an invalid preview.".to_string())
    };
    let kind = field_str(fields[0])?.to_owned();
    let path = field_str(fields[1])?.to_owned();
    let size = parse(fields[2])?;
    let offset = parse(fields[3])?;
    let first_line = parse(fields[4])?;
    let version = match field_str(fields[5])? {
        "-" => None,
        value => Some(value.to_owned()),
    };
    Ok((
        Header {
            kind,
            path,
            size,
            offset,
            first_line,
            version,
        },
        rest,
    ))
}

fn image_mime(path: &str) -> &'static str {
    let extension = path.rsplit_once('.').map(|(_, extension)| extension).unwrap_or("");
    if extension.eq_ignore_ascii_case("png") {
        "image/png"
    } else if extension.eq_ignore_ascii_case("jpg") || extension.eq_ignore_ascii_case("jpeg") {
        "image/jpeg"
    } else if extension.eq_ignore_ascii_case("gif") {
        "image/gif"
    } else if extension.eq_ignore_ascii_case("webp") {
        "image/webp"
    } else if extension.eq_ignore_ascii_case("bmp") {
        "image/bmp"
    } else if extension.eq_ignore_ascii_case("ico") {
        "image/x-icon"
    } else if extension.eq_ignore_ascii_case("avif") {
        "image/avif"
    } else {
        "image/png"
    }
}

fn directory_entries(bytes: &[u8], limit: usize) -> (Vec<String>, bool) {
    let mut entries = String::from_utf8_lossy(bytes)
        .lines()
        .filter(|line| {
            let name = line.strip_suffix('/').unwrap_or(line);
            !name.is_empty()
                && name != "."
                && name != ".."
                && !name.contains('/')
                && !name.chars().any(char::is_control)
        })
        .map(str::to_owned)
        .collect::<Vec<_>>();
    entries.sort();
    let truncated = entries.len() > limit;
    entries.truncate(limit);
    (entries, truncated)
}

/// Display text for one page, clipped to complete lines when more content follows.
/// Returns the text and the next byte offset.
fn fit_text(body: &[u8], start: u64, size: u64) -> Option<(String, u64)> {
    // A log can grow between the size probe and the remote read.
    let remaining = size.checked_sub(start)?;
    let page = &body[..remaining.min(body.len() as u64) as usize];
    let more = (page.len() as u64) < remaining;
    let bytes = if more {
        page.iter().rposition(|&byte| byte == b'\n').map_or(page, |i| &page[..=i])
    } else {
        page
    };
    if bytes.contains(&0) {
        return None;
    }
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) if more && error.error_len().is_none() => {
            std::str::from_utf8(&bytes[..error.valid_up_to()]).ok()?
        }
        Err(_) => return None,
    };
    Some((text.to_owned(), start + text.len() as u64))
}

fn build_preview(header: Header, body: &[u8]) -> Result<Preview, String> {
    let path = resolved_path(&header.path)?;
    let size = header.size;
    match header.kind.as_str() {
        "directory" => {
            let (entries, truncated) = directory_entries(body, ENTRY_LIMIT);
            Ok(Preview {
                path,
                kind: "directory".into(),
                text: None,
                image: None,
                entries: Some(entries),
                truncated: truncated.then_some(true),
                offset: 0,
                next: 0,
                size,
                first_line: 1,
                version: None,
            })
        }
        "image" => {
            let encoded = field_str(body)?
                .chars()
                .filter(|character| !character.is_ascii_whitespace())
                .collect::<String>();
            let image = format!("data:{};base64,{}", image_mime(&path), encoded);
            Ok(Preview {
                path,
                kind: "image".into(),
                text: None,
                image: Some(image),
                entries: None,
                truncated: None,
                offset: 0,
                next: size,
                size,
                first_line: 1,
                version: None,
            })
        }
        "binary" => Ok(Preview {
            path,
            kind: "binary".into(),
            text: None,
            image: None,
            entries: None,
            truncated: None,
            offset: 0,
            next: size,
            size,
            first_line: 1,
            version: None,
        }),
        "text" => {
            let offset = header.offset.min(size);
            match fit_text(body, offset, size) {
                Some((text, next)) => {
                    let version = if offset == 0 && next == size {
                        header.version
                    } else {
                        None
                    };
                    Ok(Preview {
                        path,
                        kind: "text".into(),
                        text: Some(text),
                        image: None,
                        entries: None,
                        truncated: (next < size).then_some(true),
                        offset,
                        next,
                        size,
                        first_line: header.first_line,
                        version,
                    })
                }
                None => Ok(Preview {
                    path,
                    kind: "binary".into(),
                    text: None,
                    image: None,
                    entries: None,
                    truncated: None,
                    offset: 0,
                    next: size,
                    size,
                    first_line: 1,
                    version: None,
                }),
            }
        }
        _ => Err("The remote host returned an unknown preview.".into()),
    }
}

fn error_text(stderr: &[u8], fallback: &str) -> String {
    let message = String::from_utf8_lossy(stderr);
    let message = message.trim();
    if message.is_empty() {
        fallback.to_owned()
    } else {
        message.chars().take(4096).collect()
    }
}

fn remote_error(output: &RemoteOutput, fallback: &str) -> String {
    error_text(&output.stderr, fallback)
}

async fn exec(
    destination: &str,
    args: &[String],
    stdin: Option<Vec<u8>>,
    stdout_limit: u64,
    timeout: Duration,
    timeout_message: &'static str,
) -> Result<RemoteOutput, String> {
    let (ssh_args, script) = crate::ssh::command(destination, "/", args)?;
    let wants_stdin = stdin.is_some();
    let wants_stdout = stdout_limit > 0;
    let result = tokio::time::timeout(timeout, async move {
        let mut command = Command::new("ssh");
        command
            .args(&ssh_args)
            .arg(script)
            .stdin(if wants_stdin { Stdio::piped() } else { Stdio::null() })
            .stdout(if wants_stdout { Stdio::piped() } else { Stdio::null() })
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command
            .spawn()
            .map_err(|error| format!("Cannot run ssh: {error}"))?;
        let mut stdin_pipe = child.stdin.take();
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let mut stdout_bytes = Vec::new();
        let mut stderr_bytes = Vec::new();
        let write_stdin = async {
            let mut failure = None;
            if let Some(mut pipe) = stdin_pipe.take() {
                if let Some(data) = stdin.as_ref() {
                    if let Err(error) = pipe.write_all(data).await {
                        failure = Some(error);
                    }
                }
                if let Err(error) = pipe.shutdown().await {
                    if failure.is_none() {
                        failure = Some(error);
                    }
                }
                drop(pipe);
            }
            Ok::<Option<std::io::Error>, std::io::Error>(failure)
        };
        let read_stdout = async {
            if let Some(pipe) = stdout_pipe {
                let mut limited = pipe.take(stdout_limit.saturating_add(1));
                limited.read_to_end(&mut stdout_bytes).await?;
            }
            Ok::<(), std::io::Error>(())
        };
        let read_stderr = async {
            if let Some(pipe) = stderr_pipe {
                let mut limited = pipe.take(ERROR_LIMIT);
                limited.read_to_end(&mut stderr_bytes).await?;
            }
            Ok::<(), std::io::Error>(())
        };
        let (write_error, _, _, status) =
            tokio::try_join!(write_stdin, read_stdout, read_stderr, child.wait())
                .map_err(|error| error.to_string())?;
        if status.success() {
            if let Some(error) = write_error {
                return Err(format!("Cannot send the remote file contents: {error}"));
            }
        }
        Ok::<RemoteOutput, String>(RemoteOutput {
            stdout: stdout_bytes,
            stderr: stderr_bytes,
            status,
        })
    })
    .await;
    match result {
        Err(_) => Err(timeout_message.into()),
        Ok(Err(message)) => Err(message),
        Ok(Ok(output)) => {
            if output.stdout.len() as u64 > stdout_limit {
                return Err("The remote response is too large to preview.".into());
            }
            Ok(output)
        }
    }
}

/// Preview or page a remote file, directory, or image.
pub async fn preview(
    destination: String,
    path: String,
    offset: Option<u64>,
    tail: bool,
    line: Option<u64>,
) -> Result<Preview, String> {
    run_preview(destination, path, offset, tail, line, false).await
}

async fn run_preview(
    destination: String,
    path: String,
    offset: Option<u64>,
    tail: bool,
    line: Option<u64>,
    directory_only: bool,
) -> Result<Preview, String> {
    validate(&path)?;
    validate_page(offset, line)?;
    let args = vec![
        "sh".to_owned(),
        "-c".to_owned(),
        PREVIEW_SCRIPT.clone(),
        "sh".to_owned(),
        path,
        offset.map(|value| value.to_string()).unwrap_or_default(),
        if tail { "1".to_owned() } else { "0".to_owned() },
        line.map(|value| value.to_string()).unwrap_or_default(),
        if directory_only { "1".to_owned() } else { "0".to_owned() },
    ];
    let output = exec(
        &destination,
        &args,
        None,
        STDOUT_LIMIT,
        PREVIEW_TIMEOUT,
        "Reading the remote file preview timed out.",
    )
    .await?;
    if !output.status.success() {
        return Err(remote_error(&output, "Cannot read the remote file."));
    }
    let (header, body) = parse_header(&output.stdout)?;
    build_preview(header, body)
}

/// Immediate subdirectories of a remote directory, for the workspace browser.
pub async fn directories(destination: String, path: String) -> Result<RemoteDirectories, String> {
    let preview = run_preview(destination, path, None, false, None, true).await?;
    if preview.kind != "directory" {
        return Err("Enter a remote directory path.".into());
    }
    let mut dirs = preview
        .entries
        .unwrap_or_default()
        .into_iter()
        .filter_map(|entry| entry.strip_suffix('/').map(str::to_owned))
        .collect::<Vec<_>>();
    let truncated = preview.truncated.unwrap_or(false) || dirs.len() > DIRECTORY_LIMIT;
    dirs.truncate(DIRECTORY_LIMIT);
    Ok(RemoteDirectories { dirs, truncated })
}

/// Replace an existing remote file after verifying the caller's version.
pub async fn save(
    destination: String,
    path: String,
    version: String,
    text: String,
) -> Result<(), String> {
    validate(&path)?;
    validate_version(&version)?;
    if text.len() > SAVE_LIMIT {
        return Err("The remote file is too large to save.".into());
    }
    let expected = text.len().to_string();
    let args = vec![
        "sh".to_owned(),
        "-c".to_owned(),
        SAVE_SCRIPT.clone(),
        "sh".to_owned(),
        path,
        version,
        expected,
    ];
    let output = exec(
        &destination,
        &args,
        Some(text.into_bytes()),
        0,
        SAVE_TIMEOUT,
        "Saving the remote file timed out.",
    )
    .await?;
    if output.status.success() {
        return Ok(());
    }
    if output.status.code() == Some(3) {
        return Err("The remote file changed since it was opened. Reload it before saving.".into());
    }
    Err(remote_error(&output, "Cannot save the remote file."))
}

fn remote_file_name(path: &str) -> String {
    let name = path
        .trim_end_matches('/')
        .rsplit(|character| character == '/' || character == '\\')
        .next()
        .unwrap_or("");
    let mut safe = name
        .chars()
        .map(|character| {
            if character.is_control()
                || matches!(character, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '_'
            } else {
                character
            }
        })
        .collect::<String>();
    while safe
        .chars()
        .last()
        .is_some_and(|character| character == '.' || character == ' ')
    {
        safe.pop();
    }
    if safe.is_empty() || safe == "." || safe == ".." || safe == "~" {
        "download".to_owned()
    } else {
        safe
    }
}

fn temp_suffix() -> String {
    let sequence = DOWNLOAD_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("{}-{nanos}-{sequence}", std::process::id())
}

/// Download a remote file through a native save dialog.
/// Returns `false` when the dialog is cancelled.
pub async fn download(app: &AppHandle, destination: String, path: String) -> Result<bool, String> {
    validate(&path)?;
    let (sender, receiver) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(remote_file_name(&path))
        .save_file(move |selected| {
            let _ = sender.send(selected);
        });
    let selected = receiver
        .await
        .map_err(|_| "The save dialog closed unexpectedly.".to_string())?;
    let Some(selected) = selected else {
        return Ok(false);
    };
    let target = selected.into_path().map_err(|error| error.to_string())?;
    fetch_to(&destination, &path, &target).await?;
    Ok(true)
}

async fn fetch_to(destination: &str, path: &str, target: &Path) -> Result<(), String> {
    let parent = target
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .ok_or("Choose a valid local file path.")?;
    if !tokio::fs::metadata(parent)
        .await
        .map(|metadata| metadata.is_dir())
        .unwrap_or(false)
    {
        return Err("The selected folder does not exist.".into());
    }
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Choose a valid local file path.")?;
    let mut attempts = 0;
    let (temp, mut file) = loop {
        attempts += 1;
        if attempts > 5 {
            return Err("Cannot create a local temporary file.".into());
        }
        let candidate = parent.join(format!(".{name}.ompd-{}.tmp", temp_suffix()));
        match tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
            .await
        {
            Ok(file) => break (candidate, file),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Cannot write the local file: {error}")),
        }
    };
    let result = async {
        stream_remote(destination, path, &mut file).await?;
        file.sync_all()
            .await
            .map_err(|error| format!("Cannot write the local file: {error}"))
    }
    .await;
    drop(file);
    if let Err(error) = result {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(error);
    }
    if let Err(error) = tokio::fs::rename(&temp, target).await {
        let _ = tokio::fs::remove_file(&temp).await;
        return Err(format!("Cannot replace the selected file: {error}"));
    }
    Ok(())
}

async fn stream_remote(destination: &str, path: &str, file: &mut tokio::fs::File) -> Result<(), String> {
    let args = vec![
        "sh".to_owned(),
        "-c".to_owned(),
        DOWNLOAD_SCRIPT.clone(),
        "sh".to_owned(),
        path.to_owned(),
    ];
    let (ssh_args, script) = crate::ssh::command(destination, "/", &args)?;
    let mut command = Command::new("ssh");
    command
        .args(&ssh_args)
        .arg(script)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command
        .spawn()
        .map_err(|error| format!("Cannot run ssh: {error}"))?;
    let mut stdout = child
        .stdout
        .take()
        .ok_or("Remote download stdout is unavailable")?;
    let stderr = child
        .stderr
        .take()
        .ok_or("Remote download stderr is unavailable")?;
    let mut errors = Vec::new();
    let result = tokio::time::timeout(DOWNLOAD_TIMEOUT, async {
        let mut limited = stderr.take(ERROR_LIMIT);
        let (_, _, status) = tokio::try_join!(
            tokio::io::copy(&mut stdout, file),
            limited.read_to_end(&mut errors),
            child.wait()
        )
        .map_err(|error| error.to_string())?;
        Ok::<std::process::ExitStatus, String>(status)
    })
    .await;
    let status = match result {
        Err(_) => return Err("Downloading the remote file timed out.".into()),
        Ok(Err(message)) => return Err(message),
        Ok(Ok(status)) => status,
    };
    if !status.success() {
        return Err(error_text(&errors, "Cannot download the remote file."));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_absolute_or_home_paths() {
        for path in ["/", "/srv/a.md", "~", "~/", "~/notes/a.txt", "/srv/目录/b.txt"] {
            assert!(validate(path).is_ok(), "{path}");
        }
        for path in [
            "",
            "srv/a.md",
            "~other/a",
            "C:/a",
            "/srv/a\nb",
            "-/a",
            "//",
            "//srv",
            "/srv//b",
            "/.",
            "/..",
            "/srv/./b",
            "/srv/../b",
            "/srv/",
            "~//a",
            "~/a/",
            "~/a/../b",
        ] {
            assert!(validate(path).is_err(), "{path:?}");
        }
    }

    #[test]
    fn validates_pages_and_save_versions() {
        assert!(validate_page(None, None).is_ok());
        assert!(validate_page(Some(0), Some(1)).is_ok());
        assert!(validate_page(Some(i64::MAX as u64), Some(i64::MAX as u64)).is_ok());
        assert!(validate_page(Some(i64::MAX as u64 + 1), None).is_err());
        assert!(validate_page(None, Some(0)).is_err());

        assert!(validate_version("sha256:0aef").is_ok());
        assert!(validate_version("cksum:123:456").is_ok());
        for version in ["", "sha256:0a ef", "sha256:0a\nf", "x".repeat(129).as_str()] {
            assert!(validate_version(version).is_err(), "{version:?}");
        }
    }

    #[test]
    fn parses_preview_headers_and_keeps_the_body_verbatim() {
        let (header, body) =
            parse_header(b"text\n/srv/a b.txt\n12\n3\n2\nsha256:abc\na\nb\x00").unwrap();
        assert_eq!(header.kind, "text");
        assert_eq!(header.path, "/srv/a b.txt");
        assert_eq!(header.size, 12);
        assert_eq!(header.offset, 3);
        assert_eq!(header.first_line, 2);
        assert_eq!(header.version.as_deref(), Some("sha256:abc"));
        assert_eq!(body, b"a\nb\x00");

        let (header, body) = parse_header(b"directory\n/\n0\n0\n0\n-\n").unwrap();
        assert_eq!(header.path, "/");
        assert_eq!(header.version, None);
        assert!(body.is_empty());

        assert!(parse_header(b"text\n/srv/a\n1\n0\n1\n").is_err());
        assert!(parse_header(b"text\n/srv/a\nmany\n0\n1\n-\nx").is_err());
    }

    #[test]
    fn resolves_paths_and_strips_trailing_slashes() {
        assert_eq!(resolved_path("/").unwrap(), "/");
        assert_eq!(resolved_path("//").unwrap(), "/");
        assert_eq!(resolved_path("/srv/dir/").unwrap(), "/srv/dir");
        assert!(resolved_path("relative").is_err());
        assert!(resolved_path("/srv/\u{7}").is_err());
    }

    #[test]
    fn lists_entries_with_directory_suffixes_in_sorted_order() {
        let (entries, truncated) =
            directory_entries("src/\nREADME.md\nwith space/\n中文/\n./\n../\n".as_bytes(), 10);
        assert_eq!(entries, vec!["README.md", "src/", "with space/", "中文/"]);
        assert!(!truncated);

        let (entries, _) = directory_entries(b"a/b/\na/b\nok/\n", 10);
        assert_eq!(entries, vec!["ok/"]);

        let many = (0..10)
            .map(|index| format!("f{index}"))
            .collect::<Vec<_>>()
            .join("\n");
        let (entries, truncated) = directory_entries(many.as_bytes(), 10);
        assert_eq!(entries.len(), 10);
        assert!(!truncated);

        let many = (0..11)
            .map(|index| format!("f{index}"))
            .collect::<Vec<_>>()
            .join("\n");
        let (entries, truncated) = directory_entries(many.as_bytes(), 10);
        assert_eq!(entries.len(), 10);
        assert!(truncated);
    }

    #[test]
    fn clips_pages_to_complete_lines_only_when_more_content_follows() {
        assert_eq!(
            fit_text(b"one\ntwo\n", 0, 8),
            Some(("one\ntwo\n".to_owned(), 8))
        );
        assert_eq!(
            fit_text(b"one\ntwo\nthree", 0, 20),
            Some(("one\ntwo\n".to_owned(), 8))
        );
        assert_eq!(
            fit_text(b"one long line", 0, 100),
            Some(("one long line".to_owned(), 13))
        );
        assert_eq!(
            fit_text(b"two\nappended", 4, 8),
            Some(("two\n".to_owned(), 8))
        );
    }

    #[test]
    fn keeps_utf8_boundaries_when_a_page_is_cut() {
        let full = "héllo\n".as_bytes();
        assert_eq!(
            fit_text(full, 0, 100),
            Some(("héllo\n".to_owned(), full.len() as u64))
        );

        let mut clipped = "one\n中文".as_bytes().to_vec();
        clipped.truncate(clipped.len() - 1);
        assert_eq!(
            fit_text(&clipped, 0, 100),
            Some(("one\n".to_owned(), 4))
        );

        assert!(fit_text(b"abc\xff", 0, 100).is_none());
        assert!(fit_text(b"a\x00b", 0, 3).is_none());
    }

    #[test]
    fn builds_image_data_urls_and_binary_previews() {
        let header = Header {
            kind: "image".into(),
            path: "/a/B.PNG".into(),
            size: 3,
            offset: 0,
            first_line: 1,
            version: None,
        };
        let preview = build_preview(header, b"aGk=\n").unwrap();
        assert_eq!(preview.path, "/a/B.PNG");
        assert_eq!(preview.kind, "image");
        assert_eq!(
            preview.image.as_deref(),
            Some("data:image/png;base64,aGk=")
        );
        assert_eq!(preview.next, 3);

        let header = Header {
            kind: "binary".into(),
            path: "/a/blob".into(),
            size: 4096,
            offset: 0,
            first_line: 1,
            version: None,
        };
        let preview = build_preview(header, b"").unwrap();
        assert_eq!(preview.kind, "binary");
        assert_eq!(preview.next, 4096);
        assert_eq!(preview.text, None);
    }

    #[test]
    fn exposes_versions_only_for_complete_utf8_text() {
        let header = |version: Option<&str>| Header {
            kind: "text".into(),
            path: "/a.txt".into(),
            size: 8,
            offset: 0,
            first_line: 1,
            version: version.map(str::to_owned),
        };
        let preview = build_preview(header(Some("sha256:abc")), b"one\ntwo\n").unwrap();
        assert_eq!(preview.version.as_deref(), Some("sha256:abc"));
        assert_eq!(preview.truncated, None);

        let preview = build_preview(header(Some("sha256:abc")), b"one\n").unwrap();
        assert_eq!(preview.version, None);
        assert_eq!(preview.next, 4);
        assert_eq!(preview.truncated, Some(true));

        let mut paged = header(Some("sha256:abc"));
        paged.offset = 4;
        let preview = build_preview(paged, b"two\n").unwrap();
        assert_eq!(preview.version, None);
        assert_eq!(preview.next, 8);
    }

    #[test]
    fn reports_invalid_utf8_as_binary() {
        let header = Header {
            kind: "text".into(),
            path: "/a.bin".into(),
            size: 3,
            offset: 0,
            first_line: 1,
            version: Some("sha256:abc".into()),
        };
        let preview = build_preview(header, b"a\xffb").unwrap();
        assert_eq!(preview.kind, "binary");
        assert_eq!(preview.text, None);
        assert_eq!(preview.next, 3);
    }

    #[test]
    fn suggests_a_safe_download_file_name() {
        assert_eq!(remote_file_name("/srv/a.txt"), "a.txt");
        assert_eq!(remote_file_name("/srv/dir/"), "dir");
        assert_eq!(remote_file_name("~"), "download");
        assert_eq!(remote_file_name("~/"), "download");
        assert_eq!(remote_file_name("/srv/a:b?.txt"), "a_b_.txt");
        assert_eq!(remote_file_name("dir\\file.txt"), "file.txt");
        assert_eq!(remote_file_name("/srv/name. "), "name");
        assert_eq!(remote_file_name("/srv/.hidden"), ".hidden");
        assert_eq!(remote_file_name("/srv/..."), "download");
    }
}