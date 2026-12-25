
export type Frequency =
  | { kind: "after"; afterSeconds: number }
  | { kind: "once"; at: string }
  | { kind: "every"; seconds: number }
  | { kind: "daily"; time: string; timeZone: string }
  | { kind: "weekly"; time: string; timeZone: string; weekdays: number[] }
  | { kind: "cron"; expression: string; timeZone: string };

export function isOneShotFrequency(frequency: Frequency): boolean {
  return frequency.kind === "once" || frequency.kind === "after";
}

export type SessionMode = "fixed" | "per-run";

export function isCollectionTaskTitle(title: string): boolean {
  return /(日报|周报|月报|年报)/u.test(title);
}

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

export function perRunSessionTitle(title: string, at: number): string {
  const d = new Date(at);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const name = title.trim() === "" ? "定时任务" : title.trim();
  const head = name.length <= 80 ? name : `${name.slice(0, 79)}…`;
  return `${head} · ${stamp}`;
}

export interface DeliveryReceipt {
  scheduledAt: string;
  deliveredAt: string;
  messageId: string;
}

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

export type RunReason = "scheduled" | "manual-run";

export interface RunHistoryEntry {
  at: number;
  sessionId: string;
  sessionTitle?: string;
  messageId: string;
  reason: RunReason;
  execution?: ExecutionRecord;
  dedicatedSession?: true;
  archivedAt?: number;
}

export interface RunHistoryPage {
  entries: RunHistoryEntry[];
  dropped: number;
  limit: number;
  total: number;
}

export interface ModelRef {
  provider: string;
  model: string;
  providerName?: string;
  modelName?: string;
}

export interface TaskView {
  id: string;
  title: string;
  prompt: string;
  sessionId: string;
  sessionTitle?: string;
  workspaceId?: string;
  frequency: Frequency;
  scheduledAt: string;
  status: "active" | "inactive" | "paused";
  endsAt?: number;
  notify: boolean;
  agentPreset?: string;
  model?: ModelRef;
  taskKey?: string;
  builtin?: boolean;
  createdAt: number;
  sessionMode: SessionMode;
  nativeNewSession?: true;
  archiveNextDay: boolean;
  lastRunSessionId?: string;
  lastRunSessionTitle?: string;
  lastRunAt?: number;
  rotateError?: { at: number; message: string };
  lastDelivery?: DeliveryReceipt;
  lastExecution?: ExecutionRecord;
  runCount: number;
  historyTruncated?: boolean;
}

export interface TaskCreateRequest {
  title: string;
  prompt: string;
  frequency: Frequency;
  workspaceId?: string;
  sessionId?: string;
  endsAt?: number;
  notify?: boolean;
  agentPreset?: string;
  model?: ModelRef;
  builtin?: boolean;
  sessionMode?: SessionMode;
  archiveNextDay?: boolean;
  nativeNewSession?: true;
}

export interface TaskUpdateRequest {
  id: string;
  title?: string;
  prompt?: string;
  publishPresetPrompt?: boolean;
  publishPresetConfiguration?: boolean;
  workspacePath?: string;
  frequency?: Frequency;
  endsAt?: number | null;
  notify?: boolean;
  agentPreset?: string | null;
  model?: ModelRef | null;
  builtin?: boolean;
  archiveNextDay?: boolean;
  sessionMode?: SessionMode;
}

export interface TaskDeleteRequest {
  id: string;
}

export interface TaskRunRequest {
  id: string;
}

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

export interface TaskHistoryPage {
  records: DeliveryReceipt[];
  nextBefore?: string;
  earlierRecordsUnavailable?: boolean;
}

export interface RunHistoryRequest {
  id: string;
  limit?: number;
}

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
