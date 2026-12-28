import { pdfAssets } from "./pdf-assets.mjs";
import { defineConfig, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

function folioNotices(): Plugin {
  return { name: "folio-notices", generateBundle() {
    const root = new URL("../../THIRD-PARTY-NOTICES/", import.meta.url);
    const emit = (directory: URL, prefix: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) emit(new URL(`${entry.name}/`, directory), `${prefix}${entry.name}/`);
        else this.emitFile({ type: "asset", fileName: `THIRD-PARTY-NOTICES/${prefix}${entry.name}`, source: readFileSync(new URL(entry.name, directory)) });
      }
    };
    emit(root, "");
  } };
}

function webManifest(build: boolean): Plugin {
  const sizes = [256, 1024];
  return {
    name: "web-manifest",
    buildStart() {
      const pkg = new URL("./src/lib/web-core/pkg/", import.meta.url);
      if (build && ["memnoter_wasm.js", "memnoter_wasm_bg.wasm"].some(file => !existsSync(new URL(file, pkg)))) {
        this.error("The WASM core package is missing. Run scripts/build-web-core.sh with WASI_SDK_PATH set before building the web app.");
      }
    },
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        return {
          html: html.replace("/src/main.tsx", "/src/web-main.ts"),
          tags: [{ tag: "link", attrs: { rel: "manifest", href: "./manifest.webmanifest" }, injectTo: "head" }],
        };
      },
    },
    generateBundle(_options, bundle) {
      const icons = sizes.map(size => {
        const src = `icon-${size}.png`;
        this.emitFile({ type: "asset", fileName: src, source: readFileSync(new URL(`../../brand/icon-purple-${size}.png`, import.meta.url)) });
        return { src, sizes: `${size}x${size}`, type: "image/png" };
      });
      const manifest = { name: "Memnoter", short_name: "Memnoter", id: "./", start_url: "./", scope: "./", display: "standalone", icons };
      this.emitFile({ type: "asset", fileName: "manifest.webmanifest", source: JSON.stringify(manifest, null, 2) });

      // Cache the app shell, lazy viewers and fetched templates before first offline use.
      const source = normalizePath(fileURLToPath(new URL("./src/", import.meta.url)));
      const viewers = new Set([
        "components/pdf-viewer.tsx",
        "components/word-editor/index.tsx",
        "components/presentation-editor/index.tsx",
        "components/latex-editor/document.tsx",
        "components/portable-drawing.tsx",
      ].map(path => source + path));
      const assets = new Set<string>();
      const include = (name: string, followDynamic = false) => {
        if (assets.has(name)) return;
        assets.add(name);
        const item = bundle[name];
        if (item?.type !== "chunk") return;
        item.imports.forEach(dependency => include(dependency, followDynamic));
        if (followDynamic) item.dynamicImports.forEach(dependency => include(dependency, true));
        item.viteMetadata?.importedCss.forEach(file => include(file));
        if (followDynamic) item.viteMetadata?.importedAssets.forEach(file => include(file));
      };
      for (const item of Object.values(bundle)) {
        if (item.type === "chunk" && item.isEntry) {
          include(item.fileName);
          // The startup entry imports the main app while the workers open.
          item.dynamicImports.forEach(name => include(name));
        } else if (item.type === "chunk" && item.moduleIds.some(id => id.startsWith(source + "routes/") || id.includes("/node_modules/ts-fsrs/"))) {
          include(item.fileName);
        } else if (item.type === "asset" && /^assets\/blank-[^/]+\.pptx$/.test(item.fileName)) {
          include(item.fileName);
        } else if (item.fileName.startsWith("pdfjs/") || /^assets\/(worker|open\.worker|memnoter_wasm(?:_bg)?)-/.test(item.fileName)) {
          include(item.fileName);
        }
      }
      for (const item of Object.values(bundle)) {
        if (item.type === "chunk" && item.moduleIds.some(id => viewers.has(id))) {
          include(item.fileName, true);
        }
      }
      const version = createHash("sha256").update(Object.keys(bundle).sort().join("\n")).digest("hex").slice(0, 16);
      this.emitFile({ type: "asset", fileName: "memnoter-app-shell.js", source: `self.memnoterAppShell = ${JSON.stringify({ version, assets: [...assets] })};` });
    },
  };
}

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// Shown in Settings → About so a tester can tell which commit is installed.
function buildStamp() {
  try {
    const git = (args: string) => execSync(`git ${args}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = git("status --porcelain --untracked-files=no") ? "-dirty" : "";
    return `${git("rev-parse --short HEAD")}${dirty}`;
  } catch {
    return "unknown";
  }
}

// Device mode deliberately omits React Refresh and the Vite client. Reloads
// must drain native writes first; neither HMR nor an unguarded reload is safe.
const deviceDev = process.env.MEMNOTER_DEVICE_DEV === "1";
let deviceRevision = `${Date.now()}:0`;
let revision = 0;
// https://vite.dev/config/
export default defineConfig(async ({ command, mode }) => ({
  // WKWebView loads editor.html from the bundled dist directory.
  base: "./",
  define: {
    "import.meta.env.VITE_BUILD_STAMP": JSON.stringify(buildStamp()),
  },
  plugins: [
    pdfAssets(),
    ...(mode === "web" ? [webManifest(command === "build")] : []),
    folioNotices(),
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
    }),
    ...(deviceDev ? [{
      name: "ios-safe-reload",
      configureServer(server: import("vite").ViteDevServer) {
        server.middlewares.use("/@vite/client", (_req, res) => {
          res.setHeader("Content-Type", "text/javascript");
          res.end(readFileSync(new URL("./ios-vite-client.mjs", import.meta.url), "utf8"));
        });
        server.watcher.on("all", (_event, file) => {
          if (!file.includes("node_modules") && !file.includes("/.git/")) deviceRevision = `${Date.now()}:${++revision}`;
        });
        server.middlewares.use("/__ios_revision", (_req, res) => {
          res.setHeader("Cache-Control", "no-store");
          res.end(deviceRevision);
        });
      },
      transformIndexHtml: {
        order: "post" as const,
        handler(html: string) {
          return html.replace(/<script type="module" src="\/@vite\/client"><\/script>/, "")
            .replace("</head>", '<script type="module" src="/src/editor-host/live-reload.ts"></script></head>');
        },
      },
    }] : [react()]),
    tailwindcss(),
    {
      // Tailwind probes margin-trim:inline, which fails even on WebKit with
      // @property. Avoid resetting ~80 variables on every editor descendant
      // when the engine explicitly supports registered properties.
      name: "tailwind-property-fallback",
      enforce: "pre",
      transform(css, id) {
        if (!id.endsWith("/src/App.css")) return;
        return css.replace(/not \(margin-trim:\s*inline\)/g,
          "not ((margin-trim: inline) or at-rule(@property))");
      },
    },
  ],
  build: {
    ...(mode === "ios" ? { outDir: "dist/ios" } : mode === "web" ? { outDir: "dist-web" } : {}),
    rollupOptions: {
      input: mode === "web" ? { main: new URL("./index.html", import.meta.url).pathname } : {
        review: new URL("./review-native.html", import.meta.url).pathname,
        editor: new URL("./editor.html", import.meta.url).pathname,
        ...(mode === "ios" ? {} : { main: new URL("./index.html", import.meta.url).pathname }),
      },
    },
  },
  worker: { format: "es" },
  optimizeDeps: {
    exclude: ["@docx-editor.dev/fonts"],
    include: [
      "@codemirror/state", "@codemirror/view", "@codemirror/language", "@codemirror/commands", "@codemirror/search", "@codemirror/autocomplete", "@codemirror/lint", "@codemirror/legacy-modes/mode/stex", "@lezer/highlight",
      "@pptx-editor.dev/core/editor", "@pptx-editor.dev/core/store", "@pptx-editor.dev/core/layout", "@pptx-editor.dev/core/output", "@stll/folio-react", "@stll/folio-react/dialogs", "@stll/folio-core/prosemirror", "use-intl", "jszip", "cfb", "fflate",
      "@stll/folio-core/canonical/canonicalSession", "@stll/folio-core/docx/parser", "@stll/folio-core/docx/canonicalSessionInput",
      "@stll/folio-core/docx/canonicalSave", "@tiptap/pm/state",
    ],
  },
  esbuild: { jsx: "automatic" },
  resolve: {
    dedupe: ["react", "react-dom", "use-intl"],
    alias: {
      "@": new URL("./src", import.meta.url).pathname,
      // blake3-wasm 2.1.5 has an incomplete browser entry. Siglum falls back
      // to its own change-detection hash, as its bundler guide describes.
      "blake3-wasm/browser.js": new URL("./src/lib/latex/blake3-disabled.ts", import.meta.url).pathname,
    },
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: deviceDev ? false : host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
  },
}));
