import { convertMetafileToDataUrl } from 'emf-converter';
import type { MetafileRequest, MetafileResponse } from './metafile-protocol';
const active = new Map<number, AbortController>();
self.onmessage = async (event: MessageEvent<MetafileRequest>) => {
  const request = event.data;
  if (request.type === 'abort') { active.get(request.id)?.abort(); return; }
  const controller = new AbortController(); active.set(request.id, controller);
  try {
    if (typeof OffscreenCanvas === 'undefined') throw new Error('Worker canvas unavailable');
    const url = await convertMetafileToDataUrl(request.bytes, {
      maxWidth: 4096, maxHeight: 4096, maxCanvasDimension: 4096, dpiScale: 2, timeoutMs: 10000,
      ...(request.fonts.length ? { fonts: [...request.fonts], fontSmoothing: 'gray' } : {}), signal: controller.signal,
    });
    let png: Uint8Array<ArrayBuffer> | null | undefined = null;
    if (url?.startsWith('data:image/png;base64,')) {
      const binary = atob(url.slice('data:image/png;base64,'.length));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const header = new DataView(bytes.buffer);
      const fits = (n: number) => n > 0 && n <= 4096;
      if (bytes.length >= 24 && header.getUint32(0) === 0x89504e47 && fits(header.getUint32(16)) && fits(header.getUint32(20))) png = bytes;
    }
    const response: MetafileResponse = { id: request.id, ok: true, png };
    self.postMessage(response, { transfer: png ? [png.buffer] : [] });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    const response: MetafileResponse = name === 'AbortError' || name === 'TimeoutError' || controller.signal.aborted
      ? { id: request.id, ok: true, png: undefined }
      : { id: request.id, ok: false, error: String(error) };
    self.postMessage(response);
  } finally { active.delete(request.id); }
};
