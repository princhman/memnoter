use std::ffi::OsString;
use std::io;
use std::path::{Component, Path, PathBuf};

pub(super) fn directory(selected: Option<OsString>, production: &Path) -> io::Result<PathBuf> {
    let selected = selected.filter(|value| !value.is_empty()).ok_or_else(|| {
        io::Error::new(io::ErrorKind::PermissionDenied,
            "Debug builds require disposable data. Use bun run dev:copy, or set MEMNOTER_DATA_DIR to an absolute disposable directory.")
    })?;
    let selected = PathBuf::from(selected);
    if !selected.is_absolute() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "MEMNOTER_DATA_DIR must be absolute",
        ));
    }
    let selected = location(&selected);
    let production = location(production);
    if selected.starts_with(&production) || production.starts_with(&selected) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "MEMNOTER_DATA_DIR must be separate from the installed app's data. Use bun run dev:copy.",
        ));
    }
    Ok(selected)
}

fn location(path: &Path) -> PathBuf {
    let mut resolved = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                resolved.pop();
            }
            other => resolved.push(other.as_os_str()),
        }
        if let Ok(canonical) = resolved.canonicalize() {
            resolved = canonical;
        }
    }
    resolved
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_launch_requires_an_explicit_unrelated_directory() {
        let base = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("memnoter-launch-{}", std::process::id()));
        let production = base.join("installed");
        for selected in [
            None,
            Some(OsString::new()),
            Some("relative".into()),
            Some(production.clone().into_os_string()),
            Some(base.clone().into_os_string()),
            Some(production.join("child").into_os_string()),
            Some(base.join("missing/../installed/child").into_os_string()),
        ] {
            assert!(directory(selected, &production).is_err());
        }
        let copy = base.join("installed-copy");
        assert_eq!(
            directory(Some(copy.clone().into_os_string()), &production).unwrap(),
            copy
        );
        assert!(!base.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_cannot_disguise_the_production_directory() {
        let base = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("memnoter-launch-alias-{}", std::process::id()));
        std::fs::create_dir_all(base.join("installed")).unwrap();
        std::os::unix::fs::symlink(base.join("installed"), base.join("alias")).unwrap();
        let result = directory(
            Some(base.join("alias/new").into_os_string()),
            &base.join("installed"),
        );
        std::fs::remove_dir_all(&base).unwrap();
        assert!(result.is_err());
    }
}
