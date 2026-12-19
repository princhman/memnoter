// WebKit's app scheme can load document assets through its native handler,
// but module workers on that scheme cannot reliably load their script graph.
export function presentationWorkersAvailable(): boolean {
  return typeof Worker !== "undefined" && globalThis.location?.protocol !== "memnoter-app:";
}
