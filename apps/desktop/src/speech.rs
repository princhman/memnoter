use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::Mutex;

// Keep the model warm across passages. Only one generation runs at a time.
static WORKER: Mutex<Option<Worker>> = Mutex::new(None);

struct Worker {
    child: Child,
    output: BufReader<ChildStdout>,
}

impl Worker {
    fn start() -> std::io::Result<Self> {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target/pocket");
        let mut child = Command::new(dir.join("bin/python"))
            .env("HF_HOME", dir.join("hf"))
            .env("HF_HUB_OFFLINE", "1")
            .current_dir(dir)
            .args(["-I", "-c", include_str!("pocket.py")])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        let output = BufReader::new(child.stdout.take().unwrap());
        Ok(Self { child, output })
    }

    fn generate(&mut self, text: String, voice: String) -> std::io::Result<String> {
        let request = serde_json::json!({ "text": text, "voice": voice });
        writeln!(self.child.stdin.as_mut().unwrap(), "{request}")?;
        let mut wav = String::new();
        self.output.read_line(&mut wav)?;
        if wav.is_empty() {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        wav.pop();
        Ok(wav)
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[tauri::command]
pub async fn read_aloud(text: String, voice: String) -> Result<String, String> {
    if text.len() > 2000 || !matches!(voice.as_str(), "alba" | "charles") {
        return Err("Invalid speech request".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut slot = WORKER.lock().map_err(|_| "Speech unavailable")?;
        if slot.is_none() {
            *slot = Some(Worker::start().map_err(|_| "Run scripts/setup-pocket.sh first")?);
        }
        slot.as_mut().unwrap().generate(text, voice).map_err(|_| {
            *slot = None;
            "Pocket TTS could not generate speech".to_string()
        })
    })
    .await
    .map_err(|_| "Speech task failed")?
}
