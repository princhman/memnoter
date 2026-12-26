//! The speech models, downloaded on request into app data. They are never
//! synced or backed up.
use super::store::{Transcriber, Word};
use super::voices::Turn;
use sha2::Digest;
use std::path::{Path, PathBuf};
use transcribe_cpp::{RunOptions, Session};

pub struct Spec {
    pub id: &'static str,
    pub name: &'static str,
    pub size: u64,
    repo: &'static str,
    revision: &'static str,
    file: &'static str,
    sha256: &'static str,
}

pub const MODELS: [Spec; 3] = [
    Spec { id: "parakeet-ultra", name: "Parakeet Ultra", size: 486_280_096, repo: "parakeet-ultra-gguf", revision: "a1539be1b849ea7463b88343e5277b373d0c4ea9", file: "parakeet-ultra-Q4_K_M.gguf", sha256: "c69b7a5f9071a7afd8a1818ef7ae542c386c4b01ed0cac380c19a99947646bf9" },
    Spec { id: "parakeet-unified", name: "Parakeet Unified", size: 477_274_496, repo: "parakeet-unified-en-0.6b-gguf", revision: "843b1b175ace04f5a89d379c79e2518c0d065b25", file: "parakeet-unified-en-0.6b-Q4_K_M.gguf", sha256: "a8bf3de2b393bd14ead5a858c3748d5e3b07a20fdeabdd3b498fba4f463fa929" },
    Spec { id: "whisper-turbo", name: "Whisper Turbo", size: 536_069_696, repo: "whisper-large-v3-turbo-gguf", revision: "18ada752005f5fddef499256f9a458d0b37a203a", file: "whisper-large-v3-turbo-Q4_K_M.gguf", sha256: "c6e172d0074f0fa9440b88247854b50643cd4bb58b8515c797bbed16d858c7df" },
];

/// Tells speakers apart. It comes with whichever speech model is chosen.
pub const VOICES: Spec = Spec { id: "voices", name: "Speaker separation", size: 108_664_384, repo: "Nemotron-3-Diarization-gguf", revision: "dfb4385f5adcd8a108821404b787dbf3835b4590", file: "Nemotron-3-Diarization-Q8_0.gguf", sha256: "8bb6dbb3de10c94f2b413e83e0219f6a7c4a86e3a9be3074e2b46e17b9770028" };

pub fn spec(id: &str) -> Result<&'static Spec, String> {
    MODELS.iter().find(|spec| spec.id == id).ok_or_else(|| "Unknown model".into())
}

impl Spec {
    pub fn path(&self, dir: &Path) -> PathBuf {
        dir.join(self.file)
    }

    pub fn partial(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.part", self.file))
    }

    pub fn downloaded(&self, dir: &Path) -> bool {
        self.path(dir).is_file()
    }

    fn url(&self) -> String {
        format!("https://huggingface.co/handy-computer/{}/resolve/{}/{}", self.repo, self.revision, self.file)
    }

    /// curl ships with macOS and resumes a partial file on retry.
    #[cfg(target_os = "macos")]
    pub fn fetch(&self, dir: &Path) -> Result<Fetch, String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        std::process::Command::new("/usr/bin/curl")
            .args(["--fail", "--location", "--silent", "--show-error", "--continue-at", "-", "--output"])
            .arg(self.partial(dir))
            .arg(self.url())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map(Fetch)
            .map_err(|e| e.to_string())
    }

    /// Downloads in the app, since a PC may have no curl. A partial file is
    /// continued on retry.
    #[cfg(not(target_os = "macos"))]
    pub fn fetch(&self, dir: &Path) -> Result<Fetch, String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        Ok(Fetch::start(self.url(), self.partial(dir)))
    }

    /// Whether a finished download is the pinned file. This takes a while.
    pub fn check(&self, dir: &Path) -> Result<bool, String> {
        let mut file = std::fs::File::open(self.partial(dir)).map_err(|e| e.to_string())?;
        let mut hash = sha2::Sha256::new();
        std::io::copy(&mut file, &mut hash).map_err(|e| e.to_string())?;
        Ok(format!("{:x}", hash.finalize()) == self.sha256)
    }

    /// Moves a checked download into place, or throws a damaged one away.
    pub fn install(&self, dir: &Path, intact: bool) -> Result<(), String> {
        if !intact {
            std::fs::remove_file(self.partial(dir)).map_err(|e| e.to_string())?;
            return Err("The download was damaged. Try again.".into());
        }
        std::fs::rename(self.partial(dir), self.path(dir)).map_err(|e| e.to_string())
    }
}

/// A download in progress.
#[cfg(target_os = "macos")]
pub struct Fetch(std::process::Child);

#[cfg(target_os = "macos")]
impl Fetch {
    /// `None` while still downloading, then whether it succeeded.
    pub fn finished(&mut self) -> Result<Option<bool>, String> {
        self.0.try_wait().map(|status| status.map(|status| status.success())).map_err(|e| e.to_string())
    }

    /// Returns once nothing more will be written.
    pub fn cancel(mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(not(target_os = "macos"))]
pub struct Fetch {
    /// Held around every write, so cancelling cannot overlap one.
    cancelled: std::sync::Arc<std::sync::Mutex<bool>>,
    thread: Option<std::thread::JoinHandle<Result<(), String>>>,
}

#[cfg(not(target_os = "macos"))]
impl Fetch {
    fn start(url: String, partial: PathBuf) -> Self {
        let cancelled = std::sync::Arc::default();
        let thread = {
            let cancelled = std::sync::Arc::clone(&cancelled);
            std::thread::spawn(move || download(&url, &partial, &cancelled).inspect_err(|e| eprintln!("Downloading {url}: {e}")))
        };
        Self { cancelled, thread: Some(thread) }
    }

    pub fn finished(&mut self) -> Result<Option<bool>, String> {
        if self.thread.as_ref().is_some_and(|thread| !thread.is_finished()) {
            return Ok(None);
        }
        Ok(Some(self.thread.take().is_some_and(|thread| thread.join().is_ok_and(|result| result.is_ok()))))
    }

    /// Returns once nothing more will be written.
    pub fn cancel(self) {
        *self.cancelled.lock().unwrap() = true;
    }
}

#[cfg(not(target_os = "macos"))]
fn download(url: &str, partial: &Path, cancelled: &std::sync::Mutex<bool>) -> Result<(), String> {
    use std::io::{Read, Write};
    let text = |e: &dyn std::fmt::Display| e.to_string();
    let have = std::fs::metadata(partial).map_or(0, |m| m.len());
    let mut request = ureq::get(url);
    if have > 0 {
        request = request.header("Range", format!("bytes={have}-"));
    }
    let response = request.call().map_err(|e| text(&e))?;
    let resumed = response.status() == 206;
    let mut body = response.into_body().into_reader();
    // The answer may come after a cancel, when a retry owns the file.
    let mut file = {
        let cancelled = cancelled.lock().unwrap();
        if *cancelled {
            return Ok(());
        }
        std::fs::OpenOptions::new().create(true).write(true).append(resumed).truncate(!resumed).open(partial).map_err(|e| text(&e))?
    };
    let mut buffer = vec![0; 1 << 16];
    loop {
        let read = body.read(&mut buffer).map_err(|e| text(&e))?;
        let cancelled = cancelled.lock().unwrap();
        if *cancelled || read == 0 {
            return Ok(());
        }
        file.write_all(&buffer[..read]).map_err(|e| text(&e))?;
    }
}

pub struct Loaded {
    pub id: &'static str,
    session: Session,
    options: RunOptions,
    voices: PathBuf,
}

impl Loaded {
    pub fn open(spec: &'static Spec, dir: &Path) -> Result<Self, String> {
        supported()?;
        let model = transcribe_cpp::Model::load(spec.path(dir)).map_err(|e| e.to_string())?;
        let timestamps = model.capabilities().map_err(|e| e.to_string())?.max_timestamp_kind;
        let session = model.session().map_err(|e| e.to_string())?;
        Ok(Self { id: spec.id, session, options: RunOptions { timestamps, ..Default::default() }, voices: VOICES.path(dir) })
    }
}

impl Transcriber for Loaded {
    fn name(&self) -> String {
        self.id.into()
    }

    fn separates(&self) -> bool {
        self.voices.is_file()
    }

    fn turns(&mut self, pcm: &[i16]) -> Result<Vec<Turn>, String> {
        Ok(turns(&self.voices, pcm, &|| false)?.unwrap_or_default())
    }

    fn transcribe(&mut self, pcm: &[f32]) -> Result<Vec<Word>, String> {
        let result = self.session.run(pcm, &self.options).map_err(|e| e.to_string())?;
        let timed: Vec<_> = if !result.words.is_empty() {
            result.words.iter().map(|w| (w.t0_ms, w.t1_ms, w.text.as_str())).collect()
        } else if !result.segments.is_empty() {
            result.segments.iter().map(|s| (s.t0_ms, s.t1_ms, s.text.as_str())).collect()
        } else {
            vec![(0, 0, result.text.as_str())]
        };
        Ok(timed.into_iter().flat_map(|(t, end, text)| spread(t, end, text)).collect())
    }
}

/// The Windows and Linux builds use instructions from 2013 on; without them
/// the model would take the app down.
pub fn supported() -> Result<(), String> {
    #[cfg(all(target_arch = "x86_64", not(target_os = "macos")))]
    if !(std::arch::is_x86_feature_detected!("avx2")
        && std::arch::is_x86_feature_detected!("fma")
        && std::arch::is_x86_feature_detected!("f16c")
        && std::arch::is_x86_feature_detected!("bmi2"))
    {
        return Err("This computer's processor is too old to transcribe. Recordings are still saved.".into());
    }
    Ok(())
}

/// Who spoke when. The model is loaded for each recording: it runs once, and
/// the memory is better free. `None` if `stop` asked to give way.
pub fn turns(model: &Path, pcm: &[i16], stop: &dyn Fn() -> bool) -> Result<Option<Vec<Turn>>, String> {
    supported()?;
    let began = std::time::Instant::now();
    let model = transcribe_cpp::Model::load(model).map_err(|e| e.to_string())?;
    let mut session = model.diarize_session().map_err(|e| e.to_string())?;
    // Fed in pieces, which finds the same turns without holding the whole
    // recording's working memory at once.
    let mut stream = session.stream(&Default::default()).map_err(|e| e.to_string())?;
    for piece in pcm.chunks(60 * super::store::RATE) {
        if stop() {
            return Ok(None);
        }
        let piece: Vec<f32> = piece.iter().map(|&s| s as f32 / 32768.0).collect();
        stream.feed(&piece).map_err(|e| e.to_string())?;
    }
    let segments = stream.flush().map_err(|e| e.to_string())?.segments;
    eprintln!("Told voices apart in {:.1} s of {} s", began.elapsed().as_secs_f64(), pcm.len() / super::store::RATE);
    Ok(Some(segments.into_iter().map(|s| Turn { t: s.t0_ms, end: s.t1_ms, speaker: s.speaker_id }).collect()))
}

/// Whisper only times whole segments, so a word inside one is placed by how far
/// along the text it is.
fn spread(t: i64, end: i64, text: &str) -> Vec<Word> {
    let total: usize = text.split_whitespace().map(|w| w.chars().count()).sum();
    let mut before = 0;
    text.split_whitespace().map(|word| {
        let at = |letters: usize| t + (end - t) * letters as i64 / total as i64;
        let start = at(before);
        before += word.chars().count();
        Word { t: start, end: at(before), text: word.into(), voice: None }
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_segment_is_split_into_words_across_its_time() {
        let got = spread(1000, 2000, " ab cd. fghij ");
        assert_eq!(got.iter().map(|w| (w.t, w.end, w.text.as_str())).collect::<Vec<_>>(), [(1000, 1200, "ab"), (1200, 1500, "cd."), (1500, 2000, "fghij")]);
        assert!(spread(0, 0, "  ").is_empty());
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn an_answer_after_a_cancel_leaves_the_partial_file_alone() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/model", server.local_addr().unwrap());
        let partial = std::env::temp_dir().join(format!("memnoter-model-{}", uuid::Uuid::new_v4()));
        std::fs::write(&partial, "kept").unwrap();
        let answer = std::thread::spawn(move || {
            let mut stream = server.accept().unwrap().0;
            let _ = stream.read(&mut [0; 1024]);
            // A 200 to a range request would start the file again.
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nnew").unwrap();
        });
        download(&url, &partial, &std::sync::Mutex::new(true)).unwrap();
        answer.join().unwrap();
        assert_eq!(std::fs::read_to_string(&partial).unwrap(), "kept");
        std::fs::remove_file(partial).unwrap();
    }
}
