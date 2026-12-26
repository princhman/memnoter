use memnoter_core::CommandResult;

/// Writes the exported references where the reader picks. Cancelling does nothing.
#[tauri::command]
pub(crate) async fn save_bibtex(file_name: String, contents: String) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rfd::FileDialog::new()
            .set_title("Export BibTeX")
            .set_file_name(file_name)
            .add_filter("BibTeX", &["bib"])
            .save_file()
        else {
            return Ok(());
        };
        std::fs::write(path, contents).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
