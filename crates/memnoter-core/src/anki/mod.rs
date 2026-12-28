//! Reads Anki `.apkg` packages. Nothing here touches Memnoter storage: the
//! host gets a plain description of the decks and notes (the contract the
//! converter in shared-ui consumes) and fetches media files by name later.
//!
//! Two containers exist. The legacy one holds `collection.anki2`/`.anki21`
//! (SQLite, decks and note types as JSON in the `col` row) and a JSON media
//! map. The latest one holds a zstd-compressed `collection.anki21b` (decks
//! and note types in tables), a zstd-compressed protobuf media list, and
//! zstd-compressed media files.

mod collection;
mod container;
pub mod export;
mod html;
mod occlusion;
mod schedule;
mod sessions;
pub use sessions::{OpenedPackage, Sessions};

use crate::CommandResult;
pub use container::AnkiArchive;
use serde::Serialize;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnkiDeck {
    pub id: i64,
    /// The full path, levels joined by `::`.
    pub name: String,
    /// Cards that sit directly in this deck, not in its subdecks.
    pub card_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<AnkiDeckOptions>,
}

#[derive(Debug, Clone, Copy, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnkiDeckOptions {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_per_day: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviews_per_day: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub desired_retention: Option<f64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "shape", rename_all = "lowercase")]
pub enum MaskShape {
    Rectangle {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    Ellipse {
        cx: f64,
        cy: f64,
        rx: f64,
        ry: f64,
    },
    Freehand {
        points: Vec<Point>,
    },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// Coordinates are fractions of the image, as in the editor's masks.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AnkiMask {
    pub id: String,
    /// The id of the mask whose card this one joins.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(flatten)]
    pub shape: MaskShape,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum CardKind {
    New,
    Learning,
    Review,
    Relearning,
}

/// One answer in the review log: when (epoch ms) and which button, 1 to 4.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnkiReview {
    pub time: i64,
    pub rating: i64,
    pub duration_ms: i64,
    pub kind: CardKind,
    pub previous_interval_days: f64,
}

/// An Anki card's schedule. Times are epoch milliseconds.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnkiCard {
    pub deck_id: i64,
    /// The template number: 0 for the front card, 1 for the reverse, and the
    /// cloze number minus one for clozes.
    pub ord: i64,
    /// For occlusion notes, the mask whose card this is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mask: Option<String>,
    pub kind: CardKind,
    pub suspended: bool,
    pub buried: bool,
    pub flag: u8,
    pub guid: String,
    pub tags: Vec<String>,
    pub original_ord: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_model: Option<AnkiModelIdentity>,
    /// When the card is next due; absent for new cards.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due: Option<i64>,
    pub interval_days: f64,
    /// The ease factor as a multiplier, such as 2.5.
    pub ease: f64,
    pub reps: i64,
    pub lapses: i64,
    pub reviews: Vec<AnkiReview>,
}

#[derive(Debug, Clone, Copy, Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ExportModel {
    Basic = 1,
    Reversed = 2,
    Cloze = 5,
    Occlusion = 6,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnkiModelIdentity {
    pub id: i64,
    pub kind: ExportModel,
    // Anki uses signed 64-bit IDs. Keep them as strings over the JS bridge.
    pub fields: Vec<Option<String>>,
    pub templates: Vec<Option<String>>,
}

impl AnkiModelIdentity {
    pub(crate) fn valid(&self) -> bool {
        let (fields, templates) = match self.kind {
            ExportModel::Basic | ExportModel::Cloze => (2, 1),
            ExportModel::Reversed => (2, 2),
            ExportModel::Occlusion => (5, 1),
        };
        (1..(1_i64 << 53)).contains(&self.id)
            && self.fields.len() == fields
            && self.templates.len() == templates
            && self
                .fields
                .iter()
                .chain(&self.templates)
                .flatten()
                .all(|id| id.len() <= 20 && id.parse::<i64>().is_ok())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AnkiLabel {
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub size: f64,
    pub color: String,
    /// SVG uses a baseline; Anki built-in text uses the top of its box.
    pub baseline: String,
}

/// Field values are Anki's HTML, untouched.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AnkiContent {
    #[serde(rename_all = "camelCase")]
    Basic {
        front: String,
        back: String,
        extra: String,
        reversed: bool,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        type_in: bool,
    },
    #[serde(rename_all = "camelCase")]
    Cloze { text: String, extra: String },
    /// One image with all its masks; both occlusion note types produce this.
    #[serde(rename_all = "camelCase")]
    Occlusion {
        image: String,
        masks: Vec<AnkiMask>,
        labels: Vec<AnkiLabel>,
        header: String,
        extra: String,
    },
    #[serde(rename_all = "camelCase")]
    Unsupported { notetype: String },
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnkiItem {
    pub note_id: i64,
    /// The deck of the note's first card.
    pub deck_id: i64,
    pub notetype: String,
    /// The note's cards with their schedules.
    pub cards: Vec<AnkiCard>,
    #[serde(flatten)]
    pub content: AnkiContent,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnkiPackage {
    pub decks: Vec<AnkiDeck>,
    pub items: Vec<AnkiItem>,
    /// The names of the package's media files.
    pub media: Vec<String>,
    pub warnings: Vec<String>,
    pub omitted_reviews: usize,
}

pub fn read_package(archive: &AnkiArchive) -> CommandResult<AnkiPackage> {
    let collection = archive.collection()?;
    let mut package = collection::read(collection.path(), archive)?;
    package.media = archive.media_names();
    Ok(package)
}

pub(crate) fn temp_dir() -> std::path::PathBuf {
    #[cfg(target_os = "wasi")]
    {
        // The web Worker preopens an ephemeral /tmp. WASI std::env::temp_dir
        // panics even when TMPDIR is set.
        std::path::PathBuf::from("/tmp")
    }
    #[cfg(not(target_os = "wasi"))]
    {
        std::env::temp_dir()
    }
}

#[cfg(test)]
mod tests;
