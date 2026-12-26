/** Fetches what a page refers to and turns it into data URLs, once per URL. */
/** Null for a file that could not be fetched, "gone" for one the site no longer has. */
export type Loader = (url: string) => Promise<Blob | null | "gone">;

export class Resources {
  private cache = new Map<string, Promise<string | null>>();
  private failed = new Set<string>();
  private active = 0;
  private waiting: (() => void)[] = [];

  private load: Loader;
  private maxBytes: number;

  constructor(load: Loader, maxBytes: number) {
    this.load = load;
    this.maxBytes = maxBytes;
  }

  get missing() {
    return this.failed.size;
  }

  private async limited(url: string) {
    while (this.active >= 8) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active++;
    try {
      return await this.load(url);
    } catch {
      return null;
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  /** A broken link is missing from the live page too, so it is not counted. */
  private usable(url: string, blob: Blob | null | "gone", limit = Infinity) {
    if (blob === "gone") return null;
    if (blob && blob.size <= limit) return blob;
    this.failed.add(url);
    return null;
  }

  async text(url: string): Promise<string | null> {
    const blob = this.usable(url, await this.limited(url));
    return blob ? blob.text() : null;
  }

  dataUrl(url: string, type?: string): Promise<string | null> {
    if (url.startsWith("data:")) return Promise.resolve(url);
    const [resource, fragment] = url.split("#", 2);
    let result = this.cache.get(resource);
    if (!result) {
      result = this.limited(resource).then((loaded) => {
        const blob = this.usable(resource, loaded, this.maxBytes);
        return blob ? toDataUrl(blob, type) : null;
      });
      this.cache.set(resource, result);
    }
    return result.then((data) => (data && fragment ? `${data}#${fragment}` : data));
  }
}

async function toDataUrl(blob: Blob, type?: string) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  let mime = type ?? blob.type.split(";")[0];
  // SVG only renders from a data URL with the right type.
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg/.test(binary.slice(0, 1000))) mime = "image/svg+xml";
  return `data:${mime || "application/octet-stream"};base64,${btoa(binary)}`;
}

/** An absolute http, https, data or blob URL; anything else is not fetched. */
export function resolveUrl(value: string, base: string): string | null {
  try {
    const url = new URL(value.trim(), base);
    return /^(https?|data|blob):$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
