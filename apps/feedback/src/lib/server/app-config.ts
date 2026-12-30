import { getRequestEvent } from "$app/server";
import { env } from "$env/dynamic/private";
import { env as publicEnv } from "$env/dynamic/public";
import { readConfig, type Config } from "./config";

let cached: Config | undefined;

export function getConfig(): Config {
  if (!cached) {
    const { platform } = getRequestEvent();
    cached = readConfig({ ...env, ...publicEnv }, { hosted: !!platform && "env" in platform });
  }
  return cached;
}
