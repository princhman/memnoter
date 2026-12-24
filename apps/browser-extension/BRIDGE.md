# Memnoter localhost bridge, version 1

The desktop app serves this; the browser extension calls it.
`scripts/mock-bridge.mjs` is a development stand-in.

## Address

`http://127.0.0.1:<port>`. The app listens on the first free port of
**47113, 47114, 47115, 47116, 47117**, on the loopback address only. The
extension asks each port for `/v1/status` (the last one that worked first)
and uses the first reply with `"app": "memnoter"`.

## Pairing

Settings in the app shows a random pairing token (at least 128 bits). The user
pastes it into the extension once. Every request carries
`Authorization: Bearer <token>`.

The app must also:

- reject a `Host` header other than `127.0.0.1:<port>` (DNS rebinding);
- reject an `Origin` that starts with `http:` or `https:` (web pages);
- send no `Access-Control-Allow-*` headers. The extension has host permission
  and does not need CORS.

## Requests

All bodies are UTF-8 JSON. Unknown fields are ignored by both sides.

### `GET /v1/status`

```json
{ "app": "memnoter", "version": "0.2.1", "referencesEnabled": true }
```

Answered even when references are off.

### `GET /v1/modules`

```json
{
  "modules": [
    {
      "id": "...",
      "name": "Machine Learning",
      "groups": [
        { "id": "g1", "name": "Transformers" },
        { "id": "g2", "name": "Attention", "parentId": "g1" }
      ]
    }
  ]
}
```

`groups` are the module's reference groups in display order. `parentId` is
absent or null for a top-level group.

### `POST /v1/references` ("Reference")

```json
{
  "moduleId": "...",
  "groupId": "g2",
  "csl": { "type": "article-journal", "title": "..." },
  "url": "https://...",
  "text": "The selected text,\none line per paragraph.",
  "snapshotHtml": "<!DOCTYPE html>...",
  "readerHtml": "<div>...</div>",
  "byline": "Ada Lovelace",
  "title": "..."
}
```

The app creates or updates the module's reference for this work: the one with
the same DOI, else the same `csl.URL` when the two don't name different DOIs.
`csl.id` is only a placeholder; the app assigns its own. An update moves the
reference to `groupId` when given and fills fields it lacks, keeping the ones it
has.

`text`, when present, is kept as a quote of the reference, with a text fragment
(`#:~:text=`) added to `url`. The same text twice makes one quote.

`snapshotHtml`, `readerHtml`, `byline` and `title` are the reference's local
copy of the page; it replaces the previous one and is not listed in Files. They
are left out when the page can't be copied, as with a PDF. Reply:

```json
{ "referenceId": "...", "citationKey": "vaswani2017", "quoteId": "..." }
```

`quoteId` is null without `text`.

### `POST /v1/pages` ("Save page")

Saves the page as a file in the module's Files and makes no reference. The app
keeps `csl` with the file, so it can be referenced later.

```json
{
  "moduleId": "...",
  "csl": { "type": "webpage", "title": "..." },
  "url": "https://...",
  "snapshotHtml": "<!DOCTYPE html>...",
  "readerHtml": "<div>...</div>",
  "byline": "Ada Lovelace",
  "title": "..."
}
```

A request body is at most 50 MiB (52,428,800 bytes). Reply: `{}`.

- `snapshotHtml` is one self-contained document: no scripts, event handlers or
  iframes; images, CSS and fonts as data URLs; a Content-Security-Policy that
  blocks all loading.
- `readerHtml` is the article body from Mozilla Readability, an HTML fragment
  with its images inlined. It is `""` when no article was found.
- `byline` may be `""`. `title` is the title the user confirmed.

Both HTML strings come from a web page. The app must show them without script
execution or app privileges (for example a sandboxed iframe without
`allow-scripts`).

## Errors

```json
{ "error": { "code": "unauthorized", "message": "..." } }
```

| Status | Code | When |
| --- | --- | --- |
| 400 | `bad_request` | Body is not what this document describes. |
| 401 | `unauthorized` | Token missing or wrong. |
| 403 | `references_disabled` | References are off; every endpoint except status. |
| 404 | `not_found` | Unknown module, group or path. |
| 413 | `payload_too_large` | Body over the limit. |

The extension shows its own wording for each code, and "Memnoter isn't
running" when no port answers.
