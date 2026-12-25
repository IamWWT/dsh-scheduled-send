type SessionId = string;
type WorkspaceId = string;

interface DeliveryReceiptLike {
  scheduledAt: string;
  deliveredAt: string;
  messageId: unknown;
  targetSessionId?: SessionId;
}

interface ScheduleRecordLike {
  id: string;
  kind: string;
  title: string;
  prompt: string;
  scheduledAt: string;
  updatedAt?: string;
  [key: string]: unknown;
}

interface ScheduleTargetLike {
  kind: "session" | "new_once" | "new";
  sessionId?: SessionId;
  create?: { workspaceId?: string; cwd?: string; agentPreset?: string };
}

interface ScheduleCatalogEntryLike extends ScheduleRecordLike {
  sessionId: SessionId;
  status: "active" | "inactive";
  target?: ScheduleTargetLike;
  lastDelivery?: DeliveryReceiptLike;
  executionActive?: true;
}

type ScheduleTimingLike =
  | { kind: "after"; after_seconds: number }
  | { kind: "at"; at: string }
  | { kind: "every"; every_seconds: number }
  | { kind: "daily"; daily: { time: string; time_zone: string } }
  | { kind: "weekly"; weekly: { time: string; time_zone: string; weekdays: number[] } }
  | { kind: "cron"; cron: { expression: string; time_zone: string } }
  | { kind: "rrule"; rrule: string };

interface ScheduleCreateRequestLike {
  title: string;
  prompt: string;
  timing: ScheduleTimingLike;
  target?: ScheduleTargetLike;
}

type ScheduleEditRequestLike =
  | {
    id: string;
    action: "update";
    patch: { title?: string; prompt?: string; timing?: ScheduleTimingLike; active?: boolean; target?: ScheduleTargetLike };
    expectedUpdatedAt?: string | null;
  }
  | { id: string; action: "delete"; expectedUpdatedAt?: string | null };

type ScheduleEditResultLike =
  | ScheduleCatalogEntryLike
  | { id: string; deleted: true }
  | { id: string; deleted: false; code: string }
  | { id: string; code: "schedule_not_found" | "schedule_conflict" };

type ScheduleDeleteInactiveResultLike = { deleted: number };
type ScheduleDeliveryHistoryRequestLike = {
  id: string;
  limit: number;
  before?: string;
  sessionId?: SessionId;
};
type ScheduleDeliveryHistoryResultLike =
  | { records: DeliveryReceiptLike[]; nextBefore?: string; earlierRecordsUnavailable?: boolean }
  | { code: string; message?: string };

function normalizeEntry(raw: ScheduleCatalogEntryLike): ScheduleCatalogEntryLike {
  const target = raw.target;
  const fromTarget = target !== undefined && target.kind !== "new" ? target.sessionId : undefined;
  const sessionId = typeof raw.sessionId === "string" && raw.sessionId !== ""
    ? raw.sessionId
    : (fromTarget ?? ("" as SessionId));
  return { ...raw, sessionId, status: String(raw.status) === "active" ? "active" : "inactive" };
}
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { MetaStore, newTaskKey, type TaskMeta } from "./meta.ts";
import { ProtectionStore, recurring } from "./protection.ts";
import {
  EXECUTION_SUMMARY_MAX,
  MAX_VALIDITY_DAYS,
  RUN_HISTORY_LIMIT,
  RUN_HISTORY_PAGE,
} from "../shared/constants.ts";
import { perRunSessionTitle, sessionModeFor } from "../shared/types.ts";
import type {
  DeliveryReceipt,
  ExecutionRecord,
  ExecutionStatus,
  Frequency,
  ModelRef,
  RunHistoryEntry,
  RunHistoryPage,
  RunHistoryRequest,
  SessionMode,
  TaskCreateRequest,
  TaskHistoryPage,
  TaskHistoryRequest,
  TaskUpdateRequest,
  TaskView,
} from "../shared/types.ts";

interface ScheduleServiceLike {
  catalog(): Promise<ScheduleCatalogEntryLike[]>;
  create(request: ScheduleCreateRequestLike, actorSessionId?: SessionId, signal?: AbortSignal): Promise<ScheduleCatalogEntryLike>;
  edit(request: ScheduleEditRequestLike, actorSessionId?: SessionId, signal?: AbortSignal): Promise<ScheduleEditResultLike>;
  deleteInactive(): Promise<ScheduleDeleteInactiveResultLike>;
  history(request: ScheduleDeliveryHistoryRequestLike): Promise<ScheduleDeliveryHistoryResultLike>;
  run?(request: { id: string }): Promise<ScheduleCatalogEntryLike | { code: string }>;
}

interface SessionControllerLike {
  create(request: { workspaceId?: WorkspaceId; sessionId?: SessionId; agentPreset?: string }): Promise<{ sessionId: SessionId; agentPreset?: string }>;
  rename(request: { sessionId: SessionId; title: string }): Promise<unknown>;
  selectModel?(request: { sessionId: SessionId; provider: string; model: string; reasoningEffort?: string }): Promise<unknown>;
  prompt(
    request: { requestId: string; sessionId: SessionId; mode: "queue" | "steer"; content: Array<{ type: "text"; text: string }> },
    signal: AbortSignal,
  ): Promise<unknown>;
}

interface HostSessionLike {
  id?: string;
  header?: { title?: string; cwd?: string };
}

interface WorkspaceEntityLike {
  readonly id: WorkspaceId;
  readonly defaultEnvironmentId: string;
  readonly sessionIds: readonly string[];
  attachSession(sessionId: SessionId): Promise<void>;
  detachSession(sessionId: SessionId): Promise<void>;
}

interface BridgeCtx {
  workspaceRegistry?: {
    list(): WorkspaceEntityLike[];
    get?: (id: WorkspaceId) => WorkspaceEntityLike | undefined;
    create?: (path: string) => Promise<{ id: string }>;
    environments?: { mainDirectory(id: string): string };
    readonly archivedSessionIds: readonly string[];
    readonly pinnedSessionIds?: readonly string[];
    archiveSession?(sessionId: SessionId): Promise<void>;
  };
  schedule: ScheduleServiceLike;
  sessionController: SessionControllerLike;
  sessions?: { get?: (id: SessionId) => HostSessionLike | undefined };
  on: (event: string, listener: (...args: never[]) => void, options?: { global?: boolean }) => () => void;
  logger?: { warn?: (message: string) => void; info?: (message: string) => void };
}

interface PendingExecution {
  turn?: number;
  taskIds: Set<string>;
  startedAt: number;
}

interface ManualPending {
  taskKey: string;
  taskId: string;
  at: number;
  title?: string;
  messageId: string;
  rotate: boolean;
}

const MAX_ROTATE_ATTEMPTS = 2;

export interface ExecutionUpdate {
  taskIds: string[];
  sessionId: string;
  status: ExecutionStatus;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  summary?: string;
  error?: string;
}

export class ScheduleBridge {
  private readonly meta: MetaStore;
  private readonly protection: ProtectionStore;
  private protectionWarnings: string[] = [];
  private resetChain: Promise<unknown> = Promise.resolve();
  private readonly ctx: BridgeCtx;
  private readonly version: string;
  private catalogCache: ScheduleCatalogEntryLike[] = [];
  private readonly validityTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly pending = new Map<string, PendingExecution>();
  private readonly currentTurn = new Map<string, number>();
  private readonly turnStartedAt = new Map<string, number>();
  private readonly lastAssistantText = new Map<string, string>();
  private readonly disposers: Array<() => void> = [];
  private refreshChain: Promise<void> = Promise.resolve();
  private stopped = false;
  private archiveTimer: ReturnType<typeof setInterval> | undefined;
  private archiving = false;
  private readonly rotating = new Set<string>();
  private readonly rotatedTo = new Map<string, string>();
  private readonly orphanExecutions: Array<{ sessionId: string; execution: ExecutionRecord }> = [];
  private readonly manualPending = new Map<string, ManualPending>();
  private readonly manualRunning = new Map<string, string>();
  private readonly manualRotating = new Set<string>();
  private stubSeatsReleased = false;

  constructor(ctx: unknown, stateDir: string, version: string) {
    this.ctx = ctx as BridgeCtx;
    this.meta = new MetaStore(stateDir);
    this.protection = new ProtectionStore(stateDir);
    this.version = version;
  }

  start(): void {
    if (this.stopped) return;
    try {
      const offEvent = this.ctx.on("session/event", ((session: unknown, event: unknown) => {
        this.onSessionEvent(session, event);
      }) as never, { global: true });
      this.disposers.push(offEvent);
    } catch (e) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 无法监听 session/event：${String((e as Error)?.message ?? e)}`);
    }
    try {
      const offChanged = this.ctx.on("schedule/changed", (() => { void this.refresh().catch(()=>{}); }) as never, { global: true });
      this.disposers.push(offChanged);
    } catch {
    }
    void this.refresh().then(() => this.archiveCompletedRuns()).catch(()=>{});
    this.archiveTimer ??= setInterval(() => { void this.archiveCompletedRuns(); }, 60_000);
    this.archiveTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.archiveTimer);
    for (const off of this.disposers.splice(0)) {
      try { off(); } catch {}
    }
    for (const timer of this.validityTimers.values()) clearTimeout(timer);
    this.validityTimers.clear();
  }

  refresh(): Promise<void> {
    const run=this.refreshChain.then(() => this.doRefresh());
    this.refreshChain = run.catch((e: unknown) => {
        this.ctx.logger?.warn?.(`[dsh-scheduled-send] 刷新任务失败：${String((e as Error)?.message ?? e)}`);
      });
    return run;
  }

  private async doRefresh(): Promise<void> {
    if (this.stopped) return;
    const snapshotAt = Date.now();
    let entries = (await this.ctx.schedule.catalog()).map(normalizeEntry);
    for(const baseline of this.protection.data.defaults){
      if(!baseline.pausedTask)continue;
      if(this.protection.data.moves[baseline.taskId]){
        const task=baseline.pausedTask,workspaceId=this.workspaceFor(task);
        if(!workspaceId)throw new Error(`「${task.title}」恢复任务的工作区不可用，配置已保留`);
        const resumed=await this.createOfficial(this.requestOf(task,workspaceId),baseline.taskId);
        this.carryTaskKey(resumed.id, task.taskKey);
        delete baseline.pausedTask;
        this.protection.rebind(baseline.taskId,resumed.id);
        continue;
      }
      const armed=entries.find(x=>x.id===baseline.taskId);
      if(armed)await this.deleteTask(armed.id, armed.updatedAt);
      this.protection.forget(baseline.taskId);
    }
    entries=(await this.ctx.schedule.catalog()).map(normalizeEntry);
    const idsBefore = new Set(entries.map(x=>x.id));
    const archived = new Set(this.ctx.workspaceRegistry?.archivedSessionIds ?? []);
    this.protectionWarnings=[];
    for(const task of Object.values(this.protection.data.recurring)) {
      if(idsBefore.has(task.id))continue;
      if(task.nativeNewSession){this.protection.forget(task.id);continue;}
      if(task.endsAt!==undefined && task.endsAt<=Date.now()){this.protection.forget(task.id);continue;}
      if(!archived.has(task.sessionId)){this.protection.forget(task.id);continue;}
      try {
        const workspaceId=this.workspaceFor(task);
        if(!workspaceId)throw new Error('原工作区不可用，请恢复工作区后重试');
        const restored=await this.createOfficial(this.requestOf(task,workspaceId),task.id);
        this.meta.set(restored.id,{createdAt:task.createdAt,...(task.lastExecution?{lastExecution:task.lastExecution}:{})});
        this.carryTaskKey(restored.id, task.taskKey);
        this.protection.rebind(task.id,restored.id);
      }catch(error){
        const warning=`周期任务「${task.title}」归档迁移失败，配置已保留：${String((error as Error)?.message??error)}`;
        this.protectionWarnings.push(warning);this.ctx.logger?.warn?.(warning);
      }
    }
    entries=(await this.ctx.schedule.catalog()).map(normalizeEntry);
    this.recordDeliveries(entries);
    if (await this.completePendingSwaps(entries)) entries = (await this.ctx.schedule.catalog()).map(normalizeEntry);
    if (await this.rotatePerRun(entries)) entries = (await this.ctx.schedule.catalog()).map(normalizeEntry);
    this.catalogCache = entries;
    const ids = new Set(entries.map(entry => entry.id));
    this.meta.reconcile(ids, this.keptMetaIds(), snapshotAt);
    let changed = false;
    for (const entry of entries) {
      const before = this.meta.get(entry.id);
      const meta = this.meta.ensure(entry.id, { title: entry.title });
      if (before === undefined || before.title !== entry.title) changed = true;
      else if (meta.title !== entry.title) {
        meta.title = entry.title;
        changed = true;
      }
      if (meta.taskKey === undefined || meta.taskKey === "") {
        meta.taskKey = newTaskKey();
        changed = true;
      }
    }
    if (changed) this.meta.flush();
    this.meta.pruneHistories(this.liveTaskKeys());
    if (!this.stubSeatsReleased) {
      this.stubSeatsReleased = true;
      await this.releaseStubSeats(entries);
    }
    this.protection.capture(entries.map(entry=>{
      const view=this.toView(entry),workspaceId=this.workspaceFor(view);
      return {...view,...(workspaceId?{workspaceId}:{})};
    }));
    this.armValidity();
  }

  async list(): Promise<TaskView[]> {
    await this.refresh();
    return [...this.catalogCache.map(entry => this.toView(entry)),...this.protection.data.defaults.flatMap(x=>x.pausedTask?[{...x.pausedTask,id:x.taskId,status:'paused' as const}]:[])];
  }

  async health(): Promise<{ scheduleService: boolean; active: number; total: number }> {
    try {
      await this.refresh();
      return {
        scheduleService: true,
        active: this.catalogCache.filter(entry => entry.status === "active").length,
        total: this.catalogCache.length,
      };
    } catch {
      return { scheduleService: false, active: 0, total: 0 };
    }
  }

  async create(input: TaskCreateRequest): Promise<TaskView> {
    const entry=await this.createOfficial(input);
    await this.refresh();
    return this.toView(this.catalogCache.find(x=>x.id===entry.id)??entry);
  }

  private async createOfficial(input: TaskCreateRequest,moveFrom?:string): Promise<ScheduleCatalogEntryLike> {
    const title = input.title.trim();
    const prompt = input.prompt.trim();
    if (title === "") throw new Error("任务名称不能为空");
    if (prompt === "") throw new Error("提示词不能为空");
    if (input.workspaceId !== undefined && input.sessionId !== undefined) {
      throw new Error("workspaceId 与 sessionId 只能选一个");
    }
    const endsAt = normalizeEndsAt(input.endsAt, input.frequency);
    const sessionMode = sessionModeFor(input);
    const useNativeTarget = input.nativeNewSession === true && recurring(input);
    const nativeWorkspace = useNativeTarget
      ? this.ctx.workspaceRegistry?.list().find(row => row.id === input.workspaceId)
      : undefined;
    if (useNativeTarget && nativeWorkspace === undefined) throw new Error("无法确定新会话任务的工作区");
    const pending=moveFrom?this.protection.data.moves[moveFrom]:undefined;
    const reuse=pending && !this.ctx.workspaceRegistry?.archivedSessionIds.includes(pending);
    const target = nativeWorkspace !== undefined ? { sessionId: "", workspaceId: nativeWorkspace.id, sessionTitle: undefined } : reuse?{sessionId:pending,workspaceId:input.workspaceId,sessionTitle:title}:await this.resolveTarget(input);
    if(moveFrom && !useNativeTarget){this.protection.data.moves[moveFrom]=target.sessionId;this.protection.save();}
    if (input.model !== undefined && !useNativeTarget) await this.applyModel(target.sessionId, input.model);
    const committed=moveFrom&&!useNativeTarget?((await this.ctx.schedule.catalog()).map(normalizeEntry)).find(x=>x.sessionId===target.sessionId && x.title===title && x.prompt===prompt):undefined;
    const record = committed??normalizeEntry(await this.ctx.schedule.create({
      title,
      prompt,
      timing: toTiming(input.frequency),
      target: nativeWorkspace === undefined ? { kind: "session", sessionId: target.sessionId } : {
        kind: "new", create: { workspaceId: nativeWorkspace.id, ...(input.agentPreset ? { agentPreset: input.agentPreset } : {}) },
      },
    }));
    this.meta.set(record.id, {
      notify: input.notify !== false,
      createdAt: Date.now(),
      title: record.title,
      taskKey: newTaskKey(),
      ...(target.workspaceId === undefined ? {} : { workspaceId: target.workspaceId }),
      ...(target.sessionTitle === undefined ? {} : { sessionTitle: target.sessionTitle }),
      ...(endsAt === undefined ? {} : { endsAt }),
      ...(input.agentPreset === undefined || input.agentPreset === "" ? {} : { agentPreset: input.agentPreset }),
      ...(input.model === undefined ? {} : { model: input.model }),
      ...(input.builtin === true ? { builtin: true } : {}),
      sessionMode: useNativeTarget ? "per-run" : sessionMode,
      archiveNextDay: input.archiveNextDay !== false,
      ...(input.sessionId === undefined && !useNativeTarget ? { dedicatedTarget: true as const } : {}),
    });
    return {
      ...record,
      sessionId: target.sessionId,
      status: "active",
    } as ScheduleCatalogEntryLike;
  }

  async update(input: TaskUpdateRequest): Promise<TaskView> {
    const entry = await this.findEntry(input.id);
    if (entry === undefined) throw new Error(`任务 ${input.id} 不存在`);
    if (entry.status !== "active") throw new Error("已结束的任务不可编辑");
    const currentMeta = this.meta.ensure(entry.id, { title: entry.title });
    const title = input.title?.trim();
    const prompt = input.prompt?.trim();
    if (title !== undefined && title === "") throw new Error("任务名称不能为空");
    if (prompt !== undefined && prompt === "") throw new Error("提示词不能为空");
    const publishing = input.publishPresetPrompt === true || input.publishPresetConfiguration === true;
    const baseline = publishing
      ? this.protection.data.defaults.find(item => item.taskId === entry.id)
      : undefined;
    if (publishing && (!baseline || currentMeta.builtin !== true || !prompt)) {
      throw new Error("只有已登记基线的预置任务可发布新版默认提示词。");
    }
    const nativeTarget = entry.target?.kind === "new" ? entry.target : undefined;
    const nextFrequency = input.frequency ?? frequencyOf(entry);
    if (input.sessionMode === "per-run" && !recurring({ frequency: nextFrequency })) {
      throw new Error("单次任务不支持「每次执行新建会话」");
    }
    const keepNative = nativeTarget !== undefined && input.sessionMode !== "fixed" && recurring({ frequency: nextFrequency });
    let requestedWorkspace: { id: string; path: string } | undefined;
    let replacement: Awaited<ReturnType<ScheduleBridge["resolveTarget"]>> | undefined;
    if (input.workspacePath !== undefined) {
      if (!isAbsolute(input.workspacePath)) {
        throw new Error("工作区路径必须是绝对路径。");
      }
      const cwd = await realpath(input.workspacePath);
      const registry = this.ctx.workspaceRegistry;
      if (!registry?.create || !(await stat(cwd)).isDirectory()) throw new Error("预置任务工作目录无法登记。");
      const workspace = registry.list().find(row => this.workspacePathOf(row) === cwd) ?? await registry.create(cwd);
      requestedWorkspace = { id: workspace.id, path: cwd };
      const currentCwd = this.ctx.sessions?.get?.(entry.sessionId)?.header?.cwd;
      if (nativeTarget === undefined && (this.workspaceFor(this.toView(entry)) !== workspace.id || (currentCwd !== undefined && currentCwd !== cwd))) {
        replacement = await this.resolveTarget({
          title: title ?? entry.title, prompt: prompt ?? entry.prompt,
          frequency: frequencyOf(entry), workspaceId: workspace.id,
          agentPreset: currentMeta.agentPreset, sessionMode: input.sessionMode ?? currentMeta.sessionMode,
        });
        const model = input.model === undefined ? currentMeta.model : input.model;
        if (model) await this.applyModel(replacement.sessionId, model);
      }
    }
    if (nativeTarget !== undefined && !keepNative) {
      const workspaceId = requestedWorkspace?.id ?? this.workspaceFor(this.toView(entry));
      if (workspaceId === undefined) throw new Error("切换到固定会话需要选择工作区");
      replacement = await this.resolveTarget({
        title: title ?? entry.title, prompt: prompt ?? entry.prompt, frequency: nextFrequency, workspaceId,
        agentPreset: input.agentPreset === undefined ? (nativeTarget.create?.agentPreset ?? currentMeta.agentPreset) : input.agentPreset ?? undefined,
        sessionMode: "fixed",
      });
      const model = input.model === undefined ? currentMeta.model : input.model;
      if (model) await this.applyModel(replacement.sessionId, model);
    }
    const preset = input.agentPreset === undefined ? nativeTarget?.create?.agentPreset : input.agentPreset ?? undefined;
    const wantedWorkspaceId = requestedWorkspace?.id ?? (input.workspacePath === undefined ? nativeTarget?.create?.workspaceId : undefined);
    const nativeCwd = nativeTarget?.create?.cwd;
    const cwdChanged = wantedWorkspaceId !== undefined
      ? wantedWorkspaceId !== nativeTarget?.create?.workspaceId
      : nativeCwd !== undefined && requestedWorkspace !== undefined && requestedWorkspace.path !== nativeCwd;
    const changedNativeTarget: ScheduleTargetLike | undefined =
      keepNative && (cwdChanged || preset !== nativeTarget?.create?.agentPreset)
        ? {
          kind: "new",
          create: {
            ...(wantedWorkspaceId !== undefined ? { workspaceId: wantedWorkspaceId } : nativeCwd !== undefined ? { cwd: nativeCwd } : {}),
            ...(preset ? { agentPreset: preset } : {}),
          },
        }
        : undefined;
    const change = input.frequency === undefined
      ? undefined
      : toTimingChange(input.frequency);
    if (title !== undefined || prompt !== undefined || change !== undefined || replacement !== undefined || changedNativeTarget !== undefined) {
      const patch: { title?: string; prompt?: string; timing?: ScheduleTimingLike; target?: ScheduleTargetLike } = {
        ...(replacement ? { target: { kind: "session" as const, sessionId: replacement.sessionId } } : {}),
        ...(changedNativeTarget === undefined ? {} : { target: changedNativeTarget }),
        ...(title === undefined ? {} : { title }),
        ...(prompt === undefined ? {} : { prompt }),
        ...(change === undefined ? {} : { timing: change }),
      };
      const result = await this.ctx.schedule.edit({
        id: entry.id,
        action: "update",
        patch,
        ...(entry.updatedAt === undefined ? {} : { expectedUpdatedAt: entry.updatedAt }),
      });
      if ("code" in result) {
        throw new Error(`官方 Schedule 拒绝更新：${String((result as { code: string }).code)}`);
      }
    }
    if (input.endsAt !== undefined) {
      currentMeta.endsAt = input.endsAt === null ? undefined : normalizeEndsAt(input.endsAt, nextFrequency);
      if (input.endsAt === null) delete currentMeta.endsAt;
    }
    if (input.notify !== undefined) currentMeta.notify = input.notify;
    if (typeof input.archiveNextDay === "boolean") currentMeta.archiveNextDay = input.archiveNextDay;
    if (requestedWorkspace !== undefined) currentMeta.workspaceId = requestedWorkspace.id;
    if (input.agentPreset !== undefined) {
      if (input.agentPreset === null || input.agentPreset.trim() === "") delete currentMeta.agentPreset;
      else currentMeta.agentPreset = input.agentPreset.trim();
    }
    if (input.builtin !== undefined) {
      if (input.builtin) currentMeta.builtin = true;
      else delete currentMeta.builtin;
    }
    if (input.sessionMode !== undefined) {
      const mode: SessionMode = input.sessionMode;
      if (mode === "per-run") {
        currentMeta.sessionMode = "per-run";
      } else currentMeta.sessionMode = "fixed";
      delete currentMeta.rotateError;
    }
    if (replacement) {
      currentMeta.dedicatedTarget = true;
      currentMeta.workspaceId = replacement.workspaceId;
      currentMeta.sessionTitle = replacement.sessionTitle;
    }
    if (input.model !== undefined && !keepNative) {
      if (input.model === null) delete currentMeta.model;
      else {
        if (!replacement) await this.applyModel(entry.sessionId as SessionId, input.model);
        currentMeta.model = input.model;
      }
    }
    currentMeta.title = (title ?? entry.title);
    this.meta.flush();
    await this.refresh();
    if (baseline && prompt !== undefined) {
      baseline.task = { ...baseline.task, prompt };
      if (input.publishPresetConfiguration === true) {
        baseline.task.workspaceId = currentMeta.workspaceId;
        baseline.task.model = currentMeta.model;
      }
      this.protection.save();
    }
    const updated = this.catalogCache.find(x => x.id === entry.id) ?? this.catalogCache.find(x => x.id === this.rotatedTo.get(entry.id));
    return this.toView(updated ?? entry);
  }

  private async deleteTask(id: string, expectedUpdatedAt?: string, actorSessionId?: SessionId): Promise<{ deleted: boolean; code?: string }> {
    const result = await this.ctx.schedule.edit({
      id,
      action: "delete",
      ...(expectedUpdatedAt === undefined ? {} : { expectedUpdatedAt }),
    }, actorSessionId);
    if ("deleted" in result) {
      return result.deleted === true ? { deleted: true } : { deleted: false, code: String((result as { code?: string }).code ?? "schedule_not_found") };
    }
    return { deleted: false, code: String((result as { code?: string }).code ?? "schedule_not_found") };
  }

  async delete(id: string): Promise<void> {
    const paused=this.protection.data.defaults.find(x=>x.taskId===id&&x.pausedTask);
    if(paused){delete paused.pausedTask;this.protection.save();}
    const entry = await this.findEntry(id);
    if (entry === undefined) {
      this.meta.remove(id);
      this.protection.forget(id);
      return;
    }
    await this.deleteTask(entry.id, entry.updatedAt);
    this.protection.forget(entry.id);
    this.meta.remove(entry.id);
    if (entry.id !== id) {
      this.protection.forget(id);
      this.meta.remove(id);
    }
    await this.refresh();
  }

  defaults(): {defaults: Array<{key:string; title:string; taskId:string; definition:TaskCreateRequest}>; warnings:string[]} {
    return {defaults:this.protection.data.defaults.map(x=>({key:x.key,title:x.task.title,taskId:x.taskId,definition:this.requestOf(x.task,this.workspaceFor(x.task))})),warnings:[...this.protectionWarnings]};
  }

  restoreDefaults(): Promise<{restored:number}> {
    const run=this.resetChain.then(async()=>{
      await this.refresh();
      if(this.protection.data.defaults.length===0)throw new Error('尚未登记预置基线，请先由集成方创建 builtin 任务');
      this.protection.backup(this.catalogCache.map(x=>this.toView(x)));
      let restored=0;
      const seenTitles=new Set<string>();
      for(const baseline of this.protection.data.defaults){
        if(seenTitles.has(baseline.task.title))continue;
        seenTitles.add(baseline.task.title);
        const task=baseline.task,existing=this.catalogCache.find(x=>x.id===baseline.taskId);
        if(baseline.pausedTask){
          baseline.pausedTask={...task,id:baseline.taskId,status:'paused'};this.protection.save();
        }else if(existing?.status==='active'){
          await this.update({id:existing.id,title:task.title,prompt:task.prompt,frequency:task.frequency,endsAt:task.endsAt??null,notify:task.notify,builtin:true,model:task.model??null});
        }else{
          const workspaceId=this.workspaceFor(task);
          if(!workspaceId)throw new Error(`「${task.title}」原工作区不可用`);
          const entry=await this.createOfficial(this.requestOf(task,workspaceId),baseline.taskId);
          this.carryTaskKey(entry.id, task.taskKey);
          this.protection.rebind(baseline.taskId,entry.id);
          await this.refresh();
        }
        restored++;
      }
      return{restored};
    });
    this.resetChain=run.catch(()=>{});return run;
  }

  async pause(id: string): Promise<void> {
    await this.refresh();
    const baseline=this.protection.data.defaults.find(x=>x.taskId===id);
    if(!baseline)throw new Error('仅预置任务支持暂停');
    if(baseline.pausedTask)return;
    const entry=this.catalogCache.find(x=>x.id===id);
    if(!entry)throw new Error('任务已不存在，请先恢复默认配置');
    const snapshot=this.toView(entry);
    baseline.pausedTask={...snapshot,...(this.workspaceFor(snapshot)?{workspaceId:this.workspaceFor(snapshot)}:{})};
    this.protection.forget(id);this.protection.save();
    await this.deleteTask(entry.id, entry.updatedAt);
    await this.refresh();
  }

  resume(id: string): Promise<void> {
    const run=this.resetChain.then(async()=>{
      const baseline=this.protection.data.defaults.find(x=>x.taskId===id);
      if(!baseline?.pausedTask)return;
      const task=baseline.pausedTask,workspaceId=this.workspaceFor(task);
      if(!workspaceId)throw new Error('原工作区不可用，任务仍保持暂停');
      const entry=await this.createOfficial(this.requestOf(task,workspaceId),id);
      this.carryTaskKey(entry.id, task.taskKey);
      delete baseline.pausedTask;
      this.protection.rebind(id,entry.id);
      await this.refresh();
    });
    this.resetChain=run.catch(()=>{});return run;
  }

  private workspaceFor(task: Pick<TaskView,'workspaceId'|'sessionId'>): string|undefined {
    const registry=this.ctx.workspaceRegistry;
    if(!registry)return task.workspaceId;
    const rows=registry.list();
    if(task.workspaceId && rows.some(x=>x.id===task.workspaceId))return task.workspaceId;
    return rows.find(x=>x.sessionIds.includes(task.sessionId))?.id;
  }

  private workspacePathOf(row: WorkspaceEntityLike): string | undefined {
    try {
      return this.ctx.workspaceRegistry?.environments?.mainDirectory(row.defaultEnvironmentId);
    } catch {
      return undefined;
    }
  }

  private workspaceIdOfDirectory(path: string): string | undefined {
    return this.ctx.workspaceRegistry?.list().find(row => this.workspacePathOf(row) === path)?.id;
  }

  private requestOf(task: TaskView, workspaceId?:string): TaskCreateRequest {
    return {title:task.title,prompt:task.prompt,frequency:task.frequency,...(workspaceId?{workspaceId}:{}),notify:task.notify,...(task.endsAt!==undefined?{endsAt:task.endsAt}:{}),...(task.agentPreset?{agentPreset:task.agentPreset}:{}),...(task.model?{model:task.model}:{}),...(task.builtin?{builtin:true}:{}),sessionMode:task.sessionMode??'fixed',archiveNextDay:task.archiveNextDay,...(task.nativeNewSession?{nativeNewSession:true as const}:{})};
  }

  async deleteInactive(): Promise<number> {
    const result = await this.ctx.schedule.deleteInactive();
    await this.refresh();
    return result.deleted;
  }

  async runNow(id: string): Promise<void> {
    const entry = await this.findEntry(id);
    if (entry === undefined) throw new Error(`任务 ${id} 不存在`);
    if (entry.status !== "active") throw new Error("已结束的任务不可执行");
    if (entry.target?.kind === "new") {
      if (this.ctx.schedule.run === undefined) throw new Error("宿主未提供官方立即执行");
      const result = await this.ctx.schedule.run({ id: entry.id });
      if (typeof result.code === "string") {
        throw new Error(result.code === "schedule_execution_pending" ? "任务仍在执行或处于投递冷却期" : result.code);
      }
      await this.refresh();
      return;
    }
    const meta = this.meta.ensure(entry.id, { title: entry.title });
    if (meta.taskKey === undefined || meta.taskKey === "") {
      meta.taskKey = newTaskKey();
      this.meta.set(entry.id, { taskKey: meta.taskKey });
    }
    const manualKey = meta.taskKey;
    if (this.manualRunning.has(manualKey) || this.manualRotating.has(manualKey)) {
      throw new Error("该任务上一次手动执行尚未结束，请稍后再试");
    }
    if (this.manualPending.has(String(entry.sessionId))) {
      throw new Error("该会话已有手动执行在运行，请稍后再试");
    }
    const requestId = `scheduled-send-${Date.now().toString(36)}-${entry.id.slice(-6)}`;
    const manualRecord: RunHistoryEntry = {
      at: Date.now(),
      sessionId: String(entry.sessionId),
      ...(meta.sessionTitle === undefined ? {} : { sessionTitle: meta.sessionTitle }),
      messageId: `manual:${requestId}`,
      reason: "manual-run",
      ...(meta.sessionMode === "per-run" && meta.dedicatedTarget === true && isRecurringRecord(entry) ? { dedicatedSession: true as const } : {}),
    };
    const rotate = this.meta.get(entry.id)?.sessionMode === "per-run" && isRecurringRecord(entry);
    this.manualRunning.set(manualKey, String(entry.sessionId));
    try {
      await this.ctx.sessionController.prompt({
        requestId,
        sessionId: entry.sessionId,
        mode: "queue",
        content: [{ type: "text", text: entry.prompt }],
      }, new AbortController().signal);
      this.appendRunSafe(`记录「${entry.title}」的手动执行历史`, manualKey, manualRecord);
      this.manualPending.set(String(entry.sessionId), {
        taskKey: manualKey,
        taskId: entry.id,
        at: manualRecord.at,
        ...(meta.title === undefined ? {} : { title: meta.title }),
        messageId: manualRecord.messageId,
        rotate,
      });
    } catch (error) {
      this.manualRunning.delete(manualKey);
      throw error;
    }
  }

  async history(request: TaskHistoryRequest): Promise<TaskHistoryPage> {
    const limit = Math.min(100, Math.max(1, Math.trunc(request.limit ?? 20)));
    const result = await this.ctx.schedule.history({
      id: request.id,
      limit,
      ...(request.before === undefined ? {} : { before: String(request.before) }),
    });
    if ("records" in result) {
      return {
        records: result.records.map(receiptOf),
        ...(result.nextBefore === undefined ? {} : { nextBefore: String(result.nextBefore) }),
        ...(result.earlierRecordsUnavailable === undefined ? {} : { earlierRecordsUnavailable: result.earlierRecordsUnavailable }),
      };
    }
    throw new Error((result as { message?: string }).message ?? "读取投递历史失败");
  }

  async runHistory(request: RunHistoryRequest): Promise<RunHistoryPage> {
    const entry = await this.findEntry(request.id);
    if (entry === undefined) throw new Error(`任务 ${request.id} 不存在`);
    const meta = this.meta.ensure(entry.id, { title: entry.title });
    const taskKey = meta.taskKey ?? this.taskKeyOf(entry.id);
    const history = this.meta.historyOf(taskKey);
    const limit = Math.min(RUN_HISTORY_LIMIT, Math.max(1, Math.trunc(request.limit ?? RUN_HISTORY_PAGE)));
    return {
      entries: history.entries.slice(0, limit),
      dropped: history.dropped,
      limit: RUN_HISTORY_LIMIT,
      total: history.entries.length,
    };
  }

  snapshot(): TaskView[] {
    return this.catalogCache.map(entry => this.toView(entry));
  }

  private async findEntry(id: string): Promise<ScheduleCatalogEntryLike | undefined> {
    await this.refresh();
    const direct = this.catalogCache.find(entry => entry.id === id);
    if (direct !== undefined) return direct;
    const rotated = this.rotatedTo.get(id);
    return rotated === undefined ? undefined : this.catalogCache.find(entry => entry.id === rotated);
  }

  private rememberRotation(oldId: string, newId: string): void {
    this.rotatedTo.set(oldId, newId);
    while (this.rotatedTo.size > 200) {
      const oldest = this.rotatedTo.keys().next();
      if (oldest.done === true) break;
      this.rotatedTo.delete(oldest.value);
    }
  }

  private async resolveTarget(input: TaskCreateRequest): Promise<{
    sessionId: SessionId;
    workspaceId?: string;
    sessionTitle?: string;
  }> {
    if (input.sessionId !== undefined && input.sessionId !== "") {
      const sessionId = input.sessionId as SessionId;
      const existing = this.ctx.sessions?.get?.(sessionId);
      if (existing === undefined && this.ctx.sessions?.get !== undefined) {
        throw new Error(`会话 ${input.sessionId} 不存在`);
      }
      return { sessionId, sessionTitle: existing?.header?.title };
    }
    if (input.workspaceId === undefined || input.workspaceId === "") {
      throw new Error("请选择工作区，或指定一个现有会话");
    }
    const created = await this.ctx.sessionController.create({
      workspaceId: input.workspaceId as WorkspaceId,
      ...(input.agentPreset === undefined || input.agentPreset === "" ? {} : { agentPreset: input.agentPreset }),
    });
    const title = input.title.trim();
    const sessionTitle = sessionModeFor(input) === "per-run"
      ? perRunSessionTitle(title, Date.now())
      : title;
    try {
      await this.ctx.sessionController.rename({ sessionId: created.sessionId, title: sessionTitle });
    } catch (e) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 任务会话命名失败（不影响调度）：${String((e as Error)?.message ?? e)}`);
    }
    await this.releaseSeat(created.sessionId, input.workspaceId);
    return {
      sessionId: created.sessionId,
      workspaceId: input.workspaceId,
      sessionTitle,
    };
  }

  private async releaseSeat(sessionId: SessionId, workspaceId?: string): Promise<void> {
    const registry = this.ctx.workspaceRegistry;
    if (registry?.get === undefined || workspaceId === undefined || workspaceId === "") return;
    const workspace = registry.get(workspaceId as WorkspaceId);
    if (workspace === undefined) return;
    try {
      await workspace.detachSession(sessionId);
    } catch (e) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 任务会话退出工作区列表失败（不影响调度）：${String((e as Error)?.message ?? e)}`);
    }
  }

  private async reclaimSeat(sessionId: SessionId, taskId: string): Promise<void> {
    const registry = this.ctx.workspaceRegistry;
    if (registry?.get === undefined) return;
    const entry = this.catalogCache.find(x => x.id === taskId);
    if (entry === undefined || entry.sessionId !== sessionId) return;
    const workspaceId = this.workspaceFor(this.toView(entry));
    if (workspaceId === undefined) return;
    const workspace = registry.get(workspaceId as WorkspaceId);
    if (workspace === undefined) return;
    try {
      await workspace.attachSession(sessionId);
    } catch (e) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 任务会话挂回工作区失败（不影响调度）：${String((e as Error)?.message ?? e)}`);
    }
  }

  private async reclaimRotatedSeat(sessionId: SessionId): Promise<void> {
    const registry = this.ctx.workspaceRegistry;
    if (registry?.get === undefined) return;
    for (const id of this.meta.ids()) {
      const meta = this.meta.get(id);
      if (meta === undefined) continue;
      if (meta.lastRunSessionId !== sessionId && meta.runSessionIds?.includes(sessionId) !== true) continue;
      const entry = this.catalogCache.find(x => x.id === id);
      const workspaceId = meta.workspaceId ?? (entry === undefined ? undefined : this.workspaceFor(this.toView(entry)));
      if (workspaceId === undefined) continue;
      const workspace = registry.get(workspaceId as WorkspaceId);
      if (workspace === undefined) continue;
      try {
        await workspace.attachSession(sessionId);
      } catch (e) {
        this.ctx.logger?.warn?.(`[dsh-scheduled-send] 执行过的轮转会话挂回工作区失败（不影响调度）：${String((e as Error)?.message ?? e)}`);
      }
      return;
    }
  }

  private async releaseStubSeats(entries: readonly ScheduleCatalogEntryLike[]): Promise<void> {
    for (const entry of entries) {
      const meta = this.meta.get(entry.id);
      if (meta?.sessionTitle === undefined) continue;
      if (entry.lastDelivery !== undefined || meta.lastExecution !== undefined) continue;
      await this.releaseSeat(entry.sessionId, this.workspaceFor(this.toView(entry)));
    }
  }

  private async rotatePerRun(entries: readonly ScheduleCatalogEntryLike[]): Promise<boolean> {
    let changed = false;
    for (const entry of entries) {
      if (this.stopped) return changed;
      if (entry.status !== "active") continue;
      if (!isRecurringRecord(entry)) continue;
      if (entry.target?.kind === "new" || this.meta.get(entry.id)?.sessionMode !== "per-run") continue;
      const taskKey = this.meta.get(entry.id)?.taskKey;
      if (taskKey !== undefined && (this.manualRunning.has(taskKey) || this.manualRotating.has(taskKey))) continue;
      const delivery = entry.lastDelivery;
      if (delivery === undefined) continue;
      if (entry.executionActive === true) continue;
      const messageId = String(delivery.messageId ?? "");
      if (messageId === "") continue;
      if (this.meta.get(entry.id)?.rotatedFrom === messageId) continue;
      const attempts = this.meta.get(entry.id)?.rotateAttempts;
      const tried = attempts?.messageId === messageId ? attempts.count : 0;
      if (tried >= MAX_ROTATE_ATTEMPTS) continue;
      if (this.rotating.has(entry.id)) continue;
      this.rotating.add(entry.id);
      try {
        await this.rotateOne(entry, messageId);
        changed = true;
      } catch (error) {
        const message = String((error as Error)?.message ?? error);
        this.meta.set(entry.id, {
          rotateError: { at: Date.now(), message },
          rotateAttempts: { messageId, count: tried + 1 },
        });
        console.warn(`[dsh-scheduled-send] 「${entry.title}」新建会话失败，任务保持原会话（第 ${tried + 1} 次）：${message}`);
      } finally {
        this.rotating.delete(entry.id);
      }
    }
    return changed;
  }

  private async rotateOne(entry: ScheduleCatalogEntryLike, messageId: string): Promise<void> {
    const view = this.toView(entry);
    const workspaceId = this.workspaceFor(view);
    if (workspaceId === undefined) throw new Error("找不到任务所在工作区，无法新建会话");
    const oldSessionId = String(entry.sessionId);
    const newSession = await this.ctx.sessionController.create({
      workspaceId: workspaceId as WorkspaceId,
      ...(view.agentPreset === undefined || view.agentPreset === "" ? {} : { agentPreset: view.agentPreset }),
    });
    const newSessionId = newSession.sessionId;
    const newTitle = perRunSessionTitle(entry.title, Date.now());
    try {
      await this.ctx.sessionController.rename({ sessionId: newSessionId, title: newTitle });
    } catch (e) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 轮转会话命名失败（不影响调度）：${String((e as Error)?.message ?? e)}`);
    }
    await this.releaseSeat(newSessionId, workspaceId);
    if (view.model !== undefined) await this.applyModel(newSessionId, view.model);
    this.meta.set(entry.id, { pendingSwap: { newSessionId: String(newSessionId), messageId, at: Date.now() } });
    let created: ScheduleRecordLike;
    try {
      created = normalizeEntry(await this.ctx.schedule.create({
        title: entry.title,
        prompt: entry.prompt,
        timing: toTiming(frequencyOf(entry)),
        target: { kind: "session", sessionId: newSessionId },
      }));
    } catch (error) {
      this.meta.set(entry.id, { pendingSwap: undefined });
      throw new Error(`新建官方任务失败（原任务未改动）：${String((error as Error)?.message ?? error)}`);
    }
    this.meta.set(created.id, this.carriedMeta(entry, {
      sessionTitle: newTitle,
      lastRunSessionId: oldSessionId,
      lastRunSessionTitle: view.sessionTitle,
      rotatedFrom: messageId,
    }));
    try {
      const deletion = await this.deleteTask(entry.id, entry.updatedAt, oldSessionId);
      if (deletion.deleted !== true) throw new Error(deletion.code ?? "未知原因");
    } catch (error) {
      try {
        await this.deleteTask(created.id, undefined, String(newSessionId));
      } catch {}
      this.meta.remove(created.id);
      this.meta.set(entry.id, { pendingSwap: undefined });
      throw new Error(`切换任务会话失败，已保留原任务：${String((error as Error)?.message ?? error)}`);
    }
    const next = this.meta.get(created.id);
    if (next !== undefined) next.pendingSwap = undefined;
    this.meta.remove(entry.id);
    this.protection.rebind(entry.id, created.id);
    this.rememberRotation(entry.id, created.id);
    console.log(`[dsh-scheduled-send] 「${entry.title}」已轮转到新会话：${newTitle}（上一次执行会话 ${oldSessionId}）`);
  }

  private async completePendingSwaps(entries: readonly ScheduleCatalogEntryLike[]): Promise<boolean> {
    let changed = false;
    for (const entry of entries) {
      const meta = this.meta.get(entry.id);
      const pending = meta?.pendingSwap;
      if (meta === undefined || pending === undefined || this.rotating.has(entry.id)) continue;
      if (entry.executionActive === true) continue;
      const taskKey = meta.taskKey;
      if (taskKey !== undefined && (this.manualRunning.has(taskKey) || this.manualRotating.has(taskKey))) continue;
      const next = entries.find(x => String(x.sessionId) === pending.newSessionId && x.title === entry.title);
      if (next === undefined) {
        this.meta.set(entry.id, { pendingSwap: undefined });
        continue;
      }
      this.rotating.add(entry.id);
      try {
        const deletion = await this.deleteTask(entry.id, entry.updatedAt, String(entry.sessionId));
        if (deletion.deleted !== true) continue;
        this.meta.set(next.id, {
          ...this.carriedMeta(entry, {
            sessionTitle: meta.sessionTitle,
            lastRunSessionId: String(entry.sessionId),
            lastRunSessionTitle: meta.lastRunSessionTitle,
            rotatedFrom: pending.messageId,
          }),
          pendingSwap: undefined,
        });
        this.meta.remove(entry.id);
        this.protection.rebind(entry.id, next.id);
        this.rememberRotation(entry.id, next.id);
        this.ctx.logger?.info?.(`[dsh-scheduled-send] 收尾未完成的会话轮转：「${entry.title}」`);
        changed = true;
      } catch (error) {
        this.ctx.logger?.warn?.(`[dsh-scheduled-send] 收尾会话轮转失败（下次重试）：${String((error as Error)?.message ?? error)}`);
      } finally {
        this.rotating.delete(entry.id);
      }
    }
    return changed;
  }

  private carriedMeta(entry: ScheduleCatalogEntryLike, patch: Partial<TaskMeta>): Partial<TaskMeta> {
    const prev = this.meta.get(entry.id) ?? this.meta.ensure(entry.id, { title: entry.title });
    return {
      notify: prev.notify,
      createdAt: prev.createdAt,
      title: entry.title,
      taskKey: prev.taskKey ?? newTaskKey(),
      ...(prev.workspaceId === undefined ? {} : { workspaceId: prev.workspaceId }),
      ...(prev.endsAt === undefined ? {} : { endsAt: prev.endsAt }),
      ...(prev.archiveNextDay === undefined ? {} : { archiveNextDay: prev.archiveNextDay }),
      ...(prev.agentPreset === undefined ? {} : { agentPreset: prev.agentPreset }),
      ...(prev.model === undefined ? {} : { model: prev.model }),
      ...(prev.builtin === true ? { builtin: true } : {}),
      ...(prev.lastExecution === undefined ? {} : { lastExecution: prev.lastExecution }),
      sessionMode: "per-run",
      dedicatedTarget: true,
      lastRunAt: Date.now(),
      runSessionIds: this.nextRunSessionIds(prev.runSessionIds, patch.lastRunSessionId),
      ...patch,
    };
  }

  private nextRunSessionIds(prev: readonly string[] | undefined, latest: string | undefined): string[] {
    const ids = latest === undefined ? [...(prev ?? [])] : [latest, ...(prev ?? []).filter(x => x !== latest)];
    return ids.slice(0, 20);
  }

  private recordDeliveries(entries: readonly ScheduleCatalogEntryLike[]): void {
    for (const entry of entries) {
      const delivery = entry.lastDelivery;
      if (delivery === undefined) continue;
      const messageId = String(delivery.messageId ?? "");
      if (messageId === "") continue;
      const meta = this.meta.ensure(entry.id, { title: entry.title });
      if (meta.taskKey === undefined || meta.taskKey === "") meta.taskKey = newTaskKey();
      const deliveredAt = Date.parse(delivery.deliveredAt);
      const sessionId = delivery.targetSessionId ?? entry.sessionId;
      if (sessionId === "") continue;
      const record: RunHistoryEntry = {
        at: Number.isFinite(deliveredAt) ? deliveredAt : Date.now(),
        sessionId,
        ...(entry.target?.kind === "new" || meta.sessionTitle === undefined ? {} : { sessionTitle: meta.sessionTitle }),
        messageId,
        reason: "scheduled",
        ...(isRecurringRecord(entry) && (entry.target?.kind === "new" || (meta.sessionMode === "per-run" && meta.dedicatedTarget === true))
          ? { dedicatedSession: true as const } : {}),
      };
      const taskKey = meta.taskKey;
      const appended = this.appendRunSafe(`记录「${entry.title}」的投递历史`, taskKey, record);
      if (appended) this.drainOrphanExecution(taskKey, sessionId, record.at);
    }
  }

  private safeHistory(action: string, fn: () => unknown): void {
    try {
      fn();
    } catch (e) {
      const message = `[dsh-scheduled-send] ${action}失败（不影响投递与调度）：${String((e as Error)?.message ?? e)}`;
      console.warn(message);
      this.ctx.logger?.warn?.(message);
    }
  }

  private appendRunSafe(action: string, taskKey: string, record: RunHistoryEntry): boolean {
    try {
      return this.meta.appendRun(taskKey, record);
    } catch (e) {
      const message = `[dsh-scheduled-send] ${action}失败（不影响投递与调度）：${String((e as Error)?.message ?? e)}`;
      console.warn(message);
      this.ctx.logger?.warn?.(message);
      return false;
    }
  }

  private bufferOrphanExecution(sessionId: string, execution: ExecutionRecord): void {
    const cutoff = Date.now() - 10 * 60_000;
    for (let i = this.orphanExecutions.length - 1; i >= 0; i -= 1) {
      if (this.orphanExecutions[i].execution.at < cutoff) this.orphanExecutions.splice(i, 1);
    }
    this.orphanExecutions.push({ sessionId, execution });
    while (this.orphanExecutions.length > 20) this.orphanExecutions.shift();
  }

  private drainOrphanExecution(taskKey: string, sessionId: string, deliveredAt: number): void {
    for (let i = 0; i < this.orphanExecutions.length; i += 1) {
      const item = this.orphanExecutions[i];
      if (item.sessionId !== sessionId || item.execution.at < deliveredAt) continue;
      this.safeHistory(`补写「${sessionId}」的执行结果`, () => {
        if (this.meta.attachExecution(taskKey, sessionId, item.execution)) this.orphanExecutions.splice(i, 1);
      });
      return;
    }
  }

  private carryTaskKey(newId: string, key: string | undefined): void {
    if (key === undefined || key === "") return;
    if (this.meta.get(newId)?.taskKey === key) return;
    this.safeHistory(`恢复「${newId}」的任务身份`, () => this.meta.set(newId, { taskKey: key }));
  }

  private liveTaskKeys(): ReadonlySet<string> {
    const keys = new Set<string>();
    for (const id of this.meta.ids()) {
      const key = this.meta.get(id)?.taskKey;
      if (key !== undefined && key !== "") keys.add(key);
    }
    for (const baseline of this.protection.data.defaults) {
      const key = baseline.pausedTask?.taskKey;
      if (key !== undefined && key !== "") keys.add(key);
    }
    return keys;
  }

  private metaIdFor(id: string): string {
    let cursor = id;
    for (let hops = 0; hops < 20; hops += 1) {
      if (this.meta.get(cursor) !== undefined) return cursor;
      const next = this.rotatedTo.get(cursor);
      if (next === undefined) return cursor;
      cursor = next;
    }
    return cursor;
  }

  private taskKeyOf(id: string): string | undefined {
    let cursor: string | undefined = id;
    for (let hops = 0; cursor !== undefined && hops < 20; hops += 1) {
      const key = this.meta.get(cursor)?.taskKey;
      if (key !== undefined && key !== "") return key;
      cursor = this.rotatedTo.get(cursor);
    }
    return undefined;
  }

  private keptMetaIds(): ReadonlySet<string> {
    const keep = new Set<string>();
    for (const id of this.meta.ids()) {
      const meta = this.meta.get(id);
      if (meta?.pendingSwap !== undefined || meta?.rotateError !== undefined) keep.add(id);
    }
    return keep;
  }

  private async applyModel(sessionId: SessionId, model: ModelRef): Promise<void> {
    if (this.ctx.sessionController.selectModel === undefined) {
      throw new Error("宿主不支持指定模型（sessionController.selectModel 不可用）");
    }
    try {
      await this.ctx.sessionController.selectModel({ sessionId, provider: model.provider, model: model.model });
    } catch (e) {
      throw new Error(`设置模型 ${model.provider}/${model.model} 失败：${String((e as Error)?.message ?? e)}`);
    }
  }

  private toView(entry: ScheduleCatalogEntryLike): TaskView {
    const meta = this.meta.ensure(entry.id, { title: entry.title });
    const history = this.meta.historyOf(meta.taskKey);
    const native = entry.target?.kind === "new" ? entry.target : undefined;
    const nativeCwd = native?.create?.cwd;
    const workspaceId = native === undefined
      ? meta.workspaceId
      : native.create?.workspaceId ?? (nativeCwd === undefined ? undefined : this.workspaceIdOfDirectory(nativeCwd));
    const preset = native === undefined ? meta.agentPreset : native.create?.agentPreset;
    const lastRun = native === undefined ? meta.lastRunSessionId : entry.lastDelivery?.targetSessionId;
    const lastRunAt = native === undefined ? meta.lastRunAt : Date.parse(entry.lastDelivery?.deliveredAt ?? "");
    return {
      id: entry.id,
      title: entry.title,
      prompt: entry.prompt,
      sessionId: String(entry.sessionId),
      ...(native !== undefined || meta.sessionTitle === undefined ? {} : { sessionTitle: meta.sessionTitle }),
      ...(workspaceId === undefined ? {} : { workspaceId }),
      frequency: frequencyOf(entry),
      scheduledAt: entry.scheduledAt,
      status: entry.status,
      ...(meta.endsAt === undefined ? {} : { endsAt: meta.endsAt }),
      notify: meta.notify,
      ...(preset === undefined ? {} : { agentPreset: preset }),
      ...(native !== undefined || meta.model === undefined ? {} : { model: meta.model }),
      ...(meta.builtin === true ? { builtin: true } : {}),
      createdAt: meta.createdAt,
      sessionMode: native !== undefined || (isRecurringRecord(entry) && meta.sessionMode === "per-run") ? "per-run" : "fixed",
      ...(native === undefined ? {} : { nativeNewSession: true as const }),
      archiveNextDay: meta.archiveNextDay !== false,
      ...(lastRun === undefined ? {} : { lastRunSessionId: lastRun }),
      ...(native !== undefined || meta.lastRunSessionTitle === undefined ? {} : { lastRunSessionTitle: meta.lastRunSessionTitle }),
      ...(lastRunAt === undefined || !Number.isFinite(lastRunAt) ? {} : { lastRunAt }),
      ...(native !== undefined || meta.rotateError === undefined ? {} : { rotateError: meta.rotateError }),
      ...(entry.lastDelivery === undefined ? {} : { lastDelivery: receiptOf(entry.lastDelivery) }),
      ...(meta.lastExecution === undefined ? {} : { lastExecution: meta.lastExecution }),
      ...(meta.taskKey === undefined ? {} : { taskKey: meta.taskKey }),
      runCount: history.entries.length,
      ...(history.dropped > 0 ? { historyTruncated: true } : {}),
    };
  }

  private async archiveCompletedRuns(now = Date.now()): Promise<void> {
    const registry = this.ctx.workspaceRegistry;
    if (this.stopped || this.archiving || registry?.archiveSession === undefined) return;
    this.archiving = true;
    try {
      const entries = (await this.ctx.schedule.catalog()).map(normalizeEntry);
      const targeted = new Set(entries.filter(entry => entry.status === "active").map(entry => entry.sessionId));
      for (const entry of entries) {
        if (this.stopped) break;
        const meta = this.meta.get(entry.id);
        const taskKey = meta?.taskKey;
        if (taskKey === undefined || meta?.archiveNextDay === false || !isRecurringRecord(entry)) continue;
        const frequency = frequencyOf(entry);
        const timeZone = "timeZone" in frequency ? frequency.timeZone : undefined;
        const date = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
        const today = date.format(now);
        for (const row of this.meta.historyOf(taskKey).entries) {
          if (this.stopped || this.meta.get(entry.id)?.archiveNextDay === false) break;
          if (row.dedicatedSession !== true || row.archivedAt !== undefined || row.execution?.status !== "success" || targeted.has(row.sessionId)) continue;
          if (row.execution.at >= now || date.format(row.execution.at) === today || registry.pinnedSessionIds?.includes(row.sessionId)) continue;
          try {
            if (!registry.archivedSessionIds.includes(row.sessionId)) await registry.archiveSession(row.sessionId);
            this.meta.markArchived(taskKey, row.messageId, now);
          } catch (error) {
            this.ctx.logger?.warn?.(`[dsh-scheduled-send] 暂未归档已完成的任务会话：${String(error)}`);
          }
        }
      }
    } catch (error) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 检查待归档任务失败：${String(error)}`);
    } finally {
      this.archiving = false;
    }
  }

  private armValidity(): void {
    for (const timer of this.validityTimers.values()) clearTimeout(timer);
    this.validityTimers.clear();
    for (const entry of this.catalogCache) {
      if (entry.status !== "active") continue;
      const meta = this.meta.get(entry.id);
      if (meta?.endsAt === undefined) continue;
      const remaining = meta.endsAt - Date.now();
      if (remaining <= 0) {
        void this.expire(entry);
        continue;
      }
      this.armOne(entry.id, remaining);
    }
  }

  private armOne(id: string, remaining: number): void {
    const chunk = Math.min(remaining, 2_147_000_000);
    const timer = setTimeout(() => {
      this.validityTimers.delete(id);
      const left = (this.meta.get(id)?.endsAt ?? 0) - Date.now();
      if (left > 0) {
        this.armOne(id, left);
        return;
      }
      const entry = this.catalogCache.find(x => x.id === id);
      if (entry !== undefined && entry.status === "active") void this.expire(entry);
    }, chunk);
    timer.unref?.();
    this.validityTimers.set(id, timer);
  }

  private async expire(entry: ScheduleCatalogEntryLike): Promise<void> {
    try {
      await this.deleteTask(entry.id, entry.updatedAt, entry.sessionId);
      this.meta.remove(entry.id);
      this.ctx.logger?.info?.(`[dsh-scheduled-send] 到期结束：${entry.title}`);
      await this.refresh();
    } catch (e) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 到期删除失败（下次启动重试）：${String((e as Error)?.message ?? e)}`);
    }
  }

  private onSessionEvent(session: unknown, event: unknown): void {
    const sessionId = String((session as { id?: unknown } | undefined)?.id ?? "");
    if (sessionId === "") return;
    const e = event as { type?: unknown; data?: unknown } | undefined;
    const type = typeof e?.type === "string" ? e.type : "";
    const data = (e?.data ?? {}) as Record<string, unknown>;
    if (type === "turn/start") {
      const turn = numberOrUndefined(data.turn);
      if (turn !== undefined) {
        this.currentTurn.set(sessionId, turn);
        this.turnStartedAt.set(sessionId, Date.now());
        this.lastAssistantText.delete(sessionId);
      }
      for (const entry of this.catalogCache) {
        if (entry.sessionId === sessionId) void this.reclaimSeat(sessionId, entry.id);
      }
      void this.reclaimRotatedSeat(sessionId);
      return;
    }
    if (type === "user/message") {
      const message = (data.message ?? data) as { content?: unknown; source?: { kind?: unknown } } | undefined;
      if (message?.source?.kind !== "schedule") return;
      const text = textOf(message.content);
      const ids = parseScheduleIds(text);
      if (ids.length === 0) return;
      const existing = this.pending.get(sessionId);
      const pending: PendingExecution = existing ?? {
        turn: this.currentTurn.get(sessionId),
        taskIds: new Set<string>(),
        startedAt: this.turnStartedAt.get(sessionId) ?? Date.now(),
      };
      for (const id of ids) pending.taskIds.add(id);
      this.pending.set(sessionId, pending);
      return;
    }
    if (type === "assistant/message") {
      const message = data.message as { content?: unknown } | undefined;
      const text = textOf(message?.content);
      if (text !== "") this.lastAssistantText.set(sessionId, text);
      return;
    }
    if (type !== "turn/end") return;
    const pending = this.pending.get(sessionId);
    if (pending === undefined) {
      this.finishManualRun(sessionId, data);
      return;
    }
    const turn = numberOrUndefined(data.turn);
    if (pending.turn !== undefined && turn !== undefined && pending.turn !== turn) return;
    this.pending.delete(sessionId);
    const reason = data.reason as { kind?: unknown; error?: { message?: unknown; code?: unknown } } | undefined;
    const status = statusOf(reason?.kind);
    if (status === undefined) return;
    const endedAt = Date.now();
    const summary = truncateText(this.lastAssistantText.get(sessionId) ?? "", EXECUTION_SUMMARY_MAX);
    const errorText = stringOrUndefined(reason?.error?.message) ?? stringOrUndefined(reason?.error?.code);
    const record: ExecutionRecord = {
      status,
      at: endedAt,
      durationMs: Math.max(0, endedAt - pending.startedAt),
      ...(summary === "" ? {} : { summary }),
      ...(errorText === undefined ? {} : { error: errorText }),
    };
    const titles: string[] = [];
    for (const id of pending.taskIds) {
      const metaId = this.metaIdFor(id);
      const taskKey = this.meta.get(metaId)?.taskKey ?? this.taskKeyOf(id);
      const meta = this.meta.set(metaId, { lastExecution: record });
      titles.push(meta.title ?? this.catalogCache.find(x => x.id === metaId)?.title ?? metaId);
      this.safeHistory(`记录「${meta.title ?? id}」的执行结果`, () => {
        if (this.meta.attachExecution(taskKey, sessionId, record)) return;
        this.bufferOrphanExecution(sessionId, record);
        console.warn(`[dsh-scheduled-send] 执行结果暂无对应运行记录（会话 ${sessionId}），已缓冲待投递记录落地：${meta.title ?? id}`);
      });
    }
    const payload: ExecutionUpdate = {
      taskIds: [...pending.taskIds],
      sessionId,
      status,
      startedAt: pending.startedAt,
      endedAt,
      durationMs: record.durationMs,
      ...(summary === "" ? {} : { summary }),
      ...(errorText === undefined ? {} : { error: errorText }),
    };
    this.lastAssistantText.delete(sessionId);
    this.turnStartedAt.delete(sessionId);
    this.currentTurn.delete(sessionId);
    try {
      this.onExecution?.(payload);
    } catch {}
    console.log(`[dsh-scheduled-send] 执行${status === "success" ? "完成" : "结束"}：${titles.join("、") || sessionId}`);
  }

  private finishManualRun(sessionId: string, data: Record<string, unknown>): void {
    const manual = this.manualPending.get(sessionId);
    if (manual === undefined) return;
    if (Date.now() - manual.at > 10 * 60_000) {
      this.manualPending.delete(sessionId);
      this.manualRunning.delete(manual.taskKey);
      this.manualRotating.delete(manual.taskKey);
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 「${manual.title ?? sessionId}」手动执行超时未收到 turn/end，已释放执行锁`);
      return;
    }
    const reason = data.reason as { kind?: unknown; error?: { message?: unknown; code?: unknown } } | undefined;
    const status = statusOf(reason?.kind);
    this.manualPending.delete(sessionId);
    if (status === undefined) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 「${manual.title ?? sessionId}」手动执行 turn/end 缺少可识别 reason，已释放锁并照常轮转`);
      if (manual.rotate) {
        this.manualRotating.add(manual.taskKey);
        void this.rotateAfterManual(manual, sessionId);
      } else {
        this.manualRunning.delete(manual.taskKey);
      }
      return;
    }
    const endedAt = Date.now();
    const startedAt = this.turnStartedAt.get(sessionId) ?? manual.at;
    const summary = truncateText(this.lastAssistantText.get(sessionId) ?? "", EXECUTION_SUMMARY_MAX);
    const errorText = stringOrUndefined(reason?.error?.message) ?? stringOrUndefined(reason?.error?.code);
    const record: ExecutionRecord = {
      status,
      at: endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      ...(summary === "" ? {} : { summary }),
      ...(errorText === undefined ? {} : { error: errorText }),
    };
    const label = manual.title ?? sessionId;
    this.safeHistory(`记录「${label}」的手动执行结果`, () => {
      if (this.meta.attachExecution(manual.taskKey, sessionId, record)) return;
      this.bufferOrphanExecution(sessionId, record);
      console.warn(`[dsh-scheduled-send] 手动执行结果暂无对应运行记录（会话 ${sessionId}），已缓冲：${label}`);
    });
    this.lastAssistantText.delete(sessionId);
    this.turnStartedAt.delete(sessionId);
    this.currentTurn.delete(sessionId);
    if (manual.rotate) {
      this.manualRotating.add(manual.taskKey);
      void this.rotateAfterManual(manual, sessionId);
    } else {
      this.manualRunning.delete(manual.taskKey);
    }
  }

  private async rotateAfterManual(manual: ManualPending, sessionId: string): Promise<void> {
    const release = (): void => {
      this.manualRunning.delete(manual.taskKey);
      this.manualRotating.delete(manual.taskKey);
    };
    if (!manual.rotate) { release(); return; }
    try { await this.refresh(); } catch (error) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 手动执行后刷新任务目录失败，继续用缓存轮转：${String((error as Error)?.message ?? error)}`);
    }
    const entry = this.catalogCache.find(x => x.id === manual.taskId);
    if (entry === undefined) {
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 「${manual.title ?? manual.taskId}」手动执行已结束，但任务行已不存在，跳过轮转`);
      release();
      return;
    }
    if (this.meta.get(entry.id)?.sessionMode !== "per-run" || !isRecurringRecord(entry)) { release(); return; }
    if (this.rotating.has(entry.id)) { release(); return; }
    this.rotating.add(entry.id);
    try {
      await this.rotateOne(entry, manual.messageId);
      await this.refresh();
    } catch (error) {
      const message = String((error as Error)?.message ?? error);
      this.meta.set(entry.id, { rotateError: { at: Date.now(), message } });
      this.ctx.logger?.warn?.(`[dsh-scheduled-send] 「${entry.title}」手动执行后轮转失败：${message}`);
    } finally {
      this.rotating.delete(entry.id);
      release();
    }
  }

  onExecution?: (update: ExecutionUpdate) => void;

  get versionString(): string {
    return this.version;
  }
}

function toTiming(frequency: Frequency): ScheduleTimingLike {
  switch (frequency.kind) {
    case "once": return { kind: "at", at: frequency.at };
    case "after": return { kind: "after", after_seconds: frequency.afterSeconds };
    case "every": return { kind: "every", every_seconds: frequency.seconds };
    case "daily": return { kind: "daily", daily: { time: frequency.time, time_zone: frequency.timeZone } };
    case "weekly": return { kind: "weekly", weekly: { time: frequency.time, time_zone: frequency.timeZone, weekdays: frequency.weekdays } };
    case "cron": return { kind: "cron", cron: { expression: frequency.expression, time_zone: frequency.timeZone } };
  }
}

function toTimingChange(frequency: Frequency): ScheduleTimingLike {
  switch (frequency.kind) {
    case "once": return { kind: "at", at: frequency.at };
    case "every": return { kind: "every", every_seconds: frequency.seconds };
    case "daily": return { kind: "daily", daily: { time: frequency.time, time_zone: frequency.timeZone } };
    case "weekly": return { kind: "weekly", weekly: { time: frequency.time, time_zone: frequency.timeZone, weekdays: frequency.weekdays } };
    case "cron": return { kind: "cron", cron: { expression: frequency.expression, time_zone: frequency.timeZone } };
    case "after": throw new Error("官方 Schedule 不支持把任务更新为相对延迟；请选择绝对时刻");
  }
}

function isRecurringRecord(record: Pick<ScheduleRecordLike, "kind"> & Record<string, unknown>): boolean {
  return recurring({ frequency: frequencyOf(record) });
}

function frequencyOf(record: Pick<ScheduleRecordLike, "kind"> & Record<string, unknown>): Frequency {
  switch (record.kind) {
    case "after": return { kind: "after", afterSeconds: Number(record.afterSeconds ?? 0) };
    case "at": return { kind: "once", at: String(record.scheduledAt ?? "") };
    case "every": return { kind: "every", seconds: Number(record.everySeconds ?? 60) };
    case "daily": return { kind: "daily", time: String(record.time ?? "00:00:00"), timeZone: String(record.timeZone ?? "UTC") };
    case "weekly": return {
      kind: "weekly",
      time: String(record.time ?? "00:00:00"),
      timeZone: String(record.timeZone ?? "UTC"),
      weekdays: Array.isArray(record.weekdays) ? record.weekdays.map(Number) : [1],
    };
    case "cron": return { kind: "cron", expression: String(record.expression ?? "0 0 * * *"), timeZone: String(record.timeZone ?? "UTC") };
    default: return { kind: "once", at: String(record.scheduledAt ?? "") };
  }
}

function receiptOf(receipt: { scheduledAt: string; deliveredAt: string; messageId: unknown }): DeliveryReceipt {
  return {
    scheduledAt: receipt.scheduledAt,
    deliveredAt: receipt.deliveredAt,
    messageId: String(receipt.messageId),
  };
}

function normalizeEndsAt(value: number | undefined, frequency: Frequency): number | undefined {
  if (value === undefined || frequency.kind === "once" || frequency.kind === "after") return undefined;
  if (!Number.isFinite(value)) throw new Error("截止时间必须是毫秒时间戳");
  const now = Date.now();
  if (value <= now) throw new Error("截止时间必须晚于当前时间");
  if (value > now + MAX_VALIDITY_DAYS * 86_400_000) throw new Error("截止时间过远（最多 10 年）");
  return Math.floor(value);
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map(block => (block as { type?: unknown; text?: unknown } | undefined)?.type === "text"
      ? String((block as { text?: unknown }).text ?? "")
      : "")
    .filter(Boolean)
    .join("\n");
}

function parseScheduleIds(text: string): string[] {
  const ids = new Set<string>();
  const one = /^schedule_id_json:\s*(.+)$/m.exec(text);
  if (one?.[1] !== undefined) {
    try {
      const value: unknown = JSON.parse(one[1]);
      if (typeof value === "string" && value !== "") ids.add(value);
    } catch {}
  }
  const batch = /^reminders_json:\s*(.+)$/m.exec(text);
  if (batch?.[1] !== undefined) {
    try {
      const value: unknown = JSON.parse(batch[1]);
      if (Array.isArray(value)) {
        for (const item of value) {
          const id = (item as { schedule_id?: unknown } | undefined)?.schedule_id;
          if (typeof id === "string" && id !== "") ids.add(id);
        }
      }
    } catch {}
  }
  return [...ids];
}

function statusOf(kind: unknown): ExecutionStatus | undefined {
  switch (kind) {
    case undefined:
    case "completed":
    case "success": return "success";
    case "error": return "failed";
    case "aborted": return "aborted";
    case "blocked": return "blocked";
    case "max-tokens": return "max-tokens";
    case "interrupted": return "interrupted";
    default: return undefined;
  }
}

function truncateText(value: string, max: number): string {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}
