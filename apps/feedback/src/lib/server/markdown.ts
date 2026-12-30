// Text from strangers goes to Linear as a quote that reads as they wrote it and
// does nothing else: no headings, lists, tables, links, images, HTML, mentions or
// embeds. A zero-width space opens each line, so nothing on it starts a block, and
// sits inside whatever Linear would recognise by sight. A backslash is added only
// where a character would otherwise be syntax.
const ZERO_WIDTH = "\u200B";
const LINE_BREAK = /\r\n?|[\n\u000b\u000c\u0085\u2028\u2029]/;
// A plain web address, left as it is so that it stays whole.
const ADDRESS = /(https?:\/\/[^\s<>[\]`"\\]+)/i;
const WORD = /[\p{L}\p{N}]/u;

/** `*`, `~` and `_`, unless they are spaced out or `_` sits inside a word. */
const emphasis = (text: string) =>
  text.replace(/[*~_]/g, (mark, at: number) => {
    const [before, after] = [text[at - 1] ?? " ", text[at + 1] ?? " "];
    if (/\s/.test(before) && /\s/.test(after)) return mark;
    if (mark === "_" && WORD.test(before) && WORD.test(after)) return mark;
    return `\\${mark}`;
  });

const plain = (text: string) =>
  emphasis(text.replace(/[\\`[<]/g, "\\$&"))
    .replace(/&(?=#?\w+;)/g, "\\&")
    // Not a mention.
    .replace(/(?<![\p{L}\p{N}._%+-])@(?=[\p{L}\p{N}_])/gu, `@${ZERO_WIDTH}`)
    // Not an issue identifier, which Linear turns into a link. Addresses keep theirs.
    .replace(/(?<![\p{L}\p{N}])([A-Za-z][A-Za-z0-9]{0,9})-(?=\d+(?![\d@]))/gu, `$1${ZERO_WIDTH}-`)
    // Nor anything in a workspace.
    .replace(/(linear)(\.app)/gi, `$1${ZERO_WIDTH}$2`);

const quoteLine = (line: string) =>
  line
    .split(ADDRESS)
    .map((part, index) => {
      if (!(index % 2)) return plain(part);
      return /linear\.app/i.test(part) ? plain(part.replace(":", `${ZERO_WIDTH}:`)) : part;
    })
    .join("");

export function quote(text: string) {
  return text
    .split(LINE_BREAK)
    .map((line) => (line ? `> ${ZERO_WIDTH}${quoteLine(line)}${/\s$/.test(line) ? ZERO_WIDTH : ""}` : ">"))
    .join("\n");
}

const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/** One quoted line as typed, allowing for how Linear may write it back. */
function typed(line: string) {
  return unescape(
    line
      .replace(/^> ?/, "")
      .replace(/ +$/, "")
      // A line break written as a backslash.
      .replace(/(?<!\\)((?:\\\\)*)\\$/, "$1")
      // A bare address made into a link to itself.
      .replace(/(?<!\\)<((?:https?|mailto):[^\s<>]+)>/g, "$1")
      .replace(/(?<!\\)\[((?:\\.|[^\]\\])*)\]\(<?([^()\s<>]*)>?\)/g, (whole, label: string, href: string) => {
        const shown = unescape(label).replaceAll(ZERO_WIDTH, "");
        return [shown, `mailto:${shown}`, `http://${shown}`].includes(href) ? label : whole;
      })
      .replaceAll(ZERO_WIDTH, ""),
  );
}

/** What someone typed, from the quote in a comment or request that holds it; or null. */
export function quotedText(body: string) {
  // Written before quotes were used: a code block holds the text as it is.
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```/m.exec(body);
  if (fenced) return fenced[1].replaceAll(ZERO_WIDTH, "");
  const quoted = /^>.*(?:\n>.*)*/m.exec(body.replace(/\r\n?/g, "\n"));
  return quoted ? quoted[0].split("\n").map(typed).join("\n") : null;
}

export function inlineCode(text: string) {
  const safe = text.replace(/[\u0000-\u001f\u007f`]+/g, " ").trim();
  return safe ? `\`${safe}\`` : "";
}

export function oneLine(text: string) {
  return text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ").trim();
}

export function issueTitle(message: string, limit = 80) {
  const line = oneLine(message.trim().split(/\r\n|\r|\n/)[0]);
  const characters = Array.from(line);
  if (characters.length <= limit) return line;
  const cut = characters.slice(0, limit + 1).join("");
  const space = cut.lastIndexOf(" ");
  return (space > limit / 2 ? cut.slice(0, space) : characters.slice(0, limit).join("")).trimEnd() + "…";
}

export const portalMarker = (brand: string) => `Submitted via ${brand}.`;

/** The reason a signed-in user typed, read back from a request this portal wrote. */
export function reasonFromBody(body: string) {
  const quoted = quotedText(body);
  if (quoted !== null) return quoted;
  // Nothing quoted: whatever stands ahead of the details, in the oldest requests the text itself.
  const metadata = body.search(/\*\*(Company|Email):\*\*|Email \(unverified\): |[_*]?Submitted via /);
  return body.slice(0, metadata === -1 ? body.length : metadata).trim();
}
