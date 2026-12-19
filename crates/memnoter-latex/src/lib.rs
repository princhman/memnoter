//! Runs native TeX Live programs across a sandboxed CLI boundary; never links them.
mod bundle;
mod diagnostics;
mod download;
mod engine;
mod preamble;
mod runner;
mod synctex;
use anyhow::{bail, Result};
pub use bundle::{wasm_archive, BundleStore, Progress, BUNDLE_URL};
pub use diagnostics::{parse_diagnostics, Diagnostic, Severity};
pub use engine::install_engine;
pub use runner::{CompileOutput, Compiler, Project, Status};
use sha2::{Digest, Sha256};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
pub use synctex::{SourceLocation, SyncPoint, SyncTex};

#[derive(Clone, Default)]
pub struct Cancellation {
    cancelled: Arc<AtomicBool>,
    parent: Option<Arc<Cancellation>>,
    deadline: Option<std::time::Instant>,
}
impl Cancellation {
    pub(crate) fn child(&self) -> Self {
        Self {
            cancelled: Arc::new(AtomicBool::new(false)),
            parent: Some(Arc::new(self.clone())),
            deadline: self.deadline,
        }
    }
    pub fn with_timeout(mut self, duration: std::time::Duration) -> Self {
        self.deadline = Some(std::time::Instant::now() + duration);
        self
    }

    pub(crate) fn timeout(&self, fallback: std::time::Duration) -> std::time::Duration {
        self.deadline
            .map(|d| {
                d.saturating_duration_since(std::time::Instant::now())
                    .min(fallback)
                    .max(std::time::Duration::from_millis(1))
            })
            .unwrap_or(fallback)
    }
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
            || self
                .parent
                .as_ref()
                .is_some_and(|parent| parent.is_cancelled())
            || self
                .deadline
                .is_some_and(|deadline| std::time::Instant::now() >= deadline)
    }
    pub fn check(&self) -> Result<()> {
        if self.is_cancelled() {
            bail!("Compilation cancelled")
        }
        Ok(())
    }
}
pub fn content_hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn validate_name(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 240
        || name.contains(['\\', ':', '\0'])
        || name.starts_with('/')
    {
        bail!("Invalid project file name: {name:?}");
    }
    for part in name.split('/') {
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(['.', ' '])
            || part.chars().any(char::is_control)
        {
            bail!("Invalid project file name: {name:?}");
        }
        let stem = part.split('.').next().unwrap().to_ascii_uppercase();
        if [
            "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
            "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
        ]
        .contains(&stem.as_str())
        {
            bail!("Reserved project file name");
        }
    }
    Ok(())
}
