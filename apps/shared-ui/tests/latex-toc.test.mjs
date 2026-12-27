import { test } from 'node:test';
import { browserHarness } from './support/browser.mjs';
import { newLatex } from './support/latex-app.mjs';

const { createServer, webkit } = browserHarness(import.meta.url);

test('source contents jumps to section lines, tracks caret and scroll, and refreshes typed headings', { timeout: 60000 }, async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    let viewModule;
    page.on('request', request => { if (request.url().includes('codemirror_view.js')) viewModule = request.url(); });
    await newLatex(page, `http://localhost:${server.httpServer.address().port}`);
    // WebKit must deliver the click to the original widget before moving the caret.
    await page.locator('.cm-foldGutter .cm-gutterElement:visible span').first().click();
    const fold = page.locator('.cm-foldPlaceholder');
    await fold.click();
    await fold.waitFor({ state: 'hidden' });
    await page.evaluate(async url => {
      const { EditorView } = await import(url);
      window.tocView = EditorView.findFromDOM(document.querySelector('.cm-editor'));
      const source = '\\documentclass{article}\n\\begin{document}\n\\section{Introduction}\n' + 'Research context.\n'.repeat(35)
        + '\\section{Methods}\n\\subsection{Participants}\n' + 'Sampling procedure.\n'.repeat(35)
        + '\\subsection{Analysis}\n' + 'Model assumptions.\n'.repeat(35) + '\\section{Results}\nObserved outcomes.\n\\end{document}';
      tocView.dispatch({ changes: { from: 0, to: tocView.state.doc.length, insert: source }, selection: { anchor: 0 } });
    }, viewModule);
    const rail = page.locator('.latex-editor .toc-rail');
    const dash = name => rail.getByRole('button', { name, exact: true });
    await dash('Methods').hover();
    await page.locator('.toc-popup').getByRole('button', { name: 'Analysis', exact: true }).click();
    await page.waitForFunction(() => tocView.state.doc.lineAt(tocView.state.selection.main.head).text === '\\subsection{Analysis}');
    await page.waitForFunction(() => document.querySelector('.toc-dash[data-active="true"]')?.getAttribute('aria-label') === 'Analysis');
    await page.waitForFunction(() => tocView.scrollDOM.scrollTop > 500);
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.querySelector('.toc-dash[data-active="true"]')?.getAttribute('aria-label') === 'Analysis');
    await page.locator('.cm-scroller').hover();
    await page.mouse.wheel(0, -10000);
    // Introduction becomes active before the wheel reaches the top. Let
    // CodeMirror finish measuring that scroll before moving the caret.
    await page.waitForFunction(() => tocView.scrollDOM.scrollTop === 0);
    await page.evaluate(() => new Promise(resolve => tocView.requestMeasure({ read: () => {}, write: () => resolve() })));
    await page.waitForFunction(() => document.querySelector('.toc-dash[data-active="true"]')?.getAttribute('aria-label') === 'Introduction');
    await page.evaluate(() => { tocView.dispatch({ selection: { anchor: tocView.state.doc.toString().indexOf('Participants') } }); tocView.focus(); });
    await page.waitForFunction(() => document.querySelector('.toc-dash[data-active="true"]')?.getAttribute('aria-label') === 'Participants');
    await page.keyboard.type('Study ');
    await dash('Study Participants').waitFor();
    await page.evaluate(() => { tocView.dispatch({ selection: { anchor: tocView.state.doc.length } }); tocView.focus(); });
    await page.keyboard.type('\n\\section{Discussion}');
    await dash('Discussion').waitFor();
    await page.getByRole('button', { name: 'Project files', exact: true }).click();
    await page.getByRole('menuitem', { name: 'main.tex', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.evaluate(() => { tocView.dispatch({ changes: { from: 0, to: tocView.state.doc.length, insert: 'Plain source' } }); });
    await rail.waitFor({ state: 'detached' });
  } finally { await browser?.close(); await server.close(); }
});
