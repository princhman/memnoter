//! Lecture recording on desktop: commands for the interface and the worker that
//! files recordings and transcribes them in the background.
mod awake;
mod capture;
mod clip;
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

/// A clip being recorded for a note.
struct Clip {
    name: String,
    meter: Arc<capture::Meter>,
    thread: std::thread::JoinHandle<()>,
}

#[derive(Default)]
struct Download {
    model: Option<&'static str>,
    child: Option<model::Fetch>,
    error: Option<(&'static str, String)>,
    /// Which try this is: a cancelled one may still be running.
    attempt: u64,
}

/// Installs what an attempt downloaded, unless it has since been cancelled.
/// Held under the lock, so that a cancel cannot fall between the two.
fn finish(download: &Mutex<Download>, attempt: u64, spec: &'static model::Spec, dir: &std::path::Path, checked: Result<bool, String>) -> bool {
    let mut download = download.lock().unwrap();
    if download.attempt != attempt || download.model != Some(spec.id) {
        return false;
    }
    let result = checked.and_then(|intact| spec.install(dir, intact));
    *download = Download { error: result.err().map(|error| (spec.id, error)), attempt, ..Default::default() };
    true
}

pub struct Recorder {
    core: Arc<Core>,
    settings: Mutex<Settings>,
    recording: Mutex<Option<Recording>>,
    clip: Mutex<Option<Clip>>,
    /// Held while the audio of a finished clip is read or moved.
    clip_files: Mutex<()>,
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
struct ActiveClip {
    name: String,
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
    clip: Option<ActiveClip>,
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
        let clip = self.clip.lock().unwrap().as_ref().map(|clip| ActiveClip {
            name: clip.name.clone(),
            seconds: clip.meter.samples.load(Ordering::SeqCst) / store::RATE as u64,
            silent: clip.meter.silent.load(Ordering::SeqCst),
            unwritten: clip.meter.unwritten.load(Ordering::SeqCst),
        });
        let pending = std::fs::read_dir(self.root())
            .into_iter()
            .flatten()
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .collect();
        let unsaved = store::unsaved(&self.root(), &self.failed.lock().unwrap());
        Status { enabled: settings.enabled, model: settings.model, models, voices, active, clip, pending, unsaved }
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
        let attempt = download.attempt + 1;
        *download = Download { model: Some(spec.id), child, error: None, attempt };
        drop(download);
        let (recorder, app) = (self.clone(), app.clone());
        std::thread::spawn(move || {
            let result = loop {
                let mut download = recorder.download.lock().unwrap();
                if download.attempt != attempt || download.model != Some(spec.id) {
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
            let dir = recorder.models();
            let checked = result.and_then(|()| spec.check(&dir));
            if !finish(&recorder.download, attempt, spec, &dir, checked) {
                return;
            }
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

    fn start(&self, module_id: String, name: Option<String>, folder: Option<String>) -> Result<(), String> {
        if !self.settings.lock().unwrap().enabled {
            return Err("Lecture recording is off".into());
        }
        let mut recording = self.recording.lock().unwrap();
        if recording.is_some() {
            return Err("A lecture is already being recorded".into());
        }
        if self.clip.lock().unwrap().is_some() {
            return Err("A clip is already being recorded".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let name = name.filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| chrono::Local::now().format("Lecture %-d %b, %H:%M").to_string());
        // Each module can have its own "Lecture 1".
        let name = memnoter_core::free_recording_name(self.core.data_dir(), &self.core.db, name, Some(module_id.clone()))?;
        let writer = store::Writer::create(&self.root(), self.live.clone(), id.clone(), Some(module_id.clone()), folder.filter(|folder| !folder.is_empty()), name, store::PART_SAMPLES)?;
        let (meter, thread) = capture(writer, &self.root().join(&id))?;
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

    fn clips(&self) -> PathBuf {
        self.core.data_dir().join("clips")
    }

    fn start_clip(&self, module_id: String) -> Result<(), String> {
        let _files = self.clip_files.lock().unwrap();
        let recording = self.recording.lock().unwrap();
        let mut clip = self.clip.lock().unwrap();
        if recording.is_some() {
            return Err("A lecture is already being recorded".into());
        }
        if clip.is_some() {
            return Err("A clip is already being recorded".into());
        }
        // One whose note never got it.
        clip::keep(&self.clips(), &self.root())?;
        let id = uuid::Uuid::new_v4().to_string();
        let name = chrono::Local::now().format("Recording %-d %b, %H:%M").to_string();
        // Not the live lecture, so the worker leaves it alone.
        let writer = store::Writer::create(&self.clips(), Default::default(), id.clone(), Some(module_id), None, name.clone(), store::PART_SAMPLES)?;
        let (meter, thread) = capture(writer, &self.clips().join(&id))?;
        *clip = Some(Clip { name, meter, thread });
        Ok(())
    }

    /// Returns whether there was a clip to end.
    fn end_clip(&self) -> bool {
        let Some(clip) = self.clip.lock().unwrap().take() else { return false };
        clip.meter.stop.store(true, Ordering::SeqCst);
        let _ = clip.thread.join();
        true
    }

    /// The clip for a note, kept on disk until `clip_done`. Empty if there is
    /// none or it went to Files instead.
    fn stop_clip(&self) -> Result<Vec<u8>, String> {
        let _files = self.clip_files.lock().unwrap();
        if self.end_clip() { clip::finish(&self.clips(), &self.root(), clip::LIMIT) } else { Ok(Vec::new()) }
    }

    fn clip_done(&self, keep: bool) -> Result<(), String> {
        let _files = self.clip_files.lock().unwrap();
        // Starting another has already dealt with the one before it.
        if self.clip.lock().unwrap().is_some() {
            return Ok(());
        }
        if keep { clip::keep(&self.clips(), &self.root()) } else { clip::discard(&self.clips()) }
    }

    /// Before the app closes: a clip no note has yet goes to Files.
    fn stop_all(&self) {
        self.stop();
        let _files = self.clip_files.lock().unwrap();
        self.end_clip();
        if let Err(error) = clip::keep(&self.clips(), &self.root()) {
            eprintln!("Keeping a clip: {error}");
        }
    }

    #[cfg(any(windows, target_os = "linux"))]
    fn is_recording(&self) -> bool {
        self.recording.lock().unwrap().is_some() || self.clip.lock().unwrap().is_some()
    }

    fn cut(&self, id: &str, ranges: &[[i64; 2]], cuts: &[[i64; 2]]) -> Result<(), String> {
        if self.live.lock().unwrap().as_deref() == Some(id) {
            return Err("This recording is still being recorded".into());
        }
        // The audio first: one that changes after this is refused, not cut.
        let audio = memnoter_core::recording_audio(self.core.data_dir(), &self.core.db, id)?.ok_or("The audio is not on this computer yet")?;
        let shown = memnoter_core::recording_transcript(&self.core.db, id.into())?.ok_or("The transcript is not ready")?;
        // The times chosen on screen have to be the times in this audio.
        if shown.cuts != cuts || !audio.missing.is_empty() {
            return Err("The recording changed. Try again.".into());
        }
        let _awake = Awake::new("Deleting part of a lecture");
        store::cut_recording(&self.core, &self.root(), id, &audio, ranges)
    }

    /// Voices for a recording transcribed before the speaker model was here.
    /// It gives way as soon as there is something to record or transcribe.
    fn add_missing_voices(&self, retry: &mut HashMap<String, Instant>) -> Result<bool, String> {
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
        store::add_missing_voices(&self.core, &self.root(), retry, &mut |pcm| {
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
        let mut voice_retry = HashMap::new();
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
            let voiced = !step.worked && !cut && self.add_missing_voices(&mut voice_retry).unwrap_or_else(|error| {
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

/// Starts writing the microphone into `dir`, which `writer` has made.
fn capture(writer: store::Writer, dir: &std::path::Path) -> Result<(Arc<capture::Meter>, std::thread::JoinHandle<()>), String> {
    let meter = Arc::new(capture::Meter::default());
    let (started, result) = std::sync::mpsc::channel();
    let thread = {
        let meter = meter.clone();
        std::thread::spawn(move || capture::run(writer, meter, started))
    };
    if let Err(error) = result.recv().unwrap_or_else(|_| Err("Recording could not start".into())) {
        let _ = thread.join();
        // Nothing was captured.
        let _ = std::fs::remove_dir_all(dir);
        return Err(error);
    }
    Ok((meter, thread))
}

/// How long a window has to say it is asking before another press gives up on
/// the question.
#[cfg(any(windows, target_os = "linux"))]
const UNANSWERED: Duration = Duration::from_secs(3);

/// Asks before a close that would quit the app in the middle of a recording.
/// Returns whether the close waits for the answer.
#[cfg(any(windows, target_os = "linux"))]
pub fn on_close(window: &tauri::Window) -> bool {
    let app = window.app_handle();
    let Some(recorder) = app.try_state::<Arc<Recorder>>() else { return false };
    if !recorder.is_recording() || !crate::windows::closes_app(window) {
        return false;
    }
    let mut asked = recorder.close_asked.lock().unwrap();
    if asked.is_none_or(|at| at.elapsed() < UNANSWERED) {
        asked.get_or_insert_with(Instant::now);
        match crate::windows::request(app, window.label(), "confirm-recording-close") {
            Ok(()) => return true,
            Err(error) => eprintln!("Unable to ask about closing: {error}"),
        }
    }
    // No answer: the recording is saved, and the close goes on as it would
    // without one, which still waits for the window to save its notes.
    *asked = None;
    drop(asked);
    recorder.stop_all();
    let _ = app.emit("recording-changed", ());
    false
}

/// The window is about to show the question, so it is alive. Returns whether
/// there is still a recording to ask about.
#[cfg(any(windows, target_os = "linux"))]
#[tauri::command]
pub fn recording_close_asked(recorder: tauri::State<'_, Arc<Recorder>>) -> bool {
    *recorder.close_asked.lock().unwrap() = None;
    recorder.is_recording()
}

/// Saves the recording, then closes the window as it would have without one.
#[cfg(any(windows, target_os = "linux"))]
#[tauri::command]
pub async fn recording_stop_and_close(window: tauri::WebviewWindow, recorder: tauri::State<'_, Arc<Recorder>>) -> Result<(), String> {
    recorder.stop_all();
    let _ = window.emit("recording-changed", ());
    window.close().map_err(|e| e.to_string())
}

/// Quitting closes the audio file cleanly; the next launch files it.
pub fn shutdown(app: &tauri::AppHandle) {
    if let Some(recorder) = app.try_state::<Arc<Recorder>>() {
        recorder.stop_all();
        store::release_guards(recorder.core.data_dir());
        // Otherwise a download outlives the app and a retry writes the same file.
        recorder.cancel_download();
    }
}

pub fn start(app: &tauri::AppHandle, core: Arc<Core>) {
    let recorder = Arc::new(Recorder {
        settings: Mutex::default(),
        recording: Mutex::default(),
        clip: Mutex::default(),
        clip_files: Mutex::default(),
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
    // Left by a crash before its note had it.
    if let Err(error) = clip::keep(&recorder.clips(), &recorder.root()) {
        eprintln!("Recovering a clip: {error}");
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

/// One at a time: a long lecture takes hundreds of megabytes.
#[cfg(not(target_os = "macos"))]
static DECODING: Mutex<()> = Mutex::new(());

/// An .m4a clip in a note, decoded for a webview without an AAC decoder.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn clip_wav(recorder: tauri::State<'_, Arc<Recorder>>, file_id: String) -> Result<tauri::ipc::Response, String> {
    let core = recorder.core.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path = memnoter_core::resolve_card_image(core.data_dir(), &core.db, file_id)?;
        let _one = DECODING.lock().unwrap_or_else(|held| held.into_inner());
        codec::decode_wav(path.as_ref()).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A recording decoded for a webview without an AAC decoder.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn recording_wav(recorder: tauri::State<'_, Arc<Recorder>>, document_id: String) -> Result<tauri::ipc::Response, String> {
    let core = recorder.core.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _one = DECODING.lock().unwrap_or_else(|held| held.into_inner());
        store::wav(&core, &document_id).map(tauri::ipc::Response::new)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How long a recording is, for a player that decodes it only when asked to.
#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub async fn recording_seconds(recorder: tauri::State<'_, Arc<Recorder>>, document_id: String) -> Result<Option<f64>, String> {
    let core = recorder.core.clone();
    tauri::async_runtime::spawn_blocking(move || match memnoter_core::recording_audio(core.data_dir(), &core.db, &document_id)? {
        Some(audio) => codec::seconds(&audio.path),
        None => Ok(None),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn recording_start(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>, module_id: String, name: Option<String>, folder: Option<String>) -> Result<(), String> {
    recorder.start(module_id, name, folder)?;
    let _ = app.emit("recording-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn clip_start(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>, module_id: String) -> Result<(), String> {
    let recorder = recorder.inner().clone();
    tauri::async_runtime::spawn_blocking(move || recorder.start_clip(module_id)).await.map_err(|e| e.to_string())??;
    let _ = app.emit("recording-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn clip_stop(app: tauri::AppHandle, recorder: tauri::State<'_, Arc<Recorder>>) -> Result<tauri::ipc::Response, String> {
    let recorder = recorder.inner().clone();
    let clip = tauri::async_runtime::spawn_blocking(move || recorder.stop_clip()).await.map_err(|e| e.to_string())?;
    let _ = app.emit("recording-changed", ());
    clip.map(tauri::ipc::Response::new)
}

/// Whether a note now has the clip, or it should be kept in Files.
#[tauri::command]
pub async fn clip_done(recorder: tauri::State<'_, Arc<Recorder>>, keep: bool) -> Result<(), String> {
    let recorder = recorder.inner().clone();
    tauri::async_runtime::spawn_blocking(move || recorder.clip_done(keep)).await.map_err(|e| e.to_string())?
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cancelled_download_is_not_installed_after_all() {
        let dir = std::env::temp_dir().join(format!("memnoter-download-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let spec = &model::VOICES;
        std::fs::write(spec.partial(&dir), "model").unwrap();
        // The first attempt was cancelled and a second one started.
        let download = Mutex::new(Download { model: Some(spec.id), attempt: 2, ..Default::default() });
        assert!(!finish(&download, 1, spec, &dir, Ok(true)));
        assert!(!spec.downloaded(&dir) && spec.partial(&dir).is_file());
        download.lock().unwrap().model = None;
        assert!(!finish(&download, 2, spec, &dir, Ok(true)));
        assert!(!spec.downloaded(&dir));
        download.lock().unwrap().model = Some(spec.id);
        assert!(finish(&download, 2, spec, &dir, Ok(true)));
        assert!(spec.downloaded(&dir));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
