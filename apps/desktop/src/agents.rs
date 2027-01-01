//! Agent chat: finds the user's Claude Code or Codex CLI, runs the matching
//! ACP adapter from the app data directory, and relays JSON lines to it. The
//! ACP client runs in the webview, which can only name one of the two agents.
//! It also runs the CLI's own sign-in; Memnoter never touches credentials.
//! Installing what is missing is `setup`, and only happens when asked.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{Manager, WebviewWindow};

mod setup;
use setup::{Cancel, Failure, Piece};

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
    find_all(name).next()
}

fn find_all(name: &str) -> impl Iterator<Item = PathBuf> {
    let names: Vec<String> = if cfg!(windows) {
        vec![format!("{name}.exe"), format!("{name}.cmd")]
    } else {
        vec![name.into()]
    };
    std::env::split_paths(search_path())
        .flat_map(move |dir| names.clone().into_iter().map(move |name| dir.join(name)))
        .filter(|path| path.is_file())
}

/// Stdout of a short command, or nothing if it fails or hangs.
fn output_within(command: Command, limit: Duration) -> Option<String> {
    output_until(command, limit, &|| false)
}

fn output_until(mut command: Command, limit: Duration, stop: &dyn Fn() -> bool) -> Option<String> {
    command.stdout(Stdio::piped());
    let started = Instant::now();
    let mut child = spawn_quiet(command)?;
    let mut stdout = child.stdout.take()?;
    let (send, receive) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        let _ = send.send(text);
    });
    let status = wait_until(&mut child, limit, stop).ok()??;
    // A child it left behind can hold the pipe open.
    let text = receive.recv_timeout(limit.saturating_sub(started.elapsed()).max(Duration::from_secs(1)));
    if text.is_err() {
        kill_group(child.id());
    }
    status.success().then(|| text.ok()).flatten()
}

fn spawn_quiet(mut command: Command) -> Option<Child> {
    command.stdin(Stdio::null()).stderr(Stdio::null());
    own_group(&mut command);
    command.spawn().ok()
}

/// How a command ended, or nothing, and no process, if it took too long.
fn wait_within(child: &mut Child, limit: Duration) -> Option<ExitStatus> {
    wait_until(child, limit, &|| false).ok().flatten()
}

/// Waits for exit, killing and reaping the process tree on early return.
fn wait_until(child: &mut Child, limit: Duration, stop: &dyn Fn() -> bool) -> std::io::Result<Option<ExitStatus>> {
    let started = Instant::now();
    let result = loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(Some(status)),
            Ok(None) if started.elapsed() < limit && !stop() => std::thread::sleep(Duration::from_millis(20)),
            result => break result,
        }
    };
    kill_tree(child.id());
    let _ = child.wait();
    result
}

fn version(text: &str) -> Option<[u64; 3]> {
    let start = text.find(|c: char| c.is_ascii_digit())?;
    let mut parts = text[start..]
        .split(|c: char| !c.is_ascii_digit())
        .map(|part| part.parse().ok());
    Some([parts.next()??, parts.next()??, parts.next()??])
}

/// Where the vendor's own installer puts each CLI.
fn vendor_cli(agent: Agent, windows: bool, env: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    let read = |name| env(name).filter(|value| !value.is_empty()).map(PathBuf::from);
    let name = if windows { format!("{}.exe", agent.id()) } else { agent.id().into() };
    let chosen = (agent == Agent::Codex).then(|| read("CODEX_INSTALL_DIR")).flatten();
    let dir = match (chosen, windows) {
        (Some(dir), _) => dir,
        (None, false) => read("HOME")?.join(".local/bin"),
        (None, true) if agent == Agent::Claude => read("USERPROFILE")?.join(".local").join("bin"),
        (None, true) => read("LOCALAPPDATA")?.join("Programs").join("OpenAI").join("Codex").join("bin"),
    };
    Some(dir.join(name))
}

/// The first CLI new enough, else the first there is, with its version.
fn choose_cli(
    paths: impl Iterator<Item = PathBuf>,
    minimum: [u64; 3],
    version_of: impl Fn(&Path) -> Option<[u64; 3]>,
) -> Option<(PathBuf, Option<[u64; 3]>)> {
    let mut old = None;
    for path in paths.filter(|path| path.is_file()) {
        let version = version_of(&path);
        if version.is_some_and(|version| version >= minimum) {
            return Some((path, version));
        }
        old.get_or_insert((path, version));
    }
    old
}

/// The user's own on PATH, then where the vendor's installer puts it. So one too
/// old, from npm or brew, is left alone and the vendor's is used.
fn cli_candidates(on_path: impl Iterator<Item = PathBuf>, vendor: Option<PathBuf>) -> impl Iterator<Item = PathBuf> {
    on_path.chain(vendor)
}

fn cli(agent: Agent) -> Option<(PathBuf, Option<[u64; 3]>)> {
    cli_by(agent, version_of)
}

fn cli_by(agent: Agent, version_of: impl Fn(&Path) -> Option<[u64; 3]>) -> Option<(PathBuf, Option<[u64; 3]>)> {
    let vendor = vendor_cli(agent, cfg!(windows), |name| std::env::var_os(name));
    choose_cli(cli_candidates(find_all(agent.id()), vendor), agent.minimum(), version_of)
}

/// The CLI to run, new enough or not.
fn cli_path(agent: Agent) -> Option<PathBuf> {
    cli(agent).map(|(path, _)| path)
}

/// Node to run the adapter with, and how to run its npm, empty when not needed.
struct Node {
    node: PathBuf,
    npm: Vec<PathBuf>,
}

/// The first Node new enough, with npm when `need_npm`.
fn choose_node(
    nodes: impl Iterator<Item = PathBuf>,
    need_npm: bool,
    version_of: impl Fn(&Path) -> Option<[u64; 3]>,
    npm_for: impl Fn(&Path) -> Option<PathBuf>,
) -> Option<Node> {
    nodes
        .filter(|node| version_of(node).is_some_and(|version| version >= NODE_MINIMUM))
        .find_map(|node| {
            let npm: Vec<PathBuf> = if need_npm { vec![npm_for(&node)?] } else { Vec::new() };
            Some(Node { node, npm })
        })
}

/// The system's Node 22 or newer if there is one, else ours. Only installing
/// the connector needs npm.
fn node(data: &Path, need_npm: bool) -> Option<Node> {
    let npm = if cfg!(windows) { "npm.cmd" } else { "npm" };
    let beside_or_found = |node: &Path| {
        let beside = node.with_file_name(npm);
        if beside.is_file() { Some(beside) } else { find("npm") }
    };
    choose_node(find_all("node"), need_npm, version_of, beside_or_found).or_else(|| {
        let (node, npm) = setup::private_node(data, cfg!(windows))?;
        Some(Node { npm: vec![node.clone(), npm], node })
    })
}

const VERSION_WAIT: Duration = Duration::from_secs(10);
/// Defender and Gatekeeper scan a program the first time it runs.
const FIRST_RUN_WAIT: Duration = Duration::from_secs(90);

fn version_of(path: &Path) -> Option<[u64; 3]> {
    version_until(path, VERSION_WAIT, &|| false)
}

fn version_until(path: &Path, limit: Duration, stop: &dyn Fn() -> bool) -> Option<[u64; 3]> {
    let mut command = Command::new(path);
    command.arg("--version").env("PATH", search_path());
    version(&output_until(command, limit, stop)?)
}

#[derive(Serialize)]
pub struct Probe {
    /// "ready", "setup" when Set up can fix it, or "unsupported".
    state: &'static str,
    /// The CLI's version, when it is there but older than `minimum`.
    version: Option<String>,
    minimum: String,
    /// What Set up would install.
    missing: Vec<Piece>,
    /// Roughly how much it would download.
    megabytes: u32,
}

struct Tools {
    cli: PathBuf,
    node: PathBuf,
}

fn connector_installed(agent: Agent, data: &Path) -> bool {
    agent.install_dir(data).join(agent.entry()).is_file()
}

fn probe(agent: Agent, data: &Path) -> (Probe, Option<Tools>) {
    let text = |v: [u64; 3]| format!("{}.{}.{}", v[0], v[1], v[2]);
    let found = cli(agent);
    let old = found.as_ref().and_then(|(_, version)| *version).filter(|v| *v < agent.minimum());
    let cli = found.filter(|(_, version)| version.is_some_and(|v| v >= agent.minimum()));
    let node = node(data, !connector_installed(agent, data));
    let missing: Vec<Piece> = [
        (Piece::Cli, cli.is_none()),
        (Piece::Node, node.is_none()),
        (Piece::Connector, !connector_installed(agent, data)),
    ]
    .into_iter()
    .filter_map(|(piece, missing)| missing.then_some(piece))
    .collect();
    let state = if missing.is_empty() {
        "ready"
    } else if missing.contains(&Piece::Node) && setup::node_build().is_none() {
        "unsupported"
    } else {
        "setup"
    };
    let report = Probe {
        state,
        version: old.map(text),
        minimum: text(agent.minimum()),
        megabytes: setup::megabytes(agent, &missing),
        missing,
    };
    let tools = cli.zip(node).filter(|_| state == "ready");
    (report, tools.map(|((cli, _), node)| Tools { cli, node: node.node }))
}

/// Installs the adapter from our lockfile.
fn install_connector(agent: Agent, data: &Path, node: &Node, cancel: &Cancel) -> Result<(), Failure> {
    let target = agent.install_dir(data);
    let name = format!(".install-{}", agent.id());
    let staging = data.join("agents").join(&name);
    setup::clear_staging(data, &name);
    std::fs::create_dir_all(&staging)?;
    let (_, package, lock) = agent.package();
    std::fs::write(staging.join("package.json"), package)?;
    std::fs::write(staging.join("package-lock.json"), lock)?;
    let mut command = Command::new(&node.npm[0]);
    // npm's scripts look for `node` themselves.
    let dirs = node.node.parent().map(Path::to_path_buf).into_iter().chain(std::env::split_paths(search_path()));
    command
        .args(&node.npm[1..])
        // Optional dependencies are the bundled CLIs; we use the user's own.
        .args(["ci", "--omit=optional", "--ignore-scripts", "--no-audit", "--no-fund"])
        .current_dir(&staging)
        .env("PATH", std::env::join_paths(dirs).unwrap_or_default());
    let (status, output) = setup::run_step(command, cancel, Duration::from_secs(10 * 60))?;
    if !status.success() {
        return Err(setup::reason(&output));
    }
    let _ = std::fs::remove_dir_all(&target);
    setup::rename(&staging, &target)?;
    // Drop adapters an earlier app version installed.
    let prefix = format!("{}-", agent.id());
    for entry in std::fs::read_dir(data.join("agents"))?.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix) && entry.path() != target {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
    Ok(())
}

/// This computer, for one agent's set up.
struct Computer<'a> {
    agent: Agent,
    data: &'a Path,
    progress: &'a dyn Fn(u8),
    /// Set once the CLI has just been installed, with how to stop.
    fresh: Option<Cancel>,
}

impl setup::Machine for Computer<'_> {
    fn missing(&self, piece: Piece) -> bool {
        match piece {
            Piece::Cli => {
                let found = match &self.fresh {
                    Some(cancel) => {
                        let stop = || cancel.load(Ordering::SeqCst);
                        cli_by(self.agent, |path| version_until(path, FIRST_RUN_WAIT, &stop))
                    }
                    None => cli(self.agent),
                };
                !found.is_some_and(|(_, v)| v.is_some_and(|v| v >= self.agent.minimum()))
            }
            Piece::Node => node(self.data, !connector_installed(self.agent, self.data)).is_none(),
            Piece::Connector => !connector_installed(self.agent, self.data),
        }
    }
    fn install(&mut self, piece: Piece, cancel: &Cancel) -> Result<(), Failure> {
        match piece {
            Piece::Cli => {
                setup::install_cli(self.agent, self.data, cancel, self.progress, |command| {
                    leave_parent_session(command);
                    command.env("PATH", search_path());
                })?;
                self.fresh = Some(cancel.clone());
                Ok(())
            }
            Piece::Node => setup::install_node(self.data, cancel, self.progress),
            Piece::Connector => {
                let node = node(self.data, true).ok_or(Failure::Installer)?;
                install_connector(self.agent, self.data, &node, cancel)
            }
        }
    }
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

/// The path is also a guard that keeps the workspace from being cleared.
type WorkspaceCommand = (Command, Arc<PathBuf>);

/// A command in the shared work folder, with our PATH and no parent session.
fn isolated(program: &Path, workspace: Arc<PathBuf>) -> WorkspaceCommand {
    let mut command = Command::new(program);
    command.current_dir(workspace.as_path());
    leave_parent_session(&mut command);
    command.env("PATH", search_path());
    (command, workspace)
}

/// A terminal launched from inside an agent session would mark the child as nested.
fn leave_parent_session(command: &mut Command) {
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
}

fn command(agent: Agent, tools: &Tools, data: &Path, workspace: Arc<PathBuf>) -> Result<WorkspaceCommand, String> {
    let (mut command, workspace) = isolated(&tools.node, workspace);
    command.arg(agent.install_dir(data).join(agent.entry()));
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
    Ok((command, workspace))
}

/// The CLI's own sign-in. Fixed lists only; `method` picks one of them.
fn sign_in_args(agent: Agent, method: &str) -> Result<&'static [&'static str], String> {
    match (agent, method) {
        // A Claude subscription is the CLI's default.
        (Agent::Claude, "subscription") => Ok(&["auth", "login"]),
        (Agent::Claude, "console") => Ok(&["auth", "login", "--console"]),
        (Agent::Claude, "sso") => Ok(&["auth", "login", "--sso"]),
        (Agent::Codex, "subscription") => Ok(&["login"]),
        _ => Err("Unknown sign-in method.".into()),
    }
}

/// Asks the CLI's status command, and reads only its exit code.
fn account(agent: Agent, (mut command, _workspace): WorkspaceCommand, limit: Duration) -> &'static str {
    command.args(match agent {
        Agent::Claude => ["auth", "status"],
        Agent::Codex => ["login", "status"],
    });
    command.stdout(Stdio::null());
    let status = spawn_quiet(command).and_then(|mut child| wait_within(&mut child, limit));
    match status.and_then(|status| status.code()) {
        Some(0) => "signed-in",
        Some(1) => "signed-out",
        _ => "unknown",
    }
}

/// The sign-in page in a line the CLI printed: https, on the provider's own hosts.
fn sign_in_link(agent: Agent, line: &str) -> Option<String> {
    let hosts: &[&str] = match agent {
        Agent::Claude => &["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com"],
        Agent::Codex => &["auth.openai.com"],
    };
    without_colors(line).split_whitespace().find(|word| {
        word.strip_prefix("https://")
            .and_then(|rest| rest.split(['/', '?', '#']).next())
            .is_some_and(|host| hosts.contains(&host))
    })
    .map(String::from)
}

/// A line without a terminal's escape sequences. Each leaves a space, so what
/// was around it stays apart.
fn without_colors(line: &str) -> String {
    let mut text = String::new();
    let mut rest = line.chars();
    while let Some(c) = rest.next() {
        if c != '\u{1b}' {
            text.push(c);
            continue;
        }
        match rest.next() {
            // Colours and cursor moves end at a letter or symbol.
            Some('[') => _ = rest.by_ref().find(|c| ('@'..='~').contains(c)),
            // Titles and links end at a bell, or escape and backslash.
            Some(']') if rest.by_ref().find(|c| matches!(c, '\u{7}' | '\u{1b}')) == Some('\u{1b}') => {
                rest.next();
            }
            _ => {}
        }
        text.push(' ');
    }
    text
}

/// `value`'s folders that are not inside the AppImage, if any are left.
fn outside_bundle(value: &std::ffi::OsStr, bundle: &Path) -> Option<OsString> {
    let kept: Vec<PathBuf> = std::env::split_paths(value)
        .filter(|path| !path.as_os_str().is_empty() && !path.starts_with(bundle))
        .collect();
    if kept.is_empty() {
        return None;
    }
    std::env::join_paths(kept).ok()
}

/// An AppImage points the loader at its own libraries, which break the system's
/// programs. The user's own entries stay.
fn leave_bundle(command: &mut Command) {
    if !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_none() {
        return;
    }
    let Some(bundle) = std::env::var_os("APPDIR").filter(|dir| !dir.is_empty()) else {
        return;
    };
    for name in ["LD_LIBRARY_PATH", "LD_PRELOAD"] {
        let Some(value) = std::env::var_os(name) else { continue };
        match outside_bundle(&value, Path::new(&bundle)) {
            Some(kept) => command.env(name, kept),
            None => command.env_remove(name),
        };
    }
}

/// Every program we start gets its own process group and none of our bundle's libraries.
fn own_group(command: &mut Command) {
    leave_bundle(command);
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

#[derive(Clone, Copy, PartialEq)]
enum Job {
    /// The window's own agent.
    Chat,
    /// A side job, which the window's own agent neither stops nor is stopped by.
    Aside,
    /// The CLI signing in. There is one at a time, and it cannot outlast `limit`.
    SignIn { limit: Duration },
}

struct Running {
    window: String,
    job: Job,
    pid: u32,
    stdin: Arc<Mutex<ChildStdin>>,
    exited: Arc<AtomicBool>,
}

fn end(running: &mut HashMap<u64, Running>, matches: impl Fn(u64, &Running) -> bool) {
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

#[derive(Default)]
pub struct Agents {
    next: AtomicU64,
    workspace: Mutex<Weak<PathBuf>>,
    running: Mutex<HashMap<u64, Running>>,
    /// The one set up at work.
    setup: Mutex<Option<SetupRun>>,
    /// How often each window, or (under "") everything, was told to stop. A
    /// start that began before the latest time must not go through.
    stops: Mutex<HashMap<String, u64>>,
}

type Stops = (u64, u64);

struct SetupRun {
    window: String,
    cancel: Cancel,
    agent: Agent,
    piece: Option<Piece>,
    percent: Option<u8>,
}

/// What a page that was reloaded is told of the set up it started.
#[derive(Serialize)]
pub struct SetupStatus {
    agent: &'static str,
    piece: Option<Piece>,
    percent: Option<u8>,
}

/// Frees the one set up slot, also when the work panics.
struct Slot<'a>(&'a Agents);

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        *self.0.slot() = None;
    }
}

impl Agents {
    fn stop_where(&self, matches: impl Fn(u64, &Running) -> bool) {
        end(&mut self.running.lock().unwrap_or_else(|e| e.into_inner()), matches);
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
        self.cancel_setup(Some(label));
    }
    /// Quitting, or the feature was turned off.
    pub fn stop_all(&self) {
        self.count_stop("");
        self.stop_where(|_, _| true);
        self.cancel_setup(None);
        // Give a set up a moment to end its installer and clear up.
        let started = Instant::now();
        while self.slot().is_some() && started.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    fn slot(&self) -> std::sync::MutexGuard<'_, Option<SetupRun>> {
        self.setup.lock().unwrap_or_else(|e| e.into_inner())
    }
    /// Stops the set up, or only the one `window` started.
    fn cancel_setup(&self, window: Option<&str>) {
        if let Some(run) = self.slot().as_ref() {
            if window.is_none_or(|window| window == run.window) {
                run.cancel.store(true, Ordering::SeqCst);
            }
        }
    }
    fn note_setup(&self, note: impl FnOnce(&mut SetupRun)) {
        if let Some(run) = self.slot().as_mut() {
            note(run);
        }
    }
    fn setup_status(&self, window: &str) -> Option<SetupStatus> {
        let slot = self.slot();
        let run = slot.as_ref().filter(|run| run.window == window)?;
        Some(SetupStatus { agent: run.agent.id(), piece: run.piece, percent: run.percent })
    }
    /// Takes the one set up slot. `since` is as for `add`.
    fn begin_setup(&self, window: &str, agent: Agent, since: Stops) -> Result<Cancel, Failure> {
        let mut slot = self.slot();
        if slot.is_some() {
            return Err(Failure::Busy);
        }
        if self.stops(window) != since {
            return Err(Failure::Cancelled);
        }
        let cancel = Cancel::default();
        *slot = Some(SetupRun { window: window.into(), cancel: cancel.clone(), agent, piece: None, percent: None });
        Ok(cancel)
    }
    /// One set up, with its partial files cleared before and after.
    fn set_up(
        &self,
        window: &str,
        since: Stops,
        agent: Agent,
        data: &Path,
        work: impl FnOnce(&Cancel) -> Result<(), Failure>,
    ) -> Result<(), Failure> {
        let cancel = self.begin_setup(window, agent, since)?;
        let _slot = Slot(self);
        let clear = || {
            setup::clear_staging(data, ".setup");
            setup::clear_staging(data, &format!(".install-{}", agent.id()));
        };
        clear();
        let result = work(&cancel);
        clear();
        // Whatever a stopped step reported, it was stopped.
        match result {
            Err(_) if cancel.load(Ordering::SeqCst) => Err(Failure::Cancelled),
            result => result,
        }
    }
    /// Makes room for the window's next agent.
    fn replace(&self, window: &str) {
        self.stop_where(|_, agent| agent.window == window && agent.job == Job::Chat);
    }
    /// Reserve the directory before preparing a command and keep it through exit.
    fn workspace(&self, data: &Path) -> Result<Arc<PathBuf>, String> {
        let mut active = self.workspace.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(path) = active.upgrade() {
            return Ok(path);
        }
        let path = data.join("agents").join("workspace");
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
        let path = Arc::new(path);
        *active = Arc::downgrade(&path);
        Ok(path)
    }
    /// `since` is `stops(window)` from when this start began.
    fn add(&self, window: &str, job: Job, since: Stops, (mut command, workspace): WorkspaceCommand, send: impl Fn(Event) + Send + Sync + 'static) -> Result<u64, String> {
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        own_group(&mut command);
        let mut child: Child = command.spawn().map_err(|e| e.to_string())?;
        let pipes = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let (Some(stdin), Some(stdout), Some(mut stderr)) = pipes else {
            kill_tree(child.id());
            let _ = child.wait();
            return Err("Could not connect to the agent.".into());
        };
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let exited = Arc::new(AtomicBool::new(false));
        let send = Arc::new(send);
        let pid = child.id();
        {
            let mut running = self.running.lock().unwrap_or_else(|e| e.into_inner());
            if matches!(job, Job::SignIn { .. }) {
                end(&mut running, |_, other| matches!(other.job, Job::SignIn { .. }));
            }
            running.insert(id, Running {
                window: window.into(),
                job,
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
        let printed = send.clone();
        std::thread::spawn(move || {
            // Codex prints its sign-in page here.
            if matches!(job, Job::SignIn { .. }) {
                for line in BufReader::new(stderr).lines() {
                    let Ok(line) = line else { break };
                    printed(Event::Line { line });
                }
                let _ = drained.send(());
                return;
            }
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
            if let Job::SignIn { limit } = job {
                wait_within(&mut child, limit);
            }
            let code = child.wait().ok().and_then(|status| status.code());
            exited.store(true, Ordering::SeqCst);
            // An adapter that crashed can leave the CLI running, holding its pipes.
            kill_group(pid);
            drop(workspace);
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

/// What the webview learns of a set up as it goes.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SetupEvent {
    Step { piece: Piece },
    Progress { percent: u8 },
}

/// Installs what the agent is missing. Fails with a `Failure` code.
#[tauri::command]
pub async fn agent_setup(window: WebviewWindow, agent: String, events: Channel<SetupEvent>) -> Result<(), String> {
    let agent = Agent::parse(&agent)?;
    let data = data_dir(&window);
    let label = window.label().to_string();
    let since = window.state::<Agents>().stops(&label);
    blocking(move || {
        let progress = |percent| {
            window.state::<Agents>().note_setup(|run| run.percent = Some(percent));
            let _ = events.send(SetupEvent::Progress { percent });
        };
        let step = |piece| {
            window.state::<Agents>().note_setup(|run| (run.piece, run.percent) = (Some(piece), None));
            let _ = events.send(SetupEvent::Step { piece });
        };
        let mut computer = Computer { agent, data: &data, progress: &progress, fresh: None };
        window
            .state::<Agents>()
            .set_up(&label, since, agent, &data, |cancel| setup::run(&mut computer, cancel, &step))
            .map_err(|failure| failure.code().into())
    })
    .await
}

#[tauri::command]
pub async fn agent_setup_status(window: WebviewWindow) -> Result<Option<SetupStatus>, String> {
    Ok(window.state::<Agents>().setup_status(window.label()))
}

#[tauri::command]
pub async fn agent_setup_cancel(window: WebviewWindow) -> Result<(), String> {
    window.state::<Agents>().cancel_setup(Some(window.label()));
    Ok(())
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
        let workspace = agents.workspace(&data)?;
        let cwd = workspace.to_string_lossy().into_owned();
        let command = command(agent, &tools, &data, workspace)?;
        let job = if aside { Job::Aside } else { Job::Chat };
        let id = agents.add(&label, job, since, command, move |event| {
            let _ = events.send(event);
        })?;
        Ok((id, cwd))
    })
    .await
}

/// "signed-in", "signed-out", "missing" or "unknown".
#[tauri::command]
pub async fn agent_account(window: WebviewWindow, agent: String) -> Result<&'static str, String> {
    let agent = Agent::parse(&agent)?;
    let data = data_dir(&window);
    blocking(move || {
        let Some(cli) = cli_path(agent) else {
            return Ok("missing");
        };
        let command = isolated(&cli, window.state::<Agents>().workspace(&data)?);
        Ok(account(agent, command, Duration::from_secs(20)))
    })
    .await
}

/// All the webview learns of a sign-in: the page to open, and how it ended.
#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SignInEvent {
    Link { url: String },
    Exit { ok: bool },
}

/// Returns the running id, for `agent_send` (a pasted code) and `agent_stop`.
#[tauri::command]
pub async fn agent_sign_in(window: WebviewWindow, agent: String, method: String, events: Channel<SignInEvent>) -> Result<u64, String> {
    let agent = Agent::parse(&agent)?;
    let args = sign_in_args(agent, &method)?;
    let data = data_dir(&window);
    let label = window.label().to_string();
    let since = window.state::<Agents>().stops(&label);
    blocking(move || {
        let agents = window.state::<Agents>();
        let cli = cli_path(agent).ok_or("cli-missing")?;
        let (mut command, workspace) = isolated(&cli, agents.workspace(&data)?);
        command.args(args);
        let job = Job::SignIn { limit: Duration::from_secs(10 * 60) };
        agents.add(&label, job, since, (command, workspace), move |event| {
            let event = match event {
                Event::Line { line } => match sign_in_link(agent, &line) {
                    Some(url) => SignInEvent::Link { url },
                    None => return,
                },
                Event::Exit { code, .. } => SignInEvent::Exit { ok: code == Some(0) },
            };
            let _ = events.send(event);
        })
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
        agents.add("main", Job::Chat, agents.stops("main"), without_workspace(shell), move |event| {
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
    fn without_workspace(command: Command) -> WorkspaceCommand {
        (command, Arc::default())
    }

    #[cfg(unix)]
    fn sleeper() -> WorkspaceCommand {
        let mut command = Command::new("sleep");
        command.arg("60");
        without_workspace(command)
    }

    #[cfg(unix)]
    #[test]
    fn a_side_job_and_the_windows_agent_leave_each_other_running() {
        let agents = Agents::default();
        let main = agents.add("main", Job::Chat, agents.stops("main"), sleeper(), |_| {}).unwrap();
        let aside = agents.add("main", Job::Aside, agents.stops("main"), sleeper(), |_| {}).unwrap();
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
            assert!(agents.add("main", Job::Chat, since, sleeper(), |_| {}).is_err());
            assert!(agents.running.lock().unwrap().is_empty());
        }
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
        agents.add("main", Job::Chat, agents.stops("main"), without_workspace(shell), move |event| {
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
        agents.add("main", Job::Chat, agents.stops("main"), without_workspace(shell), move |event| {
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
    fn sign_in_runs_only_the_clis_own_commands() {
        assert_eq!(sign_in_args(Agent::Claude, "subscription").unwrap(), ["auth", "login"]);
        assert_eq!(sign_in_args(Agent::Claude, "console").unwrap(), ["auth", "login", "--console"]);
        assert_eq!(sign_in_args(Agent::Claude, "sso").unwrap(), ["auth", "login", "--sso"]);
        assert_eq!(sign_in_args(Agent::Codex, "subscription").unwrap(), ["login"]);
        for method in ["", "logout", "--console", "subscription ; sh"] {
            assert!(sign_in_args(Agent::Claude, method).is_err(), "{method}");
        }
        assert!(sign_in_args(Agent::Codex, "console").is_err());
    }

    #[test]
    fn only_the_providers_own_https_pages_are_offered() {
        for url in ["https://claude.ai/oauth/authorize?a=1", "https://claude.com/cai/oauth/authorize", "https://platform.claude.com/oauth"] {
            assert_eq!(sign_in_link(Agent::Claude, &format!("If the browser didn't open, visit: {url}")).as_deref(), Some(url));
        }
        let openai = "https://auth.openai.com/oauth/authorize?redirect_uri=http://localhost:1455";
        assert_eq!(sign_in_link(Agent::Codex, openai).as_deref(), Some(openai));
        for colored in [format!("\x1b[94m{openai}\x1b[0m"), format!("\x1b]8;;{openai}\x07{openai}\x1b]8;;\x1b\\")] {
            assert_eq!(sign_in_link(Agent::Codex, &colored).as_deref(), Some(openai));
        }
        assert_eq!(sign_in_link(Agent::Claude, "\x1b[4mhttps://claude.ai.evil.example/x\x1b[0m"), None);
        assert_eq!(sign_in_link(Agent::Claude, openai), None);
        for line in [
            "Starting local login server on http://localhost:1455.",
            "http://claude.ai/oauth",
            "https://claude.ai.evil.example/oauth",
            "https://claude.ai@evil.example/oauth",
            "https://evil.example/?next=https://claude.ai",
            "https://evil.example\\@claude.ai",
        ] {
            assert_eq!(sign_in_link(Agent::Claude, line), None, "{line}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn one_sign_in_at_a_time_ended_by_a_close_a_quit_or_time() {
        let agents = Agents::default();
        let sign_in = |window: &str, limit| {
            let (sender, receiver) = std::sync::mpsc::channel();
            let sender = Mutex::new(sender);
            let id = agents.add(window, Job::SignIn { limit }, agents.stops(window), sleeper(), move |event| {
                let _ = sender.lock().unwrap().send(event);
            }).unwrap();
            (id, receiver)
        };
        let ended = |receiver: std::sync::mpsc::Receiver<Event>| {
            assert!(matches!(receiver.recv_timeout(Duration::from_secs(10)), Ok(Event::Exit { code: None, .. })));
        };
        let long = Duration::from_secs(60);
        let (first, first_events) = sign_in("main", long);
        let (second, second_events) = sign_in("note-1", long);
        assert!(!agents.running.lock().unwrap().contains_key(&first));
        ended(first_events);
        // The chat starting its agent leaves the sign-in alone; closing the window does not.
        agents.replace("note-1");
        assert!(agents.running.lock().unwrap().contains_key(&second));
        agents.stop_window("note-1");
        ended(second_events);
        let (_, events) = sign_in("main", long);
        agents.stop_all();
        ended(events);
        let (_, events) = sign_in("main", Duration::from_millis(50));
        ended(events);
    }

    #[cfg(unix)]
    #[test]
    fn a_sign_in_takes_a_pasted_code_and_reports_the_page_from_stderr() {
        let (sender, receiver) = std::sync::mpsc::channel();
        let sender = Mutex::new(sender);
        let agents = Agents::default();
        let mut shell = Command::new("sh");
        shell.args(["-c", "echo https://auth.openai.com/x >&2; read code; [ \"$code\" = right ]"]);
        let job = Job::SignIn { limit: Duration::from_secs(60) };
        let id = agents.add("main", job, agents.stops("main"), without_workspace(shell), move |event| {
            let _ = sender.lock().unwrap().send(event);
        }).unwrap();
        let next = || receiver.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(matches!(next(), Event::Line { line } if sign_in_link(Agent::Codex, &line).is_some()));
        agents.write(id, "right").unwrap();
        assert!(matches!(next(), Event::Exit { code: Some(0), .. }));
    }

    #[cfg(unix)]
    #[test]
    fn the_account_comes_from_the_status_commands_exit_code() {
        let ask = |script: &str| {
            let mut command = Command::new("sh");
            // The status arguments land in $0 and $1.
            command.args(["-c", script]);
            account(Agent::Claude, without_workspace(command), Duration::from_millis(500))
        };
        assert_eq!(ask("echo someone@example.com; [ \"$0 $1\" = 'auth status' ]"), "signed-in");
        assert_eq!(ask("exit 1"), "signed-out");
        assert_eq!(ask("exit 2"), "unknown");
        assert_eq!(ask("sleep 30"), "unknown");
    }

    #[test]
    fn the_vendors_cli_is_preferred_and_an_old_one_left_alone() {
        let env = |name: &str| Some(OsString::from(match name { "HOME" => "/home/u", "USERPROFILE" => "/u", "LOCALAPPDATA" => "/local", _ => return None }));
        assert_eq!(vendor_cli(Agent::Claude, false, env).unwrap(), Path::new("/home/u/.local/bin/claude"));
        assert_eq!(vendor_cli(Agent::Codex, false, env).unwrap(), Path::new("/home/u/.local/bin/codex"));
        assert_eq!(vendor_cli(Agent::Claude, true, env).unwrap(), Path::new("/u/.local/bin/claude.exe"));
        assert_eq!(vendor_cli(Agent::Codex, true, env).unwrap(), Path::new("/local/Programs/OpenAI/Codex/bin/codex.exe"));

        let dir = std::env::temp_dir().join(format!("memnoter-cli-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let [vendor, brew, absent] = ["vendor", "brew", "absent"].map(|name| dir.join(name));
        std::fs::write(&vendor, "").unwrap();
        std::fs::write(&brew, "").unwrap();
        let pick = |versions: [u64; 2]| {
            let found = choose_cli([absent.clone(), vendor.clone(), brew.clone()].into_iter(), [2, 0, 0], |path| {
                Some([if path == vendor { versions[0] } else { versions[1] }, 0, 0])
            });
            found.map(|(path, version)| (path, version.unwrap()[0]))
        };
        assert_eq!(pick([3, 4]), Some((vendor.clone(), 3)));
        assert_eq!(pick([3, 1]), Some((vendor.clone(), 3)));
        assert_eq!(pick([1, 4]), Some((brew.clone(), 4)));
        assert_eq!(pick([1, 1]), Some((vendor.clone(), 1)));
        // The user's own on PATH comes before the vendor's folder.
        let order: Vec<_> = cli_candidates([brew.clone()].into_iter(), Some(vendor.clone())).collect();
        assert_eq!(order, [brew.clone(), vendor.clone()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn npm_is_only_needed_to_install_the_connector() {
        let choose = |need_npm, npm: Option<&str>| {
            let npm = npm.map(PathBuf::from);
            choose_node([PathBuf::from("/usr/bin/node")].into_iter(), need_npm, |_| Some([22, 0, 0]), |_| npm.clone())
        };
        assert!(choose(false, None).is_some_and(|node| node.npm.is_empty()));
        assert!(choose(true, None).is_none());
        assert_eq!(choose(true, Some("/usr/bin/npm")).unwrap().npm, [PathBuf::from("/usr/bin/npm")]);
        assert!(choose_node([PathBuf::from("node")].into_iter(), false, |_| Some([20, 0, 0]), |_| None).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn an_appimages_own_libraries_are_left_out() {
        let bundle = Path::new("/tmp/.mount_memnoter");
        let outside = |value: &str| outside_bundle(value.as_ref(), bundle);
        assert_eq!(outside("/tmp/.mount_memnoter/usr/lib:/opt/mine:/tmp/.mount_memnoter/lib"), Some("/opt/mine".into()));
        assert_eq!(outside("/tmp/.mount_memnoter/usr/lib:"), None);
    }

    #[test]
    fn one_set_up_at_a_time_stopped_by_its_window_or_a_quit() {
        let agents = Agents::default();
        let data = std::env::temp_dir().join(format!("memnoter-slot-test-{}", std::process::id()));
        let staging = data.join("agents/.setup");
        let cancel = agents.begin_setup("main", Agent::Claude, agents.stops("main")).unwrap();
        assert_eq!(agents.begin_setup("note-1", Agent::Codex, agents.stops("note-1")).unwrap_err(), Failure::Busy);
        agents.stop_window("note-1");
        assert!(!cancel.load(Ordering::SeqCst));
        agents.stop_window("main");
        assert!(cancel.load(Ordering::SeqCst));
        *agents.slot() = None;

        // Staging is cleared however it ends, and a stopped step counts as cancelled.
        let result = agents.set_up("main", agents.stops("main"), Agent::Claude, &data, |cancel| {
            std::fs::create_dir_all(&staging).unwrap();
            agents.cancel_setup(Some("main"));
            assert!(cancel.load(Ordering::SeqCst));
            Err(Failure::Installer)
        });
        assert_eq!(result, Err(Failure::Cancelled));
        assert!(!staging.exists() && agents.slot().is_none());

        // A reloaded page is told of its own window's, and a panic frees the slot.
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            agents.set_up("main", agents.stops("main"), Agent::Codex, &data, |_| {
                agents.note_setup(|run| run.piece = Some(Piece::Node));
                let status = agents.setup_status("main").unwrap();
                assert_eq!((status.agent, status.piece), ("codex", Some(Piece::Node)));
                assert!(agents.setup_status("note-1").is_none());
                panic!("set up fell over");
            })
        }));
        assert!(panicked.is_err() && agents.slot().is_none());

        // A close before it began.
        let since = agents.stops("main");
        agents.stop_window("main");
        assert_eq!(agents.begin_setup("main", Agent::Claude, since).unwrap_err(), Failure::Cancelled);

        // Quitting waits for the set up to end.
        let agents = Arc::new(agents);
        let running = agents.clone();
        let (started, ready) = std::sync::mpsc::channel();
        let work = std::thread::spawn(move || {
            running.set_up("main", running.stops("main"), Agent::Claude, &data, |cancel| {
                started.send(()).unwrap();
                while !cancel.load(Ordering::SeqCst) {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(Failure::Cancelled)
            })
        });
        ready.recv().unwrap();
        agents.stop_all();
        assert!(agents.slot().is_none());
        assert_eq!(work.join().unwrap(), Err(Failure::Cancelled));
    }

    #[cfg(unix)]
    #[test]
    fn the_work_folder_is_only_emptied_after_the_last_use_exits() {
        let data = std::env::temp_dir().join(format!("memnoter-agents-test-{}", std::process::id()));
        let agents = Agents::default();
        let first = agents.workspace(&data).unwrap();
        let note = first.join("note");
        std::fs::write(&note, "x").unwrap();

        // A second command can prepare its workspace before the first has spawned.
        let second = agents.workspace(&data).unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert!(note.exists());

        drop(first);
        assert!(Arc::ptr_eq(&second, &agents.workspace(&data).unwrap()));
        assert!(note.exists());

        let (send, receive) = std::sync::mpsc::channel();
        let (mut chat, workspace) = isolated(Path::new("sh"), second);
        chat.args(["-c", "read reply; test -f note"]);
        let id = agents.add("main", Job::Chat, agents.stops("main"), (chat, workspace), move |event| {
            let _ = send.send(event);
        }).unwrap();

        let (mut check, workspace) = isolated(Path::new("sh"), agents.workspace(&data).unwrap());
        check.args(["-c", "test -f note"]);
        assert_eq!(account(Agent::Claude, (check, workspace), Duration::from_secs(5)), "signed-in");

        agents.write(id, "exit").unwrap();
        assert!(matches!(receive.recv_timeout(Duration::from_secs(5)), Ok(Event::Exit { code: Some(0), .. })));
        let _next = agents.workspace(&data).unwrap();
        assert!(!note.exists());
        let _ = std::fs::remove_dir_all(&data);
    }
}
