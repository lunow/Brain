use super::ignore::is_ignored_dir;
use serde::Serialize;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

#[tauri::command(async)]
pub fn read_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|e| e.to_string())
}

/// Replaces `path`'s content so that at every moment, crash and power loss
/// included, the file holds either all of the old content or all of the new:
/// written to a sibling temp file, forced to disk, then renamed over the
/// target. Writes through a symlink rather than replacing it, and keeps the
/// file's permissions.
pub(crate) fn write_atomically(path: &str, data: &[u8]) -> Result<(), String> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);

    let target = fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path));
    let file_name = target.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    // Unique per write: two at once must not share a temp file.
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp_path = target.with_file_name(format!(".{file_name}.write-tmp-{}-{n}", std::process::id()));

    let write = || -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp_path)?;
        file.write_all(data)?;
        if let Ok(metadata) = fs::metadata(&target) {
            file.set_permissions(metadata.permissions())?;
        }
        file.sync_all()?;
        fs::rename(&tmp_path, &target)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        e.to_string()
    })
}

#[tauri::command(async)]
pub fn write_file(path: String, content: String) -> Result<(), String> {
    write_atomically(&path, content.as_bytes())
}

/// Writes arbitrary bytes (e.g. an exported PDF).
#[tauri::command(async)]
pub fn write_binary_file(path: String, data: Vec<u8>) -> Result<(), String> {
    write_atomically(&path, &data)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownFileEntry {
    pub name: String,
    pub path: String,
    pub modified_at: i64,
    pub size: u64,
    pub preview: String,
}

/// Lists markdown files under `folder_path`, powering the middle column.
/// Non-recursive by default (immediate files only), matching Finder-column
/// conventions; pass `recursive: true` to opt into a flattened descendant
/// listing via the "Include subfolders" toggle. `include_preview` controls
/// whether each file's content is read to build a preview snippet — callers
/// that only need name/path (e.g. the Cmd+K palette, which recurses across
/// every workspace root) should pass `false` to skip that I/O entirely.
/// `include_csv` additionally lists `.csv` files (opened in the table view)
/// for the callers that browse files — the tree and the palette — while the
/// note graph, which only links notes, leaves it off.
#[tauri::command(async)]
pub fn list_markdown_files(
    folder_path: String,
    recursive: bool,
    include_preview: bool,
    include_csv: Option<bool>,
) -> Result<Vec<MarkdownFileEntry>, String> {
    let filter = FileFilter {
        recursive,
        include_preview,
        include_csv: include_csv.unwrap_or(false),
    };
    let mut entries = Vec::new();
    collect_markdown_files(Path::new(&folder_path), &filter, &mut entries)?;
    entries.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(entries)
}

struct FileFilter {
    recursive: bool,
    include_preview: bool,
    include_csv: bool,
}

fn collect_markdown_files(dir: &Path, filter: &FileFilter, out: &mut Vec<MarkdownFileEntry>) -> Result<(), String> {
    let read_dir = fs::read_dir(dir).map_err(|e| e.to_string())?;

    for entry in read_dir {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }

        let file_type = entry.file_type().map_err(|e| e.to_string())?;
        if file_type.is_dir() {
            if filter.recursive && !is_ignored_dir(&name) {
                collect_markdown_files(&entry.path(), filter, out)?;
            }
            continue;
        }

        let lower = name.to_lowercase();
        let is_csv = lower.ends_with(".csv");
        if !(lower.ends_with(".md") || (filter.include_csv && is_csv)) {
            continue;
        }

        let metadata = entry.metadata().map_err(|e| e.to_string())?;
        let modified_at = metadata
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        // A CSV's "preview" would be its first row of raw cells — noise in a
        // snippet, and the file can be large — so it never gets one.
        let preview = if filter.include_preview && !is_csv {
            build_preview(&fs::read_to_string(entry.path()).unwrap_or_default())
        } else {
            String::new()
        };

        out.push(MarkdownFileEntry {
            name,
            path: entry.path().to_string_lossy().to_string(),
            modified_at,
            size: metadata.len(),
            preview,
        });
    }

    Ok(())
}

/// Strips a leading YAML frontmatter block and common markdown punctuation,
/// then takes the first ~150 characters as a middle-column preview snippet.
fn build_preview(content: &str) -> String {
    let mut body = content;
    if let Some(stripped) = body.strip_prefix("---\n") {
        if let Some(end) = stripped.find("\n---") {
            body = &stripped[end + 4..];
        }
    }

    let text: String = body
        .lines()
        .map(|line| {
            line.trim()
                .trim_start_matches(|c: char| "#>-*`".contains(c) || c.is_whitespace())
        })
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join(" ");

    text.chars().take(150).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::{self as stdfs, File};

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("write-files-test-{name}-{}", std::process::id()));
        let _ = stdfs::remove_dir_all(&dir);
        stdfs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn build_preview_strips_frontmatter_and_punctuation() {
        let content = "---\ntitle: Hello\n---\n# Heading\n\nSome **bold** text here.\n- item one\n";
        let preview = build_preview(content);
        assert_eq!(preview, "Heading Some **bold** text here. item one");
    }

    #[test]
    fn build_preview_truncates_to_150_chars() {
        let long_line = "a".repeat(300);
        let preview = build_preview(&long_line);
        assert_eq!(preview.chars().count(), 150);
    }

    #[test]
    fn list_markdown_files_filters_and_excludes_hidden_and_non_md() {
        let dir = temp_dir("filter");
        File::create(dir.join("note.md")).unwrap().write_all(b"hello").unwrap();
        File::create(dir.join("readme.txt")).unwrap();
        File::create(dir.join(".hidden.md")).unwrap();
        stdfs::create_dir_all(dir.join("sub")).unwrap();
        File::create(dir.join("sub/nested.md")).unwrap();

        let entries = list_markdown_files(dir.to_string_lossy().to_string(), false, true, None).unwrap();
        let names: Vec<String> = entries.iter().map(|e| e.name.clone()).collect();
        assert_eq!(names, vec!["note.md"]);

        stdfs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_markdown_files_includes_csv_only_when_asked() {
        let dir = temp_dir("csv");
        File::create(dir.join("note.md")).unwrap();
        File::create(dir.join("Data.CSV")).unwrap().write_all(b"a,b\n1,2\n").unwrap();
        File::create(dir.join("other.txt")).unwrap();

        let without = list_markdown_files(dir.to_string_lossy().to_string(), false, true, None).unwrap();
        assert_eq!(without.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["note.md"]);

        let with = list_markdown_files(dir.to_string_lossy().to_string(), false, true, Some(true)).unwrap();
        assert_eq!(with.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["Data.CSV", "note.md"]);
        assert_eq!(with[0].preview, "");

        stdfs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_markdown_files_skips_content_read_when_preview_disabled() {
        let dir = temp_dir("no-preview");
        File::create(dir.join("note.md")).unwrap().write_all(b"# Heading\nBody text").unwrap();

        let entries = list_markdown_files(dir.to_string_lossy().to_string(), false, false, None).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].preview, "");

        stdfs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_markdown_files_recursive_skips_dependency_and_build_folders() {
        let dir = temp_dir("ignored-dirs");
        File::create(dir.join("note.md")).unwrap();
        stdfs::create_dir_all(dir.join("node_modules/some-package")).unwrap();
        File::create(dir.join("node_modules/some-package/README.md")).unwrap();
        stdfs::create_dir_all(dir.join("dist")).unwrap();
        File::create(dir.join("dist/generated.md")).unwrap();
        stdfs::create_dir_all(dir.join("notes")).unwrap();
        File::create(dir.join("notes/real.md")).unwrap();

        let entries = list_markdown_files(dir.to_string_lossy().to_string(), true, false, None).unwrap();
        let mut names: Vec<String> = entries.iter().map(|e| e.name.clone()).collect();
        names.sort();
        assert_eq!(names, vec!["note.md", "real.md"]);

        stdfs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn list_markdown_files_recursive_includes_nested() {
        let dir = temp_dir("recursive");
        File::create(dir.join("top.md")).unwrap();
        stdfs::create_dir_all(dir.join("sub")).unwrap();
        File::create(dir.join("sub/nested.md")).unwrap();

        let entries = list_markdown_files(dir.to_string_lossy().to_string(), true, true, None).unwrap();
        let mut names: Vec<String> = entries.iter().map(|e| e.name.clone()).collect();
        names.sort();
        assert_eq!(names, vec!["nested.md", "top.md"]);

        stdfs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn write_file_replaces_content_and_leaves_no_temp_file() {
        let dir = temp_dir("write");
        let path = dir.join("note.md");
        stdfs::write(&path, "old").unwrap();
        write_file(path.to_string_lossy().to_string(), "new".into()).unwrap();
        assert_eq!(stdfs::read_to_string(&path).unwrap(), "new");
        assert_eq!(stdfs::read_dir(&dir).unwrap().count(), 1);
        assert!(write_file(dir.join("gone/note.md").to_string_lossy().to_string(), "x".into()).is_err());
        stdfs::remove_dir_all(&dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn write_file_keeps_symlinks_and_permissions() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = temp_dir("write-symlink");
        let real = dir.join("real.md");
        let link = dir.join("link.md");
        stdfs::write(&real, "old").unwrap();
        stdfs::set_permissions(&real, stdfs::Permissions::from_mode(0o640)).unwrap();
        symlink(&real, &link).unwrap();
        write_file(link.to_string_lossy().to_string(), "new".into()).unwrap();
        assert!(stdfs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(stdfs::read_to_string(&real).unwrap(), "new");
        assert_eq!(stdfs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o640);
        stdfs::remove_dir_all(&dir).unwrap();
    }
}
