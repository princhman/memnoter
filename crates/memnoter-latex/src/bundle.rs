use crate::{validate_name, Cancellation};
use anyhow::{bail, Context, Result};
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};
use xz2::read::XzDecoder;

pub const BUNDLE_URL: &str =
    "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final";
#[derive(Clone, Debug, Serialize)]
pub struct Progress {
    pub phase: String,
    pub bytes: u64,
    pub total: u64,
}
#[derive(Deserialize)]
pub(crate) struct Package {
    pub revision: u64,
    pub size: u64,
    pub sha512: String,
    pub dependencies: Vec<String>,
    pub maps: Vec<String>,
    pub relocate: bool,
}
#[derive(Deserialize)]
pub(crate) struct Manifest {
    pub mirrors: Vec<String>,
    pub starter: Vec<String>,
    pub packages: BTreeMap<String, Package>,
}
pub(crate) static MANIFEST: LazyLock<Manifest> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../manifest.json")).expect("pinned TeX Live manifest")
});
static INDEX: LazyLock<BTreeMap<String, Vec<String>>> = LazyLock::new(|| {
    serde_json::from_reader(GzDecoder::new(
        include_bytes!("../file-index.json.gz").as_slice(),
    ))
    .expect("pinned TeX Live filename index")
});
pub(crate) fn platform() -> Result<&'static str> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64" | "x86_64") => Ok("universal-darwin"),
        ("linux", "x86_64") => Ok("x86_64-linux"),
        ("windows", "x86_64") => Ok("windows"),
        _ => bail!("No pinned TeX Live release for this platform"),
    }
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
        self.root.join("tree")
    }
    fn closure(&self, roots: &[String]) -> Result<BTreeSet<String>> {
        let arch = platform()?;
        let mut todo = roots.to_vec();
        let mut found = BTreeSet::new();
        while let Some(name) = todo.pop() {
            let name = name.replace(".ARCH", &format!(".{arch}"));
            if !found.insert(name.clone()) {
                continue;
            }
            let p = MANIFEST
                .packages
                .get(&name)
                .with_context(|| format!("Pinned package missing: {name}"))?;
            todo.extend(p.dependencies.iter().cloned());
        }
        Ok(found)
    }
    fn installed(&self) -> BTreeSet<String> {
        fs::read(self.path().join("packages.json"))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }
    fn archive(&self, name: &str) -> PathBuf {
        self.root.join("archives").join(format!(
            "{name}.r{}.tar.xz",
            MANIFEST.packages[name].revision
        ))
    }
    fn valid_archive(&self, name: &str) -> bool {
        let p = &MANIFEST.packages[name];
        fs::read(self.archive(name)).is_ok_and(|b| {
            b.len() as u64 == p.size && format!("{:x}", Sha512::digest(&b)) == p.sha512
        })
    }
    pub fn install(
        &self,
        cancel: &Cancellation,
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<()> {
        let _lock = self.gate.lock().unwrap();
        self.fetch(&MANIFEST.starter, cancel, progress).map(|_| ())
    }
    pub fn hydrate(&self, name: &str, cancel: &Cancellation) -> Result<bool> {
        self.hydrate_many(&[name.into()], cancel)
    }
    pub fn hydrate_many(&self, names: &[String], cancel: &Cancellation) -> Result<bool> {
        self.hydrate_many_with_progress(names, cancel, &|_| {})
    }
    pub fn hydrate_many_with_progress(
        &self,
        names: &[String],
        cancel: &Cancellation,
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<bool> {
        let _lock = self.gate.lock().unwrap();
        let mut roots = BTreeSet::new();
        let lh = regex::Regex::new(r"^l[abcdhl][bcdfiorstuvx][a-z]*[0-9]+\.tfm$").unwrap();
        let ec = regex::Regex::new(r"^ec[a-z]+[0-9]+\.(?:tfm|pfb)$").unwrap();
        for name in names {
            validate_name(name)?;
            if lh.is_match(name) {
                roots.extend([
                    "lh".into(),
                    "cyrillic".into(),
                    "cm-super".into(),
                    "metafont".into(),
                ]);
            }
            if ec.is_match(name) {
                roots.insert("cm-super".to_string());
            }
            if let Some(packages) = INDEX.get(name) {
                roots.extend(
                    packages
                        .iter()
                        .filter(|n| !n.contains('.') || MANIFEST.packages.contains_key(*n))
                        .filter(|n| {
                            !n.ends_with(".windows")
                                && !n.ends_with(".universal-darwin")
                                && !n.ends_with(".x86_64-linux")
                        })
                        .cloned(),
                );
            }
        }
        self.fetch(&roots.into_iter().collect::<Vec<_>>(), cancel, progress)
    }
    pub(crate) fn refresh_generated_database(&self) -> Result<()> {
        write_database(&self.path().join("texmf-var"))
    }

    fn download_package(
        &self,
        name: &str,
        cancel: &Cancellation,
        progress: &(dyn Fn(u64) + Sync),
    ) -> Result<Vec<u8>> {
        let package = &MANIFEST.packages[name];
        let mirrors = if self.url == BUNDLE_URL {
            MANIFEST.mirrors.clone()
        } else {
            vec![self.url.clone()]
        };
        let mut last = String::new();
        let best = Mutex::new(0u64);
        for mirror in mirrors {
            cancel.check()?;
            let url = format!("{mirror}/archive/{name}.r{}.tar.xz", package.revision);
            let received = Mutex::new(0u64);
            match crate::download::download(&url, None, package.size, cancel, &|n, _| {
                let mut received = received.lock().unwrap();
                *received += n;
                let mut best = best.lock().unwrap();
                if *received > *best {
                    progress(*received - *best);
                    *best = *received;
                }
            }) {
                Ok(bytes)
                    if bytes.len() as u64 == package.size
                        && format!("{:x}", Sha512::digest(&bytes)) == package.sha512 =>
                {
                    return Ok(bytes)
                }
                Ok(_) => last = "archive integrity mismatch".into(),
                Err(error) => last = error.to_string(),
            }
        }
        cancel.check()?;
        bail!("Pinned TeX Live package {name} r{} is unavailable. Check your connection and retry. The publisher may need to restore this snapshot. {last}", package.revision)
    }
    fn fetch(
        &self,
        roots: &[String],
        cancel: &Cancellation,
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<bool> {
        fs::create_dir_all(self.root.join("archives"))?;
        let mut installed = self.installed();
        let desired = self.closure(roots)?;
        let needed: Vec<_> = desired.difference(&installed).cloned().collect();
        if needed.is_empty()
            && fs::read_to_string(self.path().join("setup-version"))
                .ok()
                .as_deref()
                == Some("2")
        {
            return Ok(false);
        }
        let downloads: Vec<_> = needed
            .iter()
            .filter(|n| MANIFEST.packages[*n].size > 0 && !self.valid_archive(n))
            .cloned()
            .collect();
        let total = downloads.iter().map(|n| MANIFEST.packages[n].size).sum();
        let bytes = Mutex::new(0);
        let queue = Mutex::new(downloads.into_iter());
        progress(Progress {
            phase: "support".into(),
            bytes: 0,
            total,
        });
        std::thread::scope(|s| -> Result<()> {
            let handles: Vec<_> = (0..8)
                .map(|_| {
                    s.spawn(|| -> Result<()> {
                        loop {
                            cancel.check()?;
                            let Some(name) = queue.lock().unwrap().next() else {
                                return Ok(());
                            };
                            let data = self.download_package(&name, cancel, &|delta| {
                                let mut count = bytes.lock().unwrap();
                                *count += delta;
                                progress(Progress {
                                    phase: "support".into(),
                                    bytes: *count,
                                    total,
                                });
                            })?;
                            cancel.check()?;
                            atomic_write(&self.archive(&name), &data)?;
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
                    error = Some(e)
                }
            }
            if let Some(e) = error {
                return Err(e);
            }
            Ok(())
        })?;
        let stage = tempfile::tempdir_in(&self.root)?;
        if self.path().exists() {
            copy_tree(&self.path(), stage.path())?;
        }
        for name in needed {
            cancel.check()?;
            if MANIFEST.packages[&name].size > 0 {
                extract(
                    &self.archive(&name),
                    stage.path(),
                    MANIFEST.packages[&name].relocate,
                    cancel,
                )?;
            }
            installed.insert(name);
        }
        configure(stage.path(), &installed)?;
        atomic_write(
            &stage.path().join("packages.json"),
            &serde_json::to_vec(&installed)?,
        )?;
        cancel.check()?;
        let old = self.root.join("previous");
        if old.exists() {
            fs::remove_dir_all(&old)?;
        }
        if self.path().exists() {
            fs::rename(self.path(), &old)?;
        }
        if let Err(e) = fs::rename(stage.path(), self.path()) {
            if old.exists() {
                let _ = fs::rename(&old, self.path());
            }
            return Err(e.into());
        }
        if old.exists() {
            fs::remove_dir_all(old)?;
        }
        Ok(true)
    }
}
fn extract(archive: &Path, root: &Path, relocate: bool, cancel: &Cancellation) -> Result<()> {
    let mut expanded = 0u64;
    for entry in tar::Archive::new(XzDecoder::new(fs::File::open(archive)?)).entries()? {
        cancel.check()?;
        let mut e = entry?;
        let path = e.path()?.into_owned();
        let path = if relocate && !path.starts_with("tlpkg") {
            Path::new("texmf-dist").join(path)
        } else {
            path
        };
        if path.is_absolute()
            || path
                .components()
                .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            bail!("Unsafe TeX Live archive path")
        }
        let name = path.to_str().context("Invalid archive path")?;
        validate_name(name)?;
        if path.extension().is_some_and(|extension| extension == "fmt") {
            bail!("Prebuilt TeX formats are not allowed");
        }
        let ty = e.header().entry_type();
        if ty.is_dir() {
            fs::create_dir_all(root.join(path))?;
            continue;
        }
        // Ignore packaged aliases, never create any link. We invoke canonical binaries.
        if ty.is_symlink() || ty.is_hard_link() {
            continue;
        }
        if !ty.is_file() {
            bail!("Unsupported TeX Live archive entry")
        }
        expanded = expanded
            .checked_add(e.size())
            .context("Archive size overflow")?;
        if expanded > 512 * 1024 * 1024 {
            bail!("Expanded package exceeds limit")
        }
        let dest = root.join(&path);
        fs::create_dir_all(dest.parent().unwrap())?;
        let mut f = fs::File::create(&dest)?;
        std::io::copy(&mut e, &mut f)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(
                &dest,
                fs::Permissions::from_mode(if name.starts_with("bin/") {
                    0o700
                } else {
                    0o600
                }),
            )?;
        }
    }
    Ok(())
}
fn configure(root: &Path, installed: &BTreeSet<String>) -> Result<()> {
    fs::write(root.join("texmf.cnf"),"TEXMFROOT = $SELFAUTOPARENT\nTEXMF = {$TEXMFROOT/texmf-var,$TEXMFROOT/texmf-dist}\nTEXMFHOME = $TEXMFROOT/empty\nTEXMFLOCAL = $TEXMFROOT/empty\nTEXMFVAR = $TEXMFROOT/texmf-var\nTEXMFCONFIG = $TEXMFROOT/texmf-var\nTEXMFSYSVAR = $TEXMFROOT/texmf-var\nTEXMFSYSCONFIG = $TEXMFROOT/texmf-var\nopenout_any = p\nshell_escape = f\n")?;
    let maps = root.join("texmf-var/fonts/map/pdftex/updmap");
    fs::create_dir_all(&maps)?;
    let mut paths = Vec::new();
    collect(root, &mut paths)?;
    let language = root.join("texmf-dist/tex/generic/config/language.dat");
    if language.exists() {
        let source = fs::read_to_string(&language)?;
        let mut enabled = false;
        let mut filtered = String::new();
        for line in source.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('%') {
                continue;
            }
            if trimmed.starts_with('=') {
                if enabled {
                    filtered.push_str(line);
                    filtered.push('\n');
                }
                continue;
            }
            enabled = trimmed
                .split_whitespace()
                .nth(1)
                .is_some_and(|f| paths.iter().any(|p| p.file_name().is_some_and(|n| n == f)));
            if enabled {
                filtered.push_str(line);
                filtered.push('\n');
            }
        }
        fs::write(language, filtered)?;
    }
    let mut map = Vec::new();
    for n in installed {
        for m in &MANIFEST.packages[n].maps {
            if let Some(p) = paths
                .iter()
                .find(|p| p.file_name().is_some_and(|f| f == m.as_str()))
            {
                map.extend(fs::read(p)?);
                map.push(b'\n');
            }
        }
    }
    fs::write(maps.join("pdftex.map"), &map)?;
    fs::write(maps.join("psfonts.map"), &map)?;
    // Recursive kpathsea search works without external Perl/tlmgr scripts.
    for tree in [
        root.to_path_buf(),
        root.join("texmf-dist"),
        root.join("texmf-var"),
    ] {
        write_database(&tree)?;
    }
    fs::write(root.join("setup-version"), "2")?;
    Ok(())
}
fn write_database(root: &Path) -> Result<()> {
    let mut text = String::from("% ls-R -- generated by Memnoter\n");
    fn visit(root: &Path, dir: &Path, text: &mut String) -> Result<()> {
        text.push_str(&format!("\n./{}:\n", dir.strip_prefix(root)?.display()));
        let mut entries = fs::read_dir(dir)?.collect::<std::io::Result<Vec<_>>>()?;
        entries.sort_by_key(|e| e.file_name());
        for e in &entries {
            text.push_str(&e.file_name().to_string_lossy());
            text.push('\n');
        }
        for e in entries {
            if e.file_type()?.is_dir() {
                visit(root, &e.path(), text)?;
            }
        }
        Ok(())
    }
    visit(root, root, &mut text)?;
    atomic_write(&root.join("ls-R"), text.as_bytes())
}

fn collect(dir: &Path, paths: &mut Vec<PathBuf>) -> Result<()> {
    for e in fs::read_dir(dir)? {
        let e = e?;
        if e.file_type()?.is_dir() {
            collect(&e.path(), paths)?
        } else if e.file_type()?.is_file() {
            paths.push(e.path());
        } else {
            bail!("Links are not allowed in the toolchain")
        }
    }
    Ok(())
}
fn copy_tree(src: &Path, dest: &Path) -> Result<()> {
    for e in fs::read_dir(src)? {
        let e = e?;
        let to = dest.join(e.file_name());
        if e.file_type()?.is_dir() {
            fs::create_dir_all(&to)?;
            copy_tree(&e.path(), &to)?
        } else if e.file_type()?.is_file() {
            fs::copy(e.path(), to)?;
        } else {
            bail!("Links are not allowed in the toolchain")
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
