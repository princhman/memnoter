use crate::card_state::{Edit, TagEdit};
use crate::cards::{CardContent, CardHistory};
use crate::*;
use rusqlite::Transaction;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::io::Write;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportImage {
    pub id: String,
    pub bytes: Vec<u8>,
    pub mime_type: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CardImport {
    cards: Vec<CardContent>,
    #[serde(default)]
    histories: Vec<CardHistory>,
    #[serde(default)]
    metadata: Vec<ImportMetadata>,
    #[serde(default)]
    source_keys: Vec<String>,
    #[serde(default)]
    skip_existing: bool,
    #[serde(default)]
    apply_anki_defaults: bool,
    #[serde(default)]
    study_options: BTreeMap<String, Value>,
    folder: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportMetadata {
    card_id: String,
    suspended: bool,
    flag: u8,
    tags: Vec<String>,
    anki_source: Option<crate::card_state::AnkiSource>,
}

fn local_receipts(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch("create table if not exists imported_card_sources (
          source_key TEXT NOT NULL, module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
          PRIMARY KEY (source_key, module_id)
        );
        create index if not exists imported_card_sources_module on imported_card_sources(module_id);
        create table if not exists imported_review_rows (
          id INTEGER PRIMARY KEY REFERENCES review_log(id) ON DELETE CASCADE
        );").map_err(db_err)
}

fn existing_sources(conn: &Connection, keys: &[String]) -> CommandResult<Vec<String>> {
    let keys = serde_json::to_string(keys).map_err(db_err)?;
    let receipt = if table_exists(conn, "imported_card_sources")? {
        "or exists(select 1 from imported_card_sources where source_key = j.value)"
    } else {
        ""
    };
    let mut statement = conn
        .prepare(&format!(
            "select j.value from json_each(?1) j where exists(
                select 1 from card_metadata m join cards c on c.id=m.card_id
                where c.deleted_at is null and m.anki_source is not null
                  and json_array('anki', json_extract(m.anki_source, '$.guid'),
                                  json_extract(m.anki_source, '$.ord')) = j.value
             ) {receipt}"
        ))
        .map_err(db_err)?;
    let rows = statement
        .query_map([keys], |row| row.get(0))
        .map_err(db_err)?;
    rows.collect::<Result<_, _>>().map_err(db_err)
}

pub(crate) const ANKI_INDEX_PENDING: &str = "Waiting for synced notes to be indexed.";

fn require_anki_indexes(conn: &Connection, keys: &[String]) -> CommandResult<()> {
    if keys.iter().any(|key| key.starts_with(r#"["anki","#))
        && conn
            .query_row(
                "select exists(select 1 from contents n
             where not exists (select 1 from card_indexed_modules i where i.module_id=n.module_id)
               and (length(n.state) > 2 or exists (
                 select 1 from contents_updates u where u.module_id=n.module_id)))",
                [],
                |row| row.get::<_, bool>(0),
            )
            .map_err(db_err)?
    {
        return Err(ANKI_INDEX_PENDING.into());
    }
    Ok(())
}

pub(crate) fn import_sources(db: &Db, keys: Vec<String>) -> CommandResult<Vec<String>> {
    let conn = db.lock()?;
    require_anki_indexes(&conn, &keys)?;
    existing_sources(&conn, &keys)
}

fn table_exists(conn: &Connection, table: &str) -> CommandResult<bool> {
    conn.query_row(
        "select exists(select 1 from sqlite_master where type='table' and name=?1)",
        [table],
        |row| row.get(0),
    )
    .map_err(db_err)
}

pub(crate) fn has_reviewed_cards(db: &Db) -> CommandResult<bool> {
    let conn = db.lock()?;
    let predicate = if table_exists(&conn, "imported_review_rows")? {
        "where not exists (select 1 from imported_review_rows i where i.id = l.id)"
    } else {
        ""
    };
    conn.query_row(
        &format!("select exists(select 1 from review_log l {predicate})"),
        [],
        |row| row.get(0),
    )
    .map_err(db_err)
}

pub(crate) fn import_card_module(
    core: &Core,
    name: String,
    bytes: Vec<u8>,
    cards: CardImport,
) -> CommandResult<String> {
    import_module_with(
        core.data_dir(),
        &core.db,
        name,
        bytes,
        Vec::new(),
        Some(cards),
        None,
    )
}

fn apply_card_import(tx: &Transaction, module: &str, import: CardImport) -> CommandResult<()> {
    if import.apply_anki_defaults {
        study::apply_anki_defaults_in(tx)?;
    }
    if !cards::sync_module_cards_in(tx, module, &import.cards, None, study::now())?.is_empty() {
        return Err(
            "A card identity is already used in another note. Preview the import again.".into(),
        );
    }
    let source_ids = import
        .histories
        .iter()
        .map(|h| h.card_id.as_str())
        .chain(import.metadata.iter().map(|m| m.card_id.as_str()))
        .collect::<HashSet<_>>();
    let live = tx
        .query_row(
            "select count(*) from cards where module_id = ?1 and deleted_at is null",
            [module],
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_err)?;
    let belongs = tx
        .query_row(
            "select count(*) from json_each(?2) j join cards c on c.id=j.value
         where c.module_id=?1 and c.deleted_at is null",
            params![module, serde_json::to_string(&source_ids).map_err(db_err)?],
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_err)?;
    if live as usize != import.cards.len() || belongs as usize != source_ids.len() {
        return Err("Some cards could not be indexed. This module was not imported.".into());
    }
    cards::import_module_history(tx, module, &import.histories)?;
    let guids = import
        .metadata
        .iter()
        .filter_map(|metadata| {
            metadata
                .anki_source
                .as_ref()
                .map(|source| source.guid.as_str())
        })
        .collect::<HashSet<_>>();
    let mut known_guids = HashSet::new();
    if !guids.is_empty() {
        let mut statement = tx
            .prepare(
                "select distinct json_extract(m.anki_source, '$.guid')
             from card_metadata m join cards c on c.id=m.card_id
             where c.deleted_at is null and c.module_id <> ?1 and m.anki_source is not null
               and json_extract(m.anki_source, '$.guid') in (select value from json_each(?2))",
            )
            .map_err(db_err)?;
        let rows = statement
            .query_map(
                params![module, serde_json::to_string(&guids).map_err(db_err)?],
                |row| row.get::<_, String>(0),
            )
            .map_err(db_err)?;
        known_guids = rows.collect::<Result<_, _>>().map_err(db_err)?;
    }
    let edits: Vec<_> = import
        .metadata
        .into_iter()
        .map(|metadata| {
            let mut edits = Vec::new();
            if metadata.suspended {
                edits.push(Edit::Suspended(true));
            }
            if metadata.flag != 0 {
                edits.push(Edit::Flag(Some(metadata.flag)));
            }
            if !metadata.tags.is_empty() {
                edits.push(Edit::Tags(TagEdit::add_many(metadata.tags)));
            }
            if let Some(mut source) = metadata.anki_source {
                source.duplicate |= known_guids.contains(&source.guid);
                edits.push(Edit::AnkiSource(source));
            }
            (metadata.card_id, edits)
        })
        .filter(|(_, edits)| !edits.is_empty())
        .collect();
    card_state::edit_each_in(
        tx,
        edits
            .iter()
            .map(|(id, edits)| (id.as_str(), edits.as_slice())),
    )?;
    if !import.study_options.is_empty() {
        study::save(tx, module, import.study_options)?;
    }
    if let Some(folder) = import.folder {
        place_in_folder(tx, module, &folder)?;
    }
    let mut insert = tx
        .prepare_cached("insert or ignore into imported_card_sources values (?1, ?2)")
        .map_err(db_err)?;
    for key in import.source_keys {
        insert.execute(params![key, module]).map_err(db_err)?;
    }
    Ok(())
}

fn place_in_folder(tx: &Transaction, module: &str, name: &str) -> CommandResult<()> {
    use crate::sidebar::{self, SidebarItem};
    let known = sidebar::read(tx)?;
    let order = known
        .iter()
        .map(|item| item.sort_order)
        .max()
        .unwrap_or(-1)
        .saturating_add(1);
    let mut items = Vec::new();
    let folder_id = match known
        .iter()
        .find(|item| !item.deleted && item.name.as_deref() == Some(name))
    {
        Some(item) => item.id.clone(),
        None => {
            let id = Uuid::new_v4().to_string();
            items.push(SidebarItem {
                id: id.clone(),
                name: Some(name.into()),
                folder_id: None,
                sort_order: order,
                collapsed: false,
                deleted: false,
            });
            id
        }
    };
    items.push(SidebarItem {
        id: module.into(),
        name: None,
        folder_id: Some(folder_id),
        sort_order: order.saturating_add(1),
        collapsed: false,
        deleted: false,
    });
    sidebar::save_in(tx, &items)
}

// Hold the database lock across filesystem work as well as the transaction:
// backups and other writers must never observe half of an import.
pub fn import_module(
    data_dir: &Path,
    db: &Db,
    name: String,
    bytes: Vec<u8>,
    images: Vec<ImportImage>,
) -> CommandResult<String> {
    import_module_with(data_dir, db, name, bytes, images, None, None)
}

fn import_module_with(
    data_dir: &Path,
    db: &Db,
    name: String,
    bytes: Vec<u8>,
    images: Vec<ImportImage>,
    cards: Option<CardImport>,
    staged: Option<&mut AnkiMediaStaging>,
) -> CommandResult<String> {
    let mut conn = db.lock()?;
    let id = Uuid::new_v4().to_string();
    let mut written = Vec::new();
    let result = (|| {
        for image in &images {
            let path = crate::files::assets::write(data_dir, &image.id, &image.bytes)?;
            written.push(path);
        }
        let tx = conn.transaction().map_err(db_err)?;
        if let Some(cards) = &cards {
            local_receipts(&tx)?;
            if cards.skip_existing {
                // The sync writer can invalidate card indexes any time before this transaction.
                require_anki_indexes(&tx, &cards.source_keys)?;
                if !existing_sources(&tx, &cards.source_keys)?.is_empty() {
                    return Err(
                        "Some cards were already imported. Refresh the preview before retrying."
                            .into(),
                    );
                }
            }
        }
        content::module_rows::insert(&tx, &id, &name, &bytes)?;
        sync::record_module(&tx, &id, sync::VaultChange::Name(&name))?;
        let inline = images.iter().map(|image| (&image.id, &image.mime_type));
        let staged_files = staged.iter().flat_map(|stage| {
            stage
                .images
                .iter()
                .map(|image| (&image.header.id, &image.header.mime_type))
        });
        for (file_id, mime_type) in inline.chain(staged_files) {
            let path = crate::files::assets::path(data_dir, file_id)?;
            tx.execute(
                "insert into files (id, module_id, path, file_type) values (?1, ?2, ?3, ?4)",
                params![
                    file_id,
                    id,
                    path.to_str().ok_or("Invalid image path")?,
                    mime_type
                ],
            )
            .map_err(db_err)?;
            sync::record_file(&tx, file_id, &id, mime_type)?;
        }
        asset_refs::retain_module(&tx, &id)?;
        sync::record_update(&tx, &id, &bytes)?;
        if let Some(cards) = cards {
            apply_card_import(&tx, &id, cards)?;
        }
        if let Some(staged) = staged {
            staged.publish(data_dir, &mut written)?;
        }
        tx.commit().map_err(db_err)?;
        Ok(id)
    })();
    if let Err(error) = &result {
        let mut cleanup_error = None;
        for path in written {
            if let Err(error) = std::fs::remove_file(path) {
                cleanup_error = Some(error);
            }
        }
        if let Some(cleanup_error) = cleanup_error {
            return Err(format!(
                "Import failed: {error}. Image cleanup failed: {cleanup_error}"
            ));
        }
    }
    result
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BinaryModule {
    name: String,
    cards: Option<CardImport>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BinaryImage {
    id: String,
    mime_type: String,
    length: usize,
}

struct StagedImage {
    header: BinaryImage,
    path: tempfile::TempPath,
}

pub(crate) const ANKI_STAGING_PREFIX: &str = ".anki-import-";
const MAX_MEDIA_BATCH: usize = 128 * 1024 * 1024;

pub struct AnkiMediaStaging {
    images: Vec<StagedImage>,
    ids: HashSet<String>,
    dir: tempfile::TempDir,
}

fn take<'a>(bytes: &mut &'a [u8], len: usize) -> CommandResult<&'a [u8]> {
    let (value, rest) = bytes
        .split_at_checked(len)
        .ok_or("Incomplete Anki import payload")?;
    *bytes = rest;
    Ok(value)
}

fn binary_header<T: serde::de::DeserializeOwned>(bytes: &mut &[u8]) -> CommandResult<T> {
    let header_length = u32::from_le_bytes(take(bytes, 4)?.try_into().unwrap()) as usize;
    serde_json::from_slice(take(bytes, header_length)?).map_err(db_err)
}

impl AnkiMediaStaging {
    pub fn new(data_dir: &Path) -> CommandResult<Self> {
        let dir = tempfile::Builder::new()
            .prefix(ANKI_STAGING_PREFIX)
            .tempdir_in(data_dir.join("files"))
            .map_err(db_err)?;
        Ok(Self {
            images: Vec::new(),
            ids: HashSet::new(),
            dir,
        })
    }

    pub fn append(&mut self, mut bytes: &[u8]) -> CommandResult<()> {
        let images = binary_header::<Vec<BinaryImage>>(&mut bytes)?;
        if bytes.len() > MAX_MEDIA_BATCH || images.len() > 256 {
            return Err("Anki media staging batch exceeds the size limit".into());
        }
        let mut ids = HashSet::new();
        let mut staged = Vec::with_capacity(images.len());
        for header in images {
            Uuid::parse_str(&header.id).map_err(|_| "Invalid file ID")?;
            if self.ids.contains(&header.id) || !ids.insert(header.id.clone()) {
                return Err("Duplicate Anki attachment ID".into());
            }
            let mut file = tempfile::NamedTempFile::new_in(self.dir.path()).map_err(db_err)?;
            file.write_all(take(&mut bytes, header.length)?)
                .map_err(db_err)?;
            file.as_file().sync_all().map_err(db_err)?;
            staged.push(StagedImage {
                header,
                path: file.into_temp_path(),
            });
        }
        if !bytes.is_empty() {
            return Err("Unexpected bytes in Anki import payload".into());
        }
        self.ids.extend(ids);
        self.images.extend(staged);
        Ok(())
    }

    pub fn commit(mut self, core: &Core, bytes: &[u8]) -> CommandResult<String> {
        self.commit_retryable(core, bytes)
    }

    pub(crate) fn commit_retryable(
        &mut self,
        core: &Core,
        mut bytes: &[u8],
    ) -> CommandResult<String> {
        let module = binary_header::<BinaryModule>(&mut bytes)?;
        import_module_with(
            core.data_dir(),
            &core.db,
            module.name,
            bytes.to_vec(),
            Vec::new(),
            module.cards,
            Some(self),
        )
    }

    fn publish(&mut self, data_dir: &Path, written: &mut Vec<PathBuf>) -> CommandResult<()> {
        for image in std::mem::take(&mut self.images) {
            let path = crate::files::assets::path(data_dir, &image.header.id)?;
            image.path.persist_noclobber(&path).map_err(db_err)?;
            written.push(path);
        }
        #[cfg(unix)]
        std::fs::File::open(data_dir.join("files"))
            .and_then(|dir| dir.sync_all())
            .map_err(db_err)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn fixture() -> (Temp, Core) {
        let dir = Temp(std::env::temp_dir().join(format!("memnoter-import-{}", Uuid::new_v4())));
        let core = Core::open(&dir.0).unwrap();
        sync::sync_enable(&core.db, "test".into()).unwrap();
        core.db
            .lock()
            .unwrap()
            .execute("delete from sync_outbox", [])
            .unwrap();
        (dir, core)
    }
    fn image() -> ImportImage {
        ImportImage {
            id: Uuid::new_v4().to_string(),
            bytes: vec![1, 2],
            mime_type: "image/png".into(),
        }
    }
    #[test]
    fn a_card_import_commits_history_state_settings_and_local_receipts_together() {
        let (_dir, core) = fixture();
        let name = "Card import";
        let key = r#"["anki","guid",0]"#;
        let import = |retention| {
            serde_json::from_value(serde_json::json!({
            "cards": [{"id": "fresh", "kind": "basic", "front": [], "back": []}],
            "histories": [{
                "card_id": "fresh", "fsrs_model": "fsrs-7",
                "card": { "dueAt": 900, "stability": 5, "stabilityFast": 4, "difficulty": 3,
                    "scheduledDays": 5, "learningStep": 0, "state": 2, "scheduleStatus": "review",
                    "lastReviewAt": 100, "reps": 1, "lapses": 0 },
                "logs": [{ "dueAt": 90, "stability": 0, "stabilityFast": 0, "difficulty": 0,
                    "scheduledDays": 0, "learningStep": 0, "state": 0, "scheduleStatus": "new",
                    "lastReviewAt": null, "rating": 3, "reviewTime": 100, "durationMs": 450, "fsrsModel": "fsrs-7" }]
            }],
            "metadata": [{ "cardId": "fresh", "suspended": true, "flag": 6, "tags": ["math::graphs","leech"] }],
            "sourceKeys": [key], "skipExisting": true, "folder": "Anki",
            "applyAnkiDefaults": true,
            "studyOptions": { "newPerDay": 8, "reviewsPerDay": 90, "desiredRetention": retention }
        })).unwrap()
        };
        assert!(import_card_module(&core, name.into(), vec![0, 0], import(0.25)).is_err());
        assert!(modules(&core.db).unwrap().is_empty());
        assert_eq!(
            serde_json::to_value(study::get(&core.db).unwrap()).unwrap()["global"]["newPerDay"],
            Value::Null
        );
        assert!(import_sources(&core.db, vec![key.into()])
            .unwrap()
            .is_empty());
        assert!(cards::history(&core.db, "fresh".into()).is_err());
        let id = import_card_module(&core, name.into(), vec![0, 0], import(0.92)).unwrap();
        assert_eq!(import_sources(&core.db, vec![key.into()]).unwrap(), [key]);
        assert!(!has_reviewed_cards(&core.db).unwrap());
        let history =
            serde_json::to_value(cards::history(&core.db, "fresh".into()).unwrap()).unwrap();
        assert_eq!(history["schedule"]["dueAt"], 900);
        assert_eq!(history["schedule"]["metadata"]["suspended"], true);
        assert_eq!(history["schedule"]["metadata"]["flag"], 6);
        assert_eq!(history["schedule"]["metadata"]["buriedUntil"], Value::Null);
        assert_eq!(
            history["schedule"]["metadata"]["tags"],
            serde_json::json!(["leech", "math::graphs"])
        );
        assert_eq!(history["logs"][0]["durationMs"], 450);
        let settings = serde_json::to_value(study::get(&core.db).unwrap()).unwrap();
        assert_eq!(settings["global"]["newPerDay"], 20);
        assert_eq!(settings["overrides"][&id]["newPerDay"], 8);
        assert_eq!(settings["overrides"][&id]["desiredRetention"], 0.92);
        assert!(import_card_module(&core, name.into(), vec![0, 0], import(0.92)).is_err());
        assert_eq!(modules(&core.db).unwrap().len(), 1);
        let conn = core.db.lock().unwrap();
        let outbox = sync::outbox(&conn, i64::MAX).unwrap();
        assert_eq!(
            outbox
                .iter()
                .filter(|entry| entry.doc == sync::review_doc_id(&id))
                .count(),
            1
        );
        assert!(outbox
            .iter()
            .any(|entry| entry.doc.starts_with(card_state::PREFIX)));
        assert!(outbox.iter().all(|entry| !entry
            .bytes
            .windows(key.len())
            .any(|bytes| bytes == key.as_bytes())));
    }

    #[test]
    fn skip_existing_matches_live_cards_synced_from_another_device() {
        let (_source_dir, source) = fixture();
        let (dest_dir, dest) = fixture();
        let key = r#"["anki","remote-guid",0]"#;
        let import = |card_id| {
            serde_json::from_value(serde_json::json!({
                "cards": [{"id": card_id, "kind": "basic", "front": [], "back": []}],
                "metadata": [{"cardId": card_id, "suspended": false, "flag": 0, "tags": [],
                    "ankiSource": {"guid": "remote-guid", "ord": 0}}],
                "sourceKeys": [key],
                "skipExisting": true
            }))
            .unwrap()
        };
        let module =
            import_card_module(&source, "Source".into(), vec![0, 0], import("original")).unwrap();
        let outbox = sync::outbox(&source.db.lock().unwrap(), i64::MAX).unwrap();
        let entries = outbox
            .into_iter()
            .enumerate()
            .map(|(i, entry)| sync::RemoteEntry {
                seq: i as i64 + 1,
                doc: entry.doc,
                bytes: entry.bytes,
            })
            .collect::<Vec<_>>();
        let cursor = entries.len() as i64;
        sync::apply_remote(
            &mut dest.db.lock().unwrap(),
            &dest_dir.0.join("files"),
            entries,
            cursor,
        )
        .unwrap();
        assert!(import_sources(&dest.db, vec![key.into()]).is_err());
        assert!(import_card_module(&dest, "Duplicate".into(), vec![0, 0], import("copy")).is_err());
        assert_eq!(modules(&dest.db).unwrap().len(), 1);
        let mut conn = dest.db.lock().unwrap();
        let tx = conn.transaction().unwrap();
        cards::sync_module_cards_in(&tx, &module, &import("original").cards, None, 0).unwrap();
        tx.commit().unwrap();
        drop(conn);
        assert_eq!(import_sources(&dest.db, vec![key.into()]).unwrap(), [key]);
        assert!(import_card_module(&dest, "Duplicate".into(), vec![0, 0], import("copy")).is_err());
        assert_eq!(modules(&dest.db).unwrap().len(), 1);
    }

    #[test]
    fn imported_card_images_are_retained_by_note_cleanup() {
        use yrs::{ReadTxn, Transact, Xml, XmlElementPrelim, XmlFragment};

        let (dir, core) = fixture();
        let front = image();
        let back = image();
        let unused = image();
        let ids = vec![front.id.clone(), back.id.clone(), unused.id.clone()];
        let note = yrs::Doc::new();
        let root = note.get_or_insert_xml_fragment("default");
        let mut txn = note.transact_mut();
        let card = root.insert(&mut txn, 0, XmlElementPrelim::empty("paragraph"));
        for (index, file) in [&front, &back].into_iter().enumerate() {
            let image = card.insert(
                &mut txn,
                index as u32,
                XmlElementPrelim::empty("inlineImage"),
            );
            image.insert_attribute(&mut txn, "fileId", file.id.clone());
        }
        let state = txn.encode_state_as_update_v1(&yrs::StateVector::default());
        let module = import_module(
            &dir.0,
            &core.db,
            "Media".into(),
            state.clone(),
            vec![front, back, unused],
        )
        .unwrap();
        let removed = cleanup_files(&dir.0, &core.db, module, ids.clone(), state, 0).unwrap();
        assert_eq!(removed, ids[2..]);
        for id in &ids[..2] {
            assert!(dir.0.join("files").join(id).is_file());
        }
    }

    #[test]
    fn import_commits_complete_content_assets_and_sync_together() {
        let (dir, core) = fixture();
        let image = image();
        let file_id = image.id.clone();
        let id = import_module(&dir.0, &core.db, "Course".into(), vec![0, 0], vec![image]).unwrap();
        let content = get_content(&core.db, id.clone()).unwrap();
        assert_eq!(content.state, [0, 0]);
        assert!(content.updates.is_empty());
        assert_eq!(content.files.len(), 1);
        assert_eq!(std::fs::read(&content.files[0].path).unwrap(), [1, 2]);
        let conn = core.db.lock().unwrap();
        assert_eq!(
            conn.query_row(
                "select count(*) from sync_outbox where doc = ?1 and bytes = X'0000'",
                [&id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row(
                "select count(*) from sync_file_uploads where file_id = ?1",
                [&file_id],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row(
                "select title from search_index where module_id = ?1",
                [&id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "Course"
        );
        drop(conn);
        drop(core);
        let reopened = Core::open(&dir.0).unwrap();
        assert_eq!(get_content(&reopened.db, id).unwrap().files.len(), 1);
        assert!(dir.0.join("files").join(file_id).exists());
    }
    #[test]
    fn anki_staging_validates_before_publishing_and_cleans_up_on_failure() {
        fn frame(header: Value, bytes: &[u8]) -> Vec<u8> {
            let header = serde_json::to_vec(&header).unwrap();
            [
                (header.len() as u32).to_le_bytes().as_slice(),
                &header,
                bytes,
            ]
            .concat()
        }
        let (_dir, core) = fixture();
        let files = core.data_dir().join("files");
        let ids = [Uuid::new_v4().to_string(), Uuid::new_v4().to_string()];
        let batch = |index, data: &[u8]| {
            frame(
                serde_json::json!([{"id": ids[index], "mimeType": "image/png", "length": 3}]),
                data,
            )
        };
        let prepare = || {
            let mut staging = AnkiMediaStaging::new(core.data_dir()).unwrap();
            assert!(staging.append(&batch(0, &[255, 1])).is_err());
            staging.append(&batch(0, &[255, 1, 0])).unwrap();
            assert!(staging.append(&batch(0, &[255, 1, 0])).is_err());
            staging.append(&batch(1, &[1, 0, 255])).unwrap();
            #[cfg(target_os = "linux")]
            assert!(std::fs::read_dir("/proc/self/fd")
                .unwrap()
                .filter_map(|entry| std::fs::read_link(entry.ok()?.path()).ok())
                .all(|path| !path.starts_with(staging.dir.path())));
            assert!(ids.iter().all(|id| !files.join(id).exists()));
            assert!(modules(&core.db).unwrap().is_empty());
            staging
        };
        let invalid = frame(
            serde_json::json!({"name": "Invalid", "cards": {
                "cards": [], "studyOptions": {"desiredRetention": 0.25}
            }}),
            &[0, 0],
        );
        assert!(prepare().commit(&core, &invalid).is_err());
        assert_eq!(std::fs::read_dir(&files).unwrap().count(), 0);

        let valid = frame(serde_json::json!({"name": "L'étude"}), &[0, 0]);
        let staging = prepare();
        std::fs::write(files.join(&ids[1]), b"existing").unwrap();
        assert!(staging.commit(&core, &valid).is_err());
        assert!(!files.join(&ids[0]).exists());
        assert_eq!(std::fs::read(files.join(&ids[1])).unwrap(), b"existing");
        assert!(modules(&core.db).unwrap().is_empty());
        std::fs::remove_file(files.join(&ids[1])).unwrap();

        let module = prepare().commit(&core, &valid).unwrap();
        let content = get_content(&core.db, module).unwrap();
        assert_eq!(content.state, [0, 0]);
        assert_eq!(content.files.len(), 2);
        assert_eq!(std::fs::read(files.join(&ids[0])).unwrap(), [255, 1, 0]);
        assert_eq!(std::fs::read(files.join(&ids[1])).unwrap(), [1, 0, 255]);
    }

    #[test]
    fn failures_at_each_persistence_stage_roll_back_database_sync_and_files() {
        for table in [
            "modules",
            "contents",
            "search_index",
            "files",
            "sync_file_uploads",
            "sync_outbox",
        ] {
            let (dir, core) = fixture();
            if table == "search_index" {
                core.db
                    .lock()
                    .unwrap()
                    .execute_batch("drop table search_index")
                    .unwrap();
            } else {
                let condition = if table == "sync_outbox" {
                    "when new.doc <> 'vault'"
                } else {
                    ""
                };
                core.db.lock().unwrap().execute_batch(&format!("create trigger fail_import before insert on {table} {condition} begin select raise(abort, 'injected failure'); end;")).unwrap();
            }
            assert!(
                import_module(
                    &dir.0,
                    &core.db,
                    "Course".into(),
                    vec![0, 0],
                    vec![image(), image()]
                )
                .is_err(),
                "{table}"
            );
            assert!(modules(&core.db).unwrap().is_empty(), "{table}");
            assert_eq!(
                std::fs::read_dir(dir.0.join("files")).unwrap().count(),
                0,
                "{table}"
            );
            let failed_stage = table;
            for table in [
                "contents",
                "files",
                "search_index",
                "sync_outbox",
                "sync_file_uploads",
            ] {
                if table == "search_index" && failed_stage == "search_index" {
                    continue;
                }
                assert_eq!(
                    core.db
                        .lock()
                        .unwrap()
                        .query_row(&format!("select count(*) from {table}"), [], |r| r
                            .get::<_, i64>(0))
                        .unwrap(),
                    0,
                    "{table}"
                );
            }
        }
    }
    #[test]
    fn image_write_and_validation_failures_remove_earlier_files_without_overwriting_assets() {
        let (dir, core) = fixture();
        let existing = image();
        let path = dir.0.join("files").join(&existing.id);
        std::fs::write(&path, b"existing").unwrap();
        for images in [
            vec![image(), existing],
            vec![
                image(),
                ImportImage {
                    id: "../escape".into(),
                    ..image()
                },
            ],
        ] {
            assert!(import_module(&dir.0, &core.db, "Course".into(), vec![0, 0], images).is_err());
            assert_eq!(std::fs::read(&path).unwrap(), b"existing");
            assert_eq!(std::fs::read_dir(dir.0.join("files")).unwrap().count(), 1);
            assert!(modules(&core.db).unwrap().is_empty());
        }
        assert!(import_module(
            &dir.0,
            &core.db,
            "Invalid Yjs".into(),
            vec![255],
            vec![image()]
        )
        .is_err());
        assert!(modules(&core.db).unwrap().is_empty());
        assert_eq!(std::fs::read_dir(dir.0.join("files")).unwrap().count(), 1);
    }
    #[test]
    fn killed_import_never_publishes_partial_module_and_restart_cleans_images() {
        use std::time::{Duration, Instant};
        fn wait_for(path: &Path) {
            let deadline = Instant::now() + Duration::from_secs(10);
            while !path.exists() {
                assert!(
                    Instant::now() < deadline,
                    "Timed out waiting for {}",
                    path.display()
                );
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        if let Some(dir) = std::env::var_os("MEMNOTER_CRASH_IMPORT_TEST") {
            let dir = PathBuf::from(dir);
            let core = Core::open(&dir).unwrap();
            std::fs::write(dir.join("ready"), []).unwrap();
            wait_for(&dir.join("go"));
            let image = ImportImage {
                id: std::fs::read_to_string(dir.join("image-id")).unwrap(),
                ..image()
            };
            import_module(
                &dir,
                &core.db,
                "Interrupted".into(),
                vec![0, 0],
                vec![image],
            )
            .unwrap();
            panic!("Parent must kill the importer before it can commit");
        }
        let (dir, core) = fixture();
        let saved = create_module(&core.db, "Saved".into()).unwrap();
        let imported_image = Uuid::new_v4().to_string();
        std::fs::write(dir.0.join("image-id"), &imported_image).unwrap();
        let mut worker = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "import::tests::killed_import_never_publishes_partial_module_and_restart_cleans_images"])
            .env("MEMNOTER_CRASH_IMPORT_TEST", &dir.0)
            .stdout(std::process::Stdio::null())
            .spawn().unwrap();
        wait_for(&dir.0.join("ready"));
        // Block the child's database writes after it has opened the core. Its
        // real import writes images first, then waits at the SQLite transaction.
        let conn = core.db.lock().unwrap();
        conn.execute_batch("begin immediate").unwrap();
        std::fs::write(dir.0.join("go"), []).unwrap();
        let orphan = dir.0.join("files").join(imported_image);
        wait_for(&orphan);
        worker.kill().unwrap();
        assert!(!worker.wait().unwrap().success());
        conn.execute_batch("rollback").unwrap();
        drop(conn);
        drop(core);
        let reopened = Core::open(&dir.0).unwrap();
        let modules = modules(&reopened.db).unwrap();
        assert_eq!(modules.len(), 1);
        assert_eq!(modules[0].id, saved);
        assert!(!orphan.exists());
        assert_eq!(std::fs::read_dir(dir.0.join("files")).unwrap().count(), 0);
    }

    #[test]
    fn restart_cleans_precommit_crash_files_and_preserves_saved_leased_assets() {
        let (dir, core) = fixture();
        let id = create_module(&core.db, "Saved".into()).unwrap();
        let saved = save_file(&dir.0, &core.db, id, vec![7], "image/png".into()).unwrap();
        let orphan = dir.0.join("files").join(Uuid::new_v4().to_string());
        std::fs::write(&orphan, b"crashed import").unwrap();
        let partial = dir
            .0
            .join("files")
            .join(format!("{}.partial", Uuid::new_v4()));
        std::fs::write(&partial, b"interrupted download").unwrap();
        let unmanaged = dir.0.join("files/keep.txt");
        std::fs::write(&unmanaged, b"keep").unwrap();
        drop(core);
        let core = Core::open(&dir.0).unwrap();
        assert_eq!(modules(&core.db).unwrap().len(), 1);
        assert!(!orphan.exists());
        assert!(!partial.exists());
        assert!(Path::new(&saved.path).exists());
        assert!(unmanaged.exists());
    }
}
