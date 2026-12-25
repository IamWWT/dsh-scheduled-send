import { ScheduleBridge, type ExecutionUpdate } from "./host/bridge.ts";
import { registerRoutes } from "./host/routes.ts";
import { dshHome } from "./shared/dsh-home.ts";

export const name = "scheduled-send";

export const inject = ["webServer", "schedule", "sessionController", "workspaceRegistry", "sessions"];

export const VERSION = "0.10.26";

export { ScheduleBridge, type ExecutionUpdate } from "./host/bridge.ts";
export type { TaskMeta } from "./host/meta.ts";
export { registerRoutes } from "./host/routes.ts";
export { sessionOpenerOf } from "./shared/session-opener.ts";
export { sessionMetaOf } from "./shared/session-meta.ts";

export { ScheduleBridge as Scheduler } from "./host/bridge.ts";

export interface PluginConfig {
  stateDir?: string;
}

function resolveStateDir(configured: string | undefined): string {
  const home = dshHome();
  if (configured && configured.trim()) {
    const p = configured.trim();
    if (p.startsWith("/")) return p;
    return `${home.replace(/\/+$/, "")}/${p.replace(/^\/+/, "")}`;
  }
  const profile = process.env.DSH_PROFILE || "web";
  return `${home}/profiles/${profile}/scheduled-send`;
}

export function apply(ctx: unknown, config: Partial<PluginConfig> = {}): void {
  const stateDir = resolveStateDir(config.stateDir);
  const bridge = new ScheduleBridge(ctx, stateDir, VERSION);
  bridge.onExecution = (update: ExecutionUpdate) => {
    const label = update.taskIds.length > 0 ? update.taskIds.join(",") : update.sessionId;
    console.log(`[dsh-scheduled-send] execution ${update.status} ${label} ${update.durationMs}ms`);
  };
  bridge.start();
  const host = ctx as { effect?: (fn: () => () => void) => void };
  if (typeof host.effect === "function") {
    host.effect(() => {
      registerRoutes(ctx, bridge, VERSION);
      return () => bridge.stop();
    });
  } else {
    registerRoutes(ctx, bridge, VERSION);
  }
}
