//! PDF organization belongs to the vault, independently of module ownership.
use crate::{db_err, CommandResult, Db};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Entry {
    Folder {
        id: String,
        name: String,
    },
    FolderLocation {
        id: String,
        #[serde(flatten)]
        location: FolderLocation,
    },
    Document {
        id: String,
        folder_id: Option<String>,
    },
    DeletedFolder {
        id: String,
        #[serde(flatten)]
        location: FolderLocation,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderLocation {
    folder_id: Option<String>,
    #[serde(default)]
    clock: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    keep_detached: Option<DetachedEdge>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DetachedEdge {
    id: String,
    folder_id: Option<String>,
    clock: u64,
}

impl Entry {
    pub(crate) fn key(&self) -> String {
        let (kind, id) = match self {
            Self::Folder { id, .. } => ("folder", id),
            Self::FolderLocation { id, .. } => ("location", id),
            Self::Document { id, .. } => ("document", id),
            Self::DeletedFolder { id, .. } => ("deleted", id),
        };
        format!("{kind}:{id}")
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Folder {
    id: String,
    name: String,
    folder_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Layout {
    folders: Vec<Folder>,
    locations: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Edit {
    Create {
        id: String,
        name: String,
        folder_id: Option<String>,
    },
    Rename {
        id: String,
        name: String,
    },
    Delete {
        id: String,
    },
    MoveFolder {
        id: String,
        folder_id: Option<String>,
    },
    MoveDocument {
        id: String,
        folder_id: Option<String>,
    },
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute_batch(
        "create table if not exists file_folder_items (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
    )
    .map_err(db_err)
}

pub(crate) fn read(conn: &Connection) -> CommandResult<Vec<Entry>> {
    let mut stmt = conn
        .prepare("select data from file_folder_items")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_err)?;
    rows.map(|row| serde_json::from_str(&row.map_err(db_err)?).map_err(db_err))
        .collect()
}

pub(crate) fn store(conn: &Connection, entry: &Entry) -> CommandResult<bool> {
    conn.execute(
        "insert into file_folder_items(id, data) values (?1, ?2)
         on conflict(id) do update set data = excluded.data where data != excluded.data",
        params![entry.key(), serde_json::to_string(entry).map_err(db_err)?],
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

struct DetachedCycle {
    parent: String,
    members: Vec<String>,
}

fn resolve_layout(entries: &[Entry]) -> (Layout, BTreeMap<String, DetachedCycle>) {
    let mut folders = BTreeMap::new();
    let mut folder_locations = BTreeMap::new();
    let mut documents = BTreeMap::new();
    let mut deleted = BTreeMap::new();
    for entry in entries {
        match entry {
            Entry::Folder { id, name } => {
                folders.insert(id.clone(), name.clone());
            }
            Entry::FolderLocation { id, location } => {
                folder_locations.insert(id.as_str(), location);
            }
            Entry::Document {
                id,
                folder_id: Some(folder_id),
            } => {
                documents.insert(id.clone(), folder_id.clone());
            }
            Entry::DeletedFolder { id, location } => {
                deleted.insert(id.as_str(), location);
            }
            Entry::Document { .. } => {}
        }
    }
    folders.retain(|id, _| !deleted.contains_key(id.as_str()));

    // Keep children of a deleted folder under its last parent, even if a
    // concurrent move into that folder arrives after the deletion.
    let resolve = |mut parent: Option<String>| {
        let mut visited = HashSet::new();
        let mut observations = Vec::new();
        while let Some(id) = parent {
            if folders.contains_key(&id) {
                return (Some(id), observations);
            }
            if !visited.insert(id.clone()) {
                break;
            }
            let Some((&source, &redirect)) = deleted.get_key_value(id.as_str()) else {
                break;
            };
            if let Some(edge) = &redirect.keep_detached {
                observations.push((redirect.clock, source, edge));
            }
            parent = redirect.folder_id.clone();
        }
        (None, observations)
    };
    let mut parents = BTreeMap::new();
    let mut observations = BTreeMap::new();
    for id in folders.keys() {
        let (parent, mut edges) = resolve(
            folder_locations
                .get(id.as_str())
                .and_then(|location| location.folder_id.clone()),
        );
        if let Some((&source, &location)) = folder_locations.get_key_value(id.as_str()) {
            if let Some(edge) = &location.keep_detached {
                edges.push((location.clock, source, edge));
            }
        }
        observations.insert(id.clone(), edges);
        parents.insert(id.clone(), parent);
    }
    let mut detached = Vec::new();
    let mut checked = HashSet::new();
    for id in parents.keys() {
        let mut path: Vec<&String> = Vec::new();
        let mut next = Some(id);
        while let Some(ancestor) = next {
            if !checked.insert(ancestor) {
                if let Some(start) = path.iter().position(|&id| id == ancestor) {
                    let cycle = &path[start..];
                    let members: HashSet<_> = cycle.iter().map(|id| id.as_str()).collect();
                    let oldest = cycle.iter().copied().min_by_key(|id| {
                        (folder_locations[id.as_str()].clock, std::cmp::Reverse(*id))
                    });

                    // Prefer the newest observation of a still-current detached edge.
                    // This preserves the effective branch when a move keeps it in a cycle.
                    let observed = cycle
                        .iter()
                        .flat_map(|id| &observations[id.as_str()])
                        .filter_map(|&(clock, source, edge)| {
                            if edge.id == source || !members.contains(edge.id.as_str()) {
                                return None;
                            }
                            let target = folder_locations[edge.id.as_str()];
                            (target.clock == edge.clock && target.folder_id == edge.folder_id)
                                .then_some((clock, source, &edge.id))
                        })
                        .max();
                    if let Some(id) = observed.map(|(_, _, target)| target).or(oldest) {
                        detached.push((id.clone(), cycle.iter().map(|id| (*id).clone()).collect()));
                    }
                }
                break;
            }
            path.push(ancestor);
            next = parents[ancestor].as_ref();
        }
    }
    let detached = detached
        .into_iter()
        .filter_map(|(id, members)| {
            let parent = parents.get_mut(&id)?.take()?;
            Some((id, DetachedCycle { parent, members }))
        })
        .collect();
    let locations = documents
        .into_iter()
        .filter_map(|(id, parent)| resolve(Some(parent)).0.map(|parent| (id, parent)))
        .collect();
    let folders = folders
        .into_iter()
        .map(|(id, name)| Folder {
            folder_id: parents.remove(&id).flatten(),
            id,
            name,
        })
        .collect();
    (Layout { folders, locations }, detached)
}

pub(crate) fn list(db: &Db) -> CommandResult<Layout> {
    let conn = db.lock()?;
    Ok(resolve_layout(&read(&conn)?).0)
}

pub(crate) fn edit(db: &Db, edit: Edit) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let entries = read(&tx)?;
    if let Edit::Create { id, .. } = &edit {
        if id.is_empty()
            || entries
                .iter()
                .any(|entry| matches!(entry, Entry::Folder { id: existing, .. } if existing == id))
        {
            return Err("Folder id already exists or is empty".into());
        }
    }
    let (current, detached) = resolve_layout(&entries);
    let locations: BTreeMap<_, _> = entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::FolderLocation { id, location } => Some((id.as_str(), location)),
            _ => None,
        })
        .collect();
    let next_clock = || {
        entries
            .iter()
            .filter_map(|entry| match entry {
                Entry::FolderLocation { location, .. } | Entry::DeletedFolder { location, .. } => {
                    Some(location.clock)
                }
                _ => None,
            })
            .max()
            .unwrap_or(0)
            .saturating_add(1)
    };
    let folder = |id: &str| {
        current
            .folders
            .iter()
            .find(|folder| folder.id == id)
            .ok_or_else(|| String::from("Folder no longer exists"))
    };
    let validate_parent = |id: &str, folder_id: Option<&str>| -> CommandResult<()> {
        let mut parent = folder_id;
        while let Some(ancestor) = parent {
            if ancestor == id {
                return Err("A folder cannot be moved inside itself".into());
            }
            parent = folder(ancestor)?.folder_id.as_deref();
        }
        Ok(())
    };
    let name = |value: String| {
        let trimmed = value.trim();
        if trimmed.is_empty() {
            Err(String::from("Enter a folder name"))
        } else {
            Ok(trimmed.to_owned())
        }
    };
    let mut changed = Vec::new();
    let entry = match edit {
        Edit::Create {
            id,
            name: value,
            folder_id,
        } => {
            validate_parent(&id, folder_id.as_deref())?;
            // Name and location sync independently so a rename can't undo a move.
            if folder_id.is_some() {
                let location = Entry::FolderLocation {
                    id: id.clone(),
                    location: FolderLocation {
                        folder_id,
                        clock: next_clock(),
                        keep_detached: None,
                    },
                };
                store(&tx, &location)?;
                changed.push(location);
            }
            Entry::Folder {
                id,
                name: name(value)?,
            }
        }
        Edit::Rename { id, name: value } => {
            folder(&id)?;
            Entry::Folder {
                id,
                name: name(value)?,
            }
        }
        Edit::Delete { id } => {
            let parent = folder(&id)?.folder_id.clone();
            // A redirect can close the same cycle after this folder disappears.
            // Carry its repair while the detached folder still has the observed move.
            let keep_detached = detached.iter().find_map(|(child, cycle)| {
                if child == &id || !cycle.members.contains(&id) {
                    return None;
                }
                let edge = locations[child.as_str()];
                Some(DetachedEdge {
                    id: child.clone(),
                    folder_id: edge.folder_id.clone(),
                    clock: edge.clock,
                })
            });
            Entry::DeletedFolder {
                id,
                location: FolderLocation {
                    folder_id: parent,
                    clock: next_clock(),
                    keep_detached,
                },
            }
        }
        Edit::MoveFolder { id, folder_id } => {
            folder(&id)?;
            validate_parent(&id, folder_id.as_deref())?;
            if locations
                .get(id.as_str())
                .is_some_and(|location| location.folder_id == folder_id)
            {
                return Ok(());
            }
            // Follow the effective path first. If crossing its detached edge
            // would lead back to this folder, keep that edge detached after the move.
            let mut next = folder_id.as_deref();
            let mut crossed = None;
            let mut keep_detached = None;
            while let Some(parent) = next {
                if parent == id {
                    keep_detached = crossed;
                    break;
                }
                if let Some(cycle) = detached.get(parent) {
                    if crossed.is_some() {
                        break;
                    }
                    let edge = locations[parent];
                    crossed = Some(DetachedEdge {
                        id: parent.to_owned(),
                        folder_id: edge.folder_id.clone(),
                        clock: edge.clock,
                    });
                    next = Some(&cycle.parent);
                } else {
                    next = folder(parent)?.folder_id.as_deref();
                }
            }
            Entry::FolderLocation {
                id,
                location: FolderLocation {
                    folder_id,
                    clock: next_clock(),
                    keep_detached,
                },
            }
        }
        Edit::MoveDocument { id, folder_id } => {
            if let Some(parent) = &folder_id {
                folder(parent)?;
            }
            let exists: bool = tx
                .query_row(
                    "select exists(select 1 from documents where id=?1)",
                    [&id],
                    |row| row.get(0),
                )
                .map_err(db_err)?;
            if !exists {
                return Err("Document no longer exists".into());
            }
            Entry::Document { id, folder_id }
        }
    };
    if store(&tx, &entry)? {
        changed.push(entry);
    }
    if !changed.is_empty() {
        crate::sync::record_file_folders(&tx, &changed)?;
    }
    tx.commit().map_err(db_err)
}
