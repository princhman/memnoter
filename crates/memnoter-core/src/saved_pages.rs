//! A saved web page: one HTML document, either a file in the module's Files
//! or a reference's own copy.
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
    /// CSL-JSON read from the page, for "Make reference".
    #[serde(default)]
    pub csl: Option<serde_json::Value>,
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

fn add_page(data_dir: &Path, db: &Db, module_id: &str, title: &str, bytes: Vec<u8>) -> CommandResult<String> {
    let module = Some(module_id.to_owned());
    Ok(add_document_bytes(data_dir, db, module, file_name(title), bytes)?.id)
}

fn fits(bytes: &[u8]) -> bool {
    documents::validate_size(bytes.len() as u64).is_ok()
}

/// "Save page": a file in the module's Files. None when it is too large.
pub fn save_page(
    data_dir: &Path,
    db: &Db,
    module_id: String,
    page: Page,
) -> CommandResult<Option<String>> {
    let bytes = compose(&page)?;
    if !fits(&bytes) {
        return Ok(None);
    }
    add_page(data_dir, db, &module_id, &page.title, bytes).map(Some)
}

/// Replaces the reference's page copy with `bytes`.
fn keep_copy(
    data_dir: &Path,
    db: &Db,
    module_id: &str,
    reference_id: &str,
    title: &str,
    bytes: Vec<u8>,
) -> CommandResult<()> {
    let copy = add_page(data_dir, db, module_id, title, bytes)?;
    match references::set_page(db, reference_id, copy.clone()) {
        Ok(Some(previous)) => documents::delete_page_copy(data_dir, db, previous),
        Ok(None) => Ok(()),
        Err(error) => {
            documents::delete_page_copy(data_dir, db, copy)?;
            Err(error)
        }
    }
}

/// What the extension sends for "Reference". `page` is absent where the
/// browser can't copy one, as with a PDF.
pub struct Citing {
    pub module_id: String,
    pub group_id: Option<String>,
    pub csl: serde_json::Value,
    pub text: String,
    pub url: String,
    pub page: Option<Page>,
}

/// None when the page is too large.
pub fn reference_page(
    data_dir: &Path,
    db: &Db,
    citing: Citing,
) -> CommandResult<Option<references::Referenced>> {
    let copy = match &citing.page {
        Some(page) => Some((page.title.clone(), compose(page)?)),
        None => None,
    };
    if copy.as_ref().is_some_and(|(_, bytes)| !fits(bytes)) {
        return Ok(None);
    }
    let done = references::upsert(
        db,
        &citing.module_id,
        citing.group_id.as_deref(),
        citing.csl,
        &citing.text,
        &citing.url,
    )?;
    if let Some((title, bytes)) = copy {
        keep_copy(data_dir, db, &citing.module_id, &done.reference_id, &title, bytes)?;
    }
    Ok(Some(done))
}

#[derive(Deserialize)]
struct Trailer {
    title: String,
    url: String,
    #[serde(default)]
    csl: Option<serde_json::Value>,
}

/// "Reference" in the app's page viewer, from the metadata captured with the
/// page. `text` is the selection, "" for the whole page.
pub fn reference_saved_page(
    data_dir: &Path,
    db: &Db,
    document_id: String,
    text: String,
) -> CommandResult<references::Referenced> {
    use base64::Engine;
    let (module_id, reference_id): (Option<String>, Option<String>) = db
        .lock()?
        .query_row(
            "select module_id, (select id from reference_items
                 where saved_page_file_id = documents.id and not deleted)
             from documents where id = ?1",
            [&document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_err)?;
    let module_id = module_id.ok_or("Move this page to a module first")?;
    let content = documents::read_document_content(data_dir, db, document_id)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(content.base64)
        .map_err(db_err)?;
    let trailer: Trailer = String::from_utf8_lossy(&bytes)
        .rsplit_once(TRAILER)
        .and_then(|(_, rest)| rest.trim_end().strip_suffix("-->"))
        .ok_or("This file has no page details")
        .map_err(str::to_owned)
        .and_then(|json| serde_json::from_str(json).map_err(|error| error.to_string()))?;
    // A reference's own copy: quote it, and keep the page open as it is.
    if let Some(id) = reference_id {
        return references::quote_reference(db, &id, &text, &trailer.url);
    }
    let csl = trailer.csl.unwrap_or_else(|| {
        serde_json::json!({ "type": "webpage", "title": trailer.title, "URL": trailer.url })
    });
    let done = references::upsert(db, &module_id, None, csl, &text, &trailer.url)?;
    keep_copy(data_dir, db, &module_id, &done.reference_id, &trailer.title, bytes)?;
    Ok(done)
}
