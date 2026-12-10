import { installDrawingRenderers } from '@pptx-editor.dev/core/layout';
import { convertMetafileInWorker } from './metafile-worker';
import { renderRasterImage } from './raster-images';
import type { PptxEditorOptions } from '@pptx-editor.dev/core';
import { presentationFonts } from './fonts';
import { renderChart } from './charts';

let installed = false;
/** Call once before creating or loading any presentation editor. */
export function installPresentationEngine(): Pick<PptxEditorOptions, 'fonts'> {
  if (installed) return { fonts: presentationFonts };
  installDrawingRenderers({ chart: renderChart, picture: renderRasterImage, metafile: convertMetafileInWorker });
  installed = true;
  return { fonts: presentationFonts };
}
