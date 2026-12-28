use notify::RecursiveMode;
use notify_debouncer_full::{new_debouncer, DebounceEventResult, Debouncer, RecommendedCache};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};

use crate::commands::ignore::is_ignored_dir;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

type AppDebouncer = Debouncer<notify::RecommendedWatcher, RecommendedCache>;

#[derive(Default)]
pub struct WatcherRegistry(Mutex<HashMap<String, AppDebouncer>>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FsChangedPayload {
    root_id: String,
    paths: Vec<String>,
}

/// A change nobody looking at the workspace can see: anything inside a hidden
/// folder (`.git`, editor and tool caches) or a folder every walk skips
/// (`target`, `node_modules`, ...), or a hidden file. Only the last path
/// component used to be checked, so a build writing into `target/` or git
/// packing objects reported a stream of changes, and each one made the
/// frontend re-list every folder on screen.
fn is_noise(root: &Path, path: &Path) -> bool {
    let relative = path.strip_prefix(root).unwrap_or(path);
    relative.components().any(|c| match c {
        Component::Normal(name) => name
            .to_str()
            .map(|n| n.starts_with('.') || is_ignored_dir(n))
            .unwrap_or(false),
        _ => false,
    })
}

/// Starts a debounced watcher for `path`, emitting `fs://changed` events
/// (~400ms debounce) so the frontend can invalidate its tree/file-list
/// caches and detect external edits to the currently open file.
pub fn watch_root(app: &AppHandle, registry: &WatcherRegistry, root_id: String, path: String) {
    let app_handle = app.clone();
    let root_id_for_handler = root_id.clone();
    let root = PathBuf::from(&path);

    let debouncer = new_debouncer(
        Duration::from_millis(400),
        None,
        move |result: DebounceEventResult| {
            let Ok(events) = result else { return };
            let paths: Vec<String> = events
                .iter()
                .flat_map(|e| e.paths.iter())
                .filter(|p| !is_noise(&root, p))
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            if paths.is_empty() {
                return;
            }
            // The document server looks again at the files it has open.
            if let Some(docs) = app_handle.try_state::<crate::docs::driver::Docs>() {
                docs.refresh(paths.clone());
            }
            let _ = app_handle.emit(
                "fs://changed",
                FsChangedPayload {
                    root_id: root_id_for_handler.clone(),
                    paths,
                },
            );
        },
    );

    let Ok(mut debouncer) = debouncer else { return };
    if debouncer.watch(Path::new(&path), RecursiveMode::Recursive).is_err() {
        return;
    }

    registry.0.lock().unwrap().insert(root_id, debouncer);
}

/// Watches every workspace, at launch. Walking a large one takes seconds, so
/// this runs on its own thread next to a window that's already in use:
/// - a workspace removed before its turn, or during it, isn't left watched;
/// - what changed before its watcher was there is looked at again after.
pub fn watch_workspaces(app: &AppHandle) {
    let roots = || crate::commands::workspace::get_workspace_roots(app.clone()).unwrap_or_default();
    let registry = app.state::<WatcherRegistry>();
    for root in roots() {
        let listed = || roots().iter().any(|r| r.id == root.id);
        if !listed() {
            continue;
        }
        watch_root(app, &registry, root.id.clone(), root.path.clone());
        if !listed() {
            unwatch_root(&registry, &root.id);
            continue;
        }
        let _ = app.emit("fs://changed", FsChangedPayload { root_id: root.id, paths: vec![root.path] });
    }
    if let Some(docs) = app.try_state::<crate::docs::driver::Docs>() {
        docs.refresh_all();
    }
}

pub fn unwatch_root(registry: &WatcherRegistry, root_id: &str) {
    registry.0.lock().unwrap().remove(root_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_changes_inside_hidden_and_build_folders() {
        let root = Path::new("/w");
        assert!(is_noise(root, Path::new("/w/project/.git/objects/ab/cdef")));
        assert!(is_noise(root, Path::new("/w/app/target/debug/deps/x.o")));
        assert!(is_noise(root, Path::new("/w/site/node_modules/pkg/README.md")));
        assert!(is_noise(root, Path::new("/w/notes/.draft.md")));
        assert!(!is_noise(root, Path::new("/w/notes/idea.md")));
        // A workspace that itself lives under a hidden folder still works.
        assert!(!is_noise(Path::new("/home/me/.notes"), Path::new("/home/me/.notes/a.md")));
    }
}
