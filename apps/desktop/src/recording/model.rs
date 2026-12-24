//! The speech models, downloaded on request into app data. They are never
//! synced or backed up.
use super::store::{Transcriber, Word};
use super::voices::Turn;
use sha2::Digest;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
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

    /// curl ships with macOS and resumes a partial file on retry.
    pub fn fetch(&self, dir: &Path) -> Result<Child, String> {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        Command::new("/usr/bin/curl")
            .args(["--fail", "--location", "--silent", "--show-error", "--continue-at", "-", "--output"])
            .arg(self.partial(dir))
            .arg(format!("https://huggingface.co/handy-computer/{}/resolve/{}/{}", self.repo, self.revision, self.file))
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())
    }

    /// Moves a finished download into place if it is the pinned file.
    pub fn verify(&self, dir: &Path) -> Result<(), String> {
        let mut file = std::fs::File::open(self.partial(dir)).map_err(|e| e.to_string())?;
        let mut hash = sha2::Sha256::new();
        std::io::copy(&mut file, &mut hash).map_err(|e| e.to_string())?;
        if format!("{:x}", hash.finalize()) != self.sha256 {
            std::fs::remove_file(self.partial(dir)).map_err(|e| e.to_string())?;
            return Err("The download was damaged. Try again.".into());
        }
        std::fs::rename(self.partial(dir), self.path(dir)).map_err(|e| e.to_string())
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

/// Who spoke when. The model is loaded for each recording: it runs once, and
/// the memory is better free. `None` if `stop` asked to give way.
pub fn turns(model: &Path, pcm: &[i16], stop: &dyn Fn() -> bool) -> Result<Option<Vec<Turn>>, String> {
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
}
