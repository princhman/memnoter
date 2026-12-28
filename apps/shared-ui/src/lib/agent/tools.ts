// Memnoter's tools for the chat agent. Each call is planned first, so the
// approval check knows what it would change before anything happens.
import { arrangeSlides, createFile, fileSource, saveFile, slideOrder } from "./files.ts";
import { flushOpenDocument } from "../word-document-session.ts";
import { call, fileUrl } from "../backend.ts";
import { blockCards, blockMarkdown, listBlocks, preview, richContent, type Block, type NoteOperation } from "./note-blocks.ts";
import { editNote, openEditor, previewNoteEdit, readNote, type NoteEffect, type NoteHost } from "./notes.ts";
import { browseCards, cardHistory, listTags, setCardState, studyDay, type BrowseCardsQuery, type CardStateEdit } from "../card-state.ts";
import { fileFolderLayout, type FileFolderItem } from "../file-folders.ts";
import { deleteDocument, listDocuments, moveDocument, readDocumentContent, renameDocument, type DocumentRecord } from "../documents.ts";
import { addTodo, completeTodo, deleteTodo, latestTodo, todosQuery, updateTodo } from "../todos.ts";
import { bankKey, refreshBankIndex, type Bank, type BankEdit } from "../question-bank.ts";
import { refreshMarks, type Marks } from "../worksheet-marks.ts";
import { answerKey } from "../worksheet-session.ts";
import { modulesCache } from "../modules.ts";
import { documentsKey } from "../use-documents.ts";
import { queryClient } from "../query-client.ts";
import type { Node } from "@tiptap/pm/model";
import { assertWritable, writeOperation } from "../write-lifecycle.ts";

export type AgentContext = {
  page: string;
  moduleId?: string;
  section?: string;
  selection?: string;
  documentId?: string;
  pdfPage?: number;
  /** The file beside the one on the full page. */
  otherDocumentId?: string;
  questionId?: string;
};

export type OpenTarget = {
  passage?: import("./citation.ts").Passage;
  moduleId?: string; headingRef?: string; documentId?: string; page?: number; questionId?: string;
  /** The module's question bank rather than its note. */
  questions?: boolean;
  todos?: boolean;
  /** Words of the block to scroll to. */
  find?: string;
};

export type AgentHost = NoteHost & {
  context(): AgentContext;
  open(target: OpenTarget): Promise<void>;
};

export type ToolKind = "read" | "write" | "delete";

/** A tool's answer that is a picture. */
export class ToolImage {
  data: string;
  mimeType: string;
  constructor(data: string, mimeType: string) { this.data = data; this.mimeType = mimeType; }
}

export type Plan = {
  citation?: string;
  /** A readable result when approval requires showing the raw source. */
  diff?: { removes?: string; adds?: string };
  kind: ToolKind;
  /** What the chat shows, in plain words: "Read Linear algebra". */
  activity: string;
  /** For changes: what will change and where, shown beside Allow and Deny. */
  ask?: string;
  /** The exact text that goes, and the text that arrives. */
  removes?: string;
  adds?: string;
  /** Where the change can be seen afterwards. */
  target?: OpenTarget | ((result: any) => OpenTarget);
  run: () => Promise<unknown>;
};

type Schema = { type: string; description?: string; enum?: readonly string[]; items?: Schema };
type Args = Record<string, any>;

export type Tool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, Schema>; required: string[]; additionalProperties: false };
  plan: (args: Args, host: AgentHost) => Promise<Plan>;
};

const text = (description?: string): Schema => ({ type: "string", description });
const number = (description?: string): Schema => ({ type: "integer", description });
const flag = (description?: string): Schema => ({ type: "boolean", description });
const list = (description?: string): Schema => ({ type: "array", items: { type: "string" }, description });
const choice = (values: readonly string[], description?: string): Schema => ({ type: "string", enum: values, description });

function tool(name: string, description: string, properties: Record<string, Schema>, required: string[], plan: Tool["plan"]): Tool {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false }, plan };
}

export function checkArguments(definition: Tool, args: Args) {
  const { properties, required } = definition.inputSchema;
  for (const name of required) if (args[name] === undefined) throw new Error(`Missing "${name}".`);
  for (const [name, value] of Object.entries(args)) {
    const schema = properties[name];
    if (!schema) throw new Error(`Unknown argument "${name}".`);
    const fits = schema.type === "integer" ? Number.isInteger(value)
      : schema.type === "array" ? Array.isArray(value) && value.every(item => typeof item === "string")
      : typeof value === schema.type;
    if (!fits || (schema.enum && !schema.enum.includes(value as string))) throw new Error(`"${name}" is not valid.`);
  }
}

const read = (activity: string, run: Plan["run"]): Plan => ({ kind: "read", activity, run });
const change = (kind: "write" | "delete", activity: string, ask: string, run: Plan["run"], extra?: Pick<Plan, "removes" | "adds" | "target" | "diff">): Plan => ({ kind, activity, ask, run, ...extra });

// Enough of the first line to find the block again.
const findable = (markdown: string) => markdown.split("\n").map(line => line.replace(/^[#>\-*\d.\s]+|[*_`$].*$|::.*$/g, "").trim()).find(line => line.length > 2)?.slice(0, 40);

const count = (total: number, word: string) => `${total} ${word}${total === 1 ? "" : "s"}`;
const quote = (value: string) => `“${value.length > 60 ? `${value.slice(0, 60)}…` : value}”`;

type Module = { id: string; name: string };
const modules = () => call<Module[]>("modules");

async function moduleOf(args: Args, host: AgentHost): Promise<Module> {
  const id = args.moduleId ?? host.context().moduleId;
  if (!id) throw new Error("No module is open. Give moduleId from list_modules.");
  const found = (await modules()).find(module => module.id === id);
  if (!found) throw new Error("There is no module with that id.");
  return found;
}

async function folderLayout() {
  return fileFolderLayout(await call<FileFolderItem[]>("file_folder_items"), await listDocuments());
}

async function documentOf(id: string): Promise<DocumentRecord> {
  const found = (await listDocuments()).find(document => document.id === id);
  if (!found) throw new Error("There is no file with that id.");
  return found;
}

// Long lists are cut to a page the model can hold.
function page<T>(items: T[], offset = 0, limit = 50) {
  const next = offset + limit;
  return { items: items.slice(offset, next), total: items.length, nextOffset: next < items.length ? next : null };
}

/** Keeps the newest entries of long daily series. */
function trim(value: unknown): unknown {
  if (Array.isArray(value)) return (value.length > 40 ? value.slice(-30) : value).map(trim);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, trim(item)]));
  return value;
}

const PAGE_CHARS = 10_000;

function blockLine(block: Block) {
  const cards = blockCards(block.node);
  const notes = [cards ? count(cards, "card") : "", ...richContent(block.node)].filter(Boolean);
  const heading = block.node.type.name === "heading" ? `${"#".repeat(block.node.attrs.level)} ` : "";
  const body = heading ? `${heading}${block.node.textContent}` : blockMarkdown(block.node).trim();
  return `${"  ".repeat(block.depth)}[${block.ref}]${notes.length ? ` (holds ${notes.join(", ")})` : ""} ${body}`;
}

const isList = (block: Block) => block.node.type.name.endsWith("List");

async function targets(host: AgentHost, moduleId: string, refs: string[]) {
  return readNote(host, moduleId, (doc, fragment) => {
    const blocks = listBlocks(doc, fragment);
    return refs.map(ref => {
      const found = blocks.find(block => block.ref === ref);
      if (!found) throw new Error("That block changed since it was read. Read the note again.");
      return { words: preview(found.node), node: found.node, pos: found.pos };
    });
  });
}

// Edits that drop more than this many words in one turn ask like deletions,
// however small each of them is.
const LOSS_LIMIT = 20;
let lost = 0;
/** Called when the user sends a message. */
export function newTurn() { lost = 0; }

const cardText = (segments: unknown): string => Array.isArray(segments) ? segments.map(cardText).join("")
  : segments && typeof segments === "object"
    ? "text" in segments ? String((segments as { text: unknown }).text)
      : "latex" in segments ? `$${(segments as { latex: unknown }).latex}$`
      : "children" in segments ? cardText((segments as { children: unknown }).children)
      : (segments as { type?: string }).type === "blank" ? "[...]" : ""
    : "";

const NAMED = 10;

/** Says which cards an edit removes, for the question beside Allow. */
function removing(cards: NoteEffect["cards"]) {
  if (!cards.length) return "";
  const names = [...new Set(cards.map(card => card.kind === "occlusion" ? "an image card" : quote(cardText(card.front).trim())))];
  const more = names.length > NAMED ? ` and ${names.length - NAMED} more` : "";
  return `, removing ${count(cards.length, "card")}: ${names.slice(0, NAMED).join(", ")}${more}`;
}

/** Whether rewriting `node` drops enough of its words to count as deleting. */
function removesWords(node: Node, gone: number) {
  const item = node.type.name === "listItem" || node.type.name === "taskItem";
  if (!(item ? node.firstChild! : node).isTextblock) return true;
  const total = node.textContent.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  if (gone > total / 2 || lost + gone > LOSS_LIMIT) return true;
  lost += gone;
  return false;
}

/** Applies an edit only while it costs no more than what was planned and shown. */
function applyPlanned(host: AgentHost, moduleId: string, operation: NoteOperation, planned: NoteEffect, undoable = false) {
  const agreed = new Set(planned.cards.map(card => card.id));
  const changed = () => new Error("The note changed since this was planned, so nothing was done. Read the note and try again.");
  // A change that needed no approval because the open note can undo it.
  if (undoable && !openEditor(host, moduleId)) throw changed();
  return editNote(host, moduleId, operation, now => {
    if (now.words > planned.words || now.cards.some(card => !agreed.has(card.id))) throw changed();
  });
}

async function bankOf(moduleId: string) {
  return call<Bank | null>("question_bank_get", { moduleId });
}

function checkDate(value: string | undefined) {
  if (!value) return;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : undefined;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new Error("dueOn must be a date as YYYY-MM-DD.");
}

const inOrder = <T extends { order: number }>(records: Record<string, T>) =>
  Object.entries(records).sort((a, b) => a[1].order - b[1].order || a[0].localeCompare(b[0]));

function questions(bank: Bank | null) {
  return bank ? inOrder(bank.questions).filter(([, question]) => !question.deleted)
    .map(([id, question], index) => ({ id, question, name: question.title?.trim() || `Question ${index + 1}` })) : [];
}

function questionName(bank: Bank | null, id: string) {
  const found = questions(bank).find(question => question.id === id);
  if (!found) throw new Error("There is no question with that id.");
  return found;
}

async function bankEdit(moduleId: string, edit: BankEdit) {
  return writeOperation(async permit => {
    assertWritable(permit);
    const receipt = await call<{ bank: Bank; questionId: string; partId: string }>("question_bank_edit", { moduleId, edit });
    queryClient.setQueryData(bankKey(moduleId), receipt.bank);
    void refreshBankIndex(moduleId);
    return { questionId: receipt.questionId, partId: receipt.partId };
  });
}

async function refreshBank(moduleId: string) {
  await queryClient.invalidateQueries({ queryKey: bankKey(moduleId) });
  await refreshBankIndex(moduleId);
}

function decode(base64: string) {
  return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
}

async function fileBytes(id: string) {
  return decode((await readDocumentContent({ id })).base64);
}

type PdfRect = readonly [number, number, number, number];

async function withPdf<T>(id: string, use: (pdf: Awaited<ReturnType<typeof import("../pdf-loading.ts").loadPdfBytes>["promise"]>) => Promise<T>) {
  const { loadPdfBytes } = await import("../pdf-loading.ts");
  const task = loadPdfBytes(await fileBytes(id));
  try { return await use(await task.promise); }
  finally { await task.destroy(); }
}

type PdfDocument = Parameters<Parameters<typeof withPdf>[1]>[0];

/** The text of one page, or of the part of it inside `rect` (as fractions). */
async function pageText(pdf: PdfDocument, index: number, rect?: PdfRect, rotation?: number) {
  const sheet = await pdf.getPage(index + 1);
  const viewport = sheet.getViewport({ scale: 1, rotation: rotation ?? sheet.rotate });
  let out = "";
  for (const item of (await sheet.getTextContent()).items) {
    if (!("str" in item)) continue;
    if (rect) {
      const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      const left = x / viewport.width, top = y / viewport.height;
      if (left < rect[0] - 0.02 || left > rect[0] + rect[2] || top < rect[1] || top > rect[1] + rect[3] + 0.01) continue;
    }
    out += item.str + (item.hasEOL ? "\n" : "");
  }
  return out.trim();
}

// Larger pictures are scaled down to what the model can take.
const PICTURE_EDGE = 1568;

async function picture({ fileId, src }: Record<string, any>) {
  const url = fileId ? fileUrl(await call<string>("resolve_card_image", { fileId })) : src;
  if (!url) throw new Error("That picture has not downloaded yet.");
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  const scale = Math.min(1, PICTURE_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new ToolImage(canvas.toDataURL("image/png").split(",")[1], "image/png");
}

const xmlText = (xml: string, paragraph: string) => xml
  .split(paragraph)
  .map(part => [...part.matchAll(/<(?:w|a|m):t(?: [^>]*)?>([^<]*)<\/(?:w|a|m):t>/g)].map(match => match[1]).join(""))
  .filter(Boolean)
  .join("\n")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");

async function officeText(document: DocumentRecord, slide?: number, path?: string) {
  if (["markdown", "docx", "pptx"].includes(document.kind)) await flushOpenDocument(document.id);
  if (document.kind === "markdown") return new TextDecoder("utf-8", { fatal: true }).decode(await fileBytes(document.id));
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(await fileBytes(document.id));
  if (document.kind === "docx") return xmlText(await zip.file("word/document.xml")!.async("string"), "</w:p>");
  if (document.kind === "latex") {
    const sources = Object.keys(zip.files).filter(name => /\.(tex|bib)$/i.test(name)).sort();
    if (path) return sources.includes(path) ? zip.file(path)!.async("string") : "";
    return (await Promise.all(sources.map(async name => `% ${name}\n${await zip.file(name)!.async("string")}`))).join("\n\n");
  }
  const slides = await slideOrder(zip);
  if (slide !== undefined) return slides[slide - 1] ? xmlText(await zip.file(slides[slide - 1])!.async("string"), "</a:p>") : "";
  return (await Promise.all(slides.map(async (name, index) => `Slide ${index + 1}\n${xmlText(await zip.file(name)!.async("string"), "</a:p>")}`))).join("\n\n");
}

async function readFile(document: DocumentRecord, args: Args) {
  if (document.kind === "handwriting") throw new Error("Handwritten pages have no text to read.");
  const query = args.query?.toLowerCase();
  if (document.kind === "pdf") {
    return withPdf(document.id, async pdf => {
      const pages: { page: number; text: string }[] = [];
      let size = 0, index = (args.page ?? 1) - 1;
      for (; index >= 0 && index < pdf.numPages && size < PAGE_CHARS; index++) {
        const content = await pageText(pdf, index);
        const at = query ? content.toLowerCase().indexOf(query) : 0;
        if (at < 0) continue;
        const shown = query ? content.slice(Math.max(0, at - 300), at + 900) : content.slice(0, PAGE_CHARS);
        pages.push({ page: index + 1, text: shown });
        size += shown.length;
      }
      return { pageCount: pdf.numPages, pages, nextPage: index < pdf.numPages ? index + 1 : null };
    });
  }
  const whole = await officeText(document);
  if (query) {
    const lower = whole.toLowerCase(), found: string[] = [];
    for (let at = lower.indexOf(query); at >= 0 && found.length < 8; at = lower.indexOf(query, at + 900)) found.push(whole.slice(Math.max(0, at - 300), at + 900));
    return { matches: found };
  }
  const offset = args.offset ?? 0;
  return { text: whole.slice(offset, offset + PAGE_CHARS), nextOffset: offset + PAGE_CHARS < whole.length ? offset + PAGE_CHARS : null };
}

const cardNote = "Cards are written in note blocks: `Question :: Answer`, `Front ::: Back` for both directions, `{{hidden}}` for a cloze.";

export const TOOLS: Tool[] = [
  tool("get_context", "What the user is looking at: page, open module, section, selection, file and PDF page.", {}, [], async (_, host) =>
    read("Checked what is open", async () => {
      const context = host.context();
      return { ...context, moduleName: (await modules()).find(module => module.id === context.moduleId)?.name };
    })),
  tool("list_modules", "All modules (each is one note with its cards, questions and files).", { offset: number() }, [], async args =>
    read("Listed modules", async () => page(await modules(), args.offset, 100))),
  tool("search", "Search note text across modules.", { query: text() }, ["query"], async args =>
    read(`Searched notes for ${quote(args.query)}`, async () =>
      JSON.parse(JSON.stringify(await call("search_notes", { query: args.query, limit: 20 })).replace(/\\u000[23]/g, "")))),
  tool("read_note", "Read a note as Markdown, block by block. Each block starts with [ref], used to edit it. Defaults to the open module.",
    { moduleId: text(), offset: number("first block"), headingsOnly: flag("outline only") }, [], async (args, host) => {
      const module = await moduleOf(args, host);
      return read(`Read ${module.name}`, () => readNote(host, module.id, (doc, fragment) => {
        const blocks = listBlocks(doc, fragment).filter(block => !isList(block) && (!args.headingsOnly || block.node.type.name === "heading"));
        const lines: string[] = [];
        let size = 0, index = args.offset ?? 0;
        for (; index < blocks.length && size < PAGE_CHARS; index++) {
          const line = blockLine(blocks[index]);
          lines.push(line);
          size += line.length;
        }
        return `${module.name} (${module.id})\n${lines.join("\n")}${index < blocks.length ? `\nMore from offset ${index}.` : ""}`;
      }));
    }),
  tool("cite_source", "Show a clickable citation in chat. Quote a unique exact phrase within one paragraph, without Markdown formatting. For notes give moduleId and block ref. For files give documentId, plus page for PDF or slide (1-based), or path for LaTeX.",
    { moduleId: text(), ref: text(), documentId: text(), page: number(), path: text(), quote: text() }, ["quote"], async (args, host) => {
      const citation = args.quote.trim();
      if (!citation || citation.length > 500) throw new Error("Quote between 1 and 500 characters.");
      const normalize = (value: string) => value.replace(/\s+/g, " ");
      const check = (source: string) => {
        const text = normalize(source), phrase = normalize(citation);
        if (!text.includes(phrase) || text.indexOf(phrase) !== text.lastIndexOf(phrase)) throw new Error("Choose an exact, unique quote from this source.");
        return "Citation shown.";
      };
      if (!args.documentId) {
        const module = await moduleOf(args, host);
        const [block] = await targets(host, module.id, [args.ref]);
        return { ...read(module.name, async () => check(block.node.textContent)), citation,
          target: { moduleId: module.id, passage: { text: citation, ref: args.ref } } };
      }
      const file = await documentOf(args.documentId);
      const page = file.kind === "pdf" || file.kind === "pptx" ? args.page : undefined;
      if (["pdf", "pptx"].includes(file.kind) && !(page >= 1)) throw new Error("Give a page or slide number.");
      if (file.kind === "latex" && !args.path) throw new Error("Give the LaTeX source path.");
      if (file.kind === "recording" || file.kind === "handwriting") throw new Error("This file has no searchable text.");
      const label = file.name + (page ? (file.kind === "pdf" ? " · p. " : " · slide ") + page : "");
      return { ...read(label, async () => check(file.kind === "pdf"
        ? await withPdf(file.id, pdf => pageText(pdf, page - 1))
        : await officeText(file, page, args.path))), citation,
        target: { documentId: file.id, page: file.kind === "pdf" ? page : undefined, passage: { text: citation, page, path: args.path } } };
    }),
  tool("read_image", "Look at a picture in a note. imageId comes from a mention.", { moduleId: text(), imageId: text() }, ["imageId"], async (args, host) => {
    const module = await moduleOf(args, host);
    return read(`Looked at a picture in ${module.name}`, async () => {
      const attrs = await readNote(host, module.id, doc => {
        let found: Record<string, any> | undefined;
        doc.descendants(node => {
          if (node.attrs.imageId === args.imageId) found = node.attrs;
          return !found;
        });
        return found;
      });
      if (!attrs) throw new Error("There is no picture with that id.");
      return picture(attrs);
    });
  }),
  tool("insert_blocks", `Add Markdown to a note: after or before a block ref, or at the end. ${cardNote} No images.`,
    { moduleId: text(), markdown: text(), ref: text("block to insert next to"), where: choice(["after", "before", "end"]) }, ["markdown"], async (args, host) => {
      const module = await moduleOf(args, host);
      const where = args.where ?? (args.ref ? "after" : "end");
      const [near] = args.ref ? await targets(host, module.id, [args.ref]) : [];
      const operation: NoteOperation = { type: "insert", markdown: args.markdown, ref: args.ref, where };
      // A line added inside a list or block card can take that card away.
      const effect = await previewNoteEdit(host, module.id, operation);
      return change(effect.cards.length ? "delete" : "write", `Added to ${module.name}`,
        `Add to ${module.name}, ${near ? `${where} ${near.words}` : "at the end"}${removing(effect.cards)}`,
        async () => applyPlanned(host, module.id, operation, effect),
        { adds: args.markdown.trim(), target: { moduleId: module.id, find: findable(args.markdown) } });
    }),
  tool("replace_block", "Rewrite one block of a note. To edit a card's text, rewrite its block.",
    { moduleId: text(), ref: text(), markdown: text() }, ["ref", "markdown"], async (args, host) => {
      const module = await moduleOf(args, host);
      const [target] = await targets(host, module.id, [args.ref]);
      const operation: NoteOperation = { type: "replace", ref: args.ref, markdown: args.markdown };
      const effect = await previewNoteEdit(host, module.id, operation);
      // Only the open note has Undo, so elsewhere the old text is gone for good.
      const destroys = !openEditor(host, module.id) || effect.cards.length > 0 || removesWords(target.node, effect.words);
      return change(destroys ? "delete" : "write", `Edited ${module.name}`,
        `Replace text in ${module.name}${removing(effect.cards)}`,
        async () => applyPlanned(host, module.id, operation, effect, !destroys),
        { removes: blockMarkdown(target.node).trim(), adds: args.markdown.trim(), target: { moduleId: module.id, find: findable(args.markdown) } });
    }),
  tool("delete_blocks", "Delete blocks from a note, with any cards in them.",
    { moduleId: text(), refs: list() }, ["refs"], async (args, host) => {
      const module = await moduleOf(args, host);
      const found = await targets(host, module.id, args.refs);
      // A block inside another named one goes with it.
      const gone = found.filter(block => !found.some(other => other.pos < block.pos && other.pos + other.node.nodeSize >= block.pos + block.node.nodeSize));
      const operation: NoteOperation = { type: "delete", refs: args.refs };
      const effect = await previewNoteEdit(host, module.id, operation);
      return change("delete", `Deleted from ${module.name}`,
        `Delete from ${module.name}${removing(effect.cards)}`,
        async () => applyPlanned(host, module.id, operation, effect),
        { removes: gone.map(block => blockMarkdown(block.node, true).trim()).join("\n"), target: { moduleId: module.id } });
    }),
  tool("create_module", "Create a module.", { name: text() }, ["name"], async args =>
    change("write", `Created ${args.name}`, `Create a module named ${quote(args.name)}.`, async () => {
      const id = await call<string>("create_module", { name: args.name });
      await modulesCache.invalidate();
      return { id };
    }, { adds: args.name, target: result => ({ moduleId: result.id }) })),
  tool("rename_module", "Rename a module.", { moduleId: text(), name: text() }, ["name"], async (args, host) => {
    const module = await moduleOf(args, host);
    return change("delete", `Renamed ${module.name}`, "Rename a module", async () => {
      await call("rename_module", { moduleId: module.id, name: args.name });
      modulesCache.rename(module.id, args.name);
      return "Renamed.";
    }, { removes: module.name, adds: args.name, target: { moduleId: module.id } });
  }),

  tool("review_summary", "Cards due now, per module.", {}, [], async () =>
    read("Checked due cards", async () => {
      const now = Date.now();
      const rows = await call<{ moduleId: string }[]>("due_counts", { now, dayEnd: (await studyDay(now)).end, createdAtCutoff: null });
      const names = new Map((await modules()).map(module => [module.id, module.name]));
      return rows.map(row => ({ moduleName: names.get(row.moduleId), ...row }));
    })),
  tool("search_cards", "Find cards. For cards the user keeps getting wrong use sort lapses with minLapses, or state leech.",
    { moduleId: text(), text: text(), state: choice(["new", "due", "learning", "review", "suspended", "buried", "leech"]), tag: text(), minLapses: number(), sort: choice(["lapses", "due", "created", "difficulty", "reviews"]), offset: number() }, [], async args =>
      read("Searched cards", async () => {
        const query: BrowseCardsQuery = {
          moduleId: args.moduleId, text: args.text, tag: args.tag, minLapses: args.minLapses, states: args.state ? [args.state] : undefined,
          sort: args.sort, descending: args.sort === "lapses" || args.sort === "difficulty" || args.sort === "reviews", limit: 30, offset: args.offset ?? 0,
        };
        const result = await browseCards(query);
        return {
          total: result.total, nextOffset: result.nextOffset,
          cards: result.cards.map(card => ({
            id: card.id, moduleId: card.moduleId, moduleName: card.moduleName, kind: card.kind, front: cardText(card.front), back: cardText(card.back),
            reps: card.reps, lapses: card.lapses, dueAt: new Date(card.dueAt).toISOString(), suspended: card.metadata.suspended, flag: card.metadata.flag, tags: card.metadata.tags,
          })),
          tags: args.offset ? undefined : await listTags(args.moduleId),
        };
      })),
  tool("read_card", "One card's review history and the note block that holds it.", { cardId: text(), moduleId: text() }, ["cardId", "moduleId"], async (args, host) => {
    const module = await moduleOf(args, host);
    return read(`Read a card in ${module.name}`, async () => {
      const history = await cardHistory(args.cardId);
      const block = await readNote(host, module.id, (doc, fragment) => listBlocks(doc, fragment)
        .filter(block => !isList(block) && JSON.stringify(block.node.toJSON()).includes(args.cardId)).map(blockLine).slice(-1)[0]);
      return { block, reviews: history.logs.slice(-20), reps: history.schedule.reps, lapses: history.schedule.lapses, dueAt: history.schedule.dueAt };
    });
  }),
  tool("set_cards", "Suspend or unsuspend, flag (0 clears, 1 to 7) and tag cards. Grading and history cannot be changed.",
    { cardIds: list(), suspended: flag(), flag: number(), addTags: list(), removeTags: list() }, ["cardIds"], async args => {
      const found = await browseCards({ cardIds: args.cardIds, limit: args.cardIds.length });
      if (!args.cardIds.length || found.cards.length !== new Set(args.cardIds).size) throw new Error("Some of those cards do not exist.");
      const edits: CardStateEdit[] = [];
      const words: string[] = [];
      let replaces = false;
      if (args.suspended !== undefined) {
        edits.push({ field: "suspended", value: args.suspended });
        words.push(args.suspended ? "suspend" : "unsuspend");
      }
      if (args.flag !== undefined) {
        if (args.flag < 0 || args.flag > 7) throw new Error("Flags are 0 to 7.");
        edits.push({ field: "flag", value: args.flag || null } as CardStateEdit);
        words.push(args.flag ? `flag ${args.flag}` : "clear the flag of");
        replaces ||= found.cards.some(card => card.metadata.flag && card.metadata.flag !== args.flag);
      }
      if (args.addTags?.length || args.removeTags?.length) {
        edits.push({ field: "tags", value: { add: args.addTags, remove: args.removeTags } });
        if (args.addTags?.length) words.push(`tag ${args.addTags.join(", ")} on`);
        if (args.removeTags?.length) words.push(`remove tag ${args.removeTags.join(", ")} from`);
        replaces ||= !!args.removeTags?.length;
      }
      if (!edits.length) throw new Error("Nothing to change.");
      const names = found.cards.slice(0, 3).map(card => quote(cardText(card.front))).join(", ");
      const sentence = `${words.join(", ")} ${count(found.cards.length, "card")}: ${names}.`;
      return change(replaces ? "delete" : "write", `Updated ${count(found.cards.length, "card")}`, sentence[0].toUpperCase() + sentence.slice(1), async () => {
        await setCardState(args.cardIds, edits);
        return "Updated.";
      }, { target: { moduleId: found.cards[0].moduleId } });
    }),
  tool("statistics", "Study statistics: streak, retention, workload and card maturity.", { moduleId: text() }, [], async args =>
    read("Read statistics", async () => trim(await call("statistics", { moduleId: args.moduleId, now: Date.now() })))),

  tool("list_questions", "The question bank and worksheets of a module.", { moduleId: text(), offset: number() }, [], async (args, host) => {
    const module = await moduleOf(args, host);
    return read(`Read the questions in ${module.name}`, async () => {
      const bank = await bankOf(module.id);
      const marks = await call<Marks>("worksheet_marks", { moduleId: module.id });
      return {
        moduleId: module.id, moduleName: module.name,
        questions: page(questions(bank).map(({ id, question, name }) => ({ id, name, parts: Object.values(bank!.revisions[question.revisionId]?.parts ?? {}).length - 1 })), args.offset),
        worksheets: Object.entries(bank?.attempts ?? {}).filter(([, attempt]) => !attempt.deleted).map(([id, attempt]) => {
          const scores = Object.entries(marks.scores).filter(([key]) => JSON.parse(key)[0] === id).map(([, score]) => score);
          return {
            id, title: attempt.title, finished: !!attempt.finished, questions: attempt.questions.map(question => question.questionId),
            marks: scores.length ? [scores.reduce((sum, [got]) => sum + got, 0), scores.reduce((sum, [, outOf]) => sum + outOf, 0)] : null,
          };
        }),
      };
    });
  }),
  tool("read_question", "One question: its parts, the PDF text shown for each, and the user's answers and marks.",
    { moduleId: text(), questionId: text() }, ["questionId"], async (args, host) => {
      const module = await moduleOf(args, host);
      const bank = await bankOf(module.id);
      const found = questionName(bank, args.questionId);
      return read(`Read ${found.name} in ${module.name}`, async () => {
        const revision = bank!.revisions[found.question.revisionId];
        const marks = await call<Marks>("worksheet_marks", { moduleId: module.id });
        const sources = new Map<string, typeof revision.crops[string][]>();
        for (const crop of Object.values(revision.crops)) sources.set(crop.sourcePdfFileId, [...sources.get(crop.sourcePdfFileId) ?? [], crop]);
        const words = new Map<typeof revision.crops[string], string>();
        for (const [documentId, crops] of sources) {
          await withPdf(documentId, async pdf => {
            for (const crop of crops) words.set(crop, await pageText(pdf, crop.pageIndex, crop.rect, crop.rotation));
          }).catch(() => {});
        }
        return {
          id: found.id, name: found.name, revisionId: found.question.revisionId, rootPartId: revision.rootPartId,
          parts: inOrder(revision.parts).map(([partId, part]) => ({
            partId, parentId: part.parentId, label: part.label,
            sources: part.cropIds.map(id => revision.crops[id]).filter(Boolean)
              .map(crop => ({ documentId: crop.sourcePdfFileId, page: crop.pageIndex + 1, text: words.get(crop) })),
            answers: Object.values(bank!.answers).filter(answer => answer.revisionId === found.question.revisionId && answer.leafPartId === partId)
              .map(answer => {
                const score = marks.scores[answerKey(answer.attemptId, answer.revisionId, partId)];
                return { worksheetId: answer.attemptId, text: answer.text, marks: score };
              }),
          })),
        };
      });
    }),
  tool("edit_question", "Add, rename or delete questions and parts. Read the question first.",
    { moduleId: text(), action: choice(["add_question", "add_part", "rename_question", "rename_part", "delete_question", "delete_part"]), questionId: text(), partId: text("part to change, or parent of a new part"), text: text("title or part label") }, ["action"], async (args, host) => {
      const module = await moduleOf(args, host);
      const bank = await bankOf(module.id);
      if (args.action === "add_question") {
        return change("write", `Added a question to ${module.name}`, `Add the question ${quote(args.text ?? "Untitled")} to ${module.name}.`,
          () => bankEdit(module.id, { kind: "newQuestion", title: args.text }), { adds: args.text, target: { moduleId: module.id, questions: true } });
      }
      const found = questionName(bank, args.questionId);
      const base = { questionId: found.id, expectedRevisionId: found.question.revisionId, partId: args.partId };
      const place = `${found.name} in ${module.name}`;
      const run = (edit: BankEdit) => () => bankEdit(module.id, edit);
      const target = { moduleId: module.id, questions: true, questionId: args.action === "delete_question" ? undefined : found.id };
      if (args.action === "add_part") return change("write", `Added a part to ${place}`, `Add a part to ${place}`, run({ ...base, kind: "newPart", label: args.text ?? "" }), { adds: args.text, target });
      if (args.action === "rename_question") return change("delete", `Renamed ${place}`, `Rename a question in ${module.name}`, run({ ...base, kind: "renameQuestion", title: args.text ?? "" }), { removes: found.name, adds: args.text, target });
      if (args.action === "delete_question") return change("delete", `Deleted ${place}`, `Delete a question from ${module.name}`, run({ ...base, kind: "deleteQuestion" }), { removes: found.name, target });
      if (!args.partId) throw new Error("Give partId from read_question.");
      const label = bank!.revisions[found.question.revisionId]?.parts[args.partId]?.label ?? "";
      if (args.action === "rename_part") return change("delete", `Renamed a part of ${place}`, `Rename a part of ${place}`, run({ ...base, kind: "renamePart", label: args.text ?? "" }), { removes: label, adds: args.text, target });
      return change("delete", `Deleted a part of ${place}`, `Delete a part of ${place}`, run({ ...base, kind: "deletePart" }), { removes: `Part ${label}`, target });
    }),
  tool("create_worksheet", "Start a worksheet from questions.", { moduleId: text(), title: text(), questionIds: list() }, ["title", "questionIds"], async (args, host) => {
    const module = await moduleOf(args, host);
    return change("write", `Created a worksheet in ${module.name}`, `Create the worksheet ${quote(args.title)} with ${count(args.questionIds.length, "question")} in ${module.name}.`,
      () => writeOperation(async permit => {
        assertWritable(permit);
        const receipt = await call<{ attemptId: string }>("worksheet_attempt_create", { moduleId: module.id, title: args.title, questionIds: args.questionIds });
        await refreshBank(module.id);
        return { worksheetId: receipt.attemptId };
      }), { target: { moduleId: module.id, questions: true } });
  }),
  tool("delete_worksheet", "Delete a worksheet and its answers.", { moduleId: text(), worksheetId: text() }, ["worksheetId"], async (args, host) => {
    const module = await moduleOf(args, host);
    const attempt = (await bankOf(module.id))?.attempts[args.worksheetId];
    if (!attempt || attempt.deleted) throw new Error("There is no worksheet with that id.");
    return change("delete", `Deleted a worksheet in ${module.name}`, `Delete a worksheet and its answers from ${module.name}`,
      () => writeOperation(async permit => {
        assertWritable(permit);
        await call("worksheet_attempt_delete", { moduleId: module.id, attemptId: args.worksheetId });
        await refreshBank(module.id);
        return "Deleted.";
      }), { removes: attempt.title, target: { moduleId: module.id, questions: true } });
  }),
  tool("set_mark", "Give a mark to an answered part of a worksheet. Ids come from read_question.",
    { moduleId: text(), worksheetId: text(), revisionId: text(), partId: text(), marks: number(), outOf: number() }, ["worksheetId", "revisionId", "partId", "marks", "outOf"], async (args, host) => {
      const module = await moduleOf(args, host);
      const current = await call<Marks>("worksheet_marks", { moduleId: module.id });
      const previous = current.scores[answerKey(args.worksheetId, args.revisionId, args.partId)];
      return change(previous ? "delete" : "write", `Marked an answer in ${module.name}`,
        `Mark an answer ${args.marks} out of ${args.outOf} in ${module.name}${previous ? `, replacing ${previous[0]} out of ${previous[1]}` : ""}.`,
        () => writeOperation(async permit => {
          assertWritable(permit);
          await call("worksheet_mark", { moduleId: module.id, attemptId: args.worksheetId, revisionId: args.revisionId, leafPartId: args.partId, outOf: args.outOf, marks: args.marks });
          await refreshMarks(module.id);
          return "Marked.";
        }), { diff: { removes: previous && previous.join("/"), adds: `${args.marks}/${args.outOf}` }, target: { moduleId: module.id, questions: true } });
    }),

  tool("list_files", "Files including Markdown, Word, slides, PDF and LaTeX. folderId is the folder each is in.", { moduleId: text(), offset: number() }, [], async args =>
    read("Listed files", async () => {
      const { locations } = await folderLayout();
      return page((await listDocuments({ moduleId: args.moduleId }))
        .map(({ id, name, kind, moduleId, moduleName, pageCount }) => ({ id, name, kind, moduleId, moduleName, pageCount, folderId: locations.get(id) ?? null })), args.offset);
    })),
  tool("list_folders", "Folders in Files. parentId is the folder each sits in; null is the top level.", { offset: number() }, [], async args =>
    read("Listed folders", async () => page((await folderLayout()).folders
      .map(({ id, name, folderId, moduleId }) => ({ id, name, parentId: folderId, moduleId: moduleId ?? null })), args.offset))),
  tool("create_folder", "Create a folder in Files, at the top level or inside parentId. Returns its id.",
    { name: text(), parentId: text(), moduleId: text("module whose Files show it while empty") }, ["name"], async (args, host) => {
      const name = String(args.name).trim();
      if (!name) throw new Error("Give the folder a name.");
      const { folders } = await folderLayout();
      const parent = args.parentId ? folders.find(folder => folder.id === args.parentId) : undefined;
      if (args.parentId && !parent) throw new Error("There is no folder with that id.");
      const moduleId = args.moduleId ?? parent?.moduleId ?? host.context().moduleId ?? undefined;
      const id = `folder-${crypto.randomUUID()}`;
      return change("write", `Created the folder ${name}`, `Create the folder ${quote(name)}${parent ? ` in ${quote(parent.name)}` : ""}.`,
        () => writeOperation(async permit => {
          assertWritable(permit);
          await call("save_file_folder_item", { item: { kind: "folder", id, name, parent_id: parent?.id ?? null, module_id: moduleId, sort_order: 0, deleted: false } });
          await queryClient.invalidateQueries({ queryKey: documentsKey });
          return { id };
        }), { adds: name });
    }),
  tool("move_to_folder", "Move a file into a folder, or to the top level of Files when folderId is empty. It stays in its module.",
    { documentId: text(), folderId: text() }, ["documentId"], async args => {
      const document = await documentOf(args.documentId);
      const { folders, locations } = await folderLayout();
      const folder = args.folderId ? folders.find(item => item.id === args.folderId) : undefined;
      if (args.folderId && !folder) throw new Error("There is no folder with that id.");
      if ((locations.get(document.id) ?? null) === (folder?.id ?? null)) throw new Error("The file is already there.");
      return change("write", `Moved ${document.name}`, `Move ${quote(document.name)} ${folder ? `into ${quote(folder.name)}` : "to the top level of Files"}.`,
        () => writeOperation(async permit => {
          assertWritable(permit);
          const saved = (await call<FileFolderItem[]>("file_folder_items")).find(item => item.id === document.id);
          await call("save_file_folder_item", { item: { kind: "placement", id: document.id, folder_id: folder?.id ?? null, sort_order: saved?.sort_order ?? 0 } });
          await queryClient.invalidateQueries({ queryKey: documentsKey });
          return "Moved.";
        }), { diff: { removes: folders.find(item => item.id === locations.get(document.id))?.name ?? "Files", adds: folder?.name ?? "Files" },
          target: { documentId: document.id } });
    }),
  tool("read_file", "Read a file's text. PDFs come page by page. query returns only the places that mention it.",
    { documentId: text(), page: number("first PDF page"), offset: number("first character, other files"), query: text() }, ["documentId"], async args => {
      const document = await documentOf(args.documentId);
      return read(`Read ${document.name}`, () => readFile(document, args));
    }),
  tool("create_file", "Create a module file. For Word and slides, fill the blank template with read_file_source and edit_file.",
    { moduleId: text(), name: text(), kind: choice(["markdown", "docx", "pptx"]), markdown: text("initial Markdown only") },
    ["name", "kind"], async (args, host) => {
      const module = await moduleOf(args, host);
      return change("write", `Created ${args.name}`, `Create ${args.name} (${args.kind}) in ${module.name}`,
        () => createFile(module.id, args.kind, args.name, args.markdown),
        { adds: args.markdown || args.name, target: result => ({ documentId: result.documentId }) });
    }),
  tool("read_file_source", "Read editable Markdown or Office XML for a module file. Returns contentId and editable parts (slides in display order, then notes). Defaults to the first part.",
    { documentId: text(), part: text(), offset: number("character offset") }, ["documentId"], async args => {
      const file = await documentOf(args.documentId);
      return read(`Read ${file.name}`, async () => {
        const { source, contentId, parts, part } = await fileSource(file, args.part);
        const offset = args.offset ?? 0;
        const end = offset + PAGE_CHARS;
        return { contentId, parts, part, source: source.slice(offset, end), nextOffset: end < source.length ? end : null };
      });
    }),
  tool("edit_file", "Replace one exact unique source span in a module Markdown file or Word/slide XML part. Use read_file_source first. Preserve unrelated XML and escape text. Omit before to rewrite the whole part or Markdown file.",
    { documentId: text(), contentId: text(), part: text(), before: text(), after: text() },
    ["documentId", "contentId", "after"], async args => {
      const file = await documentOf(args.documentId);
      const { source, encode, part } = await fileSource(file, args.part, args.contentId);
      const before = args.before ?? source;
      const at = source.indexOf(before);
      if (at < 0 || at !== source.lastIndexOf(before)) throw new Error("Give an exact, unique span from read_file_source.");
      const next = source.slice(0, at) + args.after + source.slice(at + before.length);
      if (next === source) throw new Error("The file already contains that text.");
      const bytes = await encode(next);
      const paragraph = file.kind === "docx" ? "</w:p>" : "</a:p>";
      const oldText = part && xmlText(source, paragraph);
      const newText = part && xmlText(next, paragraph);
      const diff = oldText !== newText ? { removes: oldText, adds: newText } : undefined;
      return change(before ? "delete" : "write", `Edited ${file.name}`, `Edit ${file.name}${part ? " (" + part + ")" : ""}`,
        () => saveFile(file, args.contentId, bytes),
        { removes: before, adds: args.after, diff, target: { documentId: file.id } });
    }),
  tool("arrange_slides", "Change a module presentation using contentId from read_file_source. Slide numbers start at 1. Add or duplicate after slide. For move, to is the final slide number.",
    { documentId: text(), contentId: text(), action: choice(["add", "duplicate", "move", "delete"]), slide: number(), to: number() },
    ["documentId", "contentId", "action", "slide"], async args => {
      const file = await documentOf(args.documentId);
      const bytes = await arrangeSlides(file, args.contentId, args.action, args.slide, args.to);
      const action = args.action === "add" ? "Add a slide after" : args.action === "move" ? "Move" : args.action === "duplicate" ? "Duplicate" : "Delete";
      const label = `${action} slide ${args.slide}${args.action === "move" ? " to " + args.to : ""} in ${file.name}`;
      return change(args.action === "delete" ? "delete" : "write", label, label,
        () => saveFile(file, args.contentId, bytes), { target: { documentId: file.id } });
    }),
  tool("rename_file", "Rename a file.", { documentId: text(), name: text() }, ["documentId", "name"], async args => {
    const document = await documentOf(args.documentId);
    return change("delete", `Renamed ${document.name}`, "Rename a file", async () => {
      await renameDocument({ id: document.id, name: args.name });
      await queryClient.invalidateQueries({ queryKey: documentsKey });
      return "Renamed.";
    }, { removes: document.name, adds: args.name, target: { documentId: document.id } });
  }),
  tool("move_file", "Move a file before or after another file, into that file's folder and module.",
    { documentId: text(), targetId: text(), after: flag() }, ["documentId", "targetId"], async args => {
      const document = await documentOf(args.documentId), target = await documentOf(args.targetId);
      const to = document.moduleId === target.moduleId ? "" : ` to ${target.moduleName ?? "Files"},`;
      return change("write", `Moved ${document.name}`, `Move ${quote(document.name)}${to} ${args.after ? "after" : "before"} ${quote(target.name)}.`,
        () => writeOperation(async permit => {
          assertWritable(permit);
          const items = await call<FileFolderItem[]>("file_folder_items");
          const { locations } = fileFolderLayout(items, await listDocuments());
          const folderId = locations.get(target.id) ?? null;
          if (document.moduleId !== target.moduleId) {
            // The command the Files view uses; it refuses when moving between modules is off.
            await call("place_documents", { ids: [document.id], target: { moduleId: target.moduleId, folderId, anchor: target.id, after: !!args.after } });
          } else {
            await moveDocument({ id: document.id, targetId: target.id, after: !!args.after });
            if ((locations.get(document.id) ?? null) !== folderId) {
              const saved = items.find(item => item.id === document.id);
              await call("save_file_folder_item", { item: { kind: "placement", id: document.id, folder_id: folderId, sort_order: saved?.sort_order ?? 0 } });
            }
          }
          await queryClient.invalidateQueries({ queryKey: documentsKey });
          return "Moved.";
        }), { target: { documentId: document.id } });
    }),
  tool("delete_file", "Delete a file.", { documentId: text() }, ["documentId"], async args => {
    const document = await documentOf(args.documentId);
    return change("delete", `Deleted ${document.name}`, `Delete a file${document.moduleName ? ` from ${document.moduleName}` : ""}`, async () => {
      await deleteDocument({ id: document.id });
      await queryClient.invalidateQueries({ queryKey: documentsKey });
      return "Deleted.";
    }, { removes: document.name });
  }),

  tool("list_todos", "The user's todos.", { done: flag("include finished"), offset: number() }, [], async args =>
    read("Read todos", async () => {
      const todos = await call<{ id: string; title: string; module_id?: string; due_on?: string; completed_at?: number; deleted: boolean }[]>("todos");
      return page(todos.filter(todo => !todo.deleted && (args.done || !todo.completed_at))
        .map(todo => ({ id: todo.id, title: todo.title, moduleId: todo.module_id, dueOn: todo.due_on, done: !!todo.completed_at })), args.offset);
    })),
  tool("add_todo", "Add a todo.", { title: text(), moduleId: text(), dueOn: text("YYYY-MM-DD") }, ["title"], async args => {
    checkDate(args.dueOn);
    return change("write", "Added a todo", `Add the todo ${quote(args.title)}${args.dueOn ? ` due ${args.dueOn}` : ""}.`, async () =>
      ({ id: addTodo({ title: args.title, moduleId: args.moduleId, dueOn: args.dueOn }).id }), { adds: args.title, target: { todos: true } });
  }),
  tool("edit_todo", "Change, finish or delete a todo.", { id: text(), title: text(), dueOn: text("YYYY-MM-DD, or empty to clear"), done: flag(), delete: flag() }, ["id"], async args => {
    checkDate(args.dueOn);
    await queryClient.ensureQueryData(todosQuery);
    const todo = latestTodo(args.id);
    if (!todo) throw new Error("There is no todo with that id.");
    // A new title or date over an old one loses the old one.
    const retitled = args.title !== undefined && args.title !== todo.title;
    const redated = args.dueOn !== undefined && !!todo.dueOn && args.dueOn !== todo.dueOn;
    const kind = args.delete || retitled || redated ? "delete" : "write";
    const removes = [args.delete || retitled ? todo.title : "", redated ? `Due ${todo.dueOn}` : ""].filter(Boolean).join("\n");
    const completion = args.done === undefined || args.delete ? undefined : args.done ? "Completed" : "Open";
    const adds = args.delete ? "" : [retitled ? args.title : "", redated && args.dueOn ? `Due ${args.dueOn}` : ""].filter(Boolean).join("\n");
    return change(kind, args.delete ? "Deleted a todo" : "Updated a todo", `${args.delete ? "Delete" : "Change"} a todo`, async () => {
      if (args.delete) deleteTodo(todo.id);
      else {
        if (args.title !== undefined || args.dueOn !== undefined) updateTodo(todo.id, { ...args.title !== undefined && { title: args.title }, ...args.dueOn !== undefined && { dueOn: args.dueOn || undefined } });
        if (args.done !== undefined) completeTodo(todo.id, args.done);
      }
      return "Done.";
    }, { removes: removes || undefined, adds: adds || (args.delete ? undefined : args.title),
      diff: completion ? { removes: [removes, todo.completedAt ? "Completed" : "Open"].filter(Boolean).join("\n"), adds: [adds, completion].filter(Boolean).join("\n") } : undefined, target: { todos: true } });
  }),

  tool("open", "Show the user something: a module's note (headingRef jumps to a section), a file (page) or a question.",
    { moduleId: text(), headingRef: text(), documentId: text(), page: number(), questionId: text() }, [], async (args, host) => {
      const name = args.documentId ? (await documentOf(args.documentId)).name : (await moduleOf(args, host)).name;
      return read(`Opened ${name}`, async () => {
        await host.open({ ...args, moduleId: args.documentId ? args.moduleId : args.moduleId ?? host.context().moduleId });
        return "Shown.";
      });
    }),
];
