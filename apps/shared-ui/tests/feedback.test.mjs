import assert from 'node:assert/strict';
import { mkdtemp, open as openFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, after, test } from 'node:test';
import { browserHarness } from './support/browser.mjs';
const { createServer, webkit } = browserHarness(import.meta.url);
let browser, server;
// A reserved name, so nothing a test sends can reach the real portal.
const endpoint = 'https://feedback.test/api/feedback';
before(async () => {
  process.env.VITE_FEEDBACK_URL = endpoint;
  server = await createServer({ server: { port: 0, strictPort: false }, logLevel: 'error' });
  await server.listen();
  browser = await webkit.launch();
});
after(async () => { await browser?.close(); await server?.close(); });

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function launch({ account, beforeLoad } = {}) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  await page.addInitScript(account => {
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
      if (account && command === 'sync_status') return { generation: '1', cursor: 0, account: JSON.stringify({ server: account.server, userId: account.userId }) };
      if (account && command === 'sync_credentials_load') return account;
      if (account && command === 'sync_reconcile') return { updates: [], deleted: [] };
      if (command === 'plugin:app|version') return '0.2.3';
      if (command === 'plugin:opener|open_url') { window.openedLink = args.url; return; }
      if (command.startsWith('plugin:')) return 1;
      return [];
    } } });
  }, account ?? null);
  // Each request waits for the test to answer it.
  const requests = [];
  await page.route(`${endpoint}**`, route => { requests.push(route); });
  const request = async count => {
    while (requests.length < count) await new Promise(resolve => setTimeout(resolve, 20));
    return requests[count - 1];
  };
  const answer = (route, status, body) => route.fulfill({ status, body,
    headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' } });
  await beforeLoad?.(page);
  await page.goto(`http://localhost:${server.httpServer.address().port}`);
  const open = async () => {
    await page.getByRole('button', { name: 'Help', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Contact us', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Contact us' });
    await dialog.waitFor();
    return dialog;
  };
  return { page, requests, request, answer, open };
}

test('the one Help item explains itself beside the menu, on hover and from the keyboard', async () => {
  const { page } = await launch();
  const hint = "Whether it's a bug, a feature request or a question, we would love to know.";
  const help = page.getByRole('button', { name: 'Help', exact: true });
  const item = page.getByRole('menuitem', { name: 'Contact us', exact: true });
  const tooltip = page.getByRole('tooltip').filter({ hasText: hint });
  const beside = async () => {
    await tooltip.waitFor();
    const menu = await page.getByRole('menu').boundingBox();
    // It slides in from the menu's side.
    await page.waitForFunction(right => document.querySelector('[role="tooltip"]').getBoundingClientRect().left >= right,
      (await item.boundingBox()).x + (await item.boundingBox()).width);
    assert.ok((await tooltip.boundingBox()).x >= menu.x + menu.width - 8, 'it covers no item');
  };
  try {
    await help.click();
    assert.equal(await item.getAttribute('aria-description'), hint);
    await item.hover();
    await beside();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await tooltip.waitFor({ state: 'hidden' });

    await page.mouse.move(600, 20);
    await help.press('Enter');
    await page.getByRole('menu').waitFor();
    for (let presses = 0; presses < 8 && !await item.evaluate(element => element === document.activeElement); presses++) {
      await page.keyboard.press('ArrowDown');
    }
    await beside();
    await page.keyboard.press('ArrowDown');
    await tooltip.waitFor({ state: 'hidden' });
    await page.keyboard.press('ArrowUp');
    await beside();
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'Contact us' }).waitFor();
    await tooltip.waitFor({ state: 'hidden' });
  } finally { await page.close(); }
});

test('a message sends only what was typed and attached, once, with the version and system', async () => {
  const { page, requests, request, answer, open } = await launch();
  try {
    const dialog = await open();
    const message = dialog.getByRole('textbox', { name: 'Message' });
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    const send = dialog.getByRole('button', { name: 'Send', exact: true });
    assert.equal(await send.isDisabled(), true);
    await dialog.getByRole('status').hover();
    const version = await page.evaluate(async () => `Memnoter 0.2.3 on ${(await import('/src/lib/feedback.ts')).system}`);
    await page.getByRole('tooltip').filter({ hasText: version }).waitFor();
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
      id: body.id, message: 'The timer stops.',
      app: { version: '0.2.3', platform: system },
      screenshot: { type: 'image/png', data: png.toString('base64') },
    });
    await answer(route, 201, '{"ok":true}');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('Thank you, your message was sent').waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Help');
    assert.equal(requests.length, 1, 'a second press while sending sends nothing');

    await open();
    assert.equal(await message.inputValue(), '', 'a sent draft is cleared');
    assert.equal(await dialog.getByRole('img', { name: 'Screenshot preview' }).count(), 0);
  } finally { await page.close(); }
});

test('a failure keeps the draft, offers email and retries with the same id', async () => {
  const { page, request, answer, open } = await launch();
  try {
    let dialog = await open();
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
    assert.equal(first.email, 'reader@example.com');
    assert.equal('screenshot' in first, false);
    await answer(route, 503, '{"error":"Feedback is unavailable. Try again later."}');
    await dialog.getByText('Feedback is unavailable. Try again later.').waitFor();
    assert.equal(await message.inputValue(), 'Add a timer');

    await dialog.getByRole('button', { name: 'Email instead' }).click();
    const link = await (await page.waitForFunction(() => window.openedLink)).jsonValue();
    assert.ok(link.startsWith('mailto:hello@memnoter.com?subject=Memnoter&body=Add%20a%20timer'), link);
    assert.equal(link.includes('to%20this%20email'), false);

    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    dialog = await open();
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
    await page.getByText('Your message was not sent').waitFor();
    dialog = await open();
    await dialog.getByText('Could not send. Check your connection.').waitFor();

    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    route = await request(4);
    assert.equal(route.request().postDataJSON().id, first.id);
    await answer(route, 201, '{"ok":true}');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('Thank you, your message was sent').waitFor();
  } finally { await page.close(); }
});

test('a video follows its message, which a retry or a cancelled upload never sends again', async () => {
  const { page, requests, request, answer, open } = await launch();
  const folder = await mkdtemp(join(tmpdir(), 'memnoter-feedback-'));
  const sized = async (name, bytes) => {
    const file = await openFile(join(folder, name), 'w');
    await file.truncate(bytes);
    await file.close();
    return join(folder, name);
  };
  try {
    let dialog = await open();
    const height = async () => (await dialog.boundingBox()).height;
    await page.waitForTimeout(300); // the window scales in
    const empty = await height();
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
    assert.equal(await height(), empty, 'attaching moves nothing');
    await dialog.getByRole('textbox', { name: 'Message' }).fill('It freezes');

    await dialog.getByRole('button', { name: 'Send', exact: true }).click();
    const report = await request(1);
    assert.equal(report.request().method(), 'POST');
    assert.equal(JSON.stringify(report.request().postDataJSON()).includes('CLIP'), false);
    const { id } = report.request().postDataJSON();
    await answer(report, 201, '{"ok":true}');

    const upload = await request(2);
    assert.equal(upload.request().method(), 'PUT');
    assert.equal(upload.request().url(), `${endpoint}/${id}/video`);
    assert.equal(upload.request().headers()['content-type'], 'video/quicktime');
    await dialog.getByRole('button', { name: /^Uploading \d+%$/ }).waitFor();
    assert.equal(await height(), empty, 'uploading moves nothing');
    await answer(upload, 503, '{"error":"Videos are unavailable. Try again later."}');
    await dialog.getByText("Your message was sent, but the video didn't upload.").waitFor();
    assert.equal(await height(), empty, 'a failed upload moves nothing');
    // Why it failed is on the line's tooltip.
    await dialog.getByRole('alert').hover();
    await page.getByRole('tooltip').filter({ hasText: 'Videos are unavailable. Try again later.' }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Email instead' }).count(), 0);

    await dialog.getByRole('button', { name: 'Retry' }).click();
    const second = await request(3);
    assert.equal(second.request().method(), 'PUT');
    // Closing now cancels the upload and keeps the video.
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText("Your message was sent, but the video didn't upload.").waitFor();
    dialog = await open();
    await dialog.getByText('CLIP.MOV').waitFor();

    await dialog.getByRole('button', { name: 'Retry' }).click();
    const third = await request(4);
    assert.equal(third.request().url(), upload.request().url());
    await answer(third, 201, '{"ok":true}');
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('Thank you, your message was sent').waitFor();
    assert.deepEqual(requests.map(route => route.request().method()), ['POST', 'PUT', 'PUT', 'PUT']);
  } finally {
    await page.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test('a message changed after a failure takes a new id, and a changed video does not', async () => {
  const { page, request, answer, open } = await launch();
  try {
    const dialog = await open();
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
    await dialog.getByRole('textbox', { name: 'Name (optional)' }).fill('Sam');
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

test('the email starts as the sync account\'s or the last one used, and stays as the user leaves it', async () => {
  const { page, request, answer, open } = await launch();
  try {
    let dialog;
    let count = 0;
    const email = () => dialog.getByRole('textbox', { name: 'Email (optional)' });
    const reopen = async () => {
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      dialog = await open();
    };
    const send = async () => {
      await dialog.getByRole('textbox', { name: 'Message' }).fill('Hello');
      await dialog.getByRole('button', { name: 'Send', exact: true }).click();
      const route = await request(++count);
      await answer(route, 201, '{"ok":true}');
      await dialog.waitFor({ state: 'hidden' });
      return route.request().postDataJSON().email;
    };
    dialog = await open();
    assert.equal(await email().inputValue(), '', 'nothing to start from');
    await email().fill('last@example.com');
    assert.equal(await send(), 'last@example.com');

    await page.reload();
    dialog = await open();
    assert.equal(await email().inputValue(), 'last@example.com');
    await page.waitForFunction(() => document.activeElement?.tagName === 'TEXTAREA');
    await email().fill('');
    await reopen();
    assert.equal(await email().inputValue(), '', 'cleared stays cleared');
    assert.equal(await send(), undefined);

    dialog = await open();
    assert.equal(await email().inputValue(), 'last@example.com', 'the next message starts from the default');
    await page.evaluate(async () => {
      const { syncStatusStore } = await import('/src/lib/sync/manager.ts');
      syncStatusStore.setState(state => ({ ...state, account: { email: 'sync@example.com', server: '', userId: '1' } }));
    });
    assert.equal(await email().inputValue(), 'sync@example.com');
    await email().fill('other@example.com');
    await reopen();
    assert.equal(await email().inputValue(), 'other@example.com', 'a changed one stays changed');
    await email().fill('');
    assert.equal(await send(), undefined);
    dialog = await open();
    assert.equal(await send(), 'sync@example.com');
  } finally { await page.close(); }
});

test('a name is sent only when typed, and is remembered once a message with it is saved', async () => {
  const { page, request, answer, open } = await launch();
  try {
    let dialog;
    let count = 0;
    const name = () => dialog.getByRole('textbox', { name: 'Name (optional)' });
    const send = async (status = 201, body = '{"ok":true}') => {
      await dialog.getByRole('textbox', { name: 'Message' }).fill('Hello');
      await dialog.getByRole('button', { name: 'Send', exact: true }).click();
      const route = await request(++count);
      await answer(route, status, body);
      return route.request().postDataJSON();
    };
    dialog = await open();
    await dialog.getByRole('textbox', { name: 'Email (optional)' }).fill('reader@example.com');
    assert.equal(await name().inputValue(), '', 'not guessed from the address');
    assert.equal(await name().getAttribute('maxlength'), '80');
    await name().fill('  Sam Reader  ');
    assert.equal((await send(503, '{"error":"Later."}')).name, 'Sam Reader');
    await dialog.getByText('Later.').waitFor();
    await page.reload();
    dialog = await open();
    assert.equal(await name().inputValue(), '', 'a failed send remembers nothing');

    await name().fill('Sam Reader');
    await send();
    await dialog.waitFor({ state: 'hidden' });
    await page.reload();
    dialog = await open();
    assert.equal(await name().inputValue(), 'Sam Reader');
    await name().fill('');
    assert.equal('name' in await send(), false, 'removed for this message');
    await dialog.waitFor({ state: 'hidden' });
    dialog = await open();
    assert.equal(await name().inputValue(), 'Sam Reader', 'as the email, the next one starts from the last sent');
  } finally { await page.close(); }
});

// Answers to the calls behind "Conversations", which a test changes as it goes.
async function standIn(page) {
  const server = {
    calls: [], list: [], conversations: {}, down: false, replies: [],
  };
  await page.route('https://feedback.test/api/messages**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api/messages', '');
    const body = request.method() === 'POST' ? request.postDataJSON() : undefined;
    server.calls.push({ method: request.method(), path, body, key: (await request.allHeaders()).authorization });
    const send = (status, answer, type = 'application/json') => route.fulfill({ status,
      body: typeof answer === 'string' || Buffer.isBuffer(answer) ? answer : JSON.stringify(answer),
      headers: { 'access-control-allow-origin': '*', 'content-type': type } });
    if (server.down) return send(503, { error: 'Messages are unavailable. Try again later.' });
    if (path === '') return send(200, { messages: server.list });
    if (path.endsWith('.png')) return send(200, png, 'image/png');
    if (path.endsWith('.log')) return send(200, 'line', 'text/plain');
    if (path.endsWith('/read')) return send(200, { ok: true });
    if (path.endsWith('/replies')) return server.replies.length ? send(...server.replies.shift()) : send(201, { ok: true });
    return send(200, server.conversations[path.slice(1)]);
  });
  return server;
}

async function sendFirst({ page, request, answer, open }) {
  const help = page.getByRole('button', { name: 'Help', exact: true });
  await help.click();
  await page.getByRole('menuitem', { name: 'Contact us', exact: true }).waitFor();
  assert.equal(await yourMessages(page).count(), 1, 'nothing sent yet');
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  const dialog = await open();
  await dialog.getByRole('textbox', { name: 'Message' }).fill('The timer stops');
  await dialog.getByRole('button', { name: 'Send', exact: true }).click();
  const route = await request(1);
  const key = (await route.request().allHeaders()).authorization;
  await answer(route, 201, '{"ok":true}');
  await dialog.waitFor({ state: 'hidden' });
  // Offered at once, without a restart.
  await help.click();
  await yourMessages(page).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'hidden' });
  return key;
}

const yourMessages = page => page.getByRole('menuitem', { name: 'Conversations', exact: true });

async function openMessages(page) {
  await page.getByRole('button', { name: 'Help', exact: true }).click();
  await yourMessages(page).click();
  const dialog = page.getByRole('dialog', { name: 'Conversations', exact: true });
  await dialog.waitFor();
  return dialog;
}

test('the inbox can verify an older sync session and load its account conversations', async () => {
  const syncServer = 'https://sync.test';
  const account = { server: syncServer, email: 'reader@example.com', userId: '1', token: 'test-session', key: Buffer.alloc(32).toString('base64') };
  let assertionStatus = 200;
  let deviceHasMessages = true;
  let refreshFails = false;
  const { page } = await launch({ account, beforeLoad: async page => {
    await page.route(`${syncServer}/v1/**`, async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/v1/feedback/assertion') {
        assert.equal((await route.request().allHeaders()).authorization, 'Bearer test-session');
        if (assertionStatus !== 200) return route.fulfill({ status: assertionStatus, json: { error: 'Assertion unavailable' } });
      }
      if (path === '/v1/feedback/verification') {
        const request = route.request();
        assert.equal((await request.allHeaders()).authorization, 'Bearer test-session');
        if (request.method() === 'PUT') {
          assert.deepEqual(request.postDataJSON(), { code: '123456' });
          assertionStatus = 200;
          refreshFails = true;
        } else {
          assert.equal(request.method(), 'POST');
        }
        return route.fulfill({ json: { ok: true } });
      }
      return route.fulfill({ json: path === '/v1/feedback/assertion' ? { assertion: 'test-assertion' } : {} });
    });
    await page.route('https://feedback.test/api/messages', async route => {
      const headers = await route.request().allHeaders();
      assert.match(headers.authorization, /^Bearer [A-Za-z0-9_-]{43}$/);
      const shared = headers['x-memnoter-account'] === 'test-assertion';
      if (shared && refreshFails) return route.fulfill({ status: 503, json: { error: 'Could not load conversations.' } });
      const message = { id: shared ? 'shared' : 'local', title: shared ? 'Sent on the website' : 'Sent on this device',
        status: 'received', unread: false, updatedAt: '2026-12-29T09:30:00Z' };
      return route.fulfill({ json: { messages: shared || deviceHasMessages ? [message] : [] } });
    });
  } });
  try {
    const dialog = await openMessages(page);
    await dialog.getByRole('button', { name: /Sent on the website/ }).waitFor();
    await escape(page);
    assertionStatus = 503;
    await openMessages(page);
    await dialog.getByRole('button', { name: /Sent on this device/ }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: 'Email me a code' }).count(), 0);

    await escape(page);
    assertionStatus = 403;
    await openMessages(page);
    await dialog.getByRole('button', { name: 'Email me a code' }).waitFor();
    await dialog.getByRole('button', { name: /Sent on this device/ }).waitFor();

    await escape(page);
    deviceHasMessages = false;
    await openMessages(page);
    await dialog.getByRole('button', { name: 'Email me a code' }).waitFor();
    await dialog.getByRole('button', { name: /Sent on this device/ }).waitFor({ state: 'hidden' });
    await dialog.getByRole('button', { name: 'Email me a code' }).click();
    await dialog.getByRole('textbox', { name: 'Verification code' }).fill('123456');
    await dialog.getByRole('button', { name: 'Verify email', exact: true }).click();
    await dialog.getByText('Could not load conversations.', { exact: true }).waitFor();
    refreshFails = false;
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await dialog.getByRole('button', { name: /Sent on the website/ }).waitFor();
  } finally { await page.close(); }
});

// Escape closes the window, and the keyboard is back on the Help button.
async function escape(page) {
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Help');
}

async function pressUntil(page, key, target) {
  for (let presses = 0; presses < 12; presses++) {
    if (await target.evaluate(element => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  assert.fail(`${key} never reached ${target}`);
}

const until = async condition => {
  while (!condition()) await new Promise(resolve => setTimeout(resolve, 20));
};

const answered = () => ({
  id: 'm1', status: 'answered', entries: [
    { id: 'e1', from: 'you', author: '', text: 'The timer stops', at: '2026-12-28T10:00:00Z', files: [] },
    { id: 'e2', from: 'team', author: 'Vlad', text: '<b>Fixed</b> in the next build.', at: '2026-12-29T09:30:00Z', files: [
      { name: 'where.png', type: 'image/png', url: '/api/messages/m1/files/where.png' },
      { name: 'timer.log', type: 'text/plain', url: '/api/messages/m1/files/timer.log' },
      { name: 'elsewhere.log', type: 'text/plain', url: 'https://elsewhere.test/steal.log' },
    ] },
  ],
});

test('an answer shows a dot until it is opened, and only this device\'s key asks for it', async () => {
  const launched = await launch();
  const { page } = launched;
  const server = await standIn(page);
  let outside = 0;
  await page.route('https://elsewhere.test/**', route => { outside++; return route.abort(); });
  try {
    const key = await sendFirst(launched);
    assert.match(key, /^Bearer [A-Za-z0-9_-]{43}$/);
    assert.equal(server.calls.length, 0, 'nothing to look for before a message was sent');

    server.list = [{ id: 'm1', title: 'The timer stops', status: 'answered', unread: true, updatedAt: '2026-12-29T09:30:00Z' }];
    server.conversations.m1 = answered();
    await page.reload();
    await page.locator('[aria-label="Help"][aria-description="New answer in Conversations"]').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(100);
    assert.equal(server.calls.length, 1, 'not again within a few minutes');

    await page.getByRole('button', { name: 'Help', exact: true }).click();
    assert.equal(await yourMessages(page).getAttribute('aria-description'), 'New answer');
    assert.doesNotMatch(await page.getByRole('menuitem', { name: 'Contact us', exact: true }).getAttribute('aria-description'), /answer\./i);
    await yourMessages(page).click();
    // One conversation still opens as a list, which leads nowhere else.
    const messages = page.getByRole('dialog', { name: 'Conversations', exact: true });
    const row = messages.getByRole('button', { name: /The timer stops.*Answered/ });
    await row.waitFor();
    assert.equal(await messages.getByRole('button', { name: 'Back' }).count(), 0);
    await row.click();
    const conversation = page.getByRole('dialog', { name: 'Conversation', exact: true });
    await conversation.getByText('<b>Fixed</b> in the next build.').waitFor();
    await page.waitForFunction(() => document.querySelector('[role="dialog"] img[alt="where.png"]')?.naturalWidth === 1);
    await until(() => server.calls.some(call => call.path === '/m1/read'));
    assert.deepEqual(server.calls.find(call => call.path === '/m1/read').body, { at: '2026-12-29T09:30:00Z' });
    await page.locator('[aria-label="Help"]:not([aria-description])').waitFor();

    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (command, args, options) => command === 'save_download'
        ? Promise.resolve(void (window.saved = args)) : invoke(command, args, options);
    });
    await conversation.getByRole('button', { name: 'timer.log' }).click();
    await page.waitForFunction(() => window.saved);
    assert.deepEqual(await page.evaluate(() => window.saved), { name: 'timer.log', bytes: [...Buffer.from('line')] });
    await conversation.getByRole('button', { name: 'elsewhere.log' }).click();
    await conversation.getByText('Something went wrong. Try again later.').waitFor();
    assert.equal(outside, 0, 'the key never leaves the feedback server');
    assert.ok(server.calls.every(call => call.key === key), 'one key for every call');
    await conversation.getByRole('button', { name: 'Back' }).click();
    await row.waitFor();
    await escape(page);
  } finally { await page.close(); }
});

test('a failed reply and an unsent message both outlast their windows, from the keyboard too', async () => {
  const launched = await launch();
  const { page, open } = launched;
  const server = await standIn(page);
  try {
    await sendFirst(launched);
    server.down = true;
    await openMessages(page);
    await page.getByText('Messages are unavailable. Try again later.').waitFor();
    server.down = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.getByText('No conversations yet.').waitFor();
    await escape(page);

    let dialog = await open();
    assert.equal(await dialog.getByRole('button', { name: 'Conversations' }).count(), 0, 'it is for writing only');
    await dialog.getByRole('textbox', { name: 'Message' }).fill('A second thought');
    await escape(page);

    server.list = [{ id: 'm1', title: 'The timer stops', status: 'answered', unread: false, updatedAt: '2026-12-29T09:30:00Z' }];
    server.conversations.m1 = answered();
    server.conversations.m1.entries[1].files = [];
    const row = page.getByRole('button', { name: /The timer stops/ });
    const reply = page.getByRole('textbox', { name: 'Reply' });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    // Menu, list, conversation and reply without the pointer.
    await page.getByRole('button', { name: 'Help', exact: true }).press('Enter');
    await page.getByRole('menu').waitFor();
    await pressUntil(page, 'ArrowDown', yourMessages(page));
    await page.keyboard.press('Enter');
    await row.waitFor();
    // The rows can show just before the opening window takes the keyboard.
    await page.waitForFunction(() => document.activeElement?.closest('[role=dialog]'));
    await page.keyboard.press('ArrowDown');
    assert.ok(await row.evaluate(element => element === document.activeElement), 'arrows reach the rows');
    await page.keyboard.press('Enter');
    await reply.waitFor();
    await pressUntil(page, 'Tab', reply);
    assert.equal(await send.isDisabled(), true);
    await page.keyboard.type('It still stops');
    server.replies = [[503, { error: 'Try again in a minute.' }], [503, { error: 'Try again in a minute.' }]];
    const attempts = () => server.calls.filter(call => call.path === '/m1/replies').map(call => call.body);
    await page.keyboard.press('ControlOrMeta+Enter');
    await page.getByText('Try again in a minute.').waitFor();
    assert.equal(await reply.inputValue(), 'It still stops');
    await escape(page);

    dialog = await open();
    assert.equal(await dialog.getByRole('textbox', { name: 'Message' }).inputValue(), 'A second thought');
    await escape(page);
    await openMessages(page);
    await row.click();
    assert.equal(await reply.inputValue(), 'It still stops');
    await send.click();
    await until(() => attempts().length === 2);
    await reply.fill('It still stops on Windows');
    await send.click();
    await page.waitForFunction(() => document.querySelector('textarea[aria-label="Reply"]').value === '');
    const [first, retry, changed] = attempts();
    assert.deepEqual(retry, first);
    assert.deepEqual(Object.keys(first), ['id', 'text']);
    assert.notEqual(changed.id, first.id);
    assert.equal(changed.text, 'It still stops on Windows');
  } finally { await page.close(); }
});
