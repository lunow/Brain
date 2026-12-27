//! Text that couldn't be saved, kept for the next launch: one JSON file per
//! document in the app's data folder (`<app data>/unsaved/`). It used to live
//! in the webview's localStorage, which a window could fill up (about 5 MB)
//! and which clearing the webview's data would take with it.

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use super::core::{StashStore, Stashed};
use crate::commands::files::write_atomically;

#[derive(Serialize, Deserialize)]
struct Entry {
    path: String,
    base: Option<String>,
    text: String,
}

pub struct FileStash {
    dir: PathBuf,
}

impl FileStash {
    pub fn new(dir: PathBuf) -> FileStash {
        FileStash { dir }
    }

    /// One file per document. Its name is a hash of the document's path (a
    /// path can be longer than a file name may be); the path itself is in
    /// the file, which is what's trusted.
    fn file_for(&self, path: &str) -> PathBuf {
        self.dir.join(format!("{:016x}.json", fnv1a(path.as_bytes())))
    }
}

/// A hash that stays the same across Rust versions, unlike std's.
fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325, |hash, b| (hash ^ u64::from(*b)).wrapping_mul(0x100000001b3))
}

impl StashStore for FileStash {
    fn put(&mut self, path: &str, base: Option<&str>, text: &str) -> bool {
        if fs::create_dir_all(&self.dir).is_err() {
            return false;
        }
        let entry = Entry { path: path.into(), base: base.map(Into::into), text: text.into() };
        let Ok(json) = serde_json::to_vec(&entry) else { return false };
        write_atomically(&self.file_for(path).to_string_lossy(), &json).is_ok()
    }

    fn remove(&mut self, path: &str) {
        let _ = fs::remove_file(self.file_for(path));
    }

    fn list(&self) -> Vec<Stashed> {
        let Ok(entries) = fs::read_dir(&self.dir) else { return Vec::new() };
        entries
            .flatten()
            .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
            .filter_map(|e| serde_json::from_slice::<Entry>(&fs::read(e.path()).ok()?).ok())
            .map(|e| Stashed { path: e.path, base: e.base, text: e.text })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_text_across_instances_and_forgets_it_when_told() {
        let dir = std::env::temp_dir().join(format!("brain-stash-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let mut stash = FileStash::new(dir.clone());
        assert!(stash.put("/w/a.md", Some("one"), "one two"));
        assert!(stash.put("/w/b.md", None, "b"));

        let mut listed = FileStash::new(dir.clone()).list();
        listed.sort_by(|a, b| a.path.cmp(&b.path));
        assert_eq!(
            listed,
            [
                Stashed { path: "/w/a.md".into(), base: Some("one".into()), text: "one two".into() },
                Stashed { path: "/w/b.md".into(), base: None, text: "b".into() },
            ]
        );

        stash.remove("/w/a.md");
        assert_eq!(stash.list().len(), 1);
        fs::remove_dir_all(&dir).unwrap();
    }
}
