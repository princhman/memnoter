use crate::*;
use std::{
    collections::{HashMap, HashSet},
    io::Read,
};

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentRecord {
    pub id: String,
    pub module_id: String,
    pub module_name: String,
    pub name: String,
    pub size: i64,
    pub page_count: Option<i64>,
    pub created_at: i64,
    pub available: bool,
    /// A recording whose audio here still holds a part deleted elsewhere.
    pub updating: bool,
    pub kind: String,
    pub content_id: String,
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    // Metadata can sync before bytes, so id deliberately has no files foreign key.
    conn.execute_batch(
        "create table if not exists documents (
        id TEXT PRIMARY KEY,
        module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        size INTEGER NOT NULL,
        page_count INTEGER NULL,
        created_at INTEGER NOT NULL
    ); create index if not exists documents_module on documents(module_id);",
    )
    .map_err(db_err)
}

// Runs inside the versioned migration transaction. Rename the annotation
// table alongside its parent so dropping the old parent cannot cascade into
// the copied annotations.
pub(crate) fn migrate_optional_module(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "alter table documents rename to documents_before_optional_module;
         alter table pdf_annotations rename to pdf_annotations_before_optional_module;
         create table documents (
             id TEXT PRIMARY KEY,
             module_id TEXT REFERENCES modules(id) ON DELETE CASCADE,
             name TEXT NOT NULL,
             size INTEGER NOT NULL,
             page_count INTEGER,
             created_at INTEGER NOT NULL
         );
         insert into documents(id,module_id,name,size,page_count,created_at)
             select id,module_id,name,size,page_count,created_at from documents_before_optional_module;",
    )
    .map_err(db_err)?;
    crate::pdf_annotations::migrate(conn)?;
    conn.execute_batch(
        "insert into pdf_annotations(document_id,state,revision)
             select document_id,state,revision from pdf_annotations_before_optional_module;
         drop table pdf_annotations_before_optional_module;
         drop table documents_before_optional_module;
         create index documents_module on documents(module_id);",
    )
    .map_err(db_err)
}

fn max_file_bytes() -> u64 {
    let contract: serde_json::Value = serde_json::from_str(include_str!(
        "../../../apps/sync/test/fixtures/protocol.json"
    ))
    .expect("valid wire contract");
    contract["MAX_FILE_BYTES"].as_u64().expect("file limit") - 29
}

fn validate_size(size: u64) -> CommandResult<()> {
    if size > max_file_bytes() {
        let mb = (size as f64 / (1024.0 * 1024.0)).round() as u64;
        return Err(format!("This document is {mb} MB. The limit is 50 MB."));
    }
    Ok(())
}

fn read_bounded(file: std::fs::File) -> CommandResult<Vec<u8>> {
    validate_size(file.metadata().map_err(db_err)?.len())?;
    // Bound the read too, in case the source grows after the metadata check.
    let mut bytes = Vec::new();
    file.take(max_file_bytes() + 1)
        .read_to_end(&mut bytes)
        .map_err(db_err)?;
    Ok(bytes)
}

pub fn add_document(
    data_dir: &Path,
    db: &Db,
    module_id: Option<String>,
    path: String,
) -> CommandResult<DocumentRecord> {
    add_document_with_name(data_dir, db, module_id, path, None)
}

pub(crate) fn add_document_with_name(
    data_dir: &Path,
    db: &Db,
    module_id: Option<String>,
    path: String,
    name: Option<String>,
) -> CommandResult<DocumentRecord> {
    let path = Path::new(&path);
    if path.is_dir() {
        let name = format!(
            "{}.tex",
            path.file_name()
                .and_then(|name| name.to_str())
                .ok_or("Invalid project name")?
        );
        return add_document_bytes(
            data_dir,
            db,
            module_id,
            name,
            crate::latex_archive::import_folder(path)?,
        );
    }
    let file = std::fs::File::open(path).map_err(db_err)?;
    let source_name = path.file_name().and_then(|s| s.to_str())
        .ok_or("Invalid document name")?;
    let bytes = read_bounded(file)?;
    add_document_bytes_named(data_dir, db, module_id, source_name, name, bytes)
}

pub fn add_document_bytes(
    data_dir: &Path,
    db: &Db,
    module_id: Option<String>,
    name: String,
    bytes: Vec<u8>,
) -> CommandResult<DocumentRecord> {
    add_document_bytes_named(data_dir, db, module_id, &name, None, bytes)
}

fn add_document_bytes_named(
    data_dir: &Path,
    db: &Db,
    module_id: Option<String>,
    source_name: &str,
    name: Option<String>,
    bytes: Vec<u8>,
) -> CommandResult<DocumentRecord> {
    validate_size(bytes.len() as u64)?;
    let bytes = crate::latex_archive::import(source_name, bytes)?;
    validate_size(bytes.len() as u64)?;
    let kind = detect_kind(&bytes, source_name, None)?;
    let name = name.as_deref().unwrap_or(source_name);
    let id = Uuid::new_v4().to_string();
    insert_document(data_dir, db, id, kind, module_id, name, bytes)
}

pub(crate) fn insert_document(
    data_dir: &Path,
    db: &Db,
    id: String,
    kind: &str,
    module_id: Option<String>,
    name: &str,
    bytes: Vec<u8>,
) -> CommandResult<DocumentRecord> {
    validate_size(bytes.len() as u64)?;
    let file_type = mime(kind);
    let conn = db.lock()?;
    if let Some(module_id) = &module_id {
        conn.query_row("select id from modules where id = ?1", [module_id], |_| {
            Ok(())
        })
        .map_err(db_err)?;
    }
    let path = files::assets::write(data_dir, &id, &bytes)?;
    let inserted = (|| -> CommandResult<()> {
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        tx.execute(
            "insert into files(id,module_id,path,file_type) values (?1,?2,?3,?4)",
            params![
                id,
                module_id.as_deref().unwrap_or_default(),
                path.to_string_lossy(),
                file_type
            ],
        )
        .map_err(db_err)?;
        tx.execute(
            "insert into documents(id,module_id,name,size,created_at,kind,content_id,published_id,published_size) values (?1,?2,?3,?4,max(?5, (select coalesce(max(created_at), 0) + 1 from documents)),?6,?1,?1,?4)",
            params![
                id,
                module_id,
                name,
                bytes.len() as i64,
                Utc::now().timestamp_millis(), kind
            ],
        )
        .map_err(db_err)?;
        // Not in the vault's image list: older builds would download every PDF,
        // delete it as an unused image and fetch it again on each launch.
        if sync::is_enabled(&tx)? {
            tx.execute(
                "insert or ignore into sync_file_uploads (file_id) values (?1)",
                [&id],
            )
            .map_err(db_err)?;
        }
        track_asset(&tx, &id, &id)?;
        remember_arrivals(&tx)?;
        tx.execute(
            "update document_assets set published=1 where content_id=?1",
            [&id],
        )
        .map_err(db_err)?;
        if editable_kind(kind).is_some() {
            tx.execute("update documents set published_local=1 where id=?1", [&id])
                .map_err(db_err)?;
        }
        sync::record_document(&tx, &id, false)?;
        tx.commit().map_err(db_err)
    })();
    if let Err(error) = inserted {
        std::fs::remove_file(path)
            .map_err(|cleanup| format!("{error}. File cleanup also failed: {cleanup}"))?;
        return Err(error);
    }
    document_record(data_dir, &conn, &id)
}

// Keep the string fields on the command boundary for native library decoders.
const SELECT_DOCUMENT: &str =
    "select d.id,coalesce(d.module_id, ''),coalesce(m.name, ''),d.name,d.size,d.page_count,d.created_at,d.kind,coalesce(d.content_id,d.id)
    from documents d left join modules m on m.id=d.module_id";

fn from_row(row: &rusqlite::Row<'_>) -> Result<DocumentRecord> {
    Ok(DocumentRecord {
        id: row.get(0)?,
        module_id: row.get(1)?,
        module_name: row.get(2)?,
        name: row.get(3)?,
        size: row.get(4)?,
        page_count: row.get(5)?,
        created_at: row.get(6)?,
        available: false,
        updating: false,
        kind: row.get(7)?,
        content_id: row.get(8)?,
    })
}

fn with_availability(data_dir: &Path, conn: &Connection, mut record: DocumentRecord) -> CommandResult<DocumentRecord> {
    let here = files::assets::path(data_dir, &record.content_id)?.is_file();
    record.updating = here && record.kind == "recording" && crate::recordings::outdated(conn, &record.id, &record.content_id)?;
    record.available = here && !record.updating;
    Ok(record)
}

fn records(
    data_dir: &Path,
    conn: &Connection,
    module_id: Option<&str>,
) -> CommandResult<Vec<DocumentRecord>> {
    conn.prepare(&format!(
        "{SELECT_DOCUMENT} where ?1 is null or d.module_id=?1
        order by d.created_at,d.id"
    ))
    .map_err(db_err)?
    .query_map([module_id], from_row)
    .map_err(db_err)?
    .map(|row| with_availability(data_dir, conn, row.map_err(db_err)?))
    .collect()
}

fn document_record(data_dir: &Path, conn: &Connection, id: &str) -> CommandResult<DocumentRecord> {
    let record = conn
        .query_row(&format!("{SELECT_DOCUMENT} where d.id=?1"), [id], from_row)
        .optional()
        .map_err(db_err)?
        .ok_or("Document not found")?;
    with_availability(data_dir, conn, record)
}

pub fn list_documents(
    data_dir: &Path,
    db: &Db,
    module_id: Option<String>,
) -> CommandResult<Vec<DocumentRecord>> {
    let conn = db.lock()?;
    let mut documents = records(data_dir, &conn, module_id.as_deref())?;
    let ranks = order_ranks(&conn)?;
    documents.sort_by_key(|document| ranks.get(&document.id).copied().unwrap_or(usize::MAX));
    Ok(documents)
}

pub(crate) fn migrate_order(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "create table if not exists document_order (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)",
    )
    .map_err(db_err)
}

pub(crate) fn read_order(conn: &Connection) -> CommandResult<Vec<String>> {
    let data: Option<String> = conn
        .query_row("select data from document_order where id = 1", [], |row| {
            row.get(0)
        })
        .optional()
        .map_err(db_err)?;
    data.map(|value| serde_json::from_str(&value).map_err(db_err))
        .transpose()
        .map(Option::unwrap_or_default)
}

pub(crate) fn migrate_arrival_order(conn: &Connection) -> CommandResult<()> {
    let has_arrivals = conn
        .query_row(
            "select exists(select 1 from pragma_table_info('document_order') where name = 'arrivals')",
            [],
            |row| row.get::<_, bool>(0),
        )
        .map_err(db_err)?;
    if !has_arrivals {
        conn.execute_batch(
            "alter table document_order add column arrivals TEXT NOT NULL DEFAULT '[]'",
        )
        .map_err(db_err)?;
    }
    remember_arrivals(conn)
}

fn read_arrivals(conn: &Connection) -> CommandResult<Vec<String>> {
    let data: Option<String> = conn
        .query_row(
            "select arrivals from document_order where id = 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    data.map(|value| serde_json::from_str(&value).map_err(db_err))
        .transpose()
        .map(Option::unwrap_or_default)
}

pub(crate) fn remember_arrivals(conn: &Connection) -> CommandResult<()> {
    let mut arrivals = read_arrivals(conn)?;
    let ids = document_ids(conn)?;
    let present: HashSet<_> = ids.iter().collect();
    arrivals.retain(|id| present.contains(id));
    let known: HashSet<_> = arrivals.iter().collect();
    let new: Vec<_> = ids
        .iter()
        .filter(|id| !known.contains(id))
        .cloned()
        .collect();
    arrivals.extend(new);
    conn.execute(
        "insert into document_order (id, data, arrivals) values (1, '[]', ?1)
         on conflict(id) do update set arrivals = excluded.arrivals where arrivals != excluded.arrivals",
        [serde_json::to_string(&arrivals).map_err(db_err)?],
    )
    .map(|_| ())
    .map_err(db_err)
}

fn order_ranks(conn: &Connection) -> CommandResult<HashMap<String, usize>> {
    let mut ranks = HashMap::new();
    for (rank, id) in read_order(conn)?
        .into_iter()
        .chain(read_arrivals(conn)?)
        .enumerate()
    {
        ranks.entry(id).or_insert(rank);
    }
    Ok(ranks)
}

pub(crate) fn store_order(conn: &Connection, order: &[String]) -> CommandResult<()> {
    conn.execute(
        "insert into document_order (id, data) values (1, ?1)
         on conflict(id) do update set data = excluded.data where data != excluded.data",
        [serde_json::to_string(order).map_err(db_err)?],
    )
    .map(|_| ())
    .map_err(db_err)
}

pub(crate) fn document_ids(conn: &Connection) -> CommandResult<Vec<String>> {
    let mut stmt = conn
        .prepare("select id from documents order by created_at,id")
        .map_err(db_err)?;
    let rows = stmt.query_map([], |row| row.get(0)).map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

pub fn move_document(db: &Db, id: String, target_id: String, after: bool) -> CommandResult<()> {
    if id == target_id {
        return Ok(());
    }
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let mut ids = document_ids(&tx)?;
    let ranks = order_ranks(&tx)?;
    ids.sort_by_key(|id| ranks.get(id).copied().unwrap_or(usize::MAX));
    let source = ids
        .iter()
        .position(|entry| entry == &id)
        .ok_or("Document not found")?;
    ids.remove(source);
    let target = ids
        .iter()
        .position(|entry| entry == &target_id)
        .ok_or("Drop target no longer exists")?;
    ids.insert(target + usize::from(after), id);
    store_order(&tx, &ids)?;
    sync::record_document_order(&tx, &ids)?;
    tx.commit().map_err(db_err)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlacementTarget {
    pub module_id: Option<String>,
    pub folder_id: Option<String>,
    pub anchor: Option<String>,
    pub after: bool,
}

pub fn document_ownership_moves_enabled(db: &Db) -> CommandResult<bool> {
    let conn = db.lock()?;
    ownership_moves_enabled(db, &conn)
}

pub(crate) fn ownership_moves_enabled(db: &Db, conn: &Connection) -> CommandResult<bool> {
    if sync::offline_preview(conn)? {
        #[cfg(debug_assertions)]
        {
            let marker = db.data_dir.join(sync::OFFLINE_PREVIEW_MARKER);
            return Ok(
                std::fs::symlink_metadata(&marker).is_ok_and(|meta| meta.is_file())
                    && std::fs::read_to_string(&marker).is_ok_and(|path| {
                        db.data_dir
                            .canonicalize()
                            .is_ok_and(|dir| dir == Path::new(path.trim_end_matches(['\r', '\n'])))
                    }),
            );
        }
        #[cfg(not(debug_assertions))]
        return Ok(false);
    }
    // The existing fresh development vault has a lifetime sync lockout.
    // Synced vaults require server-confirmed per-vault fencing and completed
    // pre-upgrade queue reconciliation.
    let marker = db.data_dir.join(crate::worksheets::bank::DEV_MARKER);
    if let Ok(path) = std::fs::read_to_string(marker) {
        if db
            .data_dir
            .canonicalize()
            .is_ok_and(|dir| dir == Path::new(path.trim_end()))
            && !sync::is_enabled(conn)?
        {
            return Ok(true);
        }
    }
    sync::ownership_moves_enabled(conn)
}

// Keep the original file, published versions, fallback and draft together.
// Documents use NULL for Unassigned, while files use the empty string.
pub(crate) fn set_owner(conn: &Connection, id: &str, owner: Option<&str>) -> CommandResult<()> {
    conn.execute(
        "update documents set module_id=?2 where id=?1 and module_id is not ?2",
        params![id, owner],
    )
    .map_err(db_err)?;
    conn.execute(
        "update files set module_id=?2 where module_id<>?2 and
         (id=?1 or id in (select content_id from document_assets where document_id=?1))",
        params![id, owner.unwrap_or_default()],
    )
    .map_err(db_err)?;
    Ok(())
}

pub fn place_documents(db: &Db, ids: Vec<String>, target: PlacementTarget) -> CommandResult<()> {
    use crate::file_folders::{self, FileFolderItem};
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let outbox_tail = sync::vault_outbox_tail(&tx)?;
    if !ownership_moves_enabled(db, &tx)? {
        return Err("Moving PDFs between modules is unavailable for this vault".into());
    }
    if let Some(owner) = &target.module_id {
        let exists: bool = tx
            .query_row(
                "select exists(select 1 from modules where id=?1)",
                [owner],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        if !exists {
            return Err("Destination module no longer exists".into());
        }
    }
    let unique: HashSet<_> = ids.iter().collect();
    if ids.is_empty() || unique.len() != ids.len() {
        return Err("Invalid PDF selection".into());
    }
    let owner_of = |id: &str| -> CommandResult<Option<String>> {
        tx.query_row("select module_id from documents where id=?1", [id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(db_err)?
        .ok_or_else(|| "PDF no longer exists".into())
    };
    let placements = file_folders::read(&tx)?;
    if let Some(folder_id) = &target.folder_id {
        if !placements.iter().any(|item| {
            matches!(item,
                FileFolderItem::Folder { id, deleted: false, .. } if id == folder_id
            )
        }) {
            return Err("Destination folder no longer exists".into());
        }
    }
    let placement_of = |id: &str| {
        placements
            .iter()
            .find_map(|item| match item {
                FileFolderItem::Placement {
                    id: key,
                    folder_id,
                    sort_order,
                } if key == id => Some((folder_id.as_deref(), *sort_order)),
                _ => None,
            })
            .unwrap_or((None, 0))
    };
    if let Some(anchor) = &target.anchor {
        if unique.contains(anchor) || owner_of(anchor)? != target.module_id {
            return Err("Drop target has changed".into());
        }
    }
    for id in &ids {
        if owner_of(id)? != target.module_id {
            set_owner(&tx, id, target.module_id.as_deref())?;
            sync::record_document_move(&tx, id, target.module_id.as_deref())?;
        }
        let (parent, sort_order) = placement_of(id);
        if parent != target.folder_id.as_deref() {
            file_folders::save_item(
                &tx,
                &FileFolderItem::Placement {
                    id: id.clone(),
                    folder_id: target.folder_id.clone(),
                    sort_order,
                },
            )?;
        }
    }
    let mut order = document_ids(&tx)?;
    let ranks = order_ranks(&tx)?;
    order.sort_by_key(|id| ranks.get(id).copied().unwrap_or(usize::MAX));
    order.retain(|id| !unique.contains(id));
    let index = match &target.anchor {
        Some(anchor) => {
            order
                .iter()
                .position(|id| id == anchor)
                .ok_or("Drop target no longer exists")?
                + usize::from(target.after)
        }
        None => order.len(),
    };
    order.splice(index..index, ids);
    store_order(&tx, &order)?;
    sync::record_document_order(&tx, &order)?;
    sync::join_vault_outbox(&tx, outbox_tail)?;
    tx.commit().map_err(db_err)
}

pub fn rename_document(db: &Db, id: String, name: String) -> CommandResult<()> {
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    if tx
        .execute(
            "update documents set name=?2 where id=?1",
            params![id, name],
        )
        .map_err(db_err)?
        == 0
    {
        return Err("Document not found".into());
    }
    sync::record_document(&tx, &id, false)?;
    tx.commit().map_err(db_err)
}

pub fn set_document_page_count(db: &Db, id: String, page_count: i64) -> CommandResult<()> {
    if page_count < 1 {
        return Err("Page count must be positive".into());
    }
    if db
        .lock()?
        .execute(
            "update documents set page_count=?2 where id=?1",
            params![id, page_count],
        )
        .map_err(db_err)?
        == 0
    {
        return Err("Document not found".into());
    }
    Ok(())
}

pub(crate) fn remove_local(data_dir: &Path, conn: &Connection, id: &str) -> CommandResult<()> {
    if crate::asset_refs::is_leased(conn, id)? {
        if sync::ownership_mode(conn)? {
            let tx = conn.unchecked_transaction().map_err(db_err)?;
            crate::pdf_annotations::retire(&tx, id)?;
            tx.execute("delete from documents where id=?1", [id])
                .map_err(db_err)?;
            tx.execute("delete from sync_file_uploads where file_id=?1", [id])
                .map_err(db_err)?;
            remember_arrivals(&tx)?;
            tx.commit().map_err(db_err)?;
        }
        return Ok(());
    }
    remove_everything(data_dir, conn, conn.unchecked_transaction().map_err(db_err)?, id)
}

/// Removes the rows in `tx`, commits it, then removes the bytes nothing else uses.
fn remove_everything(
    data_dir: &Path,
    conn: &Connection,
    tx: rusqlite::Transaction<'_>,
    id: &str,
) -> CommandResult<()> {
    let path = files::assets::path(data_dir, id)?;
    let assets = tx
        .prepare("select content_id from document_assets where document_id=?1")
        .map_err(db_err)?
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    if remove_rows(&tx, id)? {
        remember_arrivals(&tx)?;
    }
    tx.commit().map_err(db_err)?;
    for asset in assets {
        let retained: bool = conn
            .query_row(
                "select exists(select 1 from document_assets where content_id=?1)",
                [&asset],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        if !retained {
            remove_bytes(&files::assets::path(data_dir, &asset)?)?;
        }
    }
    remove_bytes(&path)
}

/// Points a recording at trimmed audio. The document keeps its id, so players
/// in notes go on working.
pub(crate) fn replace_recording_content(
    conn: &Connection,
    id: &str,
    asset: &str,
    path: &Path,
    size: usize,
) -> CommandResult<()> {
    validate_size(size as u64)?;
    let (previous, history): (String, String) = conn
        .query_row("select content_id,history from documents where id=?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_err)?;
    let mut history: Vec<String> = serde_json::from_str(&history).map_err(db_err)?;
    history.insert(0, previous.clone());
    history.truncate(20);
    conn.execute(
        "insert into files(id,module_id,path,file_type) select ?2,coalesce(module_id,''),?3,?4 from documents where id=?1",
        params![id, asset, path.to_string_lossy(), mime("recording")],
    )
    .map_err(db_err)?;
    track_asset(conn, id, asset)?;
    conn.execute(
        "update documents set content_id=?2,published_id=?2,size=?3,published_size=?3,published_local=1,dirty=0,fallback_id=null,history=?4 where id=?1",
        params![id, asset, size as i64, serde_json::to_string(&history).map_err(db_err)?],
    )
    .map_err(db_err)?;
    conn.execute("update document_assets set published=1 where content_id=?1", [asset])
        .map_err(db_err)?;
    sync::record_document(conn, id, false)?;
    if sync::is_enabled(conn)? {
        conn.execute("insert or ignore into sync_file_uploads(file_id) values (?1)", [asset])
            .map_err(db_err)?;
        // The server's copy goes once the new one has arrived there.
        sync::retire_word_asset(conn, &previous, asset)?;
    }
    Ok(())
}

pub(crate) fn remove_rows(conn: &rusqlite::Transaction<'_>, id: &str) -> CommandResult<bool> {
    crate::pdf_annotations::retire(conn, id)?;
    for table in ["recording_transcripts", "recording_views", "recording_cuts", "recording_audio"] {
        conn.execute(&format!("delete from {table} where document_id=?1"), [id])
            .map_err(db_err)?;
    }
    conn.execute("delete from files where id in (select content_id from document_assets where document_id=?1) and not exists(select 1 from document_assets a where a.content_id=files.id and a.document_id<>?1)",[id]).map_err(db_err)?;
    conn.execute("delete from sync_file_uploads where file_id in (select content_id from document_assets where document_id=?1)",[id]).map_err(db_err)?;
    let removed = conn
        .execute("delete from documents where id=?1", [id])
        .map_err(db_err)?
        != 0;
    conn.execute("delete from files where id=?1", [id])
        .map_err(db_err)?;
    conn.execute("delete from sync_file_uploads where file_id=?1", [id])
        .map_err(db_err)?;
    Ok(removed)
}

pub(crate) fn remove_bytes(path: &Path) -> CommandResult<()> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(db_err(e)),
    }
}

pub(crate) fn validate_deletion(
    data_dir: &Path,
    conn: &Connection,
    id: &str,
) -> CommandResult<PathBuf> {
    let path = files::assets::path(data_dir, id)?;
    let record = document_record(data_dir, conn, id)?;
    if crate::asset_refs::is_leased(conn, id)? {
        return Err(format!("“{}” is retained by module content", record.name));
    }
    Ok(path)
}

pub(crate) fn queue_deletion(conn: &rusqlite::Transaction<'_>, id: &str) -> CommandResult<()> {
    sync::record_document(conn, id, true)?;
    let mut stmt = conn
        .prepare("select content_id from document_assets where document_id=?1")
        .map_err(db_err)?;
    for asset in stmt
        .query_map([id], |r| r.get::<_, String>(0))
        .map_err(db_err)?
    {
        sync::queue_file_delete(conn, &asset.map_err(db_err)?)?;
    }
    sync::queue_file_delete(conn, id)
}

pub fn delete_document(data_dir: &Path, db: &Db, id: String) -> CommandResult<()> {
    let conn = db.lock()?;
    validate_deletion(data_dir, &conn, &id)?;
    // Persist the tombstone first; reconcile can retry disk cleanup after a crash.
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    queue_deletion(&tx, &id)?;
    tx.commit().map_err(db_err)?;
    remove_local(data_dir, &conn, &id)
}

pub fn document_uses(db: &Db, id: String) -> CommandResult<Vec<crate::DocumentUse>> {
    crate::asset_refs::uses(&*db.lock()?, &id)
}

/// The user saw what uses the file and chose to delete it anyway. Question
/// crops are their own images, so they stay; only the source file goes.
pub fn force_delete_document(data_dir: &Path, db: &Db, id: String) -> CommandResult<()> {
    let conn = db.lock()?;
    document_record(data_dir, &conn, &id)?;
    // Tombstone and removal commit together: startup cleanup would keep a
    // leased file that had only its tombstone.
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    queue_deletion(&tx, &id)?;
    remove_everything(data_dir, &conn, tx, &id)
}

pub fn document_path(data_dir: &Path, db: &Db, id: String) -> CommandResult<String> {
    let conn = db.lock()?;
    let record = document_record(data_dir, &conn, &id)?;
    if !record.available {
        return Err("Document is unavailable".into());
    }
    std::fs::canonicalize(files::assets::path(data_dir, &record.content_id)?)
        .map_err(db_err)?
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| "File path is not valid UTF-8".into())
}

pub const DOCX_MIME: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
pub struct EditableKind {
    pub kind: &'static str,
    pub mime: &'static str,
    pub extension: &'static str,
    pub vault_map: &'static str,
    pub zip_entry: Option<&'static str>,
}

pub static EDITABLE_KINDS: &[EditableKind] = &[
    EditableKind {
        kind: "docx",
        mime: DOCX_MIME,
        extension: "docx",
        vault_map: "wordDocuments",
        zip_entry: Some("word/document.xml"),
    },
    EditableKind {
        kind: "pptx",
        mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        extension: "pptx",
        vault_map: "presentationDocuments",
        zip_entry: Some("ppt/presentation.xml"),
    },
    EditableKind {
        kind: "latex",
        mime: "application/vnd.memnoter.latex+zip",
        extension: "tex",
        vault_map: "latexDocuments",
        zip_entry: Some("memnoter-latex.json"),
    },
    EditableKind {
        kind: "markdown",
        mime: "text/markdown",
        extension: "md",
        vault_map: "markdownDocuments",
        zip_entry: None,
    },
    // Audio only changes when the user deletes part of it, and the transcript
    // arrives later (see recordings.rs). Its own vault map keeps released builds from seeing it.
    EditableKind {
        kind: "recording",
        mime: "audio/x-memnoter-recording+mp4",
        extension: "m4a",
        vault_map: "recordingDocuments",
        zip_entry: None,
    },
    EditableKind {
        kind: "handwriting",
        mime: "application/vnd.memnoter.handwriting",
        extension: "memink",
        vault_map: "handwritingDocuments",
        zip_entry: None,
    },
];

pub fn editable_kind(kind: &str) -> Option<&'static EditableKind> {
    EDITABLE_KINDS.iter().find(|entry| entry.kind == kind)
}

pub fn mime(kind: &str) -> &'static str {
    editable_kind(kind).map_or("application/pdf", |entry| entry.mime)
}

pub fn markdown_stem(name: &str) -> Option<&str> {
    let (stem, extension) = name.rsplit_once('.')?;
    (extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown"))
        .then_some(stem)
}

pub const STALE_DOCUMENT_CONTENT: &str = "STALE_DOCUMENT_CONTENT";

pub(crate) fn migrate_word(conn: &Connection) -> CommandResult<()> {
    for (name, definition) in [
        ("kind", "TEXT NOT NULL DEFAULT 'pdf'"),
        ("content_id", "TEXT"),
        ("published_id", "TEXT"),
        ("published_size", "INTEGER"),
        ("dirty", "INTEGER NOT NULL DEFAULT 0"),
        ("fallback_id", "TEXT"),
        ("history", "TEXT NOT NULL DEFAULT '[]'"),
        ("published_local", "INTEGER NOT NULL DEFAULT 0"),
    ] {
        let exists: bool = conn
            .query_row(
                "select exists(select 1 from pragma_table_info('documents') where name=?1)",
                [name],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        if !exists {
            conn.execute_batch(&format!(
                "alter table documents add column {name} {definition}"
            ))
            .map_err(db_err)?;
        }
    }
    conn.execute_batch("update documents set content_id=id,published_id=id,published_size=size where content_id is null;
        create table if not exists document_assets(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, content_id TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(document_id,content_id));
        create table if not exists word_asset_retirements(file_id TEXT NOT NULL,replacement_id TEXT NOT NULL,PRIMARY KEY(file_id,replacement_id));
        create table if not exists word_upload_receipts(file_id TEXT PRIMARY KEY);
        create table if not exists word_document_conflicts(original_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, base_id TEXT NOT NULL, copy_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE, PRIMARY KEY(original_id,base_id));
        insert or ignore into document_assets(document_id,content_id,published) select id,content_id,1 from documents;").map_err(db_err)?;
    let has_recovery: bool=conn.query_row("select exists(select 1 from pragma_table_info('word_document_conflicts') where name='recovery_id')",[],|r|r.get(0)).map_err(db_err)?;
    if !has_recovery {
        conn.execute_batch("alter table word_document_conflicts add column recovery_id TEXT")
            .map_err(db_err)?;
    }
    Ok(())
}

pub(crate) fn migrate_word_recovery(conn: &Connection) -> CommandResult<()> {
    // Also upgrades preview databases that already ran the original Word migration.
    migrate_word(conn)?;
    conn.execute_batch("create table word_document_recoveries(
        original_id TEXT NOT NULL,
        base_id TEXT NOT NULL,
        copy_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        recovery_id TEXT,
        PRIMARY KEY(original_id,base_id));
        insert into word_document_recoveries select original_id,base_id,copy_id,recovery_id from word_document_conflicts;
        drop table word_document_conflicts;
        alter table word_document_recoveries rename to word_document_conflicts;").map_err(db_err)
}

const HANDWRITING_MAGIC: &[u8; 8] = b"MNINK001";

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct HandwritingManifest {
    version: u32,
    layout: String,
    paper: String,
    origin_x: f64,
    origin_y: f64,
}

// The ink bytes are a native PencilKit payload. Validate the container here,
// and let PencilKit validate that payload before the editor enables input.
pub(crate) fn validate_handwriting(bytes: &[u8]) -> CommandResult<()> {
    let invalid = || "Invalid handwriting document".to_owned();
    validate_size(bytes.len() as u64)?;
    if !bytes.starts_with(HANDWRITING_MAGIC) {
        return Err(invalid());
    }
    let size_at = |offset| {
        bytes.get(offset..offset + 4)
            .map(|size| u32::from_le_bytes(size.try_into().unwrap()) as usize)
            .ok_or_else(invalid)
    };
    let manifest_size = size_at(8)?;
    let preview_size = size_at(12)?;
    if !(1..=4096).contains(&manifest_size) || preview_size > 256 * 1024 {
        return Err(invalid());
    }
    let manifest_end = 16 + manifest_size;
    let preview_end = manifest_end + preview_size;
    if preview_end >= bytes.len() {
        return Err(invalid());
    }
    let manifest: HandwritingManifest =
        serde_json::from_slice(&bytes[16..manifest_end]).map_err(|_| invalid())?;
    // Keep future payloads available for download. Only the native decoder
    // can decide whether it understands a particular payload version.
    if manifest.version == 0
        || !matches!(manifest.layout.as_str(), "continuous" | "whiteboard")
        || !matches!(manifest.paper.as_str(), "blank" | "lined" | "grid")
        || !manifest.origin_x.is_finite()
        || !manifest.origin_y.is_finite()
        || (manifest.layout == "continuous" && (manifest.origin_x != 0.0 || manifest.origin_y != 0.0))
        || (preview_size > 0 && !bytes[manifest_end..preview_end].starts_with(b"\x89PNG\r\n\x1a\n"))
    {
        return Err(invalid());
    }
    Ok(())
}

fn detect_kind(bytes: &[u8], name: &str, stored_kind: Option<&str>) -> CommandResult<&'static str> {
    // An open Markdown file may start with any text, even another format's signature.
    if stored_kind == Some("markdown") {
        std::str::from_utf8(bytes).map_err(|_| "Markdown files must be valid UTF-8")?;
        return Ok("markdown");
    }
    if bytes.starts_with(HANDWRITING_MAGIC) {
        validate_handwriting(bytes)?;
        return Ok("handwriting");
    }
    if bytes.starts_with(b"%PDF-") {
        return Ok("pdf");
    }
    if bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) {
        return Err(if name.to_lowercase().ends_with(".ppt") {
            "Legacy .ppt files must be converted to .pptx first"
        } else {
            "Legacy .doc files must be converted to .docx first"
        }
        .into());
    }
    if let Ok(mut zip) = zip::ZipArchive::new(std::io::Cursor::new(bytes)) {
        if zip.by_name("memnoter-latex.json").is_ok() {
            crate::latex_archive::validate(bytes)?;
            return Ok("latex");
        }
        for entry in EDITABLE_KINDS {
            if entry
                .zip_entry
                .is_some_and(|path| zip.by_name(path).is_ok_and(|file| !file.is_dir()))
            {
                return Ok(entry.kind);
            }
        }
    } else if stored_kind.is_none() && markdown_stem(name).is_some() {
        std::str::from_utf8(bytes).map_err(|_| "Markdown files must be valid UTF-8")?;
        return Ok("markdown");
    }
    Err("This file is not a supported PDF, DOCX, PPTX, LaTeX, Markdown or handwriting file".into())
}

pub(crate) fn track_asset(conn: &Connection, id: &str, asset: &str) -> CommandResult<()> {
    conn.execute(
        "insert or ignore into document_assets(document_id,content_id) values (?1,?2)",
        params![id, asset],
    )
    .map_err(db_err)?;
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentContent {
    pub content_id: String,
    pub base64: String,
    pub dirty: bool,
}

// The published fallback stands in while a synced revision is downloading.
fn current_content(
    data_dir: &Path,
    conn: &Connection,
    id: &str,
) -> CommandResult<(String, PathBuf, bool)> {
    let record = document_record(data_dir, conn, id)?;
    let asset = if record.available {
        record.content_id
    } else {
        conn.query_row(
            "select fallback_id from documents where id=?1",
            [id],
            |r| r.get::<_, Option<String>>(0),
        )
        .map_err(db_err)?
        .ok_or("Document is unavailable")?
    };
    let dirty = conn
        .query_row("select dirty from documents where id=?1", [id], |row| row.get(0))
        .map_err(db_err)?;
    let path = files::assets::path(data_dir, &asset)?;
    Ok((asset, path, dirty))
}

pub fn read_document_content(
    data_dir: &Path,
    db: &Db,
    id: String,
) -> CommandResult<DocumentContent> {
    use base64::Engine;
    let conn = db.lock()?;
    let (content_id, path, dirty) = current_content(data_dir, &conn, &id)?;
    let bytes = std::fs::read(path).map_err(db_err)?;
    Ok(DocumentContent {
        content_id,
        base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        dirty,
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentContentFile {
    pub content_id: String,
    pub path: String,
    pub dirty: bool,
}

/// Lets a native editor map a large document instead of receiving it as text.
/// Content files are never rewritten, so an open mapping stays valid.
pub fn document_content_file(
    data_dir: &Path,
    db: &Db,
    id: String,
) -> CommandResult<DocumentContentFile> {
    let conn = db.lock()?;
    let (content_id, path, dirty) = current_content(data_dir, &conn, &id)?;
    let path = std::fs::canonicalize(path)
        .map_err(db_err)?
        .to_str()
        .map(str::to_owned)
        .ok_or("File path is not valid UTF-8")?;
    Ok(DocumentContentFile { content_id, path, dirty })
}

/// `save_document_content`, or `resolve_document_conflict` when asked, for
/// bytes the caller has already written to a file.
pub fn save_document_file(
    data_dir: &Path,
    db: &Db,
    id: String,
    path: String,
    expected_content_id: String,
    resolve_conflict: bool,
) -> CommandResult<DocumentRecord> {
    let bytes = read_bounded(std::fs::File::open(path).map_err(db_err)?)?;
    save_content(data_dir, db, id, bytes, expected_content_id, resolve_conflict)
}

pub fn save_document_content(
    data_dir: &Path,
    db: &Db,
    id: String,
    bytes_base64: String,
    expected_content_id: String,
) -> CommandResult<DocumentRecord> {
    save_content(data_dir, db, id, decode_content(bytes_base64)?, expected_content_id, false)
}

pub fn resolve_document_conflict(
    data_dir: &Path,
    db: &Db,
    id: String,
    bytes_base64: String,
    expected_content_id: String,
) -> CommandResult<DocumentRecord> {
    save_content(data_dir, db, id, decode_content(bytes_base64)?, expected_content_id, true)
}

fn decode_content(bytes_base64: String) -> CommandResult<Vec<u8>> {
    use base64::Engine;
    if bytes_base64.len() as u64 > max_file_bytes().div_ceil(3) * 4 {
        return Err("Document exceeds the 50 MB limit".into());
    }
    base64::engine::general_purpose::STANDARD
        .decode(bytes_base64)
        .map_err(db_err)
}

fn save_content(
    data_dir: &Path,
    db: &Db,
    mut id: String,
    bytes: Vec<u8>,
    expected_content_id: String,
    resolve_conflict: bool,
) -> CommandResult<DocumentRecord> {
    validate_size(bytes.len() as u64)?;
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    let mapped: Option<(String,Option<String>)> = tx.query_row(
        "select copy_id,recovery_id from word_document_conflicts where original_id=?1 and base_id=?2",
        params![id,expected_content_id], |r|Ok((r.get(0)?,r.get(1)?)),
    ).optional().map_err(db_err)?;
    let ensure_active = |id: &str| -> CommandResult<()> {
        let retired: bool = tx
            .query_row(
                "select exists(select 1 from pdf_annotation_tombstones where document_id=?1)",
                [id],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        if retired || sync::document_deleted(&tx, id)? {
            return Err("Document not found or permanently deleted".into());
        }
        Ok(())
    };
    let record = if let Some((copy_id, recovery)) = mapped {
        if !resolve_conflict {
            return Err(STALE_DOCUMENT_CONTENT.into());
        }
        ensure_active(&copy_id)?;
        let copy = document_record(data_dir, &tx, &copy_id)?;
        if !owns_content(&tx, &copy_id, &expected_content_id, &copy.content_id)?
            && recovery.as_deref() != Some(copy.content_id.as_str())
        {
            let previous =
                std::fs::read(files::assets::path(data_dir, &copy.content_id)?).map_err(db_err)?;
            if previous == bytes {
                return Ok(copy);
            }
            return Err("The conflicted copy has newer edits from another window. Keep this document open to preserve your unsaved edits.".into());
        }
        id = copy_id;
        copy
    } else {
        ensure_active(&id)?;
        let original = document_record(data_dir, &tx, &id)?;
        if editable_kind(&original.kind).is_none() {
            return Err("PDF documents cannot be edited".into());
        }
        // Identical concurrent edits need neither a new asset nor a conflict copy.
        // Return the durable receipt before making any transactional changes.
        if original.available {
            let previous = std::fs::read(files::assets::path(data_dir, &original.content_id)?)
                .map_err(db_err)?;
            if previous == bytes {
                return Ok(original);
            }
        }
        if !owns_content(&tx, &id, &expected_content_id, &original.content_id)? {
            if !resolve_conflict {
                return Err(STALE_DOCUMENT_CONTENT.into());
            }
            id = crate::sync::preserve_word_conflict(&tx, &id, &expected_content_id)?;
            document_record(data_dir, &tx, &id)?
        } else {
            original
        }
    };
    if detect_kind(&bytes, &record.name, Some(&record.kind))? != record.kind {
        return Err("Saved content must match the document kind".into());
    }
    let asset = Uuid::new_v4().to_string();
    let path = files::assets::write(data_dir, &asset, &bytes)?;
    let result = (|| {
        tx.execute(
            "insert into files(id,module_id,path,file_type) values (?1,?2,?3,?4)",
            params![
                asset,
                record.module_id,
                path.to_string_lossy(),
                mime(&record.kind)
            ],
        )
        .map_err(db_err)?;
        track_asset(&tx, &id, &asset)?;
        tx.execute(
            "update documents set content_id=?2,size=?3,dirty=1 where id=?1",
            params![id, asset, bytes.len() as i64],
        )
        .map_err(db_err)?;
        tx.commit().map_err(db_err)
    })();
    if let Err(error) = result {
        remove_bytes(&path)?;
        return Err(error);
    }
    // Maintenance must not turn a committed write into an ambiguous failure.
    if let Err(error) = cleanup_unpublished(data_dir, &conn) {
        eprintln!("Document cleanup: {error}");
    }
    document_record(data_dir, &conn, &id)
}

// Live editors can retain a draft receipt after sync publishes it. This
// connection-local lineage lasts exactly as long as those editor sessions.
fn owns_content(conn: &Connection, id: &str, expected: &str, current: &str) -> CommandResult<bool> {
    if expected == current {
        return Ok(true);
    }
    conn.query_row(
        "select exists(select 1 from temp.word_publication_receipts r join documents d on d.id=r.document_id
         where r.document_id=?1 and r.draft_id=?2 and r.published_id=?3 and d.content_id=?3 and d.published_local=1)",
        params![id, expected, current],
        |r| r.get(0),
    ).map_err(db_err)
}

pub(crate) fn publish(conn: &Connection, id: &str) -> CommandResult<()> {
    if !sync::is_enabled(conn)? {
        return Ok(());
    }
    let kind: Option<String> = conn
        .query_row("select kind from documents where id=?1", [id], |r| r.get(0))
        .optional()
        .map_err(db_err)?;
    let Some(editable) = kind.as_deref().and_then(editable_kind) else {
        return Ok(());
    };
    let row: Option<(String, Option<String>, bool, String)> = conn
        .query_row(
            "select content_id,published_id,dirty,history from documents where id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(db_err)?;
    let Some((local, previous, true, history)) = row else {
        return Ok(());
    };
    let data_dir = Path::new(conn.path().ok_or("Document database has no path")?)
        .parent()
        .ok_or("Invalid document path")?;
    let asset = Uuid::new_v4().to_string();
    let bytes = std::fs::read(files::assets::path(data_dir, &local)?).map_err(db_err)?;
    let path = files::assets::write(data_dir, &asset, &bytes)?;
    conn.execute("insert into files(id,module_id,path,file_type) select ?2,coalesce(module_id,''),?3,?4 from documents where id=?1",params![id,asset,path.to_string_lossy(),editable.mime]).map_err(db_err)?;
    track_asset(conn, id, &asset)?;
    conn.execute(
        "insert into temp.word_publication_receipts(document_id,draft_id,published_id) values (?1,?2,?3)
         on conflict(document_id) do update set draft_id=excluded.draft_id,published_id=excluded.published_id",
        params![id, local, asset],
    ).map_err(db_err)?;
    let mut history: Vec<String> = serde_json::from_str(&history).map_err(db_err)?;
    if let Some(previous) = &previous {
        history.insert(0, previous.clone());
    }
    history.dedup();
    history.truncate(20);
    conn.execute("update documents set content_id=?2,published_id=?2,published_size=size,dirty=0,published_local=1,history=?3 where id=?1",params![id,asset,serde_json::to_string(&history).map_err(db_err)?]).map_err(db_err)?;
    conn.execute(
        "update document_assets set published=1 where content_id=?1",
        [&asset],
    )
    .map_err(db_err)?;
    // Publication may rotate an untouched preserved draft before its live
    // editor catches up. Only that initial rotation advances the recovery base.
    conn.execute(
        "update word_document_conflicts set recovery_id=?2 where copy_id=?1 and recovery_id=?3",
        params![id, asset, local],
    )
    .map_err(db_err)?;
    sync::record_document(conn, id, false)?;
    if sync::is_enabled(conn)? {
        conn.execute(
            "insert or ignore into sync_file_uploads(file_id) values (?1)",
            [&asset],
        )
        .map_err(db_err)?;
        if let Some(previous) = previous {
            if asset != previous {
                sync::retire_word_asset(conn, &previous, &asset)?;
            }
        }
    }
    Ok(())
}

pub fn publish_document(
    data_dir: &Path,
    db: &Db,
    id: String,
    expected_content_id: Option<String>,
) -> CommandResult<DocumentRecord> {
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    if let Some(expected) = expected_content_id {
        let current: Option<String> = tx.query_row(
            "select content_id from documents where id=?1",
            [&id], |row| row.get(0),
        ).optional().map_err(db_err)?;
        if let Some(current) = current {
            if !owns_content(&tx, &id, &expected, &current)? {
                return Err(STALE_DOCUMENT_CONTENT.into());
            }
        } else {
            let preserved: bool = tx.query_row(
                "select exists(select 1 from word_document_conflicts where original_id=?1 and base_id=?2)",
                params![id, expected], |row| row.get(0),
            ).map_err(db_err)?;
            return Err(if preserved { STALE_DOCUMENT_CONTENT } else { "Document not found" }.into());
        }
    }
    publish(&tx, &id)?;
    let record = document_record(data_dir, &tx, &id)?;
    tx.commit().map_err(db_err)?;
    // Maintenance must not turn a committed write into an ambiguous failure.
    if let Err(error) = cleanup_unpublished(data_dir, &conn) {
        eprintln!("Document cleanup: {error}");
    }
    Ok(record)
}

pub fn publish_dirty_documents(db: &Db) -> CommandResult<()> {
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    // Handwriting checkpoints belong to the native editing session. A
    // generic viewer's startup must not publish in-progress PencilKit edits.
    let pending = tx
        .prepare("select id from documents where dirty=1 and kind<>'handwriting' order by created_at,id")
        .map_err(db_err)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for id in pending {
        publish(&tx, &id)?;
    }
    tx.commit().map_err(db_err)?;
    cleanup_unpublished(&db.data_dir, &conn)
}

pub fn encode_document_content(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn cleanup_unpublished(data_dir: &Path, conn: &Connection) -> CommandResult<()> {
    let assets=conn.prepare("select distinct a.content_id from document_assets a where a.published=0
        and not exists(select 1 from documents where content_id=a.content_id or published_id=a.content_id or fallback_id=a.content_id)
        and not exists(select 1 from document_assets p where p.content_id=a.content_id and p.published=1)").map_err(db_err)?.query_map([],|r|r.get::<_,String>(0)).map_err(db_err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)?;
    for asset in assets {
        remove_bytes(&files::assets::path(data_dir, &asset)?)?;
        conn.execute("delete from document_assets where content_id=?1", [&asset])
            .map_err(db_err)?;
        conn.execute("delete from files where id=?1", [&asset])
            .map_err(db_err)?;
    }
    Ok(())
}

pub(crate) fn cleanup_revisions(data_dir: &Path, conn: &Connection) -> CommandResult<()> {
    let assets=conn.prepare("select distinct a.content_id from document_assets a
        where not exists(select 1 from documents where content_id=a.content_id or published_id=a.content_id or fallback_id=a.content_id)
        and not exists(select 1 from sync_file_uploads where file_id=a.content_id)
        and not exists(select 1 from sync_file_deletes where file_id=a.content_id)").map_err(db_err)?.query_map([],|r|r.get::<_,String>(0)).map_err(db_err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)?;
    for asset in assets {
        if crate::asset_refs::is_leased(conn, &asset)? {
            continue;
        }
        remove_bytes(&files::assets::path(data_dir, &asset)?)?;
        conn.execute("delete from document_assets where content_id=?1", [&asset])
            .map_err(db_err)?;
        conn.execute("delete from files where id=?1", [&asset])
            .map_err(db_err)?;
    }
    Ok(())
}
