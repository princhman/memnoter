// Browser shell commands are supplied by the web shell integration.
export function hasWebShell(): boolean { return false; }

export function isWebShellCommand(_command: string): boolean { return false; }

export function setWebShellCoreCall(
  _call: <T>(command: string, args?: object) => Promise<T>,
  _writeFile?: (path: string, bytes: Uint8Array) => Promise<void>,
) {}

export async function webShellCall<T>(command: string, _args?: object): Promise<T> {
  throw new Error(`Browser shell command unavailable: ${command}`);
}
