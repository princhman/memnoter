//! The localhost bridge the browser extension saves into. The contract is
//! apps/browser-extension/BRIDGE.md.
use memnoter_core::{saved_pages, Core};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;

const PORTS: [u16; 5] = [47113, 47114, 47115, 47116, 47117];
const MAX_BODY: u64 = 50 * 1024 * 1024;
const MAX_HEAD: u64 = 16 * 1024;
const MAX_CONNECTIONS: usize = 8;
const TOKEN_FILE: &str = "bridge-token";

struct Shared {
    core: Arc<Core>,
    enabled: AtomicBool,
    token: RwLock<String>,
    /// Where References settings say new items go, passed on to the extension.
    destinations: RwLock<Value>,
    changed: Box<dyn Fn() + Send + Sync>,
    connections: AtomicUsize,
}

pub struct Bridge {
    shared: Arc<Shared>,
    /// Set once the server is listening; it starts the first time References is on.
    port: Mutex<Option<u16>>,
}

#[derive(Serialize)]
pub struct Pairing {
    token: String,
    port: Option<u16>,
}

fn new_token() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}

/// Kept beside the database, not in it: it never syncs or enters a backup.
fn write_token(core: &Core, token: &str) -> std::io::Result<()> {
    let path = core.data_dir().join(TOKEN_FILE);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(token.as_bytes())
}

impl Bridge {
    pub fn new(core: Arc<Core>, changed: impl Fn() + Send + Sync + 'static) -> Self {
        let token = std::fs::read_to_string(core.data_dir().join(TOKEN_FILE))
            .ok()
            .filter(|token| token.len() >= 32)
            .unwrap_or_else(|| {
                let token = new_token();
                if let Err(error) = write_token(&core, &token) {
                    eprintln!("Unable to keep the pairing token: {error}");
                }
                token
            });
        Self {
            shared: Arc::new(Shared {
                core,
                enabled: AtomicBool::new(false),
                token: RwLock::new(token),
                destinations: RwLock::new(Value::Null),
                changed: Box::new(changed),
                connections: AtomicUsize::new(0),
            }),
            port: Mutex::new(None),
        }
    }

    fn set_enabled(&self, enabled: bool) -> Result<(), String> {
        self.shared.enabled.store(enabled, Ordering::SeqCst);
        let mut port = self.port.lock().unwrap();
        if !enabled || port.is_some() {
            return Ok(());
        }
        let (listener, bound) = PORTS
            .iter()
            .find_map(|&port| Some((TcpListener::bind((Ipv4Addr::LOCALHOST, port)).ok()?, port)))
            .ok_or("The browser extension can't connect: ports 47113 to 47117 are all in use.")?;
        let shared = self.shared.clone();
        std::thread::spawn(move || serve(listener, shared));
        *port = Some(bound);
        Ok(())
    }

    fn pairing(&self) -> Pairing {
        Pairing {
            token: self.shared.token.read().unwrap().clone(),
            port: *self.port.lock().unwrap(),
        }
    }
}

#[tauri::command]
pub fn set_reference_bridge(
    bridge: tauri::State<'_, Bridge>,
    enabled: bool,
    destinations: Value,
) -> Result<(), String> {
    *bridge.shared.destinations.write().unwrap() = destinations;
    bridge.set_enabled(enabled)
}

#[tauri::command]
pub fn reference_bridge(bridge: tauri::State<'_, Bridge>) -> Pairing {
    bridge.pairing()
}

#[tauri::command]
pub fn regenerate_reference_bridge_token(
    bridge: tauri::State<'_, Bridge>,
) -> Result<Pairing, String> {
    let token = new_token();
    write_token(&bridge.shared.core, &token).map_err(|error| error.to_string())?;
    *bridge.shared.token.write().unwrap() = token;
    Ok(bridge.pairing())
}

fn serve(listener: TcpListener, shared: Arc<Shared>) {
    let Ok(address) = listener.local_addr() else { return };
    for stream in listener.incoming() {
        let Ok(stream) = stream else { continue };
        if shared.connections.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
            shared.connections.fetch_sub(1, Ordering::SeqCst);
            continue;
        }
        let shared = shared.clone();
        std::thread::spawn(move || {
            if let Err(error) = connection(stream, address.port(), &shared) {
                eprintln!("Browser extension request: {error}");
            }
            shared.connections.fetch_sub(1, Ordering::SeqCst);
        });
    }
}

struct Failure {
    status: u16,
    code: &'static str,
    message: String,
}

fn fail(status: u16, code: &'static str, message: impl Into<String>) -> Failure {
    Failure { status, code, message: message.into() }
}

fn bad(message: impl Into<String>) -> Failure {
    fail(400, "bad_request", message)
}

fn not_found(message: &str) -> Failure {
    fail(404, "not_found", message)
}

fn connection(mut stream: TcpStream, port: u16, shared: &Shared) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;
    let reply = request(&mut BufReader::new(&stream), port, shared);
    let (status, body) = match reply {
        Ok(body) => (200, body),
        Err(failure) => (
            failure.status,
            json!({ "error": { "code": failure.code, "message": failure.message } }),
        ),
    };
    let body = body.to_string();
    // No Access-Control-Allow-* headers: web pages may not read replies.
    write!(
        stream,
        "HTTP/1.1 {status} \r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )?;
    // Read what a refused client is still sending, or closing resets the
    // connection before it sees the reply.
    stream.shutdown(Shutdown::Write)?;
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    let _ = std::io::copy(&mut stream.take(MAX_BODY * 2), &mut std::io::sink());
    Ok(())
}

/// Checks who is asking before reading any body.
fn request(
    reader: &mut impl BufRead,
    port: u16,
    shared: &Shared,
) -> Result<Value, Failure> {
    let mut head = reader.by_ref().take(MAX_HEAD);
    let mut line = move || -> Result<String, Failure> {
        let mut line = String::new();
        head.read_line(&mut line).map_err(|_| bad("Unreadable request"))?;
        if !line.ends_with('\n') {
            return Err(bad("Incomplete or oversized request"));
        }
        Ok(line.trim_end().to_owned())
    };
    let start = line()?;
    let mut parts = start.split(' ');
    let (Some(method), Some(path)) = (parts.next(), parts.next()) else {
        return Err(bad("Invalid request line"));
    };
    let (mut host, mut origin, mut authorization, mut length) = (None, None, None, None);
    loop {
        let header = line()?;
        if header.is_empty() {
            break;
        }
        let Some((name, value)) = header.split_once(':') else {
            return Err(bad("Invalid header"));
        };
        let slot = match name.to_ascii_lowercase().as_str() {
            "host" => &mut host,
            "origin" => &mut origin,
            "authorization" => &mut authorization,
            "content-length" => &mut length,
            _ => continue,
        };
        if slot.replace(value.trim().to_owned()).is_some() {
            return Err(bad("Repeated header"));
        }
    }

    // DNS rebinding reaches this port under another name; web pages say who they are.
    if host.as_deref() != Some(format!("127.0.0.1:{port}").as_str()) {
        return Err(fail(403, "bad_request", "Unexpected Host"));
    }
    if origin.is_some_and(|origin| {
        let origin = origin.to_ascii_lowercase();
        origin.starts_with("http:") || origin.starts_with("https:")
    }) {
        return Err(fail(403, "bad_request", "Web pages can't use this"));
    }
    let token = shared.token.read().unwrap().clone();
    let presented = authorization.as_deref().and_then(|value| value.strip_prefix("Bearer "));
    if !presented.is_some_and(|presented| same(presented.as_bytes(), token.as_bytes())) {
        return Err(fail(401, "unauthorized", "Wrong or missing pairing token"));
    }

    let enabled = shared.enabled.load(Ordering::SeqCst);
    if (method, path) == ("GET", "/v1/status") {
        return Ok(json!({
            "app": "memnoter",
            "version": env!("CARGO_PKG_VERSION"),
            "referencesEnabled": enabled,
        }));
    }
    if !enabled {
        return Err(fail(403, "references_disabled", "References are turned off"));
    }
    let route: fn(&Core, &[u8]) -> Result<Value, Failure> = match (method, path) {
        ("GET", "/v1/modules") => return modules(shared),
        ("POST", "/v1/references") => reference,
        ("POST", "/v1/references/copy") => reference_copy,
        ("POST", "/v1/pages") => page,
        ("POST", "/v1/pages/find") => find_page,
        ("POST", "/v1/highlights") => highlight,
        ("POST", "/v1/groups") => group,
        ("POST", "/v1/undo") => undo,
        _ => return Err(not_found("Unknown path")),
    };
    let length: u64 = length
        .and_then(|length| length.parse().ok())
        .ok_or_else(|| bad("Missing Content-Length"))?;
    if length > MAX_BODY {
        return Err(fail(413, "payload_too_large", "The request is over 50 MB"));
    }
    let mut body = Vec::new();
    reader
        .take(length)
        .read_to_end(&mut body)
        .map_err(|_| bad("Unreadable body"))?;
    if body.len() as u64 != length {
        return Err(bad("Incomplete body"));
    }
    let reply = route(&shared.core, &body)?;
    (shared.changed)();
    Ok(reply)
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |diff, (a, b)| diff | (a ^ b)) == 0
}

fn run(core: &Core, command: &str, args: Value) -> Result<Value, Failure> {
    let result = memnoter_core::dispatch(core, command, &args.to_string())
        .map_err(|error| bad(error.to_string()))?;
    serde_json::from_str(&result).map_err(|error| bad(error.to_string()))
}

fn module_rows(core: &Core) -> Result<Vec<Value>, Failure> {
    Ok(run(core, "modules", json!({}))?
        .as_array()
        .cloned()
        .unwrap_or_default())
}

fn groups(core: &Core, module_id: &str) -> Result<Vec<Value>, Failure> {
    Ok(run(core, "references", json!({ "moduleId": module_id }))?["groups"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|group| json!({ "id": group["id"], "name": group["name"] }))
        .collect())
}

fn modules(shared: &Shared) -> Result<Value, Failure> {
    let core = &shared.core;
    let folders = run(core, "file_folder_items", json!({}))?;
    let modules = module_rows(core)?
        .into_iter()
        .map(|module| {
            let id = module["id"].as_str().unwrap_or_default();
            let folders: Vec<Value> = folders
                .as_array()
                .into_iter()
                .flatten()
                .filter(|item| item["kind"] == "folder" && item["deleted"] != true && item["module_id"] == id)
                .map(|folder| json!({ "id": folder["id"], "name": folder["name"] }))
                .collect();
            Ok(json!({ "id": id, "name": module["name"], "groups": groups(core, id)?, "folders": folders }))
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let destinations = shared.destinations.read().unwrap().clone();
    Ok(json!({ "modules": modules, "destinations": destinations }))
}

fn parse<'a, T: Deserialize<'a>>(body: &'a [u8]) -> Result<T, Failure> {
    serde_json::from_slice(body).map_err(|error| bad(error.to_string()))
}

fn check_module(core: &Core, module_id: &str) -> Result<(), Failure> {
    if !module_rows(core)?.iter().any(|module| module["id"] == module_id) {
        return Err(not_found("That module no longer exists"));
    }
    Ok(())
}

fn too_large() -> Failure {
    fail(413, "payload_too_large", "The saved page is over 50 MB")
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewReference {
    module_id: String,
    group_id: Option<String>,
    csl: Value,
    #[serde(default)]
    text: String,
    url: String,
}

/// "Reference". The page's copy follows, when `hasCopy` says there is none.
fn reference(core: &Core, body: &[u8]) -> Result<Value, Failure> {
    let new: NewReference = parse(body)?;
    if !new.csl["type"].is_string() {
        return Err(bad("csl must be a CSL-JSON item"));
    }
    check_module(core, &new.module_id)?;
    if let Some(group_id) = &new.group_id {
        if !groups(core, &new.module_id)?.iter().any(|group| group["id"] == group_id.as_str()) {
            return Err(not_found("That group no longer exists"));
        }
    }
    let citing = saved_pages::Citing {
        module_id: new.module_id,
        group_id: new.group_id,
        csl: new.csl,
        text: new.text,
        url: new.url,
    };
    let (done, has_copy) = saved_pages::reference_page(core.data_dir(), &core.db, citing).map_err(bad)?;
    Ok(json!({ "referenceId": done.reference_id, "citationKey": done.citation_key, "title": done.title,
        "quoteId": done.quote_id, "created": done.created, "quoted": done.quoted, "hasCopy": has_copy }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReferenceCopy {
    reference_id: String,
    #[serde(flatten)]
    page: saved_pages::Page,
}

/// The reference's page copy, captured or captured again.
fn reference_copy(core: &Core, body: &[u8]) -> Result<Value, Failure> {
    let new: ReferenceCopy = parse(body)?;
    let kept = saved_pages::set_reference_page(core.data_dir(), &core.db, &new.reference_id, new.page)
        .map_err(|error| not_found(&error.to_string()))?;
    if !kept {
        return Err(too_large());
    }
    Ok(json!({}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Destination {
    module_id: String,
    folder_id: Option<String>,
    url: String,
}

/// The place in Files; a folder since deleted means the module's root.
fn place(core: &Core, module_id: String, folder_id: Option<String>) -> Result<saved_pages::Place, Failure> {
    check_module(core, &module_id)?;
    let folders = run(core, "file_folder_items", json!({}))?;
    let folder_id = folder_id.filter(|id| {
        folders.as_array().into_iter().flatten().any(|item| item["id"] == id.as_str() && item["deleted"] != true)
    });
    Ok(saved_pages::Place { module_id, folder_id })
}

/// Whether Files already holds the page, so it needn't be captured.
fn find_page(core: &Core, body: &[u8]) -> Result<Value, Failure> {
    let new: Destination = parse(body)?;
    let place = place(core, new.module_id, new.folder_id)?;
    let found = saved_pages::existing_page(core.data_dir(), &core.db, &place, &new.url).map_err(bad)?;
    Ok(json!({ "documentId": found }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewPage {
    module_id: String,
    folder_id: Option<String>,
    /// Replace the module's saved page of this address.
    #[serde(default)]
    update: bool,
    #[serde(flatten)]
    page: saved_pages::Page,
}

fn page(core: &Core, body: &[u8]) -> Result<Value, Failure> {
    let new: NewPage = parse(body)?;
    let place = place(core, new.module_id, new.folder_id)?;
    let id = if new.update {
        saved_pages::update_page(core.data_dir(), &core.db, place, new.page)
    } else {
        saved_pages::save_page(core.data_dir(), &core.db, &place, new.page)
    }
    .map_err(bad)?
    .ok_or_else(too_large)?;
    Ok(json!({ "documentId": id }))
}

#[derive(Deserialize)]
struct NewHighlight {
    text: String,
    #[serde(flatten)]
    destination: Destination,
}

/// `documentId` is the saved page holding it; null means it is still to be saved.
fn highlight(core: &Core, body: &[u8]) -> Result<Value, Failure> {
    let NewHighlight { text, destination } = parse(body)?;
    let place = place(core, destination.module_id, destination.folder_id)?;
    let (id, created) = memnoter_core::highlight(&core.db, &place.module_id, &text, &destination.url).map_err(bad)?;
    let found = saved_pages::existing_page(core.data_dir(), &core.db, &place, &destination.url).map_err(bad)?;
    Ok(json!({ "highlightId": id, "created": created, "documentId": found }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewGroup {
    module_id: String,
    name: String,
}

fn group(core: &Core, body: &[u8]) -> Result<Value, Failure> {
    let new: NewGroup = parse(body)?;
    check_module(core, &new.module_id)?;
    let group = run(core, "create_reference_group", json!({ "moduleId": new.module_id, "name": new.name }))?;
    Ok(json!({ "id": group["id"], "name": group["name"] }))
}

/// Takes back what one Reference or Highlight added.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Undo {
    reference_id: Option<String>,
    quote_id: Option<String>,
    document_id: Option<String>,
}

fn undo(core: &Core, body: &[u8]) -> Result<Value, Failure> {
    let undo: Undo = parse(body)?;
    if let Some(id) = undo.reference_id {
        run(core, "delete_reference", json!({ "id": id }))?;
    } else if let Some(id) = undo.quote_id {
        run(core, "delete_reference_quote", json!({ "id": id }))?;
    }
    if let Some(id) = undo.document_id {
        run(core, "delete_document", json!({ "id": id }))?;
    }
    Ok(json!({}))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Sends one request to a real listener; `headers` replace the usual ones.
    fn send(port: u16, start: &str, headers: &[(&str, &str)], body: &str) -> (u16, String) {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let mut head = format!("{start} HTTP/1.1\r\n");
        for (name, value) in headers {
            head.push_str(&format!("{name}: {value}\r\n"));
        }
        if !headers.iter().any(|(name, _)| *name == "Content-Length") {
            head.push_str(&format!("Content-Length: {}\r\n", body.len()));
        }
        write!(stream, "{head}\r\n{body}").unwrap();
        stream.shutdown(Shutdown::Write).unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        (reply[9..12].parse().unwrap(), reply)
    }

    #[test]
    fn only_a_paired_local_client_gets_through_and_web_pages_never_do() {
        let dir = std::env::temp_dir().join(format!("memnoter-bridge-{}", uuid::Uuid::new_v4()));
        let core = Arc::new(Core::open(dir.clone()).unwrap());
        let changes = Arc::new(AtomicUsize::new(0));
        let counted = changes.clone();
        let bridge = Bridge::new(core.clone(), move || {
            counted.fetch_add(1, Ordering::SeqCst);
        });
        let token = bridge.pairing().token;
        assert!(token.len() >= 32);
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let shared = bridge.shared.clone();
        std::thread::spawn(move || serve(listener, shared));
        bridge.shared.enabled.store(true, Ordering::SeqCst);

        let host = format!("127.0.0.1:{port}");
        let auth = format!("Bearer {token}");
        let ok = [("Host", host.as_str()), ("Authorization", auth.as_str())];
        let with = |extra: (&'static str, &'static str)| [ok[0], ok[1], extra];

        let (status, reply) = send(port, "GET /v1/status", &ok, "");
        assert_eq!(status, 200);
        assert!(reply.contains(r#""referencesEnabled":true"#));
        assert!(!reply.to_ascii_lowercase().contains("access-control"));
        assert_eq!(
            send(port, "GET /v1/status", &with(("Origin", "chrome-extension://abc")), "").0,
            200
        );

        // A rebound name, a web page, and a missing or wrong token.
        let rebound = format!("evil.test:{port}");
        assert_eq!(send(port, "GET /v1/status", &[("Host", &rebound), ok[1]], "").0, 403);
        for origin in ["https://evil.test", "http://127.0.0.1:47113", "HTTPS://evil.test"] {
            let (status, reply) =
                send(port, "GET /v1/modules", &with(("Origin", origin)), "");
            assert_eq!(status, 403, "{origin}");
            assert!(!reply.to_ascii_lowercase().contains("access-control"));
        }
        assert_eq!(send(port, "OPTIONS /v1/pages", &with(("Origin", "https://evil.test")), "").0, 403);
        assert_eq!(send(port, "GET /v1/status", &[ok[0]], "").0, 401);
        assert_eq!(
            send(port, "GET /v1/status", &[ok[0], ("Authorization", "Bearer nope")], "").0,
            401
        );
        assert_eq!(
            send(port, "POST /v1/pages", &with(("Content-Length", "52428801")), "").0,
            413
        );

        // "Save page" makes a file and no reference.
        run(&core, "create_module", json!({ "name": "Memory" })).ok().unwrap();
        let module = module_rows(&core).ok().unwrap()[0]["id"].as_str().unwrap().to_owned();
        let csl = json!({ "type": "webpage", "title": "Spacing", "URL": "https://x.test/" });
        let page = json!({ "moduleId": module, "snapshotHtml": "<!DOCTYPE html><p>-->x</p>",
            "readerHtml": "<p>x</p>", "byline": "", "title": "Spacing: a/b", "url": "https://x.test/",
            "csl": csl });
        let (status, reply) = send(port, "POST /v1/pages", &ok, &page.to_string());
        assert_eq!(status, 200, "{reply}");
        let documents = || run(&core, "list_documents", json!({})).ok().unwrap();
        let library = || run(&core, "references", json!({ "moduleId": module })).ok().unwrap();
        assert_eq!(documents()[0]["kind"], "webpage");
        assert_eq!(documents()[0]["name"], "Spacing a b.html");
        assert_eq!(documents()[0]["referenceId"], Value::Null);
        assert_eq!(library()["references"], json!([]));

        // The page is already in Files, so "Reference" reuses it: nothing to capture.
        let send_ok = |path: &str, body: &Value| {
            let (status, reply) = send(port, &format!("POST {path}"), &ok, &body.to_string());
            assert_eq!(status, 200, "{path}: {reply}");
            serde_json::from_str::<Value>(reply.split_once("\r\n\r\n").unwrap().1).unwrap()
        };
        let new = json!({ "moduleId": module, "csl": csl, "url": "https://x.test/", "text": "x" });
        let first = send_ok("/v1/references", &new);
        assert_eq!((&first["hasCopy"], &first["created"]), (&json!(true), &json!(true)));
        let again = send_ok("/v1/references", &new);
        assert_eq!((&again["hasCopy"], &again["quoted"]), (&json!(true), &json!(false)));
        assert_eq!(library()["references"].as_array().unwrap().len(), 1);
        assert_eq!(library()["quotes"].as_array().unwrap().len(), 1);
        let id = first["referenceId"].clone();
        let copies = || {
            documents().as_array().unwrap().iter().filter(|doc| doc["referenceId"] == id).count()
        };
        assert_eq!(copies(), 1);
        assert_eq!(documents().as_array().unwrap().len(), 2);

        // "Update copy" replaces it.
        let mut update = page.clone();
        update["referenceId"] = id.clone();
        send_ok("/v1/references/copy", &update);
        assert_eq!((copies(), documents().as_array().unwrap().len()), (1, 2));

        // A page referenced first takes its copy after, then "Save page" and a
        // highlight reuse that copy.
        let other = json!({ "moduleId": module, "url": "https://y.test/",
            "csl": { "type": "webpage", "title": "Other", "URL": "https://y.test/" } });
        let reference = send_ok("/v1/references", &other);
        assert_eq!(reference["hasCopy"], false);
        let mut copy = page.clone();
        copy["referenceId"] = reference["referenceId"].clone();
        copy["url"] = json!("https://y.test/");
        send_ok("/v1/references/copy", &copy);
        let found = send_ok("/v1/pages/find", &json!({ "moduleId": module, "url": "https://y.test/#part" }));
        assert!(found["documentId"].is_string(), "{found}");
        let marked = send_ok("/v1/highlights", &json!({ "moduleId": module, "url": "https://y.test/", "text": "x" }));
        assert_eq!(marked["documentId"], found["documentId"]);
        assert_eq!(library()["highlights"].as_array().unwrap().len(), 1);
        send_ok("/v1/undo", &json!({ "quoteId": marked["highlightId"] }));
        assert_eq!(library()["highlights"], json!([]));
        send_ok("/v1/undo", &json!({ "referenceId": reference["referenceId"], "documentId": found["documentId"] }));
        assert_eq!(documents().as_array().unwrap().len(), 2);
        let group = send_ok("/v1/groups", &json!({ "moduleId": module, "name": "Week 2" }));
        assert_eq!(library()["groups"][0]["id"], group["id"]);

        // Referencing the saved file in the app lands on the same reference.
        let saved = documents().as_array().unwrap().iter()
            .find(|doc| doc["referenceId"].is_null()).unwrap()["id"].clone();
        run(&core, "reference_from_saved_page", json!({ "documentId": saved, "text": "y" }))
            .ok()
            .unwrap();
        assert_eq!(library()["references"].as_array().unwrap().len(), 1);
        assert_eq!(library()["quotes"].as_array().unwrap().len(), 2);
        assert_eq!(documents().as_array().unwrap().len(), 2);
        run(&core, "delete_reference", json!({ "id": id })).ok().unwrap();
        assert_eq!(documents().as_array().unwrap().len(), 1);
        assert!(changes.load(Ordering::SeqCst) > 1);

        // Off: only status answers. A regenerated token retires the old one.
        bridge.shared.enabled.store(false, Ordering::SeqCst);
        assert_eq!(send(port, "GET /v1/status", &ok, "").0, 200);
        let (status, reply) = send(port, "GET /v1/modules", &ok, "");
        assert_eq!(status, 403);
        assert!(reply.contains("references_disabled"));
        *bridge.shared.token.write().unwrap() = new_token();
        assert_eq!(send(port, "GET /v1/status", &ok, "").0, 401);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
