import { Readability } from "@mozilla/readability";
import type { Capture } from "../types.ts";
import { inlineCss } from "./css.ts";
import { Resources, resolveUrl, type Loader } from "./resources.ts";
import { cleanElement, type Context } from "./sanitize.ts";

// The snapshot may load nothing but what it carries.
const CSP = "default-src 'none'; style-src 'unsafe-inline' data:; img-src data:; font-src data:; media-src data:";

type ShadowHost = Element & { shadowRoot: ShadowRoot | null };

function shadowRootOf(element: Element): ShadowRoot | null {
  const open = (element as ShadowHost).shadowRoot;
  if (open) return open;
  const dom = globalThis.chrome?.dom as { openOrClosedShadowRoot?: (element: HTMLElement) => ShadowRoot | null } | undefined;
  if (!dom?.openOrClosedShadowRoot || !(element instanceof HTMLElement)) return null;
  // User-agent roots (inputs, video) are not the page's own content.
  return element.localName.includes("-") || /^(div|span|section|article|main|aside|header|footer|nav|p)$/.test(element.localName)
    ? dom.openOrClosedShadowRoot(element)
    : null;
}

function rulesText(sheet: CSSStyleSheet) {
  return [...sheet.cssRules].map((rule) => rule.cssText).join("\n");
}

/** The CSS a `<style>` or stylesheet link applies now. */
async function sheetText(owner: Element & { sheet?: CSSStyleSheet | null }, context: Context): Promise<[string, string]> {
  const sheet = owner.sheet;
  if (owner.localName === "link") {
    const url = resolveUrl(owner.getAttribute("href") ?? "", context.base);
    const text = url ? await context.resources.text(url) : null;
    if (text !== null) return [text, url!];
    try {
      return [sheet ? rulesText(sheet) : "", url ?? context.base];
    } catch {
      return ["", context.base];
    }
  }
  const written = owner.textContent ?? "";
  if (sheet) {
    try {
      // Scripts that call insertRule leave the element's text behind.
      const parsed = new CSSStyleSheet();
      parsed.replaceSync(written);
      const imports = written.match(/@import\b/g)?.length ?? 0;
      if (sheet.cssRules.length - imports > parsed.cssRules.length) return [rulesText(sheet), context.base];
    } catch {
      // Keep the written text.
    }
  }
  return [written, context.base];
}

function styleElement(out: Document, css: string, media?: string | null) {
  const style = out.createElement("style");
  if (media) style.setAttribute("media", media);
  // "</style" inside a string would end the element early.
  style.textContent = css.replace(/<\/(style)/gi, "<\\/$1");
  return style;
}

async function adoptedStyles(sheets: readonly CSSStyleSheet[], context: Context, out: Document) {
  return Promise.all(
    sheets.filter((sheet) => !sheet.disabled).map(async (sheet) =>
      styleElement(out, await inlineCss(rulesText(sheet), context.base, context.resources, context.used), sheet.media.mediaText),
    ),
  );
}

/** Copy what the reader sees but the markup does not hold. */
function copyState(live: Element, copy: Element) {
  if (live instanceof HTMLInputElement) {
    const secret = live.type === "password" || live.type === "hidden" || live.type === "file" || /^cc-|one-time-code|password/.test(live.autocomplete);
    if (secret) copy.removeAttribute("value");
    else if (live.type === "checkbox" || live.type === "radio") copy.toggleAttribute("checked", live.checked);
    else copy.setAttribute("value", live.value);
  } else if (live instanceof HTMLTextAreaElement) {
    copy.textContent = live.value;
  } else if (live instanceof HTMLOptionElement) {
    copy.toggleAttribute("selected", live.selected);
  } else if (live instanceof HTMLImageElement) {
    // The image the browser chose, or the one a lazy loader is still holding.
    const held = live.getAttribute("data-src") ?? live.getAttribute("data-lazy-src") ?? live.getAttribute("data-original");
    const current = live.currentSrc || live.src;
    const placeholder = !current || (current.startsWith("data:") && current.length < 2000);
    const source = placeholder && held ? held : current;
    if (source) copy.setAttribute("src", source);
  }
}

function cloneNode(live: Node, out: Document, context: Context, pending: Promise<unknown>[]): Node | null {
  if (live.nodeType === Node.TEXT_NODE) return out.createTextNode(live.textContent ?? "");
  if (live.nodeType !== Node.ELEMENT_NODE) return null;
  const element = live as Element;
  const tag = element.localName;
  // The selection bubble is ours, not part of the page.
  if (tag === "memnoter-bubble" || element.hasAttribute("data-memnoter")) return null;

  if (tag === "style" || (tag === "link" && /(^|\s)stylesheet(\s|$)/i.test(element.getAttribute("rel") ?? ""))) {
    const owner = element as Element & { sheet?: CSSStyleSheet | null; disabled?: boolean };
    if (owner.sheet?.disabled || owner.disabled || /alternate/i.test(element.getAttribute("rel") ?? "")) return null;
    const style = styleElement(out, "", element.getAttribute("media"));
    pending.push(
      sheetText(owner, context)
        .then(([css, base]) => inlineCss(css, base, context.resources, context.used))
        .then((css) => (style.textContent = css.replace(/<\/(style)/gi, "<\\/$1"))),
    );
    return style;
  }
  if (tag === "template") return null;
  if (element instanceof HTMLCanvasElement) {
    try {
      const image = out.createElement("img");
      for (const { name, value } of element.attributes) if (!name.startsWith("on")) image.setAttribute(name, value);
      image.setAttribute("src", element.toDataURL());
      image.setAttribute("width", String(element.clientWidth || element.width));
      image.setAttribute("height", String(element.clientHeight || element.height));
      return image;
    } catch {
      // A canvas holding another site's pixels cannot be read.
    }
  }

  const copy = out.importNode(element, false) as Element;
  copyState(element, copy);
  if (!cleanElement(copy, context, pending)) return null;

  const root = shadowRootOf(element);
  if (root) {
    const template = out.createElement("template");
    template.setAttribute("shadowrootmode", "open");
    for (const child of root.childNodes) {
      const cloned = cloneNode(child, out, context, pending);
      if (cloned) template.content.append(cloned);
    }
    pending.push(adoptedStyles(root.adoptedStyleSheets, context, out).then((styles) => template.content.append(...styles)));
    copy.append(template);
  }
  if (tag !== "textarea") {
    for (const child of element.childNodes) {
      const cloned = cloneNode(child, out, context, pending);
      if (cloned) copy.append(cloned);
    }
  }
  return copy;
}

/** `<use href="sprite.svg#icon">` cannot point at a data URL, so copy the icons in. */
async function inlineSprites(out: Document, context: Context) {
  const sprites = new Map<string, Promise<Document | null>>();
  const added = new Set<string>();
  let holder: Element | undefined;
  for (const use of out.querySelectorAll("use")) {
    const name = use.hasAttribute("href") ? "href" : "xlink:href";
    const value = use.getAttribute(name);
    if (!value || value.startsWith("#")) continue;
    const url = resolveUrl(value, context.base);
    const [file, id] = (url ?? "").split("#");
    use.removeAttribute(name);
    if (!file || !id) continue;
    let sprite = sprites.get(file);
    if (!sprite) {
      sprite = context.resources.text(file).then((text) => text === null ? null : new DOMParser().parseFromString(text, "image/svg+xml"));
      sprites.set(file, sprite);
    }
    const symbol = (await sprite)?.getElementById(id);
    if (!symbol) continue;
    if (!added.has(id)) {
      added.add(id);
      if (!holder) {
        holder = out.createElementNS("http://www.w3.org/2000/svg", "svg");
        holder.setAttribute("style", "display:none");
        out.body.append(holder);
      }
      const copy = out.importNode(symbol, true);
      for (const node of [copy, ...copy.querySelectorAll("*")]) cleanElement(node, context, []);
      copy.querySelectorAll("script, foreignObject").forEach((node) => node.remove());
      holder.append(copy);
    }
    use.setAttribute(name, `#${id}`);
  }
}

async function settle() {
  const deadline = new Promise((resolve) => setTimeout(resolve, 4000));
  if (document.readyState !== "complete") {
    await Promise.race([new Promise((resolve) => addEventListener("load", resolve, { once: true })), deadline]);
  }
  await Promise.race([document.fonts.ready, deadline]);
}

export async function snapshot(context: Context): Promise<string> {
  const out = document.implementation.createHTMLDocument("");
  const pending: Promise<unknown>[] = [];
  const root = cloneNode(document.documentElement, out, context, pending) as HTMLElement;
  out.replaceChild(root, out.documentElement);
  // Waiting adds nothing to `pending` once the walk is done.
  await Promise.all(pending);
  await inlineSprites(out, context);

  let head = root.querySelector("head");
  if (!head) head = root.insertBefore(out.createElement("head"), root.firstChild);
  const meta = (name: string, value: string) => {
    const element = out.createElement("meta");
    element.setAttribute(name, value);
    return element;
  };
  const charset = out.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = meta("content", CSP);
  policy.setAttribute("http-equiv", "Content-Security-Policy");
  const source = meta("content", location.href);
  source.setAttribute("name", "memnoter:source");
  head.prepend(charset, policy, source);
  head.append(...(await adoptedStyles(document.adoptedStyleSheets, context, out)));

  const doctype = document.doctype ? `<!DOCTYPE ${document.doctype.name}>\n` : "";
  return doctype + root.outerHTML;
}

export async function reader(context: Context): Promise<{ readerHtml: string; byline: string }> {
  const copy = document.cloneNode(true) as Document;
  const live = document.querySelectorAll("img");
  copy.querySelectorAll("img").forEach((image, index) => live[index] && copyState(live[index], image));
  const article = new Readability(copy).parse();
  if (!article?.content) return { readerHtml: "", byline: "" };
  const holder = new DOMParser().parseFromString(article.content, "text/html");
  const pending: Promise<unknown>[] = [];
  for (const element of holder.body.querySelectorAll("*")) {
    if (element.localName === "style" || element.localName === "link" || !cleanElement(element, context, pending)) element.remove();
  }
  await Promise.all(pending);
  return { readerHtml: holder.body.innerHTML, byline: article.byline?.replace(/\s+/g, " ").trim() ?? "" };
}

export async function capture(load: Loader, maxResourceBytes: number): Promise<Capture> {
  await settle();
  const resources = new Resources(load, maxResourceBytes);
  const used = new Set<number>();
  for (const char of document.documentElement.textContent ?? "") used.add(char.codePointAt(0)!);
  for (const char of [...used]) {
    const text = String.fromCodePoint(char);
    used.add(text.toUpperCase().codePointAt(0)!);
    used.add(text.toLowerCase().codePointAt(0)!);
  }
  const context: Context = { base: document.baseURI, resources, used };
  const [snapshotHtml, article] = await Promise.all([snapshot(context), reader(context)]);
  return { snapshotHtml, ...article, missing: resources.missing };
}
