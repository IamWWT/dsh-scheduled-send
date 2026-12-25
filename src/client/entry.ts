import { makeUI, type MainUI, type WorkspaceRow, type SessionRow, type PresetRow, type ModelOption } from "./ui.ts";
import { sessionOpenerOf } from "../shared/session-opener.ts";
import { sessionMetaOf } from "../shared/session-meta.ts";

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label}超时（${ms}ms）`)), ms);
    p.then(v => { clearTimeout(timer); resolve(v); }, e => { clearTimeout(timer); reject(e); });
  });
}

function unwrapRemote(value: unknown): unknown {
  const r = value as { ok?: boolean; value?: unknown; error?: unknown } | null | undefined;
  if (r === null || r === undefined) throw new Error("远端返回为空");
  if (r.ok === false) throw new Error(String((r.error as { message?: unknown })?.message ?? r.error ?? "远端调用失败"));
  return "value" in r ? r.value : r;
}

declare global {
  interface Window {
    __ModuleLoader__?: { load: (reg: { id: string; factory: (require: (m: string) => unknown) => unknown }) => void };
  }
}

type RequireFn = (m: string) => unknown;

window.__ModuleLoader__?.load({
  id: "dsh-scheduled-send",
  factory: (require: RequireFn) => {
    const React = require("react") as typeof import("react");
    const ui: MainUI = makeUI(React as never, { createPortal: null, portalHost: () => null });

    type BoundaryProps = { children: unknown };
    type BoundaryState = { error: string | null };
    class SectionErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
      override state: BoundaryState = { error: null };
      static getDerivedStateFromError(e: unknown): BoundaryState {
        return { error: String((e as Error)?.message ?? e) };
      }
      override componentDidCatch(e: unknown): void {
        console.error("[scheduled-send] 页面渲染失败：", e);
      }
      override render(): React.ReactNode {
        if (this.state.error !== null) {
          return React.createElement(
            "div",
            { style: { padding: 12, color: "var(--dsw-alias-state-error-primary)", fontSize: 12, lineHeight: 1.6 } },
            React.createElement("div", { style: { fontWeight: 600, marginBottom: 4 } }, "⚠️「定时任务」页面渲染失败"),
            React.createElement("div", null, this.state.error),
            React.createElement("div", { style: { marginTop: 8, opacity: 0.7 } }, "请把错误信息发给开发者；官方任务数据不受影响。"),
          );
        }
        return this.props.children as React.ReactNode;
      }
    }

    type Slots = {
      inject: (key: string, f: () => unknown) => void;
      register: (
        spec: {
          name: string;
          id?: string;
          key?: string;
          order?: number;
          label?: () => string;
          inject?: (...args: never[]) => Record<string, unknown>;
        },
        comp: unknown,
      ) => void;
    };

    return {
      name: "scheduled-send",
      inject: ["slots", "timer", "sessions", "workspaces", "uiWorkspace", "remote.agentPresets", "remote.models"],
      apply(ctx: { get: (k: string) => unknown }) {
        const slots = ctx.get("slots") as Slots | undefined;
        if (!slots) return;

        const sessionsSvc = ctx.get("sessions") as
          | { open?: (id: string) => void; list?: { getSnapshot: () => unknown } }
          | undefined;
        const opener = sessionOpenerOf(ctx.get("uiWorkspace") as {openSession?: (id:string)=>void});
        const sessionMeta = (() => {
          try {
            const snap = sessionsSvc?.list?.getSnapshot?.() as
              | { byId?: Record<string, { displayTitle?: string; title?: string; cwd?: string }> }
              | undefined;
            return sessionMetaOf(snap);
          } catch {
            return {};
          }
        })();
        const readWorkspaces = (): WorkspaceRow[] => {
          try {
            const svc = ctx.get("workspaces") as
              | { list?: { getSnapshot: () => { items?: WorkspaceRow[] } } }
              | undefined;
            const snap = svc?.list?.getSnapshot?.();
            return Array.isArray(snap?.items)
              ? snap.items.map(item => ({ workspaceId: String(item.workspaceId), title: String(item.title), path: String(item.path) }))
              : [];
          } catch {
            return [];
          }
        };
        const readSessions = (): SessionRow[] => {
          try {
            const snap = sessionsSvc?.list?.getSnapshot?.() as
              | { byId?: Record<string, {
                  id?: string;
                  displayTitle?: string;
                  title?: string;
                  workspaceId?: string;
                  projectionValues?: { agentPreset?: unknown };
                }> }
              | undefined;
            const rows: SessionRow[] = [];
            for (const [id, entry] of Object.entries(snap?.byId ?? {})) {
              const presetRaw = entry?.projectionValues?.agentPreset as { id?: string; name?: string } | string | undefined;
              const preset = typeof presetRaw === "string"
                ? presetRaw
                : presetRaw?.name ?? presetRaw?.id;
              rows.push({
                sessionId: id,
                title: String(entry?.displayTitle ?? entry?.title ?? ""),
                ...(typeof entry?.workspaceId === "string" ? { workspaceId: entry.workspaceId } : {}),
                ...(typeof preset === "string" && preset !== "" ? { agentPreset: preset } : {}),
              });
            }
            return rows;
          } catch {
            return [];
          }
        };
        const fetchPresets = async (): Promise<PresetRow[]> => {
          const remote = ctx.get("remote.agentPresets") as { list?: () => Promise<unknown> } | undefined;
          if (remote?.list === undefined) throw new Error("宿主未提供 agentPresets 远端");
          const value = unwrapRemote(await withTimeout(remote.list(), 8000, "加载模式清单")) as
            { presets?: Array<{ id?: unknown; name?: unknown }> };
          return (value?.presets ?? [])
            .filter(x => typeof x.id === "string" && x.id !== "")
            .map(x => ({ id: String(x.id), name: String(x.name ?? x.id) }));
        };
        const fetchModels = async (): Promise<ModelOption[]> => {
          const remote = ctx.get("remote.models") as { catalog?: () => Promise<unknown> } | undefined;
          if (remote?.catalog === undefined) throw new Error("宿主未提供 models.catalog 远端");
          const catalog = unwrapRemote(await withTimeout(remote.catalog(), 10000, "加载模型清单")) as
            { groups?: Array<{ id?: unknown; name?: unknown; models?: Array<{ id?: unknown; name?: unknown }> }> };
          const out: ModelOption[] = [];
          for (const g of catalog?.groups ?? []) {
            for (const m of g?.models ?? []) {
              if (typeof g.id !== "string" || typeof m.id !== "string") continue;
              out.push({
                provider: g.id,
                model: m.id,
                providerName: String(g.name ?? g.id),
                modelName: String(m.name ?? m.id),
              });
            }
          }
          return out;
        };
        const injected = {
          ...(opener === undefined ? {} : { openSession: opener }),
          sessionMeta,
          getWorkspaces: readWorkspaces,
          getSessions: readSessions,
          fetchPresets,
          fetchModels,
        };

        slots.inject("main", () =>
          slots.register(
            { name: "main", key: "scheduled-send", inject: () => injected },
            (props: Record<string, unknown>) => React.createElement(
              SectionErrorBoundary as never,
              null,
              React.createElement("div",
                { className: "dss-main-scroll", role: "region", "aria-label": "定时任务页面", tabIndex: 0 },
                React.createElement(ui.TaskPage as never, { ...props, ...injected } as never),
              ),
            ),
          ));
        slots.inject("sidebar.panellist", () =>
          slots.register(
            { name: "sidebar.panellist", id: "scheduled-send", order: 10, label: () => "定时任务" },
            ui.PanelIcon,
          ));

        slots.inject("conversation.input.right", () =>
          slots.register(
            {
              name: "conversation.input.right",
              id: "scheduled-send",
              order: 0,
              inject: (sessionId: string) => ({ sessionId }),
            },
            ui.InputBadge,
          ));

        slots.inject("conversation.input.dock", () =>
          slots.register(
            {
              name: "conversation.input.dock",
              id: "scheduled-send-queue",
              order: 30,
              inject: (sessionId: string) => ({ sessionId }),
            },
            ui.ScheduledDock,
          ));

        slots.inject("settings.section", () =>
          slots.register(
            { name: "settings.section", id: "scheduled-send", order: 11, label: () => "定时任务" },
            (props: Record<string, unknown>) => React.createElement(
              SectionErrorBoundary as never,
              null,
              React.createElement(ui.SettingsSection as never, { ...props, ...injected } as never),
            ),
          ));
      },
    };
  },
});
