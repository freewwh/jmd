use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Emitter, State};
use uuid::Uuid;

use crate::models::*;
use crate::state::{
    mark_task_cancelled, now_ms, pump_queue, AppState,
};

type AppStateRef<'a> = State<'a, Arc<AppState>>;

#[tauri::command]
pub async fn app_bootstrap(state: AppStateRef<'_>) -> Result<BootstrapPayload, ApiError> {
    let state = Arc::clone(&state);
    Ok(state.bootstrap().await)
}

#[tauri::command]
pub async fn preview_album(input: String, state: AppStateRef<'_>) -> Result<Value, ApiError> {
    let state = Arc::clone(&state);
    let input = input.trim().to_string();
    if input.is_empty() {
        return Err(ApiError::new(
            "INVALID_INPUT",
            "请输入有效的 JM 编号或漫画作品链接。",
        ));
    }
    state
        .engine
        .start(Arc::downgrade(&state))
        .await
        .map_err(|error| {
            ApiError::new("ENGINE_UNAVAILABLE", "下载引擎未就绪，请稍后重试或重启引擎。")
                .with_detail(error.to_string())
        })?;
    let settings = state.settings_snapshot();
    let params = json!({
        "input": input,
        "clientImpl": settings.client_impl,
        "proxyMode": settings.proxy_mode,
        "proxyUrl": settings.proxy_url,
        "cacheDir": state.paths.cache_dir.to_string_lossy(),
    });
    state
        .engine
        .request("album.preview", params, Duration::from_secs(120))
        .await
}

#[tauri::command]
pub async fn search_albums(
    query: String,
    page: Option<u32>,
    main_tag: Option<u32>,
    state: AppStateRef<'_>,
) -> Result<Value, ApiError> {
    let state = Arc::clone(&state);
    let query = query.trim().to_string();
    if query.is_empty() {
        return Err(ApiError::new("INVALID_INPUT", "请输入要搜索的标题关键词。"));
    }
    state
        .engine
        .start(Arc::downgrade(&state))
        .await
        .map_err(|error| {
            ApiError::new("ENGINE_UNAVAILABLE", "下载引擎未就绪，请稍后重试或重启引擎。")
                .with_detail(error.to_string())
        })?;
    let settings = state.settings_snapshot();
    let params = json!({
        "query": query,
        "page": page.unwrap_or(1).max(1),
        "mainTag": main_tag.unwrap_or(0),
        "clientImpl": settings.client_impl,
        "proxyMode": settings.proxy_mode,
        "proxyUrl": settings.proxy_url,
        "cacheDir": state.paths.cache_dir.to_string_lossy(),
    });
    state
        .engine
        .request("album.search", params, Duration::from_secs(90))
        .await
}

#[tauri::command]
pub async fn library_scan(state: AppStateRef<'_>) -> Result<Vec<LibraryAlbum>, ApiError> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || crate::library::scan_library(&state))
        .await
        .map_err(|error| ApiError::internal(format!("扫描书架失败：{error}")))
}

#[tauri::command]
pub async fn library_delete(
    album_id: String,
    dirs: Vec<String>,
    export_files: Vec<String>,
    delete_originals: bool,
    delete_exports: bool,
    state: AppStateRef<'_>,
) -> Result<LibraryDeleteResult, ApiError> {
    let state = Arc::clone(&state);
    tauri::async_runtime::spawn_blocking(move || {
        crate::library::delete_library_items(
            &state,
            &album_id,
            &dirs,
            &export_files,
            delete_originals,
            delete_exports,
        )
    })
    .await
    .map_err(|error| ApiError::internal(format!("删除失败：{error}")))?
}

#[tauri::command]
pub async fn library_archive_chapters(
    archive_path: String,
    state: AppStateRef<'_>,
) -> Result<Value, ApiError> {
    let state = Arc::clone(&state);
    state
        .engine
        .start(Arc::downgrade(&state))
        .await
        .map_err(|error| {
            ApiError::new("ENGINE_UNAVAILABLE", "下载引擎未就绪，无法解压读取导出文件。")
                .with_detail(error.to_string())
        })?;
    let params = json!({
        "archivePath": archive_path,
        "cacheDir": state.paths.cache_dir.to_string_lossy(),
    });
    state
        .engine
        .request("library.archive_pages", params, Duration::from_secs(180))
        .await
}

#[tauri::command]
pub fn album_local_status(
    download_dir: String,
    album_id: String,
    title: String,
) -> LocalAlbumStatus {
    crate::library::album_local_status(&download_dir, &album_id, &title)
}

/// Open a path with the Windows shell (Explorer for folders, the registered
/// default handler for files).
///
/// `tauri_plugin_opener::open_path` delegates to the `open` crate, which on
/// Windows spawns `powershell.exe` (Invoke-Item) and falls back to
/// `explorer.exe`. Those launchers are slow, flash consoles, can be blocked by
/// security software and report the infamous "Windows 无法访问指定设备、路径或文件"
/// dialog when the hand-off fails. Calling `ShellExecuteExW` directly with a
/// normalized native path hands the request straight to the running Explorer
/// shell and reports failures as error codes instead of system dialogs.
#[cfg(windows)]
fn shell_execute(path: &str, verb: Option<&str>, class: Option<&str>) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    const SEE_MASK_FLAG_NO_UI: u32 = 0x0000_0400;

    let to_wide = |value: &str| -> Vec<u16> {
        std::ffi::OsStr::new(value)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    };
    let file = to_wide(path);
    let verb_w = verb.map(to_wide);
    let class_w = class.map(to_wide);

    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_FLAG_NO_UI;
    info.nShow = SW_SHOWNORMAL;
    info.lpFile = file.as_ptr();
    info.lpVerb = verb_w.as_ref().map_or(std::ptr::null(), |value| value.as_ptr());
    info.lpClass = class_w.as_ref().map_or(std::ptr::null(), |value| value.as_ptr());

    let ok = unsafe { ShellExecuteExW(&mut info) };
    if ok != 0 {
        Ok(())
    } else {
        let code = unsafe { GetLastError() };
        Err(format!("ShellExecuteExW failed with Win32 error {code}"))
    }
}

/// Nearest existing ancestor directory of a missing path (used so that a
/// deleted album folder still opens the download root instead of failing).
fn nearest_existing_dir(path: &std::path::Path) -> Option<PathBuf> {
    let mut current = if path.is_dir() {
        Some(path.to_path_buf())
    } else {
        path.parent().map(|parent| parent.to_path_buf())
    };
    while let Some(candidate) = current {
        if candidate.is_dir() {
            return Some(candidate);
        }
        current = candidate.parent().map(|parent| parent.to_path_buf());
    }
    None
}

#[tauri::command]
pub async fn open_file(path: String, state: AppStateRef<'_>) -> Result<(), ApiError> {
    let normalized = crate::models::normalize_path(&path);
    if normalized.is_empty() {
        return Err(ApiError::new("PATH_EMPTY", "没有可打开的文件路径。"));
    }
    let target = PathBuf::from(&normalized);
    if !target.is_file() {
        return Err(
            ApiError::new("PATH_NOT_FOUND", "文件不存在，可能已被移动或删除。")
                .with_detail(&normalized),
        );
    }

    #[cfg(windows)]
    {
        let _ = &state;
        return shell_execute(&normalized, None, None)
            .map_err(|detail| ApiError::new("OPEN_FAILED", "无法打开文件。").with_detail(detail));
    }

    #[cfg(target_os = "android")]
    {
        return crate::mobile::open_file(&state.app, normalized)
            .await
            .map_err(|detail| ApiError::new("OPEN_FAILED", "无法打开文件。").with_detail(detail));
    }

    #[cfg(all(not(windows), not(target_os = "android")))]
    {
        use tauri_plugin_opener::OpenerExt;
        state
            .app
            .opener()
            .open_path(normalized, None::<&str>)
            .map(|_| ())
            .map_err(|err| ApiError::new("OPEN_FAILED", "无法打开文件。").with_detail(err.to_string()))
    }
}

#[tauri::command]
pub async fn share_file(
    path: String,
    title: Option<String>,
    state: AppStateRef<'_>,
) -> Result<(), ApiError> {
    let normalized = crate::models::normalize_path(&path);
    if normalized.is_empty() {
        return Err(ApiError::new("PATH_EMPTY", "没有可分享的文件路径。"));
    }
    if !PathBuf::from(&normalized).is_file() {
        return Err(
            ApiError::new("PATH_NOT_FOUND", "文件不存在，可能已被移动或删除。")
                .with_detail(&normalized),
        );
    }

    #[cfg(target_os = "android")]
    {
        return crate::mobile::share_file(&state.app, normalized, title)
            .await
            .map_err(|detail| ApiError::new("SHARE_FAILED", "无法分享文件。").with_detail(detail));
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (&state, title, normalized);
        Err(ApiError::new("UNSUPPORTED", "当前平台不支持系统分享。"))
    }
}

#[tauri::command]
pub async fn export_to_downloads(path: String, state: AppStateRef<'_>) -> Result<String, ApiError> {
    let normalized = crate::models::normalize_path(&path);
    if normalized.is_empty() {
        return Err(ApiError::new("PATH_EMPTY", "没有可导出的文件路径。"));
    }
    if !PathBuf::from(&normalized).is_file() {
        return Err(
            ApiError::new("PATH_NOT_FOUND", "文件不存在，可能已被移动或删除。")
                .with_detail(&normalized),
        );
    }

    #[cfg(target_os = "android")]
    {
        return crate::mobile::export_to_downloads(&state.app, normalized)
            .await
            .map_err(|detail| {
                ApiError::new("EXPORT_FAILED", "无法导出到系统下载目录。").with_detail(detail)
            });
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (&state, normalized);
        Err(ApiError::new("UNSUPPORTED", "当前平台不支持导出到系统下载目录。"))
    }
}

#[tauri::command]
pub async fn set_keep_screen_on(enabled: bool, state: AppStateRef<'_>) -> Result<(), ApiError> {
    #[cfg(target_os = "android")]
    {
        crate::mobile::set_keep_screen_on(&state.app, enabled)
            .await
            .map_err(|detail| {
                ApiError::new("PLATFORM_ERROR", "无法设置屏幕常亮。").with_detail(detail)
            })
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (&state, enabled);
        Ok(())
    }
}

#[tauri::command]
pub async fn set_immersive(enabled: bool, state: AppStateRef<'_>) -> Result<(), ApiError> {
    #[cfg(target_os = "android")]
    {
        crate::mobile::set_immersive(&state.app, enabled)
            .await
            .map_err(|detail| {
                ApiError::new("PLATFORM_ERROR", "无法切换沉浸模式。").with_detail(detail)
            })
    }

    #[cfg(not(target_os = "android"))]
    {
        let _ = (&state, enabled);
        Ok(())
    }
}

#[tauri::command]
pub fn read_image_file(path: String) -> Result<String, ApiError> {
    use base64::Engine as _;

    let target = PathBuf::from(crate::models::normalize_path(&path));
    let extension = target
        .extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.to_ascii_lowercase())
        .unwrap_or_default();
    let mime = match extension.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        _ => {
            return Err(ApiError::new("INVALID_INPUT", "不支持的图片格式。"));
        }
    };
    let metadata = std::fs::metadata(&target)
        .map_err(|_| ApiError::new("PATH_NOT_FOUND", "图片不存在。"))?;
    if metadata.len() > 64 * 1024 * 1024 {
        return Err(ApiError::new("FILE_TOO_LARGE", "图片文件过大，无法在阅读器中显示。"));
    }
    let bytes = std::fs::read(&target)
        .map_err(|error| ApiError::new("READ_FAILED", "读取图片失败。").with_detail(error.to_string()))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{encoded}"))
}

#[tauri::command]
pub fn update_settings(
    settings: AppSettings,
    state: AppStateRef<'_>,
) -> Result<AppSettings, ApiError> {
    let settings = settings.sanitize();
    if settings.default_download_dir.trim().is_empty() {
        return Err(ApiError::new("INVALID_SETTINGS", "请选择默认保存目录。"));
    }
    if let Err(message) = state.paths.validate_download_dir(&settings.default_download_dir) {
        return Err(ApiError::new("INVALID_SETTINGS", message));
    }
    if settings.proxy_mode == "custom" && settings.proxy_url.trim().is_empty() {
        return Err(ApiError::new(
            "INVALID_SETTINGS",
            "已选择自定义代理，请填写代理地址（例如 127.0.0.1:7890）。",
        ));
    }
    state.save_settings(&settings);
    *state.settings.lock().unwrap() = settings.clone();
    Ok(settings)
}

#[tauri::command]
pub async fn create_task(
    payload: CreateTaskPayload,
    state: AppStateRef<'_>,
) -> Result<DownloadTask, ApiError> {
    let state = Arc::clone(&state);
    let album_id = payload.album_id.trim().to_string();
    if album_id.is_empty() {
        return Err(ApiError::new("INVALID_TASK", "缺少漫画编号。"));
    }
    if payload.selected_chapters.is_empty() {
        return Err(ApiError::new("INVALID_TASK", "请至少选择一个章节。"));
    }
    let options = payload.options.sanitize();
    if options.download_dir.is_empty() {
        return Err(ApiError::new("INVALID_TASK", "请选择保存目录。"));
    }
    if let Err(message) = state.paths.validate_download_dir(&options.download_dir) {
        return Err(ApiError::new("INVALID_TASK", message));
    }
    if options.proxy_mode == "custom" && options.proxy_url.is_empty() {
        return Err(ApiError::new(
            "INVALID_TASK",
            "已选择自定义代理，请先在设置中填写代理地址。",
        ));
    }

    let now = now_ms();
    let task = DownloadTask {
        id: Uuid::new_v4().to_string(),
        album_id,
        title: payload.title.trim().to_string(),
        selected_chapters: payload.selected_chapters,
        total_chapters: payload.total_chapters,
        total_images: payload.total_images,
        options,
        status: "queued".to_string(),
        progress: TaskProgress {
            message: Some("等待下载".to_string()),
            ..Default::default()
        },
        output_dir: None,
        export_files: Vec::new(),
        error: None,
        created_at: now,
        updated_at: now,
        started_at: None,
        finished_at: None,
    };
    let task_id = task.id.clone();
    {
        let mut tasks = state.tasks.lock().unwrap();
        tasks.push(task.clone());
    }
    state.save_tasks();
    let _ = state.app.emit("task://updated", &task);
    pump_queue(Arc::clone(&state)).await;
    Ok(state
        .tasks_snapshot()
        .into_iter()
        .find(|item| item.id == task_id)
        .unwrap_or(task))
}

#[tauri::command]
pub async fn cancel_task(task_id: String, state: AppStateRef<'_>) -> Result<DownloadTask, ApiError> {
    let state = Arc::clone(&state);
    let (updated, active) = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == task_id) else {
            return Err(ApiError::new("TASK_NOT_FOUND", "未找到该下载任务。"));
        };
        if task.status == "queued" {
            task.status = "cancelled".to_string();
            task.progress.message = Some("已取消下载。".to_string());
            task.finished_at = Some(now_ms());
            task.updated_at = now_ms();
            (task.clone(), false)
        } else if task.is_active() {
            if task.status != "cancelling" {
                task.status = "cancelling".to_string();
                task.progress.message = Some("正在取消下载…".to_string());
                task.updated_at = now_ms();
            }
            (task.clone(), true)
        } else {
            return Err(ApiError::new("TASK_NOT_ACTIVE", "该任务当前不在下载中。"));
        }
    };
    state.save_tasks();
    let _ = state.app.emit("task://updated", &updated);

    if active {
        let state_clone = Arc::clone(&state);
        let id = task_id.clone();
        tauri::async_runtime::spawn(async move {
            let result = state_clone
                .engine
                .request(
                    "download.cancel",
                    json!({ "taskId": id }),
                    Duration::from_secs(10),
                )
                .await;
            let mark_cancelled = match result {
                Ok(value) => value.get("cancelled").and_then(Value::as_bool) == Some(false),
                Err(_) => true,
            };
            if mark_cancelled {
                mark_task_cancelled(&state_clone, &id, "下载已取消，已完成的图片会保留在本地。").await;
            }
        });
    }
    Ok(updated)
}

#[tauri::command]
pub async fn retry_task(task_id: String, state: AppStateRef<'_>) -> Result<DownloadTask, ApiError> {
    let state = Arc::clone(&state);
    let updated = {
        let mut tasks = state.tasks.lock().unwrap();
        let Some(task) = tasks.iter_mut().find(|task| task.id == task_id) else {
            return Err(ApiError::new("TASK_NOT_FOUND", "未找到该下载任务。"));
        };
        if !matches!(
            task.status.as_str(),
            "failed" | "cancelled" | "interrupted" | "completed_with_errors"
        ) {
            return Err(ApiError::new("TASK_NOT_RETRYABLE", "该任务当前无法重试。"));
        }
        task.status = "queued".to_string();
        task.error = None;
        task.output_dir = None;
        task.export_files.clear();
        task.progress = TaskProgress {
            message: Some("等待重试".to_string()),
            ..Default::default()
        };
        task.started_at = None;
        task.finished_at = None;
        task.updated_at = now_ms();
        task.clone()
    };
    state.save_tasks();
    let _ = state.app.emit("task://updated", &updated);
    pump_queue(Arc::clone(&state)).await;
    Ok(state
        .tasks_snapshot()
        .into_iter()
        .find(|item| item.id == task_id)
        .unwrap_or(updated))
}

#[tauri::command]
pub fn remove_task(task_id: String, state: AppStateRef<'_>) -> Result<Vec<DownloadTask>, ApiError> {
    let mut tasks = state.tasks.lock().unwrap();
    let Some(index) = tasks.iter().position(|task| task.id == task_id) else {
        return Err(ApiError::new("TASK_NOT_FOUND", "未找到该下载任务。"));
    };
    if tasks[index].is_active() {
        return Err(ApiError::new(
            "TASK_ACTIVE",
            "任务正在下载中，请先取消后再移除。",
        ));
    }
    tasks.remove(index);
    let snapshot = tasks.clone();
    drop(tasks);
    state.save_tasks();
    Ok(snapshot)
}

#[tauri::command]
pub async fn open_folder(path: String, state: AppStateRef<'_>) -> Result<(), ApiError> {
    let normalized = crate::models::normalize_path(&path);
    if normalized.is_empty() {
        return Err(ApiError::new("PATH_EMPTY", "没有可打开的文件夹路径。"));
    }

    #[cfg(target_os = "android")]
    {
        return open_folder_android(&state, &normalized).await;
    }

    #[cfg(not(target_os = "android"))]
    {
        use tauri_plugin_opener::OpenerExt;

        let target = PathBuf::from(&normalized);
        let metadata = std::fs::metadata(&target).ok();

        // 单文件导出（如 PDF/EPUB）时定位到所在文件夹并选中该文件。
        if metadata.as_ref().map(|meta| meta.is_file()).unwrap_or(false) {
            #[cfg(windows)]
            {
                if state.app.opener().reveal_item_in_dir(&target).is_ok() {
                    return Ok(());
                }
                return shell_execute(&normalized, None, None).map_err(|detail| {
                    ApiError::new("OPEN_FAILED", "无法在文件夹中定位该文件。").with_detail(detail)
                });
            }
            #[cfg(not(windows))]
            {
                return state
                    .app
                    .opener()
                    .reveal_item_in_dir(&target)
                    .map_err(|err| {
                        ApiError::new("OPEN_FAILED", "无法在文件夹中定位该文件。")
                            .with_detail(err.to_string())
                    });
            }
        }

        // 目录已不存在（例如被手动删除）时回退到最近存在的上级目录。
        let directory = if metadata.as_ref().map(|meta| meta.is_dir()).unwrap_or(false) {
            normalized.clone()
        } else {
            nearest_existing_dir(&target)
                .map(|dir| dir.to_string_lossy().to_string())
                .ok_or_else(|| {
                    ApiError::new("PATH_NOT_FOUND", "文件夹不存在，可能尚未创建。")
                        .with_detail(&normalized)
                })?
        };

        #[cfg(windows)]
        {
            // 直接调用 ShellExecuteExW（"open" 交给已运行的系统资源管理器），
            // 不经过 `open` crate 的 powershell.exe / explorer.exe 启动链，
            // 避免慢启动、黑框闪烁、被杀软拦截以及“Windows 无法访问指定设备、
            // 路径或文件”的系统弹窗；失败时返回错误码由界面提示。
            if let Err(primary) = shell_execute(&directory, Some("open"), None) {
                if shell_execute(&directory, Some("explore"), Some("folder")).is_ok() {
                    return Ok(());
                }
                // 最后回退：在父文件夹中选中该目录（同样走 Shell PIDL，不启动子进程）。
                if state
                    .app
                    .opener()
                    .reveal_item_in_dir(PathBuf::from(&directory))
                    .is_ok()
                {
                    return Ok(());
                }
                return Err(ApiError::new("OPEN_FAILED", "无法打开文件夹。").with_detail(primary));
            }
            Ok(())
        }

        #[cfg(not(windows))]
        {
            let _ = &directory;
            state
                .app
                .opener()
                .open_path(directory, None::<&str>)
                .map(|_| ())
                .map_err(|err| {
                    ApiError::new("OPEN_FAILED", "无法打开文件夹。").with_detail(err.to_string())
                })
        }
    }
}

/// Android has no file manager API to reveal a folder. Opening a folder means
/// opening its most useful file: an exported PDF/EPUB/ZIP at the top level,
/// otherwise the first image found in the chapter subfolders.
#[cfg(target_os = "android")]
async fn open_folder_android(
    state: &crate::state::AppState,
    normalized: &str,
) -> Result<(), ApiError> {
    let target = PathBuf::from(normalized);
    let metadata = std::fs::metadata(&target).ok();

    if metadata.as_ref().map(|meta| meta.is_file()).unwrap_or(false) {
        return crate::mobile::open_file(&state.app, normalized.to_string())
            .await
            .map_err(|detail| ApiError::new("OPEN_FAILED", "无法打开文件。").with_detail(detail));
    }

    let directory = if metadata.as_ref().map(|meta| meta.is_dir()).unwrap_or(false) {
        target
    } else {
        nearest_existing_dir(&target).ok_or_else(|| {
            ApiError::new("PATH_NOT_FOUND", "文件夹不存在，可能尚未创建。")
                .with_detail(normalized)
        })?
    };

    let Some(file) = find_openable_file(&directory) else {
        return Err(ApiError::new(
            "NO_OPENABLE_FILE",
            "文件夹里还没有可打开的文件（PDF、EPUB、ZIP 或图片）。",
        )
        .with_detail(directory.to_string_lossy()));
    };

    crate::mobile::open_file(&state.app, file.to_string_lossy().to_string())
        .await
        .map_err(|detail| ApiError::new("OPEN_FAILED", "无法打开文件。").with_detail(detail))
}

#[cfg(target_os = "android")]
fn find_openable_file(dir: &std::path::Path) -> Option<PathBuf> {
    const EXPORT_EXTS: [&str; 3] = ["pdf", "epub", "zip"];
    const IMAGE_EXTS: [&str; 7] = ["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"];

    fn extension(path: &std::path::Path) -> String {
        path.extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.to_ascii_lowercase())
            .unwrap_or_default()
    }

    fn sorted_entries(dir: &std::path::Path) -> Vec<PathBuf> {
        let mut entries: Vec<PathBuf> = std::fs::read_dir(dir)
            .map(|iter| iter.flatten().map(|entry| entry.path()).collect())
            .unwrap_or_default();
        entries.sort();
        entries
    }

    fn find_image(dir: &std::path::Path, depth: usize) -> Option<PathBuf> {
        if depth > 4 {
            return None;
        }
        let entries = sorted_entries(dir);
        for path in &entries {
            if path.is_file() && IMAGE_EXTS.iter().any(|ext| extension(path) == *ext) {
                return Some(path.clone());
            }
        }
        for path in &entries {
            if path.is_dir() {
                if let Some(found) = find_image(path, depth + 1) {
                    return Some(found);
                }
            }
        }
        None
    }

    let entries = sorted_entries(dir);
    for ext in EXPORT_EXTS {
        if let Some(found) = entries
            .iter()
            .find(|path| path.is_file() && extension(path) == ext)
        {
            return Some(found.clone());
        }
    }
    find_image(dir, 0)
}

#[tauri::command]
pub fn list_tasks(state: AppStateRef<'_>) -> Vec<DownloadTask> {
    state.tasks_snapshot()
}

#[tauri::command]
pub fn get_logs(state: AppStateRef<'_>) -> Vec<String> {
    state.engine.logs()
}

#[tauri::command]
pub fn clear_logs(state: AppStateRef<'_>) {
    state.engine.clear_logs();
}

#[tauri::command]
pub async fn restart_engine(state: AppStateRef<'_>) -> Result<EngineStatus, ApiError> {
    let state = Arc::clone(&state);
    Ok(state.restart_engine().await)
}
