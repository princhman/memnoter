use memnoter_core::{dispatch, Core, CoreError};
use serde_json::{json, Value};

struct Fixture {
    core: Core,
    dir: std::path::PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("memnoter-dispatch-{}", uuid::Uuid::new_v4()));
        Self {
            core: Core::open(&dir).unwrap(),
            dir,
        }
    }
    fn call(&self, command: &str, args: Value) -> Value {
        serde_json::from_str(&dispatch(&self.core, command, &args.to_string()).unwrap()).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn frontend_payloads_keep_camel_case_bytes_null_and_storage_errors() {
    let f = Fixture::new();
    let id = f.call("create_module", json!({"name":"Portable"}));
    assert!(id.is_string());
    assert_eq!(
        f.call(
            "set_module_numbering",
            json!({"moduleId":id,"enabled":true})
        ),
        Value::Null
    );
    assert_eq!(
        f.call("modules", json!({})),
        json!([{"id":id,"name":"Portable","heading_numbering":true}])
    );
    let update = f.call("add_update", json!({"moduleId":id,"bytes":[0,0]}));
    assert_eq!(update["bytes"], json!([0, 0]));
    assert_eq!(
        f.call(
            "save_compaction",
            json!({"moduleId":id,"newState":[0,0],"updateId":update["id"]})
        ),
        Value::Null
    );
    let file = f.call(
        "save_file",
        json!({"moduleId":id,"bytes":[0,127,255],"mimeType":"image/png"}),
    );
    assert_eq!(file["file_type"], "image/png");
    assert_eq!(
        f.call("read_file", json!({"moduleId":id,"fileId":file["id"]})),
        json!({"bytes":[0,127,255],"file_type":"image/png"})
    );
    let content = f.call("get_content", json!({"moduleId":id}));
    assert_eq!(content, json!({"state":[0,0],"updates":[],"files":[file]}));
    assert_eq!(
        f.call(
            "index_note",
            json!({"moduleId":id,"body":"needle","math":"","version":1,"backfill":false})
        ),
        Value::Null
    );
    assert_eq!(
        f.call("search_notes", json!({"query":"needle","limit":10}))[0]["module_id"],
        id
    );
    let invalid_file = json!({"moduleId":id,"fileId":"invalid"});
    assert_eq!(
        dispatch(&f.core, "read_file", &invalid_file.to_string()),
        memnoter_core::read_file(
            f.core.data_dir(),
            &f.core.db,
            id.as_str().unwrap().into(),
            "invalid".into()
        )
        .map(|_| unreachable!())
        .map_err(CoreError::from)
    );
    assert_eq!(f.call("due_cards", json!({"now":0})), json!([])); // omitted Option follows Tauri
    f.call(
        "sync_cards",
        json!({"moduleId":id,"cards":[{"id":"card","kind":"basic","front":[],"back":[]}]}),
    );
    let now = i64::MAX - 1;
    assert_eq!(
        f.call("due_cards", json!({"now":now}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        f.call("due_cards", json!({"now":now,"createdAtCutoff":0})),
        json!([])
    );
    assert_eq!(
        f.call(
            "due_counts",
            json!({"now":now,"dayEnd":now,"createdAtCutoff":0})
        ),
        json!([])
    );
    assert_eq!(
        f.call(
            "due_counts",
            json!({"now":now,"dayEnd":now,"createdAtCutoff":null})
        )[0]["new"],
        1
    );
    assert_eq!(f.call("delete_module", json!({"moduleId":id})), Value::Null);
    assert_eq!(f.call("modules", json!({})), json!([]));
}

#[test]
fn sync_dispatch_upgrades_existing_database_and_applies_to_fresh_device() {
    let a = Fixture::new();
    let id = a.call("create_module", json!({"name":"Before sync"}));
    // Model an existing desktop schema before the sync migration.
    a.core
        .db
        .lock()
        .unwrap()
        .execute_batch(
            "drop table sync_outbox; drop table sync_state; drop table sync_docs;
         drop table sync_file_uploads; drop index review_log_sync_id;
         alter table review_log drop column sync_id; PRAGMA user_version = 0;",
        )
        .unwrap();
    let upgraded = Core::open(&a.dir).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&dispatch(&upgraded, "sync_status", "{}").unwrap()).unwrap(),
        json!({"account":null,"cursor":0,"pending":0,"generation":a.call("sync_status", json!({}))["generation"]})
    );
    a.call("sync_enable", json!({"account":"account-json"}));
    a.call("rename_module", json!({"moduleId":id,"name":"After sync"}));
    a.call("add_update", json!({"moduleId":id,"bytes":[0,0]}));
    let entries = a.call(
        "sync_outbox",
        json!({"limitBytes":1000000,"generation":a.call("sync_status", json!({}))["generation"]}),
    );
    let entries: Vec<_> = entries
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(seq, entry)| json!({"seq":seq+1,"doc":entry["doc"],"bytes":entry["bytes"]}))
        .collect();
    let b = Fixture::new();
    b.call("sync_enable", json!({"account":"account-json"}));
    b.call(
        "sync_apply",
        json!({"entries":entries,"cursor":entries.len(),"generation":b.call("sync_status", json!({}))["generation"]}),
    );
    assert_eq!(b.call("modules", json!({}))[0]["name"], "After sync");
    assert_eq!(
        b.call("get_content", json!({"moduleId":id}))["updates"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["bytes"],
        json!([0, 0])
    );
    // Reopening an already-upgraded DB is idempotent and keeps sync state.
    let reopened = Core::open(&b.dir).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&dispatch(&reopened, "sync_status", "{}").unwrap()).unwrap()
            ["cursor"],
        entries.len()
    );
}

#[test]
fn restore_rejects_old_ack_and_cursor_without_losing_seeded_uploads() {
    let f = Fixture::new();
    f.call("create_module", json!({"name":"Restored note"}));
    let backup = f.call("backup_now", json!({})); // sync-off snapshot
    f.call("sync_enable", json!({"account":"account"}));
    let old = f.call("sync_status", json!({}))["generation"].clone();
    f.call("restore_backup", json!({"id":backup["id"]}));
    let before = f.call("sync_status", json!({}));
    assert_ne!(before["generation"], old);
    assert_eq!(before["cursor"], 0);
    assert_eq!(before["pending"], 1);
    for (command, args) in [
        ("sync_ack", json!({"maxId":11,"generation":old})),
        ("sync_set_cursor", json!({"cursor":100,"generation":old})),
        (
            "sync_apply",
            json!({"entries":[],"cursor":100,"generation":old}),
        ),
        (
            "sync_upload_done",
            json!({"fileId":"image","generation":old}),
        ),
        (
            "sync_store_file",
            json!({"fileId":"invalid","moduleId":"note","fileType":"png","bytes":[1],"generation":old}),
        ),
        ("sync_reconcile", json!({"generation":old})),
    ] {
        assert_eq!(
            dispatch(&f.core, command, &args.to_string()),
            Err("SYNC_STALE_GENERATION".into())
        );
    }
    assert_eq!(f.call("sync_status", json!({})), before);
    let current = before["generation"].clone();
    f.call(
        "sync_set_cursor",
        json!({"cursor":100,"generation":current}),
    );
    f.call("sync_ack", json!({"maxId":11,"generation":current}));
    assert_eq!(f.call("sync_status", json!({}))["pending"], 0);
    assert_eq!(f.call("sync_status", json!({}))["cursor"], 100);
    f.call("sync_enable", json!({"account":"account"}));
    assert_ne!(f.call("sync_status", json!({}))["generation"], current);
    let signed_in = f.call("sync_status", json!({}))["generation"].clone();
    f.call("sync_disable", json!({}));
    assert_ne!(f.call("sync_status", json!({}))["generation"], signed_in);
}

#[test]
fn committed_outbox_writes_notify_once_without_holding_the_database_lock() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    let f = Fixture::new();
    let core = Arc::new(Core::open(&f.dir).unwrap());
    let weak = Arc::downgrade(&core);
    let notifications = Arc::new(AtomicUsize::new(0));
    let received = notifications.clone();
    core.set_outbox_callback(Arc::new(move || {
        // A host may synchronously read status when receiving the signal.
        dispatch(&weak.upgrade().unwrap(), "sync_status", "{}").unwrap();
        received.fetch_add(1, Ordering::SeqCst);
    }));
    dispatch(&core, "create_module", r#"{"name":"Offline"}"#).unwrap();
    assert_eq!(notifications.load(Ordering::SeqCst), 0);
    dispatch(&core, "sync_enable", r#"{"account":"account"}"#).unwrap();
    assert_eq!(notifications.load(Ordering::SeqCst), 1);
    let id: Value = serde_json::from_str(
        &dispatch(
            &core,
            "import_module",
            r#"{"name":"Imported","bytes":[0,0],"images":[]}"#,
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(
        notifications.load(Ordering::SeqCst),
        2,
        "multiple outbox rows produce one signal"
    );
    dispatch(
        &core,
        "set_module_numbering",
        &json!({"moduleId":id,"enabled":true}).to_string(),
    )
    .unwrap();
    assert_eq!(notifications.load(Ordering::SeqCst), 2);
    {
        let mut conn = core.db.lock().unwrap();
        let tx = conn.transaction().unwrap();
        memnoter_core::sync::record_update(&tx, id.as_str().unwrap(), &[0, 0]).unwrap();
        tx.rollback().unwrap();
    }
    assert_eq!(
        notifications.load(Ordering::SeqCst),
        2,
        "rollback must not nudge sync"
    );
    dispatch(&core, "delete_module", &json!({"moduleId":id}).to_string()).unwrap();
    assert_eq!(notifications.load(Ordering::SeqCst), 3);
    let backup: Value =
        serde_json::from_str(&dispatch(&core, "backup_now", "{}").unwrap()).unwrap();
    dispatch(
        &core,
        "restore_backup",
        &json!({"id":backup["id"]}).to_string(),
    )
    .unwrap();
    assert_eq!(
        notifications.load(Ordering::SeqCst),
        4,
        "restored outbox must be sent"
    );
}

#[test]
fn dispatch_errors_have_stable_codes_and_user_visible_messages() {
    let f = Fixture::new();
    let error = dispatch(&f.core, "sync_ack", r#"{"maxId":1,"generation":"expired"}"#).unwrap_err();
    assert_eq!(error, CoreError::StaleGeneration);
    assert_eq!(
        serde_json::to_value(error).unwrap(),
        json!({"code":"stale_generation","message":"SYNC_STALE_GENERATION"})
    );
    let error = dispatch(&f.core, "absent", "{}").unwrap_err();
    assert_eq!(
        serde_json::to_value(error).unwrap(),
        json!({"code":"storage","message":"Unknown command: absent"})
    );
}

#[test]
fn sync_identity_scrubs_secrets_before_backup_and_preserves_outbox() {
    let f = Fixture::new();
    let account = json!({"server":"https://sync.example/","userId":"u", "key":"RAW_KEY_SENTINEL_93746", "token":"RAW_TOKEN_SENTINEL_93746"}).to_string();
    f.call("sync_enable", json!({"account":account}));
    let before = f.call("sync_status", json!({}));
    f.call(
        "sync_set_cursor",
        json!({"cursor":42,"generation":before["generation"]}),
    );
    f.call(
        "sync_enable",
        json!({"account":json!({"server":"https://sync.example","userId":"u"}).to_string()}),
    );
    let after = f.call("sync_status", json!({}));
    assert_eq!(after["cursor"], 42);
    assert_eq!(after["pending"], before["pending"]);
    let identity: Value = serde_json::from_str(after["account"].as_str().unwrap()).unwrap();
    assert_eq!(
        identity,
        json!({"server":"https://sync.example","userId":"u"})
    );
    f.call("backup_now", json!({}));
    fn inspect(dir: &std::path::Path) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                inspect(&path);
            } else {
                let bytes = std::fs::read(&path).unwrap();
                for secret in [
                    b"RAW_KEY_SENTINEL_93746".as_slice(),
                    b"RAW_TOKEN_SENTINEL_93746".as_slice(),
                ] {
                    assert!(
                        !bytes.windows(secret.len()).any(|window| window == secret),
                        "Secret in {}",
                        path.display()
                    );
                }
            }
        }
    }
    inspect(&f.dir.join("backups"));
}

#[test]
fn sidebar_order_folders_and_membership_survive_reopen_and_folder_deletion() {
    let f = Fixture::new();
    let module = f.call("create_module", json!({"name":"Algebra"}));
    let folder = json!({"id":"folder-study","name":"Study","folder_id":null,"sort_order":2,"collapsed":true,"deleted":false});
    let note = json!({"id":module,"name":null,"folder_id":"folder-study","sort_order":1,"collapsed":false,"deleted":false});
    f.call("save_sidebar_items", json!({"items":[folder, note]}));
    let reopened = Core::open(&f.dir).unwrap();
    let items: Value =
        serde_json::from_str(&dispatch(&reopened, "sidebar_items", "{}").unwrap()).unwrap();
    assert_eq!(items.as_array().unwrap().len(), 2);
    assert!(items.as_array().unwrap().contains(&folder));
    assert!(items.as_array().unwrap().contains(&note));
    let mut deleted = folder.clone();
    deleted["deleted"] = json!(true);
    f.call("save_sidebar_items", json!({"items":[deleted]}));
    assert_eq!(f.call("modules", json!({}))[0]["id"], module);
    assert!(dispatch(
        &f.core,
        "save_sidebar_items",
        &json!({"items":[folder]}).to_string()
    )
    .is_err());
}

#[test]
fn sidebar_table_is_added_to_existing_version_3_database() {
    let f = Fixture::new();
    f.core
        .db
        .lock()
        .unwrap()
        .execute_batch("drop table sidebar_items; PRAGMA user_version = 3;")
        .unwrap();
    let upgraded = Core::open(&f.dir).unwrap();
    assert_eq!(dispatch(&upgraded, "sidebar_items", "{}").unwrap(), "[]");
}

#[test]
fn synced_module_with_files_deletes_after_upgrading_a_version_6_database() {
    let f = Fixture::new();
    let module = f.call("create_module", json!({"name":"Drawings"}));
    f.call(
        "save_file",
        json!({"moduleId":module,"bytes":[1,2,3],"mimeType":"image/png"}),
    );
    f.call("sync_enable", json!({"account":"{}"}));
    // A database that reached version 6 before these sync tables existed.
    f.core
        .db
        .lock()
        .unwrap()
        .execute_batch(
            "drop table sync_files_gone; drop table sync_file_deletes; PRAGMA user_version = 6;",
        )
        .unwrap();
    let upgraded = Core::open(&f.dir).unwrap();
    dispatch(&upgraded, "delete_module", &json!({"moduleId":module}).to_string()).unwrap();
    assert_eq!(dispatch(&upgraded, "modules", "{}").unwrap(), "[]");
}

#[test]
fn sidebar_changes_sync_including_seeded_folders_and_deletion() {
    let source = Fixture::new();
    let target = Fixture::new();
    let module = source.call("create_module", json!({"name":"Math"}));
    let folder = json!({"id":"folder-math","name":"Math folder","folder_id":null,"sort_order":0,"collapsed":false,"deleted":false});
    let note = json!({"id":module,"name":null,"folder_id":"folder-math","sort_order":3,"collapsed":false,"deleted":false});
    source.call("save_sidebar_items", json!({"items":[folder, note]}));
    source.call("sync_enable", json!({"account":"{}"}));
    target.call("sync_enable", json!({"account":"{}"}));
    let source_gen = source.call("sync_status", json!({}))["generation"].clone();
    let target_gen = target.call("sync_status", json!({}))["generation"].clone();
    let transfer = || {
        let snapshot = source.call(
            "sync_snapshot",
            json!({"doc":"vault","generation":source_gen}),
        );
        target.call("sync_apply", json!({"entries":[{"doc":"vault","bytes":snapshot,"seq":1}],"cursor":1,"generation":target_gen}));
    };
    transfer();
    assert_eq!(
        target.call("sidebar_items", json!({})),
        source.call("sidebar_items", json!({}))
    );
    assert_eq!(target.call("modules", json!({}))[0]["id"], module);
    let mut changed = note.clone();
    changed["folder_id"] = Value::Null;
    changed["sort_order"] = json!(9);
    source.call("save_sidebar_items", json!({"items":[changed]}));
    let mut deleted = folder.clone();
    deleted["deleted"] = json!(true);
    source.call("save_sidebar_items", json!({"items":[deleted]}));
    transfer();
    assert_eq!(
        target.call("sidebar_items", json!({})),
        source.call("sidebar_items", json!({}))
    );
    assert_eq!(
        target.call("modules", json!({})).as_array().unwrap().len(),
        1
    );
}

#[test]
fn invalid_sidebar_batch_is_atomic() {
    let f = Fixture::new();
    let folder = json!({"id":"folder-valid","name":"Valid","folder_id":null,"sort_order":0,"collapsed":false,"deleted":false});
    let invalid = json!({"id":"folder-invalid","name":"Invalid","folder_id":"folder-valid","sort_order":1,"collapsed":false,"deleted":false});
    assert!(dispatch(
        &f.core,
        "save_sidebar_items",
        &json!({"items":[folder, invalid]}).to_string()
    )
    .is_err());
    assert_eq!(f.call("sidebar_items", json!({})), json!([]));
}

#[test]
fn saved_images_are_announced_downloaded_and_not_echoed_as_uploads() {
    let a = Fixture::new();
    let b = Fixture::new();
    let module = a.call("create_module", json!({"name":"Images"}));
    let first = a.call(
        "save_file",
        json!({"moduleId":module,"bytes":[1,2,3],"mimeType":"image/png"}),
    );
    a.call("sync_enable", json!({"account":"{}"}));
    b.call("sync_enable", json!({"account":"{}"}));
    let ga = a.call("sync_status", json!({}))["generation"].clone();
    let gb = b.call("sync_status", json!({}))["generation"].clone();
    assert_eq!(
        a.call("sync_pending_uploads", json!({"generation":ga})),
        json!([first["id"]])
    );
    let later = a.call(
        "save_file",
        json!({"moduleId":module,"bytes":[4,5,6],"mimeType":"image/jpeg"}),
    );
    let uploads = a.call("sync_pending_uploads", json!({"generation":ga}));
    assert_eq!(uploads.as_array().unwrap().len(), 2);
    assert!(uploads.as_array().unwrap().contains(&later["id"]));
    let entries = a.call("sync_outbox", json!({"limitBytes":1048576,"generation":ga}));
    let remote: Vec<_> = entries
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(i, e)| json!({"seq":i+1,"doc":e["doc"],"bytes":e["bytes"]}))
        .collect();
    b.call(
        "sync_apply",
        json!({"entries":remote,"cursor":remote.len(),"generation":gb}),
    );
    let missing = b.call("sync_missing_files", json!({"generation":gb}));
    assert_eq!(missing.as_array().unwrap().len(), 2);
    assert!(missing
        .as_array()
        .unwrap()
        .iter()
        .any(|file| file["fileId"] == later["id"]));
    b.call("sync_store_file", json!({"fileId":later["id"],"moduleId":module,"fileType":"image/jpeg","bytes":[4,5,6],"generation":gb}));
    assert_eq!(
        b.call("read_file", json!({"fileId":later["id"],"moduleId":module}))["bytes"],
        json!([4, 5, 6])
    );
    assert_eq!(
        b.call("sync_missing_files", json!({"generation":gb}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        b.call("sync_pending_uploads", json!({"generation":gb})),
        json!([])
    );
}

#[test]
fn drawing_source_and_preview_survive_a_second_device_edit_and_restart() {
    use yrs::{
        updates::decoder::Decode, GetString, ReadTxn, Transact, Update, Xml, XmlElementPrelim,
        XmlFragment,
    };

    fn transfer(from: &Fixture, to: &Fixture, cursor: &mut i64) {
        let generation = from.call("sync_status", json!({}))["generation"].clone();
        let rows = from.call(
            "sync_outbox",
            json!({"generation":generation,"limitBytes":1048576}),
        );
        let entries: Vec<_> = rows
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                *cursor += 1;
                json!({"seq":*cursor,"doc":row["doc"],"bytes":row["bytes"]})
            })
            .collect();
        to.call("sync_apply", json!({"entries":entries,"cursor":cursor,"generation":to.call("sync_status", json!({}))["generation"]}));
        if let Some(last) = rows.as_array().unwrap().last() {
            from.call(
                "sync_ack",
                json!({"maxId":last["id"],"generation":generation}),
            );
        }
    }
    fn reopen_note(fixture: &Fixture, module: &Value) -> yrs::Doc {
        let content = fixture.call("get_content", json!({"moduleId":module}));
        let doc = yrs::Doc::new();
        let mut txn = doc.transact_mut();
        for bytes in std::iter::once(&content["state"]).chain(
            content["updates"]
                .as_array()
                .unwrap()
                .iter()
                .map(|row| &row["bytes"]),
        ) {
            let bytes: Vec<u8> = serde_json::from_value(bytes.clone()).unwrap();
            if !bytes.is_empty() {
                txn.apply_update(Update::decode_v1(&bytes).unwrap())
                    .unwrap();
            }
        }
        drop(txn);
        doc
    }

    let ipad = Fixture::new();
    let desktop = Fixture::new();
    let module = ipad.call("create_module", json!({"name":"Drawing round trip"}));
    for device in [&ipad, &desktop] {
        device.call("sync_enable", json!({"account":"drawing-test"}));
    }
    // The core transports opaque source data; actual PencilKit decoding belongs
    // to the native managed-source test, and schema retention to the web test.
    let source_bytes = include_bytes!("../../../apps/ios/Tests/Fixtures/portable-drawing.json").to_vec();
    let source = ipad.call("save_file", json!({"moduleId":module,"bytes":source_bytes,"mimeType":"application/vnd.memnoter.drawing+json"}));
    let preview = ipad.call(
        "save_file",
        json!({"moduleId":module,"bytes":[137,80,78,71,13,10,26,10],"mimeType":"image/png"}),
    );
    let reference = json!({"version":1,"sourceId":source["id"],"previewId":preview["id"]});
    let doc = yrs::Doc::new();
    let root = doc.get_or_insert_xml_fragment("default");
    let mut txn = doc.transact_mut();
    let image = root.insert(&mut txn, 0, XmlElementPrelim::empty("image"));
    image.insert_attribute(&mut txn, "fileId", preview["id"].as_str().unwrap());
    image.insert_attribute(
        &mut txn,
        "drawing",
        yrs::Any::from_json(&reference.to_string()).unwrap(),
    );
    let state = txn.encode_state_as_update_v1(&yrs::StateVector::default());
    drop(txn);
    ipad.call("add_update", json!({"moduleId":module,"bytes":state}));
    let mut cursor = 0;
    transfer(&ipad, &desktop, &mut cursor);
    let generation = desktop.call("sync_status", json!({}))["generation"].clone();
    let missing = desktop.call("sync_missing_files", json!({"generation":generation}));
    assert_eq!(missing.as_array().unwrap().len(), 2);
    for asset in [&source, &preview] {
        let entry = missing
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["fileId"] == asset["id"])
            .unwrap();
        assert_eq!(entry["fileType"], asset["file_type"]);
        let file = ipad.call("read_file", json!({"moduleId":module,"fileId":asset["id"]}));
        desktop.call("sync_store_file", json!({"generation":generation,"moduleId":module,"fileId":asset["id"],"fileType":entry["fileType"],"bytes":file["bytes"]}));
    }
    assert_eq!(
        desktop.call("sync_missing_files", json!({"generation":generation})),
        json!([])
    );
    assert_eq!(
        desktop.call("sync_pending_uploads", json!({"generation":generation})),
        json!([])
    );

    let edited = reopen_note(&desktop, &module);
    let root = edited.get_or_insert_xml_fragment("default");
    let before = edited.transact().state_vector();
    let mut txn = edited.transact_mut();
    let paragraph = root.insert(&mut txn, 1, XmlElementPrelim::empty("paragraph"));
    paragraph.insert(&mut txn, 0, yrs::XmlTextPrelim::new("Edited on Mac"));
    let update = txn.encode_state_as_update_v1(&before);
    drop(txn);
    desktop.call("add_update", json!({"moduleId":module,"bytes":update}));
    transfer(&desktop, &ipad, &mut cursor);
    let returned = reopen_note(&ipad, &module);
    let root = returned.get_or_insert_xml_fragment("default");
    let txn = returned.transact();
    let image = root.get(&txn, 0).unwrap().into_xml_element().unwrap();
    let yrs::Out::Any(drawing) = image.get_attribute(&txn, "drawing").unwrap() else {
        panic!("lost drawing attribute")
    };
    let mut json = String::new();
    drawing.to_json(&mut json);
    assert_eq!(serde_json::from_str::<Value>(&json).unwrap(), reference);
    assert!(root.get_string(&txn).contains("Edited on Mac"));
    let restarted = Core::open(&desktop.dir).unwrap();
    let bytes: Value = serde_json::from_str(
        &dispatch(
            &restarted,
            "read_file",
            &json!({"moduleId":module,"fileId":source["id"]}).to_string(),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(bytes["bytes"], json!(source_bytes));
    let backup = desktop.call("backup_now", json!({}));
    let backup_path = desktop.dir.join("backups").join(backup["id"].as_str().unwrap());
    assert_eq!(std::fs::read(backup_path.join("files").join(source["id"].as_str().unwrap())).unwrap(), source_bytes);
    desktop.call("restore_backup", json!({"id":backup["id"]}));
    assert_eq!(desktop.call("read_file", json!({"moduleId":module,"fileId":source["id"]}))["bytes"], json!(source_bytes));
    let restored = reopen_note(&desktop, &module);
    let restored_root = restored.get_or_insert_xml_fragment("default");
    assert!(restored_root.get_string(&restored.transact()).contains(source["id"].as_str().unwrap()));
}

#[test]
fn document_commands_keep_typed_frontend_payloads_and_local_availability() {
    let f = Fixture::new();
    let module = f.call("create_module", json!({"name":"PDFs"}));
    let document = f.call(
        "add_document_bytes",
        json!({"moduleId":module,"name":"Book.pdf","bytes":b"%PDF-1.7".to_vec()}),
    );
    assert_eq!(document["moduleName"], "PDFs");
    assert_eq!(document["available"], true);
    assert_eq!(document["pageCount"], Value::Null);
    assert_eq!(f.call("list_documents", json!({})), json!([document]));
    let id = &document["id"];
    assert_eq!(
        f.call("rename_document", json!({"id":id,"name":"New.pdf"})),
        Value::Null
    );
    assert_eq!(
        f.call("set_document_page_count", json!({"id":id,"pageCount":4})),
        Value::Null
    );
    let path = f.call("document_path", json!({"id":id}));
    std::fs::remove_file(path.as_str().unwrap()).unwrap();
    let listed = f.call("list_documents", json!({"moduleId":module}));
    assert_eq!(listed[0]["available"], false);
    assert_eq!(listed[0]["pageCount"], 4);
    assert_eq!(listed[0]["name"], "New.pdf");
    assert!(dispatch(&f.core, "document_path", &json!({"id":id}).to_string()).is_err());
    assert_eq!(f.call("delete_document", json!({"id":id})), Value::Null);
    assert_eq!(f.call("list_documents", json!({})), json!([]));
}

const FOLDER_DOC: &str = "file-folders";

fn snapshot(device: &Fixture, doc: &str) -> Value {
    let generation = device.call("sync_status", json!({}))["generation"].clone();
    device.call("sync_snapshot", json!({"doc":doc,"generation":generation}))
}

fn apply_doc(receiver: &Fixture, doc: &str, bytes: Value, seq: i32) -> Value {
    let generation = receiver.call("sync_status", json!({}))["generation"].clone();
    receiver.call("sync_apply", json!({
        "entries":[{"doc":doc,"bytes":bytes,"seq":seq}],
        "cursor":seq,"generation":generation
    }))
}

fn vault_snapshot(device: &Fixture) -> Value {
    snapshot(device, "vault")
}

fn apply_vault(receiver: &Fixture, bytes: Value, seq: i32) {
    apply_doc(receiver, "vault", bytes, seq);
}

fn transfer_vault(sender: &Fixture, receiver: &Fixture, seq: i32) {
    apply_vault(receiver, vault_snapshot(sender), seq);
}

fn apply_folders(receiver: &Fixture, bytes: Value, seq: i32) {
    let result = apply_doc(receiver, FOLDER_DOC, bytes, seq);
    assert_eq!(result["updates"], json!([]));
    assert_eq!(result["modulesChanged"], false);
}

fn transfer_folders(sender: &Fixture, receiver: &Fixture, seq: i32) {
    apply_folders(receiver, snapshot(sender, FOLDER_DOC), seq);
}

#[test]
fn file_folders_seed_and_sync_without_changing_pdf_ownership() {
    let source = Fixture::new();
    let target = Fixture::new();
    let module = source.call("create_module", json!({"name":"Algebra"}));
    let pdf = source.call("add_document_bytes", json!({
        "moduleId":module,"name":"Review.pdf","bytes":b"%PDF-"
    }))["id"].clone();
    assert_eq!(source.call("file_folders", json!({})), json!({"folders":[],"locations":{}}));
    for (id, name, parent) in [
        ("term", "Term", None),
        ("notes", "Notes", Some("term")),
        ("review", "Review", Some("notes")),
    ] {
        source.call("edit_file_folders", json!({"edit":{
            "kind":"create","id":id,"name":name,"folderId":parent
        }}));
    }
    source.call("edit_file_folders", json!({"edit":{
        "kind":"moveDocument","id":pdf,"folderId":"notes"
    }}));
    let layout = |device: &Fixture| device.call("file_folders", json!({}));
    let reopened = Core::open(&source.dir).unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&dispatch(&reopened, "file_folders", "{}").unwrap()).unwrap(),
        layout(&source)
    );
    let cycle = json!({"edit":{"kind":"moveFolder","id":"term","folderId":"review"}});
    let failure = dispatch(&reopened, "edit_file_folders", &cycle.to_string()).unwrap_err();
    assert!(failure.to_string().contains("inside itself"));
    drop(reopened);

    for device in [&source, &target] {
        device.call("sync_enable", json!({"account":"{}"}));
    }
    read_outbox(&source);
    transfer_vault(&source, &target, 1);
    assert_eq!(layout(&target), json!({"folders":[],"locations":{}}));
    upload_folders(&source, &target, 2);
    assert_eq!(target.call("modules", json!({})), source.call("modules", json!({})));
    assert_eq!(target.call("search_notes", json!({"query":"Review","limit":10})), json!([]));
    read_outbox(&target);
    assert_eq!(layout(&target), layout(&source));
    assert_eq!(target.call("sidebar_items", json!({})), json!([]));
    assert_eq!(layout(&target)["locations"][pdf.as_str().unwrap()], "notes");

    target.call("edit_file_folders", json!({"edit":{"kind":"rename","id":"review","name":"Exam review"}}));
    target.call("edit_file_folders", json!({"edit":{"kind":"delete","id":"notes"}}));
    transfer_folders(&target, &source, 2);
    assert_eq!(layout(&source), json!({
        "folders":[
            {"id":"review","name":"Exam review","folderId":"term"},
            {"id":"term","name":"Term","folderId":null}
        ],
        "locations": { (pdf.as_str().unwrap()): "term" }
    }));
    let documents = source.call("list_documents", json!({"moduleId":module}));
    assert_eq!(documents[0]["id"], pdf);
    assert_eq!(documents[0]["available"], true);
}

#[test]
fn file_folder_document_survives_backup_restore_without_becoming_a_note() {
    let f = Fixture::new();
    f.call("sync_enable", json!({"account":"{}"}));
    f.call("edit_file_folders", json!({"edit":{"kind":"create","id":"drafts","name":"Drafts"}}));
    let backup = f.call("backup_now", json!({}));
    rename_drafts(&f, "Changed after backup");
    f.call("restore_backup", json!({"id":backup["id"]}));

    assert_eq!(drafts_name(&f), "Drafts");
    assert_eq!(f.call("modules", json!({})), json!([]));
    assert_eq!(f.call("unindexed_modules", json!({"version":1})), json!([]));
    assert_eq!(f.call("search_notes", json!({"query":"Untitled","limit":10})), json!([]));
    assert_eq!(f.call("search_notes", json!({"query":"Drafts","limit":10})), json!([]));
    assert!(dispatch(&f.core, "get_content", &json!({"moduleId":FOLDER_DOC}).to_string()).is_err());
}

const RECOVERY_ACCOUNT: &str = r#"{"server":"https://sync.example","userId":"legacy-user"}"#;
const LEGACY_PDF_BYTES: &[u8] = b"%PDF-legacy";

fn legacy_pdf_fixture(names: &[&str]) -> (Fixture, Vec<Value>) {
    let device = Fixture::new();
    let owner = device.call("create_module", json!({"name":"Import fixture"}));
    let pdfs = names
        .iter()
        .map(|name| {
            device.call(
                "add_document_bytes",
                json!({
                    "moduleId":owner,"name":name,"bytes":LEGACY_PDF_BYTES
                }),
            )["id"]
                .clone()
        })
        .collect();
    {
        let conn = device.core.db.lock().unwrap();
        conn.execute(
            "insert into modules (id,name) values (?1,'Untitled')",
            [FOLDER_DOC],
        )
        .unwrap();
        conn.execute(
            "insert into contents (module_id,state) values (?1,X'')",
            [FOLDER_DOC],
        )
        .unwrap();
        // Model the rows v0.1.13 writes when attaching to its Untitled note.
        conn.execute("update documents set module_id=?1", [FOLDER_DOC])
            .unwrap();
        conn.execute("update files set module_id=?1", [FOLDER_DOC])
            .unwrap();
    }
    device.call("delete_module", json!({"moduleId":owner}));
    (device, pdfs)
}

fn upgrade_legacy_pdf_fixture(device: &mut Fixture, version: i64) {
    {
        let conn = device.core.db.lock().unwrap();
        if version == 12 {
            conn.execute(
                "update contents set state = (select state from file_folder_document) where module_id = ?1",
                [FOLDER_DOC],
            ).unwrap();
            conn.execute_batch("drop table file_folder_document")
                .unwrap();
        }
        conn.pragma_update(None, "user_version", version).unwrap();
        conn.execute(
            "insert into sync_outbox (doc,bytes) values (?1,X'')",
            [FOLDER_DOC],
        )
        .unwrap();
    }
    device.core = Core::open(&device.dir).unwrap();
}

fn expect_pdf(device: &Fixture, id: &Value, name: &str, owner: &Value, available: bool) {
    let docs = device.call("list_documents", json!({}));
    let doc = docs
        .as_array()
        .unwrap()
        .iter()
        .find(|doc| doc["id"] == *id)
        .unwrap_or_else(|| panic!("PDF {id} missing from All Files: {docs}"));
    assert_eq!(doc["moduleId"], *owner);
    assert_eq!(doc["name"], name);
    assert_eq!(doc["available"], available);
}

fn download_pdf(device: &Fixture, id: &Value) {
    let generation = device.call("sync_status", json!({}))["generation"].clone();
    let missing = device.call("sync_missing_files", json!({"generation":generation}));
    let file = missing
        .as_array()
        .unwrap()
        .iter()
        .find(|file| file["fileId"] == *id)
        .unwrap_or_else(|| panic!("PDF {id} missing from download queue: {missing}"));
    device.call(
        "sync_store_file",
        json!({
            "generation":generation,"fileId":id,"moduleId":file["moduleId"],
            "fileType":file["fileType"],"bytes":LEGACY_PDF_BYTES
        }),
    );
    let path = device.call("document_path", json!({"id":id}));
    assert_eq!(
        std::fs::read(path.as_str().unwrap()).unwrap(),
        LEGACY_PDF_BYTES
    );
}

#[test]
fn legacy_folder_pdfs_stay_unfiled_on_every_device() {
    for (version, account, names) in [
        (12, None, &["Legacy.pdf"][..]),
        (12, Some(RECOVERY_ACCOUNT), &["Legacy.pdf"]),
        (13, Some("legacy-user"), &["Legacy.pdf"]),
        (13, Some(RECOVERY_ACCOUNT), &["Legacy.pdf", "Other.pdf"]),
    ] {
        let (mut device, pdfs) = legacy_pdf_fixture(names);
        device.call(
            "set_document_page_count",
            json!({"id":pdfs[0],"pageCount":4}),
        );
        device.call(
            "edit_file_folders",
            json!({"edit":{"kind":"create","id":"drafts","name":"Drafts"}}),
        );
        device.call(
            "sync_enable",
            json!({"account":account.unwrap_or(RECOVERY_ACCOUNT)}),
        );
        let vault = Fixture::new();
        vault.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
        apply_sign_in_uploads(&device, &vault);
        let prior_vault = vault_snapshot(&vault);
        let outbox = read_outbox(&device);
        let generation = device.call("sync_status", json!({}))["generation"].clone();
        device.call(
            "sync_ack",
            json!({
                "generation":generation,"maxId":outbox.as_array().unwrap().last().unwrap()["id"]
            }),
        );
        if account.is_none() {
            device.call("sync_disable", json!({}));
        }
        upgrade_legacy_pdf_fixture(&mut device, version);
        assert_eq!(
            device.call("sync_status", json!({}))["account"],
            json!(account)
        );
        assert_eq!(
            device.call("list_documents", json!({"moduleId":FOLDER_DOC})),
            json!([])
        );
        for (pdf, name) in pdfs.iter().zip(names) {
            expect_pdf(&device, pdf, name, &json!(""), true);
        }
        assert_eq!(device.call("list_documents", json!({}))[0]["pageCount"], 4);

        device.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
        transfer_vault(&vault, &device, 10);
        assert!(read_outbox(&device)
            .as_array()
            .unwrap()
            .iter()
            .all(|entry| entry["bytes"] != json!([])));
        apply_sign_in_uploads(&device, &vault);
        assert_eq!(
            vault_snapshot(&vault),
            prior_vault,
            "upgrade must not publish a PDF owner"
        );
        let fresh = Fixture::new();
        fresh.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
        transfer_vault(&vault, &fresh, 20);
        transfer_folders(&vault, &fresh, 21);
        for peer in [&device, &fresh] {
            assert_eq!(peer.call("modules", json!({})), json!([]));
            assert_eq!(
                peer.call("search_notes", json!({"query":"Untitled","limit":10})),
                json!([])
            );
        }
        for (pdf, name) in pdfs.iter().zip(names) {
            expect_pdf(&fresh, pdf, name, &json!(""), false);
        }
        download_pdf(&fresh, &pdfs[0]);
        fresh.call(
            "rename_document",
            json!({"id":pdfs[0],"name":"Renamed.pdf"}),
        );
        fresh.call(
            "edit_file_folders",
            json!({"edit":{
                "kind":"moveDocument","id":pdfs[0],"folderId":"drafts"
            }}),
        );
        transfer_folders(&fresh, &device, 22);
        transfer_vault(&fresh, &device, 23);
        assert_eq!(
            device.call("file_folders", json!({}))["locations"][pdfs[0].as_str().unwrap()],
            "drafts"
        );
        expect_pdf(&device, &pdfs[0], "Renamed.pdf", &json!(""), true);

        fresh.call("delete_document", json!({"id":pdfs[0]}));
        transfer_vault(&fresh, &device, 24);
        let remaining = device.call("list_documents", json!({}));
        assert_eq!(remaining.as_array().unwrap().len(), pdfs.len() - 1);
        if pdfs.len() == 2 {
            expect_pdf(&device, &pdfs[1], names[1], &json!(""), true);
        }
        for (command, args) in [
            ("delete_module", json!({"moduleId":FOLDER_DOC})),
            ("get_content", json!({"moduleId":FOLDER_DOC})),
            (
                "add_document_bytes",
                json!({"moduleId":FOLDER_DOC,"name":"New.pdf","bytes":LEGACY_PDF_BYTES}),
            ),
        ] {
            assert!(dispatch(&device.core, command, &args.to_string()).is_err());
        }
    }
}

// Model a PDF owner received from an earlier dev build.
fn historical_pdf_owner(device: &Fixture, pdf: &Value, owner: &Value) -> Value {
    use yrs::{updates::decoder::Decode, Doc, Map, Transact, Update};

    let vault = Doc::new();
    let bytes: Vec<u8> = serde_json::from_value(vault_snapshot(device)).unwrap();
    vault
        .transact_mut()
        .apply_update(Update::decode_v1(&bytes).unwrap())
        .unwrap();
    let documents = vault.get_or_insert_map("documents");
    let mut txn = vault.transact_mut();
    documents.insert(
        &mut txn,
        pdf.as_str().unwrap(),
        json!({
            "module":owner,"name":"Legacy.pdf","size":LEGACY_PDF_BYTES.len()
        })
        .to_string(),
    );
    json!(txn.encode_update_v1())
}

#[test]
fn a_stale_legacy_pdf_cannot_undo_an_explicit_owner_move() {
    use yrs::{Doc, Map, Transact};

    let (mut stale, pdfs) = legacy_pdf_fixture(&["Legacy.pdf"]);
    let pdf = &pdfs[0];
    stale.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
    let mut device = Fixture::new();
    device.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
    apply_sign_in_uploads(&stale, &device);
    stale.call("sync_disable", json!({}));
    upgrade_legacy_pdf_fixture(&mut stale, 13);
    expect_pdf(&stale, pdf, "Legacy.pdf", &json!(""), true);

    let previous_owner = device.call("create_module", json!({"name":"Earlier recovery note"}));
    apply_vault(
        &device,
        historical_pdf_owner(&device, pdf, &previous_owner),
        10,
    );
    download_pdf(&device, pdf);
    // Upgrading ed6482c leaves its already-created recovery note intact.
    device
        .core
        .db
        .lock()
        .unwrap()
        .pragma_update(None, "user_version", 14)
        .unwrap();
    device.core = Core::open(&device.dir).unwrap();
    expect_pdf(&device, pdf, "Legacy.pdf", &previous_owner, true);

    // Deleting the old note explicitly transfers the PDF to a surviving worksheet.
    let destination = device.call("create_module", json!({"name":"Worksheet"}));
    let worksheet = Doc::new();
    let update = {
        let root = worksheet.get_or_insert_map("futureRoot");
        let mut txn = worksheet.transact_mut();
        root.insert(&mut txn, "pdf", pdf.as_str().unwrap());
        txn.encode_update_v1()
    };
    apply_doc(&device, destination.as_str().unwrap(), json!(update), 11);
    device.call("delete_module", json!({"moduleId":previous_owner}));
    expect_pdf(&device, pdf, "Legacy.pdf", &destination, true);

    stale.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
    transfer_vault(&device, &stale, 12);
    apply_sign_in_uploads(&stale, &device);
    let fresh = Fixture::new();
    fresh.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
    transfer_vault(&device, &fresh, 13);
    expect_pdf(&fresh, pdf, "Legacy.pdf", &destination, false);
    download_pdf(&fresh, pdf);
    expect_pdf(&stale, pdf, "Legacy.pdf", &destination, true);
    assert_eq!(fresh.call("modules", json!({}))[0]["id"], destination);

    // A device that already received a stale write from an earlier build
    // still sees the PDF even though the recorded owner note was deleted.
    apply_vault(
        &fresh,
        historical_pdf_owner(&fresh, pdf, &previous_owner),
        14,
    );
    expect_pdf(&fresh, pdf, "Legacy.pdf", &json!(""), true);
    let another = Fixture::new();
    another.call("sync_enable", json!({"account":RECOVERY_ACCOUNT}));
    transfer_vault(&fresh, &another, 15);
    expect_pdf(&another, pdf, "Legacy.pdf", &json!(""), false);
    download_pdf(&another, pdf);
}

#[test]
fn malformed_folder_update_does_not_block_notes_or_pdfs() {
    let a = Fixture::new();
    let b = Fixture::new();
    let owner = a.call("create_module", json!({"name":"PDF owner"}));
    let pdf = a.call("add_document_bytes", json!({
        "moduleId":owner,"name":"Remote.pdf","bytes":b"%PDF-"
    }))["id"].clone();
    for device in [&a, &b] {
        device.call("sync_enable", json!({"account":"{}"}));
    }
    let generation = b.call("sync_status", json!({}))["generation"].clone();
    b.call("sync_apply", json!({
        "entries":[
            {"doc":FOLDER_DOC,"bytes":[255],"seq":1},
            {"doc":"vault","bytes":vault_snapshot(&a),"seq":2}
        ],
        "cursor":2,"generation":generation
    }));
    assert_eq!(b.call("modules", json!({})), a.call("modules", json!({})));
    assert_eq!(b.call("list_documents", json!({}))[0]["id"], pdf);
    assert_eq!(b.call("sync_status", json!({}))["cursor"], 2);
}

#[test]
fn upgrading_a_signed_out_folder_build_discards_its_retained_vault_cache() {
    let mut device = Fixture::new();
    device.call("sync_enable", json!({"account":"original"}));
    let note = device.call("create_module", json!({"name":"Note in both accounts"}));
    let destination = Fixture::new();
    destination.call("sync_enable", json!({"account":"destination"}));
    transfer_vault(&device, &destination, 1);

    device.call("delete_module", json!({"moduleId":note}));
    let retained: Vec<u8> = serde_json::from_value(vault_snapshot(&device)).unwrap();
    device.call("sync_disable", json!({}));
    {
        let conn = device.core.db.lock().unwrap();
        conn.execute_batch(
            r#"drop table file_folder_document;
             create table file_folder_items (id TEXT PRIMARY KEY, data TEXT NOT NULL);
             insert into file_folder_items values ('folder:old', '{"kind":"folder","id":"old","name":"Old"}');
             pragma user_version = 12;"#,
        ).unwrap();
        conn.execute("insert into sync_state (key, value) values ('vault', ?1)", [&retained]).unwrap();
    }
    device.core = Core::open(&device.dir).unwrap();
    assert_eq!(device.call("file_folders", json!({})), json!({"folders":[],"locations":{}}));
    device.call("sync_enable", json!({"account":"destination"}));
    apply_sign_in_uploads(&device, &destination);
    assert_eq!(destination.call("modules", json!({}))[0]["id"], note);
}

#[test]
fn concurrent_file_folder_moves_and_deletion_keep_every_item_reachable() {
    let a = Fixture::new();
    let b = Fixture::new();
    let module = a.call("create_module", json!({"name":"Algebra"}));
    let document = a.call("add_document_bytes", json!({
        "moduleId":module,"name":"Review.pdf","bytes":b"%PDF-"
    }))["id"].clone();
    for (id, parent) in [("one", None), ("two", None), ("nested", Some("one"))] {
        a.call("edit_file_folders", json!({"edit":{
            "kind":"create","id":id,"name":id,"folderId":parent
        }}));
    }
    for device in [&a, &b] {
        device.call("sync_enable", json!({"account":"{}"}));
    }
    read_outbox(&a);
    transfer_vault(&a, &b, 1);
    transfer_folders(&a, &b, 2);
    read_outbox(&b);
    a.call("edit_file_folders", json!({"edit":{"kind":"moveFolder","id":"one","folderId":"two"}}));
    b.call("edit_file_folders", json!({"edit":{"kind":"rename","id":"one","name":"Renamed one"}}));
    transfer_folders(&a, &b, 3);
    assert_eq!(b.call("file_folders", json!({}))["folders"][1],
        json!({"id":"one","name":"Renamed one","folderId":"two"}));
    // Take subsequent writes offline from a common snapshot with both folders at root.
    b.call("edit_file_folders", json!({"edit":{"kind":"moveFolder","id":"one","folderId":null}}));
    transfer_folders(&b, &a, 4);
    a.call("edit_file_folders", json!({"edit":{"kind":"moveFolder","id":"one","folderId":"two"}}));
    b.call("edit_file_folders", json!({"edit":{"kind":"moveFolder","id":"two","folderId":"one"}}));
    a.call("edit_file_folders", json!({"edit":{"kind":"delete","id":"nested"}}));
    b.call("edit_file_folders", json!({"edit":{"kind":"rename","id":"nested","name":"Renamed"}}));
    b.call("edit_file_folders", json!({"edit":{
        "kind":"moveDocument","id":document,"folderId":"nested"
    }}));
    transfer_folders(&a, &b, 5);
    transfer_folders(&b, &a, 6);
    let expected = json!({
        "folders":[
            {"id":"one","name":"Renamed one","folderId":"two"},
            {"id":"two","name":"two","folderId":null}
        ],
        "locations": { (document.as_str().unwrap()): "one" }
    });
    for device in [&a, &b] {
        assert_eq!(device.call("file_folders", json!({})), expected);
    }
}

fn file_folder_cycle_repaired_by_a_move() -> (Fixture, Fixture) {
    let a = Fixture::new();
    let b = Fixture::new();
    for device in [&a, &b] {
        device.call("sync_enable", json!({"account":"{}"}));
        read_outbox(device);
    }
    for (id, parent) in [("a", None), ("b", None), ("c", Some("b"))] {
        a.call(
            "edit_file_folders",
            json!({"edit":{
                "kind":"create","id":id,"name":id,"folderId":parent
            }}),
        );
    }
    transfer_folders(&a, &b, 1);
    a.call(
        "edit_file_folders",
        json!({"edit":{"kind":"moveFolder","id":"a","folderId":"b"}}),
    );
    b.call(
        "edit_file_folders",
        json!({"edit":{"kind":"moveFolder","id":"b","folderId":"a"}}),
    );
    let b_before_merge = snapshot(&b, FOLDER_DOC);
    transfer_folders(&a, &b, 2);
    apply_folders(&a, b_before_merge, 2);
    transfer_folders(&b, &a, 3);

    a.call(
        "edit_file_folders",
        json!({"edit":{"kind":"moveFolder","id":"a","folderId":"c"}}),
    );
    transfer_folders(&a, &b, 4);
    transfer_folders(&b, &a, 5);
    for device in [&a, &b] {
        assert_eq!(
            device.call("file_folders", json!({})),
            json!({
                "folders":[
                    {"id":"a","name":"a","folderId":"c"},
                    {"id":"b","name":"b","folderId":null},
                    {"id":"c","name":"c","folderId":"b"}
                ],
                "locations":{}
            })
        );
    }

    (a, b)
}

#[test]
fn concurrent_file_folder_cycle_stays_repaired_after_another_move() {
    let (a, b) = file_folder_cycle_repaired_by_a_move();
    // Once the cycle is gone, the previously detached move can take effect.
    a.call(
        "edit_file_folders",
        json!({"edit":{"kind":"moveFolder","id":"a","folderId":null}}),
    );
    transfer_folders(&a, &b, 6);
    for device in [&a, &b] {
        assert_eq!(
            device.call("file_folders", json!({})),
            json!({
                "folders":[
                    {"id":"a","name":"a","folderId":null},
                    {"id":"b","name":"b","folderId":"a"},
                    {"id":"c","name":"c","folderId":"b"}
                ],
                "locations":{}
            })
        );
    }
}

#[test]
fn deleting_a_folder_in_a_repaired_cycle_preserves_the_surviving_tree() {
    let (a, b) = file_folder_cycle_repaired_by_a_move();
    a.call(
        "edit_file_folders",
        json!({"edit":{"kind":"delete","id":"a"}}),
    );
    transfer_folders(&a, &b, 6);
    for device in [&a, &b] {
        assert_eq!(
            device.call("file_folders", json!({})),
            json!({
                "folders":[
                    {"id":"b","name":"b","folderId":null},
                    {"id":"c","name":"c","folderId":"b"}
                ],
                "locations":{}
            })
        );
    }
}

#[test]
fn a_delayed_move_out_of_a_concurrent_file_folder_cycle_survives() {
    let mut failures = Vec::new();
    for run in 1..=32 {
        let a = Fixture::new();
        let b = Fixture::new();
        for device in [&a, &b] {
            device.call("sync_enable", json!({"account":"{}"}));
            read_outbox(device);
        }
        for id in ["a", "b", "c"] {
            a.call(
                "edit_file_folders",
                json!({"edit":{"kind":"create","id":id,"name":id}}),
            );
        }
        transfer_folders(&a, &b, 1);

        a.call(
            "edit_file_folders",
            json!({"edit":{"kind":"moveFolder","id":"a","folderId":"b"}}),
        );
        b.call(
            "edit_file_folders",
            json!({"edit":{"kind":"moveFolder","id":"b","folderId":"a"}}),
        );
        let b_first_move = snapshot(&b, FOLDER_DOC);
        b.call(
            "edit_file_folders",
            json!({"edit":{"kind":"moveFolder","id":"b","folderId":"c"}}),
        );

        apply_folders(&a, b_first_move, 2);
        let a_saw_cycle = snapshot(&a, FOLDER_DOC);
        transfer_folders(&b, &a, 3);
        apply_folders(&b, a_saw_cycle, 3);
        let expected = json!({
            "folders":[
                {"id":"a","name":"a","folderId":"b"},
                {"id":"b","name":"b","folderId":"c"},
                {"id":"c","name":"c","folderId":null}
            ],
            "locations":{}
        });
        let on_a = a.call("file_folders", json!({}));
        let on_b = b.call("file_folders", json!({}));
        if on_a != expected || on_b != expected {
            failures.push((run, on_a, on_b));
        }
    }
    assert!(
        failures.is_empty(),
        "{}/32 runs lost the move: {:?}",
        failures.len(),
        failures.first()
    );
}

fn read_outbox(device: &Fixture) -> Value {
    let generation = device.call("sync_status", json!({}))["generation"].clone();
    device.call("sync_outbox", json!({"limitBytes":1048576,"generation":generation}))
}

#[test]
fn reenabling_file_folder_sync_preserves_other_devices_renames() {
    let a = Fixture::new();
    let b = Fixture::new();
    for device in [&a, &b] {
        device.call("sync_enable", json!({"account":"{}"}));
        read_outbox(device);
    }
    for (id, parent) in [("parent", None), ("review", Some("parent")), ("drafts", None)] {
        a.call("edit_file_folders", json!({"edit":{
            "kind":"create","id":id,"name":id,"folderId":parent
        }}));
    }
    transfer_folders(&a, &b, 1);
    b.call("sync_disable", json!({}));
    a.call("edit_file_folders", json!({"edit":{"kind":"rename","id":"review","name":"Exam review"}}));
    a.call("edit_file_folders", json!({"edit":{"kind":"moveFolder","id":"review","folderId":null}}));
    b.call("edit_file_folders", json!({"edit":{"kind":"rename","id":"drafts","name":"My drafts"}}));
    b.call("edit_file_folders", json!({"edit":{
        "kind":"create","id":"local","name":"Local","folderId":"drafts"
    }}));
    b.call("sync_enable", json!({"account":"{}"}));
    transfer_folders(&a, &b, 2);

    upload_folders(&b, &a, 3);
    for device in [&a, &b] {
        assert_eq!(device.call("file_folders", json!({})), json!({
            "folders":[
                {"id":"drafts","name":"My drafts","folderId":null},
                {"id":"local","name":"Local","folderId":"drafts"},
                {"id":"parent","name":"parent","folderId":null},
                {"id":"review","name":"Exam review","folderId":null}
            ],
            "locations":{}
        }));
    }
}

#[test]
fn unacknowledged_file_folder_renames_survive_sign_out() {
    let a = Fixture::new();
    let mut b = Fixture::new();
    for device in [&a, &b] {
        device.call("sync_enable", json!({"account":"{}"}));
        read_outbox(device);
    }
    for id in ["drafts", "obsolete"] {
        a.call(
            "edit_file_folders",
            json!({"edit":{"kind":"create","id":id,"name":id}}),
        );
    }
    transfer_folders(&a, &b, 1);
    b.call("sync_disable", json!({}));
    b.call(
        "edit_file_folders",
        json!({"edit":{"kind":"rename","id":"drafts","name":"My drafts"}}),
    );

    b.call("sync_enable", json!({"account":"{}"}));
    transfer_folders(&a, &b, 1);
    let initial_outbox = read_outbox(&b);
    rename_drafts(&b, "My private drafts");
    let rename = read_outbox(&b).as_array().unwrap().last().unwrap().clone();

    // A receipt for the seed cannot remove the later rename. A lost receipt
    // for the rename itself leaves the exact same bytes queued after restart.
    let generation = b.call("sync_status", json!({}))["generation"].clone();
    b.call(
        "sync_ack",
        json!({"maxId":initial_outbox.as_array().unwrap().last().unwrap()["id"],"generation":generation}),
    );
    b.core = Core::open(&b.dir).unwrap();
    assert_eq!(read_outbox(&b), json!([rename]));
    b.call("sync_disable", json!({}));
    assert_eq!(b.call("sync_status", json!({}))["pending"], 0);

    a.call(
        "edit_file_folders",
        json!({"edit":{"kind":"delete","id":"obsolete"}}),
    );
    b.call("sync_enable", json!({"account":"{}"}));
    transfer_folders(&a, &b, 2);
    let expected = json!({
        "folders":[{"id":"drafts","name":"My private drafts","folderId":null}],
        "locations":{}
    });
    assert_eq!(b.call("file_folders", json!({})), expected);
    upload_folders(&b, &a, 3);
    assert_eq!(a.call("file_folders", json!({})), expected);
}

fn rename_drafts(device: &Fixture, name: &str) {
    device.call(
        "edit_file_folders",
        json!({"edit":{"kind":"rename","id":"drafts","name":name}}),
    );
}

fn drafts_name(device: &Fixture) -> Value {
    device.call("file_folders", json!({}))["folders"][0]["name"].clone()
}

fn connect_folder_peers(a: &Fixture, b: &Fixture) -> Value {
    for device in [a, b] {
        device.call("sync_enable", json!({"account":"{}"}));
        read_outbox(device);
    }
    a.call(
        "edit_file_folders",
        json!({"edit":{"kind":"create","id":"drafts","name":"Drafts"}}),
    );
    let before = snapshot(a, FOLDER_DOC);
    apply_folders(b, before.clone(), 1);
    before
}

fn last_folder_upload(device: &Fixture) -> Value {
    let outbox = read_outbox(device);
    let entry = outbox.as_array().unwrap().iter().rfind(|row| row["doc"] == FOLDER_DOC).unwrap();
    entry["bytes"].clone()
}

fn upload_folders(sender: &Fixture, receiver: &Fixture, seq: i32) {
    for entry in read_outbox(sender).as_array().unwrap() {
        if entry["doc"] == FOLDER_DOC {
            apply_folders(receiver, entry["bytes"].clone(), seq);
        }
    }
}

#[test]
fn file_folder_rename_with_lost_ack_does_not_overwrite_a_later_rename() {
    check_file_folder_rename_with_lost_ack(false);
}

#[test]
fn late_upload_after_reconnect_does_not_republish_a_stale_file_folder_rename() {
    check_file_folder_rename_with_lost_ack(true);
}

fn check_file_folder_rename_with_lost_ack(reconnect_before_upload: bool) {
    let a = Fixture::new();
    let b = Fixture::new();
    let before = connect_folder_peers(&a, &b);
    rename_drafts(&b, "First rename");
    let first = last_folder_upload(&b);

    if reconnect_before_upload {
        b.call("sync_disable", json!({}));
        b.call("sync_enable", json!({"account":"{}"}));
        apply_folders(&b, before.clone(), 1);
        read_outbox(&b);
        // The original upload arrives after reconnect. B sends no retry.
    }
    apply_folders(&a, first.clone(), 2);
    assert_eq!(drafts_name(&a), "First rename");
    rename_drafts(&a, "Second rename");
    let second = last_folder_upload(&a);

    // B never got an acknowledgment for its rename.
    b.call("sync_disable", json!({}));
    b.call("sync_enable", json!({"account":"{}"}));
    for (seq, bytes) in [(1, before), (2, first), (3, second)] {
        apply_folders(&b, bytes, seq);
    }
    upload_folders(&b, &a, 4);
    for device in [&a, &b] {
        assert_eq!(drafts_name(device), "Second rename");
    }
}

#[test]
fn folder_rename_received_before_its_dependency_survives_restart() {
    let a = Fixture::new();
    let b = Fixture::new();
    let before = connect_folder_peers(&a, &b);
    rename_drafts(&b, "First rename");
    let first = last_folder_upload(&b);
    apply_folders(&a, first.clone(), 2);
    rename_drafts(&a, "Second rename");
    let second = last_folder_upload(&a);

    let mut fresh = Fixture::new();
    fresh.call("sync_enable", json!({"account":"{}"}));
    apply_folders(&fresh, second, 1);
    fresh.core = Core::open(&fresh.dir).unwrap();
    apply_folders(&fresh, before, 2);
    apply_folders(&fresh, first, 3);
    assert_eq!(drafts_name(&fresh), "Second rename");
}

#[test]
fn an_unrelated_vault_update_cannot_acknowledge_a_file_folder_rename() {
    use yrs::{updates::decoder::Decode, Doc, Map, Transact, Update};

    let a = Fixture::new();
    let b = Fixture::new();
    let before = connect_folder_peers(&a, &b);
    rename_drafts(&b, "Local rename");
    let first: Vec<u8> = serde_json::from_value(last_folder_upload(&b)).unwrap();

    // An unrelated update with the same client and clock is no server receipt.
    // A has not seen either payload, so B's upload can still reach it.
    let state_vector = Update::decode_v1(&first).unwrap().state_vector();
    let (&client, &clock) = state_vector.iter().next().unwrap();
    assert_eq!(clock, 1);
    let unrelated = Doc::with_client_id(client);
    let other = unrelated.get_or_insert_map("unrelated");
    let mut txn = unrelated.transact_mut();
    other.insert(&mut txn, "key", "Other");
    let unrelated = txn.encode_update_v1();
    drop(txn);

    b.call("sync_disable", json!({}));
    b.call("sync_enable", json!({"account":"{}"}));
    apply_folders(&b, before, 1);
    apply_vault(&b, json!(unrelated), 2);
    upload_folders(&b, &a, 3);
    assert_eq!(drafts_name(&a), "Local rename");
    assert_eq!(drafts_name(&b), "Local rename");
}

#[test]
fn file_order_survives_restart_and_syncs_in_both_directions() {
    let source = Fixture::new();
    let target = Fixture::new();
    let module = source.call("create_module", json!({"name":"Algebra"}));
    let other = source.call("create_module", json!({"name":"Geometry"}));
    let add = |module: &Value, name: &str| {
        source.call("add_document_bytes", json!({
            "moduleId":module, "name":name, "bytes":b"%PDF-"
        }))["id"].clone()
    };
    let first = add(&module, "First.pdf");
    let second = add(&other, "Second.pdf");
    let third = add(&module, "Third.pdf");
    let move_file = |fixture: &Fixture, id: &Value, target_id: &Value, after: bool| {
        fixture.call("move_document", json!({"id":id,"targetId":target_id,"after":after}));
    };
    let ids = |documents: Value| -> Vec<Value> {
        documents.as_array().unwrap().iter().map(|doc| doc["id"].clone()).collect()
    };
    move_file(&source, &third, &first, false);
    let reopened = Core::open(&source.dir).unwrap();
    let list = |fixture: &Fixture| ids(fixture.call("list_documents", json!({})));
    assert_eq!(
        ids(serde_json::from_str(&dispatch(&reopened, "list_documents", "{}").unwrap()).unwrap()),
        [&third, &first, &second].map(Clone::clone)
    );
    drop(reopened);

    source.call("sync_enable", json!({"account":"{}"}));
    target.call("sync_enable", json!({"account":"{}"}));
    let generation = source.call("sync_status", json!({}))["generation"].clone();
    source.call("sync_outbox", json!({"limitBytes":1048576,"generation":generation}));
    transfer_vault(&source, &target, 1);
    assert_eq!(list(&target), [&third, &first, &second].map(Clone::clone));
    assert_eq!(
        ids(target.call("list_documents", json!({"moduleId":module}))),
        [&third, &first].map(Clone::clone)
    );

    move_file(&target, &first, &second, true);
    transfer_vault(&target, &source, 2);
    assert_eq!(list(&source), [&third, &second, &first].map(Clone::clone));
    let new = add(&module, "New.pdf");
    source.call("delete_document", json!({"id":third}));
    transfer_vault(&source, &target, 3);
    assert_eq!(list(&target), [&second, &first, &new].map(Clone::clone));
}

#[test]
fn enabling_sync_keeps_the_vaults_newer_file_order() {
    use yrs::{updates::decoder::Decode, Doc, Map, Transact, Update};

    let a = Fixture::new();
    let b = Fixture::new();
    let module = a.call("create_module", json!({"name":"PDFs"}));
    let add = |name: &str| {
        a.call("add_document_bytes", json!({
            "moduleId":module, "name":name, "bytes":b"%PDF-"
        }))["id"].clone()
    };
    let first = add("First.pdf");
    let second = add("Second.pdf");
    a.call("sync_enable", json!({"account":"{}"}));
    b.call("sync_enable", json!({"account":"{}"}));
    a.call("move_document", json!({"id":second,"targetId":first,"after":false}));
    transfer_vault(&a, &b, 1);
    b.call("sync_disable", json!({}));
    b.call("move_document", json!({"id":second,"targetId":first,"after":false}));
    a.call("move_document", json!({"id":first,"targetId":second,"after":false}));

    b.call("sync_enable", json!({"account":"{}"}));
    transfer_vault(&a, &b, 2);
    let generation = b.call("sync_status", json!({}))["generation"].clone();
    let entries = b.call("sync_outbox", json!({"limitBytes":1048576,"generation":generation}));
    let upload = Doc::new();
    let order = upload.get_or_insert_map("document-order");
    for entry in entries
        .as_array()
        .unwrap()
        .iter()
        .filter(|entry| entry["doc"] == "vault")
    {
        let bytes: Vec<u8> = serde_json::from_value(entry["bytes"].clone()).unwrap();
        upload
            .transact_mut()
            .apply_update(Update::decode_v1(&bytes).unwrap())
            .unwrap();
    }
    assert!(
        order.get(&upload.transact(), "ids").is_none(),
        "seed must not publish the stale order"
    );
    transfer_vault(&b, &a, 3);
    for device in [&a, &b] {
        let documents = device.call("list_documents", json!({}));
        assert_eq!([&documents[0]["id"], &documents[1]["id"]], [&first, &second]);
    }
}

#[test]
fn deleted_pdf_is_removed_from_arrival_order_on_both_devices() {
    let a = Fixture::new();
    let b = Fixture::new();
    let module = a.call("create_module", json!({"name":"PDFs"}));
    let id = a.call("add_document_bytes", json!({
        "moduleId":module, "name":"First.pdf", "bytes":b"%PDF-"
    }))["id"].clone();
    a.call("sync_enable", json!({"account":"{}"}));
    b.call("sync_enable", json!({"account":"{}"}));
    transfer_vault(&a, &b, 1);
    let arrivals = |device: &Fixture| -> Value {
        let data: String = rusqlite::Connection::open(device.dir.join("main.db"))
            .unwrap()
            .query_row("select arrivals from document_order where id = 1", [], |row| {
                row.get(0)
            })
            .unwrap();
        serde_json::from_str(&data).unwrap()
    };
    assert_eq!([arrivals(&a), arrivals(&b)], [json!([id]), json!([id])]);

    a.call("delete_document", json!({"id":id}));
    transfer_vault(&a, &b, 2);
    assert_eq!([arrivals(&a), arrivals(&b)], [json!([]), json!([])]);
}

#[test]
fn synced_pdf_from_an_earlier_clock_appends_to_local_arrival_order() {
    let a = Fixture::new();
    let b = Fixture::new();
    let module = a.call("create_module", json!({"name":"PDFs"}));
    let add = |fixture: &Fixture, name: &str| {
        fixture.call("add_document_bytes", json!({
            "moduleId":module, "name":name, "bytes":b"%PDF-"
        }))["id"].clone()
    };
    a.call("sync_enable", json!({"account":"{}"}));
    b.call("sync_enable", json!({"account":"{}"}));
    transfer_vault(&a, &b, 1);

    let existing = add(&a, "Existing.pdf");
    // Advance A's import clock without changing the machine clock for both cores.
    rusqlite::Connection::open(a.dir.join("main.db"))
        .unwrap()
        .execute("update documents set created_at = created_at + 86400000", [])
        .unwrap();
    a.call("rename_document", json!({"id":existing,"name":"Existing renamed.pdf"}));
    let new = add(&b, "New.pdf");
    let list = |fixture: &Fixture| -> Vec<Value> {
        fixture.call("list_documents", json!({})).as_array().unwrap()
            .iter().map(|doc| doc["id"].clone()).collect()
    };
    transfer_vault(&b, &a, 2);
    assert_eq!(list(&a), [&existing, &new].map(Clone::clone));
    transfer_vault(&a, &b, 3);
    assert_eq!(list(&b), [&new, &existing].map(Clone::clone));
    transfer_vault(&b, &a, 4);
    assert_eq!(list(&a), [&existing, &new].map(Clone::clone));
}

#[test]
fn receiving_an_import_before_its_reorder_does_not_publish_an_order() {
    let a = Fixture::new();
    let b = Fixture::new();
    let module = a.call("create_module", json!({"name":"PDFs"}));
    let add = |name: &str| {
        a.call("add_document_bytes", json!({
            "moduleId":module, "name":name, "bytes":b"%PDF-"
        }))["id"].clone()
    };
    let existing = add("Existing.pdf");
    a.call("sync_enable", json!({"account":"{}"}));
    b.call("sync_enable", json!({"account":"{}"}));
    let generation = b.call("sync_status", json!({}))["generation"].clone();
    transfer_vault(&a, &b, 1);
    let outbox = || b.call("sync_outbox", json!({"limitBytes":1048576,"generation":generation}));
    let before_import = outbox();

    let new = add("New.pdf");
    transfer_vault(&a, &b, 2);
    let after_import = outbox();
    a.call("move_document", json!({"id":new,"targetId":existing,"after":false}));
    transfer_vault(&a, &b, 3);
    transfer_vault(&b, &a, 4);
    transfer_vault(&a, &b, 5);

    assert_eq!(after_import.as_array().unwrap().len(), before_import.as_array().unwrap().len(),
        "receiving a PDF must not queue an order update");
    for device in [&a, &b] {
        let documents = device.call("list_documents", json!({}));
        assert_eq!([&documents[0]["id"], &documents[1]["id"]], [&new, &existing]);
    }
}

#[test]
fn signed_out_deletions_stay_deleted_on_an_empty_server() {
    let device = Fixture::new();
    device.call("sync_enable", json!({"account":"{}"}));
    let note = device.call("create_module", json!({"name":"Never uploaded"}));
    let owner = device.call("create_module", json!({"name":"Keep this note"}));
    let pdf = device.call(
        "add_document_bytes",
        json!({
            "moduleId":owner,"name":"Never uploaded.pdf","bytes":b"%PDF-"
        }),
    )["id"]
        .clone();
    device.call("sync_disable", json!({}));
    device.call("delete_module", json!({"moduleId":note}));
    device.call("delete_document", json!({"id":pdf}));
    device.call("sync_enable", json!({"account":"{}"}));

    apply_empty_pull(&device);
    let state = |device: &Fixture| {
        let notes = device.call("modules", json!({}));
        let pdfs = device.call("list_documents", json!({}));
        json!({"notes":notes,"pdfs":pdfs})
    };
    let expected = json!({"notes":[
        {"id":owner,"name":"Keep this note","heading_numbering":false}
    ],"pdfs":[]});
    assert_eq!(
        state(&device),
        expected,
        "after reconciling an empty server"
    );
    let peer = Fixture::new();
    peer.call("sync_enable", json!({"account":"{}"}));
    apply_sign_in_uploads(&device, &peer);
    assert_eq!(state(&peer), expected, "after receiving the sign-in seed");
}

#[test]
fn signed_out_pdf_reorder_survives_sign_in_to_an_empty_server() {
    let device = Fixture::new();
    device.call("sync_enable", json!({"account":"{}"}));
    let owner = device.call("create_module", json!({"name":"PDFs"}));
    let add = |name: &str| {
        device.call(
            "add_document_bytes",
            json!({
                "moduleId":owner,"name":name,"bytes":b"%PDF-"
            }),
        )["id"]
            .clone()
    };
    let first = add("First.pdf");
    let second = add("Second.pdf");
    device.call(
        "move_document",
        json!({"id":first,"targetId":second,"after":false}),
    );
    device.call("sync_disable", json!({}));
    device.call(
        "move_document",
        json!({"id":second,"targetId":first,"after":false}),
    );
    let order = |device: &Fixture| -> Vec<Value> {
        device
            .call("list_documents", json!({}))
            .as_array()
            .unwrap()
            .iter()
            .map(|pdf| pdf["id"].clone())
            .collect()
    };
    let expected = [second, first];
    assert_eq!(order(&device), expected, "while signed out");
    device.call("sync_enable", json!({"account":"{}"}));
    apply_empty_pull(&device);
    assert_eq!(
        order(&device),
        expected,
        "after reconciling an empty server"
    );
    let peer = Fixture::new();
    peer.call("sync_enable", json!({"account":"{}"}));
    apply_sign_in_uploads(&device, &peer);
    assert_eq!(order(&peer), expected, "after receiving the sign-in seed");
}

fn apply_sign_in_uploads(sender: &Fixture, receiver: &Fixture) {
    let generation = sender.call("sync_status", json!({}))["generation"].clone();
    let outbox = sender.call(
        "sync_outbox",
        json!({"limitBytes":1048576,"generation":generation}),
    );
    let entries: Vec<_> = outbox
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(index, entry)| json!({"seq":index+1,"doc":entry["doc"],"bytes":entry["bytes"]}))
        .collect();
    let generation = receiver.call("sync_status", json!({}))["generation"].clone();
    receiver.call(
        "sync_apply",
        json!({"cursor":entries.len(),"entries":entries,"generation":generation}),
    );
}

fn apply_empty_pull(device: &Fixture) {
    let generation = device.call("sync_status", json!({}))["generation"].clone();
    device.call(
        "sync_apply",
        json!({"entries":[],"cursor":0,"generation":generation}),
    );
}

#[test]
fn sign_in_does_not_remove_remote_notes_or_pdfs() {
    for switch_accounts in [false, true] {
        let a = Fixture::new();
        let server = Fixture::new();
        let account = if switch_accounts { "destination" } else { "original" };
        a.call("sync_enable", json!({"account":"original"}));
        server.call("sync_enable", json!({"account":account}));
        let note = a.call("create_module", json!({"name":"Remote note"}));
        let owner = a.call("create_module", json!({"name":"PDF owner"}));
        let pdf = a.call("add_document_bytes", json!({
            "moduleId":owner,"name":"Remote.pdf","bytes":b"%PDF-"
        }))["id"].clone();
        // The remote has stored the upload. A has received no acknowledgment.
        apply_sign_in_uploads(&a, &server);
        if !switch_accounts {
            a.call("sync_disable", json!({}));
        }
        a.call("delete_module", json!({"moduleId":note}));
        a.call("delete_document", json!({"id":pdf}));
        if switch_accounts {
            // Tombstones are queued against the original account only.
            a.call("sync_disable", json!({}));
        }
        a.call("sync_enable", json!({"account":account}));
        transfer_vault(&server, &a, 20);
        apply_sign_in_uploads(&a, &server);

        let fresh = Fixture::new();
        fresh.call("sync_enable", json!({"account":account}));
        transfer_vault(&server, &fresh, 30);
        assert!(fresh.call("modules", json!({})).as_array().unwrap().iter().any(|row| row["id"] == note),
            "remote note disappeared (switch accounts: {switch_accounts})");
        assert_eq!(fresh.call("list_documents", json!({}))[0]["id"], pdf,
            "remote PDF disappeared (switch accounts: {switch_accounts})");
    }
}
