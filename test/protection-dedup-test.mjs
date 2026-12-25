import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert";

const LIB = new URL("../lib/index.js", import.meta.url);
const mod = await import(LIB.href);
const Bridge = mod.ScheduleBridge ?? mod.Scheduler ?? mod.default?.ScheduleBridge;
assert.equal(typeof Bridge, "function", "lib/index.js 应导出 ScheduleBridge");

const stateDir = mkdtempSync(join(tmpdir(), "dss-prot-"));

const iso = (offset) => new Date(Date.now() + offset).toISOString();

function freqDay() { return { kind: "daily", time: "18:00:00", timeZone: "Asia/Shanghai" }; }
function task(id, title, prompt) {
  return {
    id, title, prompt,
    frequency: freqDay(), sessionId: `session-${id}`, status: "active",
    notify: true, builtin: true, createdAt: 1, sessionMode: "per-run", taskKey: `tk-${id}`,
  };
}

const live = [
  task("schedule-d1", "日报-每日日记收集", "prompt-日报（新）"),
  task("schedule-w1", "周报-周复盘", "prompt-周报（新）"),
  task("schedule-m1", "月报-月度总结", "prompt-月报（用户手改版）"),
  task("schedule-y1", "年报-年度总结", "prompt-年报（新）"),
];
const rows = live.map(t => ({ ...t, target: { kind: "session", sessionId: t.sessionId }, status: "active" }));
let seq = 100;
const schedule = {
  async catalog() { return structuredClone(rows); },
  async create(request) {
    const record = {
      id: `schedule-${++seq}`, title: request.title, prompt: request.prompt,
      kind: request.timing.kind, scheduledAt: iso(3600_000), ...(request.timing.every_seconds === undefined ? {} : { everySeconds: request.timing.every_seconds }),
    };
    rows.push({ ...record, target: request.target, status: "active" });
    return { ...record, target: request.target, status: "active" };
  },
  async edit(request) { return { id: request.id, deleted: false, code: "noop" }; },
  async deleteInactive() { return { deleted: 0 }; },
  async history() { return { records: [], earlierRecordsUnavailable: false }; },
};
const ctx = {
  schedule,
  sessionController: { create: async () => ({ sessionId: `sess-new-${++seq}` }), rename: async () => {}, prompt: async () => {} },
  sessions: { get: () => undefined },
  on: () => () => {},
  workspaceRegistry: { archivedSessionIds: [], environments: { mainDirectory: () => "/tmp" }, list: () => [{ id: "ws", defaultEnvironmentId: "env-1", sessionIds: [] }] },
};

const dead = [
  task("schedule-d0", "日报-每日日记收集", "prompt-日报（旧）"),
  task("schedule-w0", "周报-周复盘", "prompt-周报（旧）"),
  task("schedule-m0", "月报-月度总结", "prompt-月报（旧）"),
  task("schedule-y0", "年报-年度总结", "prompt-年报（旧）"),
  task("schedule-m0b", "月报-月度总结", "prompt-月报（旧二）"),
];
const defaults = [
  ...dead.map(t => ({ key: t.id, taskId: t.id, task: t })),
  ...live.map(t => ({ key: t.id, taskId: t.id, task: t })),
  { key: "schedule-w1x", taskId: "schedule-w1", task: live[1] },
];
writeFileSync(join(stateDir, "task-protection.json"), JSON.stringify({ version: 1, recurring: {}, defaults, moves: {} }, null, 2));
assert.equal(defaults.length, 10, "测试前置：10 条基线");

const bridge = new Bridge(ctx, stateDir, "test");
bridge.start();
await bridge.list();

const prot = bridge.protection;
assert.ok(prot !== undefined, "bridge 暴露 protection 存储");
assert.equal(prot.data.defaults.length, 4, "同标题合并后应剩 4 条（每标题一条）");
for (const item of prot.data.defaults) {
  assert.ok(live.some(t => t.id === item.taskId), `基线 taskId ${item.taskId} 应指向存活任务`);
}
const monthly = prot.data.defaults.find(item => item.task.title === "月报-月度总结");
assert.ok(monthly !== undefined);
assert.equal(monthly.task.prompt, "prompt-月报（用户手改版）", "合并保留存活条目的 prompt，不覆盖");
assert.equal(monthly.taskId, "schedule-m1", "月报基线 taskId 指向存活任务");
bridge.stop();
console.log("✔ protection capture 同标题去重全部通过（10 条 → 4 条，保留存活条目与 prompt）");