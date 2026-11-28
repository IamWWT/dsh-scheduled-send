/**
 * dsh-scheduled-send — 重启后契约/数据验收器（纯 Node，无第三方依赖）。
 *
 * 用法：node scripts/verify-v2-restart.mjs --token <启动 token> [--base http://127.0.0.1:3082] [--expect 0.10.11]
 *
 * 校验（对应 2026-11-06 事故 0805/重复基线）：
 *   1. /health 的 version 等于期望版本（证明重启已加载新包，而不是旧模块图）；
 *   2. scheduleService=true；
 *   3. /tasks 无重复标题（恢复默认重复建任务的回归）；
 *   4. /defaults 无重复标题（成对基线残留的回归）；
 *   5. 内置采集任务（日报/周报/月报/年报）存在且 active。
 */
const args = (() => {
  const out = {};
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--token") out.token = argv[++i];
    else if (a === "--base") out.base = argv[++i];
    else if (a === "--expect") out.expect = argv[++i];
  }
  return out;
})();

const base = (args.base ?? "http://127.0.0.1:3082").replace(/\/$/, "");
const token = args.token ?? process.env.DSH_E2E_TOKEN;
const expect = args.expect ?? undefined;
if (token === undefined || token === "") {
  console.error("[verify-v2] 需要 --token（服务启动日志里的 token）");
  process.exit(2);
}

const failures = [];
const fail = (msg) => failures.push(msg);

let cookie = "";
async function login() {
  const res = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: "manual" });
  const lines = res.headers.getSetCookie?.() ?? [];
  for (const line of lines) {
    const pair = line.split(";")[0];
    if (pair.includes("=")) cookie = cookie === "" ? pair : `${cookie}; ${pair}`;
  }
}
async function api(path) {
  const res = await fetch(`${base}/api/scheduled-send${path}`, { headers: { Cookie: cookie } });
  return res.json();
}

function duplicateTitles(items) {
  const seen = new Set();
  const dup = new Set();
  for (const item of items) {
    const title = item.title;
    if (seen.has(title)) dup.add(title);
    seen.add(title);
  }
  return [...dup];
}

await login();
const health = await api("/health");
console.log(`[verify-v2] version=${health.version} scheduleService=${health.scheduleService}`);
if (health.ok !== true) fail(`health.ok=${health.ok}`);
if (health.scheduleService !== true) fail("scheduleService 非 true（宿主 schedule 服务不可用）");
if (expect !== undefined && health.version !== expect) fail(`version=${health.version}，期望 ${expect}（重启未加载新包）`);

const tasks = await api("/tasks");
const list = Array.isArray(tasks.tasks) ? tasks.tasks : [];
console.log(`[verify-v2] tasks=${list.length}: ${list.map(t => `${t.title}(${t.status})`).join(", ") || "(空)"}`);
const dupTasks = duplicateTitles(list);
if (dupTasks.length > 0) fail(`任务标题重复：${dupTasks.join(", ")}`);
if (list.length === 0) fail("任务列表为空");

const defaults = await api("/defaults");
const defs = Array.isArray(defaults.defaults) ? defaults.defaults : [];
console.log(`[verify-v2] defaults=${defs.length}: ${defs.map(d => d.title).join(", ") || "(空)"}`);
const dupDefs = duplicateTitles(defs);
if (dupDefs.length > 0) fail(`预置基线标题重复：${dupDefs.join(", ")}`);
if (defs.length === 0) fail("预置基线为空（恢复默认会失败）");

const collection = list.filter(t => /(日报|周报|月报|年报)/u.test(t.title));
if (collection.length === 0) fail("内置采集任务（日报/周报/月报/年报）一个都不在");
const inactive = collection.filter(t => t.status !== "active");
if (inactive.length > 0) fail(`采集任务未生效：${inactive.map(t => t.title).join(", ")}`);

if (failures.length > 0) {
  console.error("[verify-v2] ✗ 失败项：");
  for (const item of failures) console.error(`  - ${item}`);
  process.exit(1);
}
console.log("[verify-v2] ✔ 重启验收通过（版本、服务、任务唯一性、基线唯一性、采集任务齐全）");
