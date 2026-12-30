import * as v from "valibot";
import { getConfig } from "../app-config";
import { settings } from "./schema";
import { readRecord, writeRecord } from "./backend";
import { decryptRecord, encryptRecord } from "./encryption";

export const getSettings = async () => {
  const content = await readRecord("settings");
  return content === null ? null : v.parse(settings, decryptRecord(content, getConfig().storeKey));
};

export const saveSettings = async (teamId: string, labelId: string) => {
  await writeRecord("settings", encryptRecord(v.parse(settings, { teamId, labelId }), getConfig().storeKey));
};
