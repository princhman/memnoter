use memnoter_core::{Core, CoreError};
use std::sync::Arc;

#[tauri::command]
pub(crate) async fn pick_pdfs(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<Core>>,
    module_id: Option<String>,
) -> Result<Vec<Result<serde_json::Value, String>>, CoreError> {
    let core = state.inner().clone();
    let results: Vec<Result<serde_json::Value, String>> = tauri::async_runtime::spawn_blocking(move || {
        let paths = rfd::FileDialog::new()
            .set_title("Add PDFs")
            .add_filter("PDF", &["pdf"])
            .pick_files()
            .unwrap_or_default();
        paths
            .into_iter()
            .map(|path| {
                let args =
                    serde_json::json!({ "moduleId": module_id, "path": path.to_string_lossy() });
                memnoter_core::dispatch(&core, "add_document", &args.to_string())
                    .map_err(|e| e.to_string())
                    .and_then(|value| serde_json::from_str(&value).map_err(|e| e.to_string()))
            })
            .collect()
    })
    .await
    .map_err(|e| CoreError::Storage(e.to_string()))?;
    if results.iter().any(Result::is_ok) {
        announce_import(&window);
    }
    Ok(results)
}

#[tauri::command]
pub(crate) async fn pick_documents(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Arc<Core>>,
    module_id: Option<String>,
) -> Result<Vec<Result<serde_json::Value, String>>, CoreError> {
    let core = state.inner().clone();
    let results: Vec<Result<serde_json::Value, String>> = tauri::async_runtime::spawn_blocking(move || {
        let mut extensions = vec!["pdf", "markdown"];
        if module_id.is_some() {
            extensions.extend(["zip", "doc", "ppt"]);
        }
        extensions.extend(
            memnoter_core::documents::EDITABLE_KINDS
                .iter()
                .filter(|kind| kind.kind != "recording" && (module_id.is_some() || kind.kind == "markdown"))
                .map(|kind| kind.extension),
        );
        rfd::FileDialog::new().set_title("Add documents")
            .add_filter("Documents", &extensions).pick_files().unwrap_or_default()
            .into_iter().map(|path| {
                if path.extension().is_some_and(|ext|ext.eq_ignore_ascii_case("doc") || ext.eq_ignore_ascii_case("ppt")) {
                    let file=std::fs::File::open(&path).map_err(|e|e.to_string())?;
                    use std::io::Read;
                    let mut bytes=Vec::new();
                    file.take(50*1024*1024+1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
                    if bytes.len()>50*1024*1024 { return Err("This document exceeds the 50 MB limit".into()); }
                    return Ok(serde_json::json!({"kind":if path.extension().is_some_and(|ext|ext.eq_ignore_ascii_case("ppt")) { "legacy_ppt" } else { "legacy_doc" },"name":path.file_name().unwrap_or_default().to_string_lossy(),"base64":memnoter_core::encode_document_content(&bytes)}));
                }
                let args=serde_json::json!({"moduleId":module_id,"path":path.to_string_lossy()});
                let value=memnoter_core::dispatch(&core,"add_document",&args.to_string()).map_err(|e|e.to_string())?;
                let document:serde_json::Value=serde_json::from_str(&value).map_err(|e|e.to_string())?;
                Ok(serde_json::json!({"kind":"document","document":document}))
            }).collect()
    }).await.map_err(|e|CoreError::Storage(e.to_string()))?;
    if imported_documents(&results) {
        announce_import(&window);
    }
    Ok(results)
}

// Legacy conversions are saved later by the webview, which announces its own write.
fn imported_documents(results: &[Result<serde_json::Value, String>]) -> bool {
    results.iter().flatten().any(|item| item["kind"] == "document")
}

fn announce_import(window: &tauri::WebviewWindow) {
    use tauri::Manager;
    let empty = serde_json::Value::Null;
    crate::windows::announce(window.app_handle(), window.label(), "add_document", &empty, &empty);
}

#[tauri::command]
pub(crate) async fn save_document_as(
    state: tauri::State<'_, Arc<Core>>,
    id: String,
) -> Result<(), CoreError> {
    let core = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let value = memnoter_core::dispatch(&core, "list_documents", "{}")?;
        let records: serde_json::Value =
            serde_json::from_str(&value).map_err(|e| CoreError::Storage(e.to_string()))?;
        let record = records
            .as_array()
            .and_then(|rows| rows.iter().find(|row| row["id"] == id))
            .ok_or_else(|| CoreError::Storage("Document not found".into()))?;
        let original_name = record["name"].as_str().unwrap_or("Document");
        let kind = record["kind"].as_str().unwrap_or("pdf");
        let name = match kind {
            "latex" => original_name.strip_suffix(".tex").unwrap_or(original_name),
            "markdown" => {
                memnoter_core::documents::markdown_stem(original_name).unwrap_or(original_name)
            }
            _ => original_name,
        };
        let extension = if kind == "latex" {
            "zip"
        } else {
            memnoter_core::documents::editable_kind(kind).map_or("pdf", |kind| kind.extension)
        };
        let suffix = format!(".{extension}");
        let name = if kind != "markdown" && name.to_lowercase().ends_with(&suffix) {
            name.to_owned()
        } else {
            format!("{name}{suffix}")
        };
        let dialog = rfd::FileDialog::new()
            .set_title("Download document")
            .set_file_name(&name);
        let dialog = if kind == "markdown" {
            dialog.add_filter("Markdown", &[extension])
        } else {
            dialog
        };
        let Some(destination) = dialog.save_file() else {
            return Ok(());
        };
        if kind == "markdown"
            && !destination
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
        {
            return Err(CoreError::Storage(
                "Markdown downloads must use the .md extension".into(),
            ));
        }
        let value = memnoter_core::dispatch(
            &core,
            "document_path",
            &serde_json::json!({"id":id}).to_string(),
        )?;
        let source: String =
            serde_json::from_str(&value).map_err(|e| CoreError::Storage(e.to_string()))?;
        std::fs::copy(source, destination).map_err(|e| CoreError::Storage(e.to_string()))?;
        Ok(())
    })
    .await
    .map_err(|e| CoreError::Storage(e.to_string()))?
}

/// Saves a file the app holds, such as one from a feedback answer, where the user chooses.
#[tauri::command]
pub(crate) async fn save_download(name: String, bytes: Vec<u8>) -> Result<(), CoreError> {
    tauri::async_runtime::spawn_blocking(move || {
        // The name can come from a server, so only its last part is offered.
        let name = std::path::Path::new(&name)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("download");
        let dialog = rfd::FileDialog::new()
            .set_title("Download file")
            .set_file_name(name);
        let Some(destination) = dialog.save_file() else {
            return Ok(());
        };
        std::fs::write(destination, bytes).map_err(|e| CoreError::Storage(e.to_string()))
    })
    .await
    .map_err(|e| CoreError::Storage(e.to_string()))?
}

#[tauri::command]
pub(crate) fn print_document(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::imported_documents;
    use serde_json::json;

    #[test]
    fn picker_announces_committed_files_even_in_a_partial_import() {
        let mut results = vec![Err("invalid file".to_string()), Ok(json!({"kind":"legacy_doc"}))];
        assert!(!imported_documents(&[]));
        assert!(!imported_documents(&results));
        results.push(Ok(json!({"kind":"document","document":{"id":"saved"}})));
        assert!(imported_documents(&results));
    }
}
