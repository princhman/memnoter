import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { browserHarness } from './support/browser.mjs';

const sample = await readFile(new URL('./fixtures/presentation/sample.pptx', import.meta.url));
const harness = browserHarness(import.meta.url);
let server;
let browser;
test.before(async () => {
  server = await harness.createServer({ server: { port: 0, strictPort: false }, logLevel: 'error', plugins: [{
    name: 'presentation-safety-host', enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/presentation-editor/index.tsx')) return;
      const entry = 'export default function PresentationEditor(props: DocumentViewerProps) {';
      const session = '<PresentationSession key={props.doc.id} {...props} />';
      const host = 'const host = useRef';
      for (const anchor of [entry, session, host]) {
        if (!code.includes(anchor)) throw new Error(`Presentation safety host anchor missing: ${anchor}`);
      }
      return code.replace(entry, `${entry} const [closed, setClosed] = useState(-1); globalThis.safetyCloseOwner = () => setClosed([...globalThis.safetyEditors].indexOf(globalThis.safetyEditor));`)
        .replace(session, `<>{location.search.includes("twoViews") ? <>{closed !== 0 && ${session}}{closed !== 1 && <PresentationSession key={"viewer-" + props.doc.id} {...props} />}</> : ${session}}</>`)
        .replace(host, 'globalThis.safetyEditors ??= new Set(); globalThis.safetyEditors.add(editor); const host = useRef');
    },
  }] });
  await server.listen();
  browser = await harness.webkit.launch({ ignoreDefaultArgs: ['--hide-scrollbars'], ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
});
test.after(async () => { await browser?.close(); await server?.close(); });
async function open(bytes = sample, search = '', prepare) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(15000);
  page.presentationRequests = [];
  page.on('request', request => page.presentationRequests.push(request.url()));
  await page.addInitScript(({ base64 }) => {
    const initial = { id: 'safety', moduleId: 'module', moduleName: 'Notes', name: 'Safety.pptx', kind: 'pptx', size: 100, pageCount: null, createdAt: 0, available: true, contentId: 'original' };
    const state = JSON.parse(localStorage.getItem('safety-fixture') ?? 'null') ?? { record: initial, base64, saves: 0 };
    window.safetyFixture = state;
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
      if (command === 'plugin:opener|open_url') { (state.links ??= []).push(args.url); return; }
      if (command.startsWith('plugin:')) return 1;
      if (command === 'modules') return [{ id: 'module', name: 'Notes' }];
      if (command === 'get_content') return { state: [], updates: [], files: [] };
      if (command === 'list_documents') return state.deleted ? (state.recovery ? [state.recovery] : []) : [{ ...state.record }];
      if (command === 'resolve_document_conflict') { state.recoveryBytes = args.bytesBase64; state.recovery = { ...state.record, id: 'recovered', moduleId: 'recovery', contentId: 'recovered-v1' }; state.recoveryBytes = args.bytesBase64; return state.recovery; }
      if (command === 'read_document_content') { if (state.deleted) throw new Error('Document not found'); if (!state.record.available) throw new Error('Remote bytes unavailable'); const captured = { contentId: state.record.contentId, base64: state.base64 }; if (state.holdRead) await new Promise(resolve => { state.releaseRead = resolve; }); return state.captureReadBeforeWait ? captured : { contentId: state.record.contentId, base64: state.base64 }; }
      if (command === 'save_document_content') {
        if (args.id === state.recovery?.id) { if (args.expectedContentId !== state.recovery.contentId) throw new Error('STALE_DOCUMENT_CONTENT'); state.recoveryBytes = args.bytesBase64; return { ...state.recovery }; }
        if (state.holdSave) await new Promise(resolve => { state.releaseSave = resolve; });
        if (state.failSaves) throw new Error('Disk full');
        if (state.deleted) { if (args.id === state.record.id) throw new Error('STALE_DOCUMENT_CONTENT'); state.recoveryBytes = args.bytesBase64; return state.recovery; }
        if (args.expectedContentId !== state.record.contentId) throw new Error('STALE_DOCUMENT_CONTENT');
        state.base64 = args.bytesBase64; state.record.contentId = `saved-${++state.saves}`;
        localStorage.setItem('safety-fixture', JSON.stringify(state)); return { ...state.record };
      }
      if (command === 'publish_document') { const target = (state.deleted || args.id === state.recovery?.id) ? state.recovery : state.record; if (args.expectedContentId !== target.contentId) throw new Error('STALE_DOCUMENT_CONTENT'); return { ...target }; }
      if (command === 'print_document') { state.print = { images: document.querySelectorAll('#presentation-print image').length, pending: document.querySelectorAll('#presentation-print [data-pptx-picture-pending]').length }; return; }
      return [];
    } } });
  }, { base64: bytes.toString('base64') });
  await page.addInitScript(() => {
    window.safetyUrls = new Set();
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); window.safetyUrls.add(url); return url; };
    URL.revokeObjectURL = url => { window.safetyUrls.delete(url); revoke(url); };
  });
  const origin = `http://localhost:${server.httpServer.address().port}`;
  if (prepare) { await page.goto(`${origin}/files`); await prepare(page); await page.getByRole('button', { name: /^Safety/ }).click(); }
  else await page.goto(`${origin}/files/safety${search}`);
  await page.waitForFunction(() => [...window.safetyEditors ?? []].some(editor => editor.snapshot().mode === 'edit' && editor.snapshot().status === 'ready'));
  await page.evaluate(async () => {
    const { openDocumentSession } = await import('/src/lib/document-session.ts');
    window.safetySession = openDocumentSession(window.safetyFixture.record);
    window.safetyEditor = [...window.safetyEditors].find(editor => editor.snapshot().mode === 'edit' && editor.snapshot().status === 'ready');
  });
  return page;
}
async function savedZip(page) { return JSZip.loadAsync(await page.evaluate(() => window.safetyFixture.base64), { base64: true }); }

test('presentation reopens at the chosen zoom and Fit slide clears it', async () => {
  const page = await open();
  try {
    const zoom = page.getByRole('button', { name: 'Zoom', exact: true });
    await zoom.click();
    await page.getByRole('menuitem', { name: '125%', exact: true }).click();
    await page.waitForFunction(() => localStorage.getItem('document-zoom:safety') === '1.25');
    await page.reload();
    await zoom.filter({hasText:'125%'}).waitFor();
    await zoom.click();
    await page.getByRole('menuitem', { name: /^Fit slide/ }).click();
    await page.waitForFunction(() => localStorage.getItem('document-zoom:safety') === null);
  } finally { await page.close(); }
});

test('a second view loads the latest saved bytes before taking ownership', async () => {
  const page = await open(sample, '?twoViews');
  try {
    await page.waitForFunction(() => [...window.safetyEditors].filter(editor => editor.snapshot().status === 'ready').length === 2);
    await page.evaluate(async () => {
      window.safetyViewer = [...window.safetyEditors].find(editor => editor !== window.safetyEditor);
      window.safetyEditor.exec({ type: 'insertTextBox' }); window.safetyEditor.input('text', 'First owner edit');
      await window.safetySession.flush(true); window.safetyCloseOwner();
    });
    await page.waitForFunction(() => window.safetyViewer.snapshot().mode === 'edit');
    await page.evaluate(async () => { window.safetyViewer.exec({ type: 'setNotes', index: 0, text: 'Second owner note' }); await window.safetySession.flush(true); });
    const zip = await savedZip(page);
    assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /First owner edit/);
    assert.match(await zip.file('ppt/notesSlides/notesSlide1.xml').async('string'), /Second owner note/);
  } finally { await page.close(); }
});

test('active composition is pending and survives flush, leave and reload', async () => {
  for (const exit of ['flush', 'leave', 'reload', ...(process.env.BROWSER === 'chromium' ? ['native quit'] : [])]) {
    const page = await open();
    try {
      const title = page.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
      const box = await title.boundingBox(); await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2); await page.keyboard.press('Home');
      let pending;
      if (exit === 'native quit') {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.imeSetComposition', { text: '未確定', selectionStart: 3, selectionEnd: 3 });
        await page.waitForFunction(() => document.querySelector('.presentation-canvas')?.textContent.includes('未確定'));
        pending = await page.evaluate(() => window.safetySession.getSnapshot().pending);
      } else {
        pending = await page.evaluate(() => {
          const field = document.activeElement;
          field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
          field.value += '未確定'; field.setSelectionRange(field.value.length, field.value.length);
          field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: '未確定', isComposing: true }));
          return window.safetySession.getSnapshot().pending;
        });
      }
      assert.equal(pending, true, `${exit}: composition must count as unsaved`);
      if (exit === 'leave') await page.getByRole('button', { name: 'Files', exact: true }).first().click();
      else if (exit === 'native quit') await page.evaluate(async () => { await (await import('/src/lib/write-lifecycle.ts')).exclusiveWrite(async () => {}, { kind: 'close' }); });
      else await page.evaluate(() => window.safetySession.flush(true));
      await page.waitForFunction(() => window.safetyFixture.saves > 0);
      const zip = await savedZip(page);
      assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /未確定/, exit);
      if (exit === 'reload') {
        await page.reload();
        await page.locator('.presentation-canvas svg text').filter({ hasText: '未確定' }).first().waitFor();
      }
    } finally { await page.close(); }
  }
});

test('remote loading makes the old deck read-only before any loading event', async () => {
  const page = await open();
  try {
    await page.evaluate(async () => {
      const editor = window.safetyEditor;
      window.safetyRemoteAttempt = null;
      window.safetyStopRemote = editor.subscribe(() => {
        if (editor.snapshot().status === 'loading' && !window.safetyRemoteAttempt) {
          window.safetyRemoteAttempt = { mode: editor.snapshot().mode };
          window.safetyRemoteAttempt.result = editor.exec({ type: 'insertTextBox' });
          editor.input('text', 'Typed into a disappearing deck');
        }
      });
      window.safetyFixture.record.contentId = 'remote-version';
      await window.safetySession.refresh({ ...window.safetyFixture.record });
    });
    await page.waitForFunction(() => window.safetyRemoteAttempt?.result && window.safetyEditor.snapshot().status === 'ready' && window.safetyEditor.snapshot().mode === 'edit');
    const attempt = await page.evaluate(() => { window.safetyStopRemote(); return window.safetyRemoteAttempt; });
    assert.equal(attempt.result.ok, false, 'typing during replacement must be refused');
    assert.equal(attempt.mode, 'view');
    await page.evaluate(async () => { window.safetyEditor.exec({ type: 'insertTextBox' }); window.safetyEditor.input('text', 'Edit after loading'); await window.safetySession.flush(true); });
    const zip = await savedZip(page);
    assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /Edit after loading/);
  } finally { await page.close(); }
});

test('worker saves retain imported timing exactly as the engine serializes it', async () => {
  const source = await JSZip.loadAsync(sample);
  const timing = '<p:timing><p:tnLst><p:par><p:cTn id="123" dur="indefinite"><p:childTnLst/></p:cTn></p:par></p:tnLst></p:timing>';
  source.file('ppt/slides/slide1.xml', (await source.file('ppt/slides/slide1.xml').async('string')).replace('</p:sld>', `${timing}</p:sld>`));
  const page = await open(await source.generateAsync({ type: 'nodebuffer' }));
  try {
    const capture = await page.evaluate(async () => {
      const editor = window.safetyEditor;
      editor.exec({ type: 'setNotes', index: 0, text: 'Unrelated notes edit' });
      const expected = editor.save();
      const { backgroundPresentationSave } = await import('/src/lib/presentation/background-save.ts');
      const saver = backgroundPresentationSave(editor);
      const actual = new Uint8Array(await saver.save()); saver.dispose();
      const encode = bytes => { let text = ''; for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384)); return btoa(text); };
      return { expected: encode(expected), actual: encode(actual) };
    });
    const expected = await JSZip.loadAsync(capture.expected, { base64: true });
    const actual = await JSZip.loadAsync(capture.actual, { base64: true });
    assert.match(await expected.file('ppt/slides/slide1.xml').async('string'), /<p:timing>/);
    assert.match(await actual.file('ppt/slides/slide1.xml').async('string'), /<p:timing>/, 'worker must retain imported timing');
    assert.equal(capture.actual, capture.expected, 'every ZIP byte must match engine.save');
  } finally { await page.close(); }
});

test('the first speaker note creates a complete notes master package', async () => {
  const source = await JSZip.loadAsync(sample);
  for (const name of Object.keys(source.files)) {
    if (/^ppt\/(notesSlides|notesMasters)\//.test(name)) source.remove(name);
    else if (name.endsWith('.rels')) source.file(name, (await source.file(name).async('string')).replace(/<Relationship\b[^>]*Type="[^"]*\/notes(?:Master|Slide)"[^>]*\/>/g, ''));
  }
  source.file('[Content_Types].xml', (await source.file('[Content_Types].xml').async('string')).replace(/<Override\b[^>]*PartName="\/ppt\/notes(?:Slides|Masters)\/[^"]*"[^>]*\/>/g, ''));
  const page = await open(await source.generateAsync({ type: 'nodebuffer' }));
  try {
    await page.getByRole('button', { name: 'Add speaker notes', exact: true }).click();
    await page.getByRole('textbox', { name: 'Speaker notes', exact: true }).fill('Keep the first note');
    assert.equal(await page.evaluate(() => window.safetyEditor.snapshot().notes), 'Keep the first note');
    await page.evaluate(() => window.safetySession.flush(true));
    const zip = await savedZip(page);
    const master = Object.keys(zip.files).find(name => /^ppt\/notesMasters\/notesMaster[^/]+\.xml$/.test(name));
    assert.ok(master, 'a notes master must exist');
    const masterRels = await zip.file(master.replace('notesMasters/', 'notesMasters/_rels/') + '.rels').async('string');
    const themeTarget = masterRels.match(/Type="[^"]*\/theme" Target="([^"]+)"/)?.[1];
    assert.ok(themeTarget, 'notes master must own a theme relationship');
    const themePart = new URL(themeTarget, `https://package/${master}`).pathname.slice(1);
    assert.ok(zip.file(themePart), 'the theme relationship must resolve');
    const types = await zip.file('[Content_Types].xml').async('string');
    assert.ok(types.includes(`PartName="/${master}"`)); assert.ok(types.includes(`PartName="/${themePart}"`));
    assert.match(await zip.file('ppt/presentation.xml').async('string'), /<p:notesMasterIdLst>/);
    assert.match(await zip.file('ppt/_rels/presentation.xml.rels').async('string'), /relationships\/notesMaster/);
    // Undo the first note removes the whole addition; redo restores it as one step.
    await page.evaluate(async () => { window.safetyEditor.exec({ type: 'undo' }); await window.safetySession.flush(true); });
    const undone = await savedZip(page); assert.equal(undone.file(master), null);
    await page.evaluate(async () => { window.safetyEditor.exec({ type: 'redo' }); await window.safetySession.flush(true); });
    await page.reload();
    await page.waitForFunction(() => [...window.safetyEditors ?? []].some(editor => editor.snapshot().notes === 'Keep the first note'));
  } finally { await page.close(); }
});

test('failed persistence keeps the latest presentation visible on reopen and retry', async () => {
  const page = await open();
  try {
    const flushed = await page.evaluate(async () => {
      window.safetyFixture.failSaves = true;
      window.safetyEditor.exec({ type: 'insertTextBox' }); window.safetyEditor.input('text', 'Retained draft');
      return window.safetySession.flush(true);
    });
    assert.equal(flushed, false);
    await page.getByRole('button', { name: 'Files', exact: true }).first().click();
    await page.locator('.presentation-editor').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: /^Safety/ }).click();
    await page.locator('.presentation-canvas svg text').filter({ hasText: 'Retained draft' }).first().waitFor();
    await page.evaluate(async () => { window.safetyFixture.failSaves = false; await window.safetySession.flush(true); });
    const zip = await savedZip(page); assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /Retained draft/);
  } finally { await page.close(); }
});

test('a failed quit freezes input during drain and restores editing without losing drafts', async () => {
  const page = await open();
  try {
    await page.getByRole('button', { name: 'Text box', exact: true }).click(); await page.keyboard.type('Before quit ');
    await page.evaluate(async () => {
      window.safetyFixture.holdSave = true; window.safetyFixture.failSaves = true;
      window.safetyQuit = (await import('/src/lib/write-lifecycle.ts')).exclusiveWrite(async () => { window.safetyExited = true; }, { kind: 'close' }).catch(error => { window.safetyQuitError = error.message; });
    });
    await page.waitForFunction(() => !!window.safetyFixture.releaseSave);
    await page.keyboard.type('MUST NOT APPEAR');
    assert.doesNotMatch(await page.locator('.presentation-canvas').textContent(), /MUST NOT APPEAR/);
    await page.evaluate(async () => { window.safetyFixture.holdSave = false; window.safetyFixture.releaseSave(); await window.safetyQuit; });
    assert.equal(await page.evaluate(() => !!window.safetyExited), false);
    await page.waitForFunction(() => window.safetyEditor.snapshot().mode === 'edit');
    await page.evaluate(() => window.safetyEditor.focus()); await page.keyboard.type('After denied close');
    await page.evaluate(async () => {
      window.safetyFixture.holdSave = false; window.safetyFixture.failSaves = false;
      await (await import('/src/lib/write-lifecycle.ts')).exclusiveWrite(async () => { window.safetyExited = true; }, { kind: 'close' });
    });
    const zip = await savedZip(page); const xml = await zip.file('ppt/slides/slide1.xml').async('string');
    assert.match(xml, /Before quit /); assert.match(xml, /After denied close/);
    assert.equal(await page.evaluate(() => window.safetyExited), true);
  } finally { await page.close(); }
});

test('typing is refused throughout the remote byte fetch as well as engine loading', async () => {
  const page = await open();
  try {
    const title = page.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
    const box = await title.boundingBox(); await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    await page.evaluate(() => {
      window.safetyFixture.holdRead = true; window.safetyFixture.record.contentId = 'remote-version';
      window.safetyRemote = window.safetySession.refresh({ ...window.safetyFixture.record });
    });
    await page.waitForFunction(() => !!window.safetyFixture.releaseRead);
    await page.keyboard.type('MUST NOT APPEAR');
    assert.doesNotMatch(await page.locator('.presentation-canvas').textContent(), /MUST NOT APPEAR/);
    await page.evaluate(async () => { window.safetyFixture.holdRead = false; window.safetyFixture.releaseRead(); await window.safetyRemote; });
    await page.waitForFunction(() => window.safetyEditor.snapshot().status === 'ready' && window.safetyEditor.snapshot().mode === 'edit');
    await page.getByRole('button', { name: 'Text box', exact: true }).click(); await page.keyboard.type('After fetching');
    await page.evaluate(() => window.safetySession.flush(true));
    const zip = await savedZip(page); assert.match(await zip.file('ppt/slides/slide1.xml').async('string'), /After fetching/);
  } finally { await page.close(); }
});

async function pictureDeck(external = false) {
  const zip = await JSZip.loadAsync(sample);
  zip.file('ppt/slides/slide2.xml', (await zip.file('ppt/slides/slide2.xml').async('string')).replace('</p:spTree>', `<p:pic><p:nvPicPr><p:cNvPr id="99" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:${external ? 'link' : 'embed'}="testPicture"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2000000" cy="2000000"/></a:xfrm><a:prstGeom prst="rect"/></p:spPr></p:pic></p:spTree>`));
  zip.file('ppt/slides/_rels/slide2.xml.rels', (await zip.file('ppt/slides/_rels/slide2.xml.rels').async('string')).replace('</Relationships>', `<Relationship Id="testPicture" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${external ? 'https://example.com/private-picture.png' : '../media/test.emf'}"${external ? ' TargetMode="External"' : ''}/></Relationships>`));
  if (!external) {
    zip.file('ppt/media/test.emf', await readFile(new URL('./fixtures/presentation/bitmap.emf', import.meta.url)));
    zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml').async('string')).replace('</Types>', '<Default Extension="emf" ContentType="image/x-emf"/></Types>'));
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('print skips hidden slides unless explicitly included', async () => {
  const page = await open();
  try {
    assert.ok(await page.evaluate(() => window.safetyEditor.exec({ type: 'setSlidesHidden', indices: [0], hidden: true }).ok));
    for (const [label, count] of [['Print / Save as PDF', 1], ['Print including hidden slides', 2]]) {
      await page.getByRole('button', { name: 'More presentation actions', exact: true }).click();
      await page.getByRole('menuitem', { name: label }).click();
      await page.waitForFunction(() => !!window.safetyFixture.print);
      const pages = await page.locator('#presentation-print section').allTextContents();
      assert.equal(pages.length, count);
      assert.match(pages.at(-1), /This is the second slide/);
      await page.evaluate(() => { window.dispatchEvent(new Event('afterprint')); window.safetyFixture.print = null; });
    }
  } finally { await page.close(); }
});

test('printing waits for an EMF on an unvisited slide before invoking the system print path', async () => {
  const page = await open(await pictureDeck());
  try {
    await page.evaluate(async () => { await (await import('/src/components/presentation-editor/print.ts')).printPresentation(window.safetyEditor); });
    assert.deepEqual(await page.evaluate(() => window.safetyFixture.print), { images: 1, pending: 0 });
  } finally { await page.close(); }
});

test('print pictures use source pixels and release their private URLs after printing', async () => {
  const page = await open();
  try {
    const result = await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 3000; canvas.height = 3000;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = 'red'; ctx.fillRect(0, 0, 3000, 3000);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      window.safetyEditor.exec({ type: 'insertImage', bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/png', width: 3000, height: 3000 });
      await (await import('/src/components/presentation-editor/print.ts')).printPresentation(window.safetyEditor);
      const url = document.querySelector('#presentation-print image').getAttribute('href');
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      const dimensions = [bitmap.width, bitmap.height]; bitmap.close();
      window.dispatchEvent(new Event('afterprint'));
      return { dimensions, released: !window.safetyUrls.has(url), removed: !document.querySelector('#presentation-print') };
    });
    assert.deepEqual(result, { dimensions: [3000, 3000], released: true, removed: true });
  } finally { await page.close(); }
});

async function leavePresentation(page) {
  if (new URL(page.url()).pathname === '/files') {
    await page.getByRole('button', { name: 'Close preview', exact: true }).click();
    return;
  }
  await page.getByRole('button', { name: 'Select module section', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Files', exact: true }).click();
}

test('closing repeatedly releases picture URLs and reuses fonts after capturing an unsaved edit', async () => {
  const page = await open(await pictureDeck());
  try {
    const closedFaces = [];
    for (let index = 0; index < 3; index++) {
      await page.waitForFunction(() => [...window.safetyEditors].some(editor => editor.snapshot().mode === 'edit' && editor.snapshot().status === 'ready'));
      await page.evaluate(() => {
        window.safetyEditor = [...window.safetyEditors].find(editor => editor.snapshot().mode === 'edit' && editor.snapshot().status === 'ready');
        window.safetyEditor.goToSlide(1);
        window.safetyEditor.exec({ type: 'setNotes', index: 0, text: 'Saved before destroy' });
      });
      await page.waitForFunction(() => document.querySelector('.presentation-canvas image'));
      await leavePresentation(page);
      await page.locator('.presentation-editor').waitFor({ state: 'detached' });
      await page.waitForFunction(() => window.safetyUrls.size === 0);
      closedFaces.push(await page.evaluate(() => [...document.fonts].filter(face => face.family.startsWith('pptx-')).length));
      const zip = await savedZip(page);
      assert.match(await zip.file('ppt/notesSlides/notesSlide1.xml').async('string'), /Saved before destroy/);
      if (index < 2) await page.getByRole('button', { name: /^Safety/ }).click();
    }
    assert.ok(closedFaces[0] > 0, 'used font faces remain available to the app');
    assert.deepEqual(closedFaces, Array(3).fill(closedFaces[0]), 'closed decks retain a shared font set without accumulating faces');
  } finally { await page.close(); }
});

test('an early read followed by sync opens the newer deck and preserves it on the next edit', async () => {
  const zip = await JSZip.loadAsync(sample);
  zip.file('ppt/slides/slide1.xml', (await zip.file('ppt/slides/slide1.xml').async('string')).replace('Title of the first slide', 'New synced title'));
  const newer = await zip.generateAsync({ type: 'base64' });
  const page = await open(sample, '', async page => {
    await page.evaluate(async newer => {
      const { startPresentationRead } = await import('/src/lib/presentation/preload.ts');
      const { openDocumentSession } = await import('/src/lib/document-session.ts');
      startPresentationRead(window.safetyFixture.record);
      const session = openDocumentSession(window.safetyFixture.record);
      await session.refresh(window.safetyFixture.record);
      window.safetyFixture.base64 = newer; window.safetyFixture.record.contentId = 'synced';
      const { queryClient } = await import('/src/lib/query-client.ts');
      await queryClient.invalidateQueries({ queryKey: ['documents'] });
    }, newer);
  });
  try {
    await page.locator('.presentation-canvas svg text').filter({ hasText: 'New synced title' }).waitFor();
    await page.evaluate(async () => { window.safetyEditor.exec({ type: 'setNotes', index: 0, text: 'After sync' }); await window.safetySession.flush(true); });
    const saved = await savedZip(page);
    assert.match(await saved.file('ppt/slides/slide1.xml').async('string'), /New synced title/);
    assert.match(await saved.file('ppt/notesSlides/notesSlide1.xml').async('string'), /After sync/);
  } finally { await page.close(); }
});

test('deletion closes a clean deck and recovers an unsaved edit using the Word session rule', async () => {
  for (const dirty of [false, true]) {
    const page = await open();
    try {
      await page.evaluate(async dirty => {
        if (dirty) window.safetyEditor.exec({ type: 'setNotes', index: 0, text: 'Recovered after deletion' });
        window.safetyFixture.deleted = true;
        const { queryClient } = await import('/src/lib/query-client.ts');
        await queryClient.invalidateQueries({ queryKey: ['documents'] });
      }, dirty);
      await page.locator('.presentation-editor').waitFor({ state: 'detached' });
      await page.waitForFunction(() => !window.safetySession.getSnapshot().pending);
      const state = await page.evaluate(() => ({ deleted: window.safetyFixture.deleted, copy: window.safetyFixture.recoveryBytes }));
      assert.equal(state.deleted, true);
      if (dirty) {
        const recovered = await JSZip.loadAsync(state.copy, { base64: true });
        assert.match(await recovered.file('ppt/notesSlides/notesSlide1.xml').async('string'), /Recovered after deletion/);
      } else assert.equal(state.copy, undefined);
    } finally { await page.close(); }
  }
});

test('linked web pictures stay offline and retain their relationship after editing', async () => {
  const page = await open(await pictureDeck(true));
  try {

    await page.evaluate(async () => { window.safetyEditor.goToSlide(1); window.safetyEditor.exec({ type: 'setNotes', index: 0, text: 'Offline image' }); await window.safetySession.flush(true); });
    assert.equal(await page.locator('.presentation-canvas image').count(), 0);
    const zip = await savedZip(page);
    assert.match(await zip.file('ppt/slides/_rels/slide2.xml.rels').async('string'), /Target="https:\/\/example.com\/private-picture.png" TargetMode="External"/);
    assert.deepEqual(page.presentationRequests.filter(url => url.includes('private-picture')), []);
  } finally { await page.close(); }
});

test('ten quick and paced close/reopens always release the editing lease, clean or saving', async () => {
  for (const pendingSave of [false, true]) {
    const page = await open();
    try {
      for (let index = 0; index < 10; index++) {
        await page.waitForFunction(() => [...window.safetyEditors].some(editor => editor.snapshot().mode === 'edit' && editor.snapshot().status === 'ready'));
        await page.evaluate(({ pendingSave, index }) => {
          window.safetyEditor = [...window.safetyEditors].find(editor => editor.snapshot().mode === 'edit' && editor.snapshot().status === 'ready');
          if (pendingSave) window.safetyFixture.holdSave = true;
          window.safetyEditor.exec({ type: 'setNotes', index: 0, text: `Cycle ${index}` });
        }, { pendingSave, index });
        if (!pendingSave) await page.evaluate(() => window.safetySession.flush(true));
        await leavePresentation(page);
        await page.locator('.presentation-editor').waitFor({ state: 'detached' });
        if (index % 2) await page.waitForTimeout(300); // Deliberately exercise both fast and paced navigation.
        await page.getByRole('button', { name: /^Safety/ }).click();
        if (pendingSave) {
          await page.waitForFunction(() => !!window.safetyFixture.releaseSave);
          await page.evaluate(() => { window.safetyFixture.holdSave = false; window.safetyFixture.releaseSave(); window.safetyFixture.releaseSave = null; });
        }
        await page.waitForFunction(() => [...window.safetyEditors].some(editor => editor.snapshot().mode === 'edit' && editor.snapshot().status === 'ready'));
        await page.locator('p').filter({ hasText: 'Open for editing in another pane' }).waitFor({ state: 'detached' });
      }
    } finally { await page.close(); }
  }
});

test('editor and presenter open only web, email and slide links through the app path', async () => {
  for (const href of ['https://example.com/path', 'http://example.com/', 'mailto:test@example.com', '#slide-2', 'ftp://example.com/file', 'tel:123', 'javascript:alert(1)', 'file:///tmp/private']) {
    const zip = await JSZip.loadAsync(sample);
    const internal = href.startsWith('#');
    zip.file('ppt/slides/slide1.xml', (await zip.file('ppt/slides/slide1.xml').async('string')).replace('<a:rPr lang="en-GB" dirty="0"/>', `<a:rPr lang="en-GB" dirty="0"><a:hlinkClick r:id="testLink"${internal ? ' action="ppaction://hlinksldjump"' : ''}/></a:rPr>`));
    zip.file('ppt/slides/_rels/slide1.xml.rels', (await zip.file('ppt/slides/_rels/slide1.xml.rels').async('string')).replace('</Relationships>', `<Relationship Id="testLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${internal ? 'slide' : 'hyperlink'}" Target="${internal ? 'slide2.xml' : href}"${internal ? '' : ' TargetMode="External"'}/></Relationships>`));
    const page = await open(await zip.generateAsync({ type: 'nodebuffer' }));
    try {
      const allowed = /^(https?:|mailto:)/.test(href);
      const title = page.locator('.presentation-canvas svg text').filter({ hasText: 'Title of the first slide' }).first();
      const bounds = await title.boundingBox();
      await page.mouse.dblclick(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
      // The engine withholds dangerous imported targets before offering a preview.
      if (allowed || internal || /^(ftp:|tel:)/.test(href)) await page.getByRole('button', { name: 'Open link', exact: true }).waitFor();
      if (await page.getByRole('button', { name: 'Open link', exact: true }).count()) await page.getByRole('button', { name: 'Open link', exact: true }).click();
      if (internal) await page.waitForFunction(() => window.safetyEditor.snapshot().currentSlide === 1);
      if (allowed) await page.waitForFunction(() => window.safetyFixture.links?.length === 1);
      assert.deepEqual(await page.evaluate(() => window.safetyFixture.links ?? []), allowed ? [href] : [], `editor ${href}`);
      await page.evaluate(() => window.safetyEditor.goToSlide(0));
      await page.keyboard.press('Escape');
      await page.locator('.presentation-canvas').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('F5');
      const show = page.getByRole('dialog', { name: 'Presentation', exact: true }); await show.waitFor();
      await show.locator('svg text').filter({ hasText: 'Title of the first slide' }).first().waitFor();
      const point = await page.evaluate(() => {
        const editor = window.safetyEditor;
        const item = editor.session.layout(0).items[0];
        const line = item.text.lines[0], run = line.runs[0];
        const x = (run.x[0] + run.x.at(-1)) / 2, y = line.top + line.height / 2;
        const [a, b, c, d, e, f] = item.textMatrix;
        const box = document.querySelector('.presentation-show-slide').getBoundingClientRect();
        return { x: box.left + (a * x + c * y + e) * box.width / editor.snapshot().slideWidth,
          y: box.top + (b * x + d * y + f) * box.height / editor.snapshot().slideHeight };
      });
      await page.mouse.click(point.x, point.y);
      if (internal) await show.locator('svg text').filter({ hasText: 'This is the second slide' }).first().waitFor();
      if (allowed) await page.waitForFunction(() => window.safetyFixture.links?.length === 2);
      assert.deepEqual(await page.evaluate(() => window.safetyFixture.links ?? []), allowed ? [href, href] : [], `presenter ${href}`);
      if (href === 'https://example.com/path') {
        // Position Next directly over the hyperlink we just exercised.
        const next = show.getByRole('button', { name: 'Next slide', exact: true });
        await next.evaluate((button, point) => {
          const box = button.getBoundingClientRect();
          button.style.translate = `${point.x - box.left - box.width / 2}px ${point.y - box.top - box.height / 2}px`;
        }, point);
        await next.click();
        await show.locator('svg text').filter({ hasText: 'This is the second slide' }).first().waitFor();
        assert.deepEqual(await page.evaluate(() => window.safetyFixture.links), [href, href]);
      }
    } finally { await page.close(); }
  }
});

test('reopening our saving view never claims another pane owns it', async()=>{
  const page=await open();
  try {
    await page.evaluate(()=>{
      window.safetyBanners=[];
      new MutationObserver(records=>{for(const record of records)for(const node of record.addedNodes)if(node.textContent?.includes('Open for editing in another pane'))window.safetyBanners.push(node.textContent);}).observe(document.body,{childList:true,subtree:true});
      window.safetyFixture.holdSave=true;
      window.safetyEditor.exec({type:'setNotes',index:0,text:'Closing view edit'});
    });
    await page.getByRole('button',{name:'Files',exact:true}).first().click();
    await page.locator('.presentation-editor').waitFor({state:'detached'});
    await page.getByRole('button', { name: /^Safety/ }).click();
    await page.locator('.presentation-canvas .pptx-surface__slide').waitFor();
    await page.waitForFunction(()=>!!window.safetyFixture.releaseSave);
    // The old view still owns the capture, but it is no longer an attached pane.
    assert.deepEqual(await page.evaluate(()=>window.safetyBanners),[]);
    await page.evaluate(()=>{window.safetyFixture.holdSave=false;window.safetyFixture.releaseSave();});
    await page.waitForFunction(()=>!document.querySelector('button[aria-label="Text box"]')?.disabled);
    assert.deepEqual(await page.evaluate(()=>window.safetyBanners),[]);
  } finally {await page.evaluate(()=>{window.safetyFixture.holdSave=false;window.safetyFixture.releaseSave?.();}).catch(()=>{});await page.close();}
});

test('resizing beyond the slide keeps its viewport position and zoom', async()=>{
  const fixture=await JSZip.loadAsync(sample);fixture.file('ppt/presentation.xml',(await fixture.file('ppt/presentation.xml').async('string')).replace(/<p:sldSz[^>]*\/>/,'<p:sldSz cx="12192000" cy="6858000"/>'));const page=await open(await fixture.generateAsync({type:'nodebuffer'}));
  try {
    await page.getByRole('button',{name:'Text box',exact:true}).click();await page.keyboard.type('Resize across edge',{delay:20});await page.keyboard.press('Escape');
    await page.addStyleTag({content:'.presentation-canvas::-webkit-scrollbar{width:15px;height:15px}'});
    const stage=page.locator('.presentation-canvas .pptx-surface__stage');const before=await stage.boundingBox();
    const handle=page.locator('.presentation-canvas [data-handle="se"]');
    await handle.waitFor({state:'visible'});const box=await handle.boundingBox();assert.ok(box);const outline=page.locator('.pptx-surface__outline').last();await outline.waitFor();const shapeBefore=await outline.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
    const positions=[];
    for(let step=1;step<=12;step++){
      await page.mouse.move(box.x+(before.x+before.width-box.x+200)*step/12,box.y+step*2);
      positions.push(await stage.boundingBox());
    }
    await page.mouse.up();
    // A ResizeObserver runs after the gesture as well.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    positions.push(await stage.boundingBox());
    const shapeAfter=await outline.boundingBox();const scroll=await page.locator('.presentation-canvas').evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,height:el.clientHeight,scrollHeight:el.scrollHeight,bar:el.offsetHeight-el.clientHeight}));
    if (process.env.BROWSER === 'chromium') assert.equal(scroll.bar,15,'classic scrollbars exercise the viewport change');
    assert.ok(shapeAfter.width>shapeBefore.width+100,'the pointer actually resized the shape past the slide');
    for(const after of positions)for(const key of ['x','y','width','height'])assert.ok(Math.abs(after[key]-before[key])<1,`slide ${key} stays fixed: ${JSON.stringify({before,after})}`);
  } finally {await page.close();}
});
test('A to B to C saves keep every real key during a late B receipt', async()=>{
  const page=await open();
  try {
    await page.getByRole('button',{name:'Text box',exact:true}).click();
    await page.keyboard.type('Revision B ',{delay:20});
    const receiptB=await page.evaluate(async()=>{await window.safetySession.flush(true);return window.safetyFixture.record.contentId;});
    await page.keyboard.type('Revision C ',{delay:20});
    await page.evaluate(async()=>{await window.safetySession.flush(true);window.safetyModes=[];window.safetyStopModes=window.safetyEditor.subscribe(()=>window.safetyModes.push(window.safetyEditor.snapshot().mode));});
    await page.evaluate(async receiptB=>{
      const {queryClient}=await import('/src/lib/query-client.ts');
      window.safetyFixture.holdRead=true;
      queryClient.setQueriesData({queryKey:['documents']},docs=>docs?.map(doc=>({...doc,contentId:receiptB})));
    },receiptB);
    await page.waitForFunction(()=>!!window.safetyFixture.releaseRead);
    await page.keyboard.type('During late receipt ',{delay:20});
    await page.evaluate(()=>{window.safetyFixture.holdRead=false;window.safetyFixture.releaseRead();});
    await page.keyboard.type('After late receipt',{delay:20});
    const result=await page.evaluate(async()=>{window.safetyStopModes();await window.safetySession.flush(true);return{modes:window.safetyModes,text:document.querySelector('.presentation-canvas').textContent};});
    assert.ok(result.modes.every(mode=>mode==='edit'),JSON.stringify(result));
    const expected=/Revision B Revision C During late receipt After late receipt/;
    assert.match(result.text,expected);
    assert.match(await(await savedZip(page)).file('ppt/slides/slide1.xml').async('string'),expected);
  } finally {await page.evaluate(()=>{window.safetyFixture.holdRead=false;window.safetyFixture.releaseRead?.();}).catch(()=>{});await page.close();}
});
test('an old in-flight read never replaces typing acknowledged by a newer save', async()=>{
  const page=await open();
  try {
    await page.getByRole('button',{name:'Text box',exact:true}).click();await page.keyboard.type('Acknowledged B ',{delay:20});
    const receiptA=await page.evaluate(async()=>{const receipt=window.safetyFixture.record.contentId;await window.safetySession.flush(true);return receipt;});
    await page.evaluate(async receipt=>{
      const {queryClient}=await import('/src/lib/query-client.ts');
      window.safetyFixture.captureReadBeforeWait=true;window.safetyFixture.holdRead=true;
      queryClient.setQueriesData({queryKey:['documents']},docs=>docs?.map(doc=>({...doc,contentId:receipt})));
    },receiptA);
    await page.waitForFunction(()=>!!window.safetyFixture.releaseRead);
    await page.keyboard.type('Acknowledged C ',{delay:20});
    await page.evaluate(async()=>{
      await window.safetySession.flush(true);
      window.safetyModes=[];window.safetyStopModes=window.safetyEditor.subscribe(()=>window.safetyModes.push(window.safetyEditor.snapshot().mode));
      window.safetyFixture.holdRead=false;window.safetyFixture.releaseRead();
    });
    await page.waitForFunction(()=>!window.safetySession.loading);
    await page.keyboard.type('After old response',{delay:20});
    const result=await page.evaluate(async()=>{window.safetyStopModes();await window.safetySession.flush(true);return{modes:window.safetyModes,text:document.querySelector('.presentation-canvas').textContent};});
    assert.ok(result.modes.every(mode=>mode==='edit'),`own saved receipt cannot revoke admission: ${JSON.stringify(result)}`);
    const expected=/Acknowledged B Acknowledged C After old response/;
    assert.match(result.text,expected);assert.match(await(await savedZip(page)).file('ppt/slides/slide1.xml').async('string'),expected);
  } finally {await page.evaluate(()=>{window.safetyFixture.holdRead=false;window.safetyFixture.releaseRead?.();}).catch(()=>{});await page.close();}
});

const unavailableRemoteZip=await JSZip.loadAsync(sample);unavailableRemoteZip.file('ppt/slides/slide1.xml',(await unavailableRemoteZip.file('ppt/slides/slide1.xml').async('string')).replace('Title of the first slide','Remote version'));const unavailableRemoteBase64=await unavailableRemoteZip.generateAsync({type:'base64'});
test('unavailable remote bytes block clean PowerPoint input and load safely when available',async()=>{
  const page=await open();
  try {
    const oldTitle=await page.locator('.presentation-canvas svg text').filter({hasText:'Title of the first slide'}).first().boundingBox();await page.mouse.dblclick(oldTitle.x+oldTitle.width/2,oldTitle.y+oldTitle.height/2);
    await page.evaluate(async base64=>{
      window.safetyFixture.base64=base64;window.safetyFixture.record={...window.safetyFixture.record,contentId:'remote',available:false};
      const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});
    },unavailableRemoteBase64);
    await page.waitForFunction(()=>document.querySelector('button[aria-label="Text box"]')?.disabled);
    await page.keyboard.type('Must not overwrite remote',{delay:20});
    await page.evaluate(async()=>{await window.safetySession.flush(true);});
    const blocked=await page.evaluate(()=>({text:document.querySelector('.presentation-canvas').textContent,saves:window.safetyFixture.saves,bytes:window.safetyFixture.base64,mode:window.safetyEditor.snapshot().mode}));
    assert.equal(blocked.mode,'view');assert.equal(blocked.saves,0);assert.equal(blocked.bytes,unavailableRemoteBase64);assert.doesNotMatch(blocked.text,/Must not overwrite/);
    await page.evaluate(async()=>{window.safetyFixture.record={...window.safetyFixture.record,available:true};const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});});
    await page.waitForFunction(()=>document.querySelector('.presentation-canvas')?.textContent.includes('Remote version')&&!document.querySelector('button[aria-label="Text box"]')?.disabled);
    const title=page.locator('.presentation-canvas svg text').filter({hasText:'Remote version'}).first();const titleBox=await title.boundingBox();await page.mouse.dblclick(titleBox.x+titleBox.width/2,titleBox.y+titleBox.height/2);await page.keyboard.press('Home');await page.keyboard.type('After download ',{delay:20});
    await page.evaluate(async()=>{await window.safetySession.flush(true);});
    assert.match(await(await savedZip(page)).file('ppt/slides/slide1.xml').async('string'),/After download Remote version/);
  }finally{await page.close();}
});
test('admitted local PowerPoint edits survive an unavailable remote revision as a copy',async()=>{
  const page=await open();
  try{
    await page.getByRole('button',{name:'Text box',exact:true}).click();await page.keyboard.type('Draft before remote ',{delay:20});
    await page.evaluate(async base64=>{window.safetyFixture.base64=base64;window.safetyFixture.record={...window.safetyFixture.record,contentId:'remote',available:false};const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});},unavailableRemoteBase64);
    await page.keyboard.type('Draft during download ',{delay:20});
    await page.evaluate(async()=>{await window.safetySession.flush(true);});
    const during=await page.evaluate(()=>({remote:window.safetyFixture.base64,copy:window.safetyFixture.recoveryBytes,mode:window.safetyEditor.snapshot().mode}));
    assert.equal(during.remote,unavailableRemoteBase64,'remote bytes were never overwritten');assert.ok(during.copy,'a durable conflicted copy retains admitted edits');
    const copy=await JSZip.loadAsync(during.copy,{base64:true});assert.match(await copy.file('ppt/slides/slide1.xml').async('string'),/Draft before remote Draft during download/);
    await page.evaluate(async()=>{window.safetyFixture.record={...window.safetyFixture.record,available:true};const {queryClient}=await import('/src/lib/query-client.ts');await queryClient.invalidateQueries({queryKey:['documents']});await window.safetySession.flush(true);});
    await page.waitForFunction(()=>document.querySelector('.presentation-canvas')?.textContent.includes('Remote version')&&!document.querySelector('button[aria-label="Text box"]')?.disabled);
    assert.equal(await page.evaluate(()=>window.safetyFixture.base64),unavailableRemoteBase64);
    assert.equal(await page.evaluate(()=>window.safetyFixture.recoveryBytes),during.copy);
  }finally{await page.close();}
});
