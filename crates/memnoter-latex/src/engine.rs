use crate::{bundle::atomic_write, content_hash, Cancellation, Progress};
use anyhow::{bail, Context, Result};
use flate2::read::GzDecoder;
use std::{
    fs,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};

fn release() -> Result<(&'static str, &'static str)> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => Ok((
            "x86_64-unknown-linux-musl.tar.gz",
            "bbb77298b9d1a2b911e725cb044c5d9249dc6743f0cd489f4d0cf348a4a18491",
        )),
        ("macos", "aarch64") => Ok((
            "aarch64-apple-darwin.tar.gz",
            "5678e29cd13eb2b6d98566ad9a428e9e3ffa7d5c68b3928e944cbd363d33ac36",
        )),
        ("macos", "x86_64") => Ok((
            "x86_64-apple-darwin.tar.gz",
            "0731bf54591dbb2dcb06eb24cc4226cf3356cc69ed3bdfafba5f7bb2af7ec126",
        )),
        ("windows", "x86_64") => Ok((
            "x86_64-pc-windows-msvc.zip",
            "da98c5bfaa09e62dd394fc04aa2ebd0d32264709e49726884931a3a975e69c53",
        )),
        _ => bail!("No pinned Tectonic release for this platform"),
    }
}
pub fn engine_path(root: &Path) -> PathBuf {
    root.join(if cfg!(windows) {
        "tectonic-0.16.0.exe"
    } else {
        "tectonic-0.16.0"
    })
}
pub(crate) fn download_size(root: &Path, cancel: &Cancellation) -> Result<u64> {
    if let (Ok(data), Ok(digest)) = (
        fs::read(engine_path(root)),
        fs::read_to_string(root.join("engine.sha256")),
    ) {
        if content_hash(&data) == digest {
            return Ok(0);
        }
    }
    let (asset, _) = release()?;
    crate::download::content_length(&format!("https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.16.0/tectonic-0.16.0-{asset}"), cancel)
}
pub fn install_engine(
    root: &Path,
    cancel: &Cancellation,
    progress: &(dyn Fn(Progress) + Sync),
) -> Result<PathBuf> {
    fs::create_dir_all(root)?;
    let path = engine_path(root);
    // Validate every reuse against the hash recorded only after archive verification.
    if let (Ok(data), Ok(digest)) = (
        fs::read(&path),
        fs::read_to_string(root.join("engine.sha256")),
    ) {
        if content_hash(&data) == digest {
            return Ok(path);
        }
    }
    let (asset, pin) = release()?;
    let url=format!("https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%400.16.0/tectonic-0.16.0-{asset}");
    let downloaded = std::sync::Mutex::new(0);
    let data = crate::download::download(&url, None, 64 * 1024 * 1024, cancel, &|bytes, total| {
        let mut downloaded = downloaded.lock().unwrap();
        *downloaded += bytes;
        progress(Progress {
            phase: "engine".into(),
            bytes: *downloaded,
            total,
        });
    })?;
    if content_hash(&data) != pin {
        bail!("Tectonic release SHA-256 mismatch");
    }
    let mut executable = Vec::new();
    if asset.ends_with(".zip") {
        let mut zip = zip::ZipArchive::new(Cursor::new(data))?;
        zip.by_name("tectonic.exe")?
            .take(100 * 1024 * 1024)
            .read_to_end(&mut executable)?;
    } else {
        for entry in tar::Archive::new(GzDecoder::new(Cursor::new(data))).entries()? {
            let entry = entry?;
            if entry.path()?.file_name().is_some_and(|n| n == "tectonic")
                && entry.header().entry_type().is_file()
            {
                entry
                    .take(100 * 1024 * 1024 + 1)
                    .read_to_end(&mut executable)?;
                break;
            }
        }
    }
    if executable.len() > 100 * 1024 * 1024 {
        bail!("Tectonic executable too large");
    }
    if executable.is_empty() {
        bail!("Tectonic executable missing from release");
    }
    cancel.check()?;
    atomic_write(&path, &executable)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
    }
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        if !Command::new("/usr/bin/codesign")
            .args(["--verify"])
            .arg(&path)
            .status()?
            .success()
        {
            if !Command::new("/usr/bin/codesign")
                .args(["--force", "--sign", "-"])
                .arg(&path)
                .status()?
                .success()
            {
                bail!("Could not sign Tectonic");
            }
        }
    }
    atomic_write(
        &root.join("engine.sha256"),
        content_hash(&fs::read(&path).context("Read installed engine")?).as_bytes(),
    )?;
    Ok(path)
}
