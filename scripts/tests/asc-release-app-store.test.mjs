import { test } from 'node:test';
import assert from 'node:assert/strict';
import { submitToAppStore } from '../asc-release-app-store.mjs';

const live = { id: 'live', attributes: { versionString: '1.2.2', appVersionState: 'READY_FOR_DISTRIBUTION' } };

function appStoreConnect({ france = false, versions = [live], submissions = [], items = [] } = {}) {
  const writes = [];
  const api = async (method, path, body) => {
    if (method !== 'GET') {
      writes.push([`${method} ${path}`, body.data]);
      return { data: { id: 'new' } };
    }
    if (path.startsWith('/v1/apps?')) return { data: [{ id: 'app', attributes: { bundleId: 'app.id' } }] };
    if (path.endsWith('/appAvailabilityV2')) return { data: { id: 'availability' } };
    if (path.includes('/territoryAvailabilities') && !path.includes('cursor')) {
      return { data: [], links: { next: 'https://api.appstoreconnect.apple.com/v2/x/territoryAvailabilities?cursor=2' } };
    }
    if (path.includes('/territoryAvailabilities')) {
      return { data: [{ attributes: { available: france }, relationships: { territory: { data: { id: 'FRA' } } } }] };
    }
    if (path.includes('/appStoreVersions?')) return { data: versions };
    if (path.startsWith('/v1/builds?')) return { data: [{ id: 'build', attributes: { processingState: 'VALID', usesNonExemptEncryption: false } }] };
    if (path.endsWith('/appStoreVersionLocalizations')) return { data: [{ id: 'text' }] };
    if (path.startsWith('/v1/reviewSubmissions?')) return { data: submissions };
    if (path.includes('/items?')) return { data: items };
    throw new Error(`Unexpected ${path}`);
  };
  const run = () => submitToAppStore({
    bundleId: 'app.id', version: '1.2.3', buildNumber: '7', notes: 'Faster sync', api, sleep: async () => {}, log: () => {},
  });
  return { writes, run };
}
const paths = (writes) => writes.map(([path]) => path);

test('a new version is submitted with its build and release notes', async () => {
  const { writes, run } = appStoreConnect();
  await run();
  assert.deepEqual(paths(writes), [
    'POST /v1/appStoreVersions',
    'PATCH /v1/appStoreVersionLocalizations/text',
    'POST /v1/reviewSubmissions',
    'POST /v1/reviewSubmissionItems',
    'PATCH /v1/reviewSubmissions/new',
  ]);
  assert.equal(writes[0][1].attributes.releaseType, 'AFTER_APPROVAL');
  assert.equal(writes[0][1].relationships.build.data.id, 'build');
  assert.equal(writes[1][1].attributes.whatsNew, 'Faster sync');
  assert.deepEqual(writes[4][1].attributes, { submitted: true });
});

test('an unreleased version and its draft submission are reused', async () => {
  const draft = { id: 'draft', attributes: { versionString: '1.2.1', appVersionState: 'READY_FOR_REVIEW' } };
  const { writes, run } = appStoreConnect({
    versions: [draft, live],
    submissions: [{ id: 'open', attributes: { state: 'READY_FOR_REVIEW' } }],
    items: [{ relationships: { appStoreVersion: { data: { id: 'draft' } } } }],
  });
  await run();
  assert.deepEqual(paths(writes), [
    'PATCH /v1/appStoreVersions/draft',
    'PATCH /v1/appStoreVersionLocalizations/text',
    'PATCH /v1/reviewSubmissions/open',
  ]);
  assert.equal(writes[0][1].attributes.versionString, '1.2.3');
});

test('a rerun after submission changes nothing', async () => {
  const { writes, run } = appStoreConnect({ versions: [{ id: 'v', attributes: { versionString: '1.2.3', appVersionState: 'IN_REVIEW' } }] });
  await run();
  assert.deepEqual(writes, []);
});

test('nothing changes while France is on or another review is open', async () => {
  for (const [options, message] of [
    [{ france: true }, /France/],
    [{ submissions: [{ id: 'open', attributes: { state: 'IN_REVIEW' } }] }, /IN_REVIEW/],
  ]) {
    const { writes, run } = appStoreConnect(options);
    await assert.rejects(run, message);
    assert.deepEqual(writes, []);
  }
});
