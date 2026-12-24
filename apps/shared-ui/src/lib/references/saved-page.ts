/** A saved page document: the snapshot, with the reader copy in a trailing comment. */

const TRAILER = "<!--memnoter-page:";
/** Matches HOST in the desktop app's saved_page_links.rs. */
export const LINK_HOST = "link.memnoter.invalid";
/** Nothing in a saved page may load from anywhere but the page itself. */
export const PAGE_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:";

export type SavedPage = { snapshotHtml: string; readerHtml: string; title: string; byline: string; url: string };

export function parseSavedPage(file: string): SavedPage {
  const at = file.lastIndexOf(TRAILER);
  const end = file.lastIndexOf("-->");
  if (at < 0 || end < at) return { snapshotHtml: file, readerHtml: "", title: "", byline: "", url: "" };
  const extra = JSON.parse(file.slice(at + TRAILER.length, end)) as Omit<SavedPage, "snapshotHtml">;
  return { ...extra, snapshotHtml: file.slice(0, at) };
}

/** Where a link in the page should go: null drops it. */
export function linkTarget(href: string, pageUrl: string, systemBrowser: boolean): string | null {
  if (href.startsWith("#")) return href;
  let url: URL;
  try { url = new URL(href, pageUrl || undefined); } catch { return null; }
  if (url.hash && url.href.slice(0, -url.hash.length) === pageUrl.split("#")[0]) return url.hash;
  if (!["http:", "https:", "mailto:"].includes(url.protocol)) return null;
  return systemBrowser ? `https://${LINK_HOST}/?to=${encodeURIComponent(url.href)}` : url.href;
}

function rewriteLinks(root: ParentNode, pageUrl: string, systemBrowser: boolean) {
  // Text shows before a long page's pictures are decoded.
  for (const image of root.querySelectorAll("img")) {
    image.setAttribute("loading", "lazy");
    image.setAttribute("decoding", "async");
  }
  for (const link of root.querySelectorAll("a, area")) {
    for (const name of ["href", "xlink:href"]) {
      const href = link.getAttribute(name);
      if (href === null) continue;
      const target = linkTarget(href.trim(), pageUrl, systemBrowser);
      if (target === null) link.removeAttribute(name);
      else link.setAttribute(name, target);
    }
    link.removeAttribute("ping");
    link.removeAttribute("download");
    link.removeAttribute("target");
    if (!systemBrowser && !link.getAttribute("href")?.startsWith("#")) {
      link.setAttribute("target", "_blank");
      link.setAttribute("rel", "noopener noreferrer");
    }
  }
  // Shadow roots are still templates here.
  for (const template of root.querySelectorAll("template")) rewriteLinks(template.content, pageUrl, systemBrowser);
}

/** The document for a sandboxed frame: our policy first, links rewritten. */
export function frameDocument(html: string, pageUrl: string, systemBrowser: boolean): string {
  // Parsing alone runs nothing and loads nothing.
  const page = new DOMParser().parseFromString(html, "text/html");
  for (const element of page.querySelectorAll("base, meta[http-equiv=refresh i]")) element.remove();
  rewriteLinks(page, pageUrl, systemBrowser);
  const policy = page.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = PAGE_CSP;
  // Keeps "#section" links inside the frame instead of the app's address.
  const base = page.createElement("base");
  base.href = "about:srcdoc";
  const charset = page.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  page.head.prepend(charset, policy, base);
  const marks = page.createElement("style");
  marks.textContent = "::highlight(memnoter) { background-color: rgb(92 72 230 / 22%); }";
  page.head.append(marks);
  return `<!DOCTYPE html>${page.documentElement.outerHTML}`;
}

const escapeHtml = (text: string) => text.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export type ReaderColours = { background: string; foreground: string; muted: string; link: string };

/** The reader copy set like a note: one centred column in the app's colours. */
export function readerDocument(page: SavedPage, colours: ReaderColours): string {
  const source = page.url && `<p class="source"><a href="${escapeHtml(page.url)}">${escapeHtml(page.url)}</a></p>`;
  return `<!DOCTYPE html><html><head><style>
:root { color-scheme: light dark; }
html { background: ${colours.background}; color: ${colours.foreground}; }
body { max-width: 760px; margin: 0 auto; padding: 2rem 1.5rem 4rem; font: 16px/1.65 "Inter Variable", Inter, system-ui, sans-serif; overflow-wrap: break-word; }
h1, h2, h3, h4 { line-height: 1.3; margin: 1.6em 0 0.6em; }
h1 { font-size: 1.875rem; margin-top: 0; }
a { color: ${colours.link}; }
img, svg, video { max-width: 100%; height: auto; }
pre { overflow-x: auto; }
table { border-collapse: collapse; display: block; overflow-x: auto; }
td, th { padding: 0.3em 0.7em; text-align: start; vertical-align: top; }
blockquote { margin-inline: 0; padding-inline-start: 1rem; color: ${colours.muted}; }
figure { margin-inline: 0; }
figcaption, .byline, .source { color: ${colours.muted}; font-size: 0.875rem; margin-block: 0.25rem; }
</style></head><body>
<h1>${escapeHtml(page.title)}</h1>${page.byline ? `<p class="byline">${escapeHtml(page.byline)}</p>` : ""}${source || ""}
<article>${page.readerHtml}</article></body></html>`;
}
