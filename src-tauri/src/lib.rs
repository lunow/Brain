mod cli;
mod commands;
mod docs;
mod watcher;
mod windows;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, RunEvent, WindowEvent};
use watcher::WatcherRegistry;

/// The folder passed on the command line at first launch (`brain <folder>`),
/// consumed once by the frontend via `get_launch_folder`. A launch while the
/// app is already running is handled separately, live, by the single-
/// instance plugin below (event "cli://open-folder") — this only covers the
/// process's own first launch, before any frontend listener could exist.
struct LaunchFolder(Mutex<Option<String>>);

#[tauri::command]
fn get_launch_folder(state: tauri::State<'_, LaunchFolder>) -> Option<String> {
    state.0.lock().unwrap().take()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let cli_args: Vec<String> = std::env::args().skip(1).collect();
    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("/"));
    // A first launch has only the main window: -n makes no difference.
    let initial_folder = cli::parse_cli(&cli_args, &cwd).folder;

    tauri::Builder::default()
        // Must be registered before any other plugin (Tauri requirement).
        // Fires in the FIRST instance whenever `brain <folder>` runs again
        // while it's already open — argv[0] is the executable path, so the
        // folder argument (if any) is argv[1..].
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let args = if argv.len() > 1 { argv[1..].to_vec() } else { Vec::new() };
            let request = cli::parse_cli(&args, std::path::Path::new(&cwd));
            // `brain -n [<folder>]`, or no window left to take it: a new
            // window, with the folder added as a workspace first.
            let target = if request.new_window { None } else { windows::recent_window(app) };
            let Some(window) = target else {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(folder) = &request.folder {
                        let registry = app.state::<WatcherRegistry>();
                        let _ = commands::workspace::add_root_folder(app.clone(), registry, folder.clone());
                    }
                    let _ = windows::open_window(app.clone(), None, None, request.folder).await;
                });
                return;
            };
            // `brain <folder>`: the window used last takes it.
            if let Some(folder) = request.folder {
                let _ = app.emit_to(window.label(), "cli://open-folder", folder);
            }
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }))
        .manage(LaunchFolder(Mutex::new(initial_folder)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(WatcherRegistry::default())
        .manage(windows::RecentWindow::default())
        .setup(|app| {
            // The editor draws its own, steady cursor (caret.ts). This is for
            // every other field, table cells included: only for this app.
            #[cfg(target_os = "linux")]
            if let Some(settings) = gtk::Settings::default() {
                gtk::prelude::GtkSettingsExt::set_gtk_cursor_blink(&settings, false);
            }
            let app_handle = app.handle().clone();
            // Started before the watchers, which tell it about changed files.
            let stash_dir = app.path().app_data_dir()?.join("unsaved");
            app.manage(docs::driver::Docs::start(app_handle.clone(), stash_dir));
            // Built here rather than by Tauri ("create": false in the config)
            // so it can start in the right color.
            windows::open_main(&app_handle)?;
            // Off the main thread: the window isn't drawn until setup
            // returns, and this takes seconds on a large workspace.
            std::thread::spawn(move || watcher::watch_workspaces(&app_handle));
            Ok(())
        })
        // A window that's gone shows no files any more: what it typed is
        // saved now rather than at the next timer.
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(true) = event {
                windows::focused(window.app_handle(), window.label());
            }
            if let WindowEvent::Destroyed = event {
                if let Some(docs) = window.try_state::<docs::driver::Docs>() {
                    docs.client_gone(window.label().to_string());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_launch_folder,
            docs::commands::docs_open,
            docs::commands::docs_close,
            docs::commands::docs_push,
            docs::commands::docs_replace,
            docs::commands::docs_missed,
            docs::commands::docs_refresh,
            docs::commands::docs_keep_mine,
            docs::commands::docs_discard,
            docs::commands::docs_flush,
            docs::commands::docs_attention,
            docs::commands::docs_adopt,
            docs::commands::docs_rename,
            docs::commands::docs_move,
            docs::commands::docs_delete,
            windows::open_window,
            commands::tree::list_dir_children,
            commands::tree::list_all_folders,
            commands::tree::get_folder_stats,
            commands::files::read_file,
            commands::files::write_file,
            commands::files::write_binary_file,
            commands::files::list_markdown_files,
            commands::workspace::get_workspace_roots,
            commands::workspace::add_root_folder,
            commands::workspace::remove_root_folder,
            commands::workspace::set_root_language,
            commands::crud::create_file,
            commands::crud::create_folder,
            commands::crud::reveal_in_finder,
            commands::crud::duplicate_entry,
            commands::launch::set_window_background,
            commands::settings::get_settings,
            commands::settings::set_settings,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Quitting (⌘Q, or the last window closing) waits until every
            // file is saved, or stashed if it can't be, at most a few
            // seconds. The second request, from app.exit below, goes through.
            static SAVED: AtomicBool = AtomicBool::new(false);
            if let RunEvent::ExitRequested { api, .. } = event {
                if SAVED.swap(true, Ordering::SeqCst) {
                    return;
                }
                api.prevent_exit();
                let app = app.clone();
                let docs = app.state::<docs::driver::Docs>().inner().clone();
                std::thread::spawn(move || {
                    docs.exit_blocking();
                    app.exit(0);
                });
            }
        });
}
