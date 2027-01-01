//! Audio on disk while recording, and the steps that turn it into a recording
//! document with a transcript. Every step can be repeated after a crash.
use super::voices::{self, Turn};
use memnoter_core::{Core, RecordingAudio, Transcript, TranscriptLine};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
#[cfg(target_os = "macos")]
use std::process::Command;
use std::sync::{Arc, Mutex};

pub const RATE: usize = 16_000;
/// Three hours of 32 kbps audio is about 44 MB, under the 50 MB file limit.
pub const PART_SAMPLES: u64 = (3 * 3600 * RATE) as u64;
const CHUNK: usize = 30 * RATE;
/// Shorter while recording, so that the text keeps up: cut at pauses, it reads
/// as accurately as the long chunk and arrives in half the time.
const LIVE_CHUNK: usize = 12 * RATE;

pub type Live = Arc<Mutex<Option<String>>>;

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub module_id: Option<String>,
    pub name: String,
    /// Folders in Files to put it in, outermost first, separated by "/".
    #[serde(default)]
    pub folder: Option<String>,
    /// The document exists (or did, if the user has since deleted it).
    pub added: bool,
    /// Already deleted from audio decoded from a stored recording.
    #[serde(default)]
    pub cuts: Vec<[i64; 2]>,
}

/// A word or phrase from the model, with its place in the audio in milliseconds.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Word {
    pub t: i64,
    pub end: i64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<u8>,
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Progress {
    offset: usize,
    words: Vec<Word>,
    /// Set once the transcript by this model is saved and only the voices are
    /// left to tell apart.
    #[serde(default)]
    saved: Option<String>,
    /// Set before the speaker model runs, so a crash in it is not repeated.
    #[serde(default)]
    separating: bool,
}

const LINE_LIMIT: usize = 220;
/// A silence this long starts a new line even without punctuation.
const PAUSE_MS: i64 = 5000;
/// Full stops that do not end a sentence.
const ABBREVIATIONS: [&str; 9] = ["mr.", "mrs.", "ms.", "dr.", "prof.", "st.", "vs.", "e.g.", "i.e."];

/// One line per sentence, built from the whole recording so that a chunk
/// boundary never breaks a line. Very long sentences break at a comma.
fn lines(words: &[Word]) -> Vec<TranscriptLine> {
    fn join(words: &[Word]) -> TranscriptLine {
        let text: Vec<&str> = words.iter().map(|w| w.text.as_str()).collect();
        TranscriptLine { t: words[0].t, end: words[words.len() - 1].end, text: text.join(" "), voice: words[0].voice }
    }
    let length = |words: &[Word]| words.iter().map(|w| w.text.chars().count() + 1).sum::<usize>();
    let mut lines = Vec::new();
    let mut start = 0;
    for (i, word) in words.iter().enumerate() {
        if i > start && (word.t - words[i - 1].end >= PAUSE_MS || word.voice != words[i - 1].voice) {
            lines.push(join(&words[start..i]));
            start = i;
        }
        while i > start && length(&words[start..=i]) > LINE_LIMIT {
            let comma = (start..i).rev().find(|&at| words[at].text.ends_with([',', ';', ':']) && length(&words[start..=at]) > LINE_LIMIT / 2);
            let next = comma.map_or(i, |at| at + 1);
            lines.push(join(&words[start..next]));
            start = next;
        }
        let bare = word.text.trim_end_matches(['"', '\'', ')', '\u{201d}', '\u{2019}']);
        if bare.ends_with(['.', '?', '!', '\u{2026}']) && !ABBREVIATIONS.contains(&bare.to_lowercase().as_str()) {
            lines.push(join(&words[start..=i]));
            start = i + 1;
        }
    }
    if start < words.len() {
        lines.push(join(&words[start..]));
    }
    lines
}

pub trait Transcriber {
    fn name(&self) -> String;
    /// Times are relative to the start of `pcm`.
    fn transcribe(&mut self, pcm: &[f32]) -> Result<Vec<Word>, String>;
    /// Whether `turns` can tell speakers apart.
    fn separates(&self) -> bool {
        false
    }
    fn turns(&mut self, _pcm: &[i16]) -> Result<Vec<Turn>, String> {
        Ok(Vec::new())
    }
}

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn write_json(path: &Path, value: &impl serde::Serialize) -> Result<(), String> {
    let partial = path.with_extension("partial");
    let mut file = File::create(&partial).map_err(text)?;
    file.write_all(&serde_json::to_vec(value).map_err(text)?).map_err(text)?;
    // Otherwise a power cut can leave the new name over an empty file.
    file.sync_all().map_err(text)?;
    fs::rename(partial, path).map_err(text)
}

/// What to put back in a file if the app is quit while the speaker model runs.
/// The marks stop audio that crashes the model from being tried again, and a
/// clean quit is not a crash.
static GUARDS: std::sync::Mutex<Vec<(PathBuf, Vec<u8>)>> = std::sync::Mutex::new(Vec::new());

fn guarded<T>(path: &Path, before: Vec<u8>, run: impl FnOnce() -> T) -> T {
    GUARDS.lock().unwrap().push((path.into(), before));
    let result = run();
    GUARDS.lock().unwrap().retain(|(other, _)| other != path);
    result
}

/// Called when quitting.
pub fn release_guards(data_dir: &Path) {
    for (path, before) in GUARDS.lock().unwrap().iter() {
        if path.starts_with(data_dir) {
            if let Err(error) = fs::write(path, before) {
                eprintln!("Clearing {}: {error}", path.display());
            }
        }
    }
}

pub struct Writer {
    root: PathBuf,
    live: Live,
    module_id: Option<String>,
    name: String,
    folder: Option<String>,
    part: u16,
    part_samples: u64,
    written: u64,
    unsynced: usize,
    file: File,
}

impl Writer {
    pub fn create(root: &Path, live: Live, first: String, module_id: Option<String>, folder: Option<String>, name: String, part_samples: u64) -> Result<Self, String> {
        let file = Self::open(root, &live, &first, &Meta { module_id: module_id.clone(), name: name.clone(), folder: folder.clone(), added: false, cuts: Vec::new() })?;
        Ok(Self { root: root.into(), live, module_id, name, folder, part: 1, part_samples, written: 0, unsynced: 0, file })
    }

    fn open(root: &Path, live: &Live, id: &str, meta: &Meta) -> Result<File, String> {
        // Marked live before the directory exists, so the worker never files it early.
        *live.lock().unwrap() = Some(id.to_owned());
        let dir = root.join(id);
        fs::create_dir_all(&dir).map_err(text)?;
        write_json(&dir.join("meta.json"), meta)?;
        OpenOptions::new().create(true).append(true).open(dir.join("audio.pcm")).map_err(text)
    }

    pub fn write(&mut self, mut samples: &[i16]) -> Result<(), String> {
        while !samples.is_empty() {
            if self.written == self.part_samples {
                self.file.sync_data().map_err(text)?;
                self.part += 1;
                let meta = Meta { module_id: self.module_id.clone(), name: format!("{} (part {})", self.name, self.part), folder: self.folder.clone(), added: false, cuts: Vec::new() };
                self.file = Self::open(&self.root, &self.live, &uuid::Uuid::new_v4().to_string(), &meta)?;
                self.written = 0;
            }
            let take = samples.len().min((self.part_samples - self.written) as usize);
            let bytes: Vec<u8> = samples[..take].iter().flat_map(|s| s.to_le_bytes()).collect();
            self.file.write_all(&bytes).map_err(text)?;
            self.written += take as u64;
            self.unsynced += take;
            samples = &samples[take..];
        }
        if self.unsynced >= 5 * RATE {
            self.file.sync_data().map_err(text)?;
            self.unsynced = 0;
        }
        Ok(())
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        let _ = self.file.sync_data();
        *self.live.lock().unwrap() = None;
    }
}

#[cfg(target_os = "macos")]
fn afconvert(args: &[&str], input: &Path, output: &Path) -> Result<(), String> {
    let result = Command::new("/usr/bin/afconvert").args(args).arg(input).arg(output).output().map_err(text)?;
    if result.status.success() {
        Ok(())
    } else {
        Err(format!("Audio conversion failed: {}", String::from_utf8_lossy(&result.stderr)))
    }
}

#[cfg(target_os = "macos")]
fn read_wav_samples(path: &Path) -> Result<Vec<u8>, String> {
    let bytes = fs::read(path).map_err(text)?;
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
        if &bytes[at..at + 4] == b"data" {
            return Ok(bytes[at + 8..(at + 8 + size).min(bytes.len())].to_vec());
        }
        at += 8 + size + size % 2;
    }
    Err("The audio could not be decoded".into())
}

/// The captured samples, ready to encode.
fn captured(dir: &Path) -> Result<Vec<u8>, String> {
    let mut pcm = fs::read(dir.join("audio.pcm")).map_err(text)?;
    // A crash can cut a sample in half; an empty file cannot be encoded.
    pcm.truncate(pcm.len() & !1);
    pcm.resize(pcm.len().max(RATE), 0);
    Ok(pcm)
}

#[cfg(not(target_os = "macos"))]
pub(super) fn encode(dir: &Path) -> Result<Vec<u8>, String> {
    let m4a = dir.join("audio.m4a");
    super::codec::encode(&captured(dir)?, &m4a)?;
    fs::read(m4a).map_err(text)
}

#[cfg(not(target_os = "macos"))]
fn decode(path: &Path, dir: &Path) -> Result<Vec<u8>, String> {
    fs::create_dir_all(dir).map_err(text)?;
    super::codec::decode(path)
}

pub(super) fn wav_header(size: u32) -> Vec<u8> {
    let mut header = Vec::with_capacity(44);
    header.extend_from_slice(b"RIFF");
    header.extend_from_slice(&(36 + size).to_le_bytes());
    header.extend_from_slice(b"WAVEfmt ");
    for value in [16u32, 0x0001_0001, RATE as u32, 2 * RATE as u32, 0x0010_0002] {
        header.extend_from_slice(&value.to_le_bytes());
    }
    header.extend_from_slice(b"data");
    header.extend_from_slice(&size.to_le_bytes());
    header
}

#[cfg(target_os = "macos")]
pub(super) fn encode(dir: &Path) -> Result<Vec<u8>, String> {
    let pcm = captured(dir)?;
    let wav = dir.join("audio.wav");
    let header = wav_header(pcm.len() as u32);
    let written = File::create(&wav).and_then(|mut file| {
        file.write_all(&header)?;
        file.write_all(&pcm)
    });
    if let Err(error) = written {
        let _ = fs::remove_file(&wav);
        return Err(text(error));
    }
    let m4a = dir.join("audio.m4a");
    let converted = afconvert(&["-f", "m4af", "-d", "aac", "-b", "32000", "-s", "0"], &wav, &m4a);
    // Gone either way: after a failure it would only fill the disk further.
    fs::remove_file(wav).map_err(text)?;
    converted?;
    fs::read(m4a).map_err(text)
}

#[cfg(target_os = "macos")]
/// Decodes stored audio to 16 kHz mono samples, using `dir` as scratch space.
fn decode(path: &Path, dir: &Path) -> Result<Vec<u8>, String> {
    fs::create_dir_all(dir).map_err(text)?;
    let wav = dir.join("decoded.wav");
    // afconvert picks the decoder from the extension; assets have none.
    let source = dir.join("decoded.m4a");
    fs::copy(path, &source).map_err(text)?;
    afconvert(&["-f", "WAVE", "-d", "LEI16@16000", "-c", "1"], &source, &wav)?;
    let pcm = read_wav_samples(&wav)?;
    fs::remove_file(wav).and_then(|()| fs::remove_file(source)).map_err(text)?;
    Ok(pcm)
}

fn work_dir(root: &Path) -> PathBuf {
    root.with_file_name("recording-work")
}

const CHANGED: &str = "The recording changed. Try again.";

/// Removes `ranges`, in the time of `audio`, from a finished recording and its
/// transcript. The new file is checked before it replaces the old one, and only
/// replaces the audio the times were chosen in.
pub fn cut_recording(core: &Core, root: &Path, id: &str, audio: &RecordingAudio, ranges: &[[i64; 2]]) -> Result<(), String> {
    if root.join(id).exists() {
        return Err("This recording is still being transcribed".into());
    }
    let ranges = memnoter_core::merge_ranges(ranges.to_vec());
    if ranges.is_empty() {
        return Ok(());
    }
    let dir = work_dir(root).join(uuid::Uuid::new_v4().to_string());
    let result = (|| {
        let pcm = decode(&audio.path, &dir)?;
        let per_ms = 2 * RATE / 1000;
        let mut kept = Vec::with_capacity(pcm.len());
        let mut from = 0;
        for range in &ranges {
            let start = (range[0].max(0) as usize * per_ms).min(pcm.len());
            kept.extend_from_slice(&pcm[from..start.max(from)]);
            from = (range[1].max(0) as usize * per_ms).clamp(from, pcm.len());
        }
        kept.extend_from_slice(&pcm[from..]);
        fs::write(dir.join("audio.pcm"), &kept).map_err(text)?;
        let bytes = encode(&dir)?;
        let written = decode(&dir.join("audio.m4a"), &dir)?.len();
        // An empty recording is stored as half a second of silence.
        if written.abs_diff(kept.len().max(RATE)) > per_ms * 200 {
            return Err("The new audio could not be checked, so nothing was deleted".into());
        }
        memnoter_core::replace_recording_audio(core.data_dir(), &core.db, id, &audio.content_id, bytes, &ranges)
    })();
    let _ = fs::remove_dir_all(&dir);
    // The old file may be gone by now, which fails in its own way.
    result.map_err(|error| match memnoter_core::recording_audio(core.data_dir(), &core.db, id) {
        Ok(Some(now)) if now.content_id != audio.content_id => CHANGED.into(),
        _ => error,
    })
}

/// A finished recording as a WAV file, unless part of it has been deleted
/// elsewhere and is still in the audio here.
#[cfg(not(target_os = "macos"))]
pub fn wav(core: &Core, id: &str) -> Result<Vec<u8>, String> {
    let audio = || memnoter_core::recording_audio(core.data_dir(), &core.db, id)?.ok_or_else(|| String::from("The audio is not on this computer yet"));
    let before = audio()?;
    if !before.missing.is_empty() {
        return Err(CHANGED.into());
    }
    let wav = super::codec::decode_wav(&before.path);
    // Decoding takes a while, and a part may be deleted during it.
    let after = audio()?;
    if after.content_id != before.content_id || !after.missing.is_empty() {
        return Err(CHANGED.into());
    }
    wav
}

/// Where to cut a chunk of this size: the quietest moment in its last third.
fn cut(pcm: &[f32], size: usize) -> usize {
    let window = 3 * RATE / 10;
    (2 * size / 3..size - window)
        .step_by(RATE / 10)
        .min_by(|&a, &b| energy(&pcm[a..a + window]).total_cmp(&energy(&pcm[b..b + window])))
        .map_or(size, |at| at + window / 2)
}

fn energy(pcm: &[f32]) -> f32 {
    pcm.iter().map(|s| s * s).sum::<f32>() / pcm.len().max(1) as f32
}

/// Transcribes the next chunk, if there is one. Returns whether it did work,
/// and saves the transcript once a finished recording has been read to the end.
fn advance(core: &Core, dir: &Path, id: &str, live: bool, model: &mut dyn Transcriber) -> Result<bool, String> {
    let size = if live { LIVE_CHUNK } else { CHUNK };
    let mut progress = read_progress(dir);
    let mut file = File::open(dir.join("audio.pcm")).map_err(text)?;
    let total = file.metadata().map_err(text)?.len() as usize / 2;
    let left = total.saturating_sub(progress.offset);
    if live && left < size {
        return Ok(false);
    }
    if left > 0 {
        file.seek(SeekFrom::Start(progress.offset as u64 * 2)).map_err(text)?;
        let mut bytes = Vec::new();
        file.take(size as u64 * 2).read_to_end(&mut bytes).map_err(text)?;
        let pcm: Vec<f32> = samples(&bytes).into_iter().map(|s| s as f32 / 32768.0).collect();
        let end = if pcm.len() == size && (live || left > size) { cut(&pcm, size) } else { pcm.len() };
        // Models invent words for silence.
        if energy(&pcm[..end]) > 1e-7 {
            let start = (progress.offset * 1000 / RATE) as i64;
            let words = model.transcribe(&pcm[..end])?;
            progress.words.extend(words.into_iter().map(|word| Word { t: word.t + start, end: word.end + start, ..word }));
        }
        progress.offset += end;
        write_json(&dir.join("lines.json"), &progress)?;
    }
    if !live && progress.offset >= total {
        let transcript = Transcript { lines: lines(&progress.words), model: model.name(), cuts: read_meta(dir).map_or_else(Vec::new, |meta| meta.cuts), ..Default::default() };
        memnoter_core::save_recording_transcript(&core.db, id, &transcript)?;
        if model.separates() && !progress.words.is_empty() {
            progress.saved = Some(transcript.model);
            write_json(&dir.join("lines.json"), &progress)?;
        } else {
            fs::remove_dir_all(dir).map_err(text)?;
        }
    }
    Ok(true)
}

/// Tells the speakers apart in a saved transcript. Failing costs only the
/// voice filters.
fn separate(core: &Core, dir: &Path, id: &str, model: &mut dyn Transcriber) -> Result<(), String> {
    let mut progress = read_progress(dir);
    let Some(name) = progress.saved.clone() else { return Ok(()) };
    if !progress.separating {
        let before = serde_json::to_vec(&progress).map_err(text)?;
        progress.separating = true;
        write_json(&dir.join("lines.json"), &progress)?;
        let result = (|| -> Result<(), String> {
            let bytes = fs::read(dir.join("audio.pcm")).map_err(text)?;
            let samples = samples(&bytes);
            drop(bytes);
            let turns = guarded(&dir.join("lines.json"), before, || model.turns(&samples))?;
            let Some(voices) = voices::analyse(&progress.words, &turns, &samples) else { return Ok(()) };
            for (word, voice) in progress.words.iter_mut().zip(voices.words) {
                word.voice = Some(voice);
            }
            let cuts = read_meta(dir).map_or_else(Vec::new, |meta| meta.cuts);
            let labelled = Transcript { lines: lines(&progress.words), model: name, chats: voices.chats, cuts };
            memnoter_core::label_recording_transcript(&core.db, id, &labelled)
        })();
        if let Err(error) = result {
            eprintln!("Telling voices apart in {id}: {error}");
        }
    }
    fs::remove_dir_all(dir).map_err(text)
}

fn read_meta(dir: &Path) -> Option<Meta> {
    fs::read(dir.join("meta.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok())
}

fn read_progress(dir: &Path) -> Progress {
    fs::read(dir.join("lines.json")).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// Stored recordings in the order they are transcribed: those already started
/// come first, so a later one never interrupts them.
fn stored(root: &Path) -> Result<Vec<String>, String> {
    let mut ids: Vec<String> = match fs::read_dir(root) {
        Ok(entries) => entries.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(text(error)),
    };
    ids.sort_by_cached_key(|id| (!root.join(id).join("lines.json").exists(), id.clone()));
    Ok(ids)
}

/// Where a recording without a finished transcript stands. Its lines are only
/// ever shown: the transcript is saved, and synced, once all of it is read.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub name: String,
    pub module_id: Option<String>,
    /// "recording", "transcribing", "queued" or "failed".
    pub state: &'static str,
    pub percent: u8,
    pub lines: Vec<TranscriptLine>,
}

pub fn view(core: &Core, root: &Path, live: Option<&str>, failed: &HashSet<String>, broken: bool, id: &str) -> Result<Option<View>, String> {
    let dir = root.join(id);
    let meta = read_meta(&dir);
    let untranscribed = || memnoter_core::untranscribed_recordings(core.data_dir(), &core.db);
    let waiting = untranscribed()?;
    let added = meta.as_ref().is_none_or(|meta| meta.added);
    if added && !waiting.iter().any(|(other, _)| other == id) {
        return Ok(None);
    }
    let ready = |other: &String| !failed.contains(other) && live != Some(other);
    let state = if failed.contains(id) || broken {
        "failed"
    } else if live == Some(id) {
        "recording"
    } else {
        let head = stored(root)?.into_iter().find(|other| ready(other) && root.join(other).join("meta.json").exists())
            .or_else(|| waiting.into_iter().map(|(other, _)| other).find(|other| ready(other)));
        if head.as_deref() == Some(id) { "transcribing" } else { "queued" }
    };
    let progress = read_progress(&dir);
    let total = fs::metadata(dir.join("audio.pcm")).map_or(0, |m| m.len() as usize / 2);
    let (name, module_id) = meta.map_or_else(Default::default, |meta| (meta.name, meta.module_id));
    Ok(Some(View {
        name,
        module_id,
        state,
        percent: (progress.offset * 100 / total.max(1)).min(99) as u8,
        lines: lines(&progress.words),
    }))
}

#[derive(Default)]
pub struct Step {
    pub worked: bool,
    /// Documents or transcripts changed, so open windows should reload them.
    pub changed: bool,
    /// Recordings that have just appeared in Files.
    pub saved: Vec<Saved>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    pub id: String,
    pub name: String,
    pub module_id: Option<String>,
}

/// One unit of background work. Failures are remembered in `failed` for this
/// launch and leave the audio where it is.
pub fn step(core: &Core, root: &Path, live: &Live, model: Option<&mut dyn Transcriber>, failed: &mut HashSet<String>) -> Result<Step, String> {
    let mut done = Step::default();
    let ids = stored(root)?;
    // Read after listing: a recording started meanwhile is not in the list.
    let current = live.lock().unwrap().clone();
    for id in ids.iter().filter(|id| !failed.contains(*id) && current.as_ref() != Some(id)).cloned().collect::<Vec<_>>() {
        let dir = root.join(&id);
        let result = (|| -> Result<(), String> {
            let Ok(bytes) = fs::read(dir.join("meta.json")) else { return Ok(()) };
            let mut meta: Meta = serde_json::from_slice(&bytes).map_err(text)?;
            if !meta.added {
                memnoter_core::add_recording(core.data_dir(), &core.db, id.clone(), meta.module_id.clone(), meta.name.clone(), encode(&dir)?)?;
                if let Some(folder) = &meta.folder {
                    // It is safe in Files either way.
                    if let Err(error) = memnoter_core::file_in_folder(&core.db, &id, folder) {
                        eprintln!("Filing {id} in {folder}: {error}");
                    }
                }
                meta.added = true;
                write_json(&dir.join("meta.json"), &meta)?;
                fs::remove_file(dir.join("audio.m4a")).map_err(text)?;
                done.changed = true;
                done.saved.push(Saved { id: id.clone(), name: meta.name.clone(), module_id: meta.module_id.clone() });
            }
            let finished = !memnoter_core::recording_exists(&core.db, &id)?
                || (read_progress(&dir).saved.is_none() && memnoter_core::recording_transcript(&core.db, id.clone())?.is_some());
            // Without a model the stored audio is enough; decode it again later.
            if finished || model.is_none() {
                fs::remove_dir_all(&dir).map_err(text)?;
            }
            Ok(())
        })();
        if let Err(error) = result {
            eprintln!("Recording {id}: {error}");
            failed.insert(id);
        }
    }
    let Some(model) = model else { return Ok(done) };
    // The lecture being recorded goes first, so a backlog never delays its text.
    let mut queue: Vec<String> = current.iter().cloned().collect();
    // Without its metadata a directory is not known to be whole.
    let ids: Vec<String> = ids.into_iter().filter(|id| read_meta(&root.join(id)).is_some()).collect();
    let waiting_for_voices: Vec<String> = ids.iter().filter(|id| current.as_ref() != Some(id) && read_progress(&root.join(id)).saved.is_some()).cloned().collect();
    queue.extend(ids.into_iter().filter(|id| current.as_ref() != Some(id) && !waiting_for_voices.contains(id)));
    for id in queue.into_iter().filter(|id| !failed.contains(id)).collect::<Vec<_>>() {
        let is_live = current.as_ref() == Some(&id);
        match advance(core, &root.join(&id), &id, is_live, model) {
            Ok(false) => {}
            Ok(true) => {
                done.worked = true;
                done.changed |= !root.join(&id).exists() || read_progress(&root.join(&id)).saved.is_some();
                return Ok(done);
            }
            Err(error) => {
                eprintln!("Transcribing {id}: {error}");
                failed.insert(id);
            }
        }
    }
    // Recordings from another computer, or made before the model was downloaded.
    for (id, path) in memnoter_core::untranscribed_recordings(core.data_dir(), &core.db)? {
        if failed.contains(&id) || current.as_ref() == Some(&id) || root.join(&id).exists() {
            continue;
        }
        let dir = root.join(&id);
        let result = (|| -> Result<(), String> {
            // Says what is in here if the metadata never gets written.
            fs::create_dir_all(&dir).map_err(text)?;
            fs::write(dir.join(FROM_SAVED), "").map_err(text)?;
            let cuts = memnoter_core::recording_audio(core.data_dir(), &core.db, &id)?.map_or_else(Vec::new, |audio| audio.applied);
            let pcm = decode(&path, &dir)?;
            fs::write(dir.join("audio.pcm"), pcm).map_err(text)?;
            // Written last: a half-decoded directory has no metadata and is redone.
            write_json(&dir.join("meta.json"), &Meta { module_id: None, name: String::new(), folder: None, added: true, cuts })
        })();
        match result {
            Ok(()) => done.worked = true,
            Err(error) => {
                eprintln!("Decoding {id}: {error}");
                let _ = fs::remove_dir_all(&dir);
                failed.insert(id);
            }
        }
        return Ok(done);
    }
    // Voices wait for every transcript.
    if let Some(id) = waiting_for_voices.iter().find(|id| !failed.contains(*id) && root.join(id).is_dir()) {
        if let Err(error) = separate(core, &root.join(id), id, model) {
            eprintln!("Recording {id}: {error}");
            failed.insert(id.clone());
        }
        (done.worked, done.changed) = (true, true);
    }
    Ok(done)
}

fn samples(bytes: &[u8]) -> Vec<i16> {
    bytes.as_chunks::<2>().0.iter().map(|&b| i16::from_le_bytes(b)).collect()
}

/// Who spoke when in the samples, or `None` if it gave way to other work.
pub type Diarize<'a> = dyn FnMut(&[i16]) -> Result<Option<Vec<Turn>>, String> + 'a;

/// Tells the speakers apart in one recording transcribed before that was
/// possible. Only whole lines are labelled: the saved words and times stay as
/// they are. `turns` returns `None` when it stopped for more urgent work.
pub fn add_missing_voices(core: &Core, root: &Path, retry: &mut HashMap<String, Instant>, turns: &mut Diarize) -> Result<bool, String> {
    let marks = root.with_file_name("recording-voices.json");
    let mut tried: Vec<String> = fs::read(&marks).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default();
    // One with a directory of its own is being transcribed, or failed to be.
    let mut skip = tried.clone();
    let now = Instant::now();
    retry.retain(|_, until| *until > now);
    skip.extend(retry.keys().cloned());
    let next = loop {
        let Some(next) = memnoter_core::unlabelled_recording(core.data_dir(), &core.db, &skip)? else { return Ok(false) };
        if !root.join(&next.id).exists() {
            break next;
        }
        skip.push(next.audio.content_id);
    };
    let dir = work_dir(root).join(uuid::Uuid::new_v4().to_string());
    let result = (|| -> Result<bool, String> {
        let pcm = samples(&decode(&next.audio.path, &dir).inspect_err(|_| {
            retry.insert(next.audio.content_id.clone(), Instant::now() + AUDIO_RETRY);
        })?);
        let before = serde_json::to_vec(&tried).map_err(text)?;
        // Marked first, so that audio which crashes the model is not tried again.
        tried.push(next.audio.content_id.clone());
        write_json(&marks, &tried)?;
        let Some(turns) = guarded(&marks, before, || turns(&pcm))? else { return Ok(false) };
        let mut transcript = next.transcript;
        let length = (pcm.len() * 1000 / RATE) as i64;
        for i in 0..transcript.lines.len() {
            if transcript.lines[i].end <= transcript.lines[i].t {
                transcript.lines[i].end = transcript.lines.get(i + 1).map_or(length, |line| line.t);
            }
        }
        let spoken: Vec<Word> = transcript.lines.iter().map(|line| Word { t: line.t, end: line.end, text: String::new(), voice: None }).collect();
        if let Some(voices) = voices::analyse(&spoken, &turns, &pcm) {
            for (line, voice) in transcript.lines.iter_mut().zip(voices.words) {
                line.voice = Some(voice);
            }
            transcript.chats = voices.chats;
            // Refused if anything was deleted meanwhile.
            memnoter_core::label_recording_transcript(&core.db, &next.id, &transcript)?;
        }
        Ok(true)
    })();
    let _ = fs::remove_dir_all(&dir);
    if matches!(result, Ok(false)) {
        tried.pop();
        write_json(&marks, &tried)?;
    }
    result
}

const AUDIO_RETRY: Duration = Duration::from_secs(60);

/// Trims audio that had parts deleted on another computer. One that fails is
/// tried again after `AUDIO_RETRY`: until then it cannot be played.
pub fn apply_cuts(core: &Core, root: &Path, live: &Live, retry: &mut HashMap<String, Instant>) -> Result<bool, String> {
    memnoter_core::sweep_recording_audio(core.data_dir(), &core.db)?;
    let current = live.lock().unwrap().clone();
    for id in memnoter_core::recordings_to_cut(core.data_dir(), &core.db)? {
        if retry.get(&id).is_some_and(|at| *at > Instant::now()) || current.as_ref() == Some(&id) || root.join(&id).exists() {
            continue;
        }
        let Some(audio) = memnoter_core::recording_audio(core.data_dir(), &core.db, &id)? else { continue };
        if let Err(error) = cut_recording(core, root, &id, &audio, &audio.missing) {
            eprintln!("Deleting from {id}: {error}");
            retry.insert(id, Instant::now() + AUDIO_RETRY);
        }
        return Ok(true);
    }
    Ok(false)
}

/// Marks a directory holding audio decoded from a recording already in Files.
const FROM_SAVED: &str = "from-saved";

/// Deals with directories a crash or power cut left without usable metadata,
/// before the worker starts. Audio that may be the only copy is kept and saved
/// as a recovered lecture; copies of saved recordings are removed.
pub fn recover_folders(core: &Core, root: &Path, live: &Live) -> Result<(), String> {
    // Holds whole copies of recordings while a part is being deleted.
    let _ = fs::remove_dir_all(work_dir(root));
    let current = live.lock().unwrap().clone();
    for id in stored(root)? {
        let dir = root.join(&id);
        if current.as_ref() == Some(&id) || !dir.is_dir() || read_meta(&dir).is_some() {
            continue;
        }
        let copy = dir.join(FROM_SAVED).exists() || memnoter_core::recording_exists(&core.db, &id)?;
        // Only audio that is known to hold nothing is thrown away.
        let empty = !copy && match fs::metadata(dir.join("audio.pcm")) {
            Ok(audio) => audio.len() == 0,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
            Err(error) => {
                eprintln!("Recovering {id}: {error}");
                continue;
            }
        };
        if copy || empty {
            fs::remove_dir_all(dir).map_err(text)?;
        } else {
            let name = memnoter_core::free_recording_name(core.data_dir(), &core.db, "Recovered lecture".into(), None)?;
            write_json(&dir.join("meta.json"), &Meta { module_id: None, name, folder: None, added: false, cuts: Vec::new() })?;
        }
    }
    Ok(())
}

/// Whether any directory still wants work: one that failed waits for a retry
/// or the next launch.
pub fn has_work(root: &Path, failed: &HashSet<String>) -> bool {
    fs::read_dir(root).into_iter().flatten().flatten().any(|entry| !failed.contains(&*entry.file_name().to_string_lossy()))
}

/// A recording that is captured but could not be put in Files.
#[derive(serde::Serialize)]
pub struct Unsaved {
    pub id: String,
    pub name: String,
}

pub fn unsaved(root: &Path, failed: &HashSet<String>) -> Vec<Unsaved> {
    let mut unsaved: Vec<Unsaved> = failed.iter()
        .filter_map(|id| read_meta(&root.join(id)).filter(|meta| !meta.added).map(|meta| Unsaved { id: id.clone(), name: meta.name }))
        .collect();
    unsaved.sort_by(|a, b| a.id.cmp(&b.id));
    unsaved
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(t: i64, end: i64, text: &str) -> Word {
        Word { t, end, text: text.into(), voice: None }
    }

    /// Says one scripted batch of words for each chunk.
    struct Script(Vec<Vec<Word>>);
    impl Transcriber for Script {
        fn name(&self) -> String { "script".into() }
        fn transcribe(&mut self, _: &[f32]) -> Result<Vec<Word>, String> {
            Ok(self.0.remove(0))
        }
    }

    #[test]
    fn a_sentence_cut_between_chunks_is_one_line_with_its_own_start_time() {
        let (core, root, id) = setup();
        let mut writer = Writer::create(&root, Live::default(), id.clone(), None, None, "Lecture".into(), PART_SAMPLES).unwrap();
        writer.write(&tone(40)).unwrap();
        drop(writer);
        let mut model = Script(vec![
            vec![word(1000, 1400, "Hello."), word(19_000, 19_400, "We're"), word(19_500, 19_900, "mindful")],
            vec![word(100, 500, "of"), word(600, 900, "Dr."), word(900, 1200, "Who.")],
        ]);
        let mut failed = HashSet::new();
        let mut saved = Vec::new();
        loop {
            let done = step(&core, &root, &Live::default(), Some(&mut model), &mut failed).unwrap();
            saved.extend(done.saved);
            if !done.worked {
                break;
            }
        }
        assert_eq!(saved, [Saved { id: id.clone(), name: "Lecture".into(), module_id: None }]);
        let lines = memnoter_core::recording_transcript(&core.db, id).unwrap().unwrap().lines;
        let got: Vec<_> = lines.iter().map(|line| (line.t, line.text.as_str())).collect();
        assert_eq!(got, [(1000, "Hello."), (19_000, "We're mindful of Dr. Who.")]);
    }

    #[test]
    fn lines_break_at_long_pauses_and_very_long_sentences_at_a_comma() {
        let paused = lines(&[word(0, 200, "One"), word(2000, 2200, "idea"), word(9000, 9200, "later")]);
        assert_eq!(paused.iter().map(|l| (l.t, l.text.as_str())).collect::<Vec<_>>(), [(0, "One idea"), (9000, "later")]);
        let words: Vec<Word> = (0..60).map(|i| word(i * 300, i * 300 + 200, if i == 25 { "again," } else { "again" })).collect();
        let long = lines(&words);
        assert!(long.iter().all(|line| line.text.len() <= LINE_LIMIT));
        assert!(long[0].text.ends_with("again,"));
        assert_eq!(long[1].t, 26 * 300);
        assert_eq!(long.iter().map(|line| line.text.split(' ').count()).sum::<usize>(), 60);
    }

    struct Fake(Vec<usize>);
    impl Transcriber for Fake {
        fn name(&self) -> String { "fake".into() }
        fn transcribe(&mut self, pcm: &[f32]) -> Result<Vec<Word>, String> {
            self.0.push(pcm.len());
            Ok(vec![word(0, 200, "words.")])
        }
    }

    fn setup() -> (Core, PathBuf, String) {
        let dir = std::env::temp_dir().join(format!("memnoter-rec-{}", uuid::Uuid::new_v4()));
        let core = Core::open(dir.to_string_lossy().into_owned()).unwrap();
        (core, dir.join("recordings"), uuid::Uuid::new_v4().to_string())
    }

    fn tone(seconds: usize) -> Vec<i16> {
        (0..seconds * RATE).map(|i| ((i % 40) as i16 - 20) * 500).collect()
    }

    fn drain(core: &Core, root: &Path, live: &Live, model: &mut Fake) {
        let mut failed = HashSet::new();
        while step(core, root, live, Some(model), &mut failed).unwrap().worked {}
        assert!(failed.is_empty());
    }

    fn documents(core: &Core) -> Vec<memnoter_core::DocumentRecord> {
        memnoter_core::list_documents(core.data_dir(), &core.db, None).unwrap()
    }

    fn record(root: &Path, live: &Live, id: &str, seconds: usize) -> Writer {
        let mut writer = Writer::create(root, live.clone(), id.into(), None, None, "Lecture".into(), PART_SAMPLES).unwrap();
        writer.write(&tone(seconds)).unwrap();
        writer
    }

    #[test]
    fn the_live_recording_goes_ahead_of_a_backlog_and_its_text_stays_local_until_finished() {
        let (core, root, old) = setup();
        drop(record(&root, &Live::default(), &old, 70));
        let (live, id) = (Live::default(), uuid::Uuid::new_v4().to_string());
        let writer = record(&root, &live, &id, 25);
        let mut model = Fake(Vec::new());
        let mut failed = HashSet::new();
        let see = |id: &str, failed: &HashSet<String>| view(&core, &root, live.lock().unwrap().as_deref(), failed, false, id).unwrap().unwrap();
        step(&core, &root, &live, Some(&mut model), &mut failed).unwrap();
        assert!(model.0[0] <= LIVE_CHUNK);
        let now = see(&id, &failed);
        assert_eq!((now.state, now.lines[0].text.as_str(), now.name.as_str()), ("recording", "words.", "Lecture"));
        assert_eq!(memnoter_core::recording_transcript(&core.db, id.clone()).unwrap(), None);
        // The second live chunk, then the first of the old recording.
        step(&core, &root, &live, Some(&mut model), &mut failed).unwrap();
        step(&core, &root, &live, Some(&mut model), &mut failed).unwrap();
        assert!(model.0[2] > LIVE_CHUNK);
        assert_eq!(see(&old, &failed).state, "transcribing");
        assert!(see(&old, &failed).percent > 20);
        drop(writer);
        // The one already started is not overtaken.
        fs::remove_file(root.join(&id).join("lines.json")).unwrap();
        step(&core, &root, &live, None, &mut failed).unwrap();
        fs::create_dir_all(root.join(&id)).unwrap();
        assert_eq!(see(&id, &failed).state, "queued");
    }

    #[test]
    fn a_failed_recording_says_so_until_it_is_retried() {
        struct Broken;
        impl Transcriber for Broken {
            fn name(&self) -> String { "broken".into() }
            fn transcribe(&mut self, _: &[f32]) -> Result<Vec<Word>, String> { Err("no".into()) }
        }
        let (core, root, id) = setup();
        drop(record(&root, &Live::default(), &id, 40));
        let mut failed = HashSet::new();
        step(&core, &root, &Live::default(), Some(&mut Broken), &mut failed).unwrap();
        assert_eq!(view(&core, &root, None, &failed, false, &id).unwrap().unwrap().state, "failed");
        failed.remove(&id);
        drain(&core, &root, &Live::default(), &mut Fake(Vec::new()));
        assert!(view(&core, &root, None, &failed, false, &id).unwrap().is_none());
        assert!(memnoter_core::recording_transcript(&core.db, id).unwrap().is_some());
    }

    #[test]
    fn a_long_recording_continues_in_a_second_part_without_losing_audio() {
        let (_, root, first) = setup();
        let live = Live::default();
        let input = tone(5);
        let mut writer = Writer::create(&root, live.clone(), first.clone(), None, None, "Lecture".into(), 3 * RATE as u64).unwrap();
        for block in input.chunks(7000) {
            writer.write(block).unwrap();
        }
        let second = live.lock().unwrap().clone().unwrap();
        assert_ne!(second, first);
        drop(writer);
        assert_eq!(live.lock().unwrap().clone(), None);
        let mut stored = fs::read(root.join(&first).join("audio.pcm")).unwrap();
        stored.extend(fs::read(root.join(second).join("audio.pcm")).unwrap());
        assert_eq!(stored, input.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<_>>());
    }

    #[test]
    fn a_recording_cut_off_by_a_crash_is_filed_and_transcribed_at_next_launch() {
        let (core, root, id) = setup();
        let live = Live::default();
        let mut writer = Writer::create(&root, live.clone(), id.clone(), None, None, "Lecture".into(), PART_SAMPLES).unwrap();
        writer.write(&tone(70)).unwrap();
        // Nothing runs after a crash: no drop, and half a sample on disk.
        std::mem::forget(writer);
        OpenOptions::new().append(true).open(root.join(&id).join("audio.pcm")).unwrap().write_all(&[7]).unwrap();

        let mut model = Fake(Vec::new());
        drain(&core, &root, &Live::default(), &mut model);
        assert_eq!(documents(&core)[0].id, id);
        assert!(documents(&core)[0].size > 100_000);
        let transcript = memnoter_core::recording_transcript(&core.db, id.clone()).unwrap().unwrap();
        assert!(transcript.lines.len() >= 3 && transcript.lines[1].t >= 20_000);
        assert_eq!(model.0.iter().sum::<usize>(), 70 * RATE);
        assert!(!root.join(&id).exists());
    }

    #[test]
    fn audio_waits_for_the_model_and_a_deleted_recording_stays_deleted() {
        let (core, root, id) = setup();
        let live = Live::default();
        let mut writer = Writer::create(&root, live.clone(), id.clone(), None, None, "Lecture".into(), PART_SAMPLES).unwrap();
        writer.write(&tone(40)).unwrap();
        // Only whole chunks, short ones, are read while the recording is still going.
        let mut model = Fake(Vec::new());
        drain(&core, &root, &live, &mut model);
        assert!(model.0.len() >= 2 && model.0.iter().all(|&length| length <= LIVE_CHUNK));
        assert!(documents(&core).is_empty());
        drop(writer);
        fs::remove_file(root.join(&id).join("lines.json")).unwrap();
        step(&core, &root, &live, None, &mut HashSet::new()).unwrap();
        assert_eq!(documents(&core).len(), 1);
        assert!(!root.join(&id).exists());
        drain(&core, &root, &live, &mut model);
        assert!(memnoter_core::recording_transcript(&core.db, id.clone()).unwrap().is_some());

        memnoter_core::delete_document(core.data_dir(), &core.db, id.clone()).unwrap();
        fs::create_dir_all(root.join(&id)).unwrap();
        write_json(&root.join(&id).join("meta.json"), &Meta { module_id: None, name: "Lecture".into(), folder: None, added: true, cuts: Vec::new() }).unwrap();
        drain(&core, &root, &live, &mut model);
        assert!(documents(&core).is_empty());
    }

    /// Two speakers: the second takes the last stretch.
    struct Separating(Fake);
    impl Transcriber for Separating {
        fn name(&self) -> String { "fake".into() }
        fn transcribe(&mut self, pcm: &[f32]) -> Result<Vec<Word>, String> { self.0.transcribe(pcm) }
        fn separates(&self) -> bool { true }
        fn turns(&mut self, _: &[i16]) -> Result<Vec<Turn>, String> {
            Ok(vec![Turn { t: 0, end: 15_000, speaker: 3 }, Turn { t: 19_000, end: 31_000, speaker: 5 }, Turn { t: 39_000, end: 41_000, speaker: 3 }])
        }
    }

    #[test]
    fn voices_are_added_after_the_transcript_is_saved_and_their_failure_keeps_it() {
        let (core, root, id) = setup();
        drop(record(&root, &Live::default(), &id, 70));
        let mut model = Separating(Fake(Vec::new()));
        let mut failed = HashSet::new();
        let transcript = || memnoter_core::recording_transcript(&core.db, id.clone()).unwrap();
        while transcript().is_none() {
            assert!(step(&core, &root, &Live::default(), Some(&mut model), &mut failed).unwrap().worked);
        }
        assert!(transcript().unwrap().lines.iter().all(|line| line.voice.is_none()));
        while step(&core, &root, &Live::default(), Some(&mut model), &mut failed).unwrap().worked {}
        let voices: Vec<_> = transcript().unwrap().lines.iter().map(|line| line.voice).collect();
        assert_eq!(&voices[..2], &[Some(0), Some(1)]);
        assert!(!root.join(&id).exists());

        struct Failing;
        impl Transcriber for Failing {
            fn name(&self) -> String { "failing".into() }
            fn transcribe(&mut self, _: &[f32]) -> Result<Vec<Word>, String> { Ok(vec![word(0, 200, "words.")]) }
            fn separates(&self) -> bool { true }
            fn turns(&mut self, _: &[i16]) -> Result<Vec<Turn>, String> { Err("no".into()) }
        }
        let other = uuid::Uuid::new_v4().to_string();
        drop(record(&root, &Live::default(), &other, 20));
        while step(&core, &root, &Live::default(), Some(&mut Failing), &mut failed).unwrap().worked {}
        assert!(failed.is_empty() && !root.join(&other).exists());
        assert!(memnoter_core::recording_transcript(&core.db, other).unwrap().is_some());
    }

    #[test]
    fn deleting_a_part_shortens_the_audio_and_it_stays_deleted() {
        let (core, root, id) = setup();
        drop(record(&root, &Live::default(), &id, 40));
        drain(&core, &root, &Live::default(), &mut Fake(Vec::new()));
        let audio = || memnoter_core::recording_audio(core.data_dir(), &core.db, &id).unwrap().unwrap();
        let samples = |dir: &str| decode(&audio().path, &root.with_file_name(dir)).unwrap().len() / 2;
        let before = audio();
        assert!(samples("before").abs_diff(40 * RATE) < RATE / 10);
        let old = memnoter_core::recording_transcript(&core.db, id.clone()).unwrap().unwrap();
        // Busy recordings are refused and keep their audio.
        fs::create_dir_all(root.join(&id)).unwrap();
        assert!(cut_recording(&core, &root, &id, &before, &[[0, 10_000]]).is_err());
        fs::remove_dir(root.join(&id)).unwrap();

        cut_recording(&core, &root, &id, &before, &[[0, 10_000]]).unwrap();
        // A second window that chose its times in the old audio deletes nothing.
        let again = cut_recording(&core, &root, &id, &before, &[[0, 10_000]]);
        assert_eq!(again.unwrap_err(), CHANGED);
        assert!(samples("after").abs_diff(30 * RATE) < RATE / 10);
        assert!(!before.path.exists());
        assert!(fs::read_dir(work_dir(&root)).unwrap().next().is_none());
        let transcript = memnoter_core::recording_transcript(&core.db, id.clone()).unwrap().unwrap();
        assert_eq!(transcript.lines.len(), old.lines.len() - 1);
        assert_eq!(transcript.lines[0].t, old.lines[1].t - 10_000);
        // Transcribing again reads only what is left, and stays in step.
        core.db.lock().unwrap().execute("delete from recording_transcripts", []).unwrap();
        let mut model = Fake(Vec::new());
        drain(&core, &root, &Live::default(), &mut model);
        assert!(model.0.iter().sum::<usize>().abs_diff(30 * RATE) < RATE / 10);
        let again = memnoter_core::recording_transcript(&core.db, id.clone()).unwrap().unwrap();
        assert_eq!(again.cuts, [[0, 10_000]]);
        assert_eq!(again.lines[0].t, 0);
    }

    #[test]
    fn a_quit_during_speaker_separation_leaves_it_to_be_tried_again() {
        let (_, root, id) = setup();
        fs::create_dir_all(root.join(&id)).unwrap();
        let marks = root.join(&id).join("lines.json");
        fs::write(&marks, "marked").unwrap();
        guarded(&marks, b"before".to_vec(), || release_guards(&root));
        assert_eq!(fs::read(&marks).unwrap(), b"before");
    }

    #[test]
    fn audio_without_usable_metadata_is_recovered_and_copies_are_dropped() {
        let (core, root, id) = setup();
        drop(record(&root, &Live::default(), &id, 12));
        fs::write(root.join(&id).join("meta.json"), "").unwrap();
        let copy = root.join("copy");
        fs::create_dir_all(&copy).unwrap();
        fs::write(copy.join(FROM_SAVED), "").unwrap();
        fs::write(copy.join("audio.pcm"), [0; 100]).unwrap();
        // Nothing is read before it is known to be whole.
        let mut model = Fake(Vec::new());
        step(&core, &root, &Live::default(), Some(&mut model), &mut HashSet::new()).unwrap();
        assert!(model.0.is_empty());
        recover_folders(&core, &root, &Live::default()).unwrap();
        assert!(!copy.exists());
        drain(&core, &root, &Live::default(), &mut model);
        assert_eq!(documents(&core)[0].name, "Recovered lecture");
    }

    /// A link to itself stands in for a disk that cannot say what is there.
    #[test]
    #[cfg(unix)]
    fn audio_that_cannot_be_looked_at_is_kept() {
        let (core, root, id) = setup();
        let unreadable = root.join(&id);
        fs::create_dir_all(&unreadable).unwrap();
        std::os::unix::fs::symlink("audio.pcm", unreadable.join("audio.pcm")).unwrap();
        let empty = root.join("empty");
        fs::create_dir_all(&empty).unwrap();
        recover_folders(&core, &root, &Live::default()).unwrap();
        assert!(unreadable.join("audio.pcm").is_symlink());
        assert!(!empty.exists());
    }

    #[test]
    fn a_recording_that_cannot_be_saved_is_reported_and_stops_no_other_work() {
        let (core, root, id) = setup();
        drop(record(&root, &Live::default(), &id, 12));
        // Stands in for a full disk: the audio cannot be written for encoding.
        let scratch = if cfg!(target_os = "macos") { "audio.wav" } else { "audio.m4a" };
        fs::create_dir(root.join(&id).join(scratch)).unwrap();
        let mut failed = HashSet::new();
        step(&core, &root, &Live::default(), None, &mut failed).unwrap();
        assert_eq!(unsaved(&root, &failed).iter().map(|u| u.name.as_str()).collect::<Vec<_>>(), ["Lecture"]);
        assert!(!has_work(&root, &failed));
        // Retrying saves it.
        fs::remove_dir(root.join(&id).join(scratch)).unwrap();
        failed.clear();
        step(&core, &root, &Live::default(), None, &mut failed).unwrap();
        assert_eq!(documents(&core).len(), 1);
    }

    #[test]
    fn a_deletion_from_elsewhere_that_fails_is_tried_again() {
        let (core, root, id) = setup();
        drop(record(&root, &Live::default(), &id, 12));
        step(&core, &root, &Live::default(), None, &mut HashSet::new()).unwrap();
        core.db.lock().unwrap().execute("insert into recording_cuts(document_id,start_ms,end_ms) values (?1,0,5000)", [&id]).unwrap();
        // Nowhere to work, as on a full disk.
        fs::write(work_dir(&root), b"").unwrap();
        // Until it is trimmed it is not handed out to be played.
        #[cfg(not(target_os = "macos"))]
        assert_eq!(wav(&core, &id).unwrap_err(), CHANGED);
        let mut retry = HashMap::new();
        let apply = |retry: &mut HashMap<String, Instant>| apply_cuts(&core, &root, &Live::default(), retry).unwrap();
        assert!(apply(&mut retry));
        fs::remove_file(work_dir(&root)).unwrap();
        assert!(!apply(&mut retry));
        assert!(documents(&core)[0].updating);
        retry.insert(id.clone(), Instant::now());
        assert!(apply(&mut retry));
        assert!(documents(&core)[0].available);
    }

    #[test]
    fn a_decode_failure_defers_only_that_recording_and_can_retry() {
        let (core, root, id) = setup();
        let mut retry = HashMap::new();
        for (id, seconds) in [(id, 30), (uuid::Uuid::new_v4().to_string(), 45)] {
            drop(record(&root, &Live::default(), &id, seconds));
            drain(&core, &root, &Live::default(), &mut Fake(Vec::new()));
        }
        let scratch = work_dir(&root);
        fs::remove_dir_all(&scratch).ok();
        fs::write(&scratch, b"").unwrap();
        assert!(add_missing_voices(&core, &root, &mut retry, &mut |_| panic!("decode failed")).is_err());
        fs::remove_file(&scratch).unwrap();
        assert_eq!(retry.len(), 1);
        assert!(add_missing_voices(&core, &root, &mut retry, &mut |_| Ok(Some(vec![]))).unwrap());
        assert!(!add_missing_voices(&core, &root, &mut retry, &mut |_| panic!("still deferred")).unwrap());
        *retry.values_mut().next().unwrap() = Instant::now();
        assert!(add_missing_voices(&core, &root, &mut retry, &mut |_| Ok(Some(vec![]))).unwrap());
    }

    #[test]
    fn an_older_transcript_gets_voices_without_new_words_and_a_deletion_meanwhile_wins() {
        let (core, root, id) = setup();
        drop(record(&root, &Live::default(), &id, 70));
        drain(&core, &root, &Live::default(), &mut Fake(Vec::new()));
        let transcript = || memnoter_core::recording_transcript(&core.db, id.clone()).unwrap().unwrap();
        let words = || transcript().lines.iter().map(|line| (line.t, line.text.clone())).collect::<Vec<_>>();
        let before = words();
        let turns = vec![Turn { t: 0, end: 19_000, speaker: 3 }, Turn { t: 25_000, end: 35_000, speaker: 5 }, Turn { t: 40_000, end: 60_000, speaker: 3 }];

        let mut retry = HashMap::new();
        // Giving way to other work leaves it to be tried again.
        assert!(!add_missing_voices(&core, &root, &mut retry, &mut |_| Ok(None)).unwrap());
        // Part is deleted while the model runs: its labels are thrown away.
        let deleted = add_missing_voices(&core, &root, &mut retry, &mut |_| {
            cut_recording(&core, &root, &id, &memnoter_core::recording_audio(core.data_dir(), &core.db, &id).unwrap().unwrap(), &[[0, 10_000]])?;
            Ok(Some(turns.clone()))
        });
        assert!(deleted.unwrap());
        assert!(transcript().lines.iter().all(|line| line.voice.is_none()));
        let trimmed = words();
        assert!(trimmed.len() < before.len());

        assert!(add_missing_voices(&core, &root, &mut retry, &mut |_| Ok(Some(turns.clone()))).unwrap());
        assert_eq!(words(), trimmed);
        assert_eq!(transcript().lines.iter().map(|line| line.voice).take(2).collect::<Vec<_>>(), [Some(0), Some(1)]);
        assert!(!add_missing_voices(&core, &root, &mut retry, &mut |_| panic!("already labelled")).unwrap());
        assert!(fs::read_dir(work_dir(&root)).unwrap().next().is_none());
    }
}
