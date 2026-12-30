import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { getRequestListener } from "@hono/node-server";
import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: "static",
  resolve: {
    alias: { "@": resolve("../shared-ui/src"), $lib: resolve("src/lib") },
    dedupe: ["react", "react-dom"],
  },
  server: { cors: false },
  plugins: [
    tailwindcss(),
    react(),
    {
      name: "feedback-dev",
      apply: "serve",
      async transformIndexHtml(html, ctx) {
        return (await ctx.server!.ssrLoadModule("/src/server.ts")).page(
          html,
          process.env.BRAND_NAME ?? "Memnoter",
          new URL(ctx.originalUrl ?? "/", "http://localhost").pathname,
        );
      },
      configureServer(server) {
        const handle = getRequestListener(async (request) =>
          (await server.ssrLoadModule("/src/server.ts")).serve(request, ""),
        );
        server.middlewares.use((req, res, next) => {
          if (/^\/(api\/|callback|logout)/.test(req.url ?? "") || req.method === "POST") return handle(req, res);
          next();
        });
      },
    },
  ],
});
