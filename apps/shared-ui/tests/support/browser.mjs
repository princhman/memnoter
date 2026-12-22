import { mkdtemp, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as viteServer, optimizeDeps } from 'vite';
import { chromium, webkit as playwrightWebkit } from 'playwright';
import { after } from 'node:test';

// Serialized into each page before test-specific setup. Call this with just the
// command handler; platform bookkeeping lives here rather than in each fake.
export function installTestBridge({ tauri, native } = {}) {
  window.__MEMNOTER_TEST__ = true;
  if (tauri) {
    let callback = 0;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => ++callback,
      unregisterCallback() {},
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      convertFileSrc: path => path,
      ...tauri,
    };
    // Desktop data commands go through one `core` command; fakes see the inner one.
    if (tauri.invoke) {
      const invoke = tauri.invoke;
      window.__TAURI_INTERNALS__.invoke = (command, args, options) =>
        command === 'core' ? invoke(args.command, args.args, options) : invoke(command, args, options);
    }
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  }
  if (native) window.webkit = { messageHandlers: { memnoter: { postMessage: native } } };
}

export function browserHarness(file) {
  const browsers = new Set();
  const servers = new Set();
  after(async () => {
    try { await Promise.all([...servers].map(server => server.close())); }
    finally { await Promise.all([...browsers].map(browser => browser.close())); }
  });
  return {
    async createServer(options = {}) {
      const root = fileURLToPath(new URL('../../', import.meta.url));
      // Keep caches inside the root so Vite's filesystem sandbox allows them.
      const cacheDir = await mkdtemp(join(root, `node_modules/.test-${basename(file)}-`));
      let server;
      try {
        server = await viteServer({
          root, ...options, cacheDir,
          plugins: [{
            name: 'test-no-file-watcher',
            configResolved(config) {
              // Vite drops null overrides when merging the test and app configs.
              config.server.watch = null;
            },
          }, ...(options.plugins ?? [])],
          optimizeDeps: { ...options.optimizeDeps, entries: ['*.html', 'tests/browser/*.html'] },
          server: { port: 0, strictPort: false, ...options.server, hmr: false },
        });
        // Finish the full entry scan and prebundle before the first navigation.
        // This avoids newly discovered dependencies invalidating a live page.
        await optimizeDeps(server.config);
      } catch (error) {
        await server?.close();
        await rm(cacheDir, { recursive: true, force: true });
        throw error;
      }
      const close = server.close.bind(server);
      let closing;
      server.close = () => closing ??= (async () => {
        try { await Promise.all([...browsers].map(browser => browser.close())); }
        finally {
          try { await close(); }
          finally { servers.delete(server); await rm(cacheDir, { recursive: true, force: true }); }
        }
      })();
      servers.add(server);
      return server;
    },
    webkit: {
      async launch(options) {
        const browser = await (process.env.BROWSER === 'chromium' ? chromium : playwrightWebkit).launch(options);
        browsers.add(browser);
        const preparedContexts = new WeakSet();
        const setup = async target => {
          const context = target.context?.() ?? target;
          if (!preparedContexts.has(context)) {
            // Update-dialog tests override this default at the HTTP boundary.
            await context.route('https://api.github.com/repos/princhman/memnoter/releases/latest',
              route => route.fulfill({ status: 404, json: {} }));
            preparedContexts.add(context);
          }
          const addInitScript = target.addInitScript.bind(target);
          const bridge = `window.installTestBridge = ${installTestBridge.toString()};`;
          await addInitScript(`${bridge}window.installTestBridge();`);
          // Playwright does not promise ordering between separate init scripts.
          // Include the builder in each callback so setup never races its definition.
          target.addInitScript = (script, arg) => typeof script === 'function'
            ? addInitScript(`${bridge}(${script.toString()})(${JSON.stringify(arg)});`)
            : addInitScript(script, arg);
        };
        const newContext = browser.newContext.bind(browser);
        browser.newContext = async options => { const context = await newContext(options); await setup(context); return context; };
        const newPage = browser.newPage.bind(browser);
        browser.newPage = async options => { const page = await newPage(options); await setup(page); return page; };
        browser.on('disconnected', () => browsers.delete(browser));
        return browser;
      },
    },
  };
}

// Native WebKit selectionchange is delivered separately from keyboard input.
// A completed key press (or a painted frame) does not mean PM has read it yet.
export async function waitForEditorSelection(page) {
  await page.waitForFunction(() => {
    const editor = window.editor ?? document.querySelector('.tiptap')?.editor;
    if (!editor) return false;
    const { view, state } = editor;
    const selection = view.dom.ownerDocument.getSelection();
    return view.hasFocus() && selection?.anchorNode && selection.focusNode &&
      view.dom.contains(selection.anchorNode) && view.dom.contains(selection.focusNode) &&
      view.posAtDOM(selection.anchorNode, selection.anchorOffset) === state.selection.anchor &&
      view.posAtDOM(selection.focusNode, selection.focusOffset) === state.selection.head;
  });
}
