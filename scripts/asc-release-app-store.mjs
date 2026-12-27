#!/usr/bin/env node
// Submits an uploaded build to App Review with the release notes as "What's New".
// A new version is released to customers as soon as Apple approves it. Safe to
// rerun: a version that is already submitted is left alone.
//
// Usage: asc-release-app-store.mjs <bundle id> <version> <build number> <notes file>
// Env: see asc-api.mjs.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { api as ascApi, delay, findApp, processedBuild, releaseText } from './asc-api.mjs';

const EDITABLE = ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'];
const DONE = ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'ACCEPTED', 'PENDING_APPLE_RELEASE', 'PENDING_DEVELOPER_RELEASE', 'PROCESSING_FOR_DISTRIBUTION', 'READY_FOR_DISTRIBUTION'];

// The build's encryption answer is only true while France is off (see ios-live-plist.sh).
async function requireFranceOff(api, appId) {
  const availability = (await api('GET', `/v1/apps/${appId}/appAvailabilityV2`)).data;
  const territories = [];
  let path = `/v2/appAvailabilities/${availability.id}/territoryAvailabilities?include=territory&limit=200`;
  while (path) {
    const page = await api('GET', path);
    territories.push(...page.data);
    const next = page.links?.next && new URL(page.links.next);
    path = next && next.pathname + next.search;
  }
  const france = territories.find((item) => item.relationships?.territory?.data?.id === 'FRA');
  if (!france) throw new Error('Could not read whether the app is available in France.');
  if (france.attributes.available) {
    throw new Error('The app is available in France, which needs an approved French encryption declaration. Turn France off in App Store Connect → Pricing and Availability, then rerun this job.');
  }
}

export async function submitToAppStore({ bundleId, version, buildNumber, notes, api = ascApi, sleep = delay, log = console.log }) {
  const whatsNew = releaseText(notes);
  const app = await findApp(api, bundleId);
  await requireFranceOff(api, app.id);

  const versions = (await api('GET', `/v1/apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=200`)).data;
  const current = versions.find((item) => item.attributes.versionString === version);
  if (current && DONE.includes(current.attributes.appVersionState)) {
    log(`Version ${version} is already submitted: ${current.attributes.appVersionState}.`);
    return;
  }
  const open = (await api('GET', `/v1/reviewSubmissions?filter[app]=${app.id}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES`)).data;
  const busy = open.find((item) => item.attributes.state !== 'READY_FOR_REVIEW');
  if (busy) {
    throw new Error(`Another App Review submission is ${busy.attributes.state}. Finish or cancel it in App Store Connect, then rerun this job.`);
  }

  const build = await processedBuild(api, sleep, log, app.id, version, buildNumber);
  const buildLink = { build: { data: { type: 'builds', id: build.id } } };

  // Apple allows one unreleased version at a time, so reuse it under the new number.
  let target = current ?? versions.find((item) => EDITABLE.includes(item.attributes.appVersionState));
  if (target) {
    await api('PATCH', `/v1/appStoreVersions/${target.id}`, {
      data: { type: 'appStoreVersions', id: target.id, attributes: { versionString: version }, relationships: buildLink },
    });
  } else {
    target = (await api('POST', '/v1/appStoreVersions', {
      data: {
        type: 'appStoreVersions',
        attributes: { platform: 'IOS', versionString: version, releaseType: 'AFTER_APPROVAL' },
        relationships: { app: { data: { type: 'apps', id: app.id } }, ...buildLink },
      },
    })).data;
  }

  // Apple refuses "What's New" on an app's first version.
  if (versions.some((item) => item.id !== target.id)) {
    const localizations = (await api('GET', `/v1/appStoreVersions/${target.id}/appStoreVersionLocalizations`)).data;
    for (const { id } of localizations) {
      await api('PATCH', `/v1/appStoreVersionLocalizations/${id}`, {
        data: { type: 'appStoreVersionLocalizations', id, attributes: { whatsNew } },
      });
    }
  }

  // Continue a draft submission left by an earlier attempt, but never submit
  // anything else someone added to it.
  let [submission] = open;
  submission ??= (await api('POST', '/v1/reviewSubmissions', {
    data: {
      type: 'reviewSubmissions',
      attributes: { platform: 'IOS' },
      relationships: { app: { data: { type: 'apps', id: app.id } } },
    },
  })).data;
  const items = (await api('GET', `/v1/reviewSubmissions/${submission.id}/items?include=appStoreVersion`)).data;
  if (items.some((item) => item.relationships?.appStoreVersion?.data?.id !== target.id)) {
    throw new Error('A draft App Review submission contains other items. Submit or empty it in App Store Connect, then rerun this job.');
  }
  if (!items.length) {
    await api('POST', '/v1/reviewSubmissionItems', {
      data: {
        type: 'reviewSubmissionItems',
        relationships: {
          reviewSubmission: { data: { type: 'reviewSubmissions', id: submission.id } },
          appStoreVersion: { data: { type: 'appStoreVersions', id: target.id } },
        },
      },
    });
  }
  await api('PATCH', `/v1/reviewSubmissions/${submission.id}`, {
    data: { type: 'reviewSubmissions', id: submission.id, attributes: { submitted: true } },
  });
  log(`Version ${version} (${buildNumber}) is submitted to App Review.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [bundleId, version, buildNumber, notesFile] = process.argv.slice(2);
  if (!notesFile) {
    console.error('Usage: asc-release-app-store.mjs <bundle id> <version> <build number> <notes file>');
    process.exit(2);
  }
  await submitToAppStore({ bundleId, version, buildNumber, notes: readFileSync(notesFile, 'utf8') });
}
