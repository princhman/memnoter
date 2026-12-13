use super::{
    db_err, maintenance, remove_if_exists, restore_and_refresh, restore_snapshot, settle_restore,
};
use crate::{files::assets, CommandResult, CoreError, Db};
use chrono::Utc;
use rusqlite::{Connection, OpenFlags};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Cursor};
use std::path::Path;
use uuid::Uuid;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const DATABASE: &str = "main.db";

pub fn missing_file_count(db: &Db) -> CommandResult<usize> {
    Ok(crate::sync::missing_files(&*db.lock()?)?.len())
}

pub fn export(data_dir: &Path, db: &Db) -> CommandResult<Vec<u8>> {
    let conn = db.lock()?;
    with_scratch(data_dir, |scratch| {
        let snapshot = scratch.join(DATABASE);
        super::snapshot_database(&conn, &snapshot)?;
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file(DATABASE, options).map_err(db_err)?;
        io::copy(&mut File::open(snapshot).map_err(db_err)?, &mut zip).map_err(db_err)?;
        // All current attachments share the UUID-addressed files directory.
        for entry in fs::read_dir(data_dir.join("files")).map_err(db_err)? {
            let entry = entry.map_err(db_err)?;
            let name = entry.file_name();
            let Some(id) = name.to_str().filter(|id| Uuid::parse_str(id).is_ok()) else {
                continue;
            };
            if entry.file_type().map_err(db_err)?.is_file() {
                zip.start_file(format!("files/{id}"), options)
                    .map_err(db_err)?;
                io::copy(&mut File::open(entry.path()).map_err(db_err)?, &mut zip)
                    .map_err(db_err)?;
            }
        }
        Ok(zip.finish().map_err(db_err)?.into_inner())
    })
}

pub fn restore(data_dir: &Path, db: &Db, bytes: &[u8]) -> Result<(), CoreError> {
    restore_and_refresh(db, |conn| {
        with_scratch(data_dir, |scratch| {
            unpack(bytes, scratch).map_err(|error| format!("Invalid backup file: {error}"))?;
            settle_restore(data_dir)?;
            restore_snapshot(conn, data_dir, scratch, Utc::now())
        })
    })
}

fn with_scratch<T>(
    data_dir: &Path,
    run: impl FnOnce(&Path) -> CommandResult<T>,
) -> CommandResult<T> {
    let scratch = data_dir.join(format!(".backup-{}", Uuid::new_v4()));
    fs::create_dir(&scratch).map_err(db_err)?;
    let result = run(&scratch);
    maintenance(remove_if_exists(&scratch));
    result
}

fn unpack(bytes: &[u8], scratch: &Path) -> CommandResult<()> {
    let mut zip = ZipArchive::new(Cursor::new(bytes)).map_err(db_err)?;
    fs::create_dir(scratch.join("files")).map_err(db_err)?;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(db_err)?;
        if !entry.is_file() || entry.compression() != CompressionMethod::Stored {
            return Err("Expected an archive exported by Memnoter".into());
        }
        let target = match entry.name() {
            DATABASE => scratch.join(DATABASE),
            name => assets::path(
                scratch,
                name.strip_prefix("files/").ok_or("Unknown backup entry")?,
            )?,
        };
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)
            .map_err(db_err)?;
        io::copy(&mut entry, &mut file).map_err(db_err)?;
    }
    let conn =
        Connection::open_with_flags(scratch.join(DATABASE), OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(db_err)?;
    conn.prepare("select modules.id, contents.state from modules join contents on modules.id = contents.module_id")
        .map_err(db_err)?;
    Ok(())
}
