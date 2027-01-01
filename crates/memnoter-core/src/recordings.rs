//! Lecture recordings: a "recording" document holds the audio, and its
//! transcript arrives separately, possibly on another computer.
use crate::{db_err, CommandResult, Db};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct TranscriptLine {
    /// Milliseconds from the start of this recording.
    pub t: i64,
    #[serde(default)]
    pub end: i64,
    pub text: String,
    /// 0 is the lecturer. Missing until voices have been told apart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice: Option<u8>,
}

#[derive(Debug, Default, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Transcript {
    pub lines: Vec<TranscriptLine>,
    pub model: String,
    /// Stretches of talk among others than the lecturer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub chats: Vec<[i64; 2]>,
    /// Parts already deleted from these times, in the original recording's time.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub cuts: Vec<[i64; 2]>,
}

/// What this user has chosen to hide in one recording.
#[derive(Debug, Default, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RecordingView {
    pub lecturer_only: bool,
    pub hidden: Vec<u8>,
}

/// Sorted ranges with overlapping and touching ones joined.
pub fn merge_ranges(mut ranges: Vec<[i64; 2]>) -> Vec<[i64; 2]> {
    ranges.retain(|r| r[1] > r[0]);
    ranges.sort();
    let mut merged: Vec<[i64; 2]> = Vec::new();
    for range in ranges {
        match merged.last_mut() {
            Some(last) if range[0] <= last[1] => last[1] = last[1].max(range[1]),
            _ => merged.push(range),
        }
    }
    merged
}

/// Where an original time falls once `cuts` are gone.
fn after_cuts(cuts: &[[i64; 2]], original: i64) -> i64 {
    original - cuts.iter().map(|c| (original.min(c[1]) - c[0]).max(0)).sum::<i64>()
}

/// The parts of `all` still present in audio that has `applied` removed, in
/// that audio's own time. Both are in original time.
pub fn missing_cuts(applied: &[[i64; 2]], all: &[[i64; 2]]) -> Vec<[i64; 2]> {
    merge_ranges(all.iter().map(|c| [after_cuts(applied, c[0]), after_cuts(applied, c[1])]).collect())
}

/// A range of audio that has `applied` removed, in original time.
fn original_range(applied: &[[i64; 2]], range: [i64; 2]) -> [i64; 2] {
    let (mut start, mut end) = (range[0], range[1]);
    for cut in applied {
        if cut[0] <= start {
            start += cut[1] - cut[0];
        }
        if cut[0] < end {
            end += cut[1] - cut[0];
        }
    }
    [start, end]
}

impl Transcript {
    /// Drops every line that touches a deleted part and moves the rest up, so
    /// that a transcript made from older audio cannot bring words back.
    pub fn apply_cuts(&mut self, all: &[[i64; 2]]) {
        let gone = missing_cuts(&self.cuts, all);
        if gone.is_empty() {
            return;
        }
        self.lines.retain(|line| !gone.iter().any(|c| line.t < c[1] && line.end.max(line.t + 1) > c[0]));
        for line in &mut self.lines {
            (line.t, line.end) = (after_cuts(&gone, line.t), after_cuts(&gone, line.end));
        }
        for chat in &mut self.chats {
            *chat = [after_cuts(&gone, chat[0]), after_cuts(&gone, chat[1])];
        }
        self.chats.retain(|chat| chat[1] > chat[0]);
        self.cuts = merge_ranges(self.cuts.iter().chain(all).copied().collect());
    }
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    // No foreign keys: synced rows may arrive before their recording.
    conn.execute_batch(
        "create table if not exists recording_transcripts(document_id TEXT PRIMARY KEY, state TEXT NOT NULL);
         create table if not exists recording_views(document_id TEXT PRIMARY KEY, state TEXT NOT NULL);
         create table if not exists recording_cuts(document_id TEXT NOT NULL, start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL, PRIMARY KEY(document_id,start_ms,end_ms));
         create table if not exists recording_audio(content_id TEXT PRIMARY KEY, document_id TEXT NOT NULL, cuts TEXT NOT NULL);",
    )
    .map_err(db_err)
}

pub(crate) fn remove_document_metadata(conn: &Connection, id: &str) -> CommandResult<()> {
    remove_metadata(conn, "document_id=?1", id)
}

pub(crate) fn remove_module_metadata(conn: &Connection, module_id: &str) -> CommandResult<()> {
    remove_metadata(
        conn,
        "document_id in (select id from documents where module_id=?1 and kind='recording')",
        module_id,
    )
}

fn remove_metadata(conn: &Connection, filter: &str, id: &str) -> CommandResult<()> {
    for table in ["recording_transcripts", "recording_views", "recording_cuts", "recording_audio"] {
        conn.execute(&format!("delete from {table} where {filter}"), [id])
            .map_err(db_err)?;
    }
    Ok(())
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

/// Keeps recordings tellable apart in Files, or within one module's Files.
pub fn free_recording_name(data_dir: &Path, db: &Db, base: String, module_id: Option<String>) -> CommandResult<String> {
    let taken: std::collections::HashSet<String> = crate::list_documents(data_dir, db, module_id)?
        .into_iter()
        .map(|document| document.name)
        .collect();
    Ok((1..)
        .map(|n| if n == 1 { base.clone() } else { format!("{base} ({n})") })
        .find(|name| !taken.contains(name))
        .unwrap_or(base))
}

pub fn recording_exists(db: &Db, id: &str) -> CommandResult<bool> {
    has_recording(&*db.lock()?, id)
}

/// The first transcript saved wins locally; sync settles competing computers.
pub fn save_recording_transcript(db: &Db, id: &str, transcript: &Transcript) -> CommandResult<()> {
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    if !has_recording(&tx, id)? {
        return Ok(());
    }
    let mut transcript = transcript.clone();
    transcript.apply_cuts(&cuts(&tx, id)?);
    let state = serde_json::to_string(&transcript).map_err(db_err)?;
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
    stored_transcript(&*db.lock()?, &document_id)
}

pub(crate) fn stored_transcript(conn: &Connection, document_id: &str) -> CommandResult<Option<Transcript>> {
    conn.query_row(
            "select state from recording_transcripts where document_id=?1",
            [document_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(db_err)?
        .map(|state| serde_json::from_str(&state).map_err(db_err))
        .transpose()
}

fn store_transcript(conn: &Connection, id: &str, transcript: &Transcript) -> CommandResult<()> {
    let state = serde_json::to_string(transcript).map_err(db_err)?;
    conn.execute("update recording_transcripts set state=?2 where document_id=?1", params![id, state])
        .map_err(db_err)?;
    crate::sync::record_transcript(conn, id)
}

/// Adds voices to the transcript they were worked out for. Another computer's
/// transcript, or one with parts deleted since, is left as it is.
pub fn label_recording_transcript(db: &Db, id: &str, labelled: &Transcript) -> CommandResult<()> {
    let words = |t: &Transcript| t.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join(" ");
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    let same = stored_transcript(&tx, id)?.is_some_and(|stored| {
        stored.model == labelled.model && stored.cuts == labelled.cuts && words(&stored) == words(labelled)
    });
    if same {
        store_transcript(&tx, id, labelled)?;
    }
    tx.commit().map_err(db_err)
}

pub fn recording_view(db: &Db, document_id: String) -> CommandResult<RecordingView> {
    Ok(db
        .lock()?
        .query_row("select state from recording_views where document_id=?1", [document_id], |r| r.get::<_, String>(0))
        .optional()
        .map_err(db_err)?
        .and_then(|state| serde_json::from_str(&state).ok())
        .unwrap_or_default())
}

pub fn set_recording_view(db: &Db, id: String, view: RecordingView) -> CommandResult<()> {
    let state = serde_json::to_string(&view).map_err(db_err)?;
    let conn = db.lock()?;
    let tx = conn.unchecked_transaction().map_err(db_err)?;
    if has_recording(&tx, &id)? {
        tx.execute(
            "insert into recording_views(document_id,state) values (?1,?2)
             on conflict(document_id) do update set state=excluded.state",
            params![id, state],
        )
        .map_err(db_err)?;
        crate::sync::record_view(&tx, &id)?;
    }
    tx.commit().map_err(db_err)
}

/// Every part deleted from a recording, on any computer, in original time.
pub(crate) fn cuts(conn: &Connection, id: &str) -> CommandResult<Vec<[i64; 2]>> {
    let ranges = conn
        .prepare("select start_ms,end_ms from recording_cuts where document_id=?1")
        .map_err(db_err)?
        .query_map([id], |r| Ok([r.get(0)?, r.get(1)?]))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    Ok(merge_ranges(ranges))
}

/// Applies newly known cuts to the stored transcript.
pub(crate) fn trim_transcript(conn: &Connection, id: &str) -> CommandResult<()> {
    let Some(mut transcript) = stored_transcript(conn, id)? else { return Ok(()) };
    let before = transcript.clone();
    transcript.apply_cuts(&cuts(conn, id)?);
    if transcript != before {
        store_transcript(conn, id, &transcript)?;
    }
    Ok(())
}

/// A recording's audio as it is on this computer.
pub struct RecordingAudio {
    pub content_id: String,
    pub path: PathBuf,
    /// Already deleted from this audio, in original time.
    pub applied: Vec<[i64; 2]>,
    /// Deleted elsewhere but still in this audio, in its own time.
    pub missing: Vec<[i64; 2]>,
}

fn audio(data_dir: &Path, conn: &Connection, id: &str) -> CommandResult<Option<RecordingAudio>> {
    let content_id: Option<String> = conn
        .query_row("select content_id from documents where id=?1 and kind='recording'", [id], |r| r.get(0))
        .optional()
        .map_err(db_err)?;
    let Some(content_id) = content_id else { return Ok(None) };
    let path = crate::files::assets::path(data_dir, &content_id)?;
    if !path.is_file() {
        return Ok(None);
    }
    let applied = applied_cuts(conn, &content_id)?;
    let missing = missing_cuts(&applied, &cuts(conn, id)?);
    Ok(Some(RecordingAudio { content_id, path, applied, missing }))
}

fn applied_cuts(conn: &Connection, content_id: &str) -> CommandResult<Vec<[i64; 2]>> {
    Ok(conn
        .query_row("select cuts from recording_audio where content_id=?1", [content_id], |r| r.get::<_, String>(0))
        .optional()
        .map_err(db_err)?
        .and_then(|cuts| serde_json::from_str(&cuts).ok())
        .unwrap_or_default())
}

/// Whether this audio still holds a part that has been deleted, so that it must
/// not be played, opened or copied.
pub(crate) fn outdated(conn: &Connection, id: &str, content_id: &str) -> CommandResult<bool> {
    Ok(!missing_cuts(&applied_cuts(conn, content_id)?, &cuts(conn, id)?).is_empty())
}

pub fn recording_audio(data_dir: &Path, db: &Db, id: &str) -> CommandResult<Option<RecordingAudio>> {
    audio(data_dir, &*db.lock()?, id)
}

/// Recordings holding audio that has been deleted on another computer.
pub fn recordings_to_cut(data_dir: &Path, db: &Db) -> CommandResult<Vec<String>> {
    let conn = db.lock()?;
    let ids = conn
        .prepare("select distinct document_id from recording_cuts")
        .map_err(db_err)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    let mut pending = Vec::new();
    for id in ids {
        if audio(data_dir, &conn, &id)?.is_some_and(|audio| !audio.missing.is_empty()) {
            pending.push(id);
        }
    }
    Ok(pending)
}

/// A finished recording whose speakers were never told apart.
pub struct Unlabelled {
    pub id: String,
    pub audio: RecordingAudio,
    pub transcript: Transcript,
}

/// The next recording with words but no voices and its audio here, leaving out
/// audio already in `tried`.
pub fn unlabelled_recording(data_dir: &Path, db: &Db, tried: &[String]) -> CommandResult<Option<Unlabelled>> {
    let conn = db.lock()?;
    // Looked for in the text, so that idle checks do not parse every lecture.
    let ids = conn
        .prepare(
            r#"select d.id,d.content_id from documents d join recording_transcripts t on t.document_id=d.id
             where d.kind='recording' and instr(t.state,'"voice":')=0 and instr(t.state,'{"lines":[]')=0
             order by d.created_at desc"#,
        )
        .map_err(db_err)?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for (id, content) in ids {
        if tried.contains(&content) {
            continue;
        }
        let (Some(audio), Some(transcript)) = (audio(data_dir, &conn, &id)?, stored_transcript(&conn, &id)?) else { continue };
        // The words and the audio have to be on the same times.
        if audio.missing.is_empty() && missing_cuts(&transcript.cuts, &cuts(&conn, &id)?).is_empty() {
            return Ok(Some(Unlabelled { id, audio, transcript }));
        }
    }
    Ok(None)
}

/// Swaps in audio with `removed` (in the current audio's time) cut out, and
/// takes the same words out of the transcript, all in one transaction: a crash
/// leaves the old version or the new one.
pub fn replace_recording_audio(
    data_dir: &Path,
    db: &Db,
    id: &str,
    expected_content_id: &str,
    bytes: Vec<u8>,
    removed: &[[i64; 2]],
) -> CommandResult<()> {
    let asset = uuid::Uuid::new_v4().to_string();
    let path = crate::files::assets::write(data_dir, &asset, &bytes)?;
    let conn = db.lock()?;
    let result = (|| {
        // Deleted text must not linger in free pages.
        conn.execute_batch("pragma secure_delete=on").map_err(db_err)?;
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        let current = audio(data_dir, &tx, id)?.ok_or("The recording is not available")?;
        if current.content_id != expected_content_id {
            return Err("The recording changed. Try again.".into());
        }
        let new: Vec<[i64; 2]> = removed.iter().map(|range| original_range(&current.applied, *range)).collect();
        for range in &new {
            // A part already known from another computer needs no second entry.
            if !missing_cuts(&cuts(&tx, id)?, &[*range]).is_empty() {
                tx.execute(
                    "insert or ignore into recording_cuts(document_id,start_ms,end_ms) values (?1,?2,?3)",
                    params![id, range[0], range[1]],
                )
                .map_err(db_err)?;
                crate::sync::record_cut(&tx, id, *range)?;
            }
        }
        let applied = merge_ranges(current.applied.iter().chain(&new).copied().collect());
        tx.execute(
            "insert into recording_audio(content_id,document_id,cuts) values (?1,?2,?3)",
            params![asset, id, serde_json::to_string(&applied).map_err(db_err)?],
        )
        .map_err(db_err)?;
        crate::sync::record_audio(&tx, &asset)?;
        crate::documents::replace_recording_content(&tx, id, &asset, &path, bytes.len())?;
        trim_transcript(&tx, id)?;
        tx.commit().map_err(db_err)
    })();
    if result.is_err() {
        crate::documents::remove_bytes(&path)?;
    } else {
        // Clears the write-ahead log of the old text where nothing is reading.
        let _ = conn.execute_batch("pragma wal_checkpoint(truncate)");
    }
    let _ = conn.execute_batch("pragma secure_delete=off");
    drop(conn);
    result?;
    sweep_recording_audio(data_dir, db)
}

/// Removes replaced audio from this computer, also after a crash in between.
pub fn sweep_recording_audio(data_dir: &Path, db: &Db) -> CommandResult<()> {
    let conn = db.lock()?;
    let stale = conn
        .prepare(
            "select a.content_id from document_assets a join documents d on d.id=a.document_id
             where d.kind='recording' and a.content_id<>d.content_id
             and not exists(select 1 from documents o where o.content_id=a.content_id)",
        )
        .map_err(db_err)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for content in stale {
        crate::documents::remove_bytes(&crate::files::assets::path(data_dir, &content)?)?;
        conn.execute("delete from files where id=?1", [&content]).map_err(db_err)?;
        conn.execute("delete from recording_audio where content_id=?1", [&content]).map_err(db_err)?;
    }
    Ok(())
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
        if let Some(audio) = recording_audio(data_dir, db, &id)? {
            pending.push((id, audio.path));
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
        Transcript { lines: vec![TranscriptLine { t: 1200, end: 1500, text: text.into(), voice: None }], model: "test".into(), ..Default::default() }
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

    fn spoken(lines: &[(i64, i64, &str)]) -> Transcript {
        let lines = lines.iter().map(|&(t, end, text)| TranscriptLine { t, end, text: text.into(), voice: None }).collect();
        Transcript { lines, model: "test".into(), ..Default::default() }
    }

    #[test]
    fn deleted_parts_shift_later_times_and_never_come_back() {
        let original = spoken(&[(0, 900, "keep"), (1000, 1900, "secret"), (3000, 3500, "later"), (8000, 9000, "last")]);
        let mut cut = original.clone();
        cut.chats = vec![[950, 2000], [7800, 9100]];
        cut.apply_cuts(&[[950, 2000]]);
        assert_eq!(cut.lines.iter().map(|l| (l.t, l.text.as_str())).collect::<Vec<_>>(), [(0, "keep"), (1950, "later"), (6950, "last")]);
        assert_eq!(cut.chats, [[6750, 8050]]);
        // Applying the same cut twice, or a later one, counts original time once.
        let once = cut.clone();
        cut.apply_cuts(&[[950, 2000]]);
        assert_eq!(cut, once);
        cut.apply_cuts(&[[950, 2000], [2900, 3600]]);
        assert_eq!(cut.lines.iter().map(|l| (l.t, l.text.as_str())).collect::<Vec<_>>(), [(0, "keep"), (6250, "last")]);
        // A transcript made from the old audio is trimmed the same way.
        let mut old = original;
        old.apply_cuts(&[[950, 2000], [2900, 3600]]);
        assert_eq!(old.lines, cut.lines);
        // A cut chosen in trimmed audio is recorded where it was in the original.
        assert_eq!(original_range(&[[950, 2000]], [1950, 2450]), [3000, 3500]);
    }

    #[test]
    fn replacing_the_audio_keeps_the_document_and_leaves_no_old_copy() {
        let core = core();
        let id = uuid::Uuid::new_v4().to_string();
        add_recording(core.data_dir(), &core.db, id.clone(), None, "Lecture".into(), b"old audio".to_vec()).unwrap();
        save_recording_transcript(&core.db, &id, &spoken(&[(0, 900, "keep"), (1000, 1900, "secret")])).unwrap();
        let old = recording_audio(core.data_dir(), &core.db, &id).unwrap().unwrap();
        // A change made since the audio was read is refused and changes nothing.
        assert!(replace_recording_audio(core.data_dir(), &core.db, &id, "other", b"new".to_vec(), &[[950, 2000]]).is_err());
        assert!(old.path.is_file());
        assert_eq!(recording_transcript(&core.db, id.clone()).unwrap().unwrap().lines.len(), 2);

        replace_recording_audio(core.data_dir(), &core.db, &id, &old.content_id, b"new".to_vec(), &[[950, 2000]]).unwrap();
        let new = recording_audio(core.data_dir(), &core.db, &id).unwrap().unwrap();
        assert!(!old.path.exists());
        assert_eq!(std::fs::read(&new.path).unwrap(), b"new");
        assert!(new.missing.is_empty());
        let listed = crate::list_documents(core.data_dir(), &core.db, None).unwrap();
        assert_eq!((listed.len(), listed[0].id.as_str(), listed[0].content_id.as_str()), (1, id.as_str(), new.content_id.as_str()));
        assert_eq!(recording_transcript(&core.db, id.clone()).unwrap().unwrap().lines.len(), 1);
        // Labelling the transcript as it was before the cut changes nothing.
        label_recording_transcript(&core.db, &id, &spoken(&[(0, 900, "keep"), (1000, 1900, "secret")])).unwrap();
        assert_eq!(recording_transcript(&core.db, id.clone()).unwrap().unwrap().lines.len(), 1);
        crate::delete_document(core.data_dir(), &core.db, id).unwrap();
        assert!(!new.path.exists());
    }

    #[test]
    fn audio_still_holding_a_deleted_part_is_never_offered() {
        let core = core();
        let id = uuid::Uuid::new_v4().to_string();
        add_recording(core.data_dir(), &core.db, id.clone(), None, "Lecture".into(), b"whole".to_vec()).unwrap();
        let content = recording_audio(core.data_dir(), &core.db, &id).unwrap().unwrap().content_id;
        let file = || crate::resolve_card_image(core.data_dir(), &core.db, content.clone());
        assert!(file().is_ok());
        // Another computer's deletion arrives before the trimmed audio does.
        core.db.lock().unwrap().execute("insert into recording_cuts(document_id,start_ms,end_ms) values (?1,0,500)", [&id]).unwrap();
        let listed = crate::list_documents(core.data_dir(), &core.db, None).unwrap();
        assert_eq!((listed[0].available, listed[0].updating), (false, true));
        assert!(crate::document_path(core.data_dir(), &core.db, id.clone()).is_err());
        assert!(file().is_err());
        let read = || crate::read_file(core.data_dir(), &core.db, String::new(), content.clone());
        assert!(read().is_err());
        // The old file and its row, as they are until the sweep removes them.
        let old = crate::files::assets::path(core.data_dir(), &content).unwrap();
        replace_recording_audio(core.data_dir(), &core.db, &id, &content, b"trimmed".to_vec(), &[[0, 500]]).unwrap();
        let listed = crate::list_documents(core.data_dir(), &core.db, None).unwrap();
        assert_eq!((listed[0].available, listed[0].updating), (true, false));
        std::fs::write(&old, b"whole").unwrap();
        core.db.lock().unwrap().execute("insert or ignore into files(id,module_id,path,file_type) values (?1,'',?2,'audio/mp4')", [&content, &old.to_string_lossy().into_owned()]).unwrap();
        // A list read before the change can still ask for the old audio.
        assert!(file().is_err() && read().is_err());
        let now = listed[0].content_id.clone();
        assert!(crate::resolve_card_image(core.data_dir(), &core.db, now).is_ok());
    }

    #[test]
    fn deleting_a_module_leaves_none_of_its_recordings_words() {
        let core = core();
        let module = crate::create_module(&core.db, "Analysis".into()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        add_recording(core.data_dir(), &core.db, id.clone(), Some(module.clone()), "Lecture".into(), b"audio".to_vec()).unwrap();
        save_recording_transcript(&core.db, &id, &line("private")).unwrap();
        crate::delete_module(core.data_dir(), &core.db, module).unwrap();
        assert!(crate::list_documents(core.data_dir(), &core.db, None).unwrap().is_empty());
        assert_eq!(recording_transcript(&core.db, id).unwrap(), None);
    }

    #[test]
    fn a_recording_from_a_deleted_module_is_kept_without_one() {
        let core = core();
        let id = uuid::Uuid::new_v4().to_string();
        add_recording(core.data_dir(), &core.db, id, Some("gone".into()), "Lecture".into(), b"audio".to_vec()).unwrap();
        assert_eq!(crate::list_documents(core.data_dir(), &core.db, None).unwrap()[0].module_id, "");
    }
}
