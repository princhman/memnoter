import assert from 'node:assert/strict';
import { writeFile, mkdir } from 'node:fs/promises';
import { preview } from 'vite';
import { chromium, webkit } from 'playwright';
import JSZip from 'jszip';
import { installTestBridge } from './support/browser.mjs';

// Run against `pnpm --dir apps/shared-ui exec vite build` output. Profiles are
// separate runs (WORD_PROFILE=1); never compare their instrumented timings.
const sizes = (process.env.WORD_SIZES ?? '10,50,100,200').split(',').map(Number);
const samples = Number(process.env.WORD_SAMPLES ?? 25);
const runs = Number(process.env.WORD_RUNS ?? 1);
const output = process.env.WORD_OUTPUT ?? '/tmp/word-bench';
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
  zip.file('word/document.xml', `<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'base64' });
}
const variants = process.env.WORD_BASELINE_DIST
  ? [['before', process.env.WORD_BASELINE_DIST], ['after', process.env.WORD_DIST ?? 'dist']]
  : [['after', process.env.WORD_DIST ?? 'dist']];
const servers = [];
for (const [side, outDir] of variants) servers.push({ side, server: await preview({ root: new URL('..', import.meta.url).pathname, logLevel: 'error', build: { outDir }, preview: { port: 0, strictPort: false } }) });
let browser;
const results = [];
try {
  browser = await (process.env.BROWSER === 'webkit' ? webkit : chromium).launch();
  for (const size of sizes) for (let run = 0; run < runs; run++) for (const { side, server } of servers) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(30000);
    await page.route('**/files/assets/**', route => route.continue({ url: route.request().url().replace('/files/assets/', '/assets/') }));
    page.on('console', m => { if (m.type() === 'error') console.error(m.text()); });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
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
        onLayoutPhase: event => window.wordBench.phases.push(event),
        onDocumentLoadPhase: event => window.wordBench.loadPhases.push(event),
        onHiddenEditorPhase: event => window.wordBench.hiddenPhases.push(event),
        onLayoutError: event => window.wordBench.errors.push(event),
      };
      new PerformanceObserver(list => window.wordBench.tasks.push(...list.getEntries().map(e => ({ start: e.startTime, duration: e.duration })))).observe({ type: 'longtask', buffered: true });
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
    if (process.env.WORD_PROFILE_OPENING === '1') {
      openingProfile = await page.context().newCDPSession(page);
      await openingProfile.send('Profiler.enable'); await openingProfile.send('Profiler.start');
    }
    const openingStart = performance.now();
    await page.goto(`http://localhost:${server.httpServer.address().port}/files/word`);
    await page.locator('.word-engine:visible .layout-page').first().waitFor();
    await page.waitForFunction(() => document.querySelector('.word-engine')?.style.visibility !== 'hidden');
    const opening = performance.now() - openingStart;
    console.error('Opened', size, opening);
    if (openingProfile) { const { profile } = await openingProfile.send('Profiler.stop'); await writeFile(`${output}/${side}-${size}-${run}-opening.cpuprofile`, JSON.stringify(profile)); }
    const pages = await page.locator('.layout-page').count();
    const openingTasks = await page.evaluate(() => wordBench.tasks.map(t => t.duration));
    await page.evaluate(() => {
      const container = document.querySelector('.paged-editor__pages');
      document.addEventListener('keydown', e => {
        if (!e.target.closest('[contenteditable]')) return;
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
        const start = performance.now();
        const id = ++wordBench.sequence;
        const phase = wordBench.phase;
        performance.mark(`word-key-${id}`);
        const observer = new MutationObserver(records => {
          if (!records.some(record => (record.target.nodeType === 1 ? record.target : record.target.parentElement)?.closest('.layout-page'))) return;
          observer.disconnect();
          performance.mark(`word-glyph-${id}`);
          requestAnimationFrame(() => wordBench.keys.push({ id, phase, start, duration: performance.now() - start }));
        });
        observer.observe(container, { childList: true, subtree: true, characterData: true });
        setTimeout(() => observer.disconnect(), 2000);
      }, true);
    });
    const scenarios = {};
    const keys = [];
    let cdp;
    if (process.env.WORD_PROFILE === '1') { cdp = await page.context().newCDPSession(page); await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); }
    for (const [label, index] of [['start',0],['middle',Math.floor(size / 2)],['end',size - 1],['table',Math.floor(size / 2)]]) {
      console.error('Scenario', size, label);
      const text = label === 'table' ? `Table page ${index + 1} cell 1` : `Page ${index + 1} paragraph 1.`;
      // Reveal virtual pages by scrolling their shells, then click real painted text.
      await page.locator('.layout-page').nth(index).scrollIntoViewIfNeeded();
      const line = page.locator('.layout-page').getByText(text, { exact: label === 'table' }).last();
      await line.click();
      await page.waitForFunction(() => document.querySelector('.word-editor [contenteditable=true]')?.contains(document.activeElement));
      await page.evaluate(label => { wordBench.phase = label; wordBench.keys = []; wordBench.tasks = []; wordBench.phases = []; wordBench.commits = []; }, label);
      for (let key = 0; key < samples; key++) {
        const previous = await page.evaluate(() => wordBench.keys.length);
        await page.keyboard.press('x');
        await page.waitForFunction(n => wordBench.keys.length > n, previous);
      }
      const data = await page.evaluate(() => ({ keys: wordBench.keys, tasks: wordBench.tasks, phases: wordBench.phases, commits: wordBench.commits }));
      keys.push(...data.keys);
      scenarios[label] = { ...summary(data.keys.map(k => k.duration)), longestTask: Math.max(0, ...data.tasks.map(t => t.duration)), commits: data.commits.length, phases: Object.fromEntries([...new Set(data.phases.map(p => p.phase))].map(phase => [phase, summary(data.phases.filter(p => p.phase === phase).map(p => p.durationMs))])) };
      await page.evaluate(() => { wordBench.tasks = []; });
      await page.waitForTimeout(3000);
      scenarios[label].pauseLongestTask = await page.evaluate(() => Math.max(0, ...wordBench.tasks.map(t => t.duration)));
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
    const original = await JSZip.loadAsync(originalBytes, { base64: true });
    for (const name of ['word/comments.xml', 'word/styles.xml', 'word/numbering.xml', 'word/media/pixel.png']) assert.deepEqual(await saved.file(name).async('uint8array'), await original.file(name).async('uint8array'), `${name} survives editing unchanged`);
    assert.deepEqual(errors, []); assert.deepEqual(await page.evaluate(() => wordBench.errors), []);
    const result = { side, size, pages, run, opening, loadPhases: await page.evaluate(() => wordBench.loadPhases), hiddenPhases: await page.evaluate(() => wordBench.hiddenPhases), openingLongestTask: Math.max(0, ...openingTasks), scenarios, saves: await page.evaluate(() => wordBench.saves), workerMessages: await page.evaluate(() => wordBench.workerMessages), workerStarts: await page.evaluate(() => wordBench.workerStarts), workerSaves: await page.evaluate(() => wordBench.workerSaves), workerErrors: await page.evaluate(() => wordBench.workerErrors) };
    if (process.env.WORD_REQUIRE_WORKER === '1' && side === 'after') {
      assert.deepEqual(result.workerErrors, []);
      assert.ok(result.workerSaves > 0, 'the measured autosave really ran in the worker');
    }
    results.push(result); console.log(JSON.stringify(result));
    await writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
    await page.close();
  }
} finally { await browser?.close(); await Promise.all(servers.map(({ server }) => server.close())); }
