//! Optional, separately downloaded upstream executable. No PhiTeX code is linked or embedded.
use super::{Compiler, Workspace};
use crate::{bundle::atomic_write, Cancellation, Project};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::fd::{AsRawFd, FromRawFd, OwnedFd},
    os::unix::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

#[cfg(not(target_os = "linux"))]
const ARCHIVE_SHA512: &str = "434038d2822124db4bd9615555592386a47b752e83361f75e154ec3e609626534c4d3058eeb820a000e9070ad7d8cdba762fa8a7810e356048f81c4c0ec9f9f8";
#[cfg(not(target_os = "linux"))]
const BINARY_SHA512: &str = "f297db398102594139815e5aa32ccf6838600b7130409d7fbf099e54e6d4ae38a5f344da07c72fcd0c6ddbc97005143cc168c7626ba659c728f595127deda021";
#[cfg(not(target_os = "linux"))]
const URL: &str =
    "https://github.com/accl-kaust/PhiTeX/releases/download/v1.0.5/phitex-aarch64-macos.tar.gz";
#[cfg(target_os = "linux")]
const ARCHIVE_SHA512: &str = "5a552214e637e0c9d33a3534b42d8083282a1ee6ae6bd21d1913ca94735a87ea9b60e646cc88a0e0b525851484251efd2bb61f2a02f6dda80d44a1664b85be27";
#[cfg(target_os = "linux")]
const BINARY_SHA512: &str = "85524276d341d9d6ef156fddf2a3e822ecf9241850d71b2d42b2efea1bcf4acb353339b7ff4f0b903ea2380b8ca796c77473a5d8054dd66d207fd6c68f547f6c";
#[cfg(target_os = "linux")]
const URL: &str =
    "https://github.com/accl-kaust/PhiTeX/releases/download/v1.0.5/phitex-x86_64-linux.tar.gz";
const MEMORY_LIMIT: u64 = 1024 * 1024 * 1024;
const RECYCLE_AT: u64 = 768 * 1024 * 1024;
const RECYCLE_IDLE: Duration = Duration::from_secs(2);
const IDLE: Duration = Duration::from_secs(120);
const EDIT_TIMEOUT: Duration = Duration::from_millis(750);

pub(super) fn enabled() -> bool {
    (cfg!(all(target_os = "macos", target_arch = "aarch64"))
        || cfg!(all(target_os = "linux", target_arch = "x86_64")))
        && std::env::var("MEMNOTER_LATEX_PHITEX").as_deref() != Ok("0")
}
fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha512::digest(bytes))
}
fn install(root: &Path, cancel: &Cancellation) -> Result<PathBuf> {
    let path = root.join("phitex-1.0.5/phitex");
    if fs::read(&path).is_ok_and(|b| digest(&b) == BINARY_SHA512) {
        notices(&path)?;
        return Ok(path);
    }
    let download_cancel = cancel.clone().with_timeout(Duration::from_secs(10));
    let archive =
        crate::download::download(URL, None, 64 * 1024 * 1024, &download_cancel, &|_, _| {})?;
    anyhow::ensure!(
        digest(&archive) == ARCHIVE_SHA512,
        "PhiTeX archive integrity failed"
    );
    let mut tar = tar::Archive::new(flate2::read::GzDecoder::new(archive.as_slice()));
    let mut binary = None;
    for entry in tar.entries()? {
        let entry = entry?;
        if entry.path()?.as_ref() == Path::new("phitex") && entry.header().entry_type().is_file() {
            let mut bytes = Vec::new();
            entry.take(256 * 1024 * 1024).read_to_end(&mut bytes)?;
            anyhow::ensure!(
                digest(&bytes) == BINARY_SHA512,
                "PhiTeX binary integrity failed"
            );
            binary = Some(bytes);
        }
    }
    fs::create_dir_all(path.parent().unwrap())?;
    atomic_write(&path, &binary.context("Missing PhiTeX executable")?)?;
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
    notices(&path)?;
    Ok(path)
}

fn notices(path: &Path) -> Result<()> {
    for (name, bytes) in [
        (
            "NOTICE.txt",
            include_bytes!("../PHITEX-NOTICE.txt").as_slice(),
        ),
        ("LICENSE", include_bytes!("../PHITEX-LICENSE").as_slice()),
        (
            "GRAPHITE-NOTICE",
            include_bytes!("../PHITEX-GRAPHITE-NOTICE").as_slice(),
        ),
        (
            "GRAPHITE-LICENSE",
            include_bytes!("../PHITEX-GRAPHITE-LICENSE").as_slice(),
        ),
    ] {
        atomic_write(&path.with_file_name(name), bytes)?;
    }
    Ok(())
}

#[derive(Default)]
struct Entry {
    owner: Option<String>,
    disabled: bool,
    request: String,
    session: Option<Session>,
    restarting: Option<Cancellation>,
    restart_attempt: Option<Instant>,
}
type Entries = BTreeMap<String, Arc<Mutex<Entry>>>;
pub(super) struct Pool {
    entries: Arc<Mutex<Entries>>,
    stop: Arc<AtomicBool>,
    worker: Mutex<Option<thread::JoinHandle<()>>>,
}
impl Default for Pool {
    fn default() -> Self {
        let entries = Arc::new(Mutex::new(Entries::new()));
        let weak = Arc::downgrade(&entries);
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        let worker = thread::spawn(move || loop {
            thread::park_timeout(Duration::from_millis(250));
            if stopped.load(Ordering::Acquire) {
                break;
            }
            let Some(entries) = weak.upgrade() else { break };
            let handles = entries
                .lock()
                .unwrap()
                .iter()
                .map(|(id, entry)| (id.clone(), entry.clone()))
                .collect::<Vec<_>>();
            for (id, handle) in handles {
                let mut replacement = None;
                if let Ok(mut entry) = handle.try_lock() {
                    if let Some(session) = entry.session.as_ref() {
                        let memory = session.footprint_bytes();
                        let over =
                            memory.is_none_or(|bytes| bytes > MEMORY_LIMIT) || session.oversized();
                        if over || session.used.elapsed() > IDLE {
                            entry.session.take();
                            if over {
                                entry.disabled = true;
                            }
                        } else if memory.is_some_and(|bytes| bytes >= RECYCLE_AT)
                            && session.used.elapsed() >= RECYCLE_IDLE
                            && entry.restarting.is_none()
                            && entry
                                .restart_attempt
                                .is_none_or(|at| at.elapsed() >= Duration::from_secs(30))
                        {
                            let cancel =
                                Cancellation::default().with_timeout(Duration::from_secs(10));
                            replacement = Some((
                                session.restart.clone(),
                                Project {
                                    id,
                                    main_file: session.main.clone(),
                                    files: session.files.clone(),
                                },
                                session.pid,
                                entry.request.clone(),
                                cancel.clone(),
                            ));
                            entry.restarting = Some(cancel);
                            entry.restart_attempt = Some(Instant::now());
                        }
                    }
                };
                if let Some((resources, project, pid, request, cancel)) = replacement {
                    // Keep the warm engine available. No entry lock is held
                    // while its replacement starts; the next edit cancels this
                    // optional work and continues using the original resident.
                    let next = resources.start(&project, &cancel);
                    let mut entry = handle.lock().unwrap();
                    entry.restarting.take();
                    if !cancel.is_cancelled()
                        && entry.request == request
                        && entry
                            .session
                            .as_ref()
                            .is_some_and(|old| old.pid == pid && old.files == project.files)
                    {
                        if let Ok(next) = next {
                            entry.session = Some(next);
                        }
                    }
                }
            }
        });
        Self {
            entries,
            stop,
            worker: Mutex::new(Some(worker)),
        }
    }
}
impl Pool {
    pub fn request(&self, id: &str, request: &str) {
        let mut entries = self.entries.lock().unwrap();
        let mut entry = entries.entry(id.into()).or_default().lock().unwrap();
        if let Some(cancel) = entry.restarting.take() {
            cancel.cancel();
        }
        entry.restart_attempt = None;
        // The editor instance scopes its opaque request IDs. A new opening can
        // overtake the previous close IPC while preserving the TeX workspace.
        let owner = request.split_once(':').map(|(owner, _)| owner);
        if entry.owner.as_deref() != owner {
            entry.session.take();
            entry.disabled = false;
            entry.owner = owner.map(str::to_owned);
        }
        entry.request = request.into();
    }
    pub fn owns(&self, id: &str, request: &str) -> bool {
        let entry = self.entries.lock().unwrap().get(id).cloned();
        entry.is_some_and(|entry| entry.lock().unwrap().request == request)
    }
    pub fn close(&self, id: &str, request: &str) -> bool {
        let mut entries = self.entries.lock().unwrap();
        if let Some(handle) = entries.get(id).cloned() {
            let mut entry = handle.lock().unwrap();
            if entry.request == request {
                if let Some(cancel) = entry.restarting.take() {
                    cancel.cancel();
                }
                entry.session.take();
                entries.remove(id);
                return true;
            }
        }
        false
    }
    pub fn disable(&self, id: &str, request: &str) {
        let handle = self.entries.lock().unwrap().get(id).cloned();
        if let Some(handle) = handle {
            let mut entry = handle.lock().unwrap();
            if entry.request == request {
                if let Some(cancel) = entry.restarting.take() {
                    cancel.cancel();
                }
                entry.disabled = true;
                entry.session.take();
            }
        }
    }
    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Release);
        let entries = std::mem::take(
            &mut *self
                .entries
                .lock()
                .unwrap_or_else(|poison| poison.into_inner()),
        );
        for entry in entries.values() {
            let mut entry = entry.lock().unwrap_or_else(|poison| poison.into_inner());
            if let Some(cancel) = entry.restarting.take() {
                cancel.cancel();
            }
            entry.session.take();
        }
        if let Some(worker) = self
            .worker
            .lock()
            .unwrap_or_else(|poison| poison.into_inner())
            .take()
        {
            worker.thread().unpark();
            let _ = worker.join();
        }
    }
    pub fn preview(
        &self,
        compiler: &Compiler,
        project: &Project,
        request: &str,
        cancel: &Cancellation,
    ) -> (Option<Vec<u8>>, bool) {
        if !enabled() {
            return (None, false);
        }
        let handle = self
            .entries
            .lock()
            .unwrap()
            .entry(project.id.clone())
            .or_default()
            .clone();
        let mut entry = handle.lock().unwrap();
        entry.request = request.into();
        if entry.disabled {
            return (None, true);
        }
        if fs::read_to_string(
            compiler
                .root
                .join("blobs")
                .join(&project.files[&project.main_file]),
        )
        .ok()
        .is_some_and(|source| super::select_engine(&source).ok() != Some("pdftex"))
        {
            // Engine choice is document state, not a broken resident. A later
            // pdfLaTeX preamble in the same open project is eligible again.
            entry.session.take();
            return (None, true);
        }
        let result = (|| -> Result<Vec<u8>> {
            if let Some(session) = entry.session.as_ref() {
                let changed = project
                    .files
                    .iter()
                    .filter(|(name, hash)| session.files.get(*name) != Some(*hash))
                    .collect::<Vec<_>>();
                // Upstream status has no source revision. Several LSP changes can
                // finish an intermediate build before the complete batch is read;
                // disk notifications can also duplicate a binary update. Start a
                // byte-complete snapshot for those edits instead of showing it.
                let snapshot = session.main != project.main_file
                    || session.files.keys().ne(project.files.keys())
                    || changed.len() > 1
                    || changed.first().is_some_and(|(_, hash)| {
                        fs::read(compiler.root.join("blobs").join(hash))
                            .map_or(true, |bytes| std::str::from_utf8(&bytes).is_err())
                    });
                if snapshot {
                    entry.session.take();
                }
            }
            if entry.session.is_none() {
                let executable = install(&compiler.root, cancel)?;
                prepare_formats(compiler, &executable, cancel)?;
                entry.session = Some(Session::start(compiler, project, &executable, cancel)?);
            }
            entry
                .session
                .as_mut()
                .unwrap()
                .update(compiler, project, cancel)
        })();
        match result {
            Ok(pdf) => (Some(pdf), false),
            Err(error) if error.is::<DocumentError>() => {
                // Incomplete commands are normal while typing. Keep the session so
                // the very first corrected buffer can be incremental again.
                (None, false)
            }
            Err(error) => {
                // Cancellation isn't an engine fault. Every other failure latches until close.
                if !cancel.is_cancelled() {
                    entry.disabled = true;
                }
                entry.session.take();
                if std::env::var_os("MEMNOTER_LATEX_PHITEX_TRACE").is_some() {
                    eprintln!("PhiTeX fallback: {error:#}");
                }
                (None, entry.disabled)
            }
        }
    }
}

fn prepare_formats(compiler: &Compiler, executable: &Path, cancel: &Cancellation) -> Result<()> {
    let formats = compiler.root.join("phitex-1.0.5/trusted-formats");
    if formats.is_dir() && fs::read_dir(&formats)?.next().is_some() {
        return Ok(());
    }
    // Generate in a trusted empty project before any imported sources are read.
    // Never promote a project's writable format cache into another project.
    let source = b"\\documentclass{article}\n\\begin{document}Format seed.\\end{document}\n";
    let hash = crate::content_hash(source);
    compiler.put_blob(&hash, source)?;
    let project = Project {
        id: "format-seed".into(),
        main_file: "main.tex".into(),
        files: BTreeMap::from([("main.tex".into(), hash)]),
    };
    let session = Session::start(compiler, &project, executable, cancel)?;
    let cache = session._work.path().join("cache/formats");
    fs::create_dir_all(&formats)?;
    for f in fs::read_dir(cache)? {
        let f = f?;
        if f.file_type()?.is_file() {
            atomic_write(&formats.join(f.file_name()), &fs::read(f.path())?)?;
        }
    }
    Ok(())
}

#[derive(Debug)]
struct DocumentError;
impl std::fmt::Display for DocumentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("LaTeX document is incomplete")
    }
}
impl std::error::Error for DocumentError {}

#[derive(Clone)]
struct RestartResources {
    root: PathBuf,
    engine: PathBuf,
    bundle: PathBuf,
    executable: PathBuf,
}
impl RestartResources {
    fn start(&self, project: &Project, cancel: &Cancellation) -> Result<Session> {
        let mut compiler = Compiler::with_resources(
            self.root.clone(),
            self.engine.clone(),
            crate::BundleStore::new(self.bundle.clone(), crate::BUNDLE_URL.into()),
        );
        compiler.low_priority = true;
        Session::start(&compiler, project, &self.executable, cancel)
    }
}

struct Session {
    child: Child,
    input: Option<ChildStdin>,
    lifeline: Option<std::fs::File>,
    events: mpsc::Receiver<Value>,
    readers: Vec<thread::JoinHandle<()>>,
    _work: tempfile::TempDir,
    project: PathBuf,
    out: PathBuf,
    main: String,
    files: BTreeMap<String, String>,
    opened: BTreeSet<String>,
    version: i64,
    pid: i32,
    used: Instant,
    cancel: Cancellation,
    deadline: Instant,
    restart: RestartResources,
}
impl Session {
    fn start(
        compiler: &Compiler,
        project: &Project,
        executable: &Path,
        cancel: &Cancellation,
    ) -> Result<Self> {
        let workroot = compiler.root.join("instant-work");
        fs::create_dir_all(&workroot)?;
        let work = tempfile::tempdir_in(workroot)?;
        let input = work.path().join("project");
        let out = work.path().join("output");
        let cache = work.path().join("cache");
        let neutral = work.path().join("neutral");
        for path in [&input, &out, &cache, &neutral] {
            fs::create_dir(path)?;
        }
        let mut total = 0u64;
        for (name, hash) in &project.files {
            cancel.check()?;
            total += fs::metadata(compiler.root.join("blobs").join(hash))?.len();
            anyhow::ensure!(total <= 100 * 1024 * 1024, "Project exceeds size limit");
            let dest = input.join(name);
            fs::create_dir_all(dest.parent().unwrap())?;
            fs::copy(compiler.root.join("blobs").join(hash), dest)?;
        }
        // The config belongs to us, never to an imported project.
        fs::write(
            cache.join("phitex.toml"),
            "files = \"texlive\"\nupdate-check = false\nshell-escape = false\n",
        )?;
        // Share only the installed format, copied to each sandbox's own writable cache.
        let formats = compiler.root.join("phitex-1.0.5/trusted-formats");
        if formats.is_dir() {
            fs::create_dir(cache.join("formats"))?;
            for f in fs::read_dir(&formats)? {
                let f = f?;
                if f.file_type()?.is_file() {
                    fs::copy(f.path(), cache.join("formats").join(f.file_name()))?;
                }
            }
        }
        let workspace = Workspace {
            instant: None,
            input: &input,
            out: &out,
            neutral: &neutral,
            cache: &cache,
        };
        #[cfg(target_os = "macos")]
        let mut command = compiler.command(&workspace, executable)?;
        #[cfg(target_os = "linux")]
        let mut command = linux_command(compiler, &workspace, executable)?;
        #[cfg(target_os = "linux")]
        let (engine_project, engine_out, engine_cache) = (
            PathBuf::from("/project"),
            PathBuf::from("/output"),
            PathBuf::from("/cache"),
        );
        #[cfg(target_os = "macos")]
        let (engine_project, engine_out, engine_cache) =
            (input.clone(), out.clone(), cache.clone());
        command
            .env(
                "PATH",
                compiler
                    .engine
                    .parent()
                    .context("Missing engine directory")?,
            )
            .env("PHITEX_CACHE_DIR", &engine_cache)
            .env("PHITEX_CONFIG", engine_cache.join("phitex.toml"))
            .env("PHITEX_NO_UPDATE_CHECK", "1")
            .env("PHITEX_CACHE_LIMIT", "128MB")
            .args([
                "watch",
                "--lsp",
                "--no-view",
                "--no-open",
                "--write",
                "--idle",
                "0",
                "--engine",
                "pdflatex",
                "-o",
            ])
            .arg(&engine_out)
            .arg(format!("./{}", project.main_file));
        cancel.check()?;
        let (mut child, lifeline) = spawn(&command)?;
        let stdin = child.stdin.take();
        if let Some(input) = stdin.as_ref() {
            let flags = unsafe { libc::fcntl(input.as_raw_fd(), libc::F_GETFL) };
            if flags < 0
                || unsafe {
                    libc::fcntl(input.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK)
                } < 0
            {
                drop(stdin);
                drop(lifeline);
                let _ = child.wait();
                bail!("Make PhiTeX input nonblocking");
            }
        }
        let (tx, events) = mpsc::sync_channel(32);
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let readers = vec![
            thread::spawn(move || {
                let mut input = BufReader::new(stdout);
                loop {
                    let mut line = String::new();
                    if input.read_line(&mut line).ok().is_none_or(|n| n == 0) {
                        break;
                    }
                    let Some(length) = line
                        .trim()
                        .strip_prefix("Content-Length: ")
                        .and_then(|n| n.parse::<usize>().ok())
                    else {
                        break;
                    };
                    if length > 1024 * 1024 {
                        break;
                    }
                    line.clear();
                    if input.read_line(&mut line).is_err() || line != "\r\n" {
                        break;
                    }
                    let mut bytes = vec![0; length];
                    if input.read_exact(&mut bytes).is_err() {
                        break;
                    }
                    let Ok(event): Result<Value, _> = serde_json::from_slice(&bytes) else {
                        break;
                    };
                    if event["method"] != "memnoter/pid"
                        && event["method"] != "phitex/status"
                        && event.get("id").is_none()
                    {
                        continue;
                    }
                    if tx.send(event).is_err() {
                        break;
                    }
                }
            }),
            thread::spawn(move || {
                let mut source = stderr;
                let mut buf = [0; 4096];
                while source.read(&mut buf).is_ok_and(|n| n > 0) {}
            }),
        ];
        let mut session = Self {
            child,
            input: stdin,
            lifeline: Some(lifeline),
            events,
            readers,
            _work: work,
            project: engine_project,
            out,
            main: project.main_file.clone(),
            files: project.files.clone(),
            opened: BTreeSet::new(),
            version: 1,
            pid: 0,
            used: Instant::now(),
            cancel: cancel.clone(),
            deadline: Instant::now() + Duration::from_secs(10),
            restart: RestartResources {
                root: compiler.root.clone(),
                engine: compiler.engine.clone(),
                bundle: compiler.bundle.path().parent().unwrap().into(),
                executable: executable.into(),
            },
        };
        // Fresh format generation is a once-per-install opening cost. Edits have a short limit.
        let deadline = Instant::now() + Duration::from_secs(10);
        session.until(deadline, |e| e["method"] == "memnoter/pid")?;
        session.send(json!({"id":1,"method":"initialize","params":{"rootUri":uri(&session.project),"capabilities":{},"initializationOptions":{"main":project.main_file,"files":"texlive"}}}))?;
        session.until(deadline, |e| e["id"] == 1)?;
        session.send(json!({"method":"initialized","params":{}}))?;
        session.wait_ready(deadline, false)?;
        #[cfg(target_os = "linux")]
        {
            // The supervisor starts bubblewrap. Its monitor is not the resident:
            // stopping that monitor leaves the engine and its LSP pipe running.
            session.pid = super::descendant_pids(session.pid as u32)
                .into_iter()
                .find(|pid| linux_executable(*pid, executable))
                .context("Missing sandboxed PhiTeX process")? as i32;
        }
        Ok(session)
    }
    fn send(&mut self, mut event: Value) -> Result<()> {
        event["jsonrpc"] = json!("2.0");
        let bytes = serde_json::to_vec(&event)?;
        let mut frame = format!("Content-Length: {}\r\n\r\n", bytes.len()).into_bytes();
        frame.extend_from_slice(&bytes);
        let mut written = 0;
        while written < frame.len() {
            self.cancel.check()?;
            anyhow::ensure!(Instant::now() < self.deadline, "PhiTeX input timed out");
            self.check_memory()?;
            let input = self.input.as_mut().context("PhiTeX stopped")?;
            match input.write(&frame[written..]) {
                Ok(0) => bail!("PhiTeX input closed"),
                Ok(n) => written += n,
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2))
                }
                Err(e) => return Err(e.into()),
            }
        }
        Ok(())
    }
    fn oversized(&self) -> bool {
        super::dir_size(&self.out) > 500 * 1024 * 1024
            || super::dir_size(&self._work.path().join("cache")) > 500 * 1024 * 1024
    }
    fn footprint_bytes(&self) -> Option<u64> {
        if self.pid == 0 {
            return Some(0);
        }
        #[cfg(target_os = "macos")]
        unsafe {
            // Footprint includes compressed/swapped pages. RSS alone can fall
            // under memory pressure while the process keeps growing past cap.
            let mut info = std::mem::zeroed::<libc::rusage_info_v2>();
            (libc::proc_pid_rusage(
                self.pid,
                libc::RUSAGE_INFO_V2,
                (&mut info as *mut libc::rusage_info_v2).cast(),
            ) == 0)
                .then_some(info.ri_phys_footprint)
        }
        #[cfg(target_os = "linux")]
        {
            let mut pids = super::descendant_pids(self.pid as u32);
            pids.push(self.pid as u32);
            pids.into_iter().try_fold(0u64, |sum, pid| {
                let text = fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
                let kb = text
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("VmRSS:")
                            .and_then(|v| v.split_whitespace().next()?.parse::<u64>().ok())
                    })
                    .unwrap_or(0);
                Some(sum + kb * 1024)
            })
        }
    }
    fn check_memory(&self) -> Result<()> {
        let bytes = self
            .footprint_bytes()
            .context("PhiTeX memory accounting unavailable")?;
        anyhow::ensure!(
            bytes <= MEMORY_LIMIT,
            "PhiTeX memory limit: {bytes} bytes exceeds {MEMORY_LIMIT}"
        );
        Ok(())
    }
    fn until(&mut self, deadline: Instant, predicate: impl Fn(&Value) -> bool) -> Result<Value> {
        let mut size_check = Instant::now();
        loop {
            if size_check.elapsed() >= Duration::from_millis(250) {
                anyhow::ensure!(!self.oversized(), "PhiTeX file budget exceeded");
                size_check = Instant::now();
            }
            self.cancel.check()?;
            anyhow::ensure!(Instant::now() < deadline, "PhiTeX timed out");
            self.check_memory()?;
            anyhow::ensure!(self.child.try_wait()?.is_none(), "PhiTeX exited");
            let event = match self.events.recv_timeout(Duration::from_millis(5)) {
                Ok(e) => e,
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => bail!("PhiTeX transport closed"),
            };
            if event["method"] == "memnoter/pid" {
                self.pid = event["params"]["pid"]
                    .as_i64()
                    .context("Missing engine pid")? as i32;
            }
            if event.get("error").is_some() {
                bail!("PhiTeX request failed: {}", event["error"]);
            }
            if event["method"] == "phitex/status" && event["params"]["state"] == "failed" {
                if event["params"]["errors"].as_u64().unwrap_or(0) > 0 {
                    return Err(DocumentError.into());
                }
                bail!("PhiTeX build failed: {}", event["params"]);
            }
            if predicate(&event) {
                return Ok(event);
            }
        }
    }
    fn wait_ready(&mut self, deadline: Instant, edit: bool) -> Result<()> {
        self.until(deadline, |e| {
            e["method"] == "phitex/status"
                && e["params"]["state"] == "ready"
                && (!edit || e["params"]["warnings_updating"] == true)
        })?;
        Ok(())
    }
    fn update(
        &mut self,
        compiler: &Compiler,
        project: &Project,
        cancel: &Cancellation,
    ) -> Result<Vec<u8>> {
        self.cancel = cancel.clone();
        self.deadline = Instant::now() + EDIT_TIMEOUT;
        while self.events.try_recv().is_ok() {}
        self.used = Instant::now();
        self.version += 1;
        let deadline = self.deadline;
        let mut edited = false;
        for (name, hash) in &project.files {
            if self.files.get(name) == Some(hash) {
                continue;
            }
            edited = true;
            let text = String::from_utf8(fs::read(compiler.root.join("blobs").join(hash))?)?;
            // Buffers own text until close. Never also write an edit to disk:
            // its duplicate watcher build would have no source revision.
            let uri = uri(&self.project.join(name));
            if self.opened.insert(name.clone()) {
                self.send(json!({"method":"textDocument/didOpen","params":{"textDocument":{"uri":uri,"languageId":"latex","version":self.version,"text":text}}}))?;
            } else {
                self.send(json!({"method":"textDocument/didChange","params":{"textDocument":{"uri":uri,"version":self.version},"contentChanges":[{"text":text}]}}))?;
            }
        }
        self.files = project.files.clone();
        if edited {
            self.wait_ready(deadline, true)?;
        }
        let target = self.out.join("instant.pdf");
        self.send(json!({"id":self.version,"method":"workspace/executeCommand","params":{"command":"phitex.savePdf","arguments":[{"path":if cfg!(target_os = "linux") { PathBuf::from("/output/instant.pdf") } else { target.clone() }}]}}))?;
        let version = self.version;
        self.until(deadline, |e| e["id"] == version)?;
        let bytes = fs::read(&target)?;
        anyhow::ensure!(
            bytes.len() <= 100 * 1024 * 1024 && bytes.starts_with(b"%PDF"),
            "Invalid PhiTeX PDF"
        );
        Ok(bytes)
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        self.input.take();
        self.lifeline.take();
        let _ = self.child.wait();
        // Dropping the receiver unblocks a bounded reader before joining it.
        let (_, empty) = mpsc::channel();
        let old = std::mem::replace(&mut self.events, empty);
        drop(old);
        for reader in self.readers.drain(..) {
            let _ = reader.join();
        }
    }
}
#[cfg(target_os = "linux")]
fn linux_executable(pid: u32, executable: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    // A bind-mounted executable's /proc path is relative to its mount namespace.
    // Compare file identity rather than its sandbox-visible spelling.
    let Ok(expected) = fs::metadata(executable) else {
        return false;
    };
    fs::metadata(format!("/proc/{pid}/exe"))
        .is_ok_and(|actual| actual.dev() == expected.dev() && actual.ino() == expected.ino())
}

#[cfg(target_os = "linux")]
fn linux_command(
    compiler: &Compiler,
    workspace: &Workspace<'_>,
    executable: &Path,
) -> Result<Command> {
    let mut cmd = Command::new("/usr/bin/bwrap");
    cmd.env_clear()
        .current_dir(workspace.neutral)
        .args([
            "--unshare-all",
            "--die-with-parent",
            "--new-session",
            "--ro-bind",
        ])
        .arg(compiler.bundle.path())
        .arg("/toolchain")
        .arg("--ro-bind")
        .arg(workspace.input)
        .arg("/project")
        .arg("--ro-bind")
        .arg(executable)
        .arg("/phitex")
        .arg("--bind")
        .arg(workspace.out)
        .arg("/output")
        .arg("--bind")
        .arg(workspace.cache)
        .arg("/cache")
        .args([
            "--chdir", "/project", "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp",
        ]);
    for path in ["/usr/lib", "/lib", "/lib64"] {
        if Path::new(path).exists() {
            cmd.args(["--ro-bind", path, path]);
        }
    }
    for (key, value) in [
        ("HOME", "/tmp"),
        ("PATH", "/empty"),
        ("PHITEX_CACHE_DIR", "/cache"),
        ("PHITEX_CONFIG", "/cache/phitex.toml"),
        ("PHITEX_NO_UPDATE_CHECK", "1"),
        ("PHITEX_CACHE_LIMIT", "128MB"),
        ("TEXMFCNF", "/toolchain:/toolchain/texmf-dist/web2c"),
        ("TEXMFROOT", "/toolchain"),
        ("TEXMFOUTPUT", "/output"),
        ("openout_any", "p"),
        ("openin_any", "p"),
        ("MKTEXFMT", "0"),
        ("MKTEXPK", "0"),
        ("MKTEXTFM", "0"),
        ("MKTEXMF", "0"),
    ] {
        cmd.args(["--setenv", key, value]);
    }
    cmd.arg("/phitex");
    Ok(cmd)
}

fn uri(path: &Path) -> String {
    reqwest::Url::from_file_path(path).unwrap().into()
}

fn spawn(command: &Command) -> Result<(Child, std::fs::File)> {
    // Separate pipe: LSP uses stdin; EOF on fd 3 kills and reaps even a hung engine
    // when the app crashes. The shell is outside the engine's deny-default sandbox.
    let mut fds = [0; 2];
    anyhow::ensure!(
        unsafe { libc::pipe(fds.as_mut_ptr()) } == 0,
        "Create lifeline"
    );
    let reader = unsafe { OwnedFd::from_raw_fd(fds[0]) };
    let writer = unsafe { std::fs::File::from_raw_fd(fds[1]) };
    anyhow::ensure!(
        unsafe { libc::fcntl(writer.as_raw_fd(), libc::F_SETFD, libc::FD_CLOEXEC) } >= 0,
        "Protect the app lifeline from inheritance"
    );
    const SCRIPT: &str = r#"
exec 4<&0
"$@" <&4 3<&- 4<&- &
engine=$!
message='{"method":"memnoter/pid","params":{"pid":'"$engine"'}}'
printf 'Content-Length: %s\r\n\r\n%s' "${#message}" "$message"
(read ignored <&3; kill -KILL "$engine" 2>/dev/null) <&3 >/dev/null 2>&1 &
watchdog=$!
exec 3<&- 4<&-
wait "$engine"
result=$?
kill "$watchdog" 2>/dev/null
wait "$watchdog" 2>/dev/null
exit "$result"
"#;
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", SCRIPT, "memnoter-phitex-supervisor"])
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
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let fd = reader.as_raw_fd();
    unsafe {
        cmd.pre_exec(move || {
            if libc::dup2(fd, 3) < 0 || libc::fcntl(3, libc::F_SETFD, 0) < 0 {
                return Err(std::io::Error::last_os_error());
            }
            if fd != 3 {
                libc::close(fd);
            }
            let core = libc::rlimit {
                rlim_cur: 0,
                rlim_max: 0,
            };
            libc::setrlimit(libc::RLIMIT_CORE, &core);
            let file = libc::rlimit {
                rlim_cur: 100 * 1024 * 1024,
                rlim_max: 100 * 1024 * 1024,
            };
            if libc::setrlimit(libc::RLIMIT_FSIZE, &file) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok((cmd.spawn()?, writer))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BundleStore, CompileOutput};
    fn fixture() -> Option<(tempfile::TempDir, Compiler)> {
        if !enabled() {
            return None;
        }
        let tree = PathBuf::from(std::env::var_os("MEMNOTER_LATEX_TREE")?);
        let binary = PathBuf::from(std::env::var_os("MEMNOTER_PHITEX_TEST_BINARY")?);
        let root = tempfile::tempdir().unwrap();
        let dest = root.path().join("phitex-1.0.5");
        fs::create_dir(&dest).unwrap();
        fs::copy(binary, dest.join("phitex")).unwrap();
        let bundle = BundleStore::new(tree.parent().unwrap().into(), crate::BUNDLE_URL.into());
        let c = Compiler::with_resources(
            root.path().into(),
            crate::engine::binary(&tree, "pdftex"),
            bundle,
        );
        assert!(
            c.status().instant_preview,
            "the frontend must admit resident previews on this platform"
        );
        c.compile_request("fixture-warm", &project(&c, "Fixture warmup"), &|_| {})
            .unwrap();
        Some((root, c))
    }
    fn project(c: &Compiler, marker: &str) -> Project {
        let source =
            format!("\\documentclass{{article}}\n\\begin{{document}}{marker}\\end{{document}}\n");
        let hash = crate::content_hash(source.as_bytes());
        c.put_blob(&hash, source.as_bytes()).unwrap();
        Project {
            id: "resident-contract".into(),
            main_file: "main.tex".into(),
            files: BTreeMap::from([("main.tex".into(), hash)]),
        }
    }
    fn compile(c: &Compiler, request: &str, marker: &str) -> (CompileOutput, bool) {
        let instant = std::cell::Cell::new(false);
        let r = c
            .compile_request(request, &project(c, marker), &|r| {
                if r.instant && r.pdf.is_some() {
                    instant.set(true)
                } else if instant.get()
                    && !r.final_pass
                    && !r
                        .diagnostics
                        .iter()
                        .any(|d| d.severity == crate::Severity::Error)
                {
                    panic!("an unsettled exact pass replaced the instant candidate");
                }
            })
            .unwrap();
        assert!(r.pdf.as_ref().is_some_and(|p| p.starts_with(b"%PDF")));
        assert!(r.final_pass && !r.instant);
        assert!(
            r.diagnostics
                .iter()
                .all(|d| d.severity != crate::Severity::Error),
            "{:?}",
            r.diagnostics
        );
        (r, instant.get())
    }
    fn pid(c: &Compiler) -> i32 {
        let entry = c.instant.entries.lock().unwrap()["resident-contract"].clone();
        let pid = entry
            .lock()
            .unwrap()
            .session
            .as_ref()
            .map(|session| session.pid);
        pid.expect("the resident must still be running")
    }
    #[track_caller]
    fn gone(pid: i32) {
        assert_eq!(
            unsafe { libc::kill(pid, 0) },
            -1,
            "resident {pid} survived: {:?}",
            fs::read_to_string(format!("/proc/{pid}/status"))
        );
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }
    fn fill_buffers(session: &mut Session, target: u64) -> Result<()> {
        let padding = format!("%{}", "x".repeat(32 * 1024 * 1024));
        for n in 0..32 {
            session.deadline = Instant::now() + Duration::from_secs(10);
            session.send(json!({"method":"textDocument/didOpen","params":{"textDocument":{"uri":uri(&session.project.join(format!("unused-{n}.tex"))),"languageId":"latex","version":1,"text":padding}}}))?;
            if session
                .footprint_bytes()
                .is_some_and(|bytes| bytes >= target)
            {
                return Ok(());
            }
        }
        bail!("open buffers did not reach the requested real footprint")
    }
    #[test]
    fn resident_crash_hang_fallback_latch_stale_close_and_reopen() {
        let Some((_root, c)) = fixture() else {
            eprintln!("SKIP PhiTeX: set MEMNOTER_LATEX_TREE and MEMNOTER_PHITEX_TEST_BINARY");
            return;
        };
        for (n, signal) in [libc::SIGKILL, libc::SIGSTOP].into_iter().enumerate() {
            let request = format!("open-{n}");
            let _ = compile(&c, &request, &format!("Open{n}"));
            let engine = pid(&c);
            c.close_project("resident-contract", "stale-close");
            assert!(compile(&c, &format!("edit-{n}"), &format!("Edited{n}")).1);
            assert_eq!(pid(&c), engine, "an edit must reuse the resident engine");
            assert_eq!(unsafe { libc::kill(engine, signal) }, 0);
            let start = Instant::now();
            let marker = if signal == libc::SIGSTOP {
                format!(
                    "Fallback{n}\n{}",
                    "% bounded pipe input padding\n".repeat(8000)
                )
            } else {
                format!("Fallback{n}")
            };
            assert!(!compile(&c, &format!("fallback-{n}"), &marker).1);
            assert!(
                start.elapsed() < Duration::from_secs(3),
                "hang must fall back promptly"
            );
            gone(engine);
            assert!(!compile(&c, &format!("latched-{n}"), &format!("Latched{n}")).1);
            // A reopen may reach the backend before the previous close IPC.
            let reopened = format!("new-editor-{n}:first");
            let _ = compile(&c, &reopened, &format!("Reopened editor {n}"));
            let reopened_pid = pid(&c);
            c.close_project("resident-contract", &format!("latched-{n}"));
            assert!(
                compile(
                    &c,
                    &format!("new-editor-{n}:next"),
                    &format!("Next reopened edit {n}")
                )
                .1
            );
            assert_eq!(
                pid(&c),
                reopened_pid,
                "a late previous close killed the reopened resident"
            );
            c.close_project("resident-contract", &format!("new-editor-{n}:next"));
        }
        let _ = compile(&c, "quit", "Quit proof");
        let engine = pid(&c);
        c.shutdown();
        gone(engine);
    }
    #[test]
    fn resident_memory_cap_reaps_the_engine_and_latches_exact_fallback() {
        let Some((_root, c)) = fixture() else {
            eprintln!("SKIP PhiTeX: set real resources");
            return;
        };
        assert!(compile(&c, "cap-open", "Before cap").1);
        let engine = pid(&c);
        let handle = c.instant.entries.lock().unwrap()["resident-contract"].clone();
        {
            let mut entry = handle.lock().unwrap();
            let session = entry.session.as_mut().unwrap();
            // Exercise the actual LSP process and production budget. Unused
            // open buffers allocate memory without an expensive TeX build or
            // depending on a particular document's cold typesetting footprint.
            let error = fill_buffers(session, MEMORY_LIMIT + 1)
                .and_then(|_| session.check_memory())
                .unwrap_err();
            assert!(error.to_string().contains("memory limit"), "{error:#}");
            eprintln!("Cap receipt: {error:#}");
        }
        assert!(!compile(&c, "cap-fallback", "After memory cap").1);
        gone(engine);
        assert!(handle.lock().unwrap().disabled);
        assert!(!compile(&c, "cap-latched", "Small edit after memory cap").1);
        c.shutdown();
    }

    #[test]
    fn idle_high_memory_resident_is_replaced_before_the_next_edit() {
        let Some((_root, c)) = fixture() else { return };
        assert!(compile(&c, "idle-open", "Before idle recycle").1);
        let old = pid(&c);
        let handle = c.instant.entries.lock().unwrap()["resident-contract"].clone();
        {
            let mut entry = handle.lock().unwrap();
            let session = entry.session.as_mut().unwrap();
            fill_buffers(session, RECYCLE_AT).unwrap();
            // The monotonic idle deadline is the only simulated input; both
            // residents, their allocations and the warmed replacement are real.
            session.used = Instant::now() - RECYCLE_IDLE;
        }
        let deadline = Instant::now() + Duration::from_secs(10);
        let next = loop {
            let next = pid(&c);
            if next != old {
                break next;
            }
            assert!(
                Instant::now() < deadline,
                "the idle resident was not warmed and replaced"
            );
            thread::sleep(Duration::from_millis(10));
        };
        gone(old);
        let start = Instant::now();
        let instant_ms = std::cell::Cell::new(None);
        let result = c
            .compile_request(
                "idle-next",
                &project(&c, "First edit after idle recycle"),
                &|result| {
                    if result.instant && result.pdf.is_some() {
                        instant_ms.set(Some(start.elapsed().as_millis()));
                    }
                },
            )
            .unwrap();
        assert!(result.final_pass && result.pdf.is_some());
        let instant_ms = instant_ms
            .get()
            .expect("the first edit must deliver an instant candidate");
        eprintln!("First instant candidate after idle recycle: {instant_ms} ms");
        assert_eq!(
            pid(&c),
            next,
            "the first edit must reuse the already warm replacement"
        );
        c.shutdown();
        gone(next);
    }

    #[test]
    fn ordinary_latex_errors_keep_the_resident_and_recover_on_the_first_good_edit() {
        let Some((_root, c)) = fixture() else {
            eprintln!("SKIP PhiTeX: set real resources");
            return;
        };
        assert!(compile(&c, "warm-errors", "Warm error recovery").1);
        let engine = pid(&c);
        for (n, broken) in [
            r"\section{Half typed",
            r"\begin{itemize}\item Half typed",
            r"Unclosed $x+y",
            r"\section{Another title",
            r"Another $a+b",
        ]
        .iter()
        .enumerate()
        {
            let bad = project(&c, broken);
            let result = c
                .compile_request(&format!("error-{n}"), &bad, &|_| {})
                .unwrap();
            assert!(
                result
                    .diagnostics
                    .iter()
                    .any(|d| d.severity == crate::Severity::Error),
                "{broken}"
            );
            assert_eq!(
                pid(&c),
                engine,
                "ordinary document errors must keep the resident"
            );
            assert!(
                compile(&c, &format!("fixed-{n}"), &format!("Fixed marker {n}")).1,
                "the first corrected edit must produce an instant candidate"
            );
            assert_eq!(pid(&c), engine);
        }
        c.shutdown();
        gone(engine);
    }
    #[test]
    fn a_multi_file_snapshot_never_renders_a_mixture_of_revisions() {
        let Some((_root, c)) = fixture() else { return };
        let tool = Command::new("pdftotext").arg("-v").output();
        if tool.is_err() {
            eprintln!("SKIP snapshot PDF text check: install Poppler");
            return;
        }
        for revision in 0..30 {
            let marker = format!("SnapshotMarker{revision:02}");
            let mut p = project(
                &c,
                &format!("{marker} \\input{{chapter}} \\input{{appendix}}"),
            );
            for name in ["chapter", "appendix"] {
                let bytes = format!(" {name}{revision:02} ");
                let hash = crate::content_hash(bytes.as_bytes());
                c.put_blob(&hash, bytes.as_bytes()).unwrap();
                p.files.insert(format!("{name}.tex"), hash);
            }
            let (pdf, disabled) = c.instant.preview(
                &c,
                &p,
                &format!("snapshot-{revision}"),
                &Cancellation::default(),
            );
            assert!(!disabled);
            let pdf = pdf.expect("a complete snapshot must produce a candidate");
            let file = _root.path().join("snapshot.pdf");
            fs::write(&file, pdf).unwrap();
            let text = Command::new("pdftotext")
                .arg(&file)
                .arg("-")
                .output()
                .unwrap();
            assert!(text.status.success());
            let text = String::from_utf8(text.stdout).unwrap();
            for expected in [
                marker,
                format!("chapter{revision:02}"),
                format!("appendix{revision:02}"),
            ] {
                assert!(text.contains(&expected), "expected {expected}: {text}");
            }
        }
        c.shutdown();
    }
    #[test]
    fn closing_one_project_does_not_wait_for_another_projects_hung_startup() {
        let Some((root, c)) = fixture() else { return };
        let _ = compile(&c, "open-for-close", "Open close proof");
        let opened = pid(&c);
        let mut other = project(&c, r"\loop\iftrue\repeat");
        other.id = "another-open-project".into();
        let cancel = Cancellation::default();
        thread::scope(|scope| {
            let worker = scope.spawn(|| c.instant.preview(&c, &other, "other-startup", &cancel));
            // Startup includes SHA-512 verification of the 179 MB executable,
            // which is slow in debug builds. Only document close below has a
            // latency contract; wait separately for the real child to exist.
            let deadline = Instant::now() + Duration::from_secs(15);
            let other_pid = loop {
                let output = Command::new("ps")
                    .args([
                        "-axo",
                        if cfg!(target_os = "linux") {
                            "pid,args"
                        } else {
                            "pid,comm"
                        },
                    ])
                    .output()
                    .unwrap();
                let found = String::from_utf8(output.stdout)
                    .unwrap()
                    .lines()
                    .find_map(|line| {
                        let pid = line.split_whitespace().next()?.parse::<i32>().ok()?;
                        #[cfg(target_os = "macos")]
                        if !line.contains(root.path().to_str().unwrap())
                            || !line.ends_with("/phitex")
                        {
                            return None;
                        }
                        #[cfg(target_os = "linux")]
                        if !linux_executable(pid as u32, &root.path().join("phitex-1.0.5/phitex")) {
                            return None;
                        }
                        (pid != opened).then_some(pid)
                    });
                if let Some(pid) = found {
                    break pid;
                }
                assert!(
                    Instant::now() < deadline,
                    "the second sandboxed engine must start"
                );
                thread::sleep(Duration::from_millis(5));
            };
            let cancel = cancel.clone();
            scope.spawn(move || {
                thread::sleep(Duration::from_millis(500));
                cancel.cancel();
            });
            let start = Instant::now();
            c.close_project("resident-contract", "open-for-close");
            assert!(
                start.elapsed() < Duration::from_millis(200),
                "an unrelated startup held document close for {:?}",
                start.elapsed()
            );
            gone(opened);
            worker.join().unwrap();
            gone(other_pid);
        });
        c.shutdown();
    }
    #[test]
    fn lost_app_lifeline_reaps_the_sandboxed_resident() {
        let Some((_root, c)) = fixture() else {
            eprintln!("SKIP PhiTeX: set real resources");
            return;
        };
        assert!(compile(&c, "lifeline", "Lifeline proof").1);
        let engine = pid(&c);
        // Closing the only writer is precisely the kernel action on app SIGKILL.
        c.instant
            .entries
            .lock()
            .unwrap()
            .get("resident-contract")
            .unwrap()
            .lock()
            .unwrap()
            .session
            .as_mut()
            .unwrap()
            .lifeline
            .take();
        let deadline = Instant::now() + Duration::from_secs(2);
        while unsafe { libc::kill(engine, 0) } == 0 && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(5));
        }
        gone(engine);
        c.shutdown();
    }
}
