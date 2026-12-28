//! More windows next to the main one (⇧⌘N, or "Open in New Window" on a
//! file). Each is a full Brain window; src/lib/windowRole.ts is where the
//! page learns which one it is and keeps its memory apart from the others.

use std::sync::Mutex;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// The window used last, which `brain <folder>` goes to (src/lib.rs).
pub struct RecentWindow(pub Mutex<String>);

impl Default for RecentWindow {
    fn default() -> Self {
        RecentWindow(Mutex::new("main".into()))
    }
}

/// A window came to the front.
pub fn focused(app: &AppHandle, label: &str) {
    *app.state::<RecentWindow>().0.lock().unwrap() = label.to_string();
}

/// The window used last that's still open, if any is.
pub fn recent_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let recent = app.state::<RecentWindow>().0.lock().unwrap().clone();
    app.get_webview_window(&recent).or_else(|| app.webview_windows().into_values().next())
}

/// What the page reads as `window.__BRAIN_WINDOW__` before anything else
/// runs. It goes in as JSON, so any path is a valid string literal.
fn init_script(label: &str, fresh: bool, file: Option<&str>, folder: Option<&str>) -> String {
    let payload = serde_json::json!({ "label": label, "fresh": fresh, "file": file, "folder": folder });
    format!("window.__BRAIN_WINDOW__ = {payload};")
}

/// The lowest `doc-N` no open window has. Reusing numbers is what lets a
/// window reopened at launch find what it remembered under its label;
/// capabilities/default.json grants `doc-*` the main window's permissions.
fn free_label(app: &AppHandle) -> String {
    (1..)
        .map(|n| format!("doc-{n}"))
        .find(|label| app.get_webview_window(label).is_none())
        .expect("some window number is free")
}

/// Gives a window the app's background from its first frame. Not on macOS,
/// where the window is transparent over the sidebar material.
fn with_background<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    app: &AppHandle,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    if cfg!(target_os = "macos") {
        return builder;
    }
    match crate::commands::launch::window_background(app) {
        Some(color) => builder.background_color(color),
        None => builder,
    }
}

/// The window the app starts with, as tauri.conf.json describes it.
pub fn open_main(app: &AppHandle) -> tauri::Result<()> {
    let config = app.config().app.windows.first().expect("the config has the main window").clone();
    with_background(WebviewWindowBuilder::from_config(app, &config)?, app).build()?;
    Ok(())
}

/// Opens a window: a new one on `file` (in `folder`, the workspace it was
/// opened from), or with `label` the window of that name reopened at launch
/// with what it remembered. An open window of that name is focused instead.
/// Returns the window's label.
///
/// Async on purpose: creating a window from a synchronous command deadlocks
/// on Windows.
#[tauri::command]
pub async fn open_window(
    app: AppHandle,
    label: Option<String>,
    file: Option<String>,
    folder: Option<String>,
) -> Result<String, String> {
    if let Some(label) = &label {
        if !label.starts_with("doc-") || label[4..].parse::<u32>().is_err() {
            return Err(format!("not a window label: {label}"));
        }
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.set_focus();
            return Ok(label.clone());
        }
    }
    let fresh = label.is_none();
    let label = label.unwrap_or_else(|| free_label(&app));

    // Mirrors the main window in tauri.conf.json / tauri.linux.conf.json.
    let script = init_script(&label, fresh, file.as_deref(), folder.as_deref());
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title("Brain")
        .inner_size(1680.0, 1000.0)
        .initialization_script(script);

    #[cfg(target_os = "macos")]
    let builder = builder
        .min_inner_size(900.0, 600.0)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(false)
        .transparent(true)
        .effects(
            tauri::window::EffectsBuilder::new()
                .effect(tauri::window::Effect::Sidebar)
                .build(),
        );

    #[cfg(target_os = "linux")]
    let builder = builder.min_inner_size(360.0, 300.0).decorations(false);

    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let builder = builder.min_inner_size(900.0, 600.0);

    with_background(builder, &app).build().map_err(|e| e.to_string())?;
    Ok(label)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_the_path_in_the_init_script() {
        assert_eq!(
            init_script("doc-2", true, Some(r#"/notes/a "quoted" \ name.md"#), None),
            r#"window.__BRAIN_WINDOW__ = {"file":"/notes/a \"quoted\" \\ name.md","folder":null,"fresh":true,"label":"doc-2"};"#
        );
    }
}
