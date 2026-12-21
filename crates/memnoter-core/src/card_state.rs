use std::collections::{BTreeMap, BTreeSet};
use std::hash::{BuildHasher, RandomState};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use yrs::{Doc, Map, Transact};

use crate::{db_err, sync, CommandResult, Db};

pub(crate) const MAP: &str = "card_state";

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "create table if not exists card_state_entries (
            doc text not null, card_id text not null, field text not null,
            version text not null, origin text not null, value text not null,
            primary key(doc, card_id, field)
         ) without rowid;
         create index if not exists card_state_identity on card_state_entries(card_id, field, version);
         create table if not exists card_metadata (
            card_id text primary key references cards(id) on delete cascade,
            suspended integer not null, buried_until integer, flag integer not null,
            reset_at integer, override_due integer, override_set_at integer
         ) without rowid;
         create table if not exists card_tags (
            card_id text references cards(id) on delete cascade,
            tag_key text not null, name text not null, primary key(card_id, tag_key)
         ) without rowid;
         create index if not exists card_tags_by_tag on card_tags(tag_key, card_id);
         create index if not exists card_browse_module on cards(module_id, due_at, id) where deleted_at is null;
         create index if not exists card_browse_created on cards(created_at, id) where deleted_at is null;
         create index if not exists review_log_day on review_log(review_time, card_id, state);
         create index if not exists cards_siblings on cards(module_id, substr(id, 1, instr(id || ':', ':') - 1))
            where deleted_at is null;
         create table if not exists study_options (
            scope text not null, field text not null, value text not null,
            primary key(scope, field)
         ) without rowid;",
    ).map_err(db_err)?;
    let docs = conn
        .prepare("select doc from sync_docs where doc glob 'r-*'")
        .map_err(db_err)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for name in docs {
        apply_doc(conn, &name, &sync::load_doc(conn, &name)?)?;
    }
    let moves = conn
        .prepare("select op from card_moves")
        .map_err(db_err)?
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_err)?;
    for op in moves {
        let name = format!("{}{op}", crate::card_moves::PREFIX);
        if let Some(bytes) = crate::card_moves::snapshot(conn, &op)? {
            use yrs::{updates::decoder::Decode, Update};
            let doc = Doc::new();
            doc.transact_mut()
                .apply_update(Update::decode_v1(&bytes).map_err(db_err)?)
                .map_err(db_err)?;
            apply_doc(conn, &name, &doc)?;
        }
    }
    crate::study::apply_options(conn, &sync::load_vault(conn)?)?;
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

fn valid_field(field: &str, value: &Value) -> bool {
    if value.is_null() {
        return matches!(field, "buriedUntil" | "resetAt" | "dueOverride" | "flag")
            || field.starts_with("tag:");
    }
    match field {
        "suspended" => value.is_boolean(),
        "buriedUntil" | "resetAt" => value
            .as_i64()
            .is_some_and(|v| (0..=8_640_000_000_000_000).contains(&v)),
        "flag" => value.as_u64().is_some_and(|v| v <= 7),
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
    doc: &str,
    id: &str,
    field: &str,
    entry: &Entry,
) -> CommandResult<bool> {
    Ok(conn.execute(
        "insert into card_state_entries(doc, card_id, field, version, origin, value) values (?1, ?2, ?3, ?4, ?5, ?6)
         on conflict(doc,card_id,field) do update set version=excluded.version, origin=excluded.origin, value=excluded.value
         where version<>excluded.version or origin<>excluded.origin or value<>excluded.value",
        params![doc, id, field, entry.version, entry.origin, entry.value.to_string()],
    ).map_err(db_err)? > 0)
}

pub(crate) fn apply_doc(conn: &Connection, name: &str, doc: &Doc) -> CommandResult<bool> {
    let mut changed = BTreeSet::new();
    for (key, value) in sync::string_entries(doc, MAP) {
        let Ok((id, field)) = serde_json::from_str::<(String, String)>(&key) else {
            continue;
        };
        let Ok(entry) = serde_json::from_str::<Entry>(&value) else {
            continue;
        };
        if valid_field(&field, &entry.value) && store(conn, name, &id, &field, &entry)? {
            changed.insert(id);
        }
    }
    for id in &changed {
        crate::card_moves::materialize_metadata(conn, id)?;
    }
    Ok(!changed.is_empty())
}

pub(crate) fn seed_doc(conn: &Connection, name: &str, doc: &Doc) -> CommandResult<bool> {
    let mut stmt = conn
        .prepare(
            "select card_id, field, version, origin, value from card_state_entries where doc=?1",
        )
        .map_err(db_err)?;
    let mut rows = stmt.query([name]).map_err(db_err)?;
    let map = doc.get_or_insert_map(MAP);
    let mut txn = doc.transact_mut();
    let mut any = false;
    while let Some(row) = rows.next().map_err(db_err)? {
        let id: String = row.get(0).map_err(db_err)?;
        let field: String = row.get(1).map_err(db_err)?;
        let entry = read_entry(row, 2).map_err(db_err)?;
        map.insert(
            &mut txn,
            wire_key(&id, &field),
            serde_json::to_string(&entry).map_err(db_err)?,
        );
        any = true;
    }
    Ok(any)
}

fn read_entry(row: &rusqlite::Row, index: usize) -> rusqlite::Result<Entry> {
    let value: String = row.get(index + 2)?;
    Ok(Entry {
        version: row.get(index)?,
        origin: row.get(index + 1)?,
        value: serde_json::from_str(&value).unwrap_or(Value::Null),
    })
}

fn wire_key(id: &str, field: &str) -> String {
    json!([id, field]).to_string()
}

fn entries(conn: &Connection, ids: &[&str], lineage: bool) -> CommandResult<Entries> {
    let mut stmt = conn
        .prepare_cached(
            "select field, version, origin, value from card_state_entries
         where card_id=?1 and (?2 or doc not glob 'r-lineage-*')
         order by field, version desc, doc",
        )
        .map_err(db_err)?;
    let mut found = Entries::new();
    for id in ids {
        let rows = stmt
            .query_map(params![id, lineage], |r| {
                Ok((r.get::<_, String>(0)?, read_entry(r, 1)?))
            })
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

pub(crate) fn carried(conn: &Connection, card: &str) -> CommandResult<Vec<(String, String)>> {
    entries(conn, &[card], false)?
        .into_iter()
        .map(|(field, value)| {
            Ok((
                wire_key(card, &field),
                serde_json::to_string(&value).map_err(db_err)?,
            ))
        })
        .collect()
}

fn lineage_entries(conn: &Connection, id: &str) -> CommandResult<Entries> {
    let path = crate::card_moves::metadata_path(conn, id)?;
    entries(
        conn,
        &path.iter().map(String::as_str).collect::<Vec<_>>(),
        true,
    )
}

pub(crate) fn project(conn: &Connection, id: &str) -> CommandResult<()> {
    if !conn
        .query_row(
            "select exists(select 1 from cards where id=?1)",
            [id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(db_err)?
    {
        return Ok(());
    }
    let entries = lineage_entries(conn, id)?;
    if entries.is_empty() {
        conn.execute("delete from card_metadata where card_id=?1", [id])
            .map_err(db_err)?;
        conn.execute("delete from card_tags where card_id=?1", [id])
            .map_err(db_err)?;
        return Ok(());
    }
    let field = |name| entries.get(name).map_or(&Value::Null, |entry| &entry.value);
    let due = field("dueOverride");
    conn.execute(
        "insert into card_metadata values (?1,?2,?3,?4,?5,?6,?7)
         on conflict(card_id) do update set suspended=excluded.suspended, buried_until=excluded.buried_until,
           flag=excluded.flag, reset_at=excluded.reset_at, override_due=excluded.override_due,
           override_set_at=excluded.override_set_at",
        params![id, field("suspended").as_bool().unwrap_or(false), field("buriedUntil").as_i64(),
            field("flag").as_i64().unwrap_or(0), field("resetAt").as_i64(), due["due"].as_i64(), due["setAt"].as_i64()],
    ).map_err(db_err)?;
    conn.execute("delete from card_tags where card_id=?1", [id])
        .map_err(db_err)?;
    let mut insert = conn
        .prepare_cached("insert into card_tags values (?1,?2,?3)")
        .map_err(db_err)?;
    for (field, entry) in &entries {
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

fn live_module(conn: &Connection, id: &str) -> CommandResult<String> {
    conn.query_row(
        "select module_id from cards where id=?1 and deleted_at is null",
        [id],
        |r| r.get(0),
    )
    .optional()
    .map_err(db_err)?
    .ok_or_else(|| "The card no longer exists".into())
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

type Writes = BTreeMap<String, Vec<(String, String, Entry)>>;

#[derive(Default)]
struct WriteBatch {
    writes: Writes,
    token: UndoToken,
}

impl WriteBatch {
    fn stage(
        &mut self,
        id: &str,
        module: &str,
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
        let prior_clock = previous
            .and_then(|entry| entry.version.split_once(':')?.0.parse::<i64>().ok())
            .unwrap_or(0);
        let clock = Utc::now()
            .timestamp_millis()
            .max(prior_clock.saturating_add(1));
        let version = format!("{clock:019}:{}", uuid::Uuid::new_v4());
        let origin = restore_origin.unwrap_or_else(|| version.clone());
        self.token.0.push(Change {
            card_id: id.into(),
            field: field.clone(),
            expected_origin: origin.clone(),
            previous: previous.cloned(),
        });
        self.writes.entry(module.into()).or_default().push((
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

    fn commit(self, conn: &Connection) -> CommandResult<UndoToken> {
        let synced = sync::is_enabled(conn)?;
        let mut changed = BTreeSet::new();
        for (module, rows) in self.writes {
            let name = sync::review_doc_id(&module);
            let mut updates = Vec::new();
            for (id, field, entry) in rows {
                store(conn, &name, &id, &field, &entry)?;
                updates.push((
                    wire_key(&id, &field),
                    serde_json::to_string(&entry).map_err(db_err)?,
                ));
                changed.insert(id);
            }
            if synced {
                sync::write_map(conn, &name, MAP, updates)?;
            }
        }
        for id in &changed {
            project(conn, id)?;
            if crate::card_moves::involved(conn, id)? {
                crate::card_moves::fold(conn, id)?;
                crate::card_moves::materialize_metadata(conn, id)?;
            }
        }
        Ok(self.token)
    }
}

pub(crate) fn edit_in(
    conn: &Connection,
    ids: &[String],
    edits: &[Edit],
) -> CommandResult<UndoToken> {
    let mut batch = WriteBatch::default();
    let distribution = RandomState::new();
    for id in ids.iter().collect::<BTreeSet<_>>() {
        let module = live_module(conn, id)?;
        let prior = lineage_entries(conn, id)?;
        let mut fields = BTreeMap::new();
        for edit in edits {
            fields.extend(edit_values(edit, &prior, distribution.hash_one(id))?);
        }
        for (field, value) in fields {
            let previous = prior.get(&field);
            batch.stage(id, &module, field, value, previous, None)?;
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

pub(crate) fn revert_in(
    conn: &Connection,
    token: UndoToken,
    strict: bool,
) -> CommandResult<UndoToken> {
    let mut batch = WriteBatch::default();
    for change in token.0 {
        let Ok(module) = live_module(conn, &change.card_id) else {
            if strict {
                return Err("The card no longer exists".into());
            }
            continue;
        };
        let found = lineage_entries(conn, &change.card_id)?;
        let prior = found.get(&change.field);
        if prior.is_none_or(|entry| entry.origin != change.expected_origin) {
            if strict {
                return Err("Card state changed elsewhere; reload before undoing".into());
            }
            continue;
        }
        let (value, origin) = change
            .previous
            .map_or((Value::Null, String::new()), |entry| {
                (entry.value, entry.origin)
            });
        batch.stage(
            &change.card_id,
            &module,
            change.field,
            value,
            prior,
            Some(origin),
        )?;
    }
    batch.commit(conn)
}

pub fn revert(db: &Db, token: UndoToken) -> CommandResult<UndoToken> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let inverse = revert_in(&tx, token, true)?;
    tx.commit().map_err(db_err)?;
    Ok(inverse)
}

pub fn copy_tags(db: &Db, copies: BTreeMap<String, String>) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let mut batch = WriteBatch::default();
    for (from, to) in copies {
        if from == to {
            continue;
        }
        let module = live_module(&tx, &to)?;
        let target = lineage_entries(&tx, &to)?;
        for (field, entry) in lineage_entries(&tx, &from)? {
            if field.starts_with("tag:") && !entry.value.is_null() && !target.contains_key(&field) {
                batch.stage(&to, &module, field, entry.value, None, None)?;
            }
        }
    }
    batch.commit(&tx)?;
    tx.commit().map_err(db_err)?;
    Ok(())
}
