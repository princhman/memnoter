import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { createHash } from 'node:crypto';
import { preview, createServer, optimizeDeps } from 'vite';
import { chromium, webkit } from 'playwright';
import JSZip from 'jszip';
import { installTestBridge } from './support/browser.mjs';

// Run against `pnpm --dir apps/shared-ui exec vite build` output. Profiles are
// separate runs (WORD_PROFILE=1); never compare their instrumented timings.
const sizes = (process.env.WORD_SIZES ?? '10,50,100,200').split(',').map(Number);
const samples = Number(process.env.WORD_SAMPLES ?? 25);
const runs = Number(process.env.WORD_RUNS ?? 1);
const output = process.env.WORD_OUTPUT ?? '/tmp/word-bench';
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
const documentEnd = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';
await mkdir(output, { recursive: true });
const summary = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { p50: sorted[Math.ceil(sorted.length * .5) - 1], p95: sorted[Math.ceil(sorted.length * .95) - 1], max: sorted.at(-1), n: values.length };
};
async function fixture(pages) {
  const zip = new JSZip();
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const p = text => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/><Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+ ['styles','numbering','comments','image'].map((name, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${name}" Target="${name === 'image' ? 'media/pixel.png' : name + '.xml'}"/>`).join('') + '</Relationships>');
  zip.file('word/styles.xml', `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style></w:styles>`);
  zip.file('word/numbering.xml', `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="&#x2022;"/><w:pPr><w:ind w:left="360" w:hanging="180"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  zip.file('word/comments.xml', `<w:comments xmlns:w="${w}"><w:comment w:id="0" w:author="Reviewer" w:date="2026-12-01T12:00:00Z">${p('Check this paragraph.')}</w:comment></w:comments>`);
  zip.file('word/media/pixel.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64'));
  let body = '';
  for (let i = 0; i < pages; i++) {
    body += `<w:p><w:pPr>${i ? '<w:pageBreakBefore/>' : ''}<w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chapter ${i + 1}</w:t></w:r></w:p>`;
    for (let j = 0; j < 7; j++) body += p(`Page ${i + 1} paragraph ${j + 1}. ` + 'The local document contains mixed content with enough continuous text to wrap over several lines. '.repeat(4));
    body += `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>List item on page ${i + 1}</w:t></w:r></w:p>`;
    body += `<w:tbl><w:tblPr><w:tblW w:w="9000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4500"/><w:gridCol w:w="4500"/></w:tblGrid><w:tr>${[1,2].map(c => `<w:tc><w:tcPr><w:tcW w:w="4500" w:type="dxa"/></w:tcPr>${p(`Table page ${i + 1} cell ${c}`)}</w:tc>`).join('')}</w:tr></w:tbl>`;
    if (i % 10 === 0) body += `<w:p>${i === 0 ? '<w:commentRangeStart w:id="0"/>' : ''}<w:ins w:id="1" w:author="Reviewer" w:date="2026-12-01T12:00:00Z"><w:r><w:t>Tracked insertion</w:t></w:r></w:ins>${i === 0 ? '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>' : ''}</w:p>`;
    body += `<w:p><w:r><w:drawing><wp:inline><wp:extent cx="190500" cy="190500"/><wp:docPr id="${i + 1}" name="Pixel"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="Pixel"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId4"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="190500" cy="190500"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  }
  let paragraphId = 0;
  body = body.replace(/<w:p(?=[ >])/g, () => `<w:p w14:paraId="${(++paragraphId).toString(16).padStart(8, '0')}"`);
  zip.file('word/document.xml', `<w:document xmlns:w="${w}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'base64' });
}
async function measureScrolling(page) {
  await page.locator('[data-folio-scroll]').first().evaluate(root => { root.scrollTop = 0; });
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    wordBench.scrollFrames = []; wordBench.blankPages = []; wordBench.pageLines = {}; wordBench.scrolling = true;
    wordBench.scrollRoot = document.querySelector('[data-folio-scroll]');
    let previous;
    const frame = now => {
      if (!wordBench.scrolling) return;
      if (previous !== undefined) wordBench.scrollFrames.push(now - previous);
      previous = now;
      const root = document.querySelector('[data-folio-scroll]') ?? wordBench.scrollRoot;
      if (!root?.isConnected) { wordBench.blankPages.push('scroll-container-detached'); requestAnimationFrame(frame); return; }
      wordBench.scrollRoot = root;
      const viewport = root.getBoundingClientRect();
      for (const page of root.querySelectorAll('.layout-page')) {
        const rect = page.getBoundingClientRect();
        if (rect.top < viewport.bottom && rect.bottom > viewport.top) {
          if (!page.querySelector('.layout-line')) wordBench.blankPages.push(page.dataset.pageIndex);
          else wordBench.pageLines[page.dataset.pageIndex] = [...page.querySelectorAll('.layout-line')].map(line => line.textContent);
        }
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  const root = page.locator('[data-folio-scroll]').first();
  await root.hover();
  for (;;) {
    const bottom = await root.evaluate(root => root.scrollTop + root.clientHeight >= root.scrollHeight - 2);
    if (bottom) break;
    await page.mouse.wheel(0, 600);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  }
  const scrolling = await page.evaluate(() => { wordBench.scrolling = false; return { frames: wordBench.scrollFrames, blankPages: [...new Set(wordBench.blankPages)] }; });
  return { ...summary(scrolling.frames), blankPages: scrolling.blankPages };
}
const variants = process.env.WORD_BASELINE_DIST
  ? [['before', process.env.WORD_BASELINE_DIST], ['after', process.env.WORD_DIST ?? 'dist']]
  : [['after', process.env.WORD_DIST ?? 'dist']];
const servers = [];
for (const [side, outDir] of variants) {
  const options = { root: new URL('..', import.meta.url).pathname, logLevel: 'error' };
  const server = process.env.WORD_DEV === '1'
    ? await createServer({ ...options, server: { port: 0, strictPort: false, hmr: false, watch: null } })
    : await preview({ ...options, build: { outDir }, preview: { port: 0, strictPort: false } });
  if (process.env.WORD_DEV === '1') { await optimizeDeps(server.config); await server.listen(); }
  servers.push({ side, server });
}
let browser;
const results = [];
const receipts = new Map();
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
try {
  browser = await (process.env.BROWSER === 'webkit' ? webkit : chromium).launch();
  for (const size of sizes) for (let run = 0; run < runs; run++) for (const { side, server } of (run % 2 ? [...servers].reverse() : servers)) {
    const hostLoadAtStart = loadavg();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(30000);
    // Resolve the relative production entry at one canonical URL. Rewriting asset
    // requests instead can evaluate the shared entry twice in WebKit.
    await page.route('**/files/word', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replaceAll('"./assets/', '"/assets/') });
    });
    page.on('console', m => { if (m.type() === 'error') console.error(m.text()); });
    const errors = []; page.on('pageerror', e => { errors.push(e.message); console.error(e.stack); });
    const originalBytes = await fixture(size);
    const initialize = ({ base64 }) => {
      const record = { id: 'word', moduleId: 'module', moduleName: 'Notes', name: 'Benchmark.docx', kind: 'docx', size: base64.length, createdAt: 0, available: true, contentId: 'base' };
      window.wordBench = { base64, saves: 0, phases: [], tasks: [], loadPhases: [], hiddenPhases: [], keys: [], commits: [], sequence: 0, errors: [], workerMessages: [], workerStarts: 0, workerSaves: 0, workerErrors: [] };
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        postMessage(message, ...args) { if (message?.type) wordBench.workerMessages.push(message.type); return super.postMessage(message, ...args); }
        constructor(...args) {
          super(...args);
          if (String(args[0]).includes("word-save")) {
            wordBench.workerStarts++;
            this.addEventListener("message", ({ data }) => { if (data.type === "saved") wordBench.workerSaves++; if (data.type === "failed") wordBench.workerErrors.push(data.message); });
            this.addEventListener("error", event => wordBench.workerErrors.push(event.message));
          }
        }
      };
      window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
        supportsFiber: true, inject: () => 1,
        onCommitFiberRoot: () => wordBench.commits.push(performance.now()),
        onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
      };
      window.__folioLayoutInstrumentation = {
        onLayoutPhase: event => window.wordBench.phases.push({ ...event, at: performance.now() }),
        onDocumentLoadPhase: event => window.wordBench.loadPhases.push({ ...event, at: performance.now() }),
        onHiddenEditorPhase: event => window.wordBench.hiddenPhases.push({ ...event, at: performance.now() }),
        onLayoutError: event => window.wordBench.errors.push(event),
      };
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) new PerformanceObserver(list => window.wordBench.tasks.push(...list.getEntries().map(e => ({ start: e.startTime, duration: e.duration })))).observe({ type: 'longtask', buffered: true });
      wordBench.frames = []; wordBench.phase = 'opening';
      let previousFrame = performance.now(), previousPhase = 'opening';
      const frame = now => { if (previousPhase === wordBench.phase) wordBench.frames.push({ phase: wordBench.phase, start: previousFrame, duration: now - previousFrame }); previousFrame = now; previousPhase = wordBench.phase; requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith('plugin:')) return 1;
        if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
        if (command === 'list_documents') return [{ ...record }];
        if (command === 'read_document_content') return { contentId: record.contentId, base64: window.wordBench.base64 };
        if (command === 'save_document_content') { window.wordBench.base64 = args.bytesBase64; record.contentId = 'save-' + ++window.wordBench.saves; return { ...record }; }
        if (command === 'publish_document') return { ...record };
        return [];
      } } });
    };
    await page.addInitScript(`window.installTestBridge = ${installTestBridge.toString()};(${initialize.toString()})(${JSON.stringify({ base64: originalBytes })});`);
    let traceSession;
    if (process.env.WORD_TRACE === '1' && process.env.BROWSER !== 'webkit') {
      traceSession = await page.context().newCDPSession(page);
      await traceSession.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing', transferMode: 'ReturnAsStream' });
    }
    let openingProfile;
    if (process.env.WORD_PROFILE_OPENING === '1' && process.env.BROWSER !== 'webkit') {
      openingProfile = await page.context().newCDPSession(page);
      await openingProfile.send('Profiler.enable'); await openingProfile.send('Profiler.start');
    }
    const openingStart = performance.now();
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    await page.locator('.word-engine:visible .layout-page').first().waitFor();
    await page.waitForFunction(() => document.querySelector('.word-engine')?.style.visibility !== 'hidden');
    const opening = performance.now() - openingStart;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const openingFrames = await page.evaluate(() => wordBench.frames);
    const openingFrameGap = Math.max(0, ...openingFrames.map(frame => frame.duration));
    let readonlyOpens = 0;
    while (!await page.locator('.word-editor .ProseMirror[contenteditable=true]').count() && (side === 'before' || process.env.WORD_ALLOW_READONLY_RELOAD === '1') && readonlyOpens < 20) {
      readonlyOpens++;
      await page.reload();
      await page.locator('.word-engine:visible .layout-page').first().waitFor();
      await page.waitForFunction(() => !document.querySelector('.word-loading'));
    }
    assert.equal(await page.locator('.word-editor .ProseMirror[contenteditable=true]').count(), 1, 'the only open document is editable without reloading');
    console.error('Opened', size, opening);
    if (openingProfile) { const { profile } = await openingProfile.send('Profiler.stop'); await writeFile(`${output}/${side}-${size}-${run}-opening.cpuprofile`, JSON.stringify(profile)); }
    const pages = await page.locator('.layout-page').count();
    const openingTasks = await page.evaluate(() => wordBench.tasks);
    const openingLayoutPhases = await page.evaluate(() => wordBench.phases);
    await page.evaluate(() => {
      const container = document.querySelector('.paged-editor__pages');
      document.addEventListener('keydown', e => {
        if (!e.target.closest('[contenteditable]')) return;
        if (e.key.length !== 1 && !['Enter', 'Backspace'].includes(e.key)) return;
        const start = performance.now();
        const saving = wordBench.workerMessages.filter(type => type === 'save').length > wordBench.workerSaves;
        const id = ++wordBench.sequence;
        const phase = wordBench.phase;
        const structural = e.key === 'Enter' || e.key === 'Backspace';
        const visibleBefore = container.textContent;
        performance.mark(`word-key-${id}`);
        const observer = new MutationObserver(records => {
          if (!records.some(record => (record.target.nodeType === 1 ? record.target : record.target.parentElement)?.closest('.layout-page')) || !structural && container.textContent === visibleBefore) return;
          observer.disconnect();
          performance.mark(`word-glyph-${id}`);
          requestAnimationFrame(() => {
            const painted = performance.now();
            wordBench.keys.push({ id, phase, start, saving, duration: painted - start });
          });
        });
        observer.observe(container, { childList: true, subtree: true, characterData: true });
        setTimeout(() => observer.disconnect(), 2000);
      }, true);
    });
    const scenarios = {};
    const keys = [];
    let cdp;
    if (process.env.WORD_PROFILE === '1' && process.env.BROWSER !== 'webkit') { cdp = await page.context().newCDPSession(page); await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); }
    for (const [label, index] of [['start',0],['middle',Math.floor(size / 2)],['end',size - 1],['table',Math.floor(size / 2)]]) {
      console.error('Scenario', size, label);
      const text = label === 'table' ? `Table page ${index + 1} cell 1` : `Page ${index + 1} paragraph 1.`;
      // Reveal virtual pages by scrolling their shells, then click real painted text.
      await page.locator('.layout-page').nth(index).scrollIntoViewIfNeeded();
      const line = page.locator('.layout-page').getByText(text, { exact: label === 'table' }).last();
      await line.click();
      await page.waitForFunction(() => [...document.querySelectorAll('.word-editor [contenteditable=true]')].some(editor => editor.contains(document.activeElement)));
      await page.waitForFunction(text => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes(text), text);
      if (label === 'table') await page.getByRole('toolbar', { name: side === 'before' ? 'Table editing' : 'Table actions', exact: true }).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.evaluate(label => { wordBench.frames = []; wordBench.phase = label; wordBench.keys = []; wordBench.tasks = []; wordBench.phases = []; wordBench.commits = []; }, label);
      for (let key = 0; key < samples; key++) {
        const previous = await page.evaluate(() => wordBench.keys.length);
        await page.keyboard.press('x');
        await page.waitForFunction(n => wordBench.keys.length > n, previous);
      }
      const data = await page.evaluate(() => ({ keys: wordBench.keys, tasks: wordBench.tasks, phases: wordBench.phases, commits: wordBench.commits, frames: wordBench.frames }));
      assert.equal(data.keys.length, samples);
      keys.push(...data.keys);
      scenarios[label] = { ...summary(data.keys.map(k => k.duration)), rawKeys: data.keys, longestFrameGap: Math.max(0, ...data.frames.map(frame => frame.duration)), longestTask: Math.max(0, ...data.tasks.map(t => t.duration)), commits: data.commits.length, phases: Object.fromEntries([...new Set(data.phases.map(p => p.phase))].map(phase => [phase, summary(data.phases.filter(p => p.phase === phase).map(p => p.durationMs))])) };
      await page.evaluate(() => { wordBench.tasks = []; wordBench.frames = []; wordBench.savesBeforePause = wordBench.saves; wordBench.phase = 'pause'; });
      await page.waitForTimeout(3000);
      await page.waitForFunction(() => wordBench.saves > wordBench.savesBeforePause);
      scenarios[label].pauseLongestFrameGap = await page.evaluate(() => Math.max(0, ...wordBench.frames.map(frame => frame.duration)));
      scenarios[label].pauseLongestTask = await page.evaluate(() => Math.max(0, ...wordBench.tasks.map(t => t.duration)));
    }
    const interactions = { scrolling: await measureScrolling(page) };
    assert.deepEqual(interactions.scrolling.blankPages, [], 'normal scrolling keeps every visible page painted');
    if (process.env.WORD_EXTENDED === '1') {
      const reset = label => page.evaluate(label => { wordBench.frames = []; wordBench.phase = label; wordBench.keys = []; wordBench.tasks = []; wordBench.commits = []; }, label);
      const measuredKeys = async (label, action, expectedKeys) => {
        await reset(label); await action();
        await page.waitForTimeout(100);
        const data = await page.evaluate(label => ({ keys: wordBench.keys.filter(key => key.phase === label), tasks: wordBench.tasks, frames: wordBench.frames }), label);
        assert.ok(data.keys.length > 0, `${label} actually changed painted content`);
        if (expectedKeys !== undefined) assert.equal(data.keys.length, expectedKeys, `${label} showed feedback for every key`);
        interactions[label] = { ...summary(data.keys.map(k => k.duration)), longestFrameGap: Math.max(0, ...data.frames.map(frame => frame.duration)), longestTask: Math.max(0, ...data.tasks.map(t => t.duration)), nDuringSave: data.keys.filter(k => k.saving).length };
      };
      await page.locator('.layout-page').nth(size - 1).scrollIntoViewIfNeeded();
      await page.locator('.layout-page').getByText(`Page ${size} paragraph 7.`, { exact: false }).last().click();
      await page.waitForFunction(() => [...document.querySelectorAll('.word-editor [contenteditable=true]')].some(editor => editor.contains(document.activeElement)));
      await page.waitForFunction(text => getSelection()?.anchorNode?.parentElement?.closest('p')?.textContent.includes(text), `Page ${size} paragraph 7.`);
      await page.keyboard.press(documentEnd);
      await page.waitForFunction(() => {
        const selection = getSelection(), focus = selection?.focusNode;
        const element = focus?.nodeType === 1 ? focus : focus?.parentElement;
        const root = element?.closest('.ProseMirror');
        const last = root?.querySelector(':scope > p:last-of-type');
        return last?.contains(focus) || focus === root && last && selection.focusOffset > [...root.childNodes].indexOf(last);
      });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const pagesBeforeEnter = await page.locator('.layout-page').count();
      await measuredKeys('Enter across pages', async () => { for (let i = 0; i < 96; i++) await page.keyboard.press('Enter'); }, 96);
      const pagesAfterEnter = await page.locator('.layout-page').count();
      interactions['Enter across pages'].pagesBefore = pagesBeforeEnter;
      interactions['Enter across pages'].pagesAfter = pagesAfterEnter;
      assert.ok(pagesAfterEnter > pagesBeforeEnter, 'Enter pushed text onto additional pages');
      await measuredKeys('Backspace across pages', async () => { for (let i = 0; i < 96; i++) await page.keyboard.press('Backspace'); }, 96);
      const pagesAfterBackspace = await page.locator('.layout-page').count();
      interactions['Backspace across pages'].pagesAfter = pagesAfterBackspace;
      assert.equal(pagesAfterBackspace, pagesBeforeEnter, 'Backspace pulled text back across page boundaries');
      await measuredKeys('burst', () => page.keyboard.type('Fast burst content '.repeat(4), { delay: 0 }));
      await measuredKeys('held key', async () => { for (let i = 0; i < 40; i++) await page.keyboard.down('x'); await page.keyboard.up('x'); });
      await reset('pause and resumed typing');
      const savedBefore = await page.evaluate(() => wordBench.saves);
      // Resume input near the quiet-save boundary, then let the queued save finish.
      await page.waitForTimeout(1300);
      const until = performance.now() + 2500;
      while (performance.now() < until) { await page.keyboard.press('x'); await page.waitForTimeout(90); }
      await page.waitForTimeout(2000);
      const during = await page.evaluate(() => ({ keys: wordBench.keys, tasks: wordBench.tasks, saves: wordBench.saves }));
      interactions['pause and resumed typing'] = { ...summary(during.keys.map(k => k.duration)), longestTask: Math.max(0, ...during.tasks.map(t => t.duration)), saves: during.saves - savedBefore };
      // Start a fresh quiet save, then type while its worker snapshot is in flight.
      if (side === 'after' && process.env.WORD_REQUIRE_WORKER === '1') {
        await page.keyboard.press('x');
        const started = await page.evaluate(() => wordBench.workerMessages.filter(t => t === 'save').length);
        await page.waitForFunction(n => wordBench.workerMessages.filter(t => t === 'save').length > n, started);
        await measuredKeys('keys during worker save', () => page.keyboard.type('During background save ', { delay: 0 }));
        assert.ok(interactions['keys during worker save'].nDuringSave > 0, 'real keys arrived before the worker finished saving');
      }
      const actionPaint = async (label, action, selection = false) => {
        await page.evaluate(({ selection, drag }) => {
          const root = document.querySelector(selection ? '[data-testid="selection-overlay"]' : '.paged-editor__pages');
          wordBench.actionPaint = new Promise(resolve => {
            let start = null;
            const eventType = drag ? 'pointermove' : 'pointerdown';
            const begin = event => { if (event.type !== 'keydown' || !['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) start ??= performance.now(); };
            const dispose = () => { observer.disconnect(); document.removeEventListener(eventType, begin, true); document.removeEventListener('keydown', begin, true); };
            const observer = new MutationObserver(() => {
              if (start === null) return;
              dispose(); requestAnimationFrame(() => resolve(performance.now() - start));
            });
            observer.observe(root, { childList: true, characterData: true, attributes: true, subtree: true });
            document.addEventListener(eventType, begin, true); document.addEventListener('keydown', begin, true);
            setTimeout(() => { dispose(); resolve(null); }, 3000);
          });
        }, { selection, drag: label === 'drag selection' });
        await action();
        const duration = await page.evaluate(() => wordBench.actionPaint);
        assert.notEqual(duration, null, `${label} produced visible feedback`);
        interactions[label] = { duration };
      };
      await page.keyboard.press('Shift+ArrowLeft');
      await actionPaint('bold', () => page.getByRole('button', { name: 'Bold', exact: true }).click());
      await actionPaint('undo', () => page.keyboard.press(`${modifier}+z`));
      if (process.env.BROWSER !== 'webkit') {
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await page.evaluate(() => navigator.clipboard.writeText('A pasted paragraph wraps across the page and preserves the surrounding document.'));
        await actionPaint('paste paragraph', () => page.keyboard.press(`${modifier}+v`));
      }
      const target = page.locator('.layout-page').getByText(`Page ${size} paragraph 7.`, { exact: false }).last();
      await target.scrollIntoViewIfNeeded();
      const bounds = await target.boundingBox();
      await actionPaint('place caret', () => page.mouse.click(bounds.x + 25, bounds.y + 10), true);
      await page.mouse.move(bounds.x + 25, bounds.y + 10); await page.mouse.down();
      await actionPaint('drag selection', () => page.mouse.move(bounds.x + Math.min(bounds.width - 10, 230), bounds.y + 10), true);
      await page.mouse.up();
      const anchor = await page.evaluate(() => {
        const root = document.querySelector('[data-folio-scroll]') ?? wordBench.scrollRoot, bounds = root.getBoundingClientRect();
        const lines = [...root.querySelectorAll('.layout-line')];
        const line = lines.find(line => { const r = line.getBoundingClientRect(); return r.top >= bounds.top + bounds.height * .3 && r.bottom <= bounds.bottom; });
        wordBench.readingAnchor = line;
        return line?.textContent;
      });
      await page.setViewportSize({ width: 900, height: 1000 });
      await page.waitForTimeout(300);
      interactions.resize = await page.evaluate(text => {
        const line = wordBench.readingAnchor, root = document.querySelector('[data-folio-scroll]') ?? wordBench.scrollRoot;
        const rect = line?.getBoundingClientRect(), viewport = root.getBoundingClientRect();
        return { text, visible: !!line?.isConnected && rect.bottom >= viewport.top && rect.top <= viewport.bottom };
      }, anchor);
    }
    if (traceSession) {
      const complete = new Promise(resolve => traceSession.once('Tracing.tracingComplete', resolve));
      await traceSession.send('Tracing.end');
      const { stream } = await complete;
      let contents = '';
      for (;;) { const chunk = await traceSession.send('IO.read', { handle: stream }); contents += chunk.data; if (chunk.eof) break; }
      await traceSession.send('IO.close', { handle: stream });
      await writeFile(`${output}/${side}-${size}-${run}.trace.json`, contents);
      const events = JSON.parse(contents).traceEvents;
      const marks = new Map(events.filter(e => e.name.startsWith('word-')).map(e => [e.name, e]));
      const paints = events.filter(e => e.name === 'Paint').sort((a,b) => a.ts - b.ts);
      for (const label of Object.keys(scenarios)) {
        const values = keys.filter(key => key.phase === label).flatMap(key => {
          const start = marks.get(`word-key-${key.id}`), glyph = marks.get(`word-glyph-${key.id}`);
          const paint = glyph && paints.find(p => p.ts >= glyph.ts && p.pid === glyph.pid && p.tid === glyph.tid);
          return start && paint ? [(paint.ts + (paint.dur ?? 0) - start.ts) / 1000] : [];
        });
        scenarios[label].paint = values.length ? summary(values) : null;
      }
    }
    if (cdp) { const { profile } = await cdp.send('Profiler.stop'); await writeFile(`${output}/${side}-${size}-${run}.cpuprofile`, JSON.stringify(profile)); }
    const saved = await JSZip.loadAsync(await page.evaluate(() => wordBench.base64), { base64: true });
    assert.match(await saved.file('word/document.xml').async('string'), /xxxxxxxxxx/);
    const savedParts = Object.fromEntries(await Promise.all(Object.values(saved.files).filter(entry => !entry.dir).map(async entry => [entry.name, hash(await entry.async('uint8array'))])));
    const pageLines = await page.evaluate(() => wordBench.pageLines);
    assert.equal(Object.keys(pageLines).length, pages, 'wheel scrolling saw every page');
    const receipt = { pages, lines: hash(JSON.stringify(pageLines)), savedParts };
    const receiptKey = `${size}:${run}`;
    if (receipts.has(receiptKey)) assert.deepEqual(receipt, receipts.get(receiptKey), 'text, line breaks, page count and every saved package part match the baseline');
    else receipts.set(receiptKey, receipt);
    const original = await JSZip.loadAsync(originalBytes, { base64: true });
    for (const name of ['word/comments.xml', 'word/styles.xml', 'word/numbering.xml', 'word/media/pixel.png']) assert.deepEqual(await saved.file(name).async('uint8array'), await original.file(name).async('uint8array'), `${name} survives editing unchanged`);
    assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => wordBench.errors), []);
    const result = { engine: process.env.BROWSER ?? 'chromium', build: process.env.WORD_DEV === '1' ? 'development' : 'production', openingFrameGap, openingFrames, readonlyOpens, receipt, side, size, pages, run, hostLoadAtStart, hostLoadAtEnd: loadavg(), opening, interactions, loadPhases: await page.evaluate(() => wordBench.loadPhases), hiddenPhases: await page.evaluate(() => wordBench.hiddenPhases), openingLongestTask: Math.max(0, ...openingTasks.map(t => t.duration)), openingTasks, openingLayoutPhases, scenarios, saves: await page.evaluate(() => wordBench.saves), workerMessages: await page.evaluate(() => wordBench.workerMessages), workerStarts: await page.evaluate(() => wordBench.workerStarts), workerSaves: await page.evaluate(() => wordBench.workerSaves), workerErrors: await page.evaluate(() => wordBench.workerErrors) };
    if (process.env.WORD_REQUIRE_WORKER === '1' && side === 'after') {
      assert.deepEqual(result.workerErrors, []);
      assert.ok(result.workerSaves > 0, 'the measured autosave really ran in the worker');
      assert.equal(result.workerStarts, 1, 'autosave and resizing keep the current editing view');
    }
    if (process.env.WORD_EXTENDED === '1') {
      assert.deepEqual(interactions.scrolling.blankPages, [], 'normal scrolling keeps every visible page painted');
      assert.equal(interactions.resize.visible, true, 'resizing keeps the reading position visible');
    }
    results.push(result); console.log(JSON.stringify(result));
    await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
    await page.close();
  }
} finally { await browser?.close(); await Promise.all(servers.map(({ server }) => server.close())); }
