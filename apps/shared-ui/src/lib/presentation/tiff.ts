import UTIF from 'utif';

const converted = new WeakMap<Uint8Array, { bytes: Uint8Array; mime: string } | undefined>();

/** A display substitute only: never replace a TIFF part in a saved presentation. */
export function decodeTiff(bytes: Uint8Array): { bytes: Uint8Array; mime: string } | undefined {
  const little = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0;
  const big = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42;
  if ((!little && !big) || bytes.length > 32 * 1024 * 1024 || typeof document === 'undefined') return;
  if (converted.has(bytes)) return converted.get(bytes);
  converted.set(bytes, undefined);
  try {
    const buffer = new ArrayBuffer(bytes.length);
    new Uint8Array(buffer).set(bytes);
    const image = UTIF.decode(buffer)[0];
    const width = image?.t256?.[0] ?? 0, height = image?.t257?.[0] ?? 0;
    if (!image || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0
      || width > 8192 || height > 8192 || width * height > 16_000_000) return;
    UTIF.decodeImage(buffer, image);
    const rgba = UTIF.toRGBA8(image);
    if (rgba.length !== width * height * 4) return;
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    const binary = atob(canvas.toDataURL('image/png').split(',')[1] ?? '');
    const result = { bytes: Uint8Array.from(binary, c => c.charCodeAt(0)), mime: 'image/png' };
    canvas.width = canvas.height = 0;
    converted.set(bytes, result);
    return result;
  } catch { return undefined; }
}
