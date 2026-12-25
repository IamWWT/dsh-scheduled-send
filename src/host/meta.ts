import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { RUN_HISTORY_LIMIT } from "../shared/constants.ts";
import type { ExecutionRecord, ModelRef, RunHistoryEntry, RunReason, SessionMode } from "../shared/types.ts";

export interface PendingSwap {
  newSessionId: string;
  messageId: string;
  at: number;
}

export interface TaskMeta {
  notify: boolean;
  taskKey?: string;
  endsAt?: number;
  workspaceId?: string;
  sessionTitle?: string;
  title?: string;
  agentPreset?: string;
  model?: ModelRef;
  builtin?: boolean;
  sessionMode?: SessionMode;
  archiveNextDay?: boolean;
  dedicatedTarget?: true;
  lastRunSessionId?: string;
  lastRunSessionTitle?: string;
  lastRunAt?: number;
  runSessionIds?: string[];
  rotatedFrom?: string;
  rotateError?: { at: number; message: string };
  rotateAttempts?: { messageId: string; count: number };
  pendingSwap?: PendingSwap;
  createdAt: number;
  lastExecution?: ExecutionRecord;
}

interface MetaFile {
  version: 1;
  tasks: Record<string, TaskMeta>;
  histories?: Record<string, RunHistoryRecord>;
}

export interface RunHistoryRecord {
  entries: RunHistoryEntry[];
  dropped: number;
}

export function newTaskKey(): string {
  return `tk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export class MetaStore {
  private readonly file: string;
  private data: MetaFile = { version: 1, tasks: {}, histories: {} };
  private readonly touched = new Map<string, number>();

  constructor(stateDir: string) {
    this.file = `${stateDir}/tasks-meta.json`;
    this.load();
  }

  private load(): void {
    try {
      if (!existsSync(this.file)) return;
      const raw = JSON.parse(readFileSync(this.file, "utf-8")) as Partial<MetaFile>;
      if (raw.version !== 1 || typeof raw.tasks !== "object" || raw.tasks === null) return;
      const tasks: Record<string, TaskMeta> = {};
      let assignedKey = false;
      for (const [id, value] of Object.entries(raw.tasks)) {
        if (typeof value !== "object" || value === null) continue;
        const v = value as Partial<TaskMeta>;
        const taskKey = typeof v.taskKey === "string" && v.taskKey !== "" ? v.taskKey : newTaskKey();
        if (typeof v.taskKey !== "string" || v.taskKey === "") assignedKey = true;
        tasks[id] = {
          notify: v.notify !== false,
          taskKey,
          ...(typeof v.endsAt === "number" && Number.isFinite(v.endsAt) ? { endsAt: v.endsAt } : {}),
          ...(typeof v.workspaceId === "string" && v.workspaceId !== "" ? { workspaceId: v.workspaceId } : {}),
          ...(typeof v.sessionTitle === "string" && v.sessionTitle !== "" ? { sessionTitle: v.sessionTitle } : {}),
          ...(typeof v.title === "string" && v.title !== "" ? { title: v.title } : {}),
          ...(typeof v.agentPreset === "string" && v.agentPreset !== "" ? { agentPreset: v.agentPreset } : {}),
          ...(isModelRef(v.model) ? { model: v.model } : {}),
          ...(v.builtin === true ? { builtin: true } : {}),
          ...(v.sessionMode === "per-run" ? { sessionMode: "per-run" as const } : v.sessionMode === "fixed" ? { sessionMode: "fixed" as const } : {}),
          ...(v.dedicatedTarget === true ? { dedicatedTarget: true as const } : {}),
          ...(typeof v.archiveNextDay === "boolean" ? { archiveNextDay: v.archiveNextDay } : {}),
          ...(typeof v.lastRunSessionId === "string" && v.lastRunSessionId !== "" ? { lastRunSessionId: v.lastRunSessionId } : {}),
          ...(typeof v.lastRunSessionTitle === "string" && v.lastRunSessionTitle !== "" ? { lastRunSessionTitle: v.lastRunSessionTitle } : {}),
          ...(typeof v.lastRunAt === "number" && Number.isFinite(v.lastRunAt) ? { lastRunAt: v.lastRunAt } : {}),
          ...(typeof v.rotatedFrom === "string" && v.rotatedFrom !== "" ? { rotatedFrom: v.rotatedFrom } : {}),
          ...(Array.isArray(v.runSessionIds)
            ? { runSessionIds: v.runSessionIds.filter((x): x is string => typeof x === "string" && x !== "").slice(0, 20) }
            : {}),
          ...(isRotateError(v.rotateError) ? { rotateError: v.rotateError } : {}),
          ...(isRotateAttempts(v.rotateAttempts) ? { rotateAttempts: v.rotateAttempts } : {}),
          ...(isPendingSwap(v.pendingSwap) ? { pendingSwap: v.pendingSwap } : {}),
          createdAt: typeof v.createdAt === "number" && Number.isFinite(v.createdAt) ? v.createdAt : Date.now(),
          ...(isExecutionRecord(v.lastExecution) ? { lastExecution: v.lastExecution } : {}),
        };
      }
      const histories: Record<string, RunHistoryRecord> = {};
      if (typeof raw.histories === "object" && raw.histories !== null) {
        for (const [key, value] of Object.entries(raw.histories)) {
          if (typeof key !== "string" || key === "") continue;
          const v = value as Partial<RunHistoryRecord> | undefined;
          const entries = Array.isArray(v?.entries)
            ? v.entries.filter(isRunHistoryEntry).sort((a, b) => b.at - a.at).slice(0, RUN_HISTORY_LIMIT)
            : [];
          const dropped = typeof v?.dropped === "number" && Number.isFinite(v.dropped) && v.dropped > 0
            ? Math.floor(v.dropped)
            : 0;
          if (entries.length > 0 || dropped > 0) histories[key] = { entries, dropped };
        }
      }
      this.data = { version: 1, tasks, histories };
      if (assignedKey) this.save();
    } catch {
      this.data = { version: 1, tasks: {}, histories: {} };
    }
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp-${process.pid}`;
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), "utf-8");
      renameSync(tmp, this.file);
    } catch (e) {
      console.warn(`[dsh-scheduled-send] 元数据写入失败：${String((e as Error)?.message ?? e)}`);
    }
  }

  get(id: string): TaskMeta | undefined {
    return this.data.tasks[id];
  }

  ensure(id: string, defaults: Partial<TaskMeta> = {}): TaskMeta {
    const existing = this.data.tasks[id];
    if (existing !== undefined) return existing;
    const created: TaskMeta = {
      notify: defaults.notify !== false,
      taskKey: defaults.taskKey ?? newTaskKey(),
      createdAt: defaults.createdAt ?? Date.now(),
      ...(defaults.endsAt === undefined ? {} : { endsAt: defaults.endsAt }),
      ...(defaults.workspaceId === undefined ? {} : { workspaceId: defaults.workspaceId }),
      ...(defaults.sessionTitle === undefined ? {} : { sessionTitle: defaults.sessionTitle }),
      ...(defaults.title === undefined ? {} : { title: defaults.title }),
      ...(defaults.agentPreset === undefined ? {} : { agentPreset: defaults.agentPreset }),
      ...(defaults.model === undefined ? {} : { model: defaults.model }),
      ...(defaults.builtin !== true ? {} : { builtin: true }),
      ...(defaults.sessionMode === undefined ? {} : { sessionMode: defaults.sessionMode }),
      ...(defaults.dedicatedTarget === true ? { dedicatedTarget: true as const } : {}),
      ...(defaults.archiveNextDay === undefined ? {} : { archiveNextDay: defaults.archiveNextDay }),
      ...(defaults.lastRunSessionId === undefined ? {} : { lastRunSessionId: defaults.lastRunSessionId }),
      ...(defaults.lastRunSessionTitle === undefined ? {} : { lastRunSessionTitle: defaults.lastRunSessionTitle }),
      ...(defaults.lastRunAt === undefined ? {} : { lastRunAt: defaults.lastRunAt }),
      ...(defaults.runSessionIds === undefined ? {} : { runSessionIds: defaults.runSessionIds }),
      ...(defaults.rotatedFrom === undefined ? {} : { rotatedFrom: defaults.rotatedFrom }),
      ...(defaults.rotateError === undefined ? {} : { rotateError: defaults.rotateError }),
      ...(defaults.rotateAttempts === undefined ? {} : { rotateAttempts: defaults.rotateAttempts }),
      ...(defaults.pendingSwap === undefined ? {} : { pendingSwap: defaults.pendingSwap }),
    };
    this.data.tasks[id] = created;
    this.touched.set(id, Date.now());
    return created;
  }

  flush(): void {
    this.save();
  }

  set(id: string, patch: Partial<TaskMeta>): TaskMeta {
    const current = this.ensure(id);
    const next: TaskMeta = {
      ...current,
      ...patch,
      notify: patch.notify ?? current.notify,
    };
    for (const key of Object.keys(patch) as Array<keyof TaskMeta>) {
      if (patch[key] === undefined) delete next[key];
    }
    this.data.tasks[id] = next;
    this.touched.set(id, Date.now());
    this.save();
    return next;
  }

  remove(id: string): void {
    if (this.data.tasks[id] === undefined) return;
    delete this.data.tasks[id];
    this.save();
  }

  ids(): string[] {
    return Object.keys(this.data.tasks);
  }

  historyOf(taskKey: string | undefined): RunHistoryRecord {
    if (taskKey === undefined) return { entries: [], dropped: 0 };
    const record = this.data.histories?.[taskKey];
    if (record === undefined) return { entries: [], dropped: 0 };
    return { entries: [...record.entries], dropped: record.dropped };
  }

  appendRun(taskKey: string, entry: RunHistoryEntry): boolean {
    const histories = this.data.histories ?? {};
    this.data.histories = histories;
    const record = histories[taskKey] ?? { entries: [], dropped: 0 };
    if (record.entries.some(x => x.messageId === entry.messageId)) return false;
    record.entries.unshift(entry);
    if (record.entries.length > RUN_HISTORY_LIMIT) {
      record.dropped += record.entries.length - RUN_HISTORY_LIMIT;
      record.entries.length = RUN_HISTORY_LIMIT;
    }
    histories[taskKey] = record;
    this.save();
    return true;
  }

  attachExecution(taskKey: string | undefined, sessionId: string, execution: ExecutionRecord): boolean {
    if (taskKey === undefined) return false;
    const record = this.data.histories?.[taskKey];
    if (record === undefined) return false;
    for (let i = record.entries.length - 1; i >= 0; i -= 1) {
      const item = record.entries[i];
      if (item.sessionId !== sessionId || item.execution !== undefined) continue;
      record.entries[i] = { ...item, execution };
      this.save();
      return true;
    }
    return false;
  }

  markArchived(taskKey: string, messageId: string, at: number): void {
    const row = this.data.histories?.[taskKey]?.entries.find(entry => entry.messageId === messageId);
    if (row === undefined || row.archivedAt !== undefined) return;
    row.archivedAt = at;
    this.save();
  }

  pruneHistories(liveKeys: ReadonlySet<string>): void {
    const histories = this.data.histories;
    if (histories === undefined) return;
    let changed = false;
    for (const key of Object.keys(histories)) {
      if (liveKeys.has(key)) continue;
      delete histories[key];
      changed = true;
    }
    if (changed) this.save();
  }

  reconcile(existingIds: ReadonlySet<string>, keep?: ReadonlySet<string>, snapshotAt?: number): void {
    let changed = false;
    for (const id of Object.keys(this.data.tasks)) {
      if (existingIds.has(id)) continue;
      if (keep?.has(id) === true) continue;
      if (snapshotAt !== undefined && (this.touched.get(id) ?? 0) >= snapshotAt) continue;
      delete this.data.tasks[id];
      changed = true;
    }
    if (changed) this.save();
  }
}

function isRunHistoryEntry(value: unknown): value is RunHistoryEntry {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<RunHistoryEntry>;
  if (typeof v.at !== "number" || !Number.isFinite(v.at)) return false;
  if (typeof v.sessionId !== "string" || v.sessionId === "") return false;
  if (typeof v.messageId !== "string" || v.messageId === "") return false;
  const reason: RunReason | undefined = v.reason === "scheduled" ? "scheduled" : v.reason === "manual-run" ? "manual-run" : undefined;
  if (reason === undefined) return false;
  if (v.sessionTitle !== undefined && typeof v.sessionTitle !== "string") return false;
  if (v.execution !== undefined && !isExecutionRecord(v.execution)) return false;
  return true;
}

function isRotateError(value: unknown): value is { at: number; message: string } {  if (typeof value !== "object" || value === null) return false;
  const v = value as { at?: unknown; message?: unknown };
  return typeof v.at === "number" && Number.isFinite(v.at) && typeof v.message === "string" && v.message !== "";
}

function isRotateAttempts(value: unknown): value is { messageId: string; count: number } {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { messageId?: unknown; count?: unknown };
  return typeof v.messageId === "string" && typeof v.count === "number" && Number.isFinite(v.count);
}

function isPendingSwap(value: unknown): value is PendingSwap {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { newSessionId?: unknown; messageId?: unknown; at?: unknown };
  return typeof v.newSessionId === "string" && v.newSessionId !== ""
    && typeof v.messageId === "string"
    && typeof v.at === "number" && Number.isFinite(v.at);
}

function isExecutionRecord(value: unknown): value is ExecutionRecord {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<ExecutionRecord>;
  return typeof v.status === "string"
    && typeof v.at === "number"
    && typeof v.durationMs === "number";
}

function isModelRef(value: unknown): value is ModelRef {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Partial<ModelRef>;
  return typeof v.provider === "string" && v.provider !== ""
    && typeof v.model === "string" && v.model !== "";
}
