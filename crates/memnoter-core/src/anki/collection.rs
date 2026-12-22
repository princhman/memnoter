use super::container::{proto_fields, AnkiArchive, Proto};
use super::html::{decode_entities, first_image, percent_decode};
use super::{
    occlusion, schedule, AnkiCard, AnkiContent, AnkiDeck, AnkiDeckOptions, AnkiItem,
    AnkiModelIdentity, AnkiPackage, ExportModel,
};
use crate::CommandResult;
use rusqlite::{Connection, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::path::Path;

struct NoteType {
    name: String,
    cloze: bool,
    fields: Vec<String>,
    field_ids: Vec<Option<i64>>,
    templates: HashMap<i64, (String, String, Option<i64>)>,
}

fn db_err(error: rusqlite::Error) -> String {
    format!("The Anki collection could not be read: {error}")
}

fn table_exists(conn: &Connection, name: &str) -> CommandResult<bool> {
    conn.query_row(
        "select count(*) from sqlite_master where type = 'table' and name = ?1",
        [name],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

/// A collection's decks as (id, `::` path) and its note types by id.
type Meta = (Vec<AnkiDeck>, HashMap<i64, NoteType>);

/// Decks and note types of the legacy collection, kept as JSON in `col`.
fn legacy_meta(conn: &Connection) -> CommandResult<Meta> {
    let (decks, models): (String, String) = conn
        .query_row("select decks, models from col", [], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(db_err)?;
    let decks: serde_json::Value = serde_json::from_str(&decks).map_err(|e| e.to_string())?;
    let models: serde_json::Value = serde_json::from_str(&models).map_err(|e| e.to_string())?;
    let presets = conn
        .query_row("select dconf from col", [], |row| row.get::<_, String>(0))
        .ok()
        .and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok())
        .unwrap_or_default();
    let decks = decks
        .as_object()
        .into_iter()
        .flatten()
        // Filtered decks hold borrowed cards; those count in their home deck.
        .filter(|(_, deck)| deck["dyn"].as_i64().unwrap_or(0) == 0)
        .filter_map(|(key, deck)| {
            let preset_id = deck["conf"]
                .as_i64()
                .map(|id| id.to_string())
                .or_else(|| deck["conf"].as_str().map(str::to_owned));
            let preset = preset_id.as_deref().and_then(|key| presets.get(key));
            let count =
                |value: &serde_json::Value| value.as_u64().and_then(|n| u32::try_from(n).ok());
            let options = AnkiDeckOptions {
                new_per_day: count(&deck["newLimit"])
                    .or_else(|| preset.and_then(|p| count(&p["new"]["perDay"]))),
                reviews_per_day: count(&deck["reviewLimit"])
                    .or_else(|| preset.and_then(|p| count(&p["rev"]["perDay"]))),
                desired_retention: deck["desiredRetention"]
                    .as_f64()
                    .map(|n| if n > 1.0 { n / 100.0 } else { n })
                    .or_else(|| preset.and_then(|p| p["desiredRetention"].as_f64())),
            };
            Some(AnkiDeck {
                id: key.parse().ok()?,
                name: deck["name"].as_str()?.to_owned(),
                card_count: 0,
                options: (options != AnkiDeckOptions::default()).then_some(options),
            })
        })
        .collect();
    let notetypes = models
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(key, model)| {
            let mut fields: Vec<(i64, String, Option<i64>)> = model["flds"]
                .as_array()?
                .iter()
                .filter_map(|f| {
                    Some((
                        f["ord"].as_i64()?,
                        f["name"].as_str()?.to_owned(),
                        f["id"].as_i64(),
                    ))
                })
                .collect();
            fields.sort();
            Some((
                key.parse().ok()?,
                NoteType {
                    name: model["name"].as_str()?.to_owned(),
                    cloze: model["type"].as_i64() == Some(1),
                    field_ids: fields.iter().map(|(_, _, id)| *id).collect(),
                    fields: fields.into_iter().map(|(_, name, _)| name).collect(),
                    templates: model["tmpls"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .enumerate()
                        .map(|(index, template)| {
                            (
                                template["ord"].as_i64().unwrap_or(index as i64),
                                (
                                    template["name"].as_str().unwrap_or_default().to_owned(),
                                    template["qfmt"].as_str().unwrap_or_default().to_owned(),
                                    template["id"].as_i64(),
                                ),
                            )
                        })
                        .collect(),
                },
            ))
        })
        .collect();
    Ok((decks, notetypes))
}

/// Decks and note types of the latest collection, kept in tables.
fn latest_meta(conn: &Connection) -> CommandResult<Meta> {
    let options = latest_deck_options(conn)?;
    let decks = conn
        .prepare("select id, name from decks")
        .map_err(db_err)?
        .query_map([], |row| {
            let id = row.get(0)?;
            Ok(AnkiDeck {
                id,
                name: row.get::<_, String>(1)?.replace('\x1f', "::"),
                card_count: 0,
                options: options.get(&id).copied(),
            })
        })
        .map_err(db_err)?
        .collect::<Result<_, _>>()
        .map_err(db_err)?;
    let mut notetypes: HashMap<i64, NoteType> = HashMap::new();
    let rows = conn
        .prepare("select id, name, config from notetypes")
        .map_err(db_err)?
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Vec<u8>>(2)?,
            ))
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    for (id, name, config) in rows {
        // NotetypeConfig { kind = 1 }: 0 is standard, 1 is cloze.
        let cloze = proto_fields(&config)
            .iter()
            .any(|(field, value)| *field == 1 && matches!(value, Proto::Varint(1)));
        notetypes.insert(
            id,
            NoteType {
                name,
                cloze,
                fields: Vec::new(),
                field_ids: Vec::new(),
                templates: HashMap::new(),
            },
        );
    }
    let fields = conn
        .prepare("select ntid, name, config from fields order by ntid, ord")
        .map_err(db_err)?
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<Vec<u8>>>(2)?,
            ))
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    for (ntid, name, config) in fields {
        if let Some(notetype) = notetypes.get_mut(&ntid) {
            notetype.fields.push(name);
            notetype
                .field_ids
                .push(config.as_deref().and_then(|data| config_id(data, 9)));
        }
    }
    let templates = conn
        .prepare("select ntid, ord, name, config from templates")
        .map_err(db_err)?
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Vec<u8>>(3)?,
            ))
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    for (ntid, ord, name, config) in templates {
        if let Some(notetype) = notetypes.get_mut(&ntid) {
            let question = proto_fields(&config)
                .into_iter()
                .find_map(|(field, value)| match (field, value) {
                    (1, Proto::Bytes(value)) => String::from_utf8(value).ok(),
                    _ => None,
                })
                .unwrap_or_default();
            notetype
                .templates
                .insert(ord, (name, question, config_id(&config, 8)));
        }
    }
    Ok((decks, notetypes))
}

fn config_id(config: &[u8], key: u32) -> Option<i64> {
    proto_fields(config)
        .into_iter()
        .find_map(|(field, value)| match value {
            Proto::Varint(value) if field == key => Some(value as i64),
            _ => None,
        })
}

fn latest_deck_options(conn: &Connection) -> CommandResult<HashMap<i64, AnkiDeckOptions>> {
    let mut presets = HashMap::new();
    if table_exists(conn, "deck_config")? {
        let mut statement = conn
            .prepare("select id, config from deck_config")
            .map_err(db_err)?;
        let mut rows = statement.query([]).map_err(db_err)?;
        while let Some(row) = rows.next().map_err(db_err)? {
            let config: Vec<u8> = row.get(1).map_err(db_err)?;
            // Limits default to zero at the protobuf level, which is a valid limit.
            let mut options = AnkiDeckOptions {
                new_per_day: Some(0),
                reviews_per_day: Some(0),
                desired_retention: None,
            };
            for (field, value) in proto_fields(&config) {
                match (field, value) {
                    (9, Proto::Varint(n)) => options.new_per_day = u32::try_from(n).ok(),
                    (10, Proto::Varint(n)) => options.reviews_per_day = u32::try_from(n).ok(),
                    (37, Proto::Float(n)) => options.desired_retention = Some(round_retention(n)),
                    _ => {}
                }
            }
            presets.insert(row.get::<_, i64>(0).map_err(db_err)?, options);
        }
    }
    let mut options_by_deck = HashMap::new();
    if presets.is_empty() {
        return Ok(options_by_deck);
    }
    let mut statement = conn.prepare("select id, kind from decks").map_err(db_err)?;
    let mut rows = statement.query([]).map_err(db_err)?;
    while let Some(row) = rows.next().map_err(db_err)? {
        let kind: Vec<u8> = row.get(1).map_err(db_err)?;
        let Some(normal) =
            proto_fields(&kind)
                .into_iter()
                .find_map(|(field, value)| match (field, value) {
                    (1, Proto::Bytes(value)) => Some(value),
                    _ => None,
                })
        else {
            continue;
        };
        let fields = proto_fields(&normal);
        let integer = |number| {
            fields
                .iter()
                .find_map(|(field, value)| match (field == &number, value) {
                    (true, Proto::Varint(n)) => Some(*n),
                    _ => None,
                })
        };
        let mut options = integer(1)
            .and_then(|id| presets.get(&(id as i64)))
            .copied()
            .unwrap_or_default();
        options.reviews_per_day = integer(6)
            .and_then(|n| u32::try_from(n).ok())
            .or(options.reviews_per_day);
        options.new_per_day = integer(7)
            .and_then(|n| u32::try_from(n).ok())
            .or(options.new_per_day);
        for (field, value) in fields {
            if let (10, Proto::Float(n)) = (field, value) {
                options.desired_retention = Some(round_retention(n));
            }
        }
        options_by_deck.insert(row.get(0).map_err(db_err)?, options);
    }
    Ok(options_by_deck)
}

fn round_retention(value: f32) -> f64 {
    (f64::from(value) * 10_000.0).round() / 10_000.0
}

fn html_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn field_index(notetype: &NoteType, name: &str) -> Option<usize> {
    notetype.fields.iter().position(|field| field == name)
}

/// Only attach a model ID when the exporter can write the same field and
/// template layout. A GUID alone cannot update a note of another Anki type.
fn exportable_model(id: i64, model: &NoteType) -> Option<AnkiModelIdentity> {
    let fields: Vec<_> = model.fields.iter().map(String::as_str).collect();
    let prompt = |ord| {
        model
            .templates
            .get(&ord)
            .map_or("", |(_, prompt, _)| prompt.trim())
    };
    let kind = match (model.cloze, fields.as_slice(), model.templates.len()) {
        (false, ["Front", "Back"], 1) if prompt(0) == "{{Front}}" => ExportModel::Basic,
        (false, ["Front", "Back"], 2) if prompt(0) == "{{Front}}" && prompt(1) == "{{Back}}" => {
            ExportModel::Reversed
        }
        (true, ["Text", "Back Extra"], 1) if prompt(0) == "{{cloze:Text}}" => ExportModel::Cloze,
        (true, ["Occlusion", "Image", "Header", "Back Extra", "Comments"], 1)
            if prompt(0).contains("{{cloze:Occlusion}}")
                && prompt(0).contains("anki.imageOcclusion") =>
        {
            ExportModel::Occlusion
        }
        _ => return None,
    };
    let fields = model
        .field_ids
        .iter()
        .map(|id| id.map(|id| id.to_string()))
        .collect();
    let templates = (0..model.templates.len() as i64)
        .map(|ord| {
            model
                .templates
                .get(&ord)
                .and_then(|(_, _, id)| id.map(|id| id.to_string()))
        })
        .collect();
    let identity = AnkiModelIdentity {
        id,
        kind,
        fields,
        templates,
    };
    identity.valid().then_some(identity)
}

/// An Image Occlusion Enhanced note's id is `<set>-<mode>-<number>`; every
/// note of one set masks one image.
fn enhanced_set(id: &str) -> &str {
    let mut parts = id.rsplitn(3, '-');
    match (parts.next(), parts.next(), parts.next()) {
        (Some(_), Some(_), Some(set)) => set,
        _ => id,
    }
}

/// A media reference as the media list names it.
fn media_name(archive: &AnkiArchive, reference: &str) -> String {
    let decoded = decode_entities(reference);
    if archive.has_media(&decoded) {
        return decoded;
    }
    let percent = percent_decode(&decoded);
    if archive.has_media(&percent) {
        percent
    } else {
        decoded
    }
}

struct EnhancedSet {
    item: usize,
    svg: Option<String>,
    wanted: Vec<String>,
    extras: HashSet<String>,
}

pub fn read(path: &Path, archive: &AnkiArchive) -> CommandResult<AnkiPackage> {
    let conn =
        Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db_err)?;
    // Anki's newer collections index names with its own case-insensitive
    // collation; without it SQLite cannot plan any query on those tables.
    conn.create_collation("unicase", |a, b| a.to_lowercase().cmp(&b.to_lowercase()))
        .map_err(db_err)?;
    let (deck_rows, notetypes) = if table_exists(&conn, "notetypes")? {
        latest_meta(&conn)?
    } else {
        legacy_meta(&conn)?
    };
    let (raw_cards, mut reviews, created, omitted_reviews) = schedule::read(&conn)?;
    let mut cards: HashMap<i64, Vec<AnkiCard>> = HashMap::new();
    let mut card_counts: HashMap<i64, usize> = HashMap::new();
    for raw in raw_cards {
        let (nid, did) = (raw.nid, raw.did);
        *card_counts.entry(did).or_default() += 1;
        cards
            .entry(nid)
            .or_default()
            .push(raw.into_card(created, &mut reviews));
    }

    let mut warnings = Vec::new();
    let mut unsupported: HashMap<String, usize> = HashMap::new();
    let mut items: Vec<AnkiItem> = Vec::new();
    let mut sets: HashMap<(i64, String, String), EnhancedSet> = HashMap::new();
    let notes = conn
        .prepare("select id, mid, flds, guid, tags from notes order by id")
        .map_err(db_err)?
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })
        .map_err(db_err)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_err)?;
    if let [(_, _, flds, _, _)] = notes.as_slice() {
        let notice = flds.to_lowercase();
        if notice.contains("please update") && notice.contains("anki") && notice.contains("import")
        {
            return Err("This package contains only Anki's update message. Open the original collection in a current version of Anki and export it again as an Anki Collection Package (.colpkg).".into());
        }
    }
    for (note_id, mid, flds, guid, tags) in notes {
        let (Some(notetype), Some(mut note_cards)) = (notetypes.get(&mid), cards.remove(&note_id))
        else {
            continue;
        };
        let deck_id = note_cards[0].deck_id;
        let tags: Vec<_> = tags.split_whitespace().map(str::to_owned).collect();
        let original_model = exportable_model(mid, notetype);
        for card in &mut note_cards {
            card.original_model.clone_from(&original_model);
            card.guid.clone_from(&guid);
            card.tags.clone_from(&tags);
        }
        let fields: Vec<&str> = flds.split('\x1f').collect();
        let field = |name: &str| {
            field_index(notetype, name)
                .and_then(|i| fields.get(i).copied())
                .unwrap_or("")
        };
        let nth = |i: usize| fields.get(i).copied().unwrap_or("").to_owned();
        let extra_fields = |exclude: &[usize]| -> String {
            fields
                .iter()
                .enumerate()
                .filter(|(index, value)| !exclude.contains(index) && !value.trim().is_empty())
                .map(|(index, value)| {
                    let name = notetype
                        .fields
                        .get(index)
                        .map_or_else(|| format!("Field {}", index + 1), |name| html_escape(name));
                    format!("<div><strong>{name}:</strong> {value}</div>")
                })
                .collect()
        };
        let item = |content| AnkiItem {
            note_id,
            deck_id,
            notetype: notetype.name.clone(),
            cards: note_cards.clone(),
            content,
        };

        if notetype.cloze
            && ((field_index(notetype, "Occlusion").is_some()
                && field_index(notetype, "Image").is_some())
                || (notetype.fields.len() == 5 && nth(0).contains("::image-occlusion:")))
        {
            let indices = [
                ("Occlusion", 0),
                ("Image", 1),
                ("Header", 2),
                ("Back Extra", 3),
            ]
            .map(|(name, fallback)| field_index(notetype, name).unwrap_or(fallback));
            let [occlusion, picture, header, extra] = indices;
            let occlusion_field = nth(occlusion);
            let image_field = nth(picture);
            if occlusion::has_rotation(&occlusion_field) {
                warnings.push("Rotated Anki occlusions were imported without rotation.".into());
            }
            let masks = occlusion::builtin_masks(&occlusion_field);
            let image = first_image(&image_field).map(|src| media_name(archive, &src));
            let mut built = item(AnkiContent::Unsupported {
                notetype: notetype.name.clone(),
            });
            // Card N asks the shapes numbered N together; the first owns it.
            for card in &mut built.cards {
                let prefix = format!("c{}-", card.ord + 1);
                card.mask = masks
                    .iter()
                    .find(|mask| mask.id.starts_with(&prefix))
                    .map(|mask| mask.id.clone());
            }
            built.cards.retain(|card| card.mask.is_some());
            built.content = match image {
                Some(image) if !masks.is_empty() => AnkiContent::Occlusion {
                    image,
                    masks,
                    labels: occlusion::builtin_labels(&occlusion_field),
                    header: nth(header),
                    extra: format!("{}{}", nth(extra), extra_fields(&indices)),
                },
                _ => {
                    *unsupported.entry(notetype.name.clone()).or_default() += 1;
                    AnkiContent::Unsupported {
                        notetype: notetype.name.clone(),
                    }
                }
            };
            items.push(built);
        } else if field_index(notetype, "Original Mask").is_some()
            && field_index(notetype, "Question Mask").is_some()
        {
            let id = field("ID (hidden)").to_owned();
            let image = first_image(field("Image")).map(|src| media_name(archive, &src));
            let key = (
                deck_id,
                enhanced_set(&id).to_owned(),
                image.clone().unwrap_or_default(),
            );
            let exclude: Vec<_> = [
                "ID (hidden)",
                "Header",
                "Image",
                "Question Mask",
                "Answer Mask",
                "Original Mask",
                "Remarks",
            ]
            .into_iter()
            .filter_map(|name| field_index(notetype, name))
            .collect();
            let extra = format!("{}{}", field("Remarks"), extra_fields(&exclude));
            // Each note of an Enhanced set is one mask's card.
            let masked = |mut card: AnkiCard, id: &str| {
                card.mask = Some(id.to_owned());
                card
            };
            if let Some(set) = sets.get_mut(&key) {
                let card = masked(note_cards[0].clone(), &id);
                let item = &mut items[set.item];
                item.cards.push(card);
                if let AnkiContent::Occlusion {
                    header,
                    extra: stored,
                    ..
                } = &mut item.content
                {
                    let note_header = field("Header");
                    if !note_header.is_empty()
                        && note_header != header
                        && set.extras.insert(note_header.to_owned())
                    {
                        stored.push_str(&format!("<div>{note_header}</div>"));
                    }
                    if !extra.is_empty() && set.extras.insert(extra.clone()) {
                        stored.push_str(&format!("<div>{extra}</div>"));
                    }
                }
                set.wanted.push(id);
                continue;
            }
            sets.insert(
                key,
                EnhancedSet {
                    item: items.len(),
                    svg: first_image(field("Original Mask")).map(|src| media_name(archive, &src)),
                    wanted: vec![id.clone()],
                    extras: HashSet::from([extra.clone()]),
                },
            );
            let mut first = item(match image {
                Some(image) => AnkiContent::Occlusion {
                    image,
                    masks: Vec::new(),
                    labels: Vec::new(),
                    header: field("Header").to_owned(),
                    extra,
                },
                None => AnkiContent::Unsupported {
                    notetype: notetype.name.clone(),
                },
            });
            first.cards = vec![masked(note_cards[0].clone(), &id)];
            items.push(first);
        } else if notetype.cloze {
            items.push(item(AnkiContent::Cloze {
                text: nth(0),
                extra: format!("{}{}", nth(1), extra_fields(&[0, 1])),
            }));
        } else if notetype.fields.len() >= 2 {
            // Explicit direction names survive template ordering and custom
            // field filters. For stock templates, inspect the question face.
            let direction = |ord: i64| {
                notetype
                    .templates
                    .get(&ord)
                    .map_or(ord == 1, |(name, question, _)| {
                        let name = name.to_lowercase();
                        if name.contains("reverse") || name.contains("backward") {
                            return true;
                        }
                        if name.contains("forward") {
                            return false;
                        }
                        let front = format!("{{{{{}}}}}", notetype.fields[0]);
                        let back = format!("{{{{{}}}}}", notetype.fields[1]);
                        match (question.find(&front), question.find(&back)) {
                            (None, Some(_)) => true,
                            (Some(a), Some(b)) => b < a,
                            (Some(_), None) => false,
                            _ => ord == 1 && notetype.templates.len() == 2 && question.is_empty(),
                        }
                    })
            };
            let mut built = item(AnkiContent::Basic {
                front: nth(0),
                back: nth(1),
                extra: extra_fields(&[0, 1]),
                reversed: note_cards.iter().any(|card| direction(card.ord)),
                type_in: notetype
                    .templates
                    .values()
                    .any(|(_, question, _)| question.contains("{{type:")),
            });
            for card in &mut built.cards {
                card.ord = i64::from(direction(card.ord));
            }
            items.push(built);
        } else {
            *unsupported.entry(notetype.name.clone()).or_default() += 1;
            items.push(item(AnkiContent::Unsupported {
                notetype: notetype.name.clone(),
            }));
        }
    }

    for set in sets.into_values() {
        let mut labels = Vec::new();
        let masks = set
            .svg
            .and_then(|name| archive.read_media(&name).ok())
            .map(|svg| {
                let svg = String::from_utf8_lossy(&svg);
                labels = occlusion::enhanced_labels(&svg);
                occlusion::enhanced_masks(&svg, &set.wanted)
            })
            .unwrap_or_default();
        let item = &mut items[set.item];
        if masks.is_empty() {
            *unsupported.entry(item.notetype.clone()).or_default() += 1;
            item.content = AnkiContent::Unsupported {
                notetype: item.notetype.clone(),
            };
        } else if let AnkiContent::Occlusion {
            masks: slot,
            labels: label_slot,
            ..
        } = &mut item.content
        {
            // A mask without a note has no card, and so no schedule.
            item.cards.retain(|card| {
                masks
                    .iter()
                    .any(|mask| Some(&mask.id) == card.mask.as_ref())
            });
            *slot = masks;
            *label_slot = labels;
        }
    }
    items.retain(|item| !matches!(item.content, AnkiContent::Occlusion { ref masks, .. } if masks.is_empty()));
    items.sort_by_key(|item| item.note_id);
    let mut unsupported: Vec<_> = unsupported.into_iter().collect();
    unsupported.sort();
    for (name, count) in unsupported {
        warnings.push(format!(
            "{count} {} of type {name} can't be imported.",
            if count == 1 { "note" } else { "notes" }
        ));
    }

    let mut decks = deck_rows;
    for deck in &mut decks {
        deck.card_count = card_counts.get(&deck.id).copied().unwrap_or(0);
    }
    decks.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(AnkiPackage {
        decks,
        items,
        media: Vec::new(),
        warnings,
        omitted_reviews: omitted_reviews + reviews.values().map(Vec::len).sum::<usize>(),
    })
}
