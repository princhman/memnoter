use rusqlite::{types::Value, Connection};
use serde::{Deserialize, Serialize};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;

use crate::{card_state::tag_key, cards, db_err, study, CommandResult, Db};

fn fold(text: &str) -> String {
    if text.is_ascii() {
        text.to_ascii_lowercase()
    } else {
        text.nfkc().case_fold().nfc().collect()
    }
}

pub(crate) fn register_search_functions(conn: &Connection) -> CommandResult<()> {
    use rusqlite::functions::FunctionFlags;
    conn.create_scalar_function(
        "card_search_fold",
        1,
        FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| ctx.get_raw(0).as_str().map(fold).map_err(Into::into),
    )
    .map_err(db_err)
}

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
    Due,
}

impl State {
    fn expression(self) -> &'static str {
        match self {
            Self::New => "c.state=0",
            Self::Learning => "c.state in (1,3)",
            Self::Review => "c.state=2",
            Self::Suspended => "c.suspended",
            Self::Buried => "coalesce(c.buried_until,0)>?",
            Self::Due => "c.state!=0 and not c.suspended and coalesce(c.buried_until,0)<=? and c.review_due_at<=?",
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
    Question,
    Answer,
    State,
    Reviews,
    Tags,
    Flag,
}

impl Sort {
    fn expression(self) -> String {
        match self {
            Self::Due => "c.due_at",
            Self::Created => "c.created_at",
            Self::Interval => "c.scheduled_days",
            Self::Difficulty => "c.difficulty",
            Self::Lapses => "c.lapses",
            Self::Module => "m.name collate nocase",
            Self::Question => return format!("{} collate nocase", face_text("c.front")),
            Self::Answer => return format!("{} collate nocase", face_text("c.back")),
            Self::State => "case when c.suspended then 4 when coalesce(c.buried_until,0)>? then 5 when c.state=3 then 1 else c.state end",
            Self::Reviews => "c.reps",
            Self::Tags => "coalesce((select group_concat(tag_key, ' ' order by tag_key) from card_tags where card_id=c.id),'')",
            Self::Flag => "c.flag",
        }.into()
    }
}

// Search what a reader can see, ignoring JSON keys and asset IDs.
fn face_text(column: &str) -> String {
    format!("coalesce((select group_concat(case when key='type' and atom in ('block','break','image','audio') then ' ' else atom end, '') \
         from json_tree(case when json_valid({column}) then {column} else 'null' end) \
         where type='text' and (key in ('text','tex','alt') or key is null or (key='type' and atom in ('block','break','image','audio')))),'')")
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Property {
    Lapses,
    Interval,
    Due,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Comparison {
    Lt,
    Le,
    Eq,
    Ne,
    Ge,
    Gt,
}

impl Comparison {
    fn operator(self) -> &'static str {
        match self {
            Self::Lt => "<",
            Self::Le => "<=",
            Self::Eq => "=",
            Self::Ne => "!=",
            Self::Ge => ">=",
            Self::Gt => ">",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum TermKind {
    Text {
        value: String,
    },
    State {
        value: State,
    },
    Flag {
        value: u8,
    },
    Tag {
        value: String,
    },
    Module {
        value: String,
    },
    Property {
        property: Property,
        comparison: Comparison,
        value: i32,
    },
}

#[derive(Deserialize)]
struct Term {
    #[serde(default)]
    negate: bool,
    #[serde(flatten)]
    kind: TermKind,
}

fn state_filter(state: State, args: &mut Vec<Value>, now: i64) -> &'static str {
    match state {
        State::Buried => args.push(now.into()),
        State::Due => args.extend([now.into(), now.into()]),
        _ => {}
    }
    state.expression()
}

fn tag_filter(filter: &mut String, args: &mut Vec<Value>, tag: &str, children: bool) {
    let key = tag_key(tag);
    filter.push_str("c.id in (select t.card_id from card_tags t where t.tag_key=?");
    args.push(key.clone().into());
    if children {
        filter.push_str(" or (t.tag_key>=? and t.tag_key<?)");
        args.push(format!("{key}::").into());
        args.push(format!("{key}:;").into());
    }
    filter.push(')');
}

fn read_cards(conn: &Connection, sql: &str, args: Vec<Value>) -> CommandResult<Vec<BrowseCard>> {
    let mut stmt = conn.prepare_cached(sql).map_err(db_err)?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(args), |row| {
            Ok(BrowseCard {
                card: cards::read_card(row)?,
                created_at: row.get(30)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(db_err)
}

fn cards_by_id(conn: &Connection, ids: &[String]) -> CommandResult<Vec<BrowseCard>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    read_cards(
        conn,
        &format!(
            "{} select {},c.created_at from json_each(?) q
         cross join review_cards c on c.id=q.value join modules m on m.id=c.module_id
         where c.deleted_at is null order by cast(q.key as integer)",
            cards::review_availability(),
            cards::CARD_COLUMNS,
        ),
        vec![serde_json::to_string(ids).map_err(db_err)?.into()],
    )
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct BrowseQuery {
    text: Option<String>,
    terms: Vec<Term>,
    include_ids: bool,
    card_ids: Option<Vec<String>>,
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
    total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    scope_total: Option<usize>,
}

pub fn browse(db: &Db, query: BrowseQuery, now: Option<i64>) -> CommandResult<Page> {
    let conn = db.lock()?;
    read_page(&conn, query, now.unwrap_or_else(study::now))
}

fn read_page(conn: &Connection, query: BrowseQuery, now: i64) -> CommandResult<Page> {
    if let Some(ids) = query.card_ids.as_ref().filter(|_| !query.include_ids) {
        let cards = cards_by_id(conn, &ids[..ids.len().min(500)])?;
        return Ok(Page {
            total: cards.len(),
            cards,
            next_offset: None,
            ids: None,
            scope_total: None,
        });
    }
    // Sibling availability is costly, and only the due filter reads it.
    let due_filter = query
        .states
        .iter()
        .chain(query.terms.iter().filter_map(|term| match &term.kind {
            TermKind::State { value } => Some(value),
            _ => None,
        }))
        .any(|state| matches!(state, State::Due));
    let source = if due_filter {
        "review_cards"
    } else {
        "effective_cards"
    };
    let from = format!(" from {source} c join modules m on m.id=c.module_id");
    let availability = cards::review_availability();
    let mut filter = String::from(" where c.deleted_at is null");
    let mut args: Vec<Value> = Vec::new();
    if let Some(ids) = &query.card_ids {
        filter.push_str(" and c.id in (select value from json_each(?))");
        args.push(serde_json::to_string(ids).map_err(db_err)?.into());
    }
    let text = query
        .text
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned);
    if let Some(text) = text {
        filter.push_str(
            " and (instr(card_search_fold(c.front),?)>0 or instr(card_search_fold(c.back),?)>0)",
        );
        let text = fold(&text);
        args.extend([text.clone().into(), text.into()]);
    }
    study::add_filter(
        &mut filter,
        &mut args,
        query.module_id.clone(),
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
            filter.push_str(state_filter(state, &mut args, now));
        }
        filter.push(')');
    }
    if let Some(tag) = query.tag {
        filter.push_str(" and ");
        tag_filter(
            &mut filter,
            &mut args,
            &tag,
            query.include_tag_children.unwrap_or(true),
        );
    }
    let day = query
        .terms
        .iter()
        .any(|term| {
            matches!(
                term.kind,
                TermKind::Property {
                    property: Property::Due,
                    ..
                }
            )
        })
        .then(|| study::study_day(conn, now))
        .transpose()?;
    for term in query.terms {
        filter.push_str(if term.negate { " and not (" } else { " and (" });
        match term.kind {
            TermKind::Text { value } => {
                filter.push_str(&format!(
                    "instr(card_search_fold({}),?)>0 or instr(card_search_fold({}),?)>0",
                    face_text("c.front"),
                    face_text("c.back")
                ));
                let value = fold(&value);
                args.extend([value.clone().into(), value.into()]);
            }
            TermKind::State { value } => filter.push_str(state_filter(value, &mut args, now)),
            TermKind::Flag { value } => {
                filter.push_str("c.flag=?");
                args.push(i64::from(value).into());
            }
            TermKind::Tag { value } => tag_filter(&mut filter, &mut args, &value, true),
            TermKind::Module { value } => {
                filter.push_str("card_search_fold(m.name)=?");
                args.push(fold(&value).into());
            }
            TermKind::Property {
                property: Property::Due,
                comparison,
                value,
            } => {
                let day = day.as_ref().expect("study day for a due property");
                let start = || day.offset_boundary(i64::from(value));
                let end = || day.offset_boundary(i64::from(value) + 1);
                match comparison {
                    Comparison::Lt => {
                        filter.push_str("c.due_at<?");
                        args.push(start()?.into());
                    }
                    Comparison::Le => {
                        filter.push_str("c.due_at<?");
                        args.push(end()?.into());
                    }
                    Comparison::Ge => {
                        filter.push_str("c.due_at>=?");
                        args.push(start()?.into());
                    }
                    Comparison::Gt => {
                        filter.push_str("c.due_at>=?");
                        args.push(end()?.into());
                    }
                    Comparison::Eq | Comparison::Ne => {
                        if matches!(comparison, Comparison::Ne) {
                            filter.push_str("not ");
                        }
                        filter.push_str("(c.due_at>=? and c.due_at<?)");
                        args.extend([start()?.into(), end()?.into()]);
                    }
                }
            }
            TermKind::Property {
                property,
                comparison,
                value,
            } => {
                let column = match property {
                    Property::Lapses => "c.lapses",
                    Property::Interval => "c.scheduled_days",
                    Property::Due => unreachable!(),
                };
                filter.push_str(&format!("{column}{}?", comparison.operator()));
                args.push(i64::from(value).into());
            }
        }
        filter.push(')');
    }
    let limit = query.limit.unwrap_or(100).clamp(1, 500);
    let order = query.sort.expression();
    let direction = if query.descending { "desc" } else { "asc" };
    let order_by = format!("order by {order} {direction},c.id");
    let offset = query.offset as usize;
    if query.include_ids {
        let sql = format!("{availability} select c.id{from}{filter} {order_by}");
        if matches!(query.sort, Sort::State) {
            args.push(now.into());
        }
        let mut stmt = conn.prepare_cached(&sql).map_err(db_err)?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(args), |row| row.get(0))
            .map_err(db_err)?;
        let ids = rows
            .collect::<rusqlite::Result<Vec<String>>>()
            .map_err(db_err)?;
        let total = ids.len();
        let scope_total = if total == 0 {
            Some(
            conn.query_row("select count(*) from cards where deleted_at is null and (?1 is null or module_id=?1)",
                [query.module_id], |row| row.get::<_, i64>(0)).map_err(db_err)? as usize)
        } else {
            None
        };
        let window_end = offset.saturating_add(limit as usize).min(total);
        let cards = cards_by_id(conn, &ids[offset.min(total)..window_end])?;
        return Ok(Page {
            cards,
            total,
            ids: Some(ids),
            scope_total,
            next_offset: (window_end < total).then_some(window_end as u32),
        });
    }
    let total = conn
        .query_row(
            &format!("{availability} select count(*){from}{filter}"),
            rusqlite::params_from_iter(&args),
            |row| row.get::<_, i64>(0),
        )
        .map_err(db_err)? as usize;
    if matches!(query.sort, Sort::State) {
        args.push(now.into());
    }
    args.extend([i64::from(limit).into(), i64::from(query.offset).into()]);
    // Page over keys before fetching card faces and tags.
    let ids = conn
        .prepare_cached(&format!(
            "{availability} select c.id{from}{filter} {order_by} limit ? offset ?"
        ))
        .map_err(db_err)?
        .query_map(rusqlite::params_from_iter(args), |row| row.get(0))
        .map_err(db_err)?
        .collect::<rusqlite::Result<Vec<String>>>()
        .map_err(db_err)?;
    let cards = cards_by_id(conn, &ids)?;
    let next_offset = (offset + cards.len() < total).then(|| query.offset.saturating_add(limit));
    Ok(Page {
        cards,
        total,
        next_offset,
        ids: None,
        scope_total: None,
    })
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
    fn browse_terms_match_fields_and_exclude_negated_states() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        let now = 1_790_000_000_000;
        let day = study::study_day(&conn, now).unwrap();
        conn.execute(
            "insert into modules (id,name) values ('module','Cell Biology')",
            [],
        )
        .unwrap();
        for (id, front, due) in [
            ("active", "A cell", day.end - 1),
            ("suspended", "A cell", day.start),
            ("future", "A cell", day.end + 1),
            ("wrong", "A wall", day.start),
        ] {
            let answer = serde_json::json!([{ "type": "text", "text": "sodium" }, { "type": "text", "text": " pump" }]);
            let question = serde_json::json!([{ "type": "text", "text": front }]);
            conn.execute(
                "insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at,state,lapses,scheduled_days)
                 values (?1,'module','basic',?2,?3,?4,0,0,2,4,10)",
                rusqlite::params![id, question.to_string(), answer.to_string(), due],
            ).unwrap();
            conn.execute(
                "insert into card_tags values (?1,'bio::cell','Bio::Cell')",
                [id],
            )
            .unwrap();
        }
        conn.execute(
            "insert into card_metadata (card_id,suspended,flag) values ('suspended',1,0)",
            [],
        )
        .unwrap();
        let query = serde_json::from_value(serde_json::json!({
            "includeIds": true,
            "terms": [
                {"kind":"module","value":"cell biology"},
                {"kind":"text","value":"cell"},
                {"kind":"text","value":"sodium pump"},
                {"kind":"tag","value":"Bio"},
                {"kind":"state","value":"suspended","negate":true},
                {"kind":"property","property":"due","comparison":"le","value":0},
                {"kind":"property","property":"lapses","comparison":"gt","value":3},
                {"kind":"property","property":"interval","comparison":"ge","value":10}
            ]
        }))
        .unwrap();
        let matches = read_page(&conn, query, now).unwrap();
        assert_eq!(matches.ids.unwrap(), ["active"]);
    }

    #[test]
    fn unicode_case_variants_match_faces_deck_names_and_tags() {
        let conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&conn).unwrap();
        conn.execute_batch(
            r#"insert into modules(id,name) values ('m','ÉTUDE');
               insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at)
               values ('card','m','basic','[{"type":"text","text":"ÉTUDE"}]',
                 '[{"type":"text","text":"Straße"}]',0,0,0);"#,
        )
        .unwrap();
        conn.execute(
            "insert into card_tags values ('card',?1,'ÉTUDE::ÉTÉ')",
            [tag_key("ÉTUDE::ÉTÉ")],
        )
        .unwrap();
        for query in [
            serde_json::json!({"text":"étude"}),
            serde_json::json!({"terms":[{"kind":"text","value":"étude"}]}),
            serde_json::json!({"terms":[{"kind":"text","value":"STRASSE"}]}),
            serde_json::json!({"terms":[{"kind":"module","value":"e\u{301}tude"}]}),
            serde_json::json!({"terms":[{"kind":"tag","value":"étude"}]}),
        ] {
            let page = read_page(&conn, serde_json::from_value(query.clone()).unwrap(), 0).unwrap();
            assert_eq!(page.total, 1, "{query}");
        }
    }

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
        eprintln!("30,000 cards, two tag/text pages and a text-only page: {elapsed:.1?}");

        let index_start = std::time::Instant::now();
        let index = read_page(
            &conn,
            BrowseQuery {
                include_ids: true,
                limit: Some(20),
                ..BrowseQuery::default()
            },
            0,
        )
        .unwrap();
        let ids = index.ids.unwrap();
        assert_eq!(index.total, 30_000);
        assert_eq!(ids.len(), 30_000);
        let tail = read_page(
            &conn,
            BrowseQuery {
                card_ids: Some(ids[29_980..].iter().rev().cloned().collect()),
                ..BrowseQuery::default()
            },
            0,
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(tail).unwrap()["cards"][0]["id"],
            "card-30000"
        );
        eprintln!(
            "30,000 cards, full ID index and last window: {:.1?}",
            index_start.elapsed()
        );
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
