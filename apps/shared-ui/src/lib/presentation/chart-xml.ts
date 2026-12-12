import { attr, child, elements, textOf, type Element } from '@pptx-editor.dev/core/store';

export { attr, child, elements, textOf };

export function descendants(node: Element | undefined, local: string): Element[] {
  if (!node) return [];
  return elements(node).flatMap(item => [
    ...(item.local === local ? [item] : []), ...descendants(item, local),
  ]);
}

export function value(node: Element | undefined, name: string, fallback = ''): string {
  return attr(child(node, `c:${name}`), 'val') ?? fallback;
}

export function number(node: Element | undefined, name: string, fallback: number): number {
  const raw = value(node, name);
  const parsed = Number(raw);
  return raw !== '' && Number.isFinite(parsed) ? parsed : fallback;
}

export function cache(node: Element | undefined): (string | undefined)[] {
  const result: (string | undefined)[] = [];
  for (const point of descendants(node, 'pt')) {
    const index = Number(attr(point, 'idx'));
    if (Number.isInteger(index) && index >= 0 && index < 10000) {
      result[index] = textOf(child(point, 'c:v'));
    }
  }
  return result;
}

export function formatNumber(value: number, code = 'General'): string {
  if (!Number.isFinite(value)) return '';
  const section = code.split(';')[value < 0 ? 1 : 0] ?? code.split(';')[0] ?? 'General';
  const percent = section.includes('%');
  const decimals = section.match(/\.([0#]+)/)?.[1]?.length;
  const currency = section.match(/[$€£¥]/)?.[0] ?? '';
  const scaled = percent ? value * 100 : value;
  if (/E[+-]/i.test(section)) return scaled.toExponential(decimals ?? 2);
  const formatted = new Intl.NumberFormat('en-US', {
    useGrouping: section.includes(','),
    maximumFractionDigits: decimals ?? 2,
    minimumFractionDigits: decimals === undefined ? 0 : (section.match(/\.(0+)/)?.[1]?.length ?? 0),
  }).format(scaled);
  return `${currency}${formatted}${percent ? '%' : ''}`;
}
