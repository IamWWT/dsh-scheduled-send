/**
 * dsh-scheduled-send — Client UI（h 函数式，不依赖 JSX runtime）。
 *
 * 0.8.0：调度引擎改用宿主官方 `ctx.schedule`；本文件只负责 WorkBuddy 式表单、
 * 任务列表与输入区快捷入口。页面/表单/列表全部使用 DSH 主题 token。
 */
import type { Frequency, RunHistoryEntry, SessionMode, TaskView } from "../shared/types.ts";
import { isOneShotFrequency } from "../shared/types.ts";
import { API_TIMEOUT_MS, REFRESH_MS, RUN_HISTORY_LIMIT } from "../shared/constants.ts";
import { sessionMetaOf, type SessionMetaRow } from "../shared/session-meta.ts";

interface Ctx {
  createPortal: ((n: unknown, c: Element) => unknown) | null;
  portalHost: () => Element | null;
}

type H = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => unknown;

export interface WorkspaceRow {
  workspaceId: string;
  title: string;
  path: string;
}

/** 「选择现有会话」下拉行；agentPreset 来自会话投影，仅展示（首轮后锁定）。 */
export interface SessionRow {
  sessionId: string;
  title: string;
  workspaceId?: string;
  agentPreset?: string;
}

export interface PresetRow {
  id: string;
  name: string;
}

export interface ModelOption {
  provider: string;
  model: string;
  providerName: string;
  modelName: string;
}

export interface PageInjected {
  openSession?: (id: string) => void;
  sessionMeta?: Record<string, SessionMetaRow>;
  /** 注册时快照（兜底）；优先用 getWorkspaces 实时读取。 */
  workspaces?: WorkspaceRow[];
  /** 每次渲染读取工作区服务快照（服务可能晚于插件注册才就绪）。 */
  getWorkspaces?: () => WorkspaceRow[];
  /** 每次渲染读取会话快照（「发送到现有会话」选择器）。 */
  getSessions?: () => SessionRow[];
  /** 拉取 agent preset 清单（remote.agentPresets.list；带超时）。 */
  fetchPresets?: () => Promise<PresetRow[]>;
  /** 拉取模型目录（remote.session.modelCatalog；带超时）。 */
  fetchModels?: () => Promise<ModelOption[]>;
}

interface ApiTaskResponse {
  ok: boolean;
  version?: string;
  task?: TaskView;
  error?: string;
}

interface ApiTasksResponse {
  warnings?: string[];
  ok: boolean;
  version?: string;
  tasks?: TaskView[];
  scheduleService?: boolean;
  error?: string;
}

interface ApiHealthResponse {
  ok: boolean;
  version?: string;
  scheduleService?: boolean;
  active?: number;
  total?: number;
  error?: string;
}

interface ApiRunHistoryResponse {
  ok: boolean;
  version?: string;
  entries?: RunHistoryEntry[];
  dropped?: number;
  limit?: number;
  total?: number;
  error?: string;
}

const TIME_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  } catch {
    return "Asia/Shanghai";
  }
})();

const WEEKDAYS: ReadonlyArray<readonly [number, string]> = [
  [1, "一"], [2, "二"], [3, "三"], [4, "四"], [5, "五"], [6, "六"], [7, "日"],
];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtDateTime(iso: string | number): string {
  const ms = typeof iso === "number" ? iso : Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtClock(ms: number): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function dateInput(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function timeInput(ms: number, withSeconds = false): string {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}${withSeconds ? `:${pad2(d.getSeconds())}` : ""}`;
}

function localEpoch(date: string, time: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm, ss = 0] = time.split(":").map(Number);
  if (![y, m, d, hh, mm, ss].every(Number.isFinite)) return NaN;
  return new Date(y, m - 1, d, hh, mm, ss, 0).getTime();
}

function countdown(iso: string): string {
  const diff = Date.parse(iso) - Date.now();
  if (!Number.isFinite(diff)) return "—";
  if (diff <= 0) return "即将执行";
  const s = Math.floor(diff / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}天${h}小时`;
  if (h > 0) return `${h}小时${m}分`;
  if (m > 0) return `${m}分`;
  return `${s}秒`;
}

function frequencyLabel(f: Frequency): string {
  switch (f.kind) {
    case "once": return `单次 · ${fmtDateTime(f.at)}`;
    case "after": return `${f.afterSeconds} 秒后（一次性）`;
    case "every": {
      const s = f.seconds;
      if (s % 86400 === 0) return `每 ${s / 86400} 天`;
      if (s % 3600 === 0) return `每 ${s / 3600} 小时`;
      if (s % 60 === 0) return `每 ${s / 60} 分钟`;
      return `每 ${s} 秒`;
    }
    case "daily": return `每天 ${f.time.slice(0, 5)}（${f.timeZone}）`;
    case "weekly": {
      const names = f.weekdays.map(d => WEEKDAYS.find(([n]) => n === d)?.[1] ?? String(d)).join("、");
      return `每周 ${names} ${f.time.slice(0, 5)}（${f.timeZone}）`;
    }
    case "cron": return `Cron · ${f.expression}（${f.timeZone}）`;
  }
}

function statusLabel(status: string | undefined): string {
  switch (status) {
    case "success": return "成功";
    case "failed": return "失败";
    case "aborted": return "中断";
    case "blocked": return "阻塞";
    case "max-tokens": return "输出上限";
    case "interrupted": return "异常收尾";
    default: return "未执行";
  }
}

function executionTone(status: string | undefined): string {
  if (status === "success") return "dss-ok";
  if (status === "failed" || status === "interrupted") return "dss-err";
  if (status === undefined) return "dss-muted";
  return "dss-warn";
}

/**
 * 运行历史一行的状态（0.10.9）。
 *
 * 区分用户的四个关心点：投递成功（还没跑完）/ 执行成功 / 执行失败 / 中断。
 * `blocked`、`max-tokens` 这类归到「未正常完成」，仍标黄而不是静默成成功。
 */
function runStateOf(e: RunHistoryEntry): { label: string; tone: string } {
  const status = e.execution?.status;
  if (status === undefined) return { label: "投递成功", tone: "dss-muted" };
  if (status === "success") return { label: "执行成功", tone: "dss-ok" };
  if (status === "failed") return { label: "执行失败", tone: "dss-err" };
  if (status === "aborted" || status === "interrupted") return { label: "中断", tone: "dss-warn" };
  return { label: statusLabel(status), tone: "dss-warn" };
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  try {
    const r = await fetch(`/api/scheduled-send${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    if (r.status === 401 || r.status === 403) {
      throw new Error("页面登录已过期：请刷新页面或重新用带 token 的链接打开");
    }
    const json = await r.json() as T;
    const result=json as {ok?:boolean;error?:string};
    if(r.status>=400 || result.ok===false)throw new Error(result.error??'请求未成功');
    return json;
  } finally {
    window.clearTimeout(timer);
  }
}

async function fetchTasks(): Promise<{ tasks: TaskView[]; scheduleService: boolean; version?: string; warnings: string[] }> {
  const r = await api<ApiTasksResponse>("/tasks");
  if (!r.ok || !Array.isArray(r.tasks)) throw new Error(r.error ?? "读取任务失败（host 未安装或版本不匹配）");
  return { tasks: r.tasks, scheduleService: r.scheduleService !== false, version: r.version, warnings:r.warnings??[] };
}

async function fetchHealth(): Promise<ApiHealthResponse> {
  try {
    return await api<ApiHealthResponse>("/health");
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

const CSS = `
.dss-main-scroll{height:100%;min-height:0;min-width:0;overflow-y:auto;overscroll-behavior-y:contain}
.dss-page{display:flex;flex-direction:column;gap:16px;color:var(--dsw-alias-label-primary);font-size:13px;padding:24px;max-width:1120px;margin:0 auto;width:100%;box-sizing:border-box;line-height:1.6}
.dss-page.dss-embedded{padding:4px 2px}
.dss-top{display:flex;align-items:flex-start;gap:12px;flex-wrap:wrap}
.dss-title{font-size:20px;font-weight:650;letter-spacing:.01em}
.dss-sub{font-size:12px;color:var(--dsw-alias-label-secondary);max-width:720px}
.dss-top-actions{margin-left:auto;display:flex;gap:8px;flex-wrap:wrap}
.dss-btn{padding:7px 14px;border-radius:8px;border:0.5px solid transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-size:13px;cursor:pointer;font-family:inherit;min-height:34px}
.dss-btn:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.dss-btn:disabled{opacity:.5;cursor:not-allowed}
.dss-btn-ghost{padding:5px 10px;border-radius:8px;border:0.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;cursor:pointer;font-family:inherit;min-height:30px}
.dss-btn-ghost:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dss-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dss-note{font-size:12px;color:var(--dsw-alias-label-secondary);line-height:1.6}
.dss-err{font-size:12px;color:var(--dsw-alias-state-error-primary);white-space:pre-wrap}
.dss-warn{font-size:12px;color:var(--dsw-alias-state-warn-primary);white-space:pre-wrap}
.dss-ok{font-size:12px;color:var(--dsw-alias-state-success-primary)}
.dss-muted{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dss-summary{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.dss-stat{border:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);border-radius:999px;padding:3px 10px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.dss-stat b{color:var(--dsw-alias-label-primary);font-weight:600}
.dss-list{display:flex;flex-direction:column;gap:8px}
.dss-card{display:flex;gap:12px;padding:14px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);align-items:flex-start}
.dss-card-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:5px}
.dss-card-title{font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dss-card-prompt{font-size:12px;color:var(--dsw-alias-label-secondary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap}
.dss-card-meta{font-size:11px;color:var(--dsw-alias-label-secondary);display:flex;gap:10px;flex-wrap:wrap}
.dss-card-actions{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:300px}
.dss-badge{display:inline-flex;align-items:center;gap:4px;font-size:11px;padding:1px 8px;border-radius:999px;border:0.5px solid;white-space:nowrap}
.dss-badge-active{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.dss-badge-ended{color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l2)}
.dss-badge-schedule{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.dss-badge-fail{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.dss-badge-warn{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.dss-empty{border:0.5px dashed var(--dsw-alias-border-l2);border-radius:12px;padding:28px 16px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px}
.dss-runs{display:flex;flex-direction:column;gap:4px;margin-top:2px}
.dss-runs-body{display:flex;flex-direction:column;gap:6px;border-left:2px solid var(--dsw-alias-border-l2);padding:6px 0 2px 10px;margin-top:2px}
.dss-runs-list{display:flex;flex-direction:column;gap:6px}
.dss-run{display:flex;flex-direction:column;gap:2px;padding:5px 8px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}
.dss-run-line{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px}
.dss-run-time{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.dss-run-session{color:var(--dsw-alias-label-secondary);max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dss-run-summary{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.dss-runs-open{padding:1px 8px;min-height:22px;font-size:11px}
.dss-runs-official{display:flex;flex-direction:column;gap:4px;border-top:0.5px solid var(--dsw-alias-border-l2);padding-top:6px;margin-top:2px}
.dss-group-head{display:flex;align-items:center;gap:8px;padding:8px 2px;border:0;border-bottom:0.5px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;cursor:pointer;width:100%;text-align:left}
.dss-group-head:hover{color:var(--dsw-alias-brand-primary)}
.dss-input,.dss-sel,.dss-textarea{box-sizing:border-box;width:100%;background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 10px;font-size:13px;color:var(--dsw-alias-label-primary);font-family:inherit;min-height:36px}
.dss-textarea{min-height:88px;resize:vertical;line-height:1.6}
.dss-field-label-row{display:flex;align-items:center;justify-content:space-between;gap:8px}.dss-field-label-row label{font-size:12px;color:var(--dsw-alias-label-secondary)}.dss-prompt-expand{min-height:24px;padding:2px 8px;font-size:11px}
.dss-prompt-editor{width:min(1100px,100%);height:min(82vh,900px);display:flex;flex-direction:column}
.dss-prompt-editor textarea{flex:1;min-height:0;resize:none}
.dss-chip-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.dss-chip{display:inline-flex;align-items:center;min-height:24px;padding:2px 8px;border-radius:999px;border:0.5px solid var(--dsw-alias-border-l2);font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2)}
.dss-chip-accent{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
 .dss-chip-frequency{color:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
 .dss-chip-next{color:var(--dsw-alias-state-info-primary);border-color:var(--dsw-alias-state-info-primary)}
 .dss-chip-mode{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
 .dss-chip-model{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
 .dss-chip-preset{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
 .dss-chip-end{color:var(--dsw-alias-label-secondary);border-color:var(--dsw-alias-border-l2)}
 .dss-select-model{border-color:var(--dsw-alias-state-warn-primary);box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-warn-primary) 18%,transparent)}
 .dss-select-preset{border-color:var(--dsw-alias-state-error-primary);box-shadow:0 0 0 1px color-mix(in srgb,var(--dsw-alias-state-error-primary) 18%,transparent)}
.dss-card-compact{padding:10px 12px;align-items:center}
.dss-card-compact .dss-card-main{gap:7px}
.dss-card-compact .dss-card-actions{max-width:220px}
.dss-card-detail{margin-top:4px}
.dss-form{display:flex;flex-direction:column;gap:14px}
.dss-modal-form{flex:1;min-height:0;overflow:auto;padding-right:2px}
.dss-modal .dss-actions{position:sticky;bottom:0;background:var(--dsw-alias-bg-overlay);padding:10px 0 2px}
.dss-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.dss-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.dss-field>label{font-size:12px;color:var(--dsw-alias-label-secondary)}
.dss-inline{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dss-inline>.dss-input,.dss-inline>.dss-sel{width:auto;flex:1;min-width:110px}
.dss-check{display:flex;gap:8px;align-items:flex-start;font-size:12px;color:var(--dsw-alias-label-secondary);cursor:pointer;line-height:1.5}
.dss-check input{margin-top:2px}
.dss-actions{display:flex;gap:8px;justify-content:flex-end;align-items:center;flex-wrap:wrap}
.dss-scrim{position:fixed;inset:0;z-index:100002;background:var(--dsw-alias-bg-mask-2);display:flex;align-items:center;justify-content:center;padding:24px}
.dss-modal{width:min(760px,100%);max-height:calc(100vh - 48px);overflow:hidden;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border-radius:14px;box-shadow:var(--dsw-elevation-prominent);padding:20px;display:flex;flex-direction:column;gap:14px;box-sizing:border-box}
.dss-modal-head{display:flex;align-items:flex-start;gap:10px}
.dss-modal-title{font-size:16px;font-weight:650}
.dss-x{margin-left:auto;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font-size:18px;line-height:1;cursor:pointer;padding:2px 6px;border-radius:6px}
.dss-x:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}

.dss-bchip{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 9px;border-radius:8px;border:0.5px solid transparent;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1;cursor:pointer;user-select:none;white-space:nowrap;font-family:inherit}
.dss-bchip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dss-bchip.on{color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-interactive-bg-hover-accent)}
.dss-bchip:disabled{opacity:.45;cursor:not-allowed}
.dss-pop{position:fixed;z-index:1000;width:320px;box-sizing:border-box;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);border-radius:12px;box-shadow:var(--dsw-elevation-panel);padding:14px;display:flex;flex-direction:column;gap:10px;font-size:13px}
.dss-pop-title{font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px}
.dss-pop-title .sub{font-size:11px;font-weight:400;color:var(--dsw-alias-label-secondary);margin-left:auto}
.dss-preview{border:0.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:8px 10px;font-size:12px;color:var(--dsw-alias-label-secondary);max-height:100px;overflow:auto;white-space:pre-wrap}
.dss-dock{width:100%;box-sizing:border-box;border:0.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:6px 10px;display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--dsw-alias-label-primary)}
.dss-dock-head{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600}
.dss-dock-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
.dss-dock-row{display:flex;align-items:center;gap:8px;padding:4px 6px;border-radius:6px;background:var(--dsw-alias-bg-layer-2)}
.dss-dock-time{flex:none;font-weight:600;color:var(--dsw-alias-brand-primary);font-size:12px;white-space:nowrap}
.dss-dock-preview{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dss-dock-eta{flex:none;color:var(--dsw-alias-label-secondary);font-size:11px;white-space:nowrap}
.dss-panel-icon{display:block;color:currentColor}
@media (max-width:720px){.dss-page{padding:14px}.dss-grid{grid-template-columns:1fr}.dss-card{flex-direction:column}.dss-card-actions{justify-content:flex-start;max-width:none}.dss-modal{padding:16px}}
`;

const styleOnce = (): void => {
  if (typeof document === "undefined" || document.getElementById("dss-style")) return;
  const el = document.createElement("style");
  el.id = "dss-style";
  el.textContent = CSS;
  document.head.appendChild(el);
};

export function makeUI(React: unknown, _ctx: Ctx) {
  const R = React as {
    useState: <T>(v: T | (() => T)) => [T, (v: T | ((prev: T) => T)) => void];
    useEffect: (fn: () => void | (() => void), deps?: unknown[]) => void;
    useRef: <T>(v: T) => { current: T };
    createElement: H;
  };
  const { useState, useEffect, useRef } = R;
  const h = R.createElement;
  styleOnce();

  const PanelIcon: (p: { size?: number; active?: boolean }) => unknown = (p) => {
    const size = p.size ?? 16;
    return h("svg", {
      className: "dss-panel-icon",
      width: size,
      height: size,
      viewBox: "0 0 24 24",
      fill: "none",
      "aria-hidden": "true",
    },
      h("circle", { cx: 12, cy: 12, r: 9, stroke: "currentColor", strokeWidth: 1.6 }),
      h("path", { d: "M12 7v5l3 2", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round" }),
    );
  };

  const Badge: (p: { tone: string; children: unknown }) => unknown = (p) =>
    h("span", { className: `dss-badge ${p.tone}` }, p.children);

  const TaskModal: (p: {
    task: TaskView | null;
    workspaces: WorkspaceRow[];
    getSessions?: () => SessionRow[];
    fetchPresets?: () => Promise<PresetRow[]>;
    fetchModels?: () => Promise<ModelOption[]>;
    onClose: () => void;
    onSaved: () => void;
  }) => unknown = (p) => {
    const editing = p.task !== null;
    const initialMs = p.task === null ? Date.now() + 30 * 60000 : Date.parse(p.task.scheduledAt);
    const baseMs = Number.isFinite(initialMs) ? initialMs : Date.now() + 30 * 60000;
    const initialFreq = p.task?.frequency;
    const initialKind = initialFreq === undefined || initialFreq.kind === "after" ? "once" : initialFreq.kind;
    const [title, setTitle] = useState(p.task?.title ?? "");
    const [prompt, setPrompt] = useState(p.task?.prompt ?? "");
    const [promptExpanded, setPromptExpanded] = useState(false);
    const [kind, setKind] = useState<string>(initialKind);
    const [onceDate, setOnceDate] = useState(dateInput(baseMs));
    const [onceTime, setOnceTime] = useState(timeInput(baseMs, true));
    const [dailyTime, setDailyTime] = useState(initialFreq?.kind === "daily" ? initialFreq.time.slice(0, 5) : timeInput(baseMs).slice(0, 5));
    const [weeklyTime, setWeeklyTime] = useState(initialFreq?.kind === "weekly" ? initialFreq.time.slice(0, 5) : timeInput(baseMs).slice(0, 5));
    const [weekdays, setWeekdays] = useState<number[]>(initialFreq?.kind === "weekly" ? initialFreq.weekdays : [new Date().getDay() === 0 ? 7 : new Date().getDay()]);
    const [everyValue, setEveryValue] = useState(initialFreq?.kind === "every" ? String(Math.max(1, Math.round(initialFreq.seconds / 60))) : "30");
    const [everyUnit, setEveryUnit] = useState("minute");
    const [cron, setCron] = useState(initialFreq?.kind === "cron" ? initialFreq.expression : "0 9 * * *");
    const [validity, setValidity] = useState(p.task?.endsAt === undefined ? "forever" : "until");
    const [endsDate, setEndsDate] = useState(p.task?.endsAt === undefined ? dateInput(Date.now() + 30 * 86400000) : dateInput(p.task.endsAt));
    const [endsTime, setEndsTime] = useState(p.task?.endsAt === undefined ? "23:59" : timeInput(p.task.endsAt));
    const initialWorkspace = p.task?.workspaceId ?? p.workspaces[0]?.workspaceId ?? "";
    const [workspaceId, setWorkspaceId] = useState<string>(initialWorkspace);
    const [notify, setNotify] = useState(p.task?.notify !== false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // 目标模式：新建专属任务会话 / 发送到现有会话；编辑时固定为现有绑定不可改。
    // 弹窗每次打开都重新挂载（TaskPage 条件渲染），初始态取自 p.task 即可。
    const [targetMode, setTargetMode] = useState<"new" | "existing">(p.task !== null ? "existing" : "new");
    const [sessionId, setSessionId] = useState<string>(p.task?.sessionId ?? "");
    const [presetId, setPresetId] = useState<string>(p.task?.agentPreset ?? "");
    // 会话模式：per-run = 每次执行新建会话（周期任务才可选；单次任务恒为固定）。
    const [sessionMode, setSessionMode] = useState<SessionMode | undefined>(p.task?.sessionMode);
    const [archiveNextDay, setArchiveNextDay] = useState(p.task?.archiveNextDay !== false);
    const [modelKey, setModelKey] = useState<string>(
      p.task?.model === undefined ? "" : `${p.task.model.provider}|${p.task.model.model}`,
    );
    const [presets, setPresets] = useState<{ loading: boolean; list: PresetRow[]; error: string | null }>({ loading: false, list: [], error: null });
    const [models, setModels] = useState<{ loading: boolean; list: ModelOption[]; error: string | null }>({ loading: false, list: [], error: null });

    useEffect(() => {
      let cancelled = false;
      if (p.fetchPresets !== undefined) {
        setPresets(s => ({ ...s, loading: true }));
        p.fetchPresets().then(
          list => { if (!cancelled) setPresets({ loading: false, list, error: null }); },
          (e: unknown) => { if (!cancelled) setPresets({ loading: false, list: [], error: String((e as Error)?.message ?? e) }); },
        );
      }
      if (p.fetchModels !== undefined) {
        setModels(s => ({ ...s, loading: true }));
        p.fetchModels().then(
          list => { if (!cancelled) setModels({ loading: false, list, error: null }); },
          (e: unknown) => { if (!cancelled) setModels({ loading: false, list: [], error: String((e as Error)?.message ?? e) }); },
        );
      }
      return () => { cancelled = true; };
    }, []);

    const toggleWeekday = (day: number): void => {
      setWeekdays(prev => prev.includes(day) ? prev.filter(x => x !== day) : [...prev, day].sort((a, b) => a - b));
    };

    const buildFrequency = (): Frequency => {
      if (kind === "once") {
        const at = localEpoch(onceDate, onceTime);
        if (!Number.isFinite(at) || at <= Date.now()) throw new Error("单次执行时间必须晚于当前时间");
        return { kind: "once", at: new Date(at).toISOString() };
      }
      if (kind === "daily") return { kind: "daily", time: `${dailyTime}:00`, timeZone: TIME_ZONE };
      if (kind === "weekly") {
        if (weekdays.length === 0) throw new Error("每周任务至少选择一天");
        return { kind: "weekly", time: `${weeklyTime}:00`, timeZone: TIME_ZONE, weekdays };
      }
      if (kind === "every") {
        const n = Number(everyValue);
        if (!Number.isFinite(n) || n <= 0) throw new Error("间隔必须是正数");
        const seconds = Math.max(60, Math.round(n * (everyUnit === "hour" ? 3600 : everyUnit === "day" ? 86400 : 60)));
        return { kind: "every", seconds };
      }
      if (kind === "cron") {
        const expression = cron.trim();
        if (expression === "") throw new Error("Cron 表达式不能为空");
        return { kind: "cron", expression, timeZone: TIME_ZONE };
      }
      throw new Error("未知的执行频率");
    };

    const submit = async (): Promise<void> => {
      setError(null);
      const cleanTitle = title.trim();
      const cleanPrompt = prompt.trim();
      if (cleanTitle === "") { setError("请填写任务名称"); return; }
      if (cleanPrompt === "") { setError("请填写提示词"); return; }
      if (!editing && targetMode === "new" && workspaceId === "") { setError("请选择工作区"); return; }
      if (!editing && targetMode === "existing" && sessionId === "") { setError("请选择现有会话"); return; }
      const modelOpt = modelKey === "" ? undefined : models.list.find(m => `${m.provider}|${m.model}` === modelKey);
      if (modelKey !== "" && modelOpt === undefined) { setError("模型清单未加载完成，请稍候或重新打开弹窗"); return; }
      let frequency: Frequency;
      try { frequency = buildFrequency(); } catch (e) { setError(String((e as Error).message)); return; }
      let endsAt: number | undefined;
      if (validity === "until" && (frequency.kind === "daily" || frequency.kind === "weekly" || frequency.kind === "every" || frequency.kind === "cron")) {
        const at = localEpoch(endsDate, endsTime);
        if (!Number.isFinite(at) || at <= Date.now()) { setError("截止时间必须晚于当前时间"); return; }
        endsAt = at;
      }
      const model = modelOpt === undefined ? undefined : {
        provider: modelOpt.provider,
        model: modelOpt.model,
        providerName: modelOpt.providerName,
        modelName: modelOpt.modelName,
      };
      // 单次任务只执行一次，轮转无意义：一律按固定会话提交（表单也已禁用开关并说明原因）。
      const mode: SessionMode = frequency.kind === "once" || frequency.kind === "after" ? "fixed" : sessionMode ?? (targetMode === "new" ? "per-run" : "fixed");
      setBusy(true);
      try {
        if (editing) {
          const r = await api<ApiTaskResponse>("/tasks/update", {
            method: "POST",
            body: JSON.stringify({
              id: p.task!.id,
              title: cleanTitle,
              prompt: cleanPrompt,
              frequency,
              ...(editing && workspaceId !== "" ? { workspacePath: p.workspaces.find(w => w.workspaceId === workspaceId)?.path } : {}),
              endsAt: endsAt ?? null,
              notify,
              sessionMode: mode,
              archiveNextDay,
              ...(nativeNextRun ? {} : model !== undefined || p.task?.model !== undefined ? { model: model ?? null } : {}),
              ...(presetId !== "" || p.task?.agentPreset !== undefined ? { agentPreset: presetId || null } : {}),
            }),
          });
          if (!r.ok) throw new Error(r.error ?? "保存失败");
        } else {
          const r = await api<ApiTaskResponse>("/tasks", {
            method: "POST",
            body: JSON.stringify({
              title: cleanTitle,
              prompt: cleanPrompt,
              frequency,
              ...(targetMode === "new"
                ? { workspaceId, ...(presetId === "" ? {} : { agentPreset: presetId }) }
                : { sessionId }),
              ...(endsAt === undefined ? {} : { endsAt }),
              ...(model === undefined ? {} : { model }),
              sessionMode: mode,
              archiveNextDay,
              notify,
            }),
          });
          if (!r.ok) throw new Error(r.error ?? "创建失败");
        }
        p.onSaved();
        p.onClose();
      } catch (e) {
        setError(String((e as Error)?.message ?? e));
      } finally {
        setBusy(false);
      }
    };

    const sessionRows = p.getSessions?.() ?? [];
    const recurringForm = kind !== "once";
    const modeChecked = recurringForm && (sessionMode ?? (targetMode === "new" ? "per-run" : "fixed")) === "per-run";
    const nativeNextRun = p.task?.nativeNewSession === true && modeChecked;
    const modelSelect = h("select", { className: "dss-sel dss-select-model", value: modelKey, onChange: (e: { target: { value: string } }) => setModelKey(e.target.value) },
      h("option", { value: "" }, "不指定（跟随会话现状 / 全局默认）"),
      models.list.map(m => h("option", { key: `${m.provider}|${m.model}`, value: `${m.provider}|${m.model}` }, `${m.providerName} · ${m.modelName}`)));

    return h("div", { className: "dss-scrim", onClick: (e: { target: unknown; currentTarget: unknown }) => { if (e.target === e.currentTarget) p.onClose(); } },
      h("div", { className: "dss-modal", role: "dialog", "aria-modal": "true" },
        h("div", { className: "dss-modal-head" },
          h("div", null,
            h("div", { className: "dss-modal-title" }, editing ? "编辑定时任务" : "添加定时任务"),
            h("div", { className: "dss-note" }, "到点由 DSH 官方 Schedule 把提示词投递到任务会话；页面关闭也会执行。")),
          h("button", { type: "button", className: "dss-x", "aria-label": "关闭", onClick: p.onClose }, "✕")),

        h("div", { className: "dss-form dss-modal-form" },
          h("div", { className: "dss-field" },
            h("label", null, "名称"),
            h("input", { className: "dss-input", value: title, maxLength: 120, placeholder: "例如：每日代码审查", onChange: (e: { target: { value: string } }) => setTitle(e.target.value) })),
          h("div", { className: "dss-field" },
            h("div", { className: "dss-field-label-row" },
              h("label", null, "提示词"),
              h("button", { type: "button", className: "dss-btn-ghost dss-prompt-expand", onClick: () => setPromptExpanded(true) }, "↗ 放大编辑")),
            h("textarea", { className: "dss-textarea", value: prompt, placeholder: "到点后发送给 agent 的完整提示词", onChange: (e: { target: { value: string } }) => setPrompt(e.target.value) })),
          h("div", { className: "dss-grid" },
            h("div", { className: "dss-field" },
              h("label", null, "执行频率"),
              h("select", { className: "dss-sel", value: kind, onChange: (e: { target: { value: string } }) => setKind(e.target.value) },
                h("option", { value: "once" }, "单次"),
                h("option", { value: "daily" }, "每天"),
                h("option", { value: "weekly" }, "每周"),
                h("option", { value: "every" }, "固定间隔"),
                h("option", { value: "cron" }, "Cron 表达式"))),
            h("div", { className: "dss-field" },
              h("label", null, "有效期"),
              h("select", { className: "dss-sel", value: validity, onChange: (e: { target: { value: string } }) => setValidity(e.target.value) },
                h("option", { value: "forever" }, "长期有效"),
                h("option", { value: "until" }, "截止到指定时间")))),
          kind === "once"
            ? h("div", { className: "dss-inline" },
                h("input", { type: "date", className: "dss-input", value: onceDate, onChange: (e: { target: { value: string } }) => setOnceDate(e.target.value) }),
                h("input", { type: "time", step: "1", className: "dss-input", value: onceTime, onChange: (e: { target: { value: string } }) => setOnceTime(e.target.value) }))
            : null,
          kind === "daily"
            ? h("div", { className: "dss-inline" },
                h("input", { type: "time", className: "dss-input", value: dailyTime, onChange: (e: { target: { value: string } }) => setDailyTime(e.target.value) }),
                h("span", { className: "dss-muted" }, `每天 · ${TIME_ZONE}`))
            : null,
          kind === "weekly"
            ? h("div", { className: "dss-form" },
                h("div", { className: "dss-inline" },
                  h("input", { type: "time", className: "dss-input", value: weeklyTime, onChange: (e: { target: { value: string } }) => setWeeklyTime(e.target.value) }),
                  h("span", { className: "dss-muted" }, `每周 · ${TIME_ZONE}`)),
                h("div", { className: "dss-inline" },
                  WEEKDAYS.map(([day, name]) => h("button", {
                    key: day,
                    type: "button",
                    className: "dss-btn-ghost" + (weekdays.includes(day) ? " dss-day-on" : ""),
                    style: weekdays.includes(day) ? { color: "var(--dsw-alias-brand-primary)", borderColor: "var(--dsw-alias-brand-primary)" } : undefined,
                    onClick: () => toggleWeekday(day),
                  }, name))))
            : null,
          kind === "every"
            ? h("div", { className: "dss-inline" },
                h("input", { type: "number", min: 1, className: "dss-input", value: everyValue, onChange: (e: { target: { value: string } }) => setEveryValue(e.target.value) }),
                h("select", { className: "dss-sel", value: everyUnit, onChange: (e: { target: { value: string } }) => setEveryUnit(e.target.value) },
                  h("option", { value: "minute" }, "分钟"),
                  h("option", { value: "hour" }, "小时"),
                  h("option", { value: "day" }, "天")),
                h("span", { className: "dss-muted" }, "最小间隔 1 分钟"))
            : null,
          kind === "cron"
            ? h("div", { className: "dss-field" },
                h("label", null, `Cron 表达式（5 字段，${TIME_ZONE}）`),
                h("input", { className: "dss-input", value: cron, placeholder: "0 9 * * 1-5", onChange: (e: { target: { value: string } }) => setCron(e.target.value) }))
            : null,
          validity === "until" && kind !== "once"
            ? h("div", { className: "dss-inline" },
                h("span", { className: "dss-muted" }, "截止"),
                h("input", { type: "date", className: "dss-input", value: endsDate, onChange: (e: { target: { value: string } }) => setEndsDate(e.target.value) }),
                h("input", { type: "time", className: "dss-input", value: endsTime, onChange: (e: { target: { value: string } }) => setEndsTime(e.target.value) }),
                h("span", { className: "dss-muted" }, "到期后本插件会删除官方任务"))
            : null,
          editing
            ? h("div", { className: "dss-form" },
                h("div", { className: "dss-field" },
                  h("label", null, "任务会话"),
                  h("div", { className: "dss-note" },
                    nativeNextRun ? "每次执行时创建新会话" : `${p.task!.sessionTitle ?? "（无标题）"} · ${p.task!.sessionId}`,
                    p.task!.agentPreset !== undefined ? h("span", { className: "dss-muted" }, ` · preset：${p.task!.agentPreset}`) : null)),
                h("div", { className: "dss-field" },
                  h("label", null, "任务工作区"),
                  p.workspaces.length === 0
                    ? h("div", { className: "dss-warn" }, "没有可用工作区：请先在左侧新建/打开一个工作区")
                    : h("select", { className: "dss-sel dss-select-workspace", value: workspaceId, onChange: (e: { target: { value: string } }) => setWorkspaceId(e.target.value) },
                        p.workspaces.some(w => w.workspaceId === workspaceId) || workspaceId === ""
                          ? null
                          : h("option", { key: workspaceId, value: workspaceId }, `当前绑定（未登记）· ${workspaceId.slice(0, 8)}`),
                        p.workspaces.map(w => h("option", { key: w.workspaceId, value: w.workspaceId }, `${w.title} · ${w.path}`))),
                  h("div", { className: "dss-note" },
                    nativeNextRun ? "以后每次执行都在所选工作区创建会话。" : modeChecked
                      ? "保存后立即替换「下一次执行」的会话，之后每轮都在该目录新建会话；已跑过的历史会话保留，不会被改写。"
                      : "保存后会创建新的任务会话并切换官方 Schedule 目标；旧会话保留，不会删除。")),
                h("div", { className: "dss-field" },
                  h("label", null, "下一次新会话 preset"),
                  presets.loading
                    ? h("div", { className: "dss-muted" }, "模式清单加载中…")
                    : presets.error !== null
                      ? h("div", { className: "dss-warn" }, `模式清单加载失败：${presets.error}`)
                      : h("select", { className: "dss-sel dss-select-preset", value: presetId, onChange: (e: { target: { value: string } }) => setPresetId(e.target.value) },
                          h("option", { value: "" }, "不指定（保持当前/系统默认）"),
                          presets.list.map(x => h("option", { key: x.id, value: x.id }, x.name))),
                  h("div", { className: "dss-note" }, "当前正在运行的会话 preset 不会被回写；per-run 任务会在下一次轮转时使用此 preset。")))
            : h("div", { className: "dss-form" },
                h("div", { className: "dss-field" },
                  h("label", null, "发送到"),
                  h("div", { className: "dss-inline" },
                    h("button", { type: "button", className: "dss-btn-ghost" + (targetMode === "new" ? " dss-day-on" : ""), style: targetMode === "new" ? { color: "var(--dsw-alias-brand-primary)", borderColor: "var(--dsw-alias-brand-primary)" } : undefined, onClick: () => setTargetMode("new") }, "新建任务会话"),
                    h("button", { type: "button", className: "dss-btn-ghost" + (targetMode === "existing" ? " dss-day-on" : ""), style: targetMode === "existing" ? { color: "var(--dsw-alias-brand-primary)", borderColor: "var(--dsw-alias-brand-primary)" } : undefined, onClick: () => setTargetMode("existing") }, "现有会话"))),
                targetMode === "new"
                  ? h("div", { className: "dss-grid" },
                      h("div", { className: "dss-field" },
                        h("label", null, "工作区（会在其中创建专属任务会话）"),
                        p.workspaces.length === 0
                          ? h("div", { className: "dss-warn" }, "没有可用工作区：请先在左侧新建/打开一个工作区")
                          : h("select", { className: "dss-sel", value: workspaceId, onChange: (e: { target: { value: string } }) => setWorkspaceId(e.target.value) },
                              p.workspaces.map(w => h("option", { key: w.workspaceId, value: w.workspaceId }, w.title)))),
                      h("div", { className: "dss-field" },
                        h("label", null, "Agent 模式（preset，新会话专用）"),
                        presets.loading
                          ? h("div", { className: "dss-muted" }, "模式清单加载中…")
                          : presets.error !== null
                            ? h("div", { className: "dss-warn" }, `模式清单加载失败：${presets.error}（可留空用默认）`)
                            : h("select", { className: "dss-sel dss-select-preset", value: presetId, onChange: (e: { target: { value: string } }) => setPresetId(e.target.value) },
                                h("option", { value: "" }, "不指定（系统默认模式）"),
                                presets.list.map(x => h("option", { key: x.id, value: x.id }, x.name)))))
                  : h("div", { className: "dss-field" },
                      h("label", null, "选择会话"),
                      sessionRows.length === 0
                        ? h("div", { className: "dss-warn" }, "没有可选会话：请先打开一个会话")
                        : h("select", { className: "dss-sel", value: sessionId, onChange: (e: { target: { value: string } }) => setSessionId(e.target.value) },
                            h("option", { value: "" }, "（请选择）"),
                            sessionRows.slice(0, 200).map(s => h("option", { key: s.sessionId, value: s.sessionId },
                              `${s.title !== "" ? s.title : s.sessionId.slice(0, 16)}${s.agentPreset !== undefined ? ` · ${s.agentPreset}` : ""}`))),
                      h("div", { className: "dss-note" }, "现有会话的 agent 模式已固定（首轮后锁定），任务沿用该会话现状。"))),
          h("div", { className: "dss-field" },
            h("label", null, "执行模型"),
            nativeNextRun ? h("div", { className: "dss-note" }, "由官方 Schedule 为每次执行新建会话，使用宿主的默认模型。") : models.loading
              ? h("div", { className: "dss-muted" }, "模型清单加载中…")
              : models.error !== null
                ? h("div", { className: "dss-warn" }, `模型清单加载失败：${models.error}（可留空用默认）`)
                : modelSelect,
            nativeNextRun ? null : h("div", { className: "dss-note" }, "指定后在保存时应用到任务会话；与在会话里手动切换模型同链路，会同步更新全局默认模型。部分模型无工具/推理能力，请选择可执行的模型。")),
          h("label", { className: "dss-check" },
            h("input", {
              type: "checkbox",
              checked: modeChecked,
              disabled: !recurringForm,
              onChange: (e: { target: { checked: boolean } }) => setSessionMode(e.target.checked ? "per-run" : "fixed"),
            }),
            h("span", null, "每次执行新建会话（日报/周报这类采集任务建议开）")),
          h("div", { className: "dss-note" },
            recurringForm
              ? "开启后每轮在自己的会话中执行。关闭后，下一轮起沿用同一个专属会话。"
              : "单次任务只执行一次。"),
          modeChecked ? h("label", { className: "dss-check" },
            h("input", {
              type: "checkbox",
              checked: archiveNextDay,
              onChange: (e: { target: { checked: boolean } }) => setArchiveNextDay(e.target.checked),
            }),
            h("span", null, "第二天自动归档已成功执行的会话")) : null,
          modeChecked ? h("div", { className: "dss-note" },
            "按任务时区到次日后归档独立执行会话，仍可从运行历史打开。会话活动结束后再归档，已置顶会话保留。") : null,
          h("label", { className: "dss-check" },
            h("input", { type: "checkbox", checked: notify, onChange: (e: { target: { checked: boolean } }) => setNotify(e.target.checked) }),
            h("span", null, "执行完成后推送状态（由 dsh-notify-alert 发送到已配置的企业微信 / WxPusher）")),
          h("div", { className: "dss-note" },
            "权限跟随任务会话，不在本表单里单独切换；需要完全访问时在任务会话中输入 /permission 修改。"),
          error !== null ? h("div", { className: "dss-err" }, error) : null,
          h("div", { className: "dss-actions" },
            h("button", { type: "button", className: "dss-btn-ghost", onClick: p.onClose }, "取消"),
            h("button", { type: "button", className: "dss-btn", disabled: busy, onClick: () => void submit() }, busy ? "保存中…" : editing ? "保存修改" : "创建任务"),
          ),
        ),
        promptExpanded
          ? h("div", { className: "dss-scrim", role: "presentation" },
              h("div", { className: "dss-modal dss-prompt-editor", role: "dialog", "aria-modal": "true" },
                h("div", { className: "dss-modal-head" },
                  h("div", null,
                    h("div", { className: "dss-modal-title" }, "编辑提示词"),
                    h("div", { className: "dss-note" }, "保存后回到任务表单；只有点击主表单的“保存修改”才会写入定时任务。")),
                  h("button", { type: "button", className: "dss-x", "aria-label": "关闭", onClick: () => setPromptExpanded(false) }, "✕")),
                h("textarea", { className: "dss-textarea", value: prompt, autoFocus: true, onChange: (e: { target: { value: string } }) => setPrompt(e.target.value) }),
                h("div", { className: "dss-actions" },
                  h("button", { type: "button", className: "dss-btn-ghost", onClick: () => setPromptExpanded(false) }, "完成编辑"))))
          : null,
      ),
    );
  };

  const TaskRow: (p: {
    task: TaskView;
    onEdit: () => void;
    onRefresh: () => void;
    openSession?: (id: string) => void;
  }) => unknown = (p) => {
    const t = p.task;
    const active = t.status === "active";
    const last = t.lastExecution;
    const tone = !active ? "dss-badge-ended" : "dss-badge-active";
    const remove = (): void => {
      if (!window.confirm(`删除任务「${t.title}」？官方任务记录和投递历史会一起删除。`)) return;
      void api("/tasks/delete", { method: "POST", body: JSON.stringify({ id: t.id }) })
        .then(() => p.onRefresh())
        .catch(e => window.alert("删除失败：" + String((e as Error).message)));
    };
    const run = (): void => {
      void api("/tasks/run", { method: "POST", body: JSON.stringify({ id: t.id }) })
        .then(() => p.onRefresh())
        .catch(e => window.alert("立即执行失败：" + String((e as Error).message)));
    };
    const togglePause=():void=>{
      void api('/tasks/'+(t.status==='paused'?'resume':'pause'),{method:'POST',body:JSON.stringify({id:t.id})})
        .then(p.onRefresh).catch(e=>window.alert('操作失败：'+String((e as Error).message)));
    };
    // 运行历史面板（0.10.9）：按需拉取，不跟着 5 秒轮询刷新，避免列表接口被历史撑大。
    const [runsOpen, setRunsOpen] = useState(false);
    const [runs, setRuns] = useState<{ entries: RunHistoryEntry[]; dropped: number; limit: number; total: number } | null>(null);
    const [runsLoading, setRunsLoading] = useState(false);
    const [runsError, setRunsError] = useState<string | null>(null);
    const [official, setOfficial] = useState<{ deliveredAt: string; messageId: string }[] | null>(null);
    const loadRuns = (): void => {
      setRunsLoading(true);
      void api<ApiRunHistoryResponse>("/tasks/run-history", { method: "POST", body: JSON.stringify({ id: t.id }) })
        .then(r => {
          setRuns({
            entries: Array.isArray(r.entries) ? r.entries : [],
            dropped: typeof r.dropped === "number" ? r.dropped : 0,
            limit: typeof r.limit === "number" ? r.limit : RUN_HISTORY_LIMIT,
            total: typeof r.total === "number" ? r.total : 0,
          });
          setRunsError(null);
        })
        .catch((e: unknown) => setRunsError(String((e as Error)?.message ?? e)))
        .finally(() => setRunsLoading(false));
    };
    const toggleRuns = (): void => {
      const next = !runsOpen;
      setRunsOpen(next);
      if (next) loadRuns();
    };
    const loadOfficial = (): void => {
      void api<{ records?: Array<{ deliveredAt: string; messageId: string }> }>("/tasks/history", {
        method: "POST",
        body: JSON.stringify({ id: t.id, sessionId: t.sessionId, limit: 20 }),
      })
        .then(r => setOfficial(Array.isArray(r.records) ? r.records : []))
        .catch((e: unknown) => window.alert("读取官方投递历史失败：" + String((e as Error).message)));
    };
    const runRows = (runs?.entries ?? []).map((e, i) => {
      const state = runStateOf(e);
      return h("div", { className: "dss-run", key: `${e.messageId}-${i}` },
        h("div", { className: "dss-run-line" },
          h("span", { className: "dss-run-time" }, fmtDateTime(e.at)),
          h("span", { className: state.tone }, state.label),
          e.archivedAt !== undefined ? h("span", { className: "dss-badge dss-badge-ended" }, "已归档") : null,
          e.reason === "manual-run" ? h("span", { className: "dss-badge dss-badge-ended" }, "手动执行") : null,
          h("span", { className: "dss-run-session", title: e.sessionId }, e.sessionTitle ?? e.sessionId.slice(0, 12)),
          e.execution !== undefined ? h("span", { className: "dss-muted" }, `${(e.execution.durationMs / 1000).toFixed(1)}s`) : null,
          p.openSession !== undefined
            ? h("button", {
                type: "button", className: "dss-btn-ghost dss-runs-open",
                onClick: () => { try { p.openSession?.(e.sessionId); } catch (err) { window.alert("打开会话失败：" + String((err as Error).message)); } },
              }, "打开会话")
            : null),
        e.execution?.error !== undefined
          ? h("div", { className: "dss-err" }, e.execution.error)
          : null,
        e.execution?.summary !== undefined
          ? h("div", { className: "dss-note dss-run-summary" }, e.execution.summary)
          : null);
    });
    return h("div", { className: "dss-card dss-card-compact" },
      h("div", { className: "dss-card-main" },
        h("div", { className: "dss-card-title" },
          t.title,
          h("span", { className: `dss-badge ${tone}` }, active ? "待执行" : t.status==='paused'?'已暂停':'已结束'),
          h("span", { className: `dss-badge ${t.sessionMode === "per-run" ? "dss-badge-schedule" : "dss-badge-ended"}` },
            t.sessionMode === "per-run" ? "每次新建会话" : "固定会话"),
          last !== undefined
            ? h("span", { className: `dss-badge ${executionTone(last.status)}` }, `最近：${statusLabel(last.status)}`)
            : h("span", { className: "dss-badge dss-badge-ended" }, "尚未执行")),
        h("div", { className: "dss-chip-row" },
          h("span", { className: "dss-chip dss-chip-frequency" }, frequencyLabel(t.frequency)),
          h("span", { className: "dss-chip dss-chip-next" }, active ? `下次 ${fmtDateTime(t.scheduledAt)} · ${countdown(t.scheduledAt)}` : t.status === "paused" ? "已暂停" : "已结束"),
          h("span", { className: "dss-chip dss-chip-mode" }, t.sessionMode === "per-run" ? "每次新会话" : "固定会话"),
          t.model !== undefined ? h("span", { className: "dss-chip dss-chip-model", title: `${t.model.provider}/${t.model.model}` }, `模型 · ${t.model.modelName ?? t.model.model}`) : h("span", { className: "dss-chip dss-chip-model" }, "模型 · 默认"),
          t.agentPreset !== undefined ? h("span", { className: "dss-chip dss-chip-preset", title: t.agentPreset }, `preset · ${t.agentPreset}`) : h("span", { className: "dss-chip dss-chip-preset" }, "preset · 默认"),
          t.endsAt !== undefined ? h("span", { className: "dss-chip dss-chip-end" }, `截止 ${fmtDateTime(t.endsAt)}`) : null),
        h("div", { className: "dss-card-meta dss-card-detail" },
          t.nativeNewSession === true ? h("span", null, "下次执行时创建会话") : h("span", { title: t.sessionId }, `${t.sessionMode === "per-run" ? "下次目标" : "会话"} · ${t.sessionTitle ?? t.sessionId.slice(0, 12)}`),
          t.sessionMode === "per-run" && t.lastRunSessionId !== undefined ? h("span", { title: t.lastRunSessionId }, `上次执行 · ${t.lastRunSessionTitle ?? t.lastRunSessionId.slice(0, 12)}`) : null,
          t.lastDelivery !== undefined ? h("span", null, `最近投递 · ${fmtDateTime(t.lastDelivery.deliveredAt)}`) : null,
          h("span", { className: "dss-muted", title: t.prompt }, `提示词 ${t.prompt.length} 字`)),
        t.rotateError !== undefined
          ? h("div", { className: "dss-err", role: "alert" },
              `新建会话失败（任务已保留在原会话，按原周期继续执行）：${t.rotateError.message}`)
          : null,
        last !== undefined
          ? h("div", { className: "dss-note" },
              `${statusLabel(last.status)} · ${fmtDateTime(last.at)} · ${(last.durationMs / 1000).toFixed(1)}s`,
              last.error !== undefined ? ` · ${last.error}` : "",
              last.summary !== undefined ? h("div", { style: { marginTop: 2 } }, last.summary) : null)
          : null,
        // 运行历史入口（0.10.9）：per-run 轮转会清空官方投递历史，这里是等价记录。
        h("div", { className: "dss-runs" },
          h("div", { className: "dss-inline", style: { gap: 6 } },
            h("button", { type: "button", className: "dss-btn-ghost", onClick: toggleRuns },
              `${runsOpen ? "收起运行历史" : "运行历史"}（${t.runCount}${t.historyTruncated === true ? "+" : ""}）`),
            t.historyTruncated === true
              ? h("span", { className: "dss-warn" }, `已截断：更早的记录已丢弃（每任务最多 ${RUN_HISTORY_LIMIT} 条）`)
              : null,
            (t.sessionMode !== "per-run" || t.nativeNewSession === true) && active
              ? h("button", { type: "button", className: "dss-btn-ghost", onClick: loadOfficial },
                  official === null ? "另看官方投递历史" : "刷新官方投递历史")
              : null),
          runsOpen
            ? h("div", { className: "dss-runs-body" },
                runsLoading && runs === null ? h("div", { className: "dss-muted" }, "读取运行历史…") : null,
                runsError !== null ? h("div", { className: "dss-err", role: "alert" }, `读取运行历史失败：${runsError}`) : null,
                runs !== null && runs.entries.length === 0
                  ? h("div", { className: "dss-note" },
                      "暂无运行记录。官方投递历史在「每次执行新建会话」轮转（删旧任务建新任务）时会一起清空；",
                      "这里记录等价信息：每次投递落在哪个会话（可点开）+ 该次执行结果。任务第一次触发后就会出现在这里。")
                  : null,
                runRows.length > 0 ? h("div", { className: "dss-runs-list" }, ...runRows) : null,
                runs !== null && runs.dropped > 0
                  ? h("div", { className: "dss-warn" },
                      `已截断：更早的 ${runs.dropped} 条已丢弃（每任务最多保留 ${runs.limit} 条）`)
                  : null,
                official !== null
                  ? h("div", { className: "dss-runs-official" },
                      h("div", { className: "dss-muted" }, `官方投递历史（${official.length} 条，仅当前任务行）`),
                      official.length === 0
                        ? h("div", { className: "dss-note" }, "官方当前任务还没有投递记录（重建过的任务行历史为空）。")
                        : official.map((r, i) => h("div", { className: "dss-run-line", key: `${r.messageId}-${i}` },
                            h("span", { className: "dss-run-time" }, fmtDateTime(r.deliveredAt)),
                            h("span", { className: "dss-muted" }, r.messageId))))
                  : null,
                h("div", { className: "dss-note" }, "记录存在插件元数据里（tasks-meta.json），跨轮转、跨重启保留；任务删除后清掉。"))
            : null)),
      h("div", { className: "dss-card-actions" },
        active ? h("button", { type: "button", className: "dss-btn-ghost", onClick: p.onEdit }, "编辑") : null,
        active ? h("button", { type: "button", className: "dss-btn-ghost", onClick: run }, "立即执行") : null,
        p.openSession !== undefined && t.sessionId !== ""
          ? h("button", { type: "button", className: "dss-btn-ghost", onClick: () => { try { p.openSession?.(t.sessionId); } catch (e) { window.alert("打开会话失败：" + String((e as Error).message)); } } }, "打开会话")
          : null,
        p.openSession !== undefined && t.sessionMode === "per-run" && t.lastRunSessionId !== undefined
          ? h("button", { type: "button", className: "dss-btn-ghost", onClick: () => { try { p.openSession?.(t.lastRunSessionId!); } catch (e) { window.alert("打开会话失败：" + String((e as Error).message)); } } }, "打开上次会话")
          : null,
        t.builtin===true
          ? (active||t.status==='paused'?h('button',{type:'button',className:'dss-btn-ghost',onClick:togglePause},t.status==='paused'?'恢复任务':'暂停任务'):null)
          : h("button", { type: "button", className: "dss-btn-ghost dss-btn-danger", onClick: remove }, "删除")));
  };

  const TaskPage: (p: PageInjected & { embedded?: boolean }) => unknown = (p) => {
    const [tasks, setTasks] = useState<TaskView[]>([]);
    const [health, setHealth] = useState<ApiHealthResponse | null>(null);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [modal, setModal] = useState<{ task: TaskView | null } | null>(null);
    const [showEnded, setShowEnded] = useState(false);
    const [tab, setTab] = useState<"custom" | "builtin">("custom");
    const [warnings,setWarnings]=useState<string[]>([]);
    const [restoring,setRestoring]=useState(false);

    const refresh = (): void => {
      void fetchTasks().then(
        r => { setTasks(r.tasks);setWarnings(r.warnings); setLoadError(null); setLoading(false); },
        (e: unknown) => { setLoadError(String((e as Error)?.message ?? e)); setLoading(false); },
      );
      void fetchHealth().then(setHealth);
    };

    useEffect(() => {
      refresh();
      const timer = window.setInterval(refresh, REFRESH_MS);
      return () => window.clearInterval(timer);
    }, []);

    const workspaceRows = p.getWorkspaces?.() ?? p.workspaces ?? [];
    const custom = tasks.filter(t => t.builtin !== true);
    const builtins = tasks.filter(t => t.builtin === true);
    const visible = tab === "builtin" ? builtins : custom;
    const active = visible.filter(t => t.status === "active").sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
    const paused = visible.filter(t=>t.status==='paused');
    const ended = visible.filter(t => t.status === "inactive");
    const restore=():void=>{
      if(restoring)return;
      setRestoring(true);
      void api<{defaults:Array<{title:string;definition:{frequency:Frequency;prompt:string}}>}>('/defaults').then(async value=>{
        if(!value.defaults.length)throw new Error('尚未登记预置基线');
        const preview=value.defaults.map(x=>`${x.title} · ${frequencyLabel(x.definition.frequency)}`).join('\n');
        if(!window.confirm('恢复以下预置任务的默认配置？\n\n'+preview+'\n\n仅更新或补齐预置任务；保留暂停状态，不影响自定义任务。当前配置会先备份。'))return;
        await api('/defaults/restore',{method:'POST',body:JSON.stringify({confirm:true})});
        refresh();
      }).catch(e=>window.alert('恢复默认失败：'+String((e as Error).message))).finally(()=>setRestoring(false));
    };
    const next = active[0];
    const tabButton = (k: "custom" | "builtin", label: string, n: number) =>
      h("button", {
        key: k, type: "button",
        className: "dss-btn-ghost" + (tab === k ? " dss-day-on" : ""),
        style: tab === k ? { color: "var(--dsw-alias-brand-primary)", borderColor: "var(--dsw-alias-brand-primary)" } : undefined,
        onClick: () => setTab(k),
      }, `${label}（${n}）`);

    return h("div", { className: "dss-page" + (p.embedded ? " dss-embedded" : "") },
      h("div", { className: "dss-top" },
        h("div", null,
          h("div", { className: "dss-title" }, "定时任务"),
          h("div", { className: "dss-sub" }, "复用 DSH 官方 Schedule 调度：到点把提示词投递到任务会话，页面关闭也会执行。任务结束后可查看最近执行状态。")),
        h("div", { className: "dss-top-actions" },
          h("button", { type: "button", className: "dss-btn", onClick: () => setModal({ task: null }) }, "＋ 添加定时任务"),
          ended.length > 0
            ? h("button", {
                type: "button",
                className: "dss-btn-ghost",
                onClick: () => {
                  if (!window.confirm(`清理全部 ${ended.length} 条已结束任务？官方记录和投递历史会一起删除。`)) return;
                  void api("/tasks/delete-inactive", { method: "POST", body: "{}" }).then(refresh).catch(e => window.alert("清理失败：" + String((e as Error).message)));
                },
              }, "清理已结束")
            : null)),
      h("div", { className: "dss-inline", style: { gap: 6 } },
        tabButton("custom", "自定义任务", custom.length),
        tabButton("builtin", "预置任务", builtins.length),
        tab==='builtin'?h('button',{type:'button',className:'dss-btn-ghost',onClick:restore,'aria-busy':restoring},restoring?'正在恢复…':'恢复默认配置'):null),
      ...warnings.map(w=>h('div',{key:w,className:'dss-err',role:'alert'},w)),
      tab==='builtin'?h('p',{className:'dss-note'},'预置任务可临时暂停，配置保留；恢复后按周期重新排期。关联会话归档时，周期任务自动迁到新的任务会话。'):null,
      h("div", { className: "dss-summary" },
        h("span", { className: "dss-stat" }, "待执行 ", h("b", null, String(active.length))),
        h("span", { className: "dss-stat" }, "已结束 ", h("b", null, String(ended.length))),
        next !== undefined ? h("span", { className: "dss-stat" }, "下一次 ", h("b", null, `${fmtDateTime(next.scheduledAt)}（${countdown(next.scheduledAt)}）`)) : null,
        health !== null
          ? h("span", { className: health.ok ? "dss-stat" : "dss-stat dss-err" },
              health.ok ? `host v${health.version ?? "?"} · 官方 Schedule 在线` : `host 不可达：${health.error ?? "未知原因"}`)
          : null),
      loadError !== null
        ? h("div", { className: "dss-err" }, `读取任务失败：${loadError}`)
        : null,
      loading && tasks.length === 0
        ? h("div", { className: "dss-empty" }, "读取中…")
        : null,
      h("div", { className: "dss-list" },
        active.length === 0 && !loading
          ? h("div", { className: "dss-empty" }, tab === "builtin" ? "没有预置任务。预置任务由插件/脚本以 builtin=true 创建（如工作台四报）。" : "还没有待执行任务。点右上角「＋ 添加定时任务」，或直接在输入框写好提示词后点「⏰ 定时」。")
          : active.map(t => h(TaskRow, {
              key: t.id,
              task: t,
              onEdit: () => setModal({ task: t }),
              onRefresh: refresh,
              ...(p.openSession === undefined ? {} : { openSession: p.openSession }),
            }))),
      paused.length?h('section',null,h('h3',null,`已暂停（${paused.length}）`),...paused.map(t=>h(TaskRow,{key:t.id,task:t,onEdit:()=>{},onRefresh:refresh,...(p.openSession?{openSession:p.openSession}:{})}))):null,
      ended.length > 0
        ? h("div", null,
            h("button", { type: "button", className: "dss-group-head", onClick: () => setShowEnded(v => !v) },
              h("span", null, showEnded ? "▼" : "▶"),
              h("span", null, `已结束（${ended.length}）`),
              h("span", { className: "dss-muted", style: { marginLeft: "auto" } }, showEnded ? "" : "点击展开")),
            showEnded
              ? h("div", { className: "dss-list", style: { marginTop: 8 } },
                  ended.map(t => h(TaskRow, {
                    key: t.id,
                    task: t,
                    onEdit: () => setModal({ task: t }),
                    onRefresh: refresh,
                    ...(p.openSession === undefined ? {} : { openSession: p.openSession }),
                  })))
              : null)
        : null,
      modal !== null
        ? h(TaskModal, {
            task: modal.task,
            workspaces: workspaceRows,
            ...(p.getSessions === undefined ? {} : { getSessions: p.getSessions }),
            ...(p.fetchPresets === undefined ? {} : { fetchPresets: p.fetchPresets }),
            ...(p.fetchModels === undefined ? {} : { fetchModels: p.fetchModels }),
            onClose: () => setModal(null),
            onSaved: refresh,
          })
        : null);
  };

  const SettingsSection: (p: PageInjected & { close?: () => void }) => unknown = (p) =>
    h("div", { className: "dss-wrap", style: { padding: "4px 2px" } },
      h("div", { className: "dss-note", style: { marginBottom: 10 } },
        "完整表单与任务列表已移到左侧「定时任务」页面；这里保留设置入口，方便从设置里直接查看状态。"),
      h(TaskPage, { ...p, embedded: true }));

  const InputBadge: (p: Record<string, unknown>) => unknown = (p) => {
    const pp = p as {
      sessionId?: string;
      locked?: boolean;
      useInput?: (sel: (s: { draft?: string }) => unknown) => unknown;
      inputActions?: { setDraft?: (text: string) => void };
    };
    const useInputFn = typeof pp.useInput === "function" ? pp.useInput : ((_sel: (s: { draft?: string }) => unknown): unknown => undefined);
    const draftRaw = useInputFn(s => s?.draft ?? "");
    const draft = typeof draftRaw === "string" ? draftRaw : "";
    const sessionId = String(pp.sessionId ?? "").trim();
    const setDraft = pp.inputActions?.setDraft;
    const [open, setOpen] = useState(false);
    const [chipEl, setChipEl] = useState<HTMLElement | null>(null);
    const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);
    const [fireAt, setFireAt] = useState<number>(Date.now() + 30 * 60000);
    const [clearAfter, setClearAfter] = useState(true);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState<{ msg: string; kind?: "ok" | "err" | "warn" } | null>(null);

    const openPop = (): void => {
      if (pp.locked) return;
      const base = Date.now() + 30 * 60000;
      setFireAt(base);
      setNotice(null);
      const el = chipEl;
      if (el !== null) {
        const r = el.getBoundingClientRect();
        setAnchor({
          left: Math.max(8, Math.min(r.left - 60, window.innerWidth - 328)),
          bottom: Math.max(8, window.innerHeight - r.top + 8),
        });
      } else setAnchor({ left: 16, bottom: 96 });
      setOpen(true);
    };

    useEffect(() => {
      if (!open) return;
      const onDoc = (e: MouseEvent): void => {
        const target = e.target as Node | null;
        if (chipEl !== null && target !== null && chipEl.contains(target)) return;
        const pop = document.getElementById("dss-pop");
        if (pop !== null && target !== null && pop.contains(target)) return;
        setOpen(false);
      };
      document.addEventListener("mousedown", onDoc);
      return () => document.removeEventListener("mousedown", onDoc);
    }, [open, chipEl]);

    const create = async (): Promise<void> => {
      const body = draft.trim();
      if (sessionId === "") { setNotice({ msg: "未取到当前会话 id，请刷新页面", kind: "err" }); return; }
      if (body === "") { setNotice({ msg: "输入框为空：请先写下要定时发送的内容", kind: "warn" }); return; }
      if (fireAt <= Date.now()) { setNotice({ msg: "执行时间必须晚于当前时间", kind: "err" }); return; }
      const firstLine = body.split(/\r?\n/u).find(line => line.trim() !== "")?.trim() ?? "定时任务";
      setBusy(true);
      try {
        const r = await api<ApiTaskResponse>("/tasks", {
          method: "POST",
          body: JSON.stringify({
            title: firstLine.length > 40 ? `${firstLine.slice(0, 39)}…` : firstLine,
            prompt: body,
            sessionId,
            frequency: { kind: "once", at: new Date(fireAt).toISOString() },
            notify: true,
          }),
        });
        if (!r.ok) throw new Error(r.error ?? "创建失败");
        if (clearAfter && typeof setDraft === "function") setDraft("");
        setNotice({ msg: `已安排 ${fmtTime(fireAt)} 执行${clearAfter ? "（输入框已清空）" : ""}`, kind: "ok" });
        window.setTimeout(() => setOpen(false), 900);
      } catch (e) {
        setNotice({ msg: String((e as Error)?.message ?? e), kind: "err" });
      } finally {
        setBusy(false);
      }
    };

    const pop = open
      ? h("div", { id: "dss-pop", className: "dss-pop", style: anchor ?? { left: 16, bottom: 96 } },
          h("div", { className: "dss-pop-title" }, "⏰ 定时执行", h("span", { className: "sub" }, sessionId === "" ? "无当前会话" : "目标：当前会话")),
          h("div", { className: "dss-field" },
            h("label", null, "执行时间"),
            h("input", {
              type: "datetime-local",
              className: "dss-input",
              value: `${dateInput(fireAt)}T${timeInput(fireAt, true)}`,
              onChange: (e: { target: { value: string } }) => {
                const ms = Date.parse(e.target.value);
                if (Number.isFinite(ms)) setFireAt(ms);
              },
            }),
            h("div", { className: "dss-muted" }, countdown(new Date(fireAt).toISOString()))),
          h("div", { className: "dss-field" },
            h("label", null, "内容（取输入框当前草稿）"),
            bodyPreview(draft, h)),
          draft.trim() !== "" && typeof setDraft === "function"
            ? h("label", { className: "dss-check" },
                h("input", { type: "checkbox", checked: clearAfter, onChange: (e: { target: { checked: boolean } }) => setClearAfter(e.target.checked) }),
                "创建后清空输入框（避免误按回车立即发送）")
            : null,
          notice !== null ? h("div", { className: notice.kind === "err" ? "dss-err" : notice.kind === "warn" ? "dss-warn" : "dss-ok" }, notice.msg) : null,
          h("div", { className: "dss-actions" },
            h("button", { type: "button", className: "dss-btn-ghost", onClick: () => setOpen(false) }, "取消"),
            h("button", { type: "button", className: "dss-btn", disabled: busy || draft.trim() === "", onClick: () => void create() }, busy ? "创建中…" : "创建定时任务")))
      : null;

    return h("span", { style: { display: "inline-flex", position: "relative" } },
      h("button", {
        type: "button",
        className: "dss-bchip" + (open ? " on" : ""),
        disabled: !!pp.locked,
        ref: (el: HTMLElement | null) => setChipEl(el),
        title: "把输入框内容定时投递到当前会话",
        onClick: () => open ? setOpen(false) : openPop(),
      }, "⏰", h("span", null, "定时")),
      pop);
  };

  const ScheduledDock: (p: { sessionId?: string }) => unknown = (p) => {
    const sessionId = String(p.sessionId ?? "").trim();
    const [tasks, setTasks] = useState<TaskView[]>([]);
    const [tick, setTick] = useState(0);

    const refresh = (): void => {
      void fetchTasks().then(r => setTasks(r.tasks), () => { /* dock 静默 */ });
    };
    useEffect(() => {
      if (sessionId === "") return;
      refresh();
      const timer = window.setInterval(() => { setTick(t => t + 1); refresh(); }, REFRESH_MS);
      return () => window.clearInterval(timer);
    }, [sessionId]);

    // 只展示**一次性**任务：周期任务（daily/weekly/cron/every）是长期背景调度，
    // 常驻在输入框上方会让会话越开越乱（2026-10-26 用户要求）；周期任务统一在
    // 左侧「定时任务」页查看与编辑。
    const mine = tasks
      .filter(t => t.sessionId === sessionId && t.status === "active" && isOneShotFrequency(t.frequency))
      .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
      .slice(0, 4);
    if (mine.length === 0) return null;

    return h("div", { className: "dss-dock", "data-scheduled-dock": "" },
      h("div", { className: "dss-dock-head" }, `⏰ 定时任务（${mine.length}）`),
      h("ul", { className: "dss-dock-list" },
        mine.map(t => h("li", { key: t.id, className: "dss-dock-row" },
          h("span", { className: "dss-dock-time" }, fmtClock(Date.parse(t.scheduledAt))),
          h("span", { className: "dss-dock-preview", title: t.title }, t.title),
          h("span", { className: "dss-dock-eta" }, countdown(t.scheduledAt))))));
  };

  return { TaskPage, SettingsSection, InputBadge, ScheduledDock, PanelIcon };
}

function bodyPreview(draft: string, h: H): unknown {
  const text = draft.trim();
  if (text === "") return h("div", { className: "dss-warn" }, "输入框为空 —— 请先在输入框写下要发送的内容");
  return h("div", { className: "dss-preview" }, text.length > 500 ? `${text.slice(0, 500)}…` : text);
}

export type MainUI = ReturnType<typeof makeUI>;
