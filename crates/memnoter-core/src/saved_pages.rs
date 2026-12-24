//! A web page saved with a reference: one HTML document in the module's Files.
//! The snapshot is the document itself; the reader copy and what the viewer
//! shows above it travel in a trailing comment, so both sync together.
use crate::{add_document_bytes, db_err, documents, references, CommandResult, Db};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// Starts the trailing comment the shared-ui viewer reads back.
pub(crate) const TRAILER: &str = "<!--memnoter-page:";
pub(crate) const TRAILER_END: &str = "-->\n";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    #[serde(skip_serializing)]
    pub snapshot_html: String,
    pub reader_html: String,
    pub byline: String,
    pub title: String,
    pub url: String,
}

#[derive(Debug, PartialEq)]
pub enum SavedPage {
    /// The new document's id.
    Saved(String),
    NoReference,
    TooLarge,
}

fn compose(page: &Page) -> CommandResult<Vec<u8>> {
    // `>` only occurs inside JSON strings, so escaping it keeps the JSON valid
    // and nothing in the page can end the comment early.
    let extra = serde_json::to_string(page)
        .map_err(db_err)?
        .replace('>', "\\u003e");
    Ok(format!("{}\n{TRAILER}{extra}{TRAILER_END}", page.snapshot_html).into_bytes())
}

fn file_name(title: &str) -> String {
    let stem: String = title
        .chars()
        .map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { ' ' } else { c })
        .collect();
    let stem: String = stem.split_whitespace().collect::<Vec<_>>().join(" ");
    let stem: String = stem.chars().take(120).collect();
    format!("{}.html", if stem.is_empty() { "Saved page" } else { stem.trim() })
}

/// Stores `page` as a document of the reference's module and links the two.
pub fn save_page(
    data_dir: &Path,
    db: &Db,
    reference_id: &str,
    page: Page,
) -> CommandResult<SavedPage> {
    let Some(module_id) = references::reference_module(db, reference_id)? else {
        return Ok(SavedPage::NoReference);
    };
    let bytes = compose(&page)?;
    if documents::validate_size(bytes.len() as u64).is_err() {
        return Ok(SavedPage::TooLarge);
    }
    let document = add_document_bytes(data_dir, db, Some(module_id), file_name(&page.title), bytes)?;
    if let Err(error) = references::set_saved_page(db, reference_id, Some(document.id.clone())) {
        documents::delete_document(data_dir, db, document.id)?;
        return Err(error);
    }
    Ok(SavedPage::Saved(document.id))
}
