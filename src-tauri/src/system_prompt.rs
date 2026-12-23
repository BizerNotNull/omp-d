use std::path::PathBuf;
use crate::config_file::{read, save};

use serde::Serialize;
use tokio::sync::Mutex;

static WRITE_LOCK: Mutex<()> = Mutex::const_new(());

#[derive(Serialize)]
pub(crate) struct PromptFile {
    path: PathBuf,
    content: Option<String>,
}

fn prompt_path() -> PathBuf {
    crate::sessions::agent_dir().join("APPEND_SYSTEM.md")
}

#[tauri::command]
pub(crate) async fn read_system_prompt() -> Result<PromptFile, String> {
    tokio::task::spawn_blocking(|| {
        let path = prompt_path();
        let content = read(&path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?;
        Ok(PromptFile { path, content })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn write_system_prompt(expected: Option<String>, content: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let _guard = WRITE_LOCK.blocking_lock();
        let path = prompt_path();
        save(&path, expected.as_deref(), &content)
            .map_err(|e| format!("Cannot save {}: {e}", path.display()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn creates_updates_and_clears_prompt_without_trimming() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("agent/APPEND_SYSTEM.md");
        assert_eq!(read(&path).unwrap(), None);
        let text = "# 规则\r\n  你好  \r\n";
        save(&path, None, text).unwrap();
        assert_eq!(read(&path).unwrap().as_deref(), Some(text));
        save(&path, Some(text), "").unwrap();
        assert_eq!(read(&path).unwrap().as_deref(), Some(""));
    }

    #[test]
    fn stale_draft_cannot_replace_external_changes() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("APPEND_SYSTEM.md");
        fs::write(&path, "external").unwrap();
        assert!(save(&path, None, "draft").is_err());
        assert!(save(&path, Some("old"), "draft").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "external");
    }
}
