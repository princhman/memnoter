import type { Config } from "../config";
import { hmac } from "../identity";
import { getLinear } from "../linear/client";
import { findCustomer } from "../linear/customers";
import { readRecord, writeRecord } from "../store/backend";
import { decryptRecord, encryptRecord } from "../store/encryption";

const profileKey = (config: Config, email: string) => `profile-${hmac(config.identitySecret, "profile", email)}` as const;

export async function saveProfile(config: Config, email: string, name: string) {
  await writeRecord(profileKey(config, email), encryptRecord(name, config.storeKey));
}

// Only after verification. An empty string records Skip, including closing the prompt.
export async function firstSignIn(config: Config, email: string) {
  const saved = await readRecord(profileKey(config, email));
  if (saved !== null) {
    const name = decryptRecord(saved, config.storeKey);
    if (typeof name !== "string") throw new Error("Invalid profile");
    return { name, askName: false };
  }
  // A customer predating profiles is returning. Never use an internal Linear label as their name.
  let returning = false;
  try {
    const linear = await getLinear();
    returning = !!linear && !!(await findCustomer(linear, config, { kind: "email", email }));
  } catch {
    // A Linear outage must not block sign-in.
  }
  await saveProfile(config, email, "");
  return { name: "", askName: !returning };
}
