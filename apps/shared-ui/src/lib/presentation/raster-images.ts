type Picture = { bytes: Uint8Array; mime: string };
const pending = new WeakMap<Uint8Array, { picture?: Picture; listeners: Set<() => void>; done: boolean }>();

/** TIFF support is fetched only when a presentation actually uses TIFF bytes. */
export function renderRasterImage(bytes: Uint8Array, _named: string | undefined, changed: () => void): Picture | undefined {
  const tiff = (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42);
  if (!tiff) return;
  const existing = pending.get(bytes);
  if (existing) {
    if (!existing.done) existing.listeners.add(changed);
    return existing.picture;
  }
  const state: { listeners: Set<() => void>; done: boolean; picture?: Picture } = { listeners: new Set([changed]), done: false };
  pending.set(bytes, state);
  void import('./tiff').then(({ decodeTiff }) => { state.picture = decodeTiff(bytes); }).catch(() => {}).finally(() => {
    state.done = true;
    for (const listener of state.listeners) listener();
    state.listeners.clear();
  });
}
