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
    let hour = crate::study::day_start_hour(&conn)?;
    let mut stmt = conn
        .prepare(
            "select c.module_id,
                 date(l.review_time / 1000, 'unixepoch', 'localtime',
                     case when cast(strftime('%H',l.review_time / 1000,'unixepoch','localtime') as integer) < ?1
                          then '-1 day' else '+0 days' end) as day,
                 count(*)
             from review_log l join cards c on c.id = l.card_id
             group by c.module_id, day",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([hour], |row| {
            Ok(Activity {
                module_id: row.get(0)?,
                day: row.get(1)?,
                reviews: row.get(2)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}
