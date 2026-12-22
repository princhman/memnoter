//! Cards' schedules and review logs, in the terms the converter replays.
use super::{AnkiCard, AnkiReview, CardKind};
use crate::CommandResult;
use rusqlite::Connection;
use std::collections::HashMap;

pub struct RawCard {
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

/// Every card, ordered by note and template, the review log by card id, and
/// the collection's creation time.
type Cards = (Vec<RawCard>, HashMap<i64, Vec<AnkiReview>>, i64, usize);

pub fn read(conn: &Connection) -> CommandResult<Cards> {
    // Review dates count from creation day; rollover/creationOffset may shift this by hours.
    let created: i64 = conn
        .query_row("select crt from col", [], |row| row.get(0))
        .unwrap_or(0);
    let cards = conn
        .prepare(
            "select id, nid, ord, case when odid != 0 then odid else did end,
                    type, queue, case when odid != 0 then odue else due end,
                    ivl, factor, reps, lapses, flags & 7, odid != 0
             from cards order by nid, ord",
        )
        .map_err(db_err)?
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
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    let mut reviews: HashMap<i64, Vec<AnkiReview>> = HashMap::new();
    let rows = conn
        .prepare("select cid, id, ease, time, type, factor, lastIvl from revlog order by cid, id")
        .and_then(|mut statement| {
            statement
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
                })?
                .collect::<Result<Vec<_>, _>>()
        })
        // A package exported without history has no log.
        .unwrap_or_default();
    let mut omitted = 0;
    for (cid, time, rating, duration_ms, kind, factor, previous_interval) in rows {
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
    Ok((cards, reviews, created, omitted))
}

impl RawCard {
    pub fn into_card(self, created: i64, reviews: &mut HashMap<i64, Vec<AnkiReview>>) -> AnkiCard {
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
