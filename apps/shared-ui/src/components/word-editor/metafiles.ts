const isMetafile = (image: HTMLImageElement) => /^data:image\/(?:x-)?(?:emf|wmf)[;,]/i.test(image.src);

async function convert(source: string) {
  const bytes = await (await fetch(source)).arrayBuffer();
  const { convertMetafileToDataUrl, getMetafileInfo } = await import("emf-converter");
  const info = await getMetafileInfo(bytes, { maxRecords: 50_000 });
  if (info?.format === "emf" && info.recordCount <= 2) return null;
  return convertMetafileToDataUrl(bytes, { maxWidth: 2048, maxHeight: 2048, maxCanvasDimension: 2048, maxRecords: 50_000 });
}

function createPreview() {
  const cache = new Map<string, Promise<string | null>>();
  return async (image: HTMLImageElement, active: () => boolean) => {
    const source = image.src;
    let preview = cache.get(source);
    if (!preview) {
      preview = convert(source).catch(() => null);
      cache.set(source, preview);
    }
    const value = await preview;
    if (!active() || image.src !== source) return;
    image.src = value ?? `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${image.width || 320}" height="${image.height || 180}"><rect width="100%" height="100%" fill="#f4f4f4"/><text x="50%" y="50%" text-anchor="middle" fill="#737373" font-family="sans-serif" font-size="14">Picture can’t be shown</text></svg>`)}`;
    if (!value) image.alt = "Picture can’t be shown";
  };
}

// The print clone never intersects the viewport. Convert its illustrations
// directly and wait for the resulting image data before opening the print UI.
export async function preparePrintImages(root: HTMLElement) {
  const preview = createPreview();
  await Promise.all(Array.from(root.querySelectorAll("img"), async image => {
    if (isMetafile(image)) await preview(image, () => true);
    image.loading = "eager";
    await image.decode().catch(() => undefined);
  }));
}

export function previewMetafiles(root: HTMLElement) {
  const preview = createPreview();
  const seen = new WeakSet<HTMLImageElement>();
  let stopped = false;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const image = entry.target;
      if (!entry.isIntersecting || !(image instanceof HTMLImageElement)) continue;
      observer.unobserve(image);
      void preview(image, () => !stopped && image.isConnected);
    }
  }, { root, rootMargin: "200px" });
  const scan = () => root.querySelectorAll("img").forEach(image => {
    if (seen.has(image) || !isMetafile(image)) return;
    seen.add(image); observer.observe(image);
  });
  scan();
  const mutations = new MutationObserver(scan);
  mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  return () => { stopped = true; mutations.disconnect(); observer.disconnect(); };
}
