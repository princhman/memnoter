import { useCallback, useEffect, useMemo, useState } from "react";
import { isTauri } from "../backend";
import { IS_IOS, IS_WINDOWS } from "../platform";
import { TauriLatexCompiler, type LatexInstallProgress } from "./tauri-compiler";
import type { LatexCompiler } from "./project";
import type { SourceNavigation } from "./synctex";
type Availability = { kind: "ready" } | { kind: "checking" } | { kind: "installing"; progress: LatexInstallProgress | null } | { kind: "failed"; message: string } | { kind: "unavailable"; message: string };
export function useLatexCompiler(supplied: LatexCompiler | undefined, documentId?: string) {
  const desktop = !supplied && isTauri() && !IS_IOS && !IS_WINDOWS;
  // WebView2 and WKWebView compile locally without spawning TeX executables.
  const device = !supplied && (IS_IOS || (IS_WINDOWS && isTauri()));
  const [availability, setAvailability] = useState<Availability>(() => supplied ? { kind: "ready" } : desktop || device ? { kind: "checking" } : { kind: "unavailable", message: "PDF compilation is available in the Memnoter app. You can edit and download the source here." });
  const [attempt, retry] = useState(0);
  const [packageProgress, setPackageProgress] = useState<LatexInstallProgress | null>(null);
  const native = useMemo(() => desktop ? new TauriLatexCompiler(undefined, progress => setAvailability({ kind: "installing", progress }), setPackageProgress, documentId) : null, [desktop, documentId]);
  const [wasm, setWasm] = useState<(LatexCompiler & SourceNavigation) | null>(null);
  useEffect(() => {
    if (!device) return;
    let disposed = false;
    setAvailability({ kind: "checking" });
    void import("./wasm-compiler").then(async ({ prepareWasmEngine, WasmLatexCompiler }) => {
      await prepareWasmEngine(progress => { if (!disposed) setAvailability({ kind: "installing", progress }); });
      if (disposed) return;
      setWasm(new WasmLatexCompiler(documentId)); setAvailability({ kind: "ready" });
    }).catch(error => { if (!disposed) setAvailability({ kind: "failed", message: error instanceof Error ? error.message : String(error) }); });
    return () => { disposed = true; };
  }, [device, attempt, documentId]);
  useEffect(() => {
    if (!native) return;
    let disposed = false;
    const prepare = async () => {
      setAvailability({ kind: "checking" });
      try {
        let status = await native.status(); if (disposed) return;
        if (!status.installed) { setAvailability({ kind: "installing", progress: null }); await native.install(); if (disposed) return; status = await native.status(); }
        if (disposed) return;
        setAvailability(status.sandboxed ? { kind: "ready" } : { kind: "unavailable", message: status.reason ?? "PDF compilation is unavailable on this computer." });
      } catch (error) { if (!disposed) setAvailability({ kind: "failed", message: error instanceof Error ? error.message : String(error) }); }
    };
    void prepare(); return () => { disposed = true; };
  }, [native, attempt]);
  useEffect(() => () => { native?.dispose(); }, [native]);
  const again = useCallback(() => retry(value => value + 1), []);
  // A supplied compiler navigates when it can answer SyncTeX lookups itself.
  const suppliedSync = supplied && "forward" in supplied && "inverse" in supplied ? supplied as LatexCompiler & SourceNavigation : null;
  const sync: SourceNavigation | null = suppliedSync ?? native ?? wasm;
  return { compiler: supplied ?? (availability.kind === "ready" ? native ?? wasm : null), native, sync, availability, packageProgress, retry: again };
}
