// Taking a large upload through to Linear a chunk at a time, never holding it whole.

export type Reader = ReadableStreamDefaultReader<Uint8Array>;

/** The first bytes of the body, and a way to carry on from there. */
export async function peek(reader: Reader, count: number) {
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    length += value.length;
  }
  return { chunks, head: Buffer.concat(chunks) };
}

/**
 * Answering while the sender is still sending can reach them as a network error,
 * so whatever was not needed is read and dropped, up to the accepted length.
 */
export async function discard(reader: Reader, limit: number) {
  try {
    for (let seen = 0; seen <= limit; ) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += value.length;
    }
  } catch {
    // The sender has gone.
  }
}

const RENEW_EVERY_MS = 20_000;

/**
 * Writes the body to Linear's upload, counting: the declared length is only a
 * claim. `inspect` sees every chunk, and `alive` runs now and then while bytes
 * arrive.
 */
export function passThrough(
  reader: Reader,
  first: Uint8Array[],
  size: number,
  options: { cutShort: () => Error; alive: () => Promise<unknown>; inspect?: (chunk: Uint8Array, last: boolean) => void },
) {
  const { cutShort, alive, inspect } = options;
  return async (target: WritableStreamDefaultWriter<Uint8Array>) => {
    let sent = 0;
    let renewed = Date.now();
    const send = async (chunk: Uint8Array) => {
      sent += chunk.length;
      if (sent > size) throw cutShort();
      inspect?.(chunk, false);
      await target.write(chunk);
      if (Date.now() - renewed > RENEW_EVERY_MS) {
        renewed = Date.now();
        await alive();
      }
    };
    for (const chunk of first) await send(chunk);
    for (;;) {
      const { value, done } = await reader.read().catch(() => {
        throw cutShort();
      });
      if (done) break;
      await send(value);
    }
    if (sent !== size) throw cutShort();
    inspect?.(new Uint8Array(), true);
  };
}
