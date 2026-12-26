use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::hash::{BuildHasher, RandomState};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use yrs::Doc;

use crate::{db_err, sync, CommandResult, Db};

pub(crate) const PREFIX: &str = "r-card-state-";
const MAP: &str = "card_state";

fn shard(id: &str) -> u8 {
    // Stable FNV-1a, independent of the note and of Rust's hash implementation.
    let hash = id.bytes().fold(0x811c9dc5_u32, |hash, byte| {
        (hash ^ u32::from(byte)).wrapping_mul(0x01000193)
    });
    hash as u8
}

fn doc_name(shard: u8) -> String {
    format!("{PREFIX}{shard:02x}")
}

pub(crate) fn next_version(previous: Option<&str>) -> CommandResult<String> {
    // The field's highest observed revision orders causal edits. Concurrent
    // edits use the same counter and converge by ordering their unique IDs.
    let counter = previous
        .and_then(|version| version.split_once(':')?.0.parse::<i64>().ok())
        .unwrap_or(0)
        .checked_add(1)
        .ok_or("Card state revision exhausted")?;
    Ok(format!("{counter:019}:{}", uuid::Uuid::new_v4().simple()))
}

pub(crate) fn valid_version(version: &str) -> bool {
    version.split_once(':').is_some_and(|(clock, id)| {
        clock.len() == 19
            && clock.parse::<i64>().is_ok_and(|n| n > 0)
            && id.len() == 32
            && id.bytes().all(|byte| byte.is_ascii_hexdigit())
    })
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "create table if not exists card_state_entries (
            shard integer not null, card_id text not null, field text not null,
            version text not null, origin text not null, value text not null,
            primary key(card_id, field)
         ) without rowid;
         create index if not exists card_state_shard on card_state_entries(shard);
         create table if not exists card_metadata (
            card_id text primary key references cards(id) on delete cascade,
            suspended integer not null, buried_until integer, flag integer not null,
            reset_at integer, override_due integer, override_set_at integer,
            reset_revision text, override_revision text, anki_source text
         ) without rowid;
         create index if not exists card_sidebar_overlays on card_metadata(card_id)
            where suspended or buried_until is not null or reset_revision is not null or override_revision is not null;
         create index if not exists card_anki_source on card_metadata(
            json_array('anki', json_extract(anki_source, '$.guid'), json_extract(anki_source, '$.ord'))
         ) where anki_source is not null;
         create table if not exists card_tags (
            card_id text references cards(id) on delete cascade,
            tag_key text not null, name text not null, primary key(card_id, tag_key)
         ) without rowid;
         create index if not exists card_tags_by_tag on card_tags(tag_key, card_id);
         create index if not exists card_browse_module on cards(module_id, due_at, id) where deleted_at is null;
         create index if not exists card_browse_created on cards(created_at, id) where deleted_at is null;
         create index if not exists review_log_day on review_log(review_time, card_id, state);
         create index if not exists cards_reviewed_siblings on cards(module_id,id,last_review_at)
            where kind='basic' and deleted_at is null and last_review_at is not null;
         create index if not exists cards_siblings on cards(module_id, substr(id, 1, instr(id || ':', ':') - 1))
            where deleted_at is null;
         create table if not exists study_options (
            scope text not null, field text not null, value text not null, version text not null,
            primary key(scope, field)
         ) without rowid;",
    ).map_err(db_err)?;
    Ok(())
}

pub(crate) fn tag_key(name: &str) -> String {
    name.trim().nfkc().case_fold().nfc().collect()
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DueOverride {
    pub due: i64,
    pub set_at: i64,
}

/// Active overlay revisions as observed by the scheduler.
#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleRevision {
    pub(crate) reset: Option<String>,
    pub(crate) due_override: Option<String>,
}

impl ScheduleRevision {
    pub(crate) fn is_empty(&self) -> bool {
        self.reset.is_none() && self.due_override.is_none()
    }
}

#[derive(Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardMetadata {
    pub suspended: bool,
    pub buried_until: Option<i64>,
    pub flag: u8,
    pub tags: Vec<String>,
    pub reset_at: Option<i64>,
    pub due_override: Option<DueOverride>,
}

#[derive(Deserialize)]
#[serde(tag = "field", content = "value", rename_all = "camelCase")]
pub enum Edit {
    Suspended(bool),
    /// Epoch milliseconds of the study-day boundary at which burial expires.
    BuriedUntil(Option<i64>),
    Flag(Option<u8>),
    /// Use add/remove to preserve concurrently added tags.
    Tags(TagEdit),
    ResetAt(Option<i64>),
    DueOverride(Option<DueOverride>),
    DueRange(DueRange),
    AnkiSource(AnkiSource),
}

#[derive(Deserialize, Serialize)]
pub struct AnkiSource {
    pub guid: String,
    pub ord: u16,
    #[serde(default)]
    pub duplicate: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<crate::anki::AnkiModelIdentity>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DueRange {
    dates: Vec<i64>,
    set_at: i64,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TagEdit {
    add: Vec<String>,
    remove: Vec<String>,
    clear: bool,
}

impl TagEdit {
    pub(crate) fn add_many(tags: Vec<String>) -> Self {
        Self {
            add: tags,
            ..Self::default()
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    version: String,
    origin: String,
    value: Value,
}

#[derive(Default, Serialize, Deserialize)]
pub struct UndoToken(Vec<Change>);

impl UndoToken {
    pub(crate) fn extend(&mut self, other: Self) {
        self.0.extend(other.0);
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl TagEdit {
    pub(crate) fn add(name: &str) -> Self {
        Self {
            add: vec![name.into()],
            ..Self::default()
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    card_id: String,
    field: String,
    expected_origin: String,
    previous: Option<Entry>,
}

type Entries = BTreeMap<String, Entry>;

fn ack_revision(field: &str) -> Option<&str> {
    let (revision, review) = field.strip_prefix("ack:")?.rsplit_once(':')?;
    (valid_version(revision) && uuid::Uuid::parse_str(review).is_ok()).then_some(revision)
}

fn valid_field(field: &str, value: &Value) -> bool {
    if ack_revision(field).is_some() {
        return value.is_boolean() || value.is_null();
    }
    if value.is_null() {
        return matches!(field, "buriedUntil" | "resetAt" | "dueOverride" | "flag" | "ankiSource")
            || field.starts_with("tag:");
    }
    match field {
        "suspended" => value.is_boolean(),
        "buriedUntil" | "resetAt" => value
            .as_i64()
            .is_some_and(|v| (0..=8_640_000_000_000_000).contains(&v)),
        "flag" => value.as_u64().is_some_and(|v| v <= 7),
        "ankiSource" => serde_json::from_value::<AnkiSource>(value.clone()).is_ok_and(|source| {
            !source.guid.is_empty() && source.guid.len() <= 128
                && !source.guid.chars().any(char::is_control) && source.ord < 500
                && source.model.as_ref().is_none_or(crate::anki::AnkiModelIdentity::valid)
        }),
        "dueOverride" => serde_json::from_value::<DueOverride>(value.clone()).is_ok_and(|v| {
            valid_field("resetAt", &json!(v.set_at)) && valid_field("resetAt", &json!(v.due))
        }),
        _ => field.strip_prefix("tag:").is_some_and(|key| {
            value.as_str().is_some_and(|name| {
                name.len() <= 1024
                    && !name.split("::").any(|part| part.trim().is_empty())
                    && key == tag_key(name)
            })
        }),
    }
}

fn store(
    conn: &Connection,
    bucket: u8,
    id: &str,
    field: &str,
    entry: &Entry,
) -> CommandResult<bool> {
    Ok(conn.prepare_cached(
        "insert into card_state_entries(shard, card_id, field, version, origin, value) values (?1, ?2, ?3, ?4, ?5, ?6)
         on conflict(card_id,field) do update set version=excluded.version, origin=excluded.origin, value=excluded.value
         where version<excluded.version",
    ).map_err(db_err)?.execute(
        params![bucket, id, field, entry.version, entry.origin, entry.value.to_string()],
    ).map_err(db_err)? > 0)
}

// A version is part of the Yjs key. A stale seed can reintroduce a value,
// but cannot hide a newer revision behind Yjs's map conflict resolution.
fn wire_entry(id: &str, field: &str, entry: &Entry) -> (String, String) {
    let key = json!([id, field, entry.version]).to_string();
    let value = if entry.origin == entry.version {
        json!([entry.value])
    } else {
        json!([entry.value, entry.origin])
    };
    (key, value.to_string())
}

pub(crate) fn apply_doc(conn: &Connection, name: &str, doc: &Doc) -> CommandResult<bool> {
    let mut changed = BTreeSet::new();
    for (key, value) in sync::string_entries(doc, MAP) {
        let Ok((id, field, version)) = serde_json::from_str::<(String, String, String)>(&key)
        else {
            continue;
        };
        let bucket = shard(&id);
        if doc_name(bucket) != name || !valid_version(&version) {
            continue;
        }
        let Ok(mut parts) = serde_json::from_str::<Vec<Value>>(&value) else {
            continue;
        };
        let origin = match parts.len() {
            1 => version.clone(),
            2 => match parts
                .pop()
                .and_then(|part| part.as_str().map(str::to_owned))
            {
                Some(origin) if origin.is_empty() || valid_version(&origin) => origin,
                _ => continue,
            },
            _ => continue,
        };
        let value = parts.pop().unwrap();
        if valid_field(&field, &value)
            && store(
                conn,
                bucket,
                &id,
                &field,
                &Entry {
                    version,
                    origin,
                    value,
                },
            )?
        {
            changed.insert(id);
        }
    }
    for id in &changed {
        crate::card_moves::materialize_metadata(conn, id)?;
    }
    Ok(!changed.is_empty())
}

fn shard_rows(conn: &Connection) -> CommandResult<rusqlite::CachedStatement<'_>> {
    conn.prepare_cached(
        "select card_id, field, version, origin, value from card_state_entries where shard=?1",
    )
    .map_err(db_err)
}

fn wire_row(row: &rusqlite::Row) -> rusqlite::Result<(String, String)> {
    let id: String = row.get(0)?;
    let field: String = row.get(1)?;
    Ok(wire_entry(&id, &field, &read_entry(row, 2)?))
}

pub(crate) fn seed(conn: &Connection) -> CommandResult<()> {
    let mut stmt = shard_rows(conn)?;
    for bucket in 0..=u8::MAX {
        let rows = stmt.query_map([bucket], wire_row).map_err(db_err)?;
        sync::queue_register_updates(
            conn,
            &doc_name(bucket),
            MAP,
            rows.map(|row| row.map_err(db_err)),
        )?;
    }
    Ok(())
}

pub(crate) fn snapshot(conn: &Connection, bucket: &str) -> CommandResult<Option<Vec<u8>>> {
    let Ok(bucket) = u8::from_str_radix(bucket, 16) else {
        return Ok(None);
    };
    // Keep per-ID winners and clear markers, even when no local card exists.
    // A move from an older device can arrive after its source note was deleted.
    let mut stmt = shard_rows(conn)?;
    let rows = stmt
        .query_map([bucket], wire_row)
        .map_err(db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_err)?;
    Ok(Some(sync::register_update(MAP, rows)))
}

fn read_entry(row: &rusqlite::Row, index: usize) -> rusqlite::Result<Entry> {
    let value: String = row.get(index + 2)?;
    Ok(Entry {
        version: row.get(index)?,
        origin: row.get(index + 1)?,
        value: serde_json::from_str(&value).unwrap_or(Value::Null),
    })
}

fn entries(conn: &Connection, ids: &[String]) -> CommandResult<Entries> {
    let mut stmt = conn
        .prepare_cached(
            "select field, version, origin, value from card_state_entries where card_id=?1",
        )
        .map_err(db_err)?;
    let mut found = Entries::new();
    for id in ids {
        let rows = stmt
            .query_map([id], |r| Ok((r.get::<_, String>(0)?, read_entry(r, 1)?)))
            .map_err(db_err)?;
        for row in rows {
            let (field, entry) = row.map_err(db_err)?;
            if found
                .get(&field)
                .is_none_or(|prior| prior.version < entry.version)
            {
                found.insert(field, entry);
            }
        }
    }
    Ok(found)
}

fn lineage_entries(conn: &Connection, id: &str) -> CommandResult<Entries> {
    let path = crate::card_moves::metadata_path(conn, id)?;
    entries(conn, &path)
}

pub(crate) fn project(conn: &Connection, id: &str) -> CommandResult<()> {
    if !conn
        .prepare_cached("select exists(select 1 from cards where id=?1)")
        .map_err(db_err)?
        .query_row([id], |r| r.get::<_, bool>(0))
        .map_err(db_err)?
    {
        return Ok(());
    }
    let entries = lineage_entries(conn, id)?;
    project_entries(conn, id, &entries, true)
}

fn project_entries(
    conn: &Connection,
    id: &str,
    entries: &Entries,
    rewrite_tags: bool,
) -> CommandResult<()> {
    if entries.is_empty() {
        conn.execute("delete from card_metadata where card_id=?1", [id])
            .map_err(db_err)?;
        conn.prepare_cached("delete from card_tags where card_id=?1")
            .map_err(db_err)?
            .execute([id])
            .map_err(db_err)?;
        return Ok(());
    }
    let field = |name| entries.get(name).map_or(&Value::Null, |entry| &entry.value);
    let due = field("dueOverride");
    let acknowledged: BTreeSet<&str> = entries
        .iter()
        .filter(|(_, entry)| entry.value.as_bool() == Some(true))
        .filter_map(|(field, _)| ack_revision(field))
        .collect();
    let active = |name| {
        entries
            .get(name)
            .filter(|entry| !entry.value.is_null() && !acknowledged.contains(entry.origin.as_str()))
            .map(|entry| entry.origin.as_str())
    };
    conn.prepare_cached(
        "insert into card_metadata values (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)
         on conflict(card_id) do update set suspended=excluded.suspended, buried_until=excluded.buried_until,
           flag=excluded.flag, reset_at=excluded.reset_at, override_due=excluded.override_due,
           override_set_at=excluded.override_set_at, reset_revision=excluded.reset_revision,
           override_revision=excluded.override_revision, anki_source=excluded.anki_source",
    ).map_err(db_err)?.execute(
        params![id, field("suspended").as_bool().unwrap_or(false), field("buriedUntil").as_i64(),
            field("flag").as_i64().unwrap_or(0), field("resetAt").as_i64(), due["due"].as_i64(),
            due["setAt"].as_i64(), active("resetAt"), active("dueOverride"),
            field("ankiSource").as_object().map(|_| field("ankiSource").to_string())],
    ).map_err(db_err)?;
    if !rewrite_tags {
        return Ok(());
    }
    conn.prepare_cached("delete from card_tags where card_id=?1")
        .map_err(db_err)?
        .execute([id])
        .map_err(db_err)?;
    let mut insert = conn
        .prepare_cached("insert into card_tags values (?1,?2,?3)")
        .map_err(db_err)?;
    for (field, entry) in entries {
        if let (Some(key), Some(name)) = (field.strip_prefix("tag:"), entry.value.as_str()) {
            insert.execute(params![id, key, name]).map_err(db_err)?;
        }
    }
    Ok(())
}

pub(crate) fn project_module(conn: &Connection, module: &str) -> CommandResult<()> {
    let mut stmt = conn
        .prepare(
            "select id from cards where module_id=?1 and exists (
             select 1 from card_state_entries where card_id=cards.id
         )",
        )
        .map_err(db_err)?;
    let ids = stmt
        .query_map([module], |r| r.get::<_, String>(0))
        .map_err(db_err)?;
    for id in ids {
        project(conn, &id.map_err(db_err)?)?;
    }
    Ok(())
}

fn live_lineage(conn: &Connection, id: &str) -> CommandResult<Option<bool>> {
    conn.prepare_cached(
        "select exists(select 1 from card_move_ends where card_id=?1)
         from cards where id=?1 and deleted_at is null",
    )
    .map_err(db_err)?
    .query_row([id], |row| row.get(0))
    .optional()
    .map_err(db_err)
}

fn require_live(conn: &Connection, id: &str) -> CommandResult<()> {
    if live_lineage(conn, id)?.is_some() {
        Ok(())
    } else {
        Err("The card no longer exists".into())
    }
}

fn edit_values(
    edit: &Edit,
    previous: &Entries,
    distribution: u64,
) -> CommandResult<Vec<(String, Value)>> {
    let one = |field: &str, value| Ok(vec![(field.into(), value)]);
    match edit {
        Edit::Suspended(v) => one("suspended", json!(v)),
        Edit::BuriedUntil(v) => one("buriedUntil", json!(v)),
        Edit::Flag(v) => one("flag", json!(v)),
        Edit::AnkiSource(source) => one("ankiSource", json!(source)),
        Edit::ResetAt(v) => one("resetAt", json!(v)),
        Edit::DueOverride(v) => one("dueOverride", json!(v)),
        Edit::DueRange(range) => {
            if range.dates.is_empty() || range.dates.len() > 36_501 {
                return Err("Invalid due range".into());
            }
            let due = range.dates[(distribution % range.dates.len() as u64) as usize];
            one(
                "dueOverride",
                json!(DueOverride {
                    due,
                    set_at: range.set_at
                }),
            )
        }
        Edit::Tags(tags) => {
            let mut values = BTreeMap::new();
            if tags.clear {
                values.extend(
                    previous
                        .keys()
                        .filter(|key| key.starts_with("tag:"))
                        .map(|key| (key.clone(), Value::Null)),
                );
            }
            for name in &tags.remove {
                values.insert(format!("tag:{}", tag_key(name)), Value::Null);
            }
            for name in &tags.add {
                let key = format!("tag:{}", tag_key(name));
                let name = previous
                    .get(&key)
                    .and_then(|entry| entry.value.as_str())
                    .unwrap_or(name.trim());
                values.insert(key, json!(name));
            }
            Ok(values.into_iter().collect())
        }
    }
}

type Writes = BTreeMap<u8, Vec<(String, String, Entry)>>;

#[derive(Default)]
struct WriteBatch {
    writes: Writes,
    token: UndoToken,
    plain: BTreeMap<String, (Entries, bool)>,
}

impl WriteBatch {
    fn stage(
        &mut self,
        id: &str,
        field: String,
        value: Value,
        previous: Option<&Entry>,
        restore_origin: Option<String>,
    ) -> CommandResult<()> {
        if !valid_field(&field, &value) && !(field == "suspended" && value.is_null()) {
            return Err(format!("Invalid card state for {field}"));
        }
        let value = if field == "suspended" && value.is_null() {
            json!(false)
        } else {
            value
        };
        let prior = previous.map_or(&Value::Null, |entry| &entry.value);
        if *prior == value && restore_origin.is_none() {
            return Ok(());
        }
        let version = next_version(previous.map(|entry| entry.version.as_str()))?;
        let origin = restore_origin.unwrap_or_else(|| version.clone());
        self.token.0.push(Change {
            card_id: id.into(),
            field: field.clone(),
            expected_origin: origin.clone(),
            previous: previous.cloned(),
        });
        self.writes.entry(shard(id)).or_default().push((
            id.into(),
            field,
            Entry {
                version,
                origin,
                value,
            },
        ));
        Ok(())
    }

    fn commit(mut self, conn: &Connection) -> CommandResult<UndoToken> {
        let synced = sync::is_enabled(conn)?;
        let mut changed = BTreeSet::new();
        let mut plain_changed = BTreeSet::new();
        for (bucket, rows) in self.writes {
            let mut updates = Vec::new();
            for (id, field, entry) in rows {
                if !store(conn, bucket, &id, &field, &entry)? {
                    continue;
                }
                if synced {
                    updates.push(Ok(wire_entry(&id, &field, &entry)));
                }
                if let Some((entries, rewrite_tags)) = self.plain.get_mut(&id) {
                    *rewrite_tags |= field.starts_with("tag:");
                    entries.insert(field, entry);
                    plain_changed.insert(id);
                } else {
                    changed.insert(id);
                }
            }
            if synced {
                sync::queue_register_updates(conn, &doc_name(bucket), MAP, updates)?;
            }
        }
        for id in &changed {
            crate::card_moves::materialize_metadata(conn, id)?;
        }
        for id in &plain_changed {
            let (entries, rewrite_tags) = &self.plain[id];
            project_entries(conn, id, entries, *rewrite_tags)?;
        }
        Ok(self.token)
    }
}

pub(crate) fn schedule_revision(conn: &Connection, id: &str) -> CommandResult<ScheduleRevision> {
    Ok(conn
        .query_row(
            "select reset_revision,override_revision from card_metadata where card_id=?1",
            [id],
            |row| {
                Ok(ScheduleRevision {
                    reset: row.get(0)?,
                    due_override: row.get(1)?,
                })
            },
        )
        .optional()
        .map_err(db_err)?
        .unwrap_or_default())
}

pub(crate) fn acknowledge(
    conn: &Connection,
    id: &str,
    revision: ScheduleRevision,
) -> CommandResult<UndoToken> {
    if revision.is_empty() {
        return Ok(UndoToken::default());
    }
    let review = uuid::Uuid::new_v4().simple();
    let mut batch = WriteBatch::default();
    for revision in [revision.reset, revision.due_override]
        .into_iter()
        .flatten()
    {
        batch.stage(
            id,
            format!("ack:{revision}:{review}"),
            json!(true),
            None,
            None,
        )?;
    }
    batch.commit(conn)
}

pub(crate) fn edit_in(
    conn: &Connection,
    ids: &[String],
    edits: &[Edit],
) -> CommandResult<UndoToken> {
    edit_each_in(
        conn,
        ids.iter()
            .collect::<BTreeSet<_>>()
            .into_iter()
            .map(|id| (id.as_str(), edits)),
    )
}

pub(crate) fn edit_each_in<'a>(
    conn: &Connection,
    edits_by_card: impl IntoIterator<Item = (&'a str, &'a [Edit])>,
) -> CommandResult<UndoToken> {
    let mut batch = WriteBatch::default();
    let distribution = RandomState::new();
    for (id, edits) in edits_by_card {
        let moved = live_lineage(conn, id)?.ok_or("The card no longer exists")?;
        let prior = if moved {
            lineage_entries(conn, id)?
        } else {
            entries(conn, &[id.to_owned()])?
        };
        let mut fields = BTreeMap::new();
        for edit in edits {
            fields.extend(edit_values(edit, &prior, distribution.hash_one(id))?);
        }
        for (field, value) in fields {
            let previous = prior.get(&field);
            batch.stage(id, field, value, previous, None)?;
        }
        if !moved {
            batch.plain.insert(id.to_owned(), (prior, false));
        }
    }
    batch.commit(conn)
}

pub fn edit(db: &Db, ids: Vec<String>, edits: Vec<Edit>) -> CommandResult<UndoToken> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let token = edit_in(&tx, &ids, &edits)?;
    tx.commit().map_err(db_err)?;
    Ok(token)
}

pub(crate) enum RevertError {
    Superseded,
    Storage(String),
}

impl From<String> for RevertError {
    fn from(message: String) -> Self {
        Self::Storage(message)
    }
}

impl From<RevertError> for String {
    fn from(error: RevertError) -> Self {
        match error {
            RevertError::Superseded => "Card state changed elsewhere; reload before undoing".into(),
            RevertError::Storage(message) => message,
        }
    }
}

pub(crate) fn revert_in(
    conn: &Connection,
    token: &UndoToken,
    strict: bool,
) -> Result<UndoToken, RevertError> {
    let mut batch = WriteBatch::default();
    for change in &token.0 {
        let Some(moved) = live_lineage(conn, &change.card_id)? else {
            if strict {
                return Err(RevertError::Storage("The card no longer exists".into()));
            }
            continue;
        };
        let found = if moved {
            lineage_entries(conn, &change.card_id)?
        } else {
            entries(conn, std::slice::from_ref(&change.card_id))?
        };
        let prior = found.get(&change.field);
        if prior.is_none_or(|entry| entry.origin != change.expected_origin) {
            if strict {
                return Err(RevertError::Superseded);
            }
            continue;
        }
        let (value, origin) = change
            .previous
            .as_ref()
            .map_or((Value::Null, String::new()), |entry| {
                (entry.value.clone(), entry.origin.clone())
            });
        batch.stage(
            &change.card_id,
            change.field.clone(),
            value,
            prior,
            Some(origin),
        )?;
        if !moved {
            batch.plain.insert(change.card_id.clone(), (found, false));
        }
    }
    Ok(batch.commit(conn)?)
}

pub fn revert(db: &Db, token: UndoToken, allow_partial: bool) -> CommandResult<Option<UndoToken>> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let inverse = match revert_in(&tx, &token, !allow_partial) {
        Ok(inverse) => inverse,
        Err(RevertError::Superseded) => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    tx.commit().map_err(db_err)?;
    Ok(Some(inverse))
}

#[derive(Serialize)]
pub struct BrowserReceipt {
    id: String,
    changes: usize,
}

// Cards history is local to this app session. Large receipts stay out of the
// webview bridge and only the latest 100,000 field changes are retained.
pub(crate) type BrowserReceipts = VecDeque<(String, UndoToken)>;

pub fn edit_browser(
    db: &Db,
    ids: Vec<String>,
    edits: Vec<Edit>,
    discard: Vec<String>,
) -> CommandResult<Option<BrowserReceipt>> {
    let mut conn = db.lock()?;
    let mut history = db.card_browser_receipts.lock().map_err(db_err)?;
    let tx = conn.transaction().map_err(db_err)?;
    let token = edit_in(&tx, &ids, &edits)?;
    tx.commit().map_err(db_err)?;
    if token.is_empty() {
        return Ok(None);
    }
    let id = uuid::Uuid::new_v4().simple().to_string();
    let changes = token.0.len();
    history.retain(|(id, _)| !discard.contains(id));
    let mut total: usize = history.iter().map(|(_, token)| token.0.len()).sum();
    while total + changes > 100_000 {
        let Some((_, old)) = history.pop_front() else {
            break;
        };
        total -= old.0.len();
    }
    history.push_back((id.clone(), token));
    Ok(Some(BrowserReceipt { id, changes }))
}

pub fn revert_browser(db: &Db, id: String) -> CommandResult<BrowserReceipt> {
    let mut conn = db.lock()?;
    let mut history = db.card_browser_receipts.lock().map_err(db_err)?;
    let Some(index) = history.iter().position(|(key, _)| key == &id) else {
        return Ok(BrowserReceipt { id, changes: 0 });
    };
    let tx = conn.transaction().map_err(db_err)?;
    let inverse = revert_in(&tx, &history[index].1, false)?;
    tx.commit().map_err(db_err)?;
    history.remove(index);
    let changes = inverse.0.len();
    let id = uuid::Uuid::new_v4().simple().to_string();
    if changes > 0 {
        history.push_back((id.clone(), inverse));
    }
    Ok(BrowserReceipt { id, changes })
}

pub fn copy_tags(db: &Db, copies: BTreeMap<String, String>) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let mut batch = WriteBatch::default();
    for (from, to) in copies {
        if from == to {
            continue;
        }
        require_live(&tx, &to)?;
        let target = lineage_entries(&tx, &to)?;
        for (field, entry) in lineage_entries(&tx, &from)? {
            if field.starts_with("tag:") && !entry.value.is_null() && !target.contains_key(&field) {
                batch.stage(&to, field, entry.value, None, None)?;
            }
        }
    }
    batch.commit(&tx)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}
