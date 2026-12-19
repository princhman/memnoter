import test from 'node:test';
import assert from 'node:assert/strict';
import { browserHarness } from './support/browser.mjs';

const harness = browserHarness(import.meta.url);
async function enginePage() {
  const server = await harness.createServer({ logLevel: 'error' });
  await server.listen();
  const browser = await harness.webkit.launch();
  const page = await browser.newPage();
  const origin = `http://localhost:${server.httpServer.address().port}`;
  await page.route(`${origin}/blank`, route => route.fulfill({ contentType: 'text/html', body: '' }));
  await page.goto(`${origin}/blank`);
  return { page, close: async () => { await browser.close(); await server.close(); } };
}

test('a TeX run that never ends is stopped, and the next compile gets its own PDF', { timeout: 60000 }, async () => {
  const { page, close } = await enginePage();
  try {
    const result = await page.evaluate(async () => {
      // The real Siglum client with a worker that blocks on "loop" as TeX does.
      const worker = URL.createObjectURL(new Blob([`onmessage = ({ data }) => {
        if (data.type === 'init') postMessage({ type: 'ready' });
        if (data.type !== 'compile') return;
        if (data.source.includes('loop')) for (;;);
        postMessage({ type: 'compile-response', id: data.id, success: true, pdfData: new TextEncoder().encode(data.source).buffer });
      }`]));
      // Siglum gives up after 120 seconds; do not wait that long here.
      const setTimer = window.setTimeout;
      window.setTimeout = (run, delay, ...args) => setTimer(run, delay === 120000 ? 400 : delay, ...args);
      const { SiglumCompiler } = await import('/tests/browser/siglum.ts');
      const { runRecoverably } = await import('/src/lib/latex/wasm-recovery.ts');
      const compiler = new SiglumCompiler({ workerUrl: worker, enableDocCache: false });
      Object.assign(compiler.bundleManager, { fileManifest: {}, packageMap: {}, bundleRegistry: new Set(), bundleDeps: { engines: {}, bundles: {}, deferred: [] } });
      const compile = (source, signal = new AbortController().signal, abandoned) => runRecoverably(compiler, signal,
        () => compiler.compile(source, { useCache: false }), abandoned).then(({ pdf }) => new TextDecoder().decode(pdf), error => `${error.name}: ${error.message}`);
      const results = [await compile('first'), await compile('loop'), await compile('second')];
      const closing = new AbortController();
      const stuck = compile('loop', closing.signal, 100);
      setTimer(() => closing.abort(), 100);
      results.push(await stuck, await compile('third'));
      // The engine times out at 400ms, before the abort grace period ends.
      const late = new AbortController();
      const timedOut = compile('loop', late.signal, 2000);
      setTimer(() => late.abort(), 100);
      results.push(await timedOut, await compile('fourth'));
      compiler.terminate();
      return results;
    });
    assert.deepEqual(result, [
      'first',
      'Error: LaTeX did not finish within 2 minutes. Check the source for a command that repeats without end, then recompile.',
      'second',
      result[3],
      'third',
      result[1],
      'fourth',
    ]);
    assert.match(result[3], /^AbortError:/);
  } finally { await close(); }
});

test('Windows fetches TeX archives over binary IPC and cancels only its own request', { timeout: 60000 }, async () => {
  const { page, close } = await enginePage();
  try {
    const result = await page.evaluate(async () => {
      const calls = [];
      let finish;
      window.__TAURI_INTERNALS__ = { invoke: (command, args) => {
        calls.push({ command, ...args });
        if (command !== 'latex_fetch_archive') return Promise.resolve(null);
        if (args.name === 'xcolor') return Promise.resolve(new Uint8Array([253, 55, 122]).buffer);
        return new Promise((_, reject) => { finish = () => reject('Compilation cancelled'); });
      } };
      const { desktopTransport } = await import('/src/lib/latex/wasm-compiler.ts');
      const bytes = [...await desktopTransport('xcolor', ['https://mirror.invalid'], 1024, new AbortController().signal)];
      const cancelled = new AbortController();
      const pending = desktopTransport('pgf', ['https://mirror.invalid'], 1024, cancelled.signal).catch(String);
      cancelled.abort(); finish();
      return { bytes, calls, error: await pending };
    });
    assert.deepEqual(result.bytes, [253, 55, 122]);
    const [first, second, abort] = result.calls;
    assert.deepEqual(first, { command: 'latex_fetch_archive', name: 'xcolor', mirror: 'https://mirror.invalid', requestId: first.requestId });
    assert.notEqual(second.requestId, first.requestId);
    assert.deepEqual(abort, { command: 'latex_abort_archive', requestId: second.requestId });
    assert.equal(result.calls.length, 3);
    assert.match(result.error, /cancelled/);
  } finally { await close(); }
});
