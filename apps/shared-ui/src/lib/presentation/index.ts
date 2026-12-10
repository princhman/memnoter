import { installDrawingRenderers } from '@pptx-editor.dev/core/layout';
import { renderRasterImage } from './raster-images';
import { renderChart } from './charts';

let installed = false;
/** Call once before creating or loading any presentation editor. */
export function installPresentationEngine(): void {
  if (installed) return;
  installDrawingRenderers({ chart: renderChart, picture: renderRasterImage });
  installed = true;
}
