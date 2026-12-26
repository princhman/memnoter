import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { installTestBridge } from "../tests/support/browser.mjs";

// Build with CARGO_BUILD_JOBS=4 cargo build -p memnoter-core --example command-harness.
const root = fileURLToPath(new URL("../", import.meta.url));
const harness = process.argv[2] ?? fileURLToPath(new URL("../../../target/debug/examples/command-harness", import.meta.url));
const port = Number(process.env.MEMNOTER_ONBOARDING_PORT ?? 5197);
const sessions = new Map();
// Only pass commands needed by the live app for the tour. Each browser
// session gets an ephemeral Rust database, with no filesystem or sync setup.
const allowed = new Set([
  "modules", "sidebar_items", "file_folder_items", "todos", "get_content", "add_update", "save_compaction",
  "create_module", "rename_module", "delete_module", "sync_status", "sync_cards", "due_counts",
  "list_documents", "list_backups", "local_backup_settings", "publish_dirty_documents", "question_bank_enabled", "question_bank_index",
  "study_day", "unindexed_card_modules", "unindexed_modules", "index_note", "card_schedules",
  "review_modules", "review_sections", "home_activity", "study_options", "due_cards",
  "review_section_queue", "review_card_faces", "list_tags", "review_card", "card_history",
]);

const plugin = {
  name: "onboarding-browser-proof",
  transformIndexHtml(html, context) {
    if (context.path !== "/index.html") return html;
    const bridge = `window.__MEMNOTER_ONBOARDING_PREVIEW__ = true;
      (${installTestBridge.toString()})({ tauri: { invoke: async (command, args = {}) => {
        if (command.startsWith("plugin:") || command === "primary_window_ready" || command === "set_editor_history") return null;
        const response = await fetch("/__onboarding_core", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command, args }) });
        const reply = await response.json();
        if (reply.error) throw new Error(reply.error.message ?? reply.error);
        return reply.value;
      } } });`;
    return html.replace("</head>", `<script>${bridge}</script></head>`);
  },
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const cookie = req.headers.cookie?.match(/(?:^|; )memnoter_tour=([a-f0-9-]+)/)?.[1];
      if (req.url.split("?")[0] !== "/__onboarding_core") {
        if (req.headers.accept?.includes("text/html") && !cookie) {
          res.setHeader("Set-Cookie", `memnoter_tour=${randomUUID()}; HttpOnly; Path=/; SameSite=Strict`);
        }
        return next();
      }
      const localHost = ["localhost", "127.0.0.1"].some(host => req.headers.host === `${host}:${port}`);
      if (!localHost || !cookie || req.method !== "POST" || !req.headers["content-type"]?.startsWith("application/json") ||
        req.headers.origin !== `http://${req.headers.host}`) {
        res.writeHead(403).end();
        return;
      }
      let input = "";
      req.on("data", chunk => {
        input += chunk;
        if (input.length > 128_000) req.destroy();
      });
      req.on("end", () => {
        res.setHeader("Content-Type", "application/json");
        let request;
        try { request = JSON.parse(input); } catch {
          res.writeHead(400).end(JSON.stringify({ error: "Invalid preview request" }));
          return;
        }
        const { command, args } = request ?? {};
        if (!allowed.has(command)) {
          console.log("Unavailable preview command:", command);
          res.end(JSON.stringify({ error: `Preview command unavailable: ${command}` }));
          return;
        }
        if (!sessions.has(cookie)) {
          const child = spawn(harness, [], { stdio: ["pipe", "pipe", "inherit"] });
          const pending = [];
          createInterface({ input: child.stdout }).on("line", line => pending.shift()?.end(line));
          const stop = () => {
            sessions.delete(cookie);
            for (const response of pending) response.end(JSON.stringify({ error: "Preview core stopped" }));
          };
          child.once("exit", stop);
          child.once("error", stop);
          sessions.set(cookie, { child, pending });
        }
        const { child, pending } = sessions.get(cookie);
        pending.push(res);
        child.stdin.write(JSON.stringify({ command, args }) + "\n");
      });
    });
  },
};
const server = await createServer({ root, plugins: [plugin], server: { port, host: "127.0.0.1", strictPort: true } });
await server.listen();
server.printUrls();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, async () => {
    for (const { child } of sessions.values()) child.stdin.end();
    await server.close();
    process.exit();
  });
}
