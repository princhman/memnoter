use crate::*;

pub(crate) mod module_rows {
    use crate::*;
    use rusqlite::Transaction;
    pub fn insert(tx: &Transaction<'_>, id: &str, name: &str, state: &[u8]) -> CommandResult<()> {
        tx.execute(
            "insert into modules (id, name) values (?1, ?2)",
            params![id, name],
        )
        .map_err(db_err)?;
        tx.execute(
            "insert into contents (module_id, state) values (?1, ?2)",
            params![id, state],
        )
        .map_err(db_err)?;
        tx.execute(
            "insert into search_index (module_id, title, body, math) values (?1, ?2, '', '')",
            params![id, name],
        )
        .map_err(db_err)?;
        Ok(())
    }
    pub fn insert_local(tx: &Transaction<'_>, id: &str, name: &str, state: &[u8]) -> CommandResult<()> {
        insert(tx, id, name, state)?;
        let placement = sidebar::append_module(tx, id)?;
        let change = match &placement {
            Some(placement) => sync::VaultChange::Created { name, placement },
            None => sync::VaultChange::Name(name),
        };
        sync::record_module(tx, id, change)?;
        Ok(())
    }
    pub fn rename(tx: &Transaction<'_>, id: &str, name: &str) -> CommandResult<()> {
        tx.execute(
            "update modules set name = ?2 where id = ?1",
            params![id, name],
        )
        .map_err(db_err)?;
        tx.execute(
            "update search_index set title = ?2 where module_id = ?1",
            params![id, name],
        )
        .map_err(db_err)?;
        Ok(())
    }
}

pub fn set_module_numbering(db: &Db, module_id: String, enabled: bool) -> CommandResult<()> {
    db.lock()?
        .execute(
            "update modules set heading_numbering = ?2 where id = ?1",
            params![module_id, enabled],
        )
        .map_err(db_err)?;
    Ok(())
}

pub fn create_module(db: &Db, name: String) -> CommandResult<String> {
    let mut conn = db.lock()?;
    let conn = conn.transaction().map_err(db_err)?;
    let id = Uuid::new_v4().to_string();

    module_rows::insert_local(&conn, &id, &name, &[])?;
    conn.commit().map_err(db_err)?;
    Ok(id)
}

pub fn modules(db: &Db) -> CommandResult<Vec<Module>> {
    let conn = db.lock()?;
    // Legacy modules without a placement keep their ID order across devices.
    let mut stmt = conn
        .prepare(
            "select m.id, m.name, m.heading_numbering, json_extract(s.data, '$.sort_order') as sidebar_order
             from modules m left join sidebar_items s on s.id = m.id and json_extract(s.data, '$.name') is null
             order by coalesce(sidebar_order, ?1), m.id",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([sidebar::UNPLACED_MODULE_ORDER], |row| {
            Ok(Module {
                id: row.get(0)?,
                name: row.get(1)?,
                heading_numbering: row.get(2)?,
            })
        })
        .map_err(db_err)?;

    let modules = rows.collect::<Result<Vec<Module>>>().map_err(db_err)?;

    Ok(modules)
}

pub fn rename_module(db: &Db, module_id: String, name: String) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let conn = conn.transaction().map_err(db_err)?;

    module_rows::rename(&conn, &module_id, &name)?;

    sync::record_module(&conn, &module_id, sync::VaultChange::Name(&name))?;
    conn.commit().map_err(db_err)?;
    Ok(())
}

pub fn delete_module_data(
    conn: &mut Connection,
    files_dir: &Path,
    module_id: &str,
) -> CommandResult<()> {
    delete_module_data_inner(conn, files_dir, module_id, true, false)
}

pub(crate) fn delete_remote_module_data(
    conn: &mut Connection,
    files_dir: &Path,
    module_id: &str,
) -> CommandResult<()> {
    delete_module_data_inner(conn, files_dir, module_id, false, false)
}

fn delete_module_data_inner(
    conn: &mut Connection,
    files_dir: &Path,
    module_id: &str,
    local: bool,
    onboarding: bool,
) -> CommandResult<()> {
    let tx = conn.transaction().map_err(db_err)?;
    let ownership = sync::ownership_mode(&tx)?;
    // Only surviving notes can retain files; the deleted history may be corrupt.
    asset_refs::retain_all(&tx, Some(module_id))?;
    // Stored faces (including retired ones) also retain assets. Transfer shared
    // files to a surviving note; deleting the uploader must not break copies.
    files::assets::retain_card_refs(&tx, module_id)?;
    tx.execute(
        "update files set module_id = (select min(module_id) from shared_image_refs
         where file_id = files.id and module_id <> ?1)
         where module_id = ?1 and file_type <> 'application/pdf'
         and not exists(select 1 from documents where id=files.id)
         and not exists(select 1 from document_assets where content_id=files.id)
         and exists(select 1 from shared_image_refs
         where file_id = files.id and module_id <> ?1)",
        [module_id],
    )
    .map_err(db_err)?;
    // Earlier builds moved only the document row. Repair any revisions still
    // attributed to the old owner before collecting files for deletion. A
    // conflict copy may also keep a revision alive in a different module.
    tx.execute(
        "update files set module_id=survivor.owner from (
            select a.content_id, min(coalesce(d.module_id,'')) as owner
            from document_assets a join documents d on d.id=a.document_id
            where d.kind<>'pdf' and d.module_id is not ?1 group by a.content_id
         ) survivor where files.id=survivor.content_id and files.module_id=?1",
        [module_id],
    )
    .map_err(db_err)?;
    // Ordinary stale image leases must not move a PDF. Only worksheet/future
    // modules can retain PDF provenance outside the deleting module.
    let survivors = tx
        .prepare("select module_id from contents where module_id<>?1 order by module_id")
        .map_err(db_err)?
        .query_map([module_id], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for survivor in survivors.into_iter().filter(|_| local || !ownership) {
        let doc = crate::worksheets::load(&tx, &survivor)?;
        if matches!(crate::worksheets::read(&doc), Ok(None)) {
            continue;
        }
        tx.execute(
            "update files set module_id=?2 where module_id=?1 and file_type='application/pdf'
            and exists(select 1 from shared_image_refs where module_id=?2 and file_id=files.id)",
            params![module_id, survivor],
        )
        .map_err(db_err)?;
    }
    let moved_documents = tx
        .prepare(
            "select documents.id from documents join files on files.id=documents.id
        where documents.kind='pdf' and documents.module_id=?1 and files.module_id<>?1",
        )
        .map_err(db_err)?
        .query_map([module_id], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    tx.execute("update documents set module_id=(select files.module_id from files where files.id=documents.id)
        where kind='pdf' and module_id=?1 and exists(select 1 from files where files.id=documents.id and files.module_id<>?1)", [module_id]).map_err(db_err)?;
    for id in moved_documents {
        let owner: String = tx
            .query_row(
                "select module_id from documents where id=?1",
                [&id],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        sync::record_document_retention(&tx, &id, module_id, &owner)?;
    }
    // Other devices learn the new owner, or a new device would look for the
    // image under the deleted note and never download it.
    sync::publish_file_owners(&tx)?;
    // Their audio goes below. With ownership moves another computer can still
    // bring a recording back, so it keeps its words as it keeps its bytes.
    if !ownership {
        for table in ["recording_transcripts", "recording_views", "recording_cuts", "recording_audio"] {
            tx.execute(
                &format!("delete from {table} where document_id in (select id from documents where module_id=?1 and kind='recording')"),
                [module_id],
            )
            .map_err(db_err)?;
        }
    }
    let files = {
        let mut stmt = tx
            .prepare("select id from files where module_id = ?1 union select id from documents where module_id = ?1")
            .map_err(db_err)?;
        let rows = stmt
            .query_map([module_id], |row| row.get::<_, String>(0))
            .map_err(db_err)?;
        rows.collect::<Result<Vec<_>>>().map_err(db_err)?
    };
    let mut remove = Vec::new();
    for id in &files {
        let is_pdf: bool = tx.query_row(
            "select exists(select 1 from documents where id=?1) or exists(select 1 from files where id=?1 and file_type='application/pdf')",
            [id], |r| r.get(0),
        ).map_err(db_err)?;
        if is_pdf && ownership {
            // The current owner's deletion hides the PDF (via the document
            // foreign key). Keep its bytes and wire checkpoints: an offline
            // owner move may still supersede this cascade.
            continue;
        }
        if is_pdf {
            crate::pdf_annotations::retire(&tx, id)?;
            if local {
                crate::documents::queue_deletion(&tx, id)?;
            }
        } else if !tx
            .query_row(
                "select exists(select 1 from document_assets where content_id=?1)",
                [id],
                |r| r.get::<_, bool>(0),
            )
            .map_err(db_err)?
        {
            sync::record_file_deleted(&tx, id)?;
        }
        remove.push(id);
    }
    let files = remove
        .into_iter()
        .map(|id| files::assets::path(files_dir.parent().ok_or("Invalid files directory")?, id))
        .collect::<CommandResult<Vec<_>>>()?;
    tx.execute(
        "delete from files where module_id = ?1 and (not ?2 or file_type <> 'application/pdf')",
        params![module_id, ownership],
    )
    .map_err(db_err)?;
    tx.execute("delete from search_index where module_id = ?1", [module_id])
        .map_err(db_err)?;
    // Ordinary module deletion preserves todos. The offline tour owns every
    // todo captured into its temporary module, including across reloads.
    if onboarding {
        tx.execute(
            "delete from todos where json_extract(data, '$.module_id') = ?1",
            [module_id],
        )
        .map_err(db_err)?;
    }
    // Foreign keys cascade to the document snapshot and all pending updates.
    tx.execute("delete from modules where id = ?1", [module_id])
        .map_err(db_err)?;
    crate::documents::remember_arrivals(&tx)?;
    // A restored card may now be the only one left with a moved history.
    let moved = crate::card_moves::cards_in(&tx, module_id)?;
    crate::card_moves::materialize(&tx, moved)?;
    tx.commit().map_err(db_err)?;

    for path in files {
        if let Err(error) = std::fs::remove_file(&path) {
            if error.kind() != std::io::ErrorKind::NotFound {
                // The module is already deleted; report disk cleanup separately.
                eprintln!(
                    "Failed to remove deleted module image {}: {error}",
                    path.display()
                );
            }
        }
    }
    Ok(())
}

pub fn delete_module(data_dir: &Path, db: &Db, module_id: String) -> CommandResult<()> {
    let files_dir = data_dir.join("files");
    let mut conn = db.lock()?;
    crate::worksheets::read(&crate::worksheets::load(&conn, &module_id)?)?;
    // Recorded first: if deleting fails halfway, reconciling finishes it.
    sync::record_module(&conn, &module_id, sync::VaultChange::Deleted)?;
    delete_module_data(&mut conn, &files_dir, &module_id)?;
    drop(conn);
    Ok(())
}

pub(crate) fn delete_onboarding_module(
    data_dir: &Path,
    db: &Db,
    module_id: String,
) -> CommandResult<()> {
    let mut conn = db.lock()?;
    if !sync::offline_preview(&conn)? {
        return Err("The onboarding walkthrough requires an offline preview vault".into());
    }
    delete_module_data_inner(&mut conn, &data_dir.join("files"), &module_id, true, true)
}

pub fn get_content(db: &Db, module_id: String) -> CommandResult<GetContentResponse> {
    let conn = db.lock()?;
    let state = conn
        .query_one(
            "select state from contents where module_id = ?1",
            params![&module_id],
            |row| row.get::<_, Vec<u8>>(0),
        )
        .map_err(db_err)?;

    let mut stmt = conn
        .prepare("select id, bytes from contents_updates where module_id = ?1 order by id asc")
        .map_err(db_err)?;

    let updates = stmt
        .query_map(params![&module_id], |row| {
            Ok(ContentUpdate {
                id: row.get(0)?,
                bytes: row.get(1)?,
            })
        })
        .map_err(db_err)?
        .collect::<Result<Vec<ContentUpdate>>>()
        .map_err(db_err)?;

    let mut files_stmt = conn
        .prepare("select id, file_type from files where module_id = ?1")
        .map_err(db_err)?;

    let mut files = files_stmt
        .query_map(params![&module_id], |row| {
            Ok(FileType {
                id: row.get(0)?,
                path: String::new(),
                file_type: row.get(1)?,
            })
        })
        .map_err(db_err)?
        .collect::<Result<Vec<FileType>>>()
        .map_err(db_err)?;

    for file in &mut files {
        file.path = files::assets::path(&db.data_dir, &file.id)?
            .to_str()
            .ok_or("Invalid file path")?
            .to_owned();
    }

    Ok(GetContentResponse {
        state,
        updates,
        files,
    })
}

pub fn add_update(db: &Db, module_id: String, bytes: Vec<u8>) -> CommandResult<ContentUpdate> {
    let mut conn = db.lock()?;
    // The outbox row commits with the update, so no saved edit goes unsynced.
    let tx = conn.transaction().map_err(db_err)?;

    let after = crate::worksheets::load(&tx, &module_id)?;
    let before = crate::worksheets::read(&after)?;
    let admitted = crate::worksheets::admitted_assets(&after);
    if !bytes.is_empty() {
        use yrs::{updates::decoder::Decode, Transact, Update};
        after
            .transact_mut()
            .apply_update(Update::decode_v1(&bytes).map_err(db_err)?)
            .map_err(db_err)?;
    }
    crate::worksheets::admit(&tx, &module_id, before, &admitted, &after)?;
    tx.execute(
        "insert into contents_updates (module_id, bytes, created_at) values (?1, ?2, ?3)",
        params![module_id, bytes, Utc::now().timestamp_millis()],
    )
    .map_err(db_err)?;
    let id = tx.last_insert_rowid();
    sync::record_update(&tx, &module_id, &bytes)?;
    tx.commit().map_err(db_err)?;
    // The save already replayed the note; its index writes need not again.
    remember_snapshot(db, &conn, &module_id, &after)?;
    drop(conn);

    Ok(ContentUpdate { id, bytes })
}

pub fn save_compaction(
    db: &Db,
    module_id: String,
    new_state: Vec<u8>,
    update_id: i64,
) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    // Keep leases and snapshot replacement atomic. Capture intermediate saved
    // revisions before discarding them, then validate/capture the new snapshot.
    let before = crate::worksheets::load(&tx, &module_id)?;
    let old_bank = crate::worksheets::read(&before)?;
    let admitted = crate::worksheets::admitted_assets(&before);
    use yrs::{ReadTxn, StateVector, Transact};
    // A client may never have seen worksheet writes below its watermark.
    // Merge its state into the authoritative prefix before retiring any rows.
    let after = crate::worksheets::load_through(&tx, &module_id, update_id)?;
    if !new_state.is_empty() {
        use yrs::{updates::decoder::Decode, Transact, Update};
        after
            .transact_mut()
            .apply_update(Update::decode_v1(&new_state).map_err(db_err)?)
            .map_err(db_err)?;
    }
    let new_state = after
        .transact()
        .encode_state_as_update_v1(&StateVector::default());
    // Validate against the full current document, including rows above the watermark.
    {
        use yrs::{updates::decoder::Decode, Update};
        before
            .transact_mut()
            .apply_update(Update::decode_v1(&new_state).map_err(db_err)?)
            .map_err(db_err)?;
    }
    crate::worksheets::admit(&tx, &module_id, old_bank, &admitted, &before)?;
    asset_refs::retain_module(&tx, &module_id)?;
    tx.execute(
        "update contents set state = ?1 where module_id = ?2",
        params![new_state, module_id],
    )
    .map_err(db_err)?;
    tx.execute(
        "delete from contents_updates where module_id = ?1 and id <= ?2",
        params![module_id, update_id],
    )
    .map_err(db_err)?;
    asset_refs::retain_module(&tx, &module_id)?;
    tx.commit().map_err(db_err)?;
    // A compaction may keep the update count and state length it replaced.
    db.note_snapshots.lock().map_err(db_err)?.remove(&module_id);
    Ok(())
}

// An index generated in one window may reach disk after another window's
// saved edit. Deletes must count even when the state vector did not change.
pub const STALE_NOTE: &str = "Note changed in another window";

type StorageKey = (Option<i64>, i64, i64);

#[derive(Clone)]
pub(crate) struct StoredSnapshot {
    key: StorageKey,
    snapshot: yrs::Snapshot,
}

// Saved updates only ever get new ids; compaction and restore change the
// count or the compacted state, so a changed note never keeps its key.
fn storage_key(conn: &rusqlite::Connection, module_id: &str) -> CommandResult<StorageKey> {
    conn.query_row(
        "select (select max(id) from contents_updates where module_id = ?1),
                (select count(*) from contents_updates where module_id = ?1),
                coalesce((select length(state) from contents where module_id = ?1), -1)",
        [module_id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .map_err(db_err)
}

pub(crate) fn remember_snapshot(
    db: &Db,
    conn: &rusqlite::Connection,
    module_id: &str,
    doc: &yrs::Doc,
) -> CommandResult<()> {
    use yrs::{ReadTxn, Transact};
    let stored = StoredSnapshot {
        key: storage_key(conn, module_id)?,
        snapshot: doc.transact().snapshot(),
    };
    db.note_snapshots
        .lock()
        .map_err(db_err)?
        .insert(module_id.to_owned(), stored);
    Ok(())
}

// Errors with STALE_NOTE when the snapshot is not the stored note's, so the
// caller indexes the stored note instead of keeping a window's older view.
pub(crate) fn check_note_snapshot(
    db: &Db,
    conn: &rusqlite::Connection,
    module_id: &str,
    snapshot: &[u8],
) -> CommandResult<()> {
    use yrs::{updates::decoder::Decode, Snapshot};
    let expected = Snapshot::decode_v1(snapshot).map_err(db_err)?;
    let key = storage_key(conn, module_id)?;
    let cached = db
        .note_snapshots
        .lock()
        .map_err(db_err)?
        .get(module_id)
        .filter(|s| s.key == key)
        .cloned();
    let actual = match cached {
        Some(stored) => stored.snapshot,
        None => {
            let doc = crate::worksheets::load(conn, module_id)?;
            remember_snapshot(db, conn, module_id, &doc)?;
            use yrs::{ReadTxn, Transact};
            let snapshot = doc.transact().snapshot();
            snapshot
        }
    };
    if expected == actual {
        Ok(())
    } else {
        Err(STALE_NOTE.into())
    }
}
