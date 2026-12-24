//! A saved page is shown in a sandboxed frame that runs no script, so the
//! viewer points its links at a marker host. Catching that navigation here
//! opens the link in the system browser and leaves the page where it was.
use tauri::{plugin::TauriPlugin, Manager, Runtime, Url};
use tauri_plugin_opener::OpenerExt;

/// Matches LINK_HOST in shared-ui's saved-page.ts.
const HOST: &str = "link.memnoter.invalid";

fn target(url: &Url) -> Option<Url> {
    let (_, target) = url.query_pairs().find(|(name, _)| name == "to")?;
    Url::parse(&target)
        .ok()
        .filter(|target| matches!(target.scheme(), "http" | "https" | "mailto"))
}

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("saved-page-links")
        .on_navigation(|webview, url| {
            if url.host_str() != Some(HOST) {
                return true;
            }
            if let Some(target) = target(url) {
                let opener = webview.app_handle().opener();
                if let Err(error) = opener.open_url(target.as_str(), None::<&str>) {
                    eprintln!("Unable to open a saved page's link: {error}");
                }
            }
            false
        })
        .build()
}
