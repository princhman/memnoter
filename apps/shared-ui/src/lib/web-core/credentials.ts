import type { SyncAccount } from "../sync/account";
import { openStore, readRecord, writeRecord } from "./storage";

const key = "sync-account";
let database: Promise<IDBDatabase> | undefined;

export function isWebCredentialCommand(command: string) {
  return command === "sync_credentials_load" || command === "sync_credentials_save" || command === "sync_credentials_delete";
}

export async function webCredentialCall(command: string, args: object) {
  const store = await (database ??= openStore("memnoter-web-credentials"));
  switch (command) {
    case "sync_credentials_load": return (await readRecord<SyncAccount>(store, key)) ?? null;
    case "sync_credentials_save":
      if (!("account" in args)) throw new Error("Missing sync account");
      await writeRecord(store, key, args.account);
      return null;
    case "sync_credentials_delete":
      await writeRecord(store, key);
      return null;
    default: throw new Error(`Unknown web credential command: ${command}`);
  }
}
