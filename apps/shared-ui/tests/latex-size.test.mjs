import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memoryProject } from '../src/lib/latex/project.ts';
import { packProject, unpackProject } from '../src/lib/latex/archive.ts';

test('project bytes leave room for encryption while oversized drafts remain editable', async () => {
  const wire = JSON.parse(readFileSync(new URL('../../sync/test/fixtures/protocol.json', import.meta.url), 'utf8'));
  const maximum = wire.MAX_FILE_BYTES - 29;
  const project = memoryProject([['main.tex', ''], ['asset.bin', new Uint8Array()]]);
  const overhead = (await packProject(project)).byteLength;
  project.write('asset.bin', new Uint8Array(maximum - overhead));
  assert.equal((await packProject(project)).byteLength, maximum);
  project.write('asset.bin', new Uint8Array(maximum - overhead + 1));
  await assert.rejects(packProject(project), /LaTeX project exceeds 100 MB/);
  const draft = await unpackProject(await packProject(project, {draft:true}), false, {draft:true});
  draft.write('main.tex', 'Still editable');
  assert.equal(draft.read('main.tex'), 'Still editable');
});
