export {};
type ScaleRequest = { id: number; bytes: Uint8Array<ArrayBuffer>; mime: string; width: number; height: number };
self.onmessage = async (event: MessageEvent<ScaleRequest>) => {
  const { id, bytes, mime, width, height } = event.data;
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: mime }), { resizeWidth: width, resizeHeight: height, resizeQuality: 'high' });
    const canvas = new OffscreenCanvas(width, height), context = canvas.getContext('2d');
    if (!context) throw new Error('Worker canvas unavailable');
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await canvas.convertToBlob(mime === 'image/jpeg' ? { type: mime, quality: 0.92 } : { type: 'image/png' });
    const buffer = await blob.arrayBuffer();
    self.postMessage({ id, buffer }, { transfer: [buffer] });
  } catch { self.postMessage({ id, buffer: null }); }
  finally { bitmap?.close(); }
};
