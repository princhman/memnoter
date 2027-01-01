// Someone signed in to Memnoter sync has a confirmed email address. The sync
// server vouches for it with a short-lived signed assertion, so the portal can
// show every conversation for that address. Off until a public key is configured.
import type { Config } from "../config";
import { normalizeEmail } from "../identity";

const LONGEST_SECONDS = 15 * 60;
const decode = (part: string) => Buffer.from(part, "base64url");

/**
 * A compact JWS signed with ES256, whose payload is `{email, aud, iat, exp}` with
 * the portal's address as `aud` and at most fifteen minutes between the times.
 * Returns the lower-cased address, or null when any of that does not hold.
 */
export async function verifiedEmail(config: Config, assertion: string, now = Date.now() / 1000) {
  try {
    const [header, payload, signature, ...rest] = assertion.split(".");
    if (!signature || rest.length || assertion.length > 4096) return null;
    if (JSON.parse(decode(header).toString()).alg !== "ES256") return null;
    const der = Buffer.from(config.accountKey.replace(/-----[^-]+-----|\s/g, ""), "base64");
    const algorithm = { name: "ECDSA", namedCurve: "P-256" };
    const key = await crypto.subtle.importKey("spki", der, algorithm, false, ["verify"]);
    const signed = new TextEncoder().encode(`${header}.${payload}`);
    if (!(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, decode(signature), signed))) return null;
    const { email, aud, iat, exp } = JSON.parse(decode(payload).toString());
    if (aud !== config.baseUrl || typeof iat !== "number" || typeof exp !== "number") return null;
    if (exp <= now || iat > now + 60 || exp - iat > LONGEST_SECONDS) return null;
    return normalizeEmail(email);
  } catch {
    return null;
  }
}
