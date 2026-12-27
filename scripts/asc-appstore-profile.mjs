#!/usr/bin/env node
// Creates a fresh App Store provisioning profile for the iOS app, tied to one
// distribution certificate, and installs it for xcodebuild. Used by the
// TestFlight job, which signs manually so it never creates certificates.
//
// Usage: asc-appstore-profile.mjs <bundle id> <certificate serial hex> <profile name>
// Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH (the .p8 file).
// Prints the installed profile's name.
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { api } from './asc-api.mjs';

const [bundleIdentifier, serialArg, profileName] = process.argv.slice(2);
if (!bundleIdentifier || !serialArg || !profileName) {
  console.error('Usage: asc-appstore-profile.mjs <bundle id> <certificate serial> <profile name>');
  process.exit(2);
}
const normalizeSerial = (serial) => serial.replace(/^serial=/i, '').replace(/^0+/, '').toUpperCase();
const serial = normalizeSerial(serialArg);

const bundles = await api('GET', `/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleIdentifier)}&limit=200`);
const bundle = bundles.data.find((item) => item.attributes.identifier === bundleIdentifier);
if (!bundle) throw new Error(`Bundle ID ${bundleIdentifier} is not registered for this team.`);

const certificates = await api('GET', '/v1/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=200');
const certificate = certificates.data.find((item) => normalizeSerial(item.attributes.serialNumber) === serial);
if (!certificate) throw new Error(`No distribution certificate with serial ${serial} in App Store Connect (revoked?).`);

// Replace the profile each run, so a renewed certificate or expired profile never lingers.
const existing = await api('GET', `/v1/profiles?filter[name]=${encodeURIComponent(profileName)}&limit=200`);
for (const profile of existing.data.filter((item) => item.attributes.name === profileName)) {
  await api('DELETE', `/v1/profiles/${profile.id}`);
}

const created = await api('POST', '/v1/profiles', {
  data: {
    type: 'profiles',
    attributes: { name: profileName, profileType: 'IOS_APP_STORE' },
    relationships: {
      bundleId: { data: { type: 'bundleIds', id: bundle.id } },
      certificates: { data: [{ type: 'certificates', id: certificate.id }] },
    },
  },
});
const { profileContent, uuid } = created.data.attributes;
// Xcode 16+ reads the first folder; older tools read the second.
for (const dir of [
  join(homedir(), 'Library/Developer/Xcode/UserData/Provisioning Profiles'),
  join(homedir(), 'Library/MobileDevice/Provisioning Profiles'),
]) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${uuid}.mobileprovision`), Buffer.from(profileContent, 'base64'));
}
console.log(profileName);
