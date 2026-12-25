#!/usr/bin/env node
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

export function pluginRoot(importMetaUrl) {
  return resolve(dirname(fileURLToPath(importMetaUrl)), "..");
}

export const DSH_HOME_DIRS = (() => {
  const override = (process.env.DSH_HOME_DIRS || "")
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return override.length ? override : [".dsh"];
})();

export function buildFallbackDirs(opts = {}) {
  const out = [];
  const push = (p) => {
    if (typeof p !== "string" || p.length === 0) return;
    const nm = /node_modules[\\/]?$/.test(p) ? p.replace(/[\\/]+$/, "") : join(p, "node_modules");
    if (!out.includes(nm) && existsSync(nm)) out.push(nm);
  };

  push(process.env.DSH_PROFILE_NODE_MODULES);
  push(process.env.DSH_HARNESS_ROOT);
  for (const k of opts.envKeys ?? []) push(process.env[k]);
  const legacy = process.env.DSH_LEGACY_NODE_MODULES;
  if (legacy) for (const p of legacy.split(delimiter)) push(p);

  if (opts.importMetaUrl) {
    const root = pluginRoot(opts.importMetaUrl);
    let dir = root;
    for (let i = 0; i < 4; i += 1) {
      const candidate = join(dir, "deepseek-harness");
      if (existsSync(candidate)) {
        push(candidate);
        break;
      }
      const up = resolve(dir, "..");
      if (up === dir) break;
      dir = up;
    }
    if (process.env.DSH_HARNESS_DIR) push(process.env.DSH_HARNESS_DIR);
  }

  const homes = [];
  if (process.env.DSH_HOME) {
    const h = process.env.DSH_HOME.replace(/^~(?=[\\/]|$)/, homedir());
    homes.push(h);
  }
  for (const name of DSH_HOME_DIRS) homes.push(join(homedir(), name));
  for (const home of homes) {
    try {
      const profiles = join(home, "profiles");
      if (!existsSync(profiles)) continue;
      const hoisted = join(profiles, "node_modules");
      if (existsSync(hoisted) && !out.includes(hoisted)) out.push(hoisted);
      for (const name of readdirSync(profiles)) {
        const nm = join(profiles, name, "node_modules");
        if (existsSync(nm) && !out.includes(nm)) out.push(nm);
      }
    } catch {
    }
  }

  return out;
}

export function findTool(name, dirs) {
  for (const d of dirs) {
    try {
      return createRequire(join(d, "x.js"))(name);
    } catch {
    }
  }
  return undefined;
}

export function findEsbuild(dirs) {
  const direct = findTool("esbuild", dirs);
  if (direct) return direct;
  for (const d of dirs) {
    const pnpm = d.replace(/node_modules[\\/]?$/, "").replace(/[\\/]+$/, "") + "/node_modules/.pnpm";
    if (!existsSync(pnpm)) continue;
    const cands = readdirSync(pnpm)
      .filter((x) => x.startsWith("esbuild@"))
      .sort()
      .reverse();
    for (const dir of cands) {
      const p = `${pnpm}/${dir}/node_modules/esbuild`;
      try {
        return createRequire(p + "/x.js")(p);
      } catch {
      }
    }
  }
  return undefined;
}

export function findPnpmPackage(name, dirs) {
  const escaped = name.replace(/[/]/g, "+");
  for (const d of dirs) {
    const store = d.replace(/node_modules[\\/]?$/, "").replace(/[\\/]+$/, "") + "/node_modules/.pnpm";
    if (!existsSync(store)) continue;
    const hit = readdirSync(store)
      .filter((x) => x === escaped || x.startsWith(escaped + "@"))
      .sort()
      .reverse()[0];
    if (!hit) continue;
    const p = `${store}/${hit}/node_modules/${name}`;
    if (existsSync(p)) return p;
  }
  return undefined;
}

export function findTsc(root, dirs) {
  const local = join(root, "node_modules", "typescript", "bin", "tsc");
  if (existsSync(local)) return local;
  for (const d of dirs) {
    const p = join(d, "typescript", "bin", "tsc");
    if (existsSync(p)) return p;
    const pnpm = d.replace(/node_modules[\\/]?$/, "").replace(/[\\/]+$/, "") + "/node_modules/.pnpm";
    if (!existsSync(pnpm)) continue;
    for (const dir of readdirSync(pnpm).filter((x) => x.startsWith("typescript@")).sort().reverse()) {
      const t = `${pnpm}/${dir}/node_modules/typescript/bin/tsc`;
      if (existsSync(t)) return t;
    }
  }
  return "";
}

export function findTypeRoots(root, dirs) {
  const out = [];
  const seen = new Set();
  const add = (p) => {
    if (!existsSync(p) || out.includes(p)) return;
    out.push(p);
    try {
      for (const n of readdirSync(p)) seen.add(n);
    } catch {
    }
  };

  add(join(root, "node_modules", "@types"));

  for (const d of dirs) {
    add(join(d, "@types"));

    const pnpm = d.replace(/node_modules[\\/]?$/, "").replace(/[\\/]+$/, "") + "/node_modules/.pnpm";
    if (!existsSync(pnpm)) continue;
    let entries = [];
    try {
      entries = readdirSync(pnpm);
    } catch {
      continue;
    }
    for (const name of entries.slice().sort()) {
      if (!name.startsWith("@types+")) continue;
      const t = join(pnpm, name, "node_modules", "@types");
      if (!existsSync(t)) continue;
      let names = [];
      try {
        names = readdirSync(t);
      } catch {
        continue;
      }
      if (names.some((n) => seen.has(n))) continue;
      add(t);
    }
  }
  return out;
}
