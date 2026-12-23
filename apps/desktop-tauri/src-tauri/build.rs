fn main() {
    // Our UI is served from http://localhost (a "remote" origin to Tauri), which may only call
    // commands the capability allows. Listing them here generates the allow-<command> permissions.
    let manifest = tauri_build::AppManifest::new().commands(&[
        "set_badge",
        "set_ptt_key",
        "set_global_shortcuts",
        "app_info",
        "set_auto_update",
        "check_update",
        "install_update",
        "restart_app",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to run tauri-build");
}
