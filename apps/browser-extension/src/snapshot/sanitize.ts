import { inlineCss } from "./css.ts";
import { resolveUrl, type Resources } from "./resources.ts";

const REMOVED = new Set([
  "script", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "portal",
  "base", "source", "track", "audio",
]);

const URL_ATTRIBUTES = ["href", "xlink:href", "src", "action", "formaction", "data", "poster"];

export interface Context {
  base: string;
  resources: Resources;
  used: Set<number>;
}

/**
 * Remove everything that runs or reaches the network from one element, and
 * queue the inlining of what it shows. Returns false if the element must go.
 */
export function cleanElement(element: Element, context: Context, pending: Promise<unknown>[]): boolean {
  const tag = element.localName;
  const { base, resources, used } = context;
  if (REMOVED.has(tag)) return false;
  if (tag === "meta" && (element.hasAttribute("http-equiv") || element.hasAttribute("charset"))) return false;
  // SVG animation can write a script URL into a link after load.
  if (/^(animate|set)$/i.test(tag) && /href/i.test(element.getAttribute("attributeName") ?? "")) return false;

  const inline = (name: string, value: string | null) => {
    const url = value ? resolveUrl(value, base) : null;
    element.removeAttribute(name);
    if (url) pending.push(resources.dataUrl(url).then((data) => data && element.setAttribute(name, data)));
  };

  if (tag === "link") {
    if (!/(^|\s)icon(\s|$)/i.test(element.getAttribute("rel") ?? "")) return false;
    inline("href", element.getAttribute("href"));
  }

  for (const { name, value } of [...element.attributes]) {
    const lower = name.toLowerCase();
    if (lower.startsWith("on") || ["srcdoc", "ping", "nonce", "integrity", "crossorigin", "srcset", "sizes", "autofocus"].includes(lower)) {
      element.removeAttribute(name);
    } else if (URL_ATTRIBUTES.includes(lower) && /^\s*(javascript|vbscript):/i.test(value.replace(/[\u0000-\u001f]/g, ""))) {
      element.removeAttribute(name);
    }
  }

  if (tag === "a" || tag === "area") {
    const href = element.getAttribute("href");
    if (href && !href.startsWith("#")) {
      try {
        const url = new URL(href, base);
        const same = url.hash && url.href.split("#")[0] === base.split("#")[0];
        element.setAttribute("href", same ? url.hash : url.href);
      } catch {
        element.removeAttribute("href");
      }
    }
  } else if (tag === "img" || (tag === "input" && element.getAttribute("type") === "image")) {
    element.removeAttribute("loading");
    inline("src", element.getAttribute("src"));
  } else if (tag === "video") {
    element.removeAttribute("src");
    element.removeAttribute("autoplay");
    if (element.hasAttribute("poster")) inline("poster", element.getAttribute("poster"));
  } else if (tag === "image" || tag === "feImage") {
    const name = element.hasAttribute("href") ? "href" : "xlink:href";
    const value = element.getAttribute(name);
    if (value && !value.startsWith("#")) inline(name, value);
  }

  if (element.hasAttribute("background")) inline("background", element.getAttribute("background"));
  const style = element.getAttribute("style");
  if (style?.includes("url(")) {
    pending.push(inlineCss(style, base, resources, used).then((css) => element.setAttribute("style", css)));
  }
  return true;
}
