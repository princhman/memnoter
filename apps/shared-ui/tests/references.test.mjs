import assert from "node:assert/strict";
import test from "node:test";
import { createCitationFormatter, fromCrossref, parseBibtex, parseDoi, toBibtex } from "../src/lib/references/index.ts";

const paper = {
  id: "a", type: "article-journal", title: "Deep learning", "container-title": "Nature",
  author: [{ family: "LeCun", given: "Yann" }, { family: "Bengio", given: "Yoshua" }, { family: "Hinton", given: "Geoffrey" }],
  issued: { "date-parts": [[2015, 5, 27]] }, volume: "521", issue: "7553", page: "436-444", DOI: "10.1038/nature14539",
};
const book = { id: "b", type: "book", title: "Thinking, fast and slow", author: [{ family: "Kahneman", given: "Daniel" }],
  issued: { "date-parts": [[2011]] }, publisher: "Farrar, Straus and Giroux" };
const chapter = { id: "c", type: "chapter", title: "Heuristics", "container-title": "Judgment", page: "3-20", publisher: "Cambridge",
  author: [{ family: "Tversky", given: "Amos" }, { family: "Kahneman", given: "Daniel" }],
  editor: [{ family: "Slovic", given: "Paul" }], issued: { "date-parts": [[1982]] } };
const web = { id: "d", type: "webpage", title: "Spaced repetition", "container-title": "Memnoter", URL: "https://memnoter.com",
  author: [{ literal: "World Health Organization" }], issued: { "date-parts": [[2024, 3, 5]] } };

test("APA 7 entries are formatted and ordered by author", () => {
  const entries = createCitationFormatter([paper, book, chapter, web]).bibliography();
  assert.deepEqual(entries.map(entry => entry.text), [
    "Kahneman, D. (2011). Thinking, fast and slow. Farrar, Straus and Giroux.",
    "LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature, 521(7553), 436–444. https://doi.org/10.1038/nature14539",
    "Tversky, A., & Kahneman, D. (1982). Heuristics. In P. Slovic (Ed.), Judgment (pp. 3–20). Cambridge.",
    "World Health Organization. (2024, March 5). Spaced repetition. Memnoter. https://memnoter.com",
  ]);
  assert.match(entries[1].html, /<i>Nature<\/i>, <i>521<\/i>\(7553\)/);
});

test("in-text citations shorten, merge and tell works apart", () => {
  const second = { ...book, id: "e", title: "Another" };
  const formatter = createCitationFormatter([paper, book, chapter, second, { id: "f", type: "book", title: "No one" }]);
  assert.equal(formatter.cite([{ id: "a", locator: "438" }]), "(LeCun et al., 2015, p. 438)");
  assert.equal(formatter.cite([{ id: "c" }], { narrative: true }), "Tversky and Kahneman (1982)");
  assert.equal(formatter.cite([{ id: "b" }, { id: "e" }]), "(Kahneman, 2011a, 2011b)");
  assert.equal(formatter.cite([{ id: "f" }, { id: "missing" }]), "(No one, n.d.)");
  assert.equal(formatter.label("a"), "LeCun et al., 2015");
});

test("BibTeX reads braces, accents, strings and names, and survives a round trip", () => {
  const [entry] = parseBibtex(String.raw`@string{n = "Nature"}
    @article{muller2024,
      title = {{Deep} nets \& {G}\"odel},
      author = {M{\"u}ller, Anna and Ludwig van Beethoven and {World Health Organization}},
      journal = n, year = 2024, month = mar, pages = {1--9}, doi = {10.1/a_b}
    }`);
  assert.equal(entry.citationKey, "muller2024");
  assert.equal(entry.csl.title, "Deep nets & Gödel");
  assert.deepEqual(entry.csl.author, [
    { family: "Müller", given: "Anna" }, { family: "van Beethoven", given: "Ludwig" }, { literal: "World Health Organization" },
  ]);
  assert.deepEqual(entry.csl.issued, { "date-parts": [[2024, 3]] });
  assert.equal(entry.csl["container-title"], "Nature");
  assert.equal(entry.csl.page, "1-9");
  assert.deepEqual(parseBibtex(toBibtex([entry])), [entry]);
  assert.throws(() => parseBibtex("@book{x, title={a}"), /closing brace/);
  assert.throws(() => parseBibtex("not bibtex"), /No BibTeX/);
});

test("DOIs are read from links and Crossref records lose their bookkeeping", () => {
  assert.equal(parseDoi(" https://doi.org/10.1038/nature14539 "), "10.1038/nature14539");
  assert.equal(parseDoi("nature14539"), undefined);
  assert.deepEqual(fromCrossref({
    type: "journal-article", title: "A <i>thing</i> &amp; more", "container-title": [], reference: [{}], source: "Crossref",
    author: [{ family: "Lee", given: "Bo", affiliation: [] }, { name: "ACME" }], issued: { "date-parts": [[2020]] },
  }), {
    type: "article-journal", title: "A thing & more", author: [{ family: "Lee", given: "Bo" }, { literal: "ACME" }],
    issued: { "date-parts": [[2020]] },
  });
});

test("each style writes the same paper its way", () => {
  const written = style => {
    const formatter = createCitationFormatter([paper], style);
    return [formatter.cite([{ id: "a", locator: "438" }]), formatter.bibliography()[0].text];
  };
  const doi = "https://doi.org/10.1038/nature14539";
  assert.deepEqual(written("mla"), ["(LeCun et al. 438)",
    `LeCun, Yann, et al. “Deep learning.” Nature, vol. 521, no. 7553, 2015, pp. 436–444. ${doi}.`]);
  assert.deepEqual(written("chicago"), ["(LeCun et al. 2015, 438)",
    `LeCun, Yann, Yoshua Bengio, and Geoffrey Hinton. 2015. “Deep learning.” Nature 521 (7553): 436–444. ${doi}.`]);
  assert.deepEqual(written("harvard"), ["(LeCun, Bengio and Hinton, 2015, p. 438)",
    `LeCun, Y., Bengio, Y. and Hinton, G. (2015) ‘Deep learning’, Nature, 521(7553), pp. 436–444. Available at: ${doi}`]);
  assert.deepEqual(written("ieee"), ["[1, p. 438]",
    "[1] Y. LeCun, Y. Bengio, and G. Hinton, “Deep learning,” Nature, vol. 521, no. 7553, pp. 436–444, May 2015, doi: 10.1038/nature14539."]);
  assert.deepEqual(written("vancouver"), ["(1, p. 438)",
    "1. LeCun Y, Bengio Y, Hinton G. Deep learning. Nature. 2015 May 27;521(7553):436-444. doi: 10.1038/nature14539"]);
});

test("numbered styles follow the order works are first cited", () => {
  // The order given, or the items' own order.
  for (const formatter of [createCitationFormatter([paper, book], { style: "ieee", order: ["b", "a"] }),
    createCitationFormatter([book, paper], "ieee")]) {
    assert.equal(formatter.cite([{ id: "a" }, { id: "b" }]), "[1], [2]");
    assert.equal(formatter.cite([{ id: "a" }], { narrative: true }), "LeCun et al. [2]");
    assert.deepEqual(formatter.bibliography().map(entry => entry.id), ["b", "a"]);
  }
});

test("a preprint names where it is posted in every style", () => {
  const preprint = { id: "p", type: "article", title: "Attention", publisher: "arXiv",
    author: [{ family: "Vaswani", given: "Ashish" }], issued: { "date-parts": [[2017]] } };
  for (const style of ["apa", "mla", "chicago", "harvard", "ieee", "vancouver"]) {
    assert.match(createCitationFormatter([preprint], style).bibliography()[0].text, /arXiv/, style);
  }
});

test("an undated or web source says when it was read, as each style asks", () => {
  const page = { id: "w", type: "webpage", title: "The illustrated transformer", author: [{ family: "Alammar", given: "Jay" }],
    URL: "https://jalammar.github.io/x/", accessed: { "date-parts": [[2026, 12, 24]] } };
  const entry = style => createCitationFormatter([page], style).bibliography()[0].text;
  assert.match(entry("apa"), /\(n\.d\.\).*Retrieved December 24, 2026, from https:/);
  assert.match(entry("mla"), /Accessed 24 Dec\. 2026\./);
  assert.match(entry("chicago"), /n\.d\..*Accessed December 24, 2026\./);
  assert.match(entry("harvard"), /Available at: \S+ \(Accessed: 24 December 2026\)\./);
  assert.match(entry("ieee"), /Accessed: Dec\. 24, 2026\. \[Online\]/);
  assert.match(entry("vancouver"), /\[cited 2026 Dec 24\]\. Available from:/);
  // A dated journal paper with a DOI needs none.
  assert.doesNotMatch(createCitationFormatter([{ ...paper, accessed: page.accessed }]).bibliography()[0].text, /Retrieved/);
});
