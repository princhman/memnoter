import { invoke } from "@tauri-apps/api/core";
import type { AnkiSession, ModuleCardImport } from "./import-anki";

type Image = { id: string; mimeType: string; bytes: Uint8Array<ArrayBuffer> };

export async function* readAnkiMedia(sourceId: string, names: string[]): AsyncGenerator<Map<string, Uint8Array<ArrayBuffer>>> {
  let response: ArrayBuffer | number[];
  try {
    response = await invoke<ArrayBuffer | number[]>("read_anki_media", { sourceId, names });
  } catch (error) {
    if (names.length > 1 && String(error).includes("Anki image batch exceeds 32 MiB")) {
      const middle = Math.floor(names.length / 2);
      yield* readAnkiMedia(sourceId, names.slice(0, middle));
      yield* readAnkiMedia(sourceId, names.slice(middle));
      return;
    }
    throw error;
  }
  const buffer = Array.isArray(response) ? new Uint8Array(response).buffer : response;
  const view = new DataView(buffer);
  let offset = 0;
  const images = names.map(name => {
    const length = view.getUint32(offset, true);
    offset += 4;
    const bytes = new Uint8Array(buffer, offset, length);
    offset += length;
    return [name, bytes] as const;
  });
  if (offset !== view.byteLength) throw new Error("Unexpected bytes in Anki media batch.");
  yield new Map(images);
}

export async function openDroppedAnki(file: File) {
  const name = new TextEncoder().encode(file.name);
  const header = new Uint8Array(4 + name.byteLength);
  new DataView(header.buffer).setUint32(0, name.byteLength, true);
  header.set(name, 4);
  const bytes = await new Blob([header, file]).arrayBuffer();
  return invoke<AnkiSession>("open_anki_bytes", bytes);
}

export function beginAnkiMedia(sourceId: string): Promise<string> {
  return invoke("begin_anki_media", { sourceId });
}

export function discardAnkiMedia(stagingId: string): Promise<void> {
  return invoke("discard_anki_media", { stagingId });
}

function sendStaged<T>(command: string, stagingId: string, manifest: unknown, parts: Uint8Array[]) {
  const header = new TextEncoder().encode(JSON.stringify(manifest));
  const body = new Uint8Array(4 + header.length + parts.reduce((sum, bytes) => sum + bytes.length, 0));
  new DataView(body.buffer).setUint32(0, header.length, true);
  body.set(header, 4);
  let offset = 4 + header.length;
  for (const bytes of parts) {
    body.set(bytes, offset);
    offset += bytes.length;
  }
  return invoke<T>(command, body, { headers: { "x-memnoter-anki-staging": stagingId } });
}

export function stageAnkiMedia(stagingId: string, images: Image[]): Promise<void> {
  return sendStaged("stage_anki_media", stagingId,
    images.map(({ id, mimeType, bytes }) => ({ id, mimeType, length: bytes.length })),
    images.map(image => image.bytes));
}

export function saveAnkiModule(stagingId: string, name: string, note: Uint8Array, cards: ModuleCardImport): Promise<string> {
  return sendStaged("import_anki_module", stagingId, { name, cards }, [note]);
}
