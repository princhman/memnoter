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
        folder_id: Option<String>,
    },
    Document {
        id: String,
        folder_id: Option<String>,
    },
    DeletedFolder {
        id: String,
        folder_id: Option<String>,
    },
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

pub(crate) fn resolve_layout(entries: Vec<Entry>) -> (Layout, Vec<Entry>) {
    let mut folders = BTreeMap::new();
    let mut folder_locations = BTreeMap::new();
    let mut documents = BTreeMap::new();
    let mut deleted = BTreeMap::new();
    for entry in entries {
        match entry {
            Entry::Folder { id, name } => {
                folders.insert(id, name);
            }
            Entry::FolderLocation { id, folder_id } => {
                folder_locations.insert(id, folder_id);
            }
            Entry::Document {
                id,
                folder_id: Some(folder_id),
            } => {
                documents.insert(id, folder_id);
            }
            Entry::DeletedFolder { id, folder_id } => {
                deleted.insert(id, folder_id);
            }
            Entry::Document { .. } => {}
        }
    }
    folders.retain(|id, _| !deleted.contains_key(id));

    // Keep children of a deleted folder under its last parent, even if a
    // concurrent move into that folder arrives after the deletion.
    let resolve = |mut parent: Option<String>| {
        let mut visited = HashSet::new();
        while let Some(id) = parent {
            if folders.contains_key(&id) {
                return Some(id);
            }
            if !visited.insert(id.clone()) {
                break;
            }
            parent = deleted.get(&id).cloned().flatten();
        }
        None
    };
    let mut parents: BTreeMap<_, _> = folders
        .keys()
        .map(|id| (id.clone(), resolve(folder_locations.remove(id).flatten())))
        .collect();
    let mut detached = Vec::new();
    let mut checked = HashSet::new();
    for id in parents.keys() {
        let mut path: Vec<&String> = Vec::new();
        let mut next = Some(id);
        while let Some(ancestor) = next {
            if !checked.insert(ancestor) {
                // Keep every edge except the one from the greatest id in the cycle.
                if let Some(id) = path.iter().skip_while(|&member| *member != ancestor).max() {
                    detached.push((*id).clone());
                }
                break;
            }
            path.push(ancestor);
            next = parents[ancestor].as_ref();
        }
    }
    let repairs = detached
        .into_iter()
        .map(|id| {
            parents.insert(id.clone(), None);
            Entry::FolderLocation {
                id,
                folder_id: None,
            }
        })
        .collect();
    let locations = documents
        .into_iter()
        .filter_map(|(id, parent)| resolve(Some(parent)).map(|parent| (id, parent)))
        .collect();
    let folders = folders
        .into_iter()
        .map(|(id, name)| Folder {
            folder_id: parents.remove(&id).flatten(),
            id,
            name,
        })
        .collect();
    (Layout { folders, locations }, repairs)
}

pub(crate) fn list(db: &Db) -> CommandResult<Layout> {
    let conn = db.lock()?;
    Ok(resolve_layout(read(&conn)?).0)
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
    let (current, _) = resolve_layout(entries);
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
                    folder_id,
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
        Edit::Delete { id } => Entry::DeletedFolder {
            folder_id: folder(&id)?.folder_id.clone(),
            id,
        },
        Edit::MoveFolder { id, folder_id } => {
            folder(&id)?;
            validate_parent(&id, folder_id.as_deref())?;
            Entry::FolderLocation { id, folder_id }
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
