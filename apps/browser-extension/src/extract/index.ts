import type { CslItem } from "../types.ts";
import { coins, dublinCore, fallback, highwire, jsonLd, type Partial_ } from "./sources.ts";
import { findDoi, today } from "./values.ts";

export interface Extraction {
  csl: CslItem;
  /**
   * Where the DOI came from. "stated" means the page names it as its own;
   * "body" means it was only seen in the text and needs a title match.
   */
  doiSource?: "stated" | "body";
}

function cleanUrl(value: string) {
  const url = new URL(value);
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(key)) url.searchParams.delete(key);
  }
  url.hash = "";
  return url.href;
}

function pageUrl(doc: Document, location: string) {
  const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href");
  if (canonical) {
    try {
      const url = new URL(canonical, location);
      // Some sites point every page's canonical at the home page.
      if (/^https?:$/.test(url.protocol) && (url.pathname !== "/" || new URL(location).pathname === "/")) return cleanUrl(url.href);
    } catch {
      // Not a URL.
    }
  }
  return cleanUrl(location);
}

/** The one DOI the page's text shows, if there is exactly one. */
function bodyDoi(doc: Document) {
  const found = new Set<string>();
  for (const link of doc.querySelectorAll('a[href*="doi.org/10."]')) {
    const doi = findDoi(link.getAttribute("href"));
    if (doi) found.add(doi.toLowerCase());
  }
  for (const match of (doc.body?.textContent ?? "").matchAll(/\bdoi:?\s*(10\.\d{4,9}\/[^\s"<>]+)/gi)) {
    const doi = findDoi(match[1]);
    if (doi) found.add(doi.toLowerCase());
  }
  return found.size === 1 ? [...found][0] : undefined;
}

const present = (value: unknown) => value !== undefined && value !== "" && !(Array.isArray(value) && !value.length);

export function extract(doc: Document, location: string, now = new Date()): Extraction {
  const sources: Partial_[] = [highwire(doc), dublinCore(doc), jsonLd(doc), coins(doc), fallback(doc, location)];
  const merged: Record<string, unknown> = {};
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) {
      if (present(value) && !present(merged[key])) merged[key] = value;
    }
  }
  const csl = { type: "webpage", ...merged } as CslItem;
  csl.URL = pageUrl(doc, location);
  csl.accessed = today(now);

  let doiSource: Extraction["doiSource"] = csl.DOI ? "stated" : undefined;
  if (!csl.DOI) {
    csl.DOI = findDoi(new URL(location).pathname) ?? findDoi(new URL(location).searchParams.get("doi") ?? "");
    if (csl.DOI) doiSource = "stated";
    else if ((csl.DOI = bodyDoi(doc))) doiSource = "body";
  }
  // A site name is not the journal of a paper.
  if (["article-journal", "paper-conference", "book", "thesis", "article"].includes(csl.type)) {
    const stated = sources.slice(0, -1).some((source) => source["container-title"]);
    if (!stated) delete csl["container-title"];
  }
  csl.id = csl.DOI ?? csl.URL;
  return { csl, doiSource };
}
