//! The device's time zone. chrono has none on WASI and silently uses UTC, so
//! the web build asks the browser for its offset instead.
#[cfg(not(target_os = "wasi"))]
pub(crate) use chrono::Local;
#[cfg(target_os = "wasi")]
pub(crate) use wasi::Local;

#[cfg(any(target_os = "wasi", test))]
use chrono::{FixedOffset, MappedLocalTime, NaiveDateTime, TimeDelta};

/// Finds the offsets under which `wall` really occurs. Clock changes can skip
/// a wall time or repeat it, and are always more than a day apart.
#[cfg(any(target_os = "wasi", test))]
fn offsets_at_wall_time(
    wall: &NaiveDateTime,
    offset_at: impl Fn(&NaiveDateTime) -> FixedOffset,
) -> MappedLocalTime<FixedOffset> {
    let before = offset_at(&(*wall - TimeDelta::days(1)));
    let after = offset_at(&(*wall + TimeDelta::days(1)));
    let occurs = |offset: FixedOffset| offset_at(&(*wall - offset)) == offset;
    match (occurs(before), occurs(after)) {
        (true, true) if before != after => MappedLocalTime::Ambiguous(before, after),
        (true, _) => MappedLocalTime::Single(before),
        (_, true) => MappedLocalTime::Single(after),
        _ => MappedLocalTime::None,
    }
}

#[cfg(target_os = "wasi")]
mod wasi {
    use chrono::{
        DateTime, FixedOffset, MappedLocalTime, NaiveDate, NaiveDateTime, Offset, TimeZone, Utc,
    };

    #[link(wasm_import_module = "memnoter_host")]
    extern "C" {
        /// Seconds east of UTC in the browser's zone at a Unix time.
        fn utc_offset_seconds(epoch_ms: f64) -> i32;
    }

    fn offset_at(utc: &NaiveDateTime) -> FixedOffset {
        // The import takes and returns plain numbers.
        let seconds = unsafe { utc_offset_seconds(utc.and_utc().timestamp_millis() as f64) };
        FixedOffset::east_opt(seconds).unwrap_or(Utc.fix())
    }

    #[derive(Clone, Copy, Debug)]
    pub(crate) struct Local;

    impl Local {
        pub(crate) fn now() -> DateTime<Local> {
            Utc::now().with_timezone(&Local)
        }
    }

    impl TimeZone for Local {
        type Offset = FixedOffset;

        fn from_offset(_: &FixedOffset) -> Self {
            Local
        }

        fn offset_from_local_date(&self, date: &NaiveDate) -> MappedLocalTime<FixedOffset> {
            self.offset_from_local_datetime(&date.and_time(chrono::NaiveTime::MIN))
        }

        fn offset_from_local_datetime(&self, wall: &NaiveDateTime) -> MappedLocalTime<FixedOffset> {
            super::offsets_at_wall_time(wall, offset_at)
        }

        fn offset_from_utc_date(&self, date: &NaiveDate) -> FixedOffset {
            offset_at(&date.and_time(chrono::NaiveTime::MIN))
        }

        fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> FixedOffset {
            offset_at(utc)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wall_times_follow_clock_changes() {
        let hours = |hours: i32| FixedOffset::east_opt(hours * 3600).unwrap();
        let time = |text: &str| NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M").unwrap();
        // London in 2026: clocks change at 01:00 UTC on 29 March and 25 October.
        let london = |utc: &NaiveDateTime| {
            let summer = time("2026-03-29 01:00")..time("2026-10-25 01:00");
            hours(i32::from(summer.contains(utc)))
        };
        let at = |text| offsets_at_wall_time(&time(text), london);
        assert_eq!(at("2026-01-10 04:00"), MappedLocalTime::Single(hours(0)));
        assert_eq!(at("2026-07-10 04:00"), MappedLocalTime::Single(hours(1)));
        assert_eq!(at("2026-03-29 00:59"), MappedLocalTime::Single(hours(0)));
        assert_eq!(at("2026-03-29 01:30"), MappedLocalTime::None);
        assert_eq!(at("2026-03-29 02:00"), MappedLocalTime::Single(hours(1)));
        assert_eq!(
            at("2026-10-25 01:30"),
            MappedLocalTime::Ambiguous(hours(1), hours(0))
        );
        assert_eq!(at("2026-10-25 04:00"), MappedLocalTime::Single(hours(0)));
    }
}
