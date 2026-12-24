//! "Set up": installs what an agent is missing, and only that. The CLI comes
//! from its vendor's own installer, Node from nodejs.org at a pinned checksum,
//! and the connector from our lockfile. Nothing here runs until the user asks.

use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::Agent;

#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Piece {
    Cli,
    Node,
    Connector,
}

/// Why a set up ended. The webview has the words for each.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Failure {
    Cancelled,
    Offline,
    Disk,
    /// A download did not match its checksum, or would not unpack safely.
    Damaged,
    /// The computer would not run the installer.
    Blocked,
    Installer,
    Unsupported,
    Busy,
}

impl Failure {
    pub fn code(self) -> &'static str {
        match self {
            Self::Cancelled => "cancelled",
            Self::Offline => "offline",
            Self::Disk => "disk",
            Self::Damaged => "damaged",
            Self::Blocked => "blocked",
            Self::Installer => "installer",
            Self::Unsupported => "unsupported",
            Self::Busy => "busy",
        }
    }
}

impl From<std::io::Error> for Failure {
    fn from(error: std::io::Error) -> Self {
        match error.kind() {
            std::io::ErrorKind::StorageFull => Self::Disk,
            std::io::ErrorKind::PermissionDenied => Self::Blocked,
            _ => Self::Installer,
        }
    }
}

pub type Cancel = Arc<AtomicBool>;

fn check(cancel: &Cancel) -> Result<(), Failure> {
    if cancel.load(Ordering::SeqCst) {
        return Err(Failure::Cancelled);
    }
    Ok(())
}

// Node.

pub const NODE_VERSION: &str = "v26.15.1";

pub struct NodeBuild {
    pub os: &'static str,
    pub arch: &'static str,
    /// The end of the file's name on nodejs.org.
    pub file: &'static str,
    pub megabytes: u32,
    pub sha256: &'static str,
}

#[rustfmt::skip]
pub const NODE_BUILDS: &[NodeBuild] = &[
    NodeBuild { os: "macos", arch: "aarch64", file: "darwin-arm64.tar.xz", megabytes: 31,
        sha256: "6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20" },
    NodeBuild { os: "macos", arch: "x86_64", file: "darwin-x64.tar.xz", megabytes: 33,
        sha256: "ebe87985d5839d0a8e44eadaab59b7beb8c06e5f76edd492c3f00c4859311fc9" },
    NodeBuild { os: "windows", arch: "x86_64", file: "win-x64.zip", megabytes: 41,
        sha256: "d2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e" },
    NodeBuild { os: "windows", arch: "aarch64", file: "win-arm64.zip", megabytes: 37,
        sha256: "41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a" },
    NodeBuild { os: "linux", arch: "x86_64", file: "linux-x64.tar.xz", megabytes: 35,
        sha256: "382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae" },
    NodeBuild { os: "linux", arch: "aarch64", file: "linux-arm64.tar.xz", megabytes: 34,
        sha256: "47740c479c839dec174bfffccda8207540211c4d33031759fa168472f2fa6420" },
];

/// Official builds need glibc, so musl Linux has to bring its own Node.
pub fn node_build() -> Option<&'static NodeBuild> {
    if cfg!(all(target_os = "linux", target_env = "musl")) || Path::new("/etc/alpine-release").exists() {
        return None;
    }
    NODE_BUILDS
        .iter()
        .find(|build| build.os == std::env::consts::OS && build.arch == std::env::consts::ARCH)
}

/// Where our own Node lives. A new pinned version gets a new folder.
pub fn node_dir(data: &Path) -> PathBuf {
    data.join("agents").join(format!("node-{NODE_VERSION}"))
}

/// Our Node and the npm that came with it, if they are there.
pub fn private_node(data: &Path, windows: bool) -> Option<(PathBuf, PathBuf)> {
    let dir = node_dir(data);
    let (node, npm) = if windows {
        (dir.join("node.exe"), dir.join("node_modules/npm/bin/npm-cli.js"))
    } else {
        (dir.join("bin/node"), dir.join("lib/node_modules/npm/bin/npm-cli.js"))
    };
    (node.is_file() && npm.is_file()).then_some((node, npm))
}

// Cleaning up.

/// The only folders this removes, all directly inside `<data>/agents`.
const STAGING: [&str; 3] = [".setup", ".install-claude", ".install-codex"];

/// Removes one of our staging folders. A link in its place is removed, never followed.
pub fn clear_staging(data: &Path, name: &str) {
    let root = data.join("agents");
    let is_link = |path: &Path| path.symlink_metadata().is_ok_and(|meta| meta.file_type().is_symlink());
    if !STAGING.contains(&name) || is_link(&root) {
        return;
    }
    let path = root.join(name);
    let _ = if is_link(&path) {
        std::fs::remove_file(&path)
    } else {
        std::fs::remove_dir_all(&path)
    };
}

// Renaming.

/// Windows refuses while a scanner holds a file that was just written.
fn held(error: &std::io::Error) -> bool {
    // Access denied, sharing violation, lock violation.
    cfg!(windows) && matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

fn retried(mut work: impl FnMut() -> std::io::Result<()>, again: impl Fn(&std::io::Error) -> bool) -> std::io::Result<()> {
    for _ in 0..20 {
        match work() {
            Err(error) if again(&error) => std::thread::sleep(Duration::from_millis(250)),
            done => return done,
        }
    }
    work()
}

pub fn rename(from: &Path, to: &Path) -> std::io::Result<()> {
    retried(|| std::fs::rename(from, to), held)
}

// Downloading.

/// Fetches over https only, hashing as it writes. `progress` gets a percentage.
pub fn download(url: &str, to: &Path, limit: u64, cancel: &Cancel, progress: &dyn Fn(u8)) -> Result<String, Failure> {
    let fetch = async {
        let client = reqwest::Client::builder()
            .https_only(true)
            .connect_timeout(Duration::from_secs(20))
            .read_timeout(Duration::from_secs(60))
            .build()
            .map_err(|_| Failure::Installer)?;
        let mut response = client
            .get(url)
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
            .map_err(|_| Failure::Offline)?;
        let total = response.content_length().unwrap_or(0);
        let mut file = std::fs::File::create(to)?;
        let (mut hash, mut done, mut shown) = (Sha256::new(), 0u64, 0);
        while let Some(chunk) = response.chunk().await.map_err(|_| Failure::Offline)? {
            check(cancel)?;
            done += chunk.len() as u64;
            if done > limit {
                return Err(Failure::Damaged);
            }
            hash.update(&chunk);
            file.write_all(&chunk)?;
            let percent = (done * 100).checked_div(total).unwrap_or(0).min(100) as u8;
            if percent != shown {
                shown = percent;
                progress(percent);
            }
        }
        file.flush()?;
        Ok(format!("{:x}", hash.finalize()))
    };
    // Dropping the request is what cancels a stalled connection.
    tauri::async_runtime::block_on(async {
        tokio::pin!(fetch);
        loop {
            tokio::select! {
                result = &mut fetch => return result,
                _ = tokio::time::sleep(Duration::from_millis(100)) => check(cancel)?,
            }
        }
    })
}

// Unpacking.

const UNPACKED_LIMIT: u64 = 600 * 1024 * 1024;

/// An archive path below its one top folder, refused if it could lead elsewhere.
fn inside(path: &Path, top: &str) -> Result<Option<PathBuf>, Failure> {
    let normal = path.components().all(|part| matches!(part, Component::Normal(_)));
    let text = path.to_str().ok_or(Failure::Damaged)?;
    if !normal || text.contains('\\') || text.contains(':') {
        return Err(Failure::Damaged);
    }
    let rest = path.strip_prefix(top).map_err(|_| Failure::Damaged)?;
    Ok((!rest.as_os_str().is_empty()).then(|| rest.to_path_buf()))
}

fn write_entry(from: &mut impl Read, to: &Path, size: u64, unpacked: &mut u64) -> Result<(), Failure> {
    *unpacked = unpacked.saturating_add(size);
    if *unpacked > UNPACKED_LIMIT {
        return Err(Failure::Damaged);
    }
    std::fs::create_dir_all(to.parent().ok_or(Failure::Damaged)?)?;
    let mut file = std::fs::File::create(to)?;
    std::io::copy(&mut from.take(size), &mut file)?;
    Ok(())
}

/// Unpacks a `.tar.xz` or `.zip` whose files all sit under `top`. Links are
/// skipped: we run npm by its script, so none of Node's are needed.
pub fn unpack(archive: &Path, zip: bool, into: &Path, top: &str, cancel: &Cancel) -> Result<(), Failure> {
    let file = std::fs::File::open(archive)?;
    let mut unpacked = 0;
    std::fs::create_dir_all(into)?;
    if zip {
        let mut zip = zip::ZipArchive::new(file).map_err(|_| Failure::Damaged)?;
        for index in 0..zip.len() {
            check(cancel)?;
            let mut entry = zip.by_index(index).map_err(|_| Failure::Damaged)?;
            let name = PathBuf::from(entry.name().trim_end_matches('/'));
            let Some(path) = inside(&name, top)? else { continue };
            if entry.is_dir() {
                std::fs::create_dir_all(into.join(path))?;
            } else if !entry.is_symlink() {
                let size = entry.size();
                write_entry(&mut entry, &into.join(path), size, &mut unpacked)?;
            }
        }
        return Ok(());
    }
    let mut tar = tar::Archive::new(xz2::read::XzDecoder::new(file));
    for entry in tar.entries().map_err(|_| Failure::Damaged)? {
        check(cancel)?;
        let mut entry = entry.map_err(|_| Failure::Damaged)?;
        let name = entry.path().map_err(|_| Failure::Damaged)?.into_owned();
        let Some(path) = inside(&name, top)? else { continue };
        let kind = entry.header().entry_type();
        let to = into.join(path);
        if kind.is_dir() {
            std::fs::create_dir_all(to)?;
        } else if kind.is_file() {
            let size = entry.size();
            write_entry(&mut entry, &to, size, &mut unpacked)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let runs = entry.header().mode().is_ok_and(|mode| mode & 0o111 != 0);
                std::fs::set_permissions(&to, std::fs::Permissions::from_mode(if runs { 0o755 } else { 0o644 }))?;
            }
        } else if !kind.is_symlink() && !kind.is_hard_link() {
            return Err(Failure::Damaged);
        }
    }
    Ok(())
}

/// Checks an archive and swaps it in as `target`, which is only ever complete.
#[allow(clippy::too_many_arguments)]
pub fn swap_in(archive: &Path, found: &str, expected: &str, zip: bool, top: &str, target: &Path, staging: &Path, cancel: &Cancel) -> Result<(), Failure> {
    if found != expected {
        return Err(Failure::Damaged);
    }
    let unpacked = staging.join("unpacked");
    unpack(archive, zip, &unpacked, top, cancel)?;
    check(cancel)?;
    // A broken earlier copy moves into staging, to be removed with it.
    if target.exists() {
        rename(target, &staging.join("old"))?;
    }
    rename(&unpacked, target)?;
    Ok(())
}

pub fn install_node(data: &Path, cancel: &Cancel, progress: &dyn Fn(u8)) -> Result<(), Failure> {
    let build = node_build().ok_or(Failure::Unsupported)?;
    let top = format!("node-{NODE_VERSION}-{}", build.file.split('.').next().unwrap_or_default());
    let staging = data.join("agents").join(".setup");
    let archive = staging.join("node");
    std::fs::create_dir_all(&staging)?;
    let url = format!("https://nodejs.org/dist/{NODE_VERSION}/node-{NODE_VERSION}-{}", build.file);
    let found = download(&url, &archive, 100 * 1024 * 1024, cancel, progress)?;
    swap_in(&archive, &found, build.sha256, build.file.ends_with(".zip"), &top, &node_dir(data), &staging, cancel)
}

// Running installers.

/// Runs to the end in its own process group, ended early by `cancel` or `limit`.
/// Returns the last of what it printed, which is only used to tell why it failed.
pub fn run_step(mut command: Command, cancel: &Cancel, limit: Duration) -> Result<(ExitStatus, String), Failure> {
    check(cancel)?;
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    super::own_group(&mut command);
    let mut child = command.spawn().map_err(|_| Failure::Blocked)?;
    let kept = Arc::new(Mutex::new(Vec::new()));
    let (done, read) = std::sync::mpsc::channel::<()>();
    let pipes: [Option<Box<dyn Read + Send>>; 2] = [
        child.stdout.take().map(|pipe| Box::new(pipe) as _),
        child.stderr.take().map(|pipe| Box::new(pipe) as _),
    ];
    for mut pipe in pipes.into_iter().flatten() {
        let (kept, done) = (kept.clone(), done.clone());
        std::thread::spawn(move || {
            let mut buffer = [0; 4096];
            while let Ok(count @ 1..) = pipe.read(&mut buffer) {
                let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
                kept.extend_from_slice(&buffer[..count]);
                if kept.len() > 8192 {
                    let cut = kept.len() - 4096;
                    kept.drain(..cut);
                }
            }
            let _ = done.send(());
        });
    }
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if cancel.load(Ordering::SeqCst) || started.elapsed() >= limit {
            super::kill_tree(child.id());
            let _ = child.wait();
            check(cancel)?;
            return Err(Failure::Installer);
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    // A child it left behind can hold a pipe open.
    for _ in 0..2 {
        let _ = read.recv_timeout(Duration::from_secs(2));
    }
    let text = String::from_utf8_lossy(&kept.lock().unwrap_or_else(|e| e.into_inner())).into_owned();
    Ok((status, text))
}

/// What a failed installer's last words mean.
pub fn reason(output: &str) -> Failure {
    let text = output.to_lowercase();
    let says = |words: &[&str]| words.iter().any(|word| text.contains(word));
    if says(&["no space left", "enospc", "not enough space", "disk is full", "disk full"]) {
        Failure::Disk
    } else if says(&["checksum verification failed", "checksum mismatch", "digest", "eintegrity"]) {
        Failure::Damaged
    } else if says(&["could not resolve", "couldn't resolve", "failed to connect", "failed to download", "download failed", "curl: (", "enotfound", "econnre", "etimedout", "timed out", "unable to connect", "network", "remote name could not be resolved"]) {
        Failure::Offline
    } else if says(&["running scripts is disabled", "is blocked", "blocked by", "access is denied", "permission denied", "operation not permitted", "virus"]) {
        Failure::Blocked
    } else {
        Failure::Installer
    }
}

/// The vendor's published script for this system.
pub fn installer_url(agent: Agent, windows: bool) -> &'static str {
    match (agent, windows) {
        (Agent::Claude, false) => "https://claude.ai/install.sh",
        (Agent::Claude, true) => "https://claude.ai/install.ps1",
        (Agent::Codex, false) => "https://chatgpt.com/codex/install.sh",
        (Agent::Codex, true) => "https://chatgpt.com/codex/install.ps1",
    }
}

/// Fixed text: execution policy does not apply to it, and the script's path
/// comes from the environment, so nothing is put into the command.
const RUN_IN_POWERSHELL: &str = "Invoke-Expression (Get-Content -Raw -Encoding UTF8 -LiteralPath $env:MEMNOTER_INSTALLER)";

/// Runs a saved script with a fixed argument list.
pub fn installer_command(agent: Agent, script: &Path, windows: bool) -> Command {
    let mut command = if windows {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
        let mut command = Command::new(Path::new(&root).join("System32\\WindowsPowerShell\\v1.0\\powershell.exe"));
        command.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", RUN_IN_POWERSHELL]);
        command.env("MEMNOTER_INSTALLER", script);
        // PowerShell 7's modules, inherited from a terminal, break Windows PowerShell.
        command.env_remove("PSModulePath");
        command
    } else {
        let mut command = Command::new(match agent {
            Agent::Claude => "/bin/bash",
            Agent::Codex => "/bin/sh",
        });
        command.arg(script);
        command
    };
    if agent == Agent::Codex {
        command.env("CODEX_NON_INTERACTIVE", "1");
    }
    command
}

pub fn install_cli(agent: Agent, data: &Path, cancel: &Cancel, clean: impl Fn(&mut Command)) -> Result<(), Failure> {
    let windows = cfg!(windows);
    let staging = data.join("agents").join(".setup");
    std::fs::create_dir_all(&staging)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&staging, std::fs::Permissions::from_mode(0o700))?;
    }
    let script = staging.join(if windows { "install.ps1" } else { "install.sh" });
    download(installer_url(agent, windows), &script, 2 * 1024 * 1024, cancel, &|_| {})?;
    let mut command = installer_command(agent, &script, windows);
    command.current_dir(&staging);
    clean(&mut command);
    let (status, output) = run_step(command, cancel, Duration::from_secs(20 * 60))?;
    if !status.success() {
        return Err(reason(&output));
    }
    Ok(())
}

// The order of things.

/// What a set up needs from the computer, so tests can stand in for it.
pub trait Machine {
    fn missing(&self, piece: Piece) -> bool;
    fn install(&mut self, piece: Piece, cancel: &Cancel) -> Result<(), Failure>;
}

/// Installs what is missing, in order. A finished piece is found again next
/// time, so trying again carries on from where it stopped.
pub fn run(machine: &mut impl Machine, cancel: &Cancel, step: &dyn Fn(Piece)) -> Result<(), Failure> {
    for piece in [Piece::Cli, Piece::Node, Piece::Connector] {
        check(cancel)?;
        if !machine.missing(piece) {
            continue;
        }
        step(piece);
        machine.install(piece, cancel)?;
        if machine.missing(piece) {
            return Err(Failure::Installer);
        }
    }
    check(cancel)
}

/// Roughly what will be downloaded, in megabytes. `zstd`: Claude's script then
/// fetches the compressed build once. Without it, and on Windows, it fetches the
/// whole binary, and `claude install` fetches the compressed one as well.
pub fn megabytes(agent: Agent, missing: &[Piece], windows: bool, zstd: bool) -> u32 {
    missing
        .iter()
        .map(|piece| match piece {
            Piece::Cli => match agent {
                Agent::Claude if zstd && !windows => 131,
                Agent::Claude => 458,
                Agent::Codex => 200,
            },
            Piece::Node => node_build().map_or(0, |build| build.megabytes),
            Piece::Connector => match agent {
                Agent::Claude => 11,
                Agent::Codex => 3,
            },
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: [Piece; 3] = [Piece::Cli, Piece::Node, Piece::Connector];

    struct Fake {
        missing: Vec<Piece>,
        installed: Vec<Piece>,
        /// Cancels, or fails, while installing this piece.
        cancel_at: Option<Piece>,
        fail_at: Option<Piece>,
    }

    impl Fake {
        fn new(missing: &[Piece]) -> Self {
            Self { missing: missing.to_vec(), installed: vec![], cancel_at: None, fail_at: None }
        }
    }

    impl Machine for Fake {
        fn missing(&self, piece: Piece) -> bool {
            self.missing.contains(&piece)
        }
        fn install(&mut self, piece: Piece, cancel: &Cancel) -> Result<(), Failure> {
            if self.cancel_at == Some(piece) {
                cancel.store(true, Ordering::SeqCst);
                return check(cancel);
            }
            if self.fail_at == Some(piece) {
                return Err(Failure::Offline);
            }
            self.installed.push(piece);
            self.missing.retain(|other| *other != piece);
            Ok(())
        }
    }

    #[test]
    fn every_combination_installs_only_what_is_missing_in_order() {
        for mask in 0..8 {
            let missing: Vec<Piece> = ALL.into_iter().enumerate().filter(|(i, _)| mask & (1 << i) != 0).map(|(_, p)| p).collect();
            let mut fake = Fake::new(&missing);
            let steps = Mutex::new(vec![]);
            run(&mut fake, &Cancel::default(), &|piece| steps.lock().unwrap().push(piece)).unwrap();
            assert_eq!(fake.installed, missing);
            assert_eq!(*steps.lock().unwrap(), missing);
        }
    }

    #[test]
    fn cancel_at_any_step_stops_there() {
        for (index, piece) in ALL.into_iter().enumerate() {
            let mut fake = Fake { cancel_at: Some(piece), ..Fake::new(&ALL) };
            assert_eq!(run(&mut fake, &Cancel::default(), &|_| {}), Err(Failure::Cancelled));
            assert_eq!(fake.installed, ALL[..index]);
        }
        let cancelled = Cancel::new(AtomicBool::new(true));
        let mut fake = Fake::new(&ALL);
        assert_eq!(run(&mut fake, &cancelled, &|_| {}), Err(Failure::Cancelled));
        assert!(fake.installed.is_empty());
    }

    #[test]
    fn trying_again_keeps_the_finished_steps() {
        let mut fake = Fake { fail_at: Some(Piece::Connector), ..Fake::new(&ALL) };
        assert_eq!(run(&mut fake, &Cancel::default(), &|_| {}), Err(Failure::Offline));
        fake.fail_at = None;
        fake.installed.clear();
        run(&mut fake, &Cancel::default(), &|_| {}).unwrap();
        assert_eq!(fake.installed, [Piece::Connector]);
    }

    #[test]
    fn an_installer_that_leaves_nothing_usable_is_a_failure() {
        struct Nothing;
        impl Machine for Nothing {
            fn missing(&self, _: Piece) -> bool {
                true
            }
            fn install(&mut self, _: Piece, _: &Cancel) -> Result<(), Failure> {
                Ok(())
            }
        }
        assert_eq!(run(&mut Nothing, &Cancel::default(), &|_| {}), Err(Failure::Installer));
    }

    #[test]
    fn every_supported_platform_has_a_pinned_node() {
        for os in ["macos", "windows", "linux"] {
            for arch in ["x86_64", "aarch64"] {
                let build = NODE_BUILDS.iter().find(|b| b.os == os && b.arch == arch).expect("a build");
                assert_eq!(build.sha256.len(), 64);
                assert!(build.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
                let name = match os { "macos" => "darwin", "windows" => "win", _ => "linux" };
                let cpu = if arch == "x86_64" { "x64" } else { "arm64" };
                let kind = if os == "windows" { "zip" } else { "tar.xz" };
                assert_eq!(build.file, format!("{name}-{cpu}.{kind}"));
                assert!(build.megabytes > 0);
            }
        }
        assert_eq!(NODE_BUILDS.len(), 6);
    }

    fn scratch(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("memnoter-setup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    /// A `.tar.xz` with these names as written, even ones tar would refuse to make.
    fn tar_xz(path: &Path, files: &[(&str, &str)], link: bool) {
        let mut tar = tar::Builder::new(xz2::write::XzEncoder::new(std::fs::File::create(path).unwrap(), 1));
        for (name, body) in files {
            let mut header = tar::Header::new_gnu();
            header.as_old_mut().name[..name.len()].copy_from_slice(name.as_bytes());
            header.set_size(body.len() as u64);
            header.set_mode(0o755);
            header.set_cksum();
            tar.append(&header, body.as_bytes()).unwrap();
        }
        if link {
            let mut header = tar::Header::new_gnu();
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_size(0);
            tar.append_link(&mut header, "top/bin/npm", "../../../outside").unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap();
    }

    fn zip_file(path: &Path, files: &[(&str, &str)]) {
        let mut zip = zip::ZipWriter::new(std::fs::File::create(path).unwrap());
        for (name, body) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn only_a_matching_and_contained_archive_is_swapped_in() {
        let root = scratch("archive");
        let (staging, target) = (root.join("staging"), root.join("node"));
        let go = |archive: &Path, found: &str, zip: bool| {
            let _ = std::fs::remove_dir_all(&staging);
            std::fs::create_dir_all(&staging).unwrap();
            swap_in(archive, found, "good", zip, "top", &target, &staging, &Cancel::default())
        };
        let archive = root.join("a");
        for zip in [false, true] {
            let write = |files: &[(&str, &str)]| if zip { zip_file(&archive, files) } else { tar_xz(&archive, files, false) };
            write(&[("top/bin/node", "x")]);
            assert_eq!(go(&archive, "other", zip), Err(Failure::Damaged), "checksum");
            assert!(!target.exists());
            for bad in ["top/../../escaped", "/tmp/escaped", "../escaped", "elsewhere/file", "top/..\\..\\escaped"] {
                write(&[("top/bin/node", "x"), (bad, "bad")]);
                assert_eq!(go(&archive, "good", zip), Err(Failure::Damaged), "{bad}");
                assert!(!target.exists(), "{bad}");
                assert!(!root.join("escaped").exists(), "{bad}");
            }
        }
        // A broken earlier copy is replaced, and links are left out.
        std::fs::create_dir_all(&target).unwrap();
        std::fs::write(target.join("half"), "x").unwrap();
        tar_xz(&archive, &[("top/bin/node", "node")], true);
        go(&archive, "good", false).unwrap();
        assert_eq!(std::fs::read_to_string(target.join("bin/node")).unwrap(), "node");
        assert!(!target.join("half").exists());
        assert!(!target.join("bin/npm").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn cleaning_up_removes_only_our_staging_folders() {
        let data = scratch("clean");
        std::fs::create_dir_all(data.join("agents/.setup/x")).unwrap();
        std::fs::create_dir_all(data.join("agents/node-v1")).unwrap();
        std::fs::write(data.join("main.db"), "notes").unwrap();
        for name in ["", ".", "..", "node-v1", "../main.db", ".setup/..", "agents"] {
            clear_staging(&data, name);
        }
        assert!(data.join("main.db").exists() && data.join("agents/node-v1").exists() && data.join("agents/.setup/x").exists());
        clear_staging(&data, ".setup");
        assert!(!data.join("agents/.setup").exists() && data.join("main.db").exists() && data.join("agents/node-v1").exists());
        #[cfg(unix)]
        {
            // A link put where staging goes is removed, and what it points at stays.
            std::os::unix::fs::symlink(&data, data.join("agents/.setup")).unwrap();
            clear_staging(&data, ".setup");
            assert!(data.join("main.db").exists() && !data.join("agents/.setup").exists());
            let other = scratch("clean-linked");
            std::os::unix::fs::symlink(data.join("agents"), other.join("agents")).unwrap();
            std::fs::create_dir_all(data.join("agents/.setup")).unwrap();
            clear_staging(&other, ".setup");
            assert!(data.join("agents/.setup").exists());
            let _ = std::fs::remove_dir_all(&other);
        }
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn a_held_file_is_renamed_on_a_later_try() {
        let refused = || std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        let mut tries = 0;
        let done = retried(|| { tries += 1; if tries < 3 { Err(refused()) } else { Ok(()) } }, |_| true);
        assert!(done.is_ok() && tries == 3);
        let mut tries = 0;
        assert!(retried(|| { tries += 1; Err(refused()) }, |_| false).is_err() && tries == 1);
    }

    #[test]
    fn installers_get_a_fixed_argument_list() {
        let args = |command: Command| command.get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>();
        let script = Path::new("/data/agents/.setup/install.sh");
        let claude = installer_command(Agent::Claude, script, false);
        assert_eq!(claude.get_program(), "/bin/bash");
        assert_eq!(args(claude), ["/data/agents/.setup/install.sh"]);
        let codex = installer_command(Agent::Codex, script, false);
        assert_eq!(codex.get_program(), "/bin/sh");
        assert!(codex.get_envs().any(|(name, value)| name == "CODEX_NON_INTERACTIVE" && value.is_some_and(|v| v == "1")));
        let windows = installer_command(Agent::Claude, script, true);
        assert!(windows.get_program().to_string_lossy().ends_with("powershell.exe"));
        assert!(windows.get_envs().any(|(name, value)| name == "PSModulePath" && value.is_none()));
        assert!(windows.get_envs().any(|(name, value)| name == "MEMNOTER_INSTALLER" && value.is_some_and(|v| v == script)));
        assert_eq!(args(windows), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", RUN_IN_POWERSHELL]);
        for agent in [Agent::Claude, Agent::Codex] {
            for windows in [false, true] {
                assert!(installer_url(agent, windows).starts_with("https://"));
            }
        }
    }

    #[test]
    fn a_failure_is_told_from_the_installers_words() {
        for (words, failure) in [
            ("write error: No space left on device", Failure::Disk),
            ("curl: (6) Could not resolve host: claude.ai", Failure::Offline),
            ("Checksum verification failed", Failure::Damaged),
            ("File cannot be loaded because running scripts is disabled", Failure::Blocked),
            ("Something else", Failure::Installer),
        ] {
            assert_eq!(reason(words), failure, "{words}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn cancelling_a_running_step_ends_its_processes() {
        let dir = scratch("step");
        let pid = dir.join("pid");
        let mut command = Command::new("sh");
        command.args(["-c", "setsid sleep 60 & echo $! > \"$0\"; wait"]).arg(&pid);
        let cancel = Cancel::default();
        let stop = cancel.clone();
        let written = pid.clone();
        let waiter = std::thread::spawn(move || {
            while std::fs::read_to_string(&written).map_or(true, |text| text.trim().is_empty()) {
                std::thread::sleep(Duration::from_millis(10));
            }
            stop.store(true, Ordering::SeqCst);
        });
        assert_eq!(run_step(command, &cancel, Duration::from_secs(30)).unwrap_err(), Failure::Cancelled);
        waiter.join().unwrap();
        let child: i32 = std::fs::read_to_string(&pid).unwrap().trim().parse().unwrap();
        std::thread::sleep(Duration::from_millis(100));
        assert!(std::fs::read_to_string(format!("/proc/{child}/stat"))
            .map_or(true, |stat| stat.rsplit_once(") ").is_some_and(|(_, rest)| rest.starts_with('Z'))));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_download_estimate_counts_only_what_is_missing() {
        assert_eq!(megabytes(Agent::Claude, &[], false, true), 0);
        assert_eq!(megabytes(Agent::Claude, &[Piece::Connector], false, true), 11);
        assert_eq!(megabytes(Agent::Claude, &[Piece::Cli], false, true), 131);
        assert_eq!(megabytes(Agent::Claude, &[Piece::Cli], true, true), 458);
        assert_eq!(megabytes(Agent::Claude, &[Piece::Cli], false, false), 458);
        // The CLI's two sizes each add to whatever else is missing.
        let all = [Piece::Cli, Piece::Node, Piece::Connector];
        let node = node_build().map_or(0, |build| build.megabytes);
        assert_eq!(megabytes(Agent::Claude, &all, false, true), 131 + node + 11);
        assert_eq!(megabytes(Agent::Claude, &all, false, false), 458 + node + 11);
        assert_eq!(megabytes(Agent::Codex, &[Piece::Cli, Piece::Connector], false, false), 203);
    }
}
