import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { enrich } from "../src/extract/crossref.ts";
import { extract } from "../src/extract/index.ts";
import { parseByline, parseDate, parseName } from "../src/extract/values.ts";

const NOW = new Date(2026, 11, 23);
const page = (html, url) => extract(new JSDOM(html).window.document, url, NOW);
const fixture = (name, url) => page(readFileSync(new URL(`fixtures/${name}.html`, import.meta.url), "utf8"), url);
const never = () => assert.fail("Crossref must not be asked");
const crossref = (message) => {
  const asked = [];
  const fetcher = async (url) => {
    asked.push(url);
    return new Response(JSON.stringify({ message }));
  };
  return { asked, fetcher };
};
const date = (...parts) => ({ "date-parts": [parts] });

test("arXiv: Highwire tags make a preprint, without asking Crossref", async () => {
  const csl = await enrich(fixture("arxiv", "https://arxiv.org/abs/1706.03762"), never);
  assert.equal(csl.type, "article");
  assert.equal(csl.title, "Attention Is All You Need");
  assert.deepEqual(csl.author[2], { family: "Gomez", given: "Aidan N." });
  assert.deepEqual(csl.issued, date(2017, 6, 12));
  assert.deepEqual(csl.accessed, date(2026, 12, 23));
  assert.equal(csl.publisher, "arXiv");
  assert.equal(csl.DOI, "10.48550/arXiv.1706.03762");
  assert.equal(csl["container-title"], undefined);
});

test("PubMed: semicolon author list with initials, US date, pages", async () => {
  const csl = await enrich(fixture("pubmed", "https://pubmed.ncbi.nlm.nih.gov/33301246/"), never);
  assert.equal(csl.type, "article-journal");
  assert.deepEqual(csl.author, [
    { family: "Polack", given: "FP" },
    { family: "Thomas", given: "SJ" },
    { family: "Kitchin", given: "N" },
    { literal: "C4591001 Clinical Trial Group" },
  ]);
  assert.deepEqual(csl.issued, date(2020, 12, 31));
  assert.equal(csl.page, "2603-2615");
  assert.equal(csl.DOI, "10.1056/NEJMoa2034577");
});

test("journal page: Dublin Core and PRISM", async () => {
  const csl = await enrich(fixture("journal", "https://www.nature.com/articles/nature14539?utm_source=x"), never);
  assert.equal(csl.type, "article-journal");
  assert.equal(csl["container-title"], "Nature");
  assert.equal(csl.volume, "521");
  assert.equal(csl.issue, "7553");
  assert.equal(csl.page, "436-444");
  assert.equal(csl.ISSN, "1476-4687");
  assert.equal(csl.DOI, "10.1038/nature14539");
  assert.equal(csl.URL, "https://www.nature.com/articles/nature14539");
});

test("news: JSON-LD graph references, broken blocks skipped, profile URL is no author", () => {
  const { csl } = fixture("news", "https://news.example/science/2022/jul/12/telescope-images#top");
  assert.equal(csl.type, "article-newspaper");
  assert.deepEqual(csl.author, [{ family: "Rivers", given: "Sam" }, { family: "de Souza", given: "Ana" }]);
  assert.equal(csl["container-title"], "The Daily Example");
  assert.deepEqual(csl.issued, date(2022, 7, 12));
});

test("blog: fallback fields, and a cited paper's DOI does not take over", async () => {
  const extraction = fixture("blog", "https://robin.example/cherry-pick");
  const { asked, fetcher } = crossref({ title: ["Three-way merging of structured documents"], author: [{ family: "Other" }] });
  const csl = await enrich(extraction, fetcher);
  assert.equal(asked.length, 1);
  assert.equal(csl.type, "webpage");
  assert.equal(csl.title, "How cherry-pick works");
  assert.deepEqual(csl.author, [{ family: "Hart", given: "Robin" }]);
  assert.deepEqual(csl.issued, date(2023, 11, 10));
  assert.equal(csl["container-title"], "robin.example");
  assert.equal(csl.DOI, undefined);
});

test("a thin page whose DOI matches its title is filled from Crossref", async () => {
  const extraction = page(
    `<title>Retrieval practice produces more learning - Repository</title><body>doi: 10.1126/science.1199327.</body>`,
    "https://repo.example/item/4",
  );
  const { asked, fetcher } = crossref({
    type: "journal-article",
    title: ["Retrieval Practice Produces More Learning"],
    author: [{ family: "Karpicke", given: "Jeffrey D." }],
    issued: { "date-parts": [[2011, 2, 11]] },
    "container-title": ["Science"],
    volume: "331",
  });
  const csl = await enrich(extraction, fetcher);
  assert.deepEqual(asked, ["https://api.crossref.org/works/10.1126%2Fscience.1199327"]);
  assert.equal(csl.type, "article-journal");
  assert.equal(csl.title, "Retrieval Practice Produces More Learning");
  assert.equal(csl["container-title"], "Science");
  assert.deepEqual(csl.author, [{ family: "Karpicke", given: "Jeffrey D." }]);
});

test("Crossref being down leaves the page's own fields", async () => {
  const extraction = page("<title>Paper</title>", "https://journal.example/doi/10.1000/xyz123/full");
  const csl = await enrich(extraction, async () => {
    throw new Error("offline");
  });
  assert.equal(csl.DOI, "10.1000/xyz123");
  assert.equal(csl.title, "Paper");
});

test("COinS: one span describes the page, several describe what it cites", () => {
  const { csl } = fixture("coins", "https://library.example/record/9");
  assert.equal(csl.type, "book");
  assert.equal(csl.title, "The Design of Everyday Things");
  assert.deepEqual(csl.author, [{ family: "Norman", given: "Donald" }]);
  assert.equal(csl.ISBN, "9780465050659");
  assert.equal(csl.publisher, "Basic Books");
  const span = '<span class="Z3988" title="rft.atitle=Cited+work"></span>';
  assert.equal(page(`<title>Article</title>${span}${span}`, "https://wiki.example/a").csl.title, "Article");
});

test("a description in JSON-LD headline does not replace the page's name", () => {
  const ld = { "@type": "Article", name: "Spaced repetition", headline: "evidence-based learning technique" };
  const { csl } = page(`<title>Spaced repetition - Wiki</title><script type="application/ld+json">${JSON.stringify(ld)}</script>`, "https://w.example/s");
  assert.equal(csl.title, "Spaced repetition");
});

test("names, bylines and dates", () => {
  assert.deepEqual(parseName("Ludwig van Beethoven"), { family: "van Beethoven", given: "Ludwig" });
  assert.deepEqual(parseName("World Health Organization"), { literal: "World Health Organization" });
  assert.equal(parseByline("By Ann Lee, Bo Chan and Cy Dunn").length, 3);
  assert.deepEqual(parseDate("15 January 2024"), date(2024, 1, 15));
  assert.deepEqual(parseDate("Jan 5, 2024"), date(2024, 1, 5));
  assert.deepEqual(parseDate("2020 Dec 31"), date(2020, 12, 31));
  assert.deepEqual(parseDate("2015/05"), date(2015, 5));
  assert.equal(parseDate("yesterday"), undefined);
});
