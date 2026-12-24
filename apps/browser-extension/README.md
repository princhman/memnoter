# Memnoter browser extension

Manifest V3, for Chrome, Edge and Brave, saving into the desktop app through
the [localhost bridge](BRIDGE.md).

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

## Tests

```sh
pnpm --filter memnoter-browser-extension test           # metadata, fields, bridge
pnpm --filter memnoter-browser-extension test:browser   # loads the extension in Playwright's Chromium
```

## Permissions

`<all_urls>` lets a snapshot include images, styles and fonts that other sites
serve without CORS. The only other outside request is to
`api.crossref.org`, with a DOI, when a page's own metadata is thin.
