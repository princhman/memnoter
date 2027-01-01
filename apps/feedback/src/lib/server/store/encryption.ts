import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Keep the existing Railway file format so migration preserves encrypted state.
export function encryptRecord(value: unknown, encodedKey: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(encodedKey, "base64"), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, encrypted, cipher.getAuthTag()].map(part => part.toString("base64url")).join(".");
}

export function decryptRecord(value: string, encodedKey: string): unknown {
  const parts = value.trim().split(".");
  if (parts.length !== 3 || parts.some(part => !part)) throw new Error("Invalid encrypted record");
  const [iv, encrypted, tag] = parts.map(part => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(encodedKey, "base64"), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8"));
}
