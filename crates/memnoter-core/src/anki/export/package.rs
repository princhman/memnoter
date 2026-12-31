//! The legacy SQLite container understood by current Anki's package importer.
mod schema;

use super::{face, Card, Job, Module, Report};
use crate::{
    anki::{AnkiModelIdentity, ExportModel as Model},
    db_err,
    files::assets,
    CommandResult,
};
use chrono::{Local, Timelike};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use sha2::Sha256;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fmt::Write as _;
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tempfile::NamedTempFile;
use unicode_casefold::UnicodeCaseFold;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const DAY: i64 = 86_400;
const DAY_MS: i64 = DAY * 1000;
const MAX_CLOZE: u16 = 500;
const INITIAL_EASE: i64 = 2500;
const MEDIA_LIMIT: u64 = 64 * 1024 * 1024;

pub(super) struct Package {
    db: Connection,
    file: NamedTempFile,
    decks: BTreeMap<String, (i64, Value)>,
    media: Media,
    guids: HashSet<String>,
    source_owners: HashMap<String, String>,
    models: BTreeMap<i64, (Model, Option<AnkiModelIdentity>)>,
    next_id: i64,
    next_position: i64,
    now: i64,
    created: i64,
    seconds_west: i64,
    scheduling: bool,
}

struct Note<'a> {
    model: Model,
    key: &'a str,
    fields: Vec<String>,
    cards: Vec<(&'a Card, u16)>,
}

#[derive(Default)]
struct Media {
    by_id: HashMap<String, Option<String>>,
    files: Vec<(String, PathBuf)>,
}

impl Media {
    fn get(
        &mut self,
        conn: &Connection,
        data_dir: &Path,
        id: &str,
    ) -> CommandResult<Option<String>> {
        if let Some(name) = self.by_id.get(id) {
            return Ok(name.clone());
        }
        let mime: Option<String> = conn
            .prepare_cached("select file_type from files where id=?1")
            .map_err(db_err)?
            .query_row([id], |row| row.get(0))
            .optional()
            .map_err(db_err)?;
        let path = assets::path(data_dir, id).ok();
        let name = mime
            .as_deref()
            .and_then(extension)
            .zip(path)
            .filter(|(_, path)| {
                path.metadata()
                    .is_ok_and(|meta| meta.is_file() && meta.len() <= MEDIA_LIMIT)
            })
            .map(|(extension, path)| {
                let name = format!("memnoter-{id}.{extension}");
                self.files.push((name.clone(), path));
                name
            });
        self.by_id.insert(id.to_owned(), name.clone());
        Ok(name)
    }
}

fn extension(mime: &str) -> Option<&'static str> {
    Some(match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/svg+xml" => "svg",
        "image/avif" => "avif",
        "image/bmp" => "bmp",
        "image/tiff" => "tiff",
        mime => match mime
            .strip_prefix("audio/")
            .or_else(|| mime.strip_prefix("image/x-memnoter-audio+"))?
        {
            "mpeg" => "mp3",
            "mp4" => "m4a",
            "aac" => "aac",
            "ogg" => "ogg",
            "wav" => "wav",
            "flac" => "flac",
            "webm" => "webm",
            "aiff" => "aiff",
            "x-caf" => "caf",
            "amr" => "amr",
            "3gpp" => "3gp",
            _ => return None,
        },
    })
}

impl Package {
    pub(super) fn new(source: &Connection, now: i64, scheduling: bool) -> CommandResult<Self> {
        // If one Anki note was split into several Memnoter notes, one stable
        // owner keeps its GUID, even when exporting only the other notes.
        let mut owners = source
            .prepare(
                "select json_extract(m.anki_source,'$.guid'), min(c.id)
             from card_metadata m join cards c on c.id=m.card_id
             where c.deleted_at is null and m.anki_source is not null
               and coalesce(json_extract(m.anki_source,'$.duplicate'), false) = false
             group by json_extract(m.anki_source,'$.guid')",
            )
            .map_err(db_err)?;
        let source_owners = owners
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(db_err)?
            .collect::<Result<_, _>>()
            .map_err(db_err)?;
        let file = NamedTempFile::new().map_err(db_err)?;
        let db = Connection::open(file.path()).map_err(db_err)?;
        db.execute_batch(schema::TABLES).map_err(db_err)?;
        let local = Local::now();
        let seconds_west = i64::from(local.offset().utc_minus_local());
        // Use a past rollover so overdue review days remain non-negative.
        let created =
            (now / 1000 - i64::from(local.num_seconds_from_midnight())) + 4 * 3600 - 36_500 * DAY;
        let mut package = Self {
            db,
            file,
            decks: BTreeMap::new(),
            media: Media::default(),
            guids: HashSet::new(),
            source_owners,
            models: BTreeMap::new(),
            next_id: now.max(10_000),
            next_position: 1,
            now,
            created,
            seconds_west,
            scheduling,
        };
        package
            .decks
            .insert("default".into(), (1, schema::deck(1, "Default")));
        Ok(package)
    }

    fn deck(&mut self, module: &Module, section: &[String]) -> i64 {
        let mut full = String::new();
        let mut did = 1;
        for part in module
            .folder
            .iter()
            .chain(std::iter::once(&module.name))
            .chain(section)
        {
            if !full.is_empty() {
                full.push_str("::");
            }
            let part = part
                .replace("::", "∶∶")
                .replace(['\u{1f}', '\n', '\r', '"'], " ");
            let part = part.trim();
            full.push_str(if part.is_empty() { "Untitled" } else { part });
            let key: String = full.case_fold().collect();
            let next = self.decks.len() as i64 + 1;
            did = self
                .decks
                .entry(key)
                .or_insert_with(|| (next, schema::deck(next, &full)))
                .0;
        }
        did
    }

    pub(super) fn add_group(
        &mut self,
        conn: &Connection,
        data_dir: &Path,
        module: &Module,
        cards: &[Card],
        job: &Job<'_>,
        report: &mut Report,
    ) -> CommandResult<()> {
        let first = &cards[0];
        let mut media = |id: &str| self.media.get(conn, data_dir, id);
        let note = match first.kind.as_str() {
            "cloze" => cloze(cards, &mut media)?,
            "occlusion" => occlusion(cards, &mut media)?,
            "basic" | "list" | "block" => Some(basic(cards, &mut media, report)?),
            _ => None,
        };
        if let Some(note) = note {
            self.add_note(conn, module, note, job, report)?;
        } else {
            for card in cards.iter().filter(|card| card.picked) {
                let mut media = |id: &str| self.media.get(conn, data_dir, id);
                let fields = if card.kind == "occlusion" {
                    occlusion_fallback(card, &mut media)?
                } else {
                    vec![
                        face::html(&face::read(&card.front)?, &mut media)?,
                        face::html(&face::read(&card.back)?, &mut media)?,
                    ]
                };
                report.simplified_cards += 1;
                self.add_note(
                    conn,
                    module,
                    Note {
                        model: Model::Basic,
                        key: &card.id,
                        fields,
                        cards: vec![(card, 0)],
                    },
                    job,
                    report,
                )?;
            }
        }
        Ok(())
    }

    fn add_note(
        &mut self,
        conn: &Connection,
        module: &Module,
        note: Note<'_>,
        job: &Job<'_>,
        report: &mut Report,
    ) -> CommandResult<()> {
        if !note.cards.iter().any(|(card, _)| card.picked) {
            return Ok(());
        }
        let mut tags = BTreeSet::new();
        let mut source = None;
        let mut has_source = false;
        for (card, _) in &note.cards {
            if let Some(identity) = &card.source {
                has_source = true;
                if !identity.duplicate
                    && self
                        .source_owners
                        .get(&identity.guid)
                        .is_none_or(|id| note.cards.iter().any(|(sibling, _)| sibling.id == *id))
                {
                    source.get_or_insert(identity);
                }
            }
            for tag in &card.tags {
                // Anki stores one space-delimited tag string for each note.
                let converted: String = tag
                    .chars()
                    .map(|c| if c.is_whitespace() { '_' } else { c })
                    .collect();
                if converted != *tag {
                    report.changed_tags += 1;
                }
                tags.insert(converted);
            }
        }
        if note
            .cards
            .windows(2)
            .any(|pair| pair[0].0.tags != pair[1].0.tags)
        {
            report.merged_tags += 1;
        }
        let guid = match source {
            Some(source) if self.guids.insert(source.guid.clone()) => source.guid.clone(),
            _ => {
                report.changed_identities += usize::from(has_source);
                let mut digest = Sha256::new();
                digest.update(b"memnoter-card-export\0");
                digest.update(note.key.as_bytes());
                let mut result = format!("m{}", &format!("{:x}", digest.finalize())[..19]);
                while !self.guids.insert(result.clone()) {
                    result.push('_');
                }
                result
            }
        };
        let tags = if tags.is_empty() {
            String::new()
        } else {
            format!(" {} ", tags.into_iter().collect::<Vec<_>>().join(" "))
        };
        let nid = self.next_id;
        self.next_id += 1;
        let original_model = source
            .and_then(|source| source.model.as_ref())
            .filter(|model| model.kind == note.model)
            .filter(|model| {
                self.models.get(&model.id).is_none_or(|(kind, identity)| {
                    *kind == note.model && identity.as_ref() == Some(model)
                })
            });
        report.changed_note_types += usize::from(source.is_some() && original_model.is_none());
        let model_id =
            original_model.map_or_else(|| schema::model_id(note.model), |original| original.id);
        self.models
            .entry(model_id)
            .or_insert_with(|| (note.model, original_model.cloned()));
        let first_field = &note.fields[0];
        let sort = super::super::html::decode_entities(&strip_tags(first_field));
        let checksum = Sha1::digest(sort.as_bytes());
        let checksum = u32::from_be_bytes([checksum[0], checksum[1], checksum[2], checksum[3]]);
        self.db
            .prepare_cached("insert into notes values (?1,?2,?3,?4,-1,?5,?6,?7,?8,0,'')")
            .map_err(db_err)?
            .execute(params![
                nid,
                guid,
                model_id,
                self.now / 1000,
                tags,
                note.fields.join("\x1f"),
                sort,
                checksum
            ])
            .map_err(db_err)?;
        for (card, ord) in note.cards.into_iter().filter(|(card, _)| card.picked) {
            let deck = self.deck(module, &card.section);
            // Anki uses a new card's due field for its queue position.
            if self.scheduling && card.state == 0 && card.has_due_override {
                report.new_cards_with_dropped_due_dates += 1;
            }
            self.add_card(conn, card, nid, deck, ord, job)?;
        }
        Ok(())
    }

    fn add_card(
        &mut self,
        conn: &Connection,
        card: &Card,
        nid: i64,
        deck: i64,
        ord: u16,
        job: &Job<'_>,
    ) -> CommandResult<()> {
        let cid = self.next_id;
        self.next_id += 1;
        let kind = if self.scheduling {
            card.state.clamp(0, 3)
        } else {
            0
        };
        let (queue, due) = match kind {
            2 => (2, (card.due / 1000 - self.created).div_euclid(DAY)),
            1 | 3 => (1, card.due / 1000),
            _ => {
                let position = self.next_position;
                self.next_position += 1;
                (0, position)
            }
        };
        let queue = if card.suspended {
            -1
        } else if self.scheduling && card.buried {
            -2
        } else {
            queue
        };
        let interval = if kind == 0 {
            0
        } else {
            interval(card.interval)
        };
        let left = if kind == 1 || kind == 3 {
            if card.steps > 0 || kind == 3 {
                1001
            } else {
                2002
            }
        } else {
            0
        };
        let (reps, lapses) = if self.scheduling {
            (card.reps, card.lapses)
        } else {
            (0, 0)
        };
        let factor = if kind >= 2 { INITIAL_EASE } else { 0 };
        self.db.prepare_cached(
            "insert into cards values (?1,?2,?3,?4,?5,-1,?6,?7,?8,?9,?10,?11,?12,?13,0,0,?14,'')",
        ).map_err(db_err)?.execute(params![cid, nid, deck, ord, self.now / 1000, kind, queue, due, interval,
            factor, reps, lapses, left, card.flag]).map_err(db_err)?;
        if self.scheduling {
            self.add_reviews(conn, card, cid, job)?;
        }
        Ok(())
    }

    fn add_reviews(
        &self,
        conn: &Connection,
        card: &Card,
        cid: i64,
        job: &Job<'_>,
    ) -> CommandResult<()> {
        let mut query = conn.prepare_cached(
            "select review_time, rating, coalesce(duration_ms,0), state, scheduled_days, due_at, last_review_at
             from review_log where card_id=?1 and rating between 1 and 4 order by review_time,id"
        ).map_err(db_err)?;
        let mut insert = self
            .db
            .prepare_cached("insert or ignore into revlog values (?1,?2,-1,?3,?4,?5,?6,?7,?8)")
            .map_err(db_err)?;
        let mut rows = query.query([&card.id]).map_err(db_err)?;
        let mut last = None;
        while let Some(row) = rows.next().map_err(db_err)? {
            let review = Review {
                time: row.get(0).map_err(db_err)?,
                rating: row.get(1).map_err(db_err)?,
                duration: row.get(2).map_err(db_err)?,
                state: row.get(3).map_err(db_err)?,
                preceding_interval: row_interval(
                    row.get(3).map_err(db_err)?,
                    row.get(4).map_err(db_err)?,
                    row.get(5).map_err(db_err)?,
                    row.get::<_, Option<i64>>(6).map_err(db_err)?.unwrap_or(0),
                ),
            };
            if let Some(prior) = last.replace(review) {
                self.write_review(&mut insert, cid, prior, review.preceding_interval, job)?;
            }
        }
        if let Some(last) = last {
            let next = row_interval(card.state, card.interval, card.due, last.time);
            self.write_review(&mut insert, cid, last, next, job)?;
        }
        Ok(())
    }

    fn write_review(
        &self,
        insert: &mut rusqlite::Statement<'_>,
        cid: i64,
        review: Review,
        next: i64,
        job: &Job<'_>,
    ) -> CommandResult<()> {
        let kind = match review.state {
            2 => 1,
            3 => 2,
            _ => 0,
        };
        // Anki uses review timestamps as primary keys, including across cards.
        let mut id = review.time;
        loop {
            job.check().map_err(|_| "Card export cancelled")?;
            let rows = insert
                .execute(params![
                    id,
                    cid,
                    review.rating,
                    next,
                    review.preceding_interval,
                    INITIAL_EASE,
                    review.duration.clamp(0, i64::from(u32::MAX)),
                    kind
                ])
                .map_err(db_err)?;
            if rows == 1 {
                return Ok(());
            }
            id = id.checked_add(1).ok_or("Invalid review time")?;
        }
    }

    pub(super) fn finish(
        self,
        output: &mut File,
        job: &Job<'_>,
        report: &mut Report,
    ) -> CommandResult<()> {
        let decks: BTreeMap<_, _> = self.decks.into_values().collect();
        let models: BTreeMap<_, _> = self
            .models
            .into_iter()
            .map(|(id, (model, original))| {
                let mut definition = schema::model(id, model);
                if let Some(original) = original {
                    schema::restore_ids(&mut definition, original);
                }
                (id, definition)
            })
            .collect();
        let conf = json!({
            "activeDecks":[1], "curDeck":1, "curModel":models.keys().next(),
            "nextPos": self.next_position, "schedVer":2, "sched2021":true,
            "creationOffset":self.seconds_west / 60, "rollover":4
        });
        self.db
            .execute(
                "insert into col values (1,?1,?2,?2,11,0,0,0,?3,?4,?5,?6,'{}')",
                params![
                    self.created,
                    self.now,
                    conf.to_string(),
                    json!(models).to_string(),
                    json!(decks).to_string(),
                    schema::PRESET
                ],
            )
            .map_err(db_err)?;
        self.db.execute_batch("commit").map_err(db_err)?;
        self.db.close().map_err(|(_, error)| db_err(error))?;
        let mut zip = ZipWriter::new(output);
        let compressed = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .compression_level(Some(1));
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        // A single schema-11 SQLite member works with Anki's legacy and current
        // package readers. It avoids the "upgrade Anki" placeholder collection.
        zip.start_file("collection.anki2", compressed)
            .map_err(db_err)?;
        copy(&mut self.file.reopen().map_err(db_err)?, &mut zip, job)?;
        let total = self.media.files.len();
        job.update("media", 0, total)?;
        let mut index = BTreeMap::new();
        for (count, (name, path)) in self.media.files.into_iter().enumerate() {
            if count % 32 == 0 {
                job.update("media", count, total)?;
            }
            let mut file =
                File::open(path).map_err(|error| format!("Could not read {name}: {error}"))?;
            zip.start_file(count.to_string(), stored).map_err(db_err)?;
            copy(&mut file, &mut zip, job)?;
            index.insert(count.to_string(), name);
        }
        zip.start_file("media", compressed).map_err(db_err)?;
        serde_json::to_writer(&mut zip, &index).map_err(db_err)?;
        zip.finish().map_err(db_err)?;
        report.missing_media = self
            .media
            .by_id
            .values()
            .filter(|name| name.is_none())
            .count();
        job.update("media", total, total)
    }
}

fn copy(input: &mut File, output: &mut impl Write, job: &Job<'_>) -> CommandResult<()> {
    let mut buffer = [0; 64 * 1024];
    loop {
        job.check().map_err(|_| "Card export cancelled")?;
        let read = input.read(&mut buffer).map_err(db_err)?;
        if read == 0 {
            return Ok(());
        }
        output.write_all(&buffer[..read]).map_err(db_err)?;
    }
}

fn strip_tags(text: &str) -> String {
    let mut out = String::new();
    let mut tag = false;
    for ch in text.chars() {
        match ch {
            '<' => tag = true,
            '>' if tag => tag = false,
            ch if !tag => out.push(ch),
            _ => {}
        }
    }
    out
}

#[derive(Clone, Copy)]
struct Review {
    time: i64,
    rating: i64,
    duration: i64,
    state: i64,
    preceding_interval: i64,
}

fn interval(days: f64) -> i64 {
    if days >= 1.0 {
        days.round() as i64
    } else {
        -((days.max(0.0) * DAY as f64).round() as i64)
    }
}

fn row_interval(state: i64, days: f64, due: i64, reviewed: i64) -> i64 {
    match state {
        1 | 3 => -(due.saturating_sub(reviewed).clamp(1000, DAY_MS) / 1000),
        2 => interval(days),
        _ => 0,
    }
}

fn basic<'a>(
    cards: &'a [Card],
    media: &mut face::MediaRef<'_>,
    report: &mut Report,
) -> CommandResult<Note<'a>> {
    let first = &cards[0];
    let reversed = cards.len() == 2 && cards[1].id.ends_with(":reverse");
    // A reverse-only source can still use a reversed template and ord 1.
    let original_pair = first
        .source
        .as_ref()
        .and_then(|source| source.model.as_ref())
        .is_some_and(|model| model.kind == Model::Reversed);
    let lone_reverse = !reversed && first.source.as_ref().is_some_and(|source| source.ord == 1);
    let (front, back) = if lone_reverse {
        (&first.back, &first.front)
    } else {
        (&first.front, &first.back)
    };
    let front = face::read(front)?;
    let back = face::read(back)?;
    report.simplified_cards += usize::from(first.kind == "list" || face::list(&back));
    Ok(Note {
        model: if reversed || lone_reverse || original_pair {
            Model::Reversed
        } else {
            Model::Basic
        },
        key: first.block(),
        fields: vec![face::html(&front, media)?, face::html(&back, media)?],
        cards: cards
            .iter()
            .enumerate()
            .map(|(index, card)| (card, index as u16 + u16::from(lone_reverse)))
            .collect(),
    })
}

fn numbers(cards: &[Card]) -> Option<Vec<u16>> {
    let mut used = BTreeSet::new();
    let mut assigned = Vec::with_capacity(cards.len());
    let mut next = 1;
    for card in cards {
        let original = card
            .source
            .as_ref()
            .map(|source| source.ord + 1)
            .filter(|number| *number <= MAX_CLOZE && used.insert(*number));
        assigned.push(original);
    }
    assigned
        .into_iter()
        .map(|number| {
            number.or_else(|| {
                while used.contains(&next) {
                    next += 1;
                }
                let result = (next <= MAX_CLOZE).then_some(next);
                next += 1;
                result
            })
        })
        .collect()
}

fn cloze<'a>(cards: &'a [Card], media: &mut face::MediaRef<'_>) -> CommandResult<Option<Note<'a>>> {
    let Some(assigned) = numbers(cards) else {
        return Ok(None);
    };
    let first = &cards[0];
    let front = face::read(&first.front)?;
    let back = face::read(&first.back)?;
    let mut holes = Vec::new();
    face::holes(&front, &mut holes);
    let mut positions = vec![None; holes.len()];
    let mut shared = Vec::new();
    face::content(&back, &mut shared);
    for (card, number) in cards.iter().zip(assigned.iter().copied()) {
        // One note has one text: siblings that show different context cannot share it.
        let mut content = Vec::new();
        face::content(&face::read(&card.back)?, &mut content);
        if content != shared {
            return Ok(None);
        }
        holes.clear();
        if card.id != first.id {
            face::holes(&face::read(&card.front)?, &mut holes);
        } else {
            face::holes(&front, &mut holes);
        }
        if holes.len() != positions.len() || !holes.contains(&true) {
            return Ok(None);
        }
        for (&target, previous) in holes.iter().zip(&mut positions) {
            if target && previous.replace(number).is_some() {
                return Ok(None);
            }
        }
    }
    Ok(
        face::cloze_html(&front, &back, &positions, media)?.map(|(text, extra)| Note {
            model: Model::Cloze,
            key: first.block(),
            fields: vec![text, extra],
            cards: cards
                .iter()
                .zip(assigned.into_iter().map(|number| number - 1))
                .collect(),
        }),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Occlusion {
    file_id: String,
    target_mask_id: String,
    #[serde(default)]
    target_mask_ids: Vec<String>,
    masks: Vec<Mask>,
}

#[derive(Deserialize)]
struct Mask {
    id: String,
    #[serde(flatten)]
    shape: Shape,
}

#[derive(Deserialize)]
#[serde(tag = "shape", rename_all = "lowercase")]
enum Shape {
    Rectangle {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    },
    Ellipse {
        cx: f64,
        cy: f64,
        rx: f64,
        ry: f64,
    },
    Freehand {
        points: Vec<Point>,
    },
}

#[derive(Deserialize)]
struct Point {
    x: f64,
    y: f64,
}

impl Occlusion {
    fn targets(&self, mask: &Mask) -> bool {
        self.target_mask_ids.contains(&mask.id) || self.target_mask_id == mask.id
    }
}

fn occlusion<'a>(
    cards: &'a [Card],
    media: &mut face::MediaRef<'_>,
) -> CommandResult<Option<Note<'a>>> {
    let Some(numbers) = numbers(cards) else {
        return Ok(None);
    };
    let first = &cards[0];
    let image: Occlusion = serde_json::from_str(&first.front).map_err(db_err)?;
    let Some(file) = media(&image.file_id)? else {
        return Ok(None);
    };
    let mut shapes = String::new();
    for (card, number) in cards.iter().zip(&numbers) {
        let entry: Occlusion = serde_json::from_str(&card.front).map_err(db_err)?;
        let mut matched = false;
        for mask in image.masks.iter().filter(|mask| entry.targets(mask)) {
            matched = true;
            let _ = write!(shapes, "{{{{c{number}::image-occlusion:");
            match &mask.shape {
                Shape::Rectangle {
                    x,
                    y,
                    width,
                    height,
                } => {
                    let _ = write!(
                        shapes,
                        "rect:left={x}:top={y}:width={width}:height={height}"
                    );
                }
                Shape::Ellipse { cx, cy, rx, ry } => {
                    let _ = write!(
                        shapes,
                        "ellipse:left={}:top={}:rx={rx}:ry={ry}",
                        cx - rx,
                        cy - ry
                    );
                }
                Shape::Freehand { points } if points.len() >= 3 => {
                    shapes.push_str("polygon:points=");
                    for (index, point) in points.iter().enumerate() {
                        if index > 0 {
                            shapes.push(' ');
                        }
                        let _ = write!(shapes, "{},{}", point.x, point.y);
                    }
                }
                Shape::Freehand { .. } => return Ok(None),
            }
            shapes.push_str(":oi=1}}<br>");
        }
        if !matched {
            return Ok(None);
        }
    }
    Ok(Some(Note {
        model: Model::Occlusion,
        key: first.block(),
        fields: vec![
            shapes,
            format!("<img src=\"{file}\">"),
            String::new(),
            String::new(),
            String::new(),
        ],
        cards: cards
            .iter()
            .zip(numbers.into_iter().map(|number| number - 1))
            .collect(),
    }))
}

fn occlusion_fallback(card: &Card, media: &mut face::MediaRef<'_>) -> CommandResult<Vec<String>> {
    let image: Occlusion = serde_json::from_str(&card.front).map_err(db_err)?;
    let Some(file) = media(&image.file_id)? else {
        return Ok(vec![
            "[Image unavailable]".into(),
            "[Image unavailable]".into(),
        ]);
    };
    let layout = format!("<div style=\"position:relative;display:inline-block;max-width:100%\"><img style=\"display:block\" src=\"{file}\">");
    let svg = "<svg style=\"position:absolute;inset:0;width:100%;height:100%\" viewBox=\"0 0 1 1\" preserveAspectRatio=\"none\">";
    Ok([false, true].into_iter().map(|back| {
        let mut html = format!("{layout}{svg}");
        for mask in &image.masks {
            let target = image.targets(mask);
            let color = if target && back { "none" } else if target { "#ff8e8e" } else if back { continue } else { "#ffeba2" };
            let attrs = format!("fill=\"{color}\" stroke=\"{}\" vector-effect=\"non-scaling-stroke\"", if back { "#ff8e8e" } else { "#212121" });
            match &mask.shape {
                Shape::Rectangle { x, y, width, height } => {
                    let _ = write!(html, "<rect {attrs} x=\"{x}\" y=\"{y}\" width=\"{width}\" height=\"{height}\"/>");
                }
                Shape::Ellipse { cx, cy, rx, ry } => {
                    let _ = write!(html, "<ellipse {attrs} cx=\"{cx}\" cy=\"{cy}\" rx=\"{rx}\" ry=\"{ry}\"/>");
                }
                Shape::Freehand { points } => {
                    let _ = write!(html, "<polygon {attrs} points=\"");
                    for point in points {
                        let _ = write!(html, "{},{} ", point.x, point.y);
                    }
                    html.push_str("\"/>");
                }
            }
        }
        html.push_str("</svg></div>");
        html
    }).collect())
}
