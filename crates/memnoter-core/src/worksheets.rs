//! Shared, synced question banks and worksheet storage.
//! One module-local Y.Map, outside `default`; revisions (including their part
//! and crop maps) are immutable. Unknown roots/versions quarantine mutations.
use crate::{db_err, CommandResult};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use yrs::{types::ToJson, updates::decoder::Decode, Doc, Map, Out, ReadTxn, Transact, Update};

pub mod attempts;
pub mod bank;
pub mod marks;

pub const ROOT: &str = "worksheets";
pub(crate) const SECTION_ORDER_ROOT: &str = "sectionOrder";

pub(crate) fn has_unknown_module_roots(txn: &impl ReadTxn) -> bool {
    txn.root_refs()
        .any(|(name, _)| !matches!(name, "default" | ROOT | SECTION_ORDER_ROOT))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Bank {
    pub schema_version: u32,
    pub questions: BTreeMap<String, Question>,
    pub revisions: BTreeMap<String, Revision>,
    pub attempts: BTreeMap<String, Attempt>,
    pub answers: BTreeMap<String, Answer>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Question {
    pub title: String,
    pub order: u32,
    pub revision_id: String,
    pub deleted: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Revision {
    pub question_id: String,
    pub root_part_id: String,
    pub parts: BTreeMap<String, Part>,
    pub crops: BTreeMap<String, Crop>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Part {
    pub parent_id: Option<String>,
    pub order: u32,
    pub label: String,
    pub crop_ids: Vec<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Crop {
    pub part_id: String,
    pub asset_id: String,
    pub source_pdf_file_id: String,
    pub page_index: u32,
    pub rect: [f64; 4],
    pub rotation: u16,
    pub pixel_size: [u32; 2],
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pin {
    pub question_id: String,
    pub revision_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attempt {
    #[serde(default)]
    pub finished: bool,
    pub title: String,
    pub questions: Vec<Pin>,
    pub deleted: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Answer {
    pub attempt_id: String,
    pub revision_id: String,
    pub leaf_part_id: String,
    // The wire value is a nested Y.XmlFragment, not a JSON/HTML replacement.
    pub text: String,
    pub canvas_order: Vec<String>,
    pub canvases: BTreeMap<String, Canvas>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Canvas {
    pub width: f64,
    pub height: f64,
    pub revision: Option<InkRevision>,
    pub copies: Vec<InkRevision>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InkRevision {
    pub source_id: String,
    pub preview_id: String,
}

// Reserved, reproducible Yjs identities for fixed container initialization only.
// Never use these clients for user content. 48 bits fit losslessly in JS.
fn initialization_client(domain: &str, owner: &str) -> u64 {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(format!("memnoter:{domain}:v1:{owner}"));
    let mut client = [0u8; 8];
    client[2..].copy_from_slice(&hash[..6]);
    u64::from_be_bytes(client)
}

fn invalid() -> String {
    "Invalid worksheet storage; update the app or restore a valid revision".into()
}
fn id(value: &str) -> CommandResult<()> {
    uuid::Uuid::parse_str(value)
        .map(|_| ())
        .map_err(|_| invalid())
}
fn unique<'a>(mut values: impl Iterator<Item = &'a String>) -> bool {
    let mut seen = HashSet::new();
    values.all(|value| seen.insert(value))
}

/// None means a legacy note; Err means retain everything and refuse mutation.
pub fn read(doc: &Doc) -> CommandResult<Option<Bank>> {
    let txn = doc.transact();
    if txn.has_missing_updates() {
        return Err(invalid());
    }
    if has_unknown_module_roots(&txn) {
        return Err(invalid());
    }
    if !txn.root_refs().any(|(name, _)| name == ROOT) {
        return Ok(None);
    }
    let map = txn.get_map(ROOT).ok_or_else(invalid)?;
    let bank: Bank =
        serde_json::from_value(serde_json::to_value(map.to_json(&txn)).map_err(db_err)?)
            .map_err(|_| invalid())?;
    if bank.schema_version != 1 {
        return Err(invalid());
    }
    // Require shared maps/arrays and a real XmlFragment, rather than accepting
    // JSON lookalikes that cannot merge typed text or ordered records.
    for name in ["questions", "revisions", "attempts", "answers"] {
        let Out::YMap(records) = map.get(&txn, name).ok_or_else(invalid)? else {
            return Err(invalid());
        };
        for (_, value) in records.iter(&txn) {
            let Out::YMap(record) = value else {
                return Err(invalid());
            };
            let shared_map = |parent: &yrs::MapRef, key| -> CommandResult<yrs::MapRef> {
                match parent.get(&txn, key) {
                    Some(Out::YMap(map)) => Ok(map),
                    _ => Err(invalid()),
                }
            };
            if name == "revisions" {
                for name in ["parts", "crops"] {
                    for (_, value) in shared_map(&record, name)?.iter(&txn) {
                        let Out::YMap(value) = value else {
                            return Err(invalid());
                        };
                        if name == "parts"
                            && !matches!(value.get(&txn, "cropIds"), Some(Out::YArray(_)))
                        {
                            return Err(invalid());
                        }
                    }
                }
            }
            if name == "attempts" && !matches!(record.get(&txn, "questions"), Some(Out::YArray(_)))
            {
                return Err(invalid());
            }
            if name == "answers" {
                if !matches!(record.get(&txn, "text"), Some(Out::YXmlFragment(_)))
                    || !matches!(record.get(&txn, "canvasOrder"), Some(Out::YArray(_)))
                {
                    return Err(invalid());
                }
                for (_, canvas) in shared_map(&record, "canvases")?.iter(&txn) {
                    let Out::YMap(canvas) = canvas else {
                        return Err(invalid());
                    };
                    if !matches!(
                        canvas.get(&txn, "revision"),
                        Some(Out::Any(yrs::Any::Null | yrs::Any::Map(_)))
                    ) {
                        return Err(invalid());
                    }
                    let Some(Out::YArray(copies)) = canvas.get(&txn, "copies") else {
                        return Err(invalid());
                    };
                    use yrs::Array;
                    if copies
                        .iter(&txn)
                        .any(|v| !matches!(v, Out::Any(yrs::Any::Map(_))))
                    {
                        return Err(invalid());
                    }
                }
            }
        }
    }
    bank.validate()?;
    Ok(Some(bank))
}
impl Bank {
    pub fn validate(&self) -> CommandResult<()> {
        if self.schema_version != 1 {
            return Err(invalid());
        }
        for (qid, question) in &self.questions {
            id(qid)?;
            id(&question.revision_id)?;
            if self
                .revisions
                .get(&question.revision_id)
                .is_none_or(|r| &r.question_id != qid)
            {
                return Err(invalid());
            }
        }
        let mut part_owners = BTreeMap::new();
        let mut crop_versions: BTreeMap<&String, (&String, &Crop)> = BTreeMap::new();
        for (rid, revision) in &self.revisions {
            id(rid)?;
            id(&revision.question_id)?;
            if !self.questions.contains_key(&revision.question_id)
                || !revision.parts.contains_key(&revision.root_part_id)
            {
                return Err(invalid());
            }
            let mut sibling_order = HashSet::new();
            let mut owned_crops = HashSet::new();
            for (pid, part) in &revision.parts {
                id(pid)?;
                if part_owners
                    .insert(pid, &revision.question_id)
                    .is_some_and(|owner| owner != &revision.question_id)
                {
                    return Err(invalid());
                }

                if (part.parent_id.is_none()) != (pid == &revision.root_part_id)
                    || !sibling_order.insert((&part.parent_id, part.order))
                {
                    return Err(invalid());
                }
                let mut path = HashSet::new();
                let mut next = Some(pid);
                while let Some(current) = next {
                    if !path.insert(current) {
                        return Err(invalid());
                    }
                    next = revision
                        .parts
                        .get(current)
                        .ok_or_else(invalid)?
                        .parent_id
                        .as_ref();
                }
                for cid in &part.crop_ids {
                    if !owned_crops.insert(cid)
                        || revision.crops.get(cid).is_none_or(|c| &c.part_id != pid)
                    {
                        return Err(invalid());
                    }
                }
            }
            if owned_crops.len() != revision.crops.len() {
                return Err(invalid());
            }
            for (cid, crop) in &revision.crops {
                id(cid)?;
                if let Some((owner, old)) = crop_versions.insert(cid, (&revision.question_id, crop))
                {
                    if owner != &revision.question_id
                        || old.asset_id != crop.asset_id
                        || old.source_pdf_file_id != crop.source_pdf_file_id
                        || old.page_index != crop.page_index
                        || old.rect != crop.rect
                        || old.rotation != crop.rotation
                        || old.pixel_size != crop.pixel_size
                    {
                        return Err(invalid());
                    }
                }

                id(&crop.asset_id)?;
                id(&crop.source_pdf_file_id)?;
                let [x, y, w, h] = crop.rect;
                if !crop.rect.iter().all(|v| v.is_finite())
                    || x < 0.0
                    || y < 0.0
                    || w <= 0.0
                    || h <= 0.0
                    || x + w > 1.0
                    || y + h > 1.0
                    || ![0, 90, 180, 270].contains(&crop.rotation)
                    || crop.pixel_size.contains(&0)
                {
                    return Err(invalid());
                }
            }
        }
        for (aid, attempt) in &self.attempts {
            id(aid)?;
            if !unique(attempt.questions.iter().map(|p| &p.question_id)) {
                return Err(invalid());
            }
            for pin in &attempt.questions {
                if self
                    .revisions
                    .get(&pin.revision_id)
                    .is_none_or(|r| r.question_id != pin.question_id)
                {
                    return Err(invalid());
                }
            }
        }
        for (key, answer) in &self.answers {
            let expected = serde_json::to_string(&[
                &answer.attempt_id,
                &answer.revision_id,
                &answer.leaf_part_id,
            ])
            .map_err(db_err)?;
            if key != &expected {
                return Err(invalid());
            }
            let attempt = self.attempts.get(&answer.attempt_id).ok_or_else(invalid)?;
            let revision = self
                .revisions
                .get(&answer.revision_id)
                .ok_or_else(invalid)?;
            if !attempt.questions.iter().any(|p| {
                p.revision_id == answer.revision_id && p.question_id == revision.question_id
            }) || !revision.parts.contains_key(&answer.leaf_part_id)
                || revision
                    .parts
                    .values()
                    .any(|p| p.parent_id.as_ref() == Some(&answer.leaf_part_id))
                || !unique(answer.canvas_order.iter())
                || answer.canvas_order.len() != answer.canvases.len()
            {
                return Err(invalid());
            }
            for cid in &answer.canvas_order {
                if !answer.canvases.contains_key(cid) {
                    return Err(invalid());
                }
            }
            for (cid, canvas) in &answer.canvases {
                id(cid)?;
                if !canvas.width.is_finite()
                    || !canvas.height.is_finite()
                    || canvas.width <= 0.0
                    || canvas.width > 100_000.0
                    || canvas.height <= 0.0
                    || canvas.height > 1_000_000.0
                {
                    return Err(invalid());
                }
                for ink in canvas.revision.iter().chain(&canvas.copies) {
                    id(&ink.source_id)?;
                    id(&ink.preview_id)?;
                }
            }
        }
        Ok(())
    }
    pub fn assets(&self) -> HashSet<String> {
        let mut files = HashSet::new();
        for r in self.revisions.values() {
            for c in r.crops.values() {
                files.insert(c.asset_id.clone());
                files.insert(c.source_pdf_file_id.clone());
            }
        }
        for a in self.answers.values() {
            for c in a.canvases.values() {
                for ink in c.revision.iter().chain(&c.copies) {
                    files.insert(ink.source_id.clone());
                    files.insert(ink.preview_id.clone());
                }
            }
        }
        files
    }
}

// Answer XML shares the note image schema, but its references belong to this
// module's worksheet document. Never recover these IDs from display XML.
fn answer_fragments(doc: &Doc) -> CommandResult<Vec<yrs::XmlFragmentRef>> {
    let txn = doc.transact();
    let Some(root) = txn.get_map(ROOT) else {
        return Ok(Vec::new());
    };
    let Some(Out::YMap(answers)) = root.get(&txn, "answers") else {
        return Err(invalid());
    };
    let fragments = answers
        .iter(&txn)
        .map(|(_, answer)| {
            let Out::YMap(answer) = answer else {
                return Err(invalid());
            };
            match answer.get(&txn, "text") {
                Some(Out::YXmlFragment(f)) => Ok(f),
                _ => Err(invalid()),
            }
        })
        .collect();
    fragments
}

pub(crate) fn document_assets(doc: &Doc) -> CommandResult<HashSet<String>> {
    let mut assets = read(doc)?.map(|bank| bank.assets()).unwrap_or_default();
    let fragments = answer_fragments(doc)?;
    let txn = doc.transact();
    for fragment in fragments {
        assets.extend(crate::files::assets::note_images(&fragment, &txn));
    }
    Ok(assets)
}

fn answer_asset_requirements(doc: &Doc) -> CommandResult<Vec<(String, &'static str)>> {
    use yrs::{Any, Xml, XmlFragment, XmlOut};
    let fragments = answer_fragments(doc)?;
    let txn = doc.transact();
    let mut requirements = Vec::new();
    for fragment in fragments {
        for node in fragment.successors(&txn) {
            let XmlOut::Element(element) = node else {
                continue;
            };
            if let Some(value) = element.get_attribute(&txn, "fileId") {
                match value {
                    Out::Any(Any::Null) => {}
                    Out::Any(Any::String(file)) => {
                        id(&file)?;
                        requirements.push((file.to_string(), "image/"));
                    }
                    _ => return Err(invalid()),
                }
            }
            if let Some(value) = element.get_attribute(&txn, "drawing") {
                let drawing = match value {
                    Out::Any(Any::Null) => continue,
                    Out::Any(Any::Map(drawing)) => drawing,
                    _ => return Err(invalid()),
                };
                if !matches!(element.tag().as_ref(), "image" | "inlineImage")
                    || !matches!(drawing.get("version"), Some(Any::Number(version)) if *version == 1.0)
                {
                    return Err(invalid());
                }
                match (drawing.get("sourceId"), drawing.get("previewId")) {
                    (Some(Any::Null), Some(Any::Null)) => {}
                    (Some(Any::String(source)), Some(Any::String(preview))) => {
                        id(source)?;
                        id(preview)?;
                        requirements
                            .push((source.to_string(), "application/vnd.memnoter.drawing+json"));
                        requirements.push((preview.to_string(), "image/png"));
                    }
                    _ => return Err(invalid()),
                }
            }
        }
    }
    Ok(requirements)
}

pub(crate) fn load(conn: &Connection, module: &str) -> CommandResult<Doc> {
    load_through(conn, module, i64::MAX)
}

pub(crate) fn load_through(conn: &Connection, module: &str, update_id: i64) -> CommandResult<Doc> {
    replay(load_bytes(conn, module, update_id)?)
}

fn load_bytes(conn: &Connection, module: &str, update_id: i64) -> CommandResult<Vec<Vec<u8>>> {
    // A single statement keeps the base state and updates in the same snapshot.
    let mut stmt = conn
        .prepare(
            "select null as update_id, coalesce(contents.state, X'') as bytes
             from modules left join contents on contents.module_id = modules.id
             where modules.id = ?1
             union all
             select id, bytes from contents_updates
             where module_id = ?1 and id <= ?2
               and exists (select 1 from modules where id = ?1)
             order by update_id",
        )
        .map_err(db_err)?;
    let rows = stmt
        .query_map(rusqlite::params![module, update_id], |row| row.get(1))
        .map_err(db_err)?;
    let updates = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)?;
    if updates.is_empty() {
        return Err(db_err(rusqlite::Error::QueryReturnedNoRows));
    }
    Ok(updates)
}

#[cfg(test)]
thread_local! {
    static BEFORE_REPLAY: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = std::cell::RefCell::new(None);
}

fn replay(updates: Vec<Vec<u8>>) -> CommandResult<Doc> {
    #[cfg(test)]
    if let Some(check) = BEFORE_REPLAY.with(|hook| hook.take()) {
        check();
    }

    let doc = Doc::new();
    for bytes in updates {
        if !bytes.is_empty() {
            doc.transact_mut()
                .apply_update(Update::decode_v1(&bytes).map_err(db_err)?)
                .map_err(db_err)?;
        }
    }
    if doc.transact().has_missing_updates() {
        return Err(invalid());
    }
    Ok(doc)
}

pub(crate) fn preserve_history(old: &Bank, new: &Bank) -> CommandResult<()> {
    for (id, value) in &old.revisions {
        if new.revisions.get(id) != Some(value) {
            return Err("Worksheet revisions are immutable".into());
        }
    }
    for (id, value) in &old.attempts {
        if new
            .attempts
            .get(id)
            .is_none_or(|a| a.questions != value.questions || (value.finished && !a.finished))
        {
            return Err("Worksheet attempts must keep their pinned revisions".into());
        }
    }
    Ok(())
}

/// Generic local writes cannot erase future roots or rewrite pinned history.
/// Incoming sync remains opaque/preserved; unknown data is quarantined on read.
/// Every file a bank and its answers reference, with the type each must have.
fn asset_requirements(doc: &Doc, bank: &Bank) -> CommandResult<Vec<(String, &'static str)>> {
    let mut requirements = answer_asset_requirements(doc)?;
    for revision in bank.revisions.values() {
        for crop in revision.crops.values() {
            requirements.push((crop.asset_id.clone(), "image/"));
            requirements.push((crop.source_pdf_file_id.clone(), "application/pdf"));
        }
    }
    for answer in bank.answers.values() {
        for canvas in answer.canvases.values() {
            for ink in canvas.revision.iter().chain(&canvas.copies) {
                requirements.push((
                    ink.source_id.clone(),
                    "application/vnd.memnoter.drawing+json",
                ));
                requirements.push((ink.preview_id.clone(), "image/png"));
            }
        }
    }
    Ok(requirements)
}

/// Files the document already references. Synced content can arrive before its
/// files, so a write only has to prove the references it adds.
pub(crate) fn admitted_assets(doc: &Doc) -> std::collections::HashSet<String> {
    match read(doc) {
        Ok(Some(bank)) => asset_requirements(doc, &bank)
            .map(|requirements| requirements.into_iter().map(|(file, _)| file).collect())
            .unwrap_or_default(),
        _ => Default::default(),
    }
}

pub(crate) fn admit(
    conn: &Connection,
    module: &str,
    old: Option<Bank>,
    admitted: &std::collections::HashSet<String>,
    after: &Doc,
) -> CommandResult<()> {
    let new = read(after)?;
    if let Some(old) = old {
        preserve_history(&old, new.as_ref().ok_or_else(invalid)?)?;
    }
    if let Some(bank) = new {
        for (file, expected) in asset_requirements(after, &bank)? {
            if admitted.contains(&file) {
                continue;
            }
            use rusqlite::OptionalExtension;
            let mime: Option<String> = conn
                .query_row(
                    "select file_type from files where id=?1 and module_id=?2
                union select 'application/pdf' from documents where kind='pdf' and id=?1 and module_id=?2",
                    rusqlite::params![file, module],
                    |r| r.get(0),
                )
                .optional()
                .map_err(db_err)?;
            if !mime.is_some_and(|mime| {
                if expected == "image/" {
                    mime.starts_with(expected)
                } else {
                    mime == expected
                }
            }) {
                return Err(
                    "Worksheet asset is missing, has an invalid type or belongs to another module"
                        .into(),
                );
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;

#[cfg(test)]
static DEV_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
