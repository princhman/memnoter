use crate::{
    bundle::atomic_write, diagnostics::missing_files, engine::engine_path, parse_diagnostics,
    validate_name, BundleStore, Cancellation, Diagnostic, Progress, Severity, SyncTex,
};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use unicode_normalization::UnicodeNormalization;
#[cfg(all(test, target_os = "macos"))]
#[path = "macos_tests.rs"]
mod macos_tests;
#[cfg(any(target_os = "macos", target_os = "linux"))]
#[path = "phitex.rs"]
mod phitex;
static REQUEST_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
const LIMIT: u64 = 100 * 1024 * 1024;
const BLOB_LIMIT: u64 = 500 * 1024 * 1024;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub main_file: String,
    pub files: BTreeMap<String, String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub instant_preview: bool,
    pub installed: bool,
    pub sandboxed: bool,
    pub reason: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CompileOutput {
    #[serde(skip)]
    pub pdf: Option<Vec<u8>>,
    #[serde(skip)]
    pub synctex: Option<Vec<u8>>,
    pub diagnostics: Vec<Diagnostic>,
    pub ms: u64,
    pub sandboxed: bool,
    pub final_pass: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub instant: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub instant_disabled: bool,
}
struct Workspace<'a> {
    input: &'a Path,
    out: &'a Path,
    neutral: &'a Path,
    cache: &'a Path,
    instant: Option<&'a CompileProgress<'a>>,
}
struct CompileProgress<'a> {
    active: bool,
    events: std::sync::mpsc::Receiver<(Option<Vec<u8>>, bool)>,
    preview: &'a dyn Fn(&CompileOutput),
    cancel: &'a Cancellation,
    start: Instant,
    project: &'a str,
    exact_seen: std::cell::Cell<bool>,
    candidate_seen: std::cell::Cell<bool>,
}
impl CompileProgress<'_> {
    fn deliver(&self, compiler: &Compiler) {
        if self.cancel.is_cancelled() || self.exact_seen.get() {
            return;
        }
        if let Ok((pdf, disabled)) = self.events.try_recv() {
            if pdf.is_some() {
                self.candidate_seen.set(true);
                compiler.maps.lock().unwrap().remove(self.project);
            }
            (self.preview)(&CompileOutput {
                pdf,
                synctex: None,
                diagnostics: vec![],
                ms: self.start.elapsed().as_millis() as u64,
                sandboxed: true,
                final_pass: false,
                instant: !disabled,
                instant_disabled: disabled,
            });
        }
    }
}
#[derive(Default)]
struct Requests {
    id: String,
    cancel: Cancellation,
    cancelled: VecDeque<String>,
}
pub struct Compiler {
    root: PathBuf,
    engine: PathBuf,
    bundle: BundleStore,
    gate: Mutex<()>,
    current: Mutex<Requests>,
    shutting_down: AtomicBool,
    maps: Mutex<BTreeMap<String, SyncTex>>,
    blob_pins: Mutex<BTreeMap<String, usize>>,
    background: Mutex<Option<(Cancellation, std::thread::JoinHandle<()>)>>,
    low_priority: bool,
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    instant: phitex::Pool,
}
struct BlobLease<'a> {
    pins: &'a Mutex<BTreeMap<String, usize>>,
    hashes: BTreeSet<String>,
}
impl Drop for BlobLease<'_> {
    fn drop(&mut self) {
        let mut pins = self.pins.lock().unwrap();
        for hash in &self.hashes {
            if let Some(count) = pins.get_mut(hash) {
                *count -= 1;
                if *count == 0 {
                    pins.remove(hash);
                }
            }
        }
    }
}
impl Compiler {
    pub fn new(root: PathBuf) -> Self {
        let engine = engine_path(&root);
        let bundle = BundleStore::new(root.join("bundle"), crate::BUNDLE_URL.into());
        Self::with_resources(root, engine, bundle)
    }
    /// Explicit resource paths support offline installations. The engine belongs to the tree.
    pub fn with_resources(root: PathBuf, engine: PathBuf, bundle: BundleStore) -> Self {
        Self {
            root,
            engine,
            bundle,
            gate: Mutex::new(()),
            current: Mutex::new(Requests::default()),
            shutting_down: AtomicBool::new(false),
            maps: Mutex::new(BTreeMap::new()),
            blob_pins: Mutex::new(BTreeMap::new()),
            background: Mutex::new(None),
            low_priority: false,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            instant: phitex::Pool::default(),
        }
    }
    pub fn status(&self) -> Status {
        let installed = self.bundle.snapshot_current()
            && fs::read_to_string(self.bundle.path().join("setup-version"))
                .ok()
                .as_deref()
                == Some(crate::bundle::SETUP_VERSION)
            && self.engine.is_file()
            && self
                .bundle
                .path()
                .join("texmf-var/web2c/pdftex/pdflatex.fmt")
                .is_file()
            && self
                .bundle
                .path()
                .join("texmf-var/web2c/xetex/xelatex.fmt")
                .is_file();
        let sandboxed = installed && self.sandbox_probe().unwrap_or(false);
        Status {
            instant_preview: (cfg!(all(target_os = "macos", target_arch = "aarch64"))
                || cfg!(all(target_os = "linux", target_arch = "x86_64")))
                && std::env::var("MEMNOTER_LATEX_PHITEX").as_deref() != Ok("0"),
            installed,
            sandboxed,
            reason: if !installed {
                Some("Compile resources have not been downloaded".into())
            } else if !sandboxed {
                Some(
                    "A working OS sandbox is required; compilation is unavailable on this system"
                        .into(),
                )
            } else {
                None
            },
        }
    }
    pub fn cancel(&self) {
        self.current.lock().unwrap().cancel.cancel();
    }
    /// Late aborts from another window must not cancel the active request.
    pub fn cancel_request(&self, id: &str) {
        if id.is_empty() || id.len() > 256 {
            return;
        }
        let mut current = self.current.lock().unwrap();
        if current.id == id {
            current.cancel.cancel();
        } else if !current.cancelled.iter().any(|old| old == id) {
            // Remember aborts that race an IPC call before it starts.
            if current.cancelled.len() == 1024 {
                current.cancelled.pop_front();
            }
            current.cancelled.push_back(id.into());
        }
    }
    /// Stop accepting work, cancel the active operation and wait until its child is reaped.
    pub fn shutdown(&self) {
        self.shutting_down.store(true, Ordering::Release);
        self.cancel();
        self.stop_background();
        let _gate = self.gate.lock().unwrap();
        self.stop_background();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        self.instant.shutdown();
    }
    pub fn close_project(&self, id: &str, request: &str) {
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let _ = id;
        self.cancel_request(request);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        if self.instant.close(id, request) {
            self.maps.lock().unwrap().remove(id);
        }
    }
    pub fn disable_instant(&self, id: &str, request: &str) {
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let _ = (id, request);
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        self.instant.disable(id, request);
    }
    fn pin_project(&self, project: &Project) -> BlobLease<'_> {
        let hashes = project.files.values().cloned().collect::<BTreeSet<_>>();
        let mut pins = self.blob_pins.lock().unwrap();
        for hash in &hashes {
            *pins.entry(hash.clone()).or_default() += 1;
        }
        BlobLease {
            pins: &self.blob_pins,
            hashes,
        }
    }
    /// Prepare a cached project's resident after its page is visible. A late
    /// presentation cannot begin/cancel a newer editor request or reopen a close.
    pub fn warm_project(&self, request_id: &str, project: &Project) -> Result<bool> {
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = (request_id, project);
            Ok(false)
        }
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            if !phitex::enabled() {
                return Ok(false);
            }
            let cancel = {
                let current = self.current.lock().unwrap();
                if current.id != request_id {
                    return Ok(false);
                }
                current.cancel.clone().with_timeout(Duration::from_secs(30))
            };
            if !self.instant.owns(&project.id, request_id) {
                return Ok(false);
            }
            validate_project(project)?;
            let _lease = self.pin_project(project);
            let _gate = self.gate.lock().unwrap();
            cancel.check()?;
            let (_, disabled) = self.instant.preview(self, project, request_id, &cancel);
            Ok(disabled)
        }
    }
    fn stop_background(&self) {
        if let Some((cancel, thread)) = self.background.lock().unwrap().take() {
            cancel.cancel();
            let _ = thread.join();
        }
    }
    fn begin(&self, id: &str) -> Result<Cancellation> {
        if id.is_empty() || id.len() > 256 {
            bail!("Invalid compile request id");
        }
        let mut current = self.current.lock().unwrap();
        if current.cancelled.iter().any(|old| old == id) {
            bail!("Compilation cancelled");
        }
        if current.id != id {
            current.cancel.cancel();
            current.id = id.into();
            current.cancel = Cancellation::default();
        }
        if self.shutting_down.load(Ordering::Acquire) {
            current.cancel.cancel();
        }
        let cancel = current.cancel.clone();
        drop(current);
        self.stop_background();
        Ok(cancel)
    }
    pub fn install(&self, progress: &(dyn Fn(Progress) + Sync)) -> Result<()> {
        self.install_request(
            &format!(
                "install-{}",
                REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ),
            progress,
        )
    }
    pub fn install_request(
        &self,
        request_id: &str,
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<()> {
        let cancel = self.begin(request_id)?;
        let _gate = self.gate.lock().unwrap();
        self.stop_background();
        cancel.check()?;
        self.bundle.install(&cancel, progress)?;
        self.initialize_formats(&cancel)?;
        for path in [
            self.root.join("tectonic-0.16.0"),
            self.root.join("tectonic-0.16.0.exe"),
            self.root.join("engine.sha256"),
            self.bundle.path().parent().unwrap().join("support.zip"),
            self.bundle.path().parent().unwrap().join("index"),
        ] {
            if path.exists() {
                fs::remove_file(path)?;
            }
        }
        let legacy = self.bundle.path().parent().unwrap().join("files");
        if legacy.exists() {
            fs::remove_dir_all(legacy)?;
        }
        Ok(())
    }
    fn initialize_formats(&self, cancel: &Cancellation) -> Result<()> {
        let temp = tempfile::tempdir_in(&self.root)?;
        let input = temp.path().join("input");
        let out = temp.path().join("output");
        let cache = temp.path().join("cache");
        for p in [&input, &out, &cache] {
            fs::create_dir_all(p)?;
        }
        let workspace = Workspace {
            instant: None,
            input: &input,
            out: &out,
            cache: &cache,
            neutral: &input,
        };
        let integrity_path = self.bundle.path().join("formats.sha256.json");
        let mut integrity: BTreeMap<String, String> = fs::read(&integrity_path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        for (program, format) in [("pdftex", "pdflatex"), ("xetex", "xelatex")] {
            let target = self
                .bundle
                .path()
                .join(format!("texmf-var/web2c/{program}/{format}.fmt"));
            if fs::read(&target)
                .is_ok_and(|bytes| integrity.get(format) == Some(&crate::content_hash(&bytes)))
            {
                continue;
            }
            let args = vec![
                "-ini".into(),
                "-etex".into(),
                "-no-shell-escape".into(),
                "-no-parse-first-line".into(),
                "-interaction=nonstopmode".into(),
                "-halt-on-error".into(),
                format!("-jobname={format}"),
                format!("-progname={format}"),
                format!("-output-directory={}", sandbox_out(&out)),
                format!("{format}.ini"),
            ];
            let (log, success) = self.execute(
                &workspace,
                &crate::engine::binary(&self.bundle.path(), program),
                &args,
                cancel,
                Instant::now(),
            )?;
            if !success {
                bail!("Could not initialize {format}: {log}");
            }
            fs::create_dir_all(target.parent().unwrap())?;
            let bytes = fs::read(out.join(format!("{format}.fmt")))?;
            atomic_write(&target, &bytes)?;
            integrity.insert(format.into(), crate::content_hash(&bytes));
            atomic_write(&integrity_path, &serde_json::to_vec(&integrity)?)?;
        }
        self.bundle.refresh_generated_database()?;
        Ok(())
    }
    pub fn missing_blobs(&self, hashes: &[String]) -> Result<Vec<String>> {
        if hashes.len() > 4096 {
            bail!("Too many project blobs");
        }
        let mut missing = Vec::new();
        for hash in hashes {
            check_hash(hash)?;
            if !self.root.join("blobs").join(hash).is_file() {
                missing.push(hash.clone());
            }
        }
        Ok(missing)
    }
    pub fn put_blob(&self, hash: &str, bytes: &[u8]) -> Result<()> {
        check_hash(hash)?;
        if bytes.len() as u64 > LIMIT || crate::content_hash(bytes) != hash {
            bail!("Invalid project blob");
        }
        let dir = self.root.join("blobs");
        let pins = self.blob_pins.lock().unwrap();
        fs::create_dir_all(&dir)?;
        let path = dir.join(hash);
        atomic_write(&path, bytes)?;
        let protected = pins
            .keys()
            .cloned()
            .chain(std::iter::once(hash.to_owned()))
            .collect();
        if let Err(error) = prune_except(&dir, BLOB_LIMIT, &protected) {
            if !pins.contains_key(hash) {
                let _ = fs::remove_file(path);
            }
            return Err(error);
        }
        Ok(())
    }
    pub fn compile(
        &self,
        project: &Project,
        preview: &dyn Fn(&CompileOutput),
    ) -> Result<CompileOutput> {
        self.compile_request(
            &format!(
                "compile-{}",
                REQUEST_SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ),
            project,
            preview,
        )
    }
    pub fn compile_request(
        &self,
        request_id: &str,
        project: &Project,
        preview: &dyn Fn(&CompileOutput),
    ) -> Result<CompileOutput> {
        self.compile_request_with_progress(request_id, project, preview, &|_| {})
    }
    pub fn compile_request_with_progress(
        &self,
        request_id: &str,
        project: &Project,
        preview: &dyn Fn(&CompileOutput),
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<CompileOutput> {
        let cancel = self.begin(request_id)?;
        validate_project(project)?;
        let _lease = self.pin_project(project);
        let _gate = self.gate.lock().unwrap();
        // A preceding request can schedule its dump after begin() cancelled it
        // but before releasing this gate. Reap it before replacing the stable
        // macOS source path or touching its cached format.
        self.stop_background();
        cancel.check()?;
        let cancel = cancel.with_timeout(Duration::from_secs(60));
        let start = Instant::now();
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        self.instant.request(&project.id, request_id);
        let content_key = crate::content_hash(&serde_json::to_vec(&(
            crate::bundle::toolchain_id(),
            &project.main_file,
            &project.files,
        ))?);
        let pdf_cache = self
            .root
            .join("projects")
            .join(format!("pdf-{content_key}"));
        if let Ok(bytes) = fs::read(pdf_cache.join("result.json")) {
            if let Ok(mut result) = serde_json::from_slice::<CompileOutput>(&bytes) {
                result.pdf = read_limited(&pdf_cache.join("preview.pdf"))?;
                result.synctex = read_limited(&pdf_cache.join("preview.synctex.gz"))?;
                if result.pdf.is_some() {
                    let project_cache = self
                        .root
                        .join("projects")
                        .join(crate::content_hash(project.id.as_bytes()));
                    let cached_engine = fs::read_to_string(pdf_cache.join("engine"))
                        .unwrap_or_else(|_| "pdftex".into());
                    fs::create_dir_all(&project_cache)?;
                    fs::write(project_cache.join("used"), [])?;
                    let cache = project_cache.join(format!(
                        "{cached_engine}-{}",
                        crate::content_hash(project.main_file.as_bytes())
                    ));
                    fs::create_dir_all(&cache)?;
                    copy_intermediates(&pdf_cache, &cache)?;
                    if let Ok(key) = fs::read(pdf_cache.join("aux-key")) {
                        atomic_write(&cache.join("aux-key"), &key)?;
                    }
                    let input = fs::read_to_string(pdf_cache.join("input")).unwrap_or_default();
                    self.update_map(project, &result, Path::new(&input))?;
                    atomic_write(
                        &cache.join("toolchain"),
                        crate::bundle::toolchain_id().as_bytes(),
                    )?;
                    fs::write(cache.join("used"), [])?;
                    fs::write(pdf_cache.join("used"), [])?;
                    prune(&self.root.join("projects"), 500 * 1024 * 1024)?;
                    result.ms = start.elapsed().as_millis() as u64;
                    #[cfg(any(target_os = "macos", target_os = "linux"))]
                    if phitex::enabled() {
                        // The authoritative cache packet is also a signal to the
                        // frontend: warm this project only after its canvas paints.
                        preview(&result);
                    }
                    result.ms = start.elapsed().as_millis() as u64;
                    return Ok(result);
                }
            }
        }
        if !self.status().sandboxed {
            bail!("A working OS sandbox is required. This document was not compiled.");
        }
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let active = phitex::enabled();
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let active = false;
        let instant_done = AtomicBool::new(!active);
        let mut result = std::thread::scope(|scope| {
            let (send, events) = std::sync::mpsc::channel();
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            if active {
                let cancel = &cancel;
                let done = &instant_done;
                scope.spawn(move || {
                    let _ = send.send(self.instant.preview(self, project, request_id, cancel));
                    done.store(true, Ordering::Release);
                });
            } else {
                drop(send);
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux")))]
            drop(send);
            let pending = CompileProgress {
                active,
                events,
                preview,
                cancel: &cancel,
                start,
                project: &project.id,
                exact_seen: std::cell::Cell::new(false),
                candidate_seen: std::cell::Cell::new(false),
            };
            let result = self.compile_fresh(project, &pdf_cache, &pending, progress);
            // A cold resident can take longer than exact compilation. Deliver
            // pdfTeX's completed result before joining that optional preparation;
            // the next editor request can still cancel it through begin().
            if let (Ok(result), false) = (&result, instant_done.load(Ordering::Acquire)) {
                let failed = result
                    .diagnostics
                    .iter()
                    .any(|d| d.severity == Severity::Error);
                // Diagnostics were already streamed. Let the resident consume
                // this incomplete buffer before admitting a queued correction.
                if !failed {
                    preview(result);
                }
            }
            result
        });
        if let Ok(result) = &mut result {
            result.ms = start.elapsed().as_millis() as u64;
        }
        result
    }
    fn compile_fresh(
        &self,
        project: &Project,
        pdf_cache: &Path,
        notifier: &CompileProgress<'_>,
        progress: &(dyn Fn(Progress) + Sync),
    ) -> Result<CompileOutput> {
        let start = notifier.start;
        let cancel = notifier.cancel;
        let preview = notifier.preview;
        let instant = notifier.active.then_some(notifier);
        let jobs = self.root.join("jobs");
        fs::create_dir_all(&jobs)?;
        let temp = tempfile::tempdir_in(&jobs)?;
        // Seatbelt cannot remap paths. Keep the source path stable so a dumped
        // package cannot retain the absolute path of a discarded job snapshot.
        #[cfg(target_os = "macos")]
        let snapshot = {
            let snapshots = self.root.join("snapshots");
            fs::create_dir_all(&snapshots)?;
            let name = crate::content_hash(project.id.as_bytes());
            let path = snapshots.join(&name);
            if path.exists() {
                fs::remove_dir_all(&path)?;
            }
            Some(
                tempfile::Builder::new()
                    .prefix(&name)
                    .rand_bytes(0)
                    .tempdir_in(snapshots)?,
            )
        };
        #[cfg(not(target_os = "macos"))]
        let snapshot: Option<tempfile::TempDir> = None;
        let input = if let Some(snapshot) = snapshot.as_ref() {
            fs::canonicalize(snapshot.path())?
        } else {
            temp.path().join("project")
        };
        let out = temp.path().join("output");
        let neutral = temp.path().join("neutral");
        for dir in [&input, &out, &neutral] {
            fs::create_dir_all(dir)?;
        }
        let mut total = 0;
        for (name, hash) in &project.files {
            cancel.check()?;
            check_hash(hash)?;
            let data = fs::read(self.root.join("blobs").join(hash))
                .with_context(|| format!("Missing project blob: {name}"))?;
            fs::File::open(self.root.join("blobs").join(hash))?
                .set_modified(std::time::SystemTime::now())?;
            total += data.len() as u64;
            if total > LIMIT || crate::content_hash(&data) != *hash {
                bail!("Project exceeds size limit or blob integrity failed");
            }
            let dest = input.join(name);
            fs::create_dir_all(dest.parent().unwrap())?;
            fs::write(&dest, data)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(dest, fs::Permissions::from_mode(0o600))?;
            }
        }
        // A root entry preserves project-relative includes for nested main files.
        let main = if Path::new(&project.main_file)
            .parent()
            .is_some_and(|p| !p.as_os_str().is_empty())
        {
            let leaf = Path::new(&project.main_file)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            let fold = |name: &str| name.nfc().flat_map(char::to_lowercase).collect::<String>();
            let occupied: BTreeSet<_> = project.files.keys().map(|name| fold(name)).collect();
            let mut entry = if occupied.contains(&fold(&leaf))
                || leaf.chars().any(|c| "#$%&~^{} \"".contains(c))
            {
                format!(
                    "memnoter-entry-{}.tex",
                    crate::content_hash(project.main_file.as_bytes())
                )
            } else {
                leaf
            };
            let mut suffix = 0;
            while occupied.contains(&fold(&entry)) {
                suffix += 1;
                entry = format!(
                    "memnoter-entry-{}-{suffix}.tex",
                    crate::content_hash(project.main_file.as_bytes())
                );
            }
            let filename: String = project
                .main_file
                .chars()
                .map(|c| {
                    if "#$%&_~^{} \"".contains(c) {
                        format!("\\string\\{c}")
                    } else {
                        c.to_string()
                    }
                })
                .collect();
            fs::write(
                input.join(&entry),
                format!("\\begingroup\\escapechar=-1\\relax\\edef\\memnoterentry{{\\endgroup\\noexpand\\input{{{filename}}}}}\\memnoterentry\n"),
            )?;
            entry
        } else {
            project.main_file.clone()
        };
        // TeX owns inputenc decoding. Inspect ASCII metadata tolerantly, while
        // the engine continues to read the untouched source bytes.
        let primary_bytes = fs::read(input.join(&project.main_file))?;
        let primary_source = String::from_utf8_lossy(&primary_bytes);
        let aux_key = auxiliary_context(project, &primary_bytes)?;
        let chosen_engine = select_engine(&primary_source)?;
        let explicit_engine = regex::Regex::new(r"(?im)^\s*%\s*!tex\s+program\s*=")
            .unwrap()
            .is_match(&primary_source);
        fs::write(neutral.join("engine"), chosen_engine)?;
        for name in project.files.keys() {
            if let Some(parent) = Path::new(name).parent() {
                fs::create_dir_all(out.join(parent))?;
            }
        }
        let key = crate::content_hash(project.id.as_bytes());
        let project_cache = self.root.join("projects").join(&key);
        let mut cache = project_cache.join(format!(
            "{chosen_engine}-{}",
            crate::content_hash(project.main_file.as_bytes())
        ));
        fs::create_dir_all(&cache)?;
        fs::write(project_cache.join("used"), [])?;
        // Copy only known intermediates. Project content is always a fresh byte-only snapshot.
        let matching_toolchain = fs::read_to_string(cache.join("toolchain")).ok().as_deref()
            == Some(crate::bundle::toolchain_id());
        if matching_toolchain
            && fs::read_to_string(cache.join("aux-key")).ok().as_deref() == Some(&aux_key)
        {
            copy_intermediates(&cache, &out)?;
        }
        let mut resources = cache.join("engine-cache");
        fs::create_dir_all(&resources)?;
        let mut result = None;
        for attempt in 0..=8 {
            cancel.check()?;
            let workspace = Workspace {
                instant,
                input: &input,
                out: &out,
                neutral: &neutral,
                cache: &resources,
            };
            let (console, success) = self.run(&workspace, &main, cancel, start)?;
            if !explicit_engine
                && !success
                && fs::read_to_string(neutral.join("engine"))? == "pdftex"
                && (console.contains("requires either XeTeX")
                    || console.contains("requires either XeLaTeX or LuaLaTeX"))
            {
                fs::write(neutral.join("engine"), "xetex")?;
                for name in intermediate_files(&out)? {
                    fs::remove_file(out.join(name))?;
                }
                cache = project_cache.join(format!(
                    "xetex-{}",
                    crate::content_hash(project.main_file.as_bytes())
                ));
                resources = cache.join("engine-cache");
                fs::create_dir_all(&resources)?;
                if fs::read_to_string(cache.join("toolchain")).ok().as_deref()
                    == Some(crate::bundle::toolchain_id())
                    && fs::read_to_string(cache.join("aux-key")).ok().as_deref() == Some(&aux_key)
                {
                    copy_intermediates(&cache, &out)?;
                }
                continue;
            }
            let missing = missing_files(&console);
            if attempt < 8 && !missing.is_empty() {
                cancel.check()?;
                let wanted: Vec<_> = missing
                    .iter()
                    .filter(|name| !project.files.contains_key(*name))
                    .cloned()
                    .collect();
                let hydrated = self
                    .bundle
                    .hydrate_many_with_progress(&wanted, cancel, progress)
                    .unwrap_or(false);
                let generated = self.generate_lh_metrics(&wanted, cancel, start)?;
                if hydrated || generated {
                    continue;
                }
            }
            let mut first = self.output(&out, project, &main, &console, success, start)?;
            for file in missing {
                // The engine already reports the caller and line for missing
                // project files. Only add a package fallback without that error.
                if let Some(diagnostic) = first
                    .diagnostics
                    .iter_mut()
                    .find(|d| d.severity == Severity::Error && d.message.contains(&file))
                {
                    if file.ends_with(".sty") || file.ends_with(".cls") {
                        diagnostic.message = format!("Package {file} isn't available");
                    }
                    continue;
                }
                let stem = Path::new(&file)
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy();
                let location = project
                    .files
                    .iter()
                    .filter(|(name, _)| name.ends_with(".tex"))
                    .find_map(|(name, hash)| {
                        let source = fs::read_to_string(self.root.join("blobs").join(hash)).ok()?;
                        source
                            .lines()
                            .position(|line| {
                                line.contains(&file)
                                    || (!stem.is_empty() && line.contains(stem.as_ref()))
                            })
                            .map(|line| (name.clone(), line as u32 + 1))
                    });
                let (file_name, line) = location.unwrap_or_else(|| (project.main_file.clone(), 0));
                first.diagnostics.push(Diagnostic {
                    severity: Severity::Error,
                    file: file_name,
                    line,
                    message: format!("Package {file} isn't available"),
                    excerpt: None,
                });
            }
            if first.diagnostics.iter().any(|d| {
                d.severity == Severity::Error
                    && d.message != "LaTeX could not complete this document"
            }) {
                first
                    .diagnostics
                    .retain(|d| d.message != "LaTeX could not complete this document");
            }
            first.diagnostics.sort();
            first.diagnostics.dedup();
            cancel.check()?;
            let unresolved = console.contains("undefined references")
                || console.contains("undefined citations")
                || console.contains("Citation") && console.contains("undefined")
                || first.diagnostics.iter().any(|d| {
                    let message = d.message.to_ascii_lowercase();
                    message.contains("undefined")
                        && (message.contains("reference") || message.contains("citation"))
                });
            // A real error is actionable on the first failed pass, even when
            // citation warnings also need convergence. Never wait on PhiTeX's
            // optional cold preparation to show pdfTeX's source diagnostic.
            let failed = first
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error);
            if failed || !unresolved {
                if let Some(pending) = instant {
                    pending.deliver(self);
                    pending.exact_seen.set(true);
                }
                // Once a candidate is painted, keep it until exact convergence.
                // An intermediate pdfTeX pass may still contain old references.
                if instant.is_none_or(|pending| !pending.candidate_seen.get())
                    || first
                        .diagnostics
                        .iter()
                        .any(|d| d.severity == Severity::Error)
                {
                    self.update_map(project, &first, &input)?;
                    preview(&first);
                }
            }
            let needs_full = first.pdf.is_some()
                && !first
                    .diagnostics
                    .iter()
                    .any(|d| d.severity == Severity::Error)
                && (console.contains("Rerun")
                    || console.contains("rerun")
                    || console.contains("undefined references")
                    || unresolved
                    || project.files.keys().any(|n| n.ends_with(".bib"))
                    || references_changed(&cache, &out)?);
            if needs_full {
                let stem = Path::new(&main).file_stem().unwrap().to_string_lossy();
                let aux_path = out.join(format!("{stem}.aux"));
                let aux = fs::read_to_string(&aux_path).unwrap_or_default();
                if aux.contains("\\bibdata") {
                    let signature = bibliography_signature(project, &out)?;
                    let bbl_path = out.join(format!("{stem}.bbl"));
                    let previous = fs::read(resources.join("bibliography.json"))
                        .ok()
                        .and_then(|b| serde_json::from_slice::<(String, String)>(&b).ok());
                    let unchanged = previous.is_some_and(|(key, digest)| {
                        key == signature
                            && fs::read(&bbl_path).is_ok_and(|b| crate::content_hash(&b) == digest)
                    });
                    if !unchanged {
                        let (biblog, ok) = self.execute(
                            &workspace,
                            &crate::engine::binary(&self.bundle.path(), "bibtex"),
                            &[stem.to_string()],
                            cancel,
                            start,
                        )?;
                        if ok {
                            if let Ok(bbl) = fs::read(&bbl_path) {
                                atomic_write(
                                    &resources.join("bibliography.json"),
                                    &serde_json::to_vec(&(
                                        signature.clone(),
                                        crate::content_hash(&bbl),
                                    ))?,
                                )?;
                            }
                        }
                        if !ok && attempt < 8 {
                            let missing = missing_files(&biblog);
                            if !missing.is_empty()
                                && self
                                    .bundle
                                    .hydrate_many_with_progress(&missing, cancel, progress)
                                    .unwrap_or(false)
                            {
                                continue;
                            }
                        }
                        if !ok {
                            first.diagnostics.push(Diagnostic {
                                severity: Severity::Error,
                                file: project.main_file.clone(),
                                line: 0,
                                excerpt: compiler_excerpt(&biblog),
                                message: format!(
                                    "Bibliography could not be built: {}",
                                    biblog
                                        .lines()
                                        .find(|l| l.contains("couldn't") || l.contains("error"))
                                        .unwrap_or("check your bibliography files")
                                ),
                            });
                        }
                    }
                } else if out.join(format!("{stem}.bcf")).exists() {
                    first.diagnostics.push(Diagnostic {
                        severity: Severity::Error,
                        file: project.main_file.clone(),
                        line: 0,
                        excerpt: None,
                        message: "Biber is not supported yet. Use biblatex with backend=bibtex."
                            .into(),
                    });
                }
                if first
                    .diagnostics
                    .iter()
                    .any(|d| d.severity == Severity::Error)
                {
                    first.final_pass = true;
                    result = Some(first);
                } else {
                    let mut settled = first;
                    for _ in 1..4 {
                        let previous = auxiliary_signature(&out)?;
                        let (console, success) = self.run(&workspace, &main, cancel, start)?;
                        settled = self.output(&out, project, &main, &console, success, start)?;
                        if !success || previous == auxiliary_signature(&out)? {
                            break;
                        }
                    }
                    settled.final_pass = true;
                    result = Some(settled);
                }
            } else {
                first.final_pass = true;
                result = Some(first);
            }
            break;
        }
        cancel.check()?;
        let result = result.context("No compilation result")?;
        self.update_map(project, &result, &input)?;
        if !result
            .diagnostics
            .iter()
            .any(|d| d.severity == Severity::Error)
        {
            for name in intermediate_files(&cache)? {
                fs::remove_file(cache.join(name))?;
            }
            copy_intermediates(&out, &cache)?;
            atomic_write(&cache.join("aux-key"), aux_key.as_bytes())?;
            atomic_write(
                &cache.join("toolchain"),
                crate::bundle::toolchain_id().as_bytes(),
            )?;
        }
        if let Some(pdf) = result.pdf.as_ref().filter(|_| {
            !result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error)
        }) {
            fs::create_dir_all(pdf_cache)?;
            atomic_write(
                &pdf_cache.join("engine"),
                fs::read(neutral.join("engine"))?.as_slice(),
            )?;
            atomic_write(&pdf_cache.join("aux-key"), aux_key.as_bytes())?;
            atomic_write(&pdf_cache.join("preview.pdf"), pdf)?;
            copy_intermediates(&out, pdf_cache)?;
            if let Some(sync) = &result.synctex {
                atomic_write(&pdf_cache.join("preview.synctex.gz"), sync)?;
            }
            atomic_write(&pdf_cache.join("input"), input.to_string_lossy().as_bytes())?;
            atomic_write(
                &pdf_cache.join("result.json"),
                &serde_json::to_vec(&result)?,
            )?;
            fs::write(pdf_cache.join("used"), [])?;
        }
        fs::write(cache.join("used"), [])?;
        prune(&self.root.join("projects"), 500 * 1024 * 1024)?;
        if result.pdf.is_some()
            && !result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error)
        {
            self.schedule_preamble(
                &project.main_file,
                &main,
                temp,
                snapshot,
                resources,
                cancel.clone(),
            );
        }
        Ok(result)
    }
    fn update_map(&self, project: &Project, result: &CompileOutput, input: &Path) -> Result<()> {
        // A failed compile keeps the displayed PDF and its map. Every new PDF
        // replaces both together, even when its SyncTeX is absent or unusable.
        if result.pdf.is_none()
            || result
                .diagnostics
                .iter()
                .any(|d| d.severity == Severity::Error)
        {
            return Ok(());
        }
        let files = project.files.keys().cloned().collect::<Vec<_>>();
        let map = result
            .synctex
            .as_ref()
            .and_then(|bytes| SyncTex::parse_gzip_with_root(bytes, &files, Some(input)).ok())
            .filter(|map| files.iter().any(|file| map.forward(file, 1).is_some()));
        let mut maps = self.maps.lock().unwrap();
        if let Some(map) = map {
            if maps.len() >= 32 && !maps.contains_key(&project.id) {
                maps.clear();
            }
            maps.insert(project.id.clone(), map);
        } else {
            maps.remove(&project.id);
        }
        Ok(())
    }
    pub fn forward(&self, id: &str, file: &str, line: u32) -> Option<crate::SyncPoint> {
        self.maps.lock().unwrap().get(id)?.forward(file, line)
    }
    pub fn inverse(&self, id: &str, page: u32, x: f64, y: f64) -> Option<crate::SourceLocation> {
        self.maps.lock().unwrap().get(id)?.inverse(page, x, y)
    }
    fn schedule_preamble(
        &self,
        original_main: &str,
        main: &str,
        temp: tempfile::TempDir,
        snapshot: Option<tempfile::TempDir>,
        resources: PathBuf,
        cancel: Cancellation,
    ) {
        if original_main != main {
            return;
        }
        let input = if let Some(snapshot) = snapshot.as_ref() {
            let Ok(path) = fs::canonicalize(snapshot.path()) else {
                return;
            };
            path
        } else {
            temp.path().join("project")
        };
        let engine = fs::read_to_string(temp.path().join("neutral/engine")).unwrap_or_default();
        let Ok(Some(signature)) = crate::preamble::signature(&input, main, &engine) else {
            return;
        };
        if crate::preamble::failed(&resources, &input, &self.bundle.path(), main, &engine)
            .unwrap_or(false)
            || crate::preamble::valid(&resources, &input, &self.bundle.path(), main, &engine)
                .unwrap_or(false)
        {
            return;
        }
        let mut compiler = Compiler::with_resources(
            self.root.clone(),
            self.engine.clone(),
            BundleStore::new(
                self.bundle.path().parent().unwrap().into(),
                crate::BUNDLE_URL.into(),
            ),
        );
        compiler.low_priority = true;
        let main = main.to_string();
        let background_cancel = cancel.child();
        let token = background_cancel.clone();
        let worker = std::thread::spawn(move || {
            let _snapshot = snapshot;
            let result = (|| -> Result<()> {
                token.check()?;
                let out = temp.path().join("dump");
                fs::create_dir_all(&out)?;
                let workspace = Workspace {
                    instant: None,
                    input: &input,
                    out: &out,
                    neutral: &temp.path().join("neutral"),
                    cache: &resources,
                };
                let format = if engine == "pdftex" {
                    "pdflatex"
                } else {
                    "xelatex"
                };
                let stem = Path::new(&main).file_stem().unwrap().to_string_lossy();
                let args = vec![
                    "-ini".into(),
                    "-no-shell-escape".into(),
                    "-no-parse-first-line".into(),
                    "-interaction=nonstopmode".into(),
                    "-halt-on-error".into(),
                    "-file-line-error".into(),
                    "-recorder".into(),
                    format!("-progname={format}"),
                    format!("-jobname={stem}"),
                    format!("-output-directory={}", sandbox_out(&out)),
                    format!("&{format}"),
                    format!(
                        r"\let\memnoterDump\dump\def\dump{{\immediate\write16{{MEMNOTER_DUMP_LINE:\the\inputlineno}}\memnoterDump}}\csname @@input\endcsname mylatexformat.ltx ./{}",
                        main
                    ),
                ];
                let (dump_log, success) = compiler.execute(
                    &workspace,
                    &crate::engine::binary(&compiler.bundle.path(), &engine),
                    &args,
                    &token,
                    Instant::now(),
                )?;
                let expected = crate::preamble::dump_line(&fs::read_to_string(input.join(&main))?);
                let actual = dump_log.lines().find_map(|line| {
                    line.strip_prefix("MEMNOTER_DUMP_LINE:")?
                        .trim()
                        .parse::<usize>()
                        .ok()
                });
                if !success || expected != actual {
                    atomic_write(&resources.join("preamble.log"), dump_log.as_bytes())?;
                    bail!("Preamble cache unavailable");
                }
                if let Ok(fls) = fs::read(out.join(format!("{stem}.fls"))) {
                    atomic_write(&resources.join("preamble.fls"), &fls)?;
                }
                let state = crate::preamble::record(
                    &input,
                    &compiler.bundle.path(),
                    &out,
                    &main,
                    signature.clone(),
                    &token,
                )?;
                token.check()?;
                atomic_write(
                    &resources.join("preamble.fmt"),
                    &fs::read(out.join(format!("{stem}.fmt")))?,
                )?;
                atomic_write(
                    &resources.join("preamble.json"),
                    &serde_json::to_vec(&state)?,
                )?;
                Ok(())
            })();
            if result.is_err() && !token.is_cancelled() {
                if let Ok(state) = crate::preamble::failure_state(
                    &input,
                    &compiler.bundle.path(),
                    &temp.path().join("dump"),
                    &main,
                    signature,
                    &token,
                ) {
                    if let Ok(bytes) = serde_json::to_vec(&state) {
                        let _ = atomic_write(&resources.join("preamble.failed"), &bytes);
                    }
                }
            }
        });
        *self.background.lock().unwrap() = Some((background_cancel, worker));
    }
    fn generate_lh_metrics(
        &self,
        names: &[String],
        cancel: &Cancellation,
        start: Instant,
    ) -> Result<bool> {
        let executable = crate::engine::binary(
            &self.bundle.path(),
            if cfg!(windows) { "mf" } else { "mf-nowin" },
        );
        if !executable.is_file() {
            return Ok(false);
        }
        let mut changed = false;
        for name in names.iter().filter(|name| crate::bundle::lh_metric(name)) {
            let target = self
                .bundle
                .path()
                .join("texmf-var/fonts/tfm/public/lh")
                .join(name);
            if target.exists() {
                continue;
            }
            cancel.check()?;
            let temp = tempfile::tempdir_in(&self.root)?;
            let input = temp.path().join("input");
            let out = temp.path().join("output");
            let cache = temp.path().join("cache");
            for p in [&input, &out, &cache] {
                fs::create_dir(p)?;
            }
            let stem = Path::new(name).file_stem().unwrap().to_string_lossy();
            fs::write(input.join(format!("{stem}.mf")), "input fikparm;\n")?;
            let workspace = Workspace {
                instant: None,
                input: &input,
                out: &out,
                neutral: &input,
                cache: &cache,
            };
            let args = vec![
                "-ini".into(),
                "-interaction=nonstopmode".into(),
                "-halt-on-error".into(),
                "-no-parse-first-line".into(),
                format!("-jobname={stem}"),
                format!("-output-directory={}", sandbox_out(&out)),
                format!(
                    r"\input plain; input modes; mode:=ljfour; mode_setup; nonstopmode; input {stem};"
                ),
            ];
            let (log, success) = self.execute(&workspace, &executable, &args, cancel, start)?;
            if !success {
                atomic_write(&self.root.join("font-generation.log"), log.as_bytes())?;
            }
            if success && out.join(name).is_file() {
                fs::create_dir_all(target.parent().unwrap())?;
                atomic_write(&target, &fs::read(out.join(name))?)?;
                changed = true;
            }
        }
        if changed {
            self.bundle.refresh_generated_database()?;
        }
        Ok(changed)
    }
    fn output(
        &self,
        out: &Path,
        project: &Project,
        main: &str,
        console: &str,
        success: bool,
        start: Instant,
    ) -> Result<CompileOutput> {
        let stem = Path::new(main)
            .file_stem()
            .context("Missing main stem")?
            .to_string_lossy();
        let files = project.files.keys().cloned().collect::<Vec<_>>();
        let log = fs::read(out.join(format!("{stem}.log"))).unwrap_or_default();
        let log = String::from_utf8_lossy(&log);
        let mut diagnostics = parse_diagnostics(
            if log.is_empty() { console } else { &log },
            &project.main_file,
            &files,
        );
        if !success && !log.is_empty() && !diagnostics.iter().any(|d| d.severity == Severity::Error)
        {
            diagnostics.extend(
                parse_diagnostics(console, &project.main_file, &files)
                    .into_iter()
                    .filter(|d| d.severity == Severity::Error),
            );
        }
        let sources = project
            .files
            .iter()
            .filter(|(name, _)| name.ends_with(".tex"))
            .filter_map(|(name, hash)| {
                fs::read_to_string(self.root.join("blobs").join(hash))
                    .ok()
                    .map(|source| (name.clone(), source))
            })
            .collect();
        crate::diagnostics::locate_incomplete(&mut diagnostics, &sources);
        if !success && !diagnostics.iter().any(|d| d.severity == Severity::Error) {
            let excerpt = compiler_excerpt(console).or_else(|| compiler_excerpt(&log));
            let message = excerpt
                .as_deref()
                .and_then(|text| {
                    text.lines().find(|line| {
                        let lower = line.to_ascii_lowercase();
                        ["error", "fatal", "failed", "can't", "cannot", "not found"]
                            .iter()
                            .any(|word| lower.contains(word))
                    })
                })
                .map(str::to_owned)
                .unwrap_or_else(|| {
                    if console.lines().any(|line| line == "MEMNOTER_ENGINE_CRASH") {
                        "The LaTeX engine crashed".into()
                    } else {
                        "LaTeX could not complete this document".into()
                    }
                });
            diagnostics.push(Diagnostic {
                severity: Severity::Error,
                file: project.main_file.clone(),
                line: 0,
                message,
                excerpt,
            });
        }
        diagnostics.sort();
        diagnostics.dedup();
        Ok(CompileOutput {
            pdf: read_limited(&out.join(format!("{stem}.pdf")))?,
            synctex: read_limited(&out.join(format!("{stem}.synctex.gz")))?,
            diagnostics,
            ms: start.elapsed().as_millis() as u64,
            sandboxed: true,
            final_pass: false,
            instant: false,
            instant_disabled: false,
        })
    }
    fn sandbox_probe(&self) -> Result<bool> {
        let temp = tempfile::tempdir()?;
        let resources = self.root.join("engine-cache");
        fs::create_dir_all(&resources)?;
        let mut cmd = self.command(
            &Workspace {
                instant: None,
                input: temp.path(),
                out: temp.path(),
                neutral: temp.path(),
                cache: &resources,
            },
            &self.engine,
        )?;
        Ok(cmd
            .arg("--help")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()?
            .success())
    }
    fn run(
        &self,
        workspace: &Workspace<'_>,
        main: &str,
        cancel: &Cancellation,
        start: Instant,
    ) -> Result<(String, bool)> {
        let choice = fs::read_to_string(workspace.neutral.join("engine"))?;
        let engine = choice.trim();
        let executable = if engine == "pdftex" {
            self.engine.clone()
        } else {
            crate::engine::binary(&self.bundle.path(), engine)
        };
        let format = if engine == "pdftex" {
            "pdflatex"
        } else {
            "xelatex"
        };
        let mut args = vec![
            format!("-progname={format}"),
            format!("-fmt={format}"),
            "-no-shell-escape".into(),
            "-no-parse-first-line".into(),
            "-interaction=nonstopmode".into(),
            "-file-line-error".into(),
            "-synctex=1".into(),
            "-recorder".into(),
            format!("-output-directory={}", sandbox_out(workspace.out)),
        ];
        if engine == "xetex" {
            args.push("-no-pdf".into());
        }
        // Every pass re-enters the body and reads the current auxiliaries.
        // Reuse the validated preamble for convergence as well as the preview.
        let cached = crate::preamble::valid(
            workspace.cache,
            workspace.input,
            &self.bundle.path(),
            main,
            engine,
        )?;
        if cached {
            args[1] = "-fmt=preamble".into();
        }
        args.push(format!("./{main}"));
        let (mut log, mut success) = self.execute(workspace, &executable, &args, cancel, start)?;
        if cached && !success {
            let files = fs::read_dir(workspace.input)?
                .filter_map(Result::ok)
                .filter_map(|entry| {
                    entry
                        .path()
                        .strip_prefix(workspace.input)
                        .ok()
                        .map(|path| path.to_string_lossy().into_owned())
                })
                .collect::<Vec<_>>();
            let cache_errors = parse_diagnostics(&log, main, &files)
                .into_iter()
                .filter(|d| d.severity == Severity::Error)
                .map(|d| (d.file, d.line, d.message))
                .collect::<Vec<_>>();
            args[1] = format!("-fmt={format}");
            let (normal_log, normal_success) =
                self.execute(workspace, &executable, &args, cancel, start)?;
            let normal_errors = parse_diagnostics(&normal_log, main, &files)
                .into_iter()
                .filter(|d| d.severity == Severity::Error)
                .map(|d| (d.file, d.line, d.message))
                .collect::<Vec<_>>();
            if normal_success || cache_errors.is_empty() || cache_errors != normal_errors {
                if let Ok(state) = fs::read(workspace.cache.join("preamble.json")) {
                    atomic_write(&workspace.cache.join("preamble.failed"), &state)?;
                }
                let _ = fs::remove_file(workspace.cache.join("preamble.json"));
            }
            (log, success) = (normal_log, normal_success);
        }
        if success && engine == "xetex" {
            let stem = Path::new(main).file_stem().unwrap().to_string_lossy();
            let base = sandbox_out(workspace.out);
            let (driver_log, driver_ok) = self.execute(
                workspace,
                &crate::engine::binary(&self.bundle.path(), "xdvipdfmx"),
                &[
                    "-q".into(),
                    "-o".into(),
                    format!("{base}/{stem}.pdf"),
                    format!("{base}/{stem}.xdv"),
                ],
                cancel,
                start,
            )?;
            log.push_str(&driver_log);
            success = driver_ok;
        }
        Ok((log, success))
    }
    fn execute(
        &self,
        workspace: &Workspace<'_>,
        executable: &Path,
        args: &[String],
        cancel: &Cancellation,
        start: Instant,
    ) -> Result<(String, bool)> {
        let Workspace {
            input, out, cache, ..
        } = workspace;
        let mut cmd = self.command(workspace, executable)?;
        cmd.args(args);
        #[cfg(target_os = "macos")]
        let mut cmd = supervisor(&cmd);
        #[cfg(target_os = "macos")]
        cmd.stdin(Stdio::piped());
        #[cfg(not(target_os = "macos"))]
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
            unsafe {
                let low_priority = self.low_priority;
                cmd.pre_exec(move || {
                    if low_priority {
                        libc::nice(10);
                    }
                    let core = libc::rlimit {
                        rlim_cur: 0,
                        rlim_max: 0,
                    };
                    libc::setrlimit(libc::RLIMIT_CORE, &core);
                    let file = libc::rlimit {
                        rlim_cur: LIMIT,
                        rlim_max: LIMIT,
                    };
                    if libc::setrlimit(libc::RLIMIT_FSIZE, &file) != 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    let memory = libc::rlimit {
                        rlim_cur: 2 * 1024 * 1024 * 1024,
                        rlim_max: 2 * 1024 * 1024 * 1024,
                    };
                    #[cfg(target_os = "linux")]
                    if libc::setrlimit(libc::RLIMIT_AS, &memory) != 0 {
                        return Err(std::io::Error::last_os_error());
                    }
                    let _ = memory;
                    Ok(())
                });
            }
        }
        // Never return before reaping: a new request holds the same gate and cannot race writers.
        let mut child = cmd.spawn().context("Start sandboxed TeX Live program")?;
        // The writer lives only in the app. EOF also reaches the supervisor if
        // the app is SIGKILLed, so no in-sandbox fork or parent-death API is needed.
        let mut lifeline = child.stdin.take();
        #[cfg(not(target_os = "macos"))]
        let pid = child.id();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let a = std::thread::spawn(move || drain(stdout));
        let b = std::thread::spawn(move || drain(stderr));
        let mut stopped = None;
        let status = loop {
            if let Some(pending) = workspace.instant {
                pending.deliver(self);
            }
            let oversized =
                dir_size(out) > 500 * 1024 * 1024 || dir_size(cache) > 500 * 1024 * 1024;
            if cancel.is_cancelled() || start.elapsed() > Duration::from_secs(60) || oversized {
                #[cfg(target_os = "linux")]
                let descendants = descendant_pids(pid);
                #[cfg(target_os = "macos")]
                drop(lifeline.take());
                #[cfg(all(unix, not(target_os = "macos")))]
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
                #[cfg(not(target_os = "macos"))]
                let _ = child.kill();
                stopped = Some(if oversized {
                    "LaTeX intermediate files exceed 500 MB"
                } else if start.elapsed() > Duration::from_secs(60) {
                    "Compilation exceeded 60 seconds"
                } else {
                    "Compilation cancelled"
                });
                let status = child.wait()?;
                #[cfg(target_os = "linux")]
                {
                    let deadline = Instant::now() + Duration::from_secs(1);
                    while descendants
                        .iter()
                        .any(|pid| Path::new(&format!("/proc/{pid}")).exists())
                    {
                        if Instant::now() >= deadline {
                            bail!("Cancelled sandbox processes have not exited");
                        }
                        std::thread::sleep(Duration::from_millis(2));
                    }
                }
                break status;
            }
            if let Some(status) = child.try_wait()? {
                break status;
            }
            std::thread::sleep(Duration::from_millis(if workspace.instant.is_some() {
                2
            } else {
                10
            }));
        };
        drop(lifeline.take());
        let stdout = a.join().unwrap_or_default();
        let stderr = b.join().unwrap_or_default();
        if let Some(reason) = stopped {
            bail!(reason);
        }
        Ok((
            format!(
                "{}\n{}\n{}",
                String::from_utf8_lossy(&stdout),
                String::from_utf8_lossy(&stderr)
                    .replace(&format!("{}/", input.display()), "/project/"),
                if status.code().is_none_or(|code| (128..160).contains(&code)) {
                    "MEMNOTER_ENGINE_CRASH"
                } else {
                    ""
                }
            ),
            status.success(),
        ))
    }
    fn command(&self, workspace: &Workspace<'_>, executable: &Path) -> Result<Command> {
        let Workspace {
            input,
            out,
            neutral,
            cache,
            ..
        } = workspace;
        #[cfg(target_os = "linux")]
        {
            let bwrap = if Path::new("/usr/bin/bwrap").exists() {
                "/usr/bin/bwrap"
            } else {
                "/bin/bwrap"
            };
            let mut cmd = Command::new(bwrap);
            cmd.args([
                "--unshare-all",
                "--die-with-parent",
                "--new-session",
                "--ro-bind",
            ])
            .arg(self.bundle.path())
            .arg("/toolchain")
            .arg("--ro-bind")
            .arg(input)
            .arg("/project")
            .arg("--bind")
            .arg(out)
            .arg("/output")
            .arg("--bind")
            .arg(cache)
            .arg("/cache")
            .args([
                "--dir",
                "/neutral",
                "--chdir",
                "/project",
                "--proc",
                "/proc",
                "--dev",
                "/dev",
                "--tmpfs",
                "/tmp",
                "--setenv",
                "HOME",
                "/tmp",
                "--setenv",
                "TEXMFCNF",
                "/toolchain:/toolchain/texmf-dist/web2c",
                "--setenv",
                "TEXMFROOT",
                "/toolchain",
                "--setenv",
                "TEXINPUTS",
                "/toolchain/texmf-dist/tex/latex/mylatexformat:.:/output:",
                "--setenv",
                "BIBINPUTS",
                "/project:/output:",
                "--setenv",
                "BSTINPUTS",
                "/project:",
                "--setenv",
                "TEXFORMATS",
                "/cache:/toolchain/texmf-var/web2c//",
                "--setenv",
                "TEXMFOUTPUT",
                "/output",
                "--setenv",
                "max_print_line",
                "1000",
                "--setenv",
                "openout_any",
                "p",
                "--setenv",
                "openin_any",
                "p",
                "--setenv",
                "MKTEXFMT",
                "0",
                "--setenv",
                "MKTEXPK",
                "0",
                "--setenv",
                "MKTEXTFM",
                "0",
                "--setenv",
                "MKTEXMF",
                "0",
                "--setenv",
                "PATH",
                "/empty",
            ]);
            for path in ["/usr/lib", "/lib", "/lib64"] {
                if Path::new(path).exists() {
                    cmd.args(["--ro-bind", path, path]);
                }
            }
            let relative = executable
                .strip_prefix(self.bundle.path())
                .context("Engine must belong to the installed toolchain")?;
            if executable.file_stem().is_some_and(|p| p == "bibtex") {
                cmd.args(["--chdir", "/output"]);
            }
            cmd.arg(Path::new("/toolchain").join(relative));
            cmd.env_clear().current_dir(neutral);
            Ok(cmd)
        }
        #[cfg(target_os = "macos")]
        {
            let tmp = out.join("tmp");
            fs::create_dir_all(&tmp)?;
            let q = |p: &Path| {
                serde_json::to_string(
                    &fs::canonicalize(p)
                        .unwrap_or_else(|_| p.to_path_buf())
                        .to_string_lossy(),
                )
                .unwrap()
            };
            // dyld opens the root directory while locating its shared cache on macOS 27.
            // Grant that directory alone, never its descendants.
            let profile = format!(
                r#"(version 1)
                (deny default)
                (allow file-read-metadata)
                (allow process-exec (literal {}))
                (allow sysctl-read)
                (allow file-read*
                    (literal "/") (literal {})
                    (subpath "/System/Library") (subpath "/usr/lib") (subpath "/dev")
                    (literal {}) (subpath {})
                    (subpath {}) (subpath {}) (subpath {}))
                (allow file-write* (subpath {}) (subpath {}))"#,
                q(executable),
                q(neutral),
                q(executable),
                q(&self.bundle.path()),
                q(input),
                q(out),
                q(cache),
                q(out),
                q(cache)
            );
            let mut cmd = Command::new("/usr/bin/sandbox-exec");
            cmd.args(["-p", &profile])
                .arg(executable)
                .env_clear()
                .env("PATH", "/empty")
                .env("HOME", neutral)
                .env("TMPDIR", &tmp)
                .env(
                    "TEXMFCNF",
                    format!(
                        "{}:{}",
                        self.bundle.path().display(),
                        self.bundle.path().join("texmf-dist/web2c").display()
                    ),
                )
                .env("TEXMFROOT", self.bundle.path())
                .env(
                    "TEXINPUTS",
                    format!(
                        "{}/texmf-dist/tex/latex/mylatexformat:.:{}:",
                        self.bundle.path().display(),
                        out.display()
                    ),
                )
                .env(
                    "BIBINPUTS",
                    format!("{}:{}:", input.display(), out.display()),
                )
                .env("BSTINPUTS", format!("{}:", input.display()))
                .env(
                    "TEXFORMATS",
                    format!(
                        "{}:{}/texmf-var/web2c//",
                        cache.display(),
                        self.bundle.path().display()
                    ),
                )
                .env("TEXMFOUTPUT", out)
                .env("max_print_line", "1000")
                .env("openout_any", "p")
                .env("openin_any", "p")
                .env("MKTEXFMT", "0")
                .env("MKTEXPK", "0")
                .env("MKTEXTFM", "0")
                .env("MKTEXMF", "0")
                .current_dir(if executable.file_stem().is_some_and(|p| p == "bibtex") {
                    out
                } else {
                    input
                });
            Ok(cmd)
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        {
            let _ = (input, out, neutral, cache);
            bail!("No working sandbox on this platform");
        }
    }
}

#[cfg(target_os = "macos")]
fn supervisor(command: &Command) -> Command {
    // The supervisor stays outside Seatbelt; only the engine receives the
    // profile, which denies fork. It waits for and reaps that sole child.
    const SCRIPT: &str = r#"
exec 3<&0
"$@" </dev/null 3<&- &
engine=$!
(read ignored <&3; kill -KILL "$engine" 2>/dev/null) <&3 >/dev/null 2>&1 &
watchdog=$!
exec 3<&-
wait "$engine"
result=$?
kill "$watchdog" 2>/dev/null
wait "$watchdog" 2>/dev/null
exit "$result"
"#;
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", SCRIPT, "memnoter-latex-supervisor"])
        .arg(command.get_program())
        .args(command.get_args())
        .env_clear();
    for (key, value) in command.get_envs() {
        if let Some(value) = value {
            cmd.env(key, value);
        }
    }
    if let Some(dir) = command.get_current_dir() {
        cmd.current_dir(dir);
    }
    cmd
}
fn check_hash(hash: &str) -> Result<()> {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        bail!("Invalid content hash");
    }
    Ok(())
}
pub fn validate_project(project: &Project) -> Result<()> {
    validate_name(&project.main_file)?;
    if !project.files.contains_key(&project.main_file) {
        bail!("Main file is missing");
    }
    if project.files.len() > 4096 || project.id.len() > 256 {
        bail!("Project exceeds limits");
    }
    let mut paths = BTreeSet::new();
    let mut components = BTreeMap::new();
    for name in project.files.keys() {
        validate_name(name)?;
        let normalized: String = name.nfc().collect();
        let mut prefix = String::new();
        for part in normalized.split('/') {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(part);
            let key = prefix.to_lowercase();
            if let Some(previous) = components.insert(key, prefix.clone()) {
                if previous != prefix {
                    bail!("Case-colliding project paths");
                }
            }
        }
        let folded: String = name.nfc().flat_map(char::to_lowercase).collect();
        if !paths.insert(folded) {
            bail!("Case-colliding project paths");
        }
    }
    for name in &paths {
        let mut parent = Path::new(name).parent();
        while let Some(p) = parent {
            if paths.contains(&p.to_string_lossy().to_string()) {
                bail!("File overlaps a project folder");
            }
            parent = p.parent();
        }
    }
    Ok(())
}
fn compiler_excerpt(output: &str) -> Option<String> {
    let mut lines = output
        .lines()
        .rev()
        .map(str::trim)
        .filter(|line| !line.is_empty() && *line != "MEMNOTER_ENGINE_CRASH")
        .take(8)
        .map(|line| line.chars().take(1000).collect::<String>())
        .collect::<Vec<_>>();
    lines.reverse();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

fn drain(mut pipe: impl Read) -> Vec<u8> {
    let mut result = Vec::new();
    let mut buf = [0; 8192];
    let mut truncated = false;
    loop {
        match pipe.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if result.len() < 4 * 1024 * 1024 {
                    result.extend_from_slice(&buf[..n]);
                } else {
                    truncated = true;
                }
            }
        }
    }
    if truncated {
        result.extend_from_slice(
            b"\nerror: LaTeX produced too many messages. Some diagnostics were omitted.\n",
        );
    }
    result
}
fn read_limited(path: &Path) -> Result<Option<Vec<u8>>> {
    match fs::File::open(path) {
        Ok(file) => {
            if file.metadata()?.len() > LIMIT {
                bail!("LaTeX output exceeds 100 MB");
            }
            let mut bytes = Vec::new();
            file.take(LIMIT + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > LIMIT {
                bail!("LaTeX output exceeds 100 MB");
            }
            Ok(Some(bytes))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
fn intermediate(path: &Path) -> bool {
    if path
        .file_name()
        .is_some_and(|n| n.to_string_lossy().ends_with(".run.xml"))
    {
        return true;
    }
    path.extension().and_then(|s| s.to_str()).is_some_and(|e| {
        [
            "aux", "toc", "out", "bbl", "bcf", "run.xml", "nav", "snm", "vrb",
        ]
        .contains(&e)
    })
}
fn intermediate_files(root: &Path) -> Result<Vec<PathBuf>> {
    fn visit(root: &Path, dir: &Path, names: &mut Vec<PathBuf>) -> Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                visit(root, &entry.path(), names)?;
            } else if entry.file_type()?.is_file() && intermediate(&entry.path()) {
                names.push(entry.path().strip_prefix(root)?.to_path_buf());
            }
        }
        Ok(())
    }
    let mut names = Vec::new();
    visit(root, root, &mut names)?;
    names.sort();
    Ok(names)
}
fn copy_intermediates(from: &Path, to: &Path) -> Result<()> {
    for name in intermediate_files(from)? {
        let dest = to.join(&name);
        fs::create_dir_all(dest.parent().unwrap())?;
        fs::copy(from.join(name), dest)?;
    }
    Ok(())
}
fn references_changed(cache: &Path, out: &Path) -> Result<bool> {
    for name in intermediate_files(out)? {
        if fs::read(out.join(&name)).ok() != fs::read(cache.join(name)).ok() {
            return Ok(true);
        }
    }
    Ok(false)
}

fn dir_size(path: &Path) -> u64 {
    if path.is_file() {
        return fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    }
    fs::read_dir(path)
        .map(|i| i.filter_map(Result::ok).map(|e| dir_size(&e.path())).sum())
        .unwrap_or(0)
}
fn prune(root: &Path, cap: u64) -> Result<()> {
    prune_except(root, cap, &BTreeSet::new())
}
fn prune_except(root: &Path, cap: u64, protected: &BTreeSet<String>) -> Result<()> {
    if !root.exists() {
        return Ok(());
    }
    let mut entries = fs::read_dir(root)?
        .filter_map(Result::ok)
        .map(|e| {
            let p = e.path();
            let size = dir_size(&p);
            let stamp = fs::metadata(if p.is_dir() {
                p.join("used")
            } else {
                p.clone()
            })
            .and_then(|m| m.modified())
            .ok();
            (stamp, p, size)
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|e| e.0);
    let mut total: u64 = entries.iter().map(|e| e.2).sum();
    for (_, path, size) in entries {
        if total <= cap {
            break;
        }
        if path
            .file_name()
            .is_some_and(|name| protected.contains(&name.to_string_lossy().into_owned()))
        {
            continue;
        }
        if path.is_dir() {
            fs::remove_dir_all(path)?
        } else {
            fs::remove_file(path)?
        }
        total -= size;
    }
    if total > cap {
        bail!("Cache is full of blobs used by active compiles");
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn descendant_pids(pid: u32) -> Vec<u32> {
    let mut pending = vec![pid];
    let mut i = 0;
    while i < pending.len() {
        let pid = pending[i];
        if let Ok(children) = fs::read_to_string(format!("/proc/{pid}/task/{pid}/children")) {
            for child in children
                .split_whitespace()
                .filter_map(|s| s.parse::<u32>().ok())
            {
                if !pending.contains(&child) {
                    pending.push(child);
                }
            }
        }
        i += 1;
    }
    pending.remove(0);
    pending
}

fn sandbox_out(out: &Path) -> String {
    if cfg!(target_os = "linux") {
        "/output".into()
    } else {
        out.to_string_lossy().into_owned()
    }
}
fn select_engine(source: &str) -> Result<&'static str> {
    let directive = regex::Regex::new(r"(?im)^\s*%\s*!tex\s+program\s*=\s*([a-z]+)").unwrap();
    if let Some(c) = directive.captures(source) {
        return match c[1].to_ascii_lowercase().as_str() {
            "pdflatex" | "pdftex" => Ok("pdftex"),
            "xelatex" | "xetex" => Ok("xetex"),
            "lualatex" | "luatex" => bail!("LuaLaTeX is not supported. Use pdfLaTeX or XeLaTeX."),
            _ => bail!("This TeX engine is not supported. Use pdfLaTeX or XeLaTeX."),
        };
    }
    let mut clean = String::with_capacity(source.len());
    for line in source.lines() {
        let mut escaped = false;
        let end = line
            .char_indices()
            .find_map(|(index, c)| {
                if c == '%' && !escaped {
                    return Some(index);
                }
                escaped = c == '\\' && !escaped;
                None
            })
            .unwrap_or(line.len());
        clean.push_str(&line[..end]);
        clean.push('\n');
    }
    let packages =
        regex::Regex::new(r"\\(?:usepackage|RequirePackage)\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}")
            .unwrap();
    let preamble = clean.split("\\begin{document}").next().unwrap_or(&clean);
    if packages.captures_iter(preamble).any(|c| {
        c[1].split(',').any(|p| {
            matches!(
                p.trim(),
                "fontspec"
                    | "unicode-math"
                    | "polyglossia"
                    | "xeCJK"
                    | "xunicode"
                    | "xltxtra"
                    | "fontawesome5"
            )
        })
    }) {
        Ok("xetex")
    } else {
        Ok("pdftex")
    }
}

fn auxiliary_context(project: &Project, source: &[u8]) -> Result<String> {
    let boundary = b"\\begin{document}";
    let end = source
        .windows(boundary.len())
        .position(|bytes| bytes == boundary)
        .unwrap_or(source.len());
    // Preserve existing UTF-8 cache keys; legacy encodings need a byte-exact
    // key so two different high bytes cannot collapse to the same replacement.
    let preamble = match std::str::from_utf8(&source[..end]) {
        Ok(text) => serde_json::Value::String(text.into()),
        Err(_) => serde_json::to_value(&source[..end])?,
    };
    let configuration = project
        .files
        .iter()
        .filter(|(name, _)| {
            matches!(
                Path::new(name).extension().and_then(|e| e.to_str()),
                Some("sty" | "cls" | "cfg" | "def" | "fd")
            )
        })
        .collect::<Vec<_>>();
    Ok(crate::content_hash(&serde_json::to_vec(&(
        crate::bundle::toolchain_id(),
        &project.main_file,
        preamble,
        configuration,
    ))?))
}
fn auxiliary_signature(out: &Path) -> Result<String> {
    let mut data = BTreeMap::new();
    for name in intermediate_files(out)? {
        data.insert(
            name.to_string_lossy().into_owned(),
            crate::content_hash(&fs::read(out.join(name))?),
        );
    }
    Ok(crate::content_hash(&serde_json::to_vec(&data)?))
}

impl Drop for Compiler {
    fn drop(&mut self) {
        self.stop_background();
        #[cfg(target_os = "macos")]
        self.instant.shutdown();
    }
}

fn bibliography_signature(project: &Project, out: &Path) -> Result<String> {
    let mut data = project
        .files
        .iter()
        .filter(|(name, _)| name.ends_with(".bib") || name.ends_with(".bst"))
        .map(|(name, hash)| (name.clone(), hash.clone()))
        .collect::<BTreeMap<_, _>>();
    fn visit(root: &Path, dir: &Path, data: &mut BTreeMap<String, String>) -> Result<()> {
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            if entry.file_type()?.is_dir() {
                visit(root, &entry.path(), data)?;
            } else if entry.path().extension().is_some_and(|e| e == "aux") {
                let text = fs::read_to_string(entry.path())?;
                let relevant = text
                    .lines()
                    .filter(|line| {
                        ["\\citation", "\\bibdata", "\\bibstyle", "\\abx@aux"]
                            .iter()
                            .any(|prefix| line.starts_with(prefix))
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                data.insert(
                    entry
                        .path()
                        .strip_prefix(root)?
                        .to_string_lossy()
                        .into_owned(),
                    crate::content_hash(relevant.as_bytes()),
                );
            }
        }
        Ok(())
    }
    visit(out, out, &mut data)?;
    Ok(crate::content_hash(&serde_json::to_vec(&data)?))
}
