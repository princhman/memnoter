export function init(): Promise<void>;
export default init;
export function call(command: string, argsJson: string): string;
export function call_binary(commandJson: string, bytes: Uint8Array): string;
export function set_event_listener(callback: (event: string, payloadJson: string) => void): void;
export function read_file(relativePath: string): Uint8Array;
export function write_file(relativePath: string, bytes: Uint8Array): void;
export function export_backup(): Uint8Array;
export function restore_backup(bytes: Uint8Array): void;
