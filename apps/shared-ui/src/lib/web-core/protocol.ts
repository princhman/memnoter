export interface WebCore {
  init(): Promise<void>;
  call(command: string, argsJson: string): string;
  call_binary?(argsJson: string, bytes: Uint8Array[]): string;
  set_event_listener(listener: (event: string, payloadJson: string) => void): void;
  read_file(path: string): Uint8Array;
  write_file(path: string, bytes: Uint8Array): void;
  export_backup?(): Uint8Array;
  restore_backup?(bytes: Uint8Array): void;
}

export const STORAGE_IN_USE = "WebStorageInUseError";

export type BinaryCommand =
  | { command: "add_document_bytes"; moduleId: string | null; name: string }
  | { command: "sync_apply"; generation: string; cursor: number; entries: { seq: number; doc: string; length: number }[] }
  | { command: "sync_store_file"; generation: string; fileId: string; moduleId: string; fileType: string }
  | { command: "stage_anki_media" | "import_anki_module"; stagingId: string };

export type Operation =
  | { kind: "init" }
  | { kind: "call"; command: string; args: object }
  | { kind: "binary-call"; args: BinaryCommand; bytes: Uint8Array[] }
  | { kind: "read"; path: string }
  | { kind: "write"; path: string; bytes: Uint8Array }
  | { kind: "export-backup"; allowMissing: boolean }
  | { kind: "restore-backup"; file: File };

export type Request = Operation & { id: number };
export type Reply =
  | { kind: "result"; id: number; value: unknown }
  | { kind: "error"; id: number; message: string; code?: typeof STORAGE_IN_USE }
  | { kind: "event"; event: string; payload: unknown };

export function appFilePath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const relative = normalized.startsWith("files/") ? normalized : normalized.slice(normalized.lastIndexOf("/files/") + 1);
  if (!/^files\/(?!\.{1,2}$)[^/\u0000]+$/.test(relative)) {
    throw new Error("Expected an app data files/<id> path");
  }
  return relative;
}
