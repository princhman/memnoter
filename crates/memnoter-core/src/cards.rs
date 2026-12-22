// Flashcard storage. Cards are written in note text; the editor extracts them
// and syncs them here. Scheduling is computed in TypeScript with ts-fsrs, so
// this module only stores card content, the FSRS state and the review log.

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Result};

use super::{db_err, CommandResult, Db};
use crate::{card_state, study};
use std::collections::{BTreeMap, BTreeSet};

pub fn migrate_flashcards(conn: &Connection) -> CommandResult<()> {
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
    .map_err(db_err)?;

    if crate::db::ensure_column(conn, "cards", "section", "TEXT NOT NULL DEFAULT '[]'")? {
        conn.execute("delete from card_indexed_modules", [])
            .map_err(db_err)?;
    }
    Ok(())
}

#[derive(Debug, serde::Deserialize)]
pub struct CardContent {
    id: String,
    kind: String,
    front: serde_json::Value,
    back: serde_json::Value,
    #[serde(default)]
    section: Vec<String>,
}

pub(crate) const CARD_STATE_FIELDS: &[&str] = &[
    "due_at",
    "stability",
    "stability_fast",
    "difficulty",
    "scheduled_days",
    "learning_step",
    "state",
    "schedule_status",
    "last_review_at",
    "reps",
    "lapses",
    "fsrs_model",
];

// The scheduling fields shared by a stored card and a review log row.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FsrsState {
    due_at: i64,
    stability: f64,
    stability_fast: f64,
    difficulty: f64,
    scheduled_days: f64,
    learning_step: i64,
    state: i64,
    schedule_status: String,
    last_review_at: Option<i64>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    id: String,
    module_id: String,
    module_name: String,
    // Review availability is separate from the unchanged FSRS due date.
    available_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    queue_due_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stored_reps: Option<i64>,
    #[serde(skip_serializing_if = "card_state::ScheduleRevision::is_empty")]
    schedule_revision: card_state::ScheduleRevision,
    #[serde(skip_serializing_if = "Option::is_none")]
    study: Option<study::StudyOptions>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata: Option<card_state::CardMetadata>,
    section: Vec<String>,
    kind: String,
    front: serde_json::Value,
    back: serde_json::Value,
    #[serde(flatten)]
    fsrs: FsrsState,
    reps: i64,
    lapses: i64,
    fsrs_model: Option<String>,
}

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedCard {
    #[serde(flatten)]
    fsrs: FsrsState,
    reps: i64,
    lapses: i64,
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewLog {
    #[serde(flatten)]
    before: FsrsState,
    rating: i64,
    review_time: i64,
    duration_ms: Option<i64>,
    fsrs_model: String,
}

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DueCount {
    module_id: String,
    count: i64,
    // Split like Anki: never reviewed, in (re)learning steps, and graduated.
    new: i64,
    learning: i64,
    review: i64,
    // Not due yet, but due before the day ends, split the same way.
    later_new: i64,
    later_learning: i64,
    later_review: i64,
    #[serde(skip_serializing_if = "DailyLimit::empty")]
    daily_limit: DailyLimit,
}

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct DailyLimit {
    new: i64,
    review: i64,
}

impl DailyLimit {
    fn empty(&self) -> bool {
        self.new == 0 && self.review == 0
    }
}

// When a live card is next due and when it was last reviewed, for the info
// shown beside it in the note.
#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardSchedule {
    created_at: i64,
    id: String,
    due_at: i64,
    last_review_at: Option<i64>,
    state: i64,
    // Left out when unset, as most cards are.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    suspended: bool,
    #[serde(skip_serializing_if = "is_unflagged")]
    flag: u8,
}

fn is_unflagged(flag: &u8) -> bool {
    *flag == 0
}

fn json_text(value: &serde_json::Value) -> CommandResult<String> {
    serde_json::to_string(value).map_err(db_err)
}

// Upserts the module's cards and soft-deletes the ones no longer in its text.
// Content edits never touch the FSRS state, and a card that comes back (undo,
// or retyping the syntax) is restored with its history. Returns the ids that
// are live in another module (the block was copied between notes); the editor
// gives those blocks new ids instead of moving another note's card.
fn sync_module_cards(
    conn: &mut Connection,
    module_id: &str,
    cards: &[CardContent],
    update_id: Option<i64>,
    now: i64,
) -> CommandResult<Vec<String>> {
    let tx = conn.transaction().map_err(db_err)?;
    let conflicts = sync_module_cards_in(&tx, module_id, cards, update_id, now)?;
    tx.commit().map_err(db_err)?;
    Ok(conflicts)
}

pub(crate) fn sync_module_cards_in(
    tx: &rusqlite::Transaction,
    module_id: &str,
    cards: &[CardContent],
    update_id: Option<i64>,
    now: i64,
) -> CommandResult<Vec<String>> {
    // A final editor sync may arrive after the module was deleted.
    if !tx
        .query_row(
            "select exists(select 1 from modules where id = ?1)",
            [module_id],
            |row| row.get::<_, bool>(0),
        )
        .map_err(db_err)?
    {
        return Ok(Vec::new());
    }
    let mut conflicts = Vec::new();
    let mut unavailable = Vec::new();
    let snapshot = cards.iter().map(|card| card.id.as_str()).collect();
    {
        let mut upsert = tx
            .prepare(
                "insert into cards (id, module_id, kind, front, back, section, due_at, created_at, updated_at)
                 values (?1, ?2, ?3, ?4, ?5, ?7, ?6, ?6, ?6)
                 on conflict(id) do update set
                     updated_at = case
                         when cards.deleted_at is not null
                           or cards.module_id is not excluded.module_id
                           or cards.kind is not excluded.kind
                           or cards.front is not excluded.front
                           or cards.back is not excluded.back
                         then excluded.updated_at else cards.updated_at end,
                     module_id = excluded.module_id,
                     kind = excluded.kind,
                     front = excluded.front,
                     back = excluded.back,
                     section = excluded.section,
                     deleted_at = null
                 where cards.deleted_at is not null
                    or (cards.module_id = excluded.module_id and (
                           cards.kind is not excluded.kind
                        or cards.front is not excluded.front
                        or cards.back is not excluded.back
                        or cards.section is not excluded.section))",
            )
            .map_err(db_err)?;
        let mut live_elsewhere = tx
            .prepare("select exists(select 1 from cards where id = ?1 and module_id <> ?2 and deleted_at is null)")
            .map_err(db_err)?;
        for card in cards {
            if crate::card_moves::renews(tx, module_id, &card.id, &snapshot)? {
                conflicts.push(card.id.clone());
                continue;
            }
            if card.kind == "occlusion" {
                let front_id =
                    crate::files::assets::card_image(&card.kind, &card.front, &card.back);
                let exists = front_id.is_some()
                    && tx
                        .query_row(
                            "select exists(select 1 from files where id = ?1)",
                            [front_id],
                            |r| r.get::<_, bool>(0),
                        )
                        .map_err(db_err)?;
                if !exists {
                    unavailable.push(card.id.clone());
                    continue;
                }
            }
            let changed = upsert
                .execute(params![
                    card.id,
                    module_id,
                    card.kind,
                    json_text(&card.front)?,
                    json_text(&card.back)?,
                    now,
                    serde_json::to_string(&card.section).map_err(db_err)?
                ])
                .map_err(db_err)?;
            if changed == 0
                && live_elsewhere
                    .query_row(params![card.id, module_id], |row| row.get::<_, bool>(0))
                    .map_err(db_err)?
            {
                conflicts.push(card.id.clone());
            }
        }
    }
    let kept = serde_json::to_string(
        &cards
            .iter()
            .filter(|card| !conflicts.contains(&card.id) && !unavailable.contains(&card.id))
            .map(|card| card.id.as_str())
            .collect::<Vec<_>>(),
    )
    .map_err(db_err)?;
    tx.execute(
        "update cards set deleted_at = ?2, updated_at = ?2
         where module_id = ?1 and deleted_at is null
           and id not in (select value from json_each(?3))",
        params![module_id, now, kept],
    )
    .map_err(db_err)?;
    crate::search::invalidate_indexes(tx, module_id)?;
    if conflicts.is_empty() {
        tx.execute(
            "insert or ignore into card_indexed_modules (module_id) values (?1)",
            [module_id],
        )
        .map_err(db_err)?;
    }
    crate::card_moves::indexed(tx, module_id, update_id)?;
    // Cards first indexed here may have been reviewed on another device.
    crate::sync::apply_reviews(tx, module_id)?;
    Ok(conflicts)
}

fn json_column(text: String) -> serde_json::Value {
    serde_json::from_str(&text).unwrap_or_else(|error| {
        eprintln!("Malformed card content JSON (1 row): {error}");
        serde_json::Value::Null
    })
}

// A two-way sibling waits ten minutes after the other side's last review.
// Derived from card state so undo, synced reviews and reloads all agree, without
// changing either FSRS schedule or adding local burial state. Only exact basic
// forward/reverse pairs in the same note participate; clozes are independent.
const SIBLING_DELAY_MS: i64 = 10 * 60 * 1000;
const REVIEWED_SIBLING: &str = "c.kind='basic' and s.kind='basic'
    and s.module_id=c.module_id and s.deleted_at is null and s.last_review_at is not null
    and s.id=case
        when instr(c.id, ':')=0 then c.id||':reverse'
        when substr(c.id,-8)=':reverse' then substr(c.id,1,length(c.id)-8)
    end";
const SIDEBAR_OVERLAY: &str =
    "suspended or buried_until is not null or reset_revision is not null or override_revision is not null";

fn has_schedule_overlay(conn: &Connection) -> CommandResult<bool> {
    conn.prepare_cached(&format!(
        "select exists(select 1 from card_metadata where {SIDEBAR_OVERLAY})
             or exists(select 1 from study_options where field='burySiblings' and value='true')",
    ))
    .map_err(db_err)?
    .query_row([], |row| row.get(0))
    .map_err(db_err)
}

pub(crate) fn review_availability() -> String {
    review_availability_with_filter("")
}

fn review_availability_with_filter(filter: &str) -> String {
    format!(
        "with schedule_overlay as (
            select c.*, coalesce(meta.suspended,0) as suspended, meta.buried_until,
                coalesce(meta.flag,0) as flag, meta.reset_at, meta.override_due, meta.override_set_at,
                meta.reset_revision, meta.override_revision,
                (meta.reset_revision is not null) as reset,
                (meta.override_revision is not null) as override_active
            from cards c left join card_metadata meta on meta.card_id=c.id {filter}
        ), effective_cards as (
            select id,module_id,kind,front,back,section,created_at,deleted_at,
                suspended,buried_until,flag,reset_at,override_due,override_set_at,reps as stored_reps,
                reset_revision,override_revision,
                case when override_active then override_due when reset then reset_at else due_at end as due_at,
                case when reset then 0 else stability end as stability,
                case when reset then 0 else stability_fast end as stability_fast,
                case when reset then 0 else difficulty end as difficulty,
                case when reset then 0 else scheduled_days end as scheduled_days,
                case when reset then 0 else learning_step end as learning_step,
                case when reset then 0 else state end as state,
                case when reset then 'new' else schedule_status end as schedule_status,
                case when not reset then last_review_at end as last_review_at,
                case when reset then 0 else reps end as reps,
                case when reset then 0 else lapses end as lapses,
                case when not reset then fsrs_model end as fsrs_model
            from schedule_overlay
        ), review_cards as (
            select c.*, coalesce(s.last_review_at + {SIBLING_DELAY_MS},0) as available_at,
                max(c.due_at,coalesce(s.last_review_at + {SIBLING_DELAY_MS},0)) as review_due_at
            from effective_cards c
            left join study_options mo on mo.scope=c.module_id and mo.field='burySiblings'
            left join cards s on {REVIEWED_SIBLING}
              and coalesce(nullif(mo.value,'\"inherit\"'),
                    (select value from study_options where scope='' and field='burySiblings'),'false')<>'true'
        )"
    )
}

pub(crate) const CARD_COLUMNS: &str =
    "c.id,c.module_id,m.name,c.kind,c.front,c.back,c.due_at,c.stability,c.stability_fast,
     c.difficulty,c.scheduled_days,c.learning_step,c.state,c.schedule_status,c.last_review_at,
     c.reps,c.lapses,c.fsrs_model,c.section,c.available_at,c.stored_reps,c.suspended,c.buried_until,
     c.flag,c.reset_at,c.override_due,c.override_set_at,
     (select json_group_array(name order by tag_key) from card_tags where card_id=c.id),
     c.reset_revision,c.override_revision";

pub(crate) fn read_card(row: &rusqlite::Row) -> Result<Card> {
    let fsrs = read_fsrs(row, 6)?;
    let reps = row.get(15)?;
    let stored_reps = row.get(20)?;
    Ok(Card {
        id: row.get(0)?,
        module_id: row.get(1)?,
        module_name: row.get(2)?,
        kind: row.get(3)?,
        front: json_column(row.get(4)?),
        back: json_column(row.get(5)?),
        fsrs,
        reps,
        lapses: row.get(16)?,
        fsrs_model: row.get(17)?,
        section: serde_json::from_str(&row.get::<_, String>(18)?).unwrap_or_default(),
        available_at: row.get(19)?,
        stored_reps: (stored_reps != reps).then_some(stored_reps),
        schedule_revision: card_state::ScheduleRevision {
            reset: row.get(28)?,
            due_override: row.get(29)?,
        },
        queue_due_at: None,
        study: None,
        metadata: Some(card_state::CardMetadata {
            suspended: row.get(21)?,
            buried_until: row.get(22)?,
            flag: row.get(23)?,
            reset_at: row.get(24)?,
            due_override: row
                .get::<_, Option<i64>>(25)?
                .zip(row.get(26)?)
                .map(|(due, set_at)| card_state::DueOverride { due, set_at }),
            tags: serde_json::from_str(&row.get::<_, String>(27)?).unwrap_or_default(),
        }),
    })
}

fn read_fsrs(row: &rusqlite::Row, i: usize) -> Result<FsrsState> {
    Ok(FsrsState {
        due_at: row.get(i)?,
        stability: row.get(i + 1)?,
        stability_fast: row.get(i + 2)?,
        difficulty: row.get(i + 3)?,
        scheduled_days: row.get(i + 4)?,
        learning_step: row.get(i + 5)?,
        state: row.get(i + 6)?,
        schedule_status: row.get(i + 7)?,
        last_review_at: row.get(i + 8)?,
    })
}

pub fn legacy_due_cards(
    db: &Db,
    module_id: Option<String>,
    now: i64,
    created_at_cutoff: Option<i64>,
) -> CommandResult<Vec<Card>> {
    read_due_cards(
        &*db.lock()?,
        module_id.as_deref(),
        now,
        created_at_cutoff,
        study::now(),
        None,
    )
}

fn read_due_cards(
    conn: &Connection,
    module_id: Option<&str>,
    horizon: i64,
    created_at_cutoff: Option<i64>,
    now: i64,
    retained: Option<&str>,
) -> CommandResult<Vec<Card>> {
    let availability = review_availability();
    let mut stmt = conn
        .prepare_cached(&format!(
            "{availability}
         select {CARD_COLUMNS} from review_cards c join modules m on m.id=c.module_id
         where c.deleted_at is null and c.review_due_at<=?1 and not c.suspended
           and coalesce(c.buried_until,0)<=?4 and (?2 is null or c.module_id=?2)
           and (?3 is null or c.state!=0 or c.last_review_at is not null or c.created_at<?3 or c.id=?5)
         order by case c.state when 0 then 2 when 2 then 1 else 0 end,
                  c.review_due_at,case when c.state=0 then c.created_at end,c.id",
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map(
            params![horizon, module_id, created_at_cutoff, now, retained],
            read_card,
        )
        .map_err(db_err)?;
    rows.collect::<Result<_>>().map_err(db_err)
}

#[cfg(test)]
fn due_cards(
    db: &Db,
    module_id: Option<String>,
    now: i64,
    created_at_cutoff: Option<i64>,
) -> CommandResult<Vec<Card>> {
    legacy_due_cards(db, module_id, now, created_at_cutoff)
}

#[derive(Clone, Copy, Default)]
struct QueueScope<'a> {
    module: Option<&'a str>,
    section: Option<&'a [String]>,
    with_paths: bool,
}

fn queue_candidates(
    conn: &Connection,
    policy: &study::Policy,
    scope: QueueScope<'_>,
    now: i64,
    cutoff: Option<i64>,
    selection: Option<&study::Selection>,
    retained: Option<&str>,
) -> CommandResult<Vec<study::Candidate>> {
    use rusqlite::types::Value;
    let section_column = if scope.with_paths {
        "c.section"
    } else {
        "null"
    };
    let availability = if selection.is_none()
        && (scope.section.is_some() || scope.with_paths)
        && !has_schedule_overlay(conn)?
    {
        format!(
            "with review_cards as (
                select c.id,c.module_id,c.state,c.due_at,c.created_at,c.section,c.deleted_at,c.last_review_at,
                    0 as suspended, 0 as buried_until,
                    coalesce(s.last_review_at+{SIBLING_DELAY_MS},0) as available_at,
                    max(c.due_at,coalesce(s.last_review_at+{SIBLING_DELAY_MS},0)) as review_due_at
                from cards c left join cards s on {REVIEWED_SIBLING}
             )"
        )
    } else {
        review_availability()
    };
    let mut sql = format!(
        "{availability} select c.id,c.module_id,c.state,c.due_at,c.available_at,c.created_at,{section_column}
           from review_cards c where c.deleted_at is null and not c.suspended and coalesce(c.buried_until,0)<=?",
    );
    let mut args = vec![Value::Integer(now)];
    study::add_filter(
        &mut sql,
        &mut args,
        scope.module.map(str::to_owned),
        " and c.module_id=?",
    );
    study::add_section_filter(&mut sql, &mut args, scope.section);
    if let Some(selection) = selection {
        let (filter, values) = selection.filter_sql(now, &policy.day)?;
        // The card on screen stays when flagging or tagging it takes it out of
        // the selection. Suspending or burying it still removes it.
        sql.push_str(&format!(" and (c.id=? or (1=1{filter}))"));
        args.push(retained.map(str::to_owned).into());
        args.extend(values);
    } else {
        study::add_filter(
            &mut sql,
            &mut args,
            Some(policy.day.end - 1),
            " and c.review_due_at<=?",
        );
        if let Some(cutoff) = cutoff {
            sql.push_str(
                " and (c.state!=0 or c.last_review_at is not null or c.created_at<? or c.id=?)",
            );
            args.push(cutoff.into());
            args.push(retained.map(str::to_owned).into());
        }
    }
    let mut stmt = conn.prepare_cached(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(args), |row| {
            Ok(study::Candidate {
                id: row.get(0)?,
                module: row.get(1)?,
                kind: row.get(2)?,
                due: row.get(3)?,
                available: row.get(4)?,
                created: row.get(5)?,
                section: row
                    .get::<_, Option<String>>(6)?
                    .and_then(|path| serde_json::from_str(&path).ok())
                    .unwrap_or_default(),
                queue_due: 0,
                random_order: false,
            })
        })
        .map_err(db_err)?;
    let mut cards = rows.collect::<Result<Vec<_>>>().map_err(db_err)?;
    let created_order = selection.is_none() && policy.simple_queue();
    let mut options = BTreeMap::new();
    for card in &mut cards {
        if !created_order {
            if !options.contains_key(&card.module) {
                options.insert(card.module.clone(), policy.options(&card.module)?);
            }
            card.random_order = matches!(
                options[&card.module].new_card_order,
                study::NewCardOrder::Random
            );
        }
        card.queue_due = if selection.is_some() {
            0
        } else if policy.whole_day() && card.kind == 2 {
            now.max(card.available)
        } else {
            card.due.max(card.available)
        };
        if selection.is_none() && card.kind == 0 && card.random_order && card.queue_due <= now {
            card.queue_due = now;
        }
    }
    if !scope.with_paths || policy.has_limits() {
        policy.order(&mut cards, now, selection);
    }
    Ok(cards)
}

#[cfg(test)]
pub fn study_queue(
    db: &Db,
    module: Option<String>,
    now: i64,
    skip_created_today: bool,
    selection: Option<study::Selection>,
    retained: Option<&str>,
) -> CommandResult<Vec<Card>> {
    review_queue(
        db,
        module,
        now,
        skip_created_today,
        selection,
        retained,
        None,
    )
}

pub fn review_queue(
    db: &Db,
    module: Option<String>,
    now: i64,
    skip_created_today: bool,
    selection: Option<study::Selection>,
    retained: Option<&str>,
    section: Option<&[String]>,
) -> CommandResult<Vec<Card>> {
    let conn = db.read_snapshot()?;
    let policy = study::Policy::read(&conn, now)?;
    let cutoff = skip_created_today.then_some(policy.day.start);
    if selection.is_none() && section.is_none() && policy.simple_queue() {
        let mut cards = read_due_cards(
            &conn,
            module.as_deref(),
            policy.day.end - 1,
            cutoff,
            now,
            retained,
        )?;
        add_study_options(&policy, &mut cards)?;
        return Ok(cards);
    }
    let candidates = admitted_queue(
        &conn,
        &policy,
        QueueScope {
            module: module.as_deref(),
            section,
            with_paths: false,
        },
        cutoff,
        now,
        selection.as_ref(),
        retained,
    )?;
    let keys = candidates
        .iter()
        .map(|candidate| &candidate.id)
        .collect::<Vec<_>>();
    let mut stmt = conn
        .prepare_cached(&format!(
            "{} select {CARD_COLUMNS} from json_each(?1) q
         cross join review_cards c on c.id=q.value join modules m on m.id=c.module_id
         order by cast(q.key as integer)",
            review_availability(),
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map([serde_json::to_string(&keys).map_err(db_err)?], read_card)
        .map_err(db_err)?;
    let mut cards = rows.collect::<Result<Vec<_>>>().map_err(db_err)?;
    for (card, candidate) in cards.iter_mut().zip(candidates) {
        card.queue_due_at = Some(candidate.queue_due);
    }
    add_study_options(&policy, &mut cards)?;
    Ok(cards)
}

fn admitted_queue(
    conn: &Connection,
    policy: &study::Policy,
    scope: QueueScope<'_>,
    cutoff: Option<i64>,
    now: i64,
    selection: Option<&study::Selection>,
    retained: Option<&str>,
) -> CommandResult<Vec<study::Candidate>> {
    let mut candidates = queue_candidates(conn, policy, scope, now, cutoff, selection, retained)?;
    if selection.is_some() || !policy.has_limits() && retained.is_none() {
        return Ok(candidates);
    }
    if let Some(index) = retained.and_then(|id| candidates.iter().position(|card| card.id == id)) {
        candidates[..=index].rotate_right(1);
    }
    let mut admitted = policy
        .allocate(&candidates, scope.module.is_none(), 0)?
        .into_iter()
        .peekable();
    Ok(candidates
        .into_iter()
        .enumerate()
        .filter_map(|(index, card)| {
            if admitted.peek() == Some(&index) {
                admitted.next();
                Some(card)
            } else {
                None
            }
        })
        .collect())
}

// ID, scheduled due time, effective queue time, sibling availability, state.
// Keep the queue entry small even when the entire section is due.
#[derive(serde::Serialize)]
pub struct ReviewQueueEntry(String, i64, i64, i64, i64);

pub fn review_section_queue(
    db: &Db,
    module: &str,
    section: &[String],
    now: i64,
    skip_created_today: bool,
    selection: Option<study::Selection>,
    retained: Option<&str>,
) -> CommandResult<Vec<ReviewQueueEntry>> {
    let conn = db.read_snapshot()?;
    let policy = study::Policy::read(&conn, now)?;
    let cutoff = skip_created_today.then_some(policy.day.start);
    let scope = QueueScope {
        module: Some(module),
        section: Some(section),
        with_paths: false,
    };
    Ok(admitted_queue(
        &conn,
        &policy,
        scope,
        cutoff,
        now,
        selection.as_ref(),
        retained,
    )?
    .into_iter()
    .map(|card| ReviewQueueEntry(card.id, card.due, card.queue_due, card.available, card.kind))
    .collect())
}

pub fn review_card_faces(db: &Db, ids: &[String], now: i64) -> CommandResult<Vec<Card>> {
    if ids.len() > 32 {
        return Err("Too many card faces requested".into());
    }
    let conn = db.read_snapshot()?;
    let policy = study::Policy::read(&conn, now)?;
    let availability = review_availability_with_filter(
        "where c.id in (select value from json_each(?1)) and c.deleted_at is null",
    );
    let mut stmt = conn.prepare_cached(&format!(
        "{availability} select {CARD_COLUMNS} from review_cards c join modules m on m.id=c.module_id"
    )).map_err(db_err)?;
    let rows = stmt
        .query_map([serde_json::to_string(ids).map_err(db_err)?], read_card)
        .map_err(db_err)?;
    let mut cards = rows.collect::<Result<Vec<_>>>().map_err(db_err)?;
    add_study_options(&policy, &mut cards)?;
    Ok(cards)
}

pub fn study_selection_count(
    db: &Db,
    module: Option<String>,
    now: i64,
    selection: study::Selection,
) -> CommandResult<usize> {
    let conn = db.lock()?;
    let policy = study::Policy::read(&conn, now)?;
    Ok(queue_candidates(
        &conn,
        &policy,
        QueueScope {
            module: module.as_deref(),
            ..QueueScope::default()
        },
        now,
        None,
        Some(&selection),
        None,
    )?
    .len())
}

/// Preview or grant new slots against the same admission rules as ordinary review.
pub fn extra_new_cards(
    db: &Db,
    module: Option<String>,
    now: i64,
    skip_created_today: bool,
    count: u32,
    grant: bool,
) -> CommandResult<Vec<String>> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let policy = study::Policy::read(&tx, now)?;
    if count == 0 {
        return Ok(Vec::new());
    }
    let cutoff = skip_created_today.then_some(policy.day.start);
    let candidates = queue_candidates(
        &tx,
        &policy,
        QueueScope {
            module: module.as_deref(),
            ..QueueScope::default()
        },
        now,
        cutoff,
        None,
        None,
    )?;
    let all = module.is_none();
    let existing = policy
        .allocate(&candidates, all, 0)?
        .into_iter()
        .collect::<BTreeSet<_>>();
    let extra = policy
        .allocate(&candidates, all, count)?
        .into_iter()
        .filter(|i| !existing.contains(i) && candidates[*i].kind == 0)
        .map(|i| candidates[i].id.clone())
        .collect::<Vec<_>>();
    if grant && !extra.is_empty() {
        study::save_extension(&tx, module.as_deref(), count, &policy.day)?;
    }
    tx.commit().map_err(db_err)?;
    Ok(extra)
}

fn add_study_options(policy: &study::Policy, cards: &mut [Card]) -> CommandResult<()> {
    let mut options = BTreeMap::new();
    let default_options = study::StudyOptions::default();
    let default_metadata = card_state::CardMetadata::default();
    for card in cards {
        card.queue_due_at
            .get_or_insert_with(|| card.fsrs.due_at.max(card.available_at));
        if !options.contains_key(&card.module_id) {
            let effective = policy.options(&card.module_id)?;
            let customized = (effective != default_options).then_some(effective);
            options.insert(card.module_id.clone(), customized);
        }
        card.study = options[&card.module_id].clone();
        if card.metadata.as_ref() == Some(&default_metadata) {
            card.metadata = None;
        }
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct ScopedCount {
    #[serde(flatten)]
    module: DueCount,
    all: DueCount,
}

impl DueCount {
    fn add(&mut self, card: &study::Candidate, now: i64) {
        match (card.queue_due <= now, card.kind) {
            (true, 0) => self.new += 1,
            (true, 2) => self.review += 1,
            (true, _) => self.learning += 1,
            (false, 0) => self.later_new += 1,
            (false, 2) => self.later_review += 1,
            (false, _) => self.later_learning += 1,
        }
        self.count = self.new + self.review + self.learning;
    }
}

pub fn study_counts(
    db: &Db,
    now: i64,
    day_end: i64,
    created_at_cutoff: Option<i64>,
) -> CommandResult<Vec<ScopedCount>> {
    if chrono::DateTime::from_timestamp_millis(now).is_none() {
        return Ok(due_counts(db, now, day_end, created_at_cutoff)?
            .into_iter()
            .map(|module| ScopedCount {
                all: module.clone(),
                module,
            })
            .collect());
    }
    let conn = db.lock()?;
    let policy = study::Policy::read(&conn, now)?;
    let cutoff = created_at_cutoff.map(|_| policy.day.start);
    if policy.simple_queue() {
        return Ok(read_due_counts(&conn, now, policy.day.end - 1, cutoff)?
            .into_iter()
            .map(|module| ScopedCount {
                all: module.clone(),
                module,
            })
            .collect());
    }
    let candidates = queue_candidates(
        &conn,
        &policy,
        QueueScope::default(),
        now,
        cutoff,
        None,
        None,
    )?;
    let counts = |all| -> CommandResult<BTreeMap<String, DueCount>> {
        let mut counts: BTreeMap<String, DueCount> = BTreeMap::new();
        let mut admitted = policy.allocate(&candidates, all, 0)?.into_iter().peekable();
        for (i, card) in candidates.iter().enumerate() {
            let row = counts
                .entry(card.module.clone())
                .or_insert_with(|| DueCount {
                    module_id: card.module.clone(),
                    ..DueCount::default()
                });
            if admitted.peek() == Some(&i) {
                admitted.next();
                row.add(card, now);
            } else if card.kind == 0 {
                row.daily_limit.new += 1;
            } else if card.kind == 2 {
                row.daily_limit.review += 1;
            }
        }
        Ok(counts)
    };
    let mut all = counts(true)?;
    let mut modules = counts(false)?;
    // A scoped extension can admit cards in All modules after a standalone
    // module has run out of its inherited budget (and vice versa).
    for id in all.keys() {
        modules.entry(id.clone()).or_insert_with(|| DueCount {
            module_id: id.clone(),
            ..DueCount::default()
        });
    }
    Ok(modules
        .into_iter()
        .map(|(id, module)| ScopedCount {
            module,
            all: all.remove(&id).unwrap_or_else(|| DueCount {
                module_id: id,
                ..DueCount::default()
            }),
        })
        .collect())
}

#[derive(Default, serde::Serialize)]
pub struct ReviewSection {
    path: Vec<String>,
    #[serde(flatten)]
    counts: DueCount,
    practice: i64,
}

pub fn review_modules(db: &Db, now: i64) -> CommandResult<Vec<(String, i64)>> {
    let conn = db.lock()?;
    let mut stmt = conn.prepare_cached(
        "select c.module_id, sum(not coalesce(m.suspended, 0) and coalesce(m.buried_until, 0)<=?1)
         from cards c left join card_metadata m on m.card_id=c.id
         where c.deleted_at is null group by c.module_id",
    ).map_err(db_err)?;
    let rows = stmt
        .query_map([now], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(db_err)?;
    rows.collect::<Result<_>>().map_err(db_err)
}

pub fn review_sections(
    db: &Db,
    module: &str,
    now: i64,
    skip_created_today: bool,
) -> CommandResult<Vec<ReviewSection>> {
    let conn = db.read_snapshot()?;
    let policy = study::Policy::read(&conn, now)?;
    let cutoff = skip_created_today.then_some(policy.day.start);
    let mut rows: BTreeMap<Vec<String>, ReviewSection> = BTreeMap::new();
    {
        let mut stmt = conn.prepare_cached(
            "select c.section, sum(not coalesce(m.suspended, 0) and coalesce(m.buried_until, 0)<=?2)
             from cards c left join card_metadata m on m.card_id=c.id
             where c.module_id=?1 and c.deleted_at is null group by c.section",
        ).map_err(db_err)?;
        let paths = stmt
            .query_map(params![module, now], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(db_err)?;
        for path in paths {
            let (path, practice) = path.map_err(db_err)?;
            let path = serde_json::from_str::<Vec<String>>(&path).unwrap_or_default();
            for depth in 1..=path.len() {
                rows.entry(path[..depth].to_vec()).or_default().practice += practice;
            }
        }
    }
    let candidates = queue_candidates(
        &conn,
        &policy,
        QueueScope {
            module: Some(module),
            with_paths: true,
            ..QueueScope::default()
        },
        now,
        cutoff,
        None,
        None,
    )?;
    let mut by_path: BTreeMap<Vec<String>, Vec<study::Candidate>> = BTreeMap::new();
    let limited = policy.has_limits();
    for card in candidates {
        for depth in 1..=card.section.len() {
            let path = &card.section[..depth];
            if limited {
                by_path.entry(path.to_vec()).or_default().push(card.clone());
            } else if let Some(row) = rows.get_mut(path) {
                row.counts.add(&card, now);
            }
        }
    }
    for (path, cards) in by_path {
        let counts = &mut rows.entry(path).or_default().counts;
        let mut admitted = policy.allocate(&cards, false, 0)?.into_iter().peekable();
        for (index, card) in cards.iter().enumerate() {
            if admitted.peek() == Some(&index) {
                admitted.next();
                counts.add(card, now);
            } else if card.kind == 0 {
                counts.daily_limit.new += 1;
            } else if card.kind == 2 {
                counts.daily_limit.review += 1;
            }
        }
    }
    Ok(rows
        .into_iter()
        .map(|(path, mut row)| {
            row.path = path;
            row.counts.module_id = module.to_owned();
            row
        })
        .collect())
}

fn due_counts(
    db: &Db,
    now: i64,
    day_end: i64,
    created_at_cutoff: Option<i64>,
) -> CommandResult<Vec<DueCount>> {
    read_due_counts(&*db.lock()?, now, day_end, created_at_cutoff)
}

fn read_due_counts(
    conn: &Connection,
    now: i64,
    day_end: i64,
    created_at_cutoff: Option<i64>,
) -> CommandResult<Vec<DueCount>> {
    let (availability, visibility) = if has_schedule_overlay(conn)? {
        (
            review_availability(),
            "and not suspended and coalesce(buried_until,0)<=?1",
        )
    } else {
        // Flags and tags do not affect the sidebar, even on a fully tagged deck.
        (
            format!(
                "with review_cards as (
                    select c.module_id,c.state,c.created_at,c.last_review_at,c.deleted_at,
                        max(c.due_at,coalesce(s.last_review_at+{SIBLING_DELAY_MS},0)) as review_due_at
                    from cards c left join cards s on {REVIEWED_SIBLING}
                 )"
            ),
            "",
        )
    };
    let mut stmt = conn
        .prepare_cached(&format!(
            // FSRS states: 0 new, 1 learning, 2 review, 3 relearning.
            "{availability}, eligible as materialized (
                 select module_id, review_due_at, state from review_cards
                 where deleted_at is null {visibility}
                   and (?3 is null or state!=0 or last_review_at is not null or created_at<?3)
             )
             select module_id, sum(review_due_at<=?1), sum(review_due_at<=?1 and state=0),
                 sum(review_due_at<=?1 and state in (1,3)), sum(review_due_at<=?1 and state=2),
                 sum(review_due_at>?1 and state=0), sum(review_due_at>?1 and state in (1,3)),
                 sum(review_due_at>?1 and state=2)
             from eligible where review_due_at<=max(?1,?2)
             group by module_id order by module_id"
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map(params![now, day_end, created_at_cutoff], |row| {
            Ok(DueCount {
                module_id: row.get(0)?,
                count: row.get(1)?,
                new: row.get(2)?,
                learning: row.get(3)?,
                review: row.get(4)?,
                later_new: row.get(5)?,
                later_learning: row.get(6)?,
                later_review: row.get(7)?,
                daily_limit: DailyLimit::default(),
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>>>().map_err(db_err)
}

pub fn card_schedules(db: &Db, module_id: String) -> CommandResult<Vec<CardSchedule>> {
    let conn = db.lock()?;
    let module_id = module_id.as_str();

    let mut stmt = conn
        .prepare(&format!(
            "{} select id, review_due_at, last_review_at, state, created_at, suspended, flag
             from review_cards where module_id = ?1 and deleted_at is null order by id",
            review_availability()
        ))
        .map_err(db_err)?;
    let rows = stmt
        .query_map([module_id], |row| {
            Ok(CardSchedule {
                id: row.get(0)?,
                due_at: row.get(1)?,
                last_review_at: row.get(2)?,
                state: row.get(3)?,
                created_at: row.get(4)?,
                suspended: row.get(5)?,
                flag: row.get(6)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>>>().map_err(db_err)
}

// Sets a card's scheduling state, only if its repetition count is still
// `expected_reps`: a stale or repeated write (a double key press, two windows)
// is rejected rather than applied twice.
fn write_card_state(
    tx: &rusqlite::Transaction,
    card_id: &str,
    expected_reps: i64,
    card: &ReviewedCard,
    fsrs_model: Option<&str>,
) -> CommandResult<()> {
    let fsrs = &card.fsrs;
    let mut stmt = tx
        .prepare_cached(&format!(
            "update cards set {} where id = ?1 and reps = ?2 and deleted_at is null",
            CARD_STATE_FIELDS
                .iter()
                .enumerate()
                .map(|(index, field)| format!("{field} = ?{}", index + 3))
                .collect::<Vec<_>>()
                .join(", ")
        ))
        .map_err(db_err)?;
    let updated = stmt
        .execute(params![
            card_id,
            expected_reps,
            fsrs.due_at,
            fsrs.stability,
            fsrs.stability_fast,
            fsrs.difficulty,
            fsrs.scheduled_days,
            fsrs.learning_step,
            fsrs.state,
            fsrs.schedule_status,
            fsrs.last_review_at,
            card.reps,
            card.lapses,
            fsrs_model
        ])
        .map_err(db_err)?;
    if updated == 0 {
        let exists: Option<i64> = tx
            .query_row(
                "select reps from cards where id = ?1 and deleted_at is null",
                [card_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?;
        return Err(match exists {
            Some(_) => "The card was reviewed elsewhere; reload the review".into(),
            None => "The card no longer exists".into(),
        });
    }
    Ok(())
}

// Stores a review computed by ts-fsrs. `expected_reps` is the repetition count
// the review was computed from.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GradeUndo {
    previous: ReviewedCard,
    previous_fsrs_model: Option<String>,
    effects: card_state::UndoToken,
    reload: bool,
}

fn read_schedule(
    conn: &Connection,
    card: &str,
    effective: bool,
) -> CommandResult<(ReviewedCard, Option<String>)> {
    let (source, prefix) = if effective {
        ("review_cards", review_availability())
    } else {
        ("cards", String::new())
    };
    conn.query_row(
        &format!(
            "{prefix} select due_at,stability,stability_fast,difficulty,scheduled_days,
                  learning_step,state,schedule_status,last_review_at,reps,lapses,fsrs_model
                  from {source} where id=?1 and deleted_at is null"
        ),
        [card],
        |row| {
            Ok((
                ReviewedCard {
                    fsrs: read_fsrs(row, 0)?,
                    reps: row.get(9)?,
                    lapses: row.get(10)?,
                },
                row.get(11)?,
            ))
        },
    )
    .optional()
    .map_err(db_err)?
    .ok_or_else(|| "The card no longer exists".into())
}

pub(crate) struct GradeGuard {
    pub schedule: ReviewedCard,
    pub revision: card_state::ScheduleRevision,
    pub replay_effects: Option<card_state::UndoToken>,
}

pub(crate) fn grade(
    db: &Db,
    card_id: String,
    expected_reps: i64,
    card: ReviewedCard,
    log: ReviewLog,
    guard: Option<GradeGuard>,
) -> CommandResult<GradeUndo> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let (previous, previous_fsrs_model) = read_schedule(&tx, &card_id, false)?;
    if let Some(guard) = &guard {
        let (current, _) = read_schedule(&tx, &card_id, true)?;
        let unavailable: bool = tx
            .query_row(
                "select exists(select 1 from card_metadata where card_id=?1 and
              (suspended or buried_until>?2))",
                params![card_id, study::now()],
                |r| r.get(0),
            )
            .map_err(db_err)?;
        if unavailable
            || current != guard.schedule
            || card_state::schedule_revision(&tx, &card_id)? != guard.revision
        {
            return Err("The card changed elsewhere; reload the review".into());
        }
    }
    write_card_state(&tx, &card_id, expected_reps, &card, Some(&log.fsrs_model))?;
    insert_review_log(&tx, &card_id, &log)?;
    let (effects, reload) = match guard {
        Some(GradeGuard {
            replay_effects: Some(replay),
            ..
        }) => (card_state::revert_in(&tx, &replay, false)?, true),
        guard => {
            let mut effects = match guard {
                Some(guard) => card_state::acknowledge(&tx, &card_id, guard.revision)?,
                None => card_state::UndoToken::default(),
            };
            let (policy_effects, reload) = grade_effects(&tx, &card_id, &card, &log)?;
            let reload = reload || !effects.is_empty();
            effects.extend(policy_effects);
            (effects, reload)
        }
    };
    tx.commit().map_err(db_err)?;
    Ok(GradeUndo {
        previous,
        previous_fsrs_model,
        effects,
        reload,
    })
}

#[cfg(test)]
pub fn review_card(
    db: &Db,
    card_id: String,
    expected_reps: i64,
    card: ReviewedCard,
    log: ReviewLog,
) -> CommandResult<()> {
    grade(db, card_id, expected_reps, card, log, None).map(|_| ())
}

fn grade_effects(
    tx: &Connection,
    id: &str,
    card: &ReviewedCard,
    log: &ReviewLog,
) -> CommandResult<(card_state::UndoToken, bool)> {
    let module: String = tx
        .query_row("select module_id from cards where id=?1", [id], |r| {
            r.get(0)
        })
        .map_err(db_err)?;
    let (options, day, uses_policy) = study::grade_options(tx, &module, log.review_time)?;
    let mut effects = card_state::UndoToken::default();
    let threshold = i64::from(options.leech_threshold);
    if log.rating == 1
        && log.before.state == 2
        && card.lapses >= threshold
        && (card.lapses - threshold) % (threshold / 2).max(1) == 0
        && !matches!(options.leech_action, study::LeechAction::Off)
    {
        let mut edits = vec![card_state::Edit::Tags(card_state::TagEdit::add("leech"))];
        if matches!(options.leech_action, study::LeechAction::TagAndSuspend) {
            edits.push(card_state::Edit::Suspended(true));
        }
        effects.extend(card_state::edit_in(tx, &[id.to_owned()], &edits)?);
    }
    if options.bury_siblings {
        let block = id.split(':').next().unwrap_or(id);
        let mut stmt = tx
            .prepare_cached(
                "select c.id from cards c left join card_metadata meta on meta.card_id=c.id
             where c.module_id=?1 and c.deleted_at is null and c.id<>?2
               and substr(c.id,1,instr(c.id||':',':')-1)=?3
               and coalesce(meta.buried_until,0)<?4",
            )
            .map_err(db_err)?;
        let siblings = stmt
            .query_map(params![module, id, block, day.end], |r| r.get(0))
            .map_err(db_err)?
            .collect::<Result<Vec<String>>>()
            .map_err(db_err)?;
        effects.extend(card_state::edit_in(
            tx,
            &siblings,
            &[card_state::Edit::BuriedUntil(Some(day.end))],
        )?);
    }
    let reload = uses_policy || !effects.is_empty();
    Ok((effects, reload))
}

fn insert_review_log(
    tx: &rusqlite::Transaction,
    card_id: &str,
    log: &ReviewLog,
) -> CommandResult<()> {
    let log_id = insert_review_row(tx, card_id, log)?;
    crate::sync::record_review(tx, card_id, Some(log_id), None)?;
    Ok(())
}

fn insert_review_row(
    tx: &rusqlite::Transaction,
    card_id: &str,
    log: &ReviewLog,
) -> CommandResult<i64> {
    if !(1..=4).contains(&log.rating) {
        return Err("Review rating must be between 1 and 4".into());
    }
    let before = &log.before;
    tx.prepare_cached(
        "insert into review_log (card_id, rating, review_time, duration_ms, fsrs_model,
             state, schedule_status, due_at, last_review_at, stability, stability_fast,
             difficulty, scheduled_days, learning_step, sync_id)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, lower(hex(randomblob(16))))",
    ).map_err(db_err)?.execute(params![
            card_id,
            log.rating,
            log.review_time,
            log.duration_ms,
            log.fsrs_model,
            before.state,
            before.schedule_status,
            before.due_at,
            before.last_review_at,
            before.stability,
            before.stability_fast,
            before.difficulty,
            before.scheduled_days,
            before.learning_step
        ]).map_err(db_err)?;
    Ok(tx.last_insert_rowid())
}

#[derive(serde::Deserialize)]
pub struct CardHistory {
    pub card_id: String,
    pub card: ReviewedCard,
    pub logs: Vec<ReviewLog>,
    pub fsrs_model: String,
}

/// Returns identities skipped because indexing has not created them or they have reviews.
pub fn import_card_history(db: &Db, histories: Vec<CardHistory>) -> CommandResult<Vec<String>> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let mut skipped = Vec::new();
    for history in histories {
        let eligible: bool = tx.query_row(
            "select exists(select 1 from cards where id = ?1 and reps = 0 and last_review_at is null and deleted_at is null)",
            [&history.card_id], |row| row.get(0)).map_err(db_err)?;
        if !eligible {
            skipped.push(history.card_id);
            continue;
        }
        write_card_state(
            &tx,
            &history.card_id,
            0,
            &history.card,
            Some(&history.fsrs_model),
        )?;
        for log in &history.logs {
            insert_review_log(&tx, &history.card_id, log)?;
        }
        if history.logs.is_empty() {
            crate::sync::record_review(&tx, &history.card_id, None, None)?;
        }
    }
    tx.commit().map_err(db_err)?;
    Ok(skipped)
}

pub(crate) fn import_module_history(
    tx: &rusqlite::Transaction,
    module_id: &str,
    histories: &[CardHistory],
) -> CommandResult<()> {
    let mut log_ids = Vec::new();
    let mut mark_imported = tx
        .prepare_cached("insert into imported_review_rows(id) values (?1)")
        .map_err(db_err)?;
    for history in histories {
        write_card_state(
            tx,
            &history.card_id,
            0,
            &history.card,
            Some(&history.fsrs_model),
        )?;
        for log in &history.logs {
            let id = insert_review_row(tx, &history.card_id, log)?;
            mark_imported.execute([id]).map_err(db_err)?;
            log_ids.push(id);
        }
    }
    crate::sync::record_imported_reviews(
        tx,
        module_id,
        histories.iter().map(|history| history.card_id.as_str()),
        &log_ids,
    )
}

// Takes back a card's latest review, made at `review_time`: the card returns
// to `previous`, its state before that review, and the review leaves the log.
// `expected_reps` is the count that review left, so a card reviewed again
// since is not rolled back.
#[cfg(test)]
pub fn undo_review(
    db: &Db,
    card_id: String,
    expected_reps: i64,
    previous: ReviewedCard,
    previous_fsrs_model: Option<String>,
    review_time: i64,
) -> CommandResult<()> {
    undo_grade(
        db,
        card_id,
        expected_reps,
        previous,
        previous_fsrs_model,
        review_time,
        None,
    )
    .map(|_| ())
}

pub fn undo_grade(
    db: &Db,
    card_id: String,
    expected_reps: i64,
    previous: ReviewedCard,
    previous_fsrs_model: Option<String>,
    review_time: i64,
    effects: Option<card_state::UndoToken>,
) -> CommandResult<card_state::UndoToken> {
    let mut conn = db.lock()?;
    let card_id = card_id.as_str();
    let previous = &previous;
    let previous_fsrs_model = previous_fsrs_model.as_deref();

    let tx = conn.transaction().map_err(db_err)?;
    let removed: Option<Option<String>> = tx
        .query_row(
            "delete from review_log
             where id = (select id from review_log where card_id = ?1 order by review_time desc,id desc limit 1)
               and review_time = ?2
             returning sync_id",
            params![card_id, review_time],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_err)?;
    let Some(sync_id) = removed else {
        return Err("The review to undo is no longer the card's latest".into());
    };
    write_card_state(&tx, card_id, expected_reps, previous, previous_fsrs_model)?;
    crate::sync::record_review(&tx, card_id, None, sync_id.as_deref())?;
    let replay = match effects {
        Some(effects) => card_state::revert_in(&tx, &effects, false)?,
        None => card_state::UndoToken::default(),
    };
    tx.commit().map_err(db_err)?;
    Ok(replay)
}

#[derive(serde::Serialize)]
pub struct History {
    schedule: Card,
    logs: Vec<ReviewLog>,
}

pub fn history(db: &Db, card_id: String) -> CommandResult<History> {
    let conn = db.lock()?;
    let schedule = conn
        .query_row(
            &format!(
                "{} select {CARD_COLUMNS} from review_cards c join modules m on m.id=c.module_id
                  where c.id=?1",
                review_availability()
            ),
            [&card_id],
            read_card,
        )
        .optional()
        .map_err(db_err)?
        .ok_or("The card no longer exists")?;
    let mut stmt = conn.prepare_cached(
        "select rating,review_time,duration_ms,fsrs_model,due_at,stability,stability_fast,difficulty,
                scheduled_days,learning_step,state,schedule_status,last_review_at
         from review_log where card_id=?1 order by review_time,id",
    ).map_err(db_err)?;
    let logs = stmt
        .query_map([card_id], |r| {
            Ok(ReviewLog {
                rating: r.get(0)?,
                review_time: r.get(1)?,
                duration_ms: r.get(2)?,
                fsrs_model: r.get(3)?,
                before: read_fsrs(r, 4)?,
            })
        })
        .map_err(db_err)?
        .collect::<Result<_>>()
        .map_err(db_err)?;
    Ok(History { schedule, logs })
}

#[cfg(test)]
pub fn sync_cards(
    db: &Db,
    module_id: String,
    cards: Vec<CardContent>,
    update_id: Option<i64>,
) -> CommandResult<Vec<String>> {
    sync_cards_at_snapshot(db, module_id, cards, update_id, None)
}

pub fn sync_cards_at_snapshot(
    db: &Db,
    module_id: String,
    cards: Vec<CardContent>,
    update_id: Option<i64>,
    snapshot: Option<Vec<u8>>,
) -> CommandResult<Vec<String>> {
    let mut conn = db.lock()?;
    if let Some(snapshot) = snapshot {
        crate::content::check_note_snapshot(db, &conn, &module_id, &snapshot)?;
    }
    sync_module_cards(
        &mut conn,
        &module_id,
        &cards,
        update_id,
        Utc::now().timestamp_millis(),
    )
}

#[derive(serde::Serialize)]
pub struct UnindexedModule {
    id: String,
    name: String,
}

pub fn unindexed_card_modules(db: &Db) -> CommandResult<Vec<UnindexedModule>> {
    let conn = db.lock()?;
    let mut stmt = conn.prepare("select id, name from modules where id not in (select module_id from card_indexed_modules) order by name").map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(UnindexedModule {
                id: row.get(0)?,
                name: row.get(1)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<Result<Vec<_>>>().map_err(db_err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{delete_module_data, Core};
    use serde_json::json;
    use uuid::Uuid;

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
            let dir = std::env::temp_dir().join(format!("notes-cards-{}", Uuid::new_v4()));
            let core = Core::open(&dir).unwrap();
            let db = &core.db;
            db.conn
                .lock()
                .unwrap()
                .execute_batch(
                    "insert into modules (id, name) values ('a', 'Algebra'), ('b', 'Biology');
                     insert into contents values ('a', X''), ('b', X'');",
                )
                .unwrap();
            Self { dir, core }
        }

        fn asset(&self) -> String {
            let raw = crate::dispatch(
                &self.core,
                "save_file",
                &json!({
                    "moduleId":"a", "bytes":[1,2,3], "mimeType":"image/png",
                })
                .to_string(),
            )
            .unwrap();
            serde_json::from_str::<serde_json::Value>(&raw).unwrap()["id"]
                .as_str()
                .unwrap()
                .to_owned()
        }

        fn sync(&self, module: &str, cards: &[CardContent], now: i64) -> Vec<String> {
            sync_module_cards(&mut self.db.conn.lock().unwrap(), module, cards, None, now).unwrap()
        }

        fn due(&self, module: Option<&str>, now: i64) -> Vec<Card> {
            due_cards(&self.db, module.map(str::to_owned), now, None).unwrap()
        }

        fn column<T: rusqlite::types::FromSql>(&self, sql: &str, id: &str) -> T {
            self.db
                .conn
                .lock()
                .unwrap()
                .query_one(sql, [id], |row| row.get(0))
                .unwrap()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    #[test]
    fn undoing_the_anki_preset_keeps_other_edits() {
        let f = Fixture::new();
        study::set(
            &f.db,
            None,
            BTreeMap::from([("newPerDay".into(), json!(9))]),
            vec![],
        )
        .unwrap();
        let previous = study::apply_anki_defaults(&f.db).unwrap();
        study::set(
            &f.db,
            None,
            BTreeMap::from([
                ("newPerDay".into(), json!(14)),
                ("desiredRetention".into(), json!(0.85)),
            ]),
            vec![],
        )
        .unwrap();
        study::undo_anki_defaults(&f.db, previous).unwrap();
        let global = &json!(study::get(&f.db).unwrap())["global"];
        assert_eq!(global["newPerDay"], 14);
        assert_eq!(global["desiredRetention"], 0.85);
        assert_eq!(global["reviewsPerDay"], serde_json::Value::Null);
        assert_eq!(global["wholeDayAtOnce"], false);
    }

    #[test]
    fn preset_undo_keeps_a_later_explicit_choice_of_the_same_value() {
        let f = Fixture::new();
        let previous = study::apply_anki_defaults(&f.db).unwrap();
        for (field, value) in [
            ("newPerDay", json!(12)),
            ("newPerDay", json!(20)),
            ("reviewsPerDay", json!(200)),
        ] {
            study::set(&f.db, None, BTreeMap::from([(field.into(), value)]), vec![]).unwrap();
        }
        study::undo_anki_defaults(&f.db, previous).unwrap();
        let global = &json!(study::get(&f.db).unwrap())["global"];
        assert_eq!(global["newPerDay"], 20);
        assert_eq!(global["reviewsPerDay"], 200);
        assert_eq!(global["wholeDayAtOnce"], false);
    }

    #[test]
    fn extra_new_preview_matches_the_grant_and_respects_module_overrides() {
        let f = Fixture::new();
        let now = study::now();
        f.sync("a", &[basic("a1", "Q", "A"), basic("a2", "Q", "A")], now);
        f.sync("b", &[basic("b1", "Q", "A"), basic("b2", "Q", "A")], now);
        study::set(
            &f.db,
            None,
            BTreeMap::from([("newPerDay".into(), json!(0))]),
            vec![],
        )
        .unwrap();
        study::set(
            &f.db,
            Some("a".into()),
            BTreeMap::from([("newPerDay".into(), json!(0))]),
            vec![],
        )
        .unwrap();

        assert_eq!(
            extra_new_cards(&f.db, None, now, false, 10, false).unwrap(),
            ["b1", "b2"]
        );
        assert!(study_queue(&f.db, None, now, false, None, None)
            .unwrap()
            .is_empty());
        assert_eq!(
            extra_new_cards(&f.db, None, now, false, 10, true).unwrap(),
            ["b1", "b2"]
        );
        assert!(extra_new_cards(&f.db, None, now, false, 10, true)
            .unwrap()
            .is_empty());
        assert!(
            extra_new_cards(&f.db, Some("a".into()), now, true, 1, false)
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            extra_new_cards(&f.db, Some("a".into()), now, false, 1, true).unwrap(),
            ["a1"]
        );

        study::set(
            &f.db,
            Some("a".into()),
            BTreeMap::new(),
            vec!["newPerDay".into()],
        )
        .unwrap();
        let options = serde_json::to_value(study::get(&f.db).unwrap()).unwrap();
        assert!(options["overrides"].get("a").is_none());
        assert_eq!(options["global"]["newPerDay"], 0);
    }

    #[test]
    fn study_ahead_counts_only_available_reviews_on_future_study_days() {
        let f = Fixture::new();
        let now = study::now();
        let day = study::current_day(&f.db, now).unwrap();
        let cards = ["today", "tomorrow", "later", "new", "hidden"].map(|id| basic(id, "Q", "A"));
        f.sync("a", &cards, now);
        f.db.lock().unwrap().execute(
            "update cards set reps=1, state=2, schedule_status='review', due_at=case id when 'today' then ?1 when 'later' then ?3 else ?2 end where id!='new'",
            params![now, day.end, day.offset_boundary(2).unwrap()],
        ).unwrap();
        card_state::edit(
            &f.db,
            vec!["hidden".into()],
            serde_json::from_value(json!([{"field":"suspended","value":true}])).unwrap(),
        )
        .unwrap();
        let selection: study::Selection =
            serde_json::from_value(json!({"dueAheadDays":1})).unwrap();
        assert_eq!(
            study_selection_count(&f.db, Some("a".into()), now, selection.clone()).unwrap(),
            1
        );
        let queue =
            study_queue(&f.db, Some("a".into()), now, false, Some(selection), None).unwrap();
        assert_eq!(queue[0].id, "tomorrow");
    }

    #[test]
    fn the_card_on_screen_stays_in_its_selection_after_its_flag_changes() {
        let f = Fixture::new();
        let now = study::now();
        f.sync(
            "a",
            &[basic("shown", "Q", "A"), basic("other", "Q", "A")],
            now,
        );
        let edit = |changes| {
            card_state::edit(
                &f.db,
                vec!["shown".into()],
                serde_json::from_value(changes).unwrap(),
            )
            .unwrap()
        };
        let selection: study::Selection = serde_json::from_value(json!({"flag":1})).unwrap();
        let queue = || {
            study_queue(
                &f.db,
                None,
                now,
                false,
                Some(selection.clone()),
                Some("shown"),
            )
            .unwrap()
            .into_iter()
            .map(|card| card.id)
            .collect::<Vec<_>>()
        };
        edit(json!([{"field":"flag","value":2}]));
        assert_eq!(queue(), ["shown"]);
        // Its schedule carries what the note's card dot shows.
        edit(json!([{"field":"suspended","value":true}]));
        assert!(queue().is_empty());
        let schedules = card_schedules(&f.db, "a".into()).unwrap();
        let shown = schedules.iter().find(|card| card.id == "shown").unwrap();
        assert_eq!((shown.suspended, shown.flag), (true, 2));
    }

    #[test]
    fn limit_waiting_counts_match_the_queue_in_each_scope_and_across_the_day() {
        let f = Fixture::new();
        let now = study::now();
        let day = study::current_day(&f.db, now).unwrap();
        f.sync("a", &[basic("a1", "Q", "A"), basic("a2", "Q", "A")], now);
        f.sync("b", &[basic("b1", "Q", "A"), basic("b2", "Q", "A")], now);
        study::set(
            &f.db,
            None,
            BTreeMap::from([("newPerDay".into(), json!(1))]),
            vec![],
        )
        .unwrap();
        let mut introduced = log(4);
        introduced.review_time = now;
        grade(
            &f.db,
            "a1".into(),
            0,
            reviewed(day.end + 1, 1),
            introduced,
            None,
        )
        .unwrap();
        let [a, b]: [ScopedCount; 2] = study_counts(&f.db, now, day.end, None)
            .unwrap()
            .try_into()
            .ok()
            .unwrap();
        assert_eq!((a.module.new, a.module.daily_limit.new), (0, 1));
        assert_eq!((b.module.new, b.module.daily_limit.new), (1, 1));
        assert_eq!((a.all.new, a.all.daily_limit.new), (0, 1));
        assert_eq!((b.all.new, b.all.daily_limit.new), (0, 2));
        assert!(study_queue(&f.db, None, now, false, None, None)
            .unwrap()
            .is_empty());
        let next = study_counts(&f.db, day.end, day.end, None).unwrap();
        assert_eq!(next.iter().map(|row| row.all.new).sum::<i64>(), 1);
        assert_eq!(
            next.iter().map(|row| row.all.daily_limit.new).sum::<i64>(),
            2
        );
        assert_eq!(
            study_queue(&f.db, None, day.end, false, None, None)
                .unwrap()
                .iter()
                .filter(|card| card.fsrs.state == 0)
                .count(),
            1
        );
    }

    #[test]
    fn an_older_window_cannot_restore_a_card_after_a_saved_deletion() {
        use yrs::{
            updates::encoder::Encode, Doc, ReadTxn, StateVector, Text, Transact, XmlElementPrelim,
            XmlFragment, XmlTextPrelim,
        };

        let f = Fixture::new();
        let doc = Doc::new();
        let root = doc.get_or_insert_xml_fragment("default");
        let text = {
            let mut txn = doc.transact_mut();
            let paragraph = root.push_back(&mut txn, XmlElementPrelim::empty("paragraph"));
            paragraph.push_back(&mut txn, XmlTextPrelim::new("card"))
        };
        let before = doc.transact().snapshot();
        let update = doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        crate::add_update(&f.db, "a".into(), update).unwrap();
        let card = || basic("card", "Question", "Answer");
        sync_cards_at_snapshot(
            &f.db,
            "a".into(),
            vec![card()],
            None,
            Some(before.encode_v1()),
        )
        .unwrap();
        assert_eq!(f.due(Some("a"), i64::MAX).len(), 1);

        let mut deletion = doc.transact_mut();
        text.remove_range(&mut deletion, 0, 4);
        let update = deletion.encode_update_v1();
        drop(deletion);
        let after = doc.transact().snapshot();
        assert_eq!(before.state_map, after.state_map);
        crate::add_update(&f.db, "a".into(), update).unwrap();
        sync_cards_at_snapshot(&f.db, "a".into(), vec![], None, Some(after.encode_v1())).unwrap();

        assert_eq!(
            sync_cards_at_snapshot(
                &f.db,
                "a".into(),
                vec![card()],
                None,
                Some(before.encode_v1())
            ),
            Err(crate::content::STALE_NOTE.to_owned()),
        );
        assert!(f.due(Some("a"), i64::MAX).is_empty());

        // An edit stored by another path (sync, worksheets) must not leave the
        // remembered snapshot of the last save looking current.
        let mut restore = doc.transact_mut();
        text.insert(&mut restore, 0, "card");
        let update = restore.encode_update_v1();
        drop(restore);
        f.db.lock()
            .unwrap()
            .execute(
                "insert into contents_updates (module_id, bytes, created_at) values ('a', ?1, 0)",
                [update],
            )
            .unwrap();
        assert_eq!(
            sync_cards_at_snapshot(&f.db, "a".into(), vec![], None, Some(after.encode_v1())),
            Err(crate::content::STALE_NOTE.to_owned()),
        );
        let current = doc.transact().snapshot();
        sync_cards_at_snapshot(
            &f.db,
            "a".into(),
            vec![card()],
            None,
            Some(current.encode_v1()),
        )
        .unwrap();
        assert_eq!(f.due(Some("a"), i64::MAX).len(), 1);
    }

    #[test]
    fn importing_history_is_atomic_skips_reviewed_cards_and_syncs() {
        let f = Fixture::new();
        f.sync("a", &[basic("one", "Q", "A"), basic("two", "Q", "A")], 10);
        crate::sync::sync_enable(&f.db, "test".into()).unwrap();
        f.db.lock()
            .unwrap()
            .execute("delete from sync_outbox", [])
            .unwrap();
        let history = |id: &str| CardHistory {
            card_id: id.into(),
            card: reviewed(5000, 2),
            logs: vec![log(3), log(4)],
            fsrs_model: "fsrs-7".into(),
        };
        assert_eq!(
            import_card_history(&f.db, vec![history("one"), history("missing")]).unwrap(),
            ["missing"]
        );
        assert_eq!(
            f.column::<i64>("select reps from cards where id = ?1", "one"),
            2
        );
        assert_eq!(
            f.column::<i64>(
                "select count(*) from review_log where card_id = ?1 and sync_id is not null",
                "one"
            ),
            2
        );
        let outbox: i64 =
            f.db.lock()
                .unwrap()
                .query_row("select count(*) from sync_outbox", [], |r| r.get(0))
                .unwrap();
        assert!(outbox > 0);
        assert_eq!(
            import_card_history(&f.db, vec![history("one")]).unwrap(),
            ["one"]
        );
        let mut bad = history("two");
        bad.logs[1].rating = 99;
        assert!(import_card_history(&f.db, vec![bad]).is_err());
        assert_eq!(
            f.column::<i64>("select reps from cards where id = ?1", "two"),
            0
        );
        assert_eq!(
            f.column::<i64>("select count(*) from review_log where card_id = ?1", "two"),
            0
        );
        let no_logs = CardHistory {
            card_id: "two".into(),
            card: reviewed(5000, 3),
            logs: vec![],
            fsrs_model: "fsrs-7".into(),
        };
        import_card_history(&f.db, vec![no_logs]).unwrap();
        assert_eq!(
            f.column::<i64>("select reps from cards where id = ?1", "two"),
            3
        );
    }

    #[test]
    fn persisted_card_id_golden_sibling_contract() {
        let vectors: Vec<serde_json::Value> =
            serde_json::from_str(include_str!("../tests/fixtures/card-ids.json")).unwrap();
        // Each vector's expected sibling is stored with a distinct review time;
        // the real availability query must find only basic forward/reverse pairs.
        for row in vectors {
            let id = row["id"].as_str().unwrap();
            let kind = row["kind"].as_str().unwrap();
            let f = Fixture::new();
            let module = "a";
            let mut content = basic(id, "Front", "Back");
            content.kind = kind.into();
            if kind == "occlusion" {
                let asset = f.asset();
                content.front = json!({"fileId": asset, "revealed": false});
                content.back = json!({"fileId": asset, "revealed": true});
            }
            let mut cards = vec![content];
            if let Some(sibling) = row["sibling"].as_str() {
                cards.push(basic(sibling, "Back", "Front"));
            }
            f.sync(module, &cards, 0);
            if let Some(sibling) = row["sibling"].as_str() {
                f.db.conn
                    .lock()
                    .unwrap()
                    .execute(
                        "update cards set last_review_at = 100 where id = ?1",
                        [sibling],
                    )
                    .unwrap();
            }
            let due = f.due(Some(module), 1_000_000);
            let card = due.iter().find(|card| card.id == id).unwrap();
            assert_eq!(
                card.available_at,
                if row["sibling"].is_string() {
                    600_100
                } else {
                    0
                },
                "{id}"
            );
        }
    }

    fn basic(id: &str, front: &str, back: &str) -> CardContent {
        CardContent {
            id: id.into(),
            kind: "basic".into(),
            front: json!([{ "type": "text", "text": front }]),
            back: json!([{ "type": "text", "text": back }]),
            section: Vec::new(),
        }
    }

    fn reviewed(due_at: i64, reps: i64) -> ReviewedCard {
        ReviewedCard {
            fsrs: FsrsState {
                due_at,
                stability: 3.9,
                stability_fast: 3.1,
                difficulty: 3.5,
                scheduled_days: 4.8,
                learning_step: 0,
                state: 2,
                schedule_status: "review".into(),
                last_review_at: Some(100),
            },
            reps,
            lapses: 0,
        }
    }

    fn log(rating: i64) -> ReviewLog {
        ReviewLog {
            before: FsrsState {
                due_at: 10,
                stability: 0.0,
                stability_fast: 0.0,
                difficulty: 0.0,
                scheduled_days: 0.0,
                learning_step: 0,
                state: 0,
                schedule_status: "new".into(),
                last_review_at: None,
            },
            rating,
            review_time: 100,
            duration_ms: Some(1200),
            fsrs_model: "fsrs-7".into(),
        }
    }

    fn undo(
        f: &Fixture,
        id: &str,
        expected_reps: i64,
        previous: &ReviewedCard,
        model: Option<&str>,
        time: i64,
    ) -> CommandResult<()> {
        undo_review(
            &f.db,
            id.into(),
            expected_reps,
            ReviewedCard {
                fsrs: previous.fsrs.clone(),
                reps: previous.reps,
                lapses: previous.lapses,
            },
            model.map(str::to_owned),
            time,
        )
    }

    fn review(f: &Fixture, id: &str, expected_reps: i64, due_at: i64) -> CommandResult<()> {
        review_card(
            &f.db,
            id.into(),
            expected_reps,
            reviewed(due_at, expected_reps + 1),
            log(3),
        )
    }

    #[test]
    fn queue_orders_due_cards_and_counts_the_same_rows() {
        let f = Fixture::new();
        f.sync("a", &[basic("z-older", "Older new", "A")], 10);
        f.sync(
            "a",
            &[
                basic("z-older", "Older new", "A"),
                basic("a-newer", "Newer new", "A"),
                basic("learning", "Learning", "A"),
                basic("review", "Review", "A"),
                basic("later", "Later", "A"),
                basic("deleted", "Deleted", "A"),
            ],
            20,
        );
        f.db.conn
            .lock()
            .unwrap()
            .execute_batch(
                "update cards set due_at = 10 where id in ('z-older', 'a-newer');
             update cards set state = 1, due_at = 22 where id = 'learning';
             update cards set state = 2, due_at = 15 where id = 'review';
             update cards set state = 3, due_at = 40 where id = 'later';
             update cards set deleted_at = 21 where id = 'deleted';",
            )
            .unwrap();

        let counts = due_counts(&f.db, 30, 40, None).unwrap();
        let count = &counts[0];
        assert_eq!(
            (count.count, count.learning, count.review, count.new),
            (4, 1, 1, 2)
        );
        assert_eq!(
            (count.later_learning, count.later_review, count.later_new),
            (1, 0, 0)
        );
        let ids = |now| {
            f.due(Some("a"), now)
                .into_iter()
                .map(|card| card.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(30), ["learning", "review", "z-older", "a-newer"]);
        assert_eq!(
            ids(40),
            ["learning", "later", "review", "z-older", "a-newer"]
        );

        review(&f, "learning", 0, 40).unwrap();
        assert_eq!(ids(30), ["review", "z-older", "a-newer"]);
        let count = &due_counts(&f.db, 30, 40, None).unwrap()[0];
        assert_eq!(
            (count.count, count.learning, count.review, count.new),
            (3, 0, 1, 2)
        );
        assert_eq!((count.later_learning, count.later_review), (1, 1));
    }

    #[test]
    fn created_today_cutoff_filters_new_cards_without_changing_schedules() {
        let f = Fixture::new();
        f.sync("a", &[basic("yesterday", "Q", "A")], 9);
        f.sync(
            "a",
            &[
                basic("yesterday", "Q", "A"),
                basic("today", "Q", "A"),
                basic("reviewed", "Q", "A"),
                basic("later", "Q", "A"),
            ],
            10,
        );
        review(&f, "reviewed", 0, 10).unwrap();
        let conn = f.db.conn.lock().unwrap();
        conn.execute("update cards set due_at = 15 where id = 'later'", [])
            .unwrap();
        drop(conn);
        let ids = |cutoff| {
            due_cards(&f.db, None, 20, cutoff)
                .unwrap()
                .into_iter()
                .map(|c| c.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(Some(10)), ["reviewed", "yesterday"]);
        assert_eq!(ids(None).len(), 4);
        let filtered = due_counts(&f.db, 12, 20, Some(10)).unwrap();
        assert_eq!(
            (
                filtered[0].count,
                filtered[0].new,
                filtered[0].review,
                filtered[0].later_new
            ),
            (2, 1, 1, 0)
        );
        let all = due_counts(&f.db, 12, 20, None).unwrap();
        assert_eq!((all[0].count, all[0].new, all[0].later_new), (3, 2, 1));
        assert_eq!(ids(Some(21)).len(), 4);
        assert_eq!(
            f.db.lock()
                .unwrap()
                .query_row("select due_at from cards where id = 'today'", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            10
        );
    }

    #[test]
    fn two_way_siblings_wait_ten_minutes_without_changing_fsrs_or_counts() {
        for (first, sibling) in [("block", "block:reverse"), ("block:reverse", "block")] {
            let f = Fixture::new();
            f.sync(
                "a",
                &[
                    basic("block", "Q", "A"),
                    basic("block:reverse", "A", "Q"),
                    basic("other", "Q2", "A2"),
                    basic("block:cloze", "C", "A"),
                ],
                10,
            );
            review(&f, first, 0, 900_000).unwrap();
            let ids = |now| {
                f.due(None, now)
                    .into_iter()
                    .map(|c| c.id)
                    .collect::<Vec<_>>()
            };
            assert_eq!(ids(100), ["block:cloze", "other"]);
            let counts = due_counts(&f.db, 100, 600_100, None).unwrap();
            assert_eq!((counts[0].count, counts[0].later_new), (2, 1));
            assert_eq!(
                due_counts(&f.db, 100, 600_099, None).unwrap()[0].later_new,
                0
            );
            let schedules = card_schedules(&f.db, "a".into()).unwrap();
            let reverse = schedules.iter().find(|card| card.id == sibling).unwrap();
            assert_eq!(reverse.due_at, 600_100);
            assert!(!ids(600_099).contains(&sibling.to_string()));
            assert!(ids(600_100).contains(&sibling.to_string()));
            let card = f
                .due(None, 600_100)
                .into_iter()
                .find(|c| c.id == sibling)
                .unwrap();
            let payload = serde_json::to_value(card).unwrap();
            assert_eq!(payload["availableAt"], 600_100);
            assert_eq!(
                payload["dueAt"], 10,
                "the scheduler still receives the FSRS due date"
            );
            assert_eq!(
                f.column::<i64>("select due_at from cards where id = ?1", sibling),
                10
            );

            // Undo releases the sibling immediately, including after reload.
            let mut previous = reviewed(10, 0);
            previous.fsrs.last_review_at = None;
            previous.fsrs.state = 0;
            undo(&f, first, 1, &previous, None, 100).unwrap();
            assert_eq!(ids(100).len(), 4);

            // If only the sibling remains, wait rather than reveal it immediately.
            review(&f, first, 0, 900_000).unwrap();
            f.sync(
                "a",
                &[basic("block", "Q", "A"), basic("block:reverse", "A", "Q")],
                110,
            );
            assert!(ids(110).is_empty());
            assert_eq!(ids(600_100), [sibling]);
        }
    }

    #[test]
    fn removing_reverse_soft_deletes_only_reverse_and_restore_keeps_history() {
        let f = Fixture::new();
        let forward = basic("block", "Front", "Back");
        let reverse = basic("block:reverse", "Back", "Front");
        f.sync("a", &[forward, reverse], 10);
        review(&f, "block", 0, 10).unwrap();
        f.sync("a", &[basic("block", "Front", "Back")], 20);
        assert_eq!(f.due(None, 30).len(), 1);
        assert_eq!(
            f.column::<i64>(
                "select deleted_at from cards where id = ?1",
                "block:reverse"
            ),
            20
        );
        f.sync(
            "a",
            &[
                basic("block", "Front", "Back"),
                basic("block:reverse", "Back", "Front"),
            ],
            30,
        );
        assert_eq!(
            f.column::<i64>("select reps from cards where id = ?1", "block"),
            1
        );
        assert_eq!(
            f.column::<i64>(
                "select created_at from cards where id = ?1",
                "block:reverse"
            ),
            10
        );
        assert_eq!(f.due(None, 600_100).len(), 2);
    }

    #[test]
    fn occlusion_edit_restore_and_missing_asset_share_the_review_lifecycle() {
        let f = Fixture::new();
        let asset = f.asset();
        let mut card = CardContent {
            id: "image:o:mask".into(),
            kind: "occlusion".into(),
            front: json!({"fileId":asset,"revealed":false}),
            back: json!({"fileId":asset,"revealed":true}),
            section: Vec::new(),
        };
        f.sync("a", std::slice::from_ref(&card), 10);
        review(&f, &card.id, 0, 500).unwrap();
        card.front["masks"] = json!([{"id":"mask","shape":"rectangle","x":0.1}]);
        f.sync("a", std::slice::from_ref(&card), 110);
        f.sync("a", &[], 120);
        assert!(f.due(None, 1000).is_empty());
        f.sync("a", std::slice::from_ref(&card), 130);
        let due = f.due(None, 1000);
        assert_eq!(due[0].reps, 1);
        assert_eq!(due[0].fsrs.due_at, 500);
        assert_eq!(due[0].front, card.front);
        f.db.conn
            .lock()
            .unwrap()
            .execute("delete from files where id = ?1", [&asset])
            .unwrap();
        f.sync("a", &[card], 140);
        assert!(f.due(None, 1000).is_empty());
        assert_eq!(
            f.column::<i64>(
                "select count(*) from review_log where card_id = ?1",
                "image:o:mask"
            ),
            1
        );
    }

    #[test]
    fn indexing_completeness_requires_a_conflict_free_snapshot_even_for_empty_notes() {
        let f = Fixture::new();
        let indexed = |id: &str| -> bool {
            f.db.conn
                .lock()
                .unwrap()
                .query_row(
                    "select exists(select 1 from card_indexed_modules where module_id = ?1)",
                    [id],
                    |row| row.get(0),
                )
                .unwrap()
        };
        assert!(!indexed("a"));
        f.sync("a", &[basic("shared", "Q", "A")], 10);
        assert!(indexed("a"));
        f.sync("b", &[], 10);
        assert!(indexed("b"));
        assert_eq!(f.sync("b", &[basic("shared", "Q", "A")], 20), ["shared"]);
        assert!(!indexed("b"));
        f.sync("b", &[basic("repaired", "Q", "A")], 30);
        assert!(indexed("b"));
    }

    #[test]
    fn a_card_keeps_the_latest_section_it_was_synced_with() {
        let f = Fixture::new();
        let mut card = basic("1", "Q", "A");
        card.section = vec!["Logic".into(), "Quantifiers".into()];
        f.sync("a", std::slice::from_ref(&card), 10);
        assert_eq!(f.due(None, 10)[0].section, ["Logic", "Quantifiers"]);
        card.section = vec!["Proofs".into()];
        f.sync("a", &[card], 20);
        assert_eq!(f.due(None, 20)[0].section, ["Proofs"]);
    }

    #[test]
    fn section_review_counts_match_its_queue_including_nested_titles_and_limits() {
        let f = Fixture::new();
        let now = study::now();
        let title = r#"Core / 'quotes' "and" [a]*"#;
        let in_section = vec![title.to_owned()];
        let nested = vec![title.to_owned(), "Quantifiers".to_owned()];
        let elsewhere = vec!["Other".to_owned(), title.to_owned()];
        let with_path = |id, path: &[String]| CardContent {
            section: path.to_vec(),
            ..basic(id, "Q", "A")
        };
        f.sync(
            "a",
            &[
                with_path("root", &in_section),
                with_path("nested", &nested),
                with_path("round-two", &nested),
                with_path("other", &elsewhere),
            ],
            now,
        );
        f.sync("b", &[with_path("different-module", &in_section)], now);
        let queue = |path: &[String]| {
            review_queue(&f.db, Some("a".into()), now, false, None, None, Some(path)).unwrap()
        };

        assert_eq!(queue(&in_section).len(), 3);
        assert_eq!(queue(&nested).len(), 2);
        assert_eq!(queue(&elsewhere).len(), 1);
        assert!(queue(&["Core".into()]).is_empty());

        let mut introduced = log(4);
        introduced.review_time = now;
        grade(
            &f.db,
            "round-two".into(),
            0,
            reviewed(now, 2),
            introduced,
            None,
        )
        .unwrap();
        study::set(
            &f.db,
            Some("a".into()),
            BTreeMap::from([("newPerDay".into(), json!(2))]),
            vec![],
        )
        .unwrap();

        let rows = review_sections(&f.db, "a", now, false).unwrap();
        for path in [&in_section, &nested, &elsewhere] {
            let row = rows.iter().find(|row| &row.path == path).unwrap();
            let cards = queue(path);
            assert_eq!(row.counts.count, cards.len() as i64);
            assert_eq!(
                row.counts.new,
                cards.iter().filter(|card| card.fsrs.state == 0).count() as i64
            );
        }
        let parent = rows.iter().find(|row| row.path == in_section).unwrap();
        assert_eq!(parent.counts.new, 1);
        assert_eq!(parent.counts.review, 1);
        assert_eq!(parent.counts.daily_limit.new, 1);
        assert_eq!(parent.practice, 3);

        card_state::edit(
            &f.db,
            vec!["root".into()],
            serde_json::from_value(json!([{"field":"buriedUntil","value":now + 60_000}])).unwrap(),
        )
        .unwrap();
        let cards = queue(&in_section);
        assert!(cards.iter().all(|card| card.id != "root"));
        let rows = review_sections(&f.db, "a", now, false).unwrap();
        let parent = rows.iter().find(|row| row.path == in_section).unwrap();
        assert_eq!(parent.counts.count, cards.len() as i64);
        assert_eq!(parent.counts.daily_limit.new, 0);
        assert_eq!(parent.practice, 2);

        let entries =
            review_section_queue(&f.db, "a", &in_section, now, false, None, None).unwrap();
        assert_eq!(entries.len() as i64, parent.counts.count);
        let ids: Vec<_> = entries.iter().map(|entry| entry.0.clone()).collect();
        assert_eq!(
            ids,
            cards.iter().map(|card| card.id.clone()).collect::<Vec<_>>()
        );
        assert_eq!(
            review_card_faces(&f.db, &ids[..1], now).unwrap()[0].id,
            ids[0]
        );
        assert!(review_card_faces(&f.db, &vec![ids[0].clone(); 33], now).is_err());
    }

    #[test]
    fn adding_sections_checks_every_note_again() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        let conn = f.db.conn.lock().unwrap();
        // The database as it was before sections.
        conn.execute_batch("alter table cards drop column section;")
            .unwrap();
        migrate_flashcards(&conn).unwrap();
        let indexed: i64 = conn
            .query_row("select count(*) from card_indexed_modules", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(indexed, 0);
        drop(conn);
        assert_eq!(f.due(None, 10)[0].section, Vec::<String>::new());
        // Opening the migrated database again leaves the index alone.
        f.sync("a", &[basic("1", "Q", "A")], 20);
        migrate_flashcards(&f.db.conn.lock().unwrap()).unwrap();
        assert!(f.column::<bool>(
            "select exists(select 1 from card_indexed_modules where module_id = ?1)",
            "a"
        ));
    }

    #[test]
    fn new_cards_are_due_immediately_and_counted_per_module() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A"), basic("2", "Q2", "A2")], 10);
        f.sync("b", &[basic("3", "Q3", "A3")], 20);
        assert!(f.due(None, 5).is_empty());
        let due = f.due(None, 20);
        assert_eq!(
            due.iter().map(|card| card.id.as_str()).collect::<Vec<_>>(),
            ["1", "2", "3"]
        );
        assert_eq!(due[0].module_name, "Algebra");
        assert_eq!(due[0].front, json!([{ "type": "text", "text": "Q" }]));
        assert_eq!(due[0].fsrs.schedule_status, "new");
        assert_eq!(f.due(Some("b"), 20).len(), 1);
        // A graduated card due again counts as review, not new.
        review(&f, "2", 0, 15).unwrap();
        assert_eq!(
            card_schedules(&f.db, "a".into()).unwrap(),
            vec![
                CardSchedule {
                    id: "1".into(),
                    due_at: 10,
                    last_review_at: None,
                    state: 0,
                    created_at: 10,
                    suspended: false,
                    flag: 0,
                },
                CardSchedule {
                    id: "2".into(),
                    due_at: 15,
                    last_review_at: Some(100),
                    state: 2,
                    created_at: 10,
                    suspended: false,
                    flag: 0,
                },
            ]
        );
        assert_eq!(
            due_counts(&f.db, 20, 20, None).unwrap(),
            vec![
                DueCount {
                    module_id: "a".into(),
                    count: 2,
                    new: 1,
                    learning: 0,
                    review: 1,
                    later_new: 0,
                    later_learning: 0,
                    later_review: 0,
                    daily_limit: DailyLimit::default(),
                },
                DueCount {
                    module_id: "b".into(),
                    count: 1,
                    new: 1,
                    learning: 0,
                    review: 0,
                    later_new: 0,
                    later_learning: 0,
                    later_review: 0,
                    daily_limit: DailyLimit::default(),
                },
            ]
        );
        // Before card 2 is due it counts only as later today, until the day ends.
        assert_eq!(
            due_counts(&f.db, 12, 15, None).unwrap()[0],
            DueCount {
                module_id: "a".into(),
                count: 1,
                new: 1,
                learning: 0,
                review: 0,
                later_new: 0,
                later_learning: 0,
                later_review: 1,
                daily_limit: DailyLimit::default(),
            }
        );
        assert_eq!(due_counts(&f.db, 12, 14, None).unwrap()[0].later_review, 0);
    }

    #[test]
    fn editing_content_keeps_the_schedule_and_history() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        review(&f, "1", 0, 5_000).unwrap();
        f.sync("a", &[basic("1", "Question", "Answer")], 20);

        let card = &f.due(None, 5_000)[0];
        assert_eq!(card.back, json!([{ "type": "text", "text": "Answer" }]));
        assert_eq!(card.fsrs, reviewed(5_000, 1).fsrs);
        assert_eq!(card.reps, 1);
        assert_eq!(card.fsrs_model.as_deref(), Some("fsrs-7"));
        let updated: i64 = f.column("select updated_at from cards where id = ?1", "1");
        assert_eq!(updated, 20);
        // An unchanged sync is not an edit.
        assert!(f
            .sync("a", &[basic("1", "Question", "Answer")], 30)
            .is_empty());
        let updated: i64 = f.column("select updated_at from cards where id = ?1", "1");
        assert_eq!(updated, 20);
    }

    #[test]
    fn missing_cards_are_soft_deleted_and_restored_with_their_state() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A"), basic("2", "Q2", "A2")], 10);
        review(&f, "1", 0, 50).unwrap();
        f.sync("b", &[basic("3", "Q3", "A3")], 10);

        f.sync("a", &[basic("2", "Q2", "A2")], 20);
        let deleted: Option<i64> = f.column("select deleted_at from cards where id = ?1", "1");
        assert_eq!(deleted, Some(20));
        assert_eq!(
            f.due(None, 100)
                .iter()
                .map(|c| c.id.as_str())
                .collect::<Vec<_>>(),
            ["2", "3"],
            "a deleted card is not due, and other modules are untouched"
        );
        assert!(review(&f, "1", 1, 60).is_err());

        f.sync("a", &[basic("1", "Q", "A"), basic("2", "Q2", "A2")], 30);
        let due = f.due(None, 100);
        let restored = due.iter().find(|card| card.id == "1").unwrap();
        assert_eq!(restored.reps, 1);
        assert_eq!(restored.fsrs.due_at, 50);
        let logs: i64 = f.column("select count(*) from review_log where card_id = ?1", "1");
        assert_eq!(logs, 1);
    }

    #[test]
    fn a_card_live_in_another_module_is_reported_not_moved() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        assert_eq!(
            f.sync("b", &[basic("1", "Q", "A"), basic("2", "Q", "A")], 20),
            ["1"]
        );
        let module: String = f.column("select module_id from cards where id = ?1", "1");
        assert_eq!(module, "a");
        assert_eq!(f.due(Some("b"), 20).len(), 1);

        // Cut from one note and pasted into another: the history moves along.
        f.sync("a", &[], 30);
        assert!(f
            .sync("b", &[basic("1", "Q", "A"), basic("2", "Q", "A")], 40)
            .is_empty());
        let module: String = f.column("select module_id from cards where id = ?1", "1");
        assert_eq!(module, "b");
    }

    #[test]
    fn reviews_update_the_card_and_log_atomically_and_reject_stale_submissions() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        review(&f, "1", 0, 5_000).unwrap();
        // A second submission computed from the same pre-review card.
        let error = review(&f, "1", 0, 9_000).unwrap_err();
        assert!(error.contains("reviewed elsewhere"), "{error}");

        let due_at: i64 = f.column("select due_at from cards where id = ?1", "1");
        assert_eq!(due_at, 5_000);
        let row: (i64, i64, String, i64, Option<i64>) =
            f.db.conn
                .lock()
                .unwrap()
                .query_one(
                    "select rating, review_time, schedule_status, due_at, duration_ms
                 from review_log where card_id = '1'",
                    [],
                    |row| {
                        Ok((
                            row.get(0)?,
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get(4)?,
                        ))
                    },
                )
                .unwrap();
        assert_eq!(row, (3, 100, "new".into(), 10, Some(1200)));
        assert!(review(&f, "missing", 0, 1)
            .unwrap_err()
            .contains("no longer exists"));
    }

    #[test]
    fn undoing_a_review_restores_the_card_and_drops_its_log_entry() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        let before: (i64, i64, String) =
            f.db.conn
                .lock()
                .unwrap()
                .query_one(
                    "select due_at, reps, schedule_status from cards where id = '1'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
        review(&f, "1", 0, 5_000).unwrap();
        let mut previous = reviewed(before.0, before.1);
        previous.fsrs.schedule_status = before.2.clone();
        previous.fsrs.last_review_at = None;

        // Only the review that left the card at this count can be undone.
        let error = undo(&f, "1", 0, &previous, None, 100).unwrap_err();
        assert!(error.contains("reviewed elsewhere"), "{error}");
        let error = undo(&f, "1", 1, &previous, None, 99).unwrap_err();
        assert!(error.contains("no longer the card's latest"), "{error}");

        undo(&f, "1", 1, &previous, None, 100).unwrap();
        let after: (i64, i64, String) =
            f.db.conn
                .lock()
                .unwrap()
                .query_one(
                    "select due_at, reps, schedule_status from cards where id = '1'",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
        assert_eq!(after, before);
        let logs: i64 = f.column("select count(*) from review_log where card_id = ?1", "1");
        assert_eq!(logs, 0);
        // Redo is the same review submitted again.
        review(&f, "1", 0, 5_000).unwrap();
    }

    #[test]
    fn deleting_a_module_removes_its_cards_and_reviews() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        f.sync("b", &[basic("2", "Q", "A")], 10);
        review(&f, "1", 0, 50).unwrap();
        review(&f, "2", 0, 50).unwrap();
        delete_module_data(&mut f.db.conn.lock().unwrap(), &f.dir.join("files"), "a").unwrap();

        let cards: i64 = f.column("select count(*) from cards where module_id = ?1", "a");
        let logs: i64 = f.column("select count(*) from review_log where card_id = ?1", "1");
        let other: i64 = f.column("select count(*) from review_log where card_id = ?1", "2");
        assert_eq!((cards, logs, other), (0, 0, 1));
    }
    #[test]
    fn sidebar_counts_compute_availability_once_per_card() {
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };

        let f = Fixture::new();
        let conn = f.db.lock().unwrap();
        conn.execute_batch(
            "with recursive n(i) as (values(1) union all select i+1 from n where i<30000)
             insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at)
             select 'id-'||i,'a','basic','[]','[]',10,0,0 from n;",
        )
        .unwrap();
        let work = Arc::new(AtomicUsize::new(0));
        let counter = work.clone();
        conn.progress_handler(
            1000,
            Some(move || {
                counter.fetch_add(1000, Ordering::Relaxed);
                false
            }),
        )
        .unwrap();
        let counts = read_due_counts(&conn, 30, 30, None).unwrap();
        assert_eq!((counts[0].count, counts[0].new), (30_000, 30_000));
        let instructions = work.load(Ordering::Relaxed);
        eprintln!("sidebar count used {instructions} SQLite instructions");
        assert!(
            instructions < 4_000_000,
            "sidebar count used {instructions} SQLite instructions"
        );
    }

    #[test]
    fn retaining_a_card_after_the_cutoff_reserves_its_new_slot() {
        let f = Fixture::new();
        let day = study::current_day(&f.db, study::now()).unwrap();
        let now = day.start + 1000;
        f.sync("a", &[basic("old", "Q", "A")], day.start - 1);
        f.sync("b", &[basic("retained", "Q", "A")], day.start + 1);
        study::set(
            &f.db,
            None,
            BTreeMap::from([("newPerDay".into(), json!(1))]),
            vec![],
        )
        .unwrap();
        let ids = |retained| {
            study_queue(&f.db, None, now, true, None, retained)
                .unwrap()
                .into_iter()
                .map(|card| card.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(ids(None), ["old"]);
        assert_eq!(ids(Some("retained")), ["retained"]);
        card_state::edit(
            &f.db,
            vec!["retained".into()],
            vec![card_state::Edit::Suspended(true)],
        )
        .unwrap();
        assert_eq!(ids(Some("retained")), ["old"]);
    }

    #[test]
    fn daily_new_limit_counts_introductions_from_the_pre_review_state() {
        let f = Fixture::new();
        let day = study::current_day(&f.db, study::now()).unwrap();
        let now = day.start + 10_000;
        f.sync(
            "a",
            &[
                basic("imported", "Mature", "A"),
                basic("unused", "New", "B"),
            ],
            day.start - 1,
        );
        study::set(
            &f.db,
            None,
            BTreeMap::from([("newPerDay".into(), json!(1))]),
            vec![],
        )
        .unwrap();
        let mut mature = reviewed(now, 12);
        mature.fsrs.last_review_at = Some(day.start - 1);
        import_card_history(
            &f.db,
            vec![CardHistory {
                card_id: "imported".into(),
                card: mature,
                logs: vec![],
                fsrs_model: "fsrs-7".into(),
            }],
        )
        .unwrap();
        let ids = || {
            study_queue(&f.db, None, now + 3, false, None, None)
                .unwrap()
                .into_iter()
                .map(|card| card.id)
                .collect::<Vec<_>>()
        };
        let mut first_retained_log = log(3);
        first_retained_log.before.state = 2;
        first_retained_log.review_time = now;
        review_card(
            &f.db,
            "imported".into(),
            12,
            reviewed(day.end + 1, 13),
            first_retained_log,
        )
        .unwrap();
        assert_eq!(ids(), ["unused"]);

        card_state::edit(
            &f.db,
            vec!["imported".into()],
            vec![card_state::Edit::ResetAt(Some(now + 1))],
        )
        .unwrap();
        let (before, revision) = {
            let conn = f.db.lock().unwrap();
            (
                read_schedule(&conn, "imported", true).unwrap().0,
                card_state::schedule_revision(&conn, "imported").unwrap(),
            )
        };
        let mut introduction = log(3);
        introduction.before = before.fsrs.clone();
        introduction.review_time = now + 2;
        grade(
            &f.db,
            "imported".into(),
            13,
            reviewed(day.end + 1, 1),
            introduction,
            Some(GradeGuard {
                schedule: before,
                revision,
                replay_effects: None,
            }),
        )
        .unwrap();
        assert!(ids().is_empty());
    }

    #[test]
    fn a_grade_cannot_consume_a_replaced_reset_with_the_same_schedule() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        let reset = |at| {
            card_state::edit(
                &f.db,
                vec!["1".into()],
                vec![card_state::Edit::ResetAt(Some(at))],
            )
            .unwrap()
        };
        reset(20);
        let guard = {
            let conn = f.db.lock().unwrap();
            GradeGuard {
                schedule: read_schedule(&conn, "1", true).unwrap().0,
                revision: card_state::schedule_revision(&conn, "1").unwrap(),
                replay_effects: None,
            }
        };
        reset(30);
        reset(20);
        assert_eq!(
            read_schedule(&f.db.lock().unwrap(), "1", true).unwrap().0,
            guard.schedule
        );
        assert!(
            grade(&f.db, "1".into(), 0, reviewed(1000, 1), log(3), Some(guard))
                .err()
                .unwrap()
                .contains("changed elsewhere")
        );
        assert!(history(&f.db, "1".into()).unwrap().logs.is_empty());
    }

    #[test]
    fn guarded_review_round_trips_every_float_in_the_schedule() {
        let f = Fixture::new();
        f.sync("a", &[basic("1", "Q", "A")], 10);
        let value = 0.11100008820619403_f64;
        f.db.lock().unwrap().execute(
            "update cards set stability=?1,stability_fast=?1,difficulty=?1,scheduled_days=?1 where id='1'",
            [value],
        ).unwrap();
        let history = crate::dispatch(&f, "card_history", r#"{"cardId":"1"}"#).unwrap();
        let raw = history
            .strip_prefix(r#"{"schedule":"#)
            .unwrap()
            .split_once(r#","logs":"#)
            .unwrap()
            .0;
        let args = format!(
            r#"{{"cardId":"1","expectedReps":0,"expectedSchedule":{raw},"card":{},"log":{}}}"#,
            serde_json::to_string(&reviewed(5_000, 1)).unwrap(),
            serde_json::to_string(&log(3)).unwrap(),
        );

        // A real one-ULP edit still invalidates the prior schedule.
        f.db.lock()
            .unwrap()
            .execute(
                "update cards set stability=?1 where id='1'",
                [f64::from_bits(value.to_bits() + 1)],
            )
            .unwrap();
        assert!(crate::dispatch(&f, "review_card", &args)
            .unwrap_err()
            .to_string()
            .contains("changed elsewhere"));
        f.db.lock()
            .unwrap()
            .execute("update cards set stability=?1 where id='1'", [value])
            .unwrap();
        crate::dispatch(&f, "review_card", &args).unwrap();
    }

    #[test]
    fn undo_of_superseded_card_state_keeps_the_entire_newer_schedule() {
        let f = Fixture::new();
        let now = study::now();
        f.sync("a", &[basic("1", "Q", "A")], now);
        let edit = |edits: serde_json::Value| {
            crate::dispatch(
                &f,
                "set_card_state",
                &serde_json::json!({"cardIds": ["1"], "edits": edits}).to_string(),
            )
            .unwrap()
        };
        let due = serde_json::json!({"due": now + 86_400_000, "setAt": now});
        let token = edit(serde_json::json!([
            {"field": "dueOverride", "value": due},
            {"field": "resetAt", "value": now},
        ]));
        edit(serde_json::json!([{"field": "resetAt", "value": now + 1}]));
        let result =
            crate::dispatch(&f, "undo_card_state", &format!(r#"{{"token":{token}}}"#)).unwrap();
        assert_eq!(result, "null");
        let state: serde_json::Value = serde_json::from_str(
            &crate::dispatch(&f, "card_history", r#"{"cardId":"1"}"#).unwrap(),
        )
        .unwrap();
        assert_eq!(state["schedule"]["metadata"]["dueOverride"], due);
        assert_eq!(state["schedule"]["metadata"]["resetAt"], now + 1);
    }

    #[test]
    fn reset_grade_undo_and_redo_keep_history_and_restore_sibling_availability() {
        let f = Fixture::new();
        let now = study::now();
        study::apply_anki_defaults(&f.db).unwrap();
        let day = study::current_day(&f.db, now).unwrap();
        let mut first = basic("group:a", "A", "B");
        first.kind = "cloze".into();
        let mut second = basic("group:b", "B", "C");
        second.kind = "cloze".into();
        f.sync("a", &[first, second], day.start - 2000);
        let set = |edit| card_state::edit(&f.db, vec!["group:a".into()], vec![edit]).unwrap();
        let ids = |at| {
            study_queue(&f.db, Some("a".into()), at, false, None, None)
                .unwrap()
                .into_iter()
                .map(|card| card.id)
                .collect::<Vec<_>>()
        };
        let mut original = reviewed(now + 1000, 1);
        original.fsrs.last_review_at = Some(day.start - 1000);
        let mut original_log = log(3);
        original_log.review_time = day.start - 1000;
        review_card(&f.db, "group:a".into(), 0, original, original_log).unwrap();
        // Make the sibling available before this day's review.
        assert_eq!(ids(now), ["group:a", "group:b"]);
        let reset = set(card_state::Edit::ResetAt(Some(now)));
        let grade_one = || {
            let schedule = history(&f.db, "group:a".into()).unwrap().schedule;
            assert_eq!(schedule.reps, 0);
            assert_eq!(schedule.stored_reps, Some(1));
            let before = ReviewedCard {
                fsrs: schedule.fsrs,
                reps: schedule.reps,
                lapses: schedule.lapses,
            };
            let mut result = reviewed(day.end + 1_000, 1);
            result.fsrs.last_review_at = Some(now + 1);
            let mut new_log = log(3);
            new_log.before = before.fsrs.clone();
            new_log.review_time = now + 1;
            grade(
                &f.db,
                "group:a".into(),
                1,
                result,
                new_log,
                Some(GradeGuard {
                    schedule: before,
                    revision: schedule.schedule_revision,
                    replay_effects: None,
                }),
            )
            .unwrap()
        };
        let receipt = grade_one();
        assert_eq!(history(&f.db, "group:a".into()).unwrap().logs.len(), 2);
        assert!(ids(now + 2).is_empty());
        assert!(ids(day.end).contains(&"group:b".into()));
        undo_grade(
            &f.db,
            "group:a".into(),
            1,
            receipt.previous,
            receipt.previous_fsrs_model,
            now + 1,
            Some(receipt.effects),
        )
        .unwrap();
        assert_eq!(history(&f.db, "group:a".into()).unwrap().logs.len(), 1);
        assert_eq!(ids(now + 2), ["group:b", "group:a"]);
        grade_one();
        assert!(ids(now + 2).is_empty());
        let undo_reset = card_state::revert(&f.db, reset, false).unwrap().unwrap();
        card_state::revert(&f.db, undo_reset, false).unwrap();
        assert_eq!(history(&f.db, "group:a".into()).unwrap().schedule.reps, 1);
    }

    #[test]
    fn redo_replays_grade_effects_after_study_options_change() {
        let f = Fixture::new();
        let now = study::now();
        f.sync(
            "a",
            &[basic("pair", "Q", "A"), basic("pair:reverse", "A", "Q")],
            now - 10,
        );
        let set = |patch| study::set(&f.db, None, patch, vec![]).unwrap();
        let options = || serde_json::to_value(study::get(&f.db).unwrap()).unwrap();
        assert_eq!(options()["global"]["leechAction"], "off");
        study::apply_anki_defaults(&f.db).unwrap();
        assert_eq!(options()["global"]["leechAction"], "tag");
        set(BTreeMap::from([
            ("leechThreshold".into(), json!(1)),
            ("leechAction".into(), json!("tagAndSuspend")),
        ]));
        let rate = |replay_effects| {
            let (schedule, _) = read_schedule(&f.db.lock().unwrap(), "pair", true).unwrap();
            let mut after = reviewed(now + 1000, 1);
            after.lapses = 1;
            after.fsrs.last_review_at = Some(now);
            let mut entry = log(1);
            entry.before.state = 2;
            entry.review_time = now;
            grade(
                &f.db,
                "pair".into(),
                0,
                after,
                entry,
                Some(GradeGuard {
                    schedule,
                    revision: card_state::ScheduleRevision::default(),
                    replay_effects,
                }),
            )
            .unwrap()
        };
        let state = |id: &str| {
            history(&f.db, id.into())
                .unwrap()
                .schedule
                .metadata
                .unwrap()
        };
        let original = rate(None);
        assert!(state("pair").suspended);
        assert_eq!(state("pair").tags, ["leech"]);
        let buried = state("pair:reverse").buried_until.unwrap();
        let replay = undo_grade(
            &f.db,
            "pair".into(),
            1,
            original.previous,
            original.previous_fsrs_model,
            now,
            Some(original.effects),
        )
        .unwrap();
        assert!(!state("pair").suspended);
        assert_eq!(state("pair:reverse").buried_until, None);
        set(BTreeMap::from([
            ("leechAction".into(), json!("off")),
            ("burySiblings".into(), json!(false)),
        ]));
        rate(Some(replay));
        assert!(state("pair").suspended);
        assert_eq!(state("pair").tags, ["leech"]);
        assert_eq!(state("pair:reverse").buried_until, Some(buried));
    }

    #[test]
    fn leech_suspension_is_undoable_and_learning_remains_available_at_the_review_cap() {
        let f = Fixture::new();
        let now = study::now();
        let day = study::current_day(&f.db, now).unwrap();
        f.sync(
            "a",
            &[basic("leech", "one", "one"), basic("review", "two", "two")],
            day.start - 3000,
        );
        study::set(
            &f.db,
            None,
            serde_json::from_value(json!({
                "leechThreshold":1, "leechAction":"tagAndSuspend", "reviewsPerDay":1,
            }))
            .unwrap(),
            vec![],
        )
        .unwrap();
        for id in ["leech", "review"] {
            let mut result = reviewed(now, 1);
            result.fsrs.last_review_at = Some(day.start - 1000);
            let mut entry = log(3);
            entry.review_time = day.start - 1000;
            review_card(&f.db, id.into(), 0, result, entry).unwrap();
        }
        let mut result = reviewed(now + 2, 2);
        result.lapses = 1;
        result.fsrs.state = 3;
        result.fsrs.last_review_at = Some(now + 1);
        let mut entry = log(1);
        entry.before.state = 2;
        entry.review_time = now + 1;
        let receipt = grade(&f.db, "leech".into(), 1, result, entry, None).unwrap();
        let metadata = history(&f.db, "leech".into())
            .unwrap()
            .schedule
            .metadata
            .unwrap();
        assert!(metadata.suspended);
        assert_eq!(metadata.tags, ["leech"]);
        assert!(study_queue(&f.db, None, now + 2, false, None, None)
            .unwrap()
            .is_empty());
        let edit = |suspended| {
            card_state::edit(
                &f.db,
                vec!["leech".into()],
                vec![card_state::Edit::Suspended(suspended)],
            )
            .unwrap()
        };
        let unsuspend = edit(false);
        let queue = study_queue(&f.db, None, now + 2, false, None, None).unwrap();
        assert_eq!(
            queue.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["leech"]
        );
        assert_eq!(queue[0].fsrs.state, 3);
        card_state::revert(&f.db, unsuspend, false).unwrap();
        undo_grade(
            &f.db,
            "leech".into(),
            2,
            receipt.previous,
            receipt.previous_fsrs_model,
            now + 1,
            Some(receipt.effects),
        )
        .unwrap();
        let restored = history(&f.db, "leech".into()).unwrap();
        let metadata = restored.schedule.metadata.unwrap();
        assert!(!metadata.suspended);
        assert!(metadata.tags.is_empty());
        assert_eq!(restored.logs.len(), 1);
        assert_eq!(
            study_queue(&f.db, None, now + 2, false, None, None)
                .unwrap()
                .len(),
            1
        );
    }
}
