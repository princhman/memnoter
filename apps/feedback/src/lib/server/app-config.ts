import { getRequestEvent } from "./request";
import { readConfig } from "./config";

export function getConfig() {
  const event = getRequestEvent();
  return (event.config ??= readConfig(
    event.platform ? (event.platform.env as unknown as Record<string, string>) : process.env,
    { hosted: !!event.platform },
  ));
}
