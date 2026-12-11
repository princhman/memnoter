use crate::{BundleStore, Cancellation, Progress, BUNDLE_URL};
use anyhow::Result;
use std::path::{Path, PathBuf};
pub(crate) fn binary(tree: &Path, name: &str) -> PathBuf {
    tree.join("bin")
        .join(crate::bundle::platform().unwrap_or("unsupported"))
        .join(if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.into()
        })
}
pub fn engine_path(root: &Path) -> PathBuf {
    binary(&root.join("bundle/tree"), "pdftex")
}
/// Download the shared native toolchain. Format initialization is owned by Compiler.
pub fn install_engine(
    root: &Path,
    cancel: &Cancellation,
    progress: &(dyn Fn(Progress) + Sync),
) -> Result<PathBuf> {
    let store = BundleStore::new(root.join("bundle"), BUNDLE_URL.into());
    store.install(cancel, progress)?;
    Ok(engine_path(root))
}
