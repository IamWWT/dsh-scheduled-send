import { join, resolve } from "node:path";
import { homedir } from "node:os";

export const DSH_HOME_DIRNAME: string = process.env.DSH_HOME_DIRNAME?.trim() || ".dsh";

export function dshHome(): string {
  const env = process.env.DSH_HOME?.trim();
  return env ? resolve(env) : join(homedir(), DSH_HOME_DIRNAME);
}
