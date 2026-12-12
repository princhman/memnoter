import type { PptxEditorInstance } from '@pptx-editor.dev/core/editor';

const fontRules = new WeakMap<Uint8Array, string>();
function base64(bytes: Uint8Array) {
  const view: Uint8Array & { toBase64?: () => string } = bytes;
  if (view.toBase64) return view.toBase64();
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 12288) parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 12288))));
  return parts.join('');
}

/** Capture the painted preview, including its actual fonts and scaled pictures. */
export async function thumbnailBitmap(svg: SVGSVGElement, editor: PptxEditorInstance, edge: number): Promise<string> {
  const bounds = svg.getBoundingClientRect();
  const width = edge, height = Math.max(1, Math.round(edge * (bounds.width > 0 ? bounds.height / bounds.width : 9 / 16)));
  const copy = svg.cloneNode(true);
  if (!(copy instanceof SVGSVGElement)) throw new Error('Missing slide preview');
  const families = new Set([...copy.querySelectorAll('[font-family]')].map(node => node.getAttribute('font-family')?.split(',')[0].trim()));
  const rules = editor.session?.faces.filter(face => families.has(face.id)).map(face => {
    let source = fontRules.get(face.bytes);
    if (!source) { source = base64(face.bytes); fontRules.set(face.bytes, source); }
    const mime = face.bytes[0] === 79 && face.bytes[1] === 84 && face.bytes[2] === 84 ? 'font/otf' : 'font/ttf';
    return `@font-face{font-family:"${face.id}";src:url(data:${mime};base64,${source})}`;
  }) ?? [];
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = rules.join('\n'); copy.prepend(style);
  await Promise.all([...copy.querySelectorAll('image')].map(async image => {
    const href = image.getAttribute('href') ?? image.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (!href || href.startsWith('data:')) return;
    const response = await fetch(href);
    if (!response.ok) throw new Error('Missing preview picture');
    image.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
    image.setAttribute('href', `data:${response.headers.get('content-type') ?? 'image/png'};base64,${base64(new Uint8Array(await response.arrayBuffer()))}`);
  }));
  copy.setAttribute('width', String(width)); copy.setAttribute('height', String(height));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  const image = new Image();
  try {
    image.src = url; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'); if (!context) throw new Error('Missing preview canvas');
    context.drawImage(image, 0, 0, width, height);
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Preview capture failed')), 'image/png'));
    canvas.width = canvas.height = 0;
    return URL.createObjectURL(png);
  } finally { image.src = ''; URL.revokeObjectURL(url); }
}
