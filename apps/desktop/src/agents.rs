//! Agent chat: finds the user's Claude Code or Codex CLI, installs the matching
//! ACP adapter into the app data directory, and relays JSON lines to it. The
//! ACP client runs in the webview, which can only name one of the two agents.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Copy, Debug, PartialEq)]
enum Agent {
    Claude,
    Codex,
}

impl Agent {
    fn parse(id: &str) -> Result<Self, String> {
        match id {
            "claude" => Ok(Self::Claude),
            "codex" => Ok(Self::Codex),
            _ => Err("Unknown agent.".into()),
        }
    }
    fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
    fn minimum(self) -> [u64; 3] {
        match self {
            Self::Claude => [2, 1, 327],
            Self::Codex => [0, 166, 0],
        }
    }
    // Pinned versions; package-lock.json carries the integrity of every file.
    fn package(self) -> (&'static str, &'static str, &'static str) {
        match self {
            Self::Claude => (
                "0.119.2",
                include_str!("../agents/claude/package.json"),
                include_str!("../agents/claude/package-lock.json"),
            ),
            Self::Codex => (
                "2.17.0",
                include_str!("../agents/codex/package.json"),
                include_str!("../agents/codex/package-lock.json"),
            ),
        }
    }
    fn entry(self) -> &'static str {
        match self {
            Self::Claude => "node_modules/@agentclientprotocol/claude-agent-acp/dist/index.js",
            Self::Codex => "node_modules/@agentclientprotocol/codex-acp/dist/index.js",
        }
    }
    fn install_dir(self, data: &Path) -> PathBuf {
        data.join("agents").join(format!("{}-{}", self.id(), self.package().0))
    }
}

const NODE_MINIMUM: [u64; 3] = [22, 0, 0];

/// GUI apps often get a shorter PATH than a terminal, so ask the login shell
/// and add the usual install directories.
fn search_path() -> &'static OsString {
    static PATH: OnceLock<OsString> = OnceLock::new();
    PATH.get_or_init(|| {
        let mut dirs: Vec<PathBuf> = Vec::new();
        let mut add = |value: &std::ffi::OsStr| {
            for dir in std::env::split_paths(value) {
                if dir.is_absolute() && !dirs.contains(&dir) {
                    dirs.push(dir);
                }
            }
        };
        #[cfg(unix)]
        if let Some(shell) = std::env::var_os("SHELL") {
            let mut command = Command::new(shell);
            command.args(["-ilc", "printf '\\n__PATH__%s\\n' \"$PATH\""]);
            if let Some(output) = output_within(command, Duration::from_secs(5)) {
                if let Some(path) = output.lines().rev().find_map(|line| line.strip_prefix("__PATH__")) {
                    add(path.as_ref());
                }
            }
        }
        if let Some(path) = std::env::var_os("PATH") {
            add(&path);
        }
        if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
            for dir in [".local/bin", ".npm-global/bin", ".volta/bin", ".bun/bin"] {
                add(home.join(dir).as_os_str());
            }
        }
        for dir in ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"] {
            add(dir.as_ref());
        }
        std::env::join_paths(dirs).unwrap_or_default()
    })
}

fn find(name: &str) -> Option<PathBuf> {
    let names: Vec<String> = if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.into()]
    };
    std::env::split_paths(search_path())
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)))
        .find(|path| path.is_file())
}

/// Stdout of a short command, or nothing if it fails or hangs.
fn output_within(mut command: Command, limit: Duration) -> Option<String> {
    command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    own_group(&mut command);
    let mut child = command.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        let _ = send.send(text);
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                // A child it left behind can hold the pipe open.
                let text = receive.recv_timeout(limit.saturating_sub(started.elapsed()).max(Duration::from_secs(1)));
                if text.is_err() {
                    kill_group(child.id());
                }
                return status.success().then(|| text.ok()).flatten();
            }
            Ok(None) if started.elapsed() < limit => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                kill_tree(child.id());
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn version(text: &str) -> Option<[u64; 3]> {
    let start = text.find(|c: char| c.is_ascii_digit())?;
    let mut parts = text[start..]
        .split(|c: char| !c.is_ascii_digit())
        .map(|part| part.parse().ok());
    Some([parts.next()??, parts.next()??, parts.next()??])
}

fn version_of(path: &Path) -> Option<[u64; 3]> {
    let mut command = Command::new(path);
    command.arg("--version").env("PATH", search_path());
    version(&output_within(command, Duration::from_secs(10))?)
}

#[derive(Serialize)]
pub struct Probe {
    /// "ready", "cli-missing", "cli-old", "node-missing" or "not-installed".
    state: &'static str,
    version: Option<String>,
    minimum: String,
}

struct Tools {
    cli: PathBuf,
    node: PathBuf,
}

fn probe(agent: Agent, data: &Path) -> (Probe, Option<Tools>) {
    let text = |v: [u64; 3]| format!("{}.{}.{}", v[0], v[1], v[2]);
    let report = |state, found: Option<[u64; 3]>| Probe {
        state,
        version: found.map(text),
        minimum: text(agent.minimum()),
    };
    let Some(cli) = find(agent.id()) else {
        return (report("cli-missing", None), None);
    };
    let found = version_of(&cli);
    if found.is_none_or(|v| v < agent.minimum()) {
        return (report("cli-old", found), None);
    }
    let node = find("node").filter(|node| version_of(node).is_some_and(|v| v >= NODE_MINIMUM));
    let Some(node) = node else {
        return (report("node-missing", found), None);
    };
    let state = if agent.install_dir(data).join(agent.entry()).is_file() {
        "ready"
    } else {
        "not-installed"
    };
    (report(state, found), Some(Tools { cli, node }))
}

fn install(agent: Agent, data: &Path, agents: &Agents) -> Result<(), String> {
    static INSTALLING: Mutex<()> = Mutex::new(());
    let _one = INSTALLING.lock().unwrap_or_else(|e| e.into_inner());
    let target = agent.install_dir(data);
    if target.join(agent.entry()).is_file() {
        return Ok(());
    }
    let npm = find("npm").ok_or("npm was not found. Install Node.js 22 or newer.")?;
    let staging = data.join("agents").join(format!(".install-{}", agent.id()));
    let io = |e: std::io::Error| e.to_string();
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging).map_err(io)?;
    let (_, package, lock) = agent.package();
    std::fs::write(staging.join("package.json"), package).map_err(io)?;
    std::fs::write(staging.join("package-lock.json"), lock).map_err(io)?;
    let mut command = Command::new(npm);
    command
        // Optional dependencies are the bundled CLIs; we use the user's own.
        .args(["ci", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund"])
        .current_dir(&staging)
        .env("PATH", search_path());
    let output = agents.run_until_quit(command)?;
    if !output.status.success() {
        let _ = std::fs::remove_dir_all(&staging);
        let error = String::from_utf8_lossy(&output.stderr);
        return Err(tail(&error, 600).to_string());
    }
    let _ = std::fs::remove_dir_all(&target);
    std::fs::rename(&staging, &target).map_err(io)?;
    // Drop adapters an earlier app version installed.
    let prefix = format!("{}-", agent.id());
    for entry in std::fs::read_dir(data.join("agents")).map_err(io)?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix) && entry.path() != target {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
    Ok(())
}

fn tail(text: &str, max: usize) -> &str {
    let mut start = text.len().saturating_sub(max);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// Codex merges this over the user's config: no shell, no file or web access,
/// none of their MCP servers, plugins, hooks or project instructions.
fn codex_config(mcp_servers: &[String]) -> serde_json::Value {
    let mut features = serde_json::Map::new();
    for name in [
        "shell_tool", "unified_exec", "shell_snapshot", "view_image", "apps", "plugins",
        "remote_plugin", "hooks", "image_generation", "in_app_browser", "browser_use",
        "browser_use_external", "computer_use", "multi_agent", "goals", "tool_suggest",
        "skill_mcp_dependency_install", "workspace_dependencies",
    ] {
        features.insert(name.into(), false.into());
    }
    let servers: serde_json::Map<_, _> = mcp_servers
        .iter()
        .map(|name| (name.clone(), serde_json::json!({ "enabled": false })))
        .collect();
    serde_json::json!({
        "features": features,
        "mcp_servers": servers,
        "web_search": "disabled",
        "project_doc_max_bytes": 0,
        "sandbox_mode": "read-only",
        "approval_policy": "on-request",
    })
}

fn codex_mcp_servers(cli: &Path) -> Result<Vec<String>, String> {
    let mut command = Command::new(cli);
    command.args(["mcp", "list", "--json"]).env("PATH", search_path());
    // Starting without this list would load the user's own servers.
    let output = output_within(command, Duration::from_secs(15))
        .ok_or("Codex could not list its MCP servers.")?;
    let servers: Vec<serde_json::Value> =
        serde_json::from_str(&output).map_err(|_| "Codex could not list its MCP servers.")?;
    Ok(servers
        .iter()
        .filter_map(|server| server["name"].as_str().map(String::from))
        .collect())
}

/// The agent starts in an empty directory that only Memnoter writes. It is
/// emptied only while no agent is running in it.
fn workspace(data: &Path, in_use: bool) -> Result<PathBuf, String> {
    let path = data.join("agents").join("workspace");
    if !in_use {
        let _ = std::fs::remove_dir_all(&path);
    }
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}

fn command(agent: Agent, tools: &Tools, data: &Path, in_use: bool) -> Result<Command, String> {
    let mut command = Command::new(&tools.node);
    command
        .arg(agent.install_dir(data).join(agent.entry()))
        .current_dir(workspace(data, in_use)?);
    // A terminal launched from inside an agent session would mark the child as nested.
    for (name, _) in std::env::vars_os() {
        let name = name.to_string_lossy().into_owned();
        if name == "CLAUDECODE"
            || name == "NODE_OPTIONS"
            || ["CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_SSE_PORT", "CLAUDE_CODE_SESSION", "CLAUDE_CODE_CHILD"]
                .iter()
                .any(|prefix| name.starts_with(prefix))
        {
            command.env_remove(name);
        }
    }
    command.env("PATH", search_path());
    match agent {
        Agent::Claude => {
            command
                .env("CLAUDE_CODE_EXECUTABLE", &tools.cli)
                .env("ENABLE_CLAUDEAI_MCP_SERVERS", "false")
                .env("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1");
        }
        Agent::Codex => {
            let config = codex_config(&codex_mcp_servers(&tools.cli)?);
            command
                .env("CODEX_PATH", &tools.cli)
                .env("CODEX_CONFIG", config.to_string())
                .env("INITIAL_AGENT_MODE", "read-only")
                .env("CODEX_ACP_PROMPT_SUGGESTIONS", "false")
                .env("NO_BROWSER", "1");
        }
    }
    Ok(command)
}

fn own_group(command: &mut Command) {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(command, 0);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(command, 0x0800_0000); // no console
}

/// What is left of a group whose leader has already gone.
fn kill_group(pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
    #[cfg(windows)]
    kill_tree(pid);
}

/// The adapter starts the CLI, which may start more; end them all.
fn kill_tree(pid: u32) {
    #[cfg(unix)]
    {
        // Children that made their own group are only reachable by parentage.
        #[cfg_attr(not(target_os = "linux"), allow(unused_mut))]
        let mut tree = vec![pid as i32];
        #[cfg(target_os = "linux")]
        {
            let parents: Vec<(i32, i32)> = std::fs::read_dir("/proc")
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(|entry| {
                    let pid: i32 = entry.file_name().to_str()?.parse().ok()?;
                    let stat = std::fs::read_to_string(entry.path().join("stat")).ok()?;
                    let parent = stat.rsplit_once(") ")?.1.split(' ').nth(1)?.parse().ok()?;
                    Some((pid, parent))
                })
                .collect();
            let mut next = 0;
            while next < tree.len() {
                let parent = tree[next];
                tree.extend(parents.iter().filter(|p| p.1 == parent).map(|p| p.0));
                next += 1;
            }
        }
        for pid in &tree {
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
                libc::kill(*pid, libc::SIGKILL);
            }
        }
    }
    #[cfg(windows)]
    {
        let mut command = Command::new("taskkill");
        command.args(["/PID", &pid.to_string(), "/T", "/F"]);
        own_group(&mut command);
        let _ = command.status();
    }
}

struct Running {
    window: String,
    /// A side job, which the window's own agent neither stops nor is stopped by.
    aside: bool,
    pid: u32,
    stdin: Arc<Mutex<ChildStdin>>,
    exited: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Agents {
    next: AtomicU64,
    running: Mutex<HashMap<u64, Running>>,
    /// Installers at work, so that quitting ends them.
    installing: Mutex<HashSet<u32>>,
    /// How often each window, or (under "") everything, was told to stop. A
    /// start that began before the latest time must not go through.
    stops: Mutex<HashMap<String, u64>>,
}

type Stops = (u64, u64);

impl Agents {
    fn stop_where(&self, matches: impl Fn(u64, &Running) -> bool) {
        let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
        running.retain(|id, agent| {
            if !matches(*id, agent) {
                return true;
            }
            // A reaped pid may already belong to another process.
            if !agent.exited.load(Ordering::SeqCst) {
                kill_tree(agent.pid);
            }
            false
        });
    }
    fn stops(&self, window: &str) -> Stops {
        let stops = self.stops.lock().unwrap_or_else(|e| e.into_inner());
        let count = |key| stops.get(key).copied().unwrap_or(0);
        (count(window), count(""))
    }
    fn count_stop(&self, window: &str) {
        *self.stops.lock().unwrap_or_else(|e| e.into_inner()).entry(window.into()).or_default() += 1;
    }
    /// The window closed.
    pub fn stop_window(&self, label: &str) {
        self.count_stop(label);
        self.stop_where(|_, agent| agent.window == label);
    }
    /// Quitting, or the feature was turned off.
    pub fn stop_all(&self) {
        self.count_stop("");
        self.stop_where(|_, _| true);
        for pid in self.installing.lock().unwrap_or_else(|e| e.into_inner()).iter() {
            kill_tree(*pid);
        }
    }
    /// Makes room for the window's next agent.
    fn replace(&self, window: &str) {
        self.stop_where(|_, agent| agent.window == window && !agent.aside);
    }
    fn busy(&self) -> bool {
        self.running.lock().unwrap_or_else(|e| e.into_inner())
            .values().any(|agent| !agent.exited.load(Ordering::SeqCst))
    }
    /// Like `output`, but `stop_all` ends it and everything it started.
    fn run_until_quit(&self, mut command: Command) -> Result<std::process::Output, String> {
        command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        own_group(&mut command);
        let started = self.stops("").1;
        let child = command.spawn().map_err(|e| e.to_string())?;
        let pid = child.id();
        self.installing.lock().unwrap_or_else(|e| e.into_inner()).insert(pid);
        if self.stops("").1 != started {
            kill_tree(pid);
        }
        let output = child.wait_with_output().map_err(|e| e.to_string());
        self.installing.lock().unwrap_or_else(|e| e.into_inner()).remove(&pid);
        output
    }
    /// `since` is `stops(window)` from when this start began.
    fn add(&self, window: &str, aside: bool, since: Stops, mut command: Command, send: impl Fn(Event) + Send + Sync + 'static) -> Result<u64, String> {
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        own_group(&mut command);
        let mut child: Child = command.spawn().map_err(|e| e.to_string())?;
        let pipes = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let (Some(stdin), Some(stdout), Some(mut stderr)) = pipes else {
            kill_tree(child.id());
            return Err("Could not connect to the agent.".into());
        };
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let exited = Arc::new(AtomicBool::new(false));
        let send = Arc::new(send);
        let pid = child.id();
        {
            let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            running.insert(id, Running {
                window: window.into(),
                aside,
                pid,
                stdin: Arc::new(Mutex::new(stdin)),
                exited: exited.clone(),
            });
        }
        if self.stops(window) != since {
            self.stop_where(|other, _| other == id);
            let _ = child.wait();
            return Err("The agent was stopped.".into());
        }
        let kept = Arc::new(Mutex::new(Vec::new()));
        let errors = kept.clone();
        let (drained, errors_read) = std::sync::mpsc::channel::<()>();
        std::thread::spawn(move || {
            let mut buffer = [0; 4096];
            while let Ok(count @ 1..) = stderr.read(&mut buffer) {
                let mut kept = errors.lock().unwrap_or_else(|e| e.into_inner());
                kept.extend_from_slice(&buffer[..count]);
                if kept.len() > 8192 {
                    let cut = kept.len() - 4096;
                    kept.drain(..cut);
                }
            }
            let _ = drained.send(());
        });
        let (done, read) = std::sync::mpsc::channel::<()>();
        let lines = send.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                lines(Event::Line { line });
            }
            let _ = done.send(());
        });
        std::thread::spawn(move || {
            let code = child.wait().ok().and_then(|status| status.code());
            exited.store(true, Ordering::SeqCst);
            // An adapter that crashed can leave the CLI running, holding its pipes.
            kill_group(pid);
            // A child that left the group can hold either pipe open.
            let _ = read.recv_timeout(Duration::from_secs(5));
            let _ = errors_read.recv_timeout(Duration::from_secs(5));
            let stderr = String::from_utf8_lossy(&kept.lock().unwrap_or_else(|e| e.into_inner())).into_owned();
            send(Event::Exit { code, stderr: tail(&stderr, 2000).to_string() });
        });
        Ok(id)
    }
    fn write(&self, id: u64, line: &str) -> Result<(), String> {
        let stdin = self.running.lock().unwrap_or_else(|e| e.into_inner())
            .get(&id).map(|agent| agent.stdin.clone())
            .ok_or("The agent is not running.")?;
        let mut stdin = stdin.lock().unwrap_or_else(|e| e.into_inner());
        stdin.write_all(line.as_bytes())
            .and_then(|()| stdin.write_all(b"\n"))
            .and_then(|()| stdin.flush())
            .map_err(|e| e.to_string())
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Line { line: String },
    Exit { code: Option<i32>, stderr: String },
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

fn data_dir(window: &WebviewWindow) -> PathBuf {
    window.state::<Arc<memnoter_core::Core>>().data_dir().to_path_buf()
}

#[tauri::command]
pub async fn agent_probe(window: WebviewWindow, agent: String) -> Result<Probe, String> {
    let agent = Agent::parse(&agent)?;
    let data = data_dir(&window);
    blocking(move || Ok(probe(agent, &data).0)).await
}

#[tauri::command]
pub async fn agent_install(window: WebviewWindow, agent: String) -> Result<(), String> {
    let agent = Agent::parse(&agent)?;
    let data = data_dir(&window);
    blocking(move || install(agent, &data, &window.state::<Agents>())).await
}

/// Returns the running id and the directory to open the session in.
#[tauri::command]
pub async fn agent_start(window: WebviewWindow, agent: String, aside: bool, events: Channel<Event>) -> Result<(u64, String), String> {
    let agent = Agent::parse(&agent)?;
    let data = data_dir(&window);
    let label = window.label().to_string();
    // Read before anything slow, so a close or quit meanwhile cancels the start.
    let since = window.state::<Agents>().stops(&label);
    blocking(move || {
        let agents = window.state::<Agents>();
        // One agent per window, also after a reload.
        if !aside {
            agents.replace(&label);
        }
        let (report, tools) = probe(agent, &data);
        let tools = tools.filter(|_| report.state == "ready").ok_or(report.state)?;
        let command = command(agent, &tools, &data, agents.busy())?;
        let cwd = data.join("agents").join("workspace").to_string_lossy().into_owned();
        let id = agents.add(&label, aside, since, command, move |event| {
            let _ = events.send(event);
        })?;
        Ok((id, cwd))
    })
    .await
}

#[tauri::command]
pub async fn agent_send(window: WebviewWindow, id: u64, line: String) -> Result<(), String> {
    if line.contains('\n') {
        return Err("One message per line.".into());
    }
    blocking(move || window.state::<Agents>().write(id, &line)).await
}

#[tauri::command]
pub async fn agent_stop(window: WebviewWindow, id: u64) -> Result<(), String> {
    blocking(move || {
        window.state::<Agents>().stop_where(|other, _| other == id);
        Ok(())
    })
    .await
}

/// Turning the feature off stops the agents of every window.
#[tauri::command]
pub async fn agent_stop_all(window: WebviewWindow) -> Result<(), String> {
    blocking(move || {
        window.state::<Agents>().stop_all();
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_two_known_agents_can_be_named() {
        assert_eq!(Agent::parse("claude"), Ok(Agent::Claude));
        assert_eq!(Agent::parse("codex"), Ok(Agent::Codex));
        for id in ["", "sh", "/bin/sh", "claude ", "Claude", "node", "../codex"] {
            assert!(Agent::parse(id).is_err(), "{id}");
        }
    }

    #[test]
    fn versions_are_read_from_cli_output() {
        assert_eq!(version("2.1.346 (Claude Code)\n"), Some([2, 1, 346]));
        assert_eq!(version("codex-cli 0.177.4"), Some([0, 177, 4]));
        assert_eq!(version("v24.20.0"), Some([24, 20, 0]));
        assert_eq!(version("nope"), None);
        assert!([2, 1, 99] < Agent::Claude.minimum());
    }

    #[test]
    fn codex_gets_no_shell_and_none_of_the_users_servers() {
        let config = codex_config(&["mine".into()]);
        assert_eq!(config["features"]["shell_tool"], false);
        assert_eq!(config["features"]["unified_exec"], false);
        assert_eq!(config["mcp_servers"]["mine"]["enabled"], false);
        assert_eq!(config["sandbox_mode"], "read-only");
        assert_eq!(config["web_search"], "disabled");
    }

    #[cfg(target_os = "linux")]
    fn alive(pid: i32) -> bool {
        std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .is_ok_and(|stat| stat.rsplit_once(") ").is_some_and(|(_, rest)| !rest.starts_with('Z')))
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn stopping_an_agent_ends_its_whole_process_tree() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let sender = Mutex::new(sender);
        let agents = Agents::default();
        // A child in the group and one that leaves it with its own session.
        let mut shell = Command::new("sh");
        shell.args(["-c", "sleep 60 & echo $!; setsid sleep 60 & echo $!; wait"]);
        agents.add("main", false, agents.stops("main"), shell, move |event| {
            if let Event::Line { line } = event {
                let _ = sender.lock().unwrap().send(line);
            }
        }).unwrap();
        let pids: Vec<i32> = (0..2)
            .map(|_| receiver.recv_timeout(Duration::from_secs(10)).unwrap().parse().unwrap())
            .collect();
        std::thread::sleep(Duration::from_millis(100));
        assert!(pids.iter().all(|pid| alive(*pid)));
        agents.stop_window("other");
        assert!(pids.iter().all(|pid| alive(*pid)));
        agents.stop_window("main");
        let started = Instant::now();
        while pids.iter().any(|pid| alive(*pid)) && started.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(pids.iter().all(|pid| !alive(*pid)));
    }

    #[cfg(unix)]
    fn sleeper() -> Command {
        let mut command = Command::new("sleep");
        command.arg("60");
        command
    }

    #[cfg(unix)]
    #[test]
    fn a_side_job_and_the_windows_agent_leave_each_other_running() {
        let agents = Agents::default();
        let main = agents.add("main", false, agents.stops("main"), sleeper(), |_| {}).unwrap();
        let aside = agents.add("main", true, agents.stops("main"), sleeper(), |_| {}).unwrap();
        agents.replace("main");
        let running = |id| agents.running.lock().unwrap().contains_key(&id);
        assert!(!running(main));
        assert!(running(aside));
        agents.stop_window("main");
        assert!(!running(aside));
    }

    #[cfg(unix)]
    #[test]
    fn a_close_or_quit_during_a_start_leaves_nothing_running() {
        let agents = Agents::default();
        for stop in [Agents::stop_all, |agents: &Agents| agents.stop_window("main")] {
            let since = agents.stops("main");
            stop(&agents);
            assert!(agents.add("main", false, since, sleeper(), |_| {}).is_err());
            assert!(!agents.busy());
        }
    }

    #[cfg(unix)]
    #[test]
    fn quitting_ends_an_install() {
        let agents = Arc::new(Agents::default());
        let installing = agents.clone();
        let work = std::thread::spawn(move || installing.run_until_quit(sleeper()));
        while agents.installing.lock().unwrap().is_empty() {
            std::thread::sleep(Duration::from_millis(10));
        }
        agents.stop_all();
        assert!(!work.join().unwrap().unwrap().status.success());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn an_exit_is_reported_while_a_stray_child_holds_the_pipes() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let sender = Mutex::new(sender);
        let agents = Agents::default();
        let mut shell = Command::new("sh");
        // In its own session, so ending the group does not reach it.
        shell.args(["-c", "echo why >&2; setsid sleep 30 & echo $!; sleep 0.2; exit 3"]);
        agents.add("main", false, agents.stops("main"), shell, move |event| {
            let _ = sender.lock().unwrap().send(event);
        }).unwrap();
        let mut stray = 0;
        loop {
            match receiver.recv_timeout(Duration::from_secs(20)).expect("no exit") {
                Event::Line { line } => stray = line.parse().unwrap(),
                Event::Exit { code, stderr } => {
                    assert_eq!(code, Some(3));
                    assert!(stderr.contains("why"));
                    break;
                }
            }
        }
        unsafe { libc::kill(stray, libc::SIGKILL) };
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_crashed_adapter_takes_what_it_started_with_it() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let sender = Mutex::new(sender);
        let agents = Agents::default();
        let mut shell = Command::new("sh");
        shell.args(["-c", "sleep 60 & echo $!; exit 3"]);
        agents.add("main", false, agents.stops("main"), shell, move |event| {
            let _ = sender.lock().unwrap().send(event);
        }).unwrap();
        let mut child = 0;
        loop {
            match receiver.recv_timeout(Duration::from_secs(10)).expect("the exit is reported") {
                Event::Line { line } => child = line.parse().unwrap(),
                Event::Exit { code, .. } => {
                    assert_eq!(code, Some(3));
                    break;
                }
            }
        }
        std::thread::sleep(Duration::from_millis(100));
        assert!(child > 0 && !alive(child));
    }

    #[test]
    fn the_work_folder_is_only_emptied_when_nothing_runs_in_it() {
        let data = std::env::temp_dir().join(format!("memnoter-agents-test-{}", std::process::id()));
        let path = workspace(&data, false).unwrap();
        std::fs::write(path.join("note"), "x").unwrap();
        workspace(&data, true).unwrap();
        assert!(path.join("note").exists());
        workspace(&data, false).unwrap();
        assert!(!path.join("note").exists());
        let _ = std::fs::remove_dir_all(&data);
    }
}
