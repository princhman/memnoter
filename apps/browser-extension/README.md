# Memnoter browser extension

Manifest V3, for Chrome, Edge, Brave and Safari on macOS, saving into the
desktop app through the [localhost bridge](BRIDGE.md).

- **Reference** adds the page to a module's references, with any selected text
  as a quote. The reply comes first; the page copy is captured afterwards, and
  only when the reference has none ("Update copy" takes a new one).
- **Save page** puts an offline snapshot and reader copy in the module's Files.
- **The selection bubble** on any page offers Reference and Highlight, saving
  to the module and group last used in the popup. It is off until switched on
  in the popup's settings.

## Run it

```sh
pnpm --filter memnoter-browser-extension build
pnpm --filter memnoter-browser-extension mock-bridge   # until the app serves the bridge
```

Open `chrome://extensions` (`edge://`, `brave://`), turn on Developer mode,
choose "Load unpacked" and pick `apps/browser-extension/dist`. Paste the
pairing token (`dev-token` for the mock).

## Safari

The same sources, built to `dist-safari` and wrapped in an app extension that
ships inside `Memnoter.app/Contents/PlugIns` (`tauri build` does both).

```sh
pnpm --filter memnoter-browser-extension build:safari   # apps/desktop/safari/Memnoter Safari.appex
```

`APPLE_SIGNING_IDENTITY` signs it (an "Apple Development" one is enough on your
own Mac); without it, it is signed ad hoc and Safari only lists it after
Settings > Developer > "Allow unsigned extensions", which resets when Safari
quits. Open the app once, then turn Memnoter on in Safari > Settings >
Extensions and allow it on every website: the app's address counts as one.

## Tests

```sh
pnpm --filter memnoter-browser-extension test           # metadata, fields, bridge
pnpm --filter memnoter-browser-extension test:browser   # loads the extension in Playwright's Chromium
```

## Permissions

`<all_urls>` lets a snapshot include images, styles and fonts that other sites
serve without CORS. The only other outside request is to
`api.crossref.org`, with a DOI, when a page's own metadata is thin.
