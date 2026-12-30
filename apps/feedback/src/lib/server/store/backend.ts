import { getRequestEvent } from "$app/server";
import { env } from "$env/dynamic/private";

export function cloudflareStore() {
  const { platform } = getRequestEvent();
  // adapter-node also supplies a platform object ({ req }), but no env bindings.
  if (!platform || !("env" in platform)) return null;
  if (!platform.env.INSTALLATION) throw new Error("Missing Cloudflare INSTALLATION binding");
  return platform.env.INSTALLATION.getByName("portal");
}

type RecordKey = "token" | "settings" | `profile-${string}`;

async function recordPath(key: RecordKey) {
  const { join } = await import("node:path");
  return join(env.DATA_DIR || "./data", `${key}.txt`);
}

export async function readRecord(key: RecordKey): Promise<string | null> {
  const store = cloudflareStore();
  if (store) {
    const response = await store.fetch(`https://installation/${key}`);
    if (!response.ok) throw new Error("Unable to read Cloudflare installation store");
    return response.json<string | null>();
  }
  const { readFile } = await import("node:fs/promises");
  try {
    return await readFile(await recordPath(key), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** With createOnly, returns false instead of replacing a usable record. */
export async function writeRecord(key: RecordKey, value: string, { createOnly = false } = {}) {
  const store = cloudflareStore();
  if (store) {
    const response = await store.fetch(`https://installation/${key}`, {
      method: "PUT",
      body: value,
      headers: createOnly ? { "If-None-Match": "*" } : {},
    });
    if (response.status === 409) return false;
    if (!response.ok) throw new Error("Unable to write Cloudflare installation store");
    return true;
  }
  const { mkdir, writeFile, rename, rm } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  const destination = await recordPath(key);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  if (createOnly) {
    // The caller has established that any existing file cannot be decrypted.
    await rm(destination, { force: true });
    try {
      await writeFile(destination, value, { mode: 0o600, flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    return true;
  }
  const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, value, { mode: 0o600 });
  await rename(temporary, destination);
  return true;
}
