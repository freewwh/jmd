//! In-app update checks and installation for desktop and Android.
//!
//! Desktop (Windows NSIS installer) uses the official Tauri updater plugin,
//! which verifies minisign signatures from `latest.json`. Android has no
//! updater support in Tauri, so it fetches `android-latest.json`, streams the
//! APK into the app cache, verifies SHA-256 and hands it to the system package
//! installer through `PlatformPlugin`.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Runtime, State};

use crate::models::ApiError;
use crate::state::{now_ms, AppPaths, AppState};

pub const RELEASE_PAGE_URL: &str = "https://github.com/freewwh/jmd/releases/latest";
#[cfg(target_os = "android")]
const ANDROID_MANIFEST_URL: &str =
    "https://github.com/freewwh/jmd/releases/latest/download/android-latest.json";
/// Automatic checks reuse a cached result for this long; manual checks bypass it.
const CHECK_INTERVAL_MS: u64 = 6 * 60 * 60 * 1000;
const PROGRESS_EVENT: &str = "update://progress";

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePrefs {
    #[serde(default = "default_true")]
    pub auto_check: bool,
    #[serde(default)]
    pub skipped_version: Option<String>,
    #[serde(default)]
    pub last_check_at: Option<u64>,
    #[serde(default)]
    pub last_seen_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cached: Option<CachedUpdate>,
}

impl Default for UpdatePrefs {
    fn default() -> Self {
        Self {
            auto_check: true,
            skipped_version: None,
            last_check_at: None,
            last_seen_version: None,
            cached: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedUpdate {
    pub checked_at: u64,
    pub info: UpdateInfo,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current_version: String,
    pub version: String,
    pub available: bool,
    pub skipped: bool,
    pub notes: Option<String>,
    pub pub_date: Option<String>,
    pub size: Option<u64>,
    /// `desktop` or `android`.
    pub platform: String,
    /// `installer`, `portable` or `apk`.
    pub install_kind: String,
    pub download_url: Option<String>,
    pub release_url: String,
    pub checked_at: u64,
    pub from_cache: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub current_version: String,
    pub prefs: UpdatePrefs,
    pub cached: Option<UpdateInfo>,
    pub just_updated_from: Option<String>,
    pub platform: String,
    pub install_kind: String,
    pub release_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateProgress {
    stage: String,
    version: String,
    downloaded: u64,
    total: Option<u64>,
    percent: Option<f64>,
}

fn prefs_path(state: &AppState) -> PathBuf {
    state.paths.data_dir.join("update.json")
}

pub fn load_prefs(paths: &AppPaths) -> UpdatePrefs {
    fs::read_to_string(paths.data_dir.join("update.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<UpdatePrefs>(&text).ok())
        .unwrap_or_default()
}

fn save_prefs(state: &AppState, prefs: &UpdatePrefs) {
    if let Ok(payload) = serde_json::to_string_pretty(prefs) {
        let _ = fs::write(prefs_path(state), payload);
    }
}

fn current_version<R: Runtime>(app: &AppHandle<R>) -> String {
    app.package_info().version.to_string()
}

#[cfg(not(target_os = "android"))]
fn is_portable() -> bool {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("portable.flag").exists()))
        .unwrap_or(false)
}

fn install_kind() -> &'static str {
    #[cfg(target_os = "android")]
    {
        "apk"
    }
    #[cfg(not(target_os = "android"))]
    {
        if is_portable() {
            "portable"
        } else {
            "installer"
        }
    }
}

fn platform_name() -> &'static str {
    #[cfg(target_os = "android")]
    {
        "android"
    }
    #[cfg(not(target_os = "android"))]
    {
        "desktop"
    }
}

/// Android versionCode derived from SemVer, matching what the Tauri CLI
/// generates (`0.1.1` -> `1001`).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn version_code_from_semver(version: &str) -> u64 {
    let core = version
        .trim()
        .trim_start_matches('v')
        .split(['-', '+'])
        .next()
        .unwrap_or("");
    let mut parts = core.split('.').map(|part| part.parse::<u64>().unwrap_or(0));
    let major = parts.next().unwrap_or(0);
    let minor = parts.next().unwrap_or(0);
    let patch = parts.next().unwrap_or(0);
    major * 1_000_000 + minor * 1_000 + patch
}

fn emit_progress<R: Runtime>(app: &AppHandle<R>, payload: &UpdateProgress) {
    let _ = app.emit(PROGRESS_EVENT, payload.clone());
}

fn ensure_no_active_task(state: &AppState) -> Result<(), ApiError> {
    if state
        .tasks_snapshot()
        .iter()
        .any(|task| task.is_active() || task.status == "queued")
    {
        return Err(ApiError::new(
            "UPDATE_BUSY",
            "有下载任务正在进行或排队中，请等待完成或取消后再更新。",
        ));
    }
    Ok(())
}

/* ------------------------------- state/check ------------------------------ */

pub fn get_state(state: &AppState) -> UpdateState {
    let current = current_version(&state.app);
    let mut prefs = state.update_prefs.lock().unwrap().clone();

    if prefs
        .cached
        .as_ref()
        .map(|cached| cached.info.current_version != current)
        .unwrap_or(false)
    {
        prefs.cached = None;
    }

    let mut just_updated_from = None;
    let mut changed = false;
    match prefs.last_seen_version.as_deref() {
        None => {
            prefs.last_seen_version = Some(current.clone());
            changed = true;
        }
        Some(previous) if previous != current => {
            just_updated_from = Some(previous.to_string());
            prefs.last_seen_version = Some(current.clone());
            changed = true;
        }
        _ => {}
    }
    if let Some(cached) = prefs.cached.as_mut() {
        cached.info.skipped =
            prefs.skipped_version.as_deref() == Some(cached.info.version.as_str());
    }
    if changed {
        save_prefs(state, &prefs);
        *state.update_prefs.lock().unwrap() = prefs.clone();
    }

    UpdateState {
        current_version: current,
        cached: prefs.cached.as_ref().map(|cached| cached.info.clone()),
        prefs,
        just_updated_from,
        platform: platform_name().to_string(),
        install_kind: install_kind().to_string(),
        release_url: RELEASE_PAGE_URL.to_string(),
    }
}

pub async fn check(state: &Arc<AppState>, force: bool) -> Result<UpdateInfo, ApiError> {
    let current = current_version(&state.app);
    if !force {
        let prefs = state.update_prefs.lock().unwrap().clone();
        if let Some(cached) = prefs.cached.as_ref() {
            let fresh = now_ms().saturating_sub(cached.checked_at) < CHECK_INTERVAL_MS;
            if fresh && cached.info.current_version == current {
                let mut info = cached.info.clone();
                info.from_cache = true;
                info.skipped =
                    prefs.skipped_version.as_deref() == Some(info.version.as_str());
                return Ok(info);
            }
        }
    }

    let info = check_remote(state, &current).await?;
    let mut prefs = state.update_prefs.lock().unwrap().clone();
    prefs.last_check_at = Some(info.checked_at);
    prefs.cached = Some(CachedUpdate {
        checked_at: info.checked_at,
        info: info.clone(),
    });
    save_prefs(state, &prefs);
    *state.update_prefs.lock().unwrap() = prefs;
    Ok(info)
}

async fn check_remote(state: &Arc<AppState>, current: &str) -> Result<UpdateInfo, ApiError> {
    #[cfg(target_os = "android")]
    {
        check_android(state, current).await
    }
    #[cfg(not(target_os = "android"))]
    {
        check_desktop(state, current).await
    }
}

#[cfg(not(target_os = "android"))]
async fn check_desktop(state: &Arc<AppState>, current: &str) -> Result<UpdateInfo, ApiError> {
    use tauri_plugin_updater::UpdaterExt;

    let updater = state
        .app
        .updater_builder()
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|err| {
            ApiError::new("UPDATE_CHECK_FAILED", "更新组件初始化失败。").with_detail(err.to_string())
        })?;
    let checked_at = now_ms();
    let release = updater.check().await.map_err(|err| {
        ApiError::new("UPDATE_CHECK_FAILED", "检查更新失败，请检查网络连接后重试。")
            .with_detail(err.to_string())
    })?;
    let kind = install_kind().to_string();
    if let Some(update) = release {
        let pub_date = update
            .raw_json
            .get("pub_date")
            .and_then(|value| value.as_str())
            .map(|value| value.to_string())
            .or_else(|| update.date.map(|date| date.to_string()));
        Ok(UpdateInfo {
            current_version: current.to_string(),
            version: update.version.clone(),
            available: true,
            skipped: false,
            notes: update.body.clone().filter(|text| !text.trim().is_empty()),
            pub_date,
            size: None,
            platform: "desktop".to_string(),
            install_kind: kind,
            download_url: Some(update.download_url.to_string()),
            release_url: RELEASE_PAGE_URL.to_string(),
            checked_at,
            from_cache: false,
        })
    } else {
        Ok(UpdateInfo {
            current_version: current.to_string(),
            version: current.to_string(),
            available: false,
            skipped: false,
            notes: None,
            pub_date: None,
            size: None,
            platform: "desktop".to_string(),
            install_kind: kind,
            download_url: None,
            release_url: RELEASE_PAGE_URL.to_string(),
            checked_at,
            from_cache: false,
        })
    }
}

/* --------------------------------- install -------------------------------- */

pub async fn install(state: &Arc<AppState>) -> Result<(), ApiError> {
    #[cfg(target_os = "android")]
    {
        install_android(state).await
    }
    #[cfg(not(target_os = "android"))]
    {
        install_desktop(state).await
    }
}

#[cfg(not(target_os = "android"))]
async fn install_desktop(state: &Arc<AppState>) -> Result<(), ApiError> {
    use tauri_plugin_updater::UpdaterExt;

    if is_portable() {
        return Err(ApiError::new(
            "PORTABLE_MANUAL",
            "便携版不支持应用内自动更新，请前往发布页下载新版压缩包。",
        ));
    }
    ensure_no_active_task(state)?;

    let updater = state
        .app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|err| {
            ApiError::new("UPDATE_INSTALL_FAILED", "更新组件初始化失败。").with_detail(err.to_string())
        })?;
    let Some(update) = updater.check().await.map_err(|err| {
        ApiError::new("UPDATE_CHECK_FAILED", "检查更新失败，请检查网络连接后重试。")
            .with_detail(err.to_string())
    })?
    else {
        return Err(ApiError::new("UPDATE_NOT_AVAILABLE", "当前已是最新版本。"));
    };

    let version = update.version.clone();
    let app = state.app.clone();
    CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
    emit_progress(
        &app,
        &UpdateProgress {
            stage: "downloading".to_string(),
            version: version.clone(),
            downloaded: 0,
            total: None,
            percent: Some(0.0),
        },
    );

    let progress_app = app.clone();
    let progress_version = version.clone();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_millis(200);
    let mut last_percent = -1i32;
    let finish_app = app.clone();
    let finish_version = version.clone();

    let download = update.download(
        move |chunk_len, content_length| {
            downloaded += chunk_len as u64;
            let now = Instant::now();
            let percent = content_length
                .filter(|total| *total > 0)
                .map(|total| (downloaded as f64 / total as f64 * 100.0).min(100.0));
            let percent_int = percent.map(|value| value as i32).unwrap_or(-1);
            if now.duration_since(last_emit) >= Duration::from_millis(120)
                || percent_int != last_percent
            {
                last_emit = now;
                last_percent = percent_int;
                emit_progress(
                    &progress_app,
                    &UpdateProgress {
                        stage: "downloading".to_string(),
                        version: progress_version.clone(),
                        downloaded,
                        total: content_length,
                        percent,
                    },
                );
            }
        },
        move || {
            emit_progress(
                &finish_app,
                &UpdateProgress {
                    stage: "verifying".to_string(),
                    version: finish_version,
                    downloaded: 0,
                    total: None,
                    percent: Some(100.0),
                },
            );
        },
    );
    tokio::pin!(download);
    // Dropping the download future aborts the request, which is how the
    // desktop updater plugin supports cancelling a download in progress.
    let mut ticker = tokio::time::interval(Duration::from_millis(200));
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let result = loop {
        tokio::select! {
            biased;
            res = &mut download => break res,
            _ = ticker.tick() => {
                if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
                    emit_progress(
                        &app,
                        &UpdateProgress {
                            stage: "cancelled".to_string(),
                            version: version.clone(),
                            downloaded: 0,
                            total: None,
                            percent: None,
                        },
                    );
                    return Err(ApiError::new("UPDATE_CANCELLED", "已取消下载更新。"));
                }
            }
        }
    };
    let bytes = result.map_err(|err| {
        ApiError::new("UPDATE_DOWNLOAD_FAILED", "更新包下载或校验失败，请重试。")
            .with_detail(err.to_string())
    })?;

    // Re-check right before installing in case a task started during download.
    ensure_no_active_task(state)?;

    // Stop the embedded engine first: the NSIS updater replaces files in the
    // resource directory and the running sidecar would otherwise hold locks.
    state.engine.shutdown().await;
    emit_progress(
        &app,
        &UpdateProgress {
            stage: "installing".to_string(),
            version: version.clone(),
            downloaded: 0,
            total: None,
            percent: Some(100.0),
        },
    );

    if let Err(err) = update.install(&bytes) {
        // Best effort: bring the engine back so the app stays usable.
        let _ = state.engine.start(Arc::downgrade(state)).await;
        return Err(
            ApiError::new("UPDATE_INSTALL_FAILED", "启动更新安装程序失败，请稍后重试或前往发布页手动下载。")
                .with_detail(err.to_string()),
        );
    }

    // On Windows `install` exits the process after launching the installer.
    #[cfg(windows)]
    {
        Ok(())
    }
    // On macOS / Linux the caller has to restart the app explicitly.
    #[cfg(not(windows))]
    {
        state.app.restart();
    }
}

#[cfg(target_os = "android")]
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AndroidRelease {
    version: String,
    version_code: u64,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
    apk_url: String,
    sha256: String,
    #[serde(default)]
    size: Option<u64>,
}

#[cfg(target_os = "android")]
async fn fetch_android_release() -> Result<AndroidRelease, ApiError> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(format!("JMComicDesk-Updater/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|err| {
            ApiError::new("UPDATE_CHECK_FAILED", "更新组件初始化失败。").with_detail(err.to_string())
        })?;
    let response = client.get(ANDROID_MANIFEST_URL).send().await.map_err(|err| {
        ApiError::new("UPDATE_CHECK_FAILED", "检查更新失败，请检查网络连接后重试。")
            .with_detail(err.to_string())
    })?;
    if !response.status().is_success() {
        return Err(ApiError::new("UPDATE_CHECK_FAILED", "检查更新失败，请稍后重试。")
            .with_detail(format!("HTTP {}", response.status())));
    }
    let release = response.json::<AndroidRelease>().await.map_err(|err| {
        ApiError::new("UPDATE_CHECK_FAILED", "更新信息格式异常，请稍后重试。")
            .with_detail(err.to_string())
    })?;
    if !release.apk_url.starts_with("https://") {
        return Err(ApiError::new("UPDATE_CHECK_FAILED", "更新地址不安全，已取消检查。"));
    }
    if release.sha256.len() != 64
        || !release.sha256.chars().all(|ch| ch.is_ascii_hexdigit())
    {
        return Err(ApiError::new("UPDATE_CHECK_FAILED", "更新包校验信息无效。"));
    }
    Ok(release)
}

#[cfg(target_os = "android")]
async fn check_android(state: &Arc<AppState>, current: &str) -> Result<UpdateInfo, ApiError> {
    let _ = state;
    let release = fetch_android_release().await?;
    let available = release.version_code > version_code_from_semver(current);
    Ok(UpdateInfo {
        current_version: current.to_string(),
        version: if available {
            release.version.clone()
        } else {
            current.to_string()
        },
        available,
        skipped: false,
        notes: release.notes.clone().filter(|text| !text.trim().is_empty()),
        pub_date: release.pub_date.clone(),
        size: release.size,
        platform: "android".to_string(),
        install_kind: "apk".to_string(),
        download_url: Some(release.apk_url.clone()),
        release_url: RELEASE_PAGE_URL.to_string(),
        checked_at: now_ms(),
        from_cache: false,
    })
}

static CANCEL_DOWNLOAD: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "android")]
static INSTALLING: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "android")]
struct InstallingGuard;

#[cfg(target_os = "android")]
impl Drop for InstallingGuard {
    fn drop(&mut self) {
        INSTALLING.store(false, Ordering::SeqCst);
    }
}

pub fn cancel_download() {
    CANCEL_DOWNLOAD.store(true, Ordering::SeqCst);
}

#[cfg(target_os = "android")]
fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex_encode(&hasher.finalize())
}

#[cfg(target_os = "android")]
fn hex_encode(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[cfg(target_os = "android")]
async fn install_android(state: &Arc<AppState>) -> Result<(), ApiError> {
    use futures_util::StreamExt;
    use sha2::{Digest, Sha256};
    use tokio::io::AsyncWriteExt;

    if INSTALLING.swap(true, Ordering::SeqCst) {
        return Err(ApiError::new("UPDATE_BUSY", "正在更新中，请稍候。"));
    }
    let _guard = InstallingGuard;
    ensure_no_active_task(state)?;

    let current = current_version(&state.app);
    let release = fetch_android_release().await?;
    if release.version_code <= version_code_from_semver(&current) {
        return Err(ApiError::new("UPDATE_NOT_AVAILABLE", "当前已是最新版本。"));
    }

    let dir = state.paths.cache_dir.join("updates");
    tokio::fs::create_dir_all(&dir).await.map_err(|err| {
        ApiError::new("UPDATE_DOWNLOAD_FAILED", "无法创建更新缓存目录。").with_detail(err.to_string())
    })?;
    let final_name = format!("jmd-{}.apk", release.version);
    // Remove leftovers from previous versions or interrupted downloads.
    if let Ok(mut entries) = tokio::fs::read_dir(&dir).await {
        while let Ok(Some(entry)) = entries.next_entry().await {
            let path = entry.path();
            if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                let is_package = name.starts_with("jmd-")
                    && (name.ends_with(".apk") || name.ends_with(".part"));
                if is_package && name != final_name {
                    let _ = tokio::fs::remove_file(path).await;
                }
            }
        }
    }

    let final_path = dir.join(&final_name);
    let part_path = dir.join(format!("{final_name}.part"));
    let expected_sha = release.sha256.to_lowercase();

    let mut need_download = true;
    if tokio::fs::metadata(&final_path)
        .await
        .map(|meta| meta.is_file())
        .unwrap_or(false)
    {
        if let Ok(bytes) = tokio::fs::read(&final_path).await {
            if sha256_hex(&bytes) == expected_sha {
                need_download = false;
            }
        }
        if need_download {
            let _ = tokio::fs::remove_file(&final_path).await;
        }
    }

    if need_download {
        CANCEL_DOWNLOAD.store(false, Ordering::SeqCst);
        let _ = tokio::fs::remove_file(&part_path).await;

        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .user_agent(format!("JMComicDesk-Updater/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|err| {
                ApiError::new("UPDATE_DOWNLOAD_FAILED", "更新组件初始化失败。")
                    .with_detail(err.to_string())
            })?;
        let response = client.get(&release.apk_url).send().await.map_err(|err| {
            ApiError::new("UPDATE_DOWNLOAD_FAILED", "更新包下载失败，请检查网络后重试。")
                .with_detail(err.to_string())
        })?;
        if !response.status().is_success() {
            return Err(
                ApiError::new("UPDATE_DOWNLOAD_FAILED", "更新包下载失败，请稍后重试。")
                    .with_detail(format!("HTTP {}", response.status())),
            );
        }
        let total = response.content_length().or(release.size);
        let app = state.app.clone();
        let version = release.version.clone();
        emit_progress(
            &app,
            &UpdateProgress {
                stage: "downloading".to_string(),
                version: version.clone(),
                downloaded: 0,
                total,
                percent: Some(0.0),
            },
        );

        let mut file = tokio::fs::File::create(&part_path).await.map_err(|err| {
            ApiError::new("UPDATE_DOWNLOAD_FAILED", "无法写入更新缓存文件。")
                .with_detail(err.to_string())
        })?;
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut last_emit = Instant::now() - Duration::from_millis(200);
        let mut stream = response.bytes_stream();
        // Poll for cancellation on a short timer so "取消下载" reacts even when
        // the connection stalls and no chunk arrives; also fail instead of
        // hanging forever if the server stops sending data.
        let mut ticker = tokio::time::interval(Duration::from_millis(200));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let idle_timeout = Duration::from_secs(30);
        loop {
            tokio::select! {
                biased;
                _ = ticker.tick() => {
                    if CANCEL_DOWNLOAD.load(Ordering::SeqCst) {
                        drop(file);
                        let _ = tokio::fs::remove_file(&part_path).await;
                        emit_progress(
                            &app,
                            &UpdateProgress {
                                stage: "cancelled".to_string(),
                                version: version.clone(),
                                downloaded,
                                total,
                                percent: None,
                            },
                        );
                        return Err(ApiError::new("UPDATE_CANCELLED", "已取消下载更新。"));
                    }
                }
                next = tokio::time::timeout(idle_timeout, stream.next()) => {
                    let chunk = match next {
                        Err(_) => {
                            drop(file);
                            let _ = tokio::fs::remove_file(&part_path).await;
                            return Err(ApiError::new(
                                "UPDATE_DOWNLOAD_FAILED",
                                "更新包下载超时，请检查网络后重试。",
                            ));
                        }
                        Ok(None) => break,
                        Ok(Some(Err(err))) => {
                            drop(file);
                            let _ = tokio::fs::remove_file(&part_path).await;
                            return Err(ApiError::new(
                                "UPDATE_DOWNLOAD_FAILED",
                                "更新包下载中断，请检查网络后重试。",
                            )
                            .with_detail(err.to_string()));
                        }
                        Ok(Some(Ok(chunk))) => chunk,
                    };
                    if let Err(err) = file.write_all(&chunk).await {
                        drop(file);
                        let _ = tokio::fs::remove_file(&part_path).await;
                        return Err(
                            ApiError::new("UPDATE_DOWNLOAD_FAILED", "写入更新包失败，请检查存储空间。")
                                .with_detail(err.to_string()),
                        );
                    }
                    hasher.update(&chunk);
                    downloaded += chunk.len() as u64;
                    let now = Instant::now();
                    if now.duration_since(last_emit) >= Duration::from_millis(120) {
                        last_emit = now;
                        let percent = total
                            .filter(|value| *value > 0)
                            .map(|value| (downloaded as f64 / value as f64 * 100.0).min(100.0));
                        emit_progress(
                            &app,
                            &UpdateProgress {
                                stage: "downloading".to_string(),
                                version: version.clone(),
                                downloaded,
                                total,
                                percent,
                            },
                        );
                    }
                }
            }
        }
        if let Err(err) = file.flush().await {
            drop(file);
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(
                ApiError::new("UPDATE_DOWNLOAD_FAILED", "写入更新包失败，请检查存储空间。")
                    .with_detail(err.to_string()),
            );
        }
        drop(file);

        let actual = hex_encode(&hasher.finalize());
        if actual != expected_sha {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(ApiError::new(
                "UPDATE_CHECKSUM",
                "更新包校验失败，可能下载不完整，请重试。",
            ));
        }
        tokio::fs::rename(&part_path, &final_path).await.map_err(|err| {
            ApiError::new("UPDATE_DOWNLOAD_FAILED", "保存更新包失败。").with_detail(err.to_string())
        })?;
        emit_progress(
            &app,
            &UpdateProgress {
                stage: "verifying".to_string(),
                version: release.version.clone(),
                downloaded,
                total,
                percent: Some(100.0),
            },
        );
    }

    // Final check also covers a package reused from an earlier attempt.
    let bytes = tokio::fs::read(&final_path).await.map_err(|err| {
        ApiError::new("UPDATE_DOWNLOAD_FAILED", "读取更新包失败，请重新下载。")
            .with_detail(err.to_string())
    })?;
    if sha256_hex(&bytes) != expected_sha {
        let _ = tokio::fs::remove_file(&final_path).await;
        return Err(ApiError::new(
            "UPDATE_CHECKSUM",
            "更新包校验失败，可能下载不完整，请重试。",
        ));
    }
    drop(bytes);

    ensure_no_active_task(state)?;
    emit_progress(
        &state.app,
        &UpdateProgress {
            stage: "installing".to_string(),
            version: release.version.clone(),
            downloaded: 0,
            total: None,
            percent: Some(100.0),
        },
    );
    crate::mobile::install_update_apk(&state.app, final_path.to_string_lossy().to_string())
        .await
        .map_err(|detail| {
            ApiError::new("UPDATE_INSTALL_FAILED", "无法启动系统安装器，请稍后重试。")
                .with_detail(detail)
        })
}

/* -------------------------------- commands -------------------------------- */

#[tauri::command]
pub fn update_get_state(state: State<'_, Arc<AppState>>) -> UpdateState {
    get_state(&state)
}

#[tauri::command]
pub async fn update_check(
    force: Option<bool>,
    state: State<'_, Arc<AppState>>,
) -> Result<UpdateInfo, ApiError> {
    let state = Arc::clone(&state);
    check(&state, force.unwrap_or(false)).await
}

#[tauri::command]
pub async fn update_install(state: State<'_, Arc<AppState>>) -> Result<(), ApiError> {
    let state = Arc::clone(&state);
    install(&state).await
}

#[tauri::command]
pub fn update_cancel() {
    cancel_download();
}

#[tauri::command]
pub fn update_set_prefs(
    auto_check: bool,
    skipped_version: Option<String>,
    state: State<'_, Arc<AppState>>,
) -> UpdatePrefs {
    let mut prefs = state.update_prefs.lock().unwrap().clone();
    prefs.auto_check = auto_check;
    prefs.skipped_version = skipped_version
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if let Some(cached) = prefs.cached.as_mut() {
        cached.info.skipped =
            prefs.skipped_version.as_deref() == Some(cached.info.version.as_str());
    }
    save_prefs(&state, &prefs);
    *state.update_prefs.lock().unwrap() = prefs.clone();
    prefs
}

#[cfg(test)]
mod tests {
    use super::version_code_from_semver;

    #[test]
    fn version_code_matches_tauri_scheme() {
        assert_eq!(version_code_from_semver("0.1.1"), 1001);
        assert_eq!(version_code_from_semver("v0.2.0"), 2000);
        assert_eq!(version_code_from_semver("1.2.3"), 1_002_003);
        assert_eq!(version_code_from_semver("0.1.1-beta.1"), 1001);
        assert_eq!(version_code_from_semver("0.1.1+meta"), 1001);
    }
}
