//! Thin IPC adapter. Resource IO and every process wait run on the blocking pool.
use memnoter_latex::{CompileOutput, Compiler, Project, SourceLocation, Status, SyncPoint};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{
    ipc::{Channel, InvokeBody, Request, Response},
    Emitter, Manager,
};
type Service<'a> = tauri::State<'a, Arc<Compiler>>;

// Each editor window can fetch independent dependencies concurrently.
#[derive(Default)]
pub(crate) struct ArchiveRequests(Mutex<Archives>);
type ArchiveId = (String, String);
#[derive(Default)]
struct Archives {
    active: BTreeMap<ArchiveId, memnoter_latex::Cancellation>,
    aborted: VecDeque<(ArchiveId, Instant)>,
}
impl Archives {
    fn begin(&mut self, key: &ArchiveId) -> Result<memnoter_latex::Cancellation, String> {
        if key.1.is_empty() || key.1.len() > 128 || self.active.contains_key(key) {
            return Err("Invalid TeX archive request".into());
        }
        if let Some(i) = self.aborted.iter().position(|(id, _)| id == key) {
            if let Some((_, time)) = self.aborted.remove(i) {
                if time.elapsed() < Duration::from_secs(30) {
                    return Err("TeX archive request cancelled".into());
                }
            }
        }
        let cancel = memnoter_latex::Cancellation::default();
        self.active.insert(key.clone(), cancel.clone());
        Ok(cancel)
    }
    fn abort(&mut self, key: ArchiveId) {
        if let Some(cancel) = self.active.get(&key) {
            cancel.cancel();
        } else if !key.1.is_empty() && key.1.len() <= 128 {
            // A synchronous abort may arrive before the async command starts.
            self.aborted
                .retain(|(id, time)| id != &key && time.elapsed() < Duration::from_secs(30));
            if self.aborted.len() == 1024 {
                self.aborted.pop_front();
            }
            self.aborted.push_back((key, Instant::now()));
        }
    }
}

#[test]
fn archive_abort_before_or_after_registration_is_window_scoped() {
    let mut archives = Archives::default();
    let key = ("main".into(), "r".into());
    archives.abort(key.clone());
    let other = archives.begin(&("other".into(), "r".into())).unwrap();
    assert!(archives.begin(&key).is_err());
    let active = archives.begin(&key).unwrap();
    archives.abort(key);
    assert!(active.check().is_err());
    assert!(other.check().is_ok());
    let expired = ("main".into(), "expired".into());
    archives
        .aborted
        .push_back((expired.clone(), Instant::now() - Duration::from_secs(31)));
    assert!(archives.begin(&expired).is_ok());
}

#[tauri::command]
pub(crate) async fn latex_fetch_archive(
    window: tauri::WebviewWindow,
    request_id: String,
    name: String,
    mirror: String,
) -> Result<Response, String> {
    let requests = window.state::<ArchiveRequests>();
    let key = (window.label().to_owned(), request_id);
    let cancel = requests.0.lock().unwrap().begin(&key)?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        memnoter_latex::wasm_archive(&name, &mirror, &cancel)
    })
    .await;
    requests.0.lock().unwrap().active.remove(&key);
    result
        .map_err(|e| e.to_string())?
        .map(Response::new)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn latex_abort_archive(window: tauri::WebviewWindow, request_id: String) {
    window
        .state::<ArchiveRequests>()
        .0
        .lock()
        .unwrap()
        .abort((window.label().to_owned(), request_id));
}

/// The renderer cannot send a final IPC message after its webview is destroyed.
#[derive(Default)]
pub(crate) struct WindowProjects(Mutex<BTreeMap<String, BTreeMap<String, String>>>);

pub(crate) fn close_window<R: tauri::Runtime>(window: &tauri::Window<R>) {
    window
        .state::<ArchiveRequests>()
        .0
        .lock()
        .unwrap()
        .active
        .retain(|(label, _), cancel| {
            if label == window.label() {
                cancel.cancel();
                return false;
            }
            true
        });
    let projects = window
        .state::<WindowProjects>()
        .0
        .lock()
        .unwrap()
        .remove(window.label())
        .unwrap_or_default();
    let service = window.state::<Arc<Compiler>>().inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        for (id, request) in projects {
            service.close_project(&id, &request);
        }
    });
}

#[tauri::command]
pub(crate) async fn latex_status(service: Service<'_>) -> Result<Status, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.status())
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub(crate) async fn latex_install(
    app: tauri::AppHandle,
    service: Service<'_>,
    request_id: String,
) -> Result<(), String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        service
            .install_request(&request_id, &|progress| {
                let _ = app.emit(
                    "latex-install-progress",
                    serde_json::json!({
                        "requestId": request_id, "phase": progress.phase,
                        "bytes": progress.bytes, "total": progress.total
                    }),
                );
            })
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn latex_missing_blobs(
    service: Service<'_>,
    hashes: Vec<String>,
) -> Result<Vec<String>, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.missing_blobs(&hashes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn latex_put_blob(
    service: Service<'_>,
    request: Request<'_>,
) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected raw project bytes".into());
    };
    let hash = request
        .headers()
        .get("x-latex-hash")
        .and_then(|v| v.to_str().ok())
        .ok_or("Missing content hash")?
        .to_owned();
    let bytes = bytes.clone();
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        service.put_blob(&hash, &bytes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn latex_compile(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    windows: tauri::State<'_, WindowProjects>,
    service: Service<'_>,
    request_id: String,
    project: Project,
    on_preview: Channel<Response>,
) -> Result<Response, String> {
    if app.get_webview_window(window.label()).is_none() {
        return Err("The LaTeX window has closed".into());
    }
    windows
        .0
        .lock()
        .unwrap()
        .entry(window.label().into())
        .or_default()
        .insert(project.id.clone(), request_id.clone());
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = service
            .compile_request_with_progress(&request_id, &project, &|result| {
                if let Ok(bytes) = pack(result) {
                    let _ = on_preview.send(Response::new(bytes));
                }
            }, &|progress| {
                let _=app.emit("latex-install-progress",serde_json::json!({"requestId":request_id,"phase":progress.phase,"bytes":progress.bytes,"total":progress.total}));
            })
            .map_err(|e| e.to_string())?;
        Ok(Response::new(pack(&result)?))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) fn latex_cancel(service: Service<'_>, request_id: String) {
    service.cancel_request(&request_id);
}
#[tauri::command]
pub(crate) async fn latex_warm_project(
    service: Service<'_>,
    request_id: String,
    project: Project,
) -> Result<bool, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        service
            .warm_project(&request_id, &project)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub(crate) async fn latex_close_project(
    window: tauri::WebviewWindow,
    windows: tauri::State<'_, WindowProjects>,
    service: Service<'_>,
    id: String,
    request_id: String,
) -> Result<(), String> {
    if let Some(projects) = windows.0.lock().unwrap().get_mut(window.label()) {
        if projects.get(&id) == Some(&request_id) {
            projects.remove(&id);
        }
    }
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.close_project(&id, &request_id))
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub(crate) async fn latex_disable_instant(
    service: Service<'_>,
    id: String,
    request_id: String,
) -> Result<(), String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.disable_instant(&id, &request_id))
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub(crate) async fn latex_sync_forward(
    service: Service<'_>,
    id: String,
    file: String,
    line: u32,
) -> Result<Option<SyncPoint>, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.forward(&id, &file, line))
        .await
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub(crate) async fn latex_sync_inverse(
    service: Service<'_>,
    id: String,
    page: u32,
    x: f64,
    y: f64,
) -> Result<Option<SourceLocation>, String> {
    let service = service.inner().clone();
    tauri::async_runtime::spawn_blocking(move || service.inverse(&id, page, x, y))
        .await
        .map_err(|e| e.to_string())
}
// Binary frame: three LE u32 lengths (metadata, PDF, reserved zero), then raw bytes.
// PDF/image bytes never go through JSON arrays or base64.
fn pack(result: &CompileOutput) -> Result<Vec<u8>, String> {
    let json = serde_json::to_vec(result).map_err(|e| e.to_string())?;
    let pdf = result.pdf.as_deref().unwrap_or_default();
    // Source navigation uses the compiler's native map. Sending its compressed
    // source records to WebKit duplicates work and retains an unused IPC buffer.
    let mut bytes = Vec::with_capacity(12 + json.len() + pdf.len());
    for n in [json.len(), pdf.len(), 0] {
        bytes.extend_from_slice(&(u32::try_from(n).map_err(|e| e.to_string())?).to_le_bytes());
    }
    bytes.extend_from_slice(&json);
    bytes.extend_from_slice(pdf);
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_response_keeps_synctex_native() {
        let result = CompileOutput {
            pdf: Some(b"%PDF-preview".to_vec()),
            synctex: Some(vec![7; 1024 * 1024]),
            diagnostics: vec![],
            ms: 42,
            sandboxed: true,
            final_pass: false,
            instant: false,
            instant_disabled: false,
        };
        let bytes = pack(&result).unwrap();
        let length =
            |offset| u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
        let metadata = length(0);
        assert_eq!(length(4), result.pdf.as_ref().unwrap().len());
        assert_eq!(
            length(8),
            0,
            "navigation records must not cross the preview IPC boundary"
        );
        let json: serde_json::Value = serde_json::from_slice(&bytes[12..12 + metadata]).unwrap();
        assert_eq!(json["ms"], 42);
        assert_eq!(&bytes[12 + metadata..], result.pdf.as_ref().unwrap());
    }
}
