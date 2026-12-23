//! Lecture recordings: a "recording" document holds the audio, and its
//! transcript arrives separately, possibly on another computer.
use crate::{db_err, CommandResult, Db};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct TranscriptLine {
    /// Milliseconds from the start of this recording.
    pub t: i64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Transcript {
    pub lines: Vec<TranscriptLine>,
    pub model: String,
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    // No foreign key: a synced transcript may arrive before its recording.
    conn.execute_batch(
        "create table if not exists recording_transcripts(document_id TEXT PRIMARY KEY, state TEXT NOT NULL);",
    )
    .map_err(db_err)
}

/// Files a finished recording. Repeating it after a crash is a no-op, and a
/// recording whose module has gone is kept in Files without one.
pub fn add_recording(
    data_dir: &Path,
    db: &Db,
    id: String,
    module_id: Option<String>,
    name: String,
    bytes: Vec<u8>,
) -> CommandResult<()> {
    let module_id = {
        let conn = db.lock()?;
        if has_recording(&conn, &id)? {
            return Ok(());
        }
        match module_id {
            Some(module) => conn
                .query_row("select id from modules where id=?1", [module], |r| r.get(0))
                .optional()
                .map_err(db_err)?,
            None => None,
        }
    };
    // A crash can leave the audio stored without its row; store it again.
    let asset = crate::files::assets::path(data_dir, &id)?;
    for stale in [asset.with_extension("partial"), asset] {
        crate::documents::remove_bytes(&stale)?;
    }
    crate::documents::insert_document(data_dir, db, id, "recording", module_id, &name, bytes)?;
    Ok(())
}

fn has_recording(conn: &Connection, id: &str) -> CommandResult<bool> {
    conn.query_row(
        "select exists(select 1 from documents where id=?1)",
        [id],
        |r| r.get(0),
    )
    .map_err(db_err)
}

pub fn recording_exists(db: &Db, id: &str) -> CommandResult<bool> {
    has_recording(&*db.lock()?, id)
}

/// The first transcript saved wins locally; sync settles competing computers.
pub fn save_recording_transcript(db: &Db, id: &str, transcript: &Transcript) -> CommandResult<()> {
    let state = serde_json::to_string(transcript).map_err(db_err)?;
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    if !has_recording(&tx, id)? {
        return Ok(());
    }
    let added = tx
        .execute(
            "insert or ignore into recording_transcripts(document_id,state) values (?1,?2)",
            params![id, state],
        )
        .map_err(db_err)?;
    if added > 0 {
        crate::sync::record_transcript(&tx, id)?;
    }
    tx.commit().map_err(db_err)
}

pub fn recording_transcript(db: &Db, document_id: String) -> CommandResult<Option<Transcript>> {
    db.lock()?
        .query_row(
            "select state from recording_transcripts where document_id=?1",
            [document_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?
        .map(|state| serde_json::from_str(&state).map_err(db_err))
        .transpose()
}

/// Recordings whose audio is here and that nobody has transcribed yet.
pub fn untranscribed_recordings(data_dir: &Path, db: &Db) -> CommandResult<Vec<(String, PathBuf)>> {
    let ids = {
        let conn = db.lock()?;
        let mut stmt = conn
            .prepare(
                "select id from documents where kind='recording'
                 and id not in (select document_id from recording_transcripts) order by created_at",
            )
            .map_err(db_err)?;
        let rows = stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(db_err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(db_err)?;
        rows
    };
    let mut pending = Vec::new();
    for id in ids {
        let path = crate::files::assets::path(data_dir, &id)?;
        if path.is_file() {
            pending.push((id, path));
        }
    }
    Ok(pending)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn core() -> crate::Core {
        let dir = std::env::temp_dir().join(format!("memnoter-recording-{}", uuid::Uuid::new_v4()));
        crate::Core::open(dir.to_string_lossy().into_owned()).unwrap()
    }

    fn line(text: &str) -> Transcript {
        Transcript { lines: vec![TranscriptLine { t: 1200, text: text.into() }], model: "test".into() }
    }

    #[test]
    fn a_recording_is_stored_once_and_survives_a_crash_between_bytes_and_row() {
        let core = core();
        let id = uuid::Uuid::new_v4().to_string();
        let module = crate::create_module(&core.db, "Analysis".into()).unwrap();
        crate::files::assets::write(core.data_dir(), &id, b"half").unwrap();
        let add = || add_recording(core.data_dir(), &core.db, id.clone(), Some(module.clone()), "Lecture".into(), b"audio".to_vec());
        add().unwrap();
        add().unwrap();
        let listed = crate::list_documents(core.data_dir(), &core.db, None).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!((listed[0].kind.as_str(), listed[0].size, listed[0].available), ("recording", 5, true));
        assert_eq!(untranscribed_recordings(core.data_dir(), &core.db).unwrap().len(), 1);
        save_recording_transcript(&core.db, &id, &line("first")).unwrap();
        save_recording_transcript(&core.db, &id, &line("second")).unwrap();
        assert_eq!(recording_transcript(&core.db, id.clone()).unwrap(), Some(line("first")));
        assert!(untranscribed_recordings(core.data_dir(), &core.db).unwrap().is_empty());
        crate::delete_document(core.data_dir(), &core.db, id.clone()).unwrap();
        assert_eq!(recording_transcript(&core.db, id).unwrap(), None);
    }

    #[test]
    fn a_recording_pasted_into_another_module_can_still_be_deleted() {
        use yrs::{Doc, Map, ReadTxn, Transact, WriteTxn};
        let core = core();
        let module = |name: &str| crate::create_module(&core.db, name.into()).unwrap();
        let (home, other) = (module("Analysis"), module("Algebra"));
        let add = |kind: &str| {
            let id = uuid::Uuid::new_v4().to_string();
            crate::documents::insert_document(core.data_dir(), &core.db, id.clone(), kind, Some(home.clone()), "Lecture", b"audio".to_vec()).unwrap();
            id
        };
        let (recording, pdf) = (add("recording"), add("pdf"));
        // The other module holds both in content that leases what it mentions.
        let doc = Doc::new();
        {
            let mut txn = doc.transact_mut();
            let questions = txn.get_or_insert_map("question-bank-questions");
            questions.insert(&mut txn, "kept", format!("{recording} {pdf}"));
        }
        let state = doc.transact().encode_state_as_update_v1(&Default::default());
        core.db.lock().unwrap().execute(
            "insert or replace into contents(module_id,state) values (?1,?2)",
            params![other, state],
        ).unwrap();

        let delete = |id: &str| crate::delete_document(core.data_dir(), &core.db, id.into());
        assert!(delete(&pdf).unwrap_err().contains("retained"));
        delete(&recording).unwrap();
        assert!(!recording_exists(&core.db, &recording).unwrap());
        assert!(!crate::files::assets::path(core.data_dir(), &recording).unwrap().exists());
    }

    #[test]
    fn a_recording_from_a_deleted_module_is_kept_without_one() {
        let core = core();
        let id = uuid::Uuid::new_v4().to_string();
        add_recording(core.data_dir(), &core.db, id, Some("gone".into()), "Lecture".into(), b"audio".to_vec()).unwrap();
        assert_eq!(crate::list_documents(core.data_dir(), &core.db, None).unwrap()[0].module_id, "");
    }
}
