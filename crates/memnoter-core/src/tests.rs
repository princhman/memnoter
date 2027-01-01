use super::*;

#[test]
fn core_rejects_relative_directories_before_creating_database_files() {
    let relative = PathBuf::from(format!("memnoter-relative-{}", Uuid::new_v4()));
    let result = Core::open(&relative);
    let created = relative.exists();
    let failure = result.err();
    if created {
        std::fs::remove_dir_all(&relative).unwrap();
    }
    let failure = failure.expect("relative directories must be rejected");
    assert!(failure.contains("absolute"), "{failure}");
    assert!(!created);
}

#[test]
fn onboarding_sandbox_starts_empty_and_cannot_enable_sync_or_emit_outbox_entries() {
    let temp = tempfile::tempdir().unwrap();
    let existing = temp.path().join("existing");
    let real = Core::open(&existing).unwrap();
    create_module(&real.db, "Existing notes".into()).unwrap();
    assert!(Core::create_onboarding_sandbox(existing).is_err());
    assert!(!sync::sync_status(&real.db).unwrap().offline_preview);

    let dir = temp.path().join("sandbox");
    let sandbox = Core::create_onboarding_sandbox(dir.clone()).unwrap();
    assert!(modules(&sandbox.db).unwrap().is_empty());
    let status = sync::sync_status(&sandbox.db).unwrap();
    assert!(status.offline_preview);
    assert!(status.account.is_none());
    assert!(sync::sync_enable(&sandbox.db, "example account".into()).is_err());
    let module = create_module(&sandbox.db, "Biology".into()).unwrap();
    add_update(&sandbox.db, module.clone(), vec![0, 0]).unwrap();
    let pending: i64 = sandbox.db.lock().unwrap()
        .query_row("select count(*) from sync_outbox", [], |row| row.get(0))
        .unwrap();
    assert_eq!(pending, 0);
    content::delete_onboarding_module(sandbox.data_dir(), &sandbox.db, module).unwrap();
    drop(sandbox);

    let reopened = Core::open(&dir).unwrap();
    assert!(sync::sync_status(&reopened.db).unwrap().offline_preview);
    assert!(modules(&reopened.db).unwrap().is_empty());
    assert_eq!(modules(&real.db).unwrap()[0].name, "Existing notes");
}

struct Fixture {
    dir: std::path::PathBuf,
    core: Core,
}

impl std::ops::Deref for Fixture {
    type Target = Core;
    fn deref(&self) -> &Core {
        &self.core
    }
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("notes-cleanup-{}", Uuid::new_v4()));
        let core = Core::open(&dir).unwrap();
        let db = &core.db;
        {
            let conn = db.conn.lock().unwrap();
            conn.execute_batch(
                "insert into modules (id, name) values ('note', 'Note'), ('other', 'Other');
                     insert into contents values ('note', X'0000'), ('other', X'0000');
                     insert into contents_updates values (7, 'note', X'0000', 0);",
            )
            .unwrap();
        }
        Self { dir, core }
    }

    fn index(
        &self,
        module: &str,
        body: &str,
        math: &str,
        version: i64,
        backfill: bool,
    ) -> CommandResult<()> {
        index_note(
            &self.db,
            module.into(),
            body.into(),
            math.into(),
            version,
            backfill,
            None,
        )
    }

    fn file(&self, module: &str) -> String {
        save_file(
            &self.dir,
            &self.db,
            module.into(),
            b"image bytes".to_vec(),
            "image/png".into(),
        )
        .unwrap()
        .id
    }

    fn file_with_id(&self, module: &str, id: String) -> String {
        let status: serde_json::Value =
            serde_json::from_str(&dispatch(&self.core, "sync_status", "{}").unwrap()).unwrap();
        dispatch(
            &self.core,
            "sync_store_file",
            &serde_json::json!({
                "fileId": id, "moduleId": module, "fileType": "image/png",
                "bytes": b"image bytes".to_vec(), "generation": status["generation"],
            })
            .to_string(),
        )
        .unwrap();
        id
    }

    fn cleanup(&self, ids: &[String], state: &[u8], update_id: i64) -> Vec<String> {
        cleanup_files(
            &self.dir,
            &self.db,
            "note".into(),
            ids.to_vec(),
            state.to_vec(),
            update_id,
        )
        .unwrap()
    }

    fn row_exists(&self, id: &str) -> bool {
        ["note", "other"]
            .iter()
            .filter_map(|module| {
                dispatch(
                    &self.core,
                    "get_content",
                    &serde_json::json!({"moduleId":module}).to_string(),
                )
                .ok()
            })
            .any(|raw| {
                let content: serde_json::Value = serde_json::from_str(&raw).unwrap();
                content["files"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|file| file["id"] == id)
            })
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn module_numbering_migration_defaults_off_and_preserves_each_module() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch("create table modules(id TEXT PRIMARY KEY, name TEXT NOT NULL); insert into modules (id, name) values ('a', 'A'), ('b', 'B');").unwrap();
    migrate_module_numbering(&conn).unwrap();
    assert!(!conn
        .query_row(
            "select heading_numbering from modules where id='a'",
            [],
            |row| row.get::<_, bool>(0)
        )
        .unwrap());
    conn.execute("update modules set heading_numbering=1 where id='a'", [])
        .unwrap();
    migrate_module_numbering(&conn).unwrap();
    assert!(conn
        .query_row(
            "select heading_numbering from modules where id='a'",
            [],
            |row| row.get::<_, bool>(0)
        )
        .unwrap());
    assert!(!conn
        .query_row(
            "select heading_numbering from modules where id='b'",
            [],
            |row| row.get::<_, bool>(0)
        )
        .unwrap());
}

#[test]
fn deleting_module_removes_its_data_and_images_but_preserves_other_modules() {
    let f = Fixture::new();
    let image = f.file("note");
    let missing_image = f.file("note");
    let other_image = f.file("other");
    let files_dir = f.dir.join("files");
    std::fs::remove_file(files_dir.join(&missing_image)).unwrap();

    let mut conn = f.db.lock().unwrap();
    delete_module_data(&mut conn, &files_dir, "note").unwrap();
    for table in ["contents", "contents_updates", "files"] {
        let count: i64 = conn
            .query_one(
                &format!("select count(*) from {table} where module_id = 'note'"),
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0, "{table} retained deleted module data");
    }
    let modules: Vec<String> = conn
        .prepare("select id from modules")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_>>()
        .unwrap();
    assert_eq!(modules, vec!["other"]);
    let other_state: Vec<u8> = conn
        .query_one(
            "select state from contents where module_id = 'other'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(other_state, vec![0, 0]);
    drop(conn);
    assert!(!files_dir.join(image).exists());
    assert!(files_dir.join(&other_image).exists());
    assert!(f.row_exists(&other_image));
}

#[test]
fn deleting_corrupt_note_skips_its_history_and_preserves_surviving_image_references() {
    use yrs::{ReadTxn, Transact, Xml, XmlElementPrelim, XmlFragment};
    for corrupt_snapshot in [true, false] {
        let f = Fixture::new();
        let shared = f.file("note");
        let unused = f.file("note");
        let doc = yrs::Doc::new();
        let root = doc.get_or_insert_xml_fragment("default");
        let mut txn = doc.transact_mut();
        let image = root.insert(&mut txn, 0, XmlElementPrelim::empty("image"));
        image.insert_attribute(&mut txn, "fileId", shared.clone());
        let state = txn.encode_state_as_update_v1(&yrs::StateVector::default());
        let mut conn = f.db.lock().unwrap();
        conn.execute(
            "update contents set state = ?1 where module_id = 'other'",
            [state],
        )
        .unwrap();
        conn.execute_batch(if corrupt_snapshot {
            "update contents set state = X'FF' where module_id = 'note'"
        } else {
            "update contents_updates set bytes = X'FF' where module_id = 'note'"
        })
        .unwrap();

        delete_module_data(&mut conn, &f.dir.join("files"), "note").unwrap();
        let owner: String = conn
            .query_row(
                "select module_id from files where id = ?1",
                [&shared],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(owner, "other");
        let note_exists: bool = conn
            .query_row(
                "select exists(select 1 from modules where id = 'note')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(!note_exists);
        drop(conn);
        assert!(f.row_exists(&shared));
        assert!(!f.row_exists(&unused));
        assert!(f.dir.join("files").join(shared).is_file());
        assert!(!f.dir.join("files").join(unused).exists());
    }
}

#[test]
fn cleanup_removes_only_requested_files_owned_by_the_note() {
    let f = Fixture::new();
    let unused = f.file("note");
    let retained = f.file("note");
    let other = f.file("other");
    assert_eq!(
        f.cleanup(&[unused.clone(), other.clone()], &[0, 0], 7),
        vec![unused.clone()]
    );
    assert!(!f.row_exists(&unused));
    assert!(!f.dir.join("files").join(&unused).exists());
    for id in [&retained, &other] {
        assert!(f.row_exists(id));
        assert_eq!(
            std::fs::read(f.dir.join("files").join(id)).unwrap(),
            b"image bytes"
        );
    }
    assert!(f.cleanup(&[unused], &[0, 0], 7).is_empty());
}

#[test]
fn card_assets_survive_cleanup_and_source_deletion_preserves_foreign_cards() {
    let f = Fixture::new();
    let id = f.file("note");
    let face = serde_json::json!({"version":1,"fileId":id,"imageId":"image","targetMaskId":"mask","masks":[]}).to_string();
    {
        let conn = f.db.conn.lock().unwrap();
        conn.execute(
            "insert into cards (id,module_id,kind,front,back,due_at,created_at,updated_at)
                values ('image:o:mask','other','occlusion',?1,?1,0,0,0)",
            [&face],
        )
        .unwrap();
    }
    assert!(f.cleanup(std::slice::from_ref(&id), &[0, 0], 7).is_empty());
    assert!(f.row_exists(&id));
    f.db.conn
        .lock()
        .unwrap()
        .execute("update cards set deleted_at = 1", [])
        .unwrap();
    assert!(f.cleanup(std::slice::from_ref(&id), &[0, 0], 7).is_empty());
    f.db.conn
        .lock()
        .unwrap()
        .execute("update cards set deleted_at = null", [])
        .unwrap();
    delete_module_data(&mut f.db.conn.lock().unwrap(), &f.dir.join("files"), "note").unwrap();
    assert!(f.row_exists(&id));
    assert!(f.dir.join("files").join(id).exists());
    let retired: bool =
        f.db.conn
            .lock()
            .unwrap()
            .query_one(
                "select deleted_at is not null from cards where id = 'image:o:mask'",
                [],
                |r| r.get(0),
            )
            .unwrap();
    assert!(!retired);
}

#[test]
fn unopened_plain_copy_survives_owner_cleanup_after_restart() {
    let f = Fixture::new();
    // Real Yjs bytes guard the JS/Rust storage protocol, including nested
    // inline masked images and an ordinary image with no card face.
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../apps/shared-ui/tests/fixtures/shared-images-yjs.json"
    ))
    .unwrap();
    let id = f.file_with_id("note", fixture["fileId"].as_str().unwrap().to_owned());
    let state: Vec<u8> = serde_json::from_value(fixture["state"].clone()).unwrap();
    let updates: Vec<Vec<u8>> = serde_json::from_value(fixture["updates"].clone()).unwrap();
    {
        let conn = f.db.conn.lock().unwrap();
        conn.execute(
            "update contents set state = ?1 where module_id = 'other'",
            [state],
        )
        .unwrap();
        for (i, bytes) in updates.iter().enumerate() {
            conn.execute(
                "insert into contents_updates values (?1, 'other', ?2, 0)",
                params![8 + i as i64, bytes],
            )
            .unwrap();
        }
    }
    // Reopen storage: no React document or card face has ever indexed B.
    let restarted = open_db(&f.dir).unwrap();
    assert!(cleanup_files(
        &f.dir,
        &restarted,
        "note".into(),
        vec![id.clone()],
        vec![0, 0],
        7
    )
    .unwrap()
    .is_empty());
    assert!(f.dir.join("files").join(&id).is_file());
    assert!(f.row_exists(&id));
    delete_module_data(
        &mut restarted.conn.lock().unwrap(),
        &f.dir.join("files"),
        "note",
    )
    .unwrap();
    assert!(f.row_exists(&id));
    assert!(f.dir.join("files").join(&id).is_file());
    delete_module_data(
        &mut restarted.conn.lock().unwrap(),
        &f.dir.join("files"),
        "other",
    )
    .unwrap();
    assert!(!f.row_exists(&id));
    assert!(!f.dir.join("files").join(&id).exists());
}

#[test]
fn owner_cleanup_cannot_delete_referenced_drawing_source_or_preview() {
    use yrs::{ReadTxn, Transact, Xml, XmlElementPrelim, XmlFragment};
    let f = Fixture::new();
    let preview = f.file("note");
    let source = f.file("note");
    let unused = f.file("note");
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let image = root.insert(&mut txn, 0, XmlElementPrelim::empty("image"));
    image.insert_attribute(&mut txn, "fileId", preview.clone());
    image.insert_attribute(
        &mut txn,
        "drawing",
        yrs::Any::from_json(
            &serde_json::json!({
                "version": 1, "sourceId": source, "previewId": preview
            })
            .to_string(),
        )
        .unwrap(),
    );
    let state = txn.encode_state_as_update_v1(&yrs::StateVector::default());
    drop(txn);
    f.db.lock()
        .unwrap()
        .execute(
            "update contents set state=?1 where module_id='note'",
            [&state],
        )
        .unwrap();
    let removed = cleanup_files(
        &f.dir,
        &f.db,
        "note".into(),
        vec![preview.clone(), source.clone(), unused.clone()],
        state,
        7,
    )
    .unwrap();
    assert_eq!(removed, vec![unused]);
    for id in [source, preview] {
        assert!(f.row_exists(&id));
        assert!(f.dir.join("files").join(id).is_file());
    }
}

#[test]
fn copied_image_and_drawing_assets_survive_removal_compaction_and_restart() {
    use yrs::{ReadTxn, Transact, Xml, XmlElementPrelim, XmlFragment};
    let f = Fixture::new();
    let id = f.file("note");
    let source_id = f.file("note");
    let preview_id = f.file("note");
    let retained = vec![id.clone(), source_id.clone(), preview_id.clone()];
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let image = root.insert(&mut txn, 0, XmlElementPrelim::empty("inlineImage"));
    image.insert_attribute(&mut txn, "fileId", id.clone());
    image.insert_attribute(
        &mut txn,
        "drawing",
        yrs::Any::from_json(
            &serde_json::json!({
                "version": 1, "sourceId": source_id, "previewId": preview_id
            })
            .to_string(),
        )
        .unwrap(),
    );
    let inserted = txn.encode_state_as_update_v1(&yrs::StateVector::default());
    drop(txn);
    root.remove_range(&mut doc.transact_mut(), 0, 1);
    let removed = doc
        .transact()
        .encode_state_as_update_v1(&yrs::StateVector::default());
    {
        let mut conn = f.db.lock().unwrap();
        conn.execute(
            "insert into contents_updates values (8, 'other', ?1, 0)",
            [&inserted],
        )
        .unwrap();
        conn.execute(
            "insert into contents_updates values (9, 'other', ?1, 0)",
            [&removed],
        )
        .unwrap();
        {
            drop(conn);
            let result = save_compaction(&f.db, "other".into(), removed.clone(), 9);
            conn = f.db.lock().unwrap();
            result
        }
        .unwrap();
        let pending: i64 = conn
            .query_row(
                "select count(*) from contents_updates where module_id='other'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(pending, 0);
    }
    let restarted = open_db(&f.dir).unwrap();
    assert!(cleanup_files(
        &f.dir,
        &restarted,
        "note".into(),
        retained.clone(),
        vec![0, 0],
        7
    )
    .unwrap()
    .is_empty());
    // The persisted destination tree is empty, but its undo lease survives.
    delete_module_data(
        &mut restarted.conn.lock().unwrap(),
        &f.dir.join("files"),
        "note",
    )
    .unwrap();
    for asset in &retained {
        assert_eq!(
            std::fs::read(f.dir.join("files").join(asset)).unwrap(),
            b"image bytes"
        );
    }
    delete_module_data(
        &mut restarted.conn.lock().unwrap(),
        &f.dir.join("files"),
        "other",
    )
    .unwrap();
    for asset in &retained {
        assert!(!f.row_exists(asset));
    }
}

#[test]
fn same_payload_insert_and_delete_keeps_foreign_drawing_assets_for_undo() {
    use yrs::{ReadTxn, Transact, Xml, XmlElementPrelim, XmlFragment};
    let f = Fixture::new();
    let source = f.file("note");
    let preview = f.file("note");
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let image = root.insert(&mut txn, 0, XmlElementPrelim::empty("image"));
    image.insert_attribute(&mut txn, "fileId", preview.clone());
    image.insert_attribute(
        &mut txn,
        "drawing",
        yrs::Any::from_json(
            &serde_json::json!({
                "version":1,"sourceId":source,"previewId":preview
            })
            .to_string(),
        )
        .unwrap(),
    );
    drop(txn);
    let mut txn = doc.transact_mut();
    root.remove_range(&mut txn, 0, 1);
    // Capture before the producer drops undo-kept content during GC. This is
    // a valid complete payload whose final visible tree has no image.
    let complete = txn.encode_state_as_update_v1(&yrs::StateVector::default());
    drop(txn);
    f.db.lock()
        .unwrap()
        .execute(
            "insert into contents_updates values (8, 'other', ?1, 0)",
            [&complete],
        )
        .unwrap();
    let assets = vec![source.clone(), preview.clone()];
    assert!(f.cleanup(&assets, &[0, 0], 7).is_empty());
    save_compaction(&f.db, "other".into(), complete, 8).unwrap();
    delete_module_data(&mut f.db.lock().unwrap(), &f.dir.join("files"), "note").unwrap();
    for id in assets {
        assert!(f.row_exists(&id));
        assert!(f.dir.join("files").join(id).is_file());
    }
}

#[test]
fn self_contained_image_history_updates_do_not_block_owner_deletion() {
    use yrs::{ReadTxn, Text, Transact, Xml, XmlElementPrelim, XmlFragment, XmlTextPrelim};
    let f = Fixture::new();
    let id = f.file("note");
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let paragraph = root.insert(&mut txn, 0, XmlElementPrelim::empty("paragraph"));
    let text = paragraph.insert(&mut txn, 0, XmlTextPrelim::new("edited text"));
    let image = root.insert(&mut txn, 1, XmlElementPrelim::empty("image"));
    image.insert_attribute(&mut txn, "fileId", id.clone());
    drop(txn);
    let mut txn = doc.transact_mut();
    text.remove_range(&mut txn, 0, 3);
    // A reconnect/snapshot update contains both its structs and their deletes.
    let update = txn.encode_state_as_update_v1(&yrs::StateVector::default());
    drop(txn);
    f.db.lock()
        .unwrap()
        .execute(
            "insert into contents_updates values (8, 'other', ?1, 0)",
            [&update],
        )
        .unwrap();
    assert!(f.cleanup(std::slice::from_ref(&id), &[0, 0], 7).is_empty());
    delete_module_data(&mut f.db.lock().unwrap(), &f.dir.join("files"), "note").unwrap();
    assert!(f.row_exists(&id));
    assert!(f.dir.join("files").join(id).is_file());
}

#[test]
fn reversed_image_updates_cannot_authorize_cleanup_or_compaction() {
    use yrs::{ReadTxn, Transact, Xml, XmlElementPrelim, XmlFragment};
    let f = Fixture::new();
    let id = f.file("note");
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let image = root.insert(&mut txn, 0, XmlElementPrelim::empty("image"));
    image.insert_attribute(&mut txn, "fileId", id.clone());
    let inserted = txn.encode_state_as_update_v1(&yrs::StateVector::default());
    drop(txn);
    let mut txn = doc.transact_mut();
    root.remove_range(&mut txn, 0, 1);
    let removal = txn.encode_update_v1();
    let final_state = txn.encode_state_as_update_v1(&yrs::StateVector::default());
    drop(txn);
    let mut conn = f.db.lock().unwrap();
    conn.execute(
        "insert into contents_updates values (8, 'other', ?1, 0)",
        [&removal],
    )
    .unwrap();
    conn.execute(
        "insert into contents_updates values (9, 'other', ?1, 0)",
        [&inserted],
    )
    .unwrap();
    assert!({
        drop(conn);
        let result = cleanup_files(
            &f.dir,
            &f.db,
            "note".into(),
            vec![id.clone()],
            vec![0, 0],
            7,
        );
        conn = f.db.lock().unwrap();
        result
    }
    .is_err());
    assert!({
        drop(conn);
        let result = save_compaction(&f.db, "other".into(), final_state.clone(), 9);
        conn = f.db.lock().unwrap();
        result
    }
    .is_err());
    // Deleting its owner still works; the unreadable note keeps the image.
    delete_module_data(&mut conn, &f.dir.join("files"), "note").unwrap();
    assert!(f.dir.join("files").join(&id).is_file());
}

#[test]
fn invalid_or_incomplete_foreign_notes_cannot_authorize_destruction() {
    use yrs::{ReadTxn, Transact, Xml, XmlElementPrelim, XmlFragment};
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let id = uuid::Uuid::new_v4().to_string();
    let image = root.insert(&mut txn, 0, XmlElementPrelim::empty("image"));
    let before = txn.state_vector();
    image.insert_attribute(&mut txn, "fileId", id.clone());
    let partial = txn.encode_state_as_update_v1(&before);
    for bytes in [vec![255], partial] {
        let f = Fixture::new();
        let id = f.file("note");
        let mut conn = f.db.lock().unwrap();
        conn.execute(
            "update contents set state = ?1 where module_id='other'",
            [bytes],
        )
        .unwrap();
        assert!({
            drop(conn);
            let result = cleanup_files(
                &f.dir,
                &f.db,
                "note".into(),
                vec![id.clone()],
                vec![0, 0],
                7,
            );
            conn = f.db.lock().unwrap();
            result
        }
        .is_err());
        // The note can go, but an unreadable survivor keeps all its files.
        delete_module_data(&mut conn, &f.dir.join("files"), "note").unwrap();
        drop(conn);
        assert!(f.dir.join("files").join(&id).is_file());
        assert!(f.row_exists(&id));
    }
}

#[test]
fn stale_snapshots_never_remove_files() {
    let f = Fixture::new();
    let id = f.file("note");
    for (state, update_id) in [(vec![0], 7), (vec![0, 0], 6)] {
        assert!(f
            .cleanup(std::slice::from_ref(&id), &state, update_id)
            .is_empty());
        assert!(f.row_exists(&id));
        assert!(f.dir.join("files").join(&id).exists());
    }
}

#[test]
fn failed_removals_remain_retryable_and_missing_files_are_cleaned_up() {
    let f = Fixture::new();
    let id = f.file("note");
    let path = f.dir.join("files").join(&id);
    std::fs::remove_file(&path).unwrap();
    // A directory at the file path reliably fails remove_file, even as root.
    std::fs::create_dir(&path).unwrap();
    assert!(f.cleanup(std::slice::from_ref(&id), &[0, 0], 7).is_empty());
    assert!(f.row_exists(&id));
    std::fs::remove_dir(&path).unwrap();
    assert_eq!(
        f.cleanup(std::slice::from_ref(&id), &[0, 0], 7),
        vec![id.clone()]
    );
    assert!(!f.row_exists(&id));
}

fn search_ids(db: &Db, query: &str) -> Vec<String> {
    search_notes(db, query.into(), 20)
        .unwrap()
        .into_iter()
        .map(|result| result.module_id)
        .collect()
}

#[test]
fn search_ranks_titles_first_and_marks_matches() {
    let f = Fixture::new();
    f.index("note", "about the integral sign", "", 1, false)
        .unwrap();
    f.index("other", "nothing here", r"\int_0^1 f(x)\,dx", 1, false)
        .unwrap();
    dispatch(
        &f.core,
        "rename_module",
        &serde_json::json!({"moduleId":"other","name":"Integrals"}).to_string(),
    )
    .unwrap();

    let results = search_notes(&f.db, "integ".into(), 10).unwrap();
    let ids: Vec<_> = results.iter().map(|r| r.module_id.as_str()).collect();
    assert_eq!(ids, ["other", "note"]);
    assert_eq!(results[0].name_marked, "\u{2}Integrals\u{3}");
    assert!(results[1].snippet.contains("\u{2}integral\u{3}"));

    // LaTeX source is searchable, and the snippet comes from the math column.
    let results = search_notes(&f.db, r"\int_0".into(), 10).unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].snippet, "\\\u{2}int_0\u{3}^1 f(x)\\,dx");
    // Every term must match.
    assert_eq!(search_ids(&f.db, "integral nothing"), Vec::<String>::new());
    // Diacritics and case are folded.
    assert_eq!(search_ids(&f.db, "ÍNTEGRAL SÍGN"), ["note"]);
}

#[test]
fn search_never_fails_on_fts_syntax() {
    let f = Fixture::new();
    f.index("note", "and or not near title body", "", 1, false)
        .unwrap();
    for query in [
        "\"",
        "\"\"",
        "-",
        "-foo",
        "AND",
        "foo AND",
        "OR NOT",
        "(",
        ")",
        "(foo",
        "*",
        "foo*",
        "^",
        "title:",
        "title:foo",
        "NEAR(a b)",
        "{title body}: x",
        "a + b",
        "'",
        "\\",
        "\u{0}",
        "😀",
        "a\"b",
        "and",
        "not",
        "x OR",
        "",
    ] {
        assert!(
            search_notes(&f.db, query.into(), 10).is_ok(),
            "query {query:?} failed"
        );
    }
    assert_eq!(search_ids(&f.db, "AND"), ["note"]);
    assert_eq!(search_ids(&f.db, "near"), ["note"]);
    // A column filter is literal text, not a filter.
    assert_eq!(search_ids(&f.db, "title:"), ["note"]);
}

#[test]
fn search_index_follows_module_lifecycle() {
    let f = Fixture::new();
    // Modules that existed before the index are searchable by title once
    // the app restarts.
    assert_eq!(search_ids(&f.db, "Note"), Vec::<String>::new());
    migrate_search(&f.db.lock().unwrap()).unwrap();
    migrate_search(&f.db.lock().unwrap()).unwrap();
    assert_eq!(search_ids(&f.db, "Note"), ["note"]);

    f.index("note", "first", "", 1, false).unwrap();
    f.index("note", "second", "", 2, false).unwrap();
    assert_eq!(search_ids(&f.db, "first"), Vec::<String>::new());
    assert_eq!(search_ids(&f.db, "second"), ["note"]);
    // A delayed backfill read must not replace a newer live index write.
    f.index("note", "stale", "", 2, true).unwrap();
    assert_eq!(search_ids(&f.db, "second"), ["note"]);
    assert!(search_ids(&f.db, "stale").is_empty());
    // An extractor upgrade can still backfill an older index.
    f.index("note", "second upgraded", "", 3, true).unwrap();
    assert_eq!(search_ids(&f.db, "upgraded"), ["note"]);
    let rows: i64 =
        f.db.lock()
            .unwrap()
            .query_one(
                "select count(*) from search_index where module_id = 'note'",
                [],
                |row| row.get(0),
            )
            .unwrap();
    assert_eq!(rows, 1);

    delete_module(&f.dir, &f.db, "note".into()).unwrap();
    assert_eq!(search_ids(&f.db, "second"), Vec::<String>::new());
    let states: i64 =
        f.db.lock()
            .unwrap()
            .query_one("select count(*) from search_index_state", [], |row| {
                row.get(0)
            })
            .unwrap();
    assert_eq!(states, 0);

    // A late save for a deleted module must not bring it back.
    f.index("note", "revived", "", 1, false).unwrap();
    assert_eq!(search_ids(&f.db, "revived"), Vec::<String>::new());
}

fn compacted_test_state() -> Vec<u8> {
    use yrs::{ReadTxn, Transact, XmlFragment};
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let paragraph = root.push_back(&mut txn, yrs::XmlElementPrelim::empty("paragraph"));
    paragraph.push_back(&mut txn, yrs::XmlTextPrelim::new("saved"));
    drop(txn);
    let state = doc
        .transact()
        .encode_state_as_update_v1(&yrs::StateVector::default());
    state
}

#[test]
fn compaction_writes_state_and_drops_updates_together() {
    let f = Fixture::new();
    let update = add_update(&f.db, "note".into(), vec![0, 0]).unwrap();
    let snapshot = compacted_test_state();
    save_compaction(&f.db, "note".into(), snapshot.clone(), 7).unwrap();
    let content = get_content(&f.db, "note".into()).unwrap();
    assert_eq!(content.state, snapshot);
    assert_eq!(
        content
            .updates
            .iter()
            .map(|update| update.id)
            .collect::<Vec<_>>(),
        vec![update.id]
    );
}

#[test]
fn legacy_update_id_migration_preserves_rows_and_their_high_watermark() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
            create table modules (id TEXT PRIMARY KEY);
            insert into modules (id) values ('note');
            create table contents_updates (id INTEGER PRIMARY KEY, module_id TEXT NOT NULL,
                bytes BLOB NOT NULL, created_at INTEGER NOT NULL,
                FOREIGN KEY(module_id) REFERENCES modules(id) ON DELETE CASCADE);
            insert into contents_updates values (300, 'note', X'0102', 42);",
    )
    .unwrap();
    migrate_update_ids(&conn).unwrap();
    migrate_update_ids(&conn).unwrap();
    let row: (i64, Vec<u8>, i64) = conn
        .query_row(
            "select id, bytes, created_at from contents_updates",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(row, (300, vec![1, 2], 42));
    conn.execute("delete from contents_updates", []).unwrap();
    conn.execute(
        "insert into contents_updates (module_id, bytes, created_at) values ('note', X'03', 43)",
        [],
    )
    .unwrap();
    assert_eq!(conn.last_insert_rowid(), 301);
    conn.execute("delete from modules where id = 'note'", [])
        .unwrap();
    assert_eq!(
        conn.query_row("select count(*) from contents_updates", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn stale_compaction_watermark_cannot_delete_a_later_update() {
    let f = Fixture::new();
    save_compaction(&f.db, "note".into(), compacted_test_state(), 7).unwrap();
    add_update(&f.db, "note".into(), vec![0, 0]).unwrap();
    save_compaction(&f.db, "note".into(), compacted_test_state(), 7).unwrap();
    let content = get_content(&f.db, "note".into()).unwrap();
    assert_eq!(content.updates.len(), 1);
    assert_eq!(content.updates[0].bytes, vec![0, 0]);
    assert!(content.updates[0].id > 7);
}

#[test]
fn failed_compaction_leaves_content_unchanged() {
    let f = Fixture::new();
    let before = serde_json::to_value(get_content(&f.db, "note".into()).unwrap()).unwrap();
    f.db.lock()
        .unwrap()
        .execute_batch(
            "create temp trigger fail_delete before delete on contents_updates
             begin select raise(abort, 'disk full'); end;",
        )
        .unwrap();
    assert!(
        save_compaction(&f.db, "note".into(), compacted_test_state(), 7)
            .unwrap_err()
            .contains("disk full")
    );
    f.db.lock()
        .unwrap()
        .execute_batch("drop trigger fail_delete;")
        .unwrap();
    let after = serde_json::to_value(get_content(&f.db, "note".into()).unwrap()).unwrap();
    assert_eq!(after, before);
    assert_eq!(after["state"], serde_json::json!([0, 0]));
}

#[test]
fn legacy_data_is_copied_with_rewritten_paths_and_left_intact() {
    let root = std::env::temp_dir().join(format!("notes-migrate-{}", Uuid::new_v4()));
    let legacy = Fixture {
        dir: root.join(LEGACY_IDENTIFIER),
        core: Core::open(root.join(LEGACY_IDENTIFIER)).unwrap(),
    };
    legacy
        .db
        .conn
        .lock()
        .unwrap()
        .execute_batch("insert into modules (id, name) values ('note', 'Note');")
        .unwrap();
    // Keep the legacy connection open so its writes are still in the WAL.
    let id = legacy.file("note");

    let app_dir = root.join("com.vladyslavnalyvaiko.memnoter");
    migrate_legacy_data(&app_dir).unwrap();

    let db = open_db(&app_dir).unwrap();
    let path: String = db
        .conn
        .lock()
        .unwrap()
        .query_one("select path from files where id = ?1", [&id], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(Path::new(&path), app_dir.join("files").join(&id));
    assert_eq!(std::fs::read(&path).unwrap(), b"image bytes");
    assert!(legacy.dir.join("files").join(&id).exists());
    assert!(!root
        .join("com.vladyslavnalyvaiko.memnoter.migrating")
        .exists());

    // Already migrated: a second run must not overwrite newer data.
    db.conn
        .lock()
        .unwrap()
        .execute("delete from files", [])
        .unwrap();
    migrate_legacy_data(&app_dir).unwrap();
    let count: i64 = db
        .conn
        .lock()
        .unwrap()
        .query_one("select count(*) from files", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn images_survive_moving_the_data_directory() {
    let dir = std::env::temp_dir().join(format!("notes-move-{}", Uuid::new_v4()));
    let moved = dir.with_extension("moved");
    let core = Core::open(&dir).unwrap();
    let db = &core.db;
    let module = create_module(db, "Images".into()).unwrap();
    let image = save_file(
        &dir,
        db,
        module.clone(),
        b"image bytes".to_vec(),
        "image/png".into(),
    )
    .unwrap();
    drop(core);
    std::fs::rename(&dir, &moved).unwrap();
    // Reopen twice to exercise idempotence as well as old absolute receipts.
    drop(open_db(&moved).unwrap());
    let db = open_db(&moved).unwrap();
    // Reads derive managed paths even when an older host's receipt is stale.
    db.lock()
        .unwrap()
        .execute("update files set path = '/obsolete/receipt'", [])
        .unwrap();
    let contents =
        serde_json::to_value(read_file(&moved, &db, module.clone(), image.id.clone()).unwrap())
            .unwrap();
    assert_eq!(
        contents["bytes"],
        serde_json::json!(b"image bytes".to_vec())
    );
    assert_eq!(
        resolve_card_image(&moved, &db, image.id.clone()).unwrap(),
        moved.join("files").join(&image.id).to_str().unwrap()
    );
    let content = serde_json::to_value(get_content(&db, module.clone()).unwrap()).unwrap();
    assert_eq!(
        Path::new(content["files"][0]["path"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        moved.join("files").join(&image.id).canonicalize().unwrap()
    );
    delete_module(&moved, &db, module).unwrap();
    assert!(!moved.join("files").join(image.id).exists());
    drop(db);
    std::fs::remove_dir_all(moved).unwrap();
}

#[test]
fn image_path_traversal_cannot_escape_managed_storage() {
    let f = Fixture::new();
    let outside = f.dir.join("outside");
    std::fs::write(&outside, b"private").unwrap();
    for id in ["../outside", "/tmp/outside"] {
        f.db.lock()
            .unwrap()
            .execute(
                "insert into files values (?1, 'note', ?2, 'image/png')",
                params![id, outside.to_str().unwrap()],
            )
            .unwrap();
        drop(open_db(&f.dir).unwrap());
        assert!(read_file(&f.dir, &f.db, "note".into(), id.into()).is_err());
        assert!(resolve_card_image(&f.dir, &f.db, id.into()).is_err());
        assert!(delete_module(&f.dir, &f.db, "note".into()).is_err());
        f.db.lock()
            .unwrap()
            .execute("delete from files where id=?1", [id])
            .unwrap();
    }
    assert_eq!(std::fs::read(outside).unwrap(), b"private");
}

#[test]
fn unversioned_databases_open_migrate_and_reopen_without_losing_content() {
    // These are schemas shipped before versioned migrations, including hosts
    // that had already installed some of the optional historical columns.
    for upgraded in [false, true] {
        let dir = std::env::temp_dir().join(format!("memnoter-legacy-schema-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let conn = Connection::open(dir.join("main.db")).unwrap();
        conn.execute_batch("create table modules(id TEXT PRIMARY KEY, name TEXT NOT NULL);
            create table contents(module_id TEXT PRIMARY KEY REFERENCES modules(id) ON DELETE CASCADE, state BLOB NOT NULL);
            create table contents_updates(id INTEGER PRIMARY KEY, module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE, bytes BLOB NOT NULL, created_at INTEGER NOT NULL);
            create table files(id TEXT PRIMARY KEY, module_id TEXT NOT NULL, path TEXT NOT NULL, file_type TEXT NOT NULL);
            insert into modules values ('old', 'Legacy note');
            insert into contents values ('old', X'0000');
            insert into contents_updates values (300, 'old', X'0000', 42);").unwrap();
        if upgraded {
            conn.execute_batch(
                "alter table modules add column heading_numbering INTEGER NOT NULL DEFAULT 0;
                update modules set heading_numbering = 1;",
            )
            .unwrap();
            conn.execute_batch("alter table contents_updates rename to old_updates;
                create table contents_updates(id INTEGER PRIMARY KEY AUTOINCREMENT, module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE, bytes BLOB NOT NULL, created_at INTEGER NOT NULL);
                insert into contents_updates select * from old_updates;
                drop table old_updates;
                insert into contents_updates values (500, 'old', X'0000', 43);
                delete from contents_updates where id = 500;").unwrap();
            // Independently shipped pre-change tables, including the dead
            // syntax column, must remain readable by both host generations.
            conn.execute_batch(
                "
        -- front and back are JSON whose shape depends on kind (basic, cloze,
        -- later occlusion); only the review renderer interprets them.
        -- The FSRS columns mirror a ts-fsrs v6 card. A new card is due at once.
        create table if not exists cards (
            id TEXT PRIMARY KEY,
            module_id TEXT NOT NULL,
            kind TEXT NOT NULL,
            front TEXT NOT NULL,
            back TEXT NOT NULL,
            -- JSON array of the heading titles above the card, outermost first.
            section TEXT NOT NULL DEFAULT '[]',
            due_at INTEGER NOT NULL,
            stability REAL NOT NULL DEFAULT 0,
            stability_fast REAL NOT NULL DEFAULT 0,
            difficulty REAL NOT NULL DEFAULT 0,
            scheduled_days REAL NOT NULL DEFAULT 0,
            learning_step INTEGER NOT NULL DEFAULT 0,
            reps INTEGER NOT NULL DEFAULT 0,
            lapses INTEGER NOT NULL DEFAULT 0,
            state INTEGER NOT NULL DEFAULT 0,
            schedule_status TEXT NOT NULL DEFAULT 'new',
            last_review_at INTEGER,
            fsrs_model TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            deleted_at INTEGER,
            FOREIGN KEY(module_id) REFERENCES modules(id) ON DELETE CASCADE
        );

        create table if not exists card_indexed_modules (
            module_id TEXT PRIMARY KEY REFERENCES modules(id) ON DELETE CASCADE
        );

        create index if not exists cards_module on cards(module_id);
        create index if not exists cards_due on cards(due_at) where deleted_at is null;

        -- One row per rating. The card fields are the state before the review,
        -- as in a ts-fsrs revlog, so parameters can be optimised later.
        create table if not exists review_log (
            id INTEGER PRIMARY KEY,
            card_id TEXT NOT NULL,
            rating INTEGER NOT NULL,
            review_time INTEGER NOT NULL,
            duration_ms INTEGER,
            fsrs_model TEXT NOT NULL,
            state INTEGER NOT NULL,
            schedule_status TEXT NOT NULL,
            due_at INTEGER NOT NULL,
            last_review_at INTEGER,
            stability REAL NOT NULL,
            stability_fast REAL NOT NULL,
            difficulty REAL NOT NULL,
            scheduled_days REAL NOT NULL,
            learning_step INTEGER NOT NULL,
            FOREIGN KEY(card_id) REFERENCES cards(id) ON DELETE CASCADE
        );

        create index if not exists review_log_card on review_log(card_id, review_time);",
            )
            .unwrap();
            conn.execute_batch("alter table card_indexed_modules add column syntax_version INTEGER NOT NULL DEFAULT 1; alter table review_log add column sync_id TEXT;").unwrap();
        }
        const PDF: &str = "00000000-0000-0000-0000-000000000100";
        if upgraded {
            documents::migrate(&conn).unwrap();
            pdf_annotations::migrate(&conn).unwrap();
            std::fs::create_dir(dir.join("files")).unwrap();
            let path = files::assets::write(&dir, PDF, b"%PDF-1.7").unwrap();
            conn.execute(
                "insert into documents values (?1, 'old', 'Legacy.pdf', 8, 3, 42)",
                [PDF],
            )
            .unwrap();
            conn.execute(
                "insert into files values (?1, 'old', ?2, 'application/pdf')",
                params![PDF, path.to_string_lossy()],
            )
            .unwrap();
            conn.execute("insert into pdf_annotations values (?1, X'0000', 7)", [PDF])
                .unwrap();
        }
        drop(conn);
        let core = Core::open(&dir).unwrap();
        assert_eq!(modules(&core.db).unwrap()[0].heading_numbering, upgraded);
        let content = get_content(&core.db, "old".into()).unwrap();
        assert_eq!(content.state, [0, 0]);
        assert_eq!(content.updates[0].id, 300);
        save_compaction(&core.db, "old".into(), vec![0, 0], 300).unwrap();
        drop(core);
        let core = Core::open(&dir).unwrap();
        if upgraded {
            let pdfs = list_documents(&dir, &core.db, Some("old".into())).unwrap();
            let pdf = &pdfs[0];
            assert_eq!(
                (&*pdf.id, &*pdf.name, pdf.page_count, pdf.created_at),
                (PDF, "Legacy.pdf", Some(3), 42)
            );
            let path = document_path(&dir, &core.db, PDF.into()).unwrap();
            assert_eq!(std::fs::read(path).unwrap(), b"%PDF-1.7");
            let conn = core.db.lock().unwrap();
            let annotation: (Vec<u8>, i64) = conn
                .query_row(
                    "select state,revision from pdf_annotations where document_id=?1",
                    [PDF],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .unwrap();
            assert_eq!(annotation, (vec![0, 0], 7));
            assert!(conn
                .prepare("pragma foreign_key_check")
                .unwrap()
                .query([])
                .unwrap()
                .next()
                .unwrap()
                .is_none());
        }
        let update = add_update(&core.db, "old".into(), vec![0, 0]).unwrap();
        assert!(update.id > if upgraded { 500 } else { 300 });
        assert_eq!(
            get_content(&core.db, "old".into()).unwrap().updates.len(),
            1
        );
        drop(core);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[test]
fn pdf_commands_validate_scope_rename_and_delete() {
    let f = Fixture::new();
    let add = |module: &str, name: &str, bytes: Vec<u8>| {
        add_document_bytes(&f.dir, &f.db, Some(module.into()), name.into(), bytes)
    };
    assert_eq!(
        add("note", "bad.pdf", b"not pdf".to_vec()).unwrap_err(),
        "This file is not a supported PDF, DOCX, PPTX, LaTeX, Markdown or handwriting file"
    );
    let mut oversized = vec![0; 50 * 1024 * 1024 - 28];
    oversized[..5].copy_from_slice(b"%PDF-");
    assert_eq!(
        add("note", "large.pdf", oversized).unwrap_err(),
        "This document is 50 MB. The limit is 50 MB."
    );
    let doc = add("note", "lecture.pdf", b"%PDF-1.7\nhello".to_vec()).unwrap();
    assert!(doc.available);
    assert_eq!(doc.module_name, "Note");
    assert_eq!(doc.size, 14);
    let source = f.dir.join("picked.pdf");
    std::fs::write(&source, b"%PDF-1.4").unwrap();
    let other = add_document(
        &f.dir,
        &f.db,
        Some("other".into()),
        source.to_str().unwrap().into(),
    )
    .unwrap();
    assert_eq!(other.name, "picked.pdf");
    let all = list_documents(&f.dir, &f.db, None).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].id, doc.id);
    assert_eq!(all[1].id, other.id);
    assert_eq!(
        list_documents(&f.dir, &f.db, Some("note".into()))
            .unwrap()
            .len(),
        1
    );
    rename_document(&f.db, doc.id.clone(), "renamed.pdf".into()).unwrap();
    set_document_page_count(&f.db, doc.id.clone(), 12).unwrap();
    let record = list_documents(&f.dir, &f.db, Some("note".into()))
        .unwrap()
        .remove(0);
    assert_eq!(record.name, "renamed.pdf");
    assert_eq!(record.page_count, Some(12));
    let path = document_path(&f.dir, &f.db, doc.id.clone()).unwrap();
    assert!(Path::new(&path).is_absolute());
    delete_document(&f.dir, &f.db, doc.id.clone()).unwrap();
    assert!(!Path::new(&path).exists());
    assert!(list_documents(&f.dir, &f.db, Some("note".into()))
        .unwrap()
        .is_empty());
    assert_eq!(
        f.db.lock()
            .unwrap()
            .query_row("select count(*) from files where id=?1", [&doc.id], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
        0
    );
}

#[test]
fn markdown_imports_case_insensitive_extensions_and_checks_utf8() {
    let f = Fixture::new();
    let source = "# Café\r\n\r\n**Markdown** 📖\r\n".as_bytes();
    for (name, bytes) in [("Empty.MD", &[][..]), ("Notes.MarkDown", source)] {
        let path = f.dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        let doc = add_document(&f.dir, &f.db, None, path.to_str().unwrap().into()).unwrap();
        assert_eq!(doc.kind, "markdown");
        assert_eq!(doc.name, name);
        let stored = document_path(&f.dir, &f.db, doc.id).unwrap();
        assert_eq!(std::fs::read(stored).unwrap(), bytes);
    }
    assert_eq!(
        add_document_bytes(&f.dir, &f.db, None, "Invalid.md".into(), vec![0xff]).unwrap_err(),
        "Markdown files must be valid UTF-8"
    );
    let pdf = add_document_bytes(
        &f.dir,
        &f.db,
        None,
        "Actually.md".into(),
        b"%PDF-1.7".to_vec(),
    )
    .unwrap();
    assert_eq!(pdf.kind, "pdf");
    let zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()))
        .finish()
        .unwrap()
        .into_inner();
    assert!(add_document_bytes(&f.dir, &f.db, None, "Archive.md".into(), zip)
        .unwrap_err()
        .contains("not a supported"));
}

#[test]
fn markdown_save_round_trips_after_rename_and_rejects_invalid_utf8() {
    let f = Fixture::new();
    let doc = add_document_bytes(&f.dir, &f.db, None, "Untitled.md".into(), Vec::new()).unwrap();
    rename_document(&f.db, doc.id.clone(), "Renamed notes".into()).unwrap();
    let bytes = encode_document_content("# Café\r\n\r\nWhat? :: A flashcard 📖\r\n".as_bytes());
    let saved = save_document_content(
        &f.dir,
        &f.db,
        doc.id.clone(),
        bytes.clone(),
        doc.content_id,
    )
    .unwrap();
    assert_eq!(saved.kind, "markdown");
    assert_eq!(saved.name, "Renamed notes");
    assert_eq!(
        save_document_content(
            &f.dir,
            &f.db,
            doc.id.clone(),
            encode_document_content(&[0xff]),
            saved.content_id.clone(),
        )
        .unwrap_err(),
        "Markdown files must be valid UTF-8"
    );
    let stored = read_document_content(&f.dir, &f.db, doc.id.clone()).unwrap();
    assert_eq!(stored.content_id, saved.content_id);
    assert_eq!(stored.base64, bytes);
    // Prose may begin with another format's signature.
    let mut current = saved.content_id;
    for text in ["%PDF- is how a PDF starts", "MNINK001 notes"] {
        let next = save_document_content(
            &f.dir,
            &f.db,
            doc.id.clone(),
            encode_document_content(text.as_bytes()),
            current,
        )
        .unwrap();
        assert_eq!(next.kind, "markdown");
        current = next.content_id;
    }
}

#[test]
fn pdf_survives_cleanup_and_never_transfers_to_another_module() {
    let f = Fixture::new();
    let doc = add_document_bytes(
        &f.dir,
        &f.db,
        Some("note".into()),
        "book.pdf".into(),
        b"%PDF-1.7".to_vec(),
    )
    .unwrap();
    assert!(cleanup_files(
        &f.dir,
        &f.db,
        "note".into(),
        vec![doc.id.clone()],
        vec![0, 0],
        7
    )
    .unwrap()
    .is_empty());
    files::assets::cleanup_orphans(&f.db.lock().unwrap(), &f.dir.join("files")).unwrap();
    assert!(f.dir.join("files").join(&doc.id).exists());
    // Even a stale image lease must not transfer a PDF out of its own module.
    f.db.lock()
        .unwrap()
        .execute(
            "insert into shared_image_refs values ('other',?1)",
            [&doc.id],
        )
        .unwrap();
    delete_module(&f.dir, &f.db, "other".into()).unwrap();
    assert!(f.dir.join("files").join(&doc.id).exists());
    create_module(&f.db, "Survivor".into()).unwrap();
    let survivor = modules(&f.db)
        .unwrap()
        .into_iter()
        .find(|m| m.name == "Survivor")
        .unwrap();
    f.db.lock()
        .unwrap()
        .execute(
            "insert into shared_image_refs values (?1,?2)",
            params![survivor.id, doc.id],
        )
        .unwrap();
    delete_module(&f.dir, &f.db, "note".into()).unwrap();
    assert!(!f.dir.join("files").join(&doc.id).exists());
    assert!(list_documents(&f.dir, &f.db, None).unwrap().is_empty());
}

#[test]
fn metadata_without_a_file_row_retains_bytes_until_its_module_is_deleted() {
    let f = Fixture::new();
    let doc = add_document_bytes(
        &f.dir,
        &f.db,
        Some("note".into()),
        "book.pdf".into(),
        b"%PDF-1.7".to_vec(),
    )
    .unwrap();
    // A crash during download can leave bytes on disk before the file receipt.
    f.db.lock()
        .unwrap()
        .execute("delete from files where id=?1", [&doc.id])
        .unwrap();
    files::assets::cleanup_orphans(&f.db.lock().unwrap(), &f.dir.join("files")).unwrap();
    assert!(f.dir.join("files").join(&doc.id).exists());
    delete_module(&f.dir, &f.db, "note".into()).unwrap();
    assert!(!f.dir.join("files").join(&doc.id).exists());
}

#[test]
fn compact_note_reads_preserve_update_ids_and_default_wire_format() {
    let f = Fixture::new();
    let read = |args| -> serde_json::Value {
        serde_json::from_str(&dispatch(&f.core, "get_content", args).unwrap()).unwrap()
    };
    let original = read(r#"{"moduleId":"note"}"#);
    let compact = read(r#"{"moduleId":"note","base64":true}"#);
    assert_eq!(original["state"], serde_json::json!([0, 0]));
    assert_eq!(original["updates"][0]["bytes"], serde_json::json!([0, 0]));
    assert_eq!(compact["state"], "AAA=");
    assert_eq!(compact["updates"][0]["bytes"], "AAA=");
    assert_eq!(compact["updates"][0]["id"], 7);
    assert_eq!(compact["files"], original["files"]);
}
