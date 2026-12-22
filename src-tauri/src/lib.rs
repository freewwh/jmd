mod commands;
mod engine;
mod library;
#[cfg(target_os = "android")]
mod mobile;
mod models;
mod state;
mod update;

use std::sync::Arc;

use tauri::Manager;

use crate::state::AppState;

/// In portable mode keep the WebView2 runtime data next to the executable so
/// the whole folder can be moved/deleted and never collides with an installed copy.
fn configure_portable_webview() {
    let Some(dir) = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(std::path::PathBuf::from))
    else {
        return;
    };
    if !dir.join("portable.flag").exists() {
        return;
    }
    let webview_dir = dir.join("webview");
    let _ = std::fs::create_dir_all(&webview_dir);
    // SAFETY: called at the very start of `run`, before Tauri spawns any thread.
    unsafe {
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_dir);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    configure_portable_webview();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init());
    #[cfg(not(target_os = "android"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(mobile::init())
        .plugin(mobile::init_platform());
    let app = builder
        .setup(|app| {
            let state = AppState::new(app.handle().clone());
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_bootstrap,
            commands::preview_album,
            commands::search_albums,
            commands::update_settings,
            commands::create_task,
            commands::cancel_task,
            commands::retry_task,
            commands::remove_task,
            commands::open_folder,
            commands::open_file,
            commands::share_file,
            commands::export_to_downloads,
            commands::set_keep_screen_on,
            commands::set_immersive,
            commands::list_tasks,
            commands::get_logs,
            commands::clear_logs,
            commands::restart_engine,
            commands::library_scan,
            commands::library_delete,
            commands::library_archive_chapters,
            commands::album_local_status,
            commands::read_image_file,
            update::update_get_state,
            update::update_check,
            update::update_install,
            update::update_cancel,
            update::update_set_prefs,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            let state = app_handle.state::<Arc<AppState>>();
            tauri::async_runtime::block_on(state.engine.shutdown());
        }
    });
}
