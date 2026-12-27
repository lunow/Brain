//! What the windows call (src/lib/docClient.ts). A window is a client of the
//! document server under its label.

use serde::Serialize;
use tauri::{State, Window};

use super::core::{DocState, FsOp, Reply, Update};
use super::driver::Docs;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    text: String,
    version: u64,
    state: DocState,
}

fn unexpected(reply: Reply) -> String {
    format!("unexpected answer: {reply:?}")
}

#[tauri::command]
pub async fn docs_open(window: Window, docs: State<'_, Docs>, path: String) -> Result<Opened, String> {
    match docs.open(window.label().to_string(), path).await? {
        Reply::Opened { text, version, state } => Ok(Opened { text, version, state }),
        Reply::OpenFailed(e) => Err(e),
        other => Err(unexpected(other)),
    }
}

#[tauri::command]
pub fn docs_close(window: Window, docs: State<'_, Docs>, path: String) {
    docs.close(window.label().to_string(), path);
}

/// "accepted", or "rejected" when the changes weren't based on the current
/// version. An error means the window should open the file again.
#[tauri::command]
pub async fn docs_push(docs: State<'_, Docs>, path: String, version: u64, updates: Vec<Update>) -> Result<&'static str, String> {
    match docs.push(path, version, updates).await? {
        Reply::Accepted => Ok("accepted"),
        Reply::Rejected => Ok("rejected"),
        Reply::Invalid(e) => Err(e),
        other => Err(unexpected(other)),
    }
}

#[tauri::command]
pub async fn docs_replace(docs: State<'_, Docs>, path: String, client_id: String, text: String) -> Result<(), String> {
    match docs.replace(client_id, path, text).await? {
        Reply::Accepted => Ok(()),
        Reply::Invalid(e) => Err(e),
        other => Err(unexpected(other)),
    }
}

/// The changes after `version`, or null if the window has to open the file
/// again to catch up.
#[tauri::command]
pub async fn docs_missed(docs: State<'_, Docs>, path: String, version: u64) -> Result<Option<Vec<Update>>, String> {
    match docs.missed(path, version).await? {
        Reply::Missed(updates) => Ok(updates),
        other => Err(unexpected(other)),
    }
}

#[tauri::command]
pub fn docs_refresh(docs: State<'_, Docs>, path: String) {
    docs.refresh(vec![path]);
}

#[tauri::command]
pub fn docs_keep_mine(docs: State<'_, Docs>, path: String) {
    docs.keep_mine(path);
}

#[tauri::command]
pub async fn docs_discard(docs: State<'_, Docs>, path: String) -> Result<bool, String> {
    Ok(matches!(docs.discard(path).await?, Reply::Done(true)))
}

/// Saves what's unsaved in `path` (a file or folder); true once it's on disk.
#[tauri::command]
pub async fn docs_flush(docs: State<'_, Docs>, path: String) -> Result<bool, String> {
    Ok(matches!(docs.flush_wait(path).await?, Reply::Done(true)))
}

#[tauri::command]
pub async fn docs_attention(docs: State<'_, Docs>) -> Result<Vec<String>, String> {
    Ok(docs.attention().await)
}

/// Text the window had stashed in localStorage before the server existed.
#[tauri::command]
pub fn docs_adopt(docs: State<'_, Docs>, path: String, base: Option<String>, text: String) {
    docs.adopt(path, base, text);
}

async fn relocate(docs: State<'_, Docs>, op: FsOp) -> Result<Option<String>, String> {
    match docs.relocate(op).await? {
        Reply::Relocated(result) => result,
        other => Err(unexpected(other)),
    }
}

/// Renames, moves and deletes go through the server, which saves what's
/// unsaved in them first and keeps saves away until they're done.
#[tauri::command]
pub async fn docs_rename(docs: State<'_, Docs>, path: String, new_name: String) -> Result<String, String> {
    relocate(docs, FsOp::Rename { path, new_name }).await?.ok_or_else(|| "renamed to nothing".into())
}

#[tauri::command]
pub async fn docs_move(docs: State<'_, Docs>, src_path: String, dest_dir: String) -> Result<String, String> {
    relocate(docs, FsOp::Move { path: src_path, dest_dir }).await?.ok_or_else(|| "moved to nothing".into())
}

#[tauri::command]
pub async fn docs_delete(docs: State<'_, Docs>, path: String) -> Result<(), String> {
    relocate(docs, FsOp::Delete { path }).await.map(|_| ())
}
