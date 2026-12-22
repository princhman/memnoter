//! Review statistics for one module or all of them, with Anki's definitions
//! where it has them.
//!
//! - A review is one answer in the log. Undone reviews leave the log.
//! - Correct is any rating but Again.
//! - Young and mature are reviews of cards that were in the review state, with
//!   an interval under, or at least, 21 days. Everything else (new, learning,
//!   relearning) is learning.
//! - A study day starts at `day_start_hour` on the local clock.
//! - Cards are counted as they are scheduled now: a reset card is new, and a
//!   due date set by hand replaces the scheduler's. Suspended cards are a state
//!   of their own and are never due.

use std::collections::{BTreeMap, HashMap};

use chrono::{DateTime, Duration, Local, NaiveDate, NaiveDateTime, TimeZone, Timelike};
use rusqlite::{params, Connection};

use crate::{cards::review_availability, db_err, CommandResult, Db};

// Every UTC offset and daylight saving change falls on a quarter hour, so all
// reviews in one quarter hour share a study day and an hour of the day.
const SLOT_MS: i64 = 15 * 60 * 1000;
// Anki's default "maximum answer seconds": a card left open doesn't count more.
const MAX_ANSWER_MS: i64 = 60_000;
// The last 1 month, 3 months, 1 year, and all time, in study days.
const PERIODS: [i64; 4] = [30, 90, 365, i64::MAX];
const FUTURE_DAYS: usize = 90;

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Statistics {
    /// The current study day, `YYYY-MM-DD`.
    day: String,
    today: Today,
    streak: Streak,
    /// Days with at least one review, oldest first.
    days: Vec<Day>,
    retention_today: Retention,
    retention_week: Retention,
    /// In the order of `PERIODS`.
    periods: [Period; 4],
    future_due: FutureDue,
    cards: Cards,
}

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Today {
    reviews: i64,
    cards: i64,
    time_ms: i64,
    /// Reviews with a recorded duration; imported history has none.
    timed: i64,
    correct: i64,
    mature: i64,
    mature_correct: i64,
}

#[derive(Debug, Default, serde::Serialize)]
struct Streak {
    /// Consecutive days up to today, or to yesterday before today's first review.
    current: i64,
    longest: i64,
}

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Day {
    day: String,
    learning: i64,
    young: i64,
    mature: i64,
    time_ms: i64,
    timed: i64,
}

#[derive(Debug, Default, Clone, Copy, serde::Serialize)]
struct Share {
    passed: i64,
    total: i64,
}

#[derive(Debug, Default, Clone, Copy, serde::Serialize)]
struct Retention {
    young: Share,
    mature: Share,
}

impl Retention {
    fn add(&mut self, group: usize, passed: bool, count: i64) {
        let share = match group {
            YOUNG => &mut self.young,
            MATURE => &mut self.mature,
            _ => return,
        };
        share.total += count;
        if passed {
            share.passed += count;
        }
    }
}

const YOUNG: usize = 1;
const MATURE: usize = 2;

#[derive(Debug, Default, serde::Serialize)]
struct Period {
    retention: Retention,
    /// Again, Hard, Good and Easy counts for learning, young and mature.
    buttons: [[i64; 4]; 3],
    /// Reviews and correct reviews for each hour of the local clock.
    hours: [[i64; 2]; 24],
}

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct FutureDue {
    /// Cards whose due day has passed, apart from buried ones.
    overdue: i64,
    /// Cards due on each study day, starting today.
    days: Vec<i64>,
    /// Anki's daily load: the sum of 1 / interval over cards not new.
    daily_load: f64,
}

#[derive(Debug, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Cards {
    new: i64,
    learning: i64,
    young: i64,
    mature: i64,
    suspended: i64,
    /// Review cards per whole day of interval, shortest first.
    intervals: Vec<(i64, i64)>,
    /// Cards with a memory state in ten equal steps of difficulty, 0% to 100%.
    difficulty: [i64; 10],
    /// 0 to 100.
    median_difficulty: Option<f64>,
}

struct Clock {
    day_start_hour: u32,
}

impl Clock {
    fn local(&self, ms: i64) -> Option<NaiveDateTime> {
        DateTime::from_timestamp_millis(ms).map(|at| at.with_timezone(&Local).naive_local())
    }

    // Wall-clock arithmetic, so a 23 or 25 hour day stays one day.
    fn day_of(&self, local: NaiveDateTime) -> NaiveDate {
        (local - Duration::hours(self.day_start_hour.into())).date()
    }

    fn day(&self, ms: i64) -> CommandResult<NaiveDate> {
        self.local(ms)
            .map(|local| self.day_of(local))
            .ok_or_else(|| "Invalid time".into())
    }

    /// The first instant of a study day.
    fn start(&self, day: NaiveDate) -> CommandResult<i64> {
        let mut local = day
            .and_hms_opt(self.day_start_hour, 0, 0)
            .ok_or("Invalid day start hour")?;
        // The clock may skip over the start of the day.
        for _ in 0..8 {
            // A repeated hour has two instants; chrono doesn't promise their order.
            let found = Local.from_local_datetime(&local);
            if let (Some(a), Some(b)) = (found.earliest(), found.latest()) {
                return Ok(a.timestamp_millis().min(b.timestamp_millis()));
            }
            local += Duration::milliseconds(SLOT_MS);
        }
        Err("Invalid day start".into())
    }
}

pub fn statistics(
    db: &Db,
    module_id: Option<String>,
    now: i64,
    day_start_hour: u32,
) -> CommandResult<Statistics> {
    if day_start_hour > 23 {
        return Err("The day start hour must be between 0 and 23".into());
    }
    let clock = Clock { day_start_hour };
    let today = clock.day(now)?;
    let today_start = clock.start(today)?;
    let tomorrow_start = clock.start(today + Duration::days(1))?;
    let module_id = module_id.as_deref();
    let bounds = Bounds { now, today, today_start, tomorrow_start };

    let conn = db.lock()?;
    let mut stats = Statistics {
        day: today.to_string(),
        ..Default::default()
    };
    reviews(&conn, module_id, &clock, today, tomorrow_start, &mut stats)?;
    stats.today.cards = cards_studied(&conn, module_id, today_start, tomorrow_start)?;
    stats.cards = card_states(&conn, module_id)?;
    stats.future_due = future_due(&conn, module_id, &clock, &bounds)?;
    Ok(stats)
}

// Everything that comes from the review log, in one pass over it.
fn reviews(
    conn: &Connection,
    module_id: Option<&str>,
    clock: &Clock,
    today: NaiveDate,
    tomorrow_start: i64,
    stats: &mut Statistics,
) -> CommandResult<()> {
    // A module keeps reviews of its deleted cards. `not indexed` and the `+`
    // read the log in one pass: seeking row by row through an index, or card by
    // card, is several times slower.
    let of_module = if module_id.is_some() {
        "and +l.card_id in (select id from cards where module_id = ?2)"
    } else {
        ""
    };
    let mut stmt = conn
        .prepare(&format!(
            "select l.review_time / {SLOT_MS},
                    case when l.state <> 2 then 0 when l.scheduled_days < 21 then 1 else 2 end,
                    l.rating,
                    count(*),
                    count(l.duration_ms),
                    coalesce(sum(min(max(l.duration_ms, 0), {MAX_ANSWER_MS})), 0)
             from review_log l not indexed
             where l.review_time < ?1 and l.rating between 1 and 4 {of_module}
             group by 1, 2, 3"
        ))
        .map_err(db_err)?;
    let mut rows = match module_id {
        Some(module_id) => stmt.query(params![tomorrow_start, module_id]),
        None => stmt.query(params![tomorrow_start]),
    }
    .map_err(db_err)?;

    let mut days = BTreeMap::<NaiveDate, Day>::new();
    let mut slots = HashMap::<i64, (NaiveDate, usize)>::new();
    while let Some(row) = rows.next().map_err(db_err)? {
        let slot: i64 = row.get(0).map_err(db_err)?;
        let group = row.get::<_, i64>(1).map_err(db_err)? as usize;
        let rating = row.get::<_, i64>(2).map_err(db_err)? as usize;
        let count: i64 = row.get(3).map_err(db_err)?;
        let timed: i64 = row.get(4).map_err(db_err)?;
        let time_ms: i64 = row.get(5).map_err(db_err)?;
        let (day, hour) = match slots.get(&slot) {
            Some(&known) => known,
            None => {
                let Some(local) = clock.local(slot * SLOT_MS) else {
                    continue;
                };
                let found = (clock.day_of(local), local.hour() as usize);
                slots.insert(slot, found);
                found
            }
        };
        let passed = rating > 1;
        let age = (today - day).num_days();

        let entry = days.entry(day).or_default();
        match group {
            YOUNG => entry.young += count,
            MATURE => entry.mature += count,
            _ => entry.learning += count,
        }
        entry.time_ms += time_ms;
        entry.timed += timed;

        if age == 0 {
            let today = &mut stats.today;
            today.reviews += count;
            today.time_ms += time_ms;
            today.timed += timed;
            today.correct += if passed { count } else { 0 };
            if group == MATURE {
                today.mature += count;
                today.mature_correct += if passed { count } else { 0 };
            }
            stats.retention_today.add(group, passed, count);
        }
        if age < 7 {
            stats.retention_week.add(group, passed, count);
        }
        for (period, length) in stats.periods.iter_mut().zip(PERIODS) {
            if age >= length {
                continue;
            }
            period.retention.add(group, passed, count);
            period.buttons[group][rating - 1] += count;
            period.hours[hour][0] += count;
            period.hours[hour][1] += if passed { count } else { 0 };
        }
    }

    stats.streak = streak(days.keys().copied(), today);
    stats.days = days
        .into_iter()
        .map(|(date, day)| Day {
            day: date.to_string(),
            ..day
        })
        .collect();
    Ok(())
}

fn streak(days: impl Iterator<Item = NaiveDate>, today: NaiveDate) -> Streak {
    let mut streak = Streak::default();
    let mut run = 0;
    let mut previous = None;
    for day in days {
        run = if previous == Some(day - Duration::days(1)) {
            run + 1
        } else {
            1
        };
        previous = Some(day);
        streak.longest = streak.longest.max(run);
    }
    if previous.is_some_and(|last| (today - last).num_days() <= 1) {
        streak.current = run;
    }
    streak
}

fn cards_studied(
    conn: &Connection,
    module_id: Option<&str>,
    today_start: i64,
    tomorrow_start: i64,
) -> CommandResult<i64> {
    conn.query_row(
        "select count(distinct card_id) from review_log
         where review_time >= ?1 and review_time < ?2 and rating between 1 and 4
           and (?3 is null or card_id in (select id from cards where module_id = ?3))",
        params![today_start, tomorrow_start, module_id],
        |row| row.get(0),
    )
    .map_err(db_err)
}

struct Bounds {
    now: i64,
    today: NaiveDate,
    today_start: i64,
    tomorrow_start: i64,
}

// The cards there are now. `effective_cards` applies resets and due dates set
// by hand, as the review queue does.
const LIVE_CARDS: &str = "deleted_at is null and (?1 is null or module_id = ?1)";

fn card_states(conn: &Connection, module_id: Option<&str>) -> CommandResult<Cards> {
    let effective = review_availability();
    let mut cards = conn
        .query_row(
            &format!(
                "{effective} select coalesce(sum(not suspended and state = 0), 0),
                        coalesce(sum(not suspended and state in (1, 3)), 0),
                        coalesce(sum(not suspended and state = 2 and scheduled_days < 21), 0),
                        coalesce(sum(not suspended and state = 2 and scheduled_days >= 21), 0),
                        coalesce(sum(suspended), 0)
                 from effective_cards where {LIVE_CARDS}"
            ),
            [module_id],
            |row| {
                Ok(Cards {
                    new: row.get(0)?,
                    learning: row.get(1)?,
                    young: row.get(2)?,
                    mature: row.get(3)?,
                    suspended: row.get(4)?,
                    ..Default::default()
                })
            },
        )
        .map_err(db_err)?;

    cards.intervals = conn
        .prepare(&format!(
            "{effective} select cast(max(scheduled_days, 0) as integer), count(*)
             from effective_cards where {LIVE_CARDS} and state = 2 group by 1 order by 1"
        ))
        .and_then(|mut stmt| {
            stmt.query_map([module_id], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect()
        })
        .map_err(db_err)?;

    let memory = format!("{LIVE_CARDS} and state <> 0 and stability > 0");
    let mut stmt = conn
        .prepare(&format!(
            "{effective} select max(0, min(9, cast((difficulty - 1) * 10 / 9 as integer))), count(*)
             from effective_cards where {memory} group by 1"
        ))
        .map_err(db_err)?;
    let mut rows = stmt.query([module_id]).map_err(db_err)?;
    while let Some(row) = rows.next().map_err(db_err)? {
        let step = row.get::<_, i64>(0).map_err(db_err)? as usize;
        cards.difficulty[step] = row.get(1).map_err(db_err)?;
    }

    let count: i64 = cards.difficulty.iter().sum();
    if count > 0 {
        let median: f64 = conn
            .query_row(
                &format!(
                    "{effective} select avg(difficulty) from (select difficulty from effective_cards where {memory}
                     order by difficulty limit ?2 offset ?3)"
                ),
                params![module_id, 2 - count % 2, (count - 1) / 2],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        cards.median_difficulty = Some(((median - 1.0) / 9.0 * 100.0).clamp(0.0, 100.0));
    }
    Ok(cards)
}

// New cards have no due day unless one was set by hand. As in Anki, a buried
// card due today or earlier is left out until it returns, but still counts
// towards the daily load.
fn future_due(
    conn: &Connection,
    module_id: Option<&str>,
    clock: &Clock,
    bounds: &Bounds,
) -> CommandResult<FutureDue> {
    let effective = review_availability();
    let scheduled = format!(
        "{LIVE_CARDS} and not suspended and (state <> 0 or override_revision is not null)"
    );
    let (overdue, daily_load) = conn
        .query_row(
            &format!(
                "{effective} select
                     coalesce(sum(due_at < ?2 and coalesce(buried_until, 0) <= ?3), 0),
                     total(case when state <> 0 then 1.0 / max(scheduled_days, 1) end)
                 from effective_cards where {scheduled}"
            ),
            params![module_id, bounds.today_start, bounds.now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(db_err)?;
    let mut due = FutureDue {
        overdue,
        daily_load,
        days: vec![0; FUTURE_DAYS],
    };

    let end = clock.start(bounds.today + Duration::days(FUTURE_DAYS as i64))?;
    let mut stmt = conn
        .prepare(&format!(
            "{effective} select due_at / {SLOT_MS}, count(*) from effective_cards
             where {scheduled} and due_at >= ?2 and due_at < ?3
               and not (coalesce(buried_until, 0) > ?4 and due_at < ?5)
             group by 1"
        ))
        .map_err(db_err)?;
    let mut rows = stmt
        .query(params![
            module_id,
            bounds.today_start,
            end,
            bounds.now,
            bounds.tomorrow_start
        ])
        .map_err(db_err)?;
    while let Some(row) = rows.next().map_err(db_err)? {
        let slot: i64 = row.get(0).map_err(db_err)?;
        let day = clock.day(slot * SLOT_MS)?;
        if let Some(count) = due.days.get_mut((day - bounds.today).num_days() as usize) {
            *count += row.get::<_, i64>(1).map_err(db_err)?;
        }
    }
    Ok(due)
}

#[cfg(test)]
mod tests;
