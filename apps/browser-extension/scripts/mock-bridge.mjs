// Development only: stands in for the desktop app's bridge (BRIDGE.md).
//   node scripts/mock-bridge.mjs [--port 47113] [--token dev-token] [--out dir] [--references-off]
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const LIMIT = 50 * 1024 * 1024;

export const MODULES = [
  {
    id: "m1",
    name: "Machine Learning",
    folders: [{ id: "f1", name: "Papers" }],
    groups: [
      { id: "g1", name: "Transformers" },
      { id: "g2", name: "Attention", parentId: "g1" },
      { id: "g3", name: "Optimisation" },
    ],
  },
  { id: "m2", name: "Modern History", groups: [], folders: [] },
];

export function createMockBridge({ token = "dev-token", out, referencesEnabled = true, destinations = null } = {}) {
  const references = [];
  const pages = [];
  let written = 0;
  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const fail = (status, code) => send(status, { error: { code, message: code } });
    const origin = request.headers.origin;
    if (request.headers.host !== `127.0.0.1:${server.address().port}` || /^https?:/.test(origin ?? "")) return fail(403, "bad_request");
    if (request.headers.authorization !== `Bearer ${token}`) return fail(401, "unauthorized");
    const route = `${request.method} ${request.url}`;
    if (route === "GET /v1/status") return send(200, { app: "memnoter", version: "0.0.0-mock", referencesEnabled });
    if (!referencesEnabled) return fail(403, "references_disabled");
    if (route === "GET /v1/modules") return send(200, { modules: MODULES, destinations });

    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size <= LIMIT) chunks.push(chunk);
    }
    if (size > LIMIT) return fail(413, "payload_too_large");
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      return fail(400, "bad_request");
    }
    const module = MODULES.find((item) => item.id === body.moduleId);
    const keep = async () => {
      if (!out || !body.snapshotHtml) return;
      const name = `${out}/page-${++written}`;
      await mkdir(out, { recursive: true });
      await writeFile(`${name}-snapshot.html`, body.snapshotHtml);
      await writeFile(`${name}-reader.html`, body.readerHtml);
    };
    const address = (url) => url.split("#")[0].replace(/\/$/, "");
    const savedPage = () => pages.findIndex((page) => page.moduleId === body.moduleId && address(page.url) === address(body.url));
    const documentId = () => (savedPage() < 0 ? null : `d${savedPage() + 1}`);
    if (route === "POST /v1/references/copy") {
      const reference = references[Number(body.referenceId.slice(1)) - 1];
      if (!reference) return fail(404, "not_found");
      Object.assign(reference, { snapshotHtml: body.snapshotHtml, readerHtml: body.readerHtml });
      await keep();
      console.log(`page copy: ${(size / 1024).toFixed(0)} KB from ${body.url}`);
      return send(200, {});
    }
    if (route === "POST /v1/undo") {
      console.log("undo", body);
      return send(200, {});
    }
    if (!module || (body.groupId && !module.groups.some((group) => group.id === body.groupId))) return fail(404, "not_found");
    if (route === "POST /v1/groups") {
      const group = { id: `g${module.groups.length + 10}`, name: body.name };
      module.groups.push(group);
      return send(200, group);
    }
    if (route === "POST /v1/pages/find") return send(200, { documentId: documentId() });
    if (route === "POST /v1/highlights") {
      console.log(`highlight "${body.text}" on ${body.url}`);
      return send(200, { highlightId: "h1", created: true, documentId: documentId() });
    }
    if (route === "POST /v1/pages") {
      if (!body.csl?.type) return fail(400, "bad_request");
      await keep();
      pages.push(body);
      console.log(`page for ${body.moduleId}: ${(size / 1024).toFixed(0)} KB from ${body.url}`);
      return send(200, { documentId: `d${pages.length}` });
    }
    if (route === "POST /v1/references") {
      if (!body.csl?.type) return fail(400, "bad_request");
      const found = references.findIndex((item) => item.moduleId === body.moduleId && address(item.url) === address(body.url));
      const at = found < 0 ? references.push(body) - 1 : found;
      console.log(`reference: ${body.csl.title}${body.text ? `, quoting "${body.text}"` : ""}`);
      return send(200, {
        referenceId: `r${at + 1}`, title: body.csl.title ?? "Untitled", quoteId: body.text ? `q${at + 1}` : null,
        created: found < 0, quoted: !!body.text, hasCopy: !!references[at].snapshotHtml,
      });
    }
    return fail(404, "not_found");
  });
  return { server, references, pages };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "47113" },
      token: { type: "string", default: "dev-token" },
      out: { type: "string", default: `${tmpdir()}/memnoter-mock-bridge` },
      "references-off": { type: "boolean", default: false },
    },
  });
  const { server } = createMockBridge({ token: values.token, out: values.out, referencesEnabled: !values["references-off"] });
  server.listen(Number(values.port), "127.0.0.1", () =>
    console.log(`Mock bridge on http://127.0.0.1:${values.port}\nPairing token: ${values.token}\nPages go to ${values.out}`),
  );
}
