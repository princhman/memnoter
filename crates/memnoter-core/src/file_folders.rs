use crate::{db_err, documents, sync, CommandResult, Db};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::Path,
};

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FileFolderItem {
    Folder {
        id: String,
        name: String,
        parent_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        module_id: Option<String>,
        sort_order: i64,
        deleted: bool,
    },
    Placement {
        id: String,
        folder_id: Option<String>,
        sort_order: i64,
    },
}

impl FileFolderItem {
    pub(crate) fn id(&self) -> &str {
        match self {
            Self::Folder { id, .. } | Self::Placement { id, .. } => id,
        }
    }

    fn parent(&self) -> Option<&str> {
        match self {
            Self::Folder { parent_id, .. } => parent_id.as_deref(),
            Self::Placement { folder_id, .. } => folder_id.as_deref(),
        }
    }
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute(
        "create table if not exists file_folder_items (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
        [],
    )
    .map(|_| ())
    .map_err(db_err)
}

pub(crate) fn read(conn: &Connection) -> CommandResult<Vec<FileFolderItem>> {
    let mut stmt = conn
        .prepare("select data from file_folder_items order by id")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_err)?;
    rows.map(|row| serde_json::from_str(&row.map_err(db_err)?).map_err(db_err))
        .collect()
}

pub(crate) fn store(conn: &Connection, item: &FileFolderItem) -> CommandResult<bool> {
    conn.execute(
        "insert into file_folder_items(id, data) values (?1, ?2) on conflict(id) do update set data = excluded.data where data != excluded.data",
        rusqlite::params![item.id(), serde_json::to_string(item).map_err(db_err)?],
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

pub fn file_folder_items(db: &Db) -> CommandResult<Vec<FileFolderItem>> {
    read(&*db.lock()?)
}

pub fn save_file_folder_item(db: &Db, item: FileFolderItem) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    save_item(&tx, &item)?;
    tx.commit().map_err(db_err)
}

pub(crate) fn save_item(
    tx: &rusqlite::Transaction<'_>,
    item: &FileFolderItem,
) -> CommandResult<()> {
    use FileFolderItem::{Folder, Placement};

    let read_item = |id: &str| -> CommandResult<Option<FileFolderItem>> {
        let row: Option<String> = tx
            .query_row(
                "select data from file_folder_items where id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?;
        row.map(|json| serde_json::from_str(&json).map_err(db_err))
            .transpose()
    };
    if item.id().is_empty() || matches!(&item, Folder { name, .. } if name.trim().is_empty()) {
        return Err("File folder item must have an id and a nonempty folder name".into());
    }
    let previous = read_item(item.id())?;
    match (&previous, item) {
        (Some(Folder { deleted: true, .. }), Folder { deleted: false, .. })
        | (Some(Folder { .. }), Placement { .. })
        | (Some(Placement { .. }), Folder { .. }) => {
            return Err("File folder item kind and deletion are permanent".into());
        }
        _ => {}
    }
    if let Some(parent) = item
        .parent()
        .filter(|parent| previous.as_ref().and_then(FileFolderItem::parent) != Some(*parent))
    {
        if parent == item.id() || !matches!(read_item(parent)?, Some(Folder { deleted: false, .. }))
        {
            return Err("Invalid destination folder".into());
        }
    }
    store(tx, item)?;
    crate::sync::record_file_folder_item(tx, item)
}

/// Puts a new document in the folder at `path` ("Lectures/Week 1") among its
/// module's files, creating what is missing. One already placed stays put.
pub fn file_in_folder(db: &Db, document_id: &str, path: &str) -> CommandResult<()> {
    use FileFolderItem::{Folder, Placement};
    let mut conn = db.lock()?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let items = read(&tx)?;
    if items
        .iter()
        .any(|item| matches!(item, Placement { id, .. } if id == document_id))
    {
        return Ok(());
    }
    let owner: Option<String> = tx
        .query_row(
            "select module_id from documents where id=?1",
            [document_id],
            |row| row.get(0),
        )
        .map_err(db_err)?;
    let mut parent: Option<String> = None;
    for wanted in path.split('/').map(str::trim).filter(|name| !name.is_empty()) {
        let existing = items.iter().find_map(|item| match item {
            Folder {
                id,
                name,
                parent_id,
                module_id,
                deleted: false,
                ..
            } if *parent_id == parent
                && *module_id == owner
                && name.trim().to_lowercase() == wanted.to_lowercase() =>
            {
                Some(id.clone())
            }
            _ => None,
        });
        let id = match existing {
            Some(id) => id,
            None => {
                let id = uuid::Uuid::new_v4().to_string();
                save_item(
                    &tx,
                    &Folder {
                        id: id.clone(),
                        name: wanted.to_owned(),
                        parent_id: parent.take(),
                        module_id: owner.clone(),
                        sort_order: 0,
                        deleted: false,
                    },
                )?;
                id
            }
        };
        parent = Some(id);
    }
    if parent.is_some() {
        save_item(
            &tx,
            &Placement {
                id: document_id.to_owned(),
                folder_id: parent,
                sort_order: 0,
            },
        )?;
    }
    tx.commit().map_err(db_err)
}

#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderContents {
    document_ids: BTreeSet<String>,
    subfolder_ids: BTreeSet<String>,
}

fn file_folder_contents(
    conn: &Connection,
    items: &[FileFolderItem],
    folder_id: &str,
) -> CommandResult<FolderContents> {
    use FileFolderItem::{Folder, Placement};
    let folders: HashMap<_, _> = items
        .iter()
        .filter(|item| matches!(item, Folder { .. }))
        .map(|item| (item.id(), item))
        .collect();
    if !matches!(folders.get(folder_id), Some(Folder { deleted: false, .. })) {
        return Err("This folder no longer exists".into());
    }

    // Match fileFolderLayout: cut the lowest-ID link in an ancestor cycle.
    let mut path: Vec<&str> = Vec::new();
    let mut visited = HashMap::new();
    let mut ancestor = Some(folder_id);
    let cut = loop {
        let Some(id) = ancestor else { break None };
        if let Some(start) = visited.insert(id, path.len()) {
            break path[start..]
                .iter()
                .copied()
                .min_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        }
        path.push(id);
        ancestor = folders.get(id).and_then(|folder| folder.parent());
    };

    let mut children = HashMap::<_, Vec<_>>::new();
    for (&id, folder) in &folders {
        if let Some(parent) = folder.parent().filter(|_| Some(id) != cut) {
            children.entry(parent).or_default().push(id);
        }
    }
    let mut subtree = HashSet::new();
    let mut pending = vec![folder_id];
    while let Some(id) = pending.pop() {
        subtree.insert(id);
        // Deleted folders are transparent: their surviving children and PDFs
        // still belong to the nearest live ancestor.
        pending.extend(children.get(id).into_iter().flatten().copied());
    }
    let subfolder_ids = subtree
        .iter()
        .filter(|&&id| id != folder_id && matches!(folders[id], Folder { deleted: false, .. }))
        .map(|&id| id.to_owned())
        .collect();
    let document_ids: HashSet<_> = documents::document_ids(conn)?.into_iter().collect();
    let document_ids = items
        .iter()
        .filter_map(|item| match item {
            Placement {
                id,
                folder_id: Some(parent),
                ..
            } if subtree.contains(parent.as_str()) && document_ids.contains(id) => Some(id.clone()),
            _ => None,
        })
        .collect();
    Ok(FolderContents {
        document_ids,
        subfolder_ids,
    })
}

/// Returns updated membership if the confirmation is stale, or None after deletion.
pub fn delete_file_folder_contents(
    data_dir: &Path,
    db: &Db,
    folder_id: String,
    expected: FolderContents,
) -> CommandResult<Option<FolderContents>> {
    let mut conn = db.lock()?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let items = read(&tx)?;
    let current = file_folder_contents(&tx, &items, &folder_id)?;
    if current != expected {
        return Ok(Some(current));
    }

    let mut paths = Vec::new();
    let mut errors = Vec::new();
    for id in &current.document_ids {
        match documents::validate_deletion(data_dir, &tx, id) {
            Ok(path) => paths.push(path),
            Err(error) => errors.push(error),
        }
    }
    if !errors.is_empty() {
        return Err(errors.join("\n"));
    }

    for id in &current.document_ids {
        documents::queue_deletion(&tx, id)?;
        documents::remove_rows(&tx, id)?;
    }
    if !current.document_ids.is_empty() {
        documents::remember_arrivals(&tx)?;
    }
    for mut item in items {
        let FileFolderItem::Folder { id, deleted, .. } = &mut item else {
            continue;
        };
        if *id == folder_id || current.subfolder_ids.contains(id) {
            *deleted = true;
            store(&tx, &item)?;
            sync::record_file_folder_item(&tx, &item)?;
        }
    }
    tx.commit().map_err(db_err)?;

    // Startup orphan cleanup can retry a failed unlink. The deletion has committed.
    for path in paths {
        if let Err(error) = documents::remove_bytes(&path) {
            eprintln!("Unable to remove deleted PDF {}: {error}", path.display());
        }
    }
    Ok(None)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderPlacementTarget {
    pub module_id: Option<String>,
    pub parent_id: Option<String>,
    pub anchor: Option<String>,
    #[serde(default)]
    pub after: bool,
}

pub fn place_folder(db: &Db, id: String, target: FolderPlacementTarget) -> CommandResult<()> {
    use FileFolderItem::Folder;
    let mut conn = db.lock()?;
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_err)?;
    let items = read(&tx)?;
    let contents = file_folder_contents(&tx, &items, &id)?;

    let outbox_tail = sync::vault_outbox_tail(&tx)?;
    if let Some(owner) = &target.module_id {
        let exists: bool = tx
            .query_row(
                "select exists(select 1 from modules where id=?1)",
                [owner],
                |row| row.get(0),
            )
            .map_err(db_err)?;
        if !exists {
            return Err("Destination module no longer exists".into());
        }
    }
    if let Some(parent_id) = &target.parent_id {
        if parent_id == &id || contents.subfolder_ids.contains(parent_id) {
            return Err("Cannot move a folder into itself".into());
        }
        let parent_live = items
            .iter()
            .any(|item| matches!(item, Folder { id: key, deleted: false, .. } if key == parent_id));
        if !parent_live {
            return Err("Destination folder no longer exists".into());
        }
    }

    let mut docs_to_reown = Vec::new();
    for doc_id in &contents.document_ids {
        let current_owner: Option<String> = tx
            .query_row(
                "select module_id from documents where id=?1",
                [doc_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(db_err)?
            .flatten();
        if current_owner != target.module_id {
            docs_to_reown.push(doc_id.as_str());
        }
    }
    if !docs_to_reown.is_empty() {
        if !documents::ownership_moves_enabled(db, &tx)? {
            return Err(
                "Moving folders with PDFs between modules is unavailable for this vault".into(),
            );
        }
        for doc_id in docs_to_reown {
            documents::set_owner(&tx, doc_id, target.module_id.as_deref())?;
            sync::record_document_move(&tx, doc_id, target.module_id.as_deref())?;
        }
    }

    let mut updated_folders: HashMap<String, FileFolderItem> = HashMap::new();
    for item in &items {
        let Folder {
            id: key,
            name,
            parent_id,
            module_id,
            sort_order,
            deleted: false,
        } = item
        else {
            continue;
        };
        if key == &id {
            let parent_changed = *parent_id != target.parent_id;
            let owner_changed = *module_id != target.module_id;
            if parent_changed || owner_changed || target.anchor.is_some() {
                updated_folders.insert(
                    key.clone(),
                    Folder {
                        id: key.clone(),
                        name: name.clone(),
                        parent_id: target.parent_id.clone(),
                        module_id: target.module_id.clone(),
                        sort_order: if parent_changed { 0 } else { *sort_order },
                        deleted: false,
                    },
                );
            }
        } else if contents.subfolder_ids.contains(key) && *module_id != target.module_id {
            updated_folders.insert(
                key.clone(),
                Folder {
                    id: key.clone(),
                    name: name.clone(),
                    parent_id: parent_id.clone(),
                    module_id: target.module_id.clone(),
                    sort_order: *sort_order,
                    deleted: false,
                },
            );
        }
    }

    if let Some(anchor_id) = target.anchor.as_deref().filter(|a| *a != id) {
        let mut siblings: Vec<(String, String, i64)> = items
            .iter()
            .filter_map(|item| match item {
                Folder {
                    id: key,
                    name,
                    parent_id,
                    sort_order,
                    deleted: false,
                    ..
                } if key != &id && *parent_id == target.parent_id => {
                    Some((key.clone(), name.clone(), *sort_order))
                }
                _ => None,
            })
            .collect();
        siblings.sort_by(|a, b| {
            (a.2 == 0)
                .cmp(&(b.2 == 0))
                .then(a.2.cmp(&b.2))
                .then(a.1.cmp(&b.1))
                .then(a.0.cmp(&b.0))
        });
        if let Some(pos) = siblings.iter().position(|(key, _, _)| key == anchor_id) {
            let insert_at = pos + usize::from(target.after);
            siblings.insert(insert_at, (id.clone(), String::new(), 0));
            for (index, (key, _, old_order)) in siblings.into_iter().enumerate() {
                let new_order = (index + 1) as i64;
                if let Some(Folder { sort_order, .. }) = updated_folders.get_mut(&key) {
                    *sort_order = new_order;
                } else if old_order != new_order {
                    if let Some(Folder {
                        id: fid,
                        name,
                        parent_id,
                        module_id,
                        deleted,
                        ..
                    }) = items.iter().find(|item| item.id() == key)
                    {
                        updated_folders.insert(
                            fid.clone(),
                            Folder {
                                id: fid.clone(),
                                name: name.clone(),
                                parent_id: parent_id.clone(),
                                module_id: module_id.clone(),
                                sort_order: new_order,
                                deleted: *deleted,
                            },
                        );
                    }
                }
            }
        }
    }

    for item in updated_folders.values() {
        save_item(&tx, item)?;
    }
    sync::join_vault_outbox(&tx, outbox_tail)?;
    tx.commit().map_err(db_err)
}
