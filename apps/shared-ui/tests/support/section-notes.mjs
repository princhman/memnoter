// Real notes with numbered sections, opened through the app on the real Rust core.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "playwright";
import * as Y from "yjs";
import { browserHarness, installTestBridge } from "./browser.mjs";

const { createServer } = browserHarness(import.meta.url);
const workspace = fileURLToPath(new URL("../../../..", import.meta.url));
let server, browser, webkitBrowser, core;
export let course, archive;
const pending = [];

export function call(command, args = {}) {
  return new Promise((resolve, reject) => {
    pending.push(({ value, error }) => error ? reject(new Error(error.message ?? error)) : resolve(value));
    core.stdin.write(JSON.stringify({ command, args }) + "\n");
  });
}

export async function createModule(name, titles, initialize = () => {}) {
  const moduleId = await call("create_module", { name });
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, titles.flatMap((title, index) => {
    const heading = new Y.XmlElement("heading");
    heading.setAttribute("level", 1);
    const paragraph = new Y.XmlElement("paragraph");
    const body = new Y.XmlText();
    body.insert(0, title ? `Notes for ${title}.` : "An unfinished chapter.");
    paragraph.insert(0, [body]);
    if (title) {
      heading.setAttribute("data-toc-id", `${name}-${index}`);
      heading.setAttribute("id", `${name}-${index}`);
      const text = new Y.XmlText();
      text.insert(0, title);
      heading.insert(0, [text]);
    }
    return [heading, paragraph];
  }));
  initialize(fragment);
  await call("save_compaction", { moduleId, newState: Array.from(Y.encodeStateAsUpdate(doc)), updateId: 0 });
  doc.destroy();
  await call("set_module_numbering", { moduleId, enabled: true });
  return moduleId;
}

before(async () => {
  execFileSync("cargo", ["build", "-p", "memnoter-core", "--example", "command-harness"], {
    cwd: workspace, env: { ...process.env, CARGO_BUILD_JOBS: "4" }, stdio: "pipe",
  });
  core = spawn(`${workspace}/target/debug/examples/command-harness`, [], { stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: core.stdout }).on("line", line => pending.shift()(JSON.parse(line)));
  course = await createModule("Computing", ["Introduction", "", "Algorithms", "Data structures", "Complexity"]);
  archive = await createModule("Archive", ["Reference", "Appendix"]);
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  await server.listen();
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await webkitBrowser?.close();
  await server?.close();
  if (core && core.exitCode === null) {
    const exited = once(core, "exit");
    core.stdin.end();
    await exited;
  }
});

export async function openNote(moduleId, { sections = false, invoke = call, engine = "Chromium" } = {}) {
  const selectedBrowser = engine === "WebKit" ? webkitBrowser ??= await webkit.launch() : browser;
  const page = await selectedBrowser.newPage({ viewport: { width: 1150, height: 750 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => console.error(error));
  await page.context().route("https://api.github.com/repos/princhman/memnoter/releases/latest",
    route => route.fulfill({ status: 404, json: {} }));
  await page.exposeFunction("coreCall", invoke);
  const setup = sections => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    if (sections) localStorage.setItem("app-state", JSON.stringify({ sidebarSections: true }));
    window.installTestBridge({ tauri: { invoke: (command, args) => {
      if (command === "plugin:app|version") return "0.0.0";
      if (command === "plugin:window|is_fullscreen") return false;
      if (command.startsWith("plugin:") || command === "set_editor_history") return null;
      return window.coreCall(command, args);
    } } });
  };
  await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()}; (${setup})(${sections});`);
  await page.goto(`http://localhost:${server.httpServer.address().port}/${moduleId}`);
  await page.locator(".tiptap[contenteditable=true]").waitFor();
  return page;
}

export async function focusMiddleSection(page) {
  const contents = page.getByRole("navigation", { name: "Table of contents" });
  await contents.getByRole("button", { name: "2 Middle", exact: true }).hover();
  await contents.getByRole("button", { name: "Focus on 2 Middle", exact: true }).press("Enter");
  await page.locator(".tiptap > p").filter({ hasText: "Notes for Middle." }).click();
}

export async function syncPeerEdit(page, moduleId, edit, { persist = false } = {}) {
  const peer = new Y.Doc();
  try {
    const { state, updates } = await call("get_content", { moduleId });
    Y.applyUpdate(peer, Uint8Array.from(state));
    for (const { bytes } of updates) Y.applyUpdate(peer, Uint8Array.from(bytes));
    const base = Y.encodeStateVector(peer);
    edit(peer.getXmlFragment("default"));
    const bytes = Array.from(Y.encodeStateAsUpdate(peer, base));
    const update = persist ? await call("add_update", { moduleId, bytes }) : { id: 9000, bytes };
    await page.evaluate(async ({ moduleId, update }) => {
      const { onRemote } = await import("/src/lib/sync/apply-remote.ts");
      onRemote({ updates: [{ moduleId, update }], modulesChanged: false,
        deleted: [], reviewsChanged: false, filesChanged: false });
    }, { moduleId, update });
  } finally {
    peer.destroy();
  }
}

export function selectAcrossHiddenSections(node) {
  const { editor } = node;
  editor.commands.setTextSelection({
    from: editor.state.doc.firstChild.nodeSize - 2,
    to: editor.state.doc.content.size - 2,
  });
}

export async function focusFromHeadingToolbar(page, headingIndex, afterHover) {
  const heading = page.locator(".tiptap > h1").nth(headingIndex);
  const toolbar = page.getByRole("toolbar", { name: "Heading controls" });
  await heading.hover();
  await afterHover?.();
  // The toolbar follows the hovered heading asynchronously; clicking before it
  // moves would focus the previous heading's section instead.
  await page.waitForFunction(([target, bar]) => {
    const box = target?.getBoundingClientRect();
    const controls = bar?.getBoundingClientRect();
    return box && controls && controls.bottom > box.top && controls.top < box.bottom;
  }, [await heading.elementHandle(), await toolbar.elementHandle()]);
  await toolbar.getByRole("button", { name: "Focus on this section", exact: true }).click();
  await page.locator(".tiptap > h1").nth(headingIndex).and(page.locator(".section-focus-start")).waitFor();
}

export async function savedBlocks(moduleId) {
  const doc = new Y.Doc();
  try {
    const { state, updates } = await call("get_content", { moduleId });
    Y.applyUpdate(doc, Uint8Array.from(state));
    for (const { bytes } of updates) Y.applyUpdate(doc, Uint8Array.from(bytes));
    return doc.getXmlFragment("default").toArray().map(block => block.toJSON());
  } finally {
    doc.destroy();
  }
}
