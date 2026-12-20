use serde::{Deserialize, Serialize};

fn default_pdf_layout() -> String {
    "standard".to_string()
}

/// Normalize a local filesystem path so it can be used by Windows shell APIs.
///
/// `jmcomic` builds save paths by joining segments with `/`, producing mixed
/// separators such as `C:/Users/.../downloads/[JM123] title`. Windows shell
/// APIs (`ILCreateFromPathW`, Explorer, `ShellExecuteEx`) reject those paths
/// with "Windows cannot access the specified device, path, or file", so this
/// converts them to native separators and drops redundant ones.
pub fn normalize_path(input: &str) -> String {
    let trimmed = input.trim().trim_matches('"');
    if trimmed.is_empty() {
        return String::new();
    }
    #[cfg(windows)]
    {
        let mut path = trimmed.replace('/', "\\");
        if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
            path = format!(r"\\{}", rest);
        } else if let Some(rest) = path.strip_prefix(r"\\?\") {
            path = rest.to_string();
        }
        let unc = path.starts_with(r"\\");
        let mut collapsed = String::with_capacity(path.len());
        for ch in path.chars() {
            if ch == '\\' && collapsed.ends_with('\\') && !(unc && collapsed.len() < 2) {
                continue;
            }
            collapsed.push(ch);
        }
        while collapsed.len() > 3 && collapsed.ends_with('\\') {
            collapsed.pop();
        }
        collapsed
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineHealth {
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub protocol: u32,
    #[serde(default)]
    pub jmcomic_version: String,
    #[serde(default)]
    pub python_version: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub mock: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub ready: bool,
    pub health: Option<EngineHealth>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiError {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl ApiError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail: None,
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("INTERNAL_ERROR", message)
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for ApiError {}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub default_download_dir: String,
    pub image_format: String,
    pub export_pdf: bool,
    #[serde(default = "default_pdf_layout")]
    pub pdf_layout: String,
    #[serde(default)]
    pub export_epub: bool,
    pub export_zip: bool,
    pub keep_originals: bool,
    pub naming_preset: String,
    pub client_impl: String,
    pub proxy_mode: String,
    pub proxy_url: String,
    pub image_concurrency: u32,
    pub photo_concurrency: u32,
    pub theme: String,
    pub accepted_notice: bool,
}

impl AppSettings {
    pub fn defaults(download_dir: String) -> Self {
        Self {
            default_download_dir: download_dir,
            image_format: "original".to_string(),
            export_pdf: false,
            pdf_layout: default_pdf_layout(),
            export_epub: false,
            export_zip: false,
            keep_originals: true,
            naming_preset: "title".to_string(),
            client_impl: "api".to_string(),
            proxy_mode: "system".to_string(),
            proxy_url: String::new(),
            image_concurrency: 8,
            photo_concurrency: 2,
            theme: "system".to_string(),
            accepted_notice: false,
        }
    }

    pub fn sanitize(mut self) -> Self {
        if !matches!(self.image_format.as_str(), "original" | "jpg" | "png") {
            self.image_format = "original".to_string();
        }
        if !matches!(self.naming_preset.as_str(), "title" | "id") {
            self.naming_preset = "title".to_string();
        }
        if !matches!(self.pdf_layout.as_str(), "standard" | "seamless") {
            self.pdf_layout = default_pdf_layout();
        }
        if !matches!(self.client_impl.as_str(), "api" | "html") {
            self.client_impl = "api".to_string();
        }
        if !matches!(self.proxy_mode.as_str(), "system" | "none" | "custom") {
            self.proxy_mode = "system".to_string();
        }
        if !matches!(self.theme.as_str(), "system" | "light" | "dark") {
            self.theme = "system".to_string();
        }
        self.image_concurrency = self.image_concurrency.clamp(1, 20);
        self.photo_concurrency = self.photo_concurrency.clamp(1, 8);
        self.proxy_url = self.proxy_url.trim().to_string();
        self.default_download_dir = normalize_path(&self.default_download_dir);
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOptions {
    pub download_dir: String,
    pub image_format: String,
    pub export_pdf: bool,
    #[serde(default = "default_pdf_layout")]
    pub pdf_layout: String,
    #[serde(default)]
    pub export_epub: bool,
    pub export_zip: bool,
    pub keep_originals: bool,
    pub naming_preset: String,
    pub client_impl: String,
    pub proxy_mode: String,
    pub proxy_url: String,
    pub image_concurrency: u32,
    pub photo_concurrency: u32,
}

impl TaskOptions {
    pub fn sanitize(mut self) -> Self {
        if !matches!(self.image_format.as_str(), "original" | "jpg" | "png") {
            self.image_format = "original".to_string();
        }
        if !matches!(self.naming_preset.as_str(), "title" | "id") {
            self.naming_preset = "title".to_string();
        }
        if !matches!(self.pdf_layout.as_str(), "standard" | "seamless") {
            self.pdf_layout = default_pdf_layout();
        }
        if !matches!(self.client_impl.as_str(), "api" | "html") {
            self.client_impl = "api".to_string();
        }
        if !matches!(self.proxy_mode.as_str(), "system" | "none" | "custom") {
            self.proxy_mode = "system".to_string();
        }
        self.image_concurrency = self.image_concurrency.clamp(1, 20);
        self.photo_concurrency = self.photo_concurrency.clamp(1, 8);
        self.download_dir = normalize_path(&self.download_dir);
        self.proxy_url = self.proxy_url.trim().to_string();
        self
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTaskPayload {
    pub album_id: String,
    pub title: String,
    pub selected_chapters: Vec<String>,
    pub total_chapters: u32,
    pub total_images: u32,
    pub options: TaskOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgress {
    #[serde(default)]
    pub images_done: u32,
    #[serde(default)]
    pub images_total: u32,
    #[serde(default)]
    pub photos_done: u32,
    #[serde(default)]
    pub photos_total: u32,
    #[serde(default)]
    pub percent: f64,
    #[serde(default)]
    pub images_per_sec: f64,
    #[serde(default)]
    pub eta_sec: Option<u64>,
    #[serde(default)]
    pub current_chapter: Option<String>,
    #[serde(default)]
    pub current_image: Option<String>,
    #[serde(default)]
    pub skipped_images: u32,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadTask {
    pub id: String,
    pub album_id: String,
    pub title: String,
    pub selected_chapters: Vec<String>,
    pub total_chapters: u32,
    pub total_images: u32,
    pub options: TaskOptions,
    pub status: String,
    pub progress: TaskProgress,
    pub output_dir: Option<String>,
    pub export_files: Vec<String>,
    pub error: Option<ApiError>,
    pub created_at: u64,
    pub updated_at: u64,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
}

impl DownloadTask {
    pub fn is_active(&self) -> bool {
        matches!(
            self.status.as_str(),
            "resolving" | "downloading" | "exporting" | "cancelling"
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPayload {
    pub engine: EngineStatus,
    pub settings: AppSettings,
    pub tasks: Vec<DownloadTask>,
    pub logs: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProgressEvent {
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub images_done: Option<u32>,
    #[serde(default)]
    pub images_total: Option<u32>,
    #[serde(default)]
    pub photos_done: Option<u32>,
    #[serde(default)]
    pub photos_total: Option<u32>,
    #[serde(default)]
    pub percent: Option<f64>,
    #[serde(default)]
    pub images_per_sec: Option<f64>,
    #[serde(default)]
    pub eta_sec: Option<u64>,
    #[serde(default)]
    pub current_chapter: Option<String>,
    #[serde(default)]
    pub current_image: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub failed_images: Option<u32>,
    #[serde(default)]
    pub skipped_images: Option<u32>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CompletedEvent {
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub export_files: Vec<String>,
    #[serde(default)]
    pub images_downloaded: Option<u32>,
    #[serde(default)]
    pub failed_images: Option<u32>,
    #[serde(default)]
    pub failed_photos: Option<u32>,
    #[serde(default)]
    pub skipped_images: Option<u32>,
    #[serde(default)]
    #[allow(dead_code)]
    pub duration_sec: Option<f64>,
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FailedEvent {
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub error: Option<ApiError>,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CancelledEvent {
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub message: Option<String>,
    #[serde(default)]
    #[allow(dead_code)]
    pub duration_sec: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryChapter {
    pub index: u32,
    pub title: String,
    pub dir: String,
    pub images: Vec<String>,
    pub page_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryExport {
    pub path: String,
    pub kind: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryAlbum {
    pub album_id: String,
    pub title: String,
    pub dirs: Vec<String>,
    pub chapters: Vec<LibraryChapter>,
    pub export_files: Vec<LibraryExport>,
    pub total_pages: u32,
    pub size_bytes: u64,
    pub cover_path: Option<String>,
    pub updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalChapterInfo {
    pub index: u32,
    pub title: String,
    pub page_count: u32,
    pub dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalAlbumStatus {
    pub dirs: Vec<String>,
    pub chapters: Vec<LocalChapterInfo>,
    pub total_pages: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFailure {
    pub path: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryDeleteResult {
    pub removed: Vec<String>,
    pub failed: Vec<DeleteFailure>,
    pub tasks: Vec<DownloadTask>,
}

#[cfg(all(test, windows))]
mod tests {
    use super::normalize_path;

    #[test]
    fn normalizes_forward_slash_windows_paths() {
        assert_eq!(
            normalize_path(r#""C:/Users/Demo/Downloads/JMComic Desk/[JM123] 标题/""#),
            r"C:\Users\Demo\Downloads\JMComic Desk\[JM123] 标题"
        );
        assert_eq!(
            normalize_path("C:/Users/Demo//Downloads/./book/"),
            r"C:\Users\Demo\Downloads\.\book"
        );
    }

    #[test]
    fn keeps_roots_unc_and_empty_values() {
        assert_eq!(normalize_path("C:/"), r"C:\");
        assert_eq!(normalize_path(r"\\?\C:\a\b"), r"C:\a\b");
        assert_eq!(normalize_path(r"\\?\UNC\server\share\dir\"), r"\\server\share\dir");
        assert_eq!(normalize_path(r"\\server\share\dir\"), r"\\server\share\dir");
        assert_eq!(normalize_path("  "), "");
    }
}
