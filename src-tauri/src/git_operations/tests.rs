use super::*;

fn path_text(path: &Path) -> &str { path.to_str().unwrap() }

async fn test_git(root: &Path, args: &[&str]) -> String {
    let result = local(root, args, "prepare test Git state").await.unwrap();
    String::from_utf8(result).unwrap()
}

async fn configure(root: &Path) {
    for (key, value) in [
        ("user.name", "Desktop Test"), ("user.email", "test@example.invalid"),
        ("commit.gpgsign", "false"), ("tag.gpgsign", "false"), ("core.autocrlf", "false"),
        ("core.hooksPath", ".git/desktop-test-no-hooks"),
    ] {
        test_git(root, &["config", "--local", key, value]).await;
    }
}

async fn init(root: &Path) {
    test_git(root, &["init", "-q", "--initial-branch=main"]).await;
    configure(root).await;
}

async fn save(root: &Path, message: &str) {
    test_git(root, &["add", "-A"]).await;
    test_git(root, &["commit", "-qm", message]).await;
}

fn file(root: &Path, name: &str, content: &str) {
    fs::write(root.join(name), content).unwrap();
}

async fn apply(root: &Path, operation: Operation) -> Result<String, String> {
    run(path_text(root), operation, "omp", None).await
}

fn discard_operation(path: &str, source: Option<&str>, untracked: bool) -> Operation {
    Operation::Discard { path: path.into(), source: source.map(str::to_owned), untracked }
}

#[tokio::test]
async fn stage_and_discard_literal_paths_on_unborn_branch_and_refresh_alias() {
    let temp = TemporaryDirectory::create().unwrap();
    let root = &temp.0;
    let alias = root.join("nested");
    fs::create_dir(&alias).unwrap();
    init(root).await;
    file(root, "a[1].txt", "selected\n");
    file(root, "a1.txt", "unrelated\n");
    assert_eq!(git_status::status(path_text(&alias).into()).await.unwrap().unwrap().untracked, 2);
    apply(root, Operation::Stage { path: "a[1].txt".into() }).await.unwrap();
    assert_eq!(test_git(root, &["ls-files"]).await.trim_end(), "a[1].txt");
    assert_eq!(git_status::status(path_text(&alias).into()).await.unwrap().unwrap().staged, 1);
    assert!(apply(root, discard_operation("a[1].txt", None, true)).await.is_err());
    apply(root, discard_operation("a[1].txt", None, false)).await.unwrap();
    assert!(!root.join("a[1].txt").exists());
    assert_eq!(test_git(root, &["ls-files"]).await, "");
    assert_eq!(fs::read_to_string(root.join("a1.txt")).unwrap(), "unrelated\n");
}

#[tokio::test]
async fn discard_restores_both_layers_and_rename_but_refuses_replaced_directories() {
    let temp = TemporaryDirectory::create().unwrap();
    let root = &temp.0;
    init(root).await;
    file(root, "old", "rename base\n");
    file(root, "changed", "original\n");
    file(root, "directory", "original\n");
    save(root, "seed").await;
    test_git(root, &["mv", "old", "new"]).await;
    file(root, "changed", "staged edit\n");
    test_git(root, &["add", "changed"]).await;
    file(root, "changed", "unstaged edit\n");
    assert!(apply(root, discard_operation("new", None, false)).await.is_err());
    apply(root, discard_operation("new", Some("old"), false)).await.unwrap();
    assert_eq!(fs::read_to_string(root.join("old")).unwrap(), "rename base\n");
    assert!(!root.join("new").exists());
    apply(root, discard_operation("changed", None, false)).await.unwrap();
    assert_eq!(test_git(root, &["show", ":changed"]).await, "original\n");
    assert_eq!(fs::read_to_string(root.join("changed")).unwrap(), "original\n");
    fs::remove_file(root.join("directory")).unwrap();
    fs::create_dir(root.join("directory")).unwrap();
    file(root, "directory/keep", "untracked\n");
    assert!(apply(root, discard_operation("directory", None, false)).await.is_err());
    assert_eq!(fs::read_to_string(root.join("directory/keep")).unwrap(), "untracked\n");
    file(root, "new untracked", "remove only this file\n");
    apply(root, discard_operation("new untracked", None, true)).await.unwrap();
    assert!(!root.join("new untracked").exists());
}

#[tokio::test]
async fn stash_preserves_unrelated_index_entries_and_stashes_untracked_only_when_selected() {
    let temp = TemporaryDirectory::create().unwrap();
    let root = &temp.0;
    init(root).await;
    file(root, "selected", "base selected\n");
    file(root, "unrelated", "base unrelated\n");
    file(root, "rename old", "rename base\n");
    save(root, "seed").await;
    file(root, "unrelated", "staged unrelated\n");
    file(root, "selected", "staged selected\n");
    test_git(root, &["add", "selected", "unrelated"]).await;
    file(root, "selected", "unstaged selected\n");
    file(root, "one[0]", "chosen untracked\n");
    file(root, "one0", "unrelated untracked\n");
    apply(root, Operation::Stash { path: "selected".into(), source: None, message: Some("selected label".into()) }).await.unwrap();
    assert_eq!(test_git(root, &["show", "stash@{0}^2:selected"]).await, "staged selected\n");
    assert_eq!(test_git(root, &["show", "stash@{0}:selected"]).await, "unstaged selected\n");
    assert_eq!(test_git(root, &["show", "stash@{0}^2:unrelated"]).await, "base unrelated\n");
    assert_eq!(test_git(root, &["show", ":unrelated"]).await, "staged unrelated\n");
    assert_eq!(test_git(root, &["show", ":selected"]).await, "base selected\n");
    assert_eq!(fs::read_to_string(root.join("selected")).unwrap(), "base selected\n");
    assert!(test_git(root, &["stash", "list"]).await.contains("selected label"));
    apply(root, Operation::Stash { path: "one[0]".into(), source: None, message: None }).await.unwrap();
    assert_eq!(test_git(root, &["show", "stash@{0}^3:one[0]"]).await, "chosen untracked\n");
    assert!(!root.join("one[0]").exists());
    assert!(root.join("one0").exists());
    assert_eq!(test_git(root, &["diff", "--cached", "--name-only"]).await.trim_end(), "unrelated");
    test_git(root, &["mv", "rename old", "rename new"]).await;
    assert!(apply(root, Operation::Stash { path: "rename new".into(), source: None, message: None }).await.is_err());
    apply(root, Operation::Stash { path: "rename new".into(), source: Some("rename old".into()), message: None }).await.unwrap();
    assert_eq!(fs::read_to_string(root.join("rename old")).unwrap(), "rename base\n");
    assert!(!root.join("rename new").exists());
    // Git's own stash apply --index requires a clean index. Restore in a
    // second worktree so the original staged change stays untouched.
    let restore = TemporaryDirectory::create().unwrap();
    let restored = restore.0.join("restored");
    test_git(root, &["worktree", "add", "--detach", path_text(&restored), "HEAD"]).await;
    test_git(&restored, &["stash", "apply", "--index"]).await;
    assert_eq!(fs::read_to_string(restored.join("rename new")).unwrap(), "rename base\n");
    assert!(!restored.join("rename old").exists());
    assert_eq!(test_git(&restored, &["diff", "--cached", "--name-status", "-M"]).await,
        "R100\trename old\trename new\n");
    assert_eq!(test_git(root, &["show", ":unrelated"]).await, "staged unrelated\n");
}

#[tokio::test]
async fn ignore_appends_root_exact_rule_and_keeps_existing_bytes() {
    let temp = TemporaryDirectory::create().unwrap();
    let root = &temp.0;
    init(root).await;
    file(root, ".gitignore", "# existing without newline");
    fs::create_dir(root.join("child")).unwrap();
    file(root, "child/track[1] me.txt", "selected\n");
    file(root, "child/track1 me.txt", "unrelated\n");
    apply(&root.join("child"), Operation::Ignore { path: "child/track[1] me.txt".into() }).await.unwrap();
    assert_eq!(fs::read_to_string(root.join(".gitignore")).unwrap(),
        "# existing without newline\n/child/track\\[1\\]\\ me.txt\n");
    assert!(git(root, &["check-ignore", "--quiet", "--", "child/track[1] me.txt"]).await.unwrap().status.success());
    assert!(!git(root, &["check-ignore", "--quiet", "--", "child/track1 me.txt"]).await.unwrap().status.success());
}

#[tokio::test]
async fn discard_and_stash_do_not_touch_unmerged_index_entries() {
    let temp = TemporaryDirectory::create().unwrap();
    let root = &temp.0;
    init(root).await;
    file(root, "conflict", "original\n");
    save(root, "seed").await;
    test_git(root, &["switch", "-qc", "another"]).await;
    file(root, "conflict", "another branch\n");
    save(root, "another").await;
    test_git(root, &["switch", "-q", "main"]).await;
    file(root, "conflict", "main branch\n");
    save(root, "main").await;
    assert!(!git(root, &["merge", "another"]).await.unwrap().status.success());
    let content = fs::read(root.join("conflict")).unwrap();
    let stages = test_git(root, &["ls-files", "--unmerged"]).await;
    assert!(!stages.is_empty());
    assert!(apply(root, discard_operation("conflict", None, false)).await.is_err());
    assert!(apply(root, Operation::Stash { path: "conflict".into(), source: None, message: None }).await.is_err());
    assert_eq!(fs::read(root.join("conflict")).unwrap(), content);
    assert_eq!(test_git(root, &["ls-files", "--unmerged"]).await, stages);
}

#[tokio::test]
async fn clone_fetch_checkout_pull_and_push_pin_the_confirmed_local_remote() {
    let temp = TemporaryDirectory::create().unwrap();
    let root = &temp.0;
    let origin = root.join("origin");
    let other = root.join("other");
    let clone = root.join("clone");
    for repo in [&origin, &other] {
        fs::create_dir(repo).unwrap();
        test_git(repo, &["init", "--bare", "-q", "--initial-branch=main"]).await;
    }
    let seed = root.join("seed");
    fs::create_dir(&seed).unwrap();
    init(&seed).await;
    // The clone must check out LF even when the host enables core.autocrlf.
    file(&seed, ".gitattributes", "* text eol=lf\n");
    file(&seed, "file", "seed\n");
    save(&seed, "seed").await;
    test_git(&seed, &["remote", "add", "origin", path_text(&origin)]).await;
    test_git(&seed, &["push", "-qu", "origin", "main"]).await;
    apply(root, Operation::Clone { source: path_text(&origin).into(), destination: path_text(&clone).into() }).await.unwrap();
    configure(&clone).await;
    test_git(&seed, &["branch", "topic"]).await;
    file(&seed, "file", "remote change\n");
    file(&seed, "private", "new remote file\n");
    save(&seed, "remote change").await;
    test_git(&seed, &["push", "-q", "origin", "main", "topic"]).await;
    apply(&clone, Operation::Fetch).await.unwrap();
    let options_before = options(path_text(&clone)).await.unwrap();
    assert!(options_before.branches.iter().any(|branch| branch == "refs/remotes/origin/topic"));
    assert!(!options_before.branches.iter().any(|branch| branch == "refs/remotes/origin/HEAD"));
    apply(&clone, Operation::Checkout { branch: "refs/remotes/origin/topic".into() }).await.unwrap();
    apply(&clone, Operation::Checkout { branch: "refs/heads/main".into() }).await.unwrap();
    fs::create_dir_all(clone.join(".git/info")).unwrap();
    file(&clone, ".git/info/exclude", "/private\n");
    file(&clone, "private", "ignored local bytes\n");
    assert!(apply(&clone, Operation::Pull).await.is_err());
    assert_eq!(fs::read_to_string(clone.join("private")).unwrap(), "ignored local bytes\n");
    fs::remove_file(clone.join("private")).unwrap();
    apply(&clone, Operation::Pull).await.unwrap();
    assert_eq!(fs::read_to_string(clone.join("file")).unwrap(), "remote change\n");
    file(&clone, "file", "local change\n");
    save(&clone, "local change").await;
    let confirmed = options_before.upstream.unwrap();
    test_git(&clone, &["remote", "set-url", "--push", "origin", path_text(&other)]).await;
    assert!(apply(&clone, Operation::Push { upstream: confirmed }).await.unwrap_err().contains("changed"));
    assert_eq!(test_git(&other, &["--git-dir", ".", "for-each-ref"]).await, "");
    test_git(&clone, &["remote", "set-url", "--push", "origin", path_text(&origin)]).await;
    test_git(&clone, &["config", "push.followTags", "true"]).await;
    test_git(&clone, &["tag", "-a", "local-tag", "-m", "must not push"]).await;
    let confirmed = options(path_text(&clone)).await.unwrap().upstream.unwrap();
    apply(&clone, Operation::Push { upstream: confirmed }).await.unwrap();
    assert_eq!(test_git(&origin, &["--git-dir", ".", "show", "main:file"]).await, "local change\n");
    assert_eq!(test_git(&origin, &["--git-dir", ".", "tag"]).await, "");
    test_git(&clone, &["remote", "set-url", "--push", "origin", "https://alice:private@example.invalid/project"]).await;
    assert!(options(path_text(&clone)).await.unwrap().upstream.is_none());
}
