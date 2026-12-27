//! Past agent chats, one file each in the app data folder: a line of metadata
//! for the list, then the transcript. They never enter the database, so they
//! are not synced, backed up or exported.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{Manager, WebviewWindow};

const FOLDER: &str = "agent-chats";

fn path(data: &Path, id: &str) -> Result<PathBuf, String> {
    // The webview names chats, so a name can never leave the folder.
    if id.len() != 36 || !id.bytes().all(|byte| byte.is_ascii_hexdigit() || byte == b'-') {
        return Err("Unknown chat".into());
    }
    Ok(data.join(FOLDER).join(format!("{id}.chat")))
}

fn list(data: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(data.join(FOLDER)) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "chat"))
        .filter_map(|entry| {
            let file = std::fs::File::open(entry.path()).ok()?;
            std::io::BufReader::new(file).lines().next()?.ok()
        })
        .collect()
}

fn read(data: &Path, id: &str) -> Result<Option<String>, String> {
    match std::fs::read_to_string(path(data, id)?) {
        Ok(text) => Ok(text.split_once('\n').map(|(_, body)| body.to_string())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

fn write(data: &Path, id: &str, meta: &str, body: &str) -> Result<(), String> {
    if meta.contains('\n') {
        return Err("Invalid chat".into());
    }
    let target = path(data, id)?;
    std::fs::create_dir_all(data.join(FOLDER)).map_err(|error| error.to_string())?;
    // Unique, so two windows never share a half-written file.
    let partial = target.with_extension(format!("{}.partial", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&partial)?;
        writeln!(file, "{meta}")?;
        file.write_all(body.as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&partial, &target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    result.map_err(|error| error.to_string())
}

fn delete(data: &Path, id: &str) -> Result<(), String> {
    match std::fs::remove_file(path(data, id)?) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error.to_string()),
        _ => Ok(()),
    }
}

async fn with_data<T: Send + 'static>(
    window: WebviewWindow,
    work: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let data = window.state::<Arc<memnoter_core::Core>>().data_dir().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || work(&data))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn agent_chat_list(window: WebviewWindow) -> Result<Vec<String>, String> {
    with_data(window, |data| Ok(list(data))).await
}

#[tauri::command]
pub async fn agent_chat_read(window: WebviewWindow, id: String) -> Result<Option<String>, String> {
    with_data(window, move |data| read(data, &id)).await
}

#[tauri::command]
pub async fn agent_chat_write(window: WebviewWindow, id: String, meta: String, body: String) -> Result<(), String> {
    with_data(window, move |data| write(data, &id, &meta, &body)).await
}

#[tauri::command]
pub async fn agent_chat_delete(window: WebviewWindow, id: String) -> Result<(), String> {
    with_data(window, move |data| delete(data, &id)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_chat_is_saved_listed_and_deleted_and_stays_in_its_folder() {
        let data = std::env::temp_dir().join(format!("chats-{}", uuid::Uuid::new_v4()));
        let id = uuid::Uuid::new_v4().to_string();
        assert!(list(&data).is_empty());
        write(&data, &id, "{\"title\":\"a\"}", "[1]").unwrap();
        write(&data, &id, "{\"title\":\"b\"}", "[2]").unwrap();
        assert_eq!(list(&data), ["{\"title\":\"b\"}"]);
        assert_eq!(read(&data, &id).unwrap().as_deref(), Some("[2]"));
        assert_eq!(std::fs::read_dir(data.join(FOLDER)).unwrap().count(), 1);
        for name in ["../../main.db", "", "..", "a/b"] {
            assert!(write(&data, name, "{}", "[]").is_err());
            assert!(read(&data, name).is_err());
        }
        delete(&data, &id).unwrap();
        delete(&data, &id).unwrap();
        assert_eq!(read(&data, &id).unwrap(), None);
        std::fs::remove_dir_all(&data).unwrap();
    }
}
