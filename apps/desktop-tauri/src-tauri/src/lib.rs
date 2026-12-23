//! ZirZirCord desktop shell (Tauri). Mirrors the old Electron shell: tray, close-to-tray,
//! single instance, `zirzircord://join/<code>` deep links, unread badge and global push-to-talk.
//! Screen sharing is intentionally not handled here yet (see docs in the plan).

mod updates;

use std::str::FromStr;
use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const MAIN: &str = "main";
const SCHEME: &str = "zirzircord";
/// Release builds serve the UI from http://localhost:PORT: WKWebView/WebView2 only expose
/// `navigator.mediaDevices` (mic/camera) in a secure context, and custom schemes
/// (`tauri://`) don't count. Must match the CORS origin and the capability's remote URL.
#[cfg(not(dev))]
const UI_PORT: u16 = 14320;

/// True when running inside a Flatpak sandbox (it sets FLATPAK_ID).
fn in_flatpak() -> bool {
    std::env::var_os("FLATPAK_ID").is_some()
}

/// The currently registered push-to-talk key (so we can unregister it on change).
#[derive(Default)]
struct Ptt(Mutex<Option<Shortcut>>);

/// System-wide app shortcuts (mute, deafen…) with the id the web UI knows each one by.
#[derive(Default)]
struct Shortcuts(Mutex<Vec<(Shortcut, String)>>);

#[derive(serde::Deserialize)]
struct Combo {
    id: String,
    code: String,
    #[serde(default)]
    ctrl: bool,
    #[serde(default)]
    alt: bool,
    #[serde(default)]
    shift: bool,
    #[serde(default)]
    meta: bool,
}

impl Combo {
    fn shortcut(&self) -> Option<Shortcut> {
        let mut mods = Modifiers::empty();
        mods.set(Modifiers::CONTROL, self.ctrl);
        mods.set(Modifiers::ALT, self.alt);
        mods.set(Modifiers::SHIFT, self.shift);
        mods.set(Modifiers::SUPER, self.meta);
        // A bare key would be taken from every other app.
        if !(self.ctrl || self.alt || self.meta) {
            return None;
        }
        Some(Shortcut::new(Some(mods), Code::from_str(&self.code).ok()?))
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// `zirzircord://join/<code>` → emit `deep-link` with the code.
fn handle_deep_link(app: &AppHandle, url: &str) {
    let rest = match url.strip_prefix(&format!("{SCHEME}://join/")) {
        Some(r) => r,
        None => return,
    };
    let code: String = rest
        .chars()
        .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if code.is_empty() {
        return;
    }
    let _ = app.emit_to(MAIN, "deep-link", code);
    show_main(app);
}

fn only_main(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == MAIN {
        Ok(())
    } else {
        Err("forbidden".into())
    }
}

#[tauri::command]
fn set_badge(window: WebviewWindow, count: u32) -> Result<(), String> {
    only_main(&window)?;
    let n = if count == 0 { None } else { Some(count as i64) };
    // Supported on macOS/Linux; a no-op error on Windows is fine.
    let _ = window.set_badge_count(n);
    Ok(())
}

/// Registers the global push-to-talk key (`None` releases it). The web UI only asks for it while
/// you're in a push-to-talk call, so the key isn't taken from other apps the rest of the time.
/// Returns false when the system refuses the shortcut (e.g. Linux Wayland, or another app owns it);
/// push-to-talk then keeps working while the window is focused.
#[tauri::command]
fn set_ptt_key(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<Ptt>,
    code: Option<String>,
) -> Result<bool, String> {
    only_main(&window)?;
    let gs = app.global_shortcut();
    let mut slot = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(old) = slot.take() {
        let _ = gs.unregister(old);
    }
    let Some(code) = code else { return Ok(true) };
    // DOM KeyboardEvent.code names ("KeyV", "Backquote", "F8"…) match keyboard_types::Code.
    let Ok(key) = Code::from_str(&code) else { return Ok(false) };
    let shortcut = Shortcut::new(None, key);
    if gs.register(shortcut).is_ok() {
        *slot = Some(shortcut);
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Replaces the global app shortcuts (an empty list releases them) and returns the ids the
/// system refused. Like push-to-talk, the web UI only asks for them during a call.
#[tauri::command]
fn set_global_shortcuts(
    app: AppHandle,
    window: WebviewWindow,
    state: tauri::State<Shortcuts>,
    shortcuts: Vec<Combo>,
) -> Result<Vec<String>, String> {
    only_main(&window)?;
    let gs = app.global_shortcut();
    let mut held = state.0.lock().map_err(|e| e.to_string())?;
    for (old, _) in held.drain(..) {
        let _ = gs.unregister(old);
    }
    let mut refused = Vec::new();
    for combo in shortcuts {
        match combo.shortcut() {
            Some(s) if gs.register(s).is_ok() => held.push((s, combo.id)),
            _ => refused.push(combo.id),
        }
    }
    Ok(refused)
}

fn create_main_window(app: &AppHandle) -> tauri::Result<()> {
    #[cfg(dev)]
    let url = WebviewUrl::App("index.html".into()); // dev server (devUrl)
    #[cfg(not(dev))]
    let url = WebviewUrl::External(format!("http://localhost:{UI_PORT}").parse().unwrap());

    WebviewWindowBuilder::new(app, MAIN, url)
        .title("ZirZirCord")
        .inner_size(1280.0, 820.0)
        .min_inner_size(420.0, 500.0)
        .background_color(tauri::window::Color(0x11, 0x12, 0x14, 0xff))
        // Only our own UI is ever loaded here, so grant what voice/video calls need
        // (WebKitGTK on Linux and WebView2 on Windows otherwise prompt or deny).
        .on_permission_request(|_wv, kind| match kind {
            PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::Notifications => {
                PermissionResponse::Allow
            }
            _ => PermissionResponse::Default,
        })
        .build()?;
    Ok(())
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open ZirZirCord", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &sep, &quit])?;

    let mut tray = TrayIconBuilder::new()
        .tooltip("ZirZirCord")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(dev))]
    let builder = builder.plugin(tauri_plugin_localhost::Builder::new(UI_PORT).build());
    builder
        // Must be first: a second launch (e.g. a deep link on Windows/Linux) focuses the first.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            for a in argv.iter().filter(|a| a.starts_with(&format!("{SCHEME}://"))) {
                handle_deep_link(app, a);
            }
            show_main(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    let pressed = event.state() == ShortcutState::Pressed;
                    // try_lock: never block the event thread while a command is (un)registering.
                    let id = app.state::<Shortcuts>().0.try_lock().ok().and_then(|held| {
                        held.iter().find(|(s, _)| s == shortcut).map(|(_, id)| id.clone())
                    });
                    match id {
                        Some(id) if pressed => {
                            let _ = app.emit_to(MAIN, "shortcut", id);
                        }
                        Some(_) => {}
                        None => {
                            let _ = app.emit_to(MAIN, "ptt", pressed);
                        }
                    }
                })
                .build(),
        )
        .manage(Ptt::default())
        .manage(Shortcuts::default())
        .manage(updates::Updates::default())
        // Every command also needs its name in build.rs and an allow- permission in the capability.
        .invoke_handler(tauri::generate_handler![
            set_badge,
            set_ptt_key,
            set_global_shortcuts,
            updates::app_info,
            updates::set_auto_update,
            updates::check_update,
            updates::install_update,
            updates::restart_app
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            // Flatpak registers the scheme through its own .desktop file; writing to ~/.local fails there.
            #[cfg(any(windows, target_os = "linux"))]
            if !in_flatpak() {
                let _ = app.deep_link().register_all();
            }

            // Cold start via a deep link (macOS delivers it here too).
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                for u in urls {
                    handle_deep_link(&handle, u.as_str());
                }
            }
            let h = handle.clone();
            app.deep_link().on_open_url(move |e| {
                for u in e.urls() {
                    handle_deep_link(&h, u.as_str());
                }
            });

            create_main_window(&handle)?;
            #[cfg(not(dev))]
            updates::check_on_startup(handle.clone());
            // A missing tray (no StatusNotifier host / appindicator lib) must not stop the app.
            if let Err(e) = setup_tray(&handle) {
                eprintln!("tray unavailable: {e}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Keep running in the tray so calls continue (not on Linux, like the Electron shell).
            #[cfg(not(target_os = "linux"))]
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
            #[cfg(target_os = "linux")]
            let _ = (window, event);
        })
        .build(tauri::generate_context!())
        .expect("error while building ZirZirCord")
        .run(|app, event| {
            // macOS: clicking the dock icon re-opens the hidden window.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_main(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
