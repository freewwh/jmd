//! Local library scanning and deletion for the in-app reader.
//!
//! Everything here works directly on the filesystem without the Python
//! engine: album folders follow the app's own naming rules
//! (`[JM<id>] <title>/<index>-<chapter title>/<page image>` or
//! `JM<id>/<index>/<page image>`) and export files live in the download root
//! as `[JM<id>]<title>.(pdf|epub|zip)`.

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::models::*;
use crate::state::AppState;

const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp", "avif"];
const EXPORT_KINDS: &[&str] = &["pdf", "epub", "zip"];

fn is_image(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| IMAGE_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

fn modified_ms(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

fn file_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().to_string())
        .unwrap_or_default()
}

/// Natural ordering: runs of digits compare numerically (`2` < `10`).
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut left = a.chars().peekable();
    let mut right = b.chars().peekable();
    loop {
        match (left.peek().copied(), right.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) => {
                if x.is_ascii_digit() && y.is_ascii_digit() {
                    let mut lx = String::new();
                    while let Some(ch) = left.peek().copied() {
                        if !ch.is_ascii_digit() {
                            break;
                        }
                        lx.push(ch);
                        left.next();
                    }
                    let mut ly = String::new();
                    while let Some(ch) = right.peek().copied() {
                        if !ch.is_ascii_digit() {
                            break;
                        }
                        ly.push(ch);
                        right.next();
                    }
                    let lx_trim = lx.trim_start_matches('0');
                    let ly_trim = ly.trim_start_matches('0');
                    let by_len = lx_trim.len().cmp(&ly_trim.len());
                    if by_len != Ordering::Equal {
                        return by_len;
                    }
                    let by_digits = lx_trim.cmp(ly_trim);
                    if by_digits != Ordering::Equal {
                        return by_digits;
                    }
                    continue;
                }
                let lower_x = x.to_ascii_lowercase();
                let lower_y = y.to_ascii_lowercase();
                if lower_x != lower_y {
                    return lower_x.cmp(&lower_y);
                }
                left.next();
                right.next();
            }
        }
    }
}

/// Parse `[JM123456] Title` or `JM123456` into `(album_id, title)`.
pub fn parse_album_dir_name(name: &str) -> Option<(String, String)> {
    let trimmed = name.trim();
    if let Some(rest) = trimmed.strip_prefix("[JM") {
        let close = rest.find(']')?;
        let id = &rest[..close];
        if !id.is_empty() && id.chars().all(|ch| ch.is_ascii_digit()) {
            return Some((id.to_string(), rest[close + 1..].trim().to_string()));
        }
    }
    if let Some(rest) = trimmed.strip_prefix("JM") {
        if !rest.is_empty() && rest.chars().all(|ch| ch.is_ascii_digit()) {
            return Some((rest.to_string(), String::new()));
        }
    }
    None
}

/// Parse `[JM123456]Title.pdf` into `(album_id, title, kind)`.
pub fn parse_export_file_name(name: &str) -> Option<(String, String, String)> {
    let lower = name.to_ascii_lowercase();
    let kind = EXPORT_KINDS
        .iter()
        .find(|kind| lower.ends_with(&format!(".{kind}")))?;
    let stem = &name[..name.len() - kind.len() - 1];
    let rest = stem.strip_prefix("[JM")?;
    let close = rest.find(']')?;
    let id = &rest[..close];
    if id.is_empty() || !id.chars().all(|ch| ch.is_ascii_digit()) {
        return None;
    }
    Some((
        id.to_string(),
        rest[close + 1..].trim().to_string(),
        kind.to_string(),
    ))
}

fn parse_chapter_dir_name(name: &str) -> (u32, String) {
    let trimmed = name.trim_start();
    let digits: String = trimmed.chars().take_while(|ch| ch.is_ascii_digit()).collect();
    let index = digits.parse::<u32>().unwrap_or(0);
    let rest = trimmed[digits.len()..]
        .trim_start_matches(|ch: char| ch == '-' || ch == '_' || ch == '.' || ch == '、' || ch.is_whitespace())
        .trim();
    (index, rest.to_string())
}

fn chapter_label(index: u32, title: &str) -> String {
    let title = title.trim();
    if title.is_empty() {
        return if index > 0 {
            format!("第{index}话")
        } else {
            "正文".to_string()
        };
    }
    let looks_like_chapter = title.starts_with('第')
        && title
            .chars()
            .any(|ch| matches!(ch, '话' | '話' | '回' | '卷' | '集' | '章'));
    if looks_like_chapter {
        title.to_string()
    } else if index > 0 {
        format!("第{index}话 {title}")
    } else {
        title.to_string()
    }
}

fn list_images(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut images: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && is_image(path))
        .collect();
    images.sort_by(|a, b| natural_cmp(&file_name(a), &file_name(b)));
    images
}

pub fn scan_chapter_dirs(album_dir: &Path) -> Vec<LibraryChapter> {
    let Ok(entries) = fs::read_dir(album_dir) else {
        return Vec::new();
    };
    let mut chapters: Vec<LibraryChapter> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let images = list_images(&path);
        if images.is_empty() {
            continue;
        }
        let name = file_name(&path);
        let (index, title) = parse_chapter_dir_name(&name);
        chapters.push(LibraryChapter {
            index,
            title: chapter_label(index, &title),
            dir: path.to_string_lossy().to_string(),
            page_count: images.len() as u32,
            images: images
                .iter()
                .map(|image| image.to_string_lossy().to_string())
                .collect(),
        });
    }
    chapters.sort_by(|a, b| {
        (a.index == 0, a.index)
            .cmp(&(b.index == 0, b.index))
            .then_with(|| natural_cmp(&a.dir, &b.dir))
    });
    chapters
}

/// Download roots that may contain album folders / exports.
pub fn library_roots(state: &AppState) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push = |path: PathBuf| {
        let text = path.to_string_lossy().to_string();
        if text.trim().is_empty() {
            return;
        }
        let key = text.to_lowercase();
        if seen.insert(key) {
            roots.push(path);
        }
    };
    let settings = state.settings.lock().unwrap();
    if !settings.default_download_dir.trim().is_empty() {
        push(PathBuf::from(settings.default_download_dir.trim()));
    }
    drop(settings);
    let tasks = state.tasks.lock().unwrap();
    for task in tasks.iter() {
        if !task.options.download_dir.trim().is_empty() {
            push(PathBuf::from(task.options.download_dir.trim()));
        }
        if let Some(output) = &task.output_dir {
            if let Some(parent) = Path::new(output).parent() {
                push(parent.to_path_buf());
            }
        }
    }
    roots
}

struct AlbumBuilder {
    album_id: String,
    title: String,
    dirs: Vec<String>,
    chapters: Vec<LibraryChapter>,
    export_files: Vec<LibraryExport>,
    size_bytes: u64,
    updated_at: u64,
}

impl AlbumBuilder {
    fn new(album_id: String) -> Self {
        Self {
            album_id,
            title: String::new(),
            dirs: Vec::new(),
            chapters: Vec::new(),
            export_files: Vec::new(),
            size_bytes: 0,
            updated_at: 0,
        }
    }

    fn merge_chapters(&mut self, mut chapters: Vec<LibraryChapter>) {
        // Deduplicate by chapter index (a user may have downloaded with both
        // naming presets over time); keep the richer copy.
        for chapter in self.chapters.iter() {
            if chapter.index == 0 {
                continue;
            }
            chapters.retain(|candidate| candidate.index != chapter.index);
        }
        self.chapters.extend(chapters);
        self.chapters.sort_by(|a, b| {
            (a.index == 0, a.index)
                .cmp(&(b.index == 0, b.index))
                .then_with(|| natural_cmp(&a.dir, &b.dir))
        });
    }
}

pub fn scan_library(state: &AppState) -> Vec<LibraryAlbum> {
    let roots = library_roots(state);
    let mut albums: HashMap<String, AlbumBuilder> = HashMap::new();

    for root in &roots {
        let Ok(entries) = fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = file_name(&path);
            if path.is_dir() {
                let Some((album_id, title)) = parse_album_dir_name(&name) else {
                    continue;
                };
                let chapters = scan_chapter_dirs(&path);
                if chapters.is_empty() {
                    continue;
                }
                let builder = albums
                    .entry(album_id.clone())
                    .or_insert_with(|| AlbumBuilder::new(album_id.clone()));
                if builder.title.is_empty() && !title.is_empty() {
                    builder.title = title;
                }
                builder.dirs.push(path.to_string_lossy().to_string());
                for chapter in &chapters {
                    for image in &chapter.images {
                        if let Ok(metadata) = fs::metadata(image) {
                            builder.size_bytes += metadata.len();
                            builder.updated_at = builder.updated_at.max(modified_ms(&metadata));
                        }
                    }
                }
                builder.merge_chapters(chapters);
            } else if path.is_file() {
                let Some((album_id, title, kind)) = parse_export_file_name(&name) else {
                    continue;
                };
                let Ok(metadata) = fs::metadata(&path) else {
                    continue;
                };
                let builder = albums
                    .entry(album_id.clone())
                    .or_insert_with(|| AlbumBuilder::new(album_id.clone()));
                if builder.title.is_empty() && !title.is_empty() {
                    builder.title = title;
                }
                builder.size_bytes += metadata.len();
                builder.updated_at = builder.updated_at.max(modified_ms(&metadata));
                builder.export_files.push(LibraryExport {
                    path: path.to_string_lossy().to_string(),
                    kind,
                    size_bytes: metadata.len(),
                });
            }
        }
    }

    // Enrich titles from task history (works for the id-based naming preset
    // where folders are only `JM123456`).
    {
        let tasks = state.tasks.lock().unwrap();
        for task in tasks.iter() {
            if let Some(builder) = albums.get_mut(&task.album_id) {
                if builder.title.is_empty() && !task.title.trim().is_empty() {
                    builder.title = task.title.trim().to_string();
                }
            }
        }
    }

    let mut result: Vec<LibraryAlbum> = albums
        .into_values()
        .map(|mut builder| {
            builder.export_files.sort_by(|a, b| natural_cmp(&a.path, &b.path));
            builder.dirs.sort_by(|a, b| natural_cmp(a, b));
            builder.dirs.dedup();
            let total_pages = builder.chapters.iter().map(|chapter| chapter.page_count).sum();
            let cover_path = builder
                .chapters
                .first()
                .and_then(|chapter| chapter.images.first().cloned());
            let title = if builder.title.is_empty() {
                format!("JM{}", builder.album_id)
            } else {
                builder.title
            };
            LibraryAlbum {
                album_id: builder.album_id,
                title,
                dirs: builder.dirs,
                chapters: builder.chapters,
                export_files: builder.export_files,
                total_pages,
                size_bytes: builder.size_bytes,
                cover_path,
                updated_at: builder.updated_at,
            }
        })
        .collect();
    result.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| natural_cmp(&a.title, &b.title))
    });
    result
}

/// Which chapters of `album_id` already exist under `download_dir`.
pub fn album_local_status(
    download_dir: &str,
    album_id: &str,
    title: &str,
) -> LocalAlbumStatus {
    let base = PathBuf::from(download_dir.trim());
    let mut candidates: Vec<PathBuf> = Vec::new();
    let trimmed_title = title.trim();
    if !trimmed_title.is_empty() {
        candidates.push(base.join(format!("[JM{album_id}] {trimmed_title}")));
    }
    candidates.push(base.join(format!("[JM{album_id}]")));
    candidates.push(base.join(format!("JM{album_id}")));

    let mut status = LocalAlbumStatus::default();
    let mut seen_indices: HashSet<u32> = HashSet::new();
    for candidate in candidates {
        if !candidate.is_dir() {
            continue;
        }
        let chapters = scan_chapter_dirs(&candidate);
        if chapters.is_empty() {
            continue;
        }
        status.dirs.push(candidate.to_string_lossy().to_string());
        for chapter in chapters {
            if chapter.index > 0 && !seen_indices.insert(chapter.index) {
                continue;
            }
            status.total_pages += chapter.page_count;
            status.chapters.push(LocalChapterInfo {
                index: chapter.index,
                title: chapter.title,
                page_count: chapter.page_count,
                dir: chapter.dir,
            });
        }
    }
    status.chapters.sort_by(|a, b| {
        (a.index == 0, a.index)
            .cmp(&(b.index == 0, b.index))
            .then_with(|| natural_cmp(&a.dir, &b.dir))
    });
    status
}

fn canonical_key(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    text.trim_end_matches(['\\', '/']).to_lowercase()
}

pub fn delete_library_items(
    state: &AppState,
    album_id: &str,
    dirs: &[String],
    export_files: &[String],
    delete_originals: bool,
    delete_exports: bool,
) -> Result<LibraryDeleteResult, ApiError> {
    if !delete_originals && !delete_exports {
        return Err(ApiError::new(
            "INVALID_REQUEST",
            "请至少选择要删除的内容（原图文件或导出文件）。",
        ));
    }

    let roots: Vec<PathBuf> = library_roots(state);
    let root_keys: HashSet<String> = roots
        .iter()
        .filter_map(|root| fs::canonicalize(root).ok())
        .map(|root| canonical_key(&root))
        .collect();

    let ensure_direct_child = |target: &Path| -> Result<(), ApiError> {
        let parent = target.parent().ok_or_else(|| {
            ApiError::new("INVALID_PATH", "拒绝删除下载目录之外的路径。")
        })?;
        let parent_key = canonical_key(&fs::canonicalize(parent).map_err(|_| {
            ApiError::new("INVALID_PATH", "拒绝删除下载目录之外的路径。")
        })?);
        if !root_keys.contains(&parent_key) {
            return Err(ApiError::new("INVALID_PATH", "拒绝删除下载目录之外的路径。"));
        }
        Ok(())
    };

    let mut removed: Vec<String> = Vec::new();
    let mut failed: Vec<DeleteFailure> = Vec::new();

    if delete_originals {
        for dir in dirs {
            let path = PathBuf::from(dir);
            if !path.exists() {
                continue;
            }
            let name = file_name(&path);
            let parsed = parse_album_dir_name(&name);
            if !path.is_dir() || parsed.as_ref().map(|(id, _)| id.as_str()) != Some(album_id) {
                failed.push(DeleteFailure {
                    path: dir.clone(),
                    message: "目录名与作品编号不匹配，已跳过。".to_string(),
                });
                continue;
            }
            if let Err(error) = ensure_direct_child(&path) {
                failed.push(DeleteFailure {
                    path: dir.clone(),
                    message: error.message,
                });
                continue;
            }
            match fs::remove_dir_all(&path) {
                Ok(_) => removed.push(dir.clone()),
                Err(error) => failed.push(DeleteFailure {
                    path: dir.clone(),
                    message: format!("删除失败：{error}"),
                }),
            }
        }
    }

    if delete_exports {
        for file in export_files {
            let path = PathBuf::from(file);
            if !path.exists() {
                continue;
            }
            let name = file_name(&path);
            let parsed = parse_export_file_name(&name);
            if !path.is_file() || parsed.as_ref().map(|(id, _, _)| id.as_str()) != Some(album_id) {
                failed.push(DeleteFailure {
                    path: file.clone(),
                    message: "文件名与作品编号不匹配，已跳过。".to_string(),
                });
                continue;
            }
            if let Err(error) = ensure_direct_child(&path) {
                failed.push(DeleteFailure {
                    path: file.clone(),
                    message: error.message,
                });
                continue;
            }
            match fs::remove_file(&path) {
                Ok(_) => removed.push(file.clone()),
                Err(error) => failed.push(DeleteFailure {
                    path: file.clone(),
                    message: format!("删除失败：{error}"),
                }),
            }
        }
    }

    let removed_keys: HashSet<String> = removed
        .iter()
        .map(|path| canonical_key(Path::new(path)))
        .collect();

    let tasks_snapshot = {
        let mut tasks = state.tasks.lock().unwrap();
        tasks.retain(|task| {
            task.output_dir
                .as_ref()
                .map(|output| !removed_keys.contains(&canonical_key(Path::new(output))))
                .unwrap_or(true)
        });
        for task in tasks.iter_mut() {
            if task.album_id == album_id {
                task.export_files
                    .retain(|file| !removed_keys.contains(&canonical_key(Path::new(file))));
            }
        }
        tasks.clone()
    };
    state.save_tasks();

    Ok(LibraryDeleteResult {
        removed,
        failed,
        tasks: tasks_snapshot,
    })
}
