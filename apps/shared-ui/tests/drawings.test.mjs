import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor } from '@tiptap/core';
import { Schema } from '@tiptap/pm/model';
import { prosemirrorToYDoc } from '@tiptap/y-tiptap';
import { editorExtensions } from './support/editor.mjs';
import { commitDrawing, noteDrawingPersistence } from '../src/editor-host/drawings.ts';
import { noteDrawingOwner } from '../src/lib/drawing.ts';
import { imageAnnotationSource, parseImageAnnotation, parseInk } from '../src/lib/portable-ink.ts';
import { hasUnknownContent } from '../src/lib/schema-compatibility.ts';
import { execEditor } from '../src/editor-host/commands.ts';
import { browserHarness } from './support/browser.mjs';

const { createServer, webkit } = browserHarness(import.meta.url);

test('drawing revisions update only their embed, retry safely, and reject stale or removed targets', () => {
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }),
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Keep this text' }] }] } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  const images = () => {
    const result = [];
    editor.state.doc.descendants((node, pos) => { if (node.type.name === 'image') result.push({ node, pos }); });
    return result;
  };
  try {
    editor.commands.setTextSelection(5);
    assert.equal(execEditor(editor, 'beginDrawing', { imageId: 'first' }), true);
    assert.equal(execEditor(editor, 'beginDrawing', { imageId: 'first' }), true);
    assert.equal(images().length, 1, 'retry must not duplicate an embed');
    assert.match(editor.state.doc.textContent, /Keep/);
    const firstRevision = { imageId: 'first', sourceId: 'source-1', previewId: 'preview-1', expectedSourceId: null };
    assert.equal(execEditor(editor, 'commitDrawing', firstRevision), true);
    assert.equal(execEditor(editor, 'commitDrawing', firstRevision), true);
    assert.deepEqual(images()[0].node.attrs.drawing, { version: 1, sourceId: 'source-1', previewId: 'preview-1' });
    editor.commands.setNodeSelection(images()[0].pos);
    execEditor(editor, 'beginDrawing', { imageId: 'second' });
    assert.equal(images().length, 2, 'inserting beside a selected drawing must not replace it');
    execEditor(editor, 'commitDrawing', { ...firstRevision, imageId: 'second', sourceId: 'source-2', previewId: 'preview-2' });
    execEditor(editor, 'commitDrawing', { ...firstRevision, expectedSourceId: 'source-1', sourceId: 'source-3', previewId: 'preview-3' });
    const before = editor.getJSON();
    assert.throws(() => execEditor(editor, 'commitDrawing', { ...firstRevision, sourceId: 'stale', previewId: 'stale' }), /changed/);
    assert.deepEqual(editor.getJSON(), before);
    assert.equal(images().find(x => x.node.attrs.imageId === 'second').node.attrs.drawing.sourceId, 'source-2');
    assert.equal(execEditor(editor, 'discardEmptyDrawing', { imageId: 'first' }), false, 'discard must never remove a saved drawing');
    const first = images().find(x => x.node.attrs.imageId === 'first');
    editor.view.dispatch(editor.state.tr.delete(first.pos, first.pos + first.node.nodeSize));
    assert.throws(() => execEditor(editor, 'commitDrawing', { ...firstRevision, expectedSourceId: 'source-3' }), /removed/);
  } finally { editor.destroy(); }
});

test('note owner adapter keeps both source/preview pairs when publishing a conflict copy', () => {
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }),
    content: { type: 'doc', content: [{ type: 'paragraph' }] } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  try {
    execEditor(editor, 'beginDrawing', { imageId: 'original' });
    execEditor(editor, 'commitDrawing', { imageId: 'original', sourceId: 'peer-source', previewId: 'peer-preview', expectedSourceId: null });
    const persistence = noteDrawingPersistence(editor, noteDrawingOwner('module', 'original'));
    const revision = { sourceId: 'local-source', previewId: 'local-preview', expectedSourceId: 'old-source', asCopy: false };
    assert.throws(() => persistence.publish(revision), /changed/);
    const copyId = persistence.publish({ ...revision, asCopy: true });
    const images = editor.getJSON().content.filter(node => node.type === 'image');
    assert.equal(images.length, 2);
    assert.deepEqual(images.find(node => node.attrs.imageId === 'original').attrs.drawing,
      { version: 1, sourceId: 'peer-source', previewId: 'peer-preview' });
    assert.deepEqual(images.find(node => node.attrs.imageId === copyId).attrs.drawing,
      { version: 1, sourceId: 'local-source', previewId: 'local-preview' });
    assert.throws(() => noteDrawingPersistence(editor, { moduleId: 'module', answerId: 'answer', canvasId: 'canvas' }), /not a note/);
  } finally { editor.destroy(); }
});

test('worksheet image annotations keep the original image and its displayed dimensions', () => {
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }),
    content: { type: 'doc', content: [{
      type: 'image', attrs: { imageId: 'answer-image', fileId: 'original', width: 465, height: 155 },
    }] } });
  const first = { imageId: 'answer-image', sourceId: 'ink-one', previewId: 'preview-one', expectedSourceId: null };
  const background = { fileId: 'original', width: 900, height: 300 };
  const { nodes, marks } = editor.schema.spec;
  const image = nodes.get('image');
  const { annotationVersion, ...attrs } = image.attrs;
  const olderSchema = new Schema({ nodes: nodes.update('image', { ...image, attrs }), marks });
  const canRead = schema => {
    const doc = prosemirrorToYDoc(editor.state.doc, 'default');
    try { return !hasUnknownContent(doc.getXmlFragment('default'), schema); }
    finally { doc.destroy(); }
  };
  try {
    assert.equal(canRead(olderSchema), true);
    commitDrawing(editor, first, background);
    assert.equal(canRead(olderSchema), false, 'older clients must stop before exposing standalone drawing tools');
    assert.equal(canRead(editor.schema), true);
    commitDrawing(editor, first, background);
    const second = { ...first, sourceId: 'ink-two', previewId: 'preview-two', expectedSourceId: 'ink-one' };
    commitDrawing(editor, second, background);
    assert.throws(() => commitDrawing(editor, first, background), /changed/);
    assert.throws(() => commitDrawing(editor, second, { ...background, fileId: 'another-image' }), /removed/);
    const { fileId, width, height, drawing } = editor.state.doc.firstChild.attrs;
    assert.deepEqual({ fileId, width, height, drawing }, {
      fileId: 'original', width: 465, height: 155,
      drawing: { version: 1, sourceId: 'ink-two', previewId: 'preview-two' },
    });
  } finally { editor.destroy(); }
});

test('an image annotation source can only be opened by the annotation editor', () => {
  const ink = parseInk({
    version: 2, nativeData: '', width: 450, height: 150,
    portable: { version: 1, strokes: [{ tool: 'marker', color: '#facc15', width: 12, points: [{ x: 20, y: 30, pressure: 1 }] }] },
  });
  const saved = JSON.parse(JSON.stringify(imageAnnotationSource(ink)));
  assert.throws(() => parseInk(saved), /unsupported/);
  assert.deepEqual(parseImageAnnotation(saved), ink);
});

test('desktop WebKit displays an iPad drawing and retains its editable references through text edits and reopening', async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    await page.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: (command, args) => {
        if (command === "resolve_card_image" && args.fileId === "png-preview-2" && document.querySelector(".note-image-host img")?.naturalWidth === 200) return new Promise(resolve => {
          window.releasePreview = () => resolve(localStorage.getItem(args.fileId));
        });
        if (command === "resolve_card_image" && args.fileId.startsWith("png-preview")) return Promise.resolve(localStorage.getItem(args.fileId));
        return Promise.reject(new Error(`Unexpected command: ${command}`));
      } } });
    });
    const url = `http://localhost:${server.httpServer.address().port}/tests/browser/images.html`;
    await page.goto(url);
    await page.waitForFunction(() => !!window.editor);
    const reference = { version: 1, sourceId: 'native-source', previewId: 'png-preview' };
    await page.evaluate(async reference => {
      const Y = window.Y;
      const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 100;
      const context = canvas.getContext('2d'); context.fillStyle = 'white'; context.fillRect(0, 0, 200, 100);
      context.fillStyle = '#713ac7'; context.fillRect(20, 30, 160, 4);
      localStorage.setItem("png-preview", canvas.toDataURL());
      canvas.width = 240;
      localStorage.setItem("png-preview-2", canvas.toDataURL());
      const ipad = window.ipadDocument = new Y.Doc();
      const image = new Y.XmlElement('image');
      for (const [key, value] of Object.entries({ fileId: reference.previewId, drawing: reference, imageId: 'drawing-id', alt: 'Synced drawing', src: null })) image.setAttribute(key, value);
      const paragraph = new Y.XmlElement('paragraph'); const text = new Y.XmlText(); text.insert(0, 'iPad explanation'); paragraph.insert(0, [text]);
      ipad.getXmlFragment('default').insert(0, [image, paragraph]);
      editor.commands.clearContent();
      const desktop = editor.extensionManager.extensions.find(extension => extension.name === 'collaboration').options.document;
      Y.applyUpdate(desktop, Y.encodeStateAsUpdate(ipad));
    }, reference);
    await page.waitForFunction(() => document.querySelector('.note-image-host img')?.naturalWidth === 200);
    await page.locator('.tiptap p').filter({ hasText: 'iPad explanation' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' edited on Mac');
    const caret = await page.evaluate(() => {
      const desktop = editor.extensionManager.extensions.find(extension => extension.name === 'collaboration').options.document;
      Y.applyUpdate(window.ipadDocument, Y.encodeStateAsUpdate(desktop));
      window.previewElement = document.querySelector('.note-image-host img');
      return editor.state.selection.toJSON();
    });
    await page.evaluate(() => {
      const image = window.ipadDocument.getXmlFragment('default').toArray().find(node => node.nodeName === 'image');
      window.ipadDocument.transact(() => {
        image.setAttribute('fileId', 'png-preview-2');
        image.setAttribute('drawing', { version: 1, sourceId: 'native-source-2', previewId: 'png-preview-2' });
      });
      const desktop = editor.extensionManager.extensions.find(extension => extension.name === 'collaboration').options.document;
      Y.applyUpdate(desktop, Y.encodeStateAsUpdate(window.ipadDocument));
    });
    await page.waitForFunction(() => !!window.releasePreview);
    assert.equal(await page.locator('.note-image-loading').isVisible(), true);
    assert.equal(await page.locator('.note-image-host img').evaluate(img => img.naturalWidth), 200, 'keep the old preview while downloading');
    await page.evaluate(() => window.releasePreview());
    await page.waitForFunction(() => document.querySelector('.note-image-host img')?.naturalWidth === 240);
    assert.equal(await page.evaluate(() => window.previewElement === document.querySelector('.note-image-host img')), true, 'preview updates must keep the mounted image DOM');
    assert.equal(await page.evaluate(() => document.activeElement === editor.view.dom), true, 'preview arrival must retain DOM focus');
    assert.deepEqual(await page.evaluate(() => editor.state.selection.toJSON()), caret, 'peer drawing revision must preserve the text caret');
    await page.keyboard.type(' after sync');
    assert.match(await page.locator('.tiptap').textContent(), /edited on Mac after sync/);
    Object.assign(reference, { sourceId: 'native-source-2', previewId: 'png-preview-2' });
    const returned = await page.evaluate(async () => {
      const Y = window.Y;
      const desktop = editor.extensionManager.extensions.find(extension => extension.name === 'collaboration').options.document;
      const update = Y.encodeStateAsUpdate(desktop);
      Y.applyUpdate(window.ipadDocument, update);
      const children = window.ipadDocument.getXmlFragment('default').toArray();
      return { update: [...update], drawing: children.find(node => node.nodeName === 'image').getAttribute('drawing'), text: window.ipadDocument.getXmlFragment('default').toString() };
    });
    assert.deepEqual(returned.drawing, reference, 'desktop edits must preserve the native source and preview pair');
    assert.match(returned.text, /edited on Mac/);
    await page.reload();
    await page.waitForFunction(() => !!window.editor);
    await page.evaluate(async update => {
      const Y = window.Y;
      editor.commands.clearContent();
      const desktop = editor.extensionManager.extensions.find(extension => extension.name === 'collaboration').options.document;
      Y.applyUpdate(desktop, new Uint8Array(update));
    }, returned.update);
    await page.waitForFunction(() => document.querySelector('.note-image-host img')?.naturalWidth === 240);
    assert.deepEqual(await page.evaluate(() => editor.getJSON().content.find(node => node.type === 'image').attrs.drawing), reference);
    assert.match(await page.locator('.tiptap').textContent(), /edited on Mac/);
  } finally { await browser?.close(); await server.close(); }
});

test('Mac drawing sessions preserve existing draft slots, clean only new slots, and recover deleted targets as copies', async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", {value:"MacIntel"});
      Object.defineProperty(navigator, "userAgent", {value:"Mac browser"});
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command === 'edit_drawing') {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          if (window.outcome === 'save') editor.commands.setContent('<p>Removed by peer</p>');
          return { status: window.outcome, asCopy: false, hasChanges: false, expectedSourceId: null,
            source: { id: 'saved-source', path: '/source', file_type: 'json' }, preview: { id: 'saved-preview', path: '/preview', file_type: 'png' } };
        }
        if (command === 'drawing_committed') { window.acknowledged = args.imageId; return null; }
        if (command === 'add_update') throw new Error('Note storage unavailable');
        if (command === 'resolve_card_image') throw new Error('Not downloaded');
        throw new Error(`Unexpected command: ${command}`);
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/images.html`);
    await page.waitForFunction(() => !!window.editor);
    for (const existing of [true, false]) for (const status of ['empty', 'cancel', 'discarded', 'active']) {
      const ids = await page.evaluate(async ({ existing, status }) => {
        editor.commands.setContent(existing ? { type: 'doc', content: [{ type: 'image', attrs: { imageId: 'peer-slot', drawing: { version: 1, sourceId: null, previewId: null } } }, { type: 'paragraph' }] } : '<p></p>');
        window.outcome = status;
        const { openMacDrawing } = await import('/src/lib/mac-drawing.ts');
        await openMacDrawing(editor, 'note', existing ? { imageId: 'peer-slot', sourceId: null } : undefined);
        return editor.getJSON().content.filter(node => node.type === 'image').map(node => node.attrs.imageId);
      }, { existing, status });
      assert.deepEqual(ids, existing ? ['peer-slot'] : [], `${status}: only a slot created by this session may be automatically removed`);
    }
    await page.evaluate(async () => {
      editor.commands.setContent('<p>Resume typing</p>');
      editor.view.focus();
      window.outcome = 'cancel';
      const { openMacDrawing } = await import('/src/lib/mac-drawing.ts');
      await openMacDrawing(editor, 'note');
    });
    assert.equal(await page.evaluate(() => document.activeElement === editor.view.dom), true, 'closing the native canvas must leave the editor ready for typing');
    await page.keyboard.type('continued');
    assert.match(await page.locator('.tiptap').textContent(), /continued/);
    const recovered = await page.evaluate(async () => {
      editor.commands.setContent({ type: 'doc', content: [{ type: 'image', attrs: { imageId: 'peer-slot', drawing: { version: 1, sourceId: null, previewId: null } } }, { type: 'paragraph' }] });
      window.outcome = 'save';
      const { openMacDrawing } = await import('/src/lib/mac-drawing.ts');
      await openMacDrawing(editor, 'note', { imageId: 'peer-slot', sourceId: null });
      return { images: editor.getJSON().content.filter(node => node.type === 'image').map(node => node.attrs), text: editor.state.doc.textContent, acknowledged: window.acknowledged };
    });
    assert.equal(recovered.images.length, 1);
    assert.notEqual(recovered.images[0].imageId, 'peer-slot');
    assert.deepEqual(recovered.images[0].drawing, { version: 1, sourceId: 'saved-source', previewId: 'saved-preview' });
    assert.match(recovered.text, /Removed by peer/);
    assert.equal(recovered.acknowledged, 'peer-slot');
    const failedSave = await page.evaluate(async () => {
      const { openMacDrawing } = await import('/src/lib/mac-drawing.ts');
      const { saveQueue } = await import('/src/lib/saves.ts');
      const doc = editor.extensionManager.extensions.find(extension => extension.name === 'collaboration').options.document;
      const queueUpdate = update => saveQueue.enqueue('note', Array.from(update));
      doc.on('update', queueUpdate);
      window.acknowledged = null;
      try {
        const target = editor.getJSON().content.find(node => node.type === 'image').attrs;
        await openMacDrawing(editor, 'note', { imageId: target.imageId, sourceId: target.drawing.sourceId });
        return { acknowledged: window.acknowledged };
      } catch (error) {
        return { acknowledged: window.acknowledged, error: error.message };
      } finally {
        doc.off('update', queueUpdate);
        saveQueue.drop('note');
      }
    });
    assert.deepEqual(failedSave, { acknowledged: null, error: 'Could not save the note. Your drawing draft is retained.' });
  } finally { await browser?.close(); await server.close(); }
});

test('portable ink recovers drafts, publishes immutable editable sources, and protects missing or legacy ink', async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { value: 'Win32' }); Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }); window.assets = {};
      window.installTestBridge({ tauri: { invoke: async (cmd, args) => {
        if (cmd === 'save_file') { const id = crypto.randomUUID(); window.assets[id] = args.bytes; return { id, path: id, file_type: args.mimeType }; }
        if (cmd === 'read_file') { if (!window.assets[args.fileId]) throw new Error('Source not downloaded'); return { bytes: window.assets[args.fileId] }; }
        throw new Error(`Unexpected ${cmd}`);
      } } });
    });
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/images.html`);
    await page.evaluate(async () => {
      const { call } = await import('/src/lib/backend.ts');
      window.openInk = sourceId => { window.result = null; void call('edit_drawing', { moduleId: 'm', imageId: 'canvas', sourceId }).then(r => window.result = r); };
      window.openInk(null);
    });
    const paper = page.getByLabel('Drawing paper'); await paper.waitFor(); const box = await paper.boundingBox();
    const draw = async y => { await page.mouse.move(box.x+40,box.y+y); await page.mouse.down(); await page.mouse.move(box.x+160,box.y+y+40,{steps:8}); await page.mouse.up(); };
    const options = page.getByRole('button', {name:'Drawing options'});
    await options.click();
    await page.getByRole('menuitemradio', {name:'Grid'}).click();
    await page.getByRole('button', {name:'Pen',exact:true}).click();
    await page.getByLabel('Pen variants').getByRole('button', {name:'Pencil',exact:true}).click();
    await draw(40); await page.getByRole('button', { name: 'Close', exact: true }).click(); await page.waitForFunction(() => window.result?.status === 'cancel');
    assert.equal(await page.evaluate(() => window.result.hasChanges), true);
    await page.evaluate(() => window.openInk(null)); await paper.waitFor(); await page.getByText(/Recovered local draft/).waitFor();
    await page.evaluate(async () => {
      const { exclusiveWrite } = await import('/src/lib/write-lifecycle.ts');
      await exclusiveWrite(async () => {}, { kind: 'close' });
    });
    await page.waitForFunction(() => window.result?.status === 'cancel' && window.result.hasChanges);
    await page.evaluate(() => window.openInk(null));
    await page.getByText(/Recovered local draft/).waitFor();
    await page.getByRole('button', { name: 'Done', exact: true }).click(); await page.waitForFunction(() => window.result?.status === 'save');
    const first = await page.evaluate(() => ({ result: window.result, doc: JSON.parse(new TextDecoder().decode(new Uint8Array(window.assets[window.result.source.id]))) }));
    assert.equal(first.doc.version, 2); assert.equal(first.doc.portable.strokes.length, 1); assert.ok(first.doc.portable.strokes[0].points.length >= 8);
    assert.equal(first.doc.paperStyle, 'grid');
    assert.equal(first.doc.portable.strokes[0].tool, 'pencil');
    const preview = await page.evaluate(async id => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(window.assets[id])], {type:'image/png'}));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0);
      return {width:bitmap.width, height:bitmap.height, ruled:ctx.getImageData(56, 10, 1, 1).data[0] < 255};
    }, first.result.preview.id);
    assert.equal(preview.width, first.doc.width * 2);
    assert.ok(preview.height < 480 && preview.ruled);
    assert.equal(first.result.source.file_type, 'application/vnd.memnoter.drawing+json');
    assert.ok(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('portable-ink:'))));
    await page.evaluate(async source => { const { call } = await import('/src/lib/backend.ts'); await call('drawing_committed', { moduleId:'m',imageId:'canvas',draftId:window.result?.draftId }); window.openInk(source); }, first.result.source.id);
    await paper.waitFor();
    await options.click();
    await page.getByRole('menuitemradio', {name:'Grid',checked:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.mouse.move(box.x+50,box.y+50); await page.mouse.down();
    await paper.dispatchEvent('pointercancel', {pointerId:1,pointerType:'mouse'}); await page.mouse.up();
    if (process.env.BROWSER === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchMouseEvent', {type:'mousePressed',x:box.x+60,y:box.y+60,button:'left',buttons:1,clickCount:1,pointerType:'pen',force:.4});
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:box.x+90,y:box.y+90,button:'left',buttons:1,pointerType:'pen',force:.8});
      await cdp.send('Input.dispatchMouseEvent', {type:'mouseReleased',x:box.x+90,y:box.y+90,button:'left',buttons:0,clickCount:1,pointerType:'pen'});
      assert.ok(await page.evaluate(() => Object.keys(localStorage).filter(k=>k.startsWith('portable-ink:')).some(k=>JSON.parse(localStorage[k]).document.portable.strokes.some(s=>s.points.some(p=>Math.abs(p.pressure-.4)<.01)))));
      await page.getByRole('button',{name:'Undo',exact:true}).click();
      await page.getByRole('button', {name:'Drawing options'}).click();
      await page.getByLabel('Touch drawing').check();
      await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+200,y:box.y+200,radiusX:2,radiusY:2,force:.6}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box.x+250,y:box.y+240,radiusX:2,radiusY:2,force:.6}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      assert.equal(await page.evaluate(()=>JSON.parse(localStorage[Object.keys(localStorage).find(k=>k.startsWith('portable-ink:'))]).document.portable.strokes.length),2);
      await page.getByRole('button',{name:'Undo',exact:true}).click();
      await page.getByRole('button', {name:'Drawing options'}).click();
      await page.getByLabel('Touch drawing').uncheck(); await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:false}); await cdp.detach();
    }
    await page.getByRole('button', {name:'Pen',exact:true}).click();
    await page.getByRole('button', {name:'Marker',exact:true}).click(); await draw(140);
    await page.getByRole('button',{name:'Eraser',exact:true}).click(); await page.mouse.click(box.x+40,box.y+40);
    assert.equal(await page.evaluate(()=>JSON.parse(localStorage[Object.keys(localStorage).find(k=>k.startsWith('portable-ink:'))]).document.portable.strokes.length),1);
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    await page.getByRole('button', {name:'Undo',exact:true}).click(); await page.getByRole('button', {name:'Redo',exact:true}).click();
    await page.getByRole('button', {name:'Done',exact:true}).click(); await page.waitForFunction(() => window.result?.status === 'save');
    assert.equal(await page.evaluate(() => JSON.parse(new TextDecoder().decode(new Uint8Array(window.assets[window.result.source.id]))).portable.strokes.length), 2);
    assert.equal(await page.evaluate(id => JSON.parse(new TextDecoder().decode(new Uint8Array(window.assets[id]))).portable.strokes.length, first.result.source.id), 1);
    const secondSource = await page.evaluate(() => window.result.source.id);
    await page.evaluate(id => window.openInk(id), secondSource);
    await page.getByText('This drawing changed elsewhere.').waitFor();
    await page.getByRole('button', {name:'Save a copy',exact:true}).click();
    await page.waitForFunction(() => window.result?.status === 'save');
    assert.equal(await page.evaluate(() => window.result.asCopy), true);
    await page.evaluate(id => window.openInk(id), secondSource);
    await page.getByRole('button', {name:'Discard local changes',exact:true}).click();
    const confirmation = page.getByRole('alertdialog', {name:'Discard local changes?'});
    await confirmation.getByText('This removes the local draft and returns to the note. The drawing saved in the note is kept.').waitFor();
    await confirmation.getByRole('button', {name:'Discard local changes',exact:true}).click();
    await page.waitForFunction(() => window.result?.status === 'discarded');
    assert.equal(await page.evaluate(() => window.result.hasChanges), false);
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('portable-ink:'))), false);
    await page.evaluate(async () => {
      const { call } = await import('/src/lib/backend.ts'); await call('drawing_committed', {moduleId:'m',imageId:'canvas',draftId:window.result?.draftId});
      try { await call('edit_drawing', {moduleId:'m',imageId:'missing',sourceId:'missing'}); } catch(e) { window.missingError=String(e); }
      window.assets.legacy=Array.from(new TextEncoder().encode(JSON.stringify({version:1,nativeData:'AQID',width:1024,height:1440,geometry:'masked'})));
      try { await call('edit_drawing', {moduleId:'m',imageId:'legacy',sourceId:'legacy'}); } catch(e) { window.legacyError=String(e); }
    });
    assert.match(await page.evaluate(() => window.missingError), /not downloaded/); assert.match(await page.evaluate(() => window.legacyError), /unsupported or legacy/);
    const { readFile } = await import('node:fs/promises');
    const fixture = JSON.parse(await readFile(new URL('../../ios/Tests/Fixtures/native-descriptors.json', import.meta.url), 'utf8'));
    await page.evaluate(fixture => {
      window.assets.native = Array.from(new TextEncoder().encode(JSON.stringify(fixture)));
      window.openInk('native');
    }, fixture);
    await paper.waitFor();
    // The paper shows before its ink is painted.
    await page.waitForFunction(c => c.getContext('2d').getImageData(130,130,1,1).data[0] < 255 && c.getContext('2d').getImageData(30,50,1,1).data[3] > 0, await paper.elementHandle());
    const pixels = await paper.evaluate(c => {
      const ctx = c.getContext('2d');
      return [ctx.getImageData(130,130,1,1).data[0], ctx.getImageData(190,130,1,1).data[0], ctx.getImageData(30,50,1,1).data[0]];
    });
    assert.ok(pixels[0] < 255 && pixels[0] > 100, 'transformed translucent ink is visible');
    assert.deepEqual(pixels.slice(1), [255,255], 'clipped-away and untransformed ink must stay white');
    const rotated = await paper.evaluate(async c => {
      const {parseInk, paintInk, hitInk} = await import('/src/lib/portable-ink.ts');
      const doc = parseInk(JSON.parse(new TextDecoder().decode(new Uint8Array(window.assets.native))));
      doc.portable.strokes[0].transform = [0,1,-1,0,200,100];
      const copy = document.createElement('canvas'); copy.width=c.width; copy.height=c.height;
      paintInk(copy,doc);
      return { visible:copy.getContext('2d').getImageData(150,130,1,1).data[0],
        clipped:copy.getContext('2d').getImageData(150,190,1,1).data[0],
        hit:hitInk(doc.portable.strokes[0],150,130), miss:hitInk(doc.portable.strokes[0],150,190) };
    });
    assert.ok(rotated.visible<255); assert.equal(rotated.clipped,255);
    assert.equal(rotated.hit,true); assert.equal(rotated.miss,false);
    const eraserButton = page.getByRole('button', {name:'Eraser', exact:true});
    await eraserButton.click();
    await eraserButton.click();
    await page.getByRole('button', {name:'Pixel eraser', exact:true}).click();
    await page.mouse.move(box.x+133, box.y+110);
    await page.mouse.down();
    await page.mouse.move(box.x+133, box.y+150);
    await page.mouse.up();
    const erasedPixels = await paper.evaluate(c => [110,133,153,190].map(x =>
      c.getContext('2d').getImageData(x,130,1,1).data[0]));
    assert.ok(erasedPixels[0] < 255 && erasedPixels[2] < 255, 'native ink survives on both sides');
    assert.equal(erasedPixels[1], 255, 'sweeping between pointer samples removes pixels');
    assert.equal(erasedPixels[3], 255, 'existing clipped ink stays hidden');
    await page.getByRole('button', {name:'Undo', exact:true}).click();
    await page.getByRole('button',{name:'Eraser',exact:true}).click();
    await page.getByRole('button', {name:'Object eraser', exact:true}).click();
    await page.mouse.click(box.x+190, box.y+130);
    const draftInk = () => page.evaluate(() => JSON.parse(localStorage[Object.keys(localStorage).find(k=>k.startsWith('portable-ink:'))]).document);
    assert.equal((await draftInk()).portable.strokes.length, 1, 'clipped area must not hit hidden ink');
    await page.mouse.click(box.x+130, box.y+130);
    assert.equal((await draftInk()).portable.strokes.length, 0, 'transformed visible ink is erasable');
    await page.getByRole('button',{name:'Undo',exact:true}).click();
    assert.deepEqual((await draftInk()).portable.strokes, fixture.portable.strokes);
    await page.getByRole('button',{name:'Pen',exact:true}).click(); await draw(240);
    await page.getByRole('button',{name:'Done',exact:true}).click(); await page.waitForFunction(()=>window.result?.status==='save');
    const nativeEdit = await page.evaluate(() => ({id:window.result.source.id, doc:JSON.parse(new TextDecoder().decode(new Uint8Array(window.assets[window.result.source.id])))}));
    assert.equal(nativeEdit.doc.version,2); assert.equal(nativeEdit.doc.portable.version,2);
    assert.equal(nativeEdit.doc.nativeData,fixture.nativeData);
    assert.deepEqual(nativeEdit.doc.portable.strokes[0],fixture.portable.strokes[0]);
    assert.equal(nativeEdit.doc.portable.strokes[1].tool,'pen');
    await page.evaluate(async id => {
      const {call}=await import('/src/lib/backend.ts'); await call('drawing_committed',{moduleId:'m',imageId:'canvas',draftId:window.result?.draftId}); window.openInk(id);
    }, nativeEdit.id);
    await paper.waitFor(); await page.getByRole('button',{name:'Eraser',exact:true}).click();
    await page.mouse.click(box.x+130,box.y+130);
    await page.getByRole('button',{name:'Done',exact:true}).click(); await page.waitForFunction(()=>window.result?.status==='save');
    const selected = await page.evaluate(()=>JSON.parse(new TextDecoder().decode(new Uint8Array(window.assets[window.result.source.id]))));
    assert.equal(selected.nativeData,fixture.nativeData); assert.equal(selected.portable.strokes.length,1);
    assert.equal(selected.portable.strokes[0].tool,'pen', 'stale archive must not resurrect erased indexed ink');
    await page.evaluate(async ()=>{const {call}=await import('/src/lib/backend.ts');await call('drawing_committed',{moduleId:'m',imageId:'canvas',draftId:window.result?.draftId});});
    await page.evaluate(async () => {
      const {openMacDrawing} = await import('/src/lib/mac-drawing.ts');
      window.editor.commands.setContent('<p>Portable note</p>'); window.noteDone=false;
      void openMacDrawing(window.editor,'m').then(()=>window.noteDone=true);
    });
    await paper.waitFor(); await draw(220);
    await page.getByRole('button',{name:'Done',exact:true}).click(); await page.waitForFunction(()=>window.noteDone);
    const note = await page.evaluate(()=>{
      const ref=window.editor.getJSON().content.find(n=>n.type==='image').attrs.drawing;
      return {ref, source:JSON.parse(new TextDecoder().decode(new Uint8Array(window.assets[ref.sourceId]))), preview:!!window.assets[ref.previewId], drafts:Object.keys(localStorage).filter(k=>k.startsWith('portable-ink:'))};
    });
    assert.equal(note.source.portable.strokes.length,1); assert.equal(note.preview,true); assert.deepEqual(note.drafts,[]);
  } finally { await browser?.close(); await server.close(); }
});


test('portable Apple round-trip fixture retains authoritative ink and rejects unknown geometry', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parseInk } = await import('../src/lib/portable-ink.ts');
  const fixture = JSON.parse(await readFile(new URL('../../ios/Tests/Fixtures/portable-drawing.json', import.meta.url), 'utf8'));
  const ink = parseInk(fixture);
  const { paperStyle: _paperStyle, ...legacy } = fixture;
  assert.equal(parseInk(legacy).paperStyle, 'blank');
  assert.equal(parseInk({...legacy, paperStyle:'unknown'}).paperStyle, 'blank');
  assert.equal(ink.nativeData, 'AQID');
  assert.deepEqual(ink.portable.strokes[0].points, [{x:30,y:40,pressure:1},{x:70,y:80,pressure:.5}]);
  assert.throws(() => parseInk({...fixture, portable:{version:3,strokes:[]}}), /unsupported/);
  assert.throws(() => parseInk({...fixture, portable:null}), /unsupported/);
  const native = JSON.parse(await readFile(new URL('../../ios/Tests/Fixtures/native-descriptors.json', import.meta.url), 'utf8'));
  assert.deepEqual(parseInk(native).portable.strokes, native.portable.strokes);
  const descriptor = native.portable.strokes[0];
  for (const change of [{nativeIndex:-1}, {nativeIndex:.5}, {transform:[1,0]}, {points:[{...descriptor.points[0],width:Infinity}]}, {mask:[{command:'cubic',coordinates:[1,2]}]}]) {
    assert.throws(()=>parseInk({...native,portable:{version:2,strokes:[{...descriptor,...change}]}}), /unsupported/);
  }
  assert.throws(()=>parseInk({...native,nativeData:''}), /unsupported/);
  const {inkCanvasSize}=await import('../src/lib/portable-ink.ts');
  const long = parseInk({...native,height:100000});
  const size = inkCanvasSize(long);
  assert.ok(size.width*size.height < 4_220_000 && size.height<=16384);
  assert.equal(long.portable.strokes[0].points[0].x,-10);
});

test('handwriting documents round-trip between the iPad and desktop without losing ink, images or the view', async () => {
  const { readFile, writeFile } = await import('node:fs/promises');
  const { decodeHandwriting, encodeHandwriting, encodeTrailer, UnsupportedHandwritingVersion } = await import('../src/lib/handwriting-archive.ts');
  const fixtures = new URL('../../ios/Tests/Fixtures/', import.meta.url);
  // Written by HandwritingArchiveTests on the iPad simulator.
  const ipadBytes = new Uint8Array(await readFile(new URL('handwriting-ipad.memink', fixtures)));
  const ipad = await decodeHandwriting(ipadBytes);
  assert.equal(ipad.version, 2);
  assert.equal(ipad.layout, 'whiteboard');
  assert.equal(ipad.paper, 'lined');
  assert.deepEqual(ipad.origin, { x: -512, y: 300 });
  assert.deepEqual(ipad.viewport, { x: -400, y: 420, zoom: 1.25 });
  assert.deepEqual(ipad.images.map(image => image.frame), [{ x: -480, y: 340, width: 160, height: 120 }]);
  assert.deepEqual([...ipad.images[0].bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.deepEqual(ipad.portable.strokes.map(stroke => [stroke.kind, stroke.nativeIndex, stroke.tool]), [['native', 0, 'com.apple.ink.pen'], ['native', 1, 'com.apple.ink.marker']]);

  // The desktop erases the pen stroke, draws a line and switches to grid paper.
  const line = { tool: 'pen', color: '#2455da', width: 4, points: [{ x: 200, y: 80, pressure: .75 }, { x: 320, y: 120, pressure: .75 }] };
  // JSON keeps no negative zero, so compare through it.
  const edited = JSON.parse(JSON.stringify({ paper: 'grid', viewport: { x: -300, y: 400, zoom: .75 }, portable: { version: 2, strokes: [ipad.portable.strokes[1], line] } }));
  Object.assign(edited, { ...ipad, ...edited });
  const desktopBytes = await encodeHandwriting(edited, 'portable');
  const desktop = await decodeHandwriting(desktopBytes);
  assert.equal(desktop.version, 3);
  assert.deepEqual(desktop.portable, edited.portable);
  assert.deepEqual(desktop.native, ipad.native, 'the iPad strokes keep their PencilKit basis');
  assert.deepEqual(desktop.imageSection, ipad.imageSection);
  assert.deepEqual([desktop.paper, desktop.viewport, desktop.origin], ['grid', edited.viewport, ipad.origin]);
  // HandwritingArchiveTests reads this file on the iPad simulator.
  const fixture = new URL('handwriting-desktop.memink', fixtures);
  if (process.env.WRITE_FIXTURES === '1') await writeFile(fixture, desktopBytes);
  assert.deepEqual((await decodeHandwriting(new Uint8Array(await readFile(fixture)))).portable, edited.portable);

  // A Mac save is native: released iPads read it, and its copy stays current.
  const native = await decodeHandwriting(await encodeHandwriting(ipad, 'native'));
  assert.equal(native.version, 2);
  assert.deepEqual(native.portable, JSON.parse(JSON.stringify(ipad.portable)));
  // An older iPad that rewrites the ink can leave the old copy after it.
  const bare = await encodeHandwriting({ ...ipad, portable: null }, 'native');
  const changed = ipad.native.slice(); changed[changed.length - 1] ^= 1;
  const trailer = await encodeTrailer(ipad.native, ipad.portable);
  const stale = new Uint8Array([...bare.subarray(0, bare.length - ipad.native.length), ...changed, ...trailer]);
  const opened = await decodeHandwriting(stale);
  assert.equal(opened.portable, null);
  assert.equal(opened.native.length, changed.length + trailer.length, 'PencilKit reads past a stale copy');

  const manifest = new TextDecoder().decode(ipadBytes.subarray(16, 16 + new DataView(ipadBytes.buffer, ipadBytes.byteOffset + 8, 4).getUint32(0, true)));
  const future = ipadBytes.slice();
  future.set(new TextEncoder().encode('"version":9'), 16 + manifest.indexOf('"version":2'));
  await assert.rejects(decodeHandwriting(future), UnsupportedHandwritingVersion);
});

test('desktop Files creates, draws in and reopens handwriting and whiteboards, and edits an iPad document', async () => {
  const { readFile } = await import('node:fs/promises');
  const { decodeHandwriting } = await import('../src/lib/handwriting-archive.ts');
  const ipadBytes = await readFile(new URL('../../ios/Tests/Fixtures/handwriting-ipad.memink', import.meta.url));
  const server = await createServer({ logLevel: 'error' });
  await server.listen();
  // BROWSER=chromium runs this as Windows does; the Mac adds PencilKit, faked here as unavailable.
  for (const platform of ['Win32', 'MacIntel']) {
    const browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const base = { moduleId: 'm1', moduleName: 'Algebra', pageCount: null, available: true, kind: 'handwriting', createdAt: 0 };
    const files = new Map([['ipad', { record: { ...base, id: 'ipad', name: 'Lecture board.memink', size: ipadBytes.length, contentId: 'ipad-0' }, bytes: ipadBytes }]]);
    const saves = [];
    await page.route('**/handwriting-test-core', async route => {
      const { command, args } = route.request().postDataJSON();
      let result = [];
      if (command === 'modules') result = [{ id: 'm1', name: 'Algebra', heading_numbering: false }];
      if (command === 'get_content') result = { state: [], updates: [], files: [] };
      if (command === 'list_documents') result = [...files.values()].map(file => file.record);
      if (command === 'add_document_bytes') {
        const id = `new-${files.size}`;
        files.set(id, { record: { ...base, id, name: args.name, size: args.bytes.length, contentId: `${id}-0` }, bytes: Buffer.from(args.bytes) });
        result = files.get(id).record;
      }
      if (command === 'read_document_content') {
        const file = files.get(args.id);
        result = { contentId: file.record.contentId, base64: file.bytes.toString('base64'), dirty: false };
      }
      if (command === 'save_document_content' || command === 'publish_document') {
        const file = [...files.values()].find(file => file.record.id === args.id);
        if (command === 'save_document_content') {
          file.bytes = Buffer.from(args.bytesBase64, 'base64');
          file.record = { ...file.record, contentId: `${args.id}-${saves.push(args.id)}` };
        }
        result = file.record;
      }
      // An unbundled Mac build can't run PencilKit, so the web canvas takes over.
      if (command === 'edit_handwriting') { await route.fulfill({ json: { status: 'unsupported' } }); return; }
      if (command === 'convert_ink') { await route.fulfill({ status: 500, json: { message: 'PencilKit is unavailable in this browser' } }); return; }
      if (command.startsWith('plugin:')) result = 0;
      await route.fulfill({ json: result });
    });
    await page.addInitScript(platform => {
      Object.defineProperty(navigator, 'platform', { value: platform });
      Object.defineProperty(navigator, 'userAgent', { value: platform });
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 0 });
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        const response = await fetch('/handwriting-test-core', { method: 'POST', body: JSON.stringify({ command, args }) });
        if (!response.ok) throw new Error((await response.json()).message);
        return response.json();
      } } });
    }, platform);
    const origin = `http://localhost:${server.httpServer.address().port}`;
    const surface = name => page.locator(`canvas[aria-label="${name}"]`);
    const draw = async (canvas, from, to) => {
      const box = await canvas.boundingBox();
      await page.mouse.move(box.x + from[0], box.y + from[1]);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + from[0] + (to[0] - from[0]) * i / 12, box.y + from[1] + (to[1] - from[1]) * i / 12);
      await page.mouse.up();
    };
    const saved = async id => {
      // Leaving the document saves it.
      await page.getByRole('button', { name: /^Files(?: |$)/ }).first().click();
      for (let i = 0; i < 100 && !saves.includes(id); i++) await new Promise(resolve => setTimeout(resolve, 100));
      return decodeHandwriting(new Uint8Array(files.get(id).bytes));
    };
    const inked = async (name, x, y) => (await surface(name)).evaluate((canvas, [x, y]) => {
      const scale = canvas.width / canvas.clientWidth;
      const [r, g, b] = canvas.getContext('2d').getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data;
      return r + g + b < 600;
    }, [x, y]);

    for (const [label, layout, name, id] of [['New whiteboard', 'whiteboard', 'Whiteboard', 'new-1'], ['New handwriting document', 'continuous', 'Handwriting page', 'new-2']]) {
      await page.goto(`${origin}/files`);
      await page.getByRole('button', { name: 'Create or add files' }).click();
      await page.getByRole('menuitem', { name: label }).click();
      const canvas = surface(name);
      await canvas.waitFor();
      const created = await decodeHandwriting(new Uint8Array(files.get(id).bytes));
      assert.equal(created.layout, layout);
      assert.equal(created.version, 3, `${platform} without PencilKit writes portable ink`);
      await page.waitForFunction(() => !document.querySelector('[data-handwriting-document] [role=toolbar] button[aria-label=Pen]')?.disabled);
      // A page is 1px tall and off to the side for its first frame, before its pane is measured.
      await page.waitForFunction(name => document.querySelector(`canvas[aria-label="${name}"]`)?.clientHeight > 1, name);
      await draw(canvas, [200, 200], [420, 300]);
      const file = await saved(id);
      assert.equal(file.portable.strokes.length, 1);
      assert.equal(file.portable.strokes[0].tool, 'pen');
      // Reopen and see the ink where it was drawn.
      await page.goto(`${origin}/files/${id}`);
      await surface(name).waitFor();
      await page.waitForFunction(([name, x, y]) => {
        const canvas = document.querySelector(`canvas[aria-label="${name}"]`);
        if (!canvas?.width) return false;
        const scale = canvas.width / canvas.clientWidth;
        const [r, g, b] = canvas.getContext('2d').getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data;
        return r + g + b < 600;
      }, [name, 310, 250]);
      assert.equal(await inked(name, 310, 250), true);
    }

    // The iPad's board: its ink, image, paper and view survive a desktop edit.
    await page.goto(`${origin}/files/ipad`);
    const board = surface('Whiteboard');
    await board.waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-handwriting-document] [role=toolbar] button[aria-label=Pen]')?.disabled);
    await draw(board, [80, 80], [200, 120]);
    const ipad = await decodeHandwriting(new Uint8Array(ipadBytes));
    const edited = await saved('ipad');
    assert.deepEqual(edited.portable.strokes.slice(0, 2), JSON.parse(JSON.stringify(ipad.portable.strokes)));
    assert.equal(edited.portable.strokes.length, 3);
    assert.deepEqual([edited.layout, edited.paper, edited.origin, edited.native, edited.imageSection],
      [ipad.layout, ipad.paper, ipad.origin, ipad.native, ipad.imageSection]);
    assert.ok(edited.viewport && edited.preview.length > 0);
    assert.deepEqual(errors, []);
    await browser.close();
  }
});
