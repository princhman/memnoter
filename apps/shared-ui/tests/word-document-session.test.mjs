import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mockIPC } from '@tauri-apps/api/mocks';
const events = new EventTarget();
globalThis.window = { setTimeout, clearTimeout, addEventListener: events.addEventListener.bind(events) };
const { openWordDocument } = await import('../src/lib/word-document-session.ts');
const { queryClient } = await import('../src/lib/query-client.ts');
const bytes = value => new TextEncoder().encode(value).buffer;
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
let sequence = 0;
function setup(t, handler = () => {}) {
  const record = { id: String(++sequence), moduleId: 'module', name: 'Essay.docx', contentId: 'base', available: true, kind: 'docx', size: 10 };
  let current = { ...record };
  const writes = [];
  mockIPC(async (command, args) => {
    assert.equal(command, 'core');
    const result = await handler(args.command, args.args, current, writes);
    if (result !== undefined) return result;
    if (args.command === 'read_document_content') return { contentId: current.contentId, base64: btoa('remote') };
    if (args.command === 'save_document_content') {
      writes.push(args.args);
      current = { ...current, id: args.args.id, contentId: 'saved-' + writes.length };
      return current;
    }
    if (args.command === 'publish_document') return { ...current, id: args.args.id };
    throw new Error('Unexpected command ' + args.command);
  });
  const session = openWordDocument(record);
  t.after(() => { session.discard(); queryClient.clear(); });
  return { session, record, writes };
}
test('serialization throws become visible failures and retry retains the edit', async t => {
  const { session, record, writes } = setup(t);
  await session.refresh(record);
  let fail = true;
  const serialize = () => { if (fail) throw new Error('serialization failed'); return Promise.resolve(bytes('essay')); };
  session.attach(serialize); session.change();
  assert.equal(await session.flush(), false);
  assert.match(session.getSnapshot().error, /serialization failed/);
  fail = false;
  assert.equal(await session.flush(), true);
  assert.equal(atob(writes[0].bytesBase64), 'essay');
});
test('one conflict copy receives typing that arrives during a stale save', async t => {
  const saving = deferred(); let copies = 0; let entered = false;
  const { session, record, writes } = setup(t, async (command, args, current) => {
    if (command === 'save_document_content' && !entered) {
      entered = true; await saving.promise; throw new Error('STALE_DOCUMENT_CONTENT');
    }
    if (command === 'resolve_document_conflict') {
      copies++; writes.push(args);
      return { ...current, id: 'copy', contentId: 'copy-base' };
    }
  });
  await session.refresh(record);
  let value = 'first';
  session.attach(() => Promise.resolve(bytes(value))); session.change();
  const first = session.flush();
  await new Promise(r => setImmediate(r));
  value = 'second'; session.change(); saving.resolve();
  assert.equal(await first, true);
  assert.equal(await session.flush(true), true);
  assert.equal(copies, 1);
  assert.equal(writes.at(-1).id, 'copy');
  assert.equal(atob(writes.at(-1).bytesBase64), 'second');
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'remote');
});
test('a waiting view takes ownership after the closing view finishes releasing it', async t => {
  for (const dirty of [false, true]) {
    const { session, record, writes } = setup(t);
    await session.refresh(record);
    const capture = deferred();
    const first = () => capture.promise;
    const second = () => Promise.resolve(bytes('reopened'));
    assert.equal(session.attach(first), true);
    if (dirty) session.change(first);
    let owned = session.attach(second);
    assert.equal(owned, false);
    const unsubscribe = session.subscribe(() => { owned = session.attach(second); });
    const closing = session.detach(first);
    if (dirty) assert.equal(owned, false, 'the old snapshot stays locked until its capture is written');
    capture.resolve(bytes('last edit'));
    assert.equal(await closing, true);
    assert.equal(owned, true, 'release wakes an already mounted view without a new content change');
    assert.equal(writes.length, dirty ? 1 : 0);
    unsubscribe();
  }
});
test('a foreign view cannot replace or detach the editing serializer', async t => {
  const { session, record, writes } = setup(t);
  await session.refresh(record);
  const first = () => Promise.resolve(bytes('first'));
  const second = () => Promise.resolve(bytes('second'));
  assert.equal(session.attach(first), true);
  assert.equal(session.attach(second), false);
  await session.detach(second);
  session.change(first);
  await session.flush();
  assert.equal(atob(writes[0].bytesBase64), 'first');
});
test('pending refresh is replayed after the local edit is durable', async t => {
  let reads = 0;
  const { session, record } = setup(t, command => { if (command === 'read_document_content') reads++; });
  await session.refresh(record);
  session.attach(() => Promise.resolve(bytes('essay'))); session.change();
  await session.refresh({ ...record, contentId: 'new-remote' });
  await session.flush();
  await new Promise(r => setImmediate(r));
  assert.equal(reads, 2);
  assert.equal(session.getSnapshot().downloading, false);
});
test('read receipt differing from query clears downloading', async t => {
  const { session, record } = setup(t);
  await session.refresh({ ...record, contentId: 'outdated-query' });
  assert.equal(session.getSnapshot().downloading, false);
  assert.ok(session.getSnapshot().bytes);
});
test('a stale query after autosave does not reopen the current editing snapshot', async t => {
  const gate = deferred(); let reads = 0;
  const { session, record, writes } = setup(t, async command => { if (command === 'read_document_content' && ++reads === 3) await gate.promise; });
  await session.refresh(record);
  const revision = session.getSnapshot().revision;
  let text = 'latest typing';
  session.attach(() => Promise.resolve(bytes(text))); session.change();
  await session.refresh(record);
  await session.flush();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.getSnapshot().revision, revision, 'the live editor keeps its input and reading position');
  assert.equal(session.getSnapshot().downloading, false);
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'latest typing');
  text = 'second save'; session.change(); await session.flush();
  const reading = session.refresh({ ...record, contentId: 'saved-1' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.getSnapshot().downloading, false, 'a superseded receipt must leave typing admitted during validation');
  text = 'edit during receipt check'; session.change();
  gate.resolve(); await reading;
  await session.flush(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'edit during receipt check');
  assert.equal(writes.at(-1).expectedContentId, 'saved-2');
  assert.equal(session.getSnapshot().revision, revision);
});
test('close during a save captures the newest generation before destroying the editor', async t => {
  const gate = deferred(); let first = true;
  const { session, record, writes } = setup(t, async command => {
    if (command === 'save_document_content' && first) { first = false; await gate.promise; }
  });
  await session.refresh(record);
  let value = 'one';
  const serialize = () => Promise.resolve(bytes(value));
  session.attach(serialize); session.change();
  const saving = session.flush();
  await new Promise(r => setImmediate(r));
  value = 'two'; session.change();
  const closing = session.detach(serialize);
  gate.resolve();
  await saving;
  assert.equal(await closing, true);
  assert.equal(atob(writes.at(-1).bytesBase64), 'two');
});
test('disk failure retains serialized bytes for a detached retry', async t => {
  let fail = true;
  const { session, record, writes } = setup(t, command => {
    if (command === 'save_document_content' && fail) throw new Error('disk full');
  });
  await session.refresh(record);
  const serialize = () => Promise.resolve(bytes('survives'));
  session.attach(serialize); session.change();
  const reopened = () => Promise.resolve(bytes('stale reopened content'));
  let owned = session.attach(reopened);
  const unsubscribe = session.subscribe(() => { owned = session.attach(reopened); });
  assert.equal(await session.detach(serialize), false);
  assert.equal(owned, false, 'failed release keeps the older view read-only');
  fail = false;
  assert.equal(await session.flush(true), true);
  assert.equal(owned, true, 'the view can take ownership after the retained edit is durable');
  assert.equal(atob(writes[0].bytesBase64), 'survives');
  unsubscribe();
});
test('failed disk writes retry automatically with retained bytes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let attempts = 0;
  const { session, record, writes } = setup(t, command => {
    if (command === 'save_document_content' && ++attempts === 1) throw new Error('disk full');
  });
  await session.refresh(record);
  const serialize = () => Promise.resolve(bytes('retry me'));
  session.attach(serialize); session.change();
  assert.equal(await session.detach(serialize), false);
  t.mock.timers.tick(500);
  await new Promise(r => setImmediate(r));
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(atob(writes[0].bytesBase64), 'retry me');
});
test('clean and saved detached sessions release cached bytes one minute after closing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const dirty of [false, true]) {
    const { session, record } = setup(t);
    await session.refresh(record);
    const serialize = () => Promise.resolve(bytes('captured on close'));
    session.attach(serialize);
    if (dirty) session.change(serialize);
    await session.detach(serialize);
    t.mock.timers.tick(15000);
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(45000);
    assert.equal(session.getSnapshot().bytes, null, `cached bytes expire after a ${dirty ? 'saved' : 'clean'} close`);
    const reopened = openWordDocument(record);
    assert.notEqual(reopened, session);
    t.after(() => reopened.discard());
  }
});
test('reopening during a detached save cannot edit an older snapshot', async t => {
  const gate = deferred();
  const { session, record } = setup(t, async command => { if (command === 'save_document_content') await gate.promise; });
  await session.refresh(record);
  const serialize = () => Promise.resolve(bytes('latest'));
  session.attach(serialize); session.change();
  const closing = session.detach(serialize);
  assert.equal(session.attach(() => Promise.resolve(bytes('old snapshot'))), false);
  const revision = session.getSnapshot().revision;
  gate.resolve();
  await closing;
  assert.ok(session.getSnapshot().revision > revision);
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'latest');
});
test('a remote revision may return to previously loaded content', async t => {
  let contentId = 'base';
  const { session, record } = setup(t, command => {
    if (command === 'read_document_content') return { contentId, base64: btoa(contentId) };
  });
  await session.refresh(record);
  contentId = 'remote';
  await session.refresh({ ...record, contentId });
  contentId = 'base';
  await session.refresh(record);
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'base');
});
test('autosave adapts to measured serialization time and waits for browser idle', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0, duration = 0, calls = 0, idle;
  t.mock.method(performance, 'now', () => now);
  window.requestIdleCallback = callback => { idle = callback; return 1; };
  window.cancelIdleCallback = () => { idle = undefined; };
  t.after(() => { delete window.requestIdleCallback; delete window.cancelIdleCallback; });
  const { session, record } = setup(t);
  await session.refresh(record);
  session.attach(() => { calls++; now += duration; return Promise.resolve(bytes('essay')); });
  for (const [cost, delay] of [[20, 1500], [200, 3000], [1000, 10000]]) {
    duration = cost;
    session.change(); await session.flush();
    const previous = calls;
    session.change();
    t.mock.timers.tick(delay - 1);
    assert.equal(idle, undefined);
    t.mock.timers.tick(1);
    assert.equal(typeof idle, 'function');
    assert.equal(calls, previous, 'debounce schedules idle work without serializing yet');
    const callback = idle; idle = undefined; callback();
    await new Promise(r => setImmediate(r));
    assert.equal(calls, previous + 1);
  }
});
test('continuous typing still saves within thirty seconds and explicit flush skips idle', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  window.requestIdleCallback = (callback, options) => setTimeout(callback, options.timeout);
  window.cancelIdleCallback = handle => clearTimeout(handle);
  t.after(() => { delete window.requestIdleCallback; delete window.cancelIdleCallback; });
  let calls = 0;
  const { session, record } = setup(t);
  await session.refresh(record);
  session.attach(() => { calls++; return Promise.resolve(bytes('essay')); });
  session.change();
  for (let second = 1; second <= 30; second++) {
    t.mock.timers.tick(1000);
    session.change();
    await new Promise(r => setImmediate(r));
  }
  assert.equal(calls, 1);
  await session.flush(true);
  assert.equal(calls, 2, 'hide/close/quit serialize immediately instead of waiting for idle');
});
test('a live session continues in its recovered copy after the original module is deleted', async t => {
  let removed = false;
  let copy;
  const { session, record, writes } = setup(t, (command, args, current) => {
    if (command === 'save_document_content' && removed) {
      if (args.id === record.id) throw new Error('STALE_DOCUMENT_CONTENT');
      assert.equal(args.id, 'recovered');
      writes.push(args);
      copy = { ...copy, contentId: 'latest' };
      return copy;
    }
    if (command === 'resolve_document_conflict') {
      writes.push(args);
      copy = { ...current, id: 'recovered', moduleId: 'surviving-module', contentId: 'recovered-base' };
      return copy;
    }
    if (command === 'publish_document' && removed) return copy;
    if (command === 'read_document_content' && removed) throw new Error('Document not found');
    if (command === 'list_documents') return removed ? [copy] : [current];
  });
  await session.refresh(record);
  let value = 'autosaved';
  session.attach(() => Promise.resolve(bytes(value)));
  session.change(); await session.flush();
  value = 'newer typing'; session.change(); removed = true;
  assert.equal(await session.flush(true), true);
  assert.equal(session.getSnapshot().pending, false);
  assert.equal(atob(writes.at(-1).bytesBase64), 'newer typing');
  value = 'typing after recovery'; session.change();
  assert.equal(await session.flush(true), true);
  assert.equal(writes.at(-1).id, 'recovered');
  assert.equal(atob(writes.at(-1).bytesBase64), 'typing after recovery');
});

test('closing during background serialization captures newer typing before teardown', async t => {
  const background = deferred();
  const { session, record, writes } = setup(t);
  await session.refresh(record);
  let value = 'first';
  const serialize = mode => mode === 'immediate' ? Promise.resolve(bytes(value)) : background.promise;
  session.attach(serialize); session.change();
  const saving = session.flush(false, 'background');
  value = 'edit during background save'; session.change();
  const closing = session.detach(serialize);
  value = 'destroyed editor';
  background.resolve(bytes('first'));
  await saving;
  assert.equal(await closing, true);
  assert.equal(atob(writes.at(-1).bytesBase64), 'edit during background save');
  assert.equal(session.getSnapshot().pending, false);
});

test('a saved owner hands off only to a view loaded from the latest bytes', async t => {
  const { session, record, writes } = setup(t);
  await session.refresh(record);
  const oldBytes = session.getSnapshot().bytes;
  const first = () => Promise.resolve(bytes('owner edit'));
  const second = () => Promise.resolve(bytes('old view overwrites owner'));
  session.attach(first); session.change(first); await session.flush();
  await session.detach(first);
  assert.equal(session.attach(second, undefined, oldBytes), false, 'a stale mounted pane cannot become writable');
  const latest = session.getSnapshot().bytes;
  const loaded = () => Promise.resolve(bytes(new TextDecoder().decode(latest) + ' next edit'));
  assert.equal(session.attach(loaded, undefined, latest), true);
  session.change(loaded); await session.flush();
  assert.equal(atob(writes.at(-1).bytesBase64), 'owner edit next edit');
});

test('reopening after a failed detached save shows the retained draft before retry', async t => {
  let fail = true;
  const { session, record, writes } = setup(t, command => {
    if (command === 'save_document_content' && fail) throw new Error('disk full');
  });
  await session.refresh(record);
  const serialize = () => Promise.resolve(bytes('newer draft'));
  session.attach(serialize); session.change(serialize);
  assert.equal(await session.flush(), false);
  assert.equal(await session.detach(serialize), false);
  const reopened = openWordDocument(record);
  await reopened.refresh(record);
  assert.equal(new TextDecoder().decode(reopened.getSnapshot().bytes), 'newer draft');
  fail = false;
  assert.equal(await reopened.flush(true), true);
  assert.equal(atob(writes.at(-1).bytesBase64), 'newer draft');
});

test('remote replacement closes admission until its bytes are loaded', async t => {
  const gate = deferred(); let reads = 0;
  const { session, record } = setup(t, async command => {
    if (command === 'read_document_content' && ++reads > 1) { await gate.promise; return { contentId: 'remote-next', base64: btoa('remote next') }; }
  });
  await session.refresh(record);
  const reading = session.refresh({ ...record, contentId: 'remote-next' });
  t.after(() => gate.resolve());
  assert.equal(session.getSnapshot().downloading, true, 'the current bytes cannot stay editable during replacement');
  gate.resolve(); await reading;
  assert.equal(session.getSnapshot().downloading, false);
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'remote next');
});

test('quit drains an accepted edit whose notification arrives after admission closes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { exclusiveWrite } = await import('../src/lib/write-lifecycle.ts');
  const gate = deferred(); let first = true;
  const { session, record, writes } = setup(t, async command => {
    if (command === 'save_document_content' && first) { first = false; await gate.promise; }
  });
  await session.refresh(record);
  let value = 'first';
  session.attach(() => Promise.resolve(bytes(value))); session.change();
  let exited = false;
  const quitting = exclusiveWrite(async () => { exited = true; }, { kind: 'close' });
  await new Promise(resolve => setImmediate(resolve));
  value = 'accepted before gate closed';
  let notificationError;
  try { session.change(); } catch (error) { notificationError = error; }
  gate.resolve(); await quitting;
  assert.equal(notificationError, undefined, 'a delayed change notification must still be accounted for');
  assert.equal(exited, true);
  assert.equal(atob(writes.at(-1).bytesBase64), value);
});

test('a detached canonical capture drains even when an older worker capture fails', async t => {
  let rejectWorker;
  const worker = new Promise((_, reject) => { rejectWorker = reject; });
  const { session, record, writes } = setup(t);
  await session.refresh(record);
  let value = 'first';
  const serialize = mode => mode === 'background' ? worker : Promise.resolve(bytes(value));
  session.attach(serialize); session.change();
  const background = session.flush(false, 'background');
  value = 'latest before leaving'; session.change();
  const leaving = session.detach(serialize);
  rejectWorker(new Error('worker failed or timed out'));
  assert.equal(await background, false);
  assert.equal(await leaving, true, 'a failed worker does not strand the newer canonical capture');
  assert.equal(atob(writes.at(-1).bytesBase64), 'latest before leaving');
  assert.equal(session.getSnapshot().pending, false);
});

test('a superseded hash that really returns remotely takes the blocking load path', async t => {
  const gate = deferred(); let reads = 0; let remote = false;
  const { session, record } = setup(t, async command => {
    if (command === 'read_document_content' && remote) {
      if (++reads === 2) await gate.promise;
      return { contentId: 'base', base64: btoa('returned remote') };
    }
  });
  t.after(() => gate.resolve());
  await session.refresh(record);
  session.attach(() => Promise.resolve(bytes('saved locally')));
  session.change(); await session.flush();
  remote = true;
  const reading = session.refresh(record);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.getSnapshot().downloading, true);
  gate.resolve(); await reading;
  assert.equal(session.getSnapshot().downloading, false);
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'returned remote');
});

test('canonical edits arriving during a quiet receipt check survive in a conflicted copy', async t => {
  const gate = deferred(); let remote = false; let dirty = false;
  const { session, record, writes } = setup(t, async (command, args, current) => {
    if (command === 'read_document_content' && remote) {
      await gate.promise;
      return { contentId: 'remote', base64: btoa('remote bytes') };
    }
    if (command === 'save_document_content' && remote) throw new Error('STALE_DOCUMENT_CONTENT');
    if (command === 'resolve_document_conflict') {
      writes.push(args); return { ...current, id: 'conflicted', contentId: 'copy' };
    }
  });
  await session.refresh(record);
  let value = 'first save';
  session.attach(() => { dirty = false; return Promise.resolve(bytes(value)); }, () => dirty);
  session.change(); await session.flush();
  remote = true;
  const reading = session.refresh(record);
  value = 'canonical typing'; dirty = true;
  gate.resolve(); await reading;
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'first save');
  assert.equal(session.getSnapshot().downloading, false);
  await session.flush(true);
  assert.equal(atob(writes.at(-1).bytesBase64), 'canonical typing');
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'remote bytes');
});

test('an acknowledged accepted edit overtakes a delayed read without replacing newer typing', async t => {
  const gate = deferred(); let delayed = false; let remote = false;
  const { session, record } = setup(t, async (command, args, current) => {
    if (command !== 'read_document_content') return;
    if (remote) return { contentId: 'remote-next', base64: btoa('genuine remote revision') };
    if (delayed) {
      delayed = false;
      const captured = { contentId: current.contentId, base64: btoa('first save') };
      await gate.promise;
      return captured;
    }
    return { contentId: current.contentId, base64: btoa(current.contentId === 'saved-2' ? 'typing during read' : 'initial') };
  });
  t.after(() => gate.resolve());
  await session.refresh(record);
  let value = 'first save';
  session.attach(() => Promise.resolve(bytes(value)));
  session.change(); await session.flush();
  const revision = session.getSnapshot().revision;
  delayed = true;
  const reading = session.refresh({ ...record, contentId: 'remote-notification' });
  assert.equal(session.getSnapshot().downloading, true);
  // The engine accepted this edit before admission closed; its notification
  // and background save complete while the content response is delayed.
  value = 'typing during read'; session.change();
  await session.flush();
  assert.equal(session.getSnapshot().pending, false, 'the save receipt arrives before the old read');
  gate.resolve(); await reading;
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), value);
  assert.equal(session.getSnapshot().revision, revision, 'the acknowledged editor must not be remounted');
  assert.equal(session.getSnapshot().downloading, false);
  remote = true;
  await session.refresh(record);
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), 'genuine remote revision');
  assert.ok(session.getSnapshot().revision > revision);
});

test('a read of a deleted original cannot replace or fail its recovered session', async t => {
  const gate = deferred(); let delayed = false; let removed = false; let copy;
  const { session, record, writes } = setup(t, async (command, args, current) => {
    if (command === 'read_document_content') {
      if (delayed) {
        delayed = false;
        const captured = { contentId: current.contentId, base64: btoa('old original') };
        await gate.promise;
        return captured;
      }
      if (removed) throw new Error('Document not found');
    }
    if (command === 'save_document_content' && removed) throw new Error('STALE_DOCUMENT_CONTENT');
    if (command === 'resolve_document_conflict') {
      writes.push(args);
      copy = { ...current, id: 'recovered-during-read', contentId: 'recovered-content' };
      return copy;
    }
    if (command === 'publish_document' && removed) return copy;
    if (command === 'list_documents') return [copy];
  });
  t.after(() => gate.resolve());
  await session.refresh(record);
  let value = 'first save';
  session.attach(() => Promise.resolve(bytes(value)));
  session.change(); await session.flush();
  delayed = true;
  const reading = session.refresh(record);
  assert.equal(session.getSnapshot().downloading, false);
  removed = true; value = 'recovered typing'; session.change();
  assert.equal(await session.flush(true), true);
  assert.equal(session.record.id, 'recovered-during-read');
  gate.resolve(); await reading;
  assert.equal(session.record.id, 'recovered-during-read');
  assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), value);
  assert.equal(session.getSnapshot().error, null);
  assert.equal(session.getSnapshot().downloading, false);
});

test('an unread remote receipt never authorizes saving older editor bytes', async t => {
  for (const timing of ['late notification', 'preparing save', 'detach']) {
    const capture = deferred();
    let remote = false, original = 'remote bytes', copy;
    const { session, record, writes } = setup(t, (command, args, current) => {
      if (command === 'read_document_content') return { contentId: remote ? 'remote-id' : 'base', base64: btoa(remote ? original : 'base bytes') };
      if (command === 'save_document_content') {
        writes.push(args);
        if (args.expectedContentId !== 'remote-id') throw new Error('STALE_DOCUMENT_CONTENT');
        original = atob(args.bytesBase64);
        return { ...current, contentId: 'overwritten' };
      }
      if (command === 'resolve_document_conflict') {
        copy = atob(args.bytesBase64);
        return { ...current, id: 'copy', contentId: 'copy-id' };
      }
      if (command === 'publish_document') return { ...current, id: args.id, contentId: 'published-copy' };
    });
    await session.refresh(record);
    const serialize = () => timing === 'preparing save' ? capture.promise : Promise.resolve(bytes('accepted local edit'));
    session.attach(serialize);
    let saving;
    if (timing === 'preparing save') { session.change(); saving = session.flush(true); }
    remote = true;
    await session.refresh({ ...record, contentId: 'remote-id', available: false });
    if (timing === 'detach') { session.change(); saving = session.detach(serialize); }
    if (timing === 'late notification') { session.change(); saving = session.flush(true); }
    capture.resolve(bytes('accepted local edit'));
    assert.equal(await saving, true);
    assert.equal(original, 'remote bytes', timing);
    assert.equal(copy, 'accepted local edit', timing);
    assert.equal(writes[0].expectedContentId, 'base', timing);
  }
});

test('conflict recovery waits for canonical edits not yet notified', async t => {
  for (const duringRead of [false, true]) {
    const gate = deferred();
    let remote = false, dirty = false, value = 'first edit', copyText;
    const { session, record } = setup(t, async (command, args, current) => {
      if (command === 'save_document_content' && remote) {
        if (args.id === record.id) throw new Error('STALE_DOCUMENT_CONTENT');
        copyText = atob(args.bytesBase64);
        return { ...current, id: 'copy', contentId: 'copy-next' };
      }
      if (command === 'resolve_document_conflict') {
        copyText = atob(args.bytesBase64);
        return { ...current, id: 'copy', contentId: 'copy-base' };
      }
      if (command === 'publish_document' && remote) {
        if (!duringRead && value === 'first edit') { value = 'unnotified edit'; dirty = true; }
        return { ...current, id: 'copy', contentId: 'copy-published' };
      }
      if (command === 'read_document_content' && remote) {
        await gate.promise;
        return { contentId: 'remote', base64: btoa('remote bytes') };
      }
    });
    t.after(() => gate.resolve());
    await session.refresh(record);
    session.attach(() => { dirty = false; return Promise.resolve(bytes(value)); }, () => dirty);
    remote = true; session.change();
    const saving = session.flush();
    await new Promise(resolve => setImmediate(resolve));
    if (duringRead) { value = 'unnotified edit'; dirty = true; }
    const revision = session.getSnapshot().revision;
    gate.resolve(); await saving;
    assert.equal(session.getSnapshot().revision, revision, 'recovery must not remount over canonical edits');
    await session.detach();
    assert.equal(copyText, 'unnotified edit');
  }
});

test('an undownloaded remote row overtaking publication preserves both revisions without retrying', async t => {
  for (const laterEdit of [false, true]) {
    let remote = false, available = false, original = 'remote revision', copy, publishes = 0, remoteReads = 0;
    const { session, record } = setup(t, (command, args, current) => {
      if (command === 'read_document_content' && remote) {
        remoteReads++;
        if (!available) throw new Error('Document is unavailable');
        return { contentId: 'remote-id', base64: btoa(original) };
      }
      if (command === 'publish_document' && args.id === record.id) {
        publishes++;
        if (args.expectedContentId !== undefined) assert.equal(args.expectedContentId, 'saved-1');
        remote = true;
        queryClient.setQueryData(['documents'], [{ ...record, contentId: 'remote-id', available: false }]);
        void session.refresh({ ...record, contentId: 'remote-id', available: false });
        if (args.expectedContentId === undefined) return { ...current, contentId: 'remote-id', available: false };
        throw new Error('STALE_DOCUMENT_CONTENT');
      }
      if (command === 'save_document_content' && remote) throw new Error('STALE_DOCUMENT_CONTENT');
      if (command === 'resolve_document_conflict') {
        copy = atob(args.bytesBase64);
        return { ...current, id: 'copy', contentId: 'copy-id' };
      }
      if (command === 'publish_document') return { ...current, id: 'copy', contentId: 'copy-published' };
    });
    await session.refresh(record);
    let value = 'first local save';
    session.attach(() => Promise.resolve(bytes(value)));
    session.change();
    assert.equal(await session.flush(true), true);
    assert.equal(remoteReads, 0, 'publication never downloads or compares remote bytes');
    assert.equal(session.getSnapshot().error, null);
    assert.equal(session.getSnapshot().pending, false);
    assert.equal(session.retry, undefined, 'a successful save needs no retry');
    assert.equal(queryClient.getQueryState(['documents']).isInvalidated, true);
    assert.equal(await session.flush(true), true);
    assert.equal(publishes, 1, 'a later flush does not repeat stale publication');
    assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), value);
    if (laterEdit) {
      value = 'typing after publication'; session.change();
      assert.equal(await session.flush(true), true);
      assert.equal(session.getSnapshot().error, null);
      assert.equal(session.getSnapshot().pending, false);
      assert.equal(copy, value);
      assert.equal(original, 'remote revision');
    }
    available = true;
    await session.refresh({ ...record, contentId: 'remote-id', available: true });
    assert.equal(new TextDecoder().decode(session.getSnapshot().bytes), original);
    assert.equal(session.getSnapshot().downloading, false, 'the remote replacement reopens the editor');
    assert.equal(session.getSnapshot().error, null);
    assert.equal(await session.flush(true), true);
    assert.equal(session.getSnapshot().downloading, false, 'old unavailable metadata cannot close the editor again');
  }
});

test('publication adopts the backend-owned rotated receipt for further edits', async t => {
  let text = 'first draft', contentId = 'base', durable = 'base bytes';
  const { session, record, writes } = setup(t, (command, args, current) => {
    if (command === 'read_document_content') return { contentId, base64: btoa(durable) };
    if (command === 'save_document_content') {
      assert.equal(args.expectedContentId, contentId);
      writes.push(args);
      durable = atob(args.bytesBase64); contentId = 'draft-' + writes.length;
      return { ...current, contentId };
    }
    if (command === 'publish_document') {
      assert.equal(args.expectedContentId, contentId);
      contentId = 'published-' + writes.length;
      return { ...current, contentId };
    }
  });
  await session.refresh(record);
  session.attach(() => Promise.resolve(bytes(text)));
  session.change(); await session.flush(true);
  text = 'second draft'; session.change(); await session.flush(true);
  assert.equal(writes[1].expectedContentId, 'published-1');
  assert.equal(durable, text);
});

test('retry after a failed closing serialization uses the detached snapshot, then allows reopening', async t => {
  const { session, record, writes } = setup(t);
  await session.refresh(record);
  let live = 'final edit';
  const serialize = async () => bytes(live);
  session.attach(serialize);
  session.change(serialize);
  let attempts = 0;
  const closing = session.detach(serialize, () => {
    const snapshot = live;
    return async () => {
      if (++attempts === 1) throw new Error('temporary serialization failure');
      return bytes(snapshot);
    };
  });
  live = 'destroyed';
  assert.equal(await closing, false);
  assert.equal(session.attach(serialize), false);
  assert.equal(await session.flush(true), true);
  assert.equal(atob(writes[0].bytesBase64), 'final edit');
  assert.equal(session.attach(serialize), true);
});

test('download follows the local conflict copy only for the download that triggered recovery', async t => {
  const { session, record } = setup(t, (command, args, current) => {
    if (command === 'save_document_content') throw new Error('STALE_DOCUMENT_CONTENT');
    if (command === 'resolve_document_conflict') {
      assert.equal(atob(args.bytesBase64), 'my edit');
      return { ...current, id: 'copy', contentId: 'copy-base' };
    }
  });
  await session.refresh(record);
  session.attach(async () => bytes('my edit'));
  session.change();
  assert.equal(await session.flushForDownload(), 'copy');
  assert.equal(new TextDecoder().decode(session.snapshot.bytes), 'remote');
  assert.equal(await session.flushForDownload(), record.id);
});

test('hiding a failed load keeps the read error until a successful retry', async t => {
  let offline = true;
  const { session, record } = setup(t, command => {
    if (offline && command === 'read_document_content') throw new Error('read failed');
  });
  await session.refresh(record);
  await session.flush(true);
  assert.equal(session.snapshot.error, 'read failed');
  assert.equal(session.snapshot.pending, false);
  offline = false;
  await session.refresh(record);
  assert.equal(session.snapshot.error, null);
  assert.ok(session.snapshot.bytes);
});

test('background acknowledgement follows a successful write of the same generation', async t => {
  const started = deferred(), release = deferred();
  let first = true;
  const { session, record, writes } = setup(t, async command => {
    if (command === 'save_document_content' && first) {
      first = false;
      started.resolve();
      await release.promise;
    }
  });
  await session.refresh(record);
  const acknowledged = [];
  let value = 'old';
  session.attach(async () => {
    const captured = value;
    return {
      bytes: bytes(captured),
      acknowledge() {
        acknowledged.push([captured, writes.length]);
        return true;
      },
    };
  });
  session.change();
  const saving = session.flush(false, 'background');
  await started.promise;
  assert.deepEqual(acknowledged, []);
  value = 'new';
  session.change();
  release.resolve();
  assert.equal(await saving, true);
  assert.deepEqual(acknowledged, []);
  assert.equal(await session.flush(false, 'background'), true);
  assert.deepEqual(acknowledged, [['new', 2]]);
  assert.equal(atob(writes[1].bytesBase64), 'new');
});

test('a failed background write never acknowledges the snapshot', async t => {
  let acknowledgements = 0;
  const { session, record } = setup(t, async command => {
    if (command === 'save_document_content') throw new Error('disk full');
  });
  await session.refresh(record);
  session.attach(async () => ({
    bytes: bytes('essay'),
    acknowledge() { acknowledgements++; return true; },
  }));
  session.change();
  assert.equal(await session.flush(false, 'background'), false);
  assert.equal(acknowledgements, 0);
  assert.equal(session.getSnapshot().pending, true);
});

test('background mirror binds the schema, snapshot and receipt to the observing session', async t => {
  const { backgroundWordSave } = await import('../src/lib/word-background-save.ts');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'Worker', previous);
    else delete globalThis.Worker;
  });
  const messages = [];
  let wrongVersion = false;
  globalThis.Worker = class {
    postMessage(message) {
      messages.push(message);
      if (message.type === 'save') {
        const version = wrongVersion ? message.version + 1 : message.version;
        this.onmessage({ data: { type: 'saved', id: message.id, version, bytes: bytes('saved') } });
      }
    }
    terminate() {}
  };
  let mirror, current = 1, active = false;
  const receipts = [];
  const instance = {
    observeCanonicalSaves(listener) {
      mirror = listener;
      active = true;
      return {
        snapshot: { version: current },
        schema: 42,
        isCurrent: version => active && version === current,
        dispose() { active = false; },
        acknowledge(version) {
          if (!active || version !== current) return false;
          receipts.push(version);
          return true;
        },
      };
    },
  };
  const source = new Uint8Array([0]);
  assert.equal(backgroundWordSave(instance, source), null, 'cannot skip edits preceding subscription');
  assert.equal(active, false);
  current = 0;
  const save = backgroundWordSave(instance, source);
  assert.ok(save);
  t.after(() => save.dispose());
  mirror.onCommit({ version: ++current, opId: 'edit', ops: [] });
  const receipt = await save.save();
  assert.deepEqual(messages.map(message => message.type), ['source', 'open', 'commit', 'save']);
  assert.equal(messages[2].batch.schema, 42);
  assert.deepEqual(receipts, []);
  mirror.onCommit({ version: ++current, opId: 'later', ops: [] });
  assert.equal(receipt.acknowledge(), false);
  assert.equal((await save.save()).acknowledge(), true);
  wrongVersion = true;
  await assert.rejects(save.save(), /unexpected revision/);
  assert.equal(active, false);
  assert.deepEqual(receipts, [2]);
});
