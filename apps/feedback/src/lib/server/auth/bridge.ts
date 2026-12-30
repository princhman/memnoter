import { publicDecrypt, constants } from "node:crypto";
import * as v from "valibot";
import { user } from "$lib/utils/types";

// The legacy bridge protocol: no expiry or replay protection.
export const verifyBridgeUser = (value: string, publicKey: string) => {
  const decrypted = publicDecrypt(
    { key: publicKey, padding: constants.RSA_PKCS1_PADDING },
    Buffer.from(value, "base64url"),
  );
  return v.parse(user, JSON.parse(decrypted.toString()));
};
