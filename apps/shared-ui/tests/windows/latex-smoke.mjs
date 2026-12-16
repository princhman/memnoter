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
    ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArguments,
    // Nothing listens here, so the app's own downloads fail too.
    ...(offline ? { HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', NO_PROXY: '' } : {}),
  } });
  let exit;
  const exited = new Promise(done => app.once('exit', code => { exit = code ?? -1; done(); }));
  const log = [];
  let browser, page;
  try {
    const deadline = Date.now() + 60000;
    while (!page) {
      if (exit !== undefined) throw new Error(`The app exited with ${exit} on launch`);
      if (Date.now() > deadline) throw new Error('The app window never became available');
      browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => undefined);
      page = browser?.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith('http://tauri.localhost'));
      if (!page) await sleep(500);
    }
    page.on('console', message => log.push(`${message.type()} ${message.text()}`));
    page.on('pageerror', error => log.push(`pageerror ${error.stack ?? error.message}`));
    await page.waitForLoadState();
    const result = await run(page, { origin: 'http://tauri.localhost', screenshot: shot => page.screenshot({ path: join(output, `${shot}.png`) }) });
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
