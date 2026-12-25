use serde::Deserialize;

#[derive(Debug, Clone, Deserialize)]
pub struct RemoteHost {
    pub destination: String,
    pub binary: Option<String>,
}

/// An account-private control socket lets parallel SSH channels share one host
/// connection without weakening host-key or batch-mode checks. Windows OpenSSH
/// does not support multiplexing, so those hosts keep independent connections.
#[cfg(unix)]
fn multiplex_control_path(destination: &str) -> Option<String> {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};

    let mut hasher = DefaultHasher::new();
    std::env::var_os("HOME").hash(&mut hasher);
    destination.hash(&mut hasher);
    let dir = std::env::temp_dir().join(format!("ompd-ssh-{:016x}", hasher.finish()));
    let mut builder = std::fs::DirBuilder::new();
    builder.mode(0o700);
    if let Err(error) = builder.create(&dir) {
        if error.kind() != std::io::ErrorKind::AlreadyExists {
            return None;
        }
    }
    let metadata = std::fs::symlink_metadata(&dir).ok()?;
    let euid = unsafe { libc::geteuid() };
    if !metadata.file_type().is_dir() || metadata.uid() != euid
        || metadata.permissions().mode() & 0o077 != 0
    {
        return None;
    }
    let path = dir.join("mux");
    let text = path.to_str()?.to_owned();
    (text.len() <= 100).then_some(text)
}

#[cfg(not(unix))]
fn multiplex_control_path(_destination: &str) -> Option<String> {
    None
}

fn connection_args(destination: &str, cwd: &str, tty: bool) -> Result<Vec<String>, String> {
    let (user, hostname) = destination.split_once('@').unwrap_or(("", destination));
    let name_char = |ch: u8| ch.is_ascii_alphanumeric() || matches!(ch, b'.' | b'_' | b'-');
    if hostname.is_empty() || hostname.starts_with('-') || destination.starts_with('-')
        || (user.is_empty() && destination.contains('@')) || !user.bytes().all(name_char)
        || !hostname.bytes().all(|ch| name_char(ch) || ch == b':')
    {
        return Err("Enter an SSH host alias, hostname, or user@host.".into());
    }
    if !cwd.starts_with('/') || cwd.chars().any(char::is_control) {
        return Err("Enter an absolute path to the remote workspace.".into());
    }
    let mut args: Vec<String> = [
        if tty { "-tt" } else { "-T" }, "-a", "-x", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
        "-o", "ClearAllForwardings=yes",
    ].into_iter().map(str::to_owned).collect();
    match multiplex_control_path(destination) {
        Some(path) => {
            args.extend(["-o", "ControlMaster=auto", "-o", "ControlPersist=60"].into_iter().map(str::to_owned));
            args.push("-o".into());
            args.push(format!("ControlPath={path}"));
        }
        None => args.extend(["-o", "ControlPath=none"].into_iter().map(str::to_owned)),
    }
    args.extend([
        "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3",
        "--", destination,
    ].into_iter().map(str::to_owned));
    Ok(args)
}

/// The command string is interpreted by the remote account's POSIX login shell,
/// not by a local shell. Keep the workspace and executable as distinct arguments.
fn enter_workspace(cwd: &str) -> String {
    format!("CDPATH= cd -P {cwd} || {{ printf 'omp-d: remote workspace not found: %s\\n' {cwd} >&2; exit 1; }}", cwd = quote(cwd))
}

pub fn launch(host: &RemoteHost, cwd: &str) -> Result<(Vec<String>, String), String> {
    let args = connection_args(&host.destination, cwd, false)?;
    let binary = host.binary.as_deref().unwrap_or("omp");
    if binary.is_empty() || binary.starts_with('-') || binary.chars().any(char::is_control) {
        return Err("Enter a remote omp executable name or path.".into());
    }
    let extension = include_str!("workspace-extension.mjs").replace("\r\n", "\n");
    let script = format!(
        "{enter}\n\
         dir=$(mktemp -d) || exit\n\
         trap 'rm -f \"$dir/workspace.mjs\"; rmdir \"$dir\"' EXIT\n\
         trap 'exit 1' HUP INT TERM\n\
         cat > \"$dir/workspace.mjs\" <<'OMPD_WORKSPACE_EXTENSION' || exit\n\
         {extension}\n\
         OMPD_WORKSPACE_EXTENSION\n\
         {binary} --mode rpc-ui --cwd \"$PWD\" --extension \"$dir/workspace.mjs\"",
        enter = enter_workspace(cwd), binary = quote(binary),
    );
    Ok((args, script))
}

pub fn terminal(destination: &str, cwd: &str) -> Result<(Vec<String>, String), String> {
    let args = connection_args(destination, cwd, true)?;
    let script = format!("{}; exec \"${{SHELL:-/bin/sh}}\" -i", enter_workspace(cwd));
    Ok((args, script))
}

/// A non-interactive remote command for the already validated host and workspace.
/// Arguments are quoted individually; the remote login shell never parses them.
pub fn command(destination: &str, cwd: &str, command: &[String]) -> Result<(Vec<String>, String), String> {
    let args = connection_args(destination, cwd, false)?;
    if command.is_empty() {
        return Err("A remote command is required.".into());
    }
    let command = command.iter().map(|arg| quote(arg)).collect::<Vec<_>>().join(" ");
    let script = format!("{}; exec {command}", enter_workspace(cwd));
    Ok((args, script))
}

fn quote(arg: &str) -> String {
    format!("'{}'", arg.replace('\'', "'\"'\"'"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accepts_destinations_that_are_single_ssh_hosts() {
        for destination in ["-oProxyCommand=bad", "user@-host", "host command", "host\ncmd", "ssh://host", "@host", "a@b@c", "host;cmd"] {
            assert!(launch(&RemoteHost { destination: destination.into(), binary: None }, "/workspace").is_err(), "{destination}");
        }
        assert!(launch(&RemoteHost { destination: "ops@2001:db8::1".into(), binary: None }, "/workspace").is_ok());
    }

    #[test]
    fn only_accepts_absolute_remote_workspaces() {
        let host = RemoteHost { destination: "build-host".into(), binary: None };
        for cwd in ["", "~/project", "C:\\work", "/project\nfoo", "/work\0dir"] {
            assert!(launch(&host, cwd).is_err(), "{cwd:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn unix_hosts_share_an_account_private_control_socket() {
        let (args, _) = launch(&RemoteHost { destination: "build-host".into(), binary: None }, "/work").unwrap();
        assert!(args.iter().any(|arg| arg == "ControlMaster=auto"));
        assert!(args.iter().any(|arg| arg == "ControlPersist=60"));
        let path = args.iter().find_map(|arg| arg.strip_prefix("ControlPath=")).unwrap();
        assert!(path.ends_with("/mux"));
        let dir = std::path::Path::new(path).parent().unwrap();
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(dir).unwrap().permissions().mode() & 0o077, 0);
    }

    #[cfg(not(unix))]
    #[test]
    fn platforms_without_multiplexing_keep_control_sockets_disabled() {
        let (args, _) = launch(&RemoteHost { destination: "build-host".into(), binary: None }, "/work").unwrap();
        assert!(args.iter().any(|arg| arg == "ControlPath=none"));
        assert!(!args.iter().any(|arg| arg == "ControlMaster=auto"));
    }

    #[test]
    fn terminal_requests_a_tty_and_preserves_host_checks_and_literal_cwd() {
        let (args, command) = terminal("ops@host", "/work/it's; $(literal)").unwrap();
        assert_eq!(args.first().map(String::as_str), Some("-tt"));
        assert_eq!(args.last().map(String::as_str), Some("ops@host"));
        assert!(args.iter().any(|arg| arg == "StrictHostKeyChecking=yes"));
        assert!(args.iter().any(|arg| arg == "BatchMode=yes"));
        assert!(command.starts_with("CDPATH= cd -P '/work/it'\"'\"'s; $(literal)' || { printf"));
        assert!(command.ends_with("exec \"${SHELL:-/bin/sh}\" -i"));
        assert!(terminal("-host", "/work").is_err());
        assert!(terminal("host", "relative").is_err());
    }

    #[test]
    fn remote_command_arguments_stay_single_quoted_values() {
        let args = ["git".to_owned(), "diff".to_owned(), "--".to_owned(), "a b;$(touch /tmp/x)'quote".to_owned()];
        let (_, script) = command("host", "/work", &args).unwrap();
        assert!(script.ends_with("exec 'git' 'diff' '--' 'a b;$(touch /tmp/x)'\"'\"'quote'"));
    }

    #[test]
    fn missing_workspace_reports_a_clear_error_and_fails_each_launch() {
        let host = RemoteHost { destination: "host".into(), binary: None };
        let (_, script) = launch(&host, "/missing path").unwrap();
        assert!(script.starts_with("CDPATH= cd -P '/missing path' || { printf 'omp-d: remote workspace not found: %s\\n' '/missing path' >&2; exit 1; }"));
        let (_, terminal) = terminal("host", "/missing").unwrap();
        assert!(terminal.contains("omp-d: remote workspace not found"));
        let (_, command) = command("host", "/missing", &["git".into(), "status".into()]).unwrap();
        assert!(command.contains("omp-d: remote workspace not found"));
        assert!(command.ends_with("exec 'git' 'status'"));
    }

    #[cfg(unix)]
    #[test]
    fn shell_runs_in_the_literal_workspace_and_preserves_stdio() {
        use std::io::Write;
        use std::process::{Command, Stdio};

        let root = std::env::temp_dir().join(format!("ompd-ssh-test-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        let workspace = root.join("path with 'quotes';$(exit 9)");
        std::fs::create_dir(&workspace).unwrap();
        let binary = workspace.join("omp 'executable'");
        std::fs::write(&binary, "#!/bin/sh\n[ \"$1 $2\" = '--mode rpc-ui' ] && [ \"$4\" = \"$PWD\" ] && [ -s \"$6\" ] || exit 2\nprintf '%s\\n' \"$6\"\ncat\n").unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        let (_, script) = launch(&RemoteHost { destination: "host".into(), binary: Some(binary.to_str().unwrap().into()) }, workspace.to_str().unwrap()).unwrap();
        let mut child = Command::new("sh").args(["-c", &script]).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(b"rpc frame\n").unwrap();
        let output = child.wait_with_output().unwrap();
        std::fs::remove_dir_all(&root).unwrap();
        assert!(output.status.success());
        let stdout = String::from_utf8(output.stdout).unwrap();
        let (extension, rpc) = stdout.split_once('\n').unwrap();
        assert_eq!(rpc, "rpc frame\n");
        assert!(!std::path::Path::new(extension).exists());
    }
}
