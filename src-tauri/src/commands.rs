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
pub fn update_settings(
    settings: AppSettings,
    state: AppStateRef<'_>,
) -> Result<AppSettings, ApiError> {
    let settings = settings.sanitize();
    if settings.default_download_dir.trim().is_empty() {
        return Err(ApiError::new("INVALID_SETTINGS", "请选择默认保存目录。"));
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
pub fn open_folder(path: String) -> Result<(), ApiError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(ApiError::new("PATH_EMPTY", "没有可打开的文件夹路径。"));
    }
    let target = PathBuf::from(trimmed);
    if !target.exists() {
        return Err(
            ApiError::new("PATH_NOT_FOUND", "文件夹不存在，可能尚未创建。").with_detail(trimmed),
        );
    }
    #[cfg(windows)]
    let result = std::process::Command::new("explorer").arg(&target).spawn();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&target).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(&target).spawn();

    result
        .map(|_| ())
        .map_err(|err| ApiError::new("OPEN_FAILED", "无法打开文件夹。").with_detail(err.to_string()))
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
