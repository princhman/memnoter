#!/usr/bin/env node
// Waits for Apple to process an uploaded build, sets its "What to Test" text,
// gives it to one TestFlight group and, for an external group, submits it for
// beta review. Safe to rerun: finished steps are detected or repeated harmlessly.
//
// Usage: asc-release-testflight.mjs <bundle id> <version> <build number> <notes file> <group name>
// Env: see asc-api.mjs.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { api as ascApi, delay, findApp, processedBuild, releaseText } from './asc-api.mjs';

export async function releaseBuild({ bundleId, version, buildNumber, groupName, notes, api = ascApi, sleep = delay, log = console.log }) {
  const whatsNew = releaseText(notes);
  const app = await findApp(api, bundleId);

  const groups = (await api('GET', `/v1/betaGroups?filter[app]=${app.id}&limit=200`)).data;
  const matches = groups.filter((item) => item.attributes.name.trim().toLowerCase() === groupName.toLowerCase());
  if (matches.length !== 1) {
    throw new Error(`Expected one TestFlight group named "${groupName}", found ${matches.length}. Groups: ${groups.map((item) => item.attributes.name).join(', ') || 'none'}.`);
  }
  const [group] = matches;

  const build = await processedBuild(api, sleep, log, app.id, version, buildNumber);

  const localizations = (await api('GET', `/v1/builds/${build.id}/betaBuildLocalizations`)).data;
  for (const { id } of localizations) {
    await api('PATCH', `/v1/betaBuildLocalizations/${id}`, {
      data: { type: 'betaBuildLocalizations', id, attributes: { whatsNew } },
    });
  }
  if (!localizations.length) {
    await api('POST', '/v1/betaBuildLocalizations', {
      data: {
        type: 'betaBuildLocalizations',
        attributes: { locale: 'en-US', whatsNew },
        relationships: { build: { data: { type: 'builds', id: build.id } } },
      },
    });
  }

  const { isInternalGroup, hasAccessToAllBuilds, name } = group.attributes;
  // Apple gives such groups every build and refuses explicit additions.
  if (!(isInternalGroup && hasAccessToAllBuilds)) {
    await api('POST', `/v1/betaGroups/${group.id}/relationships/builds`, { data: [{ type: 'builds', id: build.id }] });
  }
  if (isInternalGroup) {
    log(`Build ${buildNumber} is available to the internal group "${name}".`);
    return;
  }

  // Start testing and notify testers as soon as beta review approves the build.
  const detail = (await api('GET', `/v1/builds/${build.id}/buildBetaDetail`)).data;
  await api('PATCH', `/v1/buildBetaDetails/${detail.id}`, {
    data: { type: 'buildBetaDetails', id: detail.id, attributes: { autoNotifyEnabled: true } },
  });
  const submissions = (await api('GET', `/v1/betaAppReviewSubmissions?filter[build]=${build.id}`)).data;
  if (submissions.length) {
    log(`Build ${buildNumber} was already submitted: ${submissions[0].attributes.betaReviewState}.`);
    return;
  }
  const submission = await api('POST', '/v1/betaAppReviewSubmissions', {
    data: {
      type: 'betaAppReviewSubmissions',
      relationships: { build: { data: { type: 'builds', id: build.id } } },
    },
  });
  log(`Build ${buildNumber} is assigned to "${name}" and submitted for beta review: ${submission.data.attributes.betaReviewState}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [bundleId, version, buildNumber, notesFile, groupName] = process.argv.slice(2);
  if (!groupName) {
    console.error('Usage: asc-release-testflight.mjs <bundle id> <version> <build number> <notes file> <group name>');
    process.exit(2);
  }
  await releaseBuild({ bundleId, version, buildNumber, groupName, notes: readFileSync(notesFile, 'utf8') });
}
