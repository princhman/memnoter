import assert from 'node:assert/strict';
import test from 'node:test';
import { toast } from 'sonner';
import { captureSymbolTarget } from '../src/components/word-editor/story-edit.ts';
import { preparePrintImages } from '../src/components/word-editor/metafiles.ts';
import { connectImageInsertion } from '../src/components/word-editor/insert-image.ts';

test('the symbol dialog keeps the original header, footer or note selection when focus moves', () => {
  for (const kind of ['header', 'footer', 'footnote', 'endnote']) {
    const note = kind.endsWith('note');
    const body = { state: { selection: { from: 1, to: 20 } } };
    const view = {
      state: { doc: {}, selection: { from: 2, to: 3 } },
      dom: { closest: selector => selector.includes('data-note') === note
        ? { dataset: note ? { noteKind: kind, noteId: '4' } : { hfKind: kind, hfRId: 'rId4' } }
        : null },
    };
    let activeView = view;
    const calls = [];
    const engine = { getView: () => body, replaceCanonicalStoryText: args => calls.push(args) };
    const editor = { current: { getEditor: () => engine, getEditorRef: () => ({ getActiveView: () => activeView }) } };
    const insert = captureSymbolTarget(editor);
    activeView = body;
    assert.deepEqual(insert('©'), { view, end: 3 });
    assert.deepEqual(calls, [{ view, story: note ? { kind, id: 4 } : { kind, rId: 'rId4' }, intent: { from: 2, to: 3, text: '©' } }]);
    view.state.doc = {};
    assert.equal(insert('®'), null, 'a stale dialog cannot replace newer text');
    assert.equal(calls.length, 1);
  }
});

test('printing converts an offscreen WMF and waits for the resulting PNG to decode', async () => {
  // WMF header, set window extent, draw rectangle, end of file.
  const words = new Uint16Array([1, 9, 0x300, 24, 0, 0, 7, 0, 0, 5, 0, 0x20c, 50, 50, 7, 0, 0x41b, 40, 40, 10, 10, 3, 0, 0]);
  const started = Promise.withResolvers(), decoded = Promise.withResolvers();
  const image = {
    src: 'data:image/x-wmf;base64,' + Buffer.from(words.buffer).toString('base64'),
    decode() { started.resolve(this.src); return decoded.promise; },
  };
  let finished = false;
  const ready = preparePrintImages({ querySelectorAll: () => [image] }).then(() => { finished = true; });
  assert.match(await started.promise, /^data:image\/png;base64,/);
  assert.equal(finished, false);
  decoded.resolve();
  await ready;
  assert.equal(finished, true);
});

test('one drop inserts all readable images in order and reports an unreadable sibling', async t => {
  const errors = t.mock.method(toast, 'error', () => {});
  const pasted = Promise.withResolvers();
  const host = new EventTarget();
  host.querySelector = () => null;
  const view = {
    dom: { closest: () => host }, editable: true,
    state: { doc: {}, selection: { eq: () => true, $from: { before: () => 0 } } },
    pasteHTML: html => { pasted.resolve(html); return true; }, focus() {},
  };
  const globals = {
    document: { elementsFromPoint: () => [] },
    ClipboardEvent: class extends Event {},
    DragEvent: class extends Event {},
    FileReader: class { readAsDataURL(file) { this.result = file.name; this.onload(); } },
    Image: class {
      naturalWidth = 300;
      naturalHeight = 200;
      async decode() { if (this.src === 'broken.png') throw new Error('corrupt'); }
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key]; });
  }
  connectImageInsertion(view);
  const drop = new DragEvent('drop', { cancelable: true });
  drop.dataTransfer = { files: ['first.png', 'broken.png', 'last.png'].map(name => ({ name, type: 'image/png' })) };
  host.dispatchEvent(drop);
  assert.ok(drop.defaultPrevented);
  const html = await pasted.promise;
  assert.deepEqual([...html.matchAll(/src="([^"]+)"/g)].map(match => match[1]), ['first.png', 'last.png']);
  assert.equal(errors.mock.callCount(), 1);
  assert.match(errors.mock.calls[0].arguments[0], /broken.png/);
});
