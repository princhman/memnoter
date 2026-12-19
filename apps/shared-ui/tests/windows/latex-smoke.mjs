// Checks LaTeX in the installed Windows app: real WebView2, IPC and storage.
// .github/workflows/windows-latex.yml builds and installs a copy with its own
// identifier, so this never touches a person's notes. To run it by hand:
//   node tests/windows/latex-smoke.mjs "<installed memnoter.exe>" <output folder>
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { firstLaunch, offlineLaunch } from './latex-scenario.mjs';

const IDENTIFIER = 'com.vladyslavnalyvaiko.memnoter.smoke';
const [executable, output = 'windows-latex'] = process.argv.slice(2);
if (process.platform !== 'win32') throw new Error('This runs the installed Windows app, so it needs Windows');
if (!executable || !existsSync(executable)) throw new Error(`No app at ${executable}`);
const data = join(process.env.APPDATA, IDENTIFIER), webview = join(process.env.LOCALAPPDATA, IDENTIFIER);
if (existsSync(data) || existsSync(webview)) throw new Error(`Start clean: remove ${data} and ${webview}`);
mkdirSync(output, { recursive: true });

const freePort = () => new Promise((done, fail) => {
  const server = createServer().on('error', fail).listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); });
});
const sleep = ms => new Promise(done => setTimeout(done, ms));

async function withApp(name, offline, run) {
  const port = await freePort();
  // These replace the arguments wry passes, so repeat its defaults.
  const browserArguments = ['--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection', `--remote-debugging-port=${port}`,
    ...(offline ? ['--host-resolver-rules="MAP * ~NOTFOUND , EXCLUDE *.localhost , EXCLUDE 127.0.0.1"'] : [])].join(' ');
  const app = spawn(resolve(executable), [], { stdio: 'inherit', env: {
    ...process.env, MEMNOTER_SMOKE_BROWSER_ARGS: browserArguments,
    // Nothing listens here, so the app's own downloads fail too.
    ...(offline ? { HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '' } : {}),
  } });
  let exit;
  const exited = new Promise(done => app.once('exit', code => { exit = code ?? -1; done(); }));
  const log = [];
  let browser, page;
  try {
    const endpoint = `http://127.0.0.1:${port}`;
    const origin = 'http://tauri.localhost';
    const deadline = Date.now() + 60000;
    // Wait for WebView2 to expose the app before Playwright attaches. Only
    // retry discovery so a protocol error doesn't turn into a window timeout.
    let status = 'waiting for WebView2';
    for (;;) {
      if (exit !== undefined) throw new Error(`The app exited with ${exit} on launch`);
      if (Date.now() > deadline) throw new Error(`The app window never became available: ${status}`);
      try {
        const response = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(3000) });
        if (!response.ok) throw new Error(`WebView2 returned HTTP ${response.status}`);
        const targets = await response.json();
        if (targets.some(target => target.url.startsWith(`${origin}/`))) break;
        status = JSON.stringify(targets.map(({ type, url }) => ({ type, url })));
      } catch (error) {
        status = String(error.cause ?? error);
      }
      await sleep(500);
    }
    const version = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(3000) });
    if (!version.ok) throw new Error(`WebView2 /json/version returned HTTP ${version.status}`);
    const { webSocketDebuggerUrl } = await version.json();
    if (!webSocketDebuggerUrl) throw new Error('WebView2 did not advertise a browser WebSocket');
    browser = await chromium.connectOverCDP(webSocketDebuggerUrl, { noDefaults: true, timeout: 15000 });
    // WebView2 can advertise the navigation before Playwright sees it commit.
    // Re-read the pages in case startup replaces the initial about:blank tab.
    while (!page) {
      if (exit !== undefined || !browser.isConnected()) throw new Error('WebView2 disconnected during launch');
      const pages = browser.contexts().flatMap(context => context.pages());
      page = pages.find(page => page.url().startsWith(`${origin}/`));
      if (page) break;
      if (Date.now() > deadline) throw new Error(`WebView2 attached without the app page: ${pages.map(page => page.url())}`);
      await sleep(100);
    }
    page.on('console', message => log.push(`${message.type()} ${message.text()}`));
    page.on('pageerror', error => log.push(`pageerror ${error.stack ?? error.message}`));
    await page.waitForLoadState();
    const result = await run(page, { origin, screenshot: shot => page.screenshot({ path: join(output, `${shot}.png`) }) });
    // Close like the title bar does, so pending saves are written first.
    execFileSync('taskkill', ['/PID', String(app.pid)]);
    await Promise.race([exited, sleep(30000)]);
    if (exit !== 0) throw new Error(exit === undefined ? 'The app did not close' : `The app closed with ${exit}`);
    return result;
  } catch (error) {
    await page?.screenshot({ path: join(output, `${name}-failure.png`) }).catch(() => {});
    throw error;
  } finally {
    writeFileSync(join(output, `${name}-console.log`), log.join('\n'));
    await browser?.close().catch(() => {});
    if (exit === undefined) execFileSync('taskkill', ['/F', '/T', '/PID', String(app.pid)]);
  }
}

const { module, archives } = await withApp('first-launch', false, firstLaunch);
console.log(`First launch compiled, navigated and stored ${archives.join(', ')}`);
await withApp('offline', true, (page, options) => offlineLaunch(page, { ...options, module }));
console.log('Offline launch reopened, compiled an edit and navigated');
// Windows must not download the native TeX Live tree it cannot run.
if (existsSync(join(data, 'latex', 'bundle', 'tree'))) throw new Error('The native TeX toolchain was installed');
