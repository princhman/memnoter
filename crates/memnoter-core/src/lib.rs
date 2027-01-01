use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Result};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use uuid::Uuid;
pub mod anki;
mod asset_refs;
pub use asset_refs::{DocumentUse, UseReason};
pub mod backups;
mod card_browser;
mod card_moves;
mod card_state;
mod cards;
mod file_folders;
pub use file_folders::file_in_folder;
pub mod markdown_backup;
mod todos;
pub mod sidebar;
mod study;
pub mod sync;
pub mod worksheets;
use cards::migrate_flashcards;
mod activity;
mod statistics;
mod db;
pub use db::Db;
pub(crate) use db::*;
pub type CommandResult<T> = std::result::Result<T, String>;
/// Stable errors at host boundaries; legacy storage functions retain their messages.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CoreError {
    StaleGeneration,
    Unavailable,
    Conflict,
    NotFound,
    Storage(String),
}
impl CoreError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::StaleGeneration => "stale_generation",
            Self::Unavailable => "unavailable",
            Self::Conflict => "conflict",
            Self::NotFound => "not_found",
            Self::Storage(_) => "storage",
        }
    }
}
impl std::fmt::Display for CoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::StaleGeneration => "SYNC_STALE_GENERATION",
            Self::Unavailable => "Database unavailable. Restart the app to recover.",
            Self::Conflict => "The card was reviewed elsewhere; reload the review",
            Self::NotFound => "The card no longer exists",
            Self::Storage(message) => message,
        })
    }
}
impl std::error::Error for CoreError {}
impl From<String> for CoreError {
    fn from(message: String) -> Self {
        match message.as_str() {
            "SYNC_STALE_GENERATION" => Self::StaleGeneration,
            value if value.starts_with("Database unavailable.") => Self::Unavailable,
            "The card was reviewed elsewhere; reload the review" => Self::Conflict,
            "The card no longer exists" => Self::NotFound,
            _ => Self::Storage(message),
        }
    }
}
impl From<&str> for CoreError {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}
impl serde::Serialize for CoreError {
    fn serialize<S: serde::Serializer>(
        &self,
        serializer: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut value = serializer.serialize_struct("CoreError", 2)?;
        value.serialize_field("code", self.code())?;
        value.serialize_field("message", &self.to_string())?;
        value.end()
    }
}

/// One database connection and its managed data directory.
pub struct Core {
    pub db: Db,
    data_dir: PathBuf,
}
impl Core {
    pub fn open(data_dir: impl AsRef<Path>) -> CommandResult<Self> {
        let data_dir = data_dir.as_ref().to_path_buf();
        if !data_dir.is_absolute() {
            return Err("The application data directory must be absolute".into());
        }
        let db = initialize_data(&data_dir)?;
        Ok(Self { db, data_dir })
    }
    /// Create a new vault for the desktop tour. Existing directories are refused
    /// and legacy migration and backup recovery are skipped.
    pub fn create_onboarding_sandbox(data_dir: PathBuf) -> CommandResult<Self> {
        if !data_dir.is_absolute() {
            return Err("The tour data directory must be absolute".into());
        }
        std::fs::create_dir(&data_dir).map_err(db::db_err)?;
        let db = db::open_db_with_mode(&data_dir, true)?;
        Ok(Self { db, data_dir })
    }

    pub fn set_outbox_callback(&self, callback: std::sync::Arc<dyn Fn() + Send + Sync>) {
        *self
            .db
            .outbox_callback
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(callback);
    }
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }
}
mod import;
pub use import::AnkiMediaStaging;
pub(crate) use import::{import_module, ImportImage};
mod content;
#[cfg(test)]
pub(crate) use content::delete_module_data;
pub(crate) use content::{
    add_update, create_module, delete_module, get_content, modules, rename_module, save_compaction,
    set_module_numbering,
};
#[derive(Debug, serde::Serialize)]
pub struct Module {
    pub id: String,
    pub name: String,
    pub heading_numbering: bool,
}
#[derive(Debug, serde::Serialize)]
pub struct ContentUpdate {
    pub id: i64,
    pub bytes: Vec<u8>,
}
#[derive(Debug, serde::Serialize)]
pub struct GetContentResponse {
    pub state: Vec<u8>,
    pub updates: Vec<ContentUpdate>,
    pub files: Vec<FileType>,
}

#[derive(Debug, serde::Serialize)]
pub struct FileType {
    pub id: String,
    pub path: String,
    pub file_type: String,
}

pub mod recordings;
pub use recordings::*;
pub mod documents;
pub mod pdf_annotations;
pub use documents::*;
mod files;
pub(crate) use files::{cleanup_files, save_file};
pub use files::{read_file, resolve_card_image, FileContents};

mod search;
pub(crate) use search::{index_note, search_notes, unindexed_modules};

#[cfg(test)]
mod tests;

mod dispatch;
pub use dispatch::{dispatch, DATA_COMMANDS};

mod latex_archive;
