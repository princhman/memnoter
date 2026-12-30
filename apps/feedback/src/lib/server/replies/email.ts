// Turns a Linear comment into an email. Everything is escaped, raw HTML stays
// text, and nothing that only the team can open goes out.
import { marked, type Token, type Tokens } from "marked";
import { isLinearUpload, Unsendable, type Attachment } from "./files";

export { Unsendable };

export interface Email {
  to: string;
  from: { email: string; name: string };
  replyTo: string;
  subject: string;
  text: string;
  html: string;
  attachments?: Attachment[];
  headers?: Record<string, string>;
}

// linear.app pages that anyone can open. Every other path is inside a workspace.
const PUBLIC_PAGES = new Set(["", "changelog", "developers", "docs", "download", "features", "pricing", "privacy", "security"]);

const escape = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

type Target = { kind: "link"; href: string } | { kind: "mention"; name: string } | { kind: "text" };

function target(href: string): Target {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { kind: "text" };
  }
  if (url.protocol === "mailto:") return { kind: "link", href: url.href };
  if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "text" };
  const host = url.hostname.replace(/\.$/, "");
  if (host !== "linear.app" && !host.endsWith(".linear.app")) return { kind: "link", href: url.href };
  const path = url.pathname.split("/").filter(Boolean);
  if (path[1] === "profiles" && path[2]) return { kind: "mention", name: decodeURIComponent(path[2]) };
  if (host === "linear.app" && PUBLIC_PAGES.has(path[0] ?? "")) return { kind: "link", href: url.href };
  throw new Unsendable("Not sent: it links to something in Linear that they can't open.");
}

interface Output {
  text: string;
  html: string;
}

const join = (parts: Output[], between = { text: "", html: "" }): Output => ({
  text: parts.map((part) => part.text).join(between.text),
  html: parts.map((part) => part.html).join(between.html),
});

const plain = (text: string): Output => ({ text, html: escape(text).replace(/\n/g, "<br>") });

const wrap = (tag: string, inner: Output, text = inner.text): Output => ({ text, html: `<${tag}>${inner.html}</${tag}>` });

const prefixed = (text: string, first: string, rest: string) =>
  text.split("\n").map((line, index) => (index ? rest : first) + line).join("\n");

// The files fetched for the comment being rendered, or null when they are listed
// elsewhere. Rendering never awaits, so one comment cannot see another's.
let attached: Map<string, Attachment> | null = new Map();

function upload(href: string): Output {
  if (!attached) return { text: "", html: "" };
  const file = attached.get(href);
  if (!file) throw new Unsendable("Not sent: a file in it could not be attached.");
  const name = escape(file.filename);
  return {
    text: `[attached: ${file.filename}]`,
    html: file.contentId
      ? `<img src="cid:${file.contentId}" alt="${name}" style="max-width:100%;height:auto">`
      : `<em>[attached: ${name}]</em>`,
  };
}

function link(href: string, label: Output): Output {
  if (isLinearUpload(href)) return upload(href);
  const found = target(href);
  if (found.kind === "text") return label;
  if (found.kind === "mention") {
    const name = label.text.includes("/profiles/") ? found.name : label.text.replace(/^@/, "");
    return plain(name);
  }
  const bare = label.text === found.href || `mailto:${label.text}` === found.href || label.text === href;
  return {
    text: bare ? label.text : `${label.text} (${found.href})`,
    html: `<a href="${escape(found.href)}">${label.html}</a>`,
  };
}

function inline(tokens: Token[] | undefined): Output {
  return join(
    (tokens ?? []).map((token): Output => {
      switch (token.type) {
        case "strong":
        case "em":
        case "del":
          return wrap(token.type, inline(token.tokens));
        case "codespan":
          return wrap("code", plain(token.text));
        case "br":
          return { text: "\n", html: "<br>" };
        case "link":
          return link(token.href, inline(token.tokens));
        case "image":
          return link(token.href, plain(token.text || "image"));
        case "checkbox":
          return plain(token.checked ? "[x] " : "[ ] ");
        case "text":
          return token.tokens ? inline(token.tokens) : plain(token.text);
        case "escape":
          return plain(token.text);
        default:
          return plain(token.raw);
      }
    }),
  );
}

function block(token: Token): Output | null {
  switch (token.type) {
    case "space":
    case "def":
      return null;
    case "paragraph":
      return wrap("p", inline(token.tokens));
    case "heading": {
      const inner = inline(token.tokens);
      return { text: inner.text, html: `<p><strong>${inner.html}</strong></p>` };
    }
    case "code":
      return { text: prefixed(token.text, "    ", "    "), html: `<pre style="white-space:pre-wrap">${escape(token.text)}</pre>` };
    case "blockquote": {
      const inner = blocks((token as Tokens.Blockquote).tokens);
      return { text: prefixed(inner.text, "> ", "> "), html: `<blockquote style="${QUOTE}">${inner.html}</blockquote>` };
    }
    case "hr":
      return { text: "---", html: "<hr>" };
    case "list": {
      const list = token as Tokens.List;
      const start = Number(list.start || 1);
      const items = list.items.map((item, index) => {
        const inner = blocks(item.tokens, !list.loose);
        const marker = list.ordered ? `${start + index}. ` : "- ";
        return { text: prefixed(inner.text, marker, " ".repeat(marker.length)), html: `<li>${inner.html}</li>` };
      });
      const inner = join(items, { text: "\n", html: "" });
      const open = list.ordered ? `<ol${start === 1 ? "" : ` start="${start}"`}>` : "<ul>";
      return { text: inner.text, html: `${open}${inner.html}${list.ordered ? "</ol>" : "</ul>"}` };
    }
    case "table": {
      const table = token as Tokens.Table;
      const rows = [table.header, ...table.rows].map((row) => join(row.map((cell) => inline(cell.tokens)), { text: " | ", html: "<br>" }));
      return join(rows.map((row) => ({ text: row.text, html: `<p>${row.html}</p>` })), { text: "\n", html: "" });
    }
    case "html":
      return wrap("p", plain(token.raw.trim()));
    default:
      return inline([token]);
  }
}

function blocks(tokens: Token[], tight = false): Output {
  const parts = tokens.flatMap((token) => {
    // Inside a tight list item, text is not a paragraph of its own.
    if (tight && (token.type === "text" || token.type === "paragraph")) return [inline(token.tokens)];
    return block(token) ?? [];
  });
  return join(parts, { text: tight ? "\n" : "\n\n", html: "" });
}

const QUOTE = "margin:0;padding:0 0 0 12px;border-left:3px solid #d4d4d8;color:#63636b";

// Only unmistakable openings and closings, so nobody is greeted twice. A miss
// costs a repeated "Hi", so anything unclear gets both.
const GREETING = /^(hi|hello|hey|dear|good (morning|afternoon|evening)|greetings)(?=$|[\s,!.:])/i;
const CLOSING = /^(best( wishes| regards)?|kind regards|warm regards|regards|all the best|many thanks|thank you|thanks|cheers|sincerely)\s*(?<rest>.*)$/i;
const NAMES = /^[,!.]?\s*(\p{Lu}[\p{L}'’.-]*( \p{Lu}[\p{L}'’.-]*){0,2})?$/u;

const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);

export const hasGreeting = (text: string) => GREETING.test(lines(text)[0] ?? "");

export function hasSignoff(text: string, author: string) {
  const last = lines(text).slice(-3);
  // Their own name on the last line is a signature.
  if (author && last.at(-1)?.replace(/^[-–\u2014]\s*/, "").toLowerCase() === author.toLowerCase()) return true;
  return last.some((line, index) => {
    const rest = CLOSING.exec(line)?.groups?.rest;
    if (rest === undefined || !NAMES.test(rest)) return false;
    // Anything after the closing line may only be a name.
    return last.slice(index + 1).every((after) => after.length <= 40 && NAMES.test(after));
  });
}

/** The author's first name, or nothing when Linear only has an address. */
export function firstName(name: string) {
  const [first = ""] = name.trim().split(/\s+/);
  return first.includes("@") ? "" : Array.from(first).slice(0, 40).join("");
}

/** A short piece of what they wrote, for context. */
export function excerpt(text: string, characters = 400, lines = 8) {
  const all = text.replaceAll("\u200B", "").trim().split("\n");
  const kept = all.slice(0, lines).join("\n");
  const points = Array.from(kept);
  const cut = points.slice(0, characters).join("").trimEnd();
  return points.length > characters || all.length > lines ? `${cut}…` : cut;
}

export interface Letter {
  /** What they wrote, and the line introducing it. */
  intro: string;
  quote: string;
  greeting: string;
  signoff: string;
  author: string;
  brand: string;
}

const lex = (markdown: string) => marked.lexer(markdown, { gfm: true, breaks: true });

/** The Linear files a comment shows or links to. Links anywhere else are only links. */
export function linkedUploads(markdown: string) {
  const found = new Map<string, string>();
  marked.walkTokens(lex(markdown), (token) => {
    if ((token.type !== "link" && token.type !== "image") || !isLinearUpload(token.href)) return;
    const label = token.text && token.text !== token.href ? token.text : (token.href.split(/[?#]/)[0].split("/").pop() ?? "");
    if (!found.has(token.href)) found.set(token.href, label);
  });
  return [...found].map(([url, name]) => ({ url, name }));
}

// Anything that still points at a private file would reach them as a dead link.
function refusePrivate(reply: Output) {
  if (/uploads\.linear\.app/i.test(reply.text + reply.html)) {
    throw new Unsendable("Not sent: a file in it could not be attached.");
  }
}

/** What a comment says, without its files. Throws Unsendable for what may not reach them. */
export function replyText(markdown: string) {
  attached = null;
  try {
    const reply = blocks(lex(markdown));
    refusePrivate(reply);
    return reply.text.replace(/\n{3,}/g, "\n\n").trim();
  } finally {
    attached = new Map();
  }
}

/** The reply first, between a greeting and a sign-off, then what it answers. Throws Unsendable. */
export function renderReply(markdown: string, letter: Letter, files = new Map<string, Attachment>()) {
  attached = files;
  let reply: Output;
  try {
    reply = blocks(lex(markdown));
  } finally {
    attached = new Map();
  }
  if (!reply.text.trim()) throw new Unsendable("Not sent: there is no text to send.");
  refusePrivate(reply);
  const closing = [letter.signoff, letter.author, letter.brand].filter(Boolean).join("\n");
  const parts = [
    hasGreeting(reply.text) ? null : wrap("p", plain(letter.greeting)),
    { text: reply.text.trim(), html: reply.html },
    hasSignoff(reply.text, letter.author) ? null : wrap("p", plain(closing)),
  ].filter((part) => part !== null);
  const body = join(parts, { text: "\n\n", html: "" });

  const quote = excerpt(letter.quote);
  const text = [body.text, quote ? `${letter.intro}\n${prefixed(quote, "> ", "> ")}` : null]
    .filter(Boolean)
    .join("\n\n");
  const quoted = quote
    ? `<p style="margin-top:28px;color:#63636b">${escape(letter.intro)}</p>` +
      `<blockquote style="${QUOTE};white-space:pre-wrap">${escape(quote)}</blockquote>`
    : "";
  const html =
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>' +
    '<body style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',sans-serif;font-size:15px;line-height:1.5;overflow-wrap:anywhere">' +
    `${body.html}${quoted}</body></html>`;
  return { text, html };
}
