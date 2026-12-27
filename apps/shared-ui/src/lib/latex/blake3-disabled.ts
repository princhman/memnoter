// Stands in for blake3-wasm/browser.js (see vite.config.ts). Siglum catches
// the failed import and uses its built-in change-detection hash instead.
throw new Error("BLAKE3 acceleration is disabled in this build");
export function hash(): never { throw new Error("BLAKE3 is unavailable"); }
