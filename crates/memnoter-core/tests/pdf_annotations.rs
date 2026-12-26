use memnoter_core::{dispatch, Core};
use serde_json::{json, Value};
use yrs::{
    updates::decoder::Decode, Any, Doc, Map, Out, ReadTxn, StateVector, Transact, Update,
    XmlElementPrelim, XmlFragment, XmlTextPrelim,
};

struct Device {
    core: Core,
    dir: std::path::PathBuf,
}
impl Device {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("pdf-annotations-{}", uuid::Uuid::new_v4()));
        Self {
            core: Core::open(&dir).unwrap(),
            dir,
        }
    }
    fn call(&self, command: &str, args: Value) -> Value {
        serde_json::from_str(&dispatch(&self.core, command, &args.to_string()).unwrap()).unwrap()
    }
    fn error(&self, command: &str, args: Value) -> String {
        dispatch(&self.core, command, &args.to_string())
            .unwrap_err()
            .to_string()
    }
    fn generation(&self) -> Value {
        self.call("sync_status", json!({}))["generation"].clone()
    }
    fn enable(&self) {
        self.call("sync_enable", json!({"account":"test-account"}));
    }
    fn enable_fenced(&self, fence: &str) {
        self.call(
            "sync_enable_fenced",
            json!({"account":"test-account","fence":fence}),
        );
    }
    fn mark_ready(&self, fence: &str, head: i64) {
        self.call(
            "sync_ownership_ready",
            json!({"fence":fence,"head":head,"generation":self.generation()}),
        );
    }
    fn outbox(&self) -> Value {
        self.call(
            "sync_outbox",
            json!({"limitBytes":10000000,"generation":self.generation()}),
        )
    }
    fn ack_outbox(&self) {
        if let Some(last) = self.outbox().as_array().unwrap().last() {
            self.call(
                "sync_ack",
                json!({"maxId":last["id"],"generation":self.generation()}),
            );
        }
    }
    fn deletes(&self) -> Value {
        self.call(
            "sync_pending_deletes",
            json!({"generation":self.generation()}),
        )
    }
    fn pdf(&self) -> (Value, Value) {
        let module = self.call("create_module", json!({"name":"PDF owner"}));
        let pdf = self.call("add_document_bytes", json!({"moduleId":module,"name":"original.pdf","bytes":b"%PDF-1.7\noriginal bytes".to_vec()}));
        (module, pdf["id"].clone())
    }
    fn load(&self, id: &Value) -> Value {
        self.call("load_annotations", json!({"documentId":id}))
    }
    fn save(&self, id: &Value, bytes: Vec<u8>) -> Value {
        self.call(
            "save_annotation_update",
            json!({"documentId":id,"bytes":bytes,"generation":self.load(id)["generation"]}),
        )
    }
    fn snapshot(&self) -> Vec<u8> {
        serde_json::from_value(self.call(
            "sync_snapshot",
            json!({"doc":"vault","generation":self.generation()}),
        ))
        .unwrap()
    }
    fn apply(&self, bytes: Vec<u8>, cursor: i64) -> Value {
        self.call("sync_apply", json!({"entries":[{"seq":cursor,"doc":"vault","bytes":bytes}],"cursor":cursor,"generation":self.generation()}))
    }
    fn count(&self, table: &str) -> i64 {
        self.core
            .db
            .lock()
            .unwrap()
            .query_row(&format!("select count(*) from {table}"), [], |r| r.get(0))
            .unwrap()
    }
}
impl Drop for Device {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}
fn encode(doc: &Doc) -> Vec<u8> {
    doc.transact()
        .encode_state_as_update_v1(&StateVector::default())
}
fn decode(bytes: &[u8]) -> Doc {
    let doc = Doc::new();
    doc.transact_mut()
        .apply_update(Update::decode_v1(bytes).unwrap())
        .unwrap();
    doc
}
fn receipt_doc(receipt: Value) -> Doc {
    decode(&serde_json::from_value::<Vec<u8>>(receipt["state"].clone()).unwrap())
}
fn edit(doc: &Doc, key: &str, value: &str) -> Vec<u8> {
    doc.get_or_insert_map("annotations")
        .insert(&mut doc.transact_mut(), key, value);
    encode(doc)
}
fn contains(doc: &Doc, key: &str) -> bool {
    doc.get_or_insert_map("annotations")
        .get(&doc.transact(), key)
        .is_some()
}

#[test]
fn offline_pdf_batch_move_keeps_order_bytes_and_annotations_after_source_deletion() {
    let device = Device::new();
    let (source, first) = device.pdf();
    let bytes = b"%PDF-1.7\nsecond PDF";
    let second = device.call(
        "add_document_bytes",
        json!({
            "moduleId":source,"name":"second.pdf","bytes":bytes
        }),
    )["id"]
        .clone();
    let (destination, anchor) = device.pdf();
    let annotations = device.save(&first, edit(&Doc::new(), "mark", "highlight"));
    let move_args = json!({
        "ids":[second,first],"target":{"moduleId":destination,"anchor":anchor,"after":false}
    });
    assert!(device
        .error("place_documents", move_args.clone())
        .contains("unavailable"));
    std::fs::write(
        device.dir.join(".question-bank-development"),
        format!("{}\n", device.dir.canonicalize().unwrap().display()),
    )
    .unwrap();
    assert!(device
        .error("sync_enable", json!({"account":"remote"}))
        .contains("cannot sync"));
    let mut invalid = move_args.clone();
    invalid["ids"]
        .as_array_mut()
        .unwrap()
        .push(json!("missing PDF"));
    assert!(device
        .error("place_documents", invalid)
        .contains("no longer exists"));
    assert_eq!(
        device
            .call("list_documents", json!({"moduleId":source}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    device.call("place_documents", move_args);
    device.call("delete_module", json!({"moduleId":source}));
    let ordered = device.call("list_documents", json!({"moduleId":destination}));
    assert_eq!(
        ordered
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["id"].clone())
            .collect::<Vec<_>>(),
        [second.clone(), first.clone(), anchor]
    );
    assert_eq!(device.load(&first), annotations);
    let path = device.call("document_path", json!({"id":second}));
    assert_eq!(std::fs::read(path.as_str().unwrap()).unwrap(), bytes);
    device.call("delete_document", json!({"id":first}));
    assert!(device
        .error("load_annotations", json!({"documentId":first}))
        .contains("deleted"));
}

#[test]
#[cfg(debug_assertions)]
fn offline_preview_can_move_pdfs_and_never_releases_copied_sync_state() {
    let mut device = Device::new();
    device.enable();
    let (source, pdf) = device.pdf();
    let (destination, _) = device.pdf();
    let generation = device.generation();
    let queued = device.outbox();
    assert!(!queued.as_array().unwrap().is_empty());
    let legacy = json!({"server":"https://example.com","userId":"owner","token":"legacy-token","key":"legacy-key"}).to_string();
    device
        .core
        .db
        .lock()
        .unwrap()
        .execute(
            "update sync_state set value=?1 where key='account'",
            [&legacy],
        )
        .unwrap();
    let place = |module: Value| json!({"ids":[pdf],"target":{"moduleId":module,"after":true}});
    assert!(device
        .error("place_documents", place(destination.clone()))
        .contains("unavailable"));
    let backup = device.call("backup_now", json!({}));

    let marker = device.dir.join(".memnoter-offline-preview");
    std::fs::write(
        &marker,
        format!("{}\n", device.dir.canonicalize().unwrap().display()),
    )
    .unwrap();
    device.core = Core::open(&device.dir).unwrap();
    let status = device.call("sync_status", json!({}));
    assert_eq!(status["account"], Value::Null);
    assert_eq!(status["offlinePreview"], true);
    for (command, args) in [
        ("sync_enable", json!({"account":"remote"})),
        (
            "sync_enable_fenced",
            json!({"account":"remote","fence":uuid::Uuid::new_v4().to_string()}),
        ),
        (
            "sync_outbox",
            json!({"limitBytes":10000000,"generation":generation}),
        ),
        (
            "sync_snapshot",
            json!({"doc":"vault","generation":generation}),
        ),
    ] {
        assert!(
            device.error(command, args).contains("permanently offline"),
            "{command}"
        );
    }
    device.call("place_documents", place(destination.clone()));
    let moved = device.call("list_documents", json!({"moduleId":destination}));
    assert!(moved.as_array().unwrap().iter().any(|row| row["id"] == pdf));
    device.call("place_documents", place(Value::Null));
    device.call("delete_module", json!({"moduleId":source}));
    let documents = device.call("list_documents", json!({}));
    assert!(documents
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == pdf && row["moduleId"] == ""));
    assert_eq!(
        device.count("sync_outbox"),
        queued.as_array().unwrap().len() as i64
    );
    let stored: String = device
        .core
        .db
        .lock()
        .unwrap()
        .query_row(
            "select value from sync_state where key='account'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stored, legacy);

    let mut other = Device::new();
    std::fs::copy(&marker, other.dir.join(".memnoter-offline-preview")).unwrap();
    other.core = Core::open(&other.dir).unwrap();
    assert_eq!(
        other.call("document_ownership_moves_enabled", json!({})),
        false
    );
    assert!(other
        .error("sync_enable", json!({"account":"remote"}))
        .contains("permanently offline"));

    std::fs::remove_file(marker).unwrap();
    device.core = Core::open(&device.dir).unwrap();
    device.call("restore_backup", json!({"id":backup["id"]}));
    device.core = Core::open(&device.dir).unwrap();
    assert!(device
        .error(
            "sync_outbox",
            json!({"limitBytes":10000000,"generation":generation})
        )
        .contains("permanently offline"));
    assert_eq!(
        device.count("sync_outbox"),
        queued.as_array().unwrap().len() as i64
    );
}

#[test]
fn lazy_reads_invalid_bytes_retry_and_restart_offline() {
    let mut a = Device::new();
    let (_, id) = a.pdf();
    let empty = a.load(&id);
    assert_eq!(empty["state"], Value::Null);
    assert_eq!(empty["revision"], 0);
    assert_eq!(a.count("pdf_annotations"), 0);
    assert_eq!(a.count("sync_outbox"), 0);
    assert!(a
        .error(
            "save_annotation_update",
            json!({"documentId":id,"bytes":[255],"generation":empty["generation"]})
        )
        .contains("Invalid PDF annotation"));
    assert_eq!(a.count("pdf_annotations"), 0);
    let doc = Doc::new();
    let update = edit(&doc, "a", "highlight");
    let saved = a.save(&id, update.clone());
    assert_eq!(a.save(&id, update), saved); // response-loss retry
    a.enable();
    let published = a.snapshot();
    let pending = a.count("sync_outbox");
    a.save(&id, encode(&doc));
    assert_eq!(a.count("sync_outbox"), pending);
    a.call("sync_disable", json!({}));
    assert_eq!(a.load(&id), saved); // account toggles retain runtime generation
    a.core = Core::open(&a.dir).unwrap();
    assert_ne!(a.load(&id)["generation"], saved["generation"]);
    assert!(a
        .error(
            "save_annotation_update",
            json!({"documentId":id,"bytes":encode(&doc),"generation":saved["generation"]})
        )
        .contains("ANNOTATION_STALE_GENERATION"));
    a.enable();
    let b = Device::new();
    b.enable();
    b.apply(a.snapshot(), 1);
    assert!(contains(&receipt_doc(b.load(&id)), "a"));
    assert!(!published.is_empty());
}

#[test]
fn concurrent_checkpoints_and_deletion_only_history_merge_in_both_orders() {
    for reverse in [false, true] {
        let a = Device::new();
        let b = Device::new();
        let (_, id) = a.pdf();
        a.enable();
        b.enable();
        b.apply(a.snapshot(), 1);
        let initial = Doc::new();
        a.save(&id, edit(&initial, "old", "remove me"));
        b.apply(a.snapshot(), 2);
        let da = receipt_doc(a.load(&id));
        let db = receipt_doc(b.load(&id));
        da.get_or_insert_map("annotations")
            .remove(&mut da.transact_mut(), "old");
        a.save(&id, encode(&da));
        b.save(&id, edit(&db, "new", "concurrent"));
        let sa = a.snapshot();
        let sb = b.snapshot();
        if reverse {
            b.apply(sa, 3);
            a.apply(sb, 3);
        } else {
            a.apply(sb, 3);
            b.apply(sa, 3);
        }
        for device in [&a, &b] {
            let doc = receipt_doc(device.load(&id));
            assert!(!contains(&doc, "old"));
            assert!(contains(&doc, "new"));
        }
        let pending = a.count("sync_outbox");
        a.apply(b.snapshot(), 4);
        assert_eq!(a.count("sync_outbox"), pending); // receive never republishes
        let next = receipt_doc(a.load(&id));
        a.save(&id, edit(&next, "third", "consolidate"));
        let vault = decode(&a.snapshot());
        assert_eq!(
            vault
                .get_or_insert_map("pdfAnnotationUpdatesV1")
                .len(&vault.transact()),
            1
        );
        a.call("sync_disable", json!({}));
        a.enable();
        b.apply(a.snapshot(), 5);
        assert!(!contains(&receipt_doc(b.load(&id)), "old"));
    }
}

#[test]
fn pdf_module_and_server_gone_defeat_late_updates() {
    for deletion in ["pdf", "module", "gone"] {
        let a = Device::new();
        let b = Device::new();
        let (module, id) = a.pdf();
        a.enable();
        b.enable();
        b.apply(a.snapshot(), 1);
        let doc = Doc::new();
        b.save(&id, edit(&doc, "late", "stale offline edit"));
        match deletion {
            "pdf" => {
                a.call("delete_document", json!({"id":id}));
            }
            "module" => {
                a.call("delete_module", json!({"moduleId":module}));
            }
            _ => {
                a.call(
                    "sync_file_gone",
                    json!({"fileId":id,"generation":a.generation()}),
                );
            }
        }
        a.apply(b.snapshot(), 2);
        assert_eq!(a.count("pdf_annotations"), 0);
        assert_eq!(a.count("pdf_annotation_tombstones"), 1);
        let result = b.apply(a.snapshot(), 3);
        assert_eq!(result["annotationsChanged"], json!([id]));
        assert_eq!(b.count("pdf_annotations"), 0);
        a.call("sync_disable", json!({}));
        a.enable();
        assert_eq!(a.count("pdf_annotation_tombstones"), 1);
        b.apply(a.snapshot(), 4);
        assert_eq!(b.count("pdf_annotations"), 0);
    }
}

#[test]
fn malformed_known_vault_payload_rolls_back_metadata_and_cursor() {
    let a = Device::new();
    let b = Device::new();
    let (_, id) = a.pdf();
    a.enable();
    b.enable();
    for value in [
        Any::Buffer(vec![255].into()),
        Any::String("bad type".into()),
    ] {
        let vault = decode(&a.snapshot());
        vault.get_or_insert_map("pdfAnnotationUpdatesV1").insert(
            &mut vault.transact_mut(),
            format!("{}/{}", id.as_str().unwrap(), uuid::Uuid::new_v4()),
            value,
        );
        assert!(b.error("sync_apply", json!({"entries":[{"seq":9,"doc":"vault","bytes":encode(&vault)}],"cursor":9,"generation":b.generation()})).contains("Invalid PDF annotation"));
        assert_eq!(b.call("sync_status", json!({}))["cursor"], 0);
        assert_eq!(b.count("documents"), 0);
        assert_eq!(b.count("pdf_annotations"), 0);
    }
}

#[test]
fn old_vault_unknown_maps_survive_seed_snapshot_and_annotation_write() {
    let a = Device::new();
    let (module, id) = a.pdf();
    a.enable();
    let vault = decode(&a.snapshot());
    vault.get_or_insert_map("futureOpaqueMap").insert(
        &mut vault.transact_mut(),
        "future",
        Any::Buffer(vec![1, 2, 3].into()),
    );
    a.apply(encode(&vault), 1);
    a.call("rename_module", json!({"moduleId":module,"name":"renamed"}));
    a.save(&id, edit(&Doc::new(), "a", "hello"));
    let result = decode(&a.snapshot());
    assert_eq!(
        result
            .get_or_insert_map("futureOpaqueMap")
            .get(&result.transact(), "future"),
        Some(Out::Any(Any::Buffer(vec![1, 2, 3].into())))
    );
}

#[test]
fn backups_restore_rows_bytes_generation_and_same_account_reseed() {
    let a = Device::new();
    let (_, id) = a.pdf();
    a.enable();
    let doc = Doc::new();
    let saved = a.save(&id, edit(&doc, "kept", "saved"));
    let outbox = a.call(
        "sync_outbox",
        json!({"limitBytes":10000000,"generation":a.generation()}),
    );
    let max_id = outbox.as_array().unwrap().last().unwrap()["id"].clone();
    a.call(
        "sync_ack",
        json!({"maxId":max_id,"generation":a.generation()}),
    );
    assert_eq!(a.count("sync_outbox"), 0);
    let backup = a.call("backup_now", json!({}));
    let backup_dir = a.dir.join("backups").join(backup["id"].as_str().unwrap());
    let backed = rusqlite::Connection::open(backup_dir.join("main.db")).unwrap();
    assert_eq!(
        backed
            .query_row("select count(*) from pdf_annotations", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        std::fs::read(backup_dir.join("files").join(id.as_str().unwrap())).unwrap(),
        b"%PDF-1.7\noriginal bytes"
    );
    a.save(&id, edit(&doc, "later", "later"));
    a.call("restore_backup", json!({"id":backup["id"]}));
    let restored_outbox = a.call(
        "sync_outbox",
        json!({"limitBytes":10000000,"generation":a.generation()}),
    );
    assert!(restored_outbox
        .as_array()
        .unwrap()
        .iter()
        .any(|entry| entry["doc"] == "vault"));
    assert_ne!(a.load(&id)["generation"], saved["generation"]);
    assert!(a
        .error(
            "save_annotation_update",
            json!({"documentId":id,"bytes":encode(&doc),"generation":saved["generation"]})
        )
        .contains("ANNOTATION_STALE_GENERATION"));
    let b = Device::new();
    b.enable();
    b.apply(a.snapshot(), 1);
    assert!(contains(&receipt_doc(b.load(&id)), "kept"));
    a.call("delete_document", json!({"id":id}));
    a.call("restore_backup", json!({"id":backup["id"]}));
    assert_eq!(a.count("pdf_annotations"), 0);
    assert_eq!(a.count("pdf_annotation_tombstones"), 1);
    b.apply(a.snapshot(), 2);
    assert_eq!(b.count("pdf_annotations"), 0);
}

#[test]
fn tombstone_only_state_survives_off_restart_enable_and_late_creation() {
    let mut a = Device::new();
    let b = Device::new();
    let (_, id) = a.pdf();
    a.enable();
    b.enable();
    b.apply(a.snapshot(), 1);
    let annotation = uuid::Uuid::new_v4().to_string();
    let removed = Doc::new();
    removed.get_or_insert_map("pdfAnnotationDeletions").insert(
        &mut removed.transact_mut(),
        annotation.as_str(),
        true,
    );
    a.save(&id, encode(&removed));
    a.call("sync_disable", json!({}));
    a.core = Core::open(&a.dir).unwrap();
    a.enable();
    let late = Doc::new();
    late.get_or_insert_map("pdfAnnotations").insert(
        &mut late.transact_mut(),
        annotation.as_str(),
        "late creation",
    );
    b.save(&id, encode(&late));
    let late_state = b.snapshot();
    b.apply(a.snapshot(), 2);
    a.apply(late_state, 2);
    for device in [&a, &b] {
        let doc = receipt_doc(device.load(&id));
        assert_eq!(
            doc.get_or_insert_map("pdfAnnotationDeletions")
                .get(&doc.transact(), &annotation),
            Some(Out::Any(Any::Bool(true)))
        );
        assert!(doc
            .get_or_insert_map("pdfAnnotations")
            .contains_key(&doc.transact(), &annotation));
    }
}

#[test]
fn checkpoints_wait_for_metadata_and_concurrent_comment_text_merges() {
    use yrs::{GetString, Text};
    let a = Device::new();
    let b = Device::new();
    let (_, id) = a.pdf();
    a.enable();
    b.enable();
    let annotation = Doc::new();
    annotation
        .get_or_insert_text("body")
        .insert(&mut annotation.transact_mut(), 0, "middle");
    let orphan_vault = Doc::new();
    orphan_vault
        .get_or_insert_map("pdfAnnotationUpdatesV1")
        .insert(
            &mut orphan_vault.transact_mut(),
            format!("{}/{}", id.as_str().unwrap(), uuid::Uuid::new_v4()),
            Any::Buffer(encode(&annotation).into()),
        );
    b.apply(encode(&orphan_vault), 1);
    assert_eq!(b.count("pdf_annotations"), 0);
    b.apply(a.snapshot(), 2);
    assert_eq!(b.count("pdf_annotations"), 1);
    a.apply(b.snapshot(), 3);
    let da = receipt_doc(a.load(&id));
    let db = receipt_doc(b.load(&id));
    da.get_or_insert_text("body")
        .insert(&mut da.transact_mut(), 0, "left ");
    db.get_or_insert_text("body")
        .insert(&mut db.transact_mut(), 6, " right");
    a.save(&id, encode(&da));
    b.save(&id, encode(&db));
    let sa = a.snapshot();
    a.apply(b.snapshot(), 4);
    b.apply(sa, 4);
    for device in [&a, &b] {
        let doc = receipt_doc(device.load(&id));
        assert_eq!(
            doc.get_or_insert_text("body").get_string(&doc.transact()),
            "left middle right"
        );
    }
}

#[test]
fn canonical_receipts_retain_out_of_order_pending_structs() {
    let a = Device::new();
    let (_, id) = a.pdf();
    let doc = Doc::new();
    let first = edit(&doc, "first", "dependency");
    let vector = doc.transact().state_vector();
    edit(&doc, "second", "arrived first");
    let incremental = doc.transact().encode_state_as_update_v1(&vector);
    let pending = a.save(&id, incremental);
    assert!(receipt_doc(pending).transact().has_missing_updates());
    let result = receipt_doc(a.save(&id, first));
    assert!(contains(&result, "first"));
    assert!(contains(&result, "second"));
}

#[test]
fn fenced_move_to_unassigned_survives_an_offline_source_cascade_and_preserves_explicit_delete() {
    let fence = uuid::Uuid::new_v4().to_string();
    let a = Device::new();
    let b = Device::new();
    a.enable_fenced(&fence);
    b.enable_fenced(&fence);
    let (source, id) = a.pdf();
    let destination = a.call("create_module", json!({"name":"Destination"}));
    let move_args = json!({"ids":[id],"target":{"moduleId":null,"after":false}});
    assert!(a
        .error("place_documents", move_args.clone())
        .contains("unavailable"));
    assert!(a
        .error(
            "sync_ownership_ready",
            json!({"fence":fence,"head":1,"generation":a.generation()})
        )
        .contains("catch up"));
    a.mark_ready(&fence, 0);
    a.save(&id, edit(&Doc::new(), "existing", "Keep the highlight"));
    b.apply(a.snapshot(), 1);
    b.mark_ready(&fence, 1);
    let bytes = b"%PDF-1.7\noriginal bytes";
    let store_pdf = |device: &Device| {
        device.call(
            "sync_store_file",
            json!({
                "fileId":id,"moduleId":source,"fileType":"application/pdf","bytes":bytes,
                "generation":device.generation()
            }),
        );
    };
    store_pdf(&b);

    // Both devices edit offline. The deleting device has its own annotation,
    // so downloading the original bytes again would be insufficient recovery.
    b.call(
        "rename_document",
        json!({"id":id,"name":"Renamed offline.pdf"}),
    );
    b.save(
        &id,
        edit(
            &receipt_doc(b.load(&id)),
            "offline",
            "Keep the unsynced mark too",
        ),
    );
    b.call("delete_module", json!({"moduleId":source}));
    assert_eq!(b.call("list_documents", json!({})), json!([]));
    assert!(b
        .error("load_annotations", json!({"documentId":id}))
        .contains("not found"));
    b.ack_outbox();
    assert_eq!(b.deletes(), json!([]));
    let b_path = b.dir.join("files").join(id.as_str().unwrap());
    assert_eq!(std::fs::read(&b_path).unwrap(), bytes);

    a.call("place_documents", move_args);
    a.apply(b.snapshot(), 2);
    b.apply(a.snapshot(), 3);
    for device in [&a, &b] {
        let docs = device.call("list_documents", json!({}));
        assert_eq!(docs[0]["id"], id);
        assert_eq!(docs[0]["moduleId"], "");
        assert_eq!(docs[0]["name"], "Renamed offline.pdf");
        assert_eq!(docs[0]["available"], true);
        let restored = receipt_doc(device.load(&id));
        assert!(contains(&restored, "existing"));
        assert!(contains(&restored, "offline"));
    }

    // A new replica can finish a download that started under the old owner.
    let c = Device::new();
    c.enable_fenced(&fence);
    c.apply(a.snapshot(), 3);
    c.mark_ready(&fence, 3);
    assert_eq!(
        c.call("sync_missing_files", json!({"generation":c.generation()}))[0]["moduleId"],
        ""
    );
    store_pdf(&c);
    assert_eq!(c.call("list_documents", json!({}))[0]["available"], true);

    // In contrast, a deliberate delete beats an offline move and edit.
    a.call("delete_document", json!({"id":id}));
    b.call(
        "place_documents",
        json!({"ids":[id],"target":{"moduleId":destination,"after":false}}),
    );
    b.save(
        &id,
        edit(
            &receipt_doc(b.load(&id)),
            "late",
            "Must not resurrect the PDF",
        ),
    );
    a.apply(b.snapshot(), 4);
    b.apply(a.snapshot(), 5);
    a.ack_outbox();
    assert_eq!(a.deletes(), json!([id]));
    for device in [&a, &b] {
        assert_eq!(device.call("list_documents", json!({})), json!([]));
        assert!(device
            .error("load_annotations", json!({"documentId":id}))
            .contains("not found"));
        assert!(!device.dir.join("files").join(id.as_str().unwrap()).exists());
    }
}

#[test]
fn fenced_move_into_a_concurrently_deleted_owner_retires_the_pdf_on_both_devices() {
    let fence = uuid::Uuid::new_v4().to_string();
    let a = Device::new();
    let b = Device::new();
    a.enable_fenced(&fence);
    b.enable_fenced(&fence);
    a.mark_ready(&fence, 0);
    let (_, id) = a.pdf();
    let destination = a.call("create_module", json!({"name":"Destination"}));
    a.save(&id, edit(&Doc::new(), "old", "Retire the local annotation"));
    b.apply(a.snapshot(), 1);
    b.mark_ready(&fence, 1);

    a.call(
        "place_documents",
        json!({"ids":[id],"target":{"moduleId":destination,"after":false}}),
    );
    b.call("delete_module", json!({"moduleId":destination}));
    a.apply(b.snapshot(), 2);
    b.apply(a.snapshot(), 3);
    for device in [&a, &b] {
        assert_eq!(device.call("list_documents", json!({})), json!([]));
        assert!(device
            .error("load_annotations", json!({"documentId":id}))
            .contains("not found"));
        device.ack_outbox();
        assert_eq!(device.deletes(), json!([]));
    }
}

#[test]
fn an_upgraded_legacy_replica_keeps_ambiguous_deletes_and_unsent_edits_through_reopen() {
    let fence = uuid::Uuid::new_v4().to_string();
    for vault_acked in [false, true] {
        let mut legacy = Device::new();
        legacy.enable();
        let (source, _) = legacy.pdf();
        let (other, explicit) = legacy.pdf();
        legacy.ack_outbox();
        legacy.call("delete_module", json!({"moduleId":source}));
        legacy.call("delete_document", json!({"id":explicit}));
        if vault_acked {
            legacy.ack_outbox();
        }
        let note = Doc::new();
        let root = note.get_or_insert_xml_fragment("default");
        {
            let mut txn = note.transact_mut();
            let paragraph = root.insert(&mut txn, 0, XmlElementPrelim::empty("paragraph"));
            paragraph.insert(&mut txn, 0, XmlTextPrelim::new("Unsent note edit"));
        }
        legacy.call(
            "add_update",
            json!({"moduleId":other,"bytes":encode(&note)}),
        );
        let preserved = legacy.outbox();
        let pending = legacy.count("sync_outbox");
        let apply = json!({"fence":fence,"generation":legacy.generation()});
        assert!(legacy
            .error("sync_prepare_ownership", apply)
            .contains("pre-upgrade Files changes or deletes"));
        assert_eq!(legacy.deletes(), json!([]));
        assert!(legacy
            .error(
                "sync_outbox",
                json!({"limitBytes":10000000,"generation":legacy.generation()})
            )
            .contains("Sync is paused"));
        assert!(legacy
            .error(
                "sync_snapshot",
                json!({"doc":"vault","generation":legacy.generation()})
            )
            .contains("Sync is paused"));
        assert!(legacy
            .error("sync_disable", json!({}))
            .contains("Sync is paused"));
        assert_eq!(legacy.count("sync_outbox"), pending);
        assert_eq!(legacy.count("sync_file_deletes"), 2);
        assert_eq!(legacy.count("contents_updates"), 1);
        assert!(preserved
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["doc"] == other));
        legacy.core = Core::open(&legacy.dir).unwrap();
        let status = legacy.call("sync_status", json!({}));
        assert_eq!(status["ownershipQuarantined"], true);
        assert_eq!(status["ownershipFence"], Value::Null);
        assert_eq!(status["pending"], pending);
        assert_eq!(legacy.count("sync_file_deletes"), 2);
    }
}

#[test]
fn fenced_backup_restore_waits_for_vault_ack_before_replaying_pdf_deletes() {
    for signed_in in [false, true] {
        let a = Device::new();
        let fence = uuid::Uuid::new_v4().to_string();
        if signed_in {
            a.enable_fenced(&fence);
            a.mark_ready(&fence, 0);
        }
        let (_, pending) = a.pdf();
        let (_, completed) = a.pdf();
        if signed_in {
            a.ack_outbox();
        }
        let backup = a.call("backup_now", json!({}));
        if !signed_in {
            a.enable_fenced(&fence);
            a.mark_ready(&fence, 0);
            a.ack_outbox();
        }
        a.call("delete_document", json!({"id":completed}));
        a.ack_outbox();
        a.call(
            "sync_delete_done",
            json!({"fileId":completed,"generation":a.generation()}),
        );
        a.call("delete_document", json!({"id":pending}));

        a.call("restore_backup", json!({"id":backup["id"]}));
        assert_eq!(a.count("sync_file_deletes"), 1, "signed_in={signed_in}");
        assert_eq!(a.deletes(), json!([]));
        let outbox = a.outbox();
        let vault = outbox
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["doc"] == "vault")
            .unwrap();
        let bytes: Vec<u8> = serde_json::from_value(vault["bytes"].clone()).unwrap();
        let doc = decode(&bytes);
        let documents = doc.get_or_insert_map("documents");
        assert_eq!(
            documents.get(&doc.transact(), pending.as_str().unwrap()),
            Some(Out::Any(Any::String(r#"{"deleted":true}"#.into())))
        );
        a.ack_outbox();
        assert_eq!(a.deletes(), json!([pending]));
        a.call(
            "sync_delete_done",
            json!({"fileId":pending,"generation":a.generation()}),
        );
        assert_eq!(a.deletes(), json!([]));
    }
}

#[test]
fn restoring_a_backup_replays_under_the_live_fence_only_when_safe() {
    let fence = uuid::Uuid::new_v4().to_string();
    for (same_account, pending_legacy_delete) in [(true, false), (true, true), (false, false)] {
        let a = Device::new();
        a.enable();
        let (_, kept) = a.pdf();
        let (_, deleted) = a.pdf();
        a.save(&kept, edit(&Doc::new(), "kept", "saved before the fence"));
        a.ack_outbox();
        if pending_legacy_delete {
            a.call("delete_document", json!({"id":deleted}));
        }
        let original_pending = a.count("sync_outbox");
        let backup = a.call("backup_now", json!({}));
        a.ack_outbox();
        if pending_legacy_delete {
            a.call(
                "sync_delete_done",
                json!({"fileId":deleted,"generation":a.generation()}),
            );
        }
        if same_account {
            a.call(
                "sync_prepare_ownership",
                json!({"fence":fence,"generation":a.generation()}),
            );
        } else {
            a.call("sync_disable", json!({}));
            a.call(
                "sync_enable_fenced",
                json!({"account":"live-account","fence":fence}),
            );
        }
        a.mark_ready(&fence, 0);
        if same_account && !pending_legacy_delete {
            a.call("delete_document", json!({"id":deleted}));
        }
        a.call("restore_backup", json!({"id":backup["id"]}));
        let status = a.call("sync_status", json!({}));
        assert_eq!(
            status["account"],
            if same_account {
                "test-account"
            } else {
                "live-account"
            }
        );
        let prepare = json!({"fence":fence,"generation":a.generation()});
        if pending_legacy_delete {
            assert!(a
                .error("sync_prepare_ownership", prepare)
                .contains("pre-upgrade Files changes or deletes"));
            assert_eq!(a.count("sync_outbox"), original_pending);
            assert_eq!(a.count("sync_file_deletes"), 1);
            assert_eq!(a.deletes(), json!([]));
        } else {
            a.call("sync_prepare_ownership", prepare);
            assert_eq!(status["ownershipFence"], fence);
            assert!(a
                .outbox()
                .as_array()
                .unwrap()
                .iter()
                .any(|entry| entry["doc"] == "vault"));
            let b = Device::new();
            b.call(
                "sync_enable_fenced",
                json!({"account":status["account"],"fence":fence}),
            );
            b.apply(a.snapshot(), 1);
            assert!(contains(&receipt_doc(b.load(&kept)), "kept"));
            if same_account {
                assert_eq!(
                    b.call("list_documents", json!({}))
                        .as_array()
                        .unwrap()
                        .len(),
                    1
                );
                a.ack_outbox();
                assert_eq!(a.deletes(), json!([deleted]));
            }
        }
    }
}

#[test]
fn rejoining_the_same_account_and_fence_replays_a_pending_explicit_pdf_delete() {
    let fence = uuid::Uuid::new_v4().to_string();
    let mut a = Device::new();
    let peer = Device::new();
    a.enable_fenced(&fence);
    peer.enable_fenced(&fence);
    let (_, id) = a.pdf();
    a.save(&id, edit(&Doc::new(), "mark", "account A annotation"));
    let foreign = Device::new();
    foreign.call("sync_enable", json!({"account":"other-account"}));
    foreign.apply(a.snapshot(), 1);
    let (legacy_owner, legacy_pdf) = a.pdf();
    peer.apply(a.snapshot(), 1);
    a.ack_outbox();
    a.call("delete_document", json!({"id":id}));
    assert!(a
        .error("sync_enable", json!({"account":"other-account"}))
        .contains("Sign out"));
    a.call("sync_disable", json!({}));
    a.call("delete_module", json!({"moduleId":legacy_owner}));
    a.core = Core::open(&a.dir).unwrap();
    for (account, candidate) in [
        ("other-account", fence.clone()),
        ("test-account", uuid::Uuid::new_v4().to_string()),
    ] {
        assert!(a
            .error(
                "sync_enable_fenced",
                json!({"account":account,"fence":candidate})
            )
            .contains("older PDF deletions"));
    }
    a.call("sync_enable", json!({"account":"other-account"}));
    foreign.apply(a.snapshot(), 2);
    assert_eq!(
        foreign.count("pdf_annotations"),
        1,
        "Legacy seed must not leak account A's deletion"
    );
    let (_, local_pdf) = a.pdf();
    a.call("delete_document", json!({"id":local_pdf}));
    foreign.apply(a.snapshot(), 3);
    assert_eq!(
        foreign.count("pdf_annotations"),
        1,
        "A later deletion must not republish detached tombstones"
    );
    a.ack_outbox();
    for pending in a.deletes().as_array().unwrap() {
        a.call(
            "sync_delete_done",
            json!({"fileId":pending,"generation":a.generation()}),
        );
    }
    let second_fence = uuid::Uuid::new_v4().to_string();
    a.call(
        "sync_prepare_ownership",
        json!({"fence":second_fence,"generation":a.generation()}),
    );
    a.mark_ready(&second_fence, 0);
    a.call("sync_disable", json!({}));
    let third = Device::new();
    third.call("sync_enable", json!({"account":"third-account"}));
    third.apply(foreign.snapshot(), 1);
    a.call("sync_enable", json!({"account":"third-account"}));
    third.apply(a.snapshot(), 2);
    assert_eq!(
        third.count("pdf_annotations"),
        1,
        "Changing another fenced profile must retain earlier deletion provenance"
    );
    a.call("sync_disable", json!({}));
    a.enable_fenced(&fence);
    assert_eq!(a.deletes(), json!([]));
    peer.apply(a.snapshot(), 2);
    let documents = peer.call("list_documents", json!({}));
    assert_eq!(documents.as_array().unwrap().len(), 1);
    assert_eq!(documents[0]["id"], legacy_pdf);
    a.ack_outbox();
    assert_eq!(a.deletes(), json!([id]));
}

#[test]
fn a_worksheet_retention_fallback_yields_to_a_concurrent_explicit_pdf_move() {
    let fence = uuid::Uuid::new_v4().to_string();
    let a = Device::new();
    a.enable_fenced(&fence);
    let (source, id) = a.pdf();
    let worksheet = a.call("create_module", json!({"name":"Surviving worksheet"}));
    let opaque = Doc::new();
    opaque
        .get_or_insert_map("futureRoot")
        .insert(&mut opaque.transact_mut(), "version", 2);
    a.call("sync_apply", json!({"entries":[{"seq":1,"doc":worksheet,"bytes":encode(&opaque)}],"cursor":1,"generation":a.generation()}));

    // A low client ID makes this concurrent register write lose if the local
    // cascade incorrectly writes its fallback into the explicit owner map.
    let movement = Doc::with_client_id(0);
    movement
        .transact_mut()
        .apply_update(Update::decode_v1(&a.snapshot()).unwrap())
        .unwrap();
    movement.get_or_insert_map("documentOwnersV1").insert(
        &mut movement.transact_mut(),
        id.as_str().unwrap(),
        "",
    );
    a.call("delete_module", json!({"moduleId":source}));
    assert_eq!(
        a.call("list_documents", json!({}))[0]["moduleId"],
        worksheet
    );
    let b = Device::new();
    b.enable_fenced(&fence);
    b.apply(a.snapshot(), 2);
    assert_eq!(
        b.call("list_documents", json!({}))[0]["moduleId"],
        worksheet
    );
    for device in [&a, &b] {
        device.apply(encode(&movement), 3);
        assert_eq!(device.call("list_documents", json!({}))[0]["moduleId"], "");
    }
}

#[test]
fn place_folder_gates_document_reownership_and_moves_subtrees_atomically() {
    let a = Device::new();
    let mod_a = a.call("create_module", json!({"name":"Algebra"}));
    let mod_b = a.call("create_module", json!({"name":"Geometry"}));
    let doc = a.call(
        "add_document_bytes",
        json!({"moduleId":mod_a,"name":"Notes.pdf","bytes":b"%PDF-1.7\nbytes".to_vec()}),
    );
    let doc_id = doc["id"].as_str().unwrap().to_string();

    // Empty folder + subfolder can move across modules and to Unassigned even on a normal vault.
    a.call(
        "save_file_folder_item",
        json!({"item":{"kind":"folder","id":"empty-root","name":"Empty","parent_id":null,"module_id":mod_a,"sort_order":0,"deleted":false}}),
    );
    a.call(
        "save_file_folder_item",
        json!({"item":{"kind":"folder","id":"empty-child","name":"Sub","parent_id":"empty-root","module_id":mod_a,"sort_order":0,"deleted":false}}),
    );
    a.call(
        "place_folder",
        json!({"id":"empty-root","target":{"moduleId":null,"parentId":null,"anchor":null,"after":false}}),
    );
    let items = a.call("file_folder_items", json!({}));
    for fid in ["empty-root", "empty-child"] {
        let row = items
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == fid)
            .unwrap();
        assert!(row.get("module_id").is_none());
    }

    // Folder containing a PDF is rejected on a normal vault.
    a.call(
        "save_file_folder_item",
        json!({"item":{"kind":"folder","id":"with-pdf","name":"WithPDF","parent_id":null,"module_id":mod_a,"sort_order":0,"deleted":false}}),
    );
    a.call(
        "save_file_folder_item",
        json!({"item":{"kind":"placement","id":doc_id,"folder_id":"with-pdf","sort_order":0}}),
    );
    let err = a.error(
        "place_folder",
        json!({"id":"with-pdf","target":{"moduleId":mod_b,"parentId":null,"anchor":null,"after":false}}),
    );
    assert!(err.contains("unavailable"));

    let fence = uuid::Uuid::new_v4().to_string();
    a.call(
        "save_file_folder_item",
        json!({"item":{"kind":"folder","id":"nested","name":"Child","parent_id":"with-pdf","module_id":mod_a,"sort_order":0,"deleted":false}}),
    );
    a.call(
        "save_file_folder_item",
        json!({"item":{"kind":"placement","id":doc_id,"folder_id":"nested","sort_order":0}}),
    );
    a.enable();
    let receiving = Device::new();
    receiving.enable_fenced(&fence);
    receiving.apply(a.snapshot(), 1);
    a.ack_outbox();
    a.call(
        "sync_prepare_ownership",
        json!({"fence":fence,"generation":a.generation()}),
    );
    a.mark_ready(&fence, 0);
    a.call(
        "place_folder",
        json!({"id":"with-pdf","target":{"moduleId":mod_b,"parentId":null,"anchor":null,"after":false}}),
    );
    let outgoing = a.outbox();
    let batch = outgoing.as_array().unwrap();
    assert_eq!(batch.len(), 1);
    receiving.apply(
        serde_json::from_value(batch[0]["bytes"].clone()).unwrap(),
        2,
    );
    let remote = receiving.call("list_documents", json!({"moduleId":mod_b}));
    assert_eq!(remote[0]["id"], doc_id);
    let remote_folders = receiving.call("file_folder_items", json!({}));
    for fid in ["nested", "with-pdf"] {
        let row = remote_folders
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == fid)
            .unwrap();
        assert_eq!(row["module_id"], mod_b);
    }
    let docs_b = a.call("list_documents", json!({"moduleId":mod_b}));
    assert_eq!(docs_b.as_array().unwrap().len(), 1);
    assert_eq!(docs_b[0]["id"], doc_id);
    // And moving to Unassigned (moduleId: null) works too, preserving bytes & id.
    a.call(
        "place_folder",
        json!({"id":"with-pdf","target":{"moduleId":null,"parentId":null,"anchor":null,"after":false}}),
    );
    let all_docs = a.call("list_documents", json!({"moduleId":null}));
    let moved = all_docs
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["id"] == doc_id)
        .unwrap();
    assert_eq!(moved["moduleId"], "");
    assert_eq!(
        std::fs::read(a.dir.join("files").join(&doc_id)).unwrap(),
        b"%PDF-1.7\nbytes"
    );
}
