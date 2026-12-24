import { Bridge, BridgeError } from "../bridge.ts";
import type { ContentApi } from "../content.ts";
import { enrich } from "../extract/crossref.ts";
import type { CslItem, Module, Reference, SaveRequest, SaveResult } from "../types.ts";
import { formValues, fromValues } from "./fields.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>("citation");
const pairing = $<HTMLFormElement>("pairing");
const moduleSelect = $<HTMLSelectElement>("module");
const groupSelect = $<HTMLSelectElement>("group");
const saveButton = $<HTMLButtonElement>("save");
const pageButton = $<HTMLButtonElement>("save-page");

let tabId: number | undefined;
let original: CslItem = { type: "webpage" };
let modules: Module[] = [];
let connected = false;
let saving = false;
let pageSavable = false;

function notice(text?: string) {
  $("notice").hidden = !text;
  $("notice-text").textContent = text ?? "";
}

function updateButtons() {
  const ready = connected && !saving && moduleSelect.value !== "";
  saveButton.disabled = !ready;
  pageButton.disabled = !ready || !pageSavable;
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
  groupSelect.replaceChildren(...options);
  groupSelect.value = options.some((option) => option.value === selected) ? selected! : "";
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
    modules = await bridge.modules();
    moduleSelect.replaceChildren(...modules.map((module) => new Option(module.name, module.id)));
    if (modules.some((module) => module.id === stored.moduleId)) moduleSelect.value = stored.moduleId!;
    fillGroups(stored.groupId);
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
  let extraction;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => ({
        extraction: (globalThis as unknown as { __memnoter: ContentApi }).__memnoter.extract(),
        type: document.contentType,
      }),
    });
    extraction = injection.result!.extraction;
    pageSavable = /html/.test(injection.result!.type);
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
  form.hidden = !pairing.hidden;
}

function show(result: SaveResult, request: SaveRequest) {
  const output = $("result");
  const name = modules.find((module) => module.id === request.moduleId)?.name ?? "Memnoter";
  let text = result.error ?? "";
  if (result.reference) {
    const key = result.reference.citationKey;
    if (result.pageError) text = `Added ${key} to ${name}, but not the page: ${result.pageError}`;
    else if (request.withPage) {
      const missing = result.missing ? ` ${result.missing} ${result.missing === 1 ? "file" : "files"} could not be included.` : "";
      text = `Added ${key} and its page to ${name}.${missing}`;
    } else text = `Added ${key} to ${name}.`;
  }
  output.textContent = text;
  output.classList.toggle("error", !!(result.error || result.pageError));
  output.hidden = false;
  if (result.pageError && result.reference) {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "outline";
    retry.textContent = "Retry page";
    retry.onclick = () => void save(true, result.reference);
    output.append(retry);
  }
}

async function save(withPage: boolean, reference?: Reference) {
  if (saving || tabId === undefined || !form.reportValidity()) return;
  saving = true;
  updateButtons();
  const output = $("result");
  output.hidden = false;
  output.classList.remove("error");
  output.textContent = withPage ? "Saving the page..." : "Saving...";
  const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
  const request: SaveRequest = {
    type: "save",
    tabId,
    moduleId: moduleSelect.value,
    groupId: groupSelect.value || undefined,
    csl: fromValues(original, values),
    withPage,
    reference,
  };
  await chrome.storage.local.set({ moduleId: request.moduleId, groupId: request.groupId ?? "" });
  try {
    show(await chrome.runtime.sendMessage(request), request);
  } catch (error) {
    show({ error: (error as Error).message, reference }, request);
  }
  saving = false;
  updateButtons();
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void save(false);
});
pageButton.addEventListener("click", () => void save(true));
moduleSelect.addEventListener("change", () => {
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

void readTab();
void connect();
