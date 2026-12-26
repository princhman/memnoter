//! A module's references: CSL-JSON items, optionally sorted into groups.
//! Like file folders, each row syncs whole through the vault and deletion
//! leaves a tombstone.
use crate::{db_err, sync, CommandResult, Db};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Reference {
    pub id: String,
    pub module_id: String,
    pub group_id: Option<String>,
    /// BibTeX-style key, unique within the module.
    pub citation_key: String,
    /// A CSL-JSON item. Its `id` is the reference id.
    pub csl: Value,
    pub saved_page_file_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
    /// Later references to the same work, made on another device while apart.
    /// They are shown as this one, and citations of them resolve to it.
    #[serde(default, skip_deserializing, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReferenceGroup {
    pub id: String,
    pub module_id: String,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

/// A row about a web page. `kind` says which:
/// - `quote`: text selected on the page, kept on its reference;
/// - `highlight`: text marked on a page, without a reference;
/// - `page`: the file `id` is the module's saved page of `url`;
/// - `copy`: the file `id` is a page copy of the reference, so it never shows
///   in Files, even if the reference came to point at another copy.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Quote {
    pub id: String,
    pub module_id: String,
    /// Empty for `highlight` and `page`.
    pub reference_id: String,
    #[serde(default = "quote_kind")]
    pub kind: String,
    /// One line per paragraph of the selection.
    pub text: String,
    /// The page's address with a text fragment pointing at the quote.
    pub url: String,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub deleted: bool,
}

fn quote_kind() -> String {
    "quote".into()
}

/// A module's live references, groups, quotes and highlights, in the order they
/// were added.
#[derive(Debug, Serialize)]
pub struct ReferenceLibrary {
    pub groups: Vec<ReferenceGroup>,
    pub references: Vec<Reference>,
    pub quotes: Vec<Quote>,
    pub highlights: Vec<Quote>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewReference {
    pub csl: Value,
    /// Generated from the author and year when absent; suffixed when taken.
    pub citation_key: Option<String>,
    pub saved_page_file_id: Option<String>,
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "create table if not exists reference_items (
            id TEXT PRIMARY KEY,
            module_id TEXT NOT NULL,
            group_id TEXT,
            citation_key TEXT NOT NULL,
            csl TEXT NOT NULL,
            saved_page_file_id TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0
        );
        create index if not exists reference_items_module on reference_items(module_id);
        create table if not exists reference_groups (
            id TEXT PRIMARY KEY,
            module_id TEXT NOT NULL,
            name TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0
        );
        create table if not exists reference_quotes (
            id TEXT PRIMARY KEY,
            module_id TEXT NOT NULL,
            reference_id TEXT NOT NULL,
            text TEXT NOT NULL,
            url TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            deleted INTEGER NOT NULL DEFAULT 0,
            kind TEXT NOT NULL DEFAULT 'quote'
        );",
    )
    .map_err(db_err)?;
    let has_kind: bool = conn
        .query_row(
            "select exists(select 1 from pragma_table_info('reference_quotes') where name = 'kind')",
            [],
            |row| row.get(0),
        )
        .map_err(db_err)?;
    if !has_kind {
        conn.execute("alter table reference_quotes add column kind TEXT NOT NULL DEFAULT 'quote'", [])
            .map_err(db_err)?;
    }
    Ok(())
}

const REFERENCE_COLUMNS: &str =
    "id, module_id, group_id, citation_key, csl, saved_page_file_id, created_at, updated_at, deleted";

fn reference_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Reference> {
    let csl: String = row.get(4)?;
    Ok(Reference {
        id: row.get(0)?,
        module_id: row.get(1)?,
        group_id: row.get(2)?,
        citation_key: row.get(3)?,
        csl: serde_json::from_str(&csl).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, error.into())
        })?,
        saved_page_file_id: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
        deleted: row.get(8)?,
        aliases: Vec::new(),
    })
}

/// Stored rows, tombstones included; every module when `module_id` is None.
pub(crate) fn read_references(
    conn: &Connection,
    module_id: Option<&str>,
) -> CommandResult<Vec<Reference>> {
    let mut stmt = conn
        .prepare(&format!(
            "select {REFERENCE_COLUMNS} from reference_items
             where ?1 is null or module_id = ?1 order by created_at, id"
        ))
        .map_err(db_err)?;
    let rows = stmt.query_map([module_id], reference_row).map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

pub(crate) fn read_groups(
    conn: &Connection,
    module_id: Option<&str>,
) -> CommandResult<Vec<ReferenceGroup>> {
    let mut stmt = conn
        .prepare(
            "select id, module_id, name, created_at, updated_at, deleted from reference_groups
             where ?1 is null or module_id = ?1 order by created_at, id",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([module_id], |row| {
            Ok(ReferenceGroup {
                id: row.get(0)?,
                module_id: row.get(1)?,
                name: row.get(2)?,
                created_at: row.get(3)?,
                updated_at: row.get(4)?,
                deleted: row.get(5)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

/// Upserts a row as given; true when it changed.
pub(crate) fn store_reference(conn: &Connection, item: &Reference) -> CommandResult<bool> {
    conn.execute(
        "insert into reference_items
         (id, module_id, group_id, citation_key, csl, saved_page_file_id, created_at, updated_at, deleted)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         on conflict(id) do update set module_id = ?2, group_id = ?3, citation_key = ?4, csl = ?5,
             saved_page_file_id = ?6, created_at = ?7, updated_at = ?8, deleted = ?9
         where module_id is not ?2 or group_id is not ?3 or citation_key is not ?4 or csl is not ?5
             or saved_page_file_id is not ?6 or created_at is not ?7 or updated_at is not ?8
             or deleted is not ?9",
        params![
            item.id,
            item.module_id,
            item.group_id,
            item.citation_key,
            serde_json::to_string(&item.csl).map_err(db_err)?,
            item.saved_page_file_id,
            item.created_at,
            item.updated_at,
            item.deleted,
        ],
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

pub(crate) fn store_group(conn: &Connection, group: &ReferenceGroup) -> CommandResult<bool> {
    conn.execute(
        "insert into reference_groups (id, module_id, name, created_at, updated_at, deleted)
         values (?1, ?2, ?3, ?4, ?5, ?6)
         on conflict(id) do update set module_id = ?2, name = ?3, created_at = ?4,
             updated_at = ?5, deleted = ?6
         where module_id is not ?2 or name is not ?3 or created_at is not ?4
             or updated_at is not ?5 or deleted is not ?6",
        params![
            group.id,
            group.module_id,
            group.name,
            group.created_at,
            group.updated_at,
            group.deleted,
        ],
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

pub(crate) fn read_quotes(
    conn: &Connection,
    module_id: Option<&str>,
) -> CommandResult<Vec<Quote>> {
    let mut stmt = conn
        .prepare(
            "select id, module_id, reference_id, text, url, created_at, updated_at, deleted, kind
             from reference_quotes where ?1 is null or module_id = ?1 order by created_at, id",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([module_id], |row| {
            Ok(Quote {
                id: row.get(0)?,
                module_id: row.get(1)?,
                reference_id: row.get(2)?,
                text: row.get(3)?,
                url: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
                deleted: row.get(7)?,
                kind: row.get(8)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

pub(crate) fn store_quote(conn: &Connection, quote: &Quote) -> CommandResult<bool> {
    conn.execute(
        "insert into reference_quotes
         (id, module_id, reference_id, text, url, created_at, updated_at, deleted, kind)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         on conflict(id) do update set module_id = ?2, reference_id = ?3, text = ?4, url = ?5,
             created_at = ?6, updated_at = ?7, deleted = ?8, kind = ?9
         where module_id is not ?2 or reference_id is not ?3 or text is not ?4 or url is not ?5
             or created_at is not ?6 or updated_at is not ?7 or deleted is not ?8 or kind is not ?9",
        params![
            quote.id,
            quote.module_id,
            quote.reference_id,
            quote.text,
            quote.url,
            quote.created_at,
            quote.updated_at,
            quote.deleted,
            quote.kind,
        ],
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

pub(crate) fn delete_module_rows(conn: &Connection, module_id: &str) -> CommandResult<()> {
    for table in ["reference_items", "reference_groups", "reference_quotes"] {
        conn.execute(
            &format!("delete from {table} where module_id = ?1"),
            [module_id],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

fn library(conn: &Connection, module_id: &str) -> CommandResult<ReferenceLibrary> {
    let mut groups = read_groups(conn, Some(module_id))?;
    groups.retain(|group| !group.deleted);
    let group_ids: HashSet<&str> = groups.iter().map(|group| group.id.as_str()).collect();
    let mut references = read_references(conn, Some(module_id))?;
    references.retain(|reference| !reference.deleted);
    // Two devices can reference the same work while apart. The older reference
    // stands for both, the same way on every device and without rewriting rows.
    let mut canonical: HashMap<(String, String), usize> = HashMap::new();
    let mut merged: HashMap<String, String> = HashMap::new();
    let mut shown: Vec<Reference> = Vec::new();
    for mut reference in references {
        // A deleted group releases its references without rewriting them.
        if reference
            .group_id
            .as_deref()
            .is_some_and(|id| !group_ids.contains(id))
        {
            reference.group_id = None;
        }
        match work(&reference.csl).map(|work| *canonical.entry(work).or_insert(shown.len())) {
            Some(index) if index < shown.len() => {
                let first = &mut shown[index];
                merged.insert(reference.id.clone(), first.id.clone());
                first.aliases.push(reference.id);
                first.saved_page_file_id = first.saved_page_file_id.take().or(reference.saved_page_file_id);
                first.group_id = first.group_id.take().or(reference.group_id);
            }
            _ => shown.push(reference),
        }
    }
    // Two devices can pick the same key while offline. The older reference
    // keeps it, and every device suffixes the others the same way.
    let mut taken = HashSet::new();
    for reference in &mut shown {
        reference.citation_key = unused_key(&reference.citation_key, &taken);
        taken.insert(reference.citation_key.to_lowercase());
    }
    let ids: HashSet<&str> = shown.iter().map(|reference| reference.id.as_str()).collect();
    let (mut quotes, mut highlights, mut seen) = (Vec::new(), Vec::new(), HashSet::new());
    for mut quote in read_quotes(conn, Some(module_id))? {
        if quote.deleted {
            continue;
        }
        if let Some(id) = merged.get(&quote.reference_id) {
            quote.reference_id = id.clone();
        }
        let (list, work) = match quote.kind.as_str() {
            "quote" if ids.contains(quote.reference_id.as_str()) => (&mut quotes, quote.reference_id.clone()),
            "highlight" => (&mut highlights, page_address(&quote.url)),
            _ => continue,
        };
        if seen.insert((quote.kind.clone(), work, quote.text.clone())) {
            list.push(quote);
        }
    }
    Ok(ReferenceLibrary {
        groups,
        references: shown,
        quotes,
        highlights,
    })
}

/// What makes two references the same work: the DOI or address, and the title.
fn work(csl: &Value) -> Option<(String, String)> {
    let place = doi(csl).or_else(|| address(csl))?;
    let title = csl.get("title").and_then(Value::as_str).unwrap_or_default();
    Some((place, title.trim().to_lowercase()))
}

/// An address without its fragment or trailing slash.
fn page_address(url: &str) -> String {
    url.split('#').next().unwrap_or_default().trim_end_matches('/').to_owned()
}

pub fn references(db: &Db, module_id: String) -> CommandResult<ReferenceLibrary> {
    library(&*db.lock()?, &module_id)
}

fn write<T>(
    db: &Db,
    change: impl FnOnce(&Transaction<'_>) -> CommandResult<T>,
) -> CommandResult<T> {
    let mut conn = db.lock()?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let outbox_tail = sync::vault_outbox_tail(&tx)?;
    let result = change(&tx)?;
    sync::join_vault_outbox(&tx, outbox_tail)?;
    tx.commit().map_err(db_err)?;
    Ok(result)
}

fn save_reference(conn: &Connection, reference: &Reference) -> CommandResult<()> {
    store_reference(conn, reference)?;
    sync::record_reference(conn, reference)
}

fn save_group(conn: &Connection, group: &ReferenceGroup) -> CommandResult<()> {
    store_group(conn, group)?;
    sync::record_reference_group(conn, group)
}

fn require_module(conn: &Connection, module_id: &str) -> CommandResult<()> {
    let exists: bool = conn
        .query_row(
            "select exists(select 1 from modules where id = ?1)",
            [module_id],
            |row| row.get(0),
        )
        .map_err(db_err)?;
    if exists {
        Ok(())
    } else {
        Err("This module no longer exists".into())
    }
}

fn require_group(conn: &Connection, module_id: &str, group_id: Option<&str>) -> CommandResult<()> {
    let Some(group_id) = group_id else {
        return Ok(());
    };
    if live_group(conn, group_id)?.module_id == module_id {
        Ok(())
    } else {
        Err("That group belongs to another module".into())
    }
}

fn live_group(conn: &Connection, id: &str) -> CommandResult<ReferenceGroup> {
    read_groups(conn, None)?
        .into_iter()
        .find(|group| group.id == id && !group.deleted)
        .ok_or_else(|| "This group no longer exists".into())
}

fn live_reference(conn: &Connection, id: &str) -> CommandResult<Reference> {
    conn.query_row(
        &format!("select {REFERENCE_COLUMNS} from reference_items where id = ?1 and not deleted"),
        [id],
        reference_row,
    )
    .optional()
    .map_err(db_err)?
    .ok_or_else(|| "This reference no longer exists".into())
}

fn checked_csl(mut csl: Value, id: &str) -> CommandResult<Value> {
    let Some(item) = csl.as_object_mut() else {
        return Err("A reference must be a CSL-JSON object".into());
    };
    item.insert("id".into(), id.into());
    Ok(csl)
}

fn save_quote(conn: &Connection, quote: &Quote) -> CommandResult<()> {
    store_quote(conn, quote)?;
    sync::record_reference_quote(conn, quote)
}

pub fn create_references(
    db: &Db,
    module_id: String,
    group_id: Option<String>,
    entries: Vec<NewReference>,
) -> CommandResult<Vec<Reference>> {
    write(db, |tx| insert_references(tx, &module_id, group_id.as_deref(), entries))
}

fn insert_references(
    tx: &Connection,
    module_id: &str,
    group_id: Option<&str>,
    entries: Vec<NewReference>,
) -> CommandResult<Vec<Reference>> {
    require_module(tx, module_id)?;
    require_group(tx, module_id, group_id)?;
    let mut taken = taken_keys(tx, module_id, None)?;
    let now = chrono::Utc::now().timestamp_millis();
    entries
        .into_iter()
        .enumerate()
        .map(|(index, entry)| {
            let id = uuid::Uuid::new_v4().to_string();
            let base = entry
                .citation_key
                .as_deref()
                .map(clean_key)
                .filter(|key| !key.is_empty())
                .unwrap_or_else(|| generated_key(&entry.csl));
            let citation_key = unused_key(&base, &taken);
            taken.insert(citation_key.to_lowercase());
            let reference = Reference {
                csl: checked_csl(entry.csl, &id)?,
                id,
                module_id: module_id.to_owned(),
                group_id: group_id.map(str::to_owned),
                citation_key,
                saved_page_file_id: entry.saved_page_file_id,
                // Keeps a pasted list in its own order.
                created_at: now + index as i64,
                updated_at: now,
                deleted: false,
                aliases: Vec::new(),
            };
            save_reference(tx, &reference)?;
            Ok(reference)
        })
        .collect()
}

fn doi(csl: &Value) -> Option<String> {
    let doi = csl.get("DOI")?.as_str()?.trim().to_lowercase();
    let doi = match doi.find("10.") {
        Some(start) => &doi[start..],
        None => &doi,
    };
    Some(doi.to_owned()).filter(|doi| !doi.is_empty())
}

fn address(csl: &Value) -> Option<String> {
    Some(page_address(csl.get("URL")?.as_str()?.trim())).filter(|url| !url.is_empty())
}

/// The module's reference for the same work: the same DOI, else the same
/// address when the two don't name different DOIs.
fn matching_reference(
    conn: &Connection,
    module_id: &str,
    csl: &Value,
) -> CommandResult<Option<Reference>> {
    let references = library(conn, module_id)?.references;
    let (wanted_doi, wanted_url) = (doi(csl), address(csl));
    let by_doi = references
        .iter()
        .find(|reference| wanted_doi.is_some() && doi(&reference.csl) == wanted_doi);
    let by_url = || {
        references.iter().find(|reference| {
            wanted_url.is_some()
                && address(&reference.csl) == wanted_url
                && (wanted_doi.is_none() || doi(&reference.csl).is_none())
        })
    };
    Ok(by_doi.or_else(by_url).cloned())
}

/// A link that opens the page scrolled to `text`, highlighted.
fn text_fragment(url: &str, text: &str) -> String {
    let encode = |words: &[&str]| -> String {
        words
            .join(" ")
            .bytes()
            .map(|byte| {
                if byte.is_ascii_alphanumeric() || b"_.!~*'()".contains(&byte) {
                    char::from(byte).to_string()
                } else {
                    format!("%{byte:02X}")
                }
            })
            .collect()
    };
    let lines: Vec<Vec<&str>> = text.lines().map(|line| line.split(' ').collect()).collect();
    let (Some(first), Some(last)) = (lines.first(), lines.last()) else {
        return url.to_owned();
    };
    // A long or multi-paragraph quote is named by its first and last words.
    let range = if lines.len() == 1 && first.len() <= 10 {
        encode(first)
    } else {
        format!(
            "{},{}",
            encode(&first[..first.len().min(4)]),
            encode(&last[last.len().saturating_sub(4)..])
        )
    };
    format!("{}#:~:text={range}", url.split('#').next().unwrap_or(url))
}

/// What "Reference" did with a page.
#[derive(Debug, Serialize)]
pub struct Referenced {
    pub reference_id: String,
    pub citation_key: String,
    pub title: String,
    pub quote_id: Option<String>,
    /// Whether this call added the reference, and the quote: what Undo removes.
    pub created: bool,
    pub quoted: bool,
}

fn referenced(reference: Reference, quote: Option<(String, bool)>, created: bool) -> Referenced {
    let title = reference.csl.get("title").and_then(Value::as_str).unwrap_or("Untitled").to_owned();
    let quoted = quote.as_ref().is_some_and(|(_, new)| *new);
    Referenced {
        reference_id: reference.id,
        citation_key: reference.citation_key,
        title,
        quote_id: quote.map(|(id, _)| id),
        created,
        quoted,
    }
}

/// One line per paragraph, without stray whitespace.
fn quote_text(text: &str) -> String {
    text.lines()
        .map(|line| line.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// A row of `kind` with this text, added unless there is one: its id, and
/// whether it is new.
fn keep_text(
    conn: &Connection,
    module_id: &str,
    reference_id: &str,
    kind: &str,
    text: &str,
    url: &str,
) -> CommandResult<Option<(String, bool)>> {
    let text = quote_text(text);
    if text.is_empty() {
        return Ok(None);
    }
    let same = read_quotes(conn, Some(module_id))?.into_iter().find(|quote| {
        !quote.deleted
            && quote.kind == kind
            && quote.reference_id == reference_id
            && quote.text == text
            && (kind == "quote" || page_address(&quote.url) == page_address(url))
    });
    if let Some(quote) = same {
        return Ok(Some((quote.id, false)));
    }
    let id = uuid::Uuid::new_v4().to_string();
    add_row(conn, &id, module_id, reference_id, kind, &text, &text_fragment(url, &text))?;
    Ok(Some((id, true)))
}

fn add_row(
    conn: &Connection,
    id: &str,
    module_id: &str,
    reference_id: &str,
    kind: &str,
    text: &str,
    url: &str,
) -> CommandResult<()> {
    let now = chrono::Utc::now().timestamp_millis();
    save_quote(
        conn,
        &Quote {
            id: id.to_owned(),
            module_id: module_id.to_owned(),
            reference_id: reference_id.to_owned(),
            kind: kind.to_owned(),
            text: text.to_owned(),
            url: url.to_owned(),
            created_at: now,
            updated_at: now,
            deleted: false,
        },
    )
}

/// Records that the file `id` is the saved page of `url`, or with a reference,
/// a copy of it.
pub(crate) fn record_page(db: &Db, id: &str, module_id: &str, reference_id: Option<&str>, url: &str) -> CommandResult<()> {
    write(db, |tx| {
        let kind = if reference_id.is_some() { "copy" } else { "page" };
        add_row(tx, id, module_id, reference_id.unwrap_or_default(), kind, "", url)
    })
}

/// The module's saved pages of `url` in Files, newest first; some may be gone.
pub(crate) fn saved_page_ids(db: &Db, module_id: &str, url: &str) -> CommandResult<Vec<String>> {
    let address = page_address(url);
    let mut rows = read_quotes(&*db.lock()?, Some(module_id))?;
    rows.retain(|row| !row.deleted && row.kind == "page" && page_address(&row.url) == address);
    Ok(rows.into_iter().rev().map(|row| row.id).collect())
}

/// Marks `text` on the module's page at `url`: the highlight and whether it is new.
pub fn highlight(db: &Db, module_id: &str, text: &str, url: &str) -> CommandResult<(String, bool)> {
    write(db, |tx| {
        require_module(tx, module_id)?;
        keep_text(tx, module_id, "", "highlight", text, url)?.ok_or_else(|| "Select some text first".into())
    })
}

/// The reference shown for `id`: itself, or the older one it was merged into.
pub(crate) fn find_reference(db: &Db, id: &str) -> CommandResult<Reference> {
    let conn = db.lock()?;
    let stored = live_reference(&conn, id)?;
    Ok(library(&conn, &stored.module_id)?
        .references
        .into_iter()
        .find(|reference| reference.id == id || reference.aliases.iter().any(|alias| alias == id))
        .unwrap_or(stored))
}

/// The page copy of the module's reference to the page at `url`.
pub(crate) fn copy_at(db: &Db, module_id: &str, url: &str) -> CommandResult<Option<String>> {
    let conn = db.lock()?;
    let wanted = page_address(url);
    Ok(library(&conn, module_id)?
        .references
        .into_iter()
        .filter(|reference| address(&reference.csl).as_deref() == Some(wanted.as_str()))
        .find_map(|reference| reference.saved_page_file_id))
}

/// Creates or updates the module's reference for this work, with `text` as a
/// quote of it when there is any. An update moves it to the chosen group and
/// fills fields it lacks, leaving what the reader may have edited.
pub(crate) fn upsert(
    db: &Db,
    module_id: &str,
    group_id: Option<&str>,
    csl: Value,
    text: &str,
    url: &str,
) -> CommandResult<Referenced> {
    write(db, |tx| {
        require_module(tx, module_id)?;
        require_group(tx, module_id, group_id)?;
        let mut created = false;
        let reference = match matching_reference(tx, module_id, &csl)? {
            Some(mut reference) => {
                let mut changed = false;
                if let (Some(stored), Some(new)) = (reference.csl.as_object_mut(), csl.as_object()) {
                    for (key, value) in new {
                        if key != "id" && !value.is_null() && !stored.contains_key(key) {
                            stored.insert(key.clone(), value.clone());
                            changed = true;
                        }
                    }
                }
                if let Some(group_id) = group_id {
                    changed |= reference.group_id.as_deref() != Some(group_id);
                    reference.group_id = Some(group_id.to_owned());
                }
                if changed {
                    reference.updated_at = chrono::Utc::now().timestamp_millis();
                    save_reference(tx, &reference)?;
                }
                reference
            }
            None => {
                created = true;
                let entry = NewReference { csl, citation_key: None, saved_page_file_id: None };
                insert_references(tx, module_id, group_id, vec![entry])?.remove(0)
            }
        };
        let quote = keep_text(tx, module_id, &reference.id, "quote", text, url)?;
        Ok(referenced(reference, quote, created))
    })
}

/// Adds a quote to a reference that is already known.
pub(crate) fn quote_reference(db: &Db, id: &str, text: &str, url: &str) -> CommandResult<Referenced> {
    write(db, |tx| {
        let reference = live_reference(tx, id)?;
        let quote = keep_text(tx, &reference.module_id, &reference.id, "quote", text, url)?;
        Ok(referenced(reference, quote, false))
    })
}

/// Makes `file_id` the reference's page copy and returns the one it replaces.
pub(crate) fn set_page(db: &Db, id: &str, file_id: String) -> CommandResult<Option<String>> {
    write(db, |tx| {
        let mut reference = live_reference(tx, id)?;
        let previous = reference.saved_page_file_id.replace(file_id);
        reference.updated_at = chrono::Utc::now().timestamp_millis();
        save_reference(tx, &reference)?;
        Ok(previous)
    })
}

/// The ids of the reference shown for `id`, its aliases included.
fn cluster(conn: &Connection, module_id: &str, id: &str) -> CommandResult<Vec<String>> {
    Ok(library(conn, module_id)?
        .references
        .into_iter()
        .map(|reference| [vec![reference.id], reference.aliases].concat())
        .find(|ids| ids.iter().any(|each| each == id))
        .unwrap_or_else(|| vec![id.to_owned()]))
}

/// Removes a quote or highlight, with the copies of it another device made.
pub fn delete_quote(db: &Db, id: String) -> CommandResult<()> {
    write(db, |tx| {
        let rows = read_quotes(tx, None)?;
        let Some(wanted) = rows.iter().find(|quote| quote.id == id && !quote.deleted) else {
            return Err("This quote no longer exists".into());
        };
        let ids = cluster(tx, &wanted.module_id, &wanted.reference_id)?;
        for quote in &rows {
            let same = quote.module_id == wanted.module_id
                && quote.kind == wanted.kind
                && quote.text == wanted.text
                && ids.contains(&quote.reference_id)
                && (wanted.kind == "quote" || page_address(&quote.url) == page_address(&wanted.url));
            if !quote.deleted && same {
                let mut quote = quote.clone();
                quote.deleted = true;
                quote.updated_at = chrono::Utc::now().timestamp_millis();
                save_quote(tx, &quote)?;
            }
        }
        Ok(())
    })
}

/// Replaces the CSL item. A `citation_key` of None keeps the current key.
pub fn update_reference(
    db: &Db,
    id: String,
    csl: Value,
    citation_key: Option<String>,
) -> CommandResult<Reference> {
    write(db, |tx| {
        let mut reference = live_reference(tx, &id)?;
        if let Some(key) = citation_key {
            let cleaned = clean_key(&key);
            if cleaned.is_empty() || cleaned != key.trim() {
                return Err("A citation key can't contain spaces or { } , \\ # % ~ \"".into());
            }
            if taken_keys(tx, &reference.module_id, Some(&id))?.contains(&cleaned.to_lowercase()) {
                return Err(format!("The citation key {cleaned} is already used"));
            }
            reference.citation_key = cleaned;
        }
        reference.csl = checked_csl(csl, &id)?;
        reference.updated_at = chrono::Utc::now().timestamp_millis();
        save_reference(tx, &reference)?;
        Ok(reference)
    })
}

pub fn move_reference(db: &Db, id: String, group_id: Option<String>) -> CommandResult<()> {
    write(db, |tx| {
        let mut reference = live_reference(tx, &id)?;
        require_group(tx, &reference.module_id, group_id.as_deref())?;
        reference.group_id = group_id;
        reference.updated_at = chrono::Utc::now().timestamp_millis();
        save_reference(tx, &reference)
    })
}

/// Removes the reference, its quotes and page copies.
pub fn delete_reference(data_dir: &Path, db: &Db, id: String) -> CommandResult<()> {
    let pages = write(db, |tx| {
        let module_id = live_reference(tx, &id)?.module_id;
        let ids = cluster(tx, &module_id, &id)?;
        let now = chrono::Utc::now().timestamp_millis();
        let mut pages = Vec::new();
        for id in &ids {
            let mut reference = live_reference(tx, id)?;
            reference.deleted = true;
            reference.updated_at = now;
            save_reference(tx, &reference)?;
            pages.extend(reference.saved_page_file_id);
        }
        for mut quote in read_quotes(tx, Some(&module_id))? {
            if quote.deleted || !ids.contains(&quote.reference_id) {
                continue;
            }
            // The rows naming page copies stay, so a copy arriving late from
            // another device still doesn't show in Files.
            if quote.kind == "copy" {
                pages.push(quote.id);
                continue;
            }
            quote.deleted = true;
            quote.updated_at = now;
            save_quote(tx, &quote)?;
        }
        Ok(pages)
    })?;
    for page in pages {
        crate::documents::delete_page_copy(data_dir, db, page)?;
    }
    Ok(())
}

fn group_name(name: &str) -> CommandResult<String> {
    let name = name.trim();
    if name.is_empty() {
        Err("A group needs a name".into())
    } else {
        Ok(name.to_owned())
    }
}

pub fn create_reference_group(
    db: &Db,
    module_id: String,
    name: String,
) -> CommandResult<ReferenceGroup> {
    write(db, |tx| {
        require_module(tx, &module_id)?;
        let now = chrono::Utc::now().timestamp_millis();
        let group = ReferenceGroup {
            id: uuid::Uuid::new_v4().to_string(),
            module_id,
            name: group_name(&name)?,
            created_at: now,
            updated_at: now,
            deleted: false,
        };
        save_group(tx, &group)?;
        Ok(group)
    })
}

pub fn rename_reference_group(db: &Db, id: String, name: String) -> CommandResult<()> {
    write(db, |tx| {
        let mut group = live_group(tx, &id)?;
        group.name = group_name(&name)?;
        group.updated_at = chrono::Utc::now().timestamp_millis();
        save_group(tx, &group)
    })
}

/// Its references stay, ungrouped.
pub fn delete_reference_group(db: &Db, id: String) -> CommandResult<()> {
    write(db, |tx| {
        let mut group = live_group(tx, &id)?;
        group.deleted = true;
        group.updated_at = chrono::Utc::now().timestamp_millis();
        save_group(tx, &group)
    })
}

fn taken_keys(
    conn: &Connection,
    module_id: &str,
    except: Option<&str>,
) -> CommandResult<HashSet<String>> {
    Ok(library(conn, module_id)?
        .references
        .into_iter()
        .filter(|reference| Some(reference.id.as_str()) != except)
        .map(|reference| reference.citation_key.to_lowercase())
        .collect())
}

fn clean_key(key: &str) -> String {
    key.chars()
        .filter(|c| !c.is_whitespace() && !c.is_control() && !"{},\\#%~\"".contains(*c))
        .collect()
}

/// `smith2024`: the first author's family name and the year, else the first
/// long word of the title.
fn generated_key(csl: &Value) -> String {
    let ascii = |text: &str| -> String {
        text.nfd()
            .filter(char::is_ascii_alphanumeric)
            .collect::<String>()
            .to_ascii_lowercase()
    };
    let author = ["author", "editor"].iter().find_map(|role| {
        let name = csl.get(role)?.get(0)?;
        let family = name.get("family").or_else(|| name.get("literal"))?;
        Some(ascii(family.as_str()?)).filter(|name| !name.is_empty())
    });
    let name = author.or_else(|| {
        csl.get("title")?
            .as_str()?
            .split_whitespace()
            .map(ascii)
            .find(|word| word.len() > 3)
    });
    let year = csl
        .pointer("/issued/date-parts/0/0")
        .and_then(|year| {
            year.as_i64()
                .or_else(|| year.as_str().and_then(|year| year.parse().ok()))
        })
        .map(|year| year.to_string());
    format!(
        "{}{}",
        name.as_deref().unwrap_or("ref"),
        year.unwrap_or_default()
    )
}

/// `base`, then `basea`, `baseb`, … `baseaa`.
fn unused_key(base: &str, taken: &HashSet<String>) -> String {
    let mut key = base.to_owned();
    let mut n = 0u32;
    while taken.contains(&key.to_lowercase()) {
        n += 1;
        let mut suffix = Vec::new();
        let mut rest = n;
        while rest > 0 {
            rest -= 1;
            suffix.push(char::from(b'a' + (rest % 26) as u8));
            rest /= 26;
        }
        key = format!("{base}{}", suffix.iter().rev().collect::<String>());
    }
    key
}
