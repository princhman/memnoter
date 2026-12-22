use memnoter_core::{
    anki::{OpenedPackage, Sessions},
    CommandResult, Core,
};
use std::sync::{Mutex, OnceLock};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::Manager;

static SESSIONS: OnceLock<Mutex<Sessions>> = OnceLock::new();

#[tauri::command(async)]
pub(crate) fn pick_anki_package() -> CommandResult<Option<OpenedPackage>> {
    rfd::FileDialog::new()
        .set_title("Import Anki package")
        .add_filter("Anki package", &["apkg", "colpkg"])
        .pick_file()
        .map(|path| {
            SESSIONS
                .get_or_init(Default::default)
                .lock()
                .map_err(|e| e.to_string())?
                .open(&path)
        })
        .transpose()
}
#[tauri::command]
pub(crate) async fn open_anki_bytes(request: Request<'_>) -> CommandResult<OpenedPackage> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected an Anki package".into());
    };
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        SESSIONS
            .get_or_init(Default::default)
            .lock()
            .map_err(|e| e.to_string())?
            .open_binary(&bytes)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command(async)]
pub(crate) fn read_anki_media(source_id: String, names: Vec<String>) -> CommandResult<Response> {
    SESSIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(|e| e.to_string())?
        .read_media_packed(&source_id, &names)
        .map(Response::new)
}

#[tauri::command(async)]
pub(crate) fn begin_anki_media(
    state: tauri::State<'_, std::sync::Arc<Core>>,
    source_id: String,
) -> CommandResult<String> {
    SESSIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(|e| e.to_string())?
        .begin_media(source_id, state.data_dir())
}

fn staging_payload<'a>(request: &'a Request<'_>) -> CommandResult<(&'a str, &'a [u8])> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary Anki import payload".into());
    };
    let id = request
        .headers()
        .get("x-memnoter-anki-staging")
        .and_then(|value| value.to_str().ok())
        .ok_or("Missing Anki staging ID")?;
    Ok((id, bytes))
}

#[tauri::command(async)]
pub(crate) fn stage_anki_media(request: Request<'_>) -> CommandResult<()> {
    let (id, bytes) = staging_payload(&request)?;
    SESSIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(|e| e.to_string())?
        .stage_media(id, bytes)
}

#[tauri::command(async)]
pub(crate) fn import_anki_module(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, std::sync::Arc<Core>>,
    request: Request<'_>,
) -> CommandResult<String> {
    let (id, bytes) = staging_payload(&request)?;
    let module_id = SESSIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(|e| e.to_string())?
        .commit_media(id, state.inner(), bytes)?;
    crate::windows::announce(
        window.app_handle(),
        window.label(),
        "import_anki_module",
        &serde_json::Value::Null,
        &serde_json::Value::Null,
    );
    Ok(module_id)
}

#[tauri::command(async)]
pub(crate) fn discard_anki_media(staging_id: String) -> CommandResult<()> {
    let _ = SESSIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(|e| e.to_string())?
        .take_media(&staging_id);
    Ok(())
}

#[tauri::command(async)]
pub(crate) fn close_anki_package(source_id: String) -> CommandResult<()> {
    SESSIONS
        .get_or_init(Default::default)
        .lock()
        .map_err(|e| e.to_string())?
        .close(&source_id);
    Ok(())
}
