/** What Safari's manifest.json changes from the Chromium one. */
export function safariManifest(manifest) {
  return {
    // Chrome's version floor means nothing here.
    minimum_chrome_version: undefined,
    // An event page: Safari has no module background and loses service workers.
    background: { scripts: [manifest.background.service_worker], persistent: false },
    browser_specific_settings: { safari: { strict_min_version: "17.0" } },
  };
}
