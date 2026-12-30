import * as v from "valibot";
import { getConfig } from "../app-config";
import { token } from "./schema";
import { readRecord, writeRecord } from "./backend";
import { decryptRecord, encryptRecord } from "./encryption";

export const getToken = async () => {
  const content = await readRecord("token");
  return content === null ? null : v.parse(token, decryptRecord(content, getConfig().storeKey));
};

export const isInstalled = async () => {
  try {
    return (await getToken()) !== null;
  } catch (error) {
    // Written under another key: an operator rotated it to reset the installation.
    if ((await readRecord("token")) !== null) return false;
    throw error;
  }
};

const record = (accessToken: string, refreshToken: string, expiresInSeconds: number) => {
  const data = { accessToken, refreshToken, expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString() };
  return encryptRecord(v.parse(token, data), getConfig().storeKey);
};

export const saveToken = async (accessToken: string, refreshToken: string, expiresInSeconds: number) => {
  await writeRecord("token", record(accessToken, refreshToken, expiresInSeconds));
};

/** False when a workspace is already connected. */
export const installToken = async (accessToken: string, refreshToken: string, expiresInSeconds: number) => {
  if (await isInstalled()) return false;
  return writeRecord("token", record(accessToken, refreshToken, expiresInSeconds), { createOnly: true });
};
