use memnoter_core::{
    anki::export::{self, Options, Report},
    CommandResult, Core,
};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{Emitter, EventTarget, Manager};

type Jobs = Mutex<HashMap<(String, String), Arc<AtomicBool>>>;
static JOBS: OnceLock<Jobs> = OnceLock::new();

struct Job {
    key: (String, String),
    cancelled: Arc<AtomicBool>,
}

impl Job {
    fn start(window: &str, id: String) -> CommandResult<Self> {
        let key = (window.to_owned(), id);
        let mut jobs = JOBS
            .get_or_init(Default::default)
            .lock()
            .map_err(|e| e.to_string())?;
        if jobs.keys().any(|(label, _)| label == window) {
            return Err("A card export is already in progress.".into());
        }
        let cancelled = Arc::new(AtomicBool::new(false));
        jobs.insert(key.clone(), cancelled.clone());
        Ok(Self { key, cancelled })
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut jobs) = JOBS.get_or_init(Default::default).lock() {
            jobs.remove(&self.key);
        }
    }
}

#[tauri::command]
pub(crate) fn cancel_card_export(window: tauri::WebviewWindow, id: String) -> CommandResult<()> {
    let jobs = JOBS
        .get_or_init(Default::default)
        .lock()
        .map_err(|e| e.to_string())?;
    if let Some(cancelled) = jobs.get(&(window.label().to_owned(), id)) {
        cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn export_cards(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<Core>>,
    id: String,
    options: Options,
) -> CommandResult<Option<Report>> {
    let job = Job::start(window.label(), id)?;
    let core = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let extension = options.format.extension();
        let label = if extension == "apkg" {
            "Anki package"
        } else {
            "CSV"
        };
        let Some(mut destination) = rfd::FileDialog::new()
            .set_title("Export cards")
            .set_file_name(format!("Memnoter cards.{extension}"))
            .add_filter(label, &[extension])
            .save_file()
        else {
            return Ok(None);
        };
        if destination
            .extension()
            .and_then(std::ffi::OsStr::to_str)
            .is_none_or(|suffix| !suffix.eq_ignore_ascii_case(extension))
        {
            // Don't overwrite a different file than the one confirmed in the
            // save dialog. Platforms that omit suffixes need this fallback.
            let mut name = destination.as_os_str().to_owned();
            name.push(format!(".{extension}"));
            destination = name.into();
            if destination.exists() {
                return Err(
                    "That export file already exists. Choose its full name to replace it.".into(),
                );
            }
        }
        let windows = window.state::<crate::windows::Windows>();
        let _creation = windows.creation.lock().map_err(|error| error.to_string())?;
        export::export(&core, &destination, options, &job.cancelled, |progress| {
            let _ = window.emit_to(
                EventTarget::webview_window(window.label()),
                "card-export-progress",
                progress,
            );
        })
    })
    .await
    .map_err(|error| error.to_string())?
}
