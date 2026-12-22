//! Cards' schedules and review logs, in the terms the converter replays.
use super::{AnkiCard, AnkiReview, CardKind};
use crate::CommandResult;
use rusqlite::Connection;
use std::collections::HashMap;

struct RawCard {
    pub id: i64,
    pub nid: i64,
    pub ord: i64,
    /// The deck the card belongs to, not the filtered deck it is borrowed by.
    pub did: i64,
    kind: i64,
    queue: i64,
    due: i64,
    interval: i64,
    factor: i64,
    flag: u8,
    filtered: bool,
    reps: i64,
    lapses: i64,
}

fn db_err(error: rusqlite::Error) -> String {
    format!("The Anki collection could not be read: {error}")
}

pub fn read(conn: &Connection) -> CommandResult<(HashMap<i64, Vec<AnkiCard>>, usize)> {
    // Review dates count from creation day; rollover/creationOffset may shift this by hours.
    let created: i64 = conn
        .query_row("select crt from col", [], |row| row.get(0))
        .unwrap_or(0);
    let (mut reviews, omitted) = read_reviews(conn)?;
    let mut query = conn
        .prepare(
            "select id, nid, ord, case when odid != 0 then odid else did end,
                    type, queue, case when odid != 0 then odue else due end,
                    ivl, factor, reps, lapses, flags & 7, odid != 0
             from cards order by nid, ord",
        )
        .map_err(db_err)?;
    let rows = query
        .query_map([], |row| {
            Ok(RawCard {
                id: row.get(0)?,
                nid: row.get(1)?,
                ord: row.get(2)?,
                did: row.get(3)?,
                kind: row.get(4)?,
                queue: row.get(5)?,
                due: row.get(6)?,
                interval: row.get(7)?,
                factor: row.get(8)?,
                reps: row.get(9)?,
                lapses: row.get(10)?,
                flag: row.get(11)?,
                filtered: row.get(12)?,
            })
        })
        .map_err(db_err)?;
    let mut cards = HashMap::<_, Vec<_>>::new();
    for row in rows {
        let raw = row.map_err(db_err)?;
        cards
            .entry(raw.nid)
            .or_default()
            .push(raw.into_card(created, &mut reviews));
    }
    Ok((
        cards,
        omitted + reviews.values().map(Vec::len).sum::<usize>(),
    ))
}

fn read_reviews(conn: &Connection) -> CommandResult<(HashMap<i64, Vec<AnkiReview>>, usize)> {
    let mut reviews: HashMap<i64, Vec<AnkiReview>> = HashMap::new();
    // Some packages exported without history have no log table.
    if !super::collection::table_exists(conn, "revlog")? {
        return Ok((reviews, 0));
    }
    let mut statement = conn
        .prepare("select cid, id, ease, time, type, factor, lastIvl from revlog order by cid, id")
        .map_err(db_err)?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })
        .map_err(db_err)?;
    let mut omitted = 0;
    for row in rows {
        let (cid, time, rating, duration_ms, kind, factor, previous_interval) =
            row.map_err(db_err)?;
        // Filtered reviews have no ease factor when rescheduling is disabled.
        if !(1..=4).contains(&rating) || !(0..=3).contains(&kind) || (kind == 3 && factor == 0) {
            omitted += 1;
            continue;
        }
        reviews.entry(cid).or_default().push(AnkiReview {
            time,
            rating,
            duration_ms,
            kind: match kind {
                0 if previous_interval == 0 => CardKind::New,
                0 => CardKind::Learning,
                2 => CardKind::Relearning,
                _ => CardKind::Review,
            },
            previous_interval_days: interval_days(previous_interval),
        });
    }
    Ok((reviews, omitted))
}

impl RawCard {
    fn into_card(self, created: i64, reviews: &mut HashMap<i64, Vec<AnkiReview>>) -> AnkiCard {
        let kind = match self.kind {
            1 => CardKind::Learning,
            2 => CardKind::Review,
            3 => CardKind::Relearning,
            _ => CardKind::New,
        };
        // A filtered queue describes the borrowed due value, not odue.
        // Learning and relearning can be due either intraday (epoch seconds)
        // or on a collection-relative day, even when buried or suspended.
        let due = match kind {
            CardKind::New => None,
            CardKind::Learning | CardKind::Relearning
                if (!self.filtered && self.queue == 1) || self.due >= 100_000_000 =>
            {
                Some(self.due.saturating_mul(1000))
            }
            _ => Some(
                created
                    .saturating_add(self.due.saturating_mul(86_400))
                    .saturating_mul(1000),
            ),
        };
        AnkiCard {
            deck_id: self.did,
            ord: self.ord,
            mask: None,
            kind,
            suspended: self.queue == -1,
            buried: matches!(self.queue, -2 | -3),
            flag: self.flag,
            guid: String::new(),
            tags: Vec::new(),
            original_ord: self.ord,
            original_model: None,
            due,
            interval_days: interval_days(self.interval),
            ease: self.factor as f64 / 1000.0,
            reps: self.reps,
            lapses: self.lapses,
            reviews: reviews.remove(&self.id).unwrap_or_default(),
        }
    }
}

// A negative interval counts seconds.
fn interval_days(interval: i64) -> f64 {
    if interval < 0 {
        -(interval as f64) / 86_400.0
    } else {
        interval as f64
    }
}
