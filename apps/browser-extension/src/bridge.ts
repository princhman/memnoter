// Client for the desktop app's localhost bridge. The contract is BRIDGE.md.
import type { Added, CslItem, Destinations, Group, Module } from "./types.ts";

export const PORTS = [47113, 47114, 47115, 47116, 47117];
export const MAX_PAGE_BYTES = 50 * 1024 * 1024;

export interface PageCopy {
  snapshotHtml: string;
  readerHtml: string;
  byline: string;
  title: string;
}

export interface Status {
  app: "memnoter";
  version: string;
  referencesEnabled: boolean;
}

export type BridgeErrorCode =
  | "not_running"
  | "unauthorized"
  | "references_disabled"
  | "not_found"
  | "payload_too_large"
  | "bad_request";

const MESSAGES: Record<BridgeErrorCode, string> = {
  not_running: "Memnoter isn't running. Open the app, then try again.",
  unauthorized: "The pairing token doesn't match. Paste it again from Memnoter Settings.",
  references_disabled: "References are turned off in Memnoter. Turn them on in Settings.",
  not_found: "That module or group no longer exists. Reopen this window.",
  payload_too_large: "This page is too large to save (over 50 MB).",
  bad_request: "Memnoter could not read what was sent. Update the app and the extension.",
};

export class BridgeError extends Error {
  code: BridgeErrorCode;
  constructor(code: BridgeErrorCode, message = MESSAGES[code]) {
    super(message);
    this.code = code;
  }
}

export class Bridge {
  private token: string;
  port: number;

  private constructor(token: string, port: number) {
    this.token = token;
    this.port = port;
  }

  /** Find the app on its port list, trying the last good port first. */
  static async connect(token: string, lastPort?: number, ports = PORTS): Promise<{ bridge: Bridge; status: Status }> {
    let rejected = false;
    const order = lastPort && ports.includes(lastPort) ? [lastPort, ...ports.filter((port) => port !== lastPort)] : ports;
    for (const port of order) {
      const bridge = new Bridge(token, port);
      try {
        const status = await bridge.request<Status>("/v1/status", undefined, 1500);
        if (status.app === "memnoter") return { bridge, status };
      } catch (error) {
        // Another program may hold a port; keep looking for the app.
        if (error instanceof BridgeError && error.code === "unauthorized") rejected = true;
      }
    }
    throw new BridgeError(rejected ? "unauthorized" : "not_running");
  }

  private async request<T>(path: string, body?: string, timeout = 30000): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${this.port}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
    } catch {
      throw new BridgeError("not_running");
    }
    const reply = await response.json().catch(() => null);
    if (response.ok && reply) return reply as T;
    const code = reply?.error?.code;
    if (code && code in MESSAGES) throw new BridgeError(code as BridgeErrorCode);
    throw new BridgeError("bad_request");
  }

  async modules() {
    return this.request<{ modules: Module[]; destinations: Destinations | null }>("/v1/modules");
  }

  /** "Reference". The page's copy follows with `copyReference` unless `hasCopy`. */
  reference(reference: { moduleId: string; groupId?: string; csl: CslItem; url: string; text?: string }) {
    return this.post<{ referenceId: string; title: string; quoteId: string | null; created: boolean; quoted: boolean; hasCopy: boolean }>(
      "/v1/references",
      reference,
    );
  }

  async copyReference(referenceId: string, page: PageCopy & { url: string; csl?: CslItem }) {
    await this.post("/v1/references/copy", { referenceId, ...page });
  }

  /** The saved page Files already holds for `url`, so it needn't be captured. */
  async findPage(place: { moduleId: string; folderId?: string; url: string }) {
    return (await this.post<{ documentId: string | null }>("/v1/pages/find", place)).documentId;
  }

  /** "Save page": a file, with no reference. */
  async addPage(page: { moduleId: string; folderId?: string; update?: boolean; csl: CslItem; url: string } & PageCopy) {
    return (await this.post<{ documentId: string }>("/v1/pages", page)).documentId;
  }

  /** `documentId` is null while the page is not saved yet. */
  highlight(highlight: { moduleId: string; folderId?: string; url: string; text: string }) {
    return this.post<{ highlightId: string; created: boolean; documentId: string | null }>("/v1/highlights", highlight);
  }

  createGroup(moduleId: string, name: string) {
    return this.post<Group>("/v1/groups", { moduleId, name });
  }

  async undo(added: Added) {
    await this.post("/v1/undo", added);
  }

  private async post<T>(path: string, value: object): Promise<T> {
    const body = JSON.stringify(value);
    if (new Blob([body]).size > MAX_PAGE_BYTES) throw new BridgeError("payload_too_large");
    return this.request<T>(path, body, 120000);
  }
}
