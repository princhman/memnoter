//! Marks the user gives finished worksheets. They sync through the vault
//! instead of the worksheet document, because released apps refuse a worksheet
//! with fields they don't know.
use super::*;
use crate::{sync, Core, CoreError};

const MAXIMUM: u32 = 100;

#[derive(Debug, Default, Serialize, PartialEq)]
pub struct Marks {
    /// `[marks, out of]` by the answer's key. Keeping the total here leaves old
    /// scores alone when a question's total changes.
    pub scores: BTreeMap<String, [u32; 2]>,
    /// What each part is out of, by part id, for the next worksheet.
    pub maximums: BTreeMap<String, u32>,
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute(
        "create table if not exists worksheet_marks (key TEXT PRIMARY KEY, data TEXT NOT NULL)",
        [],
    )
    .map_err(db_err)?;
    // An older build may have synced marks it could not store.
    sync::project_cached_marks(conn)
}

/// Keys are `[module, attempt, revision, part]` for a score and
/// `[module, part]` for what the part is out of.
pub(crate) fn rows(conn: &Connection) -> CommandResult<Vec<(String, String)>> {
    conn.prepare("select key, data from worksheet_marks order by key")
        .map_err(db_err)?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_err)
}

pub(crate) fn store(conn: &Connection, key: &str, data: &str) -> CommandResult<bool> {
    conn.execute(
        "insert into worksheet_marks(key, data) values (?1, ?2)
         on conflict(key) do update set data = excluded.data where data != excluded.data",
        [key, data],
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

fn save(conn: &Connection, key: &[&str], data: String) -> CommandResult<()> {
    let key = serde_json::to_string(key).map_err(db_err)?;
    if store(conn, &key, &data)? {
        sync::record_mark(conn, &key, &data)?;
    }
    Ok(())
}

fn read_marks(conn: &Connection, module: &str) -> CommandResult<Marks> {
    let mut marks = Marks::default();
    for (key, data) in rows(conn)? {
        // Skip anything a newer version may have added.
        let Ok(key) = serde_json::from_str::<Vec<String>>(&key) else {
            continue;
        };
        match key.as_slice() {
            [owner, answer @ ..] if owner == module && answer.len() == 3 => {
                if let Ok([marks_given, out_of]) = serde_json::from_str::<[u32; 2]>(&data) {
                    if marks_given <= out_of {
                        let key = serde_json::to_string(answer).map_err(db_err)?;
                        marks.scores.insert(key, [marks_given, out_of]);
                    }
                }
            }
            [owner, part] if owner == module => {
                if let Ok(out_of) = serde_json::from_str(&data) {
                    marks.maximums.insert(part.clone(), out_of);
                }
            }
            _ => {}
        }
    }
    Ok(marks)
}

pub fn get(core: &Core, module: String) -> Result<Marks, CoreError> {
    Ok(read_marks(&*core.db.lock()?, &module)?)
}

/// Sets what a part is out of, with its marks. No marks clears its score.
pub fn set(
    core: &Core,
    module: String,
    attempt_id: String,
    revision_id: String,
    leaf_part_id: String,
    out_of: u32,
    marks: Option<u32>,
) -> Result<Marks, CoreError> {
    if !(1..=MAXIMUM).contains(&out_of) || marks.is_some_and(|marks| marks > out_of) {
        return Err("Enter marks between 0 and the total, up to 100"
            .to_owned()
            .into());
    }
    let mut conn = core.db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let bank = read(&load(&tx, &module)?)?.ok_or("This worksheet is unavailable")?;
    let attempt = bank
        .attempts
        .get(&attempt_id)
        .filter(|attempt| !attempt.deleted)
        .ok_or("This worksheet is unavailable")?;
    if !attempt.finished {
        return Err("Finish the worksheet before marking it".to_owned().into());
    }
    let is_answer = attempt
        .questions
        .iter()
        .any(|pin| pin.revision_id == revision_id)
        && bank.revisions.get(&revision_id).is_some_and(|revision| {
            revision.parts.contains_key(&leaf_part_id)
                && !revision
                    .parts
                    .values()
                    .any(|part| part.parent_id.as_ref() == Some(&leaf_part_id))
        });
    if !is_answer {
        return Err("This part does not belong to this worksheet"
            .to_owned()
            .into());
    }
    save(&tx, &[&module, &leaf_part_id], out_of.to_string())?;
    save(
        &tx,
        &[&module, &attempt_id, &revision_id, &leaf_part_id],
        serde_json::to_string(&marks.map(|marks| [marks, out_of])).map_err(db_err)?,
    )?;
    let saved = read_marks(&tx, &module)?;
    tx.commit().map_err(db_err)?;
    Ok(saved)
}

/// A deleted worksheet keeps no scores.
pub(crate) fn clear(core: &Core, module: &str, attempt_id: &str) -> CommandResult<()> {
    let mut conn = core.db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    for key in read_marks(&tx, module)?.scores.into_keys() {
        let [attempt, revision, part]: [String; 3] = serde_json::from_str(&key).map_err(db_err)?;
        if attempt == attempt_id {
            save(&tx, &[module, &attempt, &revision, &part], "null".into())?;
        }
    }
    tx.commit().map_err(db_err)
}
