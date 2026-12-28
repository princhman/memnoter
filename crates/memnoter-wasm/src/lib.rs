#![cfg(target_os = "wasi")]

use memnoter_core::{anki::{export, Sessions}, dispatch, sync, CommandResult, Core};
use serde::{Deserialize, Serialize};
use std::cell::{Cell, RefCell};
use std::path::{Component, Path, PathBuf};
use std::sync::{atomic::AtomicBool, Arc};

thread_local! {
    static CORE: RefCell<Option<Core>> = const { RefCell::new(None) };
    static ANKI: RefCell<Sessions> = RefCell::new(Sessions::default());
    static OUTBOX_CHANGED: Cell<bool> = const { Cell::new(false) };
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUTPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

const DATA_DIR: &str = "/memnoter";

// The Worker owns this instance. All pointers refer to buffers in its Wasm
// memory, valid until the next call that changes the corresponding buffer.
#[no_mangle]
pub extern "C" fn input_reserve(len: usize) -> *mut u8 {
    INPUT.with_borrow_mut(|input| {
        input.resize(len, 0);
        input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn output_ptr() -> *const u8 {
    OUTPUT.with_borrow(|output| output.as_ptr())
}

#[no_mangle]
pub extern "C" fn output_len() -> usize {
    OUTPUT.with_borrow(Vec::len)
}

#[no_mangle]
pub extern "C" fn release_buffers() {
    INPUT.with_borrow_mut(release);
    OUTPUT.with_borrow_mut(release);
}

fn release(buffer: &mut Vec<u8>) {
    buffer.clear();
    if buffer.capacity() > 1024 * 1024 {
        buffer.shrink_to_fit();
    }
}

fn finish(result: CommandResult<Vec<u8>>) -> bool {
    OUTPUT.with_borrow_mut(|output| match result {
        Ok(bytes) => {
            *output = bytes;
            true
        }
        Err(error) => {
            *output = error.into_bytes();
            false
        }
    })
}

#[no_mangle]
pub extern "C" fn open_core() -> bool {
    finish(CORE.with_borrow_mut(|slot| {
        if slot.is_none() {
            let core = Core::open(DATA_DIR)?;
            core.set_outbox_callback(Arc::new(|| OUTBOX_CHANGED.set(true)));
            *slot = Some(core);
        }
        Ok(Vec::new())
    }))
}

#[no_mangle]
pub extern "C" fn run_command(command_len: usize) -> bool {
    finish(with_input(command_len, |command, args| {
        let args = std::str::from_utf8(args).map_err(message)?;
        CORE.with_borrow(|slot| {
            let core = slot.as_ref().ok_or("Memnoter is not initialized")?;
            let response = match command {
                "backup_missing_file_count" => {
                    json(memnoter_core::backups::portable::missing_file_count(&core.db)?)
                }
                "open_anki_package" => {
                    let args: PathArgs = serde_json::from_str(args).map_err(message)?;
                    let path = staged_path(&args.path)?;
                    ANKI.with_borrow_mut(|sessions| json(sessions.open(&path)?))
                }
                "read_anki_media" => {
                    let args: MediaArgs = serde_json::from_str(args).map_err(message)?;
                    ANKI.with_borrow(|sessions| {
                        json(sessions.read_media(&args.source_id, &args.names)?)
                    })
                }
                "close_anki_package" => {
                    let args: SessionArgs = serde_json::from_str(args).map_err(message)?;
                    ANKI.with_borrow_mut(|sessions| sessions.close(&args.source_id));
                    json(())
                }
                "remove_import_file" => {
                    let args: PathArgs = serde_json::from_str(args).map_err(message)?;
                    let path = staged_path(&args.path)?;
                    match std::fs::remove_file(path) {
                        Ok(()) => json(()),
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => json(()),
                        Err(error) => Err(message(error)),
                    }
                }
                "begin_anki_media" => {
                    let args: SessionArgs = serde_json::from_str(args).map_err(message)?;
                    ANKI.with_borrow_mut(|sessions| {
                        json(sessions.begin_media(args.source_id, core.data_dir())?)
                    })
                }
                "discard_anki_media" => {
                    let args: StagingArgs = serde_json::from_str(args).map_err(message)?;
                    // Already committed or closed imports have nothing left to discard.
                    let _ = ANKI.with_borrow_mut(|sessions| sessions.take_media(&args.staging_id));
                    json(())
                }
                "export_cards" => {
                    let args: ExportArgs = serde_json::from_str(args).map_err(message)?;
                    let path = staged_path(&args.path)?;
                    // The Worker runs one command at a time, so nothing can cancel this one.
                    json(export::export(
                        core,
                        &path,
                        args.options,
                        &AtomicBool::new(false),
                        |_| {},
                    )?)
                }
                _ => dispatch(core, command, args).map_err(message),
            }?;
            Ok(response.into_bytes())
        })
    }))
}

#[derive(Deserialize)]
#[serde(
    tag = "command",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
enum BinaryCommand {
    AddDocumentBytes {
        module_id: Option<String>,
        name: String,
    },
    SyncApply {
        generation: String,
        cursor: i64,
        entries: Vec<BinaryEntry>,
    },
    SyncStoreFile {
        generation: String,
        file_id: String,
        module_id: String,
        file_type: String,
    },
    StageAnkiMedia {
        staging_id: String,
    },
    ImportAnkiModule {
        staging_id: String,
    },
}

#[derive(Deserialize)]
struct BinaryEntry {
    seq: i64,
    doc: String,
    length: usize,
}

#[no_mangle]
pub extern "C" fn run_binary_command(args_len: usize) -> bool {
    finish(with_input(args_len, |args, mut bytes| {
        let command = serde_json::from_str(args).map_err(message)?;
        CORE.with_borrow(|slot| {
            let core = slot.as_ref().ok_or("Memnoter is not initialized")?;
            match command {
                BinaryCommand::AddDocumentBytes { module_id, name } => {
                    let result = memnoter_core::add_document_bytes(
                        core.data_dir(),
                        &core.db,
                        module_id,
                        name,
                        bytes.to_vec(),
                    )?;
                    serde_json::to_vec(&result).map_err(message)
                }
                BinaryCommand::SyncApply {
                    generation,
                    cursor,
                    entries,
                } => {
                    let mut updates = Vec::with_capacity(entries.len());
                    for entry in entries {
                        let (update, rest) = bytes
                            .split_at_checked(entry.length)
                            .ok_or("Invalid sync entry length")?;
                        updates.push(sync::RemoteEntry::new(
                            entry.seq,
                            entry.doc,
                            update.to_vec(),
                        ));
                        bytes = rest;
                    }
                    if !bytes.is_empty() {
                        return Err("Unexpected trailing sync entry bytes".into());
                    }
                    let result =
                        sync::sync_apply(core.data_dir(), &core.db, updates, cursor, generation)?;
                    serde_json::to_vec(&result).map_err(message)
                }
                BinaryCommand::SyncStoreFile {
                    generation,
                    file_id,
                    module_id,
                    file_type,
                } => {
                    let result = sync::sync_store_file(
                        core.data_dir(),
                        &core.db,
                        file_id,
                        module_id,
                        file_type,
                        bytes,
                        generation,
                    )?;
                    serde_json::to_vec(&result).map_err(message)
                }
                BinaryCommand::StageAnkiMedia { staging_id } => {
                    ANKI.with_borrow_mut(|sessions| sessions.stage_media(&staging_id, bytes))?;
                    serde_json::to_vec(&()).map_err(message)
                }
                BinaryCommand::ImportAnkiModule { staging_id } => {
                    let id = ANKI
                        .with_borrow_mut(|sessions| sessions.commit_media(&staging_id, core, bytes))?;
                    serde_json::to_vec(&id).map_err(message)
                }
            }
        })
    }))
}

#[derive(Deserialize)]
struct PathArgs {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaArgs {
    source_id: String,
    names: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionArgs {
    source_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StagingArgs {
    staging_id: String,
}

#[derive(Deserialize)]
struct ExportArgs {
    path: String,
    options: export::Options,
}

fn json(value: impl Serialize) -> CommandResult<String> {
    serde_json::to_string(&value).map_err(message)
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[no_mangle]
pub extern "C" fn take_outbox_event() -> bool {
    OUTBOX_CHANGED.replace(false)
}

fn staged_path(path: &str) -> CommandResult<PathBuf> {
    let relative = path.strip_prefix("/memnoter/").unwrap_or(path);
    let mut parts = Path::new(relative).components();
    let (Some(Component::Normal(dir)), Some(Component::Normal(name)), None) =
        (parts.next(), parts.next(), parts.next())
    else {
        return Err("Expected a path under files/ or imports/".into());
    };
    match dir.to_str() {
        Some("files") => Ok(Path::new(DATA_DIR).join("files").join(name)),
        Some("imports") => Ok(Path::new("/tmp").join(name)),
        _ => Err("Expected a path under files/ or imports/".into()),
    }
}

fn with_input<T>(
    prefix_len: usize,
    operation: impl FnOnce(&str, &[u8]) -> CommandResult<T>,
) -> CommandResult<T> {
    INPUT.with_borrow(|input| {
        let (prefix, rest) = input
            .split_at_checked(prefix_len)
            .ok_or("Invalid input length")?;
        operation(std::str::from_utf8(prefix).map_err(message)?, rest)
    })
}

#[no_mangle]
pub extern "C" fn read_asset(path_len: usize) -> bool {
    finish(with_input(path_len, |path, _| {
        std::fs::read(staged_path(path)?).map_err(message)
    }))
}

#[no_mangle]
pub extern "C" fn write_asset(path_len: usize) -> bool {
    finish(with_input(path_len, |path, bytes| {
        std::fs::write(staged_path(path)?, bytes).map_err(message)?;
        Ok(Vec::new())
    }))
}

#[no_mangle]
pub extern "C" fn export_backup(_: usize) -> bool {
    finish(CORE.with_borrow(|slot| {
        let core = slot.as_ref().ok_or("Memnoter is not initialized")?;
        memnoter_core::backups::portable::export(core.data_dir(), &core.db)
    }))
}

#[no_mangle]
pub extern "C" fn restore_backup(prefix_len: usize) -> bool {
    finish(with_input(prefix_len, |_, bytes| {
        CORE.with_borrow(|slot| {
            let core = slot.as_ref().ok_or("Memnoter is not initialized")?;
            memnoter_core::backups::portable::restore(core.data_dir(), &core.db, bytes)
                .map_err(message)?;
            Ok(Vec::new())
        })
    }))
}

#[no_mangle]
pub extern "C" fn outbox_event_name() {
    finish(Ok(memnoter_core::sync::OUTBOX_EVENT.as_bytes().to_vec()));
}
