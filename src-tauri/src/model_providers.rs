use crate::config_file::{read, save};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as Json};
use std::collections::{HashSet, hash_map::DefaultHasher};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use tokio::sync::Mutex;
use yaml_serde::{Mapping, Value};

static WRITE_LOCK: Mutex<()> = Mutex::const_new(());
const INVALID: &str = "Unsupported models.yml structure. Check providers and model fields.";

const PROVIDER_OPTIONS: &[&str] = &[
    "type",
    "authHeader",
    "disableStrictTools",
    "discovery",
    "transport",
    "guardrailIdentifier",
    "guardrailVersion",
    "guardrailTrace",
    "remoteCompaction",
];

const MODEL_OPTIONS: &[&str] = &[
    "api",
    "kind",
    "baseUrl",
    "thinking",
    "imageInputDecoder",
    "imageCountBudget",
    "tokenizer",
    "supportsTools",
    "cost",
    "promptCache",
    "premiumMultiplier",
    "voice",
    "speechFormats",
    "maxContextWindow",
    "omitMaxOutputTokens",
    "sideTurnCache",
    "preferWebsockets",
    "contextPromotionTarget",
    "compactionModel",
    "remoteCompaction",
    "snapcompactShape",
];

const MODEL_OVERRIDE_OPTIONS: &[&str] = &[
    "api",
    "kind",
    "thinking",
    "imageInputDecoder",
    "imageCountBudget",
    "tokenizer",
    "supportsTools",
    "cost",
    "promptCache",
    "premiumMultiplier",
    "voice",
    "speechFormats",
    "maxContextWindow",
    "omitMaxOutputTokens",
    "sideTurnCache",
    "preferWebsockets",
    "contextPromotionTarget",
    "compactionModel",
    "remoteCompaction",
    "snapcompactShape",
];

const COMPAT_FIELDS: &[&str] = &[
    "supportsStore",
    "supportsDeveloperRole",
    "supportsMultipleSystemMessages",
    "supportsReasoningEffort",
    "reasoningEffortMap",
    "maxTokensField",
    "supportsUsageInStreaming",
    "requiresToolResultName",
    "requiresMistralToolIds",
    "requiresAssistantAfterToolResult",
    "requiresThinkingAsText",
    "reasoningContentField",
    "requiresReasoningContentForToolCalls",
    "allowsSyntheticReasoningContentForToolCalls",
    "requiresAssistantContentForToolCalls",
    "supportsToolChoice",
    "supportsForcedToolChoice",
    "disableReasoningOnForcedToolChoice",
    "disableReasoningOnToolChoice",
    "disableReasoningWithTools",
    "thinkingFormat",
    "reasoningDisableMode",
    "qwenTemplateReasoningEffort",
    "openRouterRouting",
    "vercelGatewayRouting",
    "cacheControlFormat",
    "promptCacheSessionHeader",
    "sessionHeader",
    "supportsStrictMode",
    "toolStrictMode",
    "streamIdleTimeoutMs",
    "streamMarkupHealingPattern",
    "supportsPromptCacheBreakpoints",
    "supportsLongPromptCacheRetention",
    "supportsReasoningParams",
    "supportsReasoningSummary",
    "encryptedReasoningTrace",
    "statefulResponses",
    "alwaysSendMaxTokens",
    "strictResponsesPairing",
    "supportsImageDetailOriginal",
    "supportsConfigurationUpdate",
    "supportsSteering",
    "uncachedInstructions",
    "stripImageInput",
    "neutralizeDeepseekSpecialTokens",
    "supportsContextManagement",
    "supportsNoneToolChoice",
    "supportsEagerToolInputStreaming",
    "allowAnthropicHeaderOverrides",
    "requiresToolResultId",
    "replayUnsignedThinking",
    "bedrockMessagesApi",
    "requiresThinkingPresence",
    "promptCacheMode",
    "promptCacheMinimumTokens",
    "promptCacheMaximumCheckpoints",
    "supportsThinkingBindingControls",
];

const HIDDEN_COMPAT_FIELDS: &[&str] = &["extraBody", "whenThinking"];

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
    #[serde(default)]
    models: Vec<Model>,
    #[serde(default)]
    overrides: Vec<Model>,
    #[serde(default)]
    options: Map<String, Json>,
    #[serde(default)]
    headers: Vec<Header>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    original: Option<usize>,
    #[serde(default)]
    copy_from: Option<usize>,
    id: String,
    name: Option<String>,
    context_window: Option<u64>,
    max_tokens: Option<u64>,
    reasoning: Option<bool>,
    input: Option<Vec<String>>,
    #[serde(default)]
    options: Map<String, Json>,
    #[serde(default)]
    headers: Vec<Header>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    original: Option<String>,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    value: Option<String>,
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

fn uint(value: &Value, field: &str) -> Result<Option<u64>, String> {
    value
        .get(field)
        .map(|v| v.as_u64().ok_or_else(|| INVALID.to_owned()))
        .transpose()
}

fn json(value: &Value) -> Result<Json, String> {
    serde_json::to_value(value).map_err(|_| INVALID.to_owned())
}

fn project_headers(value: &Value) -> Result<Vec<Header>, String> {
    let Some(headers) = value.get("headers") else {
        return Ok(Vec::new());
    };
    let headers = headers.as_mapping().ok_or(INVALID)?;
    headers
        .iter()
        .map(|(key, value)| {
            let name = key.as_str().ok_or(INVALID)?.to_owned();
            if !value.is_string() {
                return Err(INVALID.to_owned());
            }
            Ok(Header {
                original: Some(name.clone()),
                name,
                value: None,
            })
        })
        .collect()
}

fn options_from(value: &Value, keys: &[&str]) -> Result<Map<String, Json>, String> {
    let mut options = Map::new();
    for &key in keys {
        if let Some(field) = value.get(key) {
            options.insert(key.to_owned(), json(field)?);
        }
    }
    if let Some(compat) = value.get("compat") {
        let compat = compat.as_mapping().ok_or(INVALID)?;
        let mut filtered = Map::new();
        for (key, field) in compat {
            let Some(key) = key.as_str() else { continue };
            if COMPAT_FIELDS.contains(&key) {
                filtered.insert(key.to_owned(), json(field)?);
            }
        }
        if !filtered.is_empty() {
            options.insert("compat".into(), Json::Object(filtered));
        }
    }
    Ok(options)
}

fn project_model(
    id: String,
    original: Option<usize>,
    value: &Value,
    overridden: bool,
) -> Result<Model, String> {
    if !value.is_mapping() {
        return Err(INVALID.into());
    }
    Ok(Model {
        original,
        copy_from: None,
        id,
        name: text(value, "name")?,
        context_window: uint(value, "contextWindow")?,
        max_tokens: uint(value, "maxTokens")?,
        reasoning: value
            .get("reasoning")
            .map(|v| v.as_bool().ok_or_else(|| INVALID.to_owned()))
            .transpose()?,
        input: match value.get("input") {
            None => None,
            Some(Value::Sequence(items)) => Some(
                items
                    .iter()
                    .map(|v| {
                        v.as_str()
                            .map(str::to_owned)
                            .ok_or_else(|| INVALID.to_owned())
                    })
                    .collect::<Result<Vec<_>, _>>()?,
            ),
            Some(_) => return Err(INVALID.into()),
        },
        options: options_from(
            value,
            if overridden {
                MODEL_OVERRIDE_OPTIONS
            } else {
                MODEL_OPTIONS
            },
        )?,
        headers: project_headers(value)?,
    })
}

fn project_models(value: &Value) -> Result<Vec<Model>, String> {
    match value.get("models") {
        None => Ok(Vec::new()),
        Some(Value::Sequence(list)) => list
            .iter()
            .enumerate()
            .map(|(index, model)| {
                let id = text(model, "id")?.ok_or(INVALID)?;
                project_model(id, Some(index), model, false)
            })
            .collect(),
        Some(_) => Err(INVALID.into()),
    }
}

fn project_overrides(value: &Value) -> Result<Vec<Model>, String> {
    let Some(list) = value.get("modelOverrides") else {
        return Ok(Vec::new());
    };
    let list = list.as_mapping().ok_or(INVALID)?;
    list.iter()
        .enumerate()
        .map(|(index, (key, model))| {
            let id = key.as_str().ok_or(INVALID)?.to_owned();
            project_model(id, Some(index), model, true)
        })
        .collect()
}

fn project(path: PathBuf, content: Option<&str>, doc: &Value) -> Result<File, String> {
    let mut providers = Vec::new();
    for (key, value) in doc["providers"].as_mapping().ok_or(INVALID)? {
        let id = key.as_str().ok_or(INVALID)?.to_owned();
        if !value.is_mapping() {
            return Err(INVALID.into());
        }
        providers.push(Provider {
            original: Some(id.clone()),
            id,
            base_url: text(value, "baseUrl")?,
            api: text(value, "api")?,
            auth: text(value, "auth")?,
            api_key: None,
            has_key: value.get("apiKey").is_some(),
            models: project_models(value)?,
            overrides: project_overrides(value)?,
            options: options_from(value, PROVIDER_OPTIONS)?,
            headers: project_headers(value)?,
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

fn yaml(value: &Json) -> Result<Value, String> {
    yaml_serde::to_value(value).map_err(|_| INVALID.to_owned())
}

fn apply_options(
    map: &mut Mapping,
    options: &Map<String, Json>,
    keys: &[&str],
) -> Result<(), String> {
    for &key in keys {
        set(map, key, options.get(key).map(yaml).transpose()?);
    }
    apply_compat(map, options)
}

fn apply_compat(map: &mut Mapping, options: &Map<String, Json>) -> Result<(), String> {
    let mut base = match map.remove("compat") {
        Some(Value::Mapping(compat)) => compat,
        Some(_) => return Err(INVALID.into()),
        None => Mapping::new(),
    };
    for key in COMPAT_FIELDS {
        base.remove(*key);
    }
    if let Some(provided) = options.get("compat") {
        let provided = provided
            .as_object()
            .ok_or_else(|| "compat must be a mapping.".to_owned())?;
        for (key, value) in provided {
            if HIDDEN_COMPAT_FIELDS.contains(&key.as_str()) {
                continue;
            }
            if !COMPAT_FIELDS.contains(&key.as_str()) {
                return Err(format!("Unsupported compat field: {key}."));
            }
            base.insert(key.as_str().into(), yaml(value)?);
        }
    }
    if base.is_empty() {
        map.remove("compat");
    } else {
        map.insert("compat".into(), Value::Mapping(base));
    }
    Ok(())
}

fn header_value(value: String) -> Result<Value, String> {
    if value.contains(['\r', '\n']) {
        return Err("Header values cannot contain line breaks.".into());
    }
    Ok(Value::String(value))
}

fn merge_headers(map: &mut Mapping, headers: Vec<Header>) -> Result<(), String> {
    let mut current = match map.remove("headers") {
        Some(Value::Mapping(current)) => current,
        Some(_) => return Err(INVALID.into()),
        None => Mapping::new(),
    };
    let mut next = Mapping::new();
    let mut names = HashSet::new();
    for header in headers {
        let name = header.name.trim();
        if name.is_empty()
            || name.contains(['\r', '\n', ':'])
            || !names.insert(name.to_ascii_lowercase())
        {
            return Err("Enter unique header names.".into());
        }
        let value = match header.original {
            Some(original) => {
                let prior = current.remove(original.as_str()).ok_or(INVALID)?;
                match header.value {
                    Some(value) => header_value(value)?,
                    None => prior,
                }
            }
            None => header_value(
                header
                    .value
                    .ok_or_else(|| "Enter a value for each new header.".to_owned())?,
            )?,
        };
        next.insert(name.to_owned().into(), value);
    }
    if next.is_empty() {
        map.remove("headers");
    } else {
        map.insert("headers".into(), Value::Mapping(next));
    }
    Ok(())
}

fn validate_discovery(value: &Json) -> Result<(), String> {
    let discovery = value
        .as_object()
        .ok_or_else(|| "discovery must be a mapping.".to_owned())?;
    let kind = discovery
        .get("type")
        .and_then(Json::as_str)
        .ok_or_else(|| "discovery needs a type.".to_owned())?;
    const TYPES: [&str; 8] = [
        "ollama",
        "llama.cpp",
        "lm-studio",
        "openai-models-list",
        "proxy",
        "litellm",
        "openrouter",
        "apple-foundation-models",
    ];
    if !TYPES.contains(&kind) {
        return Err(format!("discovery type {kind} is not supported."));
    }
    if let Some(timeout) = discovery.get("timeoutMs") {
        let timeout = timeout.as_f64().unwrap_or_default();
        if !timeout.is_finite() || timeout <= 0.0 {
            return Err("discovery timeoutMs must be a positive number.".into());
        }
    }
    if discovery
        .get("injectV1")
        .is_some_and(|value| value.as_bool().is_none())
    {
        return Err("discovery injectV1 must be true or false.".into());
    }
    if let Some(advertised) = discovery.get("advertisedReasoning") {
        if advertised.as_bool().is_none() {
            return Err("discovery advertisedReasoning must be true or false.".into());
        }
    }
    if discovery.contains_key("injectV1") && kind != "openai-models-list" {
        return Err("discovery injectV1 only applies to openai-models-list.".into());
    }
    if discovery.contains_key("advertisedReasoning")
        && !matches!(kind, "openai-models-list" | "lm-studio" | "proxy")
    {
        return Err("discovery advertisedReasoning only applies to /v1/models listings.".into());
    }
    Ok(())
}

fn validate_max_context_window(value: &Json, context: Option<u64>, id: &str) -> Result<(), String> {
    let max = value
        .as_u64()
        .filter(|value| *value > 0)
        .ok_or_else(|| format!("{id}: maxContextWindow must be a positive integer."))?;
    if let Some(context) = context {
        if max < context {
            return Err(format!(
                "{id}: maxContextWindow must not be smaller than contextWindow."
            ));
        }
    }
    Ok(())
}

fn validate_image_count_budget(value: &Json, id: &str) -> Result<(), String> {
    if value.as_u64().is_none_or(|value| value == 0) {
        return Err(format!(
            "{id}: imageCountBudget must be a positive integer."
        ));
    }
    Ok(())
}

fn validate_cost(value: &Json, complete: bool, id: &str) -> Result<(), String> {
    let cost = value
        .as_object()
        .ok_or_else(|| format!("{id}: cost must be a mapping."))?;
    for field in ["input", "output", "cacheRead", "cacheWrite"] {
        match cost.get(field) {
            Some(value) => {
                if !value
                    .as_f64()
                    .is_some_and(|value| value.is_finite() && value >= 0.0)
                {
                    return Err(format!("{id}: cost {field} must be a non-negative number."));
                }
            }
            None if complete => {
                return Err(format!(
                    "{id}: enter input, output, cache read, and cache write costs."
                ));
            }
            None => {}
        }
    }
    Ok(())
}

fn validate_thinking(value: &Json, id: &str) -> Result<(), String> {
    let thinking = value
        .as_object()
        .ok_or_else(|| format!("{id}: thinking must be a mapping."))?;
    let mode = thinking
        .get("mode")
        .and_then(Json::as_str)
        .ok_or_else(|| format!("{id}: thinking needs a mode."))?;
    const MODES: [&str; 5] = [
        "effort",
        "budget",
        "google-level",
        "anthropic-adaptive",
        "anthropic-budget-effort",
    ];
    if !MODES.contains(&mode) {
        return Err(format!("{id}: thinking mode {mode} is not supported."));
    }
    for field in ["efforts", "levels"] {
        if let Some(value) = thinking.get(field) {
            let Some(items) = value.as_array() else {
                return Err(format!("{id}: thinking {field} must be a list."));
            };
            if items.is_empty() || !items.iter().all(Json::is_string) {
                return Err(format!("{id}: thinking {field} must list effort names."));
            }
        }
    }
    for field in ["minLevel", "maxLevel", "defaultLevel"] {
        if let Some(value) = thinking.get(field) {
            if !value.is_string() {
                return Err(format!("{id}: thinking {field} must be a string."));
            }
        }
    }
    for field in ["supportsDisplay", "requiresEffort"] {
        if thinking
            .get(field)
            .is_some_and(|value| value.as_bool().is_none())
        {
            return Err(format!("{id}: thinking {field} must be true or false."));
        }
    }
    if thinking
        .get("effortMap")
        .is_some_and(|value| !value.is_object())
    {
        return Err(format!("{id}: thinking effortMap must be a mapping."));
    }
    let has_levels = thinking.contains_key("efforts") || thinking.contains_key("levels");
    let has_range = thinking.contains_key("minLevel") && thinking.contains_key("maxLevel");
    if !has_levels && !has_range {
        return Err(format!(
            "{id}: thinking needs efforts (or minLevel and maxLevel)."
        ));
    }
    Ok(())
}

// Snapshot only the requested copies before moving any original out of the list.
fn model_entries(models: &[Model], mut originals: Vec<Value>) -> Result<Vec<Value>, String> {
    let mut entries = Vec::with_capacity(models.len());
    for model in models {
        entries.push(match (model.original, model.copy_from) {
            (None, Some(i)) => originals.get(i).ok_or(INVALID)?.clone(),
            (None, None) => Mapping::new().into(),
            (Some(_), _) => Value::Null,
        });
    }
    for (model, entry) in models.iter().zip(&mut entries) {
        if let Some(i) = model.original {
            *entry = std::mem::take(originals.get_mut(i).ok_or(INVALID)?);
        }
    }
    Ok(entries)
}

fn merge_model(
    model: Model,
    id: &str,
    entry: Value,
    has_base_url: bool,
    has_api: bool,
    overridden: bool,
) -> Result<Value, String> {
    let mut entry = entry;
    let fields = entry.as_mapping_mut().ok_or(INVALID)?;
    if !overridden {
        set(fields, "id", Some(id));
    }
    set(fields, "name", model.name);
    set(fields, "contextWindow", model.context_window);
    set(fields, "maxTokens", model.max_tokens);
    set(fields, "reasoning", model.reasoning);
    set(
        fields,
        "input",
        model
            .input
            .map(|items| Value::Sequence(items.into_iter().map(Value::String).collect())),
    );
    if model.context_window == Some(0) || model.max_tokens == Some(0) {
        return Err("Token limits must be positive.".into());
    }
    if let Some(max) = model.options.get("maxContextWindow") {
        validate_max_context_window(max, model.context_window, id)?;
    }
    if let Some(cost) = model.options.get("cost") {
        validate_cost(cost, !overridden, id)?;
    }
    if let Some(thinking) = model.options.get("thinking") {
        validate_thinking(thinking, id)?;
    }
    if let Some(budget) = model.options.get("imageCountBudget") {
        validate_image_count_budget(budget, id)?;
    }
    apply_options(
        fields,
        &model.options,
        if overridden {
            MODEL_OVERRIDE_OPTIONS
        } else {
            MODEL_OPTIONS
        },
    )?;
    if !overridden {
        if fields
            .get("baseUrl")
            .is_some_and(|url| !url.as_str().is_some_and(valid_url))
        {
            return Err(format!("{id}: enter an HTTP or HTTPS base URL."));
        }
        if !has_base_url && !fields.contains_key("baseUrl") {
            return Err(format!("{id}: enter a base URL."));
        }
        if !has_api && !fields.contains_key("api") {
            return Err(format!("{id}: select an API."));
        }
    }
    merge_headers(fields, model.headers)?;
    Ok(entry)
}

fn merge(doc: &mut Value, providers: Vec<Provider>) -> Result<(), String> {
    let old = doc["providers"].as_mapping_mut().ok_or(INVALID)?;
    let mut next = Mapping::new();
    for provider in providers {
        let id = provider.id.trim();
        if id.is_empty() || id.contains('/') || next.contains_key(id) {
            return Err("Enter unique provider IDs without slashes.".into());
        }
        let discovery_only =
            provider.options.contains_key("discovery") || provider.options.contains_key("type");
        let mut entry = match provider.original.as_deref() {
            Some(key) => old.remove(key).ok_or(INVALID)?,
            None if provider.models.is_empty()
                && provider.overrides.is_empty()
                && !discovery_only =>
            {
                return Err("Add a model to the new provider.".into());
            }
            None => Mapping::new().into(),
        };
        let map = entry.as_mapping_mut().ok_or(INVALID)?;
        if let Some(discovery) = provider.options.get("discovery") {
            validate_discovery(discovery)?;
        }
        let auth_changed = map.get("auth").and_then(Value::as_str) != provider.auth.as_deref();
        if matches!(provider.auth.as_deref(), Some("none" | "oauth")) {
            if auth_changed {
                map.remove("apiKey");
            }
        } else if let Some(key) = provider.api_key {
            if key.trim().starts_with('!') {
                return Err("Use a key or environment variable, not a shell command.".into());
            }
            set(map, "apiKey", Some(key.trim()).filter(|s| !s.is_empty()));
        }
        if !provider.models.is_empty()
            && !matches!(provider.auth.as_deref(), Some("none" | "oauth"))
            && !map.contains_key("apiKey")
        {
            return Err(format!(
                "{id}: enter an API key or choose another authentication method."
            ));
        }
        if let Some(url) = &provider.base_url {
            if !valid_url(url) {
                return Err(format!("{id}: enter an HTTP or HTTPS base URL."));
            }
        }
        set(map, "baseUrl", provider.base_url);
        set(map, "api", provider.api);
        set(map, "auth", provider.auth);
        apply_options(map, &provider.options, PROVIDER_OPTIONS)?;
        let has_base_url = map.contains_key("baseUrl");
        let has_api = map.contains_key("api") || map.contains_key("type");
        merge_headers(map, provider.headers)?;
        let originals = match map.remove("models") {
            Some(Value::Sequence(list)) => list,
            None => vec![],
            _ => return Err(INVALID.into()),
        };
        let entries = model_entries(&provider.models, originals)?;
        let mut models = Vec::with_capacity(entries.len());
        let mut ids = HashSet::new();
        for (model, entry) in provider.models.into_iter().zip(entries) {
            let model_id = model.id.trim().to_owned();
            if model_id.is_empty() || !ids.insert(model_id.clone()) {
                return Err(format!("{id}: enter unique model IDs."));
            }
            models.push(merge_model(
                model,
                &model_id,
                entry,
                has_base_url,
                has_api,
                false,
            )?);
        }
        if !models.is_empty() {
            map.insert("models".into(), Value::Sequence(models));
        }
        let override_originals = match map.remove("modelOverrides") {
            Some(Value::Mapping(overrides)) => {
                overrides.into_iter().map(|(_, value)| value).collect()
            }
            None => vec![],
            _ => return Err(INVALID.into()),
        };
        let entries = model_entries(&provider.overrides, override_originals)?;
        let mut overrides = Mapping::new();
        for (model, entry) in provider.overrides.into_iter().zip(entries) {
            let pattern = model.id.trim().to_owned();
            if pattern.is_empty() || overrides.contains_key(pattern.as_str()) {
                return Err(format!("{id}: enter unique override patterns."));
            }
            let value = merge_model(model, &pattern, entry, false, false, true)?;
            overrides.insert(pattern.into(), value);
        }
        if !overrides.is_empty() {
            map.insert("modelOverrides".into(), Value::Mapping(overrides));
        }
        next.insert(id.into(), entry);
    }
    *old = next;
    Ok(())
}

fn valid_url(url: &str) -> bool {
    tauri::Url::parse(url)
        .is_ok_and(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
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

    fn providers(json: &str) -> Vec<Provider> {
        serde_json::from_str(json).unwrap()
    }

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
        let duplicate_models = serde_json::from_str(r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","models":[{"id":"a"},{"id":"a"}]}]"#).unwrap();
        assert!(
            write(dir.path(), revision(&path, None), duplicate_models)
                .is_err_and(|e| e.contains("unique model"))
        );
        assert!(!path.exists());
        let duplicate_providers = providers(
            r#"[{"id":"lab","options":{"discovery":{"type":"ollama"}}},{"id":"lab","options":{"discovery":{"type":"ollama"}}}]"#,
        );
        assert!(
            write(dir.path(), revision(&path, None), duplicate_providers)
                .is_err_and(|e| e.contains("unique provider"))
        );
        let duplicate_overrides = providers(
            r#"[{"id":"lab","overrides":[{"id":"gpt-*","name":"A"},{"id":"gpt-*","name":"B"}]}]"#,
        );
        assert!(
            write(dir.path(), revision(&path, None), duplicate_overrides)
                .is_err_and(|e| e.contains("unique override"))
        );
        assert!(!path.exists());
        fs::write(&path, "providers: [PRIVATE").unwrap();
        assert!(!load(dir.path()).unwrap_err().contains("PRIVATE"));
    }

    #[test]
    fn exposes_and_round_trips_advanced_options_and_headers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("models.yaml");
        fs::write(&path, "other: 42\nproviders:\n  lab:\n    type: openai\n    api: openai-completions\n    baseUrl: https://example.org/v1\n    apiKey: PRIVATE\n    disableStrictTools: true\n    customFlag: keep\n    headers:\n      X-Key: PRIVATE\n      X-Old: drop\n    models:\n      - id: first\n        contextWindow: 1000\n        maxContextWindow: 2000\n        mystery: 7\n        headers:\n          Authorization: PRIVATE\n        thinking:\n          mode: effort\n          efforts: [low, high]\n        cost: {input: 1, output: 2, cacheRead: 0, cacheWrite: 0}\n        compat:\n          supportsStore: false\n          extraBody: {secret: PRIVATE}\n          whenThinking: {supportsReasoningEffort: true}\n      - id: second\n").unwrap();
        let (path, content, doc) = load(dir.path()).unwrap();
        let mut file = project(path, content.as_deref(), &doc).unwrap();
        let revision = file.revision.clone();
        let exposed = serde_json::to_value(&file).unwrap();
        let text = exposed.to_string();
        assert!(!text.contains("PRIVATE"));
        let provider = &exposed["providers"][0];
        assert_eq!(provider["options"]["disableStrictTools"], true);
        assert_eq!(provider["options"]["type"], "openai");
        assert_eq!(provider["headers"][0]["name"], "X-Key");
        assert!(provider["headers"][0].get("value").is_none());
        let model = &provider["models"][0];
        assert_eq!(model["options"]["thinking"]["mode"], "effort");
        assert_eq!(model["options"]["cost"]["input"], 1);
        assert_eq!(model["options"]["maxContextWindow"], 2000);
        assert!(model["options"]["compat"].get("extraBody").is_none());
        assert!(model["options"]["compat"].get("whenThinking").is_none());
        assert_eq!(model["options"]["compat"]["supportsStore"], false);

        let mut edited = std::mem::take(&mut file.providers);
        let provider = &mut edited[0];
        provider.options.remove("disableStrictTools");
        provider.headers = vec![
            Header {
                original: Some("X-Key".into()),
                name: "X-Renamed".into(),
                value: None,
            },
            Header {
                original: None,
                name: "X-New".into(),
                value: Some("v".into()),
            },
        ];
        let model = &mut provider.models[0];
        model.options.remove("thinking");
        model.options.remove("compat");
        model.headers.clear();
        write(dir.path(), revision, edited).unwrap();
        let (_, _, after) = load(dir.path()).unwrap();
        assert_eq!(after["other"], 42);
        let provider = &after["providers"]["lab"];
        assert_eq!(provider["apiKey"], "PRIVATE");
        assert_eq!(provider["customFlag"], "keep");
        assert_eq!(provider["headers"]["X-Renamed"], "PRIVATE");
        assert_eq!(provider["headers"]["X-New"], "v");
        assert!(provider["headers"].get("X-Key").is_none());
        assert!(provider["headers"].get("X-Old").is_none());
        assert!(provider.get("disableStrictTools").is_none());
        let model = &provider["models"][0];
        assert!(model.get("thinking").is_none());
        assert_eq!(model["mystery"], 7);
        assert!(model.get("headers").is_none());
        assert_eq!(model["compat"]["extraBody"]["secret"], "PRIVATE");
        assert_eq!(
            model["compat"]["whenThinking"]["supportsReasoningEffort"],
            true
        );
        assert!(model["compat"].get("supportsStore").is_none());
    }

    #[test]
    fn supports_discovery_providers_without_models() {
        let dir = tempfile::tempdir().unwrap();
        let providers = providers(
            r#"[{"id":"local","options":{"discovery":{"type":"ollama"}},"models":[],"overrides":[]}]"#,
        );
        let (path, _, _) = load(dir.path()).unwrap();
        let saved = write(dir.path(), revision(&path, None), providers).unwrap();
        assert_eq!(saved.providers[0].models.len(), 0);
        let (_, _, after) = load(dir.path()).unwrap();
        assert_eq!(after["providers"]["local"]["discovery"]["type"], "ollama");
    }

    #[test]
    fn duplicates_models_and_overrides_and_clones_advanced_fields() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("models.yaml");
        fs::write(&path, "providers:\n  lab:\n    auth: none\n    baseUrl: http://localhost\n    api: openai-completions\n    models:\n      - id: base\n        headers: {X-K: PRIVATE}\n        thinking: {mode: effort, efforts: [low]}\n        cost: {input: 1, output: 2, cacheRead: 0, cacheWrite: 0}\n        compat: {supportsStore: true, extraBody: {x: 1}}\n        extra: 9\n").unwrap();
        let (path, content, doc) = load(dir.path()).unwrap();
        let mut file = project(path, content.as_deref(), &doc).unwrap();
        let revision = file.revision;
        let mut models = file.providers.remove(0).models;
        let mut copy = serde_json::to_value(&models[0]).unwrap();
        copy["id"] = "clone".into();
        copy["original"] = Json::Null;
        copy["copyFrom"] = 0.into();
        copy["headers"] = serde_json::json!([]);
        models.push(serde_json::from_value(copy).unwrap());
        models.push(serde_json::from_value(serde_json::json!({"id":"clone2","original":null,"copyFrom":0,"headers":[{"original":"X-K","name":"X-K"}]})).unwrap());
        let provider: Provider = serde_json::from_value(serde_json::json!({
            "id":"lab","original":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions",
            "models": serde_json::to_value(models).unwrap()
        }))
        .unwrap();
        write(dir.path(), revision, vec![provider]).unwrap();
        let (_, _, after) = load(dir.path()).unwrap();
        let models = after["providers"]["lab"]["models"].as_sequence().unwrap();
        assert_eq!(models.len(), 3);
        let clone = &models[1];
        assert_eq!(clone["thinking"]["mode"], "effort");
        assert_eq!(clone["cost"]["output"], 2);
        assert_eq!(clone["compat"]["supportsStore"], true);
        assert_eq!(clone["compat"]["extraBody"]["x"], 1);
        assert_eq!(clone["extra"], 9);
        assert!(clone.get("headers").is_none());

        let shared = &models[2];
        assert!(shared.get("cost").is_none());
        assert_eq!(shared["headers"]["X-K"], "PRIVATE");
    }

    #[test]
    fn writes_overrides_separately_from_models_and_accepts_override_only_providers() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("models.yaml");
        fs::write(&path, "providers:\n  openrouter:\n    apiKey: PRIVATE\n    modelOverrides:\n      zz-*: {name: Z}\n      aa-*: {name: A, cost: {input: 5}, extra: keep}\n").unwrap();
        let (path, content, doc) = load(dir.path()).unwrap();
        let mut file = project(path, content.as_deref(), &doc).unwrap();
        let mut provider = file.providers.remove(0);
        assert_eq!(provider.models.len(), 0);
        assert_eq!(provider.overrides.len(), 2);
        assert_eq!(provider.overrides[0].id, "zz-*");
        assert_eq!(provider.overrides[1].original, Some(1));
        assert_eq!(
            provider.overrides[1].options["cost"]["input"].as_u64(),
            Some(5)
        );
        provider.overrides.reverse();
        let mut overrides = provider.overrides;
        overrides
            .push(serde_json::from_value(serde_json::json!({"id":"new-*","name":"N"})).unwrap());
        provider.overrides = overrides;
        let added: Provider = serde_json::from_value(serde_json::json!({
            "id":"lab","auth":"none","overrides":[{"id":"only-*","name":"Only"}]
        }))
        .unwrap();
        write(dir.path(), file.revision, vec![provider, added]).unwrap();
        let (_, _, after) = load(dir.path()).unwrap();
        let openrouter = &after["providers"]["openrouter"];
        assert_eq!(openrouter["apiKey"], "PRIVATE");
        let overrides = openrouter["modelOverrides"].as_mapping().unwrap();
        let keys: Vec<_> = overrides.keys().map(Value::as_str).collect();
        assert_eq!(keys, vec![Some("aa-*"), Some("zz-*"), Some("new-*")]);
        assert_eq!(overrides["aa-*"]["extra"], "keep");
        assert_eq!(overrides["aa-*"]["cost"]["input"], 5);
        assert_eq!(
            after["providers"]["lab"]["modelOverrides"]["only-*"]["name"],
            "Only"
        );
    }

    #[test]
    fn validates_limits_costs_thinking_and_discovery() {
        let dir = tempfile::tempdir().unwrap();
        let (path, _, _) = load(dir.path()).unwrap();
        let revision = revision(&path, None);
        let invalid = [
            r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","models":[{"id":"a","contextWindow":1000,"options":{"maxContextWindow":100}}]}]"#,
            r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","models":[{"id":"a","options":{"cost":{"input":1}}}]}]"#,
            r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","models":[{"id":"a","options":{"thinking":{"mode":"effort"}}}]}]"#,
            r#"[{"id":"lab","options":{"discovery":{"type":"bogus"}}}]"#,
            r#"[{"id":"lab","options":{"discovery":{"type":"ollama","injectV1":true}}}]"#,
        ];
        for json in invalid {
            assert!(write(dir.path(), revision.clone(), providers(json)).is_err());
            assert!(!path.exists());
        }
        let valid = providers(
            r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","models":[{"id":"a","contextWindow":1000,"options":{"maxContextWindow":2000,"cost":{"input":1,"output":2,"cacheRead":0,"cacheWrite":0},"thinking":{"mode":"budget","levels":["low","high"]}}}]}]"#,
        );
        let mut current = write(dir.path(), revision, valid).unwrap();
        let model = &mut current.providers[0].models[0];
        model.options.remove("cost");
        current.providers[0].options.insert(
            "discovery".into(),
            serde_json::json!({"type":"lm-studio","advertisedReasoning":false}),
        );
        current.providers[0].models.clear();
        write(dir.path(), current.revision, current.providers).unwrap();
    }

    #[test]
    fn rejects_duplicate_headers_and_missing_header_values() {
        let dir = tempfile::tempdir().unwrap();
        let (path, _, _) = load(dir.path()).unwrap();
        let revision = revision(&path, None);
        let duplicate = providers(
            r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","headers":[{"name":"X","value":"one"},{"name":"x","value":"two"}],"models":[{"id":"a"}]}]"#,
        );
        assert!(write(dir.path(), revision.clone(), duplicate).is_err());
        let missing = providers(
            r#"[{"id":"lab","auth":"none","baseUrl":"http://localhost","api":"openai-completions","headers":[{"name":"X"}],"models":[{"id":"a"}]}]"#,
        );
        assert!(write(dir.path(), revision, missing).is_err());
        assert!(!path.exists());
    }
}
