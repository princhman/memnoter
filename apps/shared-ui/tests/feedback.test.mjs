import assert from 'node:assert/strict';
import { mkdtemp, open as openFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, after, test } from 'node:test';
import { browserHarness } from './support/browser.mjs';
const { createServer, webkit } = browserHarness(import.meta.url);
let browser, server;
before(async () => {
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen();
  browser = await webkit.launch();
});
after(async () => { await browser?.close(); await server?.close(); });

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function launch() {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await page.addInitScript(() => {
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
      if (command === 'plugin:app|version') return '0.2.3';
      if (command === 'plugin:opener|open_url') { window.openedLink = args.url; return; }
      if (command.startsWith('plugin:')) return 1;
      return [];
    } } });
  });
  // Each request waits for the test to answer it.
  const requests = [];
  await page.route(/^https:\/\/feedback\.memnoter\.com\/api\/feedback/, route => { requests.push(route); });
  const request = async count => {
    while (requests.length < count) await new Promise(resolve => setTimeout(resolve, 20));
    return requests[count - 1];
  };
  const answer = (route, status, body) => route.fulfill({ status, body,
    headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' } });
  await page.goto(`http://localhost:${server.httpServer.address().port}`);
  const open = async name => {
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
    const dialog = page.getByRole('dialog', { name });
    await dialog.waitFor();
    return dialog;
  };
  return { page, requests, request, answer, open };
}

test('a bug report sends only what was typed and attached, once, with the version and system', async () => {
  const { page, requests, request, answer, open } = await launch();
  try {
    const dialog = await open('Report a bug');
    const message = dialog.getByRole('textbox', { name: 'Message' });
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    const send = dialog.getByRole('button', { name: 'Send', exact: true });
    assert.equal(await send.isDisabled(), true);
    await message.fill('  The timer stops.  ');

    await dialog.locator('input[type="file"]').setInputFiles({ name: 'notes.gif', mimeType: 'image/gif', buffer: png });
    await dialog.getByText('Use a PNG, JPEG, MP4, MOV or WebM file.').waitFor();
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'huge.png', mimeType: 'image/png', buffer: Buffer.alloc(5_000_001) });
    await dialog.getByText('That image is over 5 MB.').waitFor();
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'private-name.png', mimeType: 'image/png', buffer: png });
    await dialog.getByRole('img', { name: 'Screenshot preview' }).waitFor();

    await message.press('ControlOrMeta+Enter');
    const route = await request(1);
    await message.press('ControlOrMeta+Enter');
    const sending = dialog.getByRole('button', { name: 'Sending…' });
    assert.equal(await sending.isDisabled(), true);
    const body = route.request().postDataJSON();
    assert.match(body.id, /^[0-9a-f-]{36}$/);
    const system = await page.evaluate(async () => (await import('/src/lib/feedback.ts')).system);
    assert.deepEqual(body, {
      id: body.id, kind: 'bug', message: 'The timer stops.',
      app: { version: '0.2.3', platform: system },
      screenshot: { type: 'image/png', data: png.toString('base64') },
    });
    await answer(route, 201, '{"ok":true}');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('Thank you, your report was sent').waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Help');
    assert.equal(requests.length, 1, 'a second press while sending sends nothing');

    await open('Report a bug');
    assert.equal(await message.inputValue(), '', 'a sent draft is cleared');
    assert.equal(await dialog.getByRole('img', { name: 'Screenshot preview' }).count(), 0);
  } finally { await page.close(); }
});

test('a failure keeps the draft per kind, offers email and retries with the same id', async () => {
  const { page, request, answer, open } = await launch();
  try {
    let dialog = await open('Send feedback');
    let message = dialog.getByRole('textbox', { name: 'Message' });
    const email = dialog.getByRole('textbox', { name: 'Email (optional)' });
    await message.fill('Add a timer');
    await email.fill('reader@example.com');

    // Nothing behind the window reacts to keys typed in it.
    const path = new URL(page.url()).pathname;
    for (const keys of ['Control+k', 'Control+,', 'Control+n', 'Control+d', 'Control+f']) await message.press(keys);
    assert.equal(await page.getByRole('dialog').count(), 1);
    assert.equal(new URL(page.url()).pathname, path);
    assert.equal(await page.locator('[data-slot="sidebar"][data-state="collapsed"]').count(), 0);

    const send = dialog.getByRole('button', { name: 'Send', exact: true });
    await send.click();
    let route = await request(1);
    const first = route.request().postDataJSON();
    assert.equal(first.kind, 'idea');
    assert.equal(first.email, 'reader@example.com');
    assert.equal('screenshot' in first, false);
    await answer(route, 503, '{"error":"Feedback is unavailable. Try again later."}');
    await dialog.getByText('Feedback is unavailable. Try again later.').waitFor();
    assert.equal(await message.inputValue(), 'Add a timer');

    await dialog.getByRole('button', { name: 'Email instead' }).click();
    const link = await (await page.waitForFunction(() => window.openedLink)).jsonValue();
    assert.ok(link.startsWith('mailto:hello@memnoter.com?body=Add%20a%20timer'), link);
    assert.equal(link.includes('to%20this%20email'), false);

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    const bug = await open('Report a bug');
    assert.equal(await bug.getByRole('textbox', { name: 'Message' }).inputValue(), '', 'each kind has its own draft');
    await page.keyboard.press('Escape');
    await bug.waitFor({ state: 'hidden' });

    dialog = await open('Send feedback');
    message = dialog.getByRole('textbox', { name: 'Message' });
    assert.equal(await message.inputValue(), 'Add a timer');
    assert.equal(await dialog.getByRole('textbox', { name: 'Email (optional)' }).inputValue(), 'reader@example.com');

    // A page that is not from the server, then no network at all.
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    route = await request(2);
    await answer(route, 200, '<html>Sign in to Wi-Fi</html>');
    await dialog.getByText('Could not send. Try again later.').waitFor();
    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    route = await request(3);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await route.abort();
    await page.getByText('Your feedback was not sent').waitFor();
    dialog = await open('Send feedback');
    await dialog.getByText('Could not send. Check your connection.').waitFor();

    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    route = await request(4);
    assert.equal(route.request().postDataJSON().id, first.id);
    await answer(route, 201, '{"ok":true}');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('Thank you, your feedback was sent').waitFor();
  } finally { await page.close(); }
});

test('a video follows its report, which a retry or a cancelled upload never sends again', async () => {
  const { page, requests, request, answer, open } = await launch();
  const folder = await mkdtemp(join(tmpdir(), 'memnoter-feedback-'));
  const sized = async (name, bytes) => {
    const file = await openFile(join(folder, name), 'w');
    await file.truncate(bytes);
    await file.close();
    return join(folder, name);
  };
  try {
    let dialog = await open('Report a bug');
    await dialog.getByText('A video is very helpful for understanding what went wrong.').waitFor();
    const picker = dialog.locator('input[type="file"]');
    await picker.setInputFiles(await sized('long.mp4', 50 * 1024 * 1024 + 1));
    await dialog.getByText('That video is over 50 MB. Record a shorter one.').waitFor();
    await picker.setInputFiles(await sized('fits.mp4', 50 * 1024 * 1024));
    await dialog.getByText('50.0 MB').waitFor();
    await dialog.getByRole('button', { name: 'Remove video' }).click();

    // A dropped .mov that the system gave no type, with a screenshot beside it.
    await page.evaluate(png => {
      const data = new DataTransfer();
      data.items.add(new File(['movie'], 'CLIP.MOV', { type: '' }));
      data.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'shot.png', { type: 'image/png' }));
      document.querySelector('[role="dialog"]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    }, png.toString('base64'));
    await dialog.getByText('CLIP.MOV').waitFor();
    await dialog.getByRole('img', { name: 'Screenshot preview' }).waitFor();
    await dialog.getByRole('textbox', { name: 'Message' }).fill('It freezes');

    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    const report = await request(1);
    assert.equal(report.request().method(), 'POST');
    assert.equal(JSON.stringify(report.request().postDataJSON()).includes('CLIP'), false);
    const { id } = report.request().postDataJSON();
    await answer(report, 201, '{"ok":true}');

    const upload = await request(2);
    assert.equal(upload.request().method(), 'PUT');
    assert.equal(upload.request().url(), `https://feedback.memnoter.com/api/feedback/${id}/video`);
    assert.equal(upload.request().headers()['content-type'], 'video/quicktime');
    await dialog.getByRole('button', { name: /^Uploading \d+%$/ }).waitFor();
    await answer(upload, 503, '{"error":"Videos are unavailable. Try again later."}');
    await dialog.getByText("Your report was sent, but the video didn't upload.").waitFor();
    await dialog.getByText('Videos are unavailable. Try again later.').waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Email instead' }).count(), 0);

    await dialog.getByRole('button', { name: 'Retry' }).click();
    const second = await request(3);
    assert.equal(second.request().method(), 'PUT');
    // Closing now cancels the upload and keeps the video.
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText("Your report was sent, but the video didn't upload.").waitFor();
    dialog = await open('Report a bug');
    await dialog.getByText('CLIP.MOV').waitFor();

    await dialog.getByRole('button', { name: 'Retry' }).click();
    const third = await request(4);
    assert.equal(third.request().url(), upload.request().url());
    await answer(third, 201, '{"ok":true}');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('Thank you, your report was sent').waitFor();
    assert.deepEqual(requests.map(route => route.request().method()), ['POST', 'PUT', 'PUT', 'PUT']);

    const feedback = await open('Send feedback');
    assert.equal(await feedback.getByText('A video is very helpful').count(), 0);
  } finally {
    await page.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('a report changed after a failure takes a new id, and a changed video does not', async () => {
  const { page, request, answer, open } = await launch();
  try {
    const dialog = await open('Report a bug');
    const message = dialog.getByRole('textbox', { name: 'Message' });
    const picker = dialog.locator('input[type="file"]');
    await message.fill('It freezes');
    let count = 0;
    const attempt = async () => {
      await dialog.getByRole('button', { name: 'Send', exact: true }).click();
      const route = await request(++count);
      const { id } = route.request().postDataJSON();
      await answer(route, 503, `{"error":"Failure ${count}"}`);
      await dialog.getByText(`Failure ${count}`).waitFor();
      return id;
    };
    const ids = [await attempt()];
    assert.equal(await attempt(), ids[0], 'an unchanged retry');
    await message.fill('It freezes on scroll');
    ids.push(await attempt());
    await dialog.getByRole('textbox', { name: 'Email (optional)' }).fill('reader@example.com');
    ids.push(await attempt());
    await picker.setInputFiles({ name: 'shot.png', mimeType: 'image/png', buffer: png });
    ids.push(await attempt());
    await dialog.getByRole('button', { name: 'Remove screenshot' }).click();
    ids.push(await attempt());
    assert.equal(new Set(ids).size, ids.length, `each change takes a new id: ${ids}`);

    await picker.setInputFiles({ name: 'clip.mp4', mimeType: 'video/mp4', buffer: Buffer.from('movie') });
    assert.equal(await attempt(), ids.at(-1), 'adding a video');
    await dialog.getByRole('button', { name: 'Remove video' }).click();
    assert.equal(await attempt(), ids.at(-1), 'removing it');
  } finally { await page.close(); }
});
