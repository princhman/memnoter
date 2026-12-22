// Every expected number here is worked out by hand from the rows above it.
// Times are local wall-clock times, so the tests hold in any time zone.

use chrono::{Local, TimeZone};
use rusqlite::params;
use serde_json::{json, Value};
use uuid::Uuid;

use super::Statistics;
use crate::{dispatch, Core};

struct Fixture {
    core: Core,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.core.data_dir());
    }
}

fn at(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> i64 {
    Local
        .with_ymd_and_hms(year, month, day, hour, minute, 0)
        .earliest()
        .unwrap()
        .timestamp_millis()
}

// 18 March 2026 at this time of day.
fn today(hour: u32, minute: u32) -> i64 {
    at(2026, 3, 18, hour, minute)
}

struct Card {
    id: &'static str,
    state: i64,
    due: i64,
    interval: f64,
    difficulty: f64,
}

impl Fixture {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("memnoter-statistics-{}", Uuid::new_v4()));
        let core = Core::open(dir).unwrap();
        let fixture = Self { core };
        for module in ["A", "B"] {
            fixture.execute(
                "insert into modules (id, name) values (?1, ?1)",
                params![module],
            );
        }
        fixture
    }

    fn execute(&self, sql: &str, params: impl rusqlite::Params) {
        self.core.db.lock().unwrap().execute(sql, params).unwrap();
    }

    fn card(&self, module: &str, card: Card) {
        let stability = if card.state == 0 { 0.0 } else { 1.0 };
        self.execute(
            "insert into cards (id, module_id, kind, front, back, due_at, state, scheduled_days,
                 difficulty, stability, created_at, updated_at)
             values (?1, ?2, 'basic', '[]', '[]', ?3, ?4, ?5, ?6, ?7, 0, 0)",
            params![
                card.id,
                module,
                card.due,
                card.state,
                card.interval,
                card.difficulty,
                stability
            ],
        );
    }

    fn log(
        &self,
        card: &str,
        time: i64,
        state: i64,
        interval: f64,
        rating: i64,
        ms: Option<i64>,
    ) {
        self.execute(
            "insert into review_log (card_id, rating, review_time, duration_ms, fsrs_model, state,
                 schedule_status, due_at, stability, stability_fast, difficulty, scheduled_days,
                 learning_step)
             values (?1, ?2, ?3, ?4, 'fsrs-7', ?5, 'review', 0, 1, 1, 5, ?6, 0)",
            params![card, rating, time, ms, state, interval],
        );
    }

    fn statistics_at(&self, module: Option<&str>, now: i64, day_start_hour: u32) -> Value {
        let stats: Statistics = super::statistics(
            &self.core.db,
            module.map(Into::into),
            now,
            day_start_hour,
        )
        .unwrap();
        serde_json::to_value(stats).unwrap()
    }

    fn statistics(&self, module: Option<&str>) -> Value {
        self.statistics_at(module, today(15, 0), 0)
    }
}

#[rustfmt::skip]
fn seeded() -> Fixture {
    let f = Fixture::new();
    let card = |module, id, state, due, interval, difficulty| {
        f.card(module, Card { id, state, due, interval, difficulty })
    };
    card("A", "n1", 0, today(0, 0), 0.0, 0.0);
    card("A", "n2", 0, today(0, 0), 0.0, 0.0);
    card("B", "b2", 0, today(0, 0), 0.0, 0.0);
    card("A", "l1", 1, today(16, 0), 0.007, 6.0);
    card("A", "r1", 3, at(2026, 3, 17, 10, 0), 1.0, 9.5);
    card("A", "y1", 2, today(8, 0), 5.0, 1.0);
    card("A", "y2", 2, at(2026, 3, 19, 9, 0), 20.9, 5.5);
    card("A", "o1", 2, at(2026, 3, 8, 9, 0), 10.0, 4.0);
    card("A", "m1", 2, at(2026, 4, 16, 9, 0), 21.0, 10.0);
    card("A", "m2", 2, at(2026, 4, 17, 9, 0), 100.4, 3.0);
    card("B", "b1", 2, at(2026, 3, 19, 9, 0), 40.0, 7.0);
    card("A", "d1", 2, at(2026, 3, 19, 9, 0), 2.0, 8.0);
    f.execute("update cards set deleted_at = 1 where id = 'd1'", []);

    // Today.
    f.log("y1", today(9, 0), 2, 5.0, 3, Some(5_000));
    f.log("m1", today(9, 5), 2, 21.0, 1, Some(90_000));
    f.log("m1", today(9, 10), 3, 1.0, 3, Some(4_000));
    f.log("m2", today(9, 20), 2, 100.4, 4, None);
    f.log("n1", today(10, 0), 0, 0.0, 2, Some(8_000));
    // A clock ahead of this one: not part of any total yet.
    f.log("y1", at(2026, 3, 19, 0, 0), 2, 5.0, 3, Some(1_000));
    // The last week.
    f.log("y2", at(2026, 3, 17, 23, 59), 2, 20.9, 1, Some(6_000));
    f.log("b1", at(2026, 3, 17, 12, 0), 2, 40.0, 3, Some(10_000));
    f.log("d1", at(2026, 3, 16, 10, 0), 2, 2.0, 2, Some(3_000));
    f.log("o1", at(2026, 3, 12, 14, 0), 2, 3.0, 3, Some(2_000));
    // 7, 29 and 30 days ago.
    f.log("o1", at(2026, 3, 11, 14, 0), 2, 2.0, 1, Some(2_000));
    f.log("m2", at(2026, 2, 17, 14, 0), 2, 50.0, 3, Some(1_000));
    f.log("m2", at(2026, 2, 16, 14, 0), 2, 30.0, 1, Some(1_000));
    // 89, 90, 364 and 365 days ago.
    f.log("y1", at(2025, 12, 19, 8, 0), 1, 0.007, 3, None);
    f.log("y1", at(2025, 12, 18, 8, 0), 0, 0.0, 3, None);
    f.log("y1", at(2025, 3, 19, 8, 0), 2, 1.0, 3, None);
    f.log("y1", at(2025, 3, 18, 8, 0), 2, 1.0, 1, None);
    // Five days in a row last June.
    for day in 1..=5 {
        f.log("n2", at(2025, 6, day, 20, 0), 1, 0.007, 3, None);
    }
    f
}

fn retention(young: (i64, i64), mature: (i64, i64)) -> Value {
    json!({
        "young": {"passed": young.0, "total": young.1},
        "mature": {"passed": mature.0, "total": mature.1},
    })
}

#[test]
fn today_counts_answers_time_and_streak() {
    let stats = seeded().statistics(None);
    assert_eq!(stats["day"], "2026-03-18");
    // 5 answers on 4 cards; the 90 s answer counts as 60 s and one has no time.
    assert_eq!(
        stats["today"],
        json!({"reviews": 5, "cards": 4, "timeMs": 77_000, "timed": 4, "correct": 4,
               "mature": 2, "matureCorrect": 1})
    );
    // 16, 17 and 18 March in a row now; five days in June before.
    assert_eq!(stats["streak"], json!({"current": 3, "longest": 5}));
    let days = stats["days"].as_array().unwrap();
    assert_eq!(days.len(), 16);
    assert_eq!(days[0]["day"], "2025-03-18");
    assert_eq!(
        days[15],
        json!({"day": "2026-03-18", "learning": 2, "young": 1, "mature": 2,
               "timeMs": 77_000, "timed": 4})
    );
}

#[test]
fn true_retention_counts_review_state_answers_by_interval() {
    let stats = seeded().statistics(None);
    assert_eq!(stats["retentionToday"], retention((1, 1), (1, 2)));
    assert_eq!(stats["retentionWeek"], retention((3, 4), (2, 3)));
    let periods = &stats["periods"];
    assert_eq!(periods[0]["retention"], retention((3, 5), (3, 4)));
    assert_eq!(periods[1]["retention"], retention((3, 5), (3, 5)));
    assert_eq!(periods[2]["retention"], retention((4, 6), (3, 5)));
    assert_eq!(periods[3]["retention"], retention((4, 7), (3, 5)));
}

#[test]
fn answer_buttons_and_hours_follow_the_period() {
    let stats = seeded().statistics(None);
    let buttons: Vec<_> = stats["periods"]
        .as_array()
        .unwrap()
        .iter()
        .map(|period| period["buttons"].clone())
        .collect();
    // Learning, young, mature; each Again, Hard, Good, Easy.
    assert_eq!(buttons[0], json!([[0, 1, 1, 0], [2, 1, 2, 0], [1, 0, 2, 1]]));
    assert_eq!(buttons[1], json!([[0, 1, 2, 0], [2, 1, 2, 0], [2, 0, 2, 1]]));
    assert_eq!(buttons[2], json!([[0, 1, 8, 0], [2, 1, 3, 0], [2, 0, 2, 1]]));
    assert_eq!(buttons[3], json!([[0, 1, 8, 0], [3, 1, 3, 0], [2, 0, 2, 1]]));

    let hours = &stats["periods"][0]["hours"];
    assert_eq!(hours[9], json!([4, 3]));
    assert_eq!(hours[10], json!([2, 2]));
    assert_eq!(hours[12], json!([1, 1]));
    assert_eq!(hours[14], json!([3, 2]));
    assert_eq!(hours[23], json!([1, 0]));
    let total: i64 = (0..24).map(|hour| hours[hour][0].as_i64().unwrap()).sum();
    assert_eq!(total, 11);
}

#[test]
fn future_due_separates_overdue_from_today() {
    let stats = seeded().statistics(None);
    let due = &stats["futureDue"];
    // r1 was due yesterday and o1 ten days ago. New and deleted cards are out.
    assert_eq!(due["overdue"], 2);
    let days: Vec<i64> = due["days"]
        .as_array()
        .unwrap()
        .iter()
        .map(|day| day.as_i64().unwrap())
        .collect();
    assert_eq!(days.len(), 90);
    let expected: Vec<(usize, i64)> = vec![(0, 2), (1, 2), (29, 1), (30, 1)];
    let found: Vec<(usize, i64)> = days
        .into_iter()
        .enumerate()
        .filter(|(_, count)| *count > 0)
        .collect();
    assert_eq!(found, expected);
    // l1 and r1 count 1 each, then 1/5, 1/20.9, 1/10, 1/21, 1/100.4 and 1/40.
    let load = due["dailyLoad"].as_f64().unwrap();
    assert!((load - 2.430_426).abs() < 1e-5, "{load}");
}

#[test]
fn card_states_intervals_and_difficulty_describe_live_cards() {
    let stats = seeded().statistics(None);
    let cards = &stats["cards"];
    assert_eq!(
        [&cards["new"], &cards["learning"], &cards["young"], &cards["mature"]],
        [&json!(3), &json!(2), &json!(3), &json!(3)]
    );
    // Review cards only, by whole days.
    assert_eq!(
        cards["intervals"],
        json!([[5, 1], [10, 1], [20, 1], [21, 1], [40, 1], [100, 1]])
    );
    // Difficulties 1, 3, 4, 5.5, 6, 7, 9.5 and 10, on Anki's 0 to 100% scale.
    assert_eq!(cards["difficulty"], json!([1, 0, 1, 1, 0, 2, 1, 0, 0, 2]));
    let median = cards["medianDifficulty"].as_f64().unwrap();
    assert!((median - (5.75 - 1.0) / 9.0 * 100.0).abs() < 1e-9, "{median}");
}

#[test]
fn card_states_and_forecast_follow_the_effective_schedule() {
    let f = seeded();
    let edit = |card: &str, field: &str, value: Value| {
        let args = json!({"cardIds": [card], "edits": [{"field": field, "value": value}]});
        dispatch(&f.core, "set_card_state", &args.to_string()).unwrap();
    };
    let tomorrow = at(2026, 3, 19, 0, 0);
    let by_hand = |day| json!({"due": at(2026, 3, day, 9, 0), "setAt": today(12, 0)});
    // Overdue young card, and the longest mature one.
    edit("o1", "suspended", json!(true));
    edit("m2", "resetAt", json!(today(12, 0)));
    // A review card due today and a new card, each given a date.
    edit("y1", "dueOverride", by_hand(21));
    edit("n1", "dueOverride", by_hand(20));
    // Buried until tomorrow: one due today, one due tomorrow.
    edit("l1", "buriedUntil", json!(tomorrow));
    edit("y2", "buriedUntil", json!(tomorrow));

    let stats = f.statistics(None);
    let cards = &stats["cards"];
    assert_eq!(
        ["new", "learning", "young", "mature", "suspended"].map(|state| cards[state].as_i64().unwrap()),
        [4, 2, 2, 2, 1]
    );
    // As in Anki, the suspended card keeps its interval and difficulty.
    assert_eq!(cards["intervals"], json!([[5, 1], [10, 1], [20, 1], [21, 1], [40, 1]]));
    assert_eq!(cards["difficulty"], json!([1, 0, 0, 1, 0, 2, 1, 0, 0, 2]));

    let due = &stats["futureDue"];
    // Only r1: o1 is suspended.
    assert_eq!(due["overdue"], 1);
    let found: Vec<(usize, i64)> = due["days"]
        .as_array()
        .unwrap()
        .iter()
        .map(|day| day.as_i64().unwrap())
        .enumerate()
        .filter(|(_, count)| *count > 0)
        .collect();
    // y2 and b1, then n1, y1 and m1. Today is empty: l1 is buried and y1 moved.
    assert_eq!(found, vec![(1, 2), (2, 1), (3, 1), (29, 1)]);
    // l1 and r1 count 1 each, then 1/5, 1/20.9, 1/21 and 1/40.
    let load = due["dailyLoad"].as_f64().unwrap();
    assert!((load - 2.320_466).abs() < 1e-5, "{load}");
}

#[test]
fn one_module_counts_only_its_own_cards() {
    let fixture = seeded();
    let a = fixture.statistics(Some("A"));
    assert_eq!(a["today"]["reviews"], 5);
    assert_eq!(a["retentionWeek"], retention((3, 4), (1, 2)));
    assert_eq!(a["cards"]["mature"], 2);
    assert_eq!(a["futureDue"]["days"][1], 1);

    let b = fixture.statistics(Some("B"));
    assert_eq!(b["today"]["reviews"], 0);
    assert_eq!(b["today"]["cards"], 0);
    // Studied yesterday, so the streak is still alive.
    assert_eq!(b["streak"], json!({"current": 1, "longest": 1}));
    assert_eq!(b["retentionWeek"], retention((0, 0), (1, 1)));
    assert_eq!(b["days"].as_array().unwrap().len(), 1);
    assert_eq!(b["cards"]["new"], 1);
    assert_eq!(b["cards"]["mature"], 1);
    assert_eq!(b["futureDue"]["overdue"], 0);
}

#[test]
fn an_empty_collection_has_no_days_and_no_medians() {
    let stats = Fixture::new().statistics(None);
    assert_eq!(stats["days"], json!([]));
    assert_eq!(stats["streak"], json!({"current": 0, "longest": 0}));
    assert_eq!(stats["cards"]["medianDifficulty"], Value::Null);
    assert_eq!(stats["cards"]["intervals"], json!([]));
    assert_eq!(stats["futureDue"]["dailyLoad"], 0.0);
}

#[test]
fn an_undone_review_does_not_count() {
    let f = Fixture::new();
    f.card(
        "A",
        Card { id: "c", state: 2, due: today(8, 0), interval: 3.0, difficulty: 5.0 },
    );
    let state = |due: i64, reps: i64| {
        json!({"dueAt": due, "stability": 1.0, "stabilityFast": 1.0, "difficulty": 5.0,
               "scheduledDays": 3.0, "learningStep": 0, "state": 2, "scheduleStatus": "review",
               "lastReviewAt": null, "reps": reps, "lapses": 0})
    };
    let mut log = state(today(8, 0), 0);
    log["rating"] = json!(3);
    log["reviewTime"] = json!(today(9, 0));
    log["durationMs"] = json!(4_000);
    log["fsrsModel"] = json!("fsrs-7");
    let call = |command: &str, args: Value| {
        let out = dispatch(&f.core, command, &args.to_string()).unwrap();
        serde_json::from_str::<Value>(&out).unwrap()
    };
    let statistics = || call("statistics", json!({"moduleId": null, "now": today(15, 0)}));

    call(
        "review_card",
        json!({"cardId": "c", "expectedReps": 0, "card": state(today(8, 0) + 259_200_000, 1), "log": log}),
    );
    assert_eq!(statistics()["today"]["reviews"], 1);
    call(
        "undo_review",
        json!({"cardId": "c", "expectedReps": 1, "previous": state(today(8, 0), 0),
               "previousFsrsModel": null, "reviewTime": today(9, 0)}),
    );
    let after = statistics();
    assert_eq!(after["today"]["reviews"], 0);
    assert_eq!(after["days"], json!([]));
    assert_eq!(after["futureDue"]["days"][0], 1);
}

#[test]
fn statistics_reads_a_snapshot_separate_from_the_shared_connection() {
    use rusqlite::hooks::{AuthAction, AuthContext, Authorization};

    let f = Fixture::new();
    f.card("A", Card { id: "c", state: 2, due: today(4, 0), interval: 30.0, difficulty: 5.0 });
    f.log("c", today(5, 0), 2, 30.0, 3, None);
    f.core.db.lock().unwrap().authorizer(Some(|context: AuthContext<'_>| {
        if matches!(context.action, AuthAction::Read { table_name: "review_log", .. }) {
            Authorization::Deny
        } else {
            Authorization::Allow
        }
    })).unwrap();
    let stats = f.statistics(None);
    assert_eq!(stats["today"]["reviews"], 1);
    assert_eq!(stats["today"]["cards"], 1);
}

#[test]
fn the_day_starts_at_the_chosen_hour() {
    let f = Fixture::new();
    f.card(
        "A",
        Card { id: "c", state: 2, due: at(2026, 3, 19, 3, 0), interval: 3.0, difficulty: 5.0 },
    );
    f.log("c", today(3, 59), 2, 3.0, 3, Some(1_000));
    f.log("c", today(4, 0), 2, 3.0, 3, Some(1_000));

    let midnight = f.statistics_at(None, today(15, 0), 0);
    assert_eq!(midnight["today"]["reviews"], 2);
    assert_eq!(midnight["futureDue"]["days"][1], 1);

    let four = f.statistics_at(None, today(15, 0), 4);
    assert_eq!(four["today"]["reviews"], 1);
    assert_eq!(four["streak"]["current"], 2);
    // Due at 03:00 tomorrow is still this study day.
    assert_eq!(four["futureDue"]["days"][0], 1);
    assert_eq!(four["futureDue"]["overdue"], 0);
    // The hour of day stays the clock's.
    assert_eq!(four["periods"][0]["hours"][3], json!([1, 1]));

    // At 02:00 it is still yesterday's study day.
    let night = f.statistics_at(None, at(2026, 3, 19, 2, 0), 4);
    assert_eq!(night["day"], "2026-03-18");
}

#[cfg(unix)]
#[test]
fn repeated_hour_uses_the_same_boundary_for_counts_and_due_dates() {
    if std::env::var_os("MEMNOTER_STATISTICS_FOLD").is_none() {
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "statistics::tests::repeated_hour_uses_the_same_boundary_for_counts_and_due_dates"])
            .env("TZ", "Antarctica/Troll")
            .env("MEMNOTER_STATISTICS_FOLD", "1")
            .output().unwrap();
        assert!(child.status.success(), "{}", String::from_utf8_lossy(&child.stdout));
        return;
    }
    let f = Fixture::new();
    let utc = |hour, minute| chrono::Utc.with_ymd_and_hms(2026, 10, 25, hour, minute, 0)
        .unwrap().timestamp_millis();
    let second_0130 = utc(1, 30);
    let start = utc(0, 0);
    f.card("A", Card { id: "c", state: 2, due: second_0130, interval: 30.0, difficulty: 5.0 });
    f.log("c", second_0130, 2, 30.0, 3, None);
    let day_start = |hour| {
        dispatch(&f.core, "set_study_options", &json!({"patch":{"dayStartHour":hour}}).to_string()).unwrap();
        let out = dispatch(&f.core, "study_day", &json!({"now":second_0130}).to_string()).unwrap();
        serde_json::from_str::<Value>(&out).unwrap()["start"].as_i64().unwrap()
    };
    assert_eq!(day_start(2), start);
    let stats = f.statistics_at(None, second_0130, 2);
    assert_eq!(stats["day"], "2026-10-25");
    assert_eq!(stats["today"]["cards"], 1);
    assert_eq!(stats["today"]["reviews"], 1);
    assert_eq!(stats["days"][0]["day"], "2026-10-25");
    assert_eq!(stats["futureDue"]["days"][0], 1);

    // 01:00 itself repeats. The first occurrence is still the boundary.
    assert_eq!(day_start(1),
        chrono::Utc.with_ymd_and_hms(2026, 10, 24, 23, 0, 0).unwrap().timestamp_millis());
}

// Europe/London skips 01:00 on 29 March 2026 and repeats it on 25 October. The
// time zone belongs to the process, so this reruns itself in that zone.
#[cfg(unix)]
#[test]
fn study_days_stay_calendar_days_across_daylight_saving() {
    if std::env::var_os("MEMNOTER_STATISTICS_DST").is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "statistics::tests::study_days_stay_calendar_days_across_daylight_saving",
                "--nocapture",
            ])
            .env("TZ", "Europe/London")
            .env("MEMNOTER_STATISTICS_DST", "1")
            .output()
            .unwrap();
        let out = String::from_utf8_lossy(&status.stdout);
        assert!(
            status.status.success() && out.contains("1 passed"),
            "{out}{}",
            String::from_utf8_lossy(&status.stderr)
        );
        return;
    }
    assert_eq!(at(2026, 3, 29, 12, 0) - at(2026, 3, 28, 12, 0), 23 * 3_600_000);

    // Spring: the 29th has 23 hours.
    let f = Fixture::new();
    let card = |id, due| {
        f.card("A", Card { id, state: 2, due, interval: 3.0, difficulty: 5.0 })
    };
    // 23:30 summer time is 22:30 UTC; 00:30 the next day is 23:30 UTC the 29th.
    card("sunday", at(2026, 3, 29, 23, 30));
    card("monday", at(2026, 3, 30, 0, 30));
    let before = f.statistics_at(None, at(2026, 3, 28, 12, 0), 0);
    assert_eq!(before["futureDue"]["days"][1], 1);
    assert_eq!(before["futureDue"]["days"][2], 1);
    f.log("sunday", at(2026, 3, 29, 0, 30), 2, 3.0, 3, None);
    f.log("sunday", at(2026, 3, 29, 23, 30), 2, 3.0, 3, None);
    f.log("monday", at(2026, 3, 30, 0, 30), 2, 3.0, 3, None);
    let after = f.statistics_at(None, at(2026, 3, 30, 12, 0), 0);
    assert_eq!(after["days"][0]["day"], "2026-03-29");
    assert_eq!(after["days"][0]["young"], 2);
    assert_eq!(after["days"][1]["young"], 1);
    assert_eq!(after["streak"]["current"], 2);

    // Autumn: the 25th has 25 hours, and the day starts at 04:00.
    let f = Fixture::new();
    for id in ["c", "early"] {
        f.card(
            "A",
            Card { id, state: 2, due: at(2026, 10, 25, 23, 30), interval: 3.0, difficulty: 5.0 },
        );
    }
    assert_eq!(
        f.statistics_at(None, at(2026, 10, 24, 12, 0), 0)["futureDue"]["days"][1],
        2
    );
    // The first 01:30, still on summer time.
    let repeated = at(2026, 10, 25, 0, 30) + 3_600_000;
    f.log("early", repeated, 2, 3.0, 3, None);
    for time in [
        repeated + 3_600_000,
        at(2026, 10, 25, 3, 59),
        at(2026, 10, 25, 4, 0),
    ] {
        f.log("c", time, 2, 3.0, 3, None);
    }
    let stats = f.statistics_at(None, at(2026, 10, 25, 12, 0), 4);
    assert_eq!(stats["days"][0]["day"], "2026-10-24");
    assert_eq!(stats["days"][0]["young"], 3);
    assert_eq!(stats["days"][1]["young"], 1);
    assert_eq!(stats["periods"][0]["hours"][1], json!([2, 2]));
    // A day starting at 01:00 starts at the first of the two.
    let one = f.statistics_at(None, at(2026, 10, 25, 12, 0), 1);
    assert_eq!(one["today"]["reviews"], 4);
    assert_eq!(one["today"]["cards"], 2);
}

// cargo test --release -p memnoter-core statistics_speed -- --ignored --nocapture
#[test]
#[ignore]
fn statistics_speed() {
    let f = Fixture::new();
    let now = today(15, 0);
    let day = 86_400_000_i64;
    {
        let mut conn = f.core.db.lock().unwrap();
        let tx = conn.transaction().unwrap();
        {
            let mut card = tx
                .prepare(
                    "insert into cards (id, module_id, kind, front, back, due_at, state,
                         scheduled_days, difficulty, stability, created_at, updated_at)
                     values (?1, ?2, 'basic', '[\"front\"]', '[\"back\"]', ?3, ?4, ?5, ?6, 1, 0, 0)",
                )
                .unwrap();
            for i in 0..30_000_i64 {
                card.execute(params![
                    Uuid::new_v4().to_string() + &i.to_string(),
                    if i % 10 == 0 { "B" } else { "A" },
                    now + (i % 400 - 20) * day,
                    [0, 1, 2, 2, 2, 2, 2, 3][(i % 8) as usize],
                    (i % 300) as f64 + 0.3,
                    1.0 + (i % 90) as f64 / 10.0,
                ])
                .unwrap();
            }
            let ids: Vec<String> = tx
                .prepare("select id from cards")
                .unwrap()
                .query_map([], |row| row.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap();
            let mut log = tx
                .prepare(
                    "insert into review_log (card_id, rating, review_time, duration_ms, fsrs_model,
                         state, schedule_status, due_at, stability, stability_fast, difficulty,
                         scheduled_days, learning_step, sync_id)
                     values (?1, ?2, ?3, ?4, 'fsrs-7', ?5, 'review', 0, 1, 1, 5, ?6, 0, ?7)",
                )
                .unwrap();
            // Three years, about 460 answers a day, in sittings around 9:00 and 20:00.
            for i in 0..500_000_i64 {
                let back = i % 1_095;
                let sitting = if i % 2 == 0 { -6 } else { 5 };
                log.execute(params![
                    ids[(i as usize * 7_919) % ids.len()],
                    1 + i % 4,
                    now - back * day + sitting * 3_600_000 - (i / 1_095) * 7_000 % 3_600_000,
                    (i % 5 != 0).then_some(2_000 + i % 9_000),
                    [2, 2, 2, 1, 3, 0][(i % 6) as usize],
                    (i % 60) as f64,
                    format!("{i:032x}"),
                ])
                .unwrap();
            }
        }
        // One card in ten has an overlay, half of them suspended.
        tx.execute(
            "insert into card_metadata (card_id, suspended, flag)
             select id, rowid % 20 = 0, 1 from cards where rowid % 10 = 0",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
        conn.execute_batch("pragma wal_checkpoint(truncate)").unwrap();
    }
    for (label, module) in [("all modules", None), ("large module", Some("A")), ("small module", Some("B"))] {
        let mut times = Vec::new();
        let mut bytes = 0;
        for _ in 0..7 {
            let start = std::time::Instant::now();
            let out = dispatch(
                &f.core,
                "statistics",
                &json!({"moduleId": module, "now": now}).to_string(),
            )
            .unwrap();
            times.push(start.elapsed());
            bytes = out.len();
        }
        times.sort();
        println!("{label}: median {:?}, worst {:?}, {bytes} bytes", times[3], times[6]);
    }
}
