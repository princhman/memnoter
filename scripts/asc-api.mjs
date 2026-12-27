// App Store Connect API client shared by the release scripts.
// Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH (the .p8 file).
import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

export { delay };

const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH } = process.env;
let key;

function token() {
  key ??= createPrivateKey(readFileSync(ASC_KEY_PATH));
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: 'ES256', kid: ASC_KEY_ID, typ: 'JWT' })}.${b64({
    iss: ASC_ISSUER_ID, iat: now, exp: now + 600, aud: 'appstoreconnect-v1',
  })}`;
  const signature = sign('sha256', Buffer.from(body), { key, dsaEncoding: 'ieee-p1363' });
  return `${body}.${signature.toString('base64url')}`;
}

export async function api(method, path, body) {
  const response = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) {
    const error = new Error(`${method} ${path.split('?')[0]} failed: ${response.status} ${await response.text()}`);
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

const POLL_MS = 30_000;
const MAX_POLLS = 180; // 90 minutes
const MAX_NOTES = 4000; // Apple's limit for "What to Test" and "What's New"

// Release notes as the plain text Apple shows to testers and customers.
export function releaseText(markdown) {
  const text = markdown.trim()
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
  if (!text) throw new Error('The release notes are empty.');
  return text.length > MAX_NOTES ? `${text.slice(0, MAX_NOTES - 1)}…` : text;
}

export async function findApp(api, bundleId) {
  const apps = await api('GET', `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}`);
  const app = apps.data.find((item) => item.attributes.bundleId === bundleId);
  if (!app) throw new Error(`No App Store Connect app has bundle ID ${bundleId}.`);
  return app;
}

// Waits until Apple has processed the upload, and requires its encryption answer.
export async function processedBuild(api, sleep, log, appId, version, buildNumber) {
  const query = new URLSearchParams({
    'filter[app]': appId, 'filter[version]': buildNumber, 'filter[preReleaseVersion.version]': version,
  });
  for (let poll = 0; poll < MAX_POLLS; poll += 1) {
    if (poll) await sleep(POLL_MS);
    let build;
    try {
      [build] = (await api('GET', `/v1/builds?${query}`)).data;
    } catch (error) {
      // Only a network error, rate limit or Apple outage is worth waiting out.
      if (error.status && error.status !== 429 && error.status < 500) throw error;
      log(`Retrying: ${error.message}`);
      continue;
    }
    const state = build?.attributes.processingState;
    if (state === 'VALID') {
      if (build.attributes.usesNonExemptEncryption !== false) {
        throw new Error(`Build ${buildNumber} lacks ITSAppUsesNonExemptEncryption = NO, so its export compliance is unanswered.`);
      }
      return build;
    }
    if (state && state !== 'PROCESSING') throw new Error(`Apple rejected build ${buildNumber}: ${state}.`);
    log(build ? 'Apple is processing the build.' : 'Waiting for the build to appear.');
  }
  throw new Error(`Build ${buildNumber} was not ready in time. Rerun this job once it has processed.`);
}
