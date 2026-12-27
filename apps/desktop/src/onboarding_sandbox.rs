use memnoter_core::{Core, CoreError};
use serde_json::{json, Value};
use std::{
    error::Error,
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{Manager, WebviewWindowBuilder, Wry};
use uuid::Uuid;

pub const FLAG: &str = "--onboarding-sandbox";
const TITLE: &str = "Memnoter Tour";
type Result<T> = std::result::Result<T, Box<dyn Error>>;

pub fn check_platform() -> std::result::Result<(), String> {
    #[cfg(target_os = "macos")]
    if objc2_foundation::NSProcessInfo::processInfo()
        .operatingSystemVersion()
        .majorVersion
        < 14
    {
        return Err("The tour requires macOS 14 or later to isolate its web storage.".into());
    }
    Ok(())
}

#[tauri::command]
pub fn launch_onboarding_sandbox() -> std::result::Result<(), String> {
    check_platform()?;
    let mut child = std::process::Command::new(std::env::current_exe().map_err(|e| e.to_string())?)
        .arg(FLAG)
        .spawn()
        .map_err(|e| e.to_string())?;
    // Reap the child on Unix, without tying the tour's lifetime to the launcher.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

struct Sandbox {
    id: Uuid,
    directory: PathBuf,
    lease: File,
}

fn directory_is_plain(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & REPARSE_POINT != 0 {
            return false;
        }
    }
    metadata.file_type().is_dir()
}

fn root_lock(root: &Path) -> io::Result<File> {
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join("sessions.lock"))?;
    lock.lock()?;
    Ok(lock)
}

impl Sandbox {
    fn allocate(temp: &Path) -> io::Result<(Self, Vec<Self>)> {
        if !temp.is_absolute() {
            return Err(io::Error::other(
                "The OS temporary directory must be absolute.",
            ));
        }
        #[cfg(unix)]
        let root = temp.join(format!("memnoter-tour-{}", unsafe { libc::geteuid() }));
        #[cfg(windows)]
        let root = temp.join("memnoter-tour");
        let mut create = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            create.mode(0o700);
        }
        match create.create(&root) {
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
            result => result?,
        }
        let metadata = fs::symlink_metadata(&root)?;
        if !directory_is_plain(&metadata) {
            return Err(io::Error::other(
                "The tour storage root is not a plain directory.",
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
                return Err(io::Error::other("The tour storage root must be private."));
            }
        }

        // Serialize publication of the leases so another launch cannot collect a
        // session before its owner has locked it.
        let _root_lock = root_lock(&root)?;
        let mut stale = Vec::new();
        for entry in fs::read_dir(&root)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let Ok(id) = Uuid::parse_str(name) else {
                continue;
            };
            if id.to_string() != name || !directory_is_plain(&fs::symlink_metadata(entry.path())?) {
                continue;
            }
            if let Some(session) = Self::claim(id, entry.path())? {
                stale.push(session);
            }
        }

        let id = Uuid::new_v4();
        let directory = root.join(id.to_string());
        create.create(&directory)?;
        let sandbox = Self::claim(id, directory)?
            .ok_or_else(|| io::Error::other("The new tour session is already locked."))?;
        Ok((sandbox, stale))
    }

    fn claim(id: Uuid, directory: PathBuf) -> io::Result<Option<Self>> {
        let lease = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(directory.join("lease"))?;
        match lease.try_lock() {
            Ok(()) => Ok(Some(Self {
                id,
                directory,
                lease,
            })),
            Err(std::fs::TryLockError::WouldBlock) => Ok(None),
            Err(std::fs::TryLockError::Error(error)) => Err(error),
        }
    }

    fn open_vault(&self) -> std::result::Result<Core, String> {
        Core::create_onboarding_sandbox(self.directory.join("vault"))
    }

    #[cfg(not(target_os = "macos"))]
    fn webview_directory(&self) -> PathBuf {
        self.directory.join("webview")
    }

    fn remove(self) {
        let Some(root) = self.directory.parent() else {
            return;
        };
        let Ok(_lock) = root_lock(root) else { return };
        drop(self.lease);
        // WebView2 can hold file handles briefly after the event loop returns.
        for _ in 0..5 {
            match fs::remove_dir_all(&self.directory) {
                Ok(()) => return,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return,
                Err(_) if cfg!(windows) => std::thread::sleep(Duration::from_millis(100)),
                Err(_) => break,
            }
        }
        eprintln!(
            "Could not remove tour session {}; it will be retried on launch.",
            self.id
        );
    }
}

#[tauri::command]
async fn core(
    state: tauri::State<'_, std::sync::Arc<Core>>,
    command: String,
    args: Value,
) -> std::result::Result<Value, CoreError> {
    // These commands consume external filesystem paths or can replace the
    // running database. Demo assets enter via the byte-based commands.
    if matches!(
        command.as_str(),
        "add_document" | "save_document_file" | "restore_backup"
    ) || (command.starts_with("sync_") && command != "sync_status")
    {
        return Err("This action is unavailable during the tour.".into());
    }
    let core = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = memnoter_core::dispatch(&core, &command, &args.to_string())?;
        serde_json::from_str(&result).map_err(|error| CoreError::Storage(error.to_string()))
    })
    .await
    .map_err(|error| CoreError::Storage(error.to_string()))?
}

#[tauri::command]
fn primary_window_ready() {}

#[tauri::command]
fn recording_status() -> Value {
    // Keep the Lecture recording settings visible without initializing audio.
    json!({ "enabled": false, "model": "", "models": [], "active": null, "pending": [] })
}

#[tauri::command]
fn confirm_exit(window: tauri::WebviewWindow) -> tauri::Result<()> {
    window.close()
}

#[cfg(target_os = "macos")]
async fn remove_store(app: &tauri::AppHandle, id: Uuid) -> bool {
    match tokio::time::timeout(Duration::from_secs(2), async {
        // A window can still be releasing its store just after being destroyed.
        for _ in 0..5 {
            let stores = app.fetch_data_store_identifiers().await?;
            if !stores.contains(id.as_bytes())
                || app.remove_data_store(*id.as_bytes()).await.is_ok()
            {
                return Ok::<_, tauri::Error>(true);
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        Ok(false)
    })
    .await
    {
        Ok(Ok(done)) => done,
        _ => false,
    }
}

pub fn run(context: tauri::Context<Wry>) -> Result<()> {
    check_platform()?;
    let (sandbox, stale) = Sandbox::allocate(&std::env::temp_dir())?;
    #[cfg(not(target_os = "macos"))]
    for session in stale {
        session.remove();
    }

    #[cfg(target_os = "macos")]
    let result = run_session(context, &sandbox, stale);
    #[cfg(not(target_os = "macos"))]
    let result = run_session(context, &sandbox);
    #[cfg(not(target_os = "macos"))]
    sandbox.remove();
    #[cfg(target_os = "macos")]
    if matches!(result, Ok(true)) {
        sandbox.remove();
    } else {
        // Keep the UUID as a receipt for WKWebView cleanup on the next launch.
        let _ = fs::remove_dir_all(sandbox.directory.join("vault"));
    }
    result.map(|_| ())
}

fn run_session(
    mut context: tauri::Context<Wry>,
    sandbox: &Sandbox,
    #[cfg(target_os = "macos")] stale: Vec<Sandbox>,
) -> Result<bool> {
    use std::sync::{Arc, Mutex};
    use tauri::webview::NewWindowResponse;

    let vault = Arc::new(sandbox.open_vault()?);
    let security = &mut context.config_mut().app.security;
    security.asset_protocol.scope = Default::default();
    security.csp = Some(tauri::utils::config::Csp::Policy(
        concat!(
        "default-src 'self'; connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost ",
        "asset: http://asset.localhost https://asset.localhost; ",
        "img-src 'self' data: blob: asset: http://asset.localhost https://asset.localhost; ",
        "media-src 'self' blob: asset: http://asset.localhost https://asset.localhost; ",
        "script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; ",
        "font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; form-action 'none'"
    )
        .into(),
    ));

    let mut window_config = context.config().app.windows[0].clone();
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
    window_config.title = TITLE.into();
    window_config.hidden_title = false;
    #[cfg(target_os = "macos")]
    {
        window_config.title_bar_style = tauri::TitleBarStyle::Visible;
    }
    let dev_origin = if tauri::is_dev() {
        context
            .config()
            .build
            .dev_url
            .as_ref()
            .map(|url| url.origin())
    } else {
        None
    };
    #[cfg(not(target_os = "macos"))]
    let webview_directory = sandbox.webview_directory();
    // WebView2 also checks a process-wide override. Pin it inside this child
    // before creating the runtime, without modifying the launcher's environment.
    #[cfg(windows)]
    std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &webview_directory);
    #[cfg(target_os = "macos")]
    let id = sandbox.id;
    let startup_error = Arc::new(Mutex::new(None::<String>));
    let setup_error = startup_error.clone();
    let files = vault.data_dir().join("files");

    let app = tauri::Builder::default()
        .manage(vault)
        .setup(move |app| {
            let open_window = || -> tauri::Result<()> {
                app.asset_protocol_scope().allow_directory(&files, true)?;
                let window = WebviewWindowBuilder::from_config(app, &window_config)?
                    .initialization_script("window.__MEMNOTER_ONBOARDING_SANDBOX__ = true;")
                    .on_navigation(move |url| {
                        url.host_str() == Some("localhost") && url.scheme() == "tauri"
                            || url.host_str() == Some("tauri.localhost")
                                && matches!(url.scheme(), "http" | "https")
                            || dev_origin
                                .as_ref()
                                .is_some_and(|origin| *origin == url.origin())
                    })
                    .on_new_window(|_, _| NewWindowResponse::Deny)
                    .on_download(|_, _| false);
                #[cfg(target_os = "macos")]
                {
                    let window = window.data_store_identifier(*id.as_bytes()).build()?;
                    crate::windows::configure_macos_webview(&window)?;
                }
                #[cfg(not(target_os = "macos"))]
                window.data_directory(webview_directory).build()?;
                Ok(())
            };
            if let Err(error) = open_window() {
                *setup_error.lock().unwrap() = Some(error.to_string());
                app.handle().exit(1);
            }
            #[cfg(target_os = "macos")]
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    for session in stale {
                        if remove_store(&handle, session.id).await {
                            session.remove();
                        }
                    }
                });
            }
            Ok(())
        })
        // A separate IPC surface leaves the native opener, recorder, agents,
        // updater, keychain, export dialogs and additional windows unavailable.
        .invoke_handler(tauri::generate_handler![
            core,
            primary_window_ready,
            recording_status,
            confirm_exit
        ])
        .build(context)?;

    #[cfg(target_os = "macos")]
    let store_removed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    #[cfg(target_os = "macos")]
    {
        use std::sync::atomic::Ordering::Relaxed;

        let removed = store_removed.clone();
        let mut closing = false;
        let mut done = false;
        let (complete, completion) = std::sync::mpsc::channel();
        app.run_return(move |app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                done |= completion.try_recv().is_ok();
                if done {
                    return;
                }
                api.prevent_exit();
                if closing {
                    return;
                }
                closing = true;
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.destroy();
                }
                let (app, removed, complete) = (app.clone(), removed.clone(), complete.clone());
                tauri::async_runtime::spawn(async move {
                    removed.store(remove_store(&app, id).await, Relaxed);
                    let _ = complete.send(());
                    app.exit(0);
                });
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    app.run_return(|_, _| {});

    if let Some(error) = startup_error.lock().unwrap().take() {
        return Err(error.into());
    }
    #[cfg(target_os = "macos")]
    return Ok(store_removed.load(std::sync::atomic::Ordering::Relaxed));
    #[cfg(not(target_os = "macos"))]
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sandbox_uses_a_fresh_vault_and_only_reclaims_inactive_sessions() {
        let root = std::env::temp_dir().join(format!("memnoter-tour-test-{}", Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let real = root.join("existing-vault");
        fs::create_dir(&real).unwrap();
        fs::write(real.join("main.db"), b"untouched").unwrap();

        let (first, stale) = Sandbox::allocate(&root).unwrap();
        assert!(stale.is_empty());
        let core = first.open_vault().unwrap();
        assert_eq!(core.data_dir(), first.directory.join("vault"));
        assert_ne!(core.data_dir(), real);
        let result = memnoter_core::dispatch(&core, "sync_status", "{}").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&result).unwrap()["offlinePreview"],
            true
        );
        drop(core);

        let (second, stale) = Sandbox::allocate(&root).unwrap();
        assert_ne!(first.directory, second.directory);
        assert!(stale.is_empty(), "a live tour must keep its workspace");
        let crashed = first.directory.clone();
        drop(first);
        let (third, stale) = Sandbox::allocate(&root).unwrap();
        assert_eq!(stale.len(), 1);
        assert_eq!(stale[0].directory, crashed);
        for session in stale {
            session.remove();
        }
        assert!(!crashed.exists());
        assert_eq!(fs::read(real.join("main.db")).unwrap(), b"untouched");
        second.remove();
        third.remove();
        fs::remove_dir_all(root).unwrap();
    }
}
