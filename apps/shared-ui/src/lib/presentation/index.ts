import harfBuzzWasmUrl from '@pptx-editor.dev/core/harfbuzz.wasm?url';
import { installDrawingRenderers, setHarfBuzzWasmUrl } from '@pptx-editor.dev/core/layout';
import { convertMetafileInWorker } from './metafile-worker';
import { scalePictureInWorker } from './scale-picture';
import { renderRasterImage } from './raster-images';
import type { PptxEditorOptions } from '@pptx-editor.dev/core';
import { presentationFonts } from './fonts';
import { renderChart } from './charts';

let installed = false;
/** Call once before creating or loading any presentation editor. */
export function installPresentationEngine(): Pick<PptxEditorOptions, 'fonts'> {
  if (installed) return { fonts: presentationFonts };
  setHarfBuzzWasmUrl(harfBuzzWasmUrl);
  installDrawingRenderers({ chart: renderChart, picture: renderRasterImage, metafile: convertMetafileInWorker, scalePicture: scalePictureInWorker });
  installed = true;
  return { fonts: presentationFonts };
}
