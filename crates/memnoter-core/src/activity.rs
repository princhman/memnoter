use crate::{db_err, CommandResult, Db};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    module_id: String,
    day: String,
    reviews: i64,
}

pub fn history(db: &Db) -> CommandResult<Vec<Activity>> {
    let conn = db.lock()?;
    let mut stmt = conn
        .prepare(
            "select c.module_id, date(l.review_time / 1000, 'unixepoch', 'localtime') as day, count(*)
             from review_log l join cards c on c.id = l.card_id
             where c.deleted_at is null
             group by c.module_id, day",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(Activity {
                module_id: row.get(0)?,
                day: row.get(1)?,
                reviews: row.get(2)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}
