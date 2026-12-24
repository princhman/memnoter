import { Bridge, BridgeError } from "../bridge.ts";
import type { ContentApi } from "../content.ts";
import { enrich } from "../extract/crossref.ts";
import type { Added, CopyStatus, CslItem, Destinations, Module, SaveAction, SaveRequest, SaveResult } from "../types.ts";
import { formValues, fromValues } from "./fields.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>("citation");
const pairing = $<HTMLFormElement>("pairing");
const moduleSelect = $<HTMLSelectElement>("module");
const groupSelect = $<HTMLSelectElement>("group");
const referenceButton = $<HTMLButtonElement>("reference");
const pageButton = $<HTMLButtonElement>("save-page");

let tabId: number | undefined;
let original: CslItem = { type: "webpage" };
let modules: Module[] = [];
let connected = false;
let saving = false;
let pageSavable = false;
let selection = "";
let destinations: Destinations | null = null;
/** Set once the reader picks a module here, over the app's fixed places. */
let picked = false;
/** What the bubble just saved, to be moved if Reference picks another place. */
let change: { url: string; moduleId: string; groupId?: string; added: Added; name: string; text: string } | undefined;
let tabUrl = "";
let lastRequest: SaveRequest | undefined;
const NEW_GROUP = "new";

function notice(text?: string) {
  $("notice").hidden = !text;
  $("notice-text").textContent = text ?? "";
}

function updateButtons() {
  const ready = connected && !saving && moduleSelect.value !== "";
  referenceButton.disabled = !ready;
  pageButton.disabled = !ready || !pageSavable;
}

/** What is being saved, in one line. */
function updateSummary() {
  const value = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).value.trim();
  const authors = value("author").split("\n").map((line) => line.split(",")[0].trim()).filter(Boolean);
  const byline = authors.length > 2 ? `${authors[0]} et al.` : authors.join(" and ");
  $("summary").textContent = [value("title"), byline].filter(Boolean).join(", ");
  $("summary").title = $("summary").textContent!;
}

function showDetails(show: boolean) {
  $("details").hidden = !show;
  $("edit").textContent = show ? "Hide details" : "Edit details";
  $("edit").setAttribute("aria-expanded", String(show));
}

function fillGroups(selected?: string) {
  const groups = modules.find((module) => module.id === moduleSelect.value)?.groups ?? [];
  const options = [new Option("No group", "")];
  const add = (parent: string | null, depth: number) => {
    for (const group of groups) {
      const parentId = groups.some((other) => other.id === group.parentId) ? group.parentId : null;
      if (parentId !== parent || depth > 8) continue;
      options.push(new Option("\u2003".repeat(depth) + group.name, group.id));
      add(group.id, depth + 1);
    }
  };
  add(null, 0);
  options.push(new Option("New group…", NEW_GROUP));
  groupSelect.replaceChildren(...options);
  groupSelect.value = options.some((option) => option.value === selected) ? selected! : "";
  showNewGroup(false);
  showPagePlace();
}

function showNewGroup(show: boolean) {
  $("new-group").hidden = !show;
  if (show) $<HTMLInputElement>("group-name").focus();
}

/** "Save page" follows the app's fixed place until a module is picked here. */
function pagePlace() {
  const fixed = destinations?.page;
  const module = modules.find((each) => each.id === (!picked && fixed ? fixed.moduleId : moduleSelect.value))
    ?? modules.find((each) => each.id === moduleSelect.value);
  const folder = module?.folders.find((each) => each.id === (module.id === fixed?.moduleId ? fixed.folderId : undefined));
  return { moduleId: module?.id ?? "", folderId: folder?.id, name: [module?.name, folder?.name].filter(Boolean).join(" / ") };
}

function showPagePlace() {
  const place = pagePlace();
  const elsewhere = !!place.folderId || place.moduleId !== moduleSelect.value;
  $("page-place").textContent = `Save page goes to ${place.name}`;
  $("page-place").hidden = !elsewhere;
}

async function createGroup() {
  const name = $<HTMLInputElement>("group-name").value.trim();
  if (!name) return;
  const module = modules.find((each) => each.id === moduleSelect.value)!;
  try {
    const stored = await chrome.storage.local.get<{ token?: string; port?: number }>(null);
    const { bridge } = await Bridge.connect(stored.token ?? "", stored.port);
    const group = await bridge.createGroup(module.id, name);
    module.groups.push(group);
    $<HTMLInputElement>("group-name").value = "";
    fillGroups(group.id);
  } catch (error) {
    result((error as Error).message, true);
  }
}

async function connect() {
  connected = false;
  notice();
  updateButtons();
  const stored = await chrome.storage.local.get<{ token?: string; port?: number; moduleId?: string; groupId?: string }>(null);
  if (!stored.token) return showPairing(true);
  try {
    const { bridge, status } = await Bridge.connect(stored.token, stored.port);
    if (!status.referencesEnabled) throw new BridgeError("references_disabled");
    await chrome.storage.local.set({ port: bridge.port });
    ({ modules, destinations } = await bridge.modules());
    moduleSelect.replaceChildren(...modules.map((module) => new Option(module.name, module.id)));
    const has = (id?: string) => modules.some((module) => module.id === id);
    const fixed = has(destinations?.reference?.moduleId) ? destinations!.reference : undefined;
    const wanted = change ?? fixed ?? stored;
    if (has(wanted.moduleId)) moduleSelect.value = wanted.moduleId!;
    fillGroups(wanted.groupId ?? undefined);
    connected = true;
    if (!modules.length) notice("Create a module in Memnoter first.");
  } catch (error) {
    notice((error as Error).message);
    if (error instanceof BridgeError && error.code === "unauthorized") showPairing(true);
  }
  updateButtons();
}

function showPairing(show: boolean) {
  pairing.hidden = !show;
  form.hidden = show || tabId === undefined;
  $("settings").setAttribute("aria-expanded", String(show));
  if (show) $<HTMLInputElement>("token").focus();
}

async function readTab() {
  // The query parameter lets tests open the popup as a tab of its own.
  const override = Number(new URLSearchParams(location.search).get("tabId"));
  const tab = override ? await chrome.tabs.get(override) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id || !/^https?:/.test(tab.url ?? "")) {
    notice("Open a web page to save it to Memnoter.");
    $("retry").hidden = true;
    return;
  }
  tabId = tab.id;
  tabUrl = tab.url!;
  const key = `change:${tabId}`;
  const stored = (await chrome.storage.session.get(key))[key] as typeof change;
  change = stored?.url === tabUrl ? stored : undefined;
  if (change) {
    $("change").textContent = `Saved to ${change.name}. Choose another place and press Reference to move it.`;
    $("change").hidden = false;
  }
  // Connecting after the tab is read, so a pending change picks the place.
  void connect();
  let extraction;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        extraction: (globalThis as unknown as { __memnoter: ContentApi }).__memnoter.extract(),
        type: document.contentType,
        selection: getSelection()?.toString().trim() ?? "",
      }),
    });
    extraction = injection.result!.extraction;
    pageSavable = /html/.test(injection.result!.type);
    selection = injection.result!.selection || change?.text || "";
    $("quote").textContent = selection;
    $("selection").hidden = !selection;
  } catch {
    // PDF viewers and the extension store refuse scripts.
    extraction = { csl: { type: "webpage", title: tab.title, URL: tab.url } };
  }
  original = await enrich(extraction);
  for (const [name, value] of Object.entries(formValues(original))) {
    const field = form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;
    if (field instanceof HTMLSelectElement && ![...field.options].some((option) => option.value === value)) {
      field.add(new Option(value, value));
    }
    field.value = value;
  }
  pageButton.title = pageSavable ? "" : "Only web pages can be saved, not PDFs or browser pages.";
  updateSummary();
  form.hidden = !pairing.hidden;
  updateButtons();
}

function result(text: string, failed = false) {
  const output = $("result");
  output.textContent = text;
  output.classList.toggle("error", failed);
  output.hidden = false;
}

function copyStatus(text: string, canUpdate = false) {
  $("copy").hidden = !text;
  $("copy-status").textContent = text;
  $("update-copy").hidden = !canUpdate;
}

const shortened = (title: string) => (title.length > 80 ? `${title.slice(0, 79).trimEnd()}…` : title);

function show(saved: SaveResult, request: SaveRequest) {
  if (saved.error) return result(saved.error, true);
  const name = modules.find((module) => module.id === request.moduleId)?.name ?? "Memnoter";
  const title = `“${shortened(saved.title ?? "this page")}”`;
  if (request.action === "page") {
    result(saved.reused ? `${title} is already in Files.` : `Saving ${title} to Files in ${pagePlace().name}.`);
  } else {
    result(saved.quoted ? `Added the selection to ${title} in ${name}.` : `Referenced ${title} in ${name}.`);
    if (request.text) chrome.tabs.sendMessage(request.tabId, { type: "mark" }).catch(() => {});
  }
  if (saved.copying) copyStatus(request.action === "page" ? "Copying the page…" : "Saving page copy…");
  else if (saved.reused) copyStatus(request.action === "page" ? "Kept the saved page." : "Page copy already saved.", pageSavable);
  else copyStatus(saved.noCopy ? `No local copy: ${saved.noCopy}` : "");
}

async function save(action: SaveAction, update = false) {
  if (saving || tabId === undefined) return;
  if (!form.checkValidity()) {
    showDetails(true);
    form.reportValidity();
    return;
  }
  saving = true;
  updateButtons();
  copyStatus("");
  result("Saving...");
  const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
  const groupId = groupSelect.value === NEW_GROUP ? undefined : groupSelect.value || undefined;
  const page = pagePlace();
  const request: SaveRequest = update && lastRequest ? { ...lastRequest, update } : {
    type: "save",
    action,
    tabId,
    copyable: pageSavable,
    moduleId: action === "page" ? page.moduleId : moduleSelect.value,
    groupId: action === "page" ? undefined : groupId,
    folderId: action === "page" ? page.folderId : undefined,
    csl: fromValues(original, values),
    text: action === "reference" ? selection || undefined : undefined,
  };
  lastRequest = request;
  if (action === "reference") await chrome.storage.local.set({ moduleId: request.moduleId, groupId: request.groupId ?? "" });
  else if (picked) await chrome.storage.local.set({ moduleId: request.moduleId });
  try {
    // A place changed after the bubble saved moves what it added.
    if (action === "reference" && change && (change.moduleId !== request.moduleId || change.groupId !== request.groupId)) {
      await chrome.runtime.sendMessage({ type: "undo", added: change.added });
      await chrome.storage.session.remove(`change:${tabId}`);
      change = undefined;
      $("change").hidden = true;
    }
    show(await chrome.runtime.sendMessage(request), request);
  } catch (error) {
    result((error as Error).message, true);
  }
  saving = false;
  updateButtons();
}

chrome.runtime.onMessage.addListener((message: CopyStatus) => {
  if (message.type === "copy" && message.tabId === tabId) copyStatus(message.message);
});

form.addEventListener("submit", (event) => event.preventDefault());
form.addEventListener("input", updateSummary);
referenceButton.addEventListener("click", () => void save("reference"));
pageButton.addEventListener("click", () => void save("page"));
$("update-copy").addEventListener("click", () => void save(lastRequest!.action, true));
$("create-group").addEventListener("click", () => void createGroup());
$("cancel-group").addEventListener("click", () => fillGroups());
$("group-name").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void createGroup();
  }
});
groupSelect.addEventListener("change", () => showNewGroup(groupSelect.value === NEW_GROUP));
$("edit").addEventListener("click", () => showDetails($("details").hidden === true));
moduleSelect.addEventListener("change", () => {
  picked = true;
  fillGroups();
  updateButtons();
});
$("retry").addEventListener("click", () => void connect());
$("settings").addEventListener("click", () => showPairing(pairing.hidden === true));
pairing.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $<HTMLInputElement>("token");
  await chrome.storage.local.set({ token: input.value.trim() });
  input.value = "";
  showPairing(false);
  await connect();
});

void readTab().then(() => {
  // Only web tabs connect from readTab.
  if (tabId === undefined) return connect();
});
