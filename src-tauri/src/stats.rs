//! Local usage dashboard (`/stats`) hosted by the omp-stats package.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use serde::Serialize;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use crate::agent::StartOptions;

const START_TIMEOUT: Duration = Duration::from_secs(30);
const URL_PREFIX: &str = "Dashboard available at: ";
const LAUNCHER: &str = r#"
import { pathToFileURL } from "node:url";
const zoomBridge = `<script>
(() => {
  let lastWheel = 0;
  const post = (action) => window.parent.postMessage({ type: "ompd-stats-zoom", action }, "*");
  addEventListener("keydown", (event) => {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.isComposing) return;
    const key = event.key;
    const action = key === "0" ? "reset" : key === "+" || key === "=" ? "in" : key === "-" || key === "_" ? "out" : null;
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    post(action);
  }, true);
  addEventListener("wheel", (event) => {
    if ((!event.ctrlKey && !event.metaKey) || event.altKey || event.deltaY === 0) return;
    event.preventDefault();
    const now = Date.now();
    if (now - lastWheel < 120) return;
    lastWheel = now;
    post(event.deltaY < 0 ? "in" : "out");
  }, { passive: false, capture: true });
})();
</script>`;
const browserServe = Bun.serve.bind(Bun);
Bun.serve = (config) => {
  const handler = config.fetch;
  if (typeof handler !== "function") return browserServe(config);
  return browserServe({
    ...config,
    fetch(req, server) {
      const pathname = new URL(req.url).pathname;
      const response = handler.call(this, req, server);
      if (req.method !== "GET" || (pathname !== "/" && pathname !== "/index.html")) return response;
      return Promise.resolve(response).then(async (res) => {
        if (!(res.headers.get("content-type") ?? "").includes("text/html")) return res;
        const html = await res.text();
        const headers = new Headers(res.headers);
        headers.delete("content-length");
        headers.delete("etag");
        const body = html.includes("</head>") ? html.replace("</head>", zoomBridge + "</head>") : zoomBridge + html;
        return new Response(body, { status: res.status, statusText: res.statusText, headers });
      });
    },
  });
};
const stats = await import(pathToFileURL(process.env.OMPD_STATS_MODULE).href);
const judgeModule = process.env.OMPD_STATS_JUDGE_MODULE;
const options = judgeModule ? { judge: async () => {
  const mod = await import(pathToFileURL(judgeModule).href);
  if (typeof mod.openStandaloneJudge !== "function") throw new Error("Judge support is unavailable");
  const opened = await mod.openStandaloneJudge(process.cwd(), "stats_frustration");
  return opened.judge;
} } : {};
const handle = await stats.startServer(Number(process.env.OMPD_STATS_PORT), process.env.OMPD_STATS_HOST, options);
const displayHost = handle.hostname === "0.0.0.0" ? "127.0.0.1" : handle.hostname === "::" ? "::1" : handle.hostname;
console.log("Dashboard available at: " + stats.formatStatsDashboardUrl(displayHost, handle.port));
const stop = () => { stats.closeDb(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
if (!handle.reused) await new Promise(() => {});
"#;

struct Server {
    child: Child,
    pid: u32,
    url: String,
}

#[derive(Default)]
pub struct StatsState {
    server: Mutex<Option<Server>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    url: String,
    pid: u32,
}

fn profile(options: &StartOptions) -> Option<&str> {
    let args = options.extra_args.as_deref().unwrap_or_default();
    let mut profile = None;
    let mut index = 0;
    while index < args.len() {
        if args[index] == "--profile" {
            index += 1;
            profile = args.get(index).map(String::as_str);
        } else if let Some(value) = args[index].strip_prefix("--profile=") {
            profile = Some(value);
        }
        index += 1;
    }
    profile
}

fn validate_host(host: &str) -> Result<(), String> {
    if host.is_empty() || host.len() > 255 || host.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Invalid stats dashboard host".into());
    }
    Ok(())
}

fn path_extensions() -> Vec<String> {
    #[cfg(windows)]
    {
        let mut extensions = vec![String::new()];
        let raw = std::env::var_os("PATHEXT").unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".into());
        for value in std::env::split_paths(&raw) {
            let value = value.to_string_lossy().to_lowercase();
            if !value.is_empty() && !extensions.contains(&value) {
                extensions.push(value);
            }
        }
        return extensions;
    }
    #[cfg(not(windows))]
    vec![String::new()]
}

fn resolve_program(program: &str) -> Option<PathBuf> {
    let path = Path::new(program);
    if path.is_absolute() || program.contains('/') || program.contains('\\') {
        if path.is_file() {
            return Some(path.to_path_buf());
        }
        for extension in path_extensions().into_iter().skip(1) {
            let candidate = PathBuf::from(format!("{}{}", program, extension));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        return None;
    }
    let extensions = path_extensions();
    for directory in std::env::split_paths(&std::env::var_os("PATH")?) {
        for extension in &extensions {
            let candidate = if extension.is_empty() {
                directory.join(program)
            } else {
                directory.join(format!("{program}{extension}"))
            };
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    None
}

fn package_entries(root: &Path, entries: &mut Vec<PathBuf>) {
    for directory in [
        root.join("node_modules").join("@oh-my-pi"),
        root.join("install").join("global").join("node_modules").join("@oh-my-pi"),
        root.join("lib").join("node_modules").join("@oh-my-pi"),
        root.join("global").join("node_modules").join("@oh-my-pi"),
        root.join("@oh-my-pi"),
    ] {
        entries.push(directory.join("omp-stats").join("src").join("index.ts"));
    }
    entries.push(root.join("omp-stats").join("src").join("index.ts"));
}

fn package_candidates(anchor: Option<&Path>) -> Vec<PathBuf> {
    let mut entries = Vec::new();
    if let Some(anchor) = anchor {
        let mut roots: Vec<PathBuf> = anchor.ancestors().map(Path::to_path_buf).collect();
        if let Ok(canonical) = anchor.canonicalize() {
            for ancestor in canonical.ancestors() {
                if !roots.iter().any(|root| root == ancestor) {
                    roots.push(ancestor.to_path_buf());
                }
            }
        }
        for root in roots {
            package_entries(&root, &mut entries);
        }
    }
    if let Some(root) = std::env::var_os("BUN_INSTALL") {
        package_entries(&PathBuf::from(root), &mut entries);
    }
    if let Some(home) = home_dir() {
        package_entries(&home.join(".bun"), &mut entries);
        package_entries(&home.join(".npm-global"), &mut entries);
    }
    if let Some(root) = std::env::var_os("APPDATA") {
        package_entries(&PathBuf::from(root).join("npm"), &mut entries);
    }
    if let Some(root) = std::env::var_os("npm_config_prefix") {
        let root = PathBuf::from(root);
        package_entries(&root, &mut entries);
        package_entries(&root.join("lib"), &mut entries);
    }
    entries
}

fn find_stats_entry(program: &str) -> Option<PathBuf> {
    let anchor = resolve_program(program);
    package_candidates(anchor.as_deref()).into_iter().find(|entry| entry.is_file())
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn bun_name() -> &'static str {
    if cfg!(windows) { "bun.exe" } else { "bun" }
}

fn find_bun(entry: &Path, anchor: Option<&Path>) -> Option<PathBuf> {
    let name = bun_name();
    let mut candidates = Vec::new();
    for ancestor in entry.ancestors().take(10) {
        candidates.push(ancestor.join("bin").join(name));
        candidates.push(ancestor.join(name));
    }
    if let Some(anchor) = anchor {
        for ancestor in anchor.ancestors().take(4) {
            candidates.push(ancestor.join("bin").join(name));
            candidates.push(ancestor.join(name));
        }
    }
    if let Some(root) = std::env::var_os("BUN_INSTALL") {
        candidates.push(PathBuf::from(root).join("bin").join(name));
    }
    if let Some(home) = home_dir() {
        candidates.push(home.join(".bun").join("bin").join(name));
    }
    for candidate in candidates {
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    resolve_program("bun")
}

fn find_judge_module(entry: &Path) -> Option<PathBuf> {
    let package = entry.parent()?.parent()?;
    let scope = package.parent()?;
    let candidate = scope.join("pi-coding-agent").join("src").join("judgment").join("standalone.ts");
    candidate.is_file().then_some(candidate)
}

fn dashboard_url(line: &str) -> Option<String> {
    let url = line.trim().strip_prefix(URL_PREFIX)?.trim();
    if !(url.starts_with("http://") || url.starts_with("https://")) || url.len() > 2048 {
        return None;
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    Some(url.trim_end_matches('/').to_string())
}

#[cfg(windows)]
fn kill_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(0x0800_0000)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(not(windows))]
fn kill_tree(pid: u32) {
    let _ = std::process::Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

async fn stop_child(child: &mut Child, pid: u32) {
    if !matches!(child.try_wait(), Ok(None)) {
        return;
    }
    kill_tree(pid);
    if tokio::time::timeout(Duration::from_secs(2), child.wait()).await.is_err()
        && matches!(child.try_wait(), Ok(None))
    {
        let _ = child.kill().await;
        let _ = tokio::time::timeout(Duration::from_secs(1), child.wait()).await;
    }
}

fn drain_stderr(stderr: tokio::process::ChildStderr) {
    tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            tracing::debug!(bytes = line.len(), "stats_stderr_received");
        }
    });
}

async fn wait_for_url(stdout: tokio::process::ChildStdout, child: &mut Child) -> Result<String, String> {
    let outcome = tokio::time::timeout(START_TIMEOUT, async {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(url) = dashboard_url(&line) {
                return Ok((url, lines));
            }
        }
        Err(())
    })
    .await;
    match outcome {
        Err(_) => Err("The stats dashboard did not start within 30 seconds.".into()),
        Ok(Ok((url, mut lines))) => {
            tokio::spawn(async move { while let Ok(Some(_)) = lines.next_line().await {} });
            Ok(url)
        }
        Ok(Err(())) => {
            let status = tokio::time::timeout(Duration::from_secs(2), child.wait()).await;
            Err(match status {
                Ok(Ok(status)) => format!("The stats dashboard exited before it was ready ({status})."),
                _ => "The stats dashboard exited before it was ready.".into(),
            })
        }
    }
}

pub async fn start(
    state: &StatsState,
    options: StartOptions,
    port: u16,
    host: String,
) -> Result<ServerInfo, String> {
    if options.remote.is_some() {
        return Err("The stats dashboard is unavailable over SSH.".into());
    }
    validate_host(&host)?;
    let mut slot = state.server.lock().await;
    if let Some(server) = slot.as_mut() {
        if matches!(server.child.try_wait(), Ok(None)) {
            return Ok(ServerInfo { url: server.url.clone(), pid: server.pid });
        }
    }
    if let Some(mut dead) = slot.take() {
        stop_child(&mut dead.child, dead.pid).await;
    }

    let cwd = std::fs::canonicalize(&options.cwd)
        .map_err(|_| "Cannot open the stats workspace directory".to_string())?;
    if !cwd.is_dir() {
        return Err("The stats workspace path is not a directory".into());
    }
    let program = options.binary.as_deref().map(str::trim).filter(|value| !value.is_empty()).unwrap_or("omp");
    let anchor = resolve_program(program);
    let entry = find_stats_entry(program).ok_or(
        "The stats dashboard package was not found. Install omp with Bun so @oh-my-pi/omp-stats is available.",
    )?;
    let bun = find_bun(&entry, anchor.as_deref())
        .ok_or("The stats dashboard requires Bun and the @oh-my-pi/omp-stats package installed with omp.")?;

    let mut command = Command::new(&bun);
    command.args(["-e", LAUNCHER])
        .env("OMPD_STATS_MODULE", entry.as_os_str())
        .env("OMPD_STATS_PORT", port.to_string())
        .env("OMPD_STATS_HOST", &host)
        .env_remove("OMPD_STATS_JUDGE_MODULE")
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(judge) = find_judge_module(&entry) {
        command.env("OMPD_STATS_JUDGE_MODULE", judge.as_os_str());
    }
    if let Some(profile) = profile(&options) {
        command.env("OMP_PROFILE", profile);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);

    let mut child = command.spawn().map_err(|_| "Cannot start Bun for the stats dashboard".to_string())?;
    let pid = child.id().ok_or("The stats dashboard process has no pid")?;
    let stdout = child.stdout.take().ok_or("The stats dashboard output is unavailable")?;
    let stderr = child.stderr.take().ok_or("The stats dashboard error output is unavailable")?;
    drain_stderr(stderr);

    let url = match wait_for_url(stdout, &mut child).await {
        Ok(url) => url,
        Err(error) => {
            stop_child(&mut child, pid).await;
            return Err(error);
        }
    };
    *slot = Some(Server { child, pid, url: url.clone() });
    Ok(ServerInfo { url, pid })
}

pub async fn shutdown(state: &StatsState) {
    if let Some(mut server) = state.server.lock().await.take() {
        stop_child(&mut server.child, server.pid).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn touch(path: &Path) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "").unwrap();
    }

    #[test]
    fn finds_stats_package_next_to_the_configured_cli_script() {
        let root = tempfile::tempdir().unwrap();
        let cli = root.path().join("node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js");
        let entry = root.path().join("node_modules/@oh-my-pi/omp-stats/src/index.ts");
        touch(&cli);
        touch(&entry);
        assert_eq!(find_stats_entry(cli.to_str().unwrap()), Some(entry));
    }

    #[test]
    fn finds_stats_package_under_the_bun_global_shim_layout() {
        let root = tempfile::tempdir().unwrap();
        let shim = root.path().join("bin/omp.exe");
        let entry = root.path().join("install/global/node_modules/@oh-my-pi/omp-stats/src/index.ts");
        touch(&shim);
        touch(&entry);
        assert_eq!(find_stats_entry(shim.to_str().unwrap()), Some(entry.clone()));
        assert_eq!(find_judge_module(&entry), None);
    }

    #[test]
    fn finds_the_judge_module_when_the_sibling_package_ships_it() {
        let root = tempfile::tempdir().unwrap();
        let entry = root.path().join("node_modules/@oh-my-pi/omp-stats/src/index.ts");
        let judge = root.path().join("node_modules/@oh-my-pi/pi-coding-agent/src/judgment/standalone.ts");
        touch(&entry);
        touch(&judge);
        assert_eq!(find_judge_module(&entry), Some(judge));
    }

    #[test]
    fn parses_only_dashboard_url_lines() {
        assert_eq!(
            dashboard_url("Dashboard available at: http://127.0.0.1:3847\n"),
            Some("http://127.0.0.1:3847".into()),
        );
        assert_eq!(
            dashboard_url("Dashboard available at: http://[::1]:4000/"),
            Some("http://[::1]:4000".into()),
        );
        assert_eq!(dashboard_url("Press Ctrl+C to stop"), None);
        assert_eq!(dashboard_url("Dashboard available at: file:///tmp/value"), None);
    }

    #[test]
    fn rejects_hosts_that_cannot_be_a_dashboard_address() {
        assert!(validate_host("127.0.0.1").is_ok());
        assert!(validate_host("localhost").is_ok());
        assert!(validate_host("").is_err());
        assert!(validate_host("bad host").is_err());
        assert!(validate_host("bad\nhost").is_err());
    }

    #[test]
    fn reads_only_the_profile_launch_flag() {
        let options = StartOptions {
            cwd: ".".into(),
            model: None,
            binary: None,
            extra_args: Some(vec!["--config".into(), "x.yml".into(), "--profile=work".into()]),
            remote: None,
        };
        assert_eq!(profile(&options), Some("work"));
    }
}