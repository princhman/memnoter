use crate::{db_err, CommandResult, Db};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FileFolderItem {
    Folder {
        id: String,
        name: String,
        parent_id: Option<String>,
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
