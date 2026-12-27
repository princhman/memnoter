//! Sidebar metadata is independent of note content and shared host types.
use crate::{db_err, CommandResult, Db};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

// Leave room for legacy modules between existing placements and new appends.
// The value and its neighboring positions are exact JavaScript integers.
pub(crate) const UNPLACED_MODULE_ORDER: i64 = 1 << 40;
const UNPLACED_MODULES: &str = "select m.id from modules m
    left join sidebar_items s on s.id = m.id and json_extract(s.data, '$.name') is null
    where s.id is null and m.id != ?1";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SidebarItem {
    pub id: String,
    // A name identifies a folder; module names remain owned by modules.
    pub name: Option<String>,
    pub folder_id: Option<String>,
    pub sort_order: i64,
    pub collapsed: bool,
    pub deleted: bool,
}

pub(crate) fn read(conn: &Connection) -> CommandResult<Vec<SidebarItem>> {
    let mut stmt = conn
        .prepare("select data from sidebar_items order by id")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(db_err)?;
    rows.map(|row| serde_json::from_str(&row.map_err(db_err)?).map_err(db_err))
        .collect()
}

pub(crate) fn store(conn: &Connection, item: &SidebarItem) -> CommandResult<bool> {
    conn.execute(
        "insert into sidebar_items(id, data) values (?1, ?2) on conflict(id) do update set data = excluded.data where data != excluded.data",
        rusqlite::params![item.id, serde_json::to_string(item).map_err(db_err)?],
    ).map(|count| count > 0).map_err(db_err)
}

pub(crate) fn append_module(conn: &Connection, id: &str) -> CommandResult<Option<SidebarItem>> {
    let saved = read(conn)?;
    if saved.iter().any(|item| item.id == id) {
        return Ok(None);
    }
    let mut last = saved.iter().map(|item| item.sort_order).max().unwrap_or(-1);
    if last < UNPLACED_MODULE_ORDER
        && conn
            .prepare(UNPLACED_MODULES)
            .map_err(db_err)?
            .exists([id])
            .map_err(db_err)?
    {
        last = UNPLACED_MODULE_ORDER;
    }
    let item = SidebarItem {
        id: id.into(),
        name: None,
        folder_id: None,
        sort_order: last.max(-1).saturating_add(1),
        collapsed: false,
        deleted: false,
    };
    store(conn, &item)?;
    Ok(Some(item))
}

pub fn sidebar_items(db: &Db) -> CommandResult<Vec<SidebarItem>> {
    let conn = db.lock()?;
    let mut items = read(&conn)?;
    if items
        .iter()
        .any(|item| item.sort_order > UNPLACED_MODULE_ORDER)
    {
        // Resolve fallback rows for the hosts without storing or syncing them.
        let mut stmt = conn.prepare(UNPLACED_MODULES).map_err(db_err)?;
        let ids = stmt.query_map([""], |row| row.get(0)).map_err(db_err)?;
        for id in ids {
            items.push(SidebarItem {
                id: id.map_err(db_err)?,
                name: None,
                folder_id: None,
                sort_order: UNPLACED_MODULE_ORDER,
                collapsed: false,
                deleted: false,
            });
        }
    }
    Ok(items)
}

pub fn save_sidebar_items(db: &Db, items: Vec<SidebarItem>) -> CommandResult<()> {
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    save_in(&tx, &items)?;
    tx.commit().map_err(db_err)
}

pub(crate) fn save_in(conn: &Connection, items: &[SidebarItem]) -> CommandResult<()> {
    let mut known = read(conn)?;
    for item in items {
        if item.id.is_empty()
            || item
                .name
                .as_ref()
                .is_some_and(|name| name.trim().is_empty())
        {
            return Err("Sidebar item must have an id and a nonempty folder name".into());
        }
        if item.name.is_some() && item.folder_id.is_some() {
            return Err("Folders cannot be nested".into());
        }
        if let Some(previous) = known.iter().find(|entry| entry.id == item.id) {
            if previous.name.is_some() != item.name.is_some() || previous.deleted && !item.deleted {
                return Err("Sidebar item kind and deletion are permanent".into());
            }
        }
        known.retain(|entry| entry.id != item.id);
        known.push(item.clone());
    }
    for item in items {
        if let Some(parent) = &item.folder_id {
            if !known
                .iter()
                .any(|folder| folder.id == *parent && folder.name.is_some() && !folder.deleted)
            {
                return Err("Folder no longer exists".into());
            }
        }
        store(conn, item)?;
    }
    crate::sync::record_sidebar(conn, items)
}
