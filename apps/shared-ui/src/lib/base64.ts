// Use the engine's byte codec when available. Older WebViews need a loop
// because Uint8Array.from(string, mapper) also allocates one entry per character.
const arrays: Uint8ArrayConstructor & { fromBase64?: (base64: string) => Uint8Array } = Uint8Array;

export function fromBase64(text: string) {
  if (arrays.fromBase64) return arrays.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function toBase64(bytes: Uint8Array & { toBase64?: () => string }): string {
  if (bytes.toBase64) return bytes.toBase64();
  let binary = "";
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary);
}
