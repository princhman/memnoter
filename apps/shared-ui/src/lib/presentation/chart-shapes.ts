import type { ChartRenderInput, GeometryPath } from '@pptx-editor.dev/core/layout';
import { resolveRunProps, type ResolvedElement, type Rgba, type ResolvedShape } from '@pptx-editor.dev/core/cascade';
import type { Element } from '@pptx-editor.dev/core/store';

export const ink: Rgba = { r: 65, g: 65, b: 65, a: 1 };
export const grid: Rgba = { r: 215, g: 215, b: 215, a: 1 };
const solid = (color: Rgba) => ({ type: 'solid', color } as const);

export function chartShapes({ frame, chart }: ChartRenderInput) {
  const items: ResolvedElement[] = [];
  let serial = 0;
  const base = (x: number, y: number, cx: number, cy: number) => ({
    nodeId: `${frame.nodeId}#chart-${serial++}`, partName: frame.partName,
    layer: frame.layer, hidden: false, name: '',
    xfrm: { x, y, cx, cy, rot: 0, flipH: false, flipV: false },
  });
  function rect(x: number, y: number, w: number, h: number, color: Rgba, ellipse = false) {
    items.push({ ...base(x, y, w, h), kind: 'shape', fill: solid(color),
      geometry: { kind: 'preset', preset: ellipse ? 'ellipse' : 'rect', adjust: new Map() } });
  }
  function path(points: readonly { x: number; y: number }[], color: Rgba, fill = false, width = 19050) {
    if (!points.length) return;
    const commands: GeometryPath['commands'][number][] = points.map((point, i) => ({ op: i ? 'L' : 'M', ...point }));
    if (fill) commands.push({ op: 'Z' });
    items.push({ ...base(0, 0, frame.xfrm.cx, frame.xfrm.cy), kind: 'shape',
      fill: fill ? solid(color) : { type: 'none' },
      geometry: { kind: 'paths', paths: [{ commands, fill: fill ? 'norm' : 'none', stroke: !fill }] },
      ...(!fill ? { line: { fill: solid(color), width, cap: 'rnd', join: 'round', miterLimit: 4, dash: 'solid', compound: 'sng' } } : {}),
    });
  }
  function label(text: string, x: number, y: number, w: number, h: number, size = 1200, align: 'l' | 'ctr' | 'r' = 'ctr', styles: readonly Element[] = []) {
    const props = { ...resolveRunProps(styles, chart.colors, chart.theme, undefined), size,
      fill: solid(ink) };
    const shape: ResolvedShape = { ...base(x, y, w, h), kind: 'shape',
      fill: { type: 'none' }, geometry: { kind: 'preset', preset: 'rect', adjust: new Map() },
      text: { body: { lIns: 0, tIns: 0, rIns: 0, bIns: 0, anchor: 'ctr', anchorCtr: false,
        wrap: 'none', vert: 'horz', rot: 0, upright: false, numCol: 1, spcCol: 0,
        autofit: { kind: 'none' }, spcFirstLastPara: false },
      paragraphs: [{ nodeId: 'chart-label', level: 0, align, marL: 0, marR: 0, indent: 0,
        lineSpacing: { pct: 1 }, spaceBefore: { pts: 0 }, spaceAfter: { pts: 0 }, bullet: null,
        defaultTab: 914400, tabs: [], rtl: false, eaLineBreak: false, latinLineBreak: false,
        hangingPunct: false, endProps: props,
        runs: [{ kind: 'text', nodeId: 'chart-label-run', text, props }] }] } };
    items.push(shape);
  }
  return { items, rect, path, label };
}
