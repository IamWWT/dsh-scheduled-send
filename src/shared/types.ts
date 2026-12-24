/**
 * dsh-scheduled-send — 共享类型（Host / Client 双端共用）。
 *
 * 0.8.0 起本插件不再自己维护定时器与 jobs.json：
 * 调度、持久化、重复规则、会话投递全部复用宿主公开服务 `ctx.schedule`
 *（@deepseek-ai/dsh-schedule）。本文件只描述：
 *   - 插件对官方任务记录的视图（附工作区 / 有效期 / 最近执行等插件元数据）；
 *   - 插件自有 HTTP API 的请求/响应；
 *   - 执行状态事件（仅用于本插件列表展示与排障）。
 */

/** 官方 Schedule 的频率种类（含历史 after）。 */
export type Frequency =
  | { kind: "after"; afterSeconds: number }
  | { kind: "once"; at: string }
  | { kind: "every"; seconds: number }
  | { kind: "daily"; time: string; timeZone: string }
  | { kind: "weekly"; time: string; timeZone: string; weekdays: number[] }
  | { kind: "cron"; expression: string; timeZone: string };

/**
 * 一次性任务（只触发一次）：`once`（绝对时刻）/ `after`（延迟一次）。
 * 其余 `every`/`daily`/`weekly`/`cron` 都是周期任务。
 *
 * 用途：会话输入框 dock 只展示一次性任务；周期任务是长期背景调度，
 * 常驻在会话输入框上方会让会话越开越乱（2026-10-26 用户要求）。
 */
export function isOneShotFrequency(frequency: Frequency): boolean {
  return frequency.kind === "once" || frequency.kind === "after";
}

/**
 * 任务会话模式（0.10.8）：
 *   - `fixed`：任务始终投递到同一个会话（官方默认语义，历史一直追加）。
 *   - `per-run`：每次投递完成后，插件把任务重指到一个**全新会话**（轮转），
 *     每次执行各在自己的会话里，互不污染。
 *
 * 官方 Schedule 的任务行只存一个 `sessionId`，也不提供「改绑定」的公开面，
 * 因此 `per-run` 由本插件在观察到一次投递之后做一次
 * 「建新会话 → 建新任务 → 删旧任务」的轮转，任务永远指向一个还没用过的会话。
 * 实现见 host/bridge.ts 的 `rotatePerRun()`。
 */
export type SessionMode = "fixed" | "per-run";

/** 采集类预置任务的标题特征（日报 / 周报 / 月报 / 年报）。 */
export function isCollectionTaskTitle(title: string): boolean {
  return /(日报|周报|月报|年报)/u.test(title);
}

/**
 * 决定任务的会话模式（创建时缺省值的唯一判定处；Host 与 UI 共用）。
 *
 * 规则：显式给出就照办；单次任务（once/after）只投递一次，轮转无意义，一律 `fixed`；
 * `builtin` 的采集类任务（日报/周报/月报/年报）默认 `per-run`。
 */
export function sessionModeFor(input: {
  frequency: Frequency;
  title?: string;
  builtin?: boolean;
  sessionMode?: SessionMode;
}): SessionMode {
  const explicit = input.sessionMode === "per-run" ? "per-run" : input.sessionMode === "fixed" ? "fixed" : undefined;
  if (isOneShotFrequency(input.frequency)) return "fixed";
  if (explicit !== undefined) return explicit;
  if (input.builtin === true && isCollectionTaskTitle(input.title ?? "")) return "per-run";
  return "fixed";
}

/**
 * per-run 轮转出来的会话标题：`${任务名} · <本地日期时间>`。
 * 例：`日报-每日日记收集 · 2026-10-28 09:00`（本地时区，分钟精度足够区分同日多次）。
 */
export function perRunSessionTitle(title: string, at: number): string {
  const d = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const name = title.trim() === "" ? "定时任务" : title.trim();
  // 别让极长任务名撑爆会话列表。
  const head = name.length <= 80 ? name : `${name.slice(0, 79)}…`;
  return `${head} · ${stamp}`;
}

/** 官方任务最近一次收件箱投递回执（不等于模型执行结果）。 */
export interface DeliveryReceipt {
  scheduledAt: string;
  deliveredAt: string;
  messageId: string;
}

/** 本插件观察到的最近一次模型执行结果。 */
export type ExecutionStatus =
  | "success"
  | "failed"
  | "aborted"
  | "blocked"
  | "max-tokens"
  | "interrupted";

export interface ExecutionRecord {
  status: ExecutionStatus;
  at: number;
  durationMs: number;
  summary?: string;
  error?: string;
}

/**
 * 运行历史一条记录的触发来源（0.10.9）。
 *   - `scheduled`：官方 Schedule 投递（有投递回执 messageId）；
 *   - `manual-run`：页面「立即执行」（走官方 prompt 队列，没有投递回执，幂等键 = `manual:<requestId>`）。
 */
export type RunReason = "scheduled" | "manual-run";

/**
 * 一次「投递 + 执行」的等价记录（0.10.9）。
 *
 * 为什么插件要自己记：per-run 轮转 = 删旧任务建新任务，官方 `history()` 对新任务是空的。
 * 这条记录跟着**稳定业务身份**（meta `taskKey`，轮转时继承）走，因此跨轮转、跨重启、
 * 跨官方任务 id 变化都连续。
 *
 * 幂等键 = `messageId`：同一条投递/手动执行绝不写第二遍（刷新很频繁）。
 */
export interface RunHistoryEntry {
  /** 投递（或手动触发）时刻，epoch ms；页面按本地时区展示。 */
  at: number;
  /** 本次投递落在哪个会话（per-run 轮转前的那一个）。 */
  sessionId: string;
  /** 该会话当时的标题（轮转后仍可读，不会因为任务换了会话就被覆盖）。 */
  sessionTitle?: string;
  /** 官方投递回执 id；手动执行 = `manual:<requestId>`。 */
  messageId: string;
  reason: RunReason;
  /** 执行结果；投递了但还没跑完（或进程重启丢观察）时为 undefined。 */
  execution?: ExecutionRecord;
  /** The scheduler or plugin created this session for an individual run. */
  dedicatedSession?: true;
  archivedAt?: number;
}

/** 运行历史接口响应（每任务上限见 `RUN_HISTORY_LIMIT`）。 */
export interface RunHistoryPage {
  /** 时间倒序（新的在前）。 */
  entries: RunHistoryEntry[];
  /** 超上限被丢弃的条数（>0 = 已截断，页面必须说明）。 */
  dropped: number;
  /** 每任务保留上限。 */
  limit: number;
  /** 实际留在记录里的条数（≤ limit；`entries` 可能因分页更少）。 */
  total: number;
}

/** 模型路由引用（官方 ModelSelection 的 provider+model 子集；label 仅展示用）。 */
export interface ModelRef {
  provider: string;
  model: string;
  providerName?: string;
  modelName?: string;
}

/** 官方任务 + 插件元数据，供页面列表使用。 */
export interface TaskView {
  /** 官方 ScheduleId。 */
  id: string;
  title: string;
  prompt: string;
  sessionId: string;
  sessionTitle?: string;
  workspaceId?: string;
  frequency: Frequency;
  /** 官方记录里已提交的下一次（或最终）触发时刻，RFC3339 UTC。 */
  scheduledAt: string;
  /** 官方 active/inactive；inactive = 已结束，但记录仍可查看。 */
  status: "active" | "inactive" | "paused";
  /** 插件元数据：重复任务的截止时刻（epoch ms）；到期后插件删除官方任务。 */
  endsAt?: number;
  /** 插件元数据：是否推送执行状态（当前版本由 notify-alert 全局控制，保留字段供后续）。 */
  notify: boolean;
  /** 插件元数据：建任务会话时指定的 agent preset（现有会话为 undefined，preset 锁定）。 */
  agentPreset?: string;
  /** 插件元数据：任务绑定的模型（应用时刻 = 创建/更新时对目标会话 selectModel）。 */
  model?: ModelRef;
  /**
   * 插件内部的稳定业务身份（0.10.9）：per-run 轮转时继承，运行历史按它聚合。
   * UI 不需要展示；暴露出来是为了诊断与「暂停/恢复、归档迁移后历史仍连续」。
   */
  taskKey?: string;
  /** 插件元数据：预置任务（由集成方/脚本创建，页面「预置任务」tab 分组展示）。 */
  builtin?: boolean;
  /** 插件记录的创建时刻（epoch ms）。 */
  createdAt: number;
  /** 会话模式：`fixed`（一直追加到同一会话）或 `per-run`（每次执行新建会话）。 */
  sessionMode: SessionMode;
  /** Official Schedule will create the next session at delivery time. */
  nativeNewSession?: true;
  archiveNextDay: boolean;
  /** per-run：本次执行（已投递过）的那个会话；`sessionId` 则是下次目标会话。 */
  lastRunSessionId?: string;
  lastRunSessionTitle?: string;
  lastRunAt?: number;
  /** per-run：最近一次轮转失败的原因（任务已保留在原会话，页面必须显示）。 */
  rotateError?: { at: number; message: string };
  lastDelivery?: DeliveryReceipt;
  lastExecution?: ExecutionRecord;
  /** 插件自持的运行历史条数（0.10.9；详情走 `/tasks/run-history`，列表只报数量）。 */
  runCount: number;
  /** 运行历史已截断（超过每任务上限，最旧的被丢弃）。 */
  historyTruncated?: boolean;
}

/** 新建任务请求。 */
export interface TaskCreateRequest {
  title: string;
  prompt: string;
  frequency: Frequency;
  /** 新任务在哪个工作区创建专属会话；与 sessionId 二选一。 */
  workspaceId?: string;
  /** 沿用现有会话；与 workspaceId 二选一。 */
  sessionId?: string;
  /** 重复任务截止时刻（epoch ms）；缺省 = 长期有效。 */
  endsAt?: number;
  notify?: boolean;
  /** 新会话使用的 agent preset id（仅 workspaceId 路径生效；现有会话 preset 已锁定）。 */
  agentPreset?: string;
  /** 对目标会话应用的模型；缺省 = 不指定（新会话用全局默认，现有会话跟随现状）。 */
  model?: ModelRef;
  /** 标记为插件预置任务（页面「预置任务」tab）；缺省 = 用户自定义。 */
  builtin?: boolean;
  /**
   * 会话模式；缺省由 `sessionModeFor()` 归一（单次任务 fixed；
   * builtin 的采集类任务 per-run；其余 fixed）。
   */
  sessionMode?: SessionMode;
  archiveNextDay?: boolean;
  /** Preserve an official new-session target when recreating a saved task. */
  nativeNewSession?: true;
}

/** 更新任务请求；所有字段可选，省略保留原值。 */
export interface TaskUpdateRequest {
  id: string;
  title?: string;
  prompt?: string;
  /** 集成方显式发布新版预置提示词，同时更新恢复默认基线。 */
  publishPresetPrompt?: boolean;
  /** 发布提示词与模型；保留旧集成方语义。 */
  publishPresetConfiguration?: boolean;
  /** 人工把任务会话切换到指定的本机工作区目录。 */
  workspacePath?: string;
  frequency?: Frequency;
  /** null = 清除截止时间（长期有效）；undefined = 保留。 */
  endsAt?: number | null;
  notify?: boolean;
  /** 新会话或 per-run 下一次轮转使用的 preset；null = 清除插件记录。 */
  agentPreset?: string | null;
  /** 重新应用模型到绑定会话；null = 仅清插件记录（不回滚会话模型）。 */
  model?: ModelRef | null;
  /** 切换「预置 / 用户自定义」归属。 */
  builtin?: boolean;
  archiveNextDay?: boolean;
  /** 切换会话模式；单次任务不接受 per-run（报错，不静默改）。 */
  sessionMode?: SessionMode;
}

/** 删除请求。 */
export interface TaskDeleteRequest {
  id: string;
}

/** 立即执行请求。 */
export interface TaskRunRequest {
  id: string;
}

/** 历史投递查询。 */
export interface TaskHistoryRequest {
  sessionId: string;
  id: string;
  limit?: number;
  before?: string;
}

export interface ApiOk<T> {
  ok: true;
  version: string;
  task?: T;
}

export interface ApiErr {
  ok: false;
  error: string;
}

export type ApiResult<T> = ApiOk<T> | ApiErr;

export interface TaskListResponse {
  ok: boolean;
  version: string;
  tasks: TaskView[];
  scheduleService: boolean;
  error?: string;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  scheduleService: boolean;
  active: number;
  total: number;
  error?: string;
}

/** 官方投递历史的一页（原样透传，避免复制上游类型）。 */
export interface TaskHistoryPage {
  records: DeliveryReceipt[];
  nextBefore?: string;
  earlierRecordsUnavailable?: boolean;
}

/** 插件运行历史查询请求（0.10.9）。 */
export interface RunHistoryRequest {
  id: string;
  /** 本次返回条数上限（缺省 `RUN_HISTORY_PAGE`，最大 = `RUN_HISTORY_LIMIT`）。 */
  limit?: number;
}

/** 执行状态事件（Host 内部/日志用；不跨插件发送）。 */
export interface ExecutionEvent {
  tasks: { id: string; title: string }[];
  sessionId: string;
  status: ExecutionStatus;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  summary?: string;
  error?: string;
}
