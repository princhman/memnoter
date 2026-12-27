import harfBuzzWasmUrl from '@pptx-editor.dev/core/harfbuzz.wasm?url';
import { installDrawingRenderers, setHarfBuzzWasmUrl, initializeHarfBuzz } from '@pptx-editor.dev/core/layout';
import { convertMetafileInWorker } from './metafile-worker';
import { scalePictureInWorker } from './scale-picture';
import { renderRasterImage } from './raster-images';
import type { PptxEditorOptions } from '@pptx-editor.dev/core';
import { readPresentationZip, warmOpenWorker } from './open-worker';
import { presentationFonts, preloadPresentationFonts } from './fonts';
import { presentationWorkersAvailable } from './worker-support';
import { renderChart } from './charts';

let installed = false;
/** Call once before creating or loading any presentation editor. */
export function installPresentationEngine(): Pick<PptxEditorOptions, 'fonts' | 'readZip'> {
  if (installed) return { fonts: presentationFonts, readZip: readPresentationZip };
  setHarfBuzzWasmUrl(harfBuzzWasmUrl);
  installDrawingRenderers({
    chart: renderChart,
    picture: renderRasterImage,
    ...(presentationWorkersAvailable() ? { metafile: convertMetafileInWorker, scalePicture: scalePictureInWorker } : {}),
  });
  installed = true;
  return { fonts: presentationFonts, readZip: readPresentationZip };
}

let warming: Promise<unknown> | undefined;
export function preloadPresentationEngine() {
  if (warming) return warming;
  installPresentationEngine();
  performance.mark('pptx:preload-start');
  if (presentationWorkersAvailable()) {
    try { warmOpenWorker(); } catch { /* Opening retains the validated fallback. */ }
  }
  warming = Promise.allSettled([initializeHarfBuzz(), preloadPresentationFonts()]).then(() => performance.mark('pptx:preload-done'));
  return warming;
}

export { preloadPresentationBytes } from "./open-worker";
