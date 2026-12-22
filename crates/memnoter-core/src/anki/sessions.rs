use super::{read_package, AnkiArchive, AnkiPackage};
use crate::{AnkiMediaStaging, CommandResult, Core};
use serde::Serialize;
use std::{collections::HashMap, path::Path};

#[derive(Default)]
pub struct Sessions {
    archives: HashMap<String, SessionArchive>,
    staged: HashMap<String, (String, AnkiMediaStaging)>,
}
struct SessionArchive {
    archive: AnkiArchive,
    path: std::path::PathBuf,
}
impl Drop for SessionArchive {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedPackage {
    pub source_id: String,
    pub file_name: String,
    pub package: AnkiPackage,
}
impl Sessions {
    pub fn open(&mut self, path: &Path) -> CommandResult<OpenedPackage> {
        self.open_snapshot(
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            |snapshot| std::fs::copy(path, snapshot).map(|_| ()),
        )
    }

    pub fn open_bytes(&mut self, file_name: String, bytes: &[u8]) -> CommandResult<OpenedPackage> {
        self.open_snapshot(file_name, |snapshot| std::fs::write(snapshot, bytes))
    }

    pub fn open_binary(&mut self, bytes: &[u8]) -> CommandResult<OpenedPackage> {
        let (name_len, rest) = bytes.split_at_checked(4).ok_or("Missing package name")?;
        let (file_name, package) = rest
            .split_at_checked(u32::from_le_bytes(name_len.try_into().unwrap()) as usize)
            .ok_or("Missing package bytes")?;
        let file_name = std::str::from_utf8(file_name).map_err(|e| e.to_string())?;
        self.open_bytes(file_name.to_owned(), package)
    }

    fn open_snapshot(
        &mut self,
        file_name: String,
        write: impl FnOnce(&Path) -> std::io::Result<()>,
    ) -> CommandResult<OpenedPackage> {
        let source_id = uuid::Uuid::new_v4().to_string();
        let snapshot = std::env::temp_dir().join(format!("memnoter-anki-{source_id}.apkg"));
        let opened = write(&snapshot)
            .map_err(|error| error.to_string())
            .and_then(|()| AnkiArchive::open(&snapshot));
        let archive = match opened {
            Ok(archive) => SessionArchive {
                archive,
                path: snapshot,
            },
            Err(error) => {
                let _ = std::fs::remove_file(snapshot);
                return Err(error);
            }
        };
        let package = read_package(&archive.archive)?;
        self.archives.insert(source_id.clone(), archive);
        Ok(OpenedPackage {
            source_id,
            file_name,
            package,
        })
    }
    pub fn read_media(&self, source_id: &str, names: &[String]) -> CommandResult<Vec<Vec<u8>>> {
        if names.len() > 256 {
            return Err("Too many images requested at once".into());
        }
        let archive = self
            .archives
            .get(source_id)
            .ok_or("This Anki session is closed")?;
        let mut zip = archive.archive.open_zip()?;
        let mut total = 0;
        names
            .iter()
            .map(|name| {
                let bytes = archive.archive.read_media_entry(&mut zip, name)?;
                total += bytes.len();
                if names.len() > 1 && total > 32 * 1024 * 1024 {
                    return Err("Anki image batch exceeds 32 MiB".into());
                }
                Ok(bytes)
            })
            .collect()
    }
    pub fn read_media_packed(&self, source_id: &str, names: &[String]) -> CommandResult<Vec<u8>> {
        let media = self.read_media(source_id, names)?;
        let mut packed = Vec::with_capacity(media.iter().map(|bytes| 4 + bytes.len()).sum());
        for bytes in media {
            packed.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
            packed.extend_from_slice(&bytes);
        }
        Ok(packed)
    }

    pub fn begin_media(&mut self, source_id: String, data_dir: &Path) -> CommandResult<String> {
        if !self.archives.contains_key(&source_id) {
            return Err("This Anki session is closed".into());
        }
        let id = uuid::Uuid::new_v4().to_string();
        let staging = AnkiMediaStaging::new(data_dir)?;
        self.staged.insert(id.clone(), (source_id, staging));
        Ok(id)
    }

    pub fn stage_media(&mut self, id: &str, bytes: &[u8]) -> CommandResult<()> {
        self.staged
            .get_mut(id)
            .ok_or("This Anki import is closed")?
            .1
            .append(bytes)
    }

    pub fn take_media(&mut self, id: &str) -> CommandResult<AnkiMediaStaging> {
        self.staged
            .remove(id)
            .map(|(_, staging)| staging)
            .ok_or_else(|| "This Anki import is closed".into())
    }

    pub fn commit_media(&mut self, id: &str, core: &Core, bytes: &[u8]) -> CommandResult<String> {
        let result = self
            .staged
            .get_mut(id)
            .ok_or("This Anki import is closed")?
            .1
            .commit_retryable(core, bytes);
        if result.as_ref().err().map(String::as_str) != Some(crate::import::ANKI_INDEX_PENDING) {
            self.staged.remove(id);
        }
        result
    }

    pub fn close(&mut self, source_id: &str) {
        self.staged.retain(|_, (owner, _)| owner != source_id);
        self.archives.remove(source_id);
    }
}
