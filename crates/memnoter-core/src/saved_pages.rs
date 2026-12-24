//! A saved web page: one HTML document, either a file in the module's Files
//! or a reference's own copy.
//! The snapshot is the document itself; the reader copy and what the viewer
//! shows above it travel in a trailing comment, so both sync together.
use crate::file_folders::FileFolderItem;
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
pub fn save_page(data_dir: &Path, db: &Db, module_id: &str, page: Page) -> CommandResult<Option<String>> {
    let bytes = compose(&page)?;
    if !fits(&bytes) {
        return Ok(None);
    }
    add_file(data_dir, db, module_id, &page.title, &page.url, bytes).map(Some)
}

fn add_file(data_dir: &Path, db: &Db, module_id: &str, title: &str, url: &str, bytes: Vec<u8>) -> CommandResult<String> {
    let id = add_page(data_dir, db, module_id, title, bytes)?;
    references::record_page(db, &id, module_id, None, url)?;
    Ok(id)
}

fn exists(db: &Db, id: &str) -> CommandResult<bool> {
    db.lock()?
        .query_row("select exists(select 1 from documents where id = ?1)", [id], |row| row.get(0))
        .map_err(db_err)
}

/// None while the file is gone or not yet downloaded.
fn bytes_of(data_dir: &Path, db: &Db, document_id: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    let content = documents::read_document_content(data_dir, db, document_id.to_owned()).ok()?;
    base64::engine::general_purpose::STANDARD.decode(content.base64).ok()
}

/// The module's saved page of `url` in Files, made from a reference's copy of
/// it when there is only that. None when the page has to be captured.
pub fn existing_page(data_dir: &Path, db: &Db, module_id: &str, url: &str) -> CommandResult<Option<String>> {
    for id in references::saved_page_ids(db, module_id, url)? {
        if exists(db, &id)? {
            return Ok(Some(id));
        }
    }
    let Some(bytes) = references::copy_at(db, module_id, url)?.and_then(|copy| bytes_of(data_dir, db, &copy)) else {
        return Ok(None);
    };
    let title = trailer(&bytes).map(|trailer| trailer.title).unwrap_or_default();
    add_file(data_dir, db, module_id, &title, url, bytes).map(Some)
}

/// "Update copy" of a saved page: the new capture takes the place of the old.
/// None when it is too large.
pub fn update_page(data_dir: &Path, db: &Db, module_id: &str, page: Page) -> CommandResult<Option<String>> {
    let old = references::saved_page_ids(db, module_id, &page.url)?;
    let folder = crate::file_folders::file_folder_items(db)?.into_iter().find_map(|item| match item {
        FileFolderItem::Placement { id, folder_id, .. } if old.contains(&id) => folder_id,
        _ => None,
    });
    let Some(id) = save_page(data_dir, db, module_id, page)? else {
        return Ok(None);
    };
    // It stays in the folder it was filed in.
    if let Some(folder_id) = folder {
        let sort_order = chrono::Utc::now().timestamp_millis();
        let item = FileFolderItem::Placement { id: id.clone(), folder_id: Some(folder_id), sort_order };
        crate::file_folders::save_file_folder_item(db, item)?;
    }
    for previous in old {
        documents::delete_page_copy(data_dir, db, previous)?;
    }
    Ok(Some(id))
}

/// Replaces the reference's page copy with `bytes`.
fn keep_copy(
    data_dir: &Path,
    db: &Db,
    module_id: &str,
    reference_id: &str,
    title: &str,
    url: &str,
    bytes: Vec<u8>,
) -> CommandResult<()> {
    let copy = add_page(data_dir, db, module_id, title, bytes)?;
    references::record_page(db, &copy, module_id, Some(reference_id), url)?;
    match references::set_page(db, reference_id, copy.clone()) {
        Ok(Some(previous)) => documents::delete_page_copy(data_dir, db, previous),
        Ok(None) => Ok(()),
        Err(error) => {
            documents::delete_page_copy(data_dir, db, copy)?;
            Err(error)
        }
    }
}

/// Keeps the captured `page` as the reference's copy. False when it is too large.
pub fn set_reference_page(data_dir: &Path, db: &Db, reference_id: &str, page: Page) -> CommandResult<bool> {
    let bytes = compose(&page)?;
    if !fits(&bytes) {
        return Ok(false);
    }
    let reference = references::find_reference(db, reference_id)?;
    keep_copy(data_dir, db, &reference.module_id, &reference.id, &page.title, &page.url, bytes)?;
    Ok(true)
}

/// Whether the reference's page copy is there to reuse.
fn has_copy(db: &Db, reference_id: &str) -> CommandResult<bool> {
    match references::find_reference(db, reference_id)?.saved_page_file_id {
        Some(copy) => exists(db, &copy),
        None => Ok(false),
    }
}

/// What the extension sends for "Reference".
pub struct Citing {
    pub module_id: String,
    pub group_id: Option<String>,
    pub csl: serde_json::Value,
    pub text: String,
    pub url: String,
}

/// References the work, and says whether it has a page copy: its own, or one
/// taken now from the module's saved page of the same address.
pub fn reference_page(data_dir: &Path, db: &Db, citing: Citing) -> CommandResult<(references::Referenced, bool)> {
    let done = references::upsert(
        db,
        &citing.module_id,
        citing.group_id.as_deref(),
        citing.csl,
        &citing.text,
        &citing.url,
    )?;
    if has_copy(db, &done.reference_id)? {
        return Ok((done, true));
    }
    let saved = references::saved_page_ids(db, &citing.module_id, &citing.url)?;
    let Some(bytes) = saved.iter().find_map(|id| bytes_of(data_dir, db, id)) else {
        return Ok((done, false));
    };
    keep_copy(data_dir, db, &citing.module_id, &done.reference_id, &done.title, &citing.url, bytes)?;
    Ok((done, true))
}

#[derive(Deserialize)]
struct Trailer {
    title: String,
    url: String,
    #[serde(default)]
    csl: Option<serde_json::Value>,
}

fn trailer(bytes: &[u8]) -> CommandResult<Trailer> {
    String::from_utf8_lossy(bytes)
        .rsplit_once(TRAILER)
        .and_then(|(_, rest)| rest.trim_end().strip_suffix("-->"))
        .ok_or("This file has no page details")
        .map_err(str::to_owned)
        .and_then(|json| serde_json::from_str(json).map_err(|error| error.to_string()))
}

/// "Highlight" on a saved page: marks `text` there, with no reference.
pub fn highlight_saved_page(data_dir: &Path, db: &Db, document_id: String, text: String) -> CommandResult<()> {
    let module_id: Option<String> = db
        .lock()?
        .query_row("select module_id from documents where id = ?1", [&document_id], |row| row.get(0))
        .map_err(db_err)?;
    let module_id = module_id.ok_or("Move this page to a module first")?;
    let bytes = bytes_of(data_dir, db, &document_id).ok_or("This page isn't downloaded yet")?;
    references::highlight(db, &module_id, &text, &trailer(&bytes)?.url)?;
    Ok(())
}

/// "Reference" in the app's page viewer, from the metadata captured with the
/// page. `text` is the selection, "" for the whole page.
pub fn reference_saved_page(
    data_dir: &Path,
    db: &Db,
    document_id: String,
    text: String,
) -> CommandResult<references::Referenced> {
    let (module_id, reference_id): (Option<String>, Option<String>) = db
        .lock()?
        .query_row(
            "select module_id, coalesce((select reference_id from reference_quotes
                 where id = documents.id and kind = 'copy'), (select id from reference_items
                 where saved_page_file_id = documents.id and not deleted))
             from documents where id = ?1",
            [&document_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_err)?;
    let module_id = module_id.ok_or("Move this page to a module first")?;
    let bytes = bytes_of(data_dir, db, &document_id).ok_or("This page isn't downloaded yet")?;
    let trailer = trailer(&bytes)?;
    // A reference's own copy: quote it, and keep the page open as it is.
    if let Some(id) = reference_id {
        let id = references::find_reference(db, &id)?.id;
        return references::quote_reference(db, &id, &text, &trailer.url);
    }
    let csl = trailer.csl.unwrap_or_else(|| {
        serde_json::json!({ "type": "webpage", "title": trailer.title, "URL": trailer.url })
    });
    let done = references::upsert(db, &module_id, None, csl, &text, &trailer.url)?;
    if !has_copy(db, &done.reference_id)? {
        keep_copy(data_dir, db, &module_id, &done.reference_id, &trailer.title, &trailer.url, bytes)?;
    }
    Ok(done)
}
