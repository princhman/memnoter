/** The desktop app's localhost bridge, which the browser extension saves into. */
import { isTauri } from "@/lib/backend";
import { appStore } from "@/lib/store";

export type Pairing = { token: string; port: number | null };

async function invoke<T>(command: string, args?: Record<string, unknown>) {
  const tauri = await import("@tauri-apps/api/core");
  return tauri.invoke<T>(command, args);
}

let applied: string | undefined;
let starting: Promise<void> = Promise.resolve();

/** Tells the app whether to answer the extension. */
function apply(): Promise<void> {
  const args = { enabled: appStore.state.references, destinations: appStore.state.referenceDestinations };
  const next = JSON.stringify(args);
  if (next !== applied) {
    applied = next;
    starting = invoke<void>("set_reference_bridge", args).catch(error => {
      applied = undefined;
      throw error;
    });
  }
  return starting;
}

/** Follows the References setting for as long as the window is open. */
export function followReferenceBridge() {
  if (!isTauri()) return;
  const follow = () => void apply().catch(error => console.error("Browser extension bridge:", error));
  appStore.subscribe(follow);
  follow();
}

export const readPairing = async () => {
  await apply();
  return invoke<Pairing>("reference_bridge");
};
export const regeneratePairing = () => invoke<Pairing>("regenerate_reference_bridge_token");
