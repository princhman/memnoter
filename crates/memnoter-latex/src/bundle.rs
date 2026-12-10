use crate::{content_hash, validate_name, Cancellation};
use anyhow::{bail, Context, Result};
use flate2::read::GzDecoder;
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::Duration,
};

pub const BUNDLE_URL: &str = "https://relay.fullyjustified.net/default_bundle_v33.tar";
#[derive(Clone, Debug, Serialize)]
pub struct Progress {
    pub phase: String,
    pub bytes: u64,
    pub total: u64,
}
#[derive(Clone, Deserialize)]
struct Integrity {
    size: u64,
    sha256: String,
}
#[derive(Clone, Debug)]
struct Entry {
    name: String,
    offset: u64,
    length: u64,
}
pub struct BundleStore {
    root: PathBuf,
    url: String,
    gate: Mutex<()>,
}
impl BundleStore {
    pub fn new(root: PathBuf, url: String) -> Self {
        Self {
            root,
            url,
            gate: Mutex::new(()),
        }
    }
    pub fn path(&self) -> PathBuf {
        self.root.join("support.zip")
    }
    fn client(&self) -> Result<Client> {
        Ok(Client::builder().timeout(Duration::from_secs(15)).build()?)
    }
    fn index(&self, cancel: &Cancellation) -> Result<Vec<Entry>> {
        let path = self.root.join("index");
        if !path.exists() {
            cancel.check()?;
            let response = self
                .client()?
                .get(format!("{}.index.gz", self.url))
                .timeout(cancel.timeout(Duration::from_secs(15)))
                .send()?
                .error_for_status()?;
            let mut bytes = Vec::new();
            GzDecoder::new(response)
                .take(32 * 1024 * 1024)
                .read_to_end(&mut bytes)?;
            if bytes.len() >= 32 * 1024 * 1024 {
                bail!("Bundle index exceeds limit");
            }
            cancel.check()?;
            atomic_write(&path, &bytes)?;
        }
        let text = fs::read_to_string(path)?;
        text.lines()
            .map(|line| {
                let mut parts = line.split_whitespace();
                let name = parts.next().context("Missing bundle name")?.to_owned();
                let offset: u64 = parts.next().context("Missing offset")?.parse()?;
                let length: u64 = parts.next().context("Missing size")?.parse()?;
                if offset.checked_add(length).is_none() {
                    bail!("Invalid bundle index offset");
                }
                Ok(Entry {
                    name,
                    offset,
                    length,
                })
            })
            .collect()
    }
    /// Verified files are committed individually, so an interrupted install resumes.
    pub fn install(
        &self,
        cancel: &Cancellation,
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<()> {
        let _lock = self.gate.lock().unwrap();
        fs::create_dir_all(self.root.join("files"))?;
        let manifest: BTreeMap<String, Integrity> =
            serde_json::from_str(include_str!("../manifest.json"))?;
        let index = self.index(cancel)?;
        let mut needed = Vec::new();
        for (name, integrity) in &manifest {
            let valid = fs::read(self.root.join("files").join(name)).is_ok_and(|b| {
                b.len() as u64 == integrity.size && content_hash(&b) == integrity.sha256
            });
            if !valid {
                needed.push(
                    index
                        .iter()
                        .find(|e| &e.name == name)
                        .with_context(|| format!("Bundle lacks {name}"))?
                        .clone(),
                );
            }
        }
        if needed.is_empty() && self.path().is_file() {
            return Ok(());
        }
        self.fetch(needed, &manifest, cancel, progress)?;
        self.pack(cancel)
    }
    /// The upstream index has offsets and sizes, but no per-file digests for new packages.
    /// Additional files rely on HTTPS and indexed sizes; bootstrap has pinned digests.
    pub fn hydrate(&self, name: &str, cancel: &Cancellation) -> Result<bool> {
        let _lock = self.gate.lock().unwrap();
        validate_name(name)?;
        if self.root.join("files").join(name).exists() {
            let packed = fs::File::open(self.path())
                .ok()
                .and_then(|f| zip::ZipArchive::new(f).ok())
                .is_some_and(|mut z| z.by_name(name).is_ok());
            if packed {
                return Ok(false);
            }
            self.pack(cancel)?;
            return Ok(true);
        }
        let index = self.index(cancel)?;
        let Some(entry) = index.iter().find(|e| e.name == name) else {
            return Ok(false);
        };
        let parent = Path::new(name).parent();
        let stem = Path::new(name)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(name);
        let entries = index
            .iter()
            .filter(|e| {
                e.name == name
                    || (Path::new(&e.name).parent() == parent
                        && Path::new(&e.name).file_stem().and_then(|s| s.to_str()) == Some(stem))
            })
            .cloned()
            .collect();
        let _ = entry;
        let manifest: BTreeMap<String, Integrity> =
            serde_json::from_str(include_str!("../manifest.json"))?;
        self.fetch(entries, &manifest, cancel, &|_| {})?;
        self.pack(cancel)?;
        Ok(true)
    }
    fn fetch(
        &self,
        mut entries: Vec<Entry>,
        manifest: &BTreeMap<String, Integrity>,
        cancel: &Cancellation,
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<()> {
        entries.sort_by_key(|e| e.offset);
        let mut groups: Vec<Vec<Entry>> = Vec::new();
        for e in entries {
            validate_name(&e.name)?;
            if e.length == 0 || e.length > 100 * 1024 * 1024 {
                bail!("Invalid bundle file size");
            }
            let merge = groups.last().is_some_and(|g| {
                e.offset <= g.last().unwrap().offset + g.last().unwrap().length + 65536
                    && e.offset + e.length - g[0].offset < 8 * 1024 * 1024
            });
            if merge {
                groups.last_mut().unwrap().push(e);
            } else {
                groups.push(vec![e]);
            }
        }
        let total: u64 = groups
            .iter()
            .map(|g| g.last().unwrap().offset + g.last().unwrap().length - g[0].offset)
            .sum();
        let bytes = Mutex::new(0u64);
        let queue = Mutex::new(groups.into_iter());
        let client = self.client()?;
        std::thread::scope(|scope| -> Result<()> {
            let handles: Vec<_> = (0..16)
                .map(|_| {
                    scope.spawn(|| -> Result<()> {
                        loop {
                            cancel.check()?;
                            let Some(g) = queue.lock().unwrap().next() else {
                                return Ok(());
                            };
                            let start = g[0].offset;
                            let end = g.last().unwrap().offset + g.last().unwrap().length;
                            let mut response = client
                                .get(&self.url)
                                .timeout(cancel.timeout(Duration::from_secs(15)))
                                .header("Range", format!("bytes={start}-{}", end - 1))
                                .send()?
                                .error_for_status()?;
                            if response.status() != reqwest::StatusCode::PARTIAL_CONTENT
                                || response
                                    .headers()
                                    .get("content-range")
                                    .and_then(|v| v.to_str().ok())
                                    .is_none_or(|v| {
                                        !v.starts_with(&format!("bytes {start}-{}/", end - 1))
                                    })
                            {
                                bail!("Bundle server did not honor byte range");
                            }
                            let mut data = Vec::new();
                            let mut buf = [0; 32768];
                            loop {
                                cancel.check()?;
                                let n = response.read(&mut buf)?;
                                if n == 0 {
                                    break;
                                }
                                data.extend_from_slice(&buf[..n]);
                                if data.len() as u64 > end - start {
                                    bail!("Oversized range response");
                                }
                                let mut count = bytes.lock().unwrap();
                                *count += n as u64;
                                progress(Progress {
                                    phase: "support".into(),
                                    bytes: *count,
                                    total,
                                });
                            }
                            if data.len() as u64 != end - start {
                                bail!("Truncated range response");
                            }
                            for e in g {
                                let file = &data[(e.offset - start) as usize
                                    ..(e.offset - start + e.length) as usize];
                                if let Some(i) = manifest.get(&e.name) {
                                    if i.size != e.length || content_hash(file) != i.sha256 {
                                        bail!("Bundle integrity failed: {}", e.name);
                                    }
                                }
                                cancel.check()?;
                                let path = self.root.join("files").join(&e.name);
                                fs::create_dir_all(path.parent().unwrap())?;
                                atomic_write(&path, file)?;
                            }
                        }
                    })
                })
                .collect();
            let mut error = None;
            for h in handles {
                if let Err(e) = h
                    .join()
                    .map_err(|_| anyhow::anyhow!("Download worker panicked"))?
                {
                    error = Some(e);
                }
            }
            if let Some(e) = error {
                return Err(e);
            }
            Ok(())
        })
    }
    fn pack(&self, cancel: &Cancellation) -> Result<()> {
        let mut files = Vec::new();
        collect(
            &self.root.join("files"),
            &self.root.join("files"),
            &mut files,
        )?;
        files.sort();
        let mut temp = tempfile::NamedTempFile::new_in(&self.root)?;
        {
            let mut zip = zip::ZipWriter::new(temp.as_file_mut());
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            let mut digest = Vec::new();
            for (name, path) in files {
                cancel.check()?;
                let data = fs::read(path)?;
                digest.extend_from_slice(name.as_bytes());
                digest.extend_from_slice(content_hash(&data).as_bytes());
                zip.start_file(name, opts)?;
                zip.write_all(&data)?;
            }
            zip.start_file("SHA256SUM", opts)?;
            zip.write_all(content_hash(&digest).as_bytes())?;
            zip.finish()?;
        }
        cancel.check()?;
        temp.persist(self.path()).map_err(|e| e.error)?;
        Ok(())
    }
}
fn collect(root: &Path, dir: &Path, result: &mut Vec<(String, PathBuf)>) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            collect(root, &entry.path(), result)?;
        } else {
            result.push((
                entry
                    .path()
                    .strip_prefix(root)?
                    .to_string_lossy()
                    .replace('\\', "/"),
                entry.path(),
            ));
        }
    }
    Ok(())
}
pub(crate) fn atomic_write(path: &Path, data: &[u8]) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
    temp.write_all(data)?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|e| e.error)?;
    Ok(())
}
