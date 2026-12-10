//! Runs the official Tectonic executable across a file/CLI boundary; never links it.
mod bundle;
mod diagnostics;
mod engine;
mod runner;
mod synctex;
use anyhow::{bail, Result};
pub use bundle::{BundleStore, Progress, BUNDLE_URL};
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
pub struct Cancellation(Arc<AtomicBool>);
impl Cancellation {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Acquire)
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
