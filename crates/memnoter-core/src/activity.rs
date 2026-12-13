use crate::{db_err, CommandResult, Db};
use rusqlite::{params, Connection};

// Local aggregate, independent of note compaction. Never retain the text itself.
pub fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "create table if not exists writing_activity (
            module_id text not null references modules(id) on delete cascade,
            section_id text not null,
            day text not null,
            words integer not null,
            active_ms integer not null,
            primary key(module_id, section_id, day)
        );",
    )
    .map_err(db_err)
}

pub fn record(
    db: &Db,
    module: String,
    section: String,
    at: i64,
    words: i64,
    active_ms: i64,
) -> CommandResult<()> {
    db.lock()?
        .execute(
            "insert into writing_activity(module_id, section_id, day, words, active_ms)
         select id, ?2, date(?3 / 1000, 'unixepoch', 'localtime'), ?4, ?5 from modules where id = ?1
         on conflict(module_id, section_id, day) do update set
         words = words + excluded.words, active_ms = active_ms + excluded.active_ms",
            params![module, section, at, words.max(0), active_ms.max(0)],
        )
        .map(|_| ())
        .map_err(db_err)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    module_id: String,
    day: String,
    reviews: i64,
    active_ms: i64,
    studied_delta: i64,
    long_delta: i64,
    words: i64,
    section_id: Option<String>,
}

pub fn history(db: &Db) -> CommandResult<Vec<Activity>> {
    let conn = db.lock()?;
    // Each log stores the interval BEFORE grading. The next row (or the
    // current card) gives the result, including cards that lapse later.
    let mut stmt = conn
        .prepare(
            "with grades as (
            select c.module_id, date(l.review_time / 1000, 'unixepoch', 'localtime') as day,
                   min(60000, max(0, coalesce(l.duration_ms, 0))) as elapsed,
                   row_number() over history as rating_number,
                   lead(l.scheduled_days, 1, c.scheduled_days) over history as after_days,
                   l.scheduled_days as before_days
            from review_log l join cards c on c.id = l.card_id
            where c.deleted_at is null
            window history as (partition by l.card_id order by l.review_time, l.id)
        )
        select module_id, day, count(*), sum(elapsed), sum(rating_number = 1),
               sum((after_days >= 30) - (rating_number > 1 and before_days >= 30)), 0, null
        from grades group by module_id, day
        union all
        select module_id, day, 0, active_ms, 0, 0, words, section_id from writing_activity",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Activity {
                module_id: row.get(0)?,
                day: row.get(1)?,
                reviews: row.get(2)?,
                active_ms: row.get(3)?,
                studied_delta: row.get(4)?,
                long_delta: row.get(5)?,
                words: row.get(6)?,
                section_id: row.get(7)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}
