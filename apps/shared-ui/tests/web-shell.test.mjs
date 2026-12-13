import assert from "node:assert/strict";
import { test } from "node:test";
import { isWebShellCommand, setWebShellCoreCall, webShellCall } from "../src/lib/web-shell.ts";

globalThis.window = undefined;
globalThis.document = undefined;

function stubPicker(t, selections, browser = {}) {
  const picks = [];
  class Input extends EventTarget {
    webkitdirectory = false;
    click() {
      assert.ok(picks.length < selections.length, "unexpected picker");
      this.files = selections[picks.length];
      picks.push(this);
      queueMicrotask(() => this.dispatchEvent(new Event(this.files ? "change" : "cancel")));
    }
    remove() { this.removed = true; }
  }
  t.mock.property(globalThis, "window", browser);
  t.mock.property(globalThis, "document", {
    createElement(tag) { assert.equal(tag, "input"); return new Input(); },
    body: { append() {} },
  });
  return picks;
}

function folderFile(path, contents) {
  const file = new File([contents], path.split("/").at(-1));
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
}

test("document pickers preserve native filter, receipt, and per-file error shapes", async t => {
  const pdf = new File(["%PDF"], "sample.pdf");
  const bad = new File(["bad"], "bad.PDF");
  const word = new File(["word"], "notes.docx");
  const legacyWord = new File([Uint8Array.of(0, 128, 255)], "old.DOC");
  const legacyPresentation = new File(["slides"], "lecture.ppt");
  const picks = stubPicker(t, [[pdf, bad], [word, legacyWord, legacyPresentation], [word], null]);
  const calls = [];
  setWebShellCoreCall(async command => assert.fail(`Unexpected JSON command: ${command}`), undefined, async (args, chunks) => {
    assert.equal(chunks.length, 1);
    assert.ok(chunks[0] instanceof Uint8Array);
    calls.push({ ...args, bytes: [...chunks[0]] });
    if (args.name === bad.name) throw new Error("Invalid PDF");
    return { id: args.name };
  });

  assert.deepEqual(await webShellCall("pick_pdfs"), [{ Ok: { id: "sample.pdf" } }, { Err: "Invalid PDF" }]);
  assert.deepEqual(await webShellCall("pick_documents", { moduleId: "module" }), [
    { Ok: { kind: "document", document: { id: "notes.docx" } } },
    { Ok: { kind: "legacy_doc", name: "old.DOC", base64: "AID/" } },
    { Ok: { kind: "legacy_ppt", name: "lecture.ppt", base64: "c2xpZGVz" } },
  ]);
  assert.deepEqual(await webShellCall("pick_documents"), [{ Err: "Select a PDF document." }]);
  assert.deepEqual(await webShellCall("pick_pdfs"), []);
  assert.deepEqual(calls, [
    { command: "add_document_bytes", moduleId: null, name: pdf.name, bytes: [37, 80, 68, 70] },
    { command: "add_document_bytes", moduleId: null, name: bad.name, bytes: [98, 97, 100] },
    { command: "add_document_bytes", moduleId: "module", name: word.name, bytes: [119, 111, 114, 100] },
  ]);
  assert.deepEqual(picks.map(input => input.accept), [".pdf", ".zip,.pdf,.doc,.ppt,.docx,.pptx,.tex", ".pdf", ".pdf"]);
  assert.ok(picks.every(input => input.type === "file" && input.multiple && input.removed));
});

test("folder input keeps relative paths, loads images on request, and releases picked files", async t => {
  const image = Uint8Array.of(128, 255);
  const picks = stubPicker(t, [
    [
      folderFile("Vault/Notes/Memory.md", "# Recall"),
      folderFile("Vault/Images/Figure.PNG", image),
      folderFile("Vault/Downloads/Book.pdf", "pdf"),
      folderFile("Vault/.obsidian/ignored.md", "# Hidden"),
    ],
    [folderFile("Extra/Extra.gif", image), folderFile("Extra/ignored.md", "# Ignored")],
    null,
  ]);

  const folder = await webShellCall("pick_import_folder");
  assert.equal(folder.name, "Vault");
  const sourceId = folder.entries[0].sourceId;
  assert.deepEqual(folder.entries, [
    { path: "Notes/Memory.md", text: "# Recall", bytes: null, sourceId },
    { path: "Images/Figure.PNG", text: null, bytes: null, sourceId },
    { path: "Downloads/Book.pdf", text: null, bytes: null, sourceId },
  ]);
  const extra = await webShellCall("pick_import_image_folder");
  const extraSourceId = extra.entries[0].sourceId;
  assert.notEqual(sourceId, extraSourceId);
  assert.deepEqual(extra, { name: "Extra", entries: [{ path: "Extra.gif", text: null, bytes: null, sourceId: extraSourceId }] });
  const images = [{ sourceId, path: "Images/Figure.PNG" }, { sourceId: extraSourceId, path: "Extra.gif" }];
  assert.deepEqual(await webShellCall("read_import_images", { images }), [[128, 255], [128, 255]]);
  await assert.rejects(webShellCall("read_import_images", { images: [{ sourceId, path: "../Figure.PNG" }] }), /outside the picked folder/);
  await webShellCall("close_import_folder", { sourceId });
  await assert.rejects(webShellCall("read_import_images", { images }), /Unknown picked folder/);
  assert.equal(await webShellCall("pick_import_folder"), null);
  assert.ok(picks.every(input => input.webkitdirectory && input.removed));
});

test("folder handles support empty imports and retain the previous backup selection on cancel", async t => {
  const modes = [];
  const empty = { name: "Empty folder", async *values() {} };
  const picks = stubPicker(t, [], {
    async showDirectoryPicker({ mode }) {
      modes.push(mode);
      if (modes.length === 3) throw new DOMException("User canceled", "AbortError");
      return empty;
    },
  });
  assert.deepEqual(await webShellCall("pick_import_folder"), { name: "Empty folder", entries: [] });
  const settings = { folder: "Empty folder", enabled: false, splitByHeading: false };
  assert.deepEqual(await webShellCall("pick_local_backup_folder"), settings);
  assert.deepEqual(await webShellCall("pick_local_backup_folder"), settings);
  await assert.rejects(webShellCall("write_local_backup"), /backups are unavailable/);
  assert.deepEqual(modes, ["read", "readwrite", "readwrite"]);
  assert.deepEqual(picks, []);
});

test("Anki package selection stages bytes, preserves the original name, and cleans up", async t => {
  const file = new File(["anki bytes"], "my deck.apkg");
  const picks = stubPicker(t, [[file], null, [file]]);
  const calls = [];
  const staged = new Map();
  let opened = false;
  setWebShellCoreCall(async (command, args) => {
    calls.push({ command, ...args });
    if (command === "open_anki_package") {
      if (opened) throw new Error("Invalid Anki package");
      assert.equal(new TextDecoder().decode(staged.get(args.path)), "anki bytes");
      opened = true;
      return { sourceId: "session", fileName: args.path, package: { decks: [] } };
    }
    if (command === "remove_import_file") { staged.delete(args.path); return null; }
    if (command === "read_anki_media") return [[255, 0, 7], []];
    if (command === "import_anki_module_file") {
      assert.deepEqual(staged.get(args.path), Uint8Array.of(1, 2, 3));
      return "module";
    }
    if (command === "close_anki_package") return null;
    assert.fail(`Unexpected command: ${command}`);
  }, async (path, bytes) => staged.set(path, bytes));

  const session = await webShellCall("pick_anki_package");
  assert.deepEqual(session, { sourceId: "session", fileName: file.name, package: { decks: [] } });
  assert.equal(staged.size, 0);
  const names = ["image.png", "empty.png"];
  const media = await webShellCall("read_anki_media", { sourceId: session.sourceId, names });
  assert.deepEqual([...new Uint8Array(media)], [3, 0, 0, 0, 255, 0, 7, 0, 0, 0, 0]);
  assert.equal(await webShellCall("import_anki_module", Uint8Array.of(1, 2, 3)), "module");
  await webShellCall("close_anki_package", { sourceId: session.sourceId });
  assert.equal(await webShellCall("pick_anki_package"), null);
  await assert.rejects(webShellCall("pick_anki_package"), /Invalid Anki package/);
  assert.equal(staged.size, 0);
  assert.deepEqual(calls.map(call => call.command), [
    "open_anki_package", "remove_import_file", "read_anki_media",
    "import_anki_module_file", "remove_import_file", "close_anki_package", "open_anki_package", "remove_import_file",
  ]);
  assert.deepEqual(calls[2], { command: "read_anki_media", sourceId: "session", names });
  assert.ok(picks.every(input => input.accept === ".apkg" && !input.multiple && input.removed));
});

test("web save-as downloads the original archive bytes and print opens the browser dialog", async t => {
  const anchor = { click: t.mock.fn() };
  const print = t.mock.fn();
  const createUrl = t.mock.method(URL, "createObjectURL", () => "blob:document");
  const revokeUrl = t.mock.method(URL, "revokeObjectURL", () => {});
  await import("../src/lib/document-kinds.ts");
  const OriginalWorker = globalThis.Worker;
  globalThis.Worker = class extends EventTarget {
    postMessage({ id, ...request }) {
      assert.deepEqual(request, { kind: "read", path: "files/source" });
      this.dispatchEvent(new MessageEvent("message", { data: { kind: "result", id, value: Uint8Array.of(0, 128, 255) } }));
    }
  };
  t.after(() => { globalThis.Worker = OriginalWorker; });
  t.mock.property(globalThis, "window", { print });
  t.mock.property(globalThis, "document", { createElement: () => anchor });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  setWebShellCoreCall(async (command, args) => {
    if (command === "list_documents") return [
      { id: "tex", name: "Article.tex", kind: "latex", available: true },
      { id: "word", name: "Notes", kind: "docx", available: true },
      { id: "pending", name: "Pending.pdf", kind: "pdf", available: false },
    ];
    assert.equal(command, "document_path");
    assert.ok(["tex", "word"].includes(args.id));
    return "/app/files/source";
  });
  assert.equal(await webShellCall("save_document_as", { id: "tex" }), null);
  assert.equal(anchor.download, "Article.zip");
  assert.equal(anchor.href, "blob:document");
  assert.equal(anchor.click.mock.callCount(), 1);
  const blob = createUrl.mock.calls[0].arguments[0];
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [0, 128, 255]);
  assert.equal(await webShellCall("save_document_as", { id: "word" }), null);
  assert.equal(anchor.download, "Notes.docx");
  await assert.rejects(webShellCall("save_document_as", { id: "pending" }), /Document is unavailable/);
  t.mock.timers.tick(60000);
  assert.deepEqual(revokeUrl.mock.calls[0].arguments, ["blob:document"]);
  assert.equal(await webShellCall("print_document"), null);
  assert.equal(print.mock.callCount(), 1);
});

test("native-only commands fail at the shell boundary", async () => {
  for (const command of ["open_window", "confirm_restart", "plugin:updater|check", "latex_compile"]) {
    assert.equal(isWebShellCommand(command), true);
    await assert.rejects(webShellCall(command), /requires the desktop app|compilation is unavailable/);
  }
  assert.equal(isWebShellCommand("add_document_bytes"), false);
  assert.equal(await webShellCall("check_spelling", { word: "queried" }), null);
  assert.deepEqual(await webShellCall("spelling_languages"), { available: [], selected: null });
  await assert.rejects(webShellCall("add_to_dictionary"), /browser settings/);
});
