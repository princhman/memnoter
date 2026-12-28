//! Local half of cloud sync. The frontend's sync engine moves data between
//! these tables and the server; everything here is plaintext and local.
//!
//! - `sync_outbox` holds local Yjs updates the server has not acknowledged,
//!   oldest first. Rows are written in the same transaction as the change.
//! - `sync_state` holds the account, the cursor (highest server seq applied)
//!   and the vault: a Yjs document with the module list, so renames and
//!   deletions merge like note text. Keys are "<module id>.name" (string) and
//!   "<module id>.deleted" (true). Deletion is permanent.
//!
//! - Review history: one Yjs document per module, "r-<module id>", stored in
//!   `sync_docs`. Map "cards" holds each reviewed card's FSRS state as JSON
//!   (the latest write wins); map "log" holds review log rows by `sync_id`, with
//!   "" marking a review that was undone.
//! - Card metadata lives in 256 identity-based "r-card-state-<hex>" shards.
//!   Card moves project metadata across lineage without copying it into notes.
//!   These shards and "r-study-options" carry independent revision registers.
//! - Images: the vault's "files" map records each file's module and type, and
//!   `sync_file_uploads` queues files to upload. Other devices download what
//!   they are missing; the bytes go to R2, encrypted, not through the log.
//!   Removed files retain tombstones; sync_file_deletes queues R2 deletion
//!   until the vault outbox is acknowledged.
//! - An outbox entry with empty bytes asks the server to forget the document.
//!
//! Nothing is recorded while sync is off; turning it on seeds the outbox with
//! everything stored locally.
use crate::documents::{editable_kind, EDITABLE_KINDS};
pub mod crypto;
pub mod session;

use crate::{db_err, CommandResult, ContentUpdate, Db, DbGuard};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;
use yrs::{
    updates::decoder::Decode, Any, Doc, Map, Out, ReadTxn, StateVector, Transact, TransactionMut,
    Update, WriteTxn,
};

pub const VAULT_DOC: &str = "vault";
const MODULES_MAP: &str = "modules";
const FILES_MAP: &str = "files";
const DOCUMENT_OWNERS_MAP: &str = "documentOwnersV1";
const DOCUMENT_RETENTION_MAP: &str = "documentRetentionV1";
const OWNERSHIP_FENCE: &str = "pdf_ownership_fence";
const OWNERSHIP_READY: &str = "pdf_ownership_ready";
const OWNERSHIP_QUARANTINE: &str = "pdf_ownership_quarantine";
const DETACHED_OWNERSHIP: &str = "pdf_ownership_detached";
#[cfg(debug_assertions)]
pub(crate) const OFFLINE_PREVIEW_MARKER: &str = ".memnoter-offline-preview";
// Written by the snapshot launcher so the lock survives marker loss and relocation.
const OFFLINE_PREVIEW: &str = "offline_preview";
const OWNERSHIP_QUEUE_ERROR: &str = "This device has pre-upgrade Files changes or deletes that could conflict with a moved PDF. Sync is paused and the changes are kept on this device.";
const REVIEW_PREFIX: &str = "r-";
const REVIEW_CARDS_MAP: &str = "cards";
const REVIEW_LOG_MAP: &str = "log";

pub fn review_doc_id(module_id: &str) -> String {
    format!("{REVIEW_PREFIX}{module_id}")
}

// Card state and review log rows as JSON, for the review documents.
fn json_object_sql(fields: &[&str]) -> String {
    format!(
        "json_object({})",
        fields
            .iter()
            .map(|field| format!("'{field}', {field}"))
            .collect::<Vec<_>>()
            .join(", ")
    )
}
pub(crate) fn card_state_json() -> String {
    json_object_sql(crate::cards::CARD_STATE_FIELDS)
}
pub(crate) fn log_json() -> String {
    let mut fields = vec![
        "card_id",
        "rating",
        "review_time",
        "duration_ms",
        "fsrs_model",
    ];
    fields.extend_from_slice(&crate::cards::CARD_STATE_FIELDS[..9]);
    json_object_sql(&fields)
}
pub const OUTBOX_EVENT: &str = "sync-outbox";

pub fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "create table if not exists sync_outbox (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc TEXT NOT NULL,
            bytes BLOB NOT NULL
        );
        create table if not exists sync_state (
            key TEXT PRIMARY KEY,
            value
        );
        create table if not exists sync_docs (
            doc TEXT PRIMARY KEY,
            state BLOB NOT NULL
        );
        create table if not exists sync_files_gone (
            file_id TEXT PRIMARY KEY
        );
        create table if not exists sync_file_deletes (
            file_id TEXT PRIMARY KEY
        );
        create table if not exists sync_file_uploads (
            file_id TEXT PRIMARY KEY
        );",
    )
    .map_err(db_err)?;
    crate::db::ensure_column(conn, "review_log", "sync_id", "TEXT")?;
    conn.execute_batch(
        "create unique index if not exists review_log_sync_id on review_log(sync_id) where sync_id is not null;",
    )
    .map_err(db_err)
}

pub const STALE_GENERATION: &str = "SYNC_STALE_GENERATION";

fn generation(conn: &Connection) -> CommandResult<String> {
    if let Some(value) = get_value(conn, "generation")? {
        return Ok(value);
    }
    rotate_generation(conn)?;
    get_value(conn, "generation")?.ok_or_else(|| "Missing sync generation".into())
}

fn rotate_generation(conn: &Connection) -> CommandResult<()> {
    set_value(conn, "generation", uuid::Uuid::new_v4().to_string())
}

fn check_generation(conn: &Connection, expected: &str) -> CommandResult<()> {
    if generation(conn)? != expected {
        return Err(STALE_GENERATION.into());
    }
    Ok(())
}

pub(crate) fn push_outbox(conn: &Connection, doc: &str, bytes: &[u8]) -> CommandResult<()> {
    conn.execute(
        "insert into sync_outbox (doc, bytes) values (?1, ?2)",
        params![doc, bytes],
    )
    .map(|_| ())
    .map_err(db_err)
}

pub(crate) fn vault_outbox_tail(conn: &Connection) -> CommandResult<i64> {
    conn.query_row("select coalesce(max(id), 0) from sync_outbox", [], |row| {
        row.get(0)
    })
    .map_err(db_err)
}

pub(crate) fn join_vault_outbox(conn: &Connection, after: i64) -> CommandResult<()> {
    let entries: Vec<(i64, Vec<u8>)> = conn
        .prepare("select id, bytes from sync_outbox where doc=?1 and id>?2 order by id")
        .map_err(db_err)?
        .query_map(params![VAULT_DOC, after], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_err)?;
    if entries.len() > 1 {
        let joined = yrs::merge_updates_v1(entries.iter().map(|(_, bytes)| bytes.as_slice()))
            .map_err(db_err)?;
        conn.execute(
            "update sync_outbox set bytes=?2 where id=?1",
            params![entries[0].0, joined],
        )
        .map_err(db_err)?;
        conn.execute(
            "delete from sync_outbox where doc=?1 and id>?2",
            params![VAULT_DOC, entries[0].0],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

pub fn is_enabled(conn: &Connection) -> CommandResult<bool> {
    conn.query_row(
        "select exists(select 1 from sync_state where key = 'account')
             and not exists(select 1 from sync_state where key = ?1)",
        [OFFLINE_PREVIEW],
        |row| row.get(0),
    )
    .map_err(db_err)
}

pub(crate) fn offline_preview(conn: &Connection) -> CommandResult<bool> {
    conn.query_row(
        "select exists(select 1 from sync_state where key = ?1)",
        [OFFLINE_PREVIEW],
        |row| row.get(0),
    )
    .map_err(db_err)
}

pub(crate) fn lock_offline_preview(conn: &Connection) -> CommandResult<()> {
    conn.execute(
        "insert or ignore into sync_state (key, value) values (?1, 1)",
        [OFFLINE_PREVIEW],
    )
    .map(|_| ())
    .map_err(db_err)
}

fn require_online_vault(conn: &Connection) -> CommandResult<()> {
    if offline_preview(conn)? {
        return Err("This development preview is permanently offline".into());
    }
    Ok(())
}

fn sync_lock(db: &Db) -> CommandResult<DbGuard<'_>> {
    let conn = db.lock()?;
    require_online_vault(&conn)?;
    Ok(conn)
}

pub fn require_sync_available(db: &Db) -> CommandResult<()> {
    sync_lock(db).map(drop)
}

pub(crate) fn ownership_mode(conn: &Connection) -> CommandResult<bool> {
    Ok(get_value::<String>(conn, OWNERSHIP_FENCE)?.is_some()
        || get_value::<String>(conn, OWNERSHIP_QUARANTINE)?.is_some())
}

pub(crate) fn ownership_moves_enabled(conn: &Connection) -> CommandResult<bool> {
    Ok(get_value::<String>(conn, OWNERSHIP_FENCE)?.is_some()
        && get_value(conn, OWNERSHIP_READY)?.unwrap_or(false))
}

fn legacy_vault_writes_pending(conn: &Connection) -> CommandResult<bool> {
    conn.query_row(
        "select exists(select 1 from sync_outbox where doc = ?1)
                or exists(select 1 from sync_file_deletes)",
        [VAULT_DOC],
        |r| r.get(0),
    )
    .map_err(db_err)
}

// The v2 client used the same Yjs tombstones and file DELETE for explicit
// deletes and cascades. Even a new binary cannot safely replay a pending vault
// update after the fence. Keep the original database and all queues intact.
fn prepare_ownership(conn: &Connection, fence: &str) -> CommandResult<Option<&'static str>> {
    uuid::Uuid::parse_str(fence).map_err(db_err)?;
    if let Some(previous) = get_value::<String>(conn, OWNERSHIP_FENCE)? {
        if previous == fence {
            return Ok(None);
        }
        return Ok(Some(
            "This vault changed its sync fence. Preserve the local vault before reconnecting.",
        ));
    }
    crate::db::protect_fenced_vault(conn)?;
    if legacy_vault_writes_pending(conn)? {
        set_value(conn, OWNERSHIP_QUARANTINE, fence)?;
        return Ok(Some(OWNERSHIP_QUEUE_ERROR));
    }
    conn.execute(
        "delete from sync_state where key=?1",
        [OWNERSHIP_QUARANTINE],
    )
    .map_err(db_err)?;
    set_value(conn, OWNERSHIP_FENCE, fence)?;
    set_value(conn, OWNERSHIP_READY, false)?;
    Ok(None)
}

pub fn sync_ownership_preflight(db: &Db, generation: String) -> CommandResult<()> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    if legacy_vault_writes_pending(&conn)? {
        return Err(
            "Finish syncing this device's Files changes and deletes before enabling PDF moves."
                .into(),
        );
    }
    Ok(())
}

pub fn sync_prepare_ownership(db: &Db, fence: String, generation: String) -> CommandResult<()> {
    let mut conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    if !is_enabled(&conn)? {
        return Err("Sync is off".into());
    }
    let tx = conn.transaction().map_err(db_err)?;
    let blocked = prepare_ownership(&tx, &fence)?;
    tx.commit().map_err(db_err)?;
    if let Some(error) = blocked {
        return Err(error.into());
    }
    Ok(())
}

pub fn sync_ownership_ready(
    db: &Db,
    fence: String,
    head: i64,
    generation: String,
) -> CommandResult<()> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    if get_value::<String>(&conn, OWNERSHIP_FENCE)?.as_deref() != Some(&fence)
        || cursor(&conn)? < head
    {
        return Err("Sync must catch up before PDF moves are available.".into());
    }
    set_value(&conn, OWNERSHIP_READY, true)
}

pub fn record_update(conn: &Connection, module_id: &str, bytes: &[u8]) -> CommandResult<bool> {
    if !is_enabled(conn)? {
        return Ok(false);
    }
    push_outbox(conn, module_id, bytes)?;
    Ok(true)
}

pub enum VaultChange<'a> {
    Created {
        name: &'a str,
        placement: &'a crate::sidebar::SidebarItem,
    },
    Name(&'a str),
    Deleted,
}

pub fn record_module(
    conn: &Connection,
    module_id: &str,
    change: VaultChange,
) -> CommandResult<bool> {
    if !is_enabled(conn)? {
        return Ok(false);
    }
    let deleted = matches!(change, VaultChange::Deleted);
    let doc = load_vault(conn)?;
    let map = doc.get_or_insert_map(MODULES_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        match change {
            VaultChange::Created { name, placement } => {
                map.insert(&mut txn, format!("{module_id}.name"), name);
                write_sidebar(&mut txn, std::slice::from_ref(placement))?;
            }
            VaultChange::Name(name) => {
                map.insert(&mut txn, format!("{module_id}.name"), name);
            }
            VaultChange::Deleted => {
                map.insert(&mut txn, format!("{module_id}.deleted"), true);
            }
        }
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)?;
    if deleted {
        forget_module_docs(conn, module_id)?;
    }
    Ok(true)
}

// The module was deleted: the server can forget its note and review history.
fn forget_module_docs(conn: &Connection, module_id: &str) -> CommandResult<()> {
    let reviews = review_doc_id(module_id);
    conn.execute("delete from sync_docs where doc = ?1", [&reviews])
        .map_err(db_err)?;
    push_outbox(conn, module_id, &[])?;
    push_outbox(conn, &reviews, &[])
}

pub fn record_file(
    conn: &Connection,
    file_id: &str,
    module_id: &str,
    file_type: &str,
) -> CommandResult<bool> {
    if !is_enabled(conn)? || file_gone(conn, file_id)? {
        return Ok(false);
    }
    let doc = load_vault(conn)?;
    if string_entries(&doc, FILES_MAP)
        .iter()
        .any(|(id, record)| id == file_id && file_deleted(record))
    {
        return Ok(false);
    }
    conn.execute(
        "insert or ignore into sync_file_uploads (file_id) values (?1)",
        [file_id],
    )
    .map_err(db_err)?;
    let files = doc.get_or_insert_map(FILES_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        files.insert(&mut txn, file_id, file_record(module_id, file_type));
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)?;
    Ok(true)
}

// Keep the key so merging an older vault cannot reannounce a removed image.
pub fn record_file_deleted(conn: &Connection, file_id: &str) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let doc = load_vault(conn)?;
    let files = doc.get_or_insert_map(FILES_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        files.insert(&mut txn, file_id, r#"{"deleted":true}"#);
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)?;
    queue_file_delete(conn, file_id)
}

fn word_asset_live(conn: &Connection, file_id: &str) -> CommandResult<bool> {
    let live = conn
        .prepare("select id from documents where content_id=?1 or published_id=?1")
        .map_err(db_err)?
        .query_map([file_id], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for id in live {
        if !document_deleted(conn, &id)? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(crate) fn retire_word_asset(
    conn: &Connection,
    old: &str,
    replacement: &str,
) -> CommandResult<()> {
    conn.execute("insert or ignore into word_asset_retirements(file_id,replacement_id) select file_id,?2 from word_asset_retirements where replacement_id=?1 and file_id<>?2",params![old,replacement]).map_err(db_err)?;
    conn.execute(
        "delete from word_asset_retirements where replacement_id=?1",
        [old],
    )
    .map_err(db_err)?;
    conn.execute(
        "insert or ignore into word_asset_retirements(file_id,replacement_id) values (?1,?2)",
        params![old, replacement],
    )
    .map_err(db_err)?;
    queue_file_delete(conn, old)
}

// The caller records the image or document tombstone before queuing deletion.
pub(crate) fn queue_file_delete(conn: &Connection, file_id: &str) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    if word_asset_live(conn, file_id)? {
        return Ok(());
    }
    conn.execute(
        "insert or ignore into sync_file_deletes (file_id) values (?1)",
        [file_id],
    )
    .map_err(db_err)?;
    conn.execute(
        "delete from sync_file_uploads where file_id = ?1",
        [file_id],
    )
    .map_err(db_err)?;
    Ok(())
}

fn file_gone(conn: &Connection, file_id: &str) -> CommandResult<bool> {
    conn.query_row(
        "select exists(select 1 from sync_files_gone where file_id = ?1)",
        [file_id],
        |row| row.get(0),
    )
    .map_err(db_err)
}

pub(crate) fn deleted_file_ids(conn: &Connection) -> CommandResult<Vec<String>> {
    let mut stmt = conn
        .prepare("select file_id from sync_files_gone")
        .map_err(db_err)?;
    let mut ids = stmt
        .query_map([], |row| row.get(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(db_err)?;
    ids.extend(
        string_entries(&load_vault(conn)?, FILES_MAP)
            .into_iter()
            .filter_map(|(id, record)| file_deleted(&record).then_some(id)),
    );
    Ok(ids)
}

fn remember_file_gone(conn: &Connection, file_id: &str) -> CommandResult<()> {
    conn.execute(
        "insert or ignore into sync_files_gone (file_id) values (?1)",
        [file_id],
    )
    .map_err(db_err)?;
    let doc = load_vault(conn)?;
    // Editable revisions are not image records. A missing server revision must not
    // turn its stable document ID into an image tombstone.
    if editable_entries(conn, &doc)?.iter().any(|(_, json)| {
        serde_json::from_str::<DocumentMetadata>(json)
            .is_ok_and(|r| r.content_id.as_deref() == Some(file_id))
    }) {
        conn.execute("delete from sync_file_uploads where file_id=?1", [file_id])
            .map_err(db_err)?;
        return Ok(());
    }
    let is_document = string_entries(&doc, DOCUMENTS_MAP)
        .iter()
        .any(|(id, _)| id == file_id)
        || conn
            .query_row(
                "select exists(select 1 from documents where id=?1)",
                [file_id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(db_err)?;
    if is_document {
        record_document(conn, file_id, true)?;
        conn.execute("delete from sync_file_uploads where file_id=?1", [file_id])
            .map_err(db_err)?;
    } else {
        record_file_deleted(conn, file_id)?;
    }
    // The server already knows; only the vault needs the tombstone again.
    conn.execute(
        "delete from sync_file_deletes where file_id = ?1",
        [file_id],
    )
    .map_err(db_err)?;
    Ok(())
}

pub fn sync_file_gone(db: &Db, file_id: String, generation: String) -> CommandResult<()> {
    let mut conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    let tx = conn.transaction().map_err(db_err)?;
    remember_file_gone(&tx, &file_id)?;
    tx.commit().map_err(db_err)
}

pub(crate) fn retain_deleted_files(conn: &Connection, ids: &[String]) -> CommandResult<()> {
    for id in ids {
        conn.execute(
            "insert or ignore into sync_files_gone (file_id) values (?1)",
            [id],
        )
        .map_err(db_err)?;
    }
    Ok(())
}

const DOCUMENTS_MAP: &str = "documents";
#[cfg(test)]
const WORD_DOCUMENTS_MAP: &str = "wordDocuments";

#[derive(serde::Serialize, serde::Deserialize)]
struct DocumentMetadata {
    // Empty means unassigned. Older clients skip it as a missing module.
    module: String,
    name: String,
    size: i64,
    // Preserve newest-first ordering on every device, including after reseeding.
    #[serde(default, rename = "createdAt")]
    created_at: i64,
    #[serde(default, rename = "contentId", skip_serializing_if = "Option::is_none")]
    content_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    history: Vec<String>,
}

fn document_entries(conn: &Connection) -> CommandResult<Vec<(String, String)>> {
    conn.prepare("select id,module_id,name,coalesce(published_size,size),created_at,published_id,kind,history from documents")
        .map_err(db_err)?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                DocumentMetadata {
                    module: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    name: r.get(2)?,
                    size: r.get(3)?,
                    created_at: r.get(4)?,
                    content_id: if editable_kind(&r.get::<_,String>(6)?).is_some() { r.get(5)? } else { None },
                    history: serde_json::from_str(&r.get::<_,String>(7)?).unwrap_or_default(),
                },
            ))
        })
        .map_err(db_err)?
        .map(|row| {
            let (id, record) = row.map_err(db_err)?;
            Ok((id, serde_json::to_string(&record).map_err(db_err)?))
        })
        .collect()
}

pub(crate) fn record_document(conn: &Connection, id: &str, deleted: bool) -> CommandResult<()> {
    if deleted {
        crate::pdf_annotations::publish_deleted(conn, id)?;
    }
    if !is_enabled(conn)?
        || (!deleted
            && (file_gone(conn, id)?
                || (ownership_mode(conn)? && crate::pdf_annotations::is_retired(conn, id)?)))
    {
        return Ok(());
    }
    let record = if deleted {
        "{\"deleted\":true}".to_owned()
    } else {
        document_entries(conn)?
            .into_iter()
            .find(|(key, _)| key == id)
            .ok_or("Document not found")?
            .1
    };
    let doc = load_vault(conn)?;
    let kind: Option<String> = conn
        .query_row("select kind from documents where id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(db_err)?;
    let map_name = match kind.as_deref() {
        Some("pdf") => DOCUMENTS_MAP,
        Some(kind) => {
            editable_kind(kind)
                .ok_or("Unknown document kind")?
                .vault_map
        }
        None => EDITABLE_KINDS
            .iter()
            .find(|entry| {
                string_entries(&doc, entry.vault_map)
                    .iter()
                    .any(|(key, _)| key == id)
            })
            .map_or(DOCUMENTS_MAP, |entry| entry.vault_map),
    };
    let map = doc.get_or_insert_map(map_name);
    let transcripts = doc.get_or_insert_map(TRANSCRIPTS_MAP);
    let views = doc.get_or_insert_map(VIEWS_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        if deleted {
            transcripts.remove(&mut txn, id);
            views.remove(&mut txn, id);
        }
        map.insert(&mut txn, id, record);
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

const TRANSCRIPTS_MAP: &str = "recordingTranscripts";
const VIEWS_MAP: &str = "recordingViews";
// Only ever added to, so parts deleted on two computers are all deleted.
const CUTS_MAP: &str = "recordingCuts";
// Which cuts each version of the audio already has.
const AUDIO_MAP: &str = "recordingAudio";

#[derive(serde::Serialize, serde::Deserialize)]
struct CutRecord {
    id: String,
    cuts: Vec<[i64; 2]>,
}

fn record_entry(conn: &Connection, map: &str, key: &str, value: String) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let doc = load_vault(conn)?;
    let map = doc.get_or_insert_map(map);
    let update = {
        let mut txn = doc.transact_mut();
        map.insert(&mut txn, key, value);
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

fn cut_entry(id: &str, range: [i64; 2]) -> CommandResult<(String, String)> {
    let record = CutRecord { id: id.into(), cuts: vec![range] };
    Ok((format!("{id}.{}.{}", range[0], range[1]), serde_json::to_string(&record).map_err(db_err)?))
}

pub(crate) fn record_cut(conn: &Connection, id: &str, range: [i64; 2]) -> CommandResult<()> {
    let (key, value) = cut_entry(id, range)?;
    record_entry(conn, CUTS_MAP, &key, value)
}

pub(crate) fn record_audio(conn: &Connection, content_id: &str) -> CommandResult<()> {
    let (id, cuts): (String, String) = conn
        .query_row("select document_id,cuts from recording_audio where content_id=?1", [content_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_err)?;
    let record = CutRecord { id, cuts: serde_json::from_str(&cuts).map_err(db_err)? };
    record_entry(conn, AUDIO_MAP, content_id, serde_json::to_string(&record).map_err(db_err)?)
}

pub(crate) fn record_view(conn: &Connection, id: &str) -> CommandResult<()> {
    let state = conn
        .query_row("select state from recording_views where document_id=?1", [id], |r| r.get(0))
        .map_err(db_err)?;
    record_entry(conn, VIEWS_MAP, id, state)
}

fn reconcile_recordings(conn: &Connection, doc: &Doc) -> CommandResult<()> {
    let gone = deleted_documents(doc);
    let mut cut = std::collections::BTreeSet::new();
    for (_, value) in string_entries(doc, CUTS_MAP) {
        let Ok(record) = serde_json::from_str::<CutRecord>(&value) else { continue };
        if gone.contains(&record.id) {
            continue;
        }
        for range in record.cuts {
            let added = conn
                .execute(
                    "insert or ignore into recording_cuts(document_id,start_ms,end_ms) values (?1,?2,?3)",
                    params![record.id, range[0], range[1]],
                )
                .map_err(db_err)?;
            if added > 0 {
                cut.insert(record.id.clone());
            }
        }
    }
    for (content, value) in string_entries(doc, AUDIO_MAP) {
        let Ok(record) = serde_json::from_str::<CutRecord>(&value) else { continue };
        if gone.contains(&record.id) {
            continue;
        }
        conn.execute(
            "insert or ignore into recording_audio(content_id,document_id,cuts) values (?1,?2,?3)",
            params![content, record.id, serde_json::to_string(&record.cuts).map_err(db_err)?],
        )
        .map_err(db_err)?;
    }
    for (id, state) in string_entries(doc, VIEWS_MAP) {
        if gone.contains(&id) || serde_json::from_str::<crate::recordings::RecordingView>(&state).is_err() {
            continue;
        }
        conn.execute(
            "insert into recording_views(document_id,state) values (?1,?2)
             on conflict(document_id) do update set state=excluded.state",
            params![id, state],
        )
        .map_err(db_err)?;
    }
    reconcile_transcripts(conn, doc)?;
    for id in cut {
        crate::recordings::trim_transcript(conn, &id)?;
    }
    Ok(())
}

// One register per recording, so two computers that transcribed the same audio
// settle on one transcript. Released builds relay the map without reading it.
pub(crate) fn record_transcript(conn: &Connection, id: &str) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let state: String = conn
        .query_row("select state from recording_transcripts where document_id=?1", [id], |r| r.get(0))
        .map_err(db_err)?;
    let doc = load_vault(conn)?;
    let map = doc.get_or_insert_map(TRANSCRIPTS_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        map.insert(&mut txn, id, state);
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

fn reconcile_transcripts(conn: &Connection, doc: &Doc) -> CommandResult<()> {
    let gone = deleted_documents(doc);
    for (id, state) in string_entries(doc, TRANSCRIPTS_MAP) {
        if gone.contains(&id) {
            continue;
        }
        let Ok(mut transcript) = serde_json::from_str::<crate::recordings::Transcript>(&state) else { continue };
        // A transcript made from the old audio must not bring deleted words back.
        let cuts = crate::recordings::cuts(conn, &id)?;
        let stale = !crate::recordings::missing_cuts(&transcript.cuts, &cuts).is_empty();
        let state = if stale {
            transcript.apply_cuts(&cuts);
            serde_json::to_string(&transcript).map_err(db_err)?
        } else {
            state
        };
        conn.execute(
            "insert into recording_transcripts(document_id,state) values (?1,?2)
             on conflict(document_id) do update set state=excluded.state",
            params![id, state],
        )
        .map_err(db_err)?;
        if stale {
            record_transcript(conn, &id)?;
        }
    }
    Ok(())
}

pub(crate) fn record_document_move(
    conn: &Connection,
    id: &str,
    module_id: Option<&str>,
) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    if !ownership_mode(conn)? {
        return record_document(conn, id, false);
    }
    // Leave the base metadata intact. A concurrent rename and ownership
    // move can then both survive.
    write_document_owner(conn, DOCUMENT_OWNERS_MAP, id, module_id.unwrap_or_default())
}

pub(crate) fn record_document_retention(
    conn: &Connection,
    id: &str,
    deleted_owner: &str,
    survivor: &str,
) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    if !ownership_mode(conn)? {
        return record_document(conn, id, false);
    }
    // This fallback is relevant only when that particular owner is deleted.
    write_document_owner(
        conn,
        DOCUMENT_RETENTION_MAP,
        &format!("{id}.{deleted_owner}"),
        survivor,
    )
}

fn write_document_owner(conn: &Connection, map: &str, key: &str, owner: &str) -> CommandResult<()> {
    let doc = load_vault(conn)?;
    let owners = doc.get_or_insert_map(map);
    let update = {
        let mut txn = doc.transact_mut();
        owners.insert(&mut txn, key, owner);
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

fn permanent_document_deletes(conn: &Connection, doc: &Doc) -> CommandResult<HashSet<String>> {
    let mut ids = deleted_documents(doc);
    if ownership_mode(conn)? {
        // The document metadata is a concurrent register. An explicit delete
        // stays authoritative even if a rename or move wins that register.
        ids.extend(crate::pdf_annotations::wire_tombstones(doc)?);
    }
    Ok(ids)
}

fn editable_entries(conn: &Connection, doc: &Doc) -> CommandResult<Vec<(String, String)>> {
    let mut records = Vec::new();
    for kind in EDITABLE_KINDS {
        for (id, record) in string_entries(doc, kind.vault_map) {
            if kind_matches(conn, &id, kind.kind)? {
                records.push((id, record));
            }
        }
    }
    Ok(records)
}

fn kind_matches(conn: &Connection, id: &str, kind: &str) -> CommandResult<bool> {
    let local: Option<String> = conn
        .query_row("select kind from documents where id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(db_err)?;
    Ok(local.is_none_or(|local| local == kind))
}

fn deleted_documents(doc: &Doc) -> HashSet<String> {
    let mut ids = HashSet::new();
    for (_, map) in std::iter::once(("pdf", DOCUMENTS_MAP)).chain(
        EDITABLE_KINDS
            .iter()
            .map(|entry| (entry.kind, entry.vault_map)),
    ) {
        for (id, json) in string_entries(doc, map) {
            if uuid::Uuid::parse_str(&id).is_ok()
                && serde_json::from_str::<serde_json::Value>(&json)
                    .is_ok_and(|record| record["deleted"] == true)
            {
                ids.insert(id);
            }
        }
    }
    ids
}

pub(crate) fn document_deleted(conn: &Connection, id: &str) -> CommandResult<bool> {
    Ok(deleted_documents(&load_vault(conn)?).contains(id))
}

pub(crate) fn deleted_annotation_documents(
    conn: &Connection,
    doc: &Doc,
) -> CommandResult<Vec<String>> {
    let mut ids = Vec::new();
    for id in permanent_document_deletes(conn, doc)? {
        if kind_matches(conn, &id, "pdf")? {
            ids.push(id);
        }
    }
    if ownership_mode(conn)? {
        // A module delete only retires its current PDFs from local views.
        // Their checkpoints survive so an offline move can restore them.
        return Ok(ids);
    }
    let modules = vault_modules(doc);
    for (id, record) in string_entries(doc, DOCUMENTS_MAP) {
        if kind_matches(conn, &id, "pdf")?
            && serde_json::from_str::<DocumentMetadata>(&record)
                .is_ok_and(|r| modules.get(&r.module).is_some_and(|m| m.deleted))
        {
            ids.push(id);
        }
    }
    let mut stmt = conn
        .prepare("select id,module_id from documents where kind='pdf'")
        .map_err(db_err)?;
    for row in stmt
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
        })
        .map_err(db_err)?
    {
        let (id, module) = row.map_err(db_err)?;
        if file_gone(conn, &id)?
            || module
                .as_ref()
                .and_then(|id| modules.get(id))
                .is_some_and(|m| m.deleted)
        {
            ids.push(id);
        }
    }
    Ok(ids)
}

fn reconcile_documents(conn: &Connection, doc: &Doc) -> CommandResult<()> {
    let modules = vault_modules(doc);
    let ownership = ownership_mode(conn)?;
    let owners: BTreeMap<_, _> = if ownership {
        string_entries(doc, DOCUMENT_OWNERS_MAP)
            .into_iter()
            .collect()
    } else {
        BTreeMap::new()
    };
    let retention: BTreeMap<_, _> = if ownership {
        string_entries(doc, DOCUMENT_RETENTION_MAP)
            .into_iter()
            .collect()
    } else {
        BTreeMap::new()
    };
    // Resolve admission before any insertion can give an ambiguous ID a kind.
    let mut blocked = permanent_document_deletes(conn, doc)?;
    let mut live_maps = BTreeMap::<String, usize>::new();
    for map in
        std::iter::once(DOCUMENTS_MAP).chain(EDITABLE_KINDS.iter().map(|kind| kind.vault_map))
    {
        for (id, record) in string_entries(doc, map) {
            if serde_json::from_str::<DocumentMetadata>(&record).is_ok() {
                *live_maps.entry(id).or_default() += 1;
            }
        }
    }
    for (id, count) in live_maps {
        if count > 1
            && !conn
                .query_row(
                    "select exists(select 1 from documents where id=?1)",
                    [&id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(db_err)?
        {
            blocked.insert(id);
        }
    }
    for (id, record) in string_entries(doc, DOCUMENTS_MAP) {
        if blocked.contains(&id) || uuid::Uuid::parse_str(&id).is_err() {
            continue;
        }
        let Ok(record) = serde_json::from_str::<DocumentMetadata>(&record) else {
            continue;
        };
        let mut owner = owners.get(&id).unwrap_or(&record.module);
        // A retained PDF can outlive several deleted owners. Bound the walk
        // because concurrent cascades can point two deleted owners at each other.
        for _ in 0..modules.len() {
            if !modules.get(owner).is_some_and(|m| m.deleted) {
                break;
            }
            let Some(survivor) = retention.get(&format!("{id}.{owner}")) else {
                break;
            };
            owner = survivor;
        }
        let module = (!owner.is_empty()).then_some(owner.as_str());
        if record.content_id.is_some()
            || !kind_matches(conn, &id, "pdf")?
            || record.size < 0
            || file_gone(conn, &id)?
        {
            continue;
        }
        if modules.get(owner).is_some_and(|m| m.deleted) {
            if ownership {
                // The previous local materialization can have a different
                // owner when a concurrent move targeted the deleted module.
                conn.execute("delete from documents where id=?1", [&id])
                    .map_err(db_err)?;
                conn.execute(
                    "update files set module_id=?2 where id=?1 and file_type='application/pdf' and module_id<>?2",
                    params![id, owner],
                ).map_err(db_err)?;
            }
            continue;
        }
        if module.is_some() && !module_exists(conn, owner)? {
            continue;
        }
        // Released clients already publish a metadata owner change when a
        // surviving worksheet retains a PDF from a deleted module.
        let previous_owner: Option<String> = conn
            .query_row(
                "select module_id from documents where id=?1",
                [&id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?
            .flatten();
        let update_owner = ownership
            || previous_owner
                .as_ref()
                .and_then(|owner| modules.get(owner))
                .is_some_and(|owner| owner.deleted);
        conn.execute(
            "insert into documents(id,module_id,name,size,created_at,content_id,published_id,published_size) values (?1,?2,?3,?4,?5,?1,?1,?4)
             on conflict(id) do update set name=excluded.name,size=excluded.size,
             module_id=case when ?6 then excluded.module_id else documents.module_id end",
            params![
                id,
                module,
                record.name,
                record.size,
                record.created_at,
                update_owner
            ],
        )
        .map_err(db_err)?;
        if update_owner {
            conn.execute(
                "update files set module_id=?2 where id=?1 and file_type='application/pdf' and module_id<>?2",
                params![id, owner],
            ).map_err(db_err)?;
        }
    }
    for editable in EDITABLE_KINDS {
        for (id, json) in string_entries(doc, editable.vault_map) {
            if blocked.contains(&id) || !kind_matches(conn, &id, editable.kind)? {
                continue;
            }
            let Ok(mut record) = serde_json::from_str::<DocumentMetadata>(&json) else {
                continue;
            };
            record
                .history
                .retain(|id| uuid::Uuid::parse_str(id).is_ok());
            record.history.truncate(20);
            let Some(asset) = record.content_id.as_deref() else {
                continue;
            };
            let owner = owners.get(&id).unwrap_or(&record.module);
            let module = (!owner.is_empty()).then_some(owner.as_str());
            if uuid::Uuid::parse_str(&id).is_err()
                || uuid::Uuid::parse_str(asset).is_err()
                || record.size < 0
                || (module.is_some() && !module_exists(conn, owner)?)
                || modules.get(owner).is_some_and(|m| m.deleted)
            {
                continue;
            }
            let local: Option<(String, Option<String>, bool, bool, String)> = conn
            .query_row(
                "select content_id,published_id,dirty,published_local,history from documents where id=?1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(db_err)?;
            let mut preserved = None;
            let mut replaced = None;
            if let Some((content, base, dirty, minted, history)) = &local {
                // An ownership move is independent of revision ordering. Apply
                // it even if this device already has a more recent edit.
                crate::documents::set_owner(conn, &id, module)?;
                if base.as_deref() == Some(asset) {
                    conn.execute(
                        "update documents set name=?2 where id=?1",
                        params![id, record.name],
                    )
                    .map_err(db_err)?;
                    continue;
                }
                let history: Vec<String> = serde_json::from_str(history).map_err(db_err)?;
                if history.iter().any(|ancestor| ancestor == asset) {
                    // A causally older vault value must not roll this device back.
                    record_document(conn, &id, false)?;
                    continue;
                }
                let fast_forward = base
                    .as_ref()
                    .is_some_and(|base| record.history.contains(base));
                // Audio is never edited, only trimmed, and every trim is applied
                // again to whichever version wins. A conflicted copy would
                // keep deleted speech.
                if editable.kind == "recording" {
                    replaced = Some(content.clone());
                } else if *dirty || (*minted && !fast_forward) {
                    let copy = preserve_word_conflict(conn, &id, content)?;
                    crate::documents::publish(conn, &copy)?;
                    let replacement: String = conn
                        .query_row(
                            "select published_id from documents where id=?1",
                            [&copy],
                            |r| r.get(0),
                        )
                        .map_err(db_err)?;
                    preserved = base.as_ref().map(|base| (base.clone(), replacement));
                }
            }
            conn.execute("insert into documents(id,module_id,name,size,created_at,kind,content_id,published_id,published_size) values (?1,?2,?3,?4,?5,?8,?6,?6,?4)
            on conflict(id) do update set module_id=excluded.module_id,name=excluded.name,size=excluded.size,fallback_id=case when documents.dirty=0 and exists(select 1 from files where files.id=documents.content_id) then documents.content_id else documents.fallback_id end,content_id=excluded.content_id,published_id=excluded.published_id,published_size=excluded.size,dirty=0,published_local=0,history=?7",
            params![id,module,record.name,record.size,record.created_at,asset,serde_json::to_string(&record.history).map_err(db_err)?,editable.kind]).map_err(db_err)?;
            conn.execute(
                "update documents set history=?2 where id=?1",
                params![id, serde_json::to_string(&record.history).map_err(db_err)?],
            )
            .map_err(db_err)?;
            if let Some((losing, replacement)) = preserved {
                retire_word_asset(conn, &losing, &replacement)?;
            }
            if let Some(old) = replaced {
                conn.execute("update documents set fallback_id=null where id=?1", [&id])
                    .map_err(db_err)?;
                queue_file_delete(conn, &old)?;
            }
            crate::documents::track_asset(conn, &id, asset)?;
            conn.execute(
                "update document_assets set published=1 where content_id=?1",
                [asset],
            )
            .map_err(db_err)?;
        }
    }
    crate::documents::remember_arrivals(conn)
}

pub(crate) fn preserve_word_conflict(
    conn: &Connection,
    id: &str,
    content: &str,
) -> CommandResult<String> {
    if let Some(copy) = conn
        .query_row(
            "select copy_id from word_document_conflicts where original_id=?1 and base_id=?2",
            params![id, content],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?
    {
        return Ok(copy);
    }
    let copy = uuid::Uuid::new_v4().to_string();
    let (name, kind): (String, String) = conn
        .query_row("select name,kind from documents where id=?1", [id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(db_err)?;
    let editable = editable_kind(&kind).ok_or("Document cannot be edited")?;
    let suffix = format!(".{}", editable.extension);
    let stem = if kind == "markdown" {
        crate::documents::markdown_stem(&name).unwrap_or(&name)
    } else if name.to_lowercase().ends_with(&suffix) {
        &name[..name.len() - suffix.len()]
    } else {
        &name
    };
    let name = format!("{stem} (conflicted copy){suffix}");
    conn.execute("insert into documents(id,module_id,name,size,created_at,kind,content_id,published_id,published_size,dirty)
        select ?2,module_id,?3,size,created_at+1,kind,content_id,NULL,NULL,1 from documents where id=?1",params![id,copy,name]).map_err(db_err)?;
    crate::documents::track_asset(conn, &copy, content)?;
    for item in crate::file_folders::read(conn)? {
        if let crate::file_folders::FileFolderItem::Placement {
            id: placed,
            folder_id,
            sort_order,
        } = item
        {
            if placed == id {
                let item = crate::file_folders::FileFolderItem::Placement {
                    id: copy.clone(),
                    folder_id,
                    sort_order,
                };
                crate::file_folders::store(conn, &item)?;
                record_file_folder_item(conn, &item)?;
            }
        }
    }
    conn.execute(
        "insert into word_document_conflicts(original_id,base_id,copy_id,recovery_id) select ?1,?2,?3,content_id from documents where id=?1",
        params![id, content, copy],
    )
    .map_err(db_err)?;
    Ok(copy)
}

fn file_deleted(record: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(record).is_ok_and(|record| record["deleted"] == true)
}

// Publishes images whose owning note changed since the vault last named it,
// e.g. when the owner was deleted and a surviving note took the image over.
// Only images the vault already knows are touched.
pub fn publish_file_owners(conn: &Connection) -> CommandResult<bool> {
    if !is_enabled(conn)? {
        return Ok(false);
    }
    let doc = load_vault(conn)?;
    let known: BTreeMap<String, String> = string_entries(&doc, FILES_MAP).into_iter().collect();
    let local: Vec<(String, String, String)> = {
        let mut stmt = conn
            .prepare("select id, module_id, file_type from files where id not in (select file_id from sync_files_gone)")
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(db_err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(db_err)?
    };
    let changed: Vec<(String, String)> = local
        .into_iter()
        .filter_map(|(id, module_id, file_type)| {
            let record = file_record(&module_id, &file_type);
            known
                .get(&id)
                .is_some_and(|current| !file_deleted(current) && *current != record)
                .then_some((id, record))
        })
        .collect();
    if changed.is_empty() {
        return Ok(false);
    }
    let files = doc.get_or_insert_map(FILES_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        for (id, record) in &changed {
            files.insert(&mut txn, id.as_str(), record.as_str());
        }
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)?;
    Ok(true)
}

fn file_record(module_id: &str, file_type: &str) -> String {
    serde_json::json!({ "module": module_id, "type": file_type }).to_string()
}

// Records a card's state after a review or an undo, with the log row that was
// added or the sync id of the one that was removed.
pub fn record_review(
    conn: &Connection,
    card_id: &str,
    added_log: Option<i64>,
    removed_log: Option<&str>,
) -> CommandResult<bool> {
    let moved = crate::card_moves::involved(conn, card_id)?;
    let enabled = is_enabled(conn)?;
    if !enabled && !moved {
        return Ok(false);
    }
    let (module_id, state): (String, String) = conn
        .query_row(
            &format!(
                "select module_id, {} from cards where id = ?1",
                card_state_json()
            ),
            [card_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_err)?;
    let added = match added_log {
        Some(rowid) => Some(
            conn.query_row(
                &format!(
                    "select sync_id, {} from review_log where id = ?1",
                    log_json()
                ),
                [rowid],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .map_err(db_err)?,
        ),
        None => None,
    };
    if moved {
        crate::card_moves::record(conn, card_id, &state, added.as_ref(), removed_log)?;
        if !enabled {
            return Ok(false);
        }
    }
    let doc_id = review_doc_id(&module_id);
    let doc = load_doc(conn, &doc_id)?;
    let cards = doc.get_or_insert_map(REVIEW_CARDS_MAP);
    let log = doc.get_or_insert_map(REVIEW_LOG_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        cards.insert(&mut txn, card_id, state);
        if let Some((sync_id, row)) = added {
            log.insert(&mut txn, sync_id, row);
        }
        if let Some(sync_id) = removed_log {
            log.insert(&mut txn, sync_id, "");
        }
        txn.encode_update_v1()
    };
    save_doc(conn, &doc_id, &doc)?;
    push_outbox(conn, &doc_id, &update)?;
    Ok(true)
}

/// Records an imported module in one update using the existing review maps.
pub(crate) fn record_imported_reviews<'a>(
    conn: &Connection,
    module_id: &str,
    card_ids: impl Iterator<Item = &'a str>,
    log_ids: &[i64],
) -> CommandResult<()> {
    let mut card_ids = card_ids.peekable();
    if card_ids.peek().is_none() || !is_enabled(conn)? {
        return Ok(());
    }
    let doc_id = review_doc_id(module_id);
    let doc = load_doc(conn, &doc_id)?;
    let cards = doc.get_or_insert_map(REVIEW_CARDS_MAP);
    let logs = doc.get_or_insert_map(REVIEW_LOG_MAP);
    let mut card_state = conn
        .prepare(&format!(
            "select {} from cards where id = ?1",
            card_state_json()
        ))
        .map_err(db_err)?;
    let mut review_log = conn
        .prepare(&format!(
            "select sync_id, {} from review_log where id = ?1",
            log_json()
        ))
        .map_err(db_err)?;
    let update = {
        let mut txn = doc.transact_mut();
        for id in card_ids {
            let state: String = card_state
                .query_row([id], |row| row.get(0))
                .map_err(db_err)?;
            cards.insert(&mut txn, id, state);
        }
        for id in log_ids {
            let (key, value): (String, String) = review_log
                .query_row([id], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(db_err)?;
            logs.insert(&mut txn, key, value);
        }
        txn.encode_update_v1()
    };
    save_doc(conn, &doc_id, &doc)?;
    push_outbox(conn, &doc_id, &update)?;
    Ok(())
}

pub(crate) fn load_doc(conn: &Connection, doc_id: &str) -> CommandResult<Doc> {
    let doc = Doc::new();
    let state: Option<Vec<u8>> = conn
        .query_row(
            "select state from sync_docs where doc = ?1",
            [doc_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    if let Some(state) = state {
        let update = Update::decode_v1(&state).map_err(db_err)?;
        doc.transact_mut().apply_update(update).map_err(db_err)?;
    }
    Ok(doc)
}

fn save_doc(conn: &Connection, doc_id: &str, doc: &Doc) -> CommandResult<()> {
    let state = doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    conn.execute(
        "insert into sync_docs (doc, state) values (?1, ?2)
         on conflict(doc) do update set state = excluded.state",
        params![doc_id, state],
    )
    .map(|_| ())
    .map_err(db_err)
}

// Keep register updates independent of any previous Yjs client clocks. Each
// payload can be applied before older payloads, including across compaction.
pub(crate) fn register_update(map_name: &str, rows: Vec<(String, String)>) -> Vec<u8> {
    let doc = Doc::new();
    let map = doc.get_or_insert_map(map_name);
    let mut txn = doc.transact_mut();
    for (key, value) in rows {
        map.insert(&mut txn, key, value);
    }
    txn.encode_update_v1()
}

pub(crate) fn queue_register_updates(
    conn: &Connection,
    name: &str,
    map_name: &str,
    rows: impl IntoIterator<Item = CommandResult<(String, String)>>,
) -> CommandResult<()> {
    const TARGET_BYTES: usize = 256 * 1024;
    let mut batch = Vec::new();
    let mut size = 0;
    for row in rows {
        let (key, value) = row?;
        let bytes = key.len() + value.len() + 32;
        if size + bytes > TARGET_BYTES && !batch.is_empty() {
            push_outbox(
                conn,
                name,
                &register_update(map_name, std::mem::take(&mut batch)),
            )?;
            size = 0;
        }
        batch.push((key, value));
        size += bytes;
    }
    if !batch.is_empty() {
        push_outbox(conn, name, &register_update(map_name, batch))?;
    }
    Ok(())
}

pub(crate) fn string_entries(doc: &Doc, map_name: &str) -> Vec<(String, String)> {
    let map = doc.get_or_insert_map(map_name);
    let txn = doc.transact();
    map.iter(&txn)
        .filter_map(|(key, value)| match value {
            Out::Any(Any::String(text)) => Some((key.to_string(), text.to_string())),
            _ => {
                eprintln!(
                    "Invalid sync map value {map_name}/{key} (1 skipped row): expected string"
                );
                None
            }
        })
        .collect()
}

// Writes a review document into the card and review log tables. Cards and
// log rows this device does not have yet are skipped; this runs again after
// the note's cards are indexed.
fn apply_review_doc(conn: &Connection, doc: &Doc) -> CommandResult<bool> {
    let mut changed = false;
    for (card_id, state) in string_entries(doc, REVIEW_CARDS_MAP) {
        // A moved card's schedule and log come from its moves.
        if crate::card_moves::involved(conn, &card_id)? {
            continue;
        }
        changed |= conn
            .execute(
                &format!("update cards set {}
                 where id = ?1 and not (
                     reps = json_extract(?2, '$.reps')
                     and coalesce(last_review_at, -1) = coalesce(json_extract(?2, '$.last_review_at'), -1)
                 )", crate::cards::CARD_STATE_FIELDS.iter()
                    .map(|field| format!("{field} = json_extract(?2, '$.{field}')"))
                    .collect::<Vec<_>>().join(", ")),
                params![card_id, state],
            )
            .map_err(db_err)?
            > 0;
    }
    for (sync_id, row) in string_entries(doc, REVIEW_LOG_MAP) {
        if row.is_empty() {
            changed |= conn
                .execute("delete from review_log where sync_id = ?1", [&sync_id])
                .map_err(db_err)?
                > 0;
            continue;
        }
        let Some(card_id) = crate::card_moves::card_of(&row) else {
            continue;
        };
        if !crate::card_moves::involved(conn, &card_id)? {
            changed |= insert_log(conn, &sync_id, &row, &card_id)? > 0;
        }
    }
    Ok(changed)
}

// Adds a synced log row to the card, if this device has the card.
pub(crate) fn insert_log(
    conn: &Connection,
    sync_id: &str,
    row: &str,
    card_id: &str,
) -> CommandResult<usize> {
    conn.execute(
        "insert or ignore into review_log (sync_id, card_id, rating, review_time, duration_ms,
             fsrs_model, state, schedule_status, due_at, last_review_at, stability,
             stability_fast, difficulty, scheduled_days, learning_step)
         select ?1, ?3, json_extract(?2, '$.rating'),
             json_extract(?2, '$.review_time'), json_extract(?2, '$.duration_ms'),
             json_extract(?2, '$.fsrs_model'), json_extract(?2, '$.state'),
             json_extract(?2, '$.schedule_status'), json_extract(?2, '$.due_at'),
             json_extract(?2, '$.last_review_at'), json_extract(?2, '$.stability'),
             json_extract(?2, '$.stability_fast'), json_extract(?2, '$.difficulty'),
             json_extract(?2, '$.scheduled_days'), json_extract(?2, '$.learning_step')
         where exists (select 1 from cards where id = ?3)",
        params![sync_id, row, card_id],
    )
    .map_err(db_err)
}

// After a note's cards were (re)indexed, gives new card rows their synced
// review state.
pub fn apply_reviews(conn: &Connection, module_id: &str) -> CommandResult<()> {
    crate::card_state::project_module(conn, module_id)?;
    let moved = crate::card_moves::cards_in(conn, module_id)?;
    crate::card_moves::materialize(conn, moved)?;
    if !is_enabled(conn)? {
        return Ok(());
    }
    let doc_id = review_doc_id(module_id);
    let exists = conn
        .query_row("select 1 from sync_docs where doc = ?1", [&doc_id], |_| {
            Ok(())
        })
        .optional()
        .map_err(db_err)?
        .is_some();
    if exists {
        let doc = load_doc(conn, &doc_id)?;
        apply_review_doc(conn, &doc)?;
    }
    Ok(())
}

fn get_value<T: rusqlite::types::FromSql>(
    conn: &Connection,
    key: &str,
) -> CommandResult<Option<T>> {
    conn.query_row(
        "select value from sync_state where key = ?1",
        [key],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_err)
}

fn set_value(conn: &Connection, key: &str, value: impl rusqlite::ToSql) -> CommandResult<()> {
    conn.execute(
        "insert into sync_state (key, value) values (?1, ?2)
         on conflict(key) do update set value = excluded.value",
        params![key, value],
    )
    .map(|_| ())
    .map_err(db_err)
}

fn cursor(conn: &Connection) -> CommandResult<i64> {
    Ok(get_value::<i64>(conn, "cursor")?.unwrap_or(0))
}

fn write_sidebar(
    txn: &mut TransactionMut,
    items: &[crate::sidebar::SidebarItem],
) -> CommandResult<()> {
    let map = txn.get_or_insert_map("sidebar");
    for item in items {
        map.insert(
            txn,
            item.id.as_str(),
            serde_json::to_string(item).map_err(db_err)?,
        );
    }
    Ok(())
}

pub(crate) fn record_sidebar(
    conn: &Connection,
    items: &[crate::sidebar::SidebarItem],
) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let doc = load_vault(conn)?;
    let update = {
        let mut txn = doc.transact_mut();
        write_sidebar(&mut txn, items)?;
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)?;
    Ok(())
}

pub(crate) fn record_file_folder_item(
    conn: &Connection,
    item: &crate::file_folders::FileFolderItem,
) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let doc = load_vault(conn)?;
    let map = doc.get_or_insert_map("file_folders");
    let update = {
        let mut txn = doc.transact_mut();
        map.insert(
            &mut txn,
            item.id(),
            serde_json::to_string(item).map_err(db_err)?,
        );
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

const TODOS_MAP: &str = "todos";

// Each key encodes [id, field, seeded]. Seed values provide defaults until
// a save for the same field arrives, even when a device seeds before pulling.
fn todo_key(id: &str, field: &str, seeded: bool) -> String {
    serde_json::json!([id, field, seeded]).to_string()
}

pub(crate) fn record_todo(
    conn: &Connection,
    todo: &crate::todos::Todo,
    before: Option<&crate::todos::Todo>,
) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let before = before
        .map(crate::todos::Todo::fields)
        .transpose()?
        .unwrap_or_default();
    let mut fields = todo.fields()?;
    fields.retain(|field, value| before.get(field) != Some(value));
    if fields.is_empty() {
        return Ok(());
    }
    let doc = load_vault(conn)?;
    let map = doc.get_or_insert_map(TODOS_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        for (field, value) in fields {
            map.insert(
                &mut txn,
                todo_key(&todo.id, &field, false),
                value.to_string(),
            );
        }
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

fn reconcile_todos(conn: &Connection, doc: &Doc) -> CommandResult<bool> {
    let map = doc.get_or_insert_map(TODOS_MAP);
    let txn = doc.transact();
    let mut records = BTreeMap::<String, BTreeMap<String, (bool, Out)>>::new();
    for (key, value) in map.iter(&txn) {
        let Ok((id, field, seeded)) = serde_json::from_str::<(String, String, bool)>(key) else {
            continue;
        };
        let fields = records.entry(id).or_default();
        if !seeded || !fields.contains_key(&field) {
            fields.insert(field, (seeded, value));
        }
    }
    let mut changed = false;
    for (id, fields) in records {
        let fields = fields
            .into_iter()
            .map(|(field, (_, value))| match value {
                Out::Any(Any::String(json)) => {
                    serde_json::from_str(&json).ok().map(|value| (field, value))
                }
                _ => None,
            })
            .collect::<Option<_>>();
        if let Some(todo) = fields.and_then(|fields| crate::todos::Todo::from_fields(id, fields)) {
            changed |= crate::todos::store(conn, &todo)?;
        }
    }
    Ok(changed)
}

const MARKS_MAP: &str = "worksheet-marks";

// Each key encodes [mark, seeded], with the same seed rule as todos.
fn mark_key(key: &str, seeded: bool) -> String {
    serde_json::json!([key, seeded]).to_string()
}

pub(crate) fn record_mark(conn: &Connection, key: &str, data: &str) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let doc = load_vault(conn)?;
    let map = doc.get_or_insert_map(MARKS_MAP);
    let update = {
        let mut txn = doc.transact_mut();
        map.insert(&mut txn, mark_key(key, false), data);
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

fn reconcile_marks(conn: &Connection, doc: &Doc) -> CommandResult<()> {
    let map = doc.get_or_insert_map(MARKS_MAP);
    let txn = doc.transact();
    let mut marks = BTreeMap::<String, (bool, String)>::new();
    for (key, value) in map.iter(&txn) {
        let (Ok((key, seeded)), Out::Any(Any::String(data))) =
            (serde_json::from_str::<(String, bool)>(key), value)
        else {
            continue;
        };
        if !seeded || !marks.contains_key(&key) {
            marks.insert(key, (seeded, data.to_string()));
        }
    }
    for (key, (_, data)) in marks {
        crate::worksheets::marks::store(conn, &key, &data)?;
    }
    Ok(())
}

pub(crate) fn project_cached_marks(conn: &Connection) -> CommandResult<()> {
    reconcile_marks(conn, &load_vault(conn)?)
}

// The full order is one value so concurrent moves converge without mixed ranks.
// Keep it separate from document records that older builds replace on rename.
const DOCUMENT_ORDER_MAP: &str = "document-order";
const DOCUMENT_ORDER_KEY: &str = "ids";
const SEED_DOCUMENT_ORDER: &str = "seed_document_order";

pub(crate) fn record_document_order(conn: &Connection, order: &[String]) -> CommandResult<()> {
    if !is_enabled(conn)? {
        return Ok(());
    }
    let doc = load_vault(conn)?;
    let update = {
        let map = doc.get_or_insert_map(DOCUMENT_ORDER_MAP);
        let mut txn = doc.transact_mut();
        map.insert(
            &mut txn,
            DOCUMENT_ORDER_KEY,
            serde_json::to_string(order).map_err(db_err)?,
        );
        txn.encode_update_v1()
    };
    save_vault(conn, &doc)?;
    push_outbox(conn, VAULT_DOC, &update)
}

pub(crate) fn load_vault(conn: &Connection) -> CommandResult<Doc> {
    let doc = Doc::new();
    if let Some(state) = get_value::<Vec<u8>>(conn, "vault")? {
        let update = Update::decode_v1(&state).map_err(db_err)?;
        doc.transact_mut().apply_update(update).map_err(db_err)?;
    }
    Ok(doc)
}

pub(crate) fn save_vault(conn: &Connection, doc: &Doc) -> CommandResult<()> {
    let state = doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    set_value(conn, "vault", state)
}

#[derive(Debug, Default, PartialEq)]
struct VaultModule {
    name: Option<String>,
    deleted: bool,
}

fn vault_modules(doc: &Doc) -> BTreeMap<String, VaultModule> {
    let map = doc.get_or_insert_map(MODULES_MAP);
    let txn = doc.transact();
    let mut modules: BTreeMap<String, VaultModule> = BTreeMap::new();
    for (key, value) in map.iter(&txn) {
        let Some((id, field)) = key.rsplit_once('.') else {
            continue;
        };
        let module = modules.entry(id.to_string()).or_default();
        match (field, value) {
            ("name", Out::Any(Any::String(name))) => module.name = Some(name.to_string()),
            ("deleted", Out::Any(Any::Bool(true))) => module.deleted = true,
            _ => {}
        }
    }
    modules
}

fn module_exists(conn: &Connection, module_id: &str) -> CommandResult<bool> {
    conn.query_row("select 1 from modules where id = ?1", [module_id], |_| {
        Ok(())
    })
    .optional()
    .map(|row| row.is_some())
    .map_err(db_err)
}

// Brings the local module rows in line with the vault: creates and renames.
// Returns the modules the vault deleted that still exist here; deleting them
// removes files, so the caller does it after committing.
fn reconcile(tx: &Transaction, doc: &Doc) -> CommandResult<(bool, Vec<String>)> {
    let mut changed = false;
    let mut deleted = Vec::new();
    for (id, module) in vault_modules(doc) {
        let local: Option<String> = tx
            .query_row("select name from modules where id = ?1", [&id], |row| {
                row.get(0)
            })
            .optional()
            .map_err(db_err)?;
        if module.deleted {
            if local.is_some() {
                deleted.push(id);
            }
            continue;
        }
        let Some(name) = module.name else { continue };
        match local {
            None => {
                crate::content::module_rows::insert(tx, &id, &name, &[])?;
                changed = true;
            }
            Some(current) if current != name => {
                crate::content::module_rows::rename(tx, &id, &name)?;
                changed = true;
            }
            Some(_) => {}
        }
    }
    {
        let map = doc.get_or_insert_map("sidebar");
        let txn = doc.transact();
        for (id, value) in map.iter(&txn) {
            if let Out::Any(Any::String(json)) = value {
                let item: crate::sidebar::SidebarItem =
                    serde_json::from_str(&json).map_err(db_err)?;
                if item.id != id {
                    return Err("Invalid sidebar entry".into());
                }
                changed |= crate::sidebar::store(tx, &item)?;
            }
        }
    }
    {
        let map = doc.get_or_insert_map("file_folders");
        let txn = doc.transact();
        for (id, value) in map.iter(&txn) {
            if let Out::Any(Any::String(json)) = value {
                let item: crate::file_folders::FileFolderItem =
                    serde_json::from_str(&json).map_err(db_err)?;
                if item.id() != id {
                    return Err("Invalid file folder entry".into());
                }
                changed |= crate::file_folders::store(tx, &item)?;
            }
        }
    }
    changed |= reconcile_todos(tx, doc)?;
    reconcile_marks(tx, doc)?;
    let order = doc.get_or_insert_map(DOCUMENT_ORDER_MAP);
    if let Some(Out::Any(Any::String(data))) = order.get(&doc.transact(), DOCUMENT_ORDER_KEY) {
        match serde_json::from_str::<Vec<String>>(&data) {
            Ok(ids) => crate::documents::store_order(tx, &ids)?,
            Err(error) => eprintln!("Invalid synced document order: {error}"),
        }
    }
    reconcile_documents(tx, doc)?;
    reconcile_recordings(tx, doc)?;
    Ok((changed, deleted))
}

// Queues everything stored locally: the vault (with every module added) and
// each note's snapshot and saved updates.
fn seed(conn: &Connection, scoped_deletes: Option<&[String]>) -> CommandResult<()> {
    require_online_vault(conn)?;
    for id in crate::documents::document_ids(conn)? {
        crate::documents::publish(conn, &id)?;
    }
    conn.execute("delete from sync_outbox", [])
        .map_err(db_err)?;
    let doc = load_vault(conn)?;
    let map = doc.get_or_insert_map(MODULES_MAP);
    let modules: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare("select id, name from modules")
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(db_err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(db_err)?
    };
    {
        let known = vault_modules(&doc);
        let mut txn = doc.transact_mut();
        for (id, name) in &modules {
            let recorded = known.get(id).and_then(|module| module.name.as_deref());
            if recorded != Some(name.as_str()) {
                map.insert(&mut txn, format!("{id}.name"), name.as_str());
            }
        }
    }
    {
        write_sidebar(&mut doc.transact_mut(), &crate::sidebar::read(conn)?)?;
    }
    {
        let file_folders = doc.get_or_insert_map("file_folders");
        let mut txn = doc.transact_mut();
        for item in crate::file_folders::read(conn)? {
            file_folders.insert(
                &mut txn,
                item.id(),
                serde_json::to_string(&item).map_err(db_err)?,
            );
        }
    }
    {
        let todos = doc.get_or_insert_map(TODOS_MAP);
        let mut txn = doc.transact_mut();
        for todo in crate::todos::read(conn)? {
            for (field, value) in todo.fields()? {
                let key = todo_key(&todo.id, &field, true);
                if !todos.contains_key(&txn, &key)
                    && !todos.contains_key(&txn, &todo_key(&todo.id, &field, false))
                {
                    todos.insert(&mut txn, key, value.to_string());
                }
            }
        }
    }
    {
        let marks = doc.get_or_insert_map(MARKS_MAP);
        let mut txn = doc.transact_mut();
        for (key, data) in crate::worksheets::marks::rows(conn)? {
            let seed = mark_key(&key, true);
            if !marks.contains_key(&txn, &seed) && !marks.contains_key(&txn, &mark_key(&key, false))
            {
                marks.insert(&mut txn, seed, data);
            }
        }
    }
    if !crate::documents::read_order(conn)?.is_empty() {
        set_value(conn, SEED_DOCUMENT_ORDER, true)?;
    }
    let files: Vec<(String, String, String)> = {
        // Document PDFs are announced through the documents map. Older
        // worksheets can also reference a PDF stored directly as an asset.
        // An archived document PDF belongs to a module that no longer exists.
        let mut stmt = conn
            .prepare("select id, module_id, file_type from files
                     where id not in (select id from documents)
                       and id not in (select content_id from document_assets)
                       and id not in (select file_id from sync_files_gone)
                       and (not ?1 or id not in (select document_id from pdf_annotation_tombstones))
                       and (file_type <> 'application/pdf' or module_id in (select id from modules))")
            .map_err(db_err)?;
        let rows = stmt
            .query_map([scoped_deletes.is_some()], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(db_err)?;
        rows.collect::<rusqlite::Result<_>>().map_err(db_err)?
    };
    {
        let files_map = doc.get_or_insert_map(FILES_MAP);
        let known: BTreeMap<_, _> = string_entries(&doc, FILES_MAP).into_iter().collect();
        let mut txn = doc.transact_mut();
        for (id, module_id, file_type) in &files {
            if known.get(id).is_some_and(|record| file_deleted(record)) {
                continue;
            }
            files_map.insert(&mut txn, id.as_str(), file_record(module_id, file_type));
        }
    }
    {
        for (id, record) in document_entries(conn)? {
            if file_gone(conn, &id)?
                || (scoped_deletes.is_some() && crate::pdf_annotations::is_retired(conn, &id)?)
            {
                continue;
            }
            let kind: String = conn
                .query_row("select kind from documents where id=?1", [&id], |r| {
                    r.get(0)
                })
                .map_err(db_err)?;
            let map_name = editable_kind(&kind).map_or(DOCUMENTS_MAP, |entry| entry.vault_map);
            let map = doc.get_or_insert_map(map_name);
            map.insert(&mut doc.transact_mut(), id, record);
        }
    }
    {
        let transcripts: Vec<(String, String)> = conn
            .prepare("select document_id,state from recording_transcripts where document_id in (select id from documents)")
            .map_err(db_err)?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(db_err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(db_err)?;
        let map = doc.get_or_insert_map(TRANSCRIPTS_MAP);
        let known: BTreeMap<_, _> = string_entries(&doc, TRANSCRIPTS_MAP).into_iter().collect();
        for (id, state) in transcripts {
            // A transcript already shared wins over an independently made one.
            if !known.contains_key(&id) {
                map.insert(&mut doc.transact_mut(), id, state);
            }
        }
    }
    {
        let cuts: Vec<(String, i64, i64)> = conn
            .prepare("select document_id,start_ms,end_ms from recording_cuts")
            .map_err(db_err)?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(db_err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(db_err)?;
        let map = doc.get_or_insert_map(CUTS_MAP);
        for (id, start, end) in cuts {
            let (key, value) = cut_entry(&id, [start, end])?;
            map.insert(&mut doc.transact_mut(), key, value);
        }
        let audio: Vec<(String, String, String)> = conn
            .prepare("select content_id,document_id,cuts from recording_audio")
            .map_err(db_err)?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(db_err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(db_err)?;
        let map = doc.get_or_insert_map(AUDIO_MAP);
        for (content, id, cuts) in audio {
            let record = CutRecord { id, cuts: serde_json::from_str(&cuts).map_err(db_err)? };
            map.insert(&mut doc.transact_mut(), content, serde_json::to_string(&record).map_err(db_err)?);
        }
        let views: Vec<(String, String)> = conn
            .prepare("select document_id,state from recording_views")
            .map_err(db_err)?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(db_err)?
            .collect::<rusqlite::Result<_>>()
            .map_err(db_err)?;
        let map = doc.get_or_insert_map(VIEWS_MAP);
        for (id, state) in views {
            map.insert(&mut doc.transact_mut(), id, state);
        }
    }
    conn.execute("delete from sync_file_uploads", [])
        .map_err(db_err)?;
    conn.execute(
        "insert into sync_file_uploads (file_id) select id from files
         where id not in (select file_id from sync_files_gone)
           and (not ?1 or id not in (select document_id from pdf_annotation_tombstones))
           and (id not in (select content_id from document_assets) or id in (select published_id from documents))",
        [scoped_deletes.is_some()],
    ).map_err(db_err)?;
    crate::pdf_annotations::seed(conn, &doc, scoped_deletes)?;
    save_vault(conn, &doc)?;
    let state = doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    push_outbox(conn, VAULT_DOC, &state)?;
    conn.execute(
        "insert into sync_outbox (doc, bytes)
         select module_id, state from contents where length(state) > 0",
        [],
    )
    .map_err(db_err)?;
    conn.execute(
        "insert into sync_outbox (doc, bytes)
         select module_id, bytes from contents_updates order by id",
        [],
    )
    .map_err(db_err)?;
    seed_reviews(conn, &modules)?;
    crate::card_state::seed(conn)?;
    crate::study::seed_options(conn)?;
    crate::card_moves::seed(conn)
}

fn seed_reviews(conn: &Connection, modules: &[(String, String)]) -> CommandResult<()> {
    conn.execute(
        "delete from sync_docs where doc like ?1",
        [format!("{REVIEW_PREFIX}%")],
    )
    .map_err(db_err)?;
    conn.execute_batch(
        "update review_log set sync_id = lower(hex(randomblob(16))) where sync_id is null;",
    )
    .map_err(db_err)?;
    for (module_id, _) in modules {
        let states: Vec<(String, String)> = {
            let mut stmt = conn
                .prepare(&format!(
                    "select id, {} from cards
                     where module_id = ?1 and (reps > 0 or last_review_at is not null)",
                    card_state_json()
                ))
                .map_err(db_err)?;
            let rows = stmt
                .query_map([module_id], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(db_err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(db_err)?
        };
        let logs: Vec<(String, String)> = {
            let mut stmt = conn
                .prepare(&format!(
                    "select sync_id, {} from review_log
                     where card_id in (select id from cards where module_id = ?1) order by id",
                    log_json()
                ))
                .map_err(db_err)?;
            let rows = stmt
                .query_map([module_id], |row| Ok((row.get(0)?, row.get(1)?)))
                .map_err(db_err)?;
            rows.collect::<rusqlite::Result<_>>().map_err(db_err)?
        };
        let doc_id = review_doc_id(module_id);
        let doc = Doc::new();
        if states.is_empty() && logs.is_empty() {
            continue;
        }
        let cards = doc.get_or_insert_map(REVIEW_CARDS_MAP);
        let log = doc.get_or_insert_map(REVIEW_LOG_MAP);
        {
            let mut txn = doc.transact_mut();
            for (card_id, state) in states {
                cards.insert(&mut txn, card_id, state);
            }
            for (sync_id, row) in logs {
                log.insert(&mut txn, sync_id, row);
            }
        }
        save_doc(conn, &doc_id, &doc)?;
        let state = doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        push_outbox(conn, &doc_id, &state)?;
    }
    Ok(())
}

fn delete_modules(conn: &mut Connection, files_dir: &Path, ids: &[String]) -> CommandResult<()> {
    let data_dir = files_dir.parent().ok_or("Invalid files directory")?;
    // Recover local drafts before either document tombstones or the module's
    // foreign-key cascade can remove their only bytes.
    for deleted in ids {
        let drafts = conn
            .prepare("select id,content_id,kind from documents where module_id=?1 and dirty=1")
            .map_err(db_err)?
            .query_map([deleted], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(db_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_err)?
            .into_iter()
            .filter(|(_, _, kind)| editable_kind(kind).is_some())
            .map(|(id, content, _)| (id, content))
            .collect::<Vec<_>>();
        if drafts.is_empty() {
            continue;
        }
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let surviving = tx
            .prepare("select id from modules order by id")
            .map_err(db_err)?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_err)?
            .into_iter()
            .find(|id| !ids.contains(id));
        let target = if let Some(id) = surviving {
            id
        } else {
            let name: String = tx
                .query_row("select name from modules where id=?1", [deleted], |r| {
                    r.get(0)
                })
                .map_err(db_err)?;
            let id = uuid::Uuid::new_v4().to_string();
            crate::content::module_rows::insert_local(&tx, &id, &name, &[])?;
            id
        };
        for (id, content) in drafts {
            let copy = preserve_word_conflict(&tx, &id, &content)?;
            tx.execute(
                "update documents set module_id=?2 where id=?1",
                params![copy, target],
            )
            .map_err(db_err)?;
            tx.execute(
                "update files set module_id=?2 where id=?1",
                params![content, target],
            )
            .map_err(db_err)?;
            crate::documents::publish(&tx, &copy)?;
            tx.execute("update documents set dirty=0 where id=?1", [id])
                .map_err(db_err)?;
        }
        tx.commit().map_err(db_err)?;
    }
    for id in permanent_document_deletes(conn, &load_vault(conn)?)? {
        let content: Option<(String, String)> = conn
            .query_row(
                "select content_id,kind from documents where id=?1 and dirty=1",
                [&id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(db_err)?;
        if let Some((content, _)) = content.filter(|(_, kind)| editable_kind(kind).is_some()) {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            let copy = preserve_word_conflict(&tx, &id, &content)?;
            crate::documents::publish(&tx, &copy)?;
            tx.execute("update documents set dirty=0 where id=?1", [&id])
                .map_err(db_err)?;
            tx.commit().map_err(db_err)?;
        }
        crate::documents::remove_local(data_dir, conn, &id)?;
    }
    for id in ids {
        crate::content::delete_remote_module_data(conn, files_dir, id)?;
        conn.execute("delete from sync_docs where doc = ?1", [review_doc_id(id)])
            .map_err(db_err)?;
    }
    Ok(())
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    generation: String,
    pub(crate) account: Option<String>,
    cursor: i64,
    pending: i64,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) offline_preview: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    ownership_fence: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    ownership_quarantined: bool,
}

#[derive(Debug, serde::Serialize)]
pub struct OutboxEntry {
    id: i64,
    pub(crate) doc: String,
    pub(crate) bytes: Vec<u8>,
}

#[derive(Debug, serde::Deserialize)]
pub struct RemoteEntry {
    // Sent by the frontend; the cursor is passed separately.
    pub(crate) seq: i64,
    pub(crate) doc: String,
    pub(crate) bytes: Vec<u8>,
}

impl RemoteEntry {
    pub fn new(seq: i64, doc: String, bytes: Vec<u8>) -> Self {
        Self { seq, doc, bytes }
    }
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteUpdate {
    pub(crate) module_id: String,
    pub(crate) update: ContentUpdate,
}

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    pub(crate) updates: Vec<RemoteUpdate>,
    modules_changed: bool,
    pub deleted: Vec<String>,
    reviews_changed: bool,
    files_changed: bool,
    pub annotations_changed: Vec<String>,
}

pub(crate) fn status(conn: &Connection) -> CommandResult<SyncStatus> {
    if offline_preview(conn)? {
        return Ok(SyncStatus {
            generation: generation(conn)?,
            account: None,
            cursor: 0,
            pending: 0,
            offline_preview: true,
            ownership_fence: None,
            ownership_quarantined: false,
        });
    }
    Ok(SyncStatus {
        generation: generation(conn)?,
        account: get_value(conn, "account")?,
        cursor: cursor(conn)?,
        offline_preview: false,
        ownership_fence: get_value(conn, OWNERSHIP_FENCE)?,
        ownership_quarantined: get_value::<String>(conn, OWNERSHIP_QUARANTINE)?.is_some(),
        pending: conn
            .query_row("select count(*) from sync_outbox", [], |row| row.get(0))
            .map_err(db_err)?,
    })
}

#[derive(serde::Serialize, serde::Deserialize)]
struct AccountIdentity {
    server: String,
    #[serde(rename = "userId")]
    user_id: String,
}
fn account_identity(raw: &str) -> String {
    match serde_json::from_str::<AccountIdentity>(raw) {
        Ok(mut identity) => {
            identity.server = identity.server.trim_end_matches('/').to_owned();
            serde_json::to_string(&identity).unwrap()
        }
        Err(_) => raw.to_owned(), // pre-identity native rows migrate at host startup
    }
}

// Only tombstones recorded in that account's fenced vault can be replayed into
// that account. Local annotation tombstones can also come from v2 cascades.
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct OwnershipReplay {
    account: String,
    fence: String,
    deleted_pdfs: Vec<String>,
    pending_deletes: Vec<String>,
}

impl OwnershipReplay {
    fn matches(&self, account: &str, fence: &str) -> bool {
        self.account == account_identity(account) && self.fence == fence
    }

    fn queue_deletes(&self, conn: &Connection) -> CommandResult<()> {
        for id in &self.pending_deletes {
            queue_file_delete(conn, id)?;
        }
        Ok(())
    }
}

fn detached_ownership(conn: &Connection) -> CommandResult<Vec<OwnershipReplay>> {
    let Some(raw) = get_value::<String>(conn, DETACHED_OWNERSHIP)? else {
        return Ok(Vec::new());
    };
    serde_json::from_str::<Vec<OwnershipReplay>>(&raw)
        .or_else(|_| serde_json::from_str::<OwnershipReplay>(&raw).map(|old| vec![old]))
        .map_err(db_err)
}

fn ownership_replay(conn: &Connection) -> CommandResult<Option<OwnershipReplay>> {
    if let (Some(account), Some(fence)) = (
        get_value::<String>(conn, "account")?,
        get_value::<String>(conn, OWNERSHIP_FENCE)?,
    ) {
        let deleted_pdfs = crate::pdf_annotations::wire_tombstones(&load_vault(conn)?)?;
        let known: HashSet<_> = deleted_pdfs.iter().collect();
        let pending_deletes = conn
            .prepare("select file_id from sync_file_deletes")
            .map_err(db_err)?
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(db_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_err)?
            .into_iter()
            .filter(|id| known.contains(id))
            .collect();
        return Ok(Some(OwnershipReplay {
            account: account_identity(&account),
            fence,
            deleted_pdfs,
            pending_deletes,
        }));
    }
    Ok(detached_ownership(conn)?.pop())
}

// Detached fenced deletions belong to their original account, even when this
// database joins a legacy account that shares an imported PDF ID.
pub(crate) fn legacy_pdf_tombstones(conn: &Connection) -> CommandResult<Vec<String>> {
    let mut ids = crate::pdf_annotations::tombstones(conn)?;
    let detached: HashSet<_> = detached_ownership(conn)?
        .into_iter()
        .flat_map(|replay| replay.deleted_pdfs)
        .collect();
    ids.retain(|id| !detached.contains(id));
    Ok(ids)
}

pub(crate) fn enable(conn: &mut Connection, account: &str) -> CommandResult<()> {
    let tx = conn.transaction().map_err(db_err)?;
    require_online_vault(&tx)?;
    let was_enabled = is_enabled(&tx)?;
    let account = account_identity(account);
    if ownership_mode(&tx)?
        && get_value::<String>(&tx, "account")?.is_some_and(|old| account_identity(&old) != account)
    {
        return Err("Sign out before changing the sync account for a fenced vault".into());
    }
    set_value(&tx, "account", account)?;
    rotate_generation(&tx)?;
    if !was_enabled {
        set_value(&tx, "cursor", 0)?;
        seed(&tx, None)?;
    }
    tx.commit().map_err(db_err)
}

pub(crate) struct RestoreSync {
    account: Option<String>,
    offline_preview: bool,
    fence: Option<String>,
    replay: Option<OwnershipReplay>,
    detached: Vec<OwnershipReplay>,
}

pub(crate) fn restore_sync(conn: &Connection) -> CommandResult<RestoreSync> {
    Ok(RestoreSync {
        account: get_value(conn, "account")?,
        offline_preview: offline_preview(conn)?,
        fence: get_value::<String>(conn, OWNERSHIP_FENCE)?
            .or(get_value(conn, OWNERSHIP_QUARANTINE)?),
        replay: ownership_replay(conn)?,
        detached: detached_ownership(conn)?,
    })
}

/// Restore the snapshot's notes under the live connection and its fence.
pub(crate) fn reconcile_restored_account(
    conn: &mut Connection,
    current: &RestoreSync,
) -> CommandResult<()> {
    if current.offline_preview {
        return lock_offline_preview(conn);
    }
    require_online_vault(conn)?;
    let account = current.account.as_deref();
    let restored = get_value::<String>(conn, "account")?;
    let same = restored.as_deref().map(account_identity) == account.map(account_identity)
        && account.is_some();
    let restored_fence = get_value::<String>(conn, OWNERSHIP_FENCE)?;
    let fence = current
        .fence
        .as_deref()
        .or(restored_fence.as_deref().filter(|_| same));
    let tx = conn.transaction().map_err(db_err)?;
    if !same {
        if fence.is_some() && restored_fence.is_none() && legacy_vault_writes_pending(&tx)? {
            return Err(
                "This backup still has pre-upgrade Files changes or deletes for another account."
                    .into(),
            );
        }
        clear_sync(&tx)?;
    }
    for replay in &current.detached {
        store_detached_ownership(&tx, Some(replay))?;
    }
    rotate_generation(&tx)?;
    let Some(account) = account else {
        store_detached_ownership(&tx, current.replay.as_ref())?;
        return tx.commit().map_err(db_err);
    };
    set_value(&tx, "account", account_identity(account))?;
    store_detached_ownership(&tx, current.replay.as_ref().filter(|_| fence.is_none()))?;
    let replay = current
        .replay
        .as_ref()
        .filter(|replay| fence.is_some_and(|fence| replay.matches(account, fence)));
    let scoped_deletes = fence.map(|_| replay.map_or(&[][..], |r| r.deleted_pdfs.as_slice()));
    if let Some(fence) = fence {
        // Check the original queues before seeding annotations or local state.
        // A blocked same-account snapshot retains those queues for recovery.
        if let Some(error) = prepare_ownership(&tx, fence)? {
            if restored_fence.is_some() {
                return Err(error.into());
            }
            store_detached_ownership(&tx, replay)?;
            return tx.commit().map_err(db_err);
        }
        set_value(&tx, OWNERSHIP_READY, false)?;
    }
    let doc = load_vault(&tx)?;
    // Both restore paths keep the snapshot's SQL rows. Mark pending PDFs
    // deleted in the vault before checking whether their assets are live.
    if let Some(replay) = replay.filter(|r| !r.pending_deletes.is_empty()) {
        let documents = doc.get_or_insert_map(DOCUMENTS_MAP);
        {
            let mut txn = doc.transact_mut();
            for id in &replay.pending_deletes {
                if kind_matches(&tx, id, "pdf")? {
                    documents.insert(&mut txn, id.as_str(), r#"{"deleted":true}"#);
                }
            }
        }
        if !same {
            save_vault(&tx, &doc)?;
        }
    }
    if !same {
        set_value(&tx, "cursor", 0)?;
        seed(&tx, scoped_deletes)?;
    } else {
        crate::pdf_annotations::seed(&tx, &doc, scoped_deletes)?;
        save_vault(&tx, &doc)?;
        let has_history: bool = tx.query_row("select exists(select 1 from pdf_annotations) or exists(select 1 from pdf_annotation_tombstones)", [], |r| r.get(0)).map_err(db_err)?;
        if has_history {
            push_outbox(
                &tx,
                VAULT_DOC,
                &doc.transact()
                    .encode_state_as_update_v1(&StateVector::default()),
            )?;
        }
    }
    if let Some(replay) = replay {
        replay.queue_deletes(&tx)?;
    }
    tx.commit().map_err(db_err)
}

fn store_detached_ownership(
    conn: &Connection,
    replay: Option<&OwnershipReplay>,
) -> CommandResult<()> {
    let Some(replay) = replay else {
        return Ok(());
    };
    let mut saved = detached_ownership(conn)?;
    saved.retain(|old| !old.matches(&replay.account, &replay.fence));
    saved.push(replay.clone());
    set_value(
        conn,
        DETACHED_OWNERSHIP,
        serde_json::to_string(&saved).map_err(db_err)?,
    )
}

fn clear_sync(conn: &Connection) -> CommandResult<()> {
    // Provenance belongs to local deletion records, not the active connection.
    conn.execute("delete from sync_state where key<>?1", [DETACHED_OWNERSHIP])
        .map_err(db_err)?;
    conn.execute_batch(
        "delete from sync_outbox; delete from sync_docs; delete from sync_file_uploads; delete from sync_file_deletes; delete from word_upload_receipts; delete from word_asset_retirements;",
    )
    .map_err(db_err)
}

pub(crate) fn disable(conn: &Connection) -> CommandResult<()> {
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    let replay = ownership_replay(&tx)?;
    clear_sync(&tx)?;
    store_detached_ownership(&tx, replay.as_ref())?;
    rotate_generation(&tx)?;
    tx.commit().map_err(db_err)
}

pub(crate) fn outbox(conn: &Connection, limit_bytes: i64) -> CommandResult<Vec<OutboxEntry>> {
    // Oldest first, stopping once the running total passes the limit, but
    // always at least one entry.
    let mut stmt = conn
        .prepare(
            "select id, doc, bytes from (
                 select id, doc, bytes, sum(length(bytes)) over (order by id) as total
                 from sync_outbox
             ) where total - length(bytes) < ?1 order by id limit 2000",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([limit_bytes], |row| {
            Ok(OutboxEntry {
                id: row.get(0)?,
                doc: row.get(1)?,
                bytes: row.get(2)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

// Older builds relay these fields and documents without projecting them. The saved cursor
// may already cover every update, including on a staged backup restore.
pub(crate) fn project_cached_metadata(conn: &Connection) -> CommandResult<()> {
    let mut stmt = conn
        .prepare("select doc from sync_docs where doc glob 'r-card-state-*' or doc=?1")
        .map_err(db_err)?;
    let names = stmt
        .query_map([crate::study::DOC], |row| row.get::<_, String>(0))
        .map_err(db_err)?;
    for name in names {
        let name = name.map_err(db_err)?;
        apply_register_doc(conn, &name, &load_doc(conn, &name)?)?;
    }
    conn.execute(
        "delete from sync_docs where doc glob 'r-card-state-*' or doc=?1",
        [crate::study::DOC],
    )
    .map_err(db_err)?;
    let vault = load_vault(conn)?;
    crate::study::apply_options(conn, &vault)?;
    reconcile_todos(conn, &vault)?;
    Ok(())
}

fn is_register_doc(name: &str) -> bool {
    name.starts_with(crate::card_state::PREFIX) || name == crate::study::DOC
}

fn apply_register_doc(conn: &Connection, name: &str, doc: &Doc) -> CommandResult<bool> {
    if name == crate::study::DOC {
        crate::study::apply_options(conn, doc)
    } else {
        crate::card_state::apply_doc(conn, name, doc)
    }
}

pub(crate) fn apply_remote(
    conn: &mut Connection,
    files_dir: &Path,
    entries: Vec<RemoteEntry>,
    new_cursor: i64,
) -> CommandResult<ApplyResult> {
    let tx = conn.transaction().map_err(db_err)?;
    if !is_enabled(&tx)? {
        return Err("Sync is off".into());
    }
    let mut result = ApplyResult::default();
    for entry in &entries {
        if entry.seq > new_cursor {
            eprintln!(
                "Sync entry {} sequence {} exceeds batch cursor {new_cursor}",
                entry.doc, entry.seq
            );
        }
    }

    // The vault first, so modules exist before their content is stored.
    let (vault_entries, rest): (Vec<_>, Vec<_>) = entries
        .into_iter()
        .partition(|entry| entry.doc == VAULT_DOC);
    let (review_entries, content_entries): (Vec<_>, Vec<_>) = rest
        .into_iter()
        .partition(|entry| entry.doc.starts_with(REVIEW_PREFIX));
    let doc = load_vault(&tx)?;
    if !vault_entries.is_empty() {
        {
            let mut txn = doc.transact_mut();
            for entry in &vault_entries {
                let update = Update::decode_v1(&entry.bytes).map_err(db_err)?;
                txn.apply_update(update).map_err(db_err)?;
            }
        }
        crate::pdf_annotations::admit_incoming(&load_vault(&tx)?, &doc)?;
        // Remote file tombstones leave local bytes intact: note/card references
        // and undo leases remain authoritative. Normal cleanup reclaims them.
        save_vault(&tx, &doc)?;
        result.reviews_changed |= crate::study::apply_options(&tx, &doc)?;
    }
    let (changed, deleted) = reconcile(&tx, &doc)?;
    result.annotations_changed = crate::pdf_annotations::reconcile(&tx, &doc)?;
    result.modules_changed = changed;
    result.deleted = deleted;
    let vault = vault_modules(&doc);

    let now = chrono::Utc::now().timestamp_millis();
    let mut touched = HashSet::new();
    let mut worksheet_history = BTreeMap::new();
    for entry in content_entries {
        if vault.get(&entry.doc).is_some_and(|module| module.deleted) {
            continue;
        }
        if !module_exists(&tx, &entry.doc)? {
            // Content can arrive before the vault entry that names it, for
            // example after the vault was compacted. The name follows later.
            crate::content::module_rows::insert(&tx, &entry.doc, "Untitled", &[])?;
            result.modules_changed = true;
        }
        if !touched.contains(&entry.doc) {
            if let Ok(before) = crate::worksheets::load(&tx, &entry.doc) {
                if let Ok(Some(bank)) = crate::worksheets::read(&before) {
                    worksheet_history.insert(entry.doc.clone(), bank);
                }
            }
        }
        tx.execute(
            "insert into contents_updates (module_id, bytes, created_at) values (?1, ?2, ?3)",
            params![entry.doc, entry.bytes, now],
        )
        .map_err(db_err)?;
        result.updates.push(RemoteUpdate {
            module_id: entry.doc.clone(),
            update: ContentUpdate {
                id: tx.last_insert_rowid(),
                bytes: entry.bytes,
            },
        });
        touched.insert(entry.doc);
    }
    for (module, old) in worksheet_history {
        let after = crate::worksheets::load(&tx, &module)?;
        match crate::worksheets::read(&after) {
            Ok(Some(new)) => crate::worksheets::preserve_history(&old, &new)?,
            Ok(None) => return Err("Worksheet history cannot be removed".into()),
            Err(_) => {} // Future roots/fields remain opaque and quarantined.
        }
    }
    let (move_entries, review_entries): (Vec<_>, Vec<_>) = review_entries
        .into_iter()
        .partition(|entry| entry.doc.starts_with(crate::card_moves::PREFIX));
    let mut moves: BTreeMap<String, Vec<Vec<u8>>> = BTreeMap::new();
    for entry in move_entries {
        let op = entry.doc[crate::card_moves::PREFIX.len()..].to_string();
        moves.entry(op).or_default().push(entry.bytes);
    }
    let mut moved_cards = HashSet::new();
    let mut received = HashSet::new();
    for (op, updates) in moves {
        received.extend(crate::card_moves::receive(&tx, &op, &updates)?);
    }
    let mut reviews: BTreeMap<String, Vec<RemoteEntry>> = BTreeMap::new();
    for entry in review_entries {
        reviews.entry(entry.doc.clone()).or_default().push(entry);
    }
    for (doc_id, entries) in reviews {
        let module_id = &doc_id[REVIEW_PREFIX.len()..];
        if is_register_doc(&doc_id) {
            for entry in entries {
                let doc = Doc::new();
                doc.transact_mut()
                    .apply_update(Update::decode_v1(&entry.bytes).map_err(db_err)?)
                    .map_err(db_err)?;
                result.reviews_changed |= apply_register_doc(&tx, &doc_id, &doc)?;
            }
            continue;
        }
        if vault.get(module_id).is_some_and(|module| module.deleted) {
            continue;
        }
        let doc = load_doc(&tx, &doc_id)?;
        {
            let mut txn = doc.transact_mut();
            for entry in &entries {
                txn.apply_update(Update::decode_v1(&entry.bytes).map_err(db_err)?)
                    .map_err(db_err)?;
            }
        }
        save_doc(&tx, &doc_id, &doc)?;
        result.reviews_changed |= apply_review_doc(&tx, &doc)?;
        for card in crate::card_moves::cards_in(&tx, module_id)? {
            crate::card_moves::fold(&tx, &card)?;
            moved_cards.insert(card);
        }
    }
    for card in &received {
        crate::card_moves::fold(&tx, card)?;
    }
    moved_cards.extend(received);
    result.reviews_changed |= crate::card_moves::materialize(&tx, moved_cards)?;
    result.files_changed = !vault_entries.is_empty() && !missing_files(&tx)?.is_empty();

    for module_id in &touched {
        crate::asset_refs::publish_current(&tx, module_id)?;
        crate::search::invalidate_indexes(&tx, module_id)?;
    }
    let previous = cursor(&tx)?;
    set_value(&tx, "cursor", previous.max(new_cursor))?;
    tx.commit().map_err(db_err)?;

    delete_modules(conn, files_dir, &result.deleted)?;
    Ok(result)
}

pub(crate) fn snapshot(conn: &Connection, doc_id: &str) -> CommandResult<Option<Vec<u8>>> {
    if doc_id == VAULT_DOC {
        let doc = load_vault(conn)?;
        return Ok(Some(
            doc.transact()
                .encode_state_as_update_v1(&StateVector::default()),
        ));
    }
    if let Some(op) = doc_id.strip_prefix(crate::card_moves::PREFIX) {
        return crate::card_moves::snapshot(conn, op);
    }
    if doc_id == crate::study::DOC {
        return crate::study::snapshot(conn).map(Some);
    }
    if let Some(bucket) = doc_id.strip_prefix(crate::card_state::PREFIX) {
        return crate::card_state::snapshot(conn, bucket);
    }
    if doc_id.starts_with(REVIEW_PREFIX) {
        return conn
            .query_row(
                "select state from sync_docs where doc = ?1",
                [doc_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err);
    }
    let Some(state) = conn
        .query_row(
            "select state from contents where module_id = ?1",
            [doc_id],
            |row| row.get::<_, Vec<u8>>(0),
        )
        .optional()
        .map_err(db_err)?
    else {
        return Ok(None);
    };
    let doc = Doc::new();
    {
        let mut txn = doc.transact_mut();
        if !state.is_empty() {
            txn.apply_update(Update::decode_v1(&state).map_err(db_err)?)
                .map_err(db_err)?;
        }
        let mut stmt = conn
            .prepare("select bytes from contents_updates where module_id = ?1 order by id")
            .map_err(db_err)?;
        let updates = stmt
            .query_map([doc_id], |row| row.get::<_, Vec<u8>>(0))
            .map_err(db_err)?;
        for bytes in updates {
            let bytes = bytes.map_err(db_err)?;
            txn.apply_update(Update::decode_v1(&bytes).map_err(db_err)?)
                .map_err(db_err)?;
        }
    }
    let state = doc
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    Ok(Some(state))
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingFile {
    file_id: String,
    module_id: String,
    file_type: String,
}

// Images other devices added that this one has not downloaded, for modules
// that exist here.
pub(crate) fn missing_files(conn: &Connection) -> CommandResult<Vec<MissingFile>> {
    let doc = load_vault(conn)?;
    let mut missing = Vec::new();
    let deleted_documents = permanent_document_deletes(conn, &doc)?;
    for (file_id, record) in string_entries(&doc, FILES_MAP) {
        if file_gone(conn, &file_id)? || deleted_documents.contains(&file_id) {
            continue;
        }
        let record = match serde_json::from_str::<serde_json::Value>(&record) {
            Ok(record) => record,
            Err(error) => {
                eprintln!("Malformed sync file record {file_id} (1 skipped row): {error}");
                continue;
            }
        };
        if record["deleted"] == true {
            continue;
        }
        let (Some(module_id), Some(file_type)) =
            (record["module"].as_str(), record["type"].as_str())
        else {
            eprintln!("Invalid sync file record {file_id} (1 skipped row): missing module/type");
            continue;
        };
        let have = conn
            .query_row("select 1 from files where id = ?1", [&file_id], |_| Ok(()))
            .optional()
            .map_err(db_err)?
            .is_some();
        if !have && module_exists(conn, module_id)? {
            missing.push(MissingFile {
                file_id,
                module_id: module_id.to_string(),
                file_type: file_type.to_string(),
            });
        }
    }
    // PDFs whose synced metadata arrived before their bytes. Deleted ones have
    // no row, and the documents row cascades with its module.
    let mut stmt = conn
        .prepare(
            "select coalesce(content_id,id), coalesce(module_id, ''),kind from documents d
             where not exists (select 1 from files f where f.id = coalesce(d.content_id,d.id))",
        )
        .map_err(db_err)?;
    let pdfs = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for (file_id, module_id, kind) in pdfs {
        if !file_gone(conn, &file_id)?
            && !deleted_documents.contains(&file_id)
            && !missing.iter().any(|file| file.file_id == file_id)
        {
            missing.push(MissingFile {
                file_id,
                module_id,
                file_type: crate::documents::mime(&kind).into(),
            });
        }
    }
    Ok(missing)
}

fn pending_uploads(conn: &Connection) -> CommandResult<Vec<String>> {
    // A file deleted locally before it was uploaded no longer needs to be.
    conn.execute(
        "delete from sync_file_uploads where file_id not in (select id from files) or file_id in (select file_id from sync_files_gone)",
        [],
    )
    .map_err(db_err)?;
    // Retained bytes must not reupload a remotely tombstoned image.
    let doc = load_vault(conn)?;
    for (id, record) in string_entries(&doc, FILES_MAP) {
        if file_deleted(&record) {
            conn.execute("delete from sync_file_uploads where file_id = ?1", [id])
                .map_err(db_err)?;
        }
    }
    let mut stmt = conn
        .prepare("select file_id from sync_file_uploads")
        .map_err(db_err)?;
    let rows = stmt.query_map([], |row| row.get(0)).map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

fn store_file(
    conn: &Connection,
    files_dir: &std::path::Path,
    file_id: &str,
    module_id: &str,
    file_type: &str,
    bytes: &[u8],
) -> CommandResult<crate::FileType> {
    if file_gone(conn, file_id)? {
        return Err("The file has been deleted".into());
    }
    // A download can finish after reconciliation changes the PDF's owner.
    // Resolve it by ID under the caller's database lock, including when the
    // current document is unassigned. A removed PDF must not resurrect bytes.
    let file_owner = if file_type == "application/pdf" {
        let vault = load_vault(conn)?;
        if permanent_document_deletes(conn, &vault)?.contains(file_id) {
            return Err("The file has been deleted".into());
        }
        let owner = conn
            .query_row(
                "select module_id from documents where id=?1",
                [file_id],
                |row| row.get::<_, Option<String>>(0),
            )
            .optional()
            .map_err(db_err)?;
        if let Some(owner) = owner {
            owner.unwrap_or_default()
        } else {
            // Legacy worksheets also sync PDF assets in the files map
            // without a documents row. Use the current vault owner there.
            let files = vault.get_or_insert_map(FILES_MAP);
            let record = match files.get(&vault.transact(), file_id) {
                Some(Out::Any(Any::String(record))) => {
                    serde_json::from_str::<serde_json::Value>(&record).map_err(db_err)?
                }
                _ => return Err("The PDF no longer exists".into()),
            };
            let owner = record["module"]
                .as_str()
                .ok_or("The PDF no longer exists")?;
            if record["deleted"] == true
                || record["type"] != file_type
                || !module_exists(conn, owner)?
            {
                return Err("The PDF no longer exists".into());
            }
            owner.to_owned()
        }
    } else if let Some(editable) = EDITABLE_KINDS.iter().find(|kind| kind.mime == file_type) {
        if editable.kind == "handwriting" {
            crate::documents::validate_handwriting(bytes)?;
        }
        // A move, including to Unassigned, may have landed during download.
        conn.query_row(
            "select coalesce(module_id,'') from documents where content_id=?1 and kind=?2",
            params![file_id, editable.kind],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?
        .ok_or("The document revision is no longer current")?
    } else {
        if !module_exists(conn, module_id)? {
            return Err("The image's note no longer exists".into());
        }
        module_id.to_owned()
    };
    let data_dir = files_dir.parent().ok_or("Invalid files directory")?;
    let path = crate::files::assets::path(data_dir, file_id)?;
    if !path.is_file() {
        crate::files::assets::write(data_dir, file_id, bytes)?;
    }
    let path_str = path
        .to_str()
        .ok_or("File path is not valid UTF-8")?
        .to_owned();
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    tx.execute(
        "insert or ignore into files (id, module_id, path, file_type) values (?1, ?2, ?3, ?4)",
        params![file_id, file_owner, path_str, file_type],
    )
    .map_err(db_err)?;
    // Downloads can outrun the note update that publishes their references.
    // Keep this lease atomic with the file row, just like local answer uploads.
    if file_type.starts_with("image/") || file_type == "application/vnd.memnoter.drawing+json" {
        crate::asset_refs::retain_worksheet_asset(&tx, module_id, file_id, true)?;
        crate::asset_refs::publish_current(&tx, module_id)?;
    }
    tx.execute(
        "update documents set fallback_id=null where content_id=?1",
        [file_id],
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    crate::documents::cleanup_revisions(data_dir, conn)?;
    Ok(crate::FileType {
        id: file_id.to_string(),
        path: path_str,
        file_type: file_type.to_string(),
    })
}

pub fn sync_status(db: &Db) -> CommandResult<SyncStatus> {
    status(&*db.lock()?)
}

// Turns sync on (seeding the outbox) or replaces the stored account, e.g. a
// renewed token. `account` is the frontend's JSON.
pub fn sync_enable(db: &Db, account: String) -> CommandResult<()> {
    if db
        .data_dir
        .join(crate::worksheets::bank::DEV_MARKER)
        .exists()
    {
        return Err("This development vault cannot sync".into());
    }
    enable(&mut *sync_lock(db)?, &account)
}

pub fn sync_enable_fenced(db: &Db, account: String, fence: String) -> CommandResult<()> {
    if db
        .data_dir
        .join(crate::worksheets::bank::DEV_MARKER)
        .exists()
    {
        return Err("This development vault cannot sync".into());
    }
    let mut conn = sync_lock(db)?;
    let tx = conn.transaction().map_err(db_err)?;
    if is_enabled(&tx)? {
        return Err("Use the existing sync connection to upgrade this vault".into());
    }
    let replay = ownership_replay(&tx)?
        .filter(|replay| replay.matches(&account, &fence))
        .or(detached_ownership(&tx)?
            .into_iter()
            .find(|replay| replay.matches(&account, &fence)));
    if replay.is_none() && !crate::pdf_annotations::tombstones(&tx)?.is_empty() {
        return Err("This local vault has older PDF deletions. Use a fresh vault to join the upgraded account and keep this device's database for recovery.".into());
    }
    if let Some(error) = prepare_ownership(&tx, &fence)? {
        return Err(error.into());
    }
    set_value(&tx, "account", account_identity(&account))?;
    store_detached_ownership(&tx, None)?;
    rotate_generation(&tx)?;
    set_value(&tx, "cursor", 0)?;
    seed(
        &tx,
        Some(
            replay
                .as_ref()
                .map_or(&[][..], |r| r.deleted_pdfs.as_slice()),
        ),
    )?;
    if let Some(replay) = replay {
        replay.queue_deletes(&tx)?;
    }
    tx.commit().map_err(db_err)
}

fn require_ownership_replay_safe(conn: &Connection) -> CommandResult<()> {
    if get_value::<String>(conn, OWNERSHIP_QUARANTINE)?.is_some() {
        return Err(OWNERSHIP_QUEUE_ERROR.into());
    }
    Ok(())
}

pub fn sync_disable(db: &Db) -> CommandResult<()> {
    let conn = sync_lock(db)?;
    require_ownership_replay_safe(&conn)?;
    disable(&conn)
}

pub fn sync_outbox(
    db: &Db,
    limit_bytes: i64,
    generation: String,
) -> CommandResult<Vec<OutboxEntry>> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    // Both clients start draining the outbox after catching up on remote changes.
    if get_value::<bool>(&conn, SEED_DOCUMENT_ORDER)?.unwrap_or(false) {
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let doc = load_vault(&tx)?;
        let map = doc.get_or_insert_map(DOCUMENT_ORDER_MAP);
        if map.get(&doc.transact(), DOCUMENT_ORDER_KEY).is_none() {
            let order = crate::documents::read_order(&tx)?;
            if !order.is_empty() {
                record_document_order(&tx, &order)?;
            }
        }
        tx.execute(
            "delete from sync_state where key = ?1",
            [SEED_DOCUMENT_ORDER],
        )
        .map_err(db_err)?;
        tx.commit().map_err(db_err)?;
    }
    outbox(&conn, limit_bytes)
}

pub fn sync_ack(db: &Db, max_id: i64, generation: String) -> CommandResult<()> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    conn.execute("delete from sync_outbox where id <= ?1", [max_id])
        .map(|_| ())
        .map_err(db_err)
}

pub fn sync_set_cursor(db: &Db, cursor: i64, generation: String) -> CommandResult<()> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    if !is_enabled(&conn)? {
        return Ok(());
    }
    let previous = self::cursor(&conn)?;
    set_value(&conn, "cursor", previous.max(cursor))
}

pub fn sync_apply(
    data_dir: &Path,
    db: &Db,
    entries: Vec<RemoteEntry>,
    cursor: i64,
    generation: String,
) -> CommandResult<ApplyResult> {
    let mut conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    let result = apply_remote(&mut conn, &data_dir.join("files"), entries, cursor)?;
    Ok(result)
}

pub fn sync_snapshot(db: &Db, doc: String, generation: String) -> CommandResult<Option<Vec<u8>>> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    // Avoid expanding oversized snapshots into JSON across the native
    // bridge. An empty buffer skips compaction. None means drop the doc.
    Ok(snapshot(&conn, &doc)?.map(|bytes| {
        if session::snapshot_fits(bytes.len()) {
            bytes
        } else {
            Vec::new()
        }
    }))
}

pub fn sync_missing_files(db: &Db, generation: String) -> CommandResult<Vec<MissingFile>> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    missing_files(&conn)
}

pub fn sync_pending_uploads(db: &Db, generation: String) -> CommandResult<Vec<String>> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    pending_uploads(&conn)
}

// A drained vault outbox proves every queued tombstone is durable on the
// server. This also holds after seed replaces the outbox with a snapshot.
fn pending_deletes(conn: &Connection) -> CommandResult<Vec<String>> {
    if get_value::<String>(conn, OWNERSHIP_QUARANTINE)?.is_some() {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "select file_id from sync_file_deletes where not exists
         (select 1 from sync_outbox where doc = ?1)
         and not exists (select 1 from word_asset_retirements r where r.file_id=sync_file_deletes.file_id
           and not exists(select 1 from word_upload_receipts u where u.file_id=r.replacement_id))",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([VAULT_DOC], |row| row.get(0))
        .map_err(db_err)?;
    let candidates = rows
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(db_err)?;
    let mut ready = Vec::new();
    for file in candidates {
        if !word_asset_live(conn, &file)? {
            ready.push(file);
        }
    }
    Ok(ready)
}

pub fn sync_pending_deletes(db: &Db, generation: String) -> CommandResult<Vec<String>> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    pending_deletes(&conn)
}

pub fn sync_delete_done(db: &Db, file_id: String, generation: String) -> CommandResult<()> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    // A confirmed server deletion also proves an unused replacement will
    // never be uploaded. Its ancestors no longer need that upload receipt.
    tx.execute(
        "delete from word_asset_retirements where replacement_id=?1",
        [&file_id],
    )
    .map_err(db_err)?;
    tx.execute(
        "delete from word_asset_retirements where file_id=?1",
        [&file_id],
    )
    .map_err(db_err)?;
    tx.execute(
        "delete from word_upload_receipts where file_id=?1",
        [&file_id],
    )
    .map_err(db_err)?;
    tx.execute(
        "delete from sync_file_deletes where file_id = ?1",
        [file_id],
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)?;
    crate::documents::cleanup_revisions(&db.data_dir, &conn)
}

pub fn sync_upload_done(db: &Db, file_id: String, generation: String) -> CommandResult<()> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    tx.execute(
        "insert or ignore into word_upload_receipts(file_id) values (?1)",
        [&file_id],
    )
    .map_err(db_err)?;
    tx.execute(
        "delete from sync_file_uploads where file_id = ?1",
        [file_id],
    )
    .map_err(db_err)?;
    tx.commit().map_err(db_err)
}

pub fn sync_store_file(
    data_dir: &Path,
    db: &Db,
    file_id: String,
    module_id: String,
    file_type: String,
    bytes: impl AsRef<[u8]>,
    generation: String,
) -> CommandResult<crate::FileType> {
    let conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    let dir = data_dir.join("files");
    store_file(&conn, &dir, &file_id, &module_id, &file_type, bytes.as_ref())
}

// Finishes deletions the vault asked for, e.g. after a crash between storing
// the vault and removing the module's files.
pub fn sync_reconcile(data_dir: &Path, db: &Db, generation: String) -> CommandResult<ApplyResult> {
    let mut conn = sync_lock(db)?;
    check_generation(&conn, &generation)?;
    require_ownership_replay_safe(&conn)?;
    if !is_enabled(&conn)? {
        return Ok(ApplyResult::default());
    }
    let tx = conn.transaction().map_err(db_err)?;
    let doc = load_vault(&tx)?;
    let (modules_changed, deleted) = reconcile(&tx, &doc)?;
    let annotations_changed = crate::pdf_annotations::reconcile(&tx, &doc)?;
    tx.commit().map_err(db_err)?;
    delete_modules(&mut conn, &data_dir.join("files"), &deleted)?;
    Ok(ApplyResult {
        modules_changed,
        annotations_changed,
        deleted,
        ..ApplyResult::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::content::delete_module_data;
    use yrs::{GetString, Text};

    fn db() -> (std::path::PathBuf, Connection) {
        let dir = std::env::temp_dir().join(format!("notes-sync-{}", uuid::Uuid::new_v4()));
        let db = crate::open_db(&dir).unwrap();
        (dir, db.conn.into_inner().unwrap())
    }

    fn text_update(text: &str) -> Vec<u8> {
        let doc = Doc::new();
        let content = doc.get_or_insert_text("t");
        let mut txn = doc.transact_mut();
        content.insert(&mut txn, 0, text);
        txn.encode_update_v1()
    }

    fn text_of(state: &[u8]) -> String {
        let doc = Doc::new();
        let content = doc.get_or_insert_text("t");
        doc.transact_mut()
            .apply_update(Update::decode_v1(state).unwrap())
            .unwrap();
        let txn = doc.transact();
        content.get_string(&txn)
    }

    fn outbox_docs(conn: &Connection) -> Vec<String> {
        outbox(conn, i64::MAX)
            .unwrap()
            .into_iter()
            .map(|entry| entry.doc)
            .collect()
    }

    // A change made on another device, which has already seen this one's vault.
    fn vault_update_after(conn: &Connection, changes: &[(&str, Any)]) -> Vec<u8> {
        let doc = load_vault(conn).unwrap();
        let map = doc.get_or_insert_map(MODULES_MAP);
        let mut txn = doc.transact_mut();
        for (key, value) in changes {
            map.insert(&mut txn, *key, value.clone());
        }
        txn.encode_update_v1()
    }

    fn vault_update(changes: &[(&str, Any)]) -> Vec<u8> {
        let doc = Doc::new();
        let map = doc.get_or_insert_map(MODULES_MAP);
        let mut txn = doc.transact_mut();
        for (key, value) in changes {
            map.insert(&mut txn, *key, value.clone());
        }
        txn.encode_update_v1()
    }

    #[test]
    fn records_nothing_while_off() {
        let (_dir, conn) = db();
        conn.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X'');")
            .unwrap();
        assert!(!record_update(&conn, "m", &[1]).unwrap());
        assert!(!record_module(&conn, "m", VaultChange::Name("N")).unwrap());
        assert_eq!(status(&conn).unwrap().pending, 0);
    }

    #[test]
    fn register_snapshots_keep_winners_and_clear_markers_without_edit_history() {
        let (dir, mut conn) = db();
        conn.execute("insert into modules (id, name) values ('m', 'M')", [])
            .unwrap();
        conn.execute(
            "insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at)
             values ('card','m','basic','[]','[]',10,0,0)",
            [],
        )
        .unwrap();
        enable(&mut conn, "{}").unwrap();
        let flag = |value| [crate::card_state::Edit::Flag(Some(value))];
        let ids = ["card".to_owned()];
        let shard = {
            let tx = conn.transaction().unwrap();
            crate::card_state::edit_in(&tx, &ids, &flag(1)).unwrap();
            crate::study::save(
                &tx,
                "",
                BTreeMap::from([("newPerDay".into(), serde_json::json!(1))]),
            )
            .unwrap();
            tx.commit().unwrap();
            outbox_docs(&conn)
                .into_iter()
                .find(|name| name.starts_with(crate::card_state::PREFIX))
                .unwrap()
        };
        let stale = snapshot(&conn, &shard).unwrap().unwrap();
        let option_size = snapshot(&conn, crate::study::DOC).unwrap().unwrap().len();
        let tx = conn.transaction().unwrap();
        for i in 2..=101 {
            crate::card_state::edit_in(&tx, &ids, &flag(i % 7)).unwrap();
            crate::study::save(
                &tx,
                "",
                BTreeMap::from([("newPerDay".into(), serde_json::json!(i))]),
            )
            .unwrap();
        }
        crate::card_state::edit_in(&tx, &ids, &flag(0)).unwrap();
        tx.commit().unwrap();
        let latest = snapshot(&conn, &shard).unwrap().unwrap();
        assert!(latest.len() < stale.len() + 24, "{} bytes", latest.len());
        assert!(snapshot(&conn, crate::study::DOC).unwrap().unwrap().len() < option_size + 24);
        crate::delete_module_data(&mut conn, &dir.join("files"), "m").unwrap();
        apply_remote(
            &mut conn,
            &dir.join("files"),
            vec![RemoteEntry {
                seq: 1,
                doc: shard.clone(),
                bytes: stale,
            }],
            1,
        )
        .unwrap();
        // A late move may need the winner, but no active card or tag remains
        // and rejoining with the oldest seed cannot grow or revive the shard.
        assert_eq!(
            conn.query_row("select count(*) from card_metadata", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            conn.query_row("select value from card_state_entries", [], |row| row
                .get::<_, String>(0))
                .unwrap(),
            "0"
        );
        // Random client IDs encode to different lengths, so allow a few bytes.
        let after = snapshot(&conn, &shard).unwrap().unwrap().len();
        assert!(after.abs_diff(latest.len()) <= 4, "{after} bytes");
    }

    #[test]
    fn a_thirty_thousand_card_tag_import_syncs_in_compactable_shards() {
        use crate::card_state::{self, Edit};
        use std::time::Instant;

        let (a_dir, mut a) = db();
        let (b_dir, mut b) = db();
        let fixture = "with recursive n(i) as (values(1) union all select i+1 from n where i<30000)
            insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at)
            select printf('00000000-0000-4000-8000-%012x',i),'m','basic','[]','[]',10,0,0 from n;";
        a.execute("insert into modules(id,name) values ('m','Imported')", [])
            .unwrap();
        a.execute_batch(fixture).unwrap();
        let ids = (1..=30_000)
            .map(|i| format!("00000000-0000-4000-8000-{i:012x}"))
            .collect::<Vec<_>>();
        let tags = serde_json::from_str::<Edit>(
            r#"{"field":"tags","value":{"add":["Biology::Cell", "Exam", "Archived::2024"]}}"#,
        )
        .unwrap();
        let transaction = a.transaction().unwrap();
        card_state::edit_in(&transaction, &ids, &[tags]).unwrap();
        transaction.commit().unwrap();

        let start = Instant::now();
        enable(&mut a, "{}").unwrap();
        let entries = outbox(&a, i64::MAX).unwrap();
        let seed = start.elapsed();
        let mut total = 0;
        let mut largest = 0;
        let mut vault = 0;
        let mut shards = 0;
        for entry in &entries {
            if entry.doc == VAULT_DOC {
                vault = entry.bytes.len();
            } else {
                assert!(entry.doc.starts_with(card_state::PREFIX));
                assert!(session::snapshot_fits(entry.bytes.len()));
                total += entry.bytes.len();
                largest = largest.max(entry.bytes.len());
                shards += 1;
            }
        }
        assert_eq!(shards, 256);
        assert!(vault < 1024);
        enable(&mut b, "{}").unwrap();
        let start = Instant::now();
        let last = entries.last().unwrap().id;
        apply_remote(
            &mut b,
            &b_dir.join("files"),
            entries
                .into_iter()
                .map(|entry| RemoteEntry {
                    doc: entry.doc,
                    bytes: entry.bytes,
                    seq: entry.id,
                })
                .collect(),
            last,
        )
        .unwrap();
        let receive = start.elapsed();
        let start = Instant::now();
        let transaction = b.transaction().unwrap();
        transaction.execute_batch(fixture).unwrap();
        apply_reviews(&transaction, "m").unwrap();
        transaction.commit().unwrap();
        let reindex = start.elapsed();
        let tags: i64 = b
            .query_row("select count(*) from card_tags", [], |r| r.get(0))
            .unwrap();
        assert_eq!(tags, 90_000);
        eprintln!(
            "{shards} shards, {total} B total, {largest} B largest, {vault} B vault; seed {seed:.2?}, apply {receive:.2?}, index/project {reindex:.2?}"
        );
        drop((a, b));
        std::fs::remove_dir_all(a_dir).unwrap();
        std::fs::remove_dir_all(b_dir).unwrap();
    }

    #[test]
    fn enabling_seeds_vault_then_content() {
        let (_dir, mut conn) = db();
        let update = text_update("hello");
        conn.execute("insert into modules (id, name) values ('m', 'Maths')", [])
            .unwrap();
        conn.execute("insert into contents values ('m', X'')", [])
            .unwrap();
        conn.execute(
            "insert into contents_updates (module_id, bytes, created_at) values ('m', ?1, 0)",
            [&update],
        )
        .unwrap();
        enable(&mut conn, "{}").unwrap();
        assert_eq!(outbox_docs(&conn), vec!["vault", "m"]);
        let vault = vault_modules(&load_vault(&conn).unwrap());
        assert_eq!(vault["m"].name.as_deref(), Some("Maths"));

        // Enabling again only replaces the account.
        enable(&mut conn, "{\"token\":1}").unwrap();
        assert_eq!(outbox_docs(&conn).len(), 2);
        assert_eq!(
            status(&conn).unwrap().account.as_deref(),
            Some("{\"token\":1}")
        );

        record_update(&conn, "m", &[9]).unwrap();
        record_module(&conn, "m", VaultChange::Name("Physics")).unwrap();
        assert_eq!(outbox_docs(&conn), vec!["vault", "m", "m", "vault"]);
        assert_eq!(
            vault_modules(&load_vault(&conn).unwrap())["m"]
                .name
                .as_deref(),
            Some("Physics")
        );
    }

    #[test]
    fn outbox_batches_by_size_but_returns_at_least_one() {
        let (_dir, mut conn) = db();
        enable(&mut conn, "{}").unwrap();
        conn.execute("delete from sync_outbox", []).unwrap();
        for _ in 0..3 {
            conn.execute(
                "insert into sync_outbox (doc, bytes) values ('m', zeroblob(100))",
                [],
            )
            .unwrap();
        }
        assert_eq!(outbox(&conn, 10).unwrap().len(), 1);
        assert_eq!(outbox(&conn, 150).unwrap().len(), 2);
        assert_eq!(outbox(&conn, 1000).unwrap().len(), 3);
    }

    #[test]
    fn applies_remote_modules_content_and_cursor_together() {
        let (_dir, mut conn) = db();
        enable(&mut conn, "{}").unwrap();
        let entries = vec![
            RemoteEntry {
                seq: 3,
                doc: "m".into(),
                bytes: text_update("remote text"),
            },
            RemoteEntry {
                seq: 2,
                doc: VAULT_DOC.into(),
                bytes: vault_update(&[("m.name", "From iPad".into())]),
            },
        ];
        let files_dir = Path::new(conn.path().unwrap())
            .parent()
            .unwrap()
            .join("files");
        let result = apply_remote(&mut conn, &files_dir, entries, 3).unwrap();
        assert!(result.modules_changed);
        assert_eq!(result.updates.len(), 1);
        let name: String = conn
            .query_row("select name from modules where id = 'm'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "From iPad");
        assert_eq!(
            text_of(&snapshot(&conn, "m").unwrap().unwrap()),
            "remote text"
        );
        assert_eq!(cursor(&conn).unwrap(), 3);
        // Remote changes are not echoed back to the server.
        assert!(outbox_docs(&conn).iter().all(|doc| doc == VAULT_DOC));

        // The cursor never moves back.
        apply_remote(&mut conn, &files_dir, vec![], 1).unwrap();
        assert_eq!(cursor(&conn).unwrap(), 3);
    }

    #[test]
    fn remote_rename_and_delete() {
        let (_dir, mut conn) = db();
        conn.execute_batch("insert into modules (id, name) values ('m', 'Old'); insert into contents values ('m', X'');")
            .unwrap();
        enable(&mut conn, "{}").unwrap();
        let files_dir = Path::new(conn.path().unwrap())
            .parent()
            .unwrap()
            .join("files");
        let rename = vault_update_after(&conn, &[("m.name", "New".into())]);
        apply_remote(
            &mut conn,
            &files_dir,
            vec![RemoteEntry {
                seq: 1,
                doc: VAULT_DOC.into(),
                bytes: rename,
            }],
            1,
        )
        .unwrap();
        let name: String = conn
            .query_row("select name from modules where id = 'm'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "New");

        let delete = vault_update(&[("m.deleted", true.into())]);
        let files_dir = Path::new(conn.path().unwrap())
            .parent()
            .unwrap()
            .join("files");
        let result = apply_remote(
            &mut conn,
            &files_dir,
            vec![
                RemoteEntry {
                    seq: 2,
                    doc: VAULT_DOC.into(),
                    bytes: delete,
                },
                RemoteEntry {
                    seq: 3,
                    doc: "m".into(),
                    bytes: text_update("late edit"),
                },
            ],
            3,
        )
        .unwrap();
        assert_eq!(result.deleted, vec!["m".to_string()]);
        // Content for a deleted module is ignored.
        assert!(result.updates.is_empty());
    }

    #[test]
    fn content_before_its_vault_entry_creates_a_placeholder() {
        let (_dir, mut conn) = db();
        enable(&mut conn, "{}").unwrap();
        let files_dir = Path::new(conn.path().unwrap())
            .parent()
            .unwrap()
            .join("files");
        apply_remote(
            &mut conn,
            &files_dir,
            vec![RemoteEntry {
                seq: 1,
                doc: "n".into(),
                bytes: text_update("x"),
            }],
            1,
        )
        .unwrap();
        let name: String = conn
            .query_row("select name from modules where id = 'n'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "Untitled");
        let named = vault_update(&[("n.name", "Biology".into())]);
        apply_remote(
            &mut conn,
            &files_dir,
            vec![RemoteEntry {
                seq: 2,
                doc: VAULT_DOC.into(),
                bytes: named,
            }],
            2,
        )
        .unwrap();
        let name: String = conn
            .query_row("select name from modules where id = 'n'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(name, "Biology");
    }

    #[test]
    fn snapshot_merges_state_and_updates() {
        let (_dir, conn) = db();
        let first = text_update("a");
        conn.execute("insert into modules (id, name) values ('m', 'M')", [])
            .unwrap();
        conn.execute("insert into contents values ('m', ?1)", [&first])
            .unwrap();
        // A second, independent insert from another client.
        let second = text_update("b");
        conn.execute(
            "insert into contents_updates (module_id, bytes, created_at) values ('m', ?1, 0)",
            [&second],
        )
        .unwrap();
        let text = text_of(&snapshot(&conn, "m").unwrap().unwrap());
        assert_eq!(text.len(), 2);
        assert!(snapshot(&conn, "missing").unwrap().is_none());
    }

    #[test]
    fn disabling_forgets_everything() {
        let (_dir, mut conn) = db();
        enable(&mut conn, "{}").unwrap();
        disable(&conn).unwrap();
        assert!(!is_enabled(&conn).unwrap());
        assert_eq!(status(&conn).unwrap().pending, 0);
    }

    // Moves everything in `from`'s outbox to `to`, as the server would.
    fn transfer(from: &Connection, to: &mut Connection, seq: &mut i64) -> ApplyResult {
        let entries: Vec<RemoteEntry> = outbox(from, i64::MAX)
            .unwrap()
            .into_iter()
            .filter(|entry| !entry.bytes.is_empty())
            .map(|entry| {
                *seq += 1;
                RemoteEntry {
                    seq: *seq,
                    doc: entry.doc,
                    bytes: entry.bytes,
                }
            })
            .collect();
        from.execute("delete from sync_outbox", []).unwrap();
        apply_remote(
            to,
            &Path::new(to.path().unwrap())
                .parent()
                .unwrap()
                .join("files"),
            entries,
            *seq,
        )
        .unwrap()
    }

    fn module_names(db: &Db) -> Vec<String> {
        crate::modules(db)
            .unwrap()
            .into_iter()
            .map(|module| module.name)
            .collect()
    }

    #[test]
    fn first_sync_keeps_module_creation_order() {
        let sender_dir = std::env::temp_dir().join(format!("module-order-{}", uuid::Uuid::new_v4()));
        let sender = crate::open_db(&sender_dir).unwrap();
        let a = crate::create_module(&sender, "A".into()).unwrap();
        let b = crate::create_module(&sender, "B".into()).unwrap();
        assert!(outbox_docs(&sender.lock().unwrap()).is_empty());
        enable(&mut sender.lock().unwrap(), "{}").unwrap();
        let c = crate::create_module(&sender, "C".into()).unwrap();
        assert_eq!(outbox_docs(&sender.lock().unwrap()), [VAULT_DOC, VAULT_DOC]);

        let (receiver_dir, _) = db();
        let receiver = crate::open_db(&receiver_dir).unwrap();
        enable(&mut receiver.lock().unwrap(), "{}").unwrap();
        transfer(
            &sender.lock().unwrap(),
            &mut receiver.lock().unwrap(),
            &mut 0,
        );

        assert_eq!(module_names(&sender), ["A", "B", "C"]);
        assert_eq!(module_names(&receiver), ["A", "B", "C"]);
        let sidebar = crate::sidebar::sidebar_items(&receiver).unwrap();
        for (index, id) in [a, b, c].into_iter().enumerate() {
            let placement = sidebar.iter().find(|item| item.id == id).unwrap();
            assert_eq!(placement.sort_order, index as i64);
            assert!(placement.name.is_none() && placement.folder_id.is_none());
        }
    }

    #[test]
    fn legacy_vault_keeps_saved_placements_and_orders_unplaced_modules_consistently() {
        let (sender_dir, _) = db();
        let sender = crate::open_db(&sender_dir).unwrap();
        {
            let mut conn = sender.lock().unwrap();
            let tx = conn.transaction().unwrap();
            // Legacy row order differs from the receiver's insertion order.
            for (id, name) in [("z", "C"), ("b", "A"), ("a", "B")] {
                crate::content::module_rows::insert(&tx, id, name, &[]).unwrap();
            }
            tx.commit().unwrap();
        }
        let placement = crate::sidebar::SidebarItem {
            id: "b".into(),
            name: None,
            folder_id: None,
            sort_order: 7,
            collapsed: false,
            deleted: false,
        };
        crate::sidebar::save_sidebar_items(&sender, vec![placement.clone()]).unwrap();
        enable(&mut sender.lock().unwrap(), "{}").unwrap();

        let (receiver_dir, _) = db();
        let receiver = crate::open_db(&receiver_dir).unwrap();
        {
            let mut conn = receiver.lock().unwrap();
            enable(&mut conn, "{}").unwrap();
            conn.execute("delete from sync_outbox", []).unwrap();
            transfer(&sender.lock().unwrap(), &mut conn, &mut 0);
            // Opening sync again on an upgraded device adds no placements.
            enable(&mut conn, "{}").unwrap();
            assert!(outbox_docs(&conn).is_empty());
        }

        assert_eq!(module_names(&sender), ["A", "B", "C"]);
        assert_eq!(module_names(&receiver), ["A", "B", "C"]);
        assert_eq!(
            crate::sidebar::sidebar_items(&sender).unwrap(),
            std::slice::from_ref(&placement)
        );
        assert_eq!(crate::sidebar::sidebar_items(&receiver).unwrap(), [placement]);
    }

    #[test]
    fn new_modules_follow_unplaced_legacy_modules_without_saving_their_placements() {
        let (dir, _) = db();
        let sender = crate::open_db(&dir).unwrap();
        let placed = crate::create_module(&sender, "Placed".into()).unwrap();
        {
            let mut conn = sender.lock().unwrap();
            let tx = conn.transaction().unwrap();
            for (id, name) in [("z", "Legacy Z"), ("a", "Legacy A")] {
                crate::content::module_rows::insert(&tx, id, name, &[]).unwrap();
            }
            tx.commit().unwrap();
            enable(&mut conn, "{}").unwrap();
        }
        assert_eq!(module_names(&sender), ["Placed", "Legacy A", "Legacy Z"]);
        let first = crate::create_module(&sender, "New first".into()).unwrap();
        let second = crate::create_module(&sender, "New second".into()).unwrap();

        let (dir, _) = db();
        let receiver = crate::open_db(&dir).unwrap();
        enable(&mut receiver.lock().unwrap(), "{}").unwrap();
        transfer(
            &sender.lock().unwrap(),
            &mut receiver.lock().unwrap(),
            &mut 0,
        );

        for db in [&sender, &receiver] {
            assert_eq!(
                module_names(db),
                ["Placed", "Legacy A", "Legacy Z", "New first", "New second"]
            );
            let mut items = crate::sidebar::sidebar_items(db).unwrap();
            items.sort_by(|a, b| a.sort_order.cmp(&b.sort_order).then_with(|| a.id.cmp(&b.id)));
            assert_eq!(
                items.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(),
                [placed.as_str(), "a", "z", first.as_str(), second.as_str()]
            );
            let stored = crate::sidebar::read(&db.lock().unwrap()).unwrap();
            assert_eq!(stored.len(), 3);
            assert!(stored.iter().all(|item| item.id != "a" && item.id != "z"));
        }
    }

    fn todo_device() -> (std::path::PathBuf, crate::Core) {
        let dir = std::env::temp_dir().join(format!("todos-{}", uuid::Uuid::new_v4()));
        let core = crate::Core::open(&dir).unwrap();
        (dir, core)
    }

    fn save_todo(core: &crate::Core, todo: &serde_json::Value) {
        crate::dispatch(
            core,
            "save_todo",
            &serde_json::json!({ "todo": todo }).to_string(),
        )
        .unwrap();
    }

    fn todos(core: &crate::Core) -> Vec<serde_json::Value> {
        serde_json::from_str(&crate::dispatch(core, "todos", "{}").unwrap()).unwrap()
    }

    fn transfer_todos(from: &crate::Core, to: &crate::Core, seq: &mut i64) {
        transfer(&from.db.lock().unwrap(), &mut to.db.lock().unwrap(), seq);
    }

    fn merge_todos(a: &crate::Core, b: &crate::Core, reverse: bool, seq: &mut i64) {
        let (first, second) = if reverse { (b, a) } else { (a, b) };
        transfer_todos(first, second, seq);
        transfer_todos(second, first, seq);
        assert_eq!(todos(a), todos(b));
    }

    #[test]
    fn a_recording_syncs_before_its_transcript_and_competing_transcripts_settle() {
        use crate::recordings::{Transcript, TranscriptLine};
        let (a_dir, a) = todo_device();
        let (b_dir, b) = todo_device();
        let id = uuid::Uuid::new_v4().to_string();
        let module = crate::create_module(&a.db, "Analysis".into()).unwrap();
        crate::add_recording(&a_dir, &a.db, id.clone(), Some(module), "Lecture".into(), b"audio".to_vec()).unwrap();
        // Recorded before sync was switched on, so it has to be seeded.
        enable(&mut a.db.lock().unwrap(), "{}").unwrap();
        enable(&mut b.db.lock().unwrap(), "{}").unwrap();
        let mut seq = 0;
        transfer_todos(&a, &b, &mut seq);
        assert_eq!(crate::list_documents(&b_dir, &b.db, None).unwrap()[0].kind, "recording");
        assert_eq!(crate::recording_transcript(&b.db, id.clone()).unwrap(), None);
        std::fs::create_dir_all(b_dir.join("files")).unwrap();
        std::fs::write(b_dir.join("files").join(&id), b"audio").unwrap();
        assert_eq!(crate::untranscribed_recordings(&b_dir, &b.db).unwrap().len(), 1);

        let text = |text: &str| Transcript { lines: vec![TranscriptLine { t: 0, end: 1, text: text.into(), voice: None }], model: "test".into(), ..Default::default() };
        crate::save_recording_transcript(&a.db, &id, &text("from a")).unwrap();
        crate::save_recording_transcript(&b.db, &id, &text("from b")).unwrap();
        transfer_todos(&a, &b, &mut seq);
        transfer_todos(&b, &a, &mut seq);
        let settled = crate::recording_transcript(&a.db, id.clone()).unwrap();
        assert!(settled.is_some());
        assert_eq!(settled, crate::recording_transcript(&b.db, id.clone()).unwrap());

        // A released build reads neither map, so it never lists or drops these.
        let vault = load_vault(&a.db.lock().unwrap()).unwrap();
        assert!(string_entries(&vault, DOCUMENTS_MAP).is_empty());
        assert!(string_entries(&vault, FILES_MAP).is_empty());
        if let Ok(out) = std::env::var("MEMNOTER_WRITE_RELEASE_FIXTURE") {
            std::fs::write(out, snapshot(&a.db.lock().unwrap(), VAULT_DOC).unwrap().unwrap()).unwrap();
        }

        crate::delete_document(&a_dir, &a.db, id.clone()).unwrap();
        transfer_todos(&a, &b, &mut seq);
        assert!(crate::list_documents(&b_dir, &b.db, None).unwrap().is_empty());
        assert!(string_entries(&load_vault(&b.db.lock().unwrap()).unwrap(), TRANSCRIPTS_MAP).is_empty());
    }

    #[test]
    fn a_recording_trimmed_on_two_computers_loses_both_parts_everywhere() {
        use crate::recordings::{Transcript, TranscriptLine};
        let (a_dir, a) = todo_device();
        let (b_dir, b) = todo_device();
        let id = uuid::Uuid::new_v4().to_string();
        enable(&mut a.db.lock().unwrap(), "{}").unwrap();
        enable(&mut b.db.lock().unwrap(), "{}").unwrap();
        crate::add_recording(&a_dir, &a.db, id.clone(), None, "Lecture".into(), b"original".to_vec()).unwrap();
        let line = |t: i64, text: &str| TranscriptLine { t, end: t + 500, text: text.into(), voice: None };
        let old = Transcript { lines: vec![line(0, "keep"), line(1000, "mine"), line(2000, "yours"), line(3000, "end")], model: "test".into(), ..Default::default() };
        crate::save_recording_transcript(&a.db, &id, &old).unwrap();
        let mut seq = 0;
        transfer_todos(&a, &b, &mut seq);
        // Downloads, as the sync client would store them.
        let receive = |core: &crate::Core, dir: &std::path::Path, content: &str, bytes: &[u8]| {
            std::fs::create_dir_all(dir.join("files")).unwrap();
            std::fs::write(dir.join("files").join(content), bytes).unwrap();
            core.db.lock().unwrap().execute("insert or ignore into files(id,module_id,path,file_type) values (?1,'','','audio')", [content]).unwrap();
        };
        receive(&b, &b_dir, &id, b"original");
        let cut = |core: &crate::Core, dir: &std::path::Path, range: [i64; 2], bytes: &[u8]| {
            let audio = crate::recording_audio(dir, &core.db, &id).unwrap().unwrap();
            crate::replace_recording_audio(dir, &core.db, &id, &audio.content_id, bytes.to_vec(), &[range]).unwrap();
        };
        // Both delete a different part before hearing from each other.
        cut(&a, &a_dir, [900, 1600], b"without mine");
        cut(&b, &b_dir, [1900, 2600], b"without yours");
        transfer_todos(&a, &b, &mut seq);
        transfer_todos(&b, &a, &mut seq);
        transfer_todos(&a, &b, &mut seq);
        let words = |core: &crate::Core| crate::recording_transcript(&core.db, id.clone()).unwrap().unwrap()
            .lines.into_iter().map(|line| line.text).collect::<Vec<_>>();
        assert_eq!(words(&a), ["keep", "end"]);
        assert_eq!(words(&b), ["keep", "end"]);
        let content = |core: &crate::Core, dir: &std::path::Path| crate::list_documents(dir, &core.db, None).unwrap()[0].content_id.clone();
        assert_eq!(content(&a, &a_dir), content(&b, &b_dir));
        assert_eq!(crate::list_documents(&a_dir, &a.db, None).unwrap().len(), 1, "no conflicted copy");
        // Whichever audio won still holds the other part, and is trimmed again.
        let winner = content(&a, &a_dir);
        for (core, dir) in [(&a, &a_dir), (&b, &b_dir)] {
            if !dir.join("files").join(&winner).exists() {
                receive(core, dir, &winner, b"one part");
            }
        }
        assert_eq!(crate::recordings_to_cut(&a_dir, &a.db).unwrap(), std::slice::from_ref(&id));
        let missing = crate::recording_audio(&a_dir, &a.db, &id).unwrap().unwrap().missing;
        assert_eq!(missing.len(), 1);
        cut(&a, &a_dir, missing[0], b"neither");
        transfer_todos(&a, &b, &mut seq);
        assert!(crate::recordings_to_cut(&a_dir, &a.db).unwrap().is_empty());
        // A transcript of the original audio arriving late is trimmed too.
        record_entry(&a.db.lock().unwrap(), TRANSCRIPTS_MAP, &id, serde_json::to_string(&old).unwrap()).unwrap();
        transfer_todos(&a, &b, &mut seq);
        assert_eq!(words(&b), ["keep", "end"]);
        // No replaced audio stays on either computer.
        crate::sweep_recording_audio(&b_dir, &b.db).unwrap();
        for dir in [&a_dir, &b_dir] {
            for file in std::fs::read_dir(dir.join("files")).unwrap() {
                let bytes = std::fs::read(file.unwrap().path()).unwrap();
                assert!(bytes == b"neither", "{}", String::from_utf8_lossy(&bytes));
            }
        }
    }

    fn todo_pair() -> (crate::Core, crate::Core) {
        let (_, a) = todo_device();
        let (_, b) = todo_device();
        for core in [&a, &b] {
            enable(&mut core.db.lock().unwrap(), "{}").unwrap();
        }
        (a, b)
    }

    #[test]
    fn todo_fields_and_card_state_survive_reseed_and_sync_snapshots() {
        let (_dir, a) = todo_device();
        let (_dir, b) = todo_device();
        let todo = serde_json::json!({
            "id": "plan.for.card", "title": "Review the flagged card", "created_at": 1, "deleted": false
        });
        for core in [&a, &b] {
            core.db
                .lock()
                .unwrap()
                .execute_batch(
                    "insert into modules (id, name) values ('m', 'History');
                 insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at)
                 values ('card','m','basic','[]','[]',10,0,0);",
                )
                .unwrap();
        }
        {
            let mut conn = a.db.lock().unwrap();
            enable(&mut conn, "{}").unwrap();
            let tx = conn.transaction().unwrap();
            crate::card_state::edit_in(
                &tx,
                &["card".to_owned()],
                &[crate::card_state::Edit::Flag(Some(1))],
            )
            .unwrap();
            crate::study::save(
                &tx,
                "",
                BTreeMap::from([("newPerDay".into(), serde_json::json!(7))]),
            )
            .unwrap();
            tx.commit().unwrap();
        }
        save_todo(&a, &todo);

        let snapshots = {
            let mut conn = a.db.lock().unwrap();
            disable(&conn).unwrap();
            assert_eq!(status(&conn).unwrap().pending, 0);
            enable(&mut conn, "{}").unwrap();
            let vault = load_vault(&conn).unwrap();
            let map = vault.get_or_insert_map(TODOS_MAP);
            assert!(map.contains_key(&vault.transact(), r#"["plan.for.card","title",true]"#));
            let card_shard = outbox_docs(&conn)
                .into_iter()
                .find(|doc| doc.starts_with(crate::card_state::PREFIX))
                .unwrap();
            [
                VAULT_DOC.to_owned(),
                card_shard,
                crate::study::DOC.to_owned(),
            ]
            .into_iter()
            .enumerate()
            .map(|(i, doc)| RemoteEntry {
                seq: i as i64 + 1,
                bytes: snapshot(&conn, &doc).unwrap().unwrap(),
                doc,
            })
            .collect()
        };
        {
            let mut conn = b.db.lock().unwrap();
            enable(&mut conn, "{}").unwrap();
            apply_remote(&mut conn, &b.data_dir().join("files"), snapshots, 3).unwrap();
            let flag: i64 = conn
                .query_row(
                    "select flag from card_metadata where card_id='card'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(flag, 1);
        }
        assert_eq!(todos(&b), vec![todo]);
        let options: serde_json::Value =
            serde_json::from_str(&crate::dispatch(&b, "study_options", "{}").unwrap()).unwrap();
        assert_eq!(options["global"]["newPerDay"], 7);
    }

    #[test]
    fn todos_merge_independent_offline_fields_in_both_orders() {
        use serde_json::json;

        let original = json!({
            "id": "todo.with.dots", "title": "Original", "created_at": 1, "deleted": false,
            "due_on": "2026-12-26"
        });
        for (left, right, expected) in [
            (
                json!({"title": "Renamed"}),
                json!({"completed_at": 3}),
                json!({"title": "Renamed", "completed_at": 3}),
            ),
            (
                json!({"due_on": "2026-12-27"}),
                json!({"module_id": "m"}),
                json!({"due_on": "2026-12-27", "module_id": "m"}),
            ),
            (
                json!({"deleted": true}),
                json!({"title": "Edited while deleted"}),
                json!({"deleted": true, "title": "Edited while deleted"}),
            ),
            (
                json!({"due_on": null, "completed_at": null}),
                json!({"title": "Cleared"}),
                json!({"due_on": null, "completed_at": null, "title": "Cleared"}),
            ),
            (
                json!({"future.field": {"text": "survives"}}),
                json!({"title": "Future"}),
                json!({"future.field": {"text": "survives"}, "title": "Future"}),
            ),
        ] {
            for reverse in [false, true] {
                let (a, b) = todo_pair();
                let mut seq = 0;
                let mut original = original.clone();
                if left.get("completed_at") == Some(&serde_json::Value::Null) {
                    original["completed_at"] = json!(2);
                }
                save_todo(&a, &original);
                transfer_todos(&a, &b, &mut seq);
                let with = |changes: &serde_json::Value| {
                    let mut todo = original.clone();
                    for (field, value) in changes.as_object().unwrap() {
                        if value.is_null() {
                            todo.as_object_mut().unwrap().remove(field);
                        } else {
                            todo[field] = value.clone();
                        }
                    }
                    todo
                };
                save_todo(&a, &with(&left));
                save_todo(&b, &with(&right));
                merge_todos(&a, &b, reverse, &mut seq);
                let mut merged = with(&expected);
                assert_eq!(todos(&a), vec![merged.clone()]);
                if merged["deleted"] == true {
                    merged["deleted"] = json!(false);
                    save_todo(&b, &merged);
                    transfer_todos(&b, &a, &mut seq);
                    assert_eq!(todos(&a), vec![merged]);
                }
            }
        }
    }

    #[test]
    fn todo_same_field_converges_in_both_orders_and_accepts_a_later_write() {
        use serde_json::json;

        for reverse in [false, true] {
            let (a, b) = todo_pair();
            let mut seq = 0;
            let mut todo =
                json!({"id": "todo", "title": "Original", "created_at": 1, "deleted": false});
            save_todo(&a, &todo);
            transfer_todos(&a, &b, &mut seq);
            todo["title"] = json!("Left");
            save_todo(&a, &todo);
            todo["title"] = json!("Right");
            save_todo(&b, &todo);
            merge_todos(&a, &b, reverse, &mut seq);
            assert!(matches!(
                todos(&a)[0]["title"].as_str(),
                Some("Left" | "Right")
            ));

            todo["title"] = json!("After merge");
            save_todo(&a, &todo);
            transfer_todos(&a, &b, &mut seq);
            assert_eq!(todos(&b), vec![todo]);
        }
    }

    #[test]
    fn incomplete_and_unreadable_todos_do_not_block_other_vault_data() {
        use serde_json::json;

        for reverse in [false, true] {
            let (a, b) = todo_pair();
            let mut seq = 0;
            let first = json!({"id": "first", "title": "First", "created_at": 1, "deleted": false});
            save_todo(&b, &first);
            let inject = |fields: &[(&str, &str, &str)]| {
                let conn = a.db.lock().unwrap();
                let doc = load_vault(&conn).unwrap();
                let map = doc.get_or_insert_map(TODOS_MAP);
                let update = {
                    let mut txn = doc.transact_mut();
                    for &(id, field, value) in fields {
                        map.insert(&mut txn, todo_key(id, field, false), value);
                    }
                    txn.encode_update_v1()
                };
                save_vault(&conn, &doc).unwrap();
                push_outbox(&conn, VAULT_DOC, &update).unwrap();
            };
            inject(&[("second", "title", "\"Second\""), ("bad", "title", "{")]);
            crate::create_module(&a.db, "Available".into()).unwrap();
            merge_todos(&a, &b, reverse, &mut seq);
            assert_eq!(todos(&b), vec![first.clone()]);
            let conn = b.db.lock().unwrap();
            assert!(vault_modules(&load_vault(&conn).unwrap())
                .values()
                .any(|module| module.name.as_deref() == Some("Available")));
            drop(conn);

            inject(&[
                ("second", "created_at", "1"),
                ("second", "deleted", "false"),
            ]);
            transfer_todos(&a, &b, &mut seq);
            assert_eq!(
                todos(&b),
                vec![
                    first,
                    json!({"id": "second", "title": "Second", "created_at": 1, "deleted": false})
                ]
            );
        }
    }

    #[test]
    fn todo_patches_preserve_other_fields_and_skip_stale_history() {
        use serde_json::json;

        let (_a_dir, a) = todo_device();
        let (_b_dir, b) = todo_device();
        for core in [&a, &b] {
            enable(&mut core.db.lock().unwrap(), "{}").unwrap();
        }
        let mut seq = 0;
        let mut todo = json!({
            "id": "todo", "title": "Original", "created_at": 1, "deleted": false,
            "module_id": "assigned-module",
            "source": { "type": "pdf", "document_id": "pdf", "module_id": "owner-module", "page": 2, "label": "PDF, page 2", "future_source_field": 7 },
            "future_field": { "text": "survives" },
        });
        let patch = |core, change, expected| {
            crate::dispatch(
                core,
                "save_todo",
                &json!({
                    "patch": { "id": "todo", "change": change, "expected": expected }
                })
                .to_string(),
            )
            .unwrap()
        };
        save_todo(&a, &todo);
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);

        assert_eq!(
            patch(
                &a,
                json!({"title": "Renamed in another window"}),
                json!(null)
            ),
            "true"
        );
        assert_eq!(patch(&a, json!({"completed_at": 2}), json!(null)), "true");
        todo["title"] = json!("Renamed in another window");
        todo["completed_at"] = json!(2);
        assert_eq!(todos(&a), vec![todo.clone()]);
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        assert_eq!(todos(&b), vec![todo.clone()]);

        assert_eq!(
            patch(&b, json!({"title": "Synced title"}), json!(null)),
            "true"
        );
        transfer(&b.db.lock().unwrap(), &mut a.db.lock().unwrap(), &mut seq);
        assert_eq!(
            patch(
                &a,
                json!({"title": "Original"}),
                json!({"title": "Renamed in another window"})
            ),
            "false"
        );
        assert_eq!(
            patch(
                &a,
                json!({"title": "Renamed in another window"}),
                json!({"title": "Original"})
            ),
            "false"
        );
        assert_eq!(
            patch(
                &a,
                json!({"completed_at": null}),
                json!({"completed_at": 2})
            ),
            "true"
        );
        todo["title"] = json!("Synced title");
        todo.as_object_mut().unwrap().remove("completed_at");
        assert_eq!(todos(&a), vec![todo.clone()]);
        transfer_todos(&a, &b, &mut seq);
        assert_eq!(todos(&b), vec![todo.clone()]);
        assert_eq!(
            patch(
                &a,
                json!({"completed_at": 2}),
                json!({"completed_at": null})
            ),
            "true"
        );
        todo["completed_at"] = json!(2);
        transfer_todos(&a, &b, &mut seq);
        assert_eq!(todos(&b), vec![todo]);
    }

    #[test]
    fn independently_seeded_todos_converge_and_joining_keeps_remote_edits() {
        use serde_json::json;

        for reverse in [false, true] {
            let (_, a) = todo_device();
            let (_, b) = todo_device();
            let original = json!({
                "id": "before-sync", "title": "Read chapter 3", "created_at": 1,
                "due_on": "2026-12-26", "deleted": false
            });
            let mut stale = original.clone();
            stale["module_id"] = json!("local-module");
            save_todo(&a, &original);
            save_todo(&b, &stale);
            assert!(outbox(&a.db.lock().unwrap(), i64::MAX).unwrap().is_empty());
            enable(&mut a.db.lock().unwrap(), "{}").unwrap();

            let mut edited = original.clone();
            edited["title"] = json!("Read chapter 4");
            edited.as_object_mut().unwrap().remove("due_on");
            save_todo(&a, &edited);
            enable(&mut b.db.lock().unwrap(), "{}").unwrap();
            let mut seq = 0;
            merge_todos(&a, &b, reverse, &mut seq);
            let mut expected = todos(&a)[0].clone();
            assert!(expected["module_id"].is_null() || expected["module_id"] == "local-module");
            expected.as_object_mut().unwrap().remove("module_id");
            assert_eq!(expected, edited);
        }
    }

    #[test]
    fn pdf_deletions_wait_for_vault_ack_and_remote_cleanup_does_not_queue_deletes() {
        for module_deletion in [false, true] {
            let a_dir = std::env::temp_dir().join(format!("pdf-delete-{}", uuid::Uuid::new_v4()));
            let a = crate::Core::open(&a_dir).unwrap();
            let module = crate::create_module(&a.db, "PDFs".into()).unwrap();
            enable(&mut a.db.lock().unwrap(), "{}").unwrap();
            let mut ids = Vec::new();
            for name in ["First.pdf", "Second.pdf"] {
                ids.push(
                    crate::add_document_bytes(
                        &a_dir,
                        &a.db,
                        Some(module.clone()),
                        name.into(),
                        b"%PDF-1.7".to_vec(),
                    )
                    .unwrap()
                    .id,
                );
            }
            let (b_dir, mut b) = db();
            enable(&mut b, "{}").unwrap();
            let mut seq = 0;
            transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
            b.execute("delete from sync_outbox", []).unwrap();
            for id in &ids {
                store_file(
                    &b,
                    &b_dir.join("files"),
                    id,
                    &module,
                    "application/pdf",
                    b"%PDF-1.7",
                )
                .unwrap();
            }
            // Module deletion must also handle metadata whose file receipt is missing.
            if module_deletion {
                a.db.lock()
                    .unwrap()
                    .execute("delete from files where id=?1", [&ids[1]])
                    .unwrap();
                crate::delete_module(&a_dir, &a.db, module).unwrap();
            } else {
                for id in &ids {
                    crate::delete_document(&a_dir, &a.db, id.clone()).unwrap();
                }
            }
            let conn = a.db.lock().unwrap();
            assert!(pending_deletes(&conn).unwrap().is_empty());
            assert!(pending_uploads(&conn).unwrap().is_empty());
            let vault = load_vault(&conn).unwrap();
            assert!(string_entries(&vault, FILES_MAP).is_empty());
            assert_eq!(deleted_documents(&vault), ids.iter().cloned().collect());
            assert_eq!(
                conn.query_row("select count(*) from sync_file_deletes", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                2
            );
            transfer(&conn, &mut b, &mut seq);
            let mut queued = pending_deletes(&conn).unwrap();
            queued.sort();
            ids.sort();
            assert_eq!(queued, ids);
            assert!(pending_deletes(&b).unwrap().is_empty());
            assert_eq!(
                b.query_row("select count(*) from sync_file_deletes", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                0
            );
            assert!(missing_files(&b).unwrap().is_empty());
            assert!(string_entries(&load_vault(&b).unwrap(), FILES_MAP).is_empty());
            for id in &ids {
                assert!(!b_dir.join("files").join(id).exists());
                assert!(!a_dir.join("files").join(id).exists());
            }
            drop(conn);
            drop(a);
            drop(b);
            std::fs::remove_dir_all(a_dir).unwrap();
            std::fs::remove_dir_all(b_dir).unwrap();
        }
    }

    #[test]
    fn pdf_gone_stops_downloads_without_an_image_tombstone() {
        let a_dir = std::env::temp_dir().join(format!("pdf-gone-{}", uuid::Uuid::new_v4()));
        let a = crate::Core::open(&a_dir).unwrap();
        let module = crate::create_module(&a.db, "PDFs".into()).unwrap();
        let pdf = crate::add_document_bytes(
            &a_dir,
            &a.db,
            Some(module),
            "Book.pdf".into(),
            b"%PDF-1.7".to_vec(),
        )
        .unwrap();
        enable(&mut a.db.lock().unwrap(), "{}").unwrap();
        let (b_dir, mut b) = db();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
        assert_eq!(missing_files(&b).unwrap().len(), 1);
        drop(b);
        let b_db = crate::open_db(&b_dir).unwrap();
        let epoch = generation(&b_db.lock().unwrap()).unwrap();
        sync_file_gone(&b_db, pdf.id.clone(), epoch).unwrap();
        let b = b_db.lock().unwrap();
        assert!(missing_files(&b).unwrap().is_empty());
        seed(&b, None).unwrap();
        assert!(missing_files(&b).unwrap().is_empty());
        assert!(pending_uploads(&b).unwrap().is_empty());
        assert!(string_entries(&load_vault(&b).unwrap(), FILES_MAP).is_empty());
        assert!(deleted_documents(&load_vault(&b).unwrap()).contains(&pdf.id));
        b.execute("delete from sync_outbox", []).unwrap();
        assert!(pending_deletes(&b).unwrap().is_empty());
        drop(b);
        drop(b_db);
        drop(a);
        std::fs::remove_dir_all(a_dir).unwrap();
        std::fs::remove_dir_all(b_dir).unwrap();
    }

    fn word_bytes(text: &str) -> Vec<u8> {
        use std::io::Write;
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn remote_word_deletion_preserves_unpublished_edits() {
        use base64::Engine;
        let a_dir = std::env::temp_dir().join(format!("word-delete-a-{}", uuid::Uuid::new_v4()));
        let b_dir = std::env::temp_dir().join(format!("word-delete-b-{}", uuid::Uuid::new_v4()));
        let a = crate::Core::open(&a_dir).unwrap();
        let b = crate::Core::open(&b_dir).unwrap();
        let module = crate::create_module(&a.db, "Words".into()).unwrap();
        let bytes = word_bytes("original");
        let doc = crate::add_document_bytes(
            &a_dir,
            &a.db,
            Some(module.clone()),
            "Book.docx".into(),
            bytes.clone(),
        )
        .unwrap();
        enable(&mut a.db.lock().unwrap(), "{}").unwrap();
        enable(&mut b.db.lock().unwrap(), "{}").unwrap();
        let mut seq = 0;
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        store_file(
            &b.db.lock().unwrap(),
            &b_dir.join("files"),
            &doc.content_id,
            &module,
            crate::documents::DOCX_MIME,
            &bytes,
        )
        .unwrap();
        let edited = base64::engine::general_purpose::STANDARD.encode(word_bytes("keep my edits"));
        crate::save_document_content(
            &b_dir,
            &b.db,
            doc.id.clone(),
            edited.clone(),
            doc.content_id.clone(),
        )
        .unwrap();
        crate::delete_document(&a_dir, &a.db, doc.id.clone()).unwrap();
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        let copies = crate::list_documents(&b_dir, &b.db, None).unwrap();
        assert_eq!(copies.len(), 1);
        assert_eq!(copies[0].name, "Book (conflicted copy).docx");
        assert_eq!(
            crate::read_document_content(&b_dir, &b.db, copies[0].id.clone())
                .unwrap()
                .base64,
            edited
        );
        drop(a);
        drop(b);
        std::fs::remove_dir_all(a_dir).unwrap();
        std::fs::remove_dir_all(b_dir).unwrap();
    }

    struct WordSafety {
        dirs: Vec<std::path::PathBuf>,
        cores: Vec<crate::Core>,
        module: String,
        id: String,
        seq: i64,
    }
    impl WordSafety {
        fn new() -> Self {
            let dirs: Vec<_> = (0..3)
                .map(|_| std::env::temp_dir().join(format!("word-safety-{}", uuid::Uuid::new_v4())))
                .collect();
            let cores: Vec<_> = dirs
                .iter()
                .map(|dir| crate::Core::open(dir).unwrap())
                .collect();
            let module = crate::create_module(&cores[0].db, "Essay module".into()).unwrap();
            let bytes = word_bytes("base");
            let doc = crate::add_document_bytes(
                &dirs[0],
                &cores[0].db,
                Some(module.clone()),
                "Essay.docx".into(),
                bytes.clone(),
            )
            .unwrap();
            for core in &cores {
                enable(&mut core.db.lock().unwrap(), "{}").unwrap();
            }
            let mut world = Self {
                dirs,
                cores,
                module,
                id: doc.id,
                seq: 0,
            };
            for target in [1, 2] {
                world.send(0, target);
                store_file(
                    &world.cores[target].db.lock().unwrap(),
                    &world.dirs[target].join("files"),
                    &doc.content_id,
                    &world.module,
                    crate::documents::DOCX_MIME,
                    &bytes,
                )
                .unwrap();
            }
            world
        }
        fn send(&mut self, from: usize, to: usize) {
            let bytes = snapshot(&self.cores[from].db.lock().unwrap(), VAULT_DOC)
                .unwrap()
                .unwrap();
            self.seq += 1;
            let epoch = generation(&self.cores[to].db.lock().unwrap()).unwrap();
            sync_apply(
                &self.dirs[to],
                &self.cores[to].db,
                vec![RemoteEntry {
                    seq: self.seq,
                    doc: VAULT_DOC.into(),
                    bytes,
                }],
                self.seq,
                epoch,
            )
            .unwrap();
        }
        fn edit(&self, device: usize, text: &str, publish: bool) -> crate::DocumentRecord {
            let core = &self.cores[device];
            let record = crate::list_documents(&self.dirs[device], &core.db, None)
                .unwrap()
                .into_iter()
                .find(|row| row.id == self.id)
                .unwrap();
            let saved = crate::save_document_content(
                &self.dirs[device],
                &core.db,
                self.id.clone(),
                crate::encode_document_content(&word_bytes(text)),
                record.content_id,
            )
            .unwrap();
            if publish {
                crate::publish_document(&self.dirs[device], &core.db, self.id.clone(), None)
                    .unwrap()
            } else {
                saved
            }
        }
    }
    impl Drop for WordSafety {
        fn drop(&mut self) {
            for dir in &self.dirs {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }

    impl WordSafety {
        fn enable_moves(&self) {
            for core in &self.cores {
                let conn = core.db.lock().unwrap();
                set_value(&conn, OWNERSHIP_FENCE, "test-fence").unwrap();
                set_value(&conn, OWNERSHIP_READY, true).unwrap();
            }
        }

        fn move_to(&self, module_id: Option<String>) {
            crate::place_documents(
                &self.cores[0].db,
                vec![self.id.clone()],
                crate::PlacementTarget {
                    module_id,
                    folder_id: None,
                    anchor: None,
                    after: false,
                },
            )
            .unwrap();
        }
    }

    fn editable_bytes(kind: &str, text: &str) -> Vec<u8> {
        use std::io::Write;
        if kind == "latex" {
            return crate::latex_archive::import("main.tex", text.as_bytes().to_vec()).unwrap();
        }
        if kind == "markdown" {
            return text.as_bytes().to_vec();
        }
        if kind == "handwriting" {
            let manifest = br#"{"version":1,"layout":"whiteboard","paper":"grid","originX":0,"originY":0}"#;
            let mut bytes = b"MNINK001".to_vec();
            bytes.extend_from_slice(&(manifest.len() as u32).to_le_bytes());
            bytes.extend_from_slice(&0_u32.to_le_bytes());
            bytes.extend_from_slice(manifest);
            bytes.extend_from_slice(text.as_bytes());
            return bytes;
        }
        let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        zip.start_file(
            editable_kind(kind).unwrap().zip_entry.unwrap(),
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(text.as_bytes()).unwrap();
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn editable_move_folder_keeps_all_document_kinds_after_source_deletion() {
        use crate::file_folders::{self, FileFolderItem, FolderPlacementTarget};
        let mut w = WordSafety::new();
        w.enable_moves();
        let db = &w.cores[0].db;
        let target = crate::create_module(db, "Destination".into()).unwrap();
        file_folders::save_file_folder_item(
            db,
            FileFolderItem::Folder {
                id: "folder".into(),
                name: "Projects".into(),
                module_id: Some(w.module.clone()),
                parent_id: None,
                sort_order: 0,
                deleted: false,
            },
        )
        .unwrap();
        let mut revisions = Vec::new();
        for kind in EDITABLE_KINDS.iter().filter(|kind| kind.kind != "recording") {
            let doc = crate::add_document_bytes(
                &w.dirs[0],
                db,
                Some(w.module.clone()),
                format!("Document.{}", kind.extension),
                editable_bytes(kind.kind, "base"),
            )
            .unwrap();
            let bytes = crate::encode_document_content(&editable_bytes(kind.kind, "edited"));
            crate::save_document_content(
                &w.dirs[0],
                db,
                doc.id.clone(),
                bytes.clone(),
                doc.content_id,
            )
            .unwrap();
            let published = crate::publish_document(&w.dirs[0], db, doc.id.clone(), None).unwrap();
            file_folders::save_file_folder_item(
                db,
                FileFolderItem::Placement {
                    id: doc.id,
                    folder_id: Some("folder".into()),
                    sort_order: 0,
                },
            )
            .unwrap();
            revisions.push((published, bytes));
        }
        file_folders::place_folder(
            db,
            "folder".into(),
            FolderPlacementTarget {
                module_id: Some(target.clone()),
                parent_id: None,
                anchor: None,
                after: false,
            },
        )
        .unwrap();
        crate::delete_module(&w.dirs[0], db, w.module.clone()).unwrap();
        w.send(0, 1);
        let docs = crate::list_documents(&w.dirs[1], &w.cores[1].db, Some(target)).unwrap();
        for (revision, bytes) in revisions {
            assert!(docs.iter().any(|doc| doc.content_id == revision.content_id));
            assert_eq!(
                crate::read_document_content(&w.dirs[0], &w.cores[0].db, revision.id)
                    .unwrap()
                    .base64,
                bytes
            );
        }
    }

    #[test]
    fn editable_move_protects_revisions_when_old_owner_is_deleted_offline() {
        for legacy in [false, true] {
            let mut w = WordSafety::new();
            w.enable_moves();
            let target = crate::create_module(&w.cores[0].db, "Destination".into()).unwrap();
            let published = w.edit(0, "published", true);
            let draft = w.edit(0, "unpublished", false);
            w.move_to(Some(target.clone()));
            {
                let conn = w.cores[0].db.lock().unwrap();
                for asset in [&published.content_id, &draft.content_id] {
                    assert_eq!(
                        conn.query_row("select module_id from files where id=?1", [asset], |row| {
                            row.get::<_, String>(0)
                        })
                        .unwrap(),
                        target
                    );
                }
                if legacy {
                    // Before the fix, moves left every revision under the old owner.
                    conn.execute("update files set module_id=?1", [&w.module])
                        .unwrap();
                }
            }
            crate::delete_module(&w.dirs[0], &w.cores[0].db, w.module.clone()).unwrap();
            drop(w.cores.remove(0));
            let reopened = crate::Core::open(&w.dirs[0]).unwrap();
            let docs = crate::list_documents(&w.dirs[0], &reopened.db, Some(target)).unwrap();
            assert_eq!(docs.len(), 1);
            assert_eq!(
                crate::read_document_content(&w.dirs[0], &reopened.db, w.id.clone())
                    .unwrap()
                    .base64,
                crate::encode_document_content(&word_bytes("unpublished"))
            );
            assert!(w.dirs[0].join("files").join(published.content_id).is_file());
        }
    }

    #[test]
    fn editable_move_syncs_after_source_deletion_and_supports_unassigned_edits() {
        let mut w = WordSafety::new();
        w.enable_moves();
        let target = crate::create_module(&w.cores[0].db, "Destination".into()).unwrap();
        let revision = w.edit(0, "published", true);
        w.move_to(Some(target.clone()));
        crate::delete_module(&w.dirs[0], &w.cores[0].db, w.module.clone()).unwrap();
        w.send(0, 1);
        let docs = crate::list_documents(&w.dirs[1], &w.cores[1].db, Some(target.clone())).unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].content_id, revision.content_id);
        w.move_to(None);
        w.send(0, 1);
        let docs = crate::list_documents(&w.dirs[1], &w.cores[1].db, None).unwrap();
        assert_eq!(docs[0].module_id, "");
        // The download was queued before the second move.
        store_file(
            &w.cores[1].db.lock().unwrap(),
            &w.dirs[1].join("files"),
            &revision.content_id,
            &target,
            crate::documents::DOCX_MIME,
            &word_bytes("published"),
        )
        .unwrap();
        assert_eq!(
            w.cores[1]
                .db
                .lock()
                .unwrap()
                .query_row(
                    "select module_id from files where id=?1",
                    [&revision.content_id],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
            ""
        );
        let updated = w.edit(1, "unassigned edit", true);
        w.send(1, 2);
        let docs = crate::list_documents(&w.dirs[2], &w.cores[2].db, None).unwrap();
        assert_eq!(docs[0].module_id, "");
        assert_eq!(docs[0].content_id, updated.content_id);
    }

    #[test]
    fn local_publication_receipts_survive_background_sync_but_never_authorize_remote_edits() {
        let mut w = WordSafety::new();
        let core = &w.cores[0];
        let draft = w.edit(0, "first draft", false);
        crate::publish_dirty_documents(&core.db).unwrap();
        let published = crate::list_documents(&w.dirs[0], &core.db, None)
            .unwrap()
            .remove(0);
        assert_ne!(draft.content_id, published.content_id);
        // The live editor has not heard about background publication yet.
        let confirmed = crate::publish_document(
            &w.dirs[0],
            &core.db,
            w.id.clone(),
            Some(draft.content_id.clone()),
        )
        .unwrap();
        assert_eq!(confirmed.content_id, published.content_id);
        // All native bridges share this JSON dispatch, including callers that
        // predate the optional expectedContentId argument.
        let legacy: serde_json::Value = serde_json::from_str(
            &crate::dispatch(
                core,
                "publish_document",
                &serde_json::json!({"id": w.id}).to_string(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(legacy["contentId"], published.content_id);

        let second = crate::save_document_content(
            &w.dirs[0],
            &core.db,
            w.id.clone(),
            crate::encode_document_content(&word_bytes("second draft")),
            draft.content_id.clone(),
        )
        .unwrap();
        assert_eq!(second.id, w.id);
        crate::publish_dirty_documents(&core.db).unwrap();
        let third = crate::save_document_content(
            &w.dirs[0],
            &core.db,
            w.id.clone(),
            crate::encode_document_content(&word_bytes("third draft")),
            second.content_id,
        )
        .unwrap();
        assert_eq!(third.id, w.id);
        let rotated = crate::publish_document(
            &w.dirs[0],
            &core.db,
            w.id.clone(),
            Some(third.content_id.clone()),
        )
        .unwrap();
        assert_ne!(rotated.content_id, third.content_id);
        let fourth = crate::save_document_content(
            &w.dirs[0],
            &core.db,
            w.id.clone(),
            crate::encode_document_content(&word_bytes("fourth draft")),
            rotated.content_id,
        )
        .unwrap();
        crate::publish_dirty_documents(&core.db).unwrap();
        assert_eq!(
            crate::list_documents(&w.dirs[0], &core.db, None)
                .unwrap()
                .len(),
            1
        );
        w.send(0, 1);
        let remote = w.edit(1, "remote revision", true);
        w.send(1, 0);
        let core = &w.cores[0];
        assert!(!crate::list_documents(&w.dirs[0], &core.db, None).unwrap()[0].available);
        assert_eq!(
            crate::dispatch(
                core,
                "publish_document",
                &serde_json::json!({
                    "id": w.id, "expectedContentId": fourth.content_id
                })
                .to_string()
            )
            .unwrap_err()
            .to_string(),
            crate::documents::STALE_DOCUMENT_CONTENT
        );
        assert_eq!(
            crate::save_document_content(
                &w.dirs[0],
                &core.db,
                w.id.clone(),
                crate::encode_document_content(&word_bytes("later typing")),
                fourth.content_id.clone()
            )
            .unwrap_err(),
            crate::documents::STALE_DOCUMENT_CONTENT
        );
        let copy = crate::resolve_document_conflict(
            &w.dirs[0],
            &core.db,
            w.id.clone(),
            crate::encode_document_content(&word_bytes("later typing")),
            fourth.content_id,
        )
        .unwrap();
        assert_ne!(copy.id, w.id);
        let records = crate::list_documents(&w.dirs[0], &core.db, None).unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(
            records.iter().find(|r| r.id == w.id).unwrap().content_id,
            remote.content_id
        );
        assert_eq!(
            crate::read_document_content(&w.dirs[0], &core.db, copy.id)
                .unwrap()
                .base64,
            crate::encode_document_content(&word_bytes("later typing"))
        );
        store_file(
            &core.db.lock().unwrap(),
            &w.dirs[0].join("files"),
            &remote.content_id,
            &w.module,
            crate::documents::DOCX_MIME,
            &word_bytes("remote revision"),
        )
        .unwrap();
        assert_eq!(
            crate::read_document_content(&w.dirs[0], &core.db, w.id.clone())
                .unwrap()
                .base64,
            crate::encode_document_content(&word_bytes("remote revision"))
        );
    }

    #[test]
    fn s1_concurrent_published_words_preserve_exactly_one_loser_in_both_orders_and_three_devices() {
        for reverse in [false, true] {
            let mut w = WordSafety::new();
            let a = w.edit(0, "device A essay", true);
            let b = w.edit(1, "device B essay", true);
            // A third device only downloads A's revision; it must never mint a copy of it.
            w.send(0, 2);
            store_file(
                &w.cores[2].db.lock().unwrap(),
                &w.dirs[2].join("files"),
                &a.content_id,
                &w.module,
                crate::documents::DOCX_MIME,
                &word_bytes("device A essay"),
            )
            .unwrap();
            let (first, second) = if reverse { (1, 0) } else { (0, 1) };
            w.send(first, second);
            w.send(second, first);
            w.send(first, 2);
            w.send(2, second);
            w.send(second, 0);
            w.send(0, 1);
            w.send(1, 2);
            for device in 0..3 {
                let rows =
                    crate::list_documents(&w.dirs[device], &w.cores[device].db, None).unwrap();
                assert_eq!(
                    rows.len(),
                    2,
                    "a published losing essay must survive, with one copy"
                );
                let current = rows.iter().find(|row| row.id == w.id).unwrap();
                assert!([&a.content_id, &b.content_id].contains(&&current.content_id));
                let copies: Vec<_> = rows.iter().filter(|row| row.id != w.id).collect();
                assert_eq!(copies.len(), 1);
                if copies[0].available {
                    let expected = if current.content_id == a.content_id {
                        "device B essay"
                    } else {
                        "device A essay"
                    };
                    assert_eq!(
                        crate::read_document_content(
                            &w.dirs[device],
                            &w.cores[device].db,
                            copies[0].id.clone()
                        )
                        .unwrap()
                        .base64,
                        crate::encode_document_content(&word_bytes(expected))
                    );
                }
            }
            let before = crate::list_documents(&w.dirs[0], &w.cores[0].db, None)
                .unwrap()
                .len();
            w.send(1, 0);
            w.send(2, 0);
            assert_eq!(
                crate::list_documents(&w.dirs[0], &w.cores[0].db, None)
                    .unwrap()
                    .len(),
                before
            );
        }
    }

    #[test]
    fn s1_three_publishing_devices_converge_without_duplicate_copies() {
        for reverse in [false, true] {
            let mut w = WordSafety::new();
            for device in 0..3 {
                w.edit(device, &format!("author {device}"), true);
            }
            let order = if reverse { [2, 1, 0] } else { [0, 1, 2] };
            for _ in 0..3 {
                for from in order {
                    for to in order {
                        if from != to {
                            w.send(from, to);
                        }
                    }
                }
            }
            let mut expected = None;
            let mut recovered = HashSet::new();
            for device in 0..3 {
                let rows =
                    crate::list_documents(&w.dirs[device], &w.cores[device].db, None).unwrap();
                assert_eq!(rows.len(), 3);
                let ids: HashSet<_> = rows.iter().map(|row| row.id.clone()).collect();
                if let Some(expected) = &expected {
                    assert_eq!(&ids, expected);
                } else {
                    expected = Some(ids);
                }
                for row in rows {
                    if row.available {
                        recovered.insert(
                            crate::read_document_content(
                                &w.dirs[device],
                                &w.cores[device].db,
                                row.id,
                            )
                            .unwrap()
                            .base64,
                        );
                    }
                }
            }
            assert_eq!(
                recovered,
                (0..3)
                    .map(
                        |device| crate::encode_document_content(&word_bytes(&format!(
                            "author {device}"
                        )))
                    )
                    .collect()
            );
        }
    }

    #[test]
    fn s1_ancestry_fast_forwards_and_reannounces_descendants_with_bounded_history() {
        let mut w = WordSafety::new();
        let base = string_entries(
            &load_vault(&w.cores[0].db.lock().unwrap()).unwrap(),
            WORD_DOCUMENTS_MAP,
        )[0]
        .1
        .clone();
        let latest = w.edit(0, "descendant", true);
        {
            let conn = w.cores[0].db.lock().unwrap();
            let doc = load_vault(&conn).unwrap();
            doc.get_or_insert_map(WORD_DOCUMENTS_MAP).insert(
                &mut doc.transact_mut(),
                w.id.as_str(),
                base,
            );
            save_vault(&conn, &doc).unwrap();
            reconcile_documents(&conn, &doc).unwrap();
            let announced: DocumentMetadata = serde_json::from_str(
                &string_entries(&load_vault(&conn).unwrap(), WORD_DOCUMENTS_MAP)[0].1,
            )
            .unwrap();
            assert_eq!(
                announced.content_id.as_deref(),
                Some(latest.content_id.as_str())
            );
        }
        w.send(0, 1);
        assert_eq!(
            crate::list_documents(&w.dirs[1], &w.cores[1].db, None)
                .unwrap()
                .len(),
            1
        );
        for version in 0..24 {
            w.edit(0, &format!("revision {version}"), true);
        }
        let conn = w.cores[0].db.lock().unwrap();
        let metadata: DocumentMetadata = serde_json::from_str(
            &string_entries(&load_vault(&conn).unwrap(), WORD_DOCUMENTS_MAP)[0].1,
        )
        .unwrap();
        assert_eq!(metadata.history.len(), 20);
    }

    #[test]
    fn released_vault_roundtrip_leaves_unknown_word_documents_and_history_intact() {
        // v0.1.15 reads the documents/files/modules maps, never wordDocuments.
        let w = WordSafety::new();
        w.edit(0, "with history", true);
        let bytes = snapshot(&w.cores[0].db.lock().unwrap(), VAULT_DOC)
            .unwrap()
            .unwrap();
        let legacy = Doc::new();
        legacy
            .transact_mut()
            .apply_update(Update::decode_v1(&bytes).unwrap())
            .unwrap();
        assert!(string_entries(&legacy, DOCUMENTS_MAP).is_empty());
        assert!(string_entries(&legacy, FILES_MAP).is_empty());
        // Editing a known map and checkpointing preserves roots the reader never opens.
        legacy.get_or_insert_map(MODULES_MAP).insert(
            &mut legacy.transact_mut(),
            "legacy-note.name",
            "Legacy edit",
        );
        let checkpoint = legacy
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        let restored = Doc::new();
        restored
            .transact_mut()
            .apply_update(Update::decode_v1(&checkpoint).unwrap())
            .unwrap();
        assert_eq!(
            string_entries(&restored, WORD_DOCUMENTS_MAP),
            string_entries(
                &load_vault(&w.cores[0].db.lock().unwrap()).unwrap(),
                WORD_DOCUMENTS_MAP
            )
        );
    }

    #[test]
    fn s2_copy_publication_never_retires_the_original_live_asset() {
        let w = WordSafety::new();
        let original = crate::list_documents(&w.dirs[0], &w.cores[0].db, None)
            .unwrap()
            .remove(0);
        let conn = w.cores[0].db.lock().unwrap();
        let copy = preserve_word_conflict(&conn, &w.id, &original.content_id).unwrap();
        crate::documents::publish(&conn, &copy).unwrap();
        queue_file_delete(&conn, &original.content_id).unwrap();
        assert!(!conn
            .query_row(
                "select exists(select 1 from sync_file_deletes where file_id=?1)",
                [original.content_id],
                |r| r.get::<_, bool>(0)
            )
            .unwrap());
    }

    #[test]
    fn s3_remote_module_deletion_recovers_only_unpublished_words_in_a_surviving_module() {
        for survivor in [false, true] {
            let mut w = WordSafety::new();
            let surviving =
                survivor.then(|| crate::create_module(&w.cores[1].db, "Survivor".into()).unwrap());
            let local = w.edit(1, "unpublished essay", false);
            crate::delete_module(&w.dirs[0], &w.cores[0].db, w.module.clone()).unwrap();
            w.send(0, 1);
            let rows = crate::list_documents(&w.dirs[1], &w.cores[1].db, None).unwrap();
            assert_eq!(
                rows.len(),
                1,
                "recover dirty words before their module cascades away"
            );
            assert_ne!(rows[0].id, w.id);
            assert_ne!(rows[0].module_id, w.module);
            if let Some(surviving) = surviving {
                assert_eq!(rows[0].module_id, surviving);
            } else {
                assert_eq!(rows[0].module_name, "Essay module");
            }
            assert_eq!(
                crate::read_document_content(&w.dirs[1], &w.cores[1].db, rows[0].id.clone())
                    .unwrap()
                    .base64,
                crate::encode_document_content(&word_bytes("unpublished essay"))
            );
            assert!(pending_uploads(&w.cores[1].db.lock().unwrap())
                .unwrap()
                .contains(&rows[0].content_id));
            assert_ne!(rows[0].content_id, local.content_id);
            w.send(0, 2);
            assert!(crate::list_documents(&w.dirs[2], &w.cores[2].db, None)
                .unwrap()
                .is_empty());
        }
    }

    #[test]
    fn s3_live_session_dispatch_recovers_newer_typing_after_module_deletion() {
        let mut w = WordSafety::new();
        let draft = w.edit(1, "autosaved draft", false);
        crate::delete_module(&w.dirs[0], &w.cores[0].db, w.module.clone()).unwrap();
        w.send(0, 1);
        let core = crate::Core::open(&w.dirs[1]).unwrap();
        let latest = crate::encode_document_content(&word_bytes("typed after autosave"));
        let args=serde_json::json!({"id":w.id,"bytesBase64":latest,"expectedContentId":draft.content_id}).to_string();
        let error = crate::dispatch(&core, "save_document_content", &args)
            .unwrap_err()
            .to_string();
        assert!(
            error.contains(crate::documents::STALE_DOCUMENT_CONTENT),
            "{error}"
        );
        let saved: serde_json::Value = serde_json::from_str(
            &crate::dispatch(&core, "resolve_document_conflict", &args).unwrap(),
        )
        .unwrap();
        let copy = saved["id"].as_str().unwrap();
        let content: serde_json::Value = serde_json::from_str(
            &crate::dispatch(
                &core,
                "read_document_content",
                &serde_json::json!({"id":copy}).to_string(),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(content["base64"], latest);
        let rows: serde_json::Value =
            serde_json::from_str(&crate::dispatch(&core, "list_documents", "{}").unwrap()).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_ne!(saved["moduleId"], w.module);
    }

    #[test]
    fn s3_recovery_migration_preserves_existing_receipts_without_the_original_fk() {
        let w = WordSafety::new();
        let draft = w.edit(1, "draft", false);
        let copy = {
            let conn = w.cores[1].db.lock().unwrap();
            let copy = preserve_word_conflict(&conn, &w.id, &draft.content_id).unwrap();
            conn.execute_batch("create table old_word_conflicts(
                original_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                base_id TEXT NOT NULL,
                copy_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
                recovery_id TEXT, PRIMARY KEY(original_id,base_id));
                insert into old_word_conflicts select original_id,base_id,copy_id,recovery_id from word_document_conflicts;
                drop table word_document_conflicts;
                alter table old_word_conflicts rename to word_document_conflicts;
                pragma user_version=13;").unwrap();
            copy
        };
        let core = crate::Core::open(&w.dirs[1]).unwrap();
        let conn = core.db.lock().unwrap();
        conn.execute("delete from documents where id=?1", [&w.id])
            .unwrap();
        let recovered: String = conn
            .query_row(
                "select copy_id from word_document_conflicts where original_id=?1",
                [&w.id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(recovered, copy);
        // The copy still owns the mapping's lifetime.
        conn.execute("delete from documents where id=?1", [&copy])
            .unwrap();
        assert_eq!(
            conn.query_row("select count(*) from word_document_conflicts", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn s7_deleting_an_unuploaded_replacement_releases_its_ancestors_after_delete_ack() {
        let w = WordSafety::new();
        let old = crate::list_documents(&w.dirs[0], &w.cores[0].db, None)
            .unwrap()
            .remove(0)
            .content_id;
        let replacement = w.edit(0, "never uploaded", true);
        let db = &w.cores[0].db;
        crate::delete_document(&w.dirs[0], db, w.id.clone()).unwrap();
        assert!(pending_deletes(&db.lock().unwrap()).unwrap().is_empty());
        let epoch = generation(&db.lock().unwrap()).unwrap();
        let max = db
            .lock()
            .unwrap()
            .query_row("select max(id) from sync_outbox", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap();
        sync_ack(db, max, epoch.clone()).unwrap();
        assert!(pending_deletes(&db.lock().unwrap())
            .unwrap()
            .contains(&replacement.content_id));
        assert!(!pending_deletes(&db.lock().unwrap()).unwrap().contains(&old));
        sync_delete_done(db, replacement.content_id, epoch).unwrap();
        assert!(pending_deletes(&db.lock().unwrap()).unwrap().contains(&old));
    }

    #[test]
    fn s5_reconciled_dirty_conflict_is_published_and_uploadable_immediately() {
        let mut w = WordSafety::new();
        w.edit(1, "local unpublished", false);
        w.edit(0, "new remote", true);
        w.send(0, 1);
        let rows = crate::list_documents(&w.dirs[1], &w.cores[1].db, None).unwrap();
        let copy = rows.iter().find(|row| row.id != w.id).unwrap();
        let conn = w.cores[1].db.lock().unwrap();
        assert!(pending_uploads(&conn).unwrap().contains(&copy.content_id));
        assert!(
            string_entries(&load_vault(&conn).unwrap(), WORD_DOCUMENTS_MAP)
                .iter()
                .any(|(id, _)| id == &copy.id)
        );
        drop(conn);
        // The still-open editor must be able to carry newer typing into that
        // published copy, even if the old unpublished asset has been reclaimed.
        crate::documents::cleanup_revisions(&w.dirs[1], &w.cores[1].db.lock().unwrap()).unwrap();
        let latest = crate::encode_document_content(&word_bytes("typed while reconciling"));
        let base = w.cores[1]
            .db
            .lock()
            .unwrap()
            .query_row(
                "select base_id from word_document_conflicts where copy_id=?1",
                [&copy.id],
                |r| r.get::<_, String>(0),
            )
            .unwrap();
        let saved = crate::resolve_document_conflict(
            &w.dirs[1],
            &w.cores[1].db,
            w.id.clone(),
            latest.clone(),
            base.clone(),
        )
        .unwrap();
        assert_eq!(saved.id, copy.id);
        assert_eq!(
            crate::read_document_content(&w.dirs[1], &w.cores[1].db, saved.id)
                .unwrap()
                .base64,
            latest
        );
        assert!(crate::resolve_document_conflict(
            &w.dirs[1],
            &w.cores[1].db,
            w.id.clone(),
            crate::encode_document_content(&word_bytes("other window")),
            base
        )
        .is_err());
    }

    #[test]
    fn s6_word_retirement_requires_metadata_ack_and_replacement_upload_in_either_order() {
        for upload_first in [false, true] {
            let w = WordSafety::new();
            let old = crate::list_documents(&w.dirs[0], &w.cores[0].db, None)
                .unwrap()
                .remove(0)
                .content_id;
            let new = w.edit(0, "replacement", true);
            let db = &w.cores[0].db;
            let epoch = generation(&db.lock().unwrap()).unwrap();
            if upload_first {
                sync_upload_done(db, new.content_id.clone(), epoch.clone()).unwrap();
            } else {
                db.lock()
                    .unwrap()
                    .execute("delete from sync_outbox", [])
                    .unwrap();
            }
            assert!(!pending_deletes(&db.lock().unwrap()).unwrap().contains(&old));
            if upload_first {
                db.lock()
                    .unwrap()
                    .execute("delete from sync_outbox", [])
                    .unwrap();
            } else {
                sync_upload_done(db, new.content_id, epoch).unwrap();
            }
            assert!(pending_deletes(&db.lock().unwrap()).unwrap().contains(&old));
        }
    }

    #[test]
    fn s6_unuploaded_intermediate_revision_cannot_release_older_bytes() {
        let w = WordSafety::new();
        let old = crate::list_documents(&w.dirs[0], &w.cores[0].db, None)
            .unwrap()
            .remove(0)
            .content_id;
        let intermediate = w.edit(0, "intermediate", true);
        let latest = w.edit(0, "latest", true);
        let db = &w.cores[0].db;
        db.lock()
            .unwrap()
            .execute("delete from sync_outbox", [])
            .unwrap();
        let epoch = generation(&db.lock().unwrap()).unwrap();
        sync_upload_done(db, intermediate.content_id.clone(), epoch.clone()).unwrap();
        assert!(!pending_deletes(&db.lock().unwrap()).unwrap().contains(&old));
        sync_upload_done(db, latest.content_id, epoch).unwrap();
        let ready = pending_deletes(&db.lock().unwrap()).unwrap();
        assert!(ready.contains(&old));
        assert!(ready.contains(&intermediate.content_id));
    }

    #[test]
    fn identical_concurrent_word_saves_keep_a_durable_original_receipt() {
        identical_concurrent_saves("docx");
    }

    #[test]
    fn identical_concurrent_latex_saves_keep_a_durable_original_receipt() {
        identical_concurrent_saves("latex");
    }

    #[test]
    fn identical_concurrent_powerpoint_saves_keep_a_durable_original_receipt() {
        identical_concurrent_saves("pptx");
    }

    fn identical_concurrent_saves(kind: &str) {
        let project_bytes = |text: &str| editable_bytes(kind, text);
        let dir = std::env::temp_dir().join(format!("word-identical-{}", uuid::Uuid::new_v4()));
        let core = crate::Core::open(&dir).unwrap();
        let module = crate::create_module(&core.db, "Words".into()).unwrap();
        let doc = crate::add_document_bytes(
            &dir,
            &core.db,
            Some(module),
            format!(
                "Essay.{}",
                crate::documents::editable_kind(kind).unwrap().extension
            ),
            project_bytes("base"),
        )
        .unwrap();
        let bytes = crate::encode_document_content(&project_bytes("same edit"));
        let first = crate::save_document_content(
            &dir,
            &core.db,
            doc.id.clone(),
            bytes.clone(),
            doc.content_id.clone(),
        )
        .unwrap();
        let second = crate::resolve_document_conflict(
            &dir,
            &core.db,
            doc.id.clone(),
            bytes.clone(),
            doc.content_id.clone(),
        )
        .unwrap();
        assert_eq!(
            second.id, doc.id,
            "identical edits do not need a conflict copy"
        );
        assert_eq!(
            second.content_id, first.content_id,
            "a no-op retains its content receipt"
        );
        assert_eq!(
            crate::read_document_content(&dir, &core.db, second.id.clone())
                .unwrap()
                .base64,
            bytes
        );
        // A loaded editor can keep working if the receipt's asset is no longer local.
        std::fs::remove_file(crate::files::assets::path(&dir, &second.content_id).unwrap())
            .unwrap();
        let next = crate::save_document_content(
            &dir,
            &core.db,
            second.id,
            crate::encode_document_content(&project_bytes("next edit")),
            second.content_id,
        )
        .unwrap();
        assert_eq!(next.id, doc.id);
        assert_eq!(
            crate::list_documents(&dir, &core.db, None).unwrap().len(),
            1
        );
        let stale = crate::resolve_document_conflict(
            &dir,
            &core.db,
            doc.id.clone(),
            crate::encode_document_content(&project_bytes("base")),
            doc.content_id.clone(),
        )
        .unwrap();
        assert_eq!(
            crate::read_document_content(&dir, &core.db, stale.id.clone())
                .unwrap()
                .base64,
            crate::encode_document_content(&project_bytes("base")),
            "a recovery receipt must name a committed copy"
        );
        crate::save_document_content(
            &dir,
            &core.db,
            stale.id,
            crate::encode_document_content(&project_bytes("recovered edit")),
            stale.content_id,
        )
        .unwrap();
        drop(core);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn live_editor_reuses_the_conflict_already_preserved_by_sync() {
        let dir = std::env::temp_dir().join(format!("word-receipt-{}", uuid::Uuid::new_v4()));
        let core = crate::Core::open(&dir).unwrap();
        let module = crate::create_module(&core.db, "Words".into()).unwrap();
        let doc = crate::add_document_bytes(
            &dir,
            &core.db,
            Some(module),
            "Essay.docx".into(),
            word_bytes("base"),
        )
        .unwrap();
        let local = crate::save_document_content(
            &dir,
            &core.db,
            doc.id.clone(),
            crate::encode_document_content(&word_bytes("saved local")),
            doc.content_id.clone(),
        )
        .unwrap();
        let copy = {
            let conn = core.db.lock().unwrap();
            let copy = preserve_word_conflict(&conn, &doc.id, &local.content_id).unwrap();
            // Remote apply replaces the original after preserving its dirty revision.
            conn.execute(
                "update documents set content_id=?2,dirty=0 where id=?1",
                params![doc.id, doc.content_id],
            )
            .unwrap();
            copy
        };
        let latest = crate::encode_document_content(&word_bytes("typed during remote apply"));
        let saved = crate::resolve_document_conflict(
            &dir,
            &core.db,
            doc.id.clone(),
            latest.clone(),
            local.content_id.clone(),
        )
        .unwrap();
        assert_eq!(saved.id, copy);
        // A retry after a lost acknowledgement is also idempotent.
        let retried = crate::resolve_document_conflict(
            &dir,
            &core.db,
            doc.id.clone(),
            latest.clone(),
            local.content_id.clone(),
        )
        .unwrap();
        assert_eq!(retried.id, copy);
        assert!(crate::resolve_document_conflict(
            &dir,
            &core.db,
            doc.id.clone(),
            crate::encode_document_content(&word_bytes("different window")),
            local.content_id.clone()
        )
        .is_err());
        assert_eq!(
            crate::list_documents(&dir, &core.db, None).unwrap().len(),
            2
        );
        assert_eq!(
            crate::read_document_content(&dir, &core.db, copy)
                .unwrap()
                .base64,
            latest
        );
        drop(core);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn editable_document_mentions_do_not_transfer_only_the_original_asset_on_module_deletion() {
        use yrs::{Xml, XmlElementPrelim, XmlFragment};
        for kind in EDITABLE_KINDS.iter().filter(|kind| kind.kind != "recording") {
            let dir = std::env::temp_dir().join(format!("document-owner-{}", uuid::Uuid::new_v4()));
            let core = crate::Core::open(&dir).unwrap();
            let owner = crate::create_module(&core.db, "Owner".into()).unwrap();
            let survivor = crate::create_module(&core.db, "Survivor".into()).unwrap();
            let bytes = |text: &str| editable_bytes(kind.kind, text);
            let imported = crate::add_document_bytes(
                &dir,
                &core.db,
                Some(owner.clone()),
                format!("Book.{}", kind.extension),
                bytes("original"),
            )
            .unwrap();
            let note = Doc::new();
            let root = note.get_or_insert_xml_fragment("default");
            let mut txn = note.transact_mut();
            let mention = root.insert(&mut txn, 0, XmlElementPrelim::empty("mention"));
            mention.insert_attribute(
                &mut txn,
                "target",
                Any::from_json(&serde_json::json!({"kind":"file","id":imported.id}).to_string())
                    .unwrap(),
            );
            let state = txn.encode_state_as_update_v1(&StateVector::default());
            core.db
                .lock()
                .unwrap()
                .execute(
                    "update contents set state=?2 where module_id=?1",
                    params![survivor, state],
                )
                .unwrap();
            let edited = crate::documents::save_document_content(
                &dir,
                &core.db,
                imported.id.clone(),
                crate::documents::encode_document_content(&bytes("edited")),
                imported.content_id.clone(),
            )
            .unwrap();
            crate::delete_module(&dir, &core.db, owner).unwrap();
            assert!(
                crate::list_documents(&dir, &core.db, None)
                    .unwrap()
                    .is_empty(),
                "document mentions must not turn a managed document into an image"
            );
            assert!(!dir.join("files").join(&imported.content_id).exists());
            assert!(!dir.join("files").join(&edited.content_id).exists());
            assert_eq!(crate::modules(&core.db).unwrap().len(), 1);
            drop(core);
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn document_tombstones_and_ambiguous_live_maps_are_order_independent() {
        for reverse in [false, true] {
            let dir = std::env::temp_dir().join(format!("document-maps-{}", uuid::Uuid::new_v4()));
            let core = crate::Core::open(&dir).unwrap();
            let module = crate::create_module(&core.db, "Documents".into()).unwrap();
            let mut conn = core.db.lock().unwrap();
            enable(&mut conn, "{}").unwrap();
            let vault = load_vault(&conn).unwrap();
            let maps = if reverse {
                [EDITABLE_KINDS[1].vault_map, EDITABLE_KINDS[0].vault_map]
            } else {
                [EDITABLE_KINDS[0].vault_map, EDITABLE_KINDS[1].vault_map]
            };
            let deleted = uuid::Uuid::new_v4().to_string();
            let ambiguous = uuid::Uuid::new_v4().to_string();
            let record = serde_json::json!({"module":module,"name":"Book","size":20,"contentId":uuid::Uuid::new_v4().to_string()}).to_string();
            for (index, map) in maps.iter().enumerate() {
                let map = vault.get_or_insert_map(*map);
                let mut txn = vault.transact_mut();
                map.insert(
                    &mut txn,
                    deleted.as_str(),
                    if index == 0 {
                        "{\"deleted\":true}"
                    } else {
                        &record
                    },
                );
                map.insert(&mut txn, ambiguous.as_str(), record.as_str());
            }
            let update = vault
                .transact()
                .encode_state_as_update_v1(&StateVector::default());
            apply_remote(
                &mut conn,
                &dir.join("files"),
                vec![RemoteEntry {
                    seq: 1,
                    doc: VAULT_DOC.into(),
                    bytes: update,
                }],
                1,
            )
            .unwrap();
            assert!(
                document_deleted(&conn, &deleted).unwrap(),
                "a different map cannot hide a tombstone"
            );
            assert_eq!(
                conn.query_row("select count(*) from documents", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0,
                "deleted and ambiguous documents must stay absent"
            );
            assert!(missing_files(&conn).unwrap().is_empty());
            drop(conn);
            drop(core);
            std::fs::remove_dir_all(dir).unwrap();
        }
    }

    #[test]
    fn word_autosaves_seed_publish_download_conflict_cleanup_and_delete() {
        editable_roundtrip("docx");
    }

    #[test]
    fn powerpoint_autosaves_seed_publish_download_conflict_cleanup_and_delete() {
        editable_roundtrip("pptx");
    }

    #[test]
    fn latex_autosaves_publish_download_conflict_cleanup_and_delete() {
        editable_roundtrip("latex");
    }

    #[test]
    fn handwriting_autosaves_publish_download_conflict_cleanup_and_delete() {
        editable_roundtrip("handwriting");
    }

    #[test]
    fn invalid_handwriting_envelopes_cannot_replace_a_revision() {
        let dir = std::env::temp_dir().join(format!("invalid-handwriting-{}", uuid::Uuid::new_v4()));
        let core = crate::Core::open(&dir).unwrap();
        let content = editable_bytes("handwriting", "native payload");
        let doc = crate::add_document_bytes(
            &dir, &core.db, None, "Sketch.memink".into(), content.clone(),
        ).unwrap();
        let mut invalid_lengths = content.clone();
        invalid_lengths[12..16].copy_from_slice(&u32::MAX.to_le_bytes());
        let mut invalid_layout = content.clone();
        let layout = invalid_layout.windows(10).position(|window| window == b"whiteboard").unwrap();
        invalid_layout[layout] = b'X';
        let mut invalid_version = content.clone();
        let version = invalid_version.windows(11).position(|window| window == b"\"version\":1").unwrap();
        invalid_version[version + 10] = b'0';
        for invalid in [content[..16].to_vec(), invalid_lengths, invalid_layout, invalid_version] {
            assert_eq!(
                crate::save_document_content(
                    &dir, &core.db, doc.id.clone(),
                    crate::encode_document_content(&invalid), doc.content_id.clone(),
                ).unwrap_err(),
                "Invalid handwriting document",
            );
        }
        let stored = crate::read_document_content(&dir, &core.db, doc.id).unwrap();
        assert_eq!(stored.base64, crate::encode_document_content(&content));
        assert_eq!(stored.content_id, doc.content_id);
        drop(core);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn remote_handwriting_deletion_rescues_local_checkpoints_without_publishing_them() {
        let a_dir = std::env::temp_dir().join(format!("ink-delete-a-{}", uuid::Uuid::new_v4()));
        let b_dir = std::env::temp_dir().join(format!("ink-delete-b-{}", uuid::Uuid::new_v4()));
        let a = crate::Core::open(&a_dir).unwrap();
        let b = crate::Core::open(&b_dir).unwrap();
        let module = crate::create_module(&a.db, "Ink".into()).unwrap();
        enable(&mut a.db.lock().unwrap(), "{}").unwrap();
        enable(&mut b.db.lock().unwrap(), "{}").unwrap();
        let initial = editable_bytes("handwriting", "shared sketch");
        let doc = crate::add_document_bytes(
            &a_dir, &a.db, Some(module.clone()), "Sketch.memink".into(), initial.clone(),
        ).unwrap();
        let mut seq = 0;
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        store_file(
            &b.db.lock().unwrap(), &b_dir.join("files"), &doc.content_id, &module,
            crate::documents::mime("handwriting"), &initial,
        ).unwrap();

        let mut base = doc.content_id.clone();
        for step in 0..24 {
            let ink = editable_bytes("handwriting", &format!("stroke {step}"));
            let saved = crate::save_document_content(
                &b_dir, &b.db, doc.id.clone(), crate::encode_document_content(&ink), base,
            ).unwrap();
            base = saved.content_id;
        }
        crate::publish_dirty_documents(&b.db).unwrap();
        assert!(pending_uploads(&b.db.lock().unwrap()).unwrap().is_empty());
        assert!(crate::read_document_content(&b_dir, &b.db, doc.id.clone()).unwrap().dirty);

        crate::delete_document(&a_dir, &a.db, doc.id.clone()).unwrap();
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        let copies = crate::list_documents(&b_dir, &b.db, None).unwrap();
        assert_eq!(copies.len(), 1);
        let copy = &copies[0];
        assert_ne!(copy.id, doc.id);
        assert_eq!(copy.kind, "handwriting");
        let latest = crate::encode_document_content(&editable_bytes("handwriting", "stroke 23"));
        assert_eq!(crate::read_document_content(&b_dir, &b.db, copy.id.clone()).unwrap().base64, latest);

        // An editor that stayed open can follow the preserved copy on Retry.
        assert_eq!(
            crate::publish_document(&b_dir, &b.db, doc.id.clone(), Some(base.clone())).unwrap_err(),
            crate::documents::STALE_DOCUMENT_CONTENT,
        );
        let retry = crate::resolve_document_conflict(&b_dir, &b.db, doc.id, latest, base).unwrap();
        assert_eq!(retry.id, copy.id);
        drop(a);
        drop(b);
        std::fs::remove_dir_all(a_dir).unwrap();
        std::fs::remove_dir_all(b_dir).unwrap();
    }

    #[test]
    fn markdown_autosaves_publish_download_conflict_cleanup_and_delete() {
        editable_roundtrip("markdown");
    }

    fn editable_roundtrip(kind: &str) {
        use crate::documents::*;
        use base64::Engine;
        let a_dir = std::env::temp_dir().join(format!("word-a-{}", uuid::Uuid::new_v4()));
        let b_dir = std::env::temp_dir().join(format!("word-b-{}", uuid::Uuid::new_v4()));
        let a = crate::Core::open(&a_dir).unwrap();
        let b = crate::Core::open(&b_dir).unwrap();
        let module = crate::create_module(&a.db, "Words".into()).unwrap();
        let word_bytes = |text: &str| editable_bytes(kind, text);
        let extension = editable_kind(kind).unwrap().extension;
        let filename = if kind == "markdown" {
            "Book.MARKDOWN".to_owned()
        } else {
            format!("Book.{extension}")
        };
        let original = word_bytes("original");
        let doc = crate::add_document_bytes(
            &a_dir,
            &a.db,
            Some(module.clone()),
            filename.clone(),
            original.clone(),
        )
        .unwrap();
        assert_eq!(doc.kind, kind);
        crate::set_document_page_count(&a.db, doc.id.clone(), 3).unwrap();
        assert!(crate::pdf_annotations::load_annotations(&a.db, doc.id.clone()).is_err());
        assert!(crate::add_document_bytes(
            &a_dir,
            &a.db,
            Some(module.clone()),
            "Old.doc".into(),
            vec![0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]
        )
        .unwrap_err()
        .contains("Legacy .doc"));
        assert!(pending_uploads(&a.db.lock().unwrap()).unwrap().is_empty());
        let save = |core: &crate::Core, id: &str, base: &str, text: &str| {
            save_document_content(
                core.data_dir(),
                &core.db,
                id.into(),
                base64::engine::general_purpose::STANDARD.encode(word_bytes(text)),
                base.into(),
            )
            .unwrap()
        };
        let wrong_bytes = if kind == "pptx" {
            super::tests::word_bytes("wrong kind")
        } else if kind == "markdown" {
            // Any text is valid Markdown, including a PDF signature.
            vec![0xff]
        } else {
            b"%PDF-1.7".to_vec()
        };
        let rejection = if kind == "markdown" { "valid UTF-8" } else { "match the document kind" };
        assert!(save_document_content(
            &a_dir,
            &a.db,
            doc.id.clone(),
            encode_document_content(&wrong_bytes),
            doc.content_id.clone()
        )
        .unwrap_err()
        .contains(rejection));
        let one = save(&a, &doc.id, &doc.content_id, "one");
        let offline = save(&a, &doc.id, &one.content_id, "two");
        assert_eq!(
            crate::publish_document(&a_dir, &a.db, doc.id.clone(), None)
                .unwrap()
                .content_id,
            offline.content_id
        );
        assert!(pending_uploads(&a.db.lock().unwrap()).unwrap().is_empty());
        assert!(!a_dir.join("files").join(&one.content_id).exists());
        assert!(a_dir.join("files").join(&doc.content_id).exists());
        assert_eq!(
            save_document_content(
                &a_dir,
                &a.db,
                doc.id.clone(),
                base64::engine::general_purpose::STANDARD.encode(word_bytes("stale")),
                one.content_id
            )
            .unwrap_err(),
            STALE_DOCUMENT_CONTENT
        );
        enable(&mut a.db.lock().unwrap(), "{}").unwrap();
        let two = crate::list_documents(&a_dir, &a.db, None)
            .unwrap()
            .remove(0);
        enable(&mut b.db.lock().unwrap(), "{}").unwrap();
        {
            let conn = a.db.lock().unwrap();
            let vault = load_vault(&conn).unwrap();
            assert!(string_entries(&vault, DOCUMENTS_MAP).is_empty());
            // Released readers only touch known roots; checkpointing must retain this kind.
            let legacy = Doc::new();
            legacy
                .transact_mut()
                .apply_update(
                    Update::decode_v1(
                        &vault
                            .transact()
                            .encode_state_as_update_v1(&StateVector::default()),
                    )
                    .unwrap(),
                )
                .unwrap();
            legacy.get_or_insert_map(MODULES_MAP).insert(
                &mut legacy.transact_mut(),
                "legacy-name",
                "Legacy edit",
            );
            let restored = Doc::new();
            restored
                .transact_mut()
                .apply_update(
                    Update::decode_v1(
                        &legacy
                            .transact()
                            .encode_state_as_update_v1(&StateVector::default()),
                    )
                    .unwrap(),
                )
                .unwrap();
            let own_map = editable_kind(kind).unwrap().vault_map;
            assert_eq!(
                string_entries(&restored, own_map),
                string_entries(&vault, own_map)
            );
            for entry in EDITABLE_KINDS.iter().filter(|entry| entry.kind != "recording") {
                assert_eq!(
                    string_entries(&vault, entry.vault_map).len(),
                    usize::from(entry.kind == kind)
                );
            }
            assert!(string_entries(&vault, FILES_MAP).is_empty());
            assert_eq!(
                pending_uploads(&conn).unwrap(),
                vec![two.content_id.clone()]
            );
        }
        let mut seq = 0;
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        let download = |core: &crate::Core, asset: &str, bytes: &[u8]| {
            store_file(
                &core.db.lock().unwrap(),
                &core.data_dir().join("files"),
                asset,
                &module,
                mime(kind),
                bytes,
            )
            .unwrap();
        };
        download(&b, &two.content_id, &word_bytes("two"));
        {
            let conn = b.db.lock().unwrap();
            let vault = load_vault(&conn).unwrap();
            let own = editable_kind(kind).unwrap().vault_map;
            let record = string_entries(&vault, own)
                .into_iter()
                .find(|(id, _)| id == &doc.id)
                .unwrap()
                .1;
            let wrong = EDITABLE_KINDS
                .iter()
                .find(|entry| entry.kind != kind)
                .unwrap()
                .vault_map;
            let map = vault.get_or_insert_map(wrong);
            let mut wrong_record: serde_json::Value = serde_json::from_str(&record).unwrap();
            wrong_record["name"] = "Wrong map".into();
            map.insert(
                &mut vault.transact_mut(),
                doc.id.as_str(),
                wrong_record.to_string(),
            );
            reconcile_documents(&conn, &vault).unwrap();
            assert_eq!(
                conn.query_row("select kind from documents where id=?1", [&doc.id], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap(),
                kind
            );
            assert_eq!(
                conn.query_row("select name from documents where id=?1", [&doc.id], |r| {
                    r.get::<_, String>(0)
                })
                .unwrap(),
                filename
            );
            map.insert(
                &mut vault.transact_mut(),
                doc.id.as_str(),
                "{\"deleted\":true}",
            );
            assert!(deleted_documents(&vault).contains(&doc.id));
        }

        let edited = save(&a, &doc.id, &two.content_id, "remote revision");
        assert!(pending_uploads(&a.db.lock().unwrap())
            .unwrap()
            .iter()
            .all(|id| id != &edited.content_id));
        let edited = publish_document(&a_dir, &a.db, doc.id.clone(), None).unwrap();
        assert!(pending_deletes(&a.db.lock().unwrap()).unwrap().is_empty());
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        assert!(!pending_deletes(&a.db.lock().unwrap())
            .unwrap()
            .contains(&two.content_id));
        let epoch = generation(&a.db.lock().unwrap()).unwrap();
        sync_upload_done(&a.db, edited.content_id.clone(), epoch).unwrap();
        assert!(pending_deletes(&a.db.lock().unwrap())
            .unwrap()
            .contains(&two.content_id));
        // Old bytes remain readable, but their revision cannot overwrite the new remote revision.
        assert_eq!(
            read_document_content(&b_dir, &b.db, doc.id.clone())
                .unwrap()
                .content_id,
            two.content_id
        );
        let missing = missing_files(&b.db.lock().unwrap()).unwrap();
        assert_eq!(missing[0].file_id, edited.content_id);
        assert_eq!(missing[0].file_type, mime(kind));
        assert_eq!(
            publish_document(&b_dir, &b.db, doc.id.clone(), Some(two.content_id.clone()),)
                .unwrap_err(),
            STALE_DOCUMENT_CONTENT,
            "a stale {kind} editor cannot confirm publication of a remote revision"
        );
        let retained = crate::list_documents(&b_dir, &b.db, None)
            .unwrap()
            .into_iter()
            .find(|row| row.id == doc.id)
            .unwrap();
        assert_eq!(retained.content_id, edited.content_id);
        assert!(!retained.available);
        download(&b, &edited.content_id, &word_bytes("remote revision"));
        let folder = crate::file_folders::FileFolderItem::Folder {
            id: "word-folder".into(),
            name: "Word folder".into(),
            parent_id: None,
            module_id: None,
            sort_order: 0,
            deleted: false,
        };
        crate::file_folders::save_file_folder_item(&b.db, folder).unwrap();
        crate::file_folders::save_file_folder_item(
            &b.db,
            crate::file_folders::FileFolderItem::Placement {
                id: doc.id.clone(),
                folder_id: Some("word-folder".into()),
                sort_order: 0,
            },
        )
        .unwrap();
        let local = save(&b, &doc.id, &edited.content_id, "unsent local edit");
        save(&a, &doc.id, &edited.content_id, "another remote revision");
        let remote = publish_document(&a_dir, &a.db, doc.id.clone(), None).unwrap();
        transfer(&a.db.lock().unwrap(), &mut b.db.lock().unwrap(), &mut seq);
        let copies = crate::list_documents(&b_dir, &b.db, None).unwrap();
        assert_eq!(copies.len(), 2);
        let copy = copies.iter().find(|d| d.id != doc.id).unwrap();
        assert_eq!(copy.name, format!("Book (conflicted copy).{extension}"));
        assert!(crate::file_folders::file_folder_items(&b.db).unwrap().iter().any(|item|matches!(item,crate::file_folders::FileFolderItem::Placement{id,folder_id:Some(folder),..} if id==&copy.id && folder=="word-folder")));
        assert_eq!(
            read_document_content(&b_dir, &b.db, copy.id.clone())
                .unwrap()
                .base64,
            base64::engine::general_purpose::STANDARD.encode(word_bytes("unsent local edit"))
        );
        assert_eq!(
            copies.iter().find(|d| d.id == doc.id).unwrap().content_id,
            remote.content_id
        );
        let copy_id = copy.id.clone();
        let (state,update_id): (Vec<u8>,i64)=b.db.lock().unwrap().query_row("select state,coalesce((select max(id) from contents_updates where module_id=?1),0) from contents where module_id=?1",[&module],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert!(crate::cleanup_files(
            &b_dir,
            &b.db,
            module.clone(),
            vec![local.content_id.clone()],
            state,
            update_id
        )
        .unwrap()
        .is_empty());
        let conn = b.db.lock().unwrap();
        crate::files::assets::cleanup_orphans(&conn, &b_dir.join("files")).unwrap();
        assert!(crate::files::assets::referenced_by(&conn, &local.content_id).unwrap());
        drop(conn);
        drop(b);
        let b = crate::Core::open(&b_dir).unwrap();
        assert_eq!(
            read_document_content(&b_dir, &b.db, copy_id)
                .unwrap()
                .content_id,
            copy.content_id
        );
        let backup = crate::backups::backup_now(&b_dir, &b.db).unwrap();
        crate::rename_document(&b.db, doc.id.clone(), format!("Changed.{kind}")).unwrap();
        let backup = serde_json::to_value(backup).unwrap();
        crate::backups::restore_backup(&b_dir, &b.db, backup["id"].as_str().unwrap().into())
            .unwrap();
        assert_eq!(
            crate::list_documents(&b_dir, &b.db, None)
                .unwrap()
                .iter()
                .find(|d| d.id == doc.id)
                .unwrap()
                .name,
            filename
        );
        assert_eq!(
            read_document_content(&b_dir, &b.db, copy.id.clone())
                .unwrap()
                .base64,
            base64::engine::general_purpose::STANDARD.encode(word_bytes("unsent local edit"))
        );
        crate::delete_module(&b_dir, &b.db, module).unwrap();
        assert!(crate::list_documents(&b_dir, &b.db, None)
            .unwrap()
            .is_empty());
        assert!(!b_dir.join("files").join(&local.content_id).exists());
        drop(a);
        drop(b);
        std::fs::remove_dir_all(a_dir).unwrap();
        std::fs::remove_dir_all(b_dir).unwrap();
    }

    #[test]
    fn pdf_metadata_precedes_bytes_and_syncs_rename_delete_and_module_deletion() {
        for assigned in [true, false] {
            pdf_metadata_round_trip(assigned);
        }
    }

    #[test]
    fn pdf_download_commits_to_reconciled_owner_and_cannot_outlive_deletion() {
        let (a_dir, mut a) = db();
        enable(&mut a, "{}").unwrap();
        let source = crate::open_db(&a_dir).unwrap();
        let old_owner = crate::create_module(&source, "Source".into()).unwrap();
        let new_owner = crate::create_module(&source, "Destination".into()).unwrap();
        let bytes = b"%PDF-1.7\npending";
        let pdf = crate::add_document_bytes(
            &a_dir,
            &source,
            Some(old_owner.clone()),
            "Book.pdf".into(),
            bytes.to_vec(),
        )
        .unwrap();
        let (b_dir, mut b) = db();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a, &mut b, &mut seq);
        let pending = missing_files(&b).unwrap().pop().unwrap();
        assert_eq!(pending.module_id, old_owner);

        // The owner's worksheet lease already uses this wire representation.
        a.execute(
            "update documents set module_id=?2 where id=?1",
            params![pdf.id, new_owner],
        )
        .unwrap();
        a.execute(
            "update files set module_id=?2 where id=?1",
            params![pdf.id, new_owner],
        )
        .unwrap();
        record_document(&a, &pdf.id, false).unwrap();
        crate::delete_module(&a_dir, &source, old_owner.clone()).unwrap();
        transfer(&a, &mut b, &mut seq);
        assert!(!module_exists(&b, &old_owner).unwrap());
        assert_eq!(missing_files(&b).unwrap()[0].module_id, new_owner);
        store_file(
            &b,
            &b_dir.join("files"),
            &pdf.id,
            &pending.module_id,
            &pending.file_type,
            bytes,
        )
        .unwrap();
        let received_owner: String = b
            .query_row(
                "select module_id from files where id=?1",
                [&pdf.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(received_owner, new_owner);

        crate::delete_document(&a_dir, &source, pdf.id.clone()).unwrap();
        transfer(&a, &mut b, &mut seq);
        assert!(store_file(
            &b,
            &b_dir.join("files"),
            &pdf.id,
            &pending.module_id,
            &pending.file_type,
            bytes
        )
        .is_err());
        assert!(!b_dir.join("files").join(&pdf.id).exists());
        drop(source);
        drop(a);
        drop(b);
        std::fs::remove_dir_all(a_dir).unwrap();
        std::fs::remove_dir_all(b_dir).unwrap();
    }

    fn pdf_metadata_round_trip(assigned: bool) {
        let a_dir = std::env::temp_dir().join(format!("pdf-sync-{}", uuid::Uuid::new_v4()));
        let a = crate::Core::open(&a_dir).unwrap();
        let module = crate::create_module(&a.db, "PDFs".into()).unwrap();
        let pdf = crate::add_document_bytes(
            &a_dir,
            &a.db,
            assigned.then(|| module.clone()),
            "Book.pdf".into(),
            b"%PDF-1.7".to_vec(),
        )
        .unwrap();
        // Enabling sync must seed documents imported while offline.
        enable(&mut a.db.lock().unwrap(), "{}").unwrap();
        {
            // Older builds read the images map, so PDFs must stay out of it.
            let conn = a.db.lock().unwrap();
            let vault = load_vault(&conn).unwrap();
            assert!(!string_entries(&vault, FILES_MAP)
                .iter()
                .any(|(id, _)| *id == pdf.id));
            assert_eq!(pending_uploads(&conn).unwrap(), vec![pdf.id.clone()]);
        }
        let (b_dir, mut b) = db();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
        assert_eq!(
            b.query_row("select name from documents where id=?1", [&pdf.id], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "Book.pdf"
        );
        assert!(!b_dir.join("files").join(&pdf.id).exists());
        let transfer_queue = missing_files(&b).unwrap();
        let [download] = transfer_queue.as_slice() else {
            panic!("Expected one pending PDF")
        };
        assert_eq!(
            download.module_id,
            if assigned { module.as_str() } else { "" }
        );
        assert_eq!(download.file_id, pdf.id);
        let bytes = std::fs::read(a_dir.join("files").join(&pdf.id)).unwrap();
        store_file(
            &b,
            &b_dir.join("files"),
            &pdf.id,
            &download.module_id,
            "application/pdf",
            &bytes,
        )
        .unwrap();
        assert_eq!(
            std::fs::read(b_dir.join("files").join(&pdf.id)).unwrap(),
            bytes
        );
        assert!(missing_files(&b).unwrap().is_empty());
        crate::rename_document(&a.db, pdf.id.clone(), "Renamed.pdf".into()).unwrap();
        transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
        assert_eq!(
            b.query_row("select name from documents", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "Renamed.pdf"
        );
        crate::delete_document(&a_dir, &a.db, pdf.id.clone()).unwrap();
        transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
        assert_eq!(
            b.query_row("select count(*) from documents", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert!(!b_dir.join("files").join(&pdf.id).exists());
        assert!(missing_files(&b).unwrap().is_empty());
        let second = crate::add_document_bytes(
            &a_dir,
            &a.db,
            Some(module.clone()),
            "Second.pdf".into(),
            bytes.clone(),
        )
        .unwrap();
        transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
        store_file(
            &b,
            &b_dir.join("files"),
            &second.id,
            &module,
            "application/pdf",
            &bytes,
        )
        .unwrap();
        let loose =
            crate::add_document_bytes(&a_dir, &a.db, None, "Loose.pdf".into(), bytes.clone())
                .unwrap();
        transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
        store_file(
            &b,
            &b_dir.join("files"),
            &loose.id,
            "",
            "application/pdf",
            &bytes,
        )
        .unwrap();
        crate::delete_module(&a_dir, &a.db, module).unwrap();
        transfer(&a.db.lock().unwrap(), &mut b, &mut seq);
        assert_eq!(
            b.query_row("select count(*) from documents", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            std::fs::read(b_dir.join("files").join(&loose.id)).unwrap(),
            bytes
        );
        assert!(b
            .query_row(
                "select module_id is null from documents where id=?1",
                [&loose.id],
                |r| r.get::<_, bool>(0)
            )
            .unwrap());
        assert!(!b_dir.join("files").join(&second.id).exists());
        drop(b);
        drop(a);
        std::fs::remove_dir_all(a_dir).unwrap();
        std::fs::remove_dir_all(b_dir).unwrap();
    }

    fn add_card(conn: &Connection, module: &str, card: &str) {
        conn.execute(
            "insert into cards (id, module_id, kind, front, back, due_at, created_at, updated_at)
             values (?1, ?2, 'basic', '{}', '{}', 0, 0, 0)",
            params![card, module],
        )
        .unwrap();
    }

    fn review(conn: &Connection, card: &str, reps: i64, at: i64) -> i64 {
        conn.execute(
            "update cards set reps = ?2, last_review_at = ?3, due_at = ?3 + 86400000, state = 2 where id = ?1",
            params![card, reps, at],
        )
        .unwrap();
        conn.execute(
            "insert into review_log (card_id, rating, review_time, fsrs_model, state, schedule_status,
                 due_at, stability, stability_fast, difficulty, scheduled_days, learning_step, sync_id)
             values (?1, 3, ?2, 'm', 0, 'new', 0, 0, 0, 0, 0, 0, lower(hex(randomblob(16))))",
            params![card, at],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    fn reps(conn: &Connection, card: &str) -> i64 {
        conn.query_row("select reps from cards where id = ?1", [card], |row| {
            row.get(0)
        })
        .unwrap()
    }

    fn log_count(conn: &Connection) -> i64 {
        conn.query_row("select count(*) from review_log", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn reviews_and_undo_reach_the_other_device() {
        let (_a_dir, mut a) = db();
        let (_b_dir, mut b) = db();
        a.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X'');")
            .unwrap();
        add_card(&a, "m", "card");
        // Reviewed before sync was on: seeding uploads the history.
        review(&a, "card", 1, 1000);
        enable(&mut a, "{}").unwrap();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a, &mut b, &mut seq);
        // B indexes the note's cards only now; they get the synced state.
        add_card(&b, "m", "card");
        apply_reviews(&b, "m").unwrap();
        assert_eq!(reps(&b, "card"), 1);
        assert_eq!(log_count(&b), 1);

        // A review on B reaches A.
        let log = review(&b, "card", 2, 2000);
        assert!(record_review(&b, "card", Some(log), None).unwrap());
        let result = transfer(&b, &mut a, &mut seq);
        assert!(result.reviews_changed);
        assert_eq!(reps(&a, "card"), 2);
        assert_eq!(log_count(&a), 2);

        // Undoing it on A takes it back on B.
        let sync_id: String = a
            .query_row("delete from review_log where id = (select max(id) from review_log) returning sync_id", [], |row| row.get(0))
            .unwrap();
        a.execute(
            "update cards set reps = 1, last_review_at = 1000 where id = 'card'",
            [],
        )
        .unwrap();
        record_review(&a, "card", None, Some(&sync_id)).unwrap();
        transfer(&a, &mut b, &mut seq);
        assert_eq!(reps(&b, "card"), 1);
        assert_eq!(log_count(&b), 1);
    }

    #[test]
    fn images_are_queued_and_announced() {
        let (_a_dir, mut a) = db();
        let (b_dir, mut b) = db();
        let file = uuid::Uuid::new_v4().to_string();
        a.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X'');")
            .unwrap();
        a.execute(
            "insert into files values (?1, 'm', '/x', 'image/png')",
            [&file],
        )
        .unwrap();
        enable(&mut a, "{}").unwrap();
        assert_eq!(pending_uploads(&a).unwrap(), vec![file.clone()]);

        let later = uuid::Uuid::new_v4().to_string();
        a.execute(
            "insert into files values (?1, 'm', '/y', 'image/jpeg')",
            [&later],
        )
        .unwrap();
        assert!(record_file(&a, &later, "m", "image/jpeg").unwrap());
        assert_eq!(pending_uploads(&a).unwrap().len(), 2);

        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        let result = transfer(&a, &mut b, &mut seq);
        assert!(result.files_changed);
        let missing = missing_files(&b).unwrap();
        assert_eq!(missing.len(), 2);
        let stored =
            store_file(&b, &b_dir.join("files"), &later, "m", "image/jpeg", b"jpeg").unwrap();
        assert_eq!(std::fs::read(&stored.path).unwrap(), b"jpeg");
        assert_eq!(missing_files(&b).unwrap().len(), 1);
        // Downloaded images are not uploaded again.
        assert!(pending_uploads(&b).unwrap().is_empty());
    }

    #[test]
    fn server_gone_survives_reopen_and_stops_uploads_and_downloads() {
        let (dir, mut conn) = db();
        conn.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X''); insert into files values ('image', 'm', '/x', 'image/png');").unwrap();
        enable(&mut conn, "{}").unwrap();
        assert_eq!(pending_uploads(&conn).unwrap(), vec!["image"]);
        drop(conn);
        let db = crate::open_db(&dir).unwrap();
        let epoch = generation(&db.lock().unwrap()).unwrap();
        assert_eq!(
            sync_file_gone(&db, "image".into(), "stale".into()).unwrap_err(),
            STALE_GENERATION
        );
        sync_file_gone(&db, "image".into(), epoch).unwrap();
        drop(db);
        let mut conn = crate::open_db(&dir).unwrap().conn.into_inner().unwrap();
        assert!(file_gone(&conn, "image").unwrap());
        assert!(pending_uploads(&conn).unwrap().is_empty());
        // Retained backup rows remain readable, even when their server bytes are gone.
        assert_eq!(
            conn.query_row("select count(*) from files", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert!(string_entries(&load_vault(&conn).unwrap(), FILES_MAP)
            .iter()
            .any(|(id, record)| id == "image" && file_deleted(record)));
        assert_eq!(
            conn.query_row("select count(*) from sync_file_deletes", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        disable(&conn).unwrap();
        enable(&mut conn, "{}").unwrap();
        assert!(!record_file(&conn, "image", "m", "image/png").unwrap());
        assert!(!publish_file_owners(&conn).unwrap());
        assert!(pending_uploads(&conn).unwrap().is_empty());
        conn.execute("delete from files", []).unwrap();
        // Even a stale live announcement cannot put this id back in the download queue.
        let doc = load_vault(&conn).unwrap();
        doc.get_or_insert_map(FILES_MAP).insert(
            &mut doc.transact_mut(),
            "image",
            file_record("m", "image/png"),
        );
        save_vault(&conn, &doc).unwrap();
        assert!(missing_files(&conn).unwrap().is_empty());
    }

    #[test]
    fn old_client_resurrection_is_retombstoned_on_server_gone() {
        let (_a_dir, mut a) = db();
        let (b_dir, mut b) = db();
        a.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X''); insert into files values ('image', 'm', '/x', 'image/png');").unwrap();
        enable(&mut a, "{}").unwrap();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a, &mut b, &mut seq);
        record_file_deleted(&a, "image").unwrap();
        transfer(&a, &mut b, &mut seq);
        assert!(missing_files(&b).unwrap().is_empty());
        // Released clients publish a live record over the tombstone.
        let doc = load_vault(&a).unwrap();
        let update = {
            let files = doc.get_or_insert_map(FILES_MAP);
            let mut txn = doc.transact_mut();
            files.insert(&mut txn, "image", file_record("m", "image/png"));
            txn.encode_update_v1()
        };
        save_vault(&a, &doc).unwrap();
        push_outbox(&a, VAULT_DOC, &update).unwrap();
        transfer(&a, &mut b, &mut seq);
        assert_eq!(missing_files(&b).unwrap().len(), 1);
        drop(b);
        let b = crate::open_db(&b_dir).unwrap();
        let epoch = generation(&b.lock().unwrap()).unwrap();
        sync_file_gone(&b, "image".into(), epoch).unwrap();
        let b = b.lock().unwrap();
        assert!(missing_files(&b).unwrap().is_empty());
        assert!(string_entries(&load_vault(&b).unwrap(), FILES_MAP)
            .iter()
            .any(|(id, record)| id == "image" && file_deleted(record)));
        transfer(&b, &mut a, &mut seq);
        assert!(string_entries(&load_vault(&a).unwrap(), FILES_MAP)
            .iter()
            .any(|(id, record)| id == "image" && file_deleted(record)));
        assert!(pending_deletes(&b).unwrap().is_empty());
    }

    #[test]
    fn cleanup_announces_a_tombstone_instead_of_downloading_again() {
        let (a_dir, mut a) = db();
        let (_b_dir, mut b) = db();
        let file = uuid::Uuid::new_v4().to_string();
        a.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X'0000');").unwrap();
        a.execute(
            "insert into files values (?1, 'm', '/x', 'image/png')",
            [&file],
        )
        .unwrap();
        crate::files::assets::write(&a_dir, &file, b"image").unwrap();
        enable(&mut a, "{}").unwrap();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a, &mut b, &mut seq);
        drop(a);
        let a_db = crate::open_db(&a_dir).unwrap();
        assert_eq!(
            crate::files::cleanup_files(
                &a_dir,
                &a_db,
                "m".into(),
                vec![file.clone()],
                vec![0, 0],
                0
            )
            .unwrap(),
            vec![file.clone()]
        );
        let a = a_db.lock().unwrap();
        assert!(pending_deletes(&a).unwrap().is_empty());
        transfer(&a, &mut b, &mut seq);
        assert!(missing_files(&a).unwrap().is_empty());
        assert!(missing_files(&b).unwrap().is_empty());
        assert_eq!(pending_deletes(&a).unwrap(), vec![file]);
    }

    #[test]
    fn deleting_an_image_tombstones_it_before_server_deletion() {
        let (a_dir, mut a) = db();
        let (_b_dir, mut b) = db();
        let file = uuid::Uuid::new_v4().to_string();
        a.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X'');").unwrap();
        a.execute(
            "insert into files values (?1, 'm', '/x', 'image/png')",
            [&file],
        )
        .unwrap();
        enable(&mut a, "{}").unwrap();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a, &mut b, &mut seq);
        assert_eq!(missing_files(&b).unwrap().len(), 1);

        delete_module_data(&mut a, &a_dir.join("files"), "m").unwrap();
        assert!(pending_deletes(&a).unwrap().is_empty());
        assert!(pending_uploads(&a).unwrap().is_empty());
        seed(&a, None).unwrap();
        assert!(pending_deletes(&a).unwrap().is_empty());
        transfer(&a, &mut b, &mut seq);
        assert!(missing_files(&b).unwrap().is_empty());
        assert_eq!(pending_deletes(&a).unwrap(), vec![file.clone()]);
        drop(a);
        let a = crate::open_db(&a_dir).unwrap().conn.into_inner().unwrap();
        assert_eq!(pending_deletes(&a).unwrap(), vec![file.clone()]);
        assert!(!publish_file_owners(&a).unwrap());
        assert!(string_entries(&load_vault(&a).unwrap(), FILES_MAP)
            .iter()
            .any(|(id, record)| id == &file && file_deleted(record)));
    }

    #[test]
    fn remote_tombstones_keep_local_bytes_and_cannot_be_republished() {
        let (_a_dir, mut a) = db();
        let (b_dir, mut b) = db();
        let file = uuid::Uuid::new_v4().to_string();
        a.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X'');").unwrap();
        a.execute(
            "insert into files values (?1, 'm', '/x', 'image/png')",
            [&file],
        )
        .unwrap();
        enable(&mut a, "{}").unwrap();
        enable(&mut b, "{}").unwrap();
        let mut seq = 0;
        transfer(&a, &mut b, &mut seq);
        let stored =
            store_file(&b, &b_dir.join("files"), &file, "m", "image/png", b"image").unwrap();
        record_file_deleted(&a, &file).unwrap();
        transfer(&a, &mut b, &mut seq);
        assert_eq!(std::fs::read(stored.path).unwrap(), b"image");
        assert!(!publish_file_owners(&b).unwrap());
        assert!(!record_file(&b, &file, "m", "image/png").unwrap());
        seed(&b, None).unwrap();
        assert!(pending_uploads(&b).unwrap().is_empty());
        assert!(string_entries(&load_vault(&b).unwrap(), FILES_MAP)
            .iter()
            .any(|(id, record)| id == &file && file_deleted(record)));
        b.execute("delete from files where id = ?1", [&file])
            .unwrap();
        assert!(missing_files(&b).unwrap().is_empty());
    }

    #[test]
    fn a_shared_image_stays_downloadable_after_its_owner_is_deleted() {
        let (a_dir, mut a) = db();
        let (_b_dir, mut b) = db();
        a.execute_batch(
            "insert into modules (id, name) values ('owner', 'Owner'), ('other', 'Other');
             insert into contents values ('owner', X''), ('other', X'');",
        )
        .unwrap();
        let core = crate::Core::open(&a_dir).unwrap();
        let raw = crate::dispatch(
            &core,
            "save_file",
            &serde_json::json!({
                "moduleId":"owner", "bytes":[1,2,3], "mimeType":"image/png",
            })
            .to_string(),
        )
        .unwrap();
        let file = serde_json::from_str::<serde_json::Value>(&raw).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_owned();
        // The other note references the image, as an occlusion card does.
        a.execute(
            "insert into shared_image_refs values ('other', ?1)",
            [&file],
        )
        .unwrap();
        enable(&mut a, "{}").unwrap();
        enable(&mut b, "{}").unwrap();

        record_module(&a, "owner", VaultChange::Deleted).unwrap();
        delete_module_data(&mut a, &a_dir.join("files"), "owner").unwrap();
        let owner: String = a
            .query_row("select module_id from files", [], |r| r.get(0))
            .unwrap();
        assert_eq!(owner, "other");
        assert_eq!(
            a.query_row("select count(*) from sync_file_deletes", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );

        let mut seq = 0;
        transfer(&a, &mut b, &mut seq);
        let missing = missing_files(&b).unwrap();
        assert_eq!(
            missing.len(),
            1,
            "the surviving note's image must be downloadable"
        );
        assert_eq!(missing[0].module_id, "other");
        // Nothing changed, so nothing more is published.
        assert!(!publish_file_owners(&a).unwrap());
    }

    #[test]
    fn deleting_a_module_drops_its_documents() {
        let (_dir, mut conn) = db();
        conn.execute_batch("insert into modules (id, name) values ('m', 'M'); insert into contents values ('m', X'');")
            .unwrap();
        enable(&mut conn, "{}").unwrap();
        conn.execute("delete from sync_outbox", []).unwrap();
        record_module(&conn, "m", VaultChange::Deleted).unwrap();
        let entries = outbox(&conn, i64::MAX).unwrap();
        let drops: Vec<&str> = entries
            .iter()
            .filter(|entry| entry.bytes.is_empty())
            .map(|entry| entry.doc.as_str())
            .collect();
        assert_eq!(drops, vec!["m", "r-m"]);
    }
}
