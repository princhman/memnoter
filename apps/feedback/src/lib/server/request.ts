import { AsyncLocalStorage } from "node:async_hooks";
import { parse, serialize, type SerializeOptions } from "cookie";
import type { Config } from "./config";

export class Cookies {
  readonly changes: string[] = [];
  constructor(
    private header: string,
    readonly secure: boolean,
  ) {}
  get(key: string) {
    return parse(this.header)[key];
  }
  set(key: string, value: string, options: SerializeOptions) {
    this.changes.push(serialize(key, value, { secure: this.secure, httpOnly: true, sameSite: "lax", ...options }));
  }
  delete(key: string, options: SerializeOptions) {
    this.set(key, "", { ...options, maxAge: 0 });
  }
}

export interface RequestEvent {
  request: Request;
  url: URL;
  params: Record<string, string>;
  cookies: Cookies;
  platform?: App.Platform;
  config?: Config;
  getClientAddress(): string;
}
export type RequestHandler = (event: RequestEvent) => Response | Promise<Response>;
export const requests = new AsyncLocalStorage<RequestEvent>();
export function getRequestEvent() {
  const event = requests.getStore();
  if (!event) throw new Error("Missing request context");
  return event;
}
export const json = (data: unknown, init?: ResponseInit) => Response.json(data, init);
export const fail = (status: number, data: { message: string }) => new Response(data.message, { status });
export function error(status: number, message: string): never {
  throw fail(status, { message });
}
export function redirect(status: number, location: string): never {
  throw new Response(null, { status, headers: { location } });
}
