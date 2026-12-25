// Records a lecture in the installed Windows app: transcribes it, tells the
// speakers apart, plays it and deletes the chat. The build takes its audio from
// MEMNOTER_RECORD_FILE, since a runner has no microphone.
// .github/workflows/windows-lecture.yml builds and installs a copy with its own
// identifier, so this never touches a person's notes. To run it by hand:
//   node tests/windows/lecture-smoke.mjs "<installed memnoter.exe>" <speech.wav> <output folder> [model cache]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const IDENTIFIER = 'com.vladyslavnalyvaiko.memnoter.smoke';
const [executable, speech, output = 'windows-lecture', cache] = process.argv.slice(2);
if (process.platform !== 'win32') throw new Error('This runs the installed Windows app, so it needs Windows');
if (!executable || !existsSync(executable)) throw new Error(`No app at ${executable}`);
const data = join(process.env.APPDATA, IDENTIFIER), webview = join(process.env.LOCALAPPDATA, IDENTIFIER);
if (existsSync(data) || existsSync(webview)) throw new Error(`Start clean: remove ${data} and ${webview}`);
mkdirSync(output, { recursive: true });
cpSync(speech, join(output, 'speech.wav'));
const models = join(data, 'models');
if (cache && existsSync(cache)) cpSync(cache, models, { recursive: true });
// 16-bit 16 kHz mono.
const seconds = Math.ceil(statSync(speech).size / 32000);

const sleep = ms => new Promise(done => setTimeout(done, ms));
const log = [], timings = { speechSeconds: seconds };
const timed = async (name, run) => {
  const begun = Date.now();
  await run();
  timings[name] = (Date.now() - begun) / 1000;
};

/** Starts the installed app and attaches to its window. */
async function launch() {
  const port = await new Promise((done, fail) => {
    const server = createServer().on('error', fail).listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); });
  });
  const app = spawn(resolve(executable), [], { env: {
    ...process.env,
    MEMNOTER_RECORD_FILE: resolve(speech),
    MEMNOTER_SMOKE_BROWSER_ARGS: `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port=${port} --autoplay-policy=no-user-gesture-required`,
  } });
  const run = { app, exit: undefined };
  app.once('exit', code => { run.exit = code ?? -1; });
  for (const stream of [app.stdout, app.stderr]) stream.on('data', chunk => log.push(`app ${String(chunk).trimEnd()}`));
  const deadline = Date.now() + 90000;
  while (!run.page) {
    if (run.exit !== undefined) throw new Error(`The app exited with ${run.exit} on launch`);
    if (Date.now() > deadline) throw new Error('The app window never became available');
    await sleep(500);
    run.browser ??= await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true, timeout: 5000 }).catch(() => undefined);
    run.page = run.browser?.contexts().flatMap(context => context.pages()).find(page => page.url().startsWith('http://tauri.localhost/'));
  }
  run.page.on('console', message => log.push(`${message.type()} ${message.text()}`));
  run.page.on('pageerror', error => log.push(`pageerror ${error.stack ?? error.message}`));
  await run.page.waitForLoadState();
  return run;
}

async function end(run, force) {
  await run.browser?.close().catch(() => {});
  if (run.exit === undefined) execFileSync('taskkill', [...(force ? ['/F', '/T'] : []), '/PID', String(run.app.pid)]);
  for (let waited = 0; run.exit === undefined && waited < 30000; waited += 500) await sleep(500);
}

let run;
const shot = name => run.page.screenshot({ path: join(output, `${name}.png`) });
const invoke = (command, args) => run.page.evaluate(([command, args]) => window.__TAURI_INTERNALS__.invoke(command, args), [command, args]);
const core = (command, args = {}) => invoke('core', { command, args });
const recordings = async () => (await core('list_documents')).filter(doc => doc.kind === 'recording');
const startRecording = async () => {
  await run.page.getByRole('button', { name: 'Record lecture' }).click();
  await run.page.getByRole('button', { name: 'Show live transcript' }).click();
};

try {
  run = await launch();
  let page = run.page;
  // Downloads the speech and speaker models, about 600 MB, unless cached.
  await invoke('recording_configure', { enabled: true, model: 'parakeet-ultra' });
  await timed('modelDownload', async () => {
    for (const limit = Date.now() + 900000; ;) {
      const status = await invoke('recording_status');
      const wanted = [status.models[0], status.voices];
      const error = wanted.map(model => model.error).find(Boolean);
      if (error) throw new Error(`Models: ${error}`);
      if (wanted.every(model => model.downloaded)) break;
      if (Date.now() > limit) throw new Error('The models did not download');
      await sleep(3000);
    }
  });
  if (cache && !existsSync(cache)) cpSync(models, cache, { recursive: true });
  await page.reload();
  await shot('home');

  await page.getByRole('button', { name: /New module/ }).first().click();
  await page.keyboard.type('Algorithms');
  await page.keyboard.press('Enter');
  await startRecording();
  const pane = page.getByRole('complementary', { name: 'Files' });
  await timed('firstLiveText', () => pane.getByText(/sorting/i).waitFor({ timeout: 90000 }));
  await sleep(seconds * 1000 - 20000);
  await shot('recording-live-text');
  await sleep(20000);

  const only = pane.getByRole('switch');
  await timed('stopToSpeakers', async () => {
    await page.getByRole('button', { name: 'Stop recording' }).click();
    await only.waitFor({ timeout: 300000 });
  });
  await shot('transcript');
  await only.click();
  // The speaker model can hear one conversation as several chats, so this
  // counts them and deletes one.
  const chats = pane.getByRole('button', { name: /Chat hidden/ });
  await chats.first().waitFor();
  const found = await chats.count();
  const chat = chats.nth(0);
  const chatSeconds = Number(/Chat hidden, (\d+) s/.exec(await chat.innerText())[1]);
  await shot('lecturer-only');

  const length = () => pane.locator('audio').evaluate(audio => audio.duration);
  const before = await length();
  await pane.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[data-recording] audio').currentTime > 2);
  await shot('playing');
  await pane.getByRole('button', { name: 'Pause', exact: true }).click();

  await chat.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete this chat' }).click();
  await shot('delete-confirmation');
  await timed('deleteChat', async () => {
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await page.waitForFunction(([before, cut]) => document.querySelector('[data-recording] audio').duration < before - cut + 1, [before, chatSeconds], { timeout: 120000 });
  });
  await shot('deleted');
  Object.assign(timings, { chats: found, deletedChatSeconds: chatSeconds, audioBeforeDelete: before, audioAfterDelete: await length() });
  assert.ok(Math.abs(before - await length() - chatSeconds) < 2, 'only that chat is cut from the audio');
  await page.waitForFunction(left => [...document.querySelectorAll('[data-recording] button')].filter(button => button.textContent.includes('Chat hidden')).length === left, found - 1);

  // Killed while recording, then started again.
  const [first] = await recordings();
  await page.getByRole('button', { name: 'Record lecture' }).click();
  await sleep(30000);
  await end(run, true);
  run = await launch();
  page = run.page;
  let recovered;
  await timed('recovery', async () => {
    for (const limit = Date.now() + 120000; !recovered;) {
      const found = (await recordings()).find(doc => doc.id !== first.id);
      if (found && await core('recording_transcript', { documentId: found.id })) recovered = found;
      else if (Date.now() > limit) throw new Error('The killed recording was not recovered');
      else await sleep(1000);
    }
  });
  const transcript = await core('recording_transcript', { documentId: recovered.id });
  assert.ok(transcript.lines.some(line => /sorting/i.test(line.text)), 'the recovered audio is transcribed');
  // Closing during a lecture asks first. Without /F, taskkill posts WM_CLOSE,
  // which is what the title bar and Alt+F4 send.
  const close = () => execFileSync('taskkill', ['/PID', String(run.app.pid)]);
  const known = (await recordings()).map(doc => doc.id);
  await page.getByRole('button', { name: 'Record lecture' }).click();
  await sleep(8000);
  const ask = page.getByRole('dialog', { name: 'Stop recording and close?' });
  close();
  await ask.waitFor();
  // A second press, long enough later to quit an app that had not answered.
  await sleep(4000);
  close();
  await sleep(2000);
  assert.equal(await ask.count(), 1, 'one question');
  assert.equal(run.exit, undefined, 'a second press does not quit');
  await shot('close-while-recording');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await ask.waitFor({ state: 'hidden' });
  assert.ok((await invoke('recording_status')).active, 'Cancel keeps recording');
  await sleep(8000);
  close();
  await ask.waitFor();
  await ask.getByRole('button', { name: 'Stop and close' }).click();
  for (let waited = 0; run.exit === undefined && waited < 30000; waited += 500) await sleep(500);
  assert.equal(run.exit, 0, 'Stop and close quits');
  await end(run, false);
  run = await launch();
  page = run.page;
  await timed('transcribedAfterClose', async () => {
    for (const limit = Date.now() + 120000; ;) {
      const found = (await recordings()).find(doc => !known.includes(doc.id));
      const transcript = found && await core('recording_transcript', { documentId: found.id });
      if (transcript) return assert.ok(transcript.lines.some(line => /sorting/i.test(line.text)), 'the closed lecture is transcribed');
      if (Date.now() > limit) throw new Error('The closed lecture was not transcribed');
      await sleep(1000);
    }
  });

  await page.getByRole('button', { name: 'Files', exact: true }).click();
  await page.getByText(recovered.name.replace(/\.m4a$/, ''), { exact: true }).click();
  await page.getByText(/sorting/i).first().waitFor();
  await shot('recovered-after-kill');

  await end(run, false);
  assert.equal(run.exit, 0, 'the app closes cleanly');
} catch (error) {
  await run?.page?.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  if (run) await end(run, true);
  writeFileSync(join(output, 'app.log'), log.join('\n'));
  writeFileSync(join(output, 'timings.json'), JSON.stringify(timings, null, 2));
  console.log(timings);
}
