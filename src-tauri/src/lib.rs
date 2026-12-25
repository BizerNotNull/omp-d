mod agent;
mod auth;
mod catalog;
mod diagnostics;
mod file_drop;
mod git_operations;
mod git_remote;
mod git_status;
mod remote_files;
mod rpc_frame;
mod sessions;
mod settings;
mod ssh;
mod stats;
mod config_file;
mod model_providers;
mod system_prompt;
mod terminal;

use agent::{AgentState, StartOptions};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
async fn attach_frontend(state: State<'_, AgentState>) -> Result<u64, String> {
    agent::attach_frontend(&state).await
}

#[tauri::command]
async fn start_agent(
    app: AppHandle,
    state: State<'_, AgentState>,
    frontend: u64,
    options: StartOptions,
) -> Result<agent::StartInfo, String> {
    agent::start(app, &state, frontend, options).await
}

#[tauri::command]
async fn stop_agent(app: AppHandle, state: State<'_, AgentState>, generation: u64) -> Result<(), String> {
    agent::stop(&state, generation).await?;
    let _ = app.emit("omp://process", serde_json::json!({ "kind": "stopped", "generation": generation }));
    Ok(())
}

#[tauri::command]
async fn rpc_send(state: State<'_, AgentState>, generation: u64, command: serde_json::Value) -> Result<(), String> {
    agent::send(&state, generation, command).await
}

#[tauri::command]
async fn model_catalog(options: StartOptions) -> Result<serde_json::Value, String> {
    catalog::models(options).await
}

#[tauri::command]
async fn model_roles(options: StartOptions) -> Result<std::collections::BTreeMap<String, String>, String> {
    catalog::roles(options).await
}

#[tauri::command]
async fn plan_usage(options: StartOptions) -> Result<serde_json::Value, String> {
    catalog::plan_usage(options).await
}

#[tauri::command]
async fn start_stats_server(
    state: State<'_, stats::StatsState>,
    options: StartOptions,
    port: u16,
    host: String,
) -> Result<stats::ServerInfo, String> {
    stats::start(&state, options, port, host).await
}

#[tauri::command]
async fn native_settings(options: StartOptions) -> Result<settings::Settings, String> {
    settings::native_settings(options).await
}

#[tauri::command]
async fn native_setting_write(
    options: StartOptions,
    key: String,
    value: Option<String>,
    reset: bool,
) -> Result<settings::WriteResult, String> {
    settings::native_setting_write(options, key, value, reset).await
}

#[tauri::command]
async fn auth_start(
    app: AppHandle,
    state: State<'_, auth::AuthState>,
    options: StartOptions,
    attempt: String,
    provider: String,
) -> Result<(), String> {
    auth::start(app, &state, options, attempt, provider).await
}

#[tauri::command]
async fn auth_send(
    state: State<'_, auth::AuthState>,
    attempt: String,
    command: auth::AuthCommand,
) -> Result<(), String> {
    auth::send(&state, &attempt, command).await
}

#[tauri::command]
async fn auth_stop(state: State<'_, auth::AuthState>, attempt: String) -> Result<(), String> {
    auth::stop(&state, Some(&attempt)).await
}

#[tauri::command]
async fn list_sessions(
    cwd: String,
    limit: Option<usize>,
    cursor: Option<sessions::SessionCursor>,
    scope: Option<String>,
    query: Option<String>,
    paths: Option<Vec<String>>,
) -> Result<sessions::SessionListing, String> {
    sessions::list_sessions(&cwd, limit.unwrap_or(50), cursor, scope, query, paths).await
}

#[tauri::command]
fn sessions_root() -> String {
    sessions::sessions_root().to_string_lossy().to_string()
}

#[tauri::command]
async fn open_local_file(app: AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let file = std::path::Path::new(&path);
        #[cfg(windows)]
        let local = matches!(file.components().next(),
            Some(std::path::Component::Prefix(prefix))
                if matches!(prefix.kind(), std::path::Prefix::Disk(_)));
        #[cfg(not(windows))]
        let local = !path.starts_with("//");
        if !local || !file.is_absolute() || !file.is_file() {
            return Err("Expected an existing local file".into());
        }
        app.opener()
            .open_path(path, None::<&str>)
            .map_err(|_| "Could not open local file".into())
    })
    .await
    .map_err(|_| "Could not open local file".to_string())?
}

#[tauri::command]
async fn git_status(cwd: String, remote: Option<ssh::RemoteHost>) -> Result<Option<git_status::GitStatus>, String> {
    match remote {
        Some(host) => git_remote::status(host.destination, cwd).await,
        None => git_status::status(cwd).await,
    }
}

#[tauri::command]
async fn get_git_changes(cwd: String, remote: Option<ssh::RemoteHost>) -> Result<Option<git_status::GitChanges>, String> {
    match remote {
        Some(host) => git_remote::changes(host.destination, cwd).await,
        None => git_status::changes(cwd).await,
    }
}

#[tauri::command]
async fn read_remote_file(
    destination: String,
    path: String,
    offset: Option<u64>,
    tail: Option<bool>,
    line: Option<u64>,
) -> Result<remote_files::Preview, String> {
    remote_files::preview(destination, path, offset, tail.unwrap_or(false), line).await
}

#[tauri::command]
async fn save_remote_file(
    destination: String,
    path: String,
    version: String,
    text: String,
) -> Result<(), String> {
    remote_files::save(destination, path, version, text).await
}

#[tauri::command]
async fn download_remote_file(
    app: AppHandle,
    destination: String,
    path: String,
) -> Result<bool, String> {
    remote_files::download(&app, destination, path).await
}

#[tauri::command]
async fn remote_directories(destination: String, path: String) -> Result<remote_files::RemoteDirectories, String> {
    remote_files::directories(destination, path).await
}

#[tauri::command]
async fn get_git_diff(cwd: String, path: String, remote: Option<ssh::RemoteHost>) -> Result<String, String> {
    match remote {
        Some(host) => git_remote::diff(host.destination, cwd, path).await,
        None => git_status::diff(cwd, path).await,
    }
}

#[tauri::command]
async fn get_git_operation_options(cwd: String) -> Result<git_operations::Options, String> {
    git_operations::options(&cwd).await
}

#[tauri::command]
async fn run_git_operation(
    cwd: String,
    operation: git_operations::Operation,
    binary: String,
    profile: Option<String>,
) -> Result<String, String> {
    git_operations::run(&cwd, operation, &binary, profile.as_deref()).await
}

/// Optional folder to open when no previous workspace is stored.
#[tauri::command]
fn initial_folder() -> Option<String> {
    std::env::var("OMPD_CWD")
        .ok()
        .filter(|value| !value.trim().is_empty())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(AgentState::default())
        .manage(auth::AuthState::default())
        .manage(stats::StatsState::default())
        .manage(terminal::TerminalState::default())
        .manage(file_drop::DroppedFiles::default())
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                window.state::<file_drop::DroppedFiles>().remember(paths);
            }
        })
        .setup(|app| {
            #[cfg(target_os = "android")]
            let home = app.path().app_local_data_dir()?;
            #[cfg(not(target_os = "android"))]
            let home = app.path().home_dir()?;
            app.manage(diagnostics::init(&home)?);
            Ok(())
        })
        .invoke_handler({
            let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                attach_frontend,
                start_agent,
                stop_agent,
                rpc_send,
                model_catalog,
                model_roles,
                plan_usage,
                start_stats_server,
                native_settings,
                model_providers::read_model_providers,
                model_providers::write_model_providers,
                system_prompt::read_system_prompt,
                system_prompt::write_system_prompt,
                native_setting_write,
                auth_start,
                auth_send,
                auth_stop,
                list_sessions,
                sessions_root,
                open_local_file,
                git_status,
                get_git_changes,
                get_git_diff,
                read_remote_file,
                save_remote_file,
                download_remote_file,
                remote_directories,
                get_git_operation_options,
                run_git_operation,
                file_drop::read_dropped_images,
                terminal::terminal_create,
                terminal::terminal_write,
                terminal::terminal_resize,
                terminal::terminal_close,
                diagnostics::report_frontend,
                initial_folder
            ];
            move |invoke| {
                puffin::profile_scope!("ipc_dispatch");
                handler(invoke)
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            terminal::shutdown(app_handle.state::<terminal::TerminalState>().inner());
            let state = app_handle.state::<AgentState>();
            tauri::async_runtime::block_on(async {
                agent::stop_all(state.inner()).await;
                let auth_state = app_handle.state::<auth::AuthState>();
                let _ = auth::stop(auth_state.inner(), None).await;
                let stats_state = app_handle.state::<stats::StatsState>();
                stats::shutdown(stats_state.inner()).await;
            });
            app_handle.state::<diagnostics::Diagnostics>().shutdown();
        }
    });
}
