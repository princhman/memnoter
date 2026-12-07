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
    contract["MAX_FILE_BYTES"].as_u64().expect("file limit")
}

fn validate_size(size: u64) -> CommandResult<()> {
    if size > max_file_bytes() {
        let mb = (size as f64 / (1024.0 * 1024.0)).round() as u64;
        return Err(format!("This PDF is {mb} MB. The limit is 50 MB. Try a PDF compression tool to reduce its size."));
    }
    Ok(())
}

pub fn add_document(
    data_dir: &Path,
    db: &Db,
    module_id: Option<String>,
    path: String,
) -> CommandResult<DocumentRecord> {
    let path = Path::new(&path);
    let file = std::fs::File::open(path).map_err(db_err)?;
    validate_size(file.metadata().map_err(db_err)?.len())?;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid PDF name")?
        .to_owned();
    // Bound the read too, in case the source grows after the metadata check.
    let mut bytes = Vec::new();
    file.take(max_file_bytes() + 1)
        .read_to_end(&mut bytes)
        .map_err(db_err)?;
    add_document_bytes(data_dir, db, module_id, name, bytes)
}

pub fn add_document_bytes(
    data_dir: &Path,
    db: &Db,
    module_id: Option<String>,
    name: String,
    bytes: Vec<u8>,
) -> CommandResult<DocumentRecord> {
    validate_size(bytes.len() as u64)?;
    if !bytes.starts_with(b"%PDF-") {
        return Err("This file is not a PDF".into());
    }
    let id = Uuid::new_v4().to_string();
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
            "insert into files(id,module_id,path,file_type) values (?1,?2,?3,'application/pdf')",
            params![
                id,
                module_id.as_deref().unwrap_or_default(),
                path.to_string_lossy()
            ],
        )
        .map_err(db_err)?;
        tx.execute(
            "insert into documents(id,module_id,name,size,created_at) values (?1,?2,?3,?4,max(?5, (select coalesce(max(created_at), 0) + 1 from documents)))",
            params![
                id,
                module_id,
                name,
                bytes.len() as i64,
                Utc::now().timestamp_millis()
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
        remember_arrivals(&tx)?;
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
    "select d.id,coalesce(d.module_id, ''),coalesce(m.name, ''),d.name,d.size,d.page_count,d.created_at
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
    })
}

fn with_availability(data_dir: &Path, mut record: DocumentRecord) -> CommandResult<DocumentRecord> {
    record.available = files::assets::path(data_dir, &record.id)?.is_file();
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
    .map(|row| with_availability(data_dir, row.map_err(db_err)?))
    .collect()
}

fn document_record(data_dir: &Path, conn: &Connection, id: &str) -> CommandResult<DocumentRecord> {
    let record = conn
        .query_row(&format!("{SELECT_DOCUMENT} where d.id=?1"), [id], from_row)
        .optional()
        .map_err(db_err)?
        .ok_or("Document not found")?;
    with_availability(data_dir, record)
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
            return Ok(std::fs::symlink_metadata(&marker).is_ok_and(|meta| meta.is_file())
                && std::fs::read_to_string(&marker).is_ok_and(|path| {
                    db.data_dir
                        .canonicalize()
                        .is_ok_and(|dir| dir == Path::new(path.trim_end_matches(['\r', '\n'])))
                }));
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
            tx.execute(
                "update documents set module_id=?2 where id=?1",
                params![id, target.module_id],
            )
            .map_err(db_err)?;
            tx.execute(
                "update files set module_id=?2 where id=?1 and file_type='application/pdf'",
                params![id, target.module_id.as_deref().unwrap_or_default()],
            )
            .map_err(db_err)?;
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
    let path = files::assets::path(data_dir, id)?;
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
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    if remove_rows(&tx, id)? {
        remember_arrivals(&tx)?;
    }
    tx.commit().map_err(db_err)?;
    remove_bytes(&path)
}

pub(crate) fn remove_rows(conn: &rusqlite::Transaction<'_>, id: &str) -> CommandResult<bool> {
    crate::pdf_annotations::retire(conn, id)?;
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

pub fn document_path(data_dir: &Path, db: &Db, id: String) -> CommandResult<String> {
    let conn = db.lock()?;
    let record = document_record(data_dir, &conn, &id)?;
    if !record.available {
        return Err("PDF is unavailable".into());
    }
    std::fs::canonicalize(files::assets::path(data_dir, &id)?)
        .map_err(db_err)?
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| "File path is not valid UTF-8".into())
}
