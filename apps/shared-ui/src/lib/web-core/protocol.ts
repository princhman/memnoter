export interface WebCore {
  init(): Promise<void>;
  call(command: string, argsJson: string): string;
  set_event_listener(listener: (event: string, payloadJson: string) => void): void;
  read_file(path: string): Uint8Array;
  write_file(path: string, bytes: Uint8Array): void;
}

export type Operation =
  | { kind: "init" }
  | { kind: "call"; command: string; args: object }
  | { kind: "read"; path: string }
  | { kind: "write"; path: string; bytes: Uint8Array };

export type Request = Operation & { id: number };
export type Reply =
  | { kind: "result"; id: number; value: unknown }
  | { kind: "error"; id: number; message: string }
  | { kind: "event"; event: string; payload: unknown };

export function appFilePath(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const relative = normalized.startsWith("files/") ? normalized : normalized.slice(normalized.lastIndexOf("/files/") + 1);
  if (!/^files\/(?!\.{1,2}$)[^/\u0000]+$/.test(relative)) {
    throw new Error("Expected an app data files/<id> path");
  }
  return relative;
}
