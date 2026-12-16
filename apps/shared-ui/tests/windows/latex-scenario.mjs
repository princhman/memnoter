// What a person does with a LaTeX document on Windows, through the app's own
// UI. latex-smoke.mjs runs it in the installed app.
import assert from 'node:assert/strict';

const compact = value => value.replace(/\s+/g, '');
const source = text => String.raw`\documentclass{article}
\usepackage{xcolor}
\begin{document}
\section{Opening}
\textcolor{red}{${text}}
\newpage
\section{Closing}
Last page text.
\end{document}`;
const TEXT_LINE = 5, CLOSING_LINE = 8;

const invoke = (page, command, args) => page.evaluate(([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args), [command, args]);

const openFiles = (page, module) => page.evaluate(module => location.assign(`/files?module=${encodeURIComponent(module)}`), module);

async function replaceSource(page, text) {
  await page.locator('.cm-content').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(source(text));
}

async function waitForPdf(page, text, timeout) {
  const layer = page.locator('.latex-preview [data-pdf-page="1"] .textLayer');
  const deadline = Date.now() + timeout;
  for (;;) {
    const shown = await layer.innerText({ timeout: 1000 }).catch(() => '');
    if (compact(shown).includes(compact(text))) break;
    if (Date.now() > deadline) throw new Error(`The PDF never showed "${text}". The preview says: ${await page.locator('.latex-preview').innerText().catch(() => 'nothing')}`);
    await page.waitForTimeout(250);
  }
  // Text alone does not prove that the page was painted.
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.latex-preview [data-pdf-page="1"] canvas');
    if (!(canvas?.width > 300)) return false;
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 90 && data[i + 2] < 90 && data[i + 3] > 200) return true;
    return false;
  }, null, { timeout: 15000 });
}

const activeLine = page => page.evaluate(() => {
  const line = document.getSelection()?.anchorNode;
  const element = (line instanceof Element ? line : line?.parentElement)?.closest('.cm-line');
  return element ? [...document.querySelectorAll('.cm-line')].indexOf(element) + 1 : 0;
});

async function checkNavigation(page) {
  // Narrow windows start with only the source visible, even after compilation.
  if (!await page.locator('.latex-preview').isVisible()) {
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'PDF', exact: true }).click();
    await page.keyboard.press('Escape');
  }
  // PDF to source: double-click the last page's text.
  await page.locator('.latex-preview .pdf-viewport').hover();
  await page.mouse.wheel(0, 5000);
  const text = page.locator('.latex-preview [data-pdf-page="2"] .textLayer span', { hasText: /Last|page/ }).first();
  await text.waitFor({ timeout: 15000 });
  await text.dblclick();
  await assertEventually(() => activeLine(page), CLOSING_LINE, 'double-clicking the PDF selects its source line');
  // Source to PDF: the shortcut marks the red line's place on page 1.
  await page.locator('.cm-line').nth(TEXT_LINE - 1).click();
  await page.keyboard.press('Control+Shift+J');
  await page.locator('.latex-preview [data-pdf-page="1"] .ring-primary').waitFor({ state: 'attached', timeout: 5000 });
}

async function assertEventually(read, expected, message) {
  const deadline = Date.now() + 10000;
  let actual;
  do { actual = await read(); if (actual === expected) return; await new Promise(done => setTimeout(done, 100)); } while (Date.now() < deadline);
  assert.equal(actual, expected, message);
}

async function assertPlatform(page, origin) {
  const platform = await page.evaluate(() => ({ origin: location.origin, secure: isSecureContext, windows: /Win/.test(navigator.platform), storage: typeof navigator.storage?.getDirectory, caches: typeof caches }));
  assert.deepEqual(platform, { origin, secure: true, windows: true, storage: 'function', caches: 'object' });
}

// Exercise identical, known-good requests on both launches. Neither probe
// reads from the editor's Cache Storage or accepts an arbitrary IPC error.
async function checkNetwork(page, offline) {
  const runtime = 'https://packages.siglum.org/releases/tl2026-0cc2592f50103429/wasm/busytex.js';
  const mirror = 'https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final';
  const web = () => page.evaluate(async url => {
    const response = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (!response.ok) throw new Error('Runtime HTTP ' + response.status);
    return (await response.arrayBuffer()).byteLength;
  }, runtime);
  const host = () => page.evaluate(async mirror => {
    const archive = await window.__TAURI_INTERNALS__.invoke('latex_fetch_archive', { name: 'xcolor', mirror, requestId: 'network-check' });
    return archive.byteLength;
  }, mirror);
  if (offline) {
    await assert.rejects(web, /TypeError: Failed to fetch/);
    await assert.rejects(host, /error sending request for url.*archive\/xcolor\.tar\.xz/);
  } else {
    assert.equal(await web(), 299658);
    assert.equal(await host(), 18296);
  }
}

/** Creates a document, downloads the engine and a package, compiles and navigates. */
export async function firstLaunch(page, { origin, screenshot }) {
  await assertPlatform(page, origin);
  await checkNetwork(page, false);
  const module = await invoke(page, 'core', { command: 'create_module', args: { name: 'LaTeX smoke' } });
  await openFiles(page, module);
  await page.getByRole('button', { name: 'Create or add files', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New LaTeX document', exact: true }).click();
  await replaceSource(page, 'Compiled on Windows');
  await waitForPdf(page, 'Compiled on Windows', 300000);
  // Only the host can fetch TeX archives, so a stored one came through its IPC.
  const archives = await page.evaluate(async () => (await (await caches.open('memnoter-tex-packages')).keys()).map(request => request.url.split('/').pop()));
  assert.ok(archives.some(name => name.startsWith('xcolor-')), `xcolor came from the pinned TeX Live archive: ${archives}`);
  await checkNavigation(page);
  await screenshot('first-launch');
  return { module, archives };
}

/** Reopens the document without a network, edits it and compiles again. */
export async function offlineLaunch(page, { origin, module, screenshot }) {
  await assertPlatform(page, origin);
  await checkNetwork(page, true);
  await openFiles(page, module);
  await page.getByText('Untitled article', { exact: true }).last().click();
  await waitForPdf(page, 'Compiled on Windows', 60000);
  await replaceSource(page, 'Compiled again offline');
  await waitForPdf(page, 'Compiled again offline', 60000);
  await checkNavigation(page);
  await screenshot('offline');
}
