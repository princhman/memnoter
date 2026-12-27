import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { chromium } from 'playwright';
import { exportProofVideo } from './support/proof-media.mjs';

test('recorded WebM exports to a readable animated GIF and removes the incompatible source', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'memnoter-proof-export-'));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 200 }, recordVideo: { dir: directory, size: { width: 320, height: 200 } } });
    const video = page.video();
    await page.setContent('<body style="margin:0;background:red"></body>');
    await page.evaluate(async () => {
      await document.body.animate([{ background: 'red' }, { background: 'blue' }], { duration: 500, fill: 'forwards' }).finished;
    });
    await page.close();
    const source = await video.path();
    const target = await exportProofVideo(source);
    assert.match(target, /\.gif$/);
    assert.match((await readFile(target)).subarray(0, 6).toString(), /^GIF8[79]a$/);
    await assert.rejects(access(source), { code: 'ENOENT' });
    const { stdout } = await promisify(execFile)('python3', ['-c',
      'from PIL import Image; import json,sys; i=Image.open(sys.argv[1]); print(json.dumps([i.size, i.n_frames]))', target]);
    const [size, frames] = JSON.parse(stdout);
    assert.deepEqual(size, [320, 200]);
    assert.ok(frames >= 2, `Expected an animation, got ${frames} frame(s)`);
  } finally { await browser.close(); await rm(directory, { recursive: true, force: true }); }
});
