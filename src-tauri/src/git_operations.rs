//! Mutating Git commands for the desktop inspector. Resolve targets from Git,
//! not from the renderer's cached status, and never run commands through a shell.

use std::fs::{self, Metadata, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio::time::timeout;

use crate::git_status;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Operation {
    Stage { path: String },
    Discard { path: String, source: Option<String>, untracked: bool },
    Stash { path: String, source: Option<String>, message: Option<String> },
    Ignore { path: String },
    Pull,
    Fetch,
    Push { upstream: Upstream },
    Commit,
    Checkout { branch: String },
    Clone { source: String, destination: String },
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
pub struct Upstream {
    remote: String,
    branch: String,
    destination: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    branches: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    upstream: Option<Upstream>,
    #[serde(skip_serializing_if = "Option::is_none")]
    clone_source: Option<String>,
}

static MUTATIONS: Mutex<()> = Mutex::const_new(());
const LOCAL: Duration = Duration::from_secs(15);
const NETWORK: Duration = Duration::from_secs(90);
const COMMIT: Duration = Duration::from_secs(300);

struct InvalidateSnapshots;
impl Drop for InvalidateSnapshots {
    fn drop(&mut self) {
        git_status::invalidate_snapshots();
    }
}

pub async fn run(cwd: &str, operation: Operation, binary: &str, profile: Option<&str>) -> Result<String, String> {
    let _guard = MUTATIONS.lock().await;
    // Includes failures and cancellation: a command can modify the repository
    // before returning an error, and a status query can run during the mutation.
    let _invalidate = InvalidateSnapshots;
    let cwd = workspace(cwd)?;
    match operation {
        Operation::Stage { path } => file_operation(&cwd, &path, FileOperation::Stage).await,
        Operation::Discard { path, source, untracked } => {
            file_operation(&cwd, &path, FileOperation::Discard(source.as_deref(), untracked)).await
        }
        Operation::Stash { path, source, message } => {
            file_operation(&cwd, &path, FileOperation::Stash(source.as_deref(), message.as_deref())).await
        }
        Operation::Ignore { path } => file_operation(&cwd, &path, FileOperation::Ignore).await,
        Operation::Clone { source, destination } => {
            let root = worktree_root(&cwd).await?.unwrap_or(cwd);
            clone_repository(&root, &source, &destination).await
        }
        operation => {
            let root = worktree_root(&cwd).await?.ok_or("Not a Git worktree")?;
            match operation {
                Operation::Fetch => network(&root, "fetch", &["fetch", "--all", "--no-recurse-submodules", "--no-auto-maintenance"],
                    "Fetched all remotes").await,
                Operation::Pull => pull(&root).await,
                Operation::Push { upstream } => push(&root, upstream).await,
                Operation::Checkout { branch } => checkout(&root, &branch).await,
                Operation::Commit => commit(&root, binary, profile).await,
                _ => unreachable!(),
            }
        }
    }
}

pub async fn options(cwd: &str) -> Result<Options, String> {
    let cwd = workspace(cwd)?;
    let Some(root) = worktree_root(&cwd).await? else { return Ok(Options::default()) };
    let (branches, upstream, fetch_url) = tokio::try_join!(
        branches(&root), upstream(&root), remote_urls(&root, "origin", false),
    )?;
    let mut clone_source = fetch_url.into_iter().next().filter(|url| displayable_url(url));
    if clone_source.is_none()
        && let Some((target, _)) = &upstream
        && target.remote != "origin"
    {
        clone_source = remote_urls(&root, &target.remote, false).await?.into_iter().next()
            .filter(|url| displayable_url(url));
    }
    Ok(Options { branches, upstream: upstream.map(|(target, _)| target), clone_source })
}

fn workspace(cwd: &str) -> Result<PathBuf, String> {
    let path = Path::new(cwd);
    if !path.is_absolute() { return Err("The workspace directory must be an absolute path".into()); }
    let cwd = path.canonicalize().map_err(|error| format!("Cannot open the workspace directory: {error}"))?;
    if !cwd.is_dir() { return Err("The workspace path is not a directory".into()); }
    Ok(cwd)
}

async fn worktree_root(cwd: &Path) -> Result<Option<PathBuf>, String> {
    let output = git(cwd, &["rev-parse", "--show-toplevel"]).await?;
    if output.status.success() {
        return git_status::parse_root(&output.stdout).map(Some);
    }
    if output.stderr.starts_with(b"fatal: not a git repository")
        || output.stderr.starts_with(b"fatal: this operation must be run in a work tree")
    {
        return Ok(None);
    }
    Err(local_error("locate the worktree", &output))
}

fn command(program: &str, cwd: &Path) -> Command {
    let mut command = Command::new(program);
    git_status::local_repository_environment(&mut command);
    command.current_dir(cwd)
        .env("LC_ALL", "C")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_ASKPASS", "")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("GCM_INTERACTIVE", "Never")
        .env("GCM_GUI_PROMPT", "0")
        .env("GIT_EDITOR", "false")
        .env("GIT_SEQUENCE_EDITOR", "false")
        .env("GIT_MERGE_AUTOEDIT", "no")
        .env("GIT_ALLOW_PROTOCOL", "file:git:http:https:ssh")
        .stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    #[cfg(unix)]
    // Detach from any terminal inherited by a development build, and give the
    // operation a process group so timeout stops credential helpers/hooks too.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 { return Err(io::Error::last_os_error()); }
            Ok(())
        });
    }
    command
}

async fn execute(mut command: Command, label: &str, limit: Duration, input: Option<&[u8]>) -> Result<Output, String> {
    command.stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() });
    let mut child = command.spawn().map_err(|error| format!("Cannot start {label}: {error}"))?;
    let _group = match ProcessTree::attach(&child) {
        Ok(group) => Some(group),
        Err(_) if matches!(child.try_wait(), Ok(Some(_))) => None,
        Err(error) => return Err(error),
    };
    let stdout = child.stdout.take().ok_or("Subprocess output is unavailable")?;
    let stderr = child.stderr.take().ok_or("Subprocess error output is unavailable")?;
    let stdin = child.stdin.take();
    async fn read(mut stream: impl tokio::io::AsyncRead + Unpin, cap: u64) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        (&mut stream).take(cap).read_to_end(&mut bytes).await?;
        if bytes.len() as u64 == cap {
            tokio::io::copy(&mut stream, &mut tokio::io::sink()).await?;
        }
        Ok(bytes)
    }
    let (stdout, stderr, status, ()) = timeout(limit, async {
        tokio::try_join!(read(stdout, 4 * 1024 * 1024 + 1), read(stderr, 64 * 1024), child.wait(), async {
            if let Some((mut stdin, input)) = stdin.zip(input) {
                // Let the subprocess report its actual failure if it exits
                // before reading the whole request.
                if let Err(error) = stdin.write_all(input).await
                    && error.kind() != io::ErrorKind::BrokenPipe
                {
                    return Err(error);
                }
            }
            Ok(())
        })
    }).await.map_err(|_| format!("{label} timed out after {} seconds. Refresh Git status before retrying.", limit.as_secs()))?
        .map_err(|error| format!("Cannot read {label} result: {error}"))?;
    if stdout.len() > 4 * 1024 * 1024 {
        return Err(format!("{label} output exceeded the size limit. Refresh Git status before retrying."));
    }
    Ok(Output { status, stdout, stderr })
}

#[cfg(unix)]
struct ProcessTree(u32);
#[cfg(windows)]
struct ProcessTree(isize);

impl ProcessTree {
    #[cfg(unix)]
    fn attach(child: &Child) -> Result<Self, String> {
        child.id().map(Self).ok_or_else(|| "Cannot isolate subprocess: missing process ID".into())
    }

    #[cfg(windows)]
    fn attach(child: &Child) -> Result<Self, String> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::*;
        use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};
        let pid = child.id().ok_or("Cannot isolate subprocess: missing process ID")?;
        // The job owns all helpers and closes them on timeout or cancellation.
        unsafe {
            let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if job.is_null() { return Err("Cannot create a subprocess job".into()); }
            let guard = Self(job as isize);
            let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits as *const _ as *const _,
                std::mem::size_of_val(&limits) as u32) == 0
            {
                return Err("Cannot configure subprocess isolation".into());
            }
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() { return Err("Cannot open the subprocess for isolation".into()); }
            let assigned = AssignProcessToJobObject(job, process);
            CloseHandle(process);
            if assigned == 0 { return Err("Cannot assign the subprocess to its job".into()); }
            Ok(guard)
        }
    }
}

impl Drop for ProcessTree {
    fn drop(&mut self) {
        #[cfg(unix)]
        unsafe { libc::kill(-(self.0 as libc::pid_t), libc::SIGKILL); }
        #[cfg(windows)]
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0 as _); }
    }
}

async fn git(root: &Path, args: &[&str]) -> Result<Output, String> {
    let mut process = command("git", root);
    process.args(args);
    execute(process, "Git", LOCAL, None).await
}

async fn local(root: &Path, args: &[&str], action: &str) -> Result<Vec<u8>, String> {
    let output = git(root, args).await?;
    if !output.status.success() { return Err(local_error(action, &output)); }
    Ok(output.stdout)
}

fn local_error(action: &str, output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail = stderr.trim().chars().take(1200).collect::<String>();
    if detail.is_empty() { format!("Git could not {action} ({})", output.status) }
    else { format!("Git could not {action}: {detail}") }
}

async fn network(root: &Path, action: &str, args: &[&str], success: &str) -> Result<String, String> {
    let mut process = command("git", root);
    process.args(args);
    network_command(process, action, success).await
}

async fn network_command(process: Command, action: &str, success: &str) -> Result<String, String> {
    let output = execute(process, &format!("Git {action}"), NETWORK, None).await?;
    if output.status.success() { return Ok(success.to_owned()); }
    // Remote diagnostics can echo URLs with credentials. Return actionable
    // classes, not the service response or the command line.
    let error = String::from_utf8_lossy(&output.stderr).to_ascii_lowercase();
    let detail = if ["authentication failed", "could not read username", "permission denied", "terminal prompts disabled"]
        .iter().any(|text| error.contains(text))
    {
        "Authentication failed. Set up Git credentials or unlock the SSH key in a terminal."
    } else if error.contains("host key verification failed") {
        "SSH host verification failed. Verify and trust the host in a terminal first."
    } else if error.contains("non-fast-forward") || error.contains("not possible to fast-forward") || error.contains("fetch first") {
        "The branches cannot be fast-forwarded. Reconcile the local and remote branches first."
    } else if error.contains("would be overwritten") {
        "Local changes would be overwritten. Commit or stash them first."
    } else if error.contains("no tracking information") || error.contains("no such ref was fetched") {
        "The current branch has no reachable upstream. Check its tracking configuration."
    } else if error.contains("could not resolve") || error.contains("failed to connect") || error.contains("could not read from remote") {
        "The remote is unreachable. Check the connection, remote settings, and access."
    } else if error.contains("repository not found") || error.contains("does not appear to be a git repository") {
        "The repository could not be found. Check its address and your access."
    } else {
        return Err(format!("Git {action} failed ({}). Run it in a terminal for details.", output.status));
    };
    Err(format!("Git {action} failed: {detail}"))
}

fn trim_line(bytes: &[u8]) -> Result<&str, String> {
    let text = std::str::from_utf8(bytes).map_err(|_| "Git returned invalid UTF-8")?;
    let text = text.strip_suffix('\n').unwrap_or(text);
    Ok(text.strip_suffix('\r').unwrap_or(text))
}

async fn remote_urls(root: &Path, remote: &str, pushing: bool) -> Result<Vec<String>, String> {
    let mut args = vec!["remote", "get-url", "--all"];
    if pushing { args.push("--push"); }
    args.extend(["--", remote]);
    let output = git(root, &args).await?;
    if output.status.code() == Some(2) { return Ok(Vec::new()); }
    if !output.status.success() { return Err("Cannot resolve the Git remote URL. Check the remote configuration.".into()); }
    let text = trim_line(&output.stdout)?;
    Ok(text.split_terminator('\n').map(|line| line.strip_suffix('\r').unwrap_or(line).to_owned()).collect())
}

fn displayable_url(url: &str) -> bool {
    if url.trim().is_empty() || url.contains(['\0', '\r', '\n']) { return false; }
    if let Some((scheme, rest)) = url.split_once("://") {
        let authority = rest.split('/').next().unwrap_or_default();
        // HTTP userinfo can be a token even without a colon. SSH username
        // alone is public (like the standard SCP-style git@host:path form).
        let safe_user = authority.rsplit_once('@').is_none_or(|(user, _)| {
            scheme.eq_ignore_ascii_case("ssh") && !user.contains([':', '%', '@'])
        });
        safe_user && !rest.contains(['?', '#'])
    } else {
        // Git's external-helper syntax is neither a URL nor a local path.
        !url.contains("::")
    }
}

async fn branches(root: &Path) -> Result<Vec<String>, String> {
    let output = local(root, &["for-each-ref", "--format=%(refname)%00%(symref)", "refs/heads/", "refs/remotes/"],
        "list local and remote branches").await?;
    let text = trim_line(&output)?;
    Ok(text.lines().filter_map(|line| {
        let (branch, symbolic_target) = line.split_once('\0')?;
        (symbolic_target.is_empty() && safe_branch(branch)).then(|| branch.to_owned())
    }).collect())
}

fn safe_branch(reference: &str) -> bool {
    reference.strip_prefix("refs/heads/").or_else(|| reference.strip_prefix("refs/remotes/"))
        .is_some_and(|name| !name.is_empty() && !name.starts_with('-') && name != "HEAD")
}

async fn checkout(root: &Path, reference: &str) -> Result<String, String> {
    if !branches(root).await?.iter().any(|branch| branch == reference) {
        return Err("The selected branch no longer exists. Refresh the branch list.".into());
    }
    let mut args = vec!["switch", "--no-guess", "--no-overwrite-ignore", "--no-recurse-submodules"];
    let branch = if let Some(branch) = reference.strip_prefix("refs/heads/") { branch }
        else { args.push("--track=direct"); reference };
    args.extend(["--", branch]);
    local(root, &args, "check out the selected branch").await?;
    Ok("Branch checked out".into())
}

async fn pull(root: &Path) -> Result<String, String> {
    let Some((head, remote, upstream)) = tracking_branch(root).await? else {
        return Err("Configure a single upstream for the current branch before pulling.".into());
    };
    network(root, "pull (fetch)", &["fetch", "--no-recurse-submodules", "--no-auto-maintenance",
        "--", &remote, &upstream], "").await?;
    let active = local(root, &["symbolic-ref", "--quiet", "HEAD"], "read the current branch").await?;
    if trim_line(&active)? != head {
        return Err("The active branch changed during fetch. The fetched commit was not merged.".into());
    }
    // `git pull --ff-only` doesn't expose merge's protection for ignored
    // worktree files. Ask Git to perform the two steps explicitly.
    network(root, "pull (fast-forward)", &["merge", "--ff-only", "--no-squash", "--no-autostash",
        "--no-overwrite-ignore", "--", "FETCH_HEAD"], "Fast-forward pull complete").await
}

async fn single_config(root: &Path, key: &str) -> Result<Option<String>, String> {
    let output = git(root, &["config", "--null", "--get-all", key]).await?;
    if output.status.code() == Some(1) { return Ok(None); }
    if !output.status.success() { return Err("Cannot read the branch's upstream configuration".into()); }
    let value = std::str::from_utf8(&output.stdout).map_err(|_| "Git upstream contains invalid UTF-8")?;
    Ok(value.strip_suffix('\0').filter(|value| !value.is_empty() && !value.contains('\0')).map(str::to_owned))
}

async fn tracking_branch(root: &Path) -> Result<Option<(String, String, String)>, String> {
    let symbol = git(root, &["symbolic-ref", "--quiet", "HEAD"]).await?;
    if symbol.status.code() == Some(1) { return Ok(None); }
    if !symbol.status.success() { return Err(local_error("read the current branch", &symbol)); }
    let reference = trim_line(&symbol.stdout)?;
    let Some(name) = reference.strip_prefix("refs/heads/") else { return Ok(None) };
    let remote_key = format!("branch.{name}.remote");
    let merge_key = format!("branch.{name}.merge");
    let (remote, branch) = tokio::try_join!(single_config(root, &remote_key), single_config(root, &merge_key))?;
    let (Some(remote), Some(branch)) = (remote, branch) else { return Ok(None) };
    if remote.starts_with('-') || remote.contains(['=', '\r', '\n'])
        || !branch.starts_with("refs/heads/") || !git(root, &["check-ref-format", &branch]).await?.status.success()
    {
        return Ok(None);
    }
    Ok(Some((reference.to_owned(), remote, branch)))
}

async fn upstream(root: &Path) -> Result<Option<(Upstream, String)>, String> {
    let Some((reference, remote, branch)) = tracking_branch(root).await? else { return Ok(None) };
    if remote == "." { return Ok(None); }
    let rev = format!("{reference}^{{commit}}");
    let head = git(root, &["rev-parse", "--verify", "--quiet", "--end-of-options", &rev]).await?;
    if !head.status.success() { return Ok(None); }
    let urls = remote_urls(root, &remote, true).await?;
    let [destination] = urls.as_slice() else { return Ok(None) };
    if !displayable_url(destination) { return Ok(None); }
    Ok(Some((Upstream { remote, branch, destination: destination.clone() }, object_id(&head.stdout)?.to_owned())))
}

fn object_id(bytes: &[u8]) -> Result<&str, String> {
    let value = trim_line(bytes)?;
    if matches!(value.len(), 40 | 64) && value.bytes().all(|byte| byte.is_ascii_hexdigit()) { Ok(value) }
    else { Err("Git returned an invalid object ID".into()) }
}

async fn push(root: &Path, confirmed: Upstream) -> Result<String, String> {
    let Some((actual, head)) = upstream(root).await? else {
        return Err("The current branch needs one configured push destination without embedded credentials. Use Git in a terminal for other configurations.".into());
    };
    if actual != confirmed { return Err("The upstream changed. Refresh and confirm the new push destination.".into()); }
    let mut process = command("git", root);
    // Pin the destination while keeping the configured remote name (including
    // for pre-push hooks). The one-time rewrite avoids applying insteadOf or
    // pushInsteadOf a second time to an already resolved URL.
    let alias = format!("omp-d-push-{}", nonce());
    let config_slot = std::env::var("GIT_CONFIG_COUNT").ok().and_then(|count| count.parse::<u32>().ok())
        .unwrap_or(0);
    if config_slot > 1024 { return Err("Git configuration has too many environment overrides to pin the push URL".into()); }
    let url_key = format!("remote.{}.url", actual.remote);
    let push_key = format!("remote.{}.pushurl", actual.remote);
    let mirror = format!("remote.{}.mirror=false", actual.remote);
    let clear_url = format!("{url_key}=");
    let pinned_url = format!("{url_key}={alias}");
    let clear_push = format!("{push_key}=");
    let pinned_push = format!("{push_key}={alias}");
    let config = ["-c", &clear_url, "-c", &pinned_url, "-c", &clear_push, "-c", &pinned_push, "-c", &mirror];
    let set_config = |process: &mut Command| {
        process.env("GIT_CONFIG_COUNT", (config_slot + 1).to_string())
            .env(format!("GIT_CONFIG_KEY_{config_slot}"), format!("url.{}.insteadOf", actual.destination))
            .env(format!("GIT_CONFIG_VALUE_{config_slot}"), &alias).args(config);
    };
    let mut verify = command("git", root);
    set_config(&mut verify);
    verify.args(["remote", "get-url", "--push", "--all", "--", &actual.remote]);
    let resolved = execute(verify, "Git push destination verification", LOCAL, None).await?;
    if !resolved.status.success() || trim_line(&resolved.stdout)? != actual.destination {
        return Err("Git could not pin the confirmed push destination. Push from a terminal instead.".into());
    }
    set_config(&mut process);
    // Use the HEAD commit sampled from the current branch, not whatever HEAD
    // may point to if an external process switches branches after verification.
    let refspec = format!("{head}:{}", actual.branch);
    process.args(["-c", "push.pushOption=", "-c", "http.followRedirects=false", "push", "--no-follow-tags", "--no-signed",
        "--recurse-submodules=no", "--", &actual.remote, &refspec]);
    network_command(process, "push", "Pushed HEAD to the confirmed upstream").await
}

async fn clone_repository(root: &Path, source: &str, destination: &str) -> Result<String, String> {
    if source.trim().is_empty() || source.contains(['\0', '\r', '\n']) {
        return Err("Enter a Git clone URL or local repository path".into());
    }
    let path = Path::new(destination);
    if !path.is_absolute() || path.components().any(|part| matches!(part, Component::ParentDir | Component::CurDir)) {
        return Err("Choose an absolute clone destination without relative components".into());
    }
    let leaf = path.file_name().ok_or("Choose a clone destination folder, not a filesystem root")?;
    let parent = path.parent().and_then(|parent| parent.canonicalize().ok())
        .filter(|parent| parent.is_dir()).ok_or("Choose a clone destination with an existing parent directory")?;
    let destination = parent.join(leaf);
    match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_dir() && !is_link(&metadata) => {
            if fs::read_dir(&destination).map_err(|error| error.to_string())?.next().is_some() {
                return Err("The clone destination must be empty or not yet exist".into());
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Ok(_) => return Err("The clone destination must be a real directory, not a file or a link".into()),
        Err(error) => return Err(format!("Cannot inspect the clone destination: {error}")),
    }
    let mut process = command("git", root);
    process.args(["clone", "--no-local", "--no-recurse-submodules", "--", source]).arg(git_path_arg(&destination));
    network_command(process, "clone", "Repository cloned").await
}

fn git_path_arg(path: &Path) -> std::borrow::Cow<'_, std::ffi::OsStr> {
    use std::borrow::Cow;
    #[cfg(windows)]
    if let Some(path) = path.to_str().and_then(|path| path.strip_prefix(r"\\?\")) {
        if let Some(unc) = path.strip_prefix(r"UNC\") {
            return Cow::Owned(format!(r"\\{unc}").into());
        }
        return Cow::Borrowed(std::ffi::OsStr::new(path));
    }
    Cow::Borrowed(path.as_os_str())
}

async fn commit(root: &Path, binary: &str, profile: Option<&str>) -> Result<String, String> {
    let before = git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).await.ok();
    let binary = match binary.trim() { "" => "omp", path => path };
    let mut process = command(binary, root);
    process.arg("commit");
    if let Some(profile) = profile { process.env("OMP_PROFILE", profile); }
    let output = execute(process, "omp commit", COMMIT, None).await?;
    if output.status.success() { return Ok("omp commit completed".into()); }
    // omp can exit nonzero after a fallback commit. Report that separately
    // from a failure that only left changes staged.
    let after = git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).await.ok();
    let changed = after.as_ref().is_some_and(|after| after.status.success()
        && before.as_ref().is_some_and(|before| before.stdout != after.stdout));
    let stderr = String::from_utf8_lossy(&output.stderr);
    let stdout = String::from_utf8_lossy(&output.stdout);
    let detail = stderr.lines().chain(stdout.lines()).map(str::trim).find(|line| {
        let line = line.to_ascii_lowercase();
        ["fatal:", "error:", "error ", "failed "].iter().any(|prefix| line.starts_with(prefix))
            && !line.contains("://")
            && !["token", "authorization", "credential", "secret", "api key"].iter().any(|word| line.contains(word))
    }).map(|line| line.chars().take(300).collect::<String>());
    let context = if changed { " HEAD changed before the error; check the new commit(s) before retrying." }
        else { " Refresh Git status before retrying; the command may have staged changes." };
    Err(format!("omp commit exited with {}.{}{context}", output.status,
        detail.map_or_else(|| " Run `omp commit` in a terminal for details.".to_owned(), |detail| format!(" {detail}"))))
}

#[derive(Clone, Copy)]
enum FileOperation<'a> {
    Stage,
    Discard(Option<&'a str>, bool),
    Stash(Option<&'a str>, Option<&'a str>),
    Ignore,
}

struct Selected<'a> {
    path: &'a str,
    worktree: Option<Metadata>,
    index: Option<&'a [u8]>,
    head: bool,
}

async fn file_operation(cwd: &Path, path: &str, action: FileOperation<'_>) -> Result<String, String> {
    git_status::validate_path(path)?;
    let snapshot = timeout(LOCAL, git_status::query(cwd)).await
        .map_err(|_| "Git timed out checking the current changed files")??.ok_or("Not a Git worktree")?;
    let file = snapshot.files.iter().find(|file| file.path == path)
        .ok_or("The file is no longer in the changed-file list. Refresh Git status.")?;
    let source = if file.status == "renamed" { file.source.as_deref() } else { None };
    let confirmed = match action {
        FileOperation::Discard(source, untracked) => {
            if untracked != (file.status == "untracked") {
                return Err("The selected file's tracking state changed. Review and confirm it again.".into());
            }
            Some(source)
        }
        FileOperation::Stash(source, _) => Some(source),
        _ => None,
    };
    if confirmed.is_some_and(|confirmed| confirmed != source) {
        return Err("The selected rename changed. Review and confirm its paths again.".into());
    }
    if source.is_some_and(|source| snapshot.files.iter().any(|file| file.path == source)) {
        return Err("The original rename path has its own changes. Review the files in a terminal.".into());
    }
    let destructive = matches!(action, FileOperation::Discard(..) | FileOperation::Stash(..));
    if destructive && file.status == "conflicted" {
        return Err("Resolve this file's conflicts before discarding or stashing it.".into());
    }
    let root = &snapshot.root;
    if matches!(action, FileOperation::Ignore) {
        if file.status != "untracked" { return Err("Only untracked files can be ignored".into()); }
        ignore(root, path)?;
        return Ok("Added an exact file rule to .gitignore".into());
    }
    let head = if snapshot.base == "HEAD" && destructive {
        let output = local(root, &["rev-parse", "--verify", "HEAD^{commit}"], "read HEAD").await?;
        Some(object_id(&output)?.to_owned())
    } else { None };
    let pair = [source.unwrap_or(path), path];
    let paths = if source.is_some() { &pair[..] } else { &pair[1..] };
    let mut index_args = vec!["--literal-pathspecs", "ls-files", "--stage", "-z", "--"];
    index_args.extend(paths.iter().copied());
    let index = local(root, &index_args, "inspect the selected index entries").await?;
    let mut entries = Vec::with_capacity(paths.len());
    for &path in paths {
        entries.push(Selected { path, worktree: worktree_file(root, path)?, index: None, head: false });
    }
    if source.is_some() && entries[0].worktree.is_some() {
        return Err("The original rename path is occupied (or aliases the destination). Review both paths in a terminal.".into());
    }
    for record in nul_records(&index) {
        let (header, entry) = split_file_record(&mut entries, record)?;
        if header.starts_with(b"160000 ") { return Err("Submodule changes must be handled in a terminal.".into()); }
        if destructive && !header.ends_with(b" 0") {
            return Err("Resolve this file's conflicts before discarding or stashing it.".into());
        }
        entry.index = Some(record);
    }
    if let Some(head) = &head {
        let mut args = vec!["--literal-pathspecs", "ls-tree", "-z", "--full-tree", head, "--"];
        args.extend(paths.iter().copied());
        let output = local(root, &args, "inspect the selected HEAD entries").await?;
        for record in nul_records(&output) {
            let (header, entry) = split_file_record(&mut entries, record)?;
            if header.starts_with(b"160000 ") || header.starts_with(b"040000 ") {
                return Err("This path is a directory or submodule in HEAD. Handle it in a terminal.".into());
            }
            entry.head = true;
        }
    }
    if matches!(action, FileOperation::Discard(_, true)) && entries[0].head {
        return Err("This path is staged for deletion but also exists untracked. Review both changes in a terminal.".into());
    }
    match action {
        FileOperation::Stage => {
            let mut args = vec!["--literal-pathspecs", "add", "-A", "--"];
            args.extend(entries.iter().filter(|entry| entry.index.is_some() || entry.worktree.is_some()).map(|entry| entry.path));
            if args.len() == 4 { return Err("The selected changes are no longer present".into()); }
            local(root, &args, "stage the selected file").await?;
            Ok("Staged selected changes".into())
        }
        FileOperation::Discard(..) => {
            discard(root, head.as_deref(), &entries).await?;
            Ok("Discarded selected changes".into())
        }
        FileOperation::Stash(_, message) => {
            stash(root, head.as_deref().ok_or("Git requires an initial commit before stashing.")?, &entries, message).await?;
            Ok("Stashed selected changes".into())
        }
        FileOperation::Ignore => unreachable!(),
    }
}

fn nul_records(bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    bytes.split(|byte| *byte == 0).filter(|record| !record.is_empty())
}

fn split_file_record<'data, 'entry, 'path>(
    entries: &'entry mut [Selected<'path>],
    record: &'data [u8],
) -> Result<(&'data [u8], &'entry mut Selected<'path>), String> {
    let tab = record.iter().position(|byte| *byte == b'\t').ok_or("Invalid Git file record")?;
    let entry = entries.iter_mut().find(|entry| entry.path.as_bytes() == &record[tab + 1..])
        .ok_or("The selected path covers other files. Refresh Git status and handle the exact files separately.")?;
    Ok((&record[..tab], entry))
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Also reject junctions (not necessarily reported as symlinks).
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.file_type().is_symlink()
}

fn worktree_file(root: &Path, path: &str) -> Result<Option<Metadata>, String> {
    git_status::validate_path(path)?;
    let mut current = root.to_path_buf();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        current.push(part);
        let metadata = match fs::symlink_metadata(&current) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(format!("Cannot inspect the selected Git file: {error}")),
        };
        if parts.peek().is_some() {
            if is_link(&metadata) || !metadata.is_dir() {
                return Err("A parent of the selected path is a link or is not a directory.".into());
            }
        } else if (metadata.is_file() && !is_link(&metadata)) || metadata.file_type().is_symlink() {
            return Ok(Some(metadata));
        } else {
            return Err("Only individual files and symbolic links can be changed here.".into());
        }
    }
    unreachable!("validated path has at least one component")
}

async fn discard(root: &Path, head: Option<&str>, entries: &[Selected<'_>]) -> Result<(), String> {
    if let Some(head) = head {
        let source = format!("--source={head}");
        let mut args = vec!["--literal-pathspecs", "restore", &source, "--staged", "--worktree",
            "--ignore-skip-worktree-bits", "--no-recurse-submodules", "--"];
        args.extend(entries.iter().filter(|entry| entry.head).map(|entry| entry.path));
        if args.len() > 8 { local(root, &args, "restore selected files from HEAD").await?; }
    }
    // No HEAD entry: remove just this index entry and/or filesystem file, never
    // `clean`, `reset --hard`, or any recursive delete.
    let mut args = vec!["--literal-pathspecs", "rm", "--cached", "--force", "--"];
    args.extend(entries.iter().filter(|entry| !entry.head && entry.index.is_some()).map(|entry| entry.path));
    if args.len() > 5 { local(root, &args, "remove the selected new index entries").await?; }
    for entry in entries.iter().filter(|entry| !entry.head && entry.worktree.is_some()) {
        if worktree_file(root, entry.path)?.is_some() {
            fs::remove_file(root.join(entry.path)).map_err(|error| format!("Cannot remove the selected file: {error}"))?;
        }
    }
    Ok(())
}

async fn stash(root: &Path, head: &str, entries: &[Selected<'_>], message: Option<&str>) -> Result<(), String> {
    // A recreated index deletion needs both an index deletion and an untracked
    // file at the same name. Normal stash application cannot restore both.
    if entries.iter().any(|entry| entry.head && entry.index.is_none() && entry.worktree.is_some()) {
        return Err("This file is staged for deletion and also exists untracked. Move or stage the untracked copy before stashing.".into());
    }
    let message = message.map(str::trim).filter(|message| !message.is_empty());
    if message.is_some_and(|message| message.len() > 1024 || message.contains(['\0', '\r', '\n'])) {
        return Err("Use a single-line stash message of up to 1024 bytes.".into());
    }
    let temporary = TemporaryDirectory::create()?;
    let index = temporary.0.join("index");
    let alternate_git = |args: &[&str]| {
        let mut process = command("git", root);
        process.env("GIT_INDEX_FILE", git_path_arg(&index))
            .args(["-c", "core.splitIndex=false", "-c", "core.sparseCheckout=false"]).args(args);
        process
    };
    // Assemble Git's standard stash topology using an isolated index. Even
    // `git stash push -- <path>` would otherwise record all staged changes in
    // the index parent, and its cleanup can fail for staged rename sources.
    checked(alternate_git(&["read-tree", head]), "prepare the isolated stash index", None).await?;
    let mut index_info = Vec::new();
    let null = "0".repeat(head.len());
    for entry in entries {
        if entry.head {
            write!(index_info, "0 {null}\t{}\0", entry.path).expect("writing into a Vec cannot fail");
        }
        if let Some(record) = entry.index {
            index_info.extend(record);
            index_info.push(0);
        }
    }
    let mut new_staged = vec!["--literal-pathspecs", "diff", "--cached", "--ita-invisible-in-index", "--name-only", "-z", head, "--"];
    new_staged.extend(entries.iter().filter(|entry| !entry.head && entry.index.is_some()).map(|entry| entry.path));
    if new_staged.len() > 8 {
        let staged = local(root, &new_staged, "verify newly staged files").await?;
        if nul_records(&staged).count() != new_staged.len() - 8 {
            return Err("Finish staging the intent-to-add file before stashing it.".into());
        }
    }
    if !index_info.is_empty() {
        checked(alternate_git(&["update-index", "-z", "--index-info"]), "copy the selected index entries into the stash",
            Some(&index_info)).await?;
    }
    let index_tree = checked(alternate_git(&["write-tree"]), "record the selected index changes", None).await?;
    let index_commit = stash_commit(root, object_id(&index_tree)?, &[head], "Index before desktop stash").await?;

    let mut add = vec!["--literal-pathspecs", "add", "--all", "--"];
    add.extend(entries.iter().filter(|entry| entry.index.is_some()).map(|entry| entry.path));
    if add.len() > 4 {
        checked(alternate_git(&add), "record the selected worktree files", None).await?;
    }
    let worktree = checked(alternate_git(&["write-tree"]), "record the selected worktree changes", None).await?;
    add.truncate(4);
    add.extend(entries.iter().filter(|entry| entry.index.is_none() && !entry.head && entry.worktree.is_some())
        .map(|entry| entry.path));
    let untracked = if add.len() > 4 {
        checked(alternate_git(&["read-tree", "--empty"]), "prepare the untracked stash tree", None).await?;
        checked(alternate_git(&add), "record the selected untracked file", None).await?;
        let tree = checked(alternate_git(&["write-tree"]), "record the untracked stash tree", None).await?;
        Some(stash_commit(root, object_id(&tree)?, &[], "Untracked files before desktop stash").await?)
    } else {
        None
    };
    let mut parents = vec![head, index_commit.as_str()];
    parents.extend(untracked.as_deref());
    let message = message.unwrap_or("Stash from the desktop inspector");
    let stash = stash_commit(root, object_id(&worktree)?, &parents, message).await?;
    local(root, &["-c", "user.name=git stash", "-c", "user.email=git@stash",
        "stash", "store", "--message", message, &stash], "save the selected stash").await?;

    // Store the recoverable stash before modifying the real index/worktree.
    // Avoid dropping new edits if an external Git client or editor raced it.
    let cleanup = async {
        let current_head = local(root, &["rev-parse", "--verify", "HEAD^{commit}"], "read HEAD").await?;
        let mut args = vec!["--literal-pathspecs", "ls-files", "--stage", "-z", "--"];
        args.extend(entries.iter().map(|entry| entry.path));
        let current_index = local(root, &args, "recheck the selected index entries").await?;
        let original_index: Vec<_> = entries.iter().filter_map(|entry| entry.index).collect();
        if object_id(&current_head)? != head || nul_records(&current_index).count() != original_index.len()
            || nul_records(&current_index).any(|record| !original_index.contains(&record))
        {
            return Err("HEAD or the selected index entries changed while stashing.".into());
        }
        for entry in entries {
            let current = worktree_file(root, entry.path)?;
            let unchanged = match (&entry.worktree, &current) {
                (None, None) => true,
                (Some(before), Some(after)) => {
                    before.file_type() == after.file_type() && before.len() == after.len()
                        && before.modified().ok() == after.modified().ok()
                }
                _ => false,
            };
            if !unchanged { return Err("A selected file changed while stashing.".into()); }
        }
        discard(root, Some(head), entries).await
    };
    cleanup.await.map_err(|error| format!("The stash was saved, but cleanup did not complete. {error}"))
}

async fn checked(process: Command, action: &str, input: Option<&[u8]>) -> Result<Vec<u8>, String> {
    let output = execute(process, "Git stash", LOCAL, input).await?;
    if !output.status.success() { return Err(local_error(action, &output)); }
    Ok(output.stdout)
}

async fn stash_commit(root: &Path, tree: &str, parents: &[&str], message: &str) -> Result<String, String> {
    // These plumbing commits are local stash internals, using the same
    // fallback identity Git uses when no commit identity is configured.
    let mut args = vec!["-c", "user.name=git stash", "-c", "user.email=git@stash",
        "-c", "commit.gpgsign=false", "commit-tree", tree, "-m", message];
    for parent in parents { args.extend(["-p", *parent]); }
    let output = local(root, &args, "record a stash commit").await?;
    Ok(object_id(&output)?.to_owned())
}

static NONCE: AtomicU64 = AtomicU64::new(0);

fn nonce() -> String {
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    let serial = NONCE.fetch_add(1, Ordering::Relaxed);
    format!("{}-{time}-{serial}", std::process::id())
}

struct TemporaryDirectory(PathBuf);

impl TemporaryDirectory {
    fn create() -> Result<Self, String> {
        let path = std::env::temp_dir().join(format!("ompd-git-{}", nonce()));
        #[cfg(unix)]
        let created = {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&path)
        };
        #[cfg(windows)]
        let created = fs::create_dir(&path);
        created.map_err(|error| format!("Cannot create a temporary Git index directory: {error}"))?;
        Ok(Self(path))
    }
}

impl Drop for TemporaryDirectory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn ignore(root: &Path, path: &str) -> Result<(), String> {
    if path.contains(['\r', '\n']) { return Err("File names containing a newline cannot be represented in .gitignore.".into()); }
    if path.eq_ignore_ascii_case(".gitignore") {
        return Err("Cannot ignore the root .gitignore file using itself.".into());
    }
    if !worktree_file(root, path)?.is_some_and(|metadata| metadata.is_file() && !is_link(&metadata)) {
        return Err("Only an existing regular untracked file can be ignored.".into());
    }
    let ignore_path = root.join(".gitignore");
    match fs::symlink_metadata(&ignore_path) {
        Ok(metadata) if !metadata.is_file() || is_link(&metadata) => {
            return Err("The root .gitignore must be a regular file, not a link.".into());
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Cannot inspect the root .gitignore: {error}")),
    }
    let mut open = OpenOptions::new();
    open.read(true).append(true).create(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        open.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        open.custom_flags(0x0020_0000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let mut file = open.open(&ignore_path).map_err(|error| format!("Cannot open the root .gitignore: {error}"))?;
    let mut append = || -> io::Result<()> {
        let metadata = file.metadata()?;
        if !metadata.is_file() || is_link(&metadata) {
            return Err(io::Error::other("the root .gitignore is not a regular file"));
        }
        let mut rule = Vec::with_capacity(path.len() + 3);
        if metadata.len() > 0 {
            file.seek(SeekFrom::End(-1))?;
            let mut last = [0];
            file.read_exact(&mut last)?;
            if last[0] != b'\n' { rule.push(b'\n'); }
        }
        rule.push(b'/');
        for byte in path.bytes() {
            if matches!(byte, b'\\' | b'*' | b'?' | b'[' | b']' | b' ') { rule.push(b'\\'); }
            rule.push(byte);
        }
        rule.push(b'\n');
        file.write_all(&rule)
    };
    append().map_err(|error| format!("Cannot update the root .gitignore: {error}"))
}

#[cfg(test)]
mod tests;
