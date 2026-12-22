//! Desktop card export. Reads a consistent SQLite snapshot without holding the
//! app's write connection. Output is staged beside its destination until done.
mod face;
mod package;

use crate::{card_state::AnkiSource, db_err, CommandResult, Core};
use chrono::{DateTime, Utc};
use rusqlite::{params_from_iter, Connection, OpenFlags, Row};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufWriter, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Format {
    Anki,
    Csv,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Anki => "apkg",
            Self::Csv => "csv",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Scope {
    All,
    Module { id: String },
    Selection { ids: Vec<String> },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Options {
    pub scope: Scope,
    pub format: Format,
    pub include_scheduling: bool,
}

#[derive(Clone, Serialize)]
pub struct Progress {
    pub phase: &'static str,
    pub written: usize,
    pub total: usize,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub cards: usize,
    pub missing_media: usize,
    pub simplified_cards: usize,
    pub merged_tags: usize,
    pub changed_tags: usize,
    pub changed_identities: usize,
    pub changed_note_types: usize,
    pub new_cards_with_dropped_due_dates: usize,
}

struct Job<'a> {
    cancelled: &'a AtomicBool,
    progress: &'a dyn Fn(Progress),
}

#[derive(Debug)]
struct Cancelled;

impl Job<'_> {
    fn check(&self) -> Result<(), Cancelled> {
        if self.cancelled.load(Ordering::Relaxed) {
            Err(Cancelled)
        } else {
            Ok(())
        }
    }

    fn update(&self, phase: &'static str, written: usize, total: usize) -> CommandResult<()> {
        self.check().map_err(|_| "Card export cancelled")?;
        (self.progress)(Progress {
            phase,
            written,
            total,
        });
        Ok(())
    }
}

struct Card {
    id: String,
    module: String,
    kind: String,
    front: String,
    back: String,
    section: Vec<String>,
    has_due_override: bool,
    state: i64,
    due: i64,
    interval: f64,
    steps: i64,
    reps: i64,
    lapses: i64,
    suspended: bool,
    buried: bool,
    flag: u8,
    picked: bool,
    tags: Vec<String>,
    source: Option<AnkiSource>,
}

impl Card {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        let section: String = row.get(5)?;
        let tags: String = row.get(17)?;
        let source: Option<String> = row.get(18)?;
        Ok(Self {
            id: row.get(0)?,
            module: row.get(1)?,
            kind: row.get(2)?,
            front: row.get(3)?,
            back: row.get(4)?,
            section: serde_json::from_str(&section).unwrap_or_default(),
            has_due_override: row.get(6)?,
            state: row.get(7)?,
            due: row.get(8)?,
            interval: row.get(9)?,
            steps: row.get(10)?,
            reps: row.get(11)?,
            lapses: row.get(12)?,
            suspended: row.get(13)?,
            buried: row.get(14)?,
            flag: row.get(15)?,
            picked: row.get(16)?,
            tags: serde_json::from_str(&tags).unwrap_or_default(),
            source: source.and_then(|value| serde_json::from_str(&value).ok()),
        })
    }

    fn block(&self) -> &str {
        self.id.split_once(':').map_or(&self.id, |(block, _)| block)
    }

    fn state_name(&self) -> &str {
        match self.state {
            1 => "learning",
            2 => "review",
            3 => "relearning",
            _ => "new",
        }
    }
}

struct Module {
    name: String,
    folder: Option<String>,
}

fn modules(conn: &Connection) -> CommandResult<HashMap<String, Module>> {
    let items: HashMap<_, _> = crate::sidebar::read(conn)?
        .into_iter()
        .filter(|item| !item.deleted)
        .map(|item| (item.id.clone(), item))
        .collect();
    let mut query = conn
        .prepare("select id, name from modules")
        .map_err(db_err)?;
    let rows = query
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let folder = items
                .get(&id)
                .and_then(|item| items.get(item.folder_id.as_ref()?))
                .and_then(|item| item.name.clone());
            Ok((
                id,
                Module {
                    name: row.get(1)?,
                    folder,
                },
            ))
        })
        .map_err(db_err)?;
    rows.collect::<Result<_, _>>().map_err(db_err)
}

const BLOCK: &str = "substr(c.id,1,instr(c.id || ':',':')-1)";

fn export_filter(
    conn: &Connection,
    scope: Scope,
    siblings: bool,
) -> CommandResult<(&'static str, Option<String>)> {
    match scope {
        Scope::All => Ok(("1", None)),
        Scope::Module { id } => Ok(("c.module_id=?1", Some(id))),
        Scope::Selection { ids } => {
            conn.execute_batch(
                "create temp table selected(id text primary key) without rowid;
                 create temp table selected_blocks(module_id text, block text, primary key(module_id,block)) without rowid;"
            ).map_err(db_err)?;
            conn.execute(
                "insert or ignore into selected select value from json_each(?1)",
                [serde_json::to_string(&ids).map_err(db_err)?],
            )
            .map_err(db_err)?;
            if siblings {
                conn.execute(&format!("insert or ignore into selected_blocks
                    select c.module_id,{BLOCK} from selected s join cards c on c.id=s.id where c.deleted_at is null"), [])
                    .map_err(db_err)?;
            }
            Ok(("exists(select 1 from selected where id=c.id)", None))
        }
    }
}

/// Returns None when the operation was cancelled. A pre-existing destination
/// survives every failure and all cancellation before publication.
pub fn export(
    core: &Core,
    destination: &Path,
    options: Options,
    cancelled: &AtomicBool,
    progress: impl Fn(Progress),
) -> CommandResult<Option<Report>> {
    let job = Job {
        cancelled,
        progress: &progress,
    };
    let result = write_export(core, destination, options, &job);
    if job.check().is_err() && result.is_err() {
        return Ok(None);
    }
    result.map(Some)
}

fn write_export(
    core: &Core,
    destination: &Path,
    options: Options,
    job: &Job<'_>,
) -> CommandResult<Report> {
    job.update("cards", 0, 0)?;
    // Check the host's database availability before opening the read connection.
    drop(core.db.lock()?);
    let reader = Connection::open_with_flags(
        core.data_dir().join("main.db"),
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .map_err(db_err)?;
    let conn = reader.unchecked_transaction().map_err(db_err)?;
    let anki = matches!(options.format, Format::Anki);
    let selection = matches!(&options.scope, Scope::Selection { .. });
    let (picked, module) = export_filter(&conn, options.scope, anki)?;
    let total: i64 = conn
        .query_row(
            &format!("select count(*) from cards c where c.deleted_at is null and ({picked})"),
            params_from_iter(module.iter()),
            |row| row.get(0),
        )
        .map_err(db_err)?;
    let total = total as usize;
    if total == 0 {
        return Err("There are no cards to export in this scope.".into());
    }
    let filter = if selection && anki {
        format!("exists(select 1 from selected_blocks b where b.module_id=c.module_id and b.block={BLOCK})")
    } else {
        picked.into()
    };
    let now = Utc::now().timestamp_millis();
    let modules = modules(&conn)?;
    let mut query = conn
        .prepare(&format!(
            "{} select c.id,c.module_id,c.kind,c.front,c.back,c.section,c.override_revision is not null,
          c.state,c.due_at,c.scheduled_days,c.learning_step,c.reps,c.lapses,c.suspended,
          coalesce(c.buried_until > {now},0),c.flag,({picked}),
          (select json_group_array(name order by tag_key) from card_tags where card_id=c.id),
          (select anki_source from card_metadata where card_id=c.id)
          from effective_cards c
          where c.deleted_at is null and ({filter})
          order by c.module_id,{BLOCK},c.id",
            crate::cards::review_availability()
        ))
        .map_err(db_err)?;
    let mut rows = query
        .query(params_from_iter(module.iter()))
        .map_err(db_err)?;
    let output_dir = destination
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut output = tempfile::NamedTempFile::new_in(output_dir).map_err(db_err)?;
    let mut report = Report::default();
    let mut package = if anki {
        Some(package::Package::new(
            &conn,
            now,
            options.include_scheduling,
        )?)
    } else {
        None
    };
    let mut group: Vec<Card> = Vec::new();
    {
        let mut file = BufWriter::new(output.as_file_mut());
        if !anki {
            file.write_all(b"question,answer,module,section,tags,state,due,interval,memnoter escaped fields v1\r\n")
                .map_err(db_err)?;
        }
        let mut write = |group: &[Card], report: &mut Report| -> CommandResult<()> {
            let module = &modules[&group[0].module];
            match &mut package {
                Some(package) => {
                    package.add_group(&conn, core.data_dir(), module, group, job, report)?
                }
                None => {
                    for card in group {
                        write_csv_row(&mut file, module, card)?;
                    }
                }
            }
            report.cards += group.iter().filter(|card| card.picked).count();
            Ok(())
        };
        job.update("cards", 0, total)?;
        let mut notified = 0;
        while let Some(row) = rows.next().map_err(db_err)? {
            job.check().map_err(|_| "Card export cancelled")?;
            let card = Card::read(row).map_err(db_err)?;
            if group
                .first()
                .is_some_and(|first| first.block() != card.block() || first.module != card.module)
            {
                write(&group, &mut report)?;
                if report.cards >= notified + 128 {
                    notified = report.cards;
                    job.update("cards", notified, total)?;
                }
                group.clear();
            }
            group.push(card);
        }
        if !group.is_empty() {
            write(&group, &mut report)?;
        }
        file.flush().map_err(db_err)?;
    }
    drop(rows);
    drop(query);
    drop(conn);
    job.update("cards", report.cards, total)?;
    if let Some(package) = package {
        package.finish(output.as_file_mut(), job, &mut report)?;
    }
    output.as_file().sync_all().map_err(db_err)?;
    job.check().map_err(|_| "Card export cancelled")?;
    output.persist(destination).map_err(db_err)?;
    Ok(report)
}

fn write_csv_row(file: &mut impl Write, module: &Module, card: &Card) -> CommandResult<()> {
    let (front, back) = if card.kind == "occlusion" {
        (
            "[Image occlusion: answer covered]".into(),
            "[Image occlusion: answer revealed]".into(),
        )
    } else {
        (face::plain(&card.front)?, face::plain(&card.back)?)
    };
    let state = if card.suspended {
        "suspended"
    } else if card.buried {
        "buried"
    } else {
        card.state_name()
    };
    let due = if card.state != 0 || card.has_due_override {
        DateTime::from_timestamp_millis(card.due)
            .map(|date| date.to_rfc3339())
            .unwrap_or_default()
    } else {
        String::new()
    };
    let values = [
        front,
        back,
        module.name.clone(),
        card.section.join(" / "),
        card.tags.join("; "),
        state.into(),
        due,
        card.interval.to_string(),
    ];
    let mut escaped = 0_u8;
    for (index, mut value) in values.into_iter().enumerate() {
        if index != 0 {
            file.write_all(b",").map_err(db_err)?;
        }
        if needs_csv_guard(&value) {
            escaped |= 1 << index;
            value.insert(0, '\'');
        }
        if value.contains([',', '"', '\r', '\n']) {
            write!(file, "\"{}\"", value.replace('"', "\"\"")).map_err(db_err)?;
        } else {
            file.write_all(value.as_bytes()).map_err(db_err)?;
        }
    }
    write!(file, ",{escaped}\r\n").map_err(db_err)
}

fn needs_csv_guard(value: &str) -> bool {
    let text = value.trim_start_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}');
    if value[..value.len() - text.len()].contains(['\t', '\r', '\n']) {
        return true;
    }
    match text.as_bytes().first() {
        Some(b'=' | b'@') => true,
        // A signed decimal literal can't read a cell or invoke a function.
        Some(b'+' | b'-') => {
            let digits = &text[1..].trim_end();
            !digits.bytes().all(|ch| ch.is_ascii_digit() || ch == b'.')
                || digits.parse::<f64>().is_err()
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests;
