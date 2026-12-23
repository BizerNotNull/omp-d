use crate::config_file::{read, save};
use serde::{Deserialize, Serialize};
use std::collections::{HashSet, hash_map::DefaultHasher};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;
use yaml_serde::{Mapping, Value};

static WRITE_LOCK: Mutex<()> = Mutex::const_new(());
const INVALID: &str = "Unsupported models.yml structure. Check providers and model fields.";

#[derive(Serialize)]
pub(crate) struct File {
    path: PathBuf,
    revision: String,
    providers: Vec<Provider>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Provider {
    original: Option<String>,
    id: String,
    base_url: Option<String>,
    api: Option<String>,
    auth: Option<String>,
    #[serde(skip_serializing)]
    api_key: Option<String>,
    #[serde(skip_deserializing)]
    has_key: bool,
    models: Vec<Model>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    original: Option<usize>,
    id: String,
    name: Option<String>,
    context_window: Option<u64>,
    max_tokens: Option<u64>,
    reasoning: Option<bool>,
    input: Option<Vec<String>>,
}

fn load(dir: &Path) -> Result<(PathBuf, Option<String>, Value), String> {
    let mut path = dir.join("models.yml");
    if !path.exists() {
        if dir.join("models.yaml").exists() {
            path = dir.join("models.yaml");
        } else if dir.join("models.json").exists() {
            return Err("Start omp to migrate models.json before editing models.yml.".into());
        }
    }
    let content = read(&path).map_err(|e| e.to_string())?;
    let text = content.as_deref().unwrap_or_default();
    let mut doc: Value = if text
        .lines()
        .all(|line| line.trim().is_empty() || line.trim_start().starts_with('#'))
    {
        Mapping::new().into()
    } else {
        yaml_serde::from_str(text).map_err(|e| match e.location() {
            Some(at) => format!(
                "Invalid YAML at line {}, column {}.",
                at.line(),
                at.column()
            ),
            None => "Invalid YAML in model configuration.".into(),
        })?
    };
    let root = doc.as_mapping_mut().ok_or(INVALID)?;
    if !root.contains_key("providers") {
        root.insert("providers".into(), Mapping::new().into());
    }
    Ok((path, content, doc))
}

fn revision(path: &Path, content: Option<&str>) -> String {
    let mut hash = DefaultHasher::new();
    (path, content).hash(&mut hash);
    hash.finish().to_string()
}

fn text(value: &Value, field: &str) -> Result<Option<String>, String> {
    value
        .get(field)
        .map(|v| {
            v.as_str()
                .map(str::to_owned)
                .ok_or_else(|| INVALID.to_owned())
        })
        .transpose()
}

fn project(path: PathBuf, content: Option<&str>, doc: &Value) -> Result<File, String> {
    let mut providers = Vec::new();
    for (key, value) in doc["providers"].as_mapping().ok_or(INVALID)? {
        let id = key.as_str().ok_or(INVALID)?.to_owned();
        if !value.is_mapping() {
            return Err(INVALID.into());
        }
        let mut models: Vec<Model> = match value.get("models") {
            Some(list) => yaml_serde::from_value(list.clone()).map_err(|_| INVALID)?,
            None => Vec::new(),
        };
        for (i, model) in models.iter_mut().enumerate() {
            model.original = Some(i);
        }
        providers.push(Provider {
            original: Some(id.clone()),
            id,
            models,
            base_url: text(value, "baseUrl")?,
            api: text(value, "api")?,
            auth: text(value, "auth")?,
            api_key: None,
            has_key: value.get("apiKey").is_some(),
        });
    }
    Ok(File {
        revision: revision(&path, content),
        path,
        providers,
    })
}

fn set(map: &mut Mapping, key: &str, value: Option<impl Into<Value>>) {
    if let Some(value) = value {
        map.insert(key.into(), value.into());
    } else {
        map.remove(key);
    }
}

fn merge(doc: &mut Value, providers: Vec<Provider>) -> Result<(), String> {
    let old = doc["providers"].as_mapping_mut().ok_or(INVALID)?;
    let mut next = Mapping::new();
    for p in providers {
        let id = p.id.trim();
        if id.is_empty() || id.contains('/') || next.contains_key(id) {
            return Err("Enter unique provider IDs without slashes.".into());
        }
        let mut entry = match p.original {
            Some(key) => old.remove(key.as_str()).ok_or(INVALID)?,
            None if p.models.is_empty() => return Err("Add a model to the new provider.".into()),
            None => Mapping::new().into(),
        };
        let map = entry.as_mapping_mut().ok_or(INVALID)?;
        let auth_changed = map.get("auth").and_then(Value::as_str) != p.auth.as_deref();
        if matches!(p.auth.as_deref(), Some("none" | "oauth")) {
            if auth_changed {
                map.remove("apiKey");
            }
        } else if let Some(key) = p.api_key {
            if key.trim().starts_with('!') {
                return Err("Use a key or environment variable, not a shell command.".into());
            }
            set(map, "apiKey", Some(key.trim()).filter(|s| !s.is_empty()));
        }
        if !p.models.is_empty()
            && !matches!(p.auth.as_deref(), Some("none" | "oauth"))
            && !map.contains_key("apiKey")
        {
            return Err(format!(
                "{id}: enter an API key or choose another authentication method."
            ));
        }
        if let Some(url) = &p.base_url {
            if !tauri::Url::parse(url)
                .is_ok_and(|u| matches!(u.scheme(), "http" | "https") && u.has_host())
            {
                return Err(format!("{id}: enter an HTTP or HTTPS base URL."));
            }
        }
        set(map, "baseUrl", p.base_url);
        set(map, "api", p.api);
        set(map, "auth", p.auth);
        let mut originals = match map.remove("models") {
            Some(Value::Sequence(list)) => list,
            None => vec![],
            _ => return Err(INVALID.into()),
        };
        let mut models = Vec::new();
        let mut ids = HashSet::new();
        for m in p.models {
            let model_id = m.id.trim();
            if model_id.is_empty() || !ids.insert(model_id.to_owned()) {
                return Err(format!("{id}: enter unique model IDs."));
            }
            let mut model = match m.original {
                Some(i) => std::mem::take(originals.get_mut(i).ok_or(INVALID)?),
                None => Mapping::new().into(),
            };
            let fields = model.as_mapping_mut().ok_or(INVALID)?;
            if !map.contains_key("baseUrl") && !fields.contains_key("baseUrl") {
                return Err(format!("{id}: enter a base URL."));
            }
            if !map.contains_key("api") && !map.contains_key("type") && !fields.contains_key("api")
            {
                return Err(format!("{id}: select an API."));
            }
            if m.context_window == Some(0) || m.max_tokens == Some(0) {
                return Err("Token limits must be positive.".into());
            }
            set(fields, "id", Some(model_id));
            set(fields, "name", m.name);
            set(fields, "contextWindow", m.context_window);
            set(fields, "maxTokens", m.max_tokens);
            set(fields, "reasoning", m.reasoning);
            set(
                fields,
                "input",
                m.input
                    .map(|items| Value::Sequence(items.into_iter().map(Value::String).collect())),
            );
            models.push(model);
        }
        if !models.is_empty() {
            map.insert("models".into(), Value::Sequence(models));
        }
        next.insert(id.into(), entry);
    }
    *old = next;
    Ok(())
}

fn write(dir: &Path, expected: String, providers: Vec<Provider>) -> Result<File, String> {
    let (path, content, mut doc) = load(dir)?;
    if revision(&path, content.as_deref()) != expected {
        return Err("File changed on disk. Reload before saving.".into());
    }
    merge(&mut doc, providers)?;
    let output = yaml_serde::to_string(&doc).map_err(|_| INVALID)?;
    let result = project(path, Some(&output), &doc)?;
    save(&result.path, content.as_deref(), &output).map_err(|e| e.to_string())?;
    Ok(result)
}

#[tauri::command]
pub(crate) async fn read_model_providers() -> Result<File, String> {
    tokio::task::spawn_blocking(|| {
        let (path, content, doc) = load(&crate::sessions::agent_dir())?;
        project(path, content.as_deref(), &doc)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn write_model_providers(
    expected: String,
    providers: Vec<Provider>,
) -> Result<File, String> {
    tokio::task::spawn_blocking(move || {
        let _guard = WRITE_LOCK.blocking_lock();
        write(&crate::sessions::agent_dir(), expected, providers)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn edits_preserve_private_and_advanced_fields_after_removal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("models.yaml");
        fs::write(&path, "other: 42\nproviders:\n  lab:\n    api: openai-completions\n    baseUrl: https://example.org/v1\n    apiKey: PRIVATE\n    headers: {X-Key: PRIVATE}\n    models:\n      - id: first\n      - id: second\n        compat: {supportsStore: false}\n").unwrap();
        let (path, content, doc) = load(dir.path()).unwrap();
        let mut file = project(path, content.as_deref(), &doc).unwrap();
        assert!(!serde_json::to_string(&file).unwrap().contains("PRIVATE"));
        file.providers[0].models.remove(0);
        file.providers[0].models[0].id = "renamed".into();
        let saved = write(dir.path(), file.revision, file.providers).unwrap();
        let (_, _, after) = load(dir.path()).unwrap();
        assert_eq!(after["other"], 42);
        let p = &after["providers"]["lab"];
        assert_eq!(p["apiKey"], "PRIVATE");
        assert_eq!(p["headers"]["X-Key"], "PRIVATE");
        assert_eq!(p["models"][0]["compat"]["supportsStore"], false);
        assert_eq!(p["models"][0]["id"], "renamed");
        fs::write(&saved.path, "external: true").unwrap();
        assert!(write(dir.path(), saved.revision, vec![]).is_err());
        assert_eq!(fs::read_to_string(saved.path).unwrap(), "external: true");
    }

    #[test]
    fn rejects_duplicates_and_invalid_yaml_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let (path, _, _) = load(dir.path()).unwrap();
        let providers = serde_json::from_str(r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","models":[{"id":"a"},{"id":"a"}]}]"#).unwrap();
        assert!(
            write(dir.path(), revision(&path, None), providers)
                .is_err_and(|e| e.contains("unique model"))
        );
        assert!(!path.exists());
        fs::write(&path, "providers: [PRIVATE").unwrap();
        assert!(!load(dir.path()).unwrap_err().contains("PRIVATE"));
    }
}
