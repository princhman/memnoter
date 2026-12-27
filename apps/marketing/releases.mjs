export const releasesUrl = 'https://api.github.com/repos/princhman/memnoter/releases';
export const releaseSite = 'https://github.com/princhman/memnoter/releases';
const formats = {
  'mac-arm': /_aarch64\.dmg$/,
  'mac-intel': /_x64\.dmg$/,
  windows: /_x64-setup\.exe$/,
  linux: /_amd64\.AppImage$/,
};

// Platform jobs upload independently. Publish one consistent set of actual
// uploaded assets, even when the latest tag is missing a build.
export function latestCompleteRelease(releases) {
  for (const { tag_name: tag, draft, prerelease, assets } of releases) {
    if (draft || prerelease || !/^v\d+\.\d+\.\d+$/.test(tag) || !Array.isArray(assets)) continue;
    const installers = {};
    for (const [platform, pattern] of Object.entries(formats)) {
      const asset = assets.find(({ name, state, browser_download_url: url }) =>
        state === 'uploaded' && pattern.test(name) && url === `${releaseSite}/download/${tag}/${encodeURIComponent(name)}`);
      if (!asset) break;
      installers[platform] = asset.browser_download_url;
    }
    if (Object.keys(installers).length === Object.keys(formats).length) {
      return { tag, installers };
    }
  }
  return null;
}
