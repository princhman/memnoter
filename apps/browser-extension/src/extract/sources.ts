// One function per metadata source. Each returns only what that source states.
import type { CslItem, CslName } from "../types.ts";
import { clean, findDoi, parseByline, parseDate, parseName } from "./values.ts";

export type Partial_ = Partial<CslItem>;

function metaMap(doc: Document): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const meta of doc.querySelectorAll("meta")) {
    const key = (meta.getAttribute("name") ?? meta.getAttribute("property") ?? meta.getAttribute("itemprop"))?.toLowerCase();
    const value = clean(meta.getAttribute("content"));
    if (!key || !value) continue;
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  }
  return map;
}

const first = (meta: Map<string, string[]>, ...keys: string[]) => {
  for (const key of keys) {
    const value = meta.get(key)?.[0];
    if (value) return value;
  }
  return undefined;
};

const names = (values: string[]) => values.map((value) => parseName(value)).filter((name): name is CslName => !!name);

function pages(from?: string, to?: string) {
  return from && to && from !== to ? `${from}-${to}` : from;
}

/** Highwire Press `citation_*` tags, as used by journals, arXiv and PubMed. */
export function highwire(doc: Document): Partial_ {
  const meta = metaMap(doc);
  if (![...meta.keys()].some((key) => key.startsWith("citation_"))) return {};
  let authors = meta.get("citation_author") ?? [];
  if (!authors.length) authors = (first(meta, "citation_authors") ?? "").split(";").filter((part) => part.trim());
  const journal = first(meta, "citation_journal_title");
  const conference = first(meta, "citation_conference_title", "citation_conference");
  const book = first(meta, "citation_inbook_title", "citation_book_title");
  const arxiv = first(meta, "citation_arxiv_id");
  const thesis = first(meta, "citation_dissertation_institution");
  const isbn = first(meta, "citation_isbn");
  const type = journal
    ? "article-journal"
    : conference
      ? "paper-conference"
      : thesis
        ? "thesis"
        : book
          ? "chapter"
          : arxiv
            ? "article"
            : first(meta, "citation_technical_report_institution")
              ? "report"
              : isbn
                ? "book"
                : undefined;
  return {
    type,
    title: first(meta, "citation_title"),
    author: names(authors),
    issued: parseDate(first(meta, "citation_publication_date", "citation_date", "citation_cover_date", "citation_online_date", "citation_year")),
    "container-title": journal ?? conference ?? book,
    publisher: first(meta, "citation_publisher", "citation_dissertation_institution", "citation_technical_report_institution") ?? (arxiv ? "arXiv" : undefined),
    volume: first(meta, "citation_volume"),
    issue: first(meta, "citation_issue"),
    page: pages(first(meta, "citation_firstpage"), first(meta, "citation_lastpage")),
    number: arxiv ? `arXiv:${arxiv}` : undefined,
    DOI: findDoi(first(meta, "citation_doi")) ?? (arxiv ? `10.48550/arXiv.${arxiv.replace(/v\d+$/, "")}` : undefined),
    ISBN: isbn,
    ISSN: first(meta, "citation_issn"),
    abstract: first(meta, "citation_abstract"),
    language: first(meta, "citation_language"),
  };
}

export function dublinCore(doc: Document): Partial_ {
  const meta = metaMap(doc);
  const dc = (...terms: string[]) => first(meta, ...terms.flatMap((term) => [`dc.${term}`, `dcterms.${term}`, `prism.${term}`]));
  const creators = [...(meta.get("dc.creator") ?? []), ...(meta.get("dcterms.creator") ?? [])];
  const journal = first(meta, "prism.publicationname");
  return {
    type: journal ? "article-journal" : undefined,
    title: dc("title"),
    author: names(creators),
    issued: parseDate(dc("date", "issued", "publicationdate", "created")),
    "container-title": journal,
    publisher: dc("publisher"),
    volume: first(meta, "prism.volume"),
    issue: first(meta, "prism.number"),
    page: pages(first(meta, "prism.startingpage"), first(meta, "prism.endingpage")),
    DOI: findDoi(dc("identifier", "doi")),
    ISSN: first(meta, "prism.issn"),
  };
}

const LD_TYPES: Record<string, string> = {
  ScholarlyArticle: "article-journal",
  MedicalScholarlyArticle: "article-journal",
  NewsArticle: "article-newspaper",
  ReportageNewsArticle: "article-newspaper",
  AnalysisNewsArticle: "article-newspaper",
  OpinionNewsArticle: "article-newspaper",
  BlogPosting: "post-weblog",
  Book: "book",
  Chapter: "chapter",
  Report: "report",
  Thesis: "thesis",
  TechArticle: "webpage",
  Article: "webpage",
};

type Node_ = Record<string, unknown>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value == null ? [] : [value]);

/** Some sites put a description in `headline`; the tab title tells which is the name. */
function ldTitle(node: Node_, pageTitle: string) {
  const headline = clean(node.headline);
  const name = clean(node.name);
  if (headline && name && !pageTitle.includes(headline) && pageTitle.includes(name)) return name;
  return headline ?? name;
}

export function jsonLd(doc: Document): Partial_ {
  const nodes: Node_[] = [];
  const byId = new Map<string, Node_>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 4 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach((item) => visit(item, depth));
    const node = value as Node_;
    if (node["@type"]) nodes.push(node);
    if (typeof node["@id"] === "string" && Object.keys(node).length > 1) byId.set(node["@id"], node);
    visit(node["@graph"], depth + 1);
    visit(node.mainEntity, depth + 1);
  };
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      visit(JSON.parse(script.textContent ?? ""), 0);
    } catch {
      // Sites ship broken JSON-LD often enough; the other sources still apply.
    }
  }
  const resolve = (value: unknown): Node_ | string | undefined => {
    if (typeof value === "string") return value;
    if (!value || typeof value !== "object") return undefined;
    const node = value as Node_;
    return (typeof node["@id"] === "string" && byId.get(node["@id"])) || node;
  };
  const nameOf = (value: unknown) => {
    const node = resolve(value);
    return typeof node === "string" ? clean(node) : clean(node?.name);
  };
  const typeOf = (node: Node_) => list(node["@type"]).map(String).find((type) => type in LD_TYPES);
  // The most specific type wins over a generic Article wrapper.
  const node = nodes
    .filter((item) => typeOf(item))
    .sort((a, b) => Number(typeOf(a) === "Article") - Number(typeOf(b) === "Article"))[0];
  if (!node) return {};

  const author = list(node.author ?? node.creator).flatMap((value) => {
    const person = resolve(value);
    if (typeof person === "string") return parseByline(person);
    if (!person) return [];
    const family = clean(person.familyName);
    if (family) return [{ family, given: clean(person.givenName) }];
    const name = clean(person.name);
    const organisation = list(person["@type"]).some((type) => /Organization$/.test(String(type)));
    const parsed = name ? parseName(name, organisation) : undefined;
    return parsed ? [parsed] : [];
  });

  // isPartOf chains Issue, Volume and Periodical.
  let container: string | undefined;
  let volume = clean(node.volumeNumber);
  let issue = clean(node.issueNumber);
  let issn: string | undefined;
  let part = resolve(list(node.isPartOf)[0]);
  for (let depth = 0; depth < 4 && part && typeof part !== "string"; depth++) {
    volume ??= clean(part.volumeNumber);
    issue ??= clean(part.issueNumber);
    const types = list(part["@type"]).map(String);
    if (types.some((type) => /Periodical|Book|Journal|Newspaper/.test(type))) {
      container = clean(part.name);
      issn = clean(list(part.issn)[0]);
    }
    part = resolve(list(part.isPartOf)[0]);
  }

  const doi = [node.doi, ...list(node.identifier), ...list(node.sameAs), node["@id"]]
    .map((value) => findDoi(typeof value === "object" && value ? (value as Node_).value : value))
    .find(Boolean);
  const type = LD_TYPES[typeOf(node)!];
  return {
    type,
    title: ldTitle(node, doc.title),
    author,
    issued: parseDate(node.datePublished ?? node.dateCreated),
    "container-title": container ?? (type === "article-newspaper" || type === "post-weblog" ? nameOf(node.publisher) : undefined),
    publisher: nameOf(node.publisher),
    volume,
    issue,
    page: pages(clean(node.pageStart), clean(node.pageEnd)) ?? clean(node.pagination),
    DOI: doi,
    ISBN: clean(list(node.isbn)[0]),
    ISSN: issn,
    abstract: clean(node.abstract),
    language: clean(node.inLanguage),
  };
}

export function coins(doc: Document): Partial_ {
  const spans = doc.querySelectorAll("span.Z3988[title]");
  // Several spans describe the works a page cites, not the page itself.
  if (spans.length !== 1) return {};
  const data = new URLSearchParams(spans[0].getAttribute("title") ?? "");
  const get = (key: string) => clean(data.get(key));
  const format = get("rft_val_fmt") ?? "";
  const journal = get("rft.jtitle");
  const chapter = get("rft.genre") === "bookitem";
  let author = names(data.getAll("rft.au"));
  const family = get("rft.aulast");
  if (family) {
    const lead = { family, given: get("rft.aufirst") };
    author = [lead, ...author.filter((name) => name.family !== family)];
  }
  const id = data.getAll("rft_id");
  return {
    type: format.includes("journal") ? "article-journal" : format.includes("book") ? (chapter ? "chapter" : "book") : undefined,
    title: get("rft.atitle") ?? get("rft.btitle") ?? get("rft.title"),
    author,
    issued: parseDate(get("rft.date")),
    "container-title": journal ?? (chapter ? get("rft.btitle") : undefined),
    publisher: get("rft.pub"),
    volume: get("rft.volume"),
    issue: get("rft.issue"),
    page: get("rft.pages") ?? pages(get("rft.spage"), get("rft.epage")),
    DOI: id.map((value) => (value.startsWith("info:doi/") ? findDoi(value) : undefined)).find(Boolean),
    ISBN: get("rft.isbn"),
    ISSN: get("rft.issn"),
  };
}

/** Title, site, author and date from what every web page tends to carry. */
export function fallback(doc: Document, url: string): Partial_ {
  const meta = metaMap(doc);
  const site = first(meta, "og:site_name", "application-name") ?? new URL(url).hostname.replace(/^www\./, "");
  let title = first(meta, "og:title", "twitter:title");
  if (!title) {
    title = clean(doc.title);
    const heading = clean(doc.querySelector("h1")?.textContent);
    // "Post title | Site name": prefer the heading it starts with.
    if (title && heading && title.startsWith(heading)) title = heading;
    else title = title?.replace(new RegExp(`\\s+[|\\u2013\\u2014-]\\s+${site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"), "");
  }
  let author = (meta.get("author") ?? meta.get("article:author") ?? meta.get("parsely-author") ?? []).flatMap(parseByline);
  if (!author.length) {
    const byline = doc.querySelector('[rel~="author"], [itemprop="author"] [itemprop="name"], .byline-name, .author-name');
    author = parseByline(byline?.textContent ?? "").slice(0, 5);
  }
  const published =
    first(meta, "article:published_time", "datepublished", "date", "parsely-pub-date", "pubdate") ??
    doc.querySelector("article time[datetime], time[datetime][pubdate], time[itemprop='datePublished']")?.getAttribute("datetime") ??
    doc.querySelector("article time[datetime], main time[datetime]")?.getAttribute("datetime");
  return {
    title,
    author,
    issued: parseDate(published),
    "container-title": site,
    language: clean(doc.documentElement.getAttribute("lang")),
    abstract: first(meta, "og:description", "description"),
  };
}
