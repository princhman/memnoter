use crate::{db_err, sync, CommandResult, Db};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Serialize, Deserialize)]
pub struct Todo {
    pub id: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    module_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    due_on: Option<String>,
    // The last day it can be done, while due_on is the day it is planned for.
    #[serde(skip_serializing_if = "Option::is_none")]
    deadline_on: Option<String>,
    created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    completed_at: Option<i64>,
    deleted: bool,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Source {
    Heading {
        module_id: String,
        heading_id: String,
        label: String,
        #[serde(flatten)]
        extra: Map<String, Value>,
    },
    Pdf {
        document_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        module_id: Option<String>,
        page: u32,
        label: String,
        #[serde(flatten)]
        extra: Map<String, Value>,
    },
    Question {
        module_id: String,
        question_id: String,
        label: String,
        #[serde(flatten)]
        extra: Map<String, Value>,
    },
}

pub(crate) fn migrate(conn: &Connection) -> CommandResult<()> {
    conn.execute(
        "create table if not exists todos (id TEXT PRIMARY KEY, data TEXT NOT NULL)",
        [],
    )
    .map(|_| ())
    .map_err(db_err)
}

pub(crate) fn read(conn: &Connection) -> CommandResult<Vec<Todo>> {
    let mut stmt = conn
        .prepare("select id, data from todos order by id")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(db_err)?;
    let mut todos = Vec::new();
    for row in rows {
        let (id, json) = row.map_err(db_err)?;
        if let Some(todo) = decode(&id, &json) {
            todos.push(todo);
        }
    }
    Ok(todos)
}

fn decode(id: &str, json: &str) -> Option<Todo> {
    match serde_json::from_str::<Todo>(json) {
        Ok(todo) if todo.id == id && todo.valid_dates() => Some(todo),
        Ok(todo) if todo.id == id => {
            eprintln!("Skipping unreadable todo {id}: invalid date");
            None
        }
        Ok(_) => {
            eprintln!("Skipping todo {id}: record id differs from its key");
            None
        }
        Err(error) => {
            eprintln!("Skipping unreadable todo {id}: {error}");
            None
        }
    }
}

pub(crate) fn store(conn: &Connection, todo: &Todo) -> CommandResult<bool> {
    conn.execute(
        "insert into todos(id, data) values (?1, ?2) on conflict(id) do update set data = excluded.data where data != excluded.data",
        rusqlite::params![todo.id, serde_json::to_string(todo).map_err(db_err)?],
    )
    .map(|count| count > 0)
    .map_err(db_err)
}

pub fn todos(db: &Db) -> CommandResult<Vec<Todo>> {
    read(&*db.lock()?)
}

fn valid_date(value: Option<&str>) -> bool {
    let Some(value) = value else { return true };
    value.len() == 10
        && chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d")
            .is_ok_and(|date| date.format("%Y-%m-%d").to_string() == value)
}

#[derive(Deserialize)]
pub struct TodoPatch {
    id: String,
    change: Map<String, Value>,
    expected: Option<Map<String, Value>>,
}

pub fn save_todo(db: &Db, todo: Option<Todo>, patch: Option<TodoPatch>) -> CommandResult<bool> {
    let id = match (&todo, &patch) {
        (Some(todo), None) => &todo.id,
        (None, Some(patch)) => &patch.id,
        _ => return Err("Provide a todo or a todo patch".into()),
    };
    let mut conn = db.lock()?;
    let tx = conn.transaction().map_err(db_err)?;
    let previous: Option<String> = tx
        .query_row("select data from todos where id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()
        .map_err(db_err)?;
    let before = previous.as_deref().and_then(|json| decode(id, json));
    let todo = if let Some(patch) = patch {
        let Some(previous) = &previous else {
            if patch.expected.is_some() {
                return Ok(false);
            }
            return Err("Todo no longer exists".into());
        };
        let mut record: Map<String, Value> = serde_json::from_str(previous).map_err(db_err)?;
        if patch.expected.is_some_and(|expected| {
            expected
                .iter()
                .any(|(key, value)| record.get(key).unwrap_or(&Value::Null) != value)
        }) {
            return Ok(false);
        }
        for (key, value) in patch.change {
            match key.as_str() {
                "title" | "mentions" | "module_id" | "source" | "due_on" | "deadline_on"
                | "completed_at" | "deleted" => {
                    record.insert(key, value);
                }
                _ => return Err("Invalid todo patch field".into()),
            }
        }
        serde_json::from_value(Value::Object(record)).map_err(db_err)?
    } else {
        let mut todo = todo.expect("validated todo save arguments");
        if let Some(previous) = &before {
            // A client can round-trip its known fields without copying future ones.
            for (key, value) in &previous.extra {
                todo.extra
                    .entry(key.clone())
                    .or_insert_with(|| value.clone());
            }
        }
        todo
    };
    if todo.id.is_empty() || todo.title.trim().is_empty() {
        return Err("Todo must have an id and a nonempty title".into());
    }
    if !todo.valid_dates() {
        return Err("Todo dates must use YYYY-MM-DD".into());
    }
    if store(&tx, &todo)? {
        sync::record_todo(&tx, &todo, before.as_ref())?;
    }
    tx.commit().map_err(db_err)?;
    Ok(true)
}

impl Todo {
    fn valid_dates(&self) -> bool {
        valid_date(self.due_on.as_deref()) && valid_date(self.deadline_on.as_deref())
    }

    pub(crate) fn fields(&self) -> CommandResult<Map<String, Value>> {
        let mut fields: Map<String, Value> =
            serde_json::from_value(serde_json::to_value(self).map_err(db_err)?).map_err(db_err)?;
        fields.remove("id");
        for field in ["module_id", "source", "due_on", "deadline_on", "completed_at"] {
            fields.entry(field).or_insert(Value::Null);
        }
        Ok(fields)
    }

    pub(crate) fn from_fields(id: String, mut fields: Map<String, Value>) -> Option<Self> {
        fields.insert("id".into(), Value::String(id.clone()));
        decode(&id, &Value::Object(fields).to_string())
    }
}
