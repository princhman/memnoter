//! The speech models, downloaded on request into app data. They are never
//! synced or backed up.
use super::store::Transcriber;
use memnoter_core::TranscriptLine;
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
}

impl Loaded {
    pub fn open(spec: &'static Spec, dir: &Path) -> Result<Self, String> {
        let model = transcribe_cpp::Model::load(spec.path(dir)).map_err(|e| e.to_string())?;
        let timestamps = model.capabilities().map_err(|e| e.to_string())?.max_timestamp_kind;
        let session = model.session().map_err(|e| e.to_string())?;
        Ok(Self { id: spec.id, session, options: RunOptions { timestamps, ..Default::default() } })
    }
}

impl Transcriber for Loaded {
    fn name(&self) -> String {
        self.id.into()
    }

    fn transcribe(&mut self, pcm: &[f32]) -> Result<Vec<TranscriptLine>, String> {
        let result = self.session.run(pcm, &self.options).map_err(|e| e.to_string())?;
        let words: Vec<_> = result.words.iter().map(|w| (w.t0_ms as i64, w.t1_ms as i64, w.text.as_str())).collect();
        if !words.is_empty() {
            return Ok(lines(&words));
        }
        let segments: Vec<_> = result.segments.iter().map(|s| (s.t0_ms as i64, s.t1_ms as i64, s.text.as_str())).collect();
        if !segments.is_empty() {
            return Ok(lines(&segments));
        }
        let text = result.text.trim();
        Ok(if text.is_empty() { Vec::new() } else { vec![TranscriptLine { t: 0, text: text.into() }] })
    }
}

/// One line per sentence, also breaking at pauses and very long sentences.
fn lines(parts: &[(i64, i64, &str)]) -> Vec<TranscriptLine> {
    let mut lines: Vec<TranscriptLine> = Vec::new();
    let mut end = 0;
    let mut open = false;
    for &(start, stop, text) in parts {
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        match lines.last_mut() {
            Some(line) if open && start - end < 1500 && line.text.len() < 160 => {
                line.text.push(' ');
                line.text.push_str(text);
            }
            _ => lines.push(TranscriptLine { t: start, text: text.into() }),
        }
        end = stop;
        open = !text.ends_with(['.', '?', '!']);
    }
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_break_at_sentences_and_pauses() {
        let got = lines(&[(0, 200, "One"), (200, 400, "idea."), (400, 600, "Then"), (3000, 3200, "another")]);
        assert_eq!(got.iter().map(|l| (l.t, l.text.as_str())).collect::<Vec<_>>(), [(0, "One idea."), (400, "Then"), (3000, "another")]);
    }
}
