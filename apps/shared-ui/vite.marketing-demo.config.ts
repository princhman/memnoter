import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  define: { "import.meta.env.VITE_MARKETING_DEMO": "true" },
  resolve: { alias: [
    { find: /^.*\/(web-core\/client|web-shell)$/, replacement: fileURLToPath(new URL("./src/marketing-demo/no-web-host.ts", import.meta.url)) },
    { find: "@", replacement: fileURLToPath(new URL("./src", import.meta.url)) },
  ] },
  build: {
    outDir: "../marketing/editor",
    emptyOutDir: true,
    license: { fileName: "licenses.txt" },
    rollupOptions: { input: "marketing-demo.html" },
  },
});
