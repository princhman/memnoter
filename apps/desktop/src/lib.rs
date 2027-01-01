use memnoter_core::{Core, CoreError};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, Manager};
mod agent_chats;
mod agents;
mod latex;
mod import_folder;
mod import_anki;
mod export_cards;
mod pdf_picker;
mod local_backup;
#[cfg(desktop)]
mod onboarding_sandbox;
#[cfg(target_os = "macos")]
mod menu;
#[cfg(target_os = "macos")]
mod navigation_swipe;
#[cfg(target_os = "macos")]
mod selection_limit;
#[cfg(all(target_os = "macos", debug_assertions))]
mod speech;
mod spelling;
mod windows;
mod sync_credentials;
#[cfg(debug_assertions)]
mod development_data;
#[cfg(target_os = "macos")]
mod drawing;
#[cfg(desktop)]
mod recording;
#[derive(Default)]
struct ExitGate(AtomicBool);
#[tauri::command]
fn confirm_exit(window: tauri::WebviewWindow) -> Result<(), String> {
    if !windows::exit_ready(&window, false) { return Err("Other windows are still saving.".into()); }
    let app = window.app_handle();
    app.state::<ExitGate>().0.store(true, Ordering::SeqCst);
    app.state::<std::sync::Arc<memnoter_latex::Compiler>>().shutdown();
    app.exit(0);
    Ok(())
}

// Restarts skip ExitRequested's prevent_exit, so the frontend must have
// finished its save checks before calling this.
#[tauri::command]
fn confirm_restart(window: tauri::WebviewWindow) -> Result<(), String> {
    if !windows::exit_ready(&window, true) { return Err("Other windows are still saving.".into()); }
    let app = window.app_handle();
    app.state::<ExitGate>().0.store(true, Ordering::SeqCst);
    app.state::<std::sync::Arc<memnoter_latex::Compiler>>().shutdown();
    #[cfg(desktop)]
    recording::shutdown(app);
    app.state::<agents::Agents>().stop_all();
    app.restart();
}

#[tauri::command]
async fn core(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, std::sync::Arc<Core>>,
    app: tauri::AppHandle,
    command: String,
    args: serde_json::Value,
) -> Result<serde_json::Value, CoreError> {
    let core = state.inner().clone();
    let backup_gate = app
        .state::<std::sync::Arc<local_backup::BackupGate>>()
        .inner()
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        match command.as_str() {
            "sync_credentials_save" => {
                sync_credentials::save(&core, &args["account"])?;
                return Ok(serde_json::Value::Null);
            }
            "sync_credentials_load" => return sync_credentials::load(&core),
            "sync_credentials_delete" => {
                sync_credentials::delete(&core)?;
                return Ok(serde_json::Value::Null);
            }
            "local_backup_settings"
            | "local_backup_image_types"
            | "local_backup_markdown_hash"
            | "set_local_backup_enabled"
            | "set_local_backup_layout"
            | "read_local_backup_edits"
            | "resolve_local_backup_edits"
            | "write_local_backup" => {
                return local_backup::dispatch(&core, &backup_gate, &command, args)
                    .map_err(CoreError::Storage);
            }
            _ => {}
        }
        let app = window.app_handle();
        let windows = app.state::<windows::Windows>();
        let _creation = if matches!(command.as_str(), "restore_backup" | "cleanup_files") {
            Some(windows.creation.lock().unwrap())
        } else {
            None
        };
        let secondary_open = || app.webview_windows().keys().any(|label| label.starts_with("note-"));
        if command == "restore_backup" && (window.label() != "main" || secondary_open() || windows.installing.load(Ordering::SeqCst)) {
            return Err(CoreError::Storage("Close other windows before restoring a backup.".into()));
        }
        if command == "cleanup_files" && (window.label() != "main" || secondary_open()) {
            return Ok(serde_json::json!([]));
        }
        let result = memnoter_core::dispatch(&core, &command, &args.to_string())?;
        if command == "restore_backup" {
            // The main webview must reload its caches before it opens another window.
            windows.restoring.store(true, Ordering::SeqCst);
        }
        let result = serde_json::from_str(&result).map_err(|e| CoreError::Storage(e.to_string()))?;
        windows::announce(app, window.label(), &command, &args, &result);
        Ok(result)
    })
    .await
    .map_err(|e| CoreError::Storage(e.to_string()))?
}

pub fn run() {
    let context = tauri::generate_context!();
    // Elevated Windows runners ignore WebView2 environment overrides. Pass
    // the harness arguments through the native options in the test build only.
    #[cfg(feature = "windows-smoke")]
    let context = {
        let mut context = context;
        if context.config().identifier == "com.vladyslavnalyvaiko.memnoter.smoke" {
            context.config_mut().app.windows[0].additional_browser_args =
                std::env::var("MEMNOTER_SMOKE_BROWSER_ARGS").ok();
        }
        context
    };
    #[cfg(desktop)]
    if std::env::args_os().skip(1).any(|arg| arg == onboarding_sandbox::FLAG) {
        if let Err(error) = onboarding_sandbox::run(context) {
            eprintln!("Could not open the Memnoter tour: {error}");
            rfd::MessageDialog::new()
                .set_level(rfd::MessageLevel::Error)
                .set_title("Could not open the Memnoter tour")
                .set_description(error.to_string())
                .show();
        }
        return;
    }
    spelling::apply_saved_language(&context.config().identifier);
    let builder = tauri::Builder::default();
    #[cfg(all(desktop, debug_assertions))]
    let builder = builder.append_invoke_initialization_script(
        "window.__MEMNOTER_ONBOARDING_DEBUG__ = true;",
    );
    #[cfg(target_os = "macos")]
    let builder = builder.manage(drawing::DrawingGate::default());
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu::build).on_menu_event(menu::handle_event);

    // iOS apps update through the App Store and can't restart themselves.
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .plugin(tauri_plugin_opener::init())
        .manage(latex::WindowProjects::default())
        .manage(latex::ArchiveRequests::default())
        .manage(agents::Agents::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                latex::close_window(window);
                window.state::<agents::Agents>().stop_window(window.label());
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if !window.app_handle().state::<ExitGate>().0.load(Ordering::SeqCst) {
                    // Keep the webview alive until its existing safe-exit flow
                    // has flushed edits. Otherwise ExitRequested can leave a
                    // process with no window and no handler to finish exiting.
                    api.prevent_close();
                    #[cfg(target_os = "macos")]
                    drawing::close(window.app_handle(), Some(window.label()));
                    #[cfg(any(windows, target_os = "linux"))]
                    if recording::on_close(window) {
                        return;
                    }
                    windows::close_requested(window);
                }
            }
        })
        .setup(|app| {
            #[cfg(debug_assertions)]
            let data_dir = development_data::directory(
                std::env::var_os("MEMNOTER_DATA_DIR"), &app.path().app_data_dir()?,
            )?;
            #[cfg(not(debug_assertions))]
            let data_dir = app.path().app_data_dir()?;
            let core = std::sync::Arc::new(
                Core::open(data_dir)
                .expect("Failed to init db."),
            );
            #[cfg(debug_assertions)]
            if std::env::var_os("MEMNOTER_DATA_DIR").is_some() {
                app.asset_protocol_scope()
                    .allow_directory(core.data_dir().join("files"), true)?;
            }
            #[cfg(target_os = "macos")]
            if let Some(window) = app.get_webview_window("main") {
                windows::configure_macos_webview(&window)?;
                navigation_swipe::install(app.handle().clone());
            }
            sync_credentials::migrate(&core)?;
            let handle = app.handle().clone();
            core.set_outbox_callback(std::sync::Arc::new(move || {
                if let Err(error) = handle.emit(memnoter_core::sync::OUTBOX_EVENT, ()) {
                    eprintln!("Unable to announce sync outbox: {error}");
                }
            }));
            app.manage(std::sync::Arc::new(local_backup::BackupGate::default()));
            app.manage(std::sync::Arc::new(memnoter_latex::Compiler::new(core.data_dir().join("latex"))));
            app.manage(core.clone());
            app.manage(ExitGate::default());
            app.manage(windows::Windows::default());
            // Long-running windows may stay open for days. The core checks the
            // persisted snapshot time, including backups made manually.
            let weak = std::sync::Arc::downgrade(&core);
            std::thread::spawn(move || {
                while let Some(core) = weak.upgrade() {
                    if let Err(error) = memnoter_core::backups::daily_backup(&core) {
                        eprintln!("Daily backup failed: {error}");
                    }
                    drop(core);
                    std::thread::sleep(std::time::Duration::from_secs(3600));
                }
            });
            #[cfg(desktop)]
            recording::start(app.handle(), core.clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(all(target_os = "macos", debug_assertions))]
            speech::read_aloud,
            #[cfg(target_os = "macos")]
            drawing::edit_drawing,
            #[cfg(target_os = "macos")]
            drawing::drawing_committed,
            #[cfg(target_os = "macos")]
            drawing::convert_ink,
            #[cfg(target_os = "macos")]
            drawing::edit_handwriting,
            #[cfg(target_os = "macos")]
            drawing::handwriting_committed,
            #[cfg(target_os = "macos")]
            menu::set_editor_history,
            #[cfg(desktop)]
            recording::recording_status,
            #[cfg(desktop)]
            recording::recording_configure,
            #[cfg(desktop)]
            recording::recording_download,
            #[cfg(desktop)]
            recording::recording_cancel_download,
            #[cfg(desktop)]
            recording::recording_delete_model,
            #[cfg(any(target_os = "linux", windows))]
            recording::recording_wav,
            #[cfg(any(target_os = "linux", windows))]
            recording::recording_seconds,
            #[cfg(any(target_os = "linux", windows))]
            recording::recording_close_asked,
            #[cfg(any(target_os = "linux", windows))]
            recording::recording_stop_and_close,
            #[cfg(desktop)]
            recording::recording_start,
            #[cfg(desktop)]
            recording::recording_stop,
            #[cfg(desktop)]
            recording::recording_cut,
            #[cfg(desktop)]
            recording::recording_take_saved,
            #[cfg(desktop)]
            recording::recording_progress,
            #[cfg(desktop)]
            recording::recording_retry,
            #[cfg(desktop)]
            recording::clip_start,
            #[cfg(desktop)]
            recording::clip_stop,
            #[cfg(desktop)]
            recording::clip_done,
            #[cfg(any(target_os = "linux", windows))]
            recording::clip_wav,
            windows::open_window,
            windows::show_main_settings,
            windows::request_desktop_file,
            windows::confirm_window_close,
            windows::cancel_window_exit,
            windows::request_restart,
            windows::primary_window_ready,
            windows::set_update_installing,
            confirm_exit,
            confirm_restart,
            core,
            #[cfg(desktop)]
            onboarding_sandbox::launch_onboarding_sandbox,
            local_backup::pick_local_backup_folder,
            import_folder::pick_import_folder,
            import_folder::pick_import_image_folder,
            import_anki::pick_anki_package,
            import_anki::open_anki_bytes,
            import_anki::read_anki_media,
            import_anki::begin_anki_media,
            import_anki::stage_anki_media,
            import_anki::import_anki_module,
            import_anki::discard_anki_media,
            import_anki::close_anki_package,
            export_cards::export_cards,
            export_cards::cancel_card_export,
            pdf_picker::pick_pdfs,
            pdf_picker::pick_documents,
            pdf_picker::save_document_as,
            pdf_picker::save_download,
            pdf_picker::print_document,
            latex::latex_fetch_archive,
            latex::latex_abort_archive,
            latex::latex_status,
            latex::latex_install,
            latex::latex_put_blob,
            latex::latex_missing_blobs,
            latex::latex_compile,
            latex::latex_cancel,
            latex::latex_warm_project,
            latex::latex_close_project,
            latex::latex_disable_instant,
            latex::latex_sync_forward,
            latex::latex_sync_inverse,
            agents::agent_probe,
            agents::agent_setup,
            agents::agent_setup_cancel,
            agents::agent_setup_status,
            agents::agent_start,
            agents::agent_send,
            agents::agent_account,
            agents::agent_sign_in,
            agents::agent_stop,
            agents::agent_stop_all,
            agent_chats::agent_chat_list,
            agent_chats::agent_chat_read,
            agent_chats::agent_chat_write,
            agent_chats::agent_chat_delete,
            spelling::check_spelling,
            spelling::add_to_dictionary,
            spelling::spelling_languages,
            spelling::set_spelling_language,
            import_folder::read_import_images
        ])
        .build(context)
        .expect("error while building tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                app.state::<std::sync::Arc<memnoter_latex::Compiler>>().shutdown();
                #[cfg(desktop)]
                recording::shutdown(app);
                app.state::<agents::Agents>().stop_all();
            }
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = event {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.show();
                    let _ = main.set_focus();
                }
            }
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !app.state::<ExitGate>().0.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    #[cfg(target_os = "macos")]
                    drawing::close(app, None);
                    if let Err(error) = windows::begin_exit(app, false) {
                        eprintln!("Unable to request safe exit: {error}");
                    }
                }
            }
        });
}
