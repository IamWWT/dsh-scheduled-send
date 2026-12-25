import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync, readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { buildFallbackDirs, findTsc, findTypeRoots } from "./paths.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const FALLBACK_DIRS = buildFallbackDirs({
  importMetaUrl: import.meta.url,
  envKeys: ["PWB_TOOLS_DIR"],
});

function loadTool(name) {
  const anchors = [
    here + "/x.js",
    root + "/x.js",
    ...FALLBACK_DIRS.map((d) => (d.endsWith("node_modules") ? d + "/x.js" : d + "/node_modules/x.js")),
  ];
  for (const a of anchors) {
    try { return createRequire(a)(name); } catch {}
  }
  if (name === "esbuild") {
    for (const d of FALLBACK_DIRS) {
      const pnpm = d.replace(/node_modules$/, "") + "node_modules/.pnpm";
      if (!existsSync(pnpm)) continue;
      for (const dir of readdirSync(pnpm).filter((x) => x.startsWith("esbuild@")).sort().reverse()) {
        const p = `${pnpm}/${dir}/node_modules/esbuild`;
        try { return createRequire(p + "/x.js")(p); } catch {}
      }
    }
  }
  throw new Error(`找不到 ${name}（可设 PWB_TOOLS_DIR 指向含 esbuild/typescript 的 node_modules）`);
}

const fail = (msg) => {
  console.error(`[gate] ✗ ${msg}`);
  process.exit(1);
};

function checkLayoutHygiene() {
  const forbidden = [
    { path: root + "/index.ts", why: "顶层 index.ts（旧扁平布局残留；正确位置是 src/index.ts）" },
    { path: root + "/client.js", why: "顶层 client.js（旧扁平布局残留；正确位置是 lib/）" },
    { path: root + "/build.mjs", why: "顶层 build.mjs（旧扁平布局残留；正确位置是 scripts/）" },
    { path: root + "/client", why: "顶层 client/ 目录残留（旧扁平布局）" },
    { path: root + "/host", why: "顶层 host/ 目录残留（旧扁平布局）" },
    { path: root + "/node_modules_types", why: "旧做法：借外部 @types 目录（本插件依赖已自持，禁止再指向别的插件/profile）" },
  ];
  const bad = forbidden.filter((f) => existsSync(f.path));
  for (const f of bad) {
    let kind = "文件/目录";
    try { if (statSync(f.path).isSymbolicLink()) kind = "软链"; } catch {}
    console.error(`[gate] ✗ 顶层布局卫生：发现${kind} ${f.path}`);
    console.error(`      ${f.why}`);
  }
  const nm = root + "/node_modules";
  if (existsSync(nm)) {
    let isLink = false;
    try { isLink = statSync(nm).isSymbolicLink(); } catch {}
    if (isLink) {
      bad.push({ path: nm, why: "node_modules 是软链（插件之间不得相互依赖，也不要 link 到别的插件目录）" });
      console.error(`[gate] ✗ node_modules 是软链 → ${readlinkSync(nm)}`);
      console.error("      插件之间必须独立：不要指向其他插件目录；平台侧依赖（@deepseek-ai/*、react 类型）走 profile/harness 即可。");
    }
  }
  if (bad.length > 0) {
    console.error("[gate] 请先清理后再构建。");
    process.exit(1);
  }
  console.log("[gate] 顶层布局卫生 ✔（无旧扁平布局；依赖自持、无外部软链）");
}

async function verifyArtifacts() {
  const hostFile = root + "/lib/index.js";
  const clientFile = root + "/lib/client.js";
  for (const f of [hostFile, clientFile]) {
    if (!existsSync(f)) fail(`缺少构建产物 ${f}（旧布局？请完整重建）`);
    if (statSync(f).size <= 0) fail(`构建产物为空 ${f}`);
  }

  try {
    const m = await import(pathToFileURL(hostFile).href + "?gate=" + Date.now());
    const need = ["Scheduler", "VERSION", "apply", "inject", "name"];
    for (const k of need) {
      if (!(k in m)) fail(`lib/index.js 缺少导出 ${k}`);
    }
    const pkgVersion = JSON.parse(readFileSync(root + "/package.json", "utf-8")).version;
    if (m.VERSION !== pkgVersion) {
      fail(`入口 VERSION=${JSON.stringify(m.VERSION)} 与 package.json version=${JSON.stringify(pkgVersion)} 不一致`);
    }
    if (!Array.isArray(m.inject) || !m.inject.includes("webServer")) {
      fail(`lib/index.js 的 inject 应为 ["webServer"]（cordis 依赖声明），实际 ${JSON.stringify(m.inject)}`);
    }
  } catch (e) {
    fail(`lib/index.js 无法加载：${String(e)}`);
  }

  const clientSrc = readFileSync(clientFile, "utf-8");
  if (!clientSrc.includes("__ModuleLoader__")) fail("lib/client.js 未注册 window.__ModuleLoader__");
  if (!clientSrc.includes("dsh-scheduled-send")) fail("lib/client.js 未包含插件 id dsh-scheduled-send");
  if (!clientSrc.includes("conversation.input.right")) fail("lib/client.js 未注册 conversation.input.right 插槽");
  if (!clientSrc.includes("conversation.input.dock")) fail("lib/client.js 未注册 conversation.input.dock 插槽（定时排队）");
  if (!clientSrc.includes("settings.section")) fail("lib/client.js 未注册 settings.section 插槽");
  if (!clientSrc.includes("sidebar.panellist")) fail("lib/client.js 未注册 sidebar.panellist 插槽（左侧定时任务入口）");
  if (clientSrc.includes("sidebar.brand.")) fail("lib/client.js 仍在注册 sidebar.brand.*（壳层 UI 应归 dsh-ui-shell）");
  const clientText = clientSrc.replace(/\\u([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  if (!clientText.includes("dss-select-workspace")) fail("lib/client.js 缺任务工作区选择控件（编辑弹窗）");
  if (!clientText.includes("任务工作区")) fail("lib/client.js 缺「任务工作区」字段标签");
  if (!clientSrc.includes('key: "scheduled-send"') && !clientSrc.includes("key:\"scheduled-send\"")) {
    fail("lib/client.js 未注册 main 页面 key=scheduled-send");
  }
  if (!clientSrc.includes("createElement(ui.SettingsSection") || clientSrc.includes("SettingsSection)(")) {
    fail("lib/client.js 的 settings.section 注册形态非法：必须 createElement(ui.SettingsSection, ...)，禁止直接函数调用");
  }
  console.log("[gate] 产物可加载 ✔（host 导出齐全 + client 注册齐全）");
}

const noTypecheck = process.argv.includes("--no-typecheck");
checkLayoutHygiene();

const esbuild = loadTool("esbuild");

await Promise.all([
  esbuild.build({
    entryPoints: [root + "/src/index.ts"],
    outfile: root + "/lib/index.js",
    bundle: true,
    format: "esm",
    platform: "node",
    target: "es2022",
    external: ["node:*", "@deepseek-ai/*"],
    logLevel: "warning",
  }),
  esbuild.build({
    entryPoints: [root + "/src/client/entry.ts"],
    outfile: root + "/lib/client.js",
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    logLevel: "warning",
  }),
]);
console.log("[build] lib/index.js + lib/client.js 已生成");

await verifyArtifacts();

if (!noTypecheck) {
  const tsPath = (() => {
    try {
      const pkg = require.resolve("typescript/package.json", { paths: [root] });
      return pkg.replace(/(^|\/)package\.json$/, "/bin/tsc");
    } catch {
      return findTsc(root, FALLBACK_DIRS);
    }
  })();
  if (!tsPath) {
    console.error("[typecheck] 找不到 tsc；请设置 PWB_TOOLS_DIR 或 DSH_HARNESS_ROOT");
    process.exit(1);
  }
  const typeRoots = findTypeRoots(root, FALLBACK_DIRS);
  for (const cfg of ["tsconfig.json", "tsconfig.client.json"]) {
    const args = ["-p", root + "/" + cfg, "--noEmit"];
    if (typeRoots.length > 0) args.push("--typeRoots", typeRoots.join(","));
    const r = spawnSync(process.execPath, [tsPath, ...args], { encoding: "utf-8" });
    if (r.status !== 0) {
      console.error(`[typecheck] ${cfg} 失败（exit ${r.status}）`);
      if (r.error) console.error(`  spawn: ${r.error.code} ${r.error.message}`);
      if (r.stdout) console.error(r.stdout);
      if (r.stderr) console.error(r.stderr);
      process.exit(1);
    }
    console.log(`[typecheck] ${cfg} 通过（0 错误）`);
  }
}
console.log("[build] 完成（门禁全部通过）");