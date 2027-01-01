import type { InkDocument, imageAnnotationSource } from "./portable-ink";

type Owner = { moduleId: string; imageId: string };
const key = (owner: Owner) => `portable-ink:${JSON.stringify([owner.moduleId, owner.imageId])}`;

// Web Locks are origin-wide and released automatically if the webview disappears.
// Hosts without Web Locks use immutable checkpoint keys instead.
export async function withDrawingLock<T>(owner: Owner, edit: () => Promise<T>) {
  if (!navigator.locks) return edit();
  return navigator.locks.request(key(owner), { ifAvailable: true }, lock => {
    if (!lock) throw new Error("This drawing is open in another window. Close it there first.");
    return edit();
  });
}

export function openDraft(owner: Owner, storage = localStorage) {
  const name = key(owner);
  // A window can recover one pending draft at a time. Never replace another
  // writer's key in place. Acknowledgements only remove the exact version used.
  let slot = name;
  if (storage.getItem(name) === null) {
    for (let i = 0; i < storage.length; i++) {
      const candidate = storage.key(i);
      if (candidate?.startsWith(name + ":")) { slot = candidate; break; }
    }
  }
  let previous = storage.getItem(slot);
  return {
    retained: previous,
    checkpoint(document: InkDocument | ReturnType<typeof imageAnnotationSource>, base: string | null) {
      const draftId = crypto.randomUUID();
      const next = JSON.stringify({ document, base, draftId });
      const destination = navigator.locks ? name : name + ":" + draftId;
      storage.setItem(destination, next);
      if (slot !== destination && previous && storage.getItem(slot) === previous) storage.removeItem(slot);
      slot = destination;
      previous = next;
      return true;
    },
    receipt(): string | null {
      return previous ? JSON.parse(previous).draftId ?? null : null;
    },
    discard() {
      if (storage.getItem(slot) === previous) storage.removeItem(slot);
    },
  };
}

// A successful publication may be acknowledged after another editor has opened
// or even after a worksheet is reloaded. Never delete a newer checkpoint.
export async function acknowledgeDraft(owner: Owner, draftId: string | null, storage = localStorage) {
  const remove = () => {
    const name = key(owner);
    if (draftId) storage.removeItem(name + ":" + draftId);
    const saved = storage.getItem(name);
    if (saved && (JSON.parse(saved).draftId ?? null) === draftId) storage.removeItem(name);
  };
  if (!navigator.locks) return remove();
  await navigator.locks.request(key(owner), { ifAvailable: true }, lock => { if (lock) remove(); });
}
