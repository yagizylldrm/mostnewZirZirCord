//! App updates: the startup check, the "update automatically" setting and the commands behind
//! Settings → Updates. Only builds signed with our updater key are ever installed.
//!
//! Flatpak installs are read-only and the bundle has no Flatpak remote to update from, so there
//! we only say that a new version exists.

use std::path::PathBuf;

use serde::Serialize;
use tauri::async_runtime::Mutex;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_updater::UpdaterExt;

use crate::{in_flatpak, only_main};

/// The version installed in this run (waiting for a restart). The lock is held while checking or
/// downloading, so the startup check and the settings buttons never run over each other.
#[derive(Default)]
pub struct Updates(Mutex<Option<String>>);

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Status {
    UpToDate,
    Busy,
    Available { version: String },
    Manual { version: String },
    Installed { version: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    version: String,
    auto_update: bool,
}

fn settings_file(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("updates.json"))
}

/// On unless the user turned it off (a missing or unreadable file means on).
fn auto_update(app: &AppHandle) -> bool {
    settings_file(app)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        .and_then(|v| v.get("auto")?.as_bool())
        .unwrap_or(true)
}

async fn run(app: &AppHandle, install: bool) -> Result<Status, String> {
    let state = app.state::<Updates>();
    let Ok(mut installed) = state.0.try_lock() else {
        return Ok(Status::Busy);
    };
    if let Some(version) = installed.clone() {
        return Ok(Status::Installed { version });
    }
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(Status::UpToDate);
    };
    let version = update.version.clone();
    if in_flatpak() {
        return Ok(Status::Manual { version });
    }
    if !install {
        return Ok(Status::Available { version });
    }
    if cfg!(dev) {
        return Err("development builds are not updated".into());
    }
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    *installed = Some(version.clone());
    Ok(Status::Installed { version })
}

/// At startup: installs a newer build (it takes effect on the next launch; Windows' passive
/// installer restarts the app itself), or only notifies when it can't or mustn't install.
#[cfg(not(dev))]
pub fn check_on_startup(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let auto = auto_update(&app);
        match run(&app, auto).await {
            Ok(Status::Manual { version }) => notify(
                &app,
                &version,
                "Download ZirZirCord.flatpak from the GitHub releases page, then run \
                 `flatpak install --user --reinstall ZirZirCord.flatpak`.",
            ),
            Ok(Status::Available { version }) => {
                notify(&app, &version, "Install it from User settings → Updates.")
            }
            _ => {}
        }
    });
}

#[cfg(not(dev))]
fn notify(app: &AppHandle, version: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app
        .notification()
        .builder()
        .title(format!("ZirZirCord {version} is available"))
        .body(body)
        .show();
}

#[tauri::command]
pub fn app_info(app: AppHandle, window: WebviewWindow) -> Result<Info, String> {
    only_main(&window)?;
    Ok(Info {
        version: app.package_info().version.to_string(),
        auto_update: auto_update(&app),
    })
}

#[tauri::command]
pub fn set_auto_update(app: AppHandle, window: WebviewWindow, enabled: bool) -> Result<(), String> {
    only_main(&window)?;
    let file = settings_file(&app)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let json = serde_json::json!({ "auto": enabled }).to_string();
    std::fs::write(file, json).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_update(app: AppHandle, window: WebviewWindow) -> Result<Status, String> {
    only_main(&window)?;
    run(&app, false).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle, window: WebviewWindow) -> Result<Status, String> {
    only_main(&window)?;
    run(&app, true).await
}

#[tauri::command]
pub fn restart_app(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    only_main(&window)?;
    app.request_restart();
    Ok(())
}
