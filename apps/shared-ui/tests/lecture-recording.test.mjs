import assert from "node:assert/strict";
import { test } from "node:test";
import { browserHarness } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);

test("a lecture is followed live, saved beside its note and reports its transcript", async () => {
  const server = await createServer({ logLevel: "silent" });
  await server.listen();
  const browser = await webkit.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    const line = (n, text = `Sentence ${n}.`) => ({ t: n * 1000, text });
    const state = window.state = {
      lines: Array.from({ length: 30 }, (_, n) => line(n)), line,
      active: true, pending: ["live"], documents: [], transcript: null, saved: [],
      progress: "recording", percent: 0, retried: [],
      view: { lecturerOnly: false, hidden: [] }, cut: [], updates: {}, backup: null,
    };
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
      if (command.startsWith("plugin:")) return 1;
      if (command === "modules") return [{ id: "m1", name: "History", heading_numbering: false }, { id: "m2", name: "Algebra", heading_numbering: false }];
      if (command === "get_content") return { state: [], updates: state.updates[args.moduleId] ?? [], files: [] };
      if (command === "add_update") {
        const saved = state.updates[args.moduleId] ??= [];
        saved.push({ id: saved.length + 1, bytes: args.bytes });
        return saved.at(-1);
      }
      if (command === "local_backup_image_types") return {};
      if (command === "resolve_local_backup_edits") { state.backup = args.snapshot; return []; }
      if (command === "list_documents") return state.documents;
      if (command === "recording_status") return { enabled: true, model: "a", models: [{ id: "a", downloaded: true }],
        active: state.active ? { id: "live", moduleId: "m1", seconds: 42, silent: false } : null, pending: state.pending };
      if (command === "recording_progress") return state.progress && { name: "Lecture", moduleId: "m1", state: state.progress, percent: state.percent, lines: state.lines };
      if (command === "recording_transcript") return state.transcript;
      if (command === "recording_view") return state.view;
      if (command === "recording_set_view") { state.view = args.view; return null; }
      if (command === "recording_cut") { state.cut.push(args); return null; }
      if (command === "recording_take_saved") return state.saved.splice(0);
      if (command === "recording_retry") { state.retried.push(args.documentId); state.progress = "transcribing"; return null; }
      if (command === "resolve_card_image") return "data:audio/mp4;base64,AAAA";
      return [];
    } } });
    // Like the app, data commands reach only the core: the recorder's own are not among them.
    const route = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args, options) =>
      command === "core" && args.command.startsWith("recording_") && !["recording_transcript", "recording_view", "recording_set_view"].includes(args.command)
        ? null : route(command, args, options);
  });
  const origin = `http://localhost:${server.httpServer.address().port}`;
  await page.goto(`${origin}/m2`);
  await page.locator(".tiptap[contenteditable=true]").waitFor();

  // While recording, the running time opens the transcript beside the lecture's note.
  await page.getByRole("button", { name: "Show live transcript" }).click();
  await page.waitForURL(`${origin}/m1`);
  const pane = page.getByRole("complementary", { name: "Files" });
  await pane.getByText("Sentence 29.").waitFor();
  await pane.getByRole("button", { name: "All files" }).waitFor();
  assert.equal(await pane.getByText("Lecture", { exact: true }).count(), 1);
  const gap = () => pane.locator("[data-recording]").evaluate(node => {
    const scroller = node.closest(".overflow-y-auto");
    return Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight);
  });
  await page.evaluate(() => state.lines = [...state.lines, state.line(30)]);
  await pane.getByText("Sentence 30.").waitFor();
  await page.waitForFunction(() => {
    const scroller = document.querySelector("[data-recording]").closest(".overflow-y-auto");
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 2;
  });
  // Scrolled up, the reader is left where they are.
  await pane.locator("[data-recording]").evaluate(node => { node.closest(".overflow-y-auto").scrollTop = 0; });
  await page.waitForTimeout(100);
  await page.evaluate(() => state.lines = [...state.lines, state.line(31)]);
  await pane.getByText("Sentence 31.").waitFor({ state: "attached" });
  assert.ok(await gap() > 100);

  // Stopped and saved, the same pane becomes the recording.
  await pane.locator("[data-recording]").evaluate(node => { window.watched = node; });
  await page.evaluate(() => {
    Object.assign(state, { active: false, progress: "transcribing", percent: 40,
      documents: [{ id: "live", contentId: "live", kind: "recording", name: "Lecture", moduleId: "m1", moduleName: "History", size: 1, pageCount: null, createdAt: 1, available: true }],
      saved: [{ id: "live", name: "Lecture", moduleId: "m1" }] });
    window.dispatchEvent(new Event("focus"));
  });
  await pane.getByText("Transcribing 40%").waitFor();
  await page.evaluate(() => state.progress = "queued");
  await pane.getByText("Waiting for another recording").waitFor();
  await page.evaluate(() => state.progress = "failed");
  await pane.getByText("Transcription failed").waitFor();
  await pane.getByRole("button", { name: "Try again" }).click();
  await pane.getByText("Transcribing 40%").waitFor();
  assert.deepEqual(await page.evaluate(() => state.retried), ["live"]);
  assert.equal(await pane.locator("[data-recording]").evaluate(node => node === window.watched), true);

  // The toast's Open brings it up beside its note from anywhere.
  await pane.getByRole("button", { name: "All files" }).click();
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Open", exact: true }).click();
  await page.waitForURL(`${origin}/m1`);
  await pane.getByText("Transcribing 40%").waitFor();

  await page.evaluate(() => {
    state.transcript = { lines: [state.line(0, "The finished text.")] };
    state.progress = null;
    state.pending = [];
  });
  await pane.getByRole("button", { name: "All files" }).click();
  await pane.getByText("Lecture", { exact: true }).click();
  await pane.getByText("The finished text.").waitFor();

  // Pasted into a note, writing carries on under the player.
  const editor = page.locator(".tiptap[contenteditable=true]");
  await editor.click();
  await editor.evaluate(node => {
    const data = new DataTransfer();
    data.setData("text/html", '<span data-memnoter-recording="" src="memnoter-recording:live" alt="memnoter-audio:mp4:Lecture">Lecture</span>⁣');
    data.setData("text/plain", "Lecture");
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await editor.locator("[data-recording]").waitFor();
  await page.keyboard.type("Under it");
  assert.deepEqual(await editor.locator("p").evaluateAll(nodes => nodes.map(node => [!!node.querySelector("[data-recording]"), node.textContent.includes("Under it")])),
    [[true, false], [false, true]]);

  // Local backup links the recording's audio instead of skipping the note, and
  // leaves it out while a deletion made elsewhere is still in it.
  const backup = available => page.evaluate(async available => {
    state.documents = state.documents.map(doc => ({ ...doc, contentId: "audio-now", available }));
    const [{ queryClient }, lib] = await Promise.all([import("/src/lib/query-client.ts"), import("/src/lib/local-backup.ts")]);
    queryClient.setQueryData(lib.localBackupSettings.queryKey, { folder: "/backup", enabled: true });
    await lib.resolveBackupFiles("/backup", []);
    return state.backup.modules.m1;
  }, available);
  const ready = await backup(true);
  assert.equal(ready.kind, "ready", ready.reason);
  assert.equal(ready.attachments["live.m4a"], "audio-now");
  assert.match(ready.markdown, /\[Lecture\]\(attachments\/live\.m4a\)/);
  const held = await backup(false);
  assert.equal(held.kind, "ready", held.reason);
  assert.deepEqual(held.attachments, {});
  assert.ok(!held.markdown.includes("live.m4a"), held.markdown);
  await page.evaluate(() => state.documents = state.documents.map(doc => ({ ...doc, contentId: "live", available: true })));

  // Files closes its preview, and the full-screen page offers the way beside the note.
  await pane.getByRole("button", { name: "All files" }).click();
  await pane.getByRole("link", { name: "Files", exact: true }).click();
  await page.waitForURL(/\/files(\?|$)/);
  const preview = page.getByRole("complementary", { name: "File preview" });
  const row = page.locator("[data-files-view] [data-file-browser]").getByText("Lecture", { exact: true });
  await row.click();
  await preview.locator("[data-recording]").waitFor();
  await preview.getByRole("button", { name: "Close preview" }).click();
  await preview.waitFor({ state: "detached" });
  await row.click();
  await preview.getByRole("button", { name: "Open full screen" }).click();
  await page.waitForURL(/\/files\/live/);
  await page.getByRole("button", { name: "Open beside note" }).click();
  await page.waitForURL(`${origin}/m1`);
  await pane.getByText("The finished text.").waitFor();

  // With voices told apart: filter them, and delete a selection of lines.
  await page.evaluate(() => {
    const line = (t, voice, text) => ({ t: t * 1000, end: t * 1000 + 900, voice, text });
    state.pending = [];
    state.transcript = { chats: [[1700, 4200]], lines: [line(0, 0, "Prices fall."), line(2, 1, "Party on Friday?"), line(3, 2, "Maybe."),
      line(6, 0, "Costs matter."), line(8, 1, "Why is that?"), line(9, 0, "Because of entry.")] };
  });
  // Voices arrive after the transcript, so the pane reads it again.
  await pane.getByText("Party on Friday?").waitFor();
  const words = () => pane.locator("[data-words]").allTextContents();
  await pane.getByRole("switch", { name: "Lecturer only" }).click();
  await pane.getByText("Chat hidden, 3 s").waitFor();
  assert.deepEqual(await words(), ["Prices fall.", "Costs matter.", "Because of entry."]);
  await pane.getByText("1 line hidden").waitFor();
  // Copying takes only what is shown, and no times.
  const copied = await pane.locator("[data-transcript]").evaluate(node => {
    getSelection().selectAllChildren(node);
    return getSelection().toString();
  });
  assert.ok(copied.includes("Costs matter.") && !copied.includes("Party") && !copied.includes("Why") && !copied.includes("0:06"), copied);
  await page.evaluate(() => getSelection().removeAllRanges());
  await pane.getByText("Chat hidden, 3 s").click();
  await pane.getByText("Party on Friday?").waitFor();
  await pane.getByRole("switch", { name: "Lecturer only" }).click();
  await pane.getByText("Why is that?").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide this voice" }).click();
  await pane.getByText("Why is that?").waitFor({ state: "detached" });
  assert.deepEqual(await words(), ["Prices fall.", "Maybe.", "Costs matter.", "Because of entry."]);
  await pane.getByRole("button", { name: "Show everything" }).click();
  await pane.getByText("Why is that?").waitFor();
  assert.equal((await words()).length, 6);

  // A line inside a chat offers the whole stretch, folded away or not.
  const offered = async () => {
    await pane.getByText("Maybe.").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete this line" }).waitFor();
    return page.getByRole("menuitem").allTextContents();
  };
  const items = ["Hide this voice", "Delete this chat", "Delete this line"];
  assert.deepEqual(await offered(), items);
  await page.getByRole("menuitem", { name: "Delete this chat" }).click();
  await page.getByRole("dialog").getByText("Delete 0:01 to 0:04?").waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await pane.getByRole("switch", { name: "Lecturer only" }).click();
  await pane.getByText("Chat hidden, 3 s").click();
  assert.deepEqual(await offered(), items);
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });
  await pane.getByRole("switch", { name: "Lecturer only" }).click();

  // Dragged across two lines, the menu deletes both after confirming.
  const drag = async () => {
    const from = await pane.getByText("Costs matter.").boundingBox();
    const to = await pane.getByText("Why is that?").boundingBox();
    await page.mouse.move(from.x + 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
  };
  await drag();
  // Right-clicked on the selected words themselves.
  await pane.getByText("Why is that?").click({ button: "right", position: { x: 20, y: 8 } });
  await page.getByRole("menuitem", { name: "Delete these lines" }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });
  // The line's own menu button keeps the selection too.
  await drag();
  await pane.locator("[data-line]", { hasText: "Why is that?" }).hover();
  await pane.locator("[data-line]", { hasText: "Why is that?" }).getByRole("button", { name: "Line options" }).click();
  await page.getByRole("menuitem", { name: "Delete these lines" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Delete 0:05 to 0:09?").waitFor();
  await dialog.getByText("The lecturer is speaking in this part.").waitFor();
  assert.deepEqual(await page.evaluate(() => state.cut), []);
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => state.cut), [{ documentId: "live", ranges: [[5700, 9000]], cuts: [] }]);

  // A deletion made elsewhere moves the times, so what was asked about is dropped.
  await pane.getByText("Because of entry.").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete this line" }).click();
  await dialog.getByText(/^Delete /).waitFor();
  await page.evaluate(() => state.transcript = { ...state.transcript, chats: [], cuts: [[0, 1000]], lines: state.transcript.lines.slice(1) });
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => state.cut.length), 1);
  await page.close();
});
