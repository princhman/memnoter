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
    use FileFolderItem::{Folder, Placement};

    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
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
    match (&previous, &item) {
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
    store(&tx, &item)?;
    crate::sync::record_file_folder_item(&tx, &item)?;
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
