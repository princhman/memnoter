import { test } from 'node:test';
import assert from 'node:assert/strict';
import { releaseBuild } from '../asc-release-testflight.mjs';

function appStoreConnect({ group = {}, builds, submissions = [] }) {
  const writes = [];
  const api = async (method, path, body) => {
    if (method !== 'GET') {
      writes.push([method, path, body.data]);
      return { data: { attributes: { betaReviewState: 'WAITING_FOR_REVIEW' } } };
    }
    if (path.startsWith('/v1/apps?')) return { data: [{ id: 'app', attributes: { bundleId: 'app.id' } }] };
    if (path.startsWith('/v1/betaGroups?')) return { data: [{ id: 'group', attributes: { name: 'Testers', isInternalGroup: false, ...group } }] };
    if (path.startsWith('/v1/builds?')) {
      const next = builds.length > 1 ? builds.shift() : builds[0];
      if (next instanceof Error) throw next;
      return { data: next ? [{ id: 'build', attributes: next }] : [] };
    }
    if (path.endsWith('/betaBuildLocalizations')) return { data: [{ id: 'text' }] };
    if (path.endsWith('/buildBetaDetail')) return { data: { id: 'detail' } };
    if (path.startsWith('/v1/betaAppReviewSubmissions?')) return { data: submissions };
    throw new Error(`Unexpected ${path}`);
  };
  const run = () => releaseBuild({
    bundleId: 'app.id', version: '1.2.3', buildNumber: '7', groupName: 'testers',
    notes: '## New\n- **Faster** sync\n', api, sleep: async () => {}, log: () => {},
  });
  return { writes, run };
}
const valid = { processingState: 'VALID', usesNonExemptEncryption: false };
const paths = (writes) => writes.map(([method, path]) => `${method} ${path}`);

test('an external release waits for processing, then submits with the release notes', async () => {
  const outage = Object.assign(new Error('unavailable'), { status: 503 });
  const { writes, run } = appStoreConnect({ builds: [null, outage, { processingState: 'PROCESSING' }, valid] });
  await run();
  assert.deepEqual(paths(writes), [
    'PATCH /v1/betaBuildLocalizations/text',
    'POST /v1/betaGroups/group/relationships/builds',
    'PATCH /v1/buildBetaDetails/detail',
    'POST /v1/betaAppReviewSubmissions',
  ]);
  assert.equal(writes[0][2].attributes.whatsNew, 'New\n- Faster sync');
});

test('a rerun does not submit the same build twice', async () => {
  const { writes, run } = appStoreConnect({ builds: [valid], submissions: [{ attributes: { betaReviewState: 'APPROVED' } }] });
  await run();
  assert.ok(!paths(writes).includes('POST /v1/betaAppReviewSubmissions'));
});

test('an internal group with every build only gets the notes', async () => {
  const { writes, run } = appStoreConnect({ builds: [valid], group: { isInternalGroup: true, hasAccessToAllBuilds: true } });
  await run();
  assert.deepEqual(paths(writes), ['PATCH /v1/betaBuildLocalizations/text']);
});

test('nothing is released when the build, its encryption answer or the group is wrong', async () => {
  for (const [options, message] of [
    [{ builds: [{ processingState: 'INVALID' }] }, /rejected/],
    [{ builds: [{ ...valid, usesNonExemptEncryption: null }] }, /export compliance/],
    [{ builds: [valid], group: { name: 'Friends' } }, /found 0/],
  ]) {
    const { writes, run } = appStoreConnect(options);
    await assert.rejects(run, message);
    assert.deepEqual(writes, []);
  }
});
