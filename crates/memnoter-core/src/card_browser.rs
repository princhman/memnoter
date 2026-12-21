use rusqlite::{types::Value, Connection};
use serde::{Deserialize, Serialize};

use crate::{card_state::tag_key, cards, db_err, study, CommandResult, Db};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum State {
    New,
    Learning,
    Review,
    Suspended,
    Buried,
    Leech,
    Flagged,
}

impl State {
    fn expression(self) -> &'static str {
        match self {
            Self::New => "c.state=0",
            Self::Learning => "c.state in (1,3)",
            Self::Review => "c.state=2",
            Self::Suspended => "c.suspended",
            Self::Buried => "c.buried_until>?",
            Self::Leech => {
                "exists (select 1 from card_tags where card_id=c.id and tag_key='leech')"
            }
            Self::Flagged => "c.flag>0",
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Sort {
    #[default]
    Due,
    Created,
    Interval,
    Difficulty,
    Lapses,
    Module,
}

impl Sort {
    fn expression(self) -> &'static str {
        match self {
            Self::Due => "c.due_at",
            Self::Created => "c.created_at",
            Self::Interval => "c.scheduled_days",
            Self::Difficulty => "c.difficulty",
            Self::Lapses => "c.lapses",
            Self::Module => "m.name collate nocase",
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BrowseQuery {
    text: Option<String>,
    module_id: Option<String>,
    states: Vec<State>,
    flag: Option<u8>,
    tag: Option<String>,
    include_tag_children: Option<bool>,
    due_from: Option<i64>,
    due_to: Option<i64>,
    min_lapses: Option<i64>,
    max_lapses: Option<i64>,
    sort: Sort,
    descending: bool,
    limit: Option<u32>,
    offset: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowseCard {
    #[serde(flatten)]
    card: cards::Card,
    created_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    cards: Vec<BrowseCard>,
    next_offset: Option<u32>,
}

pub fn browse(db: &Db, query: BrowseQuery, now: Option<i64>) -> CommandResult<Page> {
    let conn = db.lock()?;
    read_page(&conn, query, now.unwrap_or_else(study::now))
}

fn read_page(conn: &Connection, query: BrowseQuery, now: i64) -> CommandResult<Page> {
    let mut filter = String::from(" where c.deleted_at is null");
    let mut args: Vec<Value> = Vec::new();
    let text = query
        .text
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    if let Some(text) = text {
        filter
            .push_str(" and (instr(lower(c.front),lower(?))>0 or instr(lower(c.back),lower(?))>0)");
        args.extend([text.clone().into(), text.into()]);
    }
    study::add_filter(
        &mut filter,
        &mut args,
        query.module_id,
        " and c.module_id=?",
    );
    study::add_filter(
        &mut filter,
        &mut args,
        query.flag.map(i64::from),
        " and c.flag=?",
    );
    study::add_filter(&mut filter, &mut args, query.due_from, " and c.due_at>=?");
    study::add_filter(&mut filter, &mut args, query.due_to, " and c.due_at<=?");
    study::add_filter(&mut filter, &mut args, query.min_lapses, " and c.lapses>=?");
    study::add_filter(&mut filter, &mut args, query.max_lapses, " and c.lapses<=?");
    if !query.states.is_empty() {
        filter.push_str(" and (");
        for (index, state) in query.states.into_iter().enumerate() {
            if index != 0 {
                filter.push_str(" or ");
            }
            filter.push_str(state.expression());
            if matches!(state, State::Buried) {
                args.push(now.into());
            }
        }
        filter.push(')');
    }
    if let Some(tag) = query.tag {
        let key = tag_key(&tag);
        filter.push_str(" and c.id in (select t.card_id from card_tags t where (t.tag_key=?");
        args.push(key.clone().into());
        if query.include_tag_children.unwrap_or(true) {
            filter.push_str(" or (t.tag_key>=? and t.tag_key<?)");
            args.push(format!("{key}::").into());
            args.push(format!("{key}:;").into());
        }
        filter.push_str("))");
    }
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let order = query.sort.expression();
    let direction = if query.descending { "desc" } else { "asc" };
    let (module_join, collation) = if matches!(query.sort, Sort::Module) {
        ("join modules m on m.id=c.module_id", "collate nocase")
    } else {
        ("", "")
    };
    // Page over keys before fetching card faces, tags and sibling availability.
    let sql = format!(
        "{}, page as materialized (
             select c.id,{order} as sort_key from effective_cards c {module_join}
             {filter} order by sort_key {direction},c.id limit ? offset ?
         )
         select {},c.created_at from page p
         cross join review_cards c on c.id=p.id join modules m on m.id=c.module_id
         order by p.sort_key {collation} {direction},p.id",
        cards::review_availability(),
        cards::CARD_COLUMNS,
    );
    args.extend([i64::from(limit + 1).into(), i64::from(query.offset).into()]);
    let mut stmt = conn.prepare_cached(&sql).map_err(db_err)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(args), |row| {
            Ok(BrowseCard {
                card: cards::read_card(row)?,
                created_at: row.get(30)?,
            })
        })
        .map_err(db_err)?;
    let mut cards = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)?;
    let next_offset = (cards.len() > limit as usize).then(|| query.offset.saturating_add(limit));
    cards.truncate(limit as usize);
    Ok(Page { cards, next_offset })
}

#[derive(Serialize)]
pub struct TagCount {
    tag: String,
    count: i64,
}

pub fn list_tags(db: &Db, module_id: Option<String>) -> CommandResult<Vec<TagCount>> {
    let conn = db.lock()?;
    let mut stmt = conn
        .prepare_cached(
            "select min(t.name),count(*) from card_tags t join cards c on c.id=t.card_id
         where c.deleted_at is null and (?1 is null or c.module_id=?1)
         group by t.tag_key order by t.tag_key",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map([module_id], |r| {
            Ok(TagCount {
                tag: r.get(0)?,
                count: r.get(1)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_nested_tag_and_text_return_paged_matches_at_thirty_thousand_cards() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn.execute_batch(
            "insert into modules (id,name) values ('module','Biology');
             with recursive counter(i) as (values(1) union all select i+1 from counter where i<30000)
             insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at)
                 select printf('card-%05d',i),'module','basic','\"cell wall\"','[]',i,0,0 from counter;
             insert into card_tags select id,'bio::cell','Bio::Cell'
                 from cards where id between 'card-29900' and 'card-29999';
             insert into card_tags values ('card-30000','bio-other','Bio-other');",
        ).unwrap();
        let query = |offset| BrowseQuery {
            text: Some("CELL WALL".into()),
            tag: Some("bio".into()),
            sort: Sort::Due,
            descending: true,
            limit: Some(20),
            offset,
            ..BrowseQuery::default()
        };
        let start = std::time::Instant::now();
        let first = read_page(&conn, query(0), 0).unwrap();
        let second = read_page(&conn, query(first.next_offset.unwrap()), 0).unwrap();
        let unfiltered = read_page(
            &conn,
            BrowseQuery {
                text: Some("CELL WALL".into()),
                limit: Some(20),
                ..BrowseQuery::default()
            },
            0,
        )
        .unwrap();
        let elapsed = start.elapsed();
        eprintln!(
            "30,000 cards, two tag/text pages and one text-only page: {:.1?}",
            elapsed
        );
        assert!(elapsed.as_millis() < 1000, "three pages took {elapsed:?}");
        assert_eq!(
            serde_json::to_value(unfiltered).unwrap()["cards"][0]["id"],
            "card-00001"
        );
        // Track SQLite work as well as the rows. The deep page should sort
        // keys without looking up card tags and sibling delays for the prefix.
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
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
        let deep = read_page(
            &conn,
            BrowseQuery {
                offset: 29_000,
                limit: Some(20),
                ..BrowseQuery::default()
            },
            0,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(deep).unwrap()["cards"][0]["id"],
            "card-29001"
        );
        let instructions = work.load(Ordering::Relaxed);
        eprintln!("deep page used {instructions} SQLite instructions");
        assert!(
            instructions < 1_400_000,
            "deep page used {instructions} SQLite instructions"
        );

        let first = serde_json::to_value(first).unwrap();
        let second = serde_json::to_value(second).unwrap();
        assert_eq!(first["cards"][0]["id"], "card-29999");
        assert_eq!(first["cards"][19]["id"], "card-29980");
        assert_eq!(second["cards"][0]["id"], "card-29979");
        assert_eq!(second["cards"][19]["id"], "card-29960");
    }
}
