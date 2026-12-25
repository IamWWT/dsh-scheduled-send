## 0.10.26 — 2026-12-25 源码去注释

- 按编码总则 R-16 移除 `src/`、`scripts/`、`test/`、`cordis.patch.yml` 内的注释；承载的决策与坑已记在本条与 `docs/`。
- 无行为变更。构建门禁与全部测试通过。
- 版本 0.10.25 → 0.10.26。

## 0.10.25 — 2026-12-24 适配宿主 0.4.0-alpha.1 的工作区按 id

- 工作区实体在 0.4.0 去掉了 `path`：目录改由实体的默认环境持有。`bridge` 的 `WorkspaceEntityLike` 改按
  `{ id, defaultEnvironmentId, sessionIds }` 读，主目录经 `registry.environments.mainDirectory(id)` 取；
  「按目录找已登记工作区」改比默认环境主目录（`workspacePathOf` / `workspaceIdOfDirectory`）。
- 「每次执行新建会话」的官方目标由 `create: { cwd }` 改为 `create: { workspaceId }`：cwd 建出的会话不属于任何
  工作区，退席/挂回与次日归档都会失配。读旧行（升级前写下的 cwd 目录目标）仍按目录反查工作区。
- 编辑弹窗改工作区时，目标比对从「目录字符串」改为「归属」：优先 workspaceId，旧行退回 cwd。
- 测试桩改成 0.4.0 实体形状；smoke-test 新增「原生新会话目标必须带 workspaceId、不得退回 cwd」断言。

## 0.10.24 — 2026-12-11 周期任务会话与归档

- 用官方 Schedule 目标显示「每次执行新建会话」，兼容插件轮转。官方逐次新建任务通过官方入口立即执行。
- 周期任务新增默认开启的次日归档开关。成功执行且归属明确的独立会话可以归档，任务规则和运行历史继续保留。

## 0.10.22 — 2026-12-03 编辑已有任务可改工作区

- 修一个分支写错导致的死控件：编辑弹窗里「任务工作区」选择框原本嵌在**新建任务**分支内部，外层又判一次 `editing`，恒为 false，所以只有新建时能选目录、编辑已有任务永远看不到。
- 现在编辑任何已有任务都能改工作区，文案按会话模式区分：每次新建 = 保存后立即替换「下一次执行」会话、之后每轮在新目录新建；固定会话 = 新建任务会话并切换 Schedule 目标，旧会话保留不删。
- 任务当前绑定的工作区若未在登记表里（历史遗留/已归档），下拉会多一项「当前绑定（未登记）」，避免看起来指向第一个工作区而实际没变。
- 产物门禁加两条断言：`lib/client.js` 必须含 `dss-select-workspace` 与「任务工作区」标签，防止控件再次被藏进死分支。

## 0.10.21 — 2026-12-02 提示词补结构硬指标

日报/周报/月报的提示词此前只约束了"六节/八节"和写保护，没有约束 frontmatter、H1、健康骨架这些可机械校验的点，
产出仍可能缺字段（12-01 日记就是旧提示词产出的八节版本）。

- 日报新增结构硬指标五条：frontmatter 六键齐全、H1 为 `# YYYY-MM-DD 每日`、恰好六个 `##` 且随手记最后、
  身体与健康保留五行骨架（没数据留空、不写「无」）、不出现旧小节；并要求写入后回读逐项核对。
- 周报新增五条：frontmatter 齐全、H1 含覆盖区间、前六节固定顺序且附加小节只能排在后面、
  不用旧名（判断变化与依据/可复用经验/下阶段主动选择）、健康无数据写「缺记录」。
- 月报新增五条：frontmatter 齐全、H1 格式、八节固定顺序、健康缺记录口径、归档必须在写回并复核后执行。
- 正文写法（推进一个对象一行 + `◦` 子项、决策选 A 不选 B、阻塞卡在谁/等什么）写进日报提示词，不再只靠模板注释。

## 0.10.20 — 2026-12-02 预置提示词对齐 6 节日记，月报补归档

- **为什么改**：工作台把每日笔记从 8 节收敛为 6 节定序后，日报预置若仍按「明日第一件事、当日总结」逐段补录，会继续产出已废弃的小节，并可能覆盖「随手记」；月报完成后旧日记一直留在根目录，时间一长根目录越来越难扫。故同步预置文案，并把月报归档写死为收尾步骤。
- **日报-每日日记收集**：改为固定顺序 `## 今日目标` → `## 推进` → `## 决策` → `## 阻塞` → `## 身体与健康` → `## 随手记`（随手记为最后一节，之后不得有任何小节）；不再生成「明日第一件事」「当日总结」，旧日记已有则原样保留。加入写保护原话与今日目标溯源（先读前一日「阻塞」与未闭环项，再合并当天新指令去重，不超过 3 条，没有就留空）。
- **月报-月度总结**：新增归档要求——月报写回并复核通过后，把该月根目录的 `04-周期/YYYY-MM-DD.md` 移动到 `04-周期/归档/YYYY/YYYY-MM/`；只动该月、只动根目录日记，不碰 `周复盘/`、不碰其他月份、不删文件；目标目录不存在则创建目录 README；同名文件先核对不覆盖；最后汇报移动篇数与路径。顺序明确为「先读日记写月报 → 再归档」，避免月报读不到素材。
- **年报-年度总结**：明确年报汇总月报与复盘，不逐日重写日记，也不再产出「当日总结」「明日第一件事」这类日记小节；按要求不增加归档步骤。
- **测试**：预置文案由 `src/shared/knowledge-presets.ts` 单点提供；本包 `npm test` 全绿（`protection-dedup` 仍覆盖同标题基线合并与用户手改 prompt 保留）。

## 0.10.19 — 2026-11-29

- 知识库预置任务（日报/周报/月报/年报）的提示词改为办公派发版：主会话只读核对，写入派 `office-executor`，回读验收不合格则派回修订；与运行实例 `schedule.json` 的现行提示词保持一致。
- 该模块仅供外部按需重建预置任务时取文案，插件运行时不再引用；版本升级用于标记语义变更。

## 0.10.18 — 2026-11-29

- 任务卡第二行的频率、下次执行、会话模式、模型、preset、截止时间标签使用不同语义色。
- 编辑表单中的 preset 与执行模型选择框增加对应颜色边框，便于快速定位和区分。

## 0.10.17 — 2026-11-29

- 提示词编辑按钮移到“提示词”标题同一行，点击后打开大尺寸独立编辑区；完成编辑后回到表单，只有保存任务才写回定时任务。
- 任务卡改为紧凑摘要：状态、频率、下次触发、会话模式、模型、preset、截止时间使用标签展示；长提示词不再占据卡片正文，编辑弹窗用于查看和修改完整内容。
- 已有任务编辑器新增 preset 选择；保存后更新插件记录，per-run 任务在下一次轮转创建会话时使用，当前运行会话不被回写。

## 0.10.16 — 2026-11-28

- 定时任务编辑器新增提示词放大编辑：右上角进入独立大编辑区，完成编辑后回到表单，只有点击主表单保存才写入任务。
- 编辑已有任务时新增 preset 选择：保存后作用于 per-run 下一次轮转创建的会话；当前已经运行的会话不回写，避免破坏会话已锁定的 Agent 模式。
- 任务总面板改为紧凑摘要卡：状态、频率、下次时间、会话模式、模型、preset、截止时间用独立标签展示；完整提示词不再占据卡片主体，进入编辑查看详情。
- 更新版本一致性门禁：入口 VERSION 必须与 package.json 一致。

## 0.10.15 — 2026-11-28

- 修复 per-run 轮转在任务执行中删除旧任务的工作流竞态：官方 `executionActive` 仍为 true 时不再轮转；执行结束后才建新任务/删旧任务。此前删除动作会在运行中的会话注入 `[SCHEDULE CHANGE] change: deleted`，模型会误判为「用户取消任务」并停止本轮（2026-11-28 日报首次执行即复现）。
- 轮转、到期、半截交换收尾删除旧任务时把执行会话作为 `actorSessionId` 传给官方 `edit`，避免 deleted 变更通知回灌到该会话；删除失败回滚也按新会话隔离通知。
- 手动「立即执行」的 per-run 轮转同样延后到 `turn/end` 之后：执行期间官方任务行与任务 ID 保持稳定；执行结束才建新会话/新任务并删旧任务。
- 同一 `taskKey` 手动执行加互斥锁：第一次未结束（或轮转中）时第二次点击明确拒绝「上一次手动执行尚未结束」，避免两个会话并发写同一份日报；同一会话也禁止并发手动执行。10 分钟未收到 `turn/end` 会释放锁并留日志。
- 回归：per-run 轮转新增「执行中不轮转」「执行结束才轮转」「删旧任务 actor=执行会话」三条断言；另覆盖同一天手动「立即执行」两次：执行期间任务行/会话不变、第二次在第一次未结束时被拒绝、两次执行结束后各自轮转并以各自执行会话为 actor。`npm test` 全绿，`npm run typecheck` 0 错误。

## 0.10.14 — 2026-11-27

- 预置发布可同时同步提示词和模型基线。指定本机目录时在宿主工作区注册并重新创建目标会话，通过官方 Schedule 原地切换目标，保留任务 ID、排期与历史。
- 日报、周报、月报、年度总结在实际知识库 data 根执行，提示词先核对当前目录及权限。DSH 收尾按结论、产出、证据或缺口呈现。
- 六项生产预置统一选择 goai 的 DeepSeek Flash，公开研究保留办公模式、报告模板与 PDF/Word 双格式。

## 0.10.13 — 2026-11-27

- 集成方可以显式发布预置提示词并同步恢复默认基线。普通界面编辑依旧保留出厂基线。

## 0.10.12 — 2026-11-27

- 主区「定时任务」页面在宿主裁切布局下可滚动至列表末尾，设置内嵌入口保持宿主滚动。

## 0.10.11 — 2026-11-06 恢复默认不再重复建任务

0.10.10 修复契约后，生产 3082 在 08:52 首次成功执行「恢复默认」，但一次建出 8 个任务：
每种预置任务（日报/周报/月报/年报）各两份（per-run + fixed）。

- **根因**：历史上 rebind（轮转/恢复默认重建）会在 `task-protection.json` 的 `defaults` 里留下
  「旧 id + 新 id」同标题成对基线；`restoreDefaults()` 逐条处理，旧 id 基线在官方目录里不存在 →
  各自 `createOfficial()` 一次 → 每个标题重复建任务。
- **修复**：`ProtectionStore.capture()` 按标题去重（存活任务的那条优先），只合并条目、不覆盖基线快照
  （基线是出厂配置，恢复默认要靠它修正用户编辑）；`restoreDefaults()` 加同标题跳过兜底。
- **回归**：`archive-preservation-test` 新增「同标题成对基线只重建一个任务」「重复恢复默认仍只保留一个」。
- **生产数据**：已删除 08:52 恢复默认产生的 4 个 fixed 重复任务；0.10.11 启动后首次 refresh
  会自动合并 `defaults` 里的成对条目（保留存活任务那条）。

## 0.10.10 — 2026-11-06 适配上游 Schedule v2 契约（生产故障修复）

生产故障：2026-11-01 02:52 本体重启后，上游 `@deepseek-ai/dsh-schedule` 升到 0.2.2-alpha.2
（`341ea6eea4 feat(schedule): integrate standalone tasks with the existing WebUI`），
公开服务契约整体改版；本插件仍按旧契约调用，导致新建任务、per-run 轮转、恢复默认、
编辑/删除全部失效。日志原始报错：

```
[dsh-scheduled-send] 「日报-每日日记收集」新建会话失败，任务保持原会话：新建官方任务失败（原任务未改动）：
timing must contain exactly kind and its matching selector.
```

- **create**：旧 `create(sessionId, {title,prompt,at?/daily?/…})`
  → 新 `create({title,prompt,timing:{kind,…},target?}, actorSessionId?)`。
  旧写法把 sessionId 当 request 传入，`request.timing` 为 undefined，校验器直接抛上面那条错。
- **update → edit**：旧 `update({sessionId,id,expected,title?,prompt?,change?})`
  → 新 `edit({id,action:'update',patch:{title?,prompt?,timing?,active?,target?},expectedUpdatedAt?})`。
- **delete → edit**：上游已无 `delete()`，改为 `edit({id,action:'delete',expectedUpdatedAt?})`；
  结果用 `deleted` / `code` 判断。所有删除调用（含 pause、到期、轮转回滚、半截交换收尾）统一走 `deleteTask()`。
- **catalog 条目**：上游 v2 不再有顶层 `sessionId`，目标在 `target.sessionId`；`status` 取值
  `active|paused|ended`。新增 `normalizeEntry()`：目标会话取 `target.sessionId`（`new` 目标除外），
  非 `active` 一律归一为 `inactive`，插件内部模型不变。同时兼容旧宿主（顶层 `sessionId`）。
- **history**：上游 v2 只要 `{id, limit, before?}`，不再传 `sessionId`。
- **乐观校验**：`expected` 记录改为 `expectedUpdatedAt`（取条目上的 `updatedAt`；旧宿主没有则不带）。
- 兼容取舍：`normalizeEntry` 对两种条目都成立；不引入新的 `as unknown`、不做静默降级。
- 测试：8 组测试的 mock 同步到 v2 契约（create/edit/catalog 的 target 形状），全绿。

## 0.10.9 — 2026-10-28 跨轮转的投递/执行历史聚合视图

0.10.8 的已知取舍：per-run 轮转 = 删旧任务建新任务，官方 `history()` 对新任务是空的，
用户看不到跨轮转的投递/执行历史。本版补上等价视图。

- 元数据新增**稳定任务键** `taskKey`（`tasks-meta.json` 的 `tasks.*.taskKey`）：创建时分配一次，
  per-run 轮转、暂停/恢复、归档迁移、恢复默认都继承——官方 task id 会被轮转换掉，不能当聚合键。
- 新增运行历史存储 `histories[taskKey] = { entries, dropped }`：每条含 `at`（本地时区展示）、
  `sessionId` / `sessionTitle`（这次投递落在哪个会话）、`messageId`（投递回执；手动执行 =
  `manual:<requestId>`）、`reason`（`scheduled` / `manual-run`）、`execution { status, durationMs,
  summary, error }`。
- 写入时机：官方投递回执一落地就记（**轮转之前**，记的是接收投递的会话）；「立即执行」也记一条；
  `turn/end` 把执行结果按「会话 + FIFO」吸附到对应条目。**按 `messageId` 幂等**，轮转前后不重复。
- 归因细节：定时投递有官方 framing（`source.kind='schedule'`）可归因；手动执行没有 framing，
  改为登记「这个会话刚发起的手动请求」，把该会话下一个非 framing 的 `turn/end` 归给它，
  所以手动执行也能显示执行成功/失败。
- 顺序兜底：模型快速失败时执行结果可能早于「投递记录被刷新读到」，先缓冲再在投递记录落地时补吸附
  （不会出现永远停在「投递成功」的行）。
- 上限每任务 200 条（`RUN_HISTORY_LIMIT`），超出丢最旧 + `dropped` 计数，页面显示「已截断」。
- 写元数据失败**不影响投递/轮转**：只写 console 与宿主 logger（journal 可查），历史留在内存里仍可读。
- 新接口 `POST /api/scheduled-send/tasks/run-history`（同样过宿主鉴权）：倒序返回，默认 50 条，
  附 `dropped/limit/total`；`TaskView` 增加 `runCount` / `historyTruncated` / `taskKey`。
- 任务页每个任务新增「运行历史（N）」展开面板：时间倒序、状态徽章（投递成功/执行成功/执行失败/中断）、
  会话标题 +「打开会话」、耗时/摘要/错误、手动执行标记；无记录时说明「官方历史在轮转时清空，
  这里记等价信息」；`fixed` 任务另可看官方投递历史。`fixed` 与 `per-run` 一律记录。
- 顺手修掉两处既有偏差（0.10.9 实测暴露,都不是本版新引入的语义）：
  1. 执行状态写回：轮转掉的旧任务 id 曾被 `set()` 重新建行（写进一条无主元数据），
     现在先按轮转映射把 id 归一到当前任务再写 `lastExecution`，历史吸附也随之找得对；
  2. 元数据对账时刻：`reconcile` 的 `snapshotAt` 原本取在**读官方目录之后**，导致同一次刷新里
     并发写完的元数据（`create()` 刚写的 `builtin`/`sessionMode`）被判成「官方已删」而删掉
     （隔离实测 1/6 概率丢 `builtin`，归档迁移后就丢了预置归属）。改为在刷新入口取时刻。
- 降级安全：`tasks-meta.json` 仍为 `version: 1`，0.10.8 读不认识的 `histories` 键会忽略；
  回滚后运行历史不再增长，原有任务/调度行为不变。

## 0.10.8 — 2026-10-28 每次执行新建会话（per-run 轮转）

用户要求（原话）：「日报-每日日记收集 任务会话 为什么会要绑定会话? 每天后续都有这个收集动作,
难道都要重新绑定?」——采集类任务每天一个会话、互不污染，不需要事后重绑。

- 任务新增 `sessionMode`：`fixed`（默认，一直追加到同一会话）/ `per-run`（每次执行新建会话）。
  `builtin` 的采集类任务（日报/周报/月报/年报）缺省即 `per-run`；单次任务（once/after）恒 `fixed`。
- **轮转**：官方 Schedule 的任务行只存一个 `sessionId` 且公开 `update` 不能改绑定
  （`packages/schedule/schedule/src/types.ts:424`），所以观察到一次投递（`lastDelivery.messageId` 幂等）后
  做一次「建新会话 → 建新任务 → 删旧任务」：新会话命名 `${任务名} · <本地日期时间>`、建后即退席，
  任务永远指向一个还没用过的会话；`title/prompt/frequency/endsAt/agentPreset/model/builtin/notify` 全部继承。
- **先建后删 + 半截交换自愈**：删旧失败则回滚新增的那条（任务回到原会话，不留重复）；进程若在两步之间退出，
  下次刷新按 `pendingSwap` 标记收尾，同一提示词不会投两次。
- **失败不静默**：轮转失败保留原任务继续按周期执行，页面显示原因（`rotateError`），
  同一次投递最多重试 2 次（刷新很频繁，避免每 5 秒重建会话）。
- 执行过的会话在 `turn/start` 后挂回工作区（沿用 0.10.7 口径），历史每天一个会话可直接点开；
  未执行的新会话保持退席，不会被 web「新会话」抢走。
- 页面：表单加「每次执行新建会话」开关（单次任务禁用并说明原因）、列表显示模式徽章与
  「本次执行会话 / 下次目标会话」、per-run 增加「打开上次会话」。
- 顺带修掉一个并发竞态：`reconcile` 现在只删「快照取样时刻之前就已不在官方表里」的元数据
  （`bridge.start()` 的非阻塞刷新曾把紧接着 `create()` 写入的 `builtin/sessionMode` 抹掉）。

## 0.10.7 — 2026-10-28 新建会话不再被任务标题污染

用户报告（生产 3082）：在任务所在工作区点「新会话」，会话名每次都被写成定时任务标题
（截图里是「月报-月报总结」）。根因不在通知插件：插件为任务新建的会话**已被重命名为任务标题
却仍是宿主的「空白会话」**，而 web 端「新会话」会把工作区里第一个空白会话交给
`session.create` 复用（`deepseek-harness/packages/client/ui-workspace/src/client/navigation.ts:243`
→ `packages/api/session-controller/src/agent.ts:399`），于是用户的新会话直接就是任务会话。

- 任务会话建好即退席（`workspace.detachSession`）：不再出现在工作区列表，也不会被「新会话」选中。
- 首次真实投递（官方 schedule framing）或「立即执行」后自动挂回工作区，用户仍能点开看历史；
  此时会话已有真实轮次，不可能再被复用。
- 启动时一次性迁移旧版本留下的空白任务会话（仅限插件建过且从未投递过的）。
- 只改成员席位，不改调度、投递、命名；官方 Schedule 与会话日志格式不变。

## 0.10.6 — 2026-10-27 默认模型配置恢复

- 恢复默认时清除基线之外新增的任务模型覆盖；新增回归验证。
- 包含 0.10.5 的公开会话导航和归档保护、暂停/恢复能力。

## 0.10.5 — 2026-10-27 真实宿主导航修复

- 任务的「打开会话」迁到当前公开 `uiWorkspace.openSession`；旧 `sessions.open` 已不存在，不再静默隐藏按钮。
- 包含 0.10.4 周期任务归档保护、默认恢复与预置暂停/恢复。

## 0.10.4 — 2026-10-27 周期任务归档保护、暂停与默认恢复

- 核实官方 `workspace/session-stop` 会删除关联任务；周期配置快照识别已归档来源，通过公开服务迁到新任务会话，避免任务永久消失。一次性任务、显式删除、截止到期维持原语义。
- 预置基线持久化，任务页加入恢复默认配置预览与确认；先备份，只重置/补齐预置项并保留暂停状态。
- 预置任务以暂停/恢复替代删除；暂停状态跨重启，恢复不重复创建，已有模型执行继续完成。
- 保留 0.10.3 的 `sessions` 注入修复，增加公开 `workspaceRegistry` 依赖；所有新增端点保持鉴权。

## 0.10.3 — 2026-10-26 修复「现有会话」创建路径

用户报告（生产）：定时任务表单选「现有会话」保存必报
`cannot get property "sessions" without inject`。

- 根因：`host/bridge.ts` 解析「现有会话」目标时读取 `ctx.sessions`，
  但 `src/index.ts` 的 `export const inject` 未声明 `sessions`——违反本仓铁律 6
  （Host 侧 `ctx.*` 取用的服务必须 inject 声明），宿主拒绝向该 Context 提供该服务，
  属性访问即抛错。`?.` 可选链拦不住：错误发生在属性 getter 上，不在调用上。
  「发送到→现有会话」自引入该路径起 100% 不可用（API 与 UI 同因）。
- 修复：`inject` 补 `"sessions"`（一行）；行为无其他变化。
- 验证口径：安装重启后对活实例 `POST /api/scheduled-send/tasks`
  带 `sessionId` 应返回任务对象（旧版返回 `ok:false` + 上述报错）。

## 0.10.2 — 2026-10-26 官方壳层 UI 移交 dsh-ui-shell

用户要求：把「改官方 UI」的那部分从本插件摘出去，集中到一个 UI 插件管理。

- 移除 `sidebar.brand.name` / `sidebar.brand.mark` 两处注册与 `BrandHidden` / `BrandShift` 组件、
  `.dss-logo-shift` / `[data-dss-brand]` 样式：品牌区隐藏与「收起侧栏」按钮落位改由
  **`dsh-ui-shell` 0.1.0** 接管（同一 single 插槽只应有一个占位者，避免多插件抢注）。
- 本插件此后只注册自己的业务插槽：`sidebar.panellist`（定时任务页）、`main`、
  `conversation.input.right`（⏰ 定时）、`conversation.input.dock`（一次性任务 dock）、
  `settings.section`。
- 行为不变：外观与 0.10.1 一致，差异只在归属。

## 0.10.1 — 2026-10-26 输入框 dock 只展示一次性任务

用户反馈（生产）：新开一个对话框，顶部的「定时任务（1）」就跟着出现（月报任务），
周期任务常驻会话输入框上方，任务一多后续会话就乱。

- 根因：dock 过滤只按 `sessionId + status=active`，不看频率；月报任务的投递会话恰好是
  用户新开的那个会话，于是周期任务被渲染出来。
- 新增共享判定 `isOneShotFrequency()`（`once` / `after` 为一次性；`every`/`daily`/`weekly`/`cron`
  为周期）；dock 过滤改为 `sessionId + active + 一次性`，周期任务不再进入 dock，统一在
  「定时任务」页管理。
- 回归：`test/ui-hooks-regression-test.mjs` 补 dock 用例（同一会话下周期任务不渲染、
  一次性任务渲染）——不靠人工看图。

## 0.10.0 — 2026-10-26 预置任务 / 自定义任务分组

用户需求：页面区分「插件默认定时任务」（如工作台四报：日报/周报/月报/年报）与用户自建任务，
tab 切换展示。

- 元数据/契约新增 `builtin` 标记：`TaskCreateRequest.builtin`（脚本/集成方创建时声明；
  UI 新建恒为用户任务）、`TaskUpdateRequest.builtin`（切换归属）、`TaskView.builtin`（列表透出）。
- 任务页头部新增 tab：「自定义任务（n）/ 预置任务（n）」；统计徽章、待执行/已结束分组、
  清理已结束均作用于当前 tab；预置 tab 空态给出 builtin=true 创建口径说明。

## 0.9.5 — 2026-10-26 收起按钮与新会话按钮并排（不重叠）

用户反馈（生产）：收起按钮叠在「新会话」按钮右端，两个框重叠难看。

- 新会话按钮经 `.dss-logo-shift + button` 让出右端 40px；收起按钮绝对定位落进该空档
  （`top:calc(100% + 9px); right:0`，与其垂直居中对齐）——两按钮矩形不相交。
- 隔离 3084 + 生产 3082 Playwright 断言：对齐、不重叠、折叠轨道标识可见、点击可展开、console 零报错。

## 0.9.4 — 2026-10-26 折叠轨道恢复「展开侧栏」可见标识

用户反馈（生产）：侧栏折叠后顶部展开按钮没有可见标识（悬停才有），不友好。

- 根因：轨道展开按钮的 railMark 与品牌区共用 `sidebar.brand.mark` 插槽，0.9.2 把 mark 注册成空
  实现时一并清掉了它。
- mark 插槽改渲染面板线条图标（`data-dss-brand="mark"`），CSS 按容器区分：默认隐藏（展开态品牌区），
  `[class*="railMark"]` 内显示（折叠轨道）；悬停换官方 panelIcon 的行为不受影响。

## 0.9.3 — 2026-10-26 收起按钮并入「新会话」行

用户反馈：品牌区移除后顶行空着，「收起侧栏」按钮应放到「新会话」旁边。

- 官方对收起按钮/新会话行**没有插槽**，实现为：`sidebar.brand.name` 注册 `BrandShift` 组件，
  挂载 effect 用自身 DOM 位置 `closest('div[data-window-drag]')` 找到 logoRow 打标记类
  `dss-logo-shift`（卸载即摘除），纯 CSS 压扁顶行（60→14px）并把收起按钮绝对定位到新会话行右端。
- **不搬 DOM 节点**（手动移动会被宿主折叠动画重渲染吞掉）；`:has([data-dss-brand])` 排除品牌按钮，
  macOS 顶栏布局（收起按钮不在 logoRow）自动不命中、不移位。

## 0.9.2 — 2026-10-26 品牌区整块移除

用户反馈：0.9.0 的「收缩成一行」不算去掉，要求彻底移除左上角 DSH 构建标识。

- `sidebar.brand.name` / `sidebar.brand.mark` 注册空实现（`BrandHidden`），「DSH · 本地构建」与
  版本徽标整块不再占纵向空间；外层品牌按钮（点击=新会话）由官方容器保留，功能无损失。
- 构建门禁新增 `sidebar.brand.name|mark` 插槽断言；桌面版装了 ui-brand-official 时让位（catch 跳过）。

## 0.9.1 — 2026-10-26 弹窗高度修复

用户反馈（生产）：「添加定时任务」弹窗在常见视口下过高，底部「取消/创建任务」被屏幕裁掉。

- `.dss-modal` 改 `max-height:calc(100vh - 48px)` + `overflow:hidden`；
  表单容器加 `dss-modal-form`（`flex:1;min-height:0;overflow:auto`）——**表单区内部滚动**；
  `.dss-modal .dss-actions` 改 `position:sticky;bottom:0`（带背景）——**按钮恒可见**。
- 提示词 textarea 默认高度 120→88px，减少滚动需求。
- 隔离实例复验（1440×960）：弹窗完整含按钮一屏出镜，截图 `screenshots/03-create-dialog.png`。

## 0.9.0 — 2026-10-26 事件形状修复 + 目标会话/preset/模型

**修复（生产实测定位）**：`session/event` 的 `user/message` 载荷把 `content/source` 直接挂在
`data` 下（`assistant/message` 才有 `data.message`）；0.8.x 按 `data.message` 解析导致执行状态
全链路静默（`lastExecution` 不写、notify 不推）。`bridge.ts` 改读 `data.message ?? data`；
smoke-test 新增真实形状回归用例（turn/start→schedule 投递→assistant→turn/end →
ExecutionUpdate + meta 写回）——此链路此前无离线覆盖，是漏检根因。

**新增（用户需求：WorkBuddy 式表单补齐三项控制）**

- **发送到**：`新建任务会话`（选工作区，行为同前）/ `现有会话`（会话下拉，来自
  `sessions.list.getSnapshot()` 活读，含标题与当前 preset 展示）。
- **Agent 模式（preset）**：仅新会话可选（官方 `SessionCreateRequest.agentPreset` 创建时一步绑定；
  现有会话 preset 首轮后锁定，表单只读展示）。清单数据源 `remote.agentPresets.list`（8s 超时 +
  失败降级"留空用默认"）。
- **执行模型**：下拉数据源 `remote.session.modelCatalog`（10s 超时）；保存时经公开方法
  `sessionController.selectModel` 应用到绑定会话（与手动切换同链路，**会同步更新全局默认模型**，
  表单已注明）；模型不可用即创建失败，不建半坏任务。meta 记 `model {provider,model,label}`，
  列表行展示模型徽章；编辑可换模型，`model:null` 仅清记录不回滚。
- 类型面：`ModelRef`、`TaskCreateRequest.agentPreset/model`、`TaskUpdateRequest.model`、
  `TaskView.agentPreset/model`；`SessionControllerLike` 补 `agentPreset?` 与 `selectModel?`。
- client `inject` 增 `remote.agentPresets`、`remote.session`。
- **品牌区收缩**（用户反馈：左上角「DSH 本地构建 + 版本徽标」两行占纵向空间）：注册 single 插槽
  `sidebar.brand.name` 为一行紧凑文字（官方外层「点击=新会话」保留）；已有占位者（如桌面版
  `ui-brand-official`）时让位跳过。`sidebar.brand.name` 进产物门禁。

## 0.8.1 — 2026-10-26 隔离实测修复

- **工作区下拉实时化**：注册时静态快照在启动早期为空 → 「没有可用工作区」。改为 `entry.ts`
  提供 `getWorkspaces()` 活读器（每次渲染 `ctx.get("workspaces")?.list.getSnapshot()`），
  `TaskModal` 用活读器取目标工作区列表。
- **验证收口**：Playwright（3084 隔离实例）确认侧栏「定时任务」出现、官方「自动化任务」隐藏、
  建表单条任务成功、console 零报错；`scripts/e2e-3082.mjs` 重写为新 `/tasks` 契约
  （token→cookie 原生鉴权、create/list/update/delete 探针），对隔离实例全通过。
- 删除旧自建调度器残留 `src/host/scheduler.ts`（0.7.x 形态退役）。

## 0.8.0 — 2026-10-26 复活重构：调度整体复用官方 Schedule 服务

需求（用户）：像 WorkBuddy 一样按「名称/提示词/频率/有效期/工作区/通知」定时执行提示词，
并把执行状态经 dsh-notify-alert 推到微信；官方「自动化任务」UI 不再展示，日常用本插件。

- **引擎替换**：删除自建定时器/队列表，任务真身 = 官方 `ctx.schedule`
  （`at/after/every/daily/weekly/cron`，`catalog/create/update/delete/deleteInactive/history`），
  持久化、重启恢复、错过补投、会话投递全部复用官方实现；插件只做控制面。
- **新表单与页面**（WorkBuddy 式）：`TaskModal`（名称/提示词/频率 5 种/有效期/工作区/通知勾选/
  展示性「允许完全访问」说明）；主页面 `TaskPage`（统计 + active 列表 + 已结束折叠 + 一键清理）；
  侧栏入口 `sidebar.panellist: scheduled-send`（「定时任务」）；输入框快捷一次性排期
  （`conversation.input.right` + `dock`）。
- **工作区任务会话**：`create` 未指定 sessionId 时自动
  `sessionController.create({workspaceId})` + `rename(任务名)`，任务绑定新会话。
- **有效期**：`endsAt` 落插件元数据 `tasks-meta.json`（`MetaStore`，原子写 + 对账 `reconcile`），
  到期分片定时器（>2^31ms 拆段）自动删官方任务。
- **执行状态观察**：`session/event` 上解析官方 schedule framing
  （`[SCHEDULE REMINDER]` / `[SCHEDULE REMINDER BATCH]` 的 `schedule_id_json`/`reminders_json`），
  `turn/end.reason.kind` → `success/failed/aborted/blocked/max-tokens/interrupted`（forked 不通知），
  写回 meta 并暴露 `ExecutionUpdate`；通知发送由 dsh-notify-alert ≥0.9.0 独立观察同组事件完成，
  **无插件间依赖**。
- **鉴权补齐**：`/api/scheduled-send/*` exact 路由绕过 `/api` 前缀鉴权，每条路由显式
  `connection.requestRejection({headers})`（401/403 JSON）。
- **类型解耦**：不 import `@deepseek-ai/*`（构建解析不到，TS2307）；`bridge.ts` 以本地结构化
  接口（`ScheduleServiceLike` 等）声明宿主面。
- 路由新契约：`GET/POST /tasks`、`POST /tasks/update|delete|delete-inactive|run|history`；
  旧 `/jobs*` 全部退役。测试重写（smoke/routes/ui-hooks 对 `ScheduleBridge`/`TaskPage`）。
- 官方 UI 隐藏口径：profile patch `- id: ui-schedule` + `disabled: true`（host `schedule` 服务不受影响）。

> 归档与复活：2026-10-18 曾以 0.7.4 归档至 public 仓 `IamWWT/dsh-scheduled-send`；
> 2026-10-26 解除 archived，回到 `dsh-plugins/` 目录继续维护（该目录始终是独立 git 仓库）。

## 0.7.4 — 2026-09-25

改进插件页面布局、窄容器适配与键盘焦点；具体范围和验证见 `docs/需求/BRD-20260925-experience.md` 与 `docs/管理/PP-20260925-experience-计划.md`（原 `docs/specs/20260925-experience/` 目录已不存在）。

版本策略：安装一律走 **tgz**（`pnpm check` → `npm pack` → `dsh-dev plugin --profile web add <tgz>`，
重打包必须升版本号；**不使用 link 安装**），每次发布新版本**必须**同步
`package.json.version` / `src/index.ts` VERSION / tgz 文件名 / 文档提及（四处一致）。

> 仓库：本插件是 `IamWWT/dsh-plugins`（private monorepo）的子包——全部自研代码的唯一仓库。

## 0.7.3 — 2026-09-24 跨平台构建：`pnpm check` 在 Windows / Ubuntu 都真正可跑

v0.7.3 之前 `pnpm check` 在干净克隆上**必然失败**，且失败点有三处，互相掩盖：

1. **门禁报「lib/index.js 无法加载」**：`await import(hostFile)` 传的是裸盘符路径
   （`D:\...`），Windows 上 ESM loader 判为协议 `d:`，抛
   `ERR_UNSUPPORTED_ESM_URL_SCHEME`。→ 改用 `pathToFileURL(hostFile).href`。
2. **tsconfig 解析不到类型**：
   - `tsconfig.json` 写死 `typeRoots: ["./node_modules/@types"]`，而本插件按布局红线
     不放 `node_modules` ⇒ 恒报 `TS2688: Cannot find type definition file for 'node'`。→ 删除该字段，
     由 `scripts/build.mjs` 注入 `--typeRoots`。
   - `tsconfig.client.json` 的 `types: []` 关掉了全部自动类型包含，而它的 `include`
     覆盖 `src/shared/**`，其中 `dsh-home.ts` 用到 `node:path`/`node:os`/`process`
     ⇒ `TS2591` ×4。→ 改为 `types: ["node"]`。
   - 客户端 `require("react") as typeof import("react")` 需要 `@types/react`，而
     harness/profile 只把少数 `@types` 提升到 `<dir>/@types`（实测只有 node/jsdom 等），
     react 只存在于 pnpm store ⇒ `TS2307: Cannot find module 'react'`。→ `findTypeRoots()`
     补探 `<dir>/node_modules/.pnpm/@types+<pkg>@<ver>/node_modules/@types`（按包名去重，
     不引入同名包的第二份来源）。
3. **tsc 启动方式不跨平台**：`findTsc()` 返回 `typescript/bin/tsc`（无扩展名的 JS 文件，
   靠 shebang 执行），旧代码直接 `spawnSync(tsPath, ...)` ⇒ Windows 上 ENOENT。
   → 改为 `spawnSync(process.execPath, [tsPath, ...])`，并在失败时打印 `r.error`。

**文档同步**：README 原写「react 类型经 `paths` 映射到 pwb（个人工作台）的 `@types`」——
该做法（`node_modules_types` 借外部 @types）已被门禁 1 明文禁止，属失效描述；改为记录
现行「平台侧 @types + pnpm store 补探」机制（新增「开发期类型检查（跨平台）」一节）。

> 验证：`node scripts/build.mjs --no-typecheck` 门禁全过；两个 tsconfig 直跑 tsc 均 0 错误；
> smoke / routes 16 / session-opener 3 / session-meta 4 / ui-hooks 回归 全绿。

## 0.7.2 — 2026-09-13 设置面板空白最终根因：#310 hooks 顺序 + 可测化回归

用户贴出 v0.7.1 错误边界捕获的错误码 **#310（Rendered more hooks than during the previous render）**。

**真正根因（第三层，前两轮都未命中）**：v0.6.2 给 JobList 加「分组折叠」时，
把 `useState(collapsed)` 写在了 `if (p.jobs.length === 0) return` **之后**——
- 首次渲染 jobs=[]（fetch 未返回）→ 只执行 3 个 hook → 提前 return；
- 数据到达 jobs 非空 → 执行 4 个 hook → **hooks 数量跨渲染漂移 → React #310**；
- #310 被框架 SlotErrorBoundary 吞成空节点 = 「设置面板空白」（v0.7.0 修的 createElement
  与 v0.7.1 修的 SettingsSection 条件 hook 都是必要但非充分的修复）。

**修复**：JobList 全部 hooks（editingId/editText/viewJob/collapsed）移到组件顶层、
任何条件 return 之前（空态 return 改为在 hooks 之后）。

**可测化（为什么之前测不出）**：smoke/routes 不渲染 React；SSR 每次独立渲染不触发
同一 root 的状态漂移。新增 `test/ui-hooks-regression-test.mjs`：react-dom/client + jsdom
+ **ErrorBoundary** 渲染同一 JobList 两次（jobs=[] → jobs=[...]），边界捕获 #310 即失败。
已实测：构造 bug 形态 → 测试退出 1（捕获 "Rendered more hooks"）；修复形态 → 退出 0。

**防再犯铁律**：客户端组件内**所有 hooks 必须位于组件顶层、任何条件 return 之前**；
UI 行为差异（渲染/折叠）用三元/子组件实现，不用提前 return 绕过 hooks。
## 0.7.1 — 2026-09-13 设置面板空白二次根因：条件 hook + 错误可见化

用户复报「设置面板仍空白」。v0.7.0 修复了「组件直接函数调用」但仍空白，二次取证：

**根因（第二层）**：`SettingsSection` 内部按
`typeof p.useSessions === "function" ? p.useSessions : fallback` 条件调用 hook。
React 要求 hooks 数量/顺序跨渲染**恒定**；standard props（useSessions）注入时序变化会让
首帧 4 个 hook、后续 5 个 → `Rendered more hooks than during the previous render` →
渲染崩溃 → 被框架 SlotErrorBoundary 吞成**空节点**（用户看到的就是"空白"，无任何报错线索）。

**修复（三层）**：
1. **消除条件 hook**：`SettingsSection` 不再按 typeof 决定是否调 hook，改用无条件 `useState`
   保证 hook 数量恒定；会话元数据（标题/cwd）改为 entry 层经 `sessions.list.getSnapshot()`
   **同步快照**算好普通对象传入（无 hook）。
2. **错误可见化**：`settings.section` 外层包 `SectionErrorBoundary`——若仍渲染抛错，
   显示确切错误信息 + console.error（不再被吞成空白），并把 `[scheduled-send] sessions 服务`
   诊断（hasService/hasOpen/metaCount）输出到控制台。
3. **注册形态保持**：createElement 渲染（v0.7.0）+ 门禁防直接调用（保留）。

## 0.7.0 — 2026-09-11 设置面板空白根因修复 + SDD 完整闭环

- **修复设置面板「定时发送」内容空白（本轮核心）**：根因是 `entry.ts` 中 `settings.section`
  注册把 `SettingsSection` 组件**当普通函数直接调用**（`(ui.SettingsSection)(props)`），而非
  `React.createElement`——React 规定组件必须经 createElement 渲染，直接调用会让组件内部
  hooks（useState/useEffect/useSessions）归属错乱，渲染异常 → 面板空白。
  对照：dock/⏰ 标识直接传组件引用（框架 createElement）因此正常，设置面板是唯一错误形态。
- **构建门禁防回归**：`build.mjs` 新增组件注册形态断言——禁止 `SettingsSection)(` 直接调用、
  必须 `createElement(ui.SettingsSection`；已实测改回直接调用 → 构建失败。
- **按 SDD 完整闭环**：`docs/需求/BRD-001-complete-feature.md` 与 `docs/管理/PP-001-complete-feature-计划.md`／`-任务.md`（原 `docs/specs/001-complete-feature/` 目录已不存在）冻结完整需求与验收
  标准（A1–A8），经用户确认后实现；dock 范围确认=当前会话。
## 0.6.2 — 2026-09-11

- **对话输入区定时排队 dock**（`conversation.input.dock`，order 30，原生 QueueDock 之后）：
  当前会话的 pending 定时任务以原生排队样式展示，**每行前置「⏰ HH:MM:SS 发送」** + 剩余时间 + 内容预览 + 撤回；
  空则不渲染（与原生 QueueDock 语义一致）。
- **设置面板任务按状态分组**：待触发 / 已发送 / 失败 / 已撤回 四组；
  完成态（sent/missed/cancelled）**默认折叠**，点标题行展开（款式 ▶/▼），pending 默认展开。
- 构建门禁新增校验 `conversation.input.dock` 插槽注册。

## 0.6.1 — 2026-09-11

- **修复「打开会话」仍失败**：client `inject` 漏声明 `sessions`（harness 中 ui-workspace/ui-reference
  均在 inject 显式声明 `'sessions'` 才能 `ctx.get('sessions')` 拿到绑定的服务）；已补
  `inject: ["slots","timer","sessions"]`。
- **任务列表信息增强**：完整展示 sessionId，并新增会话**标题**（displayTitle/title）与**工作目录 cwd**
  （数据源 = dsh `useSessions` 投影，`shared/session-meta.ts` 纯函数派生，可单测）。
- **跳转可观测性**：sessions 服务未注入时，设置面板显示「⚠️ 打开会话不可用」提示 + 控制台
  `[scheduled-send] sessions 服务` 诊断；「打开会话」按钮不再静默消失（缺失时点击有明确文案）。
- 新增 `test/session-meta-test.mjs`（4 项）。

