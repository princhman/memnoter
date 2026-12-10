import { useCallback, useEffect, useMemo, useState } from "react";
import { isTauri } from "../backend";
import { IS_IOS, IS_WINDOWS } from "../platform";
import { TauriLatexCompiler, type LatexInstallProgress } from "./tauri-compiler";
import type { CompileResult, LatexCompiler } from "./project";
type Availability = { kind: "ready" } | { kind: "checking" } | { kind: "installing"; progress: LatexInstallProgress | null } | { kind: "failed"; message: string } | { kind: "unavailable"; message: string };
export function useLatexCompiler(supplied: LatexCompiler | undefined, preview: (result: CompileResult) => void, documentId?: string) {
  const desktop = !supplied && isTauri() && !IS_IOS && !IS_WINDOWS;
  const [availability, setAvailability] = useState<Availability>(() => supplied ? { kind: "ready" } : desktop ? { kind: "checking" } : { kind: "unavailable", message: "PDF compilation is available on Mac and Linux. You can edit and download the source here." });
  const [attempt, retry] = useState(0);
  const [packageProgress, setPackageProgress] = useState<LatexInstallProgress | null>(null);
  const native = useMemo(() => desktop ? new TauriLatexCompiler(preview, progress => setAvailability({ kind: "installing", progress }), setPackageProgress, documentId) : null, [desktop, preview, documentId]);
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
  const again = useCallback(() => retry(value => value + 1), []);
  return { compiler: supplied ?? (availability.kind === "ready" ? native : null), native, availability, packageProgress, retry: again };
}
