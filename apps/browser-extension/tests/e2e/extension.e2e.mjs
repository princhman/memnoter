// Loads the built extension into Chromium, saves a page to the mock bridge and
// opens the captured snapshot with the network off.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync, crc32 } from "node:zlib";
import { chromium } from "playwright";
import { createMockBridge } from "../../scripts/mock-bridge.mjs";
import { PORTS } from "../../src/bridge.ts";

function png(r, g, b) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.from([0, 0, 0, 40, 0, 0, 0, 40, 8, 2, 0, 0, 0]);
  const row = Buffer.from([0, ...Array(40).fill([r, g, b]).flat()]);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array(40).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}

const serve = async (routes) => {
  const server = createServer((request, response) => {
    const route = routes[request.url.split("?")[0]];
    if (!route) return response.writeHead(404).end();
    response.writeHead(200, { "Content-Type": route[0] }).end(route[1]);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
};

// A second origin without CORS headers: only the extension may read it.
const cdn = await serve({ "/green.png": ["image/png", png(0, 160, 0)], "/blue.png": ["image/png", png(0, 0, 200)] });
const cdnUrl = `http://localhost:${cdn.address().port}`;
const paragraph = "Spacing reviews over days keeps a memory alive far longer than one long sitting does. ".repeat(6);
const site = await serve({
  "/": [
    "text/html; charset=utf-8",
    `<!DOCTYPE html><html lang="en"><head><title>Spacing works | Test Journal</title>
<meta name="citation_title" content="Spacing works"><meta name="citation_author" content="Ebbinghaus, Hermann">
<meta name="citation_journal_title" content="Test Journal"><meta name="citation_date" content="1885/01/02">
<link rel="stylesheet" href="/style.css"><style id="runtime"></style></head>
<body onload="window.ran=1"><article><h1>Spacing works</h1><p class="styled">${paragraph}</p><p>${paragraph}</p>
<img id="far" src="${cdnUrl}/green.png" alt="far"><img id="lazy" data-src="/red.png" alt="lazy">
<a id="bad" href="javascript:alert(1)">bad</a><a href="#end" onclick="steal()">end</a></article>
<div id="bg"></div><div id="host"></div><canvas id="canvas" width="20" height="20"></canvas>
<input id="secret" type="password" value="hunter2"><input id="typed">
<iframe src="/frame"></iframe><noscript>no script</noscript>
<script>
document.getElementById("runtime").sheet.insertRule(".styled { letter-spacing: 3px }");
document.getElementById("typed").value = "typed by me";
const root = document.getElementById("host").attachShadow({ mode: "open" });
root.innerHTML = "<style>b { color: rgb(1, 2, 3) }</style><b>in the shadow</b>";
canvas.getContext("2d").fillRect(0, 0, 20, 20);
const added = document.createElement("p"); added.id = "rendered"; added.textContent = "added by script";
document.querySelector("article").append(added);
</script></body></html>`,
  ],
  "/style.css": [
    "text/css",
    `@import url("/more.css") screen; /* url(/nothing.png) */
#bg { width: 40px; height: 40px; background-image: url(${cdnUrl}/blue.png) }
.styled { color: rgb(200, 0, 0) }`,
  ],
  "/more.css": ["text/css", "h1 { color: rgb(0, 100, 0) }"],
  "/red.png": ["image/png", png(200, 0, 0)],
  "/frame": ["text/html", "frame"],
});
const pageUrl = `http://127.0.0.1:${site.address().port}/`;

const mock = createMockBridge({ token: "secret" });
let port;
for (const candidate of PORTS) {
  mock.server.listen(candidate, "127.0.0.1");
  port = await once(mock.server, "listening").then(() => candidate, () => null);
  if (port) break;
}

const extension = fileURLToPath(new URL("../../dist", import.meta.url));
const profile = await mkdtemp(join(tmpdir(), "memnoter-extension-"));
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
after(async () => {
  await context.close();
  await Promise.all([rm(profile, { recursive: true }), ...[cdn, site, mock.server].map((server) => server.close())]);
});

test("references and saves a page separately, and the snapshot renders offline", async () => {
  assert.ok(port, "no bridge port is free");
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  const article = await context.newPage();
  await article.goto(pageUrl);
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({ url: "http://127.0.0.1/*" })).find((tab) => tab.url === url).id, pageUrl);

  await article.locator(".styled").selectText();
  const popup = await context.newPage();
  const errors = [];
  popup.on("pageerror", (error) => errors.push(error.message));
  await popup.goto(`chrome-extension://${id}/popup.html?tabId=${tabId}`);
  await popup.fill("#token", "secret");
  await popup.click("text=Connect");
  await popup.locator("#reference:enabled").waitFor();
  assert.equal(await popup.textContent("#summary"), "Spacing works, Ebbinghaus");
  await popup.click("#edit");
  assert.equal(await popup.inputValue('[name="title"]'), "Spacing works");
  assert.equal(await popup.inputValue('[name="author"]'), "Ebbinghaus, Hermann");
  await popup.fill('[name="volume"]', "7");
  await popup.selectOption("#group", "g2");
  assert.match(await popup.textContent("#quote"), /^Spacing reviews over days/);
  await popup.click("#reference");
  await popup.locator("#result", { hasText: "Added the selection to “Spacing works” in Machine Learning." }).waitFor();
  await popup.locator("#copy-status", { hasText: "Page copy saved." }).waitFor();
  // Referencing again captures nothing; "Update copy" does.
  await popup.click("#reference");
  await popup.locator("#copy-status", { hasText: "Page copy already saved." }).waitFor();
  await popup.locator("#update-copy").click();
  await popup.locator("#copy-status", { hasText: "Page copy saved." }).waitFor();
  await popup.click("#save-page");
  await popup.locator("#copy-status", { hasText: "Page saved." }).waitFor().catch(async (error) => {
    console.log("RESULT", await popup.textContent("#result"));
    throw error;
  });
  assert.deepEqual(errors, []);
  assert.equal(mock.references[0].groupId, "g2");
  assert.equal(mock.references[0].csl.volume, "7");
  assert.match(mock.references[0].text, /^Spacing reviews over days/);
  assert.match(mock.references[0].snapshotHtml, /Spacing works/);

  const [{ snapshotHtml, readerHtml, title, url, csl }] = mock.pages;
  assert.equal(csl.volume, "7");
  assert.equal(title, "Spacing works");
  assert.equal(url, pageUrl);
  assert.doesNotMatch(snapshotHtml, /<script|<iframe|<noscript|\sonload=|\sonclick=|javascript:|hunter2|steal\(/i);
  assert.match(readerHtml, /Spacing reviews over days/);
  assert.match(readerHtml, /src="data:image\/png/);
  assert.doesNotMatch(readerHtml, /<script|<iframe|\son\w+=/i);

  // The snapshot alone, from disk semantics: nothing else may be requested.
  const offline = await chromium.launch({ channel: "chromium" });
  try {
    const reader = await offline.newContext({ offline: true });
    const page = await reader.newPage();
    const requests = [];
    page.on("request", (request) => !request.url().startsWith("data:") && requests.push(request.url()));
    await page.setContent(snapshotHtml, { waitUntil: "load" });
    const seen = await page.evaluate(() => {
      const style = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
      const host = document.querySelector("#host").shadowRoot;
      return {
        heading: style("h1", "color"),
        paragraph: style(".styled", "color"),
        spacing: style(".styled", "letterSpacing"),
        background: style("#bg", "backgroundImage").slice(0, 27),
        images: [...document.images].map((image) => image.naturalWidth > 0),
        shadow: getComputedStyle(host.querySelector("b")).color,
        rendered: document.querySelector("#rendered").textContent,
        typed: document.querySelector("#typed").value,
      };
    });
    assert.deepEqual(seen, {
      heading: "rgb(0, 100, 0)",
      paragraph: "rgb(200, 0, 0)",
      spacing: "3px",
      background: 'url("data:image/png;base64,',
      images: [true, true, true],
      shadow: "rgb(1, 2, 3)",
      rendered: "added by script",
      typed: "typed by me",
    });
    assert.deepEqual(requests, []);
  } finally {
    await offline.close();
  }
});

test("the bubble references and highlights a selection, and stays out of fields", async () => {
  const article = await context.newPage();
  await article.goto(`${pageUrl}?bubble`);
  const bubble = article.locator("memnoter-bubble");
  // Off until switched on in the popup.
  await article.locator(".styled").selectText();
  await article.locator(".styled").dispatchEvent("mouseup");
  await article.waitForTimeout(300);
  assert.equal(await bubble.count(), 0);
  const worker = context.serviceWorkers()[0];
  await worker.evaluate(() => chrome.storage.local.set({ bubble: true }));
  await article.locator("#typed").selectText();
  await article.locator("#typed").dispatchEvent("mouseup");
  await article.waitForTimeout(300);
  assert.equal(await bubble.count(), 0);

  // The shadow root is closed, so press the buttons where they are.
  const press = async (offset) => {
    await article.locator("#typed").blur();
    await article.locator(".styled").selectText();
    await article.locator(".styled").dispatchEvent("mouseup");
    await bubble.waitFor({ state: "attached" });
    const rect = await article.evaluate(() => {
      const rects = getSelection().getRangeAt(0).getClientRects();
      return rects[rects.length - 1].toJSON();
    });
    await article.waitForTimeout(100);
    await article.mouse.click(rect.right + offset, rect.bottom + 24);
  };
  const before = mock.references.length;
  await press(-40);
  await until(() => mock.references.length > before && mock.references.at(-1).snapshotHtml);
  // The bubble and its mark style are ours, not part of the saved page.
  assert.doesNotMatch(mock.references.at(-1).snapshotHtml, /memnoter-bubble|::highlight\(memnoter\)/);
  assert.match(mock.references.at(-1).text, /^Spacing reviews over days/);
  assert.equal(await article.evaluate(() => CSS.highlights.get("memnoter").size), 1);
});

async function until(done) {
  for (let tries = 0; !done(); tries++) {
    assert.ok(tries < 200, "timed out");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
