use std::collections::BTreeMap;

use crate::local_time::Local;
use chrono::{Days, NaiveDate, TimeDelta, TimeZone, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use yrs::Doc;

use crate::{card_state, db_err, sync, CommandResult, Db};

const MAP: &str = "study_options";
pub(crate) const DOC: &str = "r-study-options";

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NewCardOrder {
    #[default]
    Created,
    Random,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LeechAction {
    #[default]
    Off,
    Tag,
    TagAndSuspend,
}

#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StudyOptions {
    pub new_per_day: Option<u32>,
    pub reviews_per_day: Option<u32>,
    pub bury_siblings: bool,
    pub desired_retention: f64,
    pub new_card_order: NewCardOrder,
    pub max_interval: u32,
    pub leech_threshold: u32,
    pub leech_action: LeechAction,
}

impl Default for StudyOptions {
    fn default() -> Self {
        Self {
            new_per_day: None,
            reviews_per_day: None,
            bury_siblings: false,
            desired_retention: 0.9,
            new_card_order: NewCardOrder::Created,
            max_interval: 36_500,
            leech_threshold: 8,
            leech_action: LeechAction::Off,
        }
    }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GlobalOptions {
    #[serde(flatten)]
    pub study: StudyOptions,
    pub day_start_hour: u32,
    pub whole_day_at_once: bool,
}

#[derive(Serialize)]
pub struct OptionsResponse {
    global: GlobalOptions,
    overrides: BTreeMap<String, BTreeMap<String, Value>>,
}

type Fields = BTreeMap<String, Value>;

struct Settings {
    global: GlobalOptions,
    overrides: BTreeMap<String, Fields>,
    extensions: BTreeMap<String, Vec<(String, u32)>>,
}

fn valid_option(scope: &str, key: &str, value: &Value) -> bool {
    if key.starts_with("extra:") {
        return value
            .as_u64()
            .is_some_and(|n| (1..=u32::MAX.into()).contains(&n));
    }
    if value.as_str() == Some("inherit") && !scope.is_empty() {
        return valid_option("", key, &default_value(key))
            && !matches!(key, "dayStartHour" | "wholeDayAtOnce");
    }
    match key {
        "newPerDay" | "reviewsPerDay" => {
            value.is_null() || value.as_u64().is_some_and(|n| n <= u32::MAX.into())
        }
        "burySiblings" => value.is_boolean(),
        "desiredRetention" => value.as_f64().is_some_and(|n| (0.70..=0.97).contains(&n)),
        "newCardOrder" => matches!(value.as_str(), Some("created" | "random")),
        "maxInterval" | "leechThreshold" => {
            value.as_u64().is_some_and(|n| (1..=36_500).contains(&n))
        }
        "leechAction" => matches!(value.as_str(), Some("off" | "tag" | "tagAndSuspend")),
        "dayStartHour" => scope.is_empty() && value.as_u64().is_some_and(|n| n < 24),
        "wholeDayAtOnce" => scope.is_empty() && value.is_boolean(),
        _ => false,
    }
}

fn default_value(key: &str) -> Value {
    json!(GlobalOptions::default())[key].clone()
}

impl Settings {
    fn read(conn: &Connection) -> CommandResult<Self> {
        let mut stmt = conn
            .prepare_cached("select scope,field,value from study_options order by scope")
            .map_err(db_err)?;
        let mut rows = stmt.query([]).map_err(db_err)?;
        let mut global = GlobalOptions::default();
        let mut overrides: BTreeMap<String, Fields> = BTreeMap::new();
        let mut extensions: BTreeMap<String, Vec<(String, u32)>> = BTreeMap::new();
        let mut study = json!(global.study);
        while let Some(row) = rows.next().map_err(db_err)? {
            let scope: String = row.get(0).map_err(db_err)?;
            let field: String = row.get(1).map_err(db_err)?;
            let text: String = row.get(2).map_err(db_err)?;
            let Ok(value) = serde_json::from_str::<Value>(&text) else {
                continue;
            };
            if let Some((date, _)) = field.strip_prefix("extra:").and_then(|v| v.split_once(':')) {
                if let Some(n) = value.as_u64() {
                    extensions
                        .entry(scope)
                        .or_default()
                        .push((date.into(), n as u32));
                }
            } else if scope.is_empty() {
                match field.as_str() {
                    "dayStartHour" => global.day_start_hour = value.as_u64().unwrap_or(0) as u32,
                    "wholeDayAtOnce" => global.whole_day_at_once = value.as_bool().unwrap_or(false),
                    _ => study[&field] = value,
                }
            } else if value.as_str() != Some("inherit") {
                overrides.entry(scope).or_default().insert(field, value);
            }
        }
        global.study = serde_json::from_value(study).map_err(db_err)?;
        Ok(Self {
            global,
            overrides,
            extensions,
        })
    }

    fn has_limits(&self) -> bool {
        self.global.study.new_per_day.is_some()
            || self.global.study.reviews_per_day.is_some()
            || self.overrides.values().any(|fields| {
                ["newPerDay", "reviewsPerDay"]
                    .iter()
                    .any(|field| fields.get(*field).is_some_and(Value::is_u64))
            })
    }

    fn for_module(&self, module: &str) -> CommandResult<StudyOptions> {
        let Some(fields) = self.overrides.get(module) else {
            return Ok(self.global.study.clone());
        };
        let mut value = json!(self.global.study);
        for (field, option) in fields {
            value[field] = option.clone();
        }
        serde_json::from_value(value).map_err(db_err)
    }

    fn extra(&self, scope: &str, day: &StudyDay) -> i64 {
        let label = day.date.to_string();
        self.extensions
            .get(scope)
            .into_iter()
            .flatten()
            .filter(|(date, _)| *date == label)
            .map(|(_, n)| i64::from(*n))
            .sum()
    }
}

fn store_option(
    conn: &Connection,
    scope: &str,
    field: &str,
    value: &str,
    version: &str,
) -> CommandResult<bool> {
    Ok(conn
        .execute(
            "insert into study_options(scope,field,value,version) values (?1,?2,?3,?4)
         on conflict(scope,field) do update set value=excluded.value, version=excluded.version
         where version<excluded.version",
            params![scope, field, value, version],
        )
        .map_err(db_err)?
        > 0)
}

pub(crate) fn apply_options(conn: &Connection, doc: &Doc) -> CommandResult<bool> {
    let mut changed = false;
    for (key, text) in sync::string_entries(doc, MAP) {
        let Ok((scope, field, version)) = serde_json::from_str::<(String, String, String)>(&key)
        else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        if card_state::valid_version(&version) && valid_option(&scope, &field, &value) {
            changed |= store_option(conn, &scope, &field, &text, &version)?;
        }
    }
    Ok(changed)
}

fn option_rows(conn: &Connection) -> CommandResult<rusqlite::CachedStatement<'_>> {
    conn.prepare_cached("select scope,field,version,value from study_options")
        .map_err(db_err)
}

fn wire_row(row: &rusqlite::Row) -> rusqlite::Result<(String, String)> {
    let scope: String = row.get(0)?;
    let field: String = row.get(1)?;
    let version: String = row.get(2)?;
    Ok((json!([scope, field, version]).to_string(), row.get(3)?))
}

pub(crate) fn seed_options(conn: &Connection) -> CommandResult<()> {
    let mut stmt = option_rows(conn)?;
    let rows = stmt.query_map([], wire_row).map_err(db_err)?;
    sync::queue_register_updates(conn, DOC, MAP, rows.map(|row| row.map_err(db_err)))
}

pub(crate) fn snapshot(conn: &Connection) -> CommandResult<Vec<u8>> {
    let mut stmt = option_rows(conn)?;
    let rows = stmt
        .query_map([], wire_row)
        .map_err(db_err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(db_err)?;
    Ok(sync::register_update(MAP, rows))
}

fn option_version(conn: &Connection, scope: &str, field: &str) -> CommandResult<Option<String>> {
    conn.query_row(
        "select version from study_options where scope=?1 and field=?2",
        params![scope, field],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_err)
}

pub(crate) fn save(
    conn: &Connection,
    scope: &str,
    fields: Fields,
) -> CommandResult<BTreeMap<String, String>> {
    let mut revisions = BTreeMap::new();
    let mut update = Vec::new();
    for (field, value) in fields {
        if !valid_option(scope, &field, &value) {
            return Err(format!("Invalid study option {field}"));
        }
        let value = value.to_string();
        // An explicit write supersedes an earlier choice even when the value matches.
        let prior = option_version(conn, scope, &field)?;
        let version = card_state::next_version(prior.as_deref())?;
        store_option(conn, scope, &field, &value, &version)?;
        update.push((json!([scope, field, version]).to_string(), value));
        revisions.insert(field, version);
    }
    if !update.is_empty() && sync::is_enabled(conn)? {
        sync::queue_register_updates(conn, DOC, MAP, update.into_iter().map(Ok))?;
    }
    Ok(revisions)
}

pub fn get(db: &Db) -> CommandResult<OptionsResponse> {
    let conn = db.lock()?;
    let settings = Settings::read(&conn)?;
    Ok(OptionsResponse {
        global: settings.global,
        overrides: settings.overrides,
    })
}

pub fn set(
    db: &Db,
    module_id: Option<String>,
    patch: Fields,
    inherit: Vec<String>,
) -> CommandResult<()> {
    let mut fields = patch;
    for field in inherit {
        fields.insert(field, json!("inherit"));
    }
    if fields.keys().any(|key| key.starts_with("extra:")) {
        return Err("Invalid study option".into());
    }
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    save(&tx, module_id.as_deref().unwrap_or_default(), fields)?;
    tx.commit().map_err(db_err)
}

fn anki_defaults() -> Fields {
    BTreeMap::from([
        ("newPerDay".into(), json!(20)),
        ("reviewsPerDay".into(), json!(200)),
        ("dayStartHour".into(), json!(4)),
        ("wholeDayAtOnce".into(), json!(true)),
        ("burySiblings".into(), json!(true)),
        ("leechAction".into(), json!("tag")),
    ])
}

#[derive(Serialize, Deserialize)]
pub struct AnkiDefaultUndo {
    previous: Value,
    revision: String,
}

pub type AnkiDefaultsUndo = BTreeMap<String, AnkiDefaultUndo>;

pub fn apply_anki_defaults(db: &Db) -> CommandResult<AnkiDefaultsUndo> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let previous = apply_anki_defaults_in(&tx)?;
    tx.commit().map_err(db_err)?;
    Ok(previous)
}

pub(crate) fn apply_anki_defaults_in(conn: &Connection) -> CommandResult<AnkiDefaultsUndo> {
    let before = json!(Settings::read(conn)?.global);
    let mut patch = anki_defaults();
    patch.retain(|key, value| before[key] != *value);
    let revisions = save(conn, "", patch)?;
    Ok(revisions
        .into_iter()
        .map(|(key, revision)| {
            let previous = before[&key].clone();
            (key, AnkiDefaultUndo { previous, revision })
        })
        .collect())
}

pub fn undo_anki_defaults(db: &Db, previous: AnkiDefaultsUndo) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let preset = anki_defaults();
    let mut patch = Fields::new();
    for (field, change) in previous {
        if preset.contains_key(&field)
            && option_version(&tx, "", &field)?.as_deref() == Some(&change.revision)
        {
            patch.insert(field, change.previous);
        }
    }
    save(&tx, "", patch)?;
    tx.commit().map_err(db_err)
}

pub fn extend_new(db: &Db, module_id: Option<String>, count: u32, now: i64) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let day = study_day(&tx, now)?;
    save_extension(&tx, module_id.as_deref(), count, &day)?;
    tx.commit().map_err(db_err)
}

pub(crate) fn save_extension(
    conn: &Connection,
    module: Option<&str>,
    count: u32,
    day: &StudyDay,
) -> CommandResult<()> {
    let key = format!("extra:{}:{}", day.date, uuid::Uuid::new_v4());
    save(
        conn,
        module.unwrap_or_default(),
        BTreeMap::from([(key, json!(count))]),
    )
    .map(|_| ())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct StudyDay {
    #[serde(skip)]
    pub(crate) date: NaiveDate,
    pub label: String,
    hour: u32,
    pub start: i64,
    pub end: i64,
}

impl StudyDay {
    pub(crate) fn offset_boundary(&self, days: i64) -> CommandResult<i64> {
        let date = if days < 0 {
            self.date.checked_sub_days(Days::new(days.unsigned_abs()))
        } else {
            self.date.checked_add_days(Days::new(days as u64))
        }
        .ok_or("Invalid due range")?;
        day_boundary(date, self.hour)
    }
}

pub(crate) fn day_boundary(date: NaiveDate, hour: u32) -> CommandResult<i64> {
    let wall = date.and_hms_opt(hour, 0, 0).ok_or("Invalid study day")?;
    // A selected hour can be skipped when clocks go forward. Start at the
    // first valid local minute. During a fold use the first occurrence.
    for minutes in 0..24 * 60 {
        let wall = wall
            .checked_add_signed(TimeDelta::minutes(minutes))
            .ok_or("Invalid local study day")?;
        match Local.from_local_datetime(&wall) {
            chrono::MappedLocalTime::Single(at) => return Ok(at.timestamp_millis()),
            chrono::MappedLocalTime::Ambiguous(a, b) => {
                return Ok(a.timestamp_millis().min(b.timestamp_millis()));
            }
            chrono::MappedLocalTime::None => {}
        }
    }
    Err("Invalid local study day".into())
}

pub(crate) fn study_date(
    time: chrono::DateTime<Local>,
    hour: u32,
) -> CommandResult<(NaiveDate, i64)> {
    let mut date = time.date_naive();
    let mut start = day_boundary(date, hour)?;
    if time.timestamp_millis() < start {
        date = date.pred_opt().ok_or("Invalid study day")?;
        start = day_boundary(date, hour)?;
    }
    Ok((date, start))
}

pub(crate) fn day_at(now: i64, hour: u32) -> CommandResult<StudyDay> {
    let time = Local
        .timestamp_millis_opt(now)
        .single()
        .ok_or("Invalid study time")?;
    let (date, start) = study_date(time, hour)?;
    let end = day_boundary(date.succ_opt().ok_or("Invalid study day")?, hour)?;
    Ok(StudyDay {
        date,
        label: date.to_string(),
        hour,
        start,
        end,
    })
}

pub(crate) fn study_day(conn: &Connection, now: i64) -> CommandResult<StudyDay> {
    day_at(now, Settings::read(conn)?.global.day_start_hour)
}

pub fn current_day(db: &Db, now: i64) -> CommandResult<StudyDay> {
    study_day(&*db.lock()?, now)
}

#[derive(Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum DueDate {
    Absolute { date: String },
    Relative { from: u32, to: u32 },
}

pub fn due_times(db: &Db, value: DueDate, now: i64) -> CommandResult<Vec<i64>> {
    let day = current_day(db, now)?;
    match value {
        DueDate::Absolute { date } => {
            let date = NaiveDate::parse_from_str(&date, "%Y-%m-%d").map_err(db_err)?;
            Ok(vec![day_boundary(date, day.hour)?])
        }
        DueDate::Relative { from, to } if from <= to && to <= 36_500 => (from..=to)
            .map(|offset| day.offset_boundary(i64::from(offset)))
            .collect(),
        DueDate::Relative { .. } => Err("Invalid due range".into()),
    }
}

pub(crate) fn day_start_hour(conn: &Connection) -> CommandResult<u32> {
    Ok(Settings::read(conn)?.global.day_start_hour)
}

#[derive(Clone, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Selection {
    tag: Vec<String>,
    flag: Option<u8>,
    module_ids: Vec<String>,
    card_ids: Option<Vec<String>>,
    section: Option<Vec<String>>,
    forgotten_days: Option<u32>,
    due_within_days: Option<u32>,
    due_ahead_days: Option<u32>,
    random: bool,
}

impl Selection {
    pub(crate) fn filter_sql(
        &self,
        now: i64,
        day: &StudyDay,
    ) -> CommandResult<(String, Vec<rusqlite::types::Value>)> {
        let mut sql = String::new();
        let mut args = Vec::new();
        add_filter(
            &mut sql,
            &mut args,
            self.flag.map(i64::from),
            " and c.flag=?",
        );
        if let Some(ids) = &self.card_ids {
            sql.push_str(" and c.id in (select value from json_each(?))");
            args.push(json!(ids).to_string().into());
        }
        add_section_filter(&mut sql, &mut args, self.section.as_deref());
        if !self.module_ids.is_empty() {
            sql.push_str(" and c.module_id in (select value from json_each(?))");
            args.push(json!(self.module_ids).to_string().into());
        }
        if !self.tag.is_empty() {
            sql.push_str(
                " and exists (select 1 from card_tags t join json_each(?) q
                on t.tag_key=q.value or (t.tag_key>=q.value||'::' and t.tag_key<q.value||':;')
                where t.card_id=c.id)",
            );
            args.push(
                json!(self
                    .tag
                    .iter()
                    .map(|tag| crate::card_state::tag_key(tag))
                    .collect::<Vec<_>>())
                .to_string()
                .into(),
            );
        }
        let hour = day.hour;
        if let Some(days) = self.forgotten_days {
            let date = day
                .date
                .checked_sub_days(Days::new(u64::from(days.saturating_sub(1))))
                .ok_or("Invalid forgotten range")?;
            sql.push_str(" and exists (select 1 from review_log l where l.card_id=c.id and l.rating=1 and l.review_time>=? and l.review_time<=?)");
            args.push(day_boundary(date, hour)?.into());
            args.push(now.into());
        }
        if let Some(days) = self.due_within_days {
            let date = day
                .date
                .checked_add_days(Days::new(u64::from(days)))
                .ok_or("Invalid due range")?;
            sql.push_str(" and c.due_at<?");
            args.push(day_boundary(date, hour)?.into());
        }
        if let Some(days) = self.due_ahead_days {
            sql.push_str(" and c.state=2 and c.due_at>=? and c.due_at<?");
            args.push(day.end.into());
            args.push(day.offset_boundary(i64::from(days) + 1)?.into());
        }
        Ok((sql, args))
    }
}

// Compare each title at its array position, including quotes, slashes and
// other characters that have meaning in a SQL or JSON path.
pub(crate) fn add_section_filter(
    sql: &mut String,
    args: &mut Vec<rusqlite::types::Value>,
    section: Option<&[String]>,
) {
    for (depth, title) in section.unwrap_or_default().iter().enumerate() {
        sql.push_str(" and json_extract(c.section, ?) is ?");
        args.push(format!("$[{depth}]").into());
        args.push(title.clone().into());
    }
}

pub(crate) fn add_filter<T: Into<rusqlite::types::Value>>(
    sql: &mut String,
    args: &mut Vec<rusqlite::types::Value>,
    value: Option<T>,
    expression: &str,
) {
    if let Some(value) = value {
        sql.push_str(expression);
        args.push(value.into());
    }
}

#[derive(Debug, Clone)]
pub(crate) struct Candidate {
    pub section: Vec<String>,
    pub id: String,
    pub module: String,
    pub kind: i64,
    pub due: i64,
    pub available: i64,
    pub created: i64,
    pub queue_due: i64,
    pub random_order: bool,
}

#[derive(Default)]
struct Used {
    new: i64,
    reviews: i64,
}

fn used_today(conn: &Connection, day: &StudyDay) -> CommandResult<BTreeMap<String, Used>> {
    let mut stmt = conn
        .prepare_cached(
            "select c.module_id,
           sum(l.state=0),
           sum(l.state=2)
         from review_log l join cards c on c.id=l.card_id
         where l.review_time>=?1 and l.review_time<?2
         group by c.module_id",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![day.start, day.end], |r| {
            Ok((
                r.get(0)?,
                Used {
                    new: r.get(1)?,
                    reviews: r.get(2)?,
                },
            ))
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

fn remaining(limit: Option<u32>, used: i64, extra: i64) -> i64 {
    limit.map_or(i64::MAX, |limit| (i64::from(limit) + extra - used).max(0))
}

pub(crate) struct Policy {
    settings: Settings,
    pub day: StudyDay,
    used: BTreeMap<String, Used>,
}

impl Policy {
    pub(crate) fn read(conn: &Connection, now: i64) -> CommandResult<Self> {
        let settings = Settings::read(conn)?;
        let day = day_at(now, settings.global.day_start_hour)?;
        let used = if settings.has_limits() {
            used_today(conn, &day)?
        } else {
            BTreeMap::new()
        };
        Ok(Self {
            settings,
            day,
            used,
        })
    }

    pub(crate) fn simple_queue(&self) -> bool {
        !self.whole_day()
            && !self.has_limits()
            && matches!(
                self.settings.global.study.new_card_order,
                NewCardOrder::Created
            )
            && self
                .settings
                .overrides
                .values()
                .all(|fields| fields.get("newCardOrder").and_then(Value::as_str) != Some("random"))
    }

    pub(crate) fn whole_day(&self) -> bool {
        self.settings.global.whole_day_at_once
    }

    pub(crate) fn has_limits(&self) -> bool {
        self.settings.has_limits()
    }

    pub(crate) fn options(&self, module: &str) -> CommandResult<StudyOptions> {
        self.settings.for_module(module)
    }

    pub(crate) fn order(&self, cards: &mut [Candidate], now: i64, selected: Option<&Selection>) {
        let random = selected.is_some_and(|s| s.random);
        let seed = i64::from(chrono::Datelike::num_days_from_ce(&self.day.date));
        cards.sort_by_cached_key(|card| {
            if random {
                return (0, 0, random_key(seed, &card.id), 0, card.id.clone());
            }
            let priority = match card.kind {
                0 => 2,
                2 => 1,
                _ => 0,
            };
            let order = if card.kind == 0 && card.random_order {
                random_key(seed, &card.id)
            } else {
                0
            };
            (
                u8::from(card.queue_due > now) * 3 + priority,
                card.queue_due,
                order,
                card.created,
                card.id.clone(),
            )
        });
    }

    pub(crate) fn allocate(
        &self,
        cards: &[Candidate],
        all: bool,
        extra_new: u32,
    ) -> CommandResult<Vec<usize>> {
        if !self.has_limits() {
            return Ok((0..cards.len()).collect());
        }
        let global = &self.settings.global.study;
        let mut global_new = remaining(
            global.new_per_day,
            self.used.values().map(|used| used.new).sum(),
            self.settings.extra("", &self.day) + i64::from(if all { extra_new } else { 0 }),
        );
        let mut global_reviews = remaining(
            global.reviews_per_day,
            self.used.values().map(|used| used.reviews).sum(),
            0,
        );
        let mut per_module = BTreeMap::new();
        let mut kept = Vec::new();
        for (index, card) in cards.iter().enumerate() {
            if !matches!(card.kind, 0 | 2) {
                kept.push(index);
                continue;
            }
            if !per_module.contains_key(&card.module) {
                let options = self.options(&card.module)?;
                let overrides = self.settings.overrides.get(&card.module);
                let limit = |field, effective: Option<u32>| {
                    if all && overrides.is_none_or(|fields| !fields.contains_key(field)) {
                        None
                    } else {
                        effective
                    }
                };
                let used = self.used.get(&card.module);
                let extension = self.settings.extra(&card.module, &self.day)
                    + i64::from(if all { 0 } else { extra_new });
                per_module.insert(
                    card.module.clone(),
                    [
                        remaining(
                            limit("newPerDay", options.new_per_day),
                            used.map_or(0, |used| used.new),
                            extension,
                        ),
                        remaining(
                            limit("reviewsPerDay", options.reviews_per_day),
                            used.map_or(0, |used| used.reviews),
                            0,
                        ),
                    ],
                );
            }
            let allowance = per_module.get_mut(&card.module).unwrap();
            let (module, global) = if card.kind == 0 {
                (&mut allowance[0], &mut global_new)
            } else {
                (&mut allowance[1], &mut global_reviews)
            };
            if *module > 0 && (!all || *global > 0) {
                kept.push(index);
                *module -= 1;
                if all {
                    *global -= 1;
                }
            }
        }
        Ok(kept)
    }
}

fn random_key(seed: i64, id: &str) -> u64 {
    let mut hash = (seed as u64) ^ 0xcbf29ce484222325;
    for byte in id.bytes() {
        hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
    }
    hash ^ (hash >> 32)
}

pub(crate) fn now() -> i64 {
    Utc::now().timestamp_millis()
}

pub(crate) fn grade_options(
    conn: &Connection,
    module: &str,
    now: i64,
) -> CommandResult<(StudyOptions, StudyDay, bool)> {
    let settings = Settings::read(conn)?;
    Ok((
        settings.for_module(module)?,
        day_at(now, settings.global.day_start_hour)?,
        settings.has_limits()
            || settings.global.whole_day_at_once
            || matches!(
                settings.for_module(module)?.new_card_order,
                NewCardOrder::Random
            ),
    ))
}
