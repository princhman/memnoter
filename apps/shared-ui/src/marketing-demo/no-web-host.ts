// The demo on memnoter.com stores nothing, so its build swaps this in for
// lib/web-core/client.ts and lib/web-shell.ts. It then ships neither the core
// nor the editors the web app loads through them.
const unavailable = () => Promise.reject(new Error("The demo has no storage."));

export const startWebCore = unavailable;
export const webCoreCall = unavailable;
export const webCoreBinaryCall = unavailable;
export const readWebFile = unavailable;
export const writeWebFile = unavailable;
export const exportWebBackup = unavailable;
export const restoreWebBackup = unavailable;
export const listenToWebCore = unavailable;

export const setWebShellCoreCall = () => {};
export const hasWebShell = () => false;
export const isWebShellCommand = () => false;
export const webShellCall = unavailable;
export const openWebAnki = unavailable;
export const sendWebAnki = unavailable;
export const exportWebCards = unavailable;
export const downloadWebFile = () => {};
