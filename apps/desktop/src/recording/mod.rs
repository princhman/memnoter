//! Lecture recording on desktop: commands for the interface and the worker that
//! files recordings and transcribes them in the background.
mod awake;
mod capture;
#[cfg(not(target_os = "macos"))]
mod codec;
mod model;
mod store;
mod voices;

use awake::Awake;
use memnoter_core::Core;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{Emitter, Manager};

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Settings {
    enabled: bool,
    model: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self { enabled: false, model: model::MODELS[0].id.into() }
    }
}

struct Recording {
    id: String,
    module_id: String,
    meter: Arc<capture::Meter>,
    thread: std::thread::JoinHandle<()>,
}

#[derive(Default)]
struct Download {
    model: Option<&'static str>,
    child: Option<model::Fetch>,
    error: Option<(&'static str, String)>,
}

pub struct Recorder {
    core: Arc<Core>,
    settings: Mutex<Settings>,
    recording: Mutex<Option<Recording>>,
    live: store::Live,
    download: Mutex<Download>,
    /// Saved recordings a window has yet to announce, including any filed at
    /// launch before one was listening.
    saved: Mutex<Vec<store::Saved>>,
    /// Recordings whose transcription failed, until retried or the next launch.
    failed: Mutex<HashSet<String>>,
    /// When the speech model last failed to load.
    broken: Mutex<Option<Instant>>,
    /// When a window was asked about closing and has not yet answered.
    #[cfg(any(windows, target_os = "linux"))]
    close_asked: Mutex<Option<Instant>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelStatus {
    id: &'static str,
    name: &'static str,
    size: u64,
    downloaded: bool,
    downloading: bool,
    received: u64,
    error: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Active {
    id: String,
    module_id: String,
    seconds: u64,
    silent: bool,
    unwritten: bool,
}

#[derive(serde::Serialize)]
pub struct Status {
    enabled: bool,
    model: String,
    models: Vec<ModelStatus>,
    voices: ModelStatus,
    active: Option<Active>,
    pending: Vec<String>,
    unsaved: Vec<store::Unsaved>,
}

impl Recorder {
    fn root(&self) -> PathBuf {
        self.core.data_dir().join("recordings")
    }

    fn models(&self) -> PathBuf {
        self.core.data_dir().join("models")
    }

    fn settings_path(&self) -> PathBuf {
        self.core.data_dir().join("recording.json")
    }

    fn status(&self) -> Status {
        let settings = self.settings.lock().unwrap().clone();
        let download = self.download.lock().unwrap();
        let dir = self.models();
        let state = |spec: &'static model::Spec| ModelStatus {
            id: spec.id,
            name: spec.name,
            size: spec.size,
            downloaded: spec.downloaded(&dir),
            downloading: download.model == Some(spec.id),
            received: std::fs::metadata(spec.partial(&dir)).map_or(0, |m| m.len()),
            error: model::supported().err()
                .or_else(|| download.error.as_ref().filter(|(id, _)| *id == spec.id).map(|(_, error)| error.clone())),
        };
        let models = model::MODELS.iter().map(state).collect();
        let voices = state(&model::VOICES);
        let active = self.recording.lock().unwrap().as_ref().map(|recording| Active {
            // A long recording moves on to a new file every three hours.
            id: self.live.lock().unwrap().clone().unwrap_or_else(|| recording.id.clone()),
            module_id: recording.module_id.clone(),
            seconds: recording.meter.samples.load(Ordering::SeqCst) / store::RATE as u64,
            silent: recording.meter.silent.load(Ordering::SeqCst),
            unwritten: recording.meter.unwritten.load(Ordering::SeqCst),
        });
        let pending = std::fs::read_dir(self.root())
            .into_iter()
            .flatten()
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .collect();
        let unsaved = store::unsaved(&self.root(), &self.failed.lock().unwrap());
        Status { enabled: settings.enabled, model: settings.model, models, voices, active, pending, unsaved }
    }

    fn download(self: &Arc<Self>, app: &tauri::AppHandle, id: &str) -> Result<(), String> {
        self.fetch(app, model::spec(id)?)
    }

    /// The speaker model follows the speech model, without being chosen.
    fn fetch_voices(self: &Arc<Self>, app: &tauri::AppHandle) {
        let wanted = {
            let settings = self.settings.lock().unwrap();
            let download = self.download.lock().unwrap();
            settings.enabled && download.model.is_none() && download.error.is_none()
                && model::spec(&settings.model).is_ok_and(|spec| spec.downloaded(&self.models()))
                && !model::VOICES.downloaded(&self.models())
        };
        if wanted {
            if let Err(error) = self.fetch(app, &model::VOICES) {
                eprintln!("Downloading the speaker model: {error}");
                self.download.lock().unwrap().error = Some((model::VOICES.id, error));
            }
        }
    }

    fn fetch(self: &Arc<Self>, app: &tauri::AppHandle, spec: &'static model::Spec) -> Result<(), String> {
        let dir = self.models();
        let mut download = self.download.lock().unwrap();
        if spec.downloaded(&dir) || download.model == Some(spec.id) {
            return Ok(());
        }
        if let Some(child) = download.child.take() {
            child.cancel();
        }
        // A partial file of the full size only needs checking.
        let complete = std::fs::metadata(spec.partial(&dir)).is_ok_and(|m| m.len() == spec.size);
        let child = if complete { None } else { Some(spec.fetch(&dir)?) };
        *download = Download { model: Some(spec.id), child, error: None };
        drop(download);
        let (recorder, app) = (self.clone(), app.clone());
        std::thread::spawn(move || {
            let result = loop {
                let mut download = recorder.download.lock().unwrap();
                if download.model != Some(spec.id) {
                    return;
                }
                let Some(child) = download.child.as_mut() else { break Ok(()) };
                match child.finished() {
                    Ok(None) => {}
                    Ok(Some(true)) => break Ok(()),
                    Ok(Some(false)) => break Err("The download stopped. Check the connection and try again.".into()),
                    Err(error) => break Err(error),
                }
                drop(download);
                std::thread::sleep(Duration::from_millis(300));
            };
            let result = result.and_then(|()| spec.verify(&recorder.models()));
            let mut download = recorder.download.lock().unwrap();
            if download.model == Some(spec.id) {
                *download = Download { error: result.err().map(|error| (spec.id, error)), ..Default::default() };
            }
            drop(download);
            recorder.fetch_voices(&app);
            let _ = app.emit("recording-changed", ());
        });
        Ok(())
    }

    fn cancel_download(&self) {
        let mut download = self.download.lock().unwrap();
        if let Some(child) = download.child.take() {
            child.cancel();
        }
        download.model = None;
    }

    fn start(&self, module_id: String) -> Result<(), String> {
        if !self.settings.lock().unwrap().enabled {
            return Err("Lecture recording is off".into());
        }
        let mut recording = self.recording.lock().unwrap();
        if recording.is_some() {
            return Err("A lecture is already being recorded".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let name = memnoter_core::free_recording_name(self.core.data_dir(), &self.core.db, chrono::Local::now().format("Lecture %-d %b, %H:%M").to_string())?;
        let writer = store::Writer::create(&self.root(), self.live.clone(), id.clone(), Some(module_id.clone()), name, store::PART_SAMPLES)?;
        let meter = Arc::new(capture::Meter::default());
        let (started, result) = std::sync::mpsc::channel();
        let thread = {
            let meter = meter.clone();
            std::thread::spawn(move || capture::run(writer, meter, started))
        };
        if let Err(error) = result.recv().unwrap_or_else(|_| Err("Recording could not start".into())) {
            let _ = thread.join();
            // Nothing was captured.
            let _ = std::fs::remove_dir_all(self.root().join(&id));
            return Err(error);
        }
        *recording = Some(Recording { id, module_id, meter, thread });
        Ok(())
    }

    /// Returns once the audio is safely on disk. The worker does the rest.
    pub fn stop(&self) {
        if let Some(recording) = self.recording.lock().unwrap().take() {
            recording.meter.stop.store(true, Ordering::SeqCst);
            let _ = recording.thread.join();
        }
    }

    fn cut(&self, id: &str, ranges: &[[i64; 2]], cuts: &[[i64; 2]]) -> Result<(), String> {
        if self.live.lock().unwrap().as_deref() == Some(id) {
            return Err("This recording is still being recorded".into());
        }
        let shown = memnoter_core::recording_transcript(&self.core.db, id.into())?.ok_or("The transcript is not ready")?;
        let audio = memnoter_core::recording_audio(self.core.data_dir(), &self.core.db, id)?.ok_or("The audio is not on this computer yet")?;
        // The times chosen on screen have to be the times in this audio.
        if shown.cuts != cuts || !audio.missing.is_empty() {
            return Err("The recording changed. Try again.".into());
        }
        let _awake = Awake::new("Deleting part of a lecture");
        store::cut_recording(&self.core, &self.root(), id, ranges)
    }

    /// Voices for a recording transcribed before the speaker model was here.
    /// It gives way as soon as there is something to record or transcribe.
    fn add_missing_voices(&self) -> Result<bool, String> {
        let model = model::VOICES.path(&self.models());
        if !self.settings.lock().unwrap().enabled || !model.is_file() {
            return Ok(false);
        }
        let failed = self.failed.lock().unwrap().clone();
        let urgent = || self.live.lock().unwrap().is_some() || store::has_work(&self.root(), &failed);
        if urgent() {
            return Ok(false);
        }
        let mut awake = None;
        store::add_missing_voices(&self.core, &self.root(), &mut |pcm| {
            awake.get_or_insert_with(|| Awake::new("Telling speakers apart"));
            model::turns(&model, pcm, &urgent)
        })
    }

    fn work(self: &Arc<Self>, app: &tauri::AppHandle) {
        let mut loaded: Option<model::Loaded> = None;
        let mut busy = Instant::now();
        if let Err(error) = store::recover_folders(&self.core, &self.root(), &self.live) {
            eprintln!("Recovering recordings: {error}");
        }
        // Keeps a hidden window's work at full speed. The display may sleep.
        let mut awake = None;
        let mut cut_retry = HashMap::new();
        self.fetch_voices(app);
        loop {
            let settings = self.settings.lock().unwrap().clone();
            let wanted = model::spec(&settings.model).ok().filter(|spec| settings.enabled && spec.downloaded(&self.models()));
            if loaded.as_ref().map(|l| l.id) != wanted.map(|s| s.id) {
                loaded = None;
            }
            // Loading takes memory, so only do it when something needs a transcript.
            let before = self.failed.lock().unwrap().clone();
            let mut failed = before.clone();
            let needed = self.live.lock().unwrap().is_some()
                || store::has_work(&self.root(), &failed)
                || memnoter_core::untranscribed_recordings(self.core.data_dir(), &self.core.db)
                    .is_ok_and(|pending| pending.iter().any(|(id, _)| !failed.contains(id)));
            let retry = self.broken.lock().unwrap().is_none_or(|at| at.elapsed() > Duration::from_secs(30));
            if needed && loaded.is_none() && retry {
                if let Some(spec) = wanted {
                    match model::Loaded::open(spec, &self.models()) {
                        Ok(model) => loaded = Some(model),
                        Err(error) => eprintln!("Loading {}: {error}", spec.id),
                    }
                    *self.broken.lock().unwrap() = loaded.is_none().then(Instant::now);
                }
            }
            if needed {
                awake.get_or_insert_with(|| Awake::new("Transcribing a lecture"));
            }
            let model = loaded.as_mut().map(|l| l as &mut dyn store::Transcriber);
            let step = store::step(&self.core, &self.root(), &self.live, model, &mut failed).unwrap_or_else(|error| {
                eprintln!("Recording worker: {error}");
                store::Step::default()
            });
            self.saved.lock().unwrap().extend(step.saved);
            let cut = !step.worked && store::apply_cuts(&self.core, &self.root(), &self.live, &mut cut_retry).unwrap_or_else(|error| {
                eprintln!("Recording worker: {error}");
                false
            });
            let voiced = !step.worked && !cut && self.add_missing_voices().unwrap_or_else(|error| {
                eprintln!("Telling voices apart: {error}");
                false
            });
            // Only the new ones: a retry may have cleared others meanwhile.
            let new_failures: Vec<String> = failed.difference(&before).cloned().collect();
            let changed = step.changed || cut || voiced || !new_failures.is_empty();
            self.failed.lock().unwrap().extend(new_failures);
            if changed {
                let _ = app.emit("desktop-documents-changed", ());
                let _ = app.emit("recording-changed", ());
            }
            let live = self.live.lock().unwrap().is_some();
            if step.worked || live {
                busy = Instant::now();
            } else if busy.elapsed() > Duration::from_secs(60) {
                loaded = None;
            }
            if !step.worked && !live {
                awake = None;
            }
            if !step.worked {
                std::thread::sleep(Duration::from_millis(if live { 500 } else { 2000 }));
            }
        }
    }
}

/// What to do with a press of a window's close button.
#[cfg(any(windows, target_os = "linux"))]
pub enum Close {
    Proceed,
    /// The window is asking whether to stop the lecture.
    Wait,
    /// The window has not answered, so quit, which saves the lecture.
    Quit,
}

/// How long a window has to say it is asking before another press quits.
#[cfg(any(windows, target_os = "linux"))]
const UNANSWERED: Duration = Duration::from_secs(3);

/// Asks before a close that would quit the app in the middle of a lecture.
#[cfg(any(windows, target_os = "linux"))]
pub fn on_close(window: &tauri::Window) -> Close {
    let app = window.app_handle();
    let Some(recorder) = app.try_state::<Arc<Recorder>>() else { return Close::Proceed };
    if recorder.recording.lock().unwrap().is_none() || !crate::windows::closes_app(window) {
        return Close::Proceed;
    }
    let mut asked = recorder.close_asked.lock().unwrap();
    if asked.is_some_and(|at| at.elapsed() >= UNANSWERED) {
        return Close::Quit;
    }
    asked.get_or_insert_with(Instant::now);
    match crate::windows::request(app, window.label(), "confirm-recording-close") {
        Ok(()) => Close::Wait,
        Err(error) => {
            eprintln!("Unable to ask about closing: {error}");
            Close::Quit
        }
    }
}

/// The window is showing the question, so it is alive.
#[cfg(any(windows, target_os = "linux"))]
#[tauri::command]
pub fn recording_close_asked(recorder: tauri::State<'_, Arc<Recorder>>) {
    *recorder.close_asked.lock().unwrap() = None;
}

/// Saves the lecture, then closes the window as it would have without one.
#[cfg(any(windows, target_os = "linux"))]
#[tauri::command]
pub async fn recording_stop_and_close(window: tauri::WebviewWindow, recorder: tauri::State<'_, Arc<Recorder>>) -> Result<(), String> {
    recorder.stop();
    let _ = window.emit("recording-changed", ());
    window.close().map_err(|e| e.to_string())
}

/// Quitting closes the audio file cleanly; the next launch files it.
pub fn shutdown(app: &tauri::AppHandle) {
    if let Some(recorder) = app.try_state::<Arc<Recorder>>() {
        recorder.stop();
        store::release_guards(recorder.core.data_dir());
        // Otherwise a download outlives the app and a retry writes the same file.
        recorder.cancel_download();
    }
}

pub fn start(app: &tauri::AppHandle, core: Arc<Core>) {
    let recorder = Arc::new(Recorder {
        settings: Mutex::default(),
        recording: Mutex::default(),
        live: Default::default(),
        download: Mutex::default(),
        saved: Mutex::default(),
        failed: Mutex::default(),
        broken: Mutex::default(),
        #[cfg(any(windows, target_os = "linux"))]
        close_asked: Mutex::default(),
        core,
    });
    if let Some(settings) = std::fs::read(recorder.settings_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()) {
        *recorder.settings.lock().unwrap() = settings;
    }
    app.manage(recorder.clone());
    let app = app.clone();
    std::thread::spawn(move || recorder.work(&app));
}

#[tauri::command]
pub fn recording_status(recorder: tauri::State<'_, Arc<Recorder>>) -> Status {
    recorder.status()
}

#[tauri::command]
pub fn recording_configure(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>, enabled: bool, model: String) -> Result<Status, String> {
    model::spec(&model)?;
    let changed = {
        let mut settings = recorder.settings.lock().unwrap();
        let changed = (enabled && !settings.enabled) || model != settings.model;
        *settings = Settings { enabled, model: model.clone() };
        let bytes = serde_json::to_vec(&*settings).map_err(|e| e.to_string())?;
        std::fs::write(recorder.settings_path(), bytes).map_err(|e| e.to_string())?;
        changed
    };
    if !enabled {
        recorder.stop();
        recorder.cancel_download();
    } else if changed {
        recorder.download(&app, &model)?;
        // Nothing to wait for if the speech model is already here.
        recorder.fetch_voices(&app);
    }
    let _ = app.emit("recording-changed", ());
    Ok(recorder.status())
}

#[tauri::command]
pub fn recording_download(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>, model: String) -> Result<Status, String> {
    recorder.download(&app, &model)?;
    Ok(recorder.status())
}

#[tauri::command]
pub fn recording_cancel_download(recorder: tauri::State<'_, Arc<Recorder>>) -> Status {
    recorder.cancel_download();
    recorder.status()
}

#[tauri::command]
pub fn recording_delete_model(recorder: tauri::State<'_, Arc<Recorder>>, model: String) -> Result<Status, String> {
    let spec = model::spec(&model)?;
    let dir = recorder.models();
    let mut paths = vec![spec.path(&dir), spec.partial(&dir)];
    // The speaker model is only of use beside a speech model.
    if model::MODELS.iter().all(|other| other.id == spec.id || !other.downloaded(&dir)) {
        paths.extend([model::VOICES.path(&dir), model::VOICES.partial(&dir)]);
    }
    for path in paths {
        match std::fs::remove_file(path) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error.to_string()),
            _ => {}
        }
    }
    Ok(recorder.status())
}

/// A recording decoded for a webview without an AAC decoder.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn recording_wav(recorder: tauri::State<'_, Arc<Recorder>>, document_id: String) -> Result<tauri::ipc::Response, String> {
    let core = recorder.core.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let audio = memnoter_core::recording_audio(core.data_dir(), &core.db, &document_id)?.ok_or("The audio is not on this computer yet")?;
        Ok(tauri::ipc::Response::new(codec::wav(&codec::decode(&audio.path)?)))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn recording_start(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>, module_id: String) -> Result<(), String> {
    recorder.start(module_id)?;
    let _ = app.emit("recording-changed", ());
    Ok(())
}

/// Hands each saved recording to one window: the one in use, if any is.
#[tauri::command]
pub fn recording_take_saved(window: tauri::WebviewWindow, recorder: tauri::State<'_, Arc<Recorder>>) -> Vec<store::Saved> {
    let elsewhere = window.app_handle().webview_windows().values()
        .any(|other| other.label() != window.label() && other.is_focused().unwrap_or(false));
    if elsewhere { Vec::new() } else { std::mem::take(&mut *recorder.saved.lock().unwrap()) }
}

#[tauri::command]
pub async fn recording_progress(recorder: tauri::State<'_, Arc<Recorder>>, document_id: String) -> Result<Option<store::View>, String> {
    let live = recorder.live.lock().unwrap().clone();
    let failed = recorder.failed.lock().unwrap().clone();
    let broken = recorder.broken.lock().unwrap().is_some();
    store::view(&recorder.core, &recorder.root(), live.as_deref(), &failed, broken, &document_id)
}

#[tauri::command]
pub fn recording_retry(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>, document_id: String) {
    recorder.failed.lock().unwrap().remove(&document_id);
    *recorder.broken.lock().unwrap() = None;
    let _ = app.emit("recording-changed", ());
}

#[tauri::command]
pub async fn recording_cut(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>, document_id: String, ranges: Vec<[i64; 2]>, cuts: Vec<[i64; 2]>) -> Result<(), String> {
    let recorder = recorder.inner().clone();
    tauri::async_runtime::spawn_blocking(move || recorder.cut(&document_id, &ranges, &cuts))
        .await
        .map_err(|e| e.to_string())??;
    let _ = app.emit("desktop-documents-changed", ());
    let _ = app.emit("recording-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn recording_stop(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>) -> Result<(), String> {
    recorder.stop();
    let _ = app.emit("recording-changed", ());
    Ok(())
}
