# Orbit Wiki 契约（v1，阶段 1）

**状态**：任务「T2 wiki 契约、迁移与共享类型」的产物，是项目「Orbit Wiki · 阶段 1」其余任务（T3 写入口与 REST、
T4 检索、T5 runner 工具、T6 推送、T7 实时事件、T8–T10 客户端）的接口来源。任何闭集、状态、限制、生效策略或拒绝码的
改动，都先改 [`contracts/wiki.contract.json`](../contracts/wiki.contract.json)：它是手写的权威，本文只是把它讲成人话，
两者不一致时以 JSON 为准。

**基线**：`origin/main` = `083d61fc5a853af1c0fc65b9b681eb37a8e8d56e`（2026-09-25 12:35 +02:00）。

**阶段 2 的增补（判据 7：审阅模式，2026-09-27）**：space 设置 `reviewMode`（Manual / Tiered / Automatic）、两个新 trust
`auto` 与 `unreviewed`、五条安全底线、抽检、整次撤回与逐条 Reject，见新增的 §7.3；迁移
`0311_wiki_review_modes`；各节里受影响的地方已随之改写。JSON 里对应的是 `reviewModes` 一节。

**判据 7 第 3 版（owner 2026-09-27）：Automatic 先核实再生效**：Automatic 收下的 op 先进入「待核实」
（op 决定 `verifying`），由 `orbit wiki verify` 用干净的 Claude Code 调本地模型给出四种结论之一再按结论生效；核实结论
留痕在 op 上；拒绝率超阈值自动退回 Tiered；Automatic 默认不发抽检卡；抽检卡不再占 30 条待审名额。见 §7.4，迁移
`0312_wiki_verification`，JSON 里是 `reviewModes.verification` 与 `agentSurface.verify`。

**判据 2（阶段 2，2026-09-28）：案卷与游标**：space 设置 `maintenance`（默认关闭、只有 owner 能改，打开时建隐藏的
「Wiki maintenance」清单）、维护会话的判定、服务端确定性抽取的会话案卷、`wiki_cursor` 的水位与 backlog、两个新拒绝码
`WIKI_CURSOR_BEHIND` / `WIKI_CURSOR_INVALID`，见新增的 §16；迁移 `0315_wiki_cursor`，JSON 里是 `space.settings.maintenance` 与
`maintenance` 一节。

**判据 9（阶段 2，2026-09-28）：文档视图 · 生成**：主题有显示名和所属大类（`wiki_topic.category`，六类闭集）；每个主题一篇由
本地模型从 active 条目写成、句句带脚注的文章，大主题拆成子主题文章加一篇总览，存进可丢弃的缓存 `wiki_topic_summary`；
归主题先看条目锚到的代码路径；脚注和字数由代码校验；一个新拒绝码 `WIKI_ARTICLE_STALE`，见新增的 §18；迁移
`0317_wiki_topic_articles`，JSON 里是 `articles` 一节。

**判据 11（阶段 2，2026-09-29）：Wiki plan**：写文档之前先有 plan——大类、文档、每篇的读者与范围、大纲，以及每一节从哪里取材；
本地模型起草，服务端检查闸把关（schema、篇数、受保护的篇、引用），owner 只经 JWT 门确认；plan 留版本，已确认的版本不再改动；
维护作业落不进任何一节的知识产出「plan 修改建议」，owner 接受后才变成新草稿。三个新拒绝码 `WIKI_PLAN_GATE` /
`WIKI_PLAN_STALE` / `WIKI_PLAN_UNCONFIRMED`，写文档的入口先调 `requireConfirmedPlan`，见新增的 §21；迁移 `0325_wiki_plan`，
JSON 里是 `plan` 一节。

**判据 9 第 2 版（阶段 2，2026-09-29）：文档**：给人读的主视图改为按确认的 plan 逐节写的文档；脚注指向一手原文（设计文档、代码、
契约带 `path@sha#L起-止`，会话记录带 id 与字符区间）并附逐字引文，条目只作 via entry；会话记录的引文由服务端重读原文逐字核对，
仓库引文收 runner 在某 sha 上的核对；逐句存状态与脚注明细，超过 5% 无出处或核对不过整篇待审；某节材料指纹不变不重写，每节记下
生成时的 origin/main 提交；条目被拒、退役或锚点失效时经它引用的句子撤下；一个新拒绝码 `WIKI_DOC_INVALID`，见新增的 §22；
迁移 `0326_wiki_docs`，JSON 里是 `docs` 一节。§18 的按主题文章保留，直到客户端切换。

**服务端执行 P1a（项目「Wiki 服务端执行与 System model」，2026-10-07）：wiki-worker 与 System model**：新增 compose 服务
`wiki-worker`（与 apiserver 同一镜像，换入口），System model 的地址和 key 只配给它；worker 每 10 秒探测 `{base}/health`，把模型状态
和自己的心跳写进单行表 `wiki_model_status`；apiserver 经 `GET /api/wiki/system-model` 只给出模型名和状态，心跳过期时是
`worker_not_running`。流式客户端（`/v1/messages`、SSE、单次超时、空闲断开、取消、错误分三类）也在这一期；作业表、请求队列和执行器开关在
P1b。见新增的 §23，迁移 `0400_wiki_model_status`，JSON 里是 `systemModel` 一节。

**服务端执行 P1b（2026-10-08）：作业与模型请求队列**：新增 `wiki_job`（服务端作业的领取、租约、代数、重试，同一空间同时只跑一个）
与 `wiki_model_request`（所有模型调用的持久化队列：`(job_id, step, unit, attempt)` 唯一即断点，advisory 锁里数在途数再按并发上限
领取，中断的请求带着 partial 重排队）；`wiki_maintenance_run` 与 `wiki_plan_job` 增加 `job_id`、`task_id` 改为可空；执行器开关
`ORBIT_WIKI_EXECUTOR`（默认 `runner`，行为不变）在这一期只由 worker 读；作业种类先只有端到端验证队列用的 `smoke`。见新增的 §24、§25，
迁移 `0401_wiki_job`，JSON 里是 `jobs` 与 `modelQueue` 两节。

**服务端执行 P4（2026-10-08）：文章**：执行器把账号交给服务端时（`server`，或 `canary` 名单内），主题文章由 wiki-worker 的
`articles` 作业用 System model 写：维护运行成功结束、记下了 op、且不在追赶期时，服务端给该空间排一个文章作业（owner 2026-10-08 定），
只重写指纹变了的主题；文章的 ref 取空间最近一份仓库快照的 sha，没有快照就先请求一次。runner 门对这样的账号回新拒绝码
`WIKI_SERVER_EXECUTES`（409），`orbit wiki articles` 读到它就说明文章由服务端写、不调模型、以 0 退出。runner 模式下一切照旧：
维护运行自判据 3 第 3 版起不再重写文章。见新增的 §18.8，JSON 里是 `articles.serverExecution`、`articles.job` 与
`jobs.kindRuns.articles`。

**服务端执行 · 回退收尾（2026-10-09）：`jobs.executor.rollback`**：执行器改回 `runner`（或账号离开 `canary` 名单）时，服务端在途的
作业和请求此前没有任何代码收尾，留在 `running` 的 `maintain` 作业还会堵住维护触发器、让空间两条路径都没有维护（2026-10-08 生产事故）。
现 apiserver 启动时清扫一遍：作业与它的模型请求、仓库操作置为 `cancelled`（按 0401 约束清错与租约列），maintain 的运行记为
`failed` / `infra` 且不计连续失败，plan 作业随之以失败结束并保留来源，verify 留下的 `verifying` op 由下一次维护运行收养；触发器
只在服务端执行该账号时才查 `unfinishedMaintainJob`。见新增的 §24.9，JSON 里是 `jobs.executor.rollback`，实现在
`src/apiserver/src/wiki/wiki-executor-sweep.ts`，pg spec 是 `wiki-executor-sweep.pg.spec.ts`。（P11 随执行器开关一起删除，见下面 P11 一条。）

**服务端执行 · 文档两个 bug 与作业重试上限（2026-10-09）**：重开 canary 后生产上暴露的三处。一是会话条件的 `projects` 有两种写法——存下的版本
是项目 id，plan 的读（`plan.reads.version`）是 `{ id, title }`——维护作业的文档步骤读的是后者，把对象当 id 传给 `::uuid[]`，报 22P02、
一节也没写；现在每个读会话条件的地方都把两种写法统一读成 id 列表（`docs.material.projects`，§22.10）。二是服务端文档构建在两节同时用到
同一个文件时，后一节等不到前一节的读取就展示它，报「was shown before it was read」，owner 确认的 v27 一直建不出来；现在一节要等别的节
已经在读的文件读完（`docs.build.server.shown`，§22.13）。三是作业的 infra 重试没有上限，这样的断言错误每次空间空出来就再失败一次；
现在最多试 `maxAttempts` = 10 次，意外的错误（断言、类型错误）最多 `unexpectedMaxAttempts` = 3 次，到上限就以失败结束，错误写在作业上，
它的运行行或 plan 作业在同一个事务里收尾（`jobs.retry.limit`，§24.4）。

**服务端执行 P11（2026-10-19）：删除旧路径与合同清理**：wiki 的 runner 路径整个删掉。删掉的有：维护会话机制——隐藏的「Wiki maintenance」
清单与它的任务、维护会话的认领（能力 `wiki-maintenance-run/v1`、`isWikiMaintenanceSession`、干净启动）、死任务的重跑与关单、任务的验收命令
`orbit wiki check`；runner 侧的模型流水线与它们的 CLI 动词——`orbit wiki maintain`、`orbit wiki check`、`orbit wiki plan draft|revise|check`、
`orbit wiki docs build`、`orbit wiki articles`，以及只给维护运行用的 `orbit wiki dossier`、`orbit wiki cursor advance`、`orbit wiki anchors verify`；
本地模型调用（`askWiki*`、干净的 `claude -p --bare`）；它们用的全部 runner 门路由（`…/maintenance/*`、`…/plan`、`…/plan/drafts`、`…/plan/proposals`、
`…/plan/job*`、`…/plan/check`、`…/plan/materials`、`…/docs*`、`…/article-plan`、`…/articles/:slug(/input)`、`…/anchors`、`…/anchor-checks`、`…/cursor`、
`…/dossiers`、`POST …/imports`、`POST …/verifications`）；拒绝码 `WIKI_NOT_MAINTENANCE_SESSION`、`WIKI_PLAN_NO_JOB`、`WIKI_RUNNER_EXECUTES`。
`settings.maintenance.provider` 不再读、也不再查（老客户端写来的值静默丢掉），plan 作业也不再建成任务。执行器开关同样删掉（owner 2026-10-18
的决定，卡片 34iAuONJEvJY2LIpuSMu4）：`ORBIT_WIKI_EXECUTOR`、`ORBIT_WIKI_EXECUTOR_CANARY_OWNERS` 没有代码再读，服务端执行每个账号，apiserver
启动时的回退清扫（`jobs.executor.rollback`）一并删除。**没有回退**：要暂停 wiki 的模型工作，停掉 `wiki-worker` 容器，或用 `ORBIT_WIKI=off`
关掉 wiki（§24.5）。runner 上留下的是仓库操作（`wiki-repo-op/v1`）、四个 MCP 工具和 `orbit wiki search|get|propose|note|import|verify`；`import` 与
`verify` 只交给服务端、等它做完（§5.1、§11）。下面各节写 runner 路径的地方已改成现状，或注明 P11 删除；前面各期的增补原样留作历史。

**Wiki 聊天（项目「Wiki 聊天窗口：边聊边改」，契约任务 C2，2026-11-06）**：设计 `docs/wiki-chat-design.md`（main `850ec365b`）§3–§8 与 §12，
效果图 `docs/mocks/wiki/42-wiki-chat`。wiki 各页右下角的圆按钮打开一场停靠在页面里的聊天：一场普通会话，跑在 owner 为这个 space 选定的
workspace 上，独立 worktree，起点是 `origin/main`；agent 只起草，owner 在 owner 门上按 Apply 才写，按下即 confirmed、不走核实，受影响的节定向重写，
每次重写都留一版。新增三节：`chat`（§28：聊天会话的绑定、workspace 的选择与记住、SOURCE、附注、草稿与它的状态、按压门、圆按钮与「等你」、英文文案）、
`docs.follow`（§29：跟进作业 `docs_follow`，沿用 10-09 设计 §12.1、去掉 runner 路径）、`docs.versions`（§30：节的留版、对照与恢复）；
改了 `agentSurface`（`agentSurface.chat`：聊天里 `wiki_propose` 的所有 op 与 `wiki_note` 的 `corrects` 成草稿，新工具 `wiki_draft` 只对聊天会话，§11）、
`jobs.onePerSpace`（`docs_follow` 只与写文档的作业互斥，§24.2）、`reviewModes`（`reviewModes.chat`：按压的效果，§7.7）、`trust.onApply.chatApplied`、
`space.settings.chat` 与 `space.list.chatWaiting`（§2）、`docs.who.write`（§22.2）以及 `realtime`。`docs/project-source-contract.md` 新增 SR54：聊天会话的 SOURCE。
这一版只写契约和钉回测试，实现由 C3–C12 各自照写；`docs_follow` 进 `jobs.kinds`、`wiki_draft` 进 `agentSurface.tools`，各随做它的任务与迁移（§28.10）。
共享常量、推导函数与英文文案在 `src/shared/src/wikiChat.ts`，向量在 `src/shared/src/wiki-chat.fixture.json`（OrbitKit 读同一份），钉回测试是 `src/shared/src/wikiChatContract.spec.ts`。

**权威来源**

| 来源 | 位置 |
| --- | --- |
| 机器可读契约与测试向量 | `contracts/wiki.contract.json` |
| 设计全文与效果图 | [`wiki-design.md`](./wiki-design.md)、[`mocks/wiki/`](./mocks/wiki/) |
| 迁移 | `src/apiserver/prisma/migrations/0307_wiki/migration.sql`、`0311_wiki_review_modes/migration.sql`、`0312_wiki_verification/migration.sql`，`schema.prisma` 的 `Wiki*` 九个 model |
| TS 闭集、wire 类型、`KIND_SPECS` 与校验函数 | `src/shared/src/wiki.ts` |
| 契约测试（TS ↔ JSON） | `src/shared/src/wikiContract.spec.ts` |
| 库结构测试（库 ↔ JSON） | `src/apiserver/src/wiki/wiki-schema.pg.spec.ts`，经 `scripts/run-pg-spec.sh` 跑 |
| 审阅模式的行为测试 | `src/apiserver/src/wiki/wiki-review-mode.pg.spec.ts`，经 `scripts/run-pg-spec.sh` 跑 |
| `wiki_note` 的行为测试 | `src/apiserver/src/wiki/wiki-import.pg.spec.ts`（路由、拒绝、去重、`corrects`）、`wiki-dossier-claims.spec.ts`（进案卷、记 note 的调用不进）、`wiki-maintain-job.pg.spec.ts`（只核对声明的一遍）、`wiki-verify-evidence.pg.spec.ts`（封顶与污染），`src/runner-go/wiki_tools_test.go`（工具、命令、旧服务器） |
| Automatic 核实的行为测试 | `src/apiserver/src/wiki/wiki-verify.pg.spec.ts`（服务端），`src/runner-go/wiki_verify_test.go`（`orbit wiki verify` 请求服务端核实并等待；P11 之前用假 vLLM 端点测它自己的模型调用） |
| 案卷与游标的行为测试 | `src/apiserver/src/wiki/wiki-dossier.pg.spec.ts`（服务端）；runner 的 `wiki_dossier_test.go`（`orbit wiki dossier` / `orbit wiki cursor advance`）随命令在 P11 删除 |
| 文章的行为测试 | `src/apiserver/src/wiki/wiki-articles.pg.spec.ts`（服务端），`WikiArticlesContractTests.swift`（OrbitKit）；服务端执行：`src/apiserver/src/wiki-worker/wiki-articles-writer.spec.ts`、`wiki-articles-job.spec.ts`、`wiki-articles-job.pg.spec.ts`，都读 `src/shared/src/wiki-article-writer.fixture.json`（runner 的 Go 写作器在 P11 之前写下，此后冻结）；runner 的 `wiki_articles_test.go`（`orbit wiki articles`）随命令在 P11 删除 |
| plan 的行为测试 | `src/apiserver/src/wiki/wiki-plan.pg.spec.ts`（服务端：检查闸、版本、确认、修改建议、跨租户），`WikiPlanContractTests.swift`（OrbitKit）；runner 的 `wiki_plan_test.go`（runner 门的 plan 路由与 runner 自己的检查闸）在 P11 删除 |
| System model 的行为测试 | `src/apiserver/src/wiki-worker/wiki-model-status.pg.spec.ts`（状态行、读接口、心跳与 worker 启停），`wiki-model-client.spec.ts`（本地 http 服务模拟 SSE），`test/compose-topology.test.mjs`（compose 里的 `wiki-worker`） |
| 服务端核实的行为测试 | `src/apiserver/src/wiki-worker/wiki-verify.spec.ts`（提示词、编号、结论解析，照 `wiki_verify_test.go` 改写），`wiki-verify-job.pg.spec.ts`（建作业、跑作业、结论落库，对 fake System model）|
| wiki 聊天、跟进与留版的共享常量、推导与文案 | `src/shared/src/wikiChat.ts`（卡的状态、重写结果、圆按钮、「等你」、跟进作业等待的原因、作业能否并行、Rewrites、逐句对照、附注标签、`wikiContext` 的校验、Activity 的 Docs 行）|
| wiki 聊天的向量与钉回测试 | `src/shared/src/wiki-chat.fixture.json`（TS 与 OrbitKit 读同一份），`src/shared/src/wikiChatContract.spec.ts`（契约 ↔ TS、设计与效果图的原文、每条向量）|

**本任务不做**：服务、控制器、MCP 工具、推送、实时事件的实现，以及任何 UI。它们各自的任务照本契约写。

---

## 0. 一页结论

1. **规范存储是条目，不是页面。** 页面、决策日志、时间线、给 agent 的切片都是条目的投影，库里没有它们的表（§1）。
2. **租户边界落在库里。** 只有 `wiki_space` 直接指向 `user`；其余八张表各自带 `owner_id`，并通过
   `(父 id, owner_id)` 复合外键挂在父行下，所以子行不可能和父行属于不同 owner。删除 owner 仍会经由 space 删掉全部行（§1.2）。
3. **指向历史的 id 不挂外键。** 会话、tool call、作者、出处的 `ref` 都是快照；原记录删了，id 作为墓碑留下（§1.3）。
4. **闭集一律是 CHECK。** 取值与 JSON 完全一致，pg spec 逐个值写入、写一个闭集外的值被拒，并核对 CHECK 列出的值（§6、§7）。
5. **agent 只能提议。** 能立即生效的只有 owner 自己的写入、reinforce / challenge 两种安全操作，以及 space 的审阅模式
   放行的 add / amend（§7.3）；安全底线在任何模式下都不放开，决定、撤回、逐条 Reject、切换模式只在 owner 通道（§7）。
6. **每类条目有自己的字段 schema。** `KIND_SPECS` 与 JSON 的 `kinds.<kind>.fields` 逐字段相等，校验失败按字段路径报错（§3）。
7. **`wiki.changed` 只带 space 的 id**，丢了只影响客户端多等一会儿（§12）。

---

## 1. 存储

### 1.1 九张表

| 表 | 是什么 |
| --- | --- |
| `wiki_space` | 一个 owner 的一个代码库的 wiki，含设置 |
| `wiki_space_workspace` | owner 或会话对某个 workspace 说过什么：手动加入、第一次使用时绑定，或被 owner 留在外面（`left_out_at`）；一个 workspace 最多一行 |
| `wiki_topic` | 条目的主题分组，以及落在它下面的锚点路径前缀 |
| `wiki_entry` | 谱系行：id 跨修订不变（`orbit-wiki:<id>` 指向它），带当前修订的内容、status、trust 与推送要读的标记 |
| `wiki_entry_revision` | 每一版，只插入不更新；`(entry_id, revision)` 唯一 |
| `wiki_source` | 某一版引用的一手记录，以及其中不超过 300 字的引文 |
| `wiki_changeset` | 一次提交（agent 的提议或 owner 的编辑），带幂等键和在 Review 里的状态 |
| `wiki_changeset_op` | 提交里的一个 op，以及 owner 对它的决定 |
| `wiki_exposure` | 哪个会话、通过什么渠道、收到了哪条的哪一版 |

id 一律 `uuid(7)`，由 Prisma 生成，库里不给默认值。

### 1.2 租户：为什么子表不直接指向 `user`

- `wiki_space.owner_id → user(id) ON DELETE CASCADE`，这是唯一一条指向 `user` 的外键。
- 其余每张表都有 `owner_id`，并通过复合外键挂到父行：绑定、主题、条目、变更集挂 space；修订、曝光挂条目；出处挂修订；
  op 挂变更集。绑定还通过 `(workspace_id, owner_id)` 挂 workspace，为此迁移在 `workspace` 上加了
  `(id, owner_id)` 唯一键（`id` 本来就唯一，不会拒绝任何现有行）。
- 为什么不让子表也指向 `user`：外键检查会对被指向的行取 `FOR KEY SHARE`，而 `user` 行在
  [`postgres-lock-order.md`](./postgres-lock-order.md) 里是秩 10、被 `lockOwnerTaskGraph` 以 `FOR UPDATE` 持有的那一行。
  `wiki_exposure` 会在 `dequeueTurn` 里写，那时会话行（秩 30）已经在手；再去取秩 10 正是那份文档要消灭的环。
  经由 space 挂载，wiki 的写只锁 wiki 自己的行。
- **给 T3/T6 的一条锁规矩**：锁条目用 `FOR NO KEY UPDATE`（普通 `UPDATE` 默认就是），不要用 `FOR UPDATE`。
  曝光和 op 的外键会对条目取 `KEY SHARE`，`FOR UPDATE` 会和它互斥。

### 1.3 不挂外键的 id

`wiki_changeset.session_id / tool_call_id`、`wiki_entry_revision.author_user_id / author_session_id /
author_tool_call_id / changeset_op_id`、`wiki_exposure.session_id`、`wiki_source.ref`。先例是 0238 的
`deciding_session_id`：原记录被删后引用仍要作为墓碑留下（`wiki_source.state` 记录它），并且 wiki 的写不对
session / task / tool_call 取锁。

wiki 内部的两种互指带复合外键：

- `supersedes_id / superseded_by_id`：`NO ACTION`。取代的两端在同一个 space，删 space 的级联在一条语句里把两端一起删掉。
- `wiki_changeset_op.entry_id / result_entry_id`：`ON DELETE CASCADE`。op 从 space 出发有两条路可达（经变更集、经条目），
  `NO ACTION` 的检查会在另一条路的级联到达之前触发，从而拒绝删除 space。删掉条目时，关于它的 op 一起删掉：删除即遗忘。

### 1.4 状态只有一个写入点，修订只追加

`wiki_entry.status / trust / challenged / unsupported` 只由 `WikiService.applyOp()` 和 `WikiService.recomputeFlags()` 写，
`db-write-inventory` 里也只登记这两处（T3）。`wiki_entry_revision` 只插入：改动就是新的一版。

### 1.5 关键词检索的表达式

`wiki_entry_search_text(title, summary, aliases, fields)` 把标题、摘要、别名，以及 `fields` 里的每一个字符串值（不含字段名）
用空格连起来，并照 0095 和 `sessions.service.ts` 的 `stripMarks` 去掉 `*` 和反引号（`_` 保留）。GIN `gin_trgm_ops` 索引
`wiki_entry_search_trgm` 就建在这个函数调用上。**查询侧必须调用同一个函数、传同样四列**，换任何别的写法都会扫全表；
pg spec 用执行计划钉住了这一点。它声明为 IMMUTABLE（里面的 `array_to_string` 一般只是 STABLE，对 `text[]` 其实不变），
因此 PostgreSQL 不会内联它，索引和查询两边保持同一个调用。

关键词检索最多问三轮，前一轮没有结果才问下一轮（`searchMatches.keyword`）：

1. 短语：整句原样匹配。
2. 逐词：每个词都要命中，和 session 搜索用同一个 `broaden`。
3. 任一词：命中任一可用词就算，命中的词多的在前，同样多的按 `word_similarity` 与整句的相似度。可用词是不少于 `CONTENT_MIN_CHARS`（3）个字符的词，或正好两个字的 CJK 词；`to`、`5m` 不算。
   可用词不足 2 个的查询不问这一轮。这一轮只有 wiki 有，session 搜索不变。

路径腿找到哪些条目，由 `searchMatches.path` 的三种前缀关系决定。顺序和权重在 `wiki-retrieval.ts` 的 `pathLeg`：

- **分类。** 两边都去掉结尾的 `/` 再比。精确匹配排在所有目录前缀匹配之前：条目锚的或触发的就是被问的文件；不带目录的文件名比末段。前缀类依次是：条目路径在被问目录下；条目路径以被问的字符串开头，不以 `/` 为界；被问路径在条目的目录下；不以 `/` 为界的上级。
- **轮流。** 同一类里按被问路径轮流取：先取每个路径的第 1 条，再取各自的第 2 条。同一轮里专指度高的在前。
- **专指度（`pathSpecificity`）。** 这是一个类 IDF，取值 0 到 1。先数这次匹配覆盖的区域里有多少条目：精确时是同一路径，前缀类是被问目录下或条目的目录下。再乘上条目自己的路径数，按带路径的条目总数取对数归一。
- **融合（`pathWeight`）。** 路径腿每条的 RRF 项乘一个权重：精确 0.75 到 1，前缀类 0.5 到 0.75。只有一条条目锚着的文件，仍和关键词第一名打平。不带路径的查询只有一条腿，顺序和分数都不变。

---

## 2. Space

- **身份**：owner × 代码库。`repo_url_norm` 是去掉协议、userinfo、结尾 `.git` 和 `/` 的远端地址：
  `git@github.com:a/b.git` 与 `https://github.com/a/b` 都读作 `github.com/a/b`。它在每个 owner 内唯一；
  NULL 表示背后没有仓库的 space，这种可以有任意多个。`root_commit_sha` 等 runner 补报后用来区分同一 URL 背后的两个仓库。
- **新建**（`space.create`，`POST /api/wiki/spaces`）：只属于 owner。带会话头一律 403 `WIKI_OWNER_CHANNEL_ONLY`（带不带 `maintenance` 都一样），
  agent 改发 `request_owner_action`（kind `WIKI_CREATE`）。仓库已有在用的 wiki 时先查、回 409 `WIKI_SPACE_EXISTS`，
  消息 `This repository already has a wiki.`，什么都不写；不带 `repoUrl`、`maintenance.workspaceId` 指向一个没有仓库的 workspace 时，
  同一事务里把它绑进新 space，它已在别的在用 wiki 里则同样回 409（`This workspace is already in a wiki.`）；并发撞上唯一索引的也回这个，不再 500。回收站里的 wiki 已让出仓库，不算
  （`docs/wiki-explicit-creation-design.md` §3.1、§3.4）。
- **slug**：`^[a-z0-9]+(?:-[a-z0-9]+)*$`，至多 64 字符，每个 owner 内唯一。主题的 slug 同形，在 space 内唯一。
- **绑定**：一个 workspace 最多一行，且只能指向自己 owner 的 space（复合外键拒绝别的）。行代表 owner 或会话说过的话，优先于仓库。
  - 仓库和 space 相同的 workspace 不需要行就在这个 space 里：读取时比较规范化后的 `repo_url` 和 `repo_url_norm`（`wiki/wiki-workspaces.ts`），不写入。所以不管 `repo_url` 是怎么来的都会加入，后建的 space 也能拿到已有的 workspace。会话第一次调 wiki 工具时仍写一行，但只对这个仓库已有的、在用的 space 写；任何 wiki 工具调用都不建 space，也不排 plan 起草（`docs/wiki-explicit-creation-design.md` §3.1）。
  - 没有仓库的 workspace 由 owner 在 Wiki 设置里加入（`POST /api/wiki/spaces/:id/workspaces`）。别的仓库的 workspace 回 400：那个仓库有自己的 space，它的会话写出来的知识在这里也会被当成别的仓库的知识丢掉。
  - owner 在 Wiki 设置里把 workspace 留在外面（`DELETE /api/wiki/spaces/:id/workspaces/:workspaceId`），写 `left_out_at`；只靠仓库加入的 workspace 会为此新建一行。它的会话不再进维护，调 wiki 工具被拒，已写进 wiki 的内容保留，也不会自己回来。同一个 POST 能把它打开。
  - 这两个写入都只属于 owner：带会话头回 `WIKI_OWNER_CHANNEL_ONLY`，个人访问令牌回 `OWNER_INTERACTIVE_CREDENTIAL_REQUIRED`，因为谁在 space 里就是谁能读它的条目。两者都不动游标：加入的 workspace 从 space 当前的水位往后读。
  - 会话所在 workspace「没有 wiki」（没有行，或行指向回收站里的 wiki；且没有 `repo_url`，或同仓库没有在用的 space）时（`binding.unbound`，设计 §3.3）：
    `GET search` 回 `200`，`{ q, semantic: false, hits: [], unavailable }`，`unavailable` 是闭集 `searchUnavailable`：`no_wiki`，或仓库的 wiki（没有仓库时是行指向的那个）在回收站里时 `wiki_in_trash`，不记曝光；
    `GET entries/:id` 回 `404 WIKI_SPACE_UNBOUND`，`This workspace has no wiki.`；`POST changesets`、`drafts`、`notes` 回 `409 WIKI_SPACE_UNBOUND`，原话是 `No wiki for this repository yet, so nothing was recorded. Only the owner can start one: if they asked for a wiki here, file request_owner_action with kind WIKI_CREATE; otherwise carry on without it.`，仓库的 wiki 在回收站里时换成 `The wiki for this repository is in Trash: the owner restores it from Trash.`。
    带会话的调用只读写它 workspace 所在的 space，请求里写什么 `spaceId` 都一样：没有 wiki 的 workspace 点名 owner 的另一个 space 照样被拒。`spaceId` 只对没有会话的 headless propose 生效（它没有 workspace 可推）。
    被留在外面的 workspace 照旧在每个工具上返回 `WIKI_SPACE_UNBOUND`，并说明这一点。项目通过其 codebase 的仓库地址找到 space，没有单独的表。
  - Wiki 设置的 Workspaces 卡（web、macOS/iOS、Android，在 Review mode 和 Maintenance 之间，效果图 38）读 `GET /api/wiki/spaces/:id/workspaces`：`{ workspaces, addable }`，每行 `{ id, name, runner, inWiki }`。`workspaces` 是这个仓库上、或这个 space 的行点名的活 workspace，按名字排（不分大小写），切开关时行不跳，被留在外面的留在列表里，`inWiki` 为 false。`addable` 是 `Add workspace…` 能加的：没有仓库、也不在任何 wiki 里（被别的 space 留在外面的算不在）。
- **回收站**（`space.trash`，迁移 0486，效果图 `docs/mocks/wiki-trash`，owner 2026-11-07 定）：删除 wiki 改为移进回收站，保留 365 天，期间可以恢复；到期或 owner 永久删除后，在后台分批删掉。
  - `DELETE /api/wiki/spaces/:id` 移进回收站，回 `{ spaceId, deletedAt, purgeAt }`；别人的、已在回收站的或已经没有的回普通 404。四个回收站路由都只属于 owner：带会话头回 `WIKI_OWNER_CHANNEL_ONLY`，个人访问令牌回 `OWNER_INTERACTIVE_CREDENTIAL_REQUIRED`，没有 agent 工具和 CLI 命令。
  - 移进去是一个很短的事务：锁住这一行，写 `deleted_at` 和 `purge_at`（365 天后），原 slug 和仓库存进 `trashed_slug`、`trashed_repo_url_norm`，slug 换成按 id 生成的占位、仓库置空，维护关掉，未结束的 `wiki_job` 和 `wiki_plan_job` 删掉。其余行一行不动。
  - 回收站里的 wiki 在任何入口都当作不存在：列表、各页面、按它或它里面东西的 id 读、跨 wiki 搜索、Review 队列、链接卡片、会话的 wiki 工具、各个调度。公开链接暂停（`PAUSED` / `IN_TRASH`，访客 404），恢复后自动重新打开。
  - 会话：指向回收站里 wiki 的 `wiki_space_workspace` 行在它在回收站期间不起作用。有仓库的 workspace，会话用这个仓库当前在用的 wiki，workspace 的行随之指向它；没有在用的就算没有 wiki（`unavailable: wiki_in_trash`），不建新的。没有仓库的 workspace 搜索回 `wiki_in_trash`，写入回 `WIKI_SPACE_UNBOUND`，说明 wiki 在回收站里。
  - `POST /api/wiki/spaces/:id/restore` 恢复，回这个 wiki（同 `GET /api/wiki/spaces/:id`）：slug 回原样，被在用的 wiki 占了就加 `-2`、`-3`…；仓库回原样，被在用的 wiki 占着就回 409，原话是 “A newer wiki for <repo> is in your wikis now. Move it to Trash first, then restore this one.”；设置回原样但维护保持关闭；内容、公开链接都回来，期间没进别的 wiki 的 workspace 也回来。在用的 wiki 原样回答；已到期或已经没有的回 404。
  - `DELETE /api/wiki/spaces/:id/purge` 永久删除，回 `{ spaceId }`：`purge_at` 改成现在，马上离开回收站；不在回收站的回 404。真正的删除由 `WikiTrashPurge` 在跑单例清扫的进程上每分钟做一次：租约拿下一个到期的 wiki，每条语句删一批（条目连同它们的 supersede 链，然后按目录里指向 `wiki_space` 的外键逐表删，最后删 wiki 本身），一次最多 30 秒，中断后下一次接着删。
  - `GET /api/wiki/trash` 列出回收站：`{ spaces: [{ id, slug, title, repoUrlNorm, deletedAt, purgeAt, entries }] }`，最近移进的在前，slug 和仓库是原来的，`entries` 是在用条目数。
  - Workspace、会话、任务和项目全程不动。文字里的 `orbit-wiki:` 链接在永久删除之后指向不存在的内容。
  - 入口：web 在侧栏 wiki 行的 ⋯ 和 Wiki 设置页底部（Move to Trash…）；侧栏 Wiki 组最后一行、设置页最后一张卡片和首个 wiki 的引导卡片通向回收站弹窗。macOS/iOS 和 Android 在 Wiki 设置页底部，加上 wiki 选择器里 Manage spaces 下面一项和引导卡片里一句。都先确认，写明 wiki 的名字和回收站保留什么。
- **设置**（`settings` jsonb，缺省的键按默认值读）：
  - `push`，默认开（owner 2026-09-25 拍板：推送默认开，每个 space 可以关）；
  - `autoAcceptReinforce`，默认开：非 owner 的 reinforce 立即生效；关掉后进 Review；
  - `reviewMode`：`manual` / `tiered` / `automatic`（§7.3）。**新建的 space 写成 `automatic`**（默认）；**阶段 1 就有的
    space 设置里没有这个键，读作 `manual`**，不回填——在客户端（判据 8）能显示和切换模式之前，已有的 space 若开始直接
    应用 agent 的提议，就是 owner 看不见、也撤不回的行为变化。只能经 owner 门（JWT）的 `PATCH /api/wiki/spaces/:id` 切换，
    带会话头的请求一律 `WIKI_OWNER_CHANNEL_ONLY`；
  - `automaticSpotChecks`（已并入 `reviewMode = automatic`，2026-12-21 废弃）：不再作为独立开关；Automatic
    总是按每 200 条抽 1 条供维护后台自查，不进 owner 的 Review 队列或 `pendingOps`。请求携带时由白名单丢弃；
  - `reviewModeChangedAt` / `reviewModeChangedBy`（`owner`、`spot_checks` 或 `verification`）：服务端写，记录模式最近一次
    在何时、被谁改——`verification` 是核实拒绝率超阈值把 Automatic 退回 Tiered；
  - `chat`（wiki 聊天，2026-11-06，§28.2）：`{ workspaceId }`，默认 `null`。这个 space 的聊天跑在哪个 workspace：第一次聊天时 owner
    选一次，之后记住，`Runs in` 里可以换。只存合格的（在这个 space 里、没删、开了 worktree）；存着的那个后来不合格了不清掉也不用，
    面板让 owner 重选。只能经 owner 门的 `PATCH /api/wiki/spaces/:id`（带会话头 `WIKI_OWNER_CHANNEL_ONLY`）或建聊天时带的 `workspaceId` 写；
  - `maintenance`、`embedding` 留给阶段 2。
- **列表**（`space.list`）：`GET /api/wiki/spaces` 按 slug 列出 owner 的全部 space，每行是单个 space 的读，外加六个字段（单个
  space 的读不带它们；老服务器除第一个外都可能没有，客户端读作没有）：
  - `pendingOps`：这个 space 变更集里等 owner 决定的 op 数（Review 的数）。plan 的修改建议不是 op，不算在里面；归维护处理的质疑
    也不算（`reviewModes.challenge.ownerQueue`）。所有 space 的 `pendingOps` 之和，就是 Activity 页第一条横幅和 Review 页头的数；
  - `maintenanceChallenges`：归维护、不归 owner 的待定质疑数。条目是机器层的（active、trust 为 auto / unreviewed、不是 principle、
    owner 没写过任何修订），并且已经研究过（`payload.research` 或 `payload.researchFailure`），或 space 是 Automatic 且开着维护、下一次
    运行会接手。op 仍是 `pending`，条目仍不给 agent；`GET /api/wiki/review?handled=true` 单独列出它们，owner 照样可以回答；
  - `planWaiting`：这个 space 的 plan 里等 owner 的件数，各算一件：在途的起草、修订或生成作业（plan 读给出的那个作业）被挡住——
    服务端挂起（`plan.jobs.held`），或已建出、还没开跑而维护 workspace 的 runner 不在线；起草或修订失败、之后没有存过新版本；
    等确认的草稿；每条待处理的修改建议。只是在进行中的（排队、起草中、写文档中）和失败的生成不算。runner 是维护 workspace 所在的
    那台，在线与否用 runners 列表的同一条规则（`isRunnerOnline`）；没设维护 workspace、它已删除或没有 runner，就是不知道，
    不知道不算不在线。口径与 web `wikiPlanPending`、OrbitKit `WikiPlanLogic.pending` 相同，三方都钉在
    `src/shared/src/wiki-docs.fixture.json` 的 `plan.states`（每个用例的 `pending`）上，服务端是 `wiki-plan-waiting.spec.ts`。
    所有 space 的 `pendingOps + planWaiting` 之和，就是抽屉、web 侧栏和 Wiki 页头 Activity 角标的那个「等你」数，等于
    Activity 页琥珀横幅之和；
  - `chatWaiting`（wiki 聊天，§28.7）：这个 space 已 Apply 的聊天卡里，重写在等 owner 的张数，一张算一件：被挡住的，或读起来一样、
    失败而 owner 还没看过的（`wikiChatWaiting`）。web 与 iOS 上「等你」数是 `pendingOps + planWaiting + chatWaiting`，Activity 多一条琥珀横幅；
    还没打开的草稿和审批不算（草稿不催，审批会话那边已经算了）。这一期没有聊天的 Android 不读它，它的「等你」数仍是前两项，每一件都点得开；
  - `workspaceIds`：在这个 space 里、没被删的 workspace：先是行留在这里的（按绑定的先后），再是靠仓库加入的，和 user 门上所有 id 一样是 public id；
  - `docs`：`{ written, total }`，已确认 plan 的篇数与已写篇数，算法同目录（§22.7）；没有已确认的 plan 时为 null。

---

## 3. 条目类型与字段

### 3.1 通用字段

| 字段 | 规则 |
| --- | --- |
| `kind` | 必填，见下表 |
| `title` | 必填，至多 120 字符 |
| `summary` | 必填，至多 280 字符，一句话：卡片和给 agent 的切片展示它 |
| `fields` | 必填，这一类自己的字段 |
| `topics` | 可选，至多 3 个主题 slug |
| `aliases` | 可选，至多 8 个同义词，每个至多 80 字符；填中英两种说法，关键词检索靠它们 |
| `anchors` | 可选，至多 20 个，形状见 §4 |

一条谱系的 `kind` 不变；换类型是 supersede，会开一条新谱系。

### 3.2 各类必填字段（`KIND_SPECS`）

| kind | 必填字段 | 可选字段 | 谁能写 | 推送 |
| --- | --- | --- | --- | --- |
| `principle` | statement, rationale | — | add / amend / supersede **只有 owner**（`WIKI_KIND_OWNER_ONLY`） | 总是 |
| `convention` | rule, scope（glob 列表，至少 1 个） | exceptions | agent 提议，owner 确认 | 总是 |
| `decision` | context, decision, alternatives（至少 1 个 `{option, whyRejected}`）, consequences, decidedAt | — | agent 提议，owner 确认；**不能 amend，只能 supersede** | 按相关度（推的是它的约束） |
| `pitfall` | trigger `{paths[], commands[], errorSignature?}`（三者至少一个非空）, symptom, cause, fix | detector | agent 提议，owner 确认 | 按相关度 |
| `recipe` | steps（至少 1 步）, verify `{command, expectedExit 0–255}` | — | agent 提议，owner 确认 | 按相关度 |
| `concept` | definition, boundaries | notToConfuseWith | agent 提议，owner 确认 | 从不（只能拉取） |
| `assumption` | **阶段 3 占位**：dependency `{purl \| cli \| url}`, contract, probe | — | — | 从不 |

`assumption` 这个词库里的 CHECK 已经收下（阶段 3 不用再迁移），但阶段 1 的每一道门都拒绝它（`WIKI_SCHEMA`，路径 `kind`），
`KIND_SPECS` 里也没有它。

### 3.3 字段语言

JSON 的 `kinds.<kind>.fields` 与 TS 的 `KIND_SPECS[kind].fields` 用同一套写法，`wikiContract.spec.ts` 断言两者逐字段相等：

- `text`：含非空白字符的字符串，至多 4000 字符；给了 `pattern` 就要整串匹配。
- `textList`：text 的数组，至多 20 项、至少 `minItems` 项。
- `date`：真实存在的 ISO 8601 日期（`YYYY-MM-DD`），可带时间和时区偏移。
- `integer`：整数，落在 `min`–`max` 内。
- `object`：只含所列字段的对象；`atLeastOneOf` 要求所列字段里至少一个是非空列表或非空文本。
- `objectList`：上述对象的数组。

严格规则：缺了必填字段是错；出现 schema 没列的键是错；出现的可选字段按类型校验；`null` 当作缺省。
每个错误都带字段路径，例如 `fields.alternatives[0].whyRejected`、`anchors[2].sha`、`sources[1].ref`。

`src/shared/src/wiki.ts` 提供：`KIND_SPECS[kind].validate(fields)`、`validateWikiEntryDraft(entry)`（add / supersede 的整条）、
`validateWikiEntryChanges(changes, kind)`（amend 与 Review 里的编辑）、`validateWikiSources(sources)`。它们只查形状；
出处能否解析、引文是否逐字存在、CAS、配额这些要查库的步骤归 T3。

---

## 4. 锚点

| type | 字段 | 复验结果 | 复验方式 |
| --- | --- | --- | --- |
| `path` | path | verified / missing | runner：`git cat-file -e <ref>:<path>` |
| `symbol` | path, symbol, regionSha256? | verified / changed / missing | runner：`git grep -n` 找符号，对其后若干行做哈希比对 |
| `commit` | sha（40 位小写十六进制） | verified / missing | runner：`git merge-base --is-ancestor`，必须验 |
| `criterion` | criterionId, semanticHash? | verified / changed | 服务端比对 semanticHash |
| `merge_evidence` | contentHash | verified / missing | 服务端看证据是否仍被观察到 |
| `command` | command, expectedExit | verified / changed | 维护作业重跑（阶段 2） |
| `record` | ref（`orbit-task:` / `orbit-session:` / `orbit-project:` / `orbit-list:` 链接） | verified / missing | 服务端查存在性 |

- 新锚点的状态是 `unchecked`；`changed` / `missing` 让条目立刻退出推送，并生成一条系统 challenge 进 Review。
- 服务端把每个锚点最近一次复验的结果（状态、ref、时间）存在锚点旁边；**提议者不能发这些**，带了锚点类型没列的键会被 `WIKI_SCHEMA` 拒绝。
- 需要 git 的复验只在 runner 上跑：维护运行请 space 的 runner 做的 `anchors` 仓库操作（`repoOps.kinds.anchors`，阶段 2），apiserver 不跑 git。
- 库里的 CHECK（`wiki_anchors_valid`）保证每个锚点都是对象、`type` 是上表之一。

---

## 5. 出处

- **只收一手记录**：`turn`、`event`、`tool_call`、`task`、`task_comment`、`approval`、`evidence`、`owner_decision`、
  `merge_receipt`、`criterion`、`commit`、`note`、`url`。wiki 条目、主题摘要或任何视图都不能当出处，否则检索会塌缩成自引用。
- **提议时的形状**：`{ kind, ref?, session?, seq?, locator?, quote? }`。`ref` 是记录 id 或 commit sha；引用调用方会话的
  turn 时写 `{ kind: 'turn', session: 'self', seq? }`，不写 `ref`，引文在会话结算时补验，Review 卡上显示是否验过。
- **每种 kind 的 `ref` 填什么**（契约 `sourceInput.refs`）。id 两种写法都收：UUID，或 Orbit 显示的短 id。

  | kind | `ref` |
  | --- | --- |
  | `turn` | 那条 turn 的 id；调用方会话的 turn 写 `session: 'self'`，不写 `ref` |
  | `event` | run event 的 id |
  | `tool_call` | tool call 行的 id，或引擎给这次调用的 tool_use_id（`toolu_…`、`call_…`）：会话在自己记录里看到的就是它，`task_evidence_submit` 的 TOOL_CALL 收的也是它 |
  | `task`、`task_comment`、`approval`、`merge_receipt` | 那条记录的 id |
  | `owner_decision` | owner 带备注解决的那条项目 blocker 的 id |
  | `note` | `orbit wiki import` 登记的 note 的 id |
  | `commit` | 完整 sha，要是本 owner 某条 merge receipt 里记着的 |
  | `evidence`、`criterion`、`url` | 暂时引不了：没有哪道门解析它们，一律 `WIKI_SOURCE_UNRESOLVED` |

  `wiki_propose` 的 `sources` 参数说明和 `orbit wiki propose --help` 写的是同一张表（runner-go `wikiSourceRefs`，
  `TestWikiProposeSaysWhatEachSourceKindTakesAsItsRef` 钉住每种 kind 都说到）。
- **ref 先过形状，再查库**：`sourceInput.rowIdKinds` 里的 kind（turn、event、task、task_comment、approval、owner_decision、
  merge_receipt、note），`ref` 两种写法都解不出 id 的，在 schema 这一步就拒 `WIKI_SCHEMA`，`errors[]` 按 path
  （`ops[i].sources[j].ref`）点名，消息里说这种 kind 该填什么。任何 ref 都不会原样拿去比 uuid 列：10-04 线上把 tool_use_id
  填进出处，值原样进了 uuid 列，Prisma 报 P2007，整个请求 500，dryRun 也一样。
- **`tool_call` 的 tool_use_id**（契约 `sourceInput.toolUseId`）：按 tool_use_id 在 `run_event` 的 `tool_use` 事件里找（`tool_call` 表已于迁移 2011 删除，不再按行 id 找）。
  先找调用方会话自己的调用；没有，再找本 owner 的其他会话，恰好一个会话带它才算数。同一会话里同一次调用被重复入库
  （线上有 324 个 tool_use_id 各存了 2–19 行，内容逐字节相同），算一次调用，取最早那一行；两个及以上会话都带它，或者谁都
  没带（下一条的待核实除外），就是 `WIKI_SOURCE_UNRESOLVED`。存进 `wiki_source.ref` 的是行 id。决定（decide）和核实时，
  op 的出处从它的 payload 重读，调用方同样是提议它的那个会话。调用方会话那一步是 `(session_id, tool_use_id)` 索引的一次探测；
  跨会话那一步要沿同一个索引走遍 owner 的会话（10-06 线上 5.5k 个会话约 0.14 秒），只有引的不是自己会话的调用时才走到。
- **刚发生、还没入库的调用**（契约 `sourceInput.pending`，C14）：runner 按批送事件，会话可能在自己的调用入库前就引用它
  （C10，11-06：`cat` 结束 24 毫秒后到的 wiki_propose 被拒）。本 owner 没有任何会话带的 tool_use_id（行 id 不算：只有入库的行
  才有 id），由调用方会话在引擎正为它生成时引用（一轮正在跑：派发来的，或运行时自己起的，见 `common/session-generating.ts`；
  两轮之间的会话，调用都已送达，照旧当场拒）——聊天里的 wiki_propose 任何 op 都行，其他会话除 challenge 以外的 op（challenge 的标记当场
  写下，之后没有哪一步再核它的出处）——先记为**待核实**：引文不验，出处不落库；这条 op 不管效果策略和审阅模式本来怎么处理，
  一律等 owner（卡片本来就等按键）。到 op 结算时再解析：卡片的 Apply / Edit，或 owner 在 Review 里的决定。那时它必须是调用方
  会话自己的调用，引文当场核；别的会话的调用，只有在这条 op 最初记下之前（卡片或 changeset op，都是 uuid(7)，id 的先后就是
  写入的先后）就已入库才算数。所以后来出现在别的会话、别的账户里，或者始终没出现的 tool_use_id，结算时一律
  `WIKI_SOURCE_UNRESOLVED`，什么都不写。接受后，add / supersede 的第 1 版补上这条出处（存行 id）；amend、reinforce 接受时
  本来就写全部出处。初见时，别的账户的调用和还没入库的调用分不出来，也不该分得出来。
- **调用已入库、结果还没入库**（契约 `sourceInput.pending`，C20）：runner 把一次调用分两步存（`runner-api.controller.ts` 的
  `writeToolCalls`）：tool_use 建行，只有 input；tool_result 在后一批事件里补上 `output` 和 `finished_at`。两批之间引这次调用
  输出里的话，在已入库的文字（只有命令）里找不到，此前当场 `WIKI_QUOTE_NOT_FOUND`——C10 发现的同一个时序，晚了一批。
  调用方会话自己的调用（由调用方会话那一步按 tool_use_id 找到；按行 id 找到的、别的会话的都不算）、结果还没入库
  （`finished_at` 为空）、条件同上一条（引擎正为它生成；聊天里任何 op，其他会话除 challenge 以外的 op）时，不在已入库文字里的
  引文也先记为**待核实**：不验，出处不落库，op 一律等 owner。结算时拿整条记录（含结果）核：核到了记 verified；核不到——包括
  那时结果仍没入库——就 `WIKI_QUOTE_NOT_FOUND`，什么都不写。引在已入库文字里的话（比如命令）照旧当场核实，不等。
- **校验**（T3）：每个出处都要在本 owner 的行里解析出来，否则 `WIKI_SOURCE_UNRESOLVED`，`errors[]` 按 path 点名那条出处，
  消息里说这种 kind 的 ref 该填什么；引文做空白归一化后必须是原文子串，
  否则 `WIKI_QUOTE_NOT_FOUND`（上面两条记为待核实的，结算时再核）；非 owner 的 add / amend / supersede / reinforce 至少带一个
  出处，owner 自己写的可以不带。
- **脱敏形式的引文**（契约 `sourceRules.quote`，C14）：共享脱敏器（带 owner 的 `workspace.env` 值）原样放过的引文——卡片和 op
  存的引文脱敏后就是这样，按键和决定结算时读回来的也是它——也到按同样规则脱敏后的原文里找，找到算数，但记为未验证
  （`quote_verified` 为 false：不是原文逐字）。C10 的卡片把 `ENROLLMENT_TOKEN_TTL_MS = 900_000` 存成 `… = [redacted]`，此前
  每次 Apply 都是 `WIKI_QUOTE_NOT_FOUND`。还带着值的引文仍须逐字出自原文：原文没有的值，不会因为两边都读作 `[redacted]`
  就被找到；脱敏器没拿掉东西的地方写 `[redacted]`，也找不到。
- **存储**：出处行挂在它支撑的那一版上；reinforce 只往当前版追加出处行。`quote` 至多 300 字、先脱敏；`quote_sha256`
  与 `quote` 同在同缺。`url` 只给 assumption 用，并且一定标 `tainted`。
- **删除即遗忘**：出处状态 `live → trashed → live | deleted`，`live → deleted`。会话进回收站时出处先标 `trashed`，条目退出推送但保留；
  原记录被删时同一事务里置 `deleted`，`quote` 与 `quote_sha256` 清空；只靠已删出处支撑的 confirmed 条目标 `unsupported`，
  退出推送进 Review。owner 手写的条目不受影响。

### 5.1 `note` 出处与 `orbit wiki import`（判据 1，契约 `import`）

- **一个文件一条 note**（迁移 0316，表 `wiki_note`）：`POST /api/runner/wiki/spaces/:id/notes` 收 `{path, text, readBy: "server"}`，
  正文和路径先过共享脱敏器（带 owner 的 `workspace.env` 值），**只存脱敏后的正文、它的 sha256 和路径**，原文不落库。
  `UNIQUE (space_id, content_sha256)`：同一文件重导、或同样内容换个文件名（AGENTS.md 重复 CLAUDE.md），回答已有的那条
  （`created: false`），不产生新行。回答是 `{ id, spaceId, path, contentSha256, chars, redacted, created }`，不带正文：读 note 的是服务端，
  不是哪个会话的模型；服务端的导入作业交给模型的就是存下的脱敏正文，所以模型抄的引文对得上原文。不带 `readBy: "server"` 的登记——
  服务端执行之前的 `orbit wiki import`，会用会话自己的模型读 note——在登记任何东西之前就被拒 `WIKI_SERVER_EXECUTES`（409）。
  正文至多 10 万字、路径至多 500 字。
- **引用**：`{ kind: 'note', ref: <note id>, quote? }`，只在本 owner 的 note 里解析（别人的 note 是 `WIKI_SOURCE_UNRESOLVED`），
  引文校验和 Automatic 的核实读的都是存下的脱敏正文；出处的 `locator` 是 `{ path }`，客户端显示成「Note · 路径」。
  note 是 agent 写的二手内容，不算 owner 原话；核实者只读到 note 时，结论最多 `unreviewed`（§7.5 的 `second_hand`）。
- **提议**：只由服务端的导入作业提（`import.propose.made`，见下）。P11 起没有路由收导入的 op：收会话自己的模型读出的条目的
  `POST /api/runner/wiki/spaces/:id/imports` 已删除，还调它的 runner 得到 404。origin 由作业定为 `import`（不看 op 里的字段）。
  生效只看 space 的审阅模式：Manual 全部待审；Tiered 直接生效为 Unreviewed（按抽检规则抽检）；Automatic 先等核实，
  由服务端的 verify 作业替调用命令的会话核实（`reviewModes.verification.who.server`，§24.7）。安全底线照常：principle 拒
  `WIKI_KIND_OWNER_ONLY`，tainted 待审，熔断，每个变更集至多 30 个 op。变更集上记的是跑 `orbit wiki import` 的那个会话：等核实的 op
  按它的核实，每轮、每会话的待审配额按它算。登记 note 的路由要带 `X-Orbit-Session-Id`（无会话 400），别的 owner 的 space 是 404。
  导入的每条路由只让会话进它 workspace 绑定的那个 space：workspace 不在任何 wiki 里是 `WIKI_SPACE_UNBOUND`（409），绑在别的 space 是
  `WIKI_SPACE_MISMATCH`（409），什么都不读不写；同一 space 里后来的会话照样能领走前一个会话留下的作业。
- **`orbit wiki import --from <dir|file> --space <id> [--max-ops N] [--concurrency N] [--state FILE] [--json]`**（runner-go `wiki_import.go`、
  `wiki_import_server.go`）：在 runner 上逐文件登记还不是 note 的文件 → 交给服务端的一个导入作业（见下）：System model 从每条 note
  的脱敏正文里抽至多 6 条 → 整批 dryRun 自检 → 提议；命令等作业结束、打印它的报告。每次运行至多 30 个 op；因内容被拒的 op 丢弃并计数，
  从第一个因名额被拒的 op（`WIKI_QUOTA`、`WIKI_REVIEW_QUEUE_FULL`）起留给下一次运行，所以要审的一批一批进 Review。principle 不提议、只计数。
  目录按 frontmatter 的 type（feedback、user、reference、project、其余）再按文件名排序，跳过 `MEMORY.md`。
  在本机（`$ORBIT_HOME/wiki-import` 或 `--state`）记住导到了哪：重跑从断点续，导过的文件不再送模型，内容变了的按新
  note 导。命令自己不调任何模型：`--model` 在 P11 删除，也不起 Claude Code、不要任何 `ANTHROPIC_*` 变量。
- **服务端读 note**（服务端执行 P5，契约 `import.server`；P11 起是唯一的路径）：
  - 命令先问 `GET /api/runner/wiki/spaces/:id/import`：回答 `{ executor: "server", model, modelState }`，P11 起对每个账号都是 `server`。
    回答不是 `server` 的——把账号留在 runner 上的服务端回的 `runner`，或没有这条路由的老服务端回的、不带拒绝码也不点名 space 的 404——
    就是服务端太旧：命令说明这一点，什么都不登记，它自己没有模型可用。别的 404（space 不是调用方的、wiki 关着）和别的拒绝照实报出，
    同样什么都不登记。
  - 回 `server` 时，命令列文件、读 frontmatter、登记 note（body 带 `readBy: "server"`），然后把要读的 note 和带着上次没提议的 op 的
    note，按顺序一次交给 `POST .../import-jobs`（作业 id 由命令起，重发是同一个作业；至多 1000 条 note），等 `GET .../import-jobs/:jobId`
    的作业结束，打印作业报告里的数字，并把报告写回本机的记忆，所以下一次运行从断点续。不需要会话的 provider，不起 Claude Code。
  - 作业（wiki-worker 的 `import`，优先级 1）：每条 note 经模型请求队列调一次 System model（step `import`，unit 是 note id，
    system prompt 和 prompt 与 P11 之前 runner 上发的逐字相同，max_tokens 8192），不合格的带着问题再问一次（step `import_retry`）；解析、
    修复、字段和语言检查、verify.command 必须出现在 note 的代码里、引文逐字匹配，都照 P11 之前 runner 的检查——
    `src/shared/src/wiki-import.fixture.json` 存着 runner 的 Go 代码在 P11 之前对一组 note 和回答给出的结果（它的 Go 测试写下，此后冻结），
    `wiki-import-golden.spec.ts` 让服务端的实现逐字节对上它；P10 放行了服务端读 note 与 runner 不同的地方（`wikiImportNote`），那里以服务端的
    为准，Go 那边的不回移。回答的 JSON 按 encoding/json 的读法：`{entries}`
    包裹键不区分大小写，字符串和键里的孤立代理字符读作 U+FFFD，超出 float64 范围的数字使整个回答判为解析失败（不读成 Infinity）。
    锚点查 space 的快照：路径在默认分支的树里、
    提交被默认分支可达；space 的 runner 能取时先要一份新快照（最多等 180 秒，持租约等），取不到就用 space 已有的快照，
    都没有就不带锚点。之后先 dry run，再以 import 来源、调用会话的身份、`wiki-import:<空间和 op 的哈希>` 幂等键提议；
    分批规则同上：遇到 `WIKI_QUOTA` 或 `WIKI_REVIEW_QUEUE_FULL`，剩下的留给下一次。
  - 命令停止等待（作业留在服务端，id 记在本机，下一次运行先收它的结果）：System model 拒了 key 或没配置时立即停；模型
    不在线、或作业没开始，超过 10 分钟时停；作业已经失败重试 3 次时停。作业失败时，交给它的 note 保持已登记，下一次运行交给新作业。
  - **runner 门**（`WIKI_SERVER_EXECUTES`，409）：不带 `readBy: "server"` 的登记——也就是会用会话自己的模型读 note 的老版命令——在登记
    任何东西之前就被拒，老版命令因此在第一次登记就停下，不会调任何模型。会话的模型读出的条目没有路由可交（`POST .../imports` P11 删除）。

---

## 6. 状态机

### 6.1 条目

```
proposed ──accept / edit──▶ active ──supersede──▶ superseded
    │  ▲                       ├────retire──────▶ retired
    │  │                       └────reject──────▶ rejected   （仅审阅模式直接生效、trust 为 auto / unreviewed 的条目）
    │  └──reopen（§7.5）── rejected
    └──reject / expire / withdraw──▶ rejected
```

- 生来就是 `proposed`（等 Review 的 add / supersede，或 Automatic 里等核实的 add）或 `active`（owner 自己的，或审阅模式直接生效的 add）。
  `superseded`、`retired` 是终态。`rejected` 是「已结束」（`states.entry.ended`：不推送、agent 检索不到、客户端显示为结束），
  但不再是终态：唯一的出路是 §7.5 的重开——当时读不到任何出处原文、被 unsupported 结论拒掉的谱系回到 `proposed`，重新等核实。
- Automatic 里等核实的 add：核实结论 supported 让它变 `active`（trust `auto`，证据或污染封顶时是 `unreviewed`，§7.5），partial 变 `active`（trust `unreviewed`），
  unsupported 与 duplicate 让它变 `rejected`（§7.4）。
- 审阅模式直接生效、还没人确认的条目（trust `auto` / `unreviewed`），owner 在抽检卡上或在条目上 Reject 时变 `rejected`，与被拒的提议一样留作反例。
- 被拒的条目保留，作为反例：以后提议的 `similar[]` 会显示「曾被拒：理由」。
- 库里的不变量（CHECK）：`superseded` 当且仅当 `superseded_by_id` 非空；`retired_at` 当且仅当状态已结束（superseded、retired 或 rejected）；
  `trust = proposed` 当且仅当状态是 `proposed` 或 `rejected`。

### 6.2 op 的决定

提交时记为 `pending`（等 owner）、`auto_applied`（立即生效）或 `verifying`（Automatic 收下、等核实结论，§7.4）。
`auto_applied` 只有两种出路：审阅模式直接生效的 add，owner 在条目上 Reject 时变 `rejected`（§7.3 的逐条 Reject）；owner 在条目上
Confirm 时，模式对它生效过、还没人答的 op 变 `accepted`（§7.5）。其余 `auto_applied` 不再变。`rejected` 只有 §7.5 的重开能让它
回到 `verifying`（当时读不到原文的 unsupported 结论）；Automatic 的 space 里等 owner 的 tainted add / amend，重开也能把它从 `pending`
送去 `verifying`。其余被拒的 op 不再变。`verifying` 只由事实离开：核实结论让它变 `auto_applied`（supported / partial 生效）、`pending`
（生效后被抽成抽检卡）、`rejected`（unsupported 记 `not_true`，duplicate 记 `duplicate`）或 `conflict`（amend 的目标条目在
结论到来前已变，或已归 owner）；整次撤回或 amend 的目标条目离开 active 时变 `withdrawn`。它不过期，也没有任何时钟会动它。
`pending` 只会变成：

| 决定 | 何时 |
| --- | --- |
| `accepted` | owner 接受，且已生效 |
| `edited` | owner 改过再接受，改后的版本已生效 |
| `rejected` | owner 拒绝，必须选理由：Not true / Not useful / Duplicate / Too specific（存为 `not_true` / `not_useful` / `duplicate` / `too_specific`） |
| `conflict` | owner 接受时 baseRevision 已不是当前版，什么都没生效 |
| `expired` | 等了 14 天 |
| `withdrawn` | owner 决定前，目标条目已被别的 op 取代或退役（或被整次撤回），这个 op 不再适用 |

抽检卡（`spot_check`）也是 `pending` 的 op：效果已经生效，accept 是确认、edit 是 owner 改写后确认、reject 是撤销；条目在 op 生效后又被改过时记为 `conflict`。

库里的不变量：`decided_at` 当且仅当已决定（`pending` 与 `verifying` 都没有）；`decision_reason` 当且仅当被拒；
`verifying` 的 op 不带结论，只有 add 与 amend 会等核实或带结论；`verification_evidence` 只在有结论时才可能有值（迁移 0314）；
`verification_history` 是列表，没被重开过的 op 是空列表。

### 6.3 变更集

`pending`（还有 op 等 owner 或等核实，此时必须有 `expires_at`）→ `settled`（都没有了，此时有 `decided_at`）。
§7.5 的重开把一个 op 送回等核实时，它所在的 `settled` 变更集回到 `pending`（重新给 `expires_at`），所以 `settled` 不再是终态。
全部立即生效的变更集一记录就是 `settled`；一个 op 都没通过的请求不留变更集。Review 只列出有 op 在等 owner 的变更集：
只剩 op 在等核实的变更集不是 owner 的卡片。

---

## 7. trust 与生效策略

### 7.1 trust

| trust | 含义 |
| --- | --- |
| `owner` | owner 写的：owner 自己的 add / supersede |
| `confirmed` | agent、维护作业、导入或巡检提议，owner 接受（原样或改过）；或 owner 接受了它的抽检卡；或 owner 在条目上 Confirm（§7.5） |
| `auto` | 审阅模式直接生效、没人看过：Tiered 下出自 owner 原话或经机器验证的，Automatic 下通过校验的全部。推送，标 Auto |
| `unreviewed` | Tiered 直接生效但既无 owner 原话也无机器验证的；Automatic 核实为 partial 的、读不到任何出处原文的、或 tainted 的（§7.5）；或被整次撤回、被拒的抽检恢复过的。显示、标 Unreviewed，从不推送 |
| `proposed` | 没被接受：所有待审条目和被拒条目 |
| `external` | 靠网页衍生出处支撑（阶段 3 引用 url 的 assumption），从不推送 |

只推送 `owner`、`confirmed` 与 `auto`。生效时 trust 的变化：owner 的 add / supersede → `owner`；被接受的 add / supersede / amend → `confirmed`
（被接受的 amend 落在 `auto` / `unreviewed` 条目上时也变 `confirmed`）；审阅模式直接生效的 add / amend → `auto` 或 `unreviewed`；
抽检被接受 → `confirmed`；owner 在条目上 Confirm → `confirmed`；被整次撤回或被拒的抽检恢复的条目 → `unreviewed`；其余生效的 op 不改 trust。owner 改过再接受时，
修订作者记为 owner，trust 仍是 `confirmed`。

### 7.2 生效策略（设计 §4.2）

| 来源 \ op | add | reinforce | amend | supersede | retire | challenge |
| --- | --- | --- | --- | --- | --- | --- |
| owner | 立即 | 立即 | 立即 | 立即 | 立即 | 立即 |
| agent / maintenance / import / watch | 待审 | 立即（space 可关） | 待审 | 待审 | 待审 | 立即 |
| 被污染的 op（owner 除外） | 待审 | 待审 | 待审 | 待审 | 待审 | 立即 |

- 污染：调用会话在这个 op 之前用过 WebFetch / WebSearch（codex 的 webSearch 也算），或引用的 turn 来自被污染的时段，或引用的 note 在
  frontmatter 里用 `originSessionId` 指向本 owner 用过它们的会话。这个值是引擎自己的会话 id，按 `session.runtime_session_id` 查；
  没写或查不到的 note 不算污染。会话用 `wiki_note` 记的 note 带 `session_id`（§11），直接按这个会话判定。
  被污染的 op 按第三行处理，Review 卡上有 Web-derived 警示。
- challenge 从任何来源都立即生效：它只打一个标，作用是让条目立刻退出推送，等一个答案：owner 在 Review 里 Re-confirm、Amend 或
  Retire，或一次**显式回答它**的 amend（`answersChallenge` 指向同一 entry 上待决的 challenge，`reviewModes.challenge`）在生效时把它
  记 `edited`。没点名 challenge 的 amend 不关任何 challenge。
- `wiki.ts` 的 `WIKI_EFFECT_POLICY` 是这张表的数据形态，`wikiOpEffect()` 给出单个 op 的结论。
- **决定**：`POST /api/wiki/changesets/:id/decide`，逐个 op 给 `accept` / `edit` / `reject`；只在 owner 通道（§11）。
- 这张表管条目。wiki 聊天里「从 main 重写」的卡（方案 A，§28.5）不是条目的 op：在写死的边界内起草即排服务端的重写，字由服务端的作业写，agent 仍然
  没有接受、确认、覆写页面的工具（`agentSurface.notTools`：agent 能让服务端按 main 重写它点名的节，不能决定写什么字）。

### 7.3 审阅模式（判据 7）

生效策略先判；它直接生效的（owner 自己的写入、reinforce、challenge）不受模式影响。它扣下的，由 space 的 `reviewMode` 决定：

| 模式 | 直接生效的 | trust | 其余 |
| --- | --- | --- | --- |
| `manual` | 无（就是 §7.2，和阶段 1 一样） | — | 进 Review |
| `tiered` | add，以及对 `auto` / `unreviewed` 条目的 amend | owner 原话或机器验证 → `auto`，否则 `unreviewed` | 进 Review |
| `automatic` | 同上，但**先核实再生效**（§7.4）：收下后记 `verifying`，按核实结论生效 | supported → `auto`，partial → `unreviewed` | 进 Review |

- **只放行 add 和 amend**：只有它们撤得回来（撤回把 add 退役、把 amend 恢复到上一版）。supersede 与 retire 会结束一条谱系，
  终态回不来，所以任何模式下都待审；autoAcceptReinforce 关着时被扣下的 reinforce 同样待审。op 行上记 `applied_by_mode`
  （Automatic 的 op 在结论让它生效时才记）。数据形态是 `wiki.ts` 的 `wikiReviewEffect()`：Tiered 返回 `applied`，
  Automatic 返回 `verifying`。
- **Tiered 的分类**（`wikiTieredBasis()`）：
  - **owner 原话**：kind 是 decision 或 convention，出处里至少一条是 owner 自己的话，且引文校验通过。owner 自己的话 =
    owner 从用户门发出的 message / steer（带显式路由意图、client turn id 不是控制面自己的命名空间；runner 门转发的消息不带意图，
    所以 agent 冒充不了），或 owner 回答过的 AskUserQuestion（`decided_by_id` 非空的 ALLOWED 审批）。
    **已知缺口**：Apple 客户端发消息时还不带路由意图，这些消息暂不算 owner 原话，相关条目显示为 Unreviewed；客户端补发意图后即可。
  - **机器验证**：recipe 的验证命令由维护作业重跑为绿（维护作业还没有回报通道，所以现在一律不算）；pitfall 的锚点复验是
    `verified`，且出处覆盖 2 个以上独立会话。新条目的锚点还没复验过，所以 add 在复验之前不会是机器验证；不动锚点的 amend
    沿用条目的复验结果。
  - 其余一律 `unreviewed`。
- **五条安全底线**（任何模式都生效）：principle 只有 owner 能写（`WIKI_KIND_OWNER_ONLY`）；tainted 绝不靠模式放行——Manual 与
  Tiered 下待审，Automatic 下先核实但结论最多到 Unreviewed（§7.5）；修改或退役 owner
  写的、owner 确认过的条目（trust 是 owner / confirmed，或有任何一版由 owner 写）一律待审；单个变更集经模式直接改动的条目数
  超过开始时 active 条目的 10% 就熔断，越线的 op 拒 `WIKI_QUOTA`（active 少于 100 条时不熔断，让空 space 能写入第一批）；
  每个变更集最多 30 个 op（`limits.opsPerChangeset`）。
- **抽检**（按事实，不用时钟）：Tiered 直接生效的 op 每 10 个抽 1 个进 Review；Automatic 并入了抽检（不再有独立
  `automaticSpotChecks` 开关），按结论生效的 op 每 200 个抽 1 个供维护在后台自查处理，不进 owner 的 Review、不计入 `pendingOps`
  与 `toReview`。位置由 space 与块号的哈希决定，重放抽到同一个。
  抽检卡记 `pending` + `spot_check`，在 Tiered 下是 Review 里的卡片，但**不占 30 条待审名额**（判据 7 第 3 版：名额只留给需要 owner
  决定的条目），所以队列满时既不拒绝已生效的 op，也不跳过抽检。最近 10 张已答的抽检卡
  （只算模式最近一次变更之后记录的）里被拒超过 30% 时，同一事务把 space 改回 `manual`（对模式做 compare-and-set），
  提交后给 owner 推一次通知；已经是 Manual 的 space 不会再切、也不会再通知。
- **整次撤回**：`POST /api/wiki/changesets/:id/revert`，owner 门、不带会话头。把这个变更集里模式直接生效、owner 还没答过的
  op 全部撤掉：add 的条目退役，被 amend 的条目恢复到这次运行第一次改它之前的那一版（带那一版的出处）并变 `unreviewed`，
  这次运行未答的抽检卡撤回；还在等核实的 op 记 `withdrawn`（add 的 proposed 谱系随之变 `rejected`），之后到来的结论不再能让它生效。撤回本身是 owner 的一个变更集，走 `recordChangeset` / `applyOp`，留修订历史；幂等键
  `revert:<变更集 id>`，再按一次返回第一次的回答。已离开 active、或之后又被改过的条目不动，列在 `skipped` 里。撤回后这些条目立刻退出推送。
- **逐条 Reject**：`POST /api/wiki/entries/:id/reject`（`reason` 取四个拒绝理由之一），owner 门、不带会话头。只对 active 且 trust 是
  `auto` / `unreviewed` 的条目：条目变 `rejected`，拒绝记在当初创建它的那个模式生效的 add 上。那个 add 若是未答的抽检卡，
  这就是它的回答，计入拒绝率。其余条目回 409：提议在 Review 里拒，owner 写的或确认过的用 retire。
- **批量导入**（预览 space 的一次性载入）：在 apiserver 里直接构造 `WikiService` 调 `submitChangeset`，principal 为
  `origin: 'import'`、`authorKind: 'system'`，不冒充 owner；Automatic 的 space 里先等核实，同一 principal 调
  `listVerifications` / `recordVerifications` 取待核实的 op、写结论（§7.4）；出处可以只挂记录 id、不带引文；
  幂等键防重放；每个变更集最多 30 个 op，熔断照常。

### 7.4 Automatic 先核实再生效（判据 7 第 3 版）

owner 2026-09-27 定：Automatic 收下的 op 先由模型核实，再按结论生效。核实是**另一次**调用，和提出 op 的那次调用分开，
对照 op 自己引用的一手记录下结论，没有看过提议者的推理。当初是 runner 上用干净的 Claude Code 调本地模型；服务端执行以来是部署的
System model，在服务端的 verify 作业里（`jobs.kindRuns.verify`，§24.7），P11 起只有这一条路。

- **待核实**：Automatic 收下的 op（add，或对 `auto` / `unreviewed` 条目的 amend，过了全部底线）记 `verifying`：不生效、
  不推送、不是 Review 卡片；不占 30 条待审名额，也不计 opsPerTurn / opsPerSession；熔断与每变更集 30 个 op 照常算它。
  提议者拿到的回答是 `pending`，带 `waitsFor: "verification"`。add 的谱系先以 `proposed` 写下（similar[] 与结论都要读它）。
- **四种结论**（`reviewModes.verification.verdicts`）：

  | 结论 | 结果 |
  | --- | --- |
  | `supported` | 生效：add 的谱系变 active、amend 写新版，trust `auto`，推送；证据封顶时 trust `unreviewed`、不推送（§7.5） |
  | `partial` | 生效，trust `unreviewed`：显示、不推送，owner 可 Reject |
  | `unsupported` | op 被拒，`decision_reason = not_true`，核实理由记在 op 上；add 的谱系变 `rejected` 留作反例，之后的 similar[] 显示 `rejectedReason: not_true` 和 `rejectedBecause`（核实者原话） |
  | `duplicate` | 必须用 `duplicateOf` 指明重复的是哪条：只能是这个 op 自己 similar[] 里的条目，或 amend 自己的目标条目，且必须 active。op 被拒（`decision_reason = duplicate`，add 的谱系随之 `rejected`），它的出处追加到那条条目上（同 reinforce，内容、状态、trust 不变）；space 关了 `autoAcceptReinforce` 时不追加 |

  生效同样只经 `applyOp` / `recomputeFlags`；结论让它生效的 op 记 `auto_applied` + `applied_by_mode = automatic`，所以整次撤回、
  逐条 Reject、抽检都把它当作模式生效的 op。amend 在结论到来时再过一遍底线：目标条目已变、或已归 owner（owner 写过或确认过），
  就记 `conflict`，什么都不改（结论照样留痕）。
- **留痕**（迁移 0312）：op 上的 `verification_verdict`、`verification_reason`（一句话，脱敏，≤500 字）、`verification_model`（≤200 字）、
  `verified_at`（服务端记录时刻）四个同在同缺，`verification_duplicate_of` 当且仅当结论是 duplicate。读回来是 op 的
  `verification: {verdict, reason, model, at, duplicateOf}`。`verification_duplicate_of` 是 wiki 里唯一不带外键的内部指针：
  它是核实者说过的话，要比它指的条目活得久（外键级联会把整行留痕删掉，SET NULL 会改写它）。
- **谁能回报**：
  - 服务端的 verify 作业（§24.7，`reviewModes.verification.who.server`）：会话提议的 op 由它核实。它不是会话，也不以会话的名义写：报结论时
    用的身份是**提议这批 op 的那个会话**（取自作业的输入），写下的行 authored `system`。只核实提议者自己的 op 这条规则不变：作业只够得着
    它点名的那个会话的 op，读的是 `WikiService.listVerifications` 给出的那个会话的列表。每条结论单独一个事务（`recordVerifications`），
    各自回答 `applied` / `rejected` / `reinforced` / `conflict` / `refused`；全被拒时回第一条拒绝的状态。同一结论重报回放、不写；换结论 409。
  - runner 门 `GET /api/runner/wiki/spaces/:id/verifications` 与 `POST …/verifications/request`：必须带 `x-orbit-session-id`（无会话一律 400），
    只数**提交这批 op 的那个会话**自己还在等的 op（列表是空的，带 `servedBy: "server"` 与 `waiting`），并请服务端核实它们；别的会话的 op、
    别的 owner 的一切都不在其中。没有会话再回报结论：收结论的 `POST …/verifications` 在 P11 删除。
  - 系统导入路径：`{origin: import, authorKind: system}` 的 principal 在容器里直接调 `WikiService.listVerifications` /
    `recordVerifications`，只够得着不带会话的 import 变更集，落到同样的留痕。
  - 维护运行接手核实（`reviewModes.verification.adoption`）：提议它的会话已经结束——run 状态 SUCCEEDED / FAILED / CANCELLED，
    或已 completed / 已删除——还在等核实的 op，没人会再核它（2026-09-29 冷启动时 orbit space 有 71 个，来自 3 次失败的维护运行）。
    本 space 的维护运行——它的 `maintain` 作业（§27，2026-10-11）——在自己的核实之后、在 worker 里接手它们，走同一个
    `WikiService.listVerifications` / `recordVerifications`（带 adopt）；没有哪道门够得着这一步（runner 门的
    `GET` / `POST …/maintenance/verifications` 在 P11 删除）。接手两类 op：提议它的会话已经结束的，从不接手还在跑的会话的、不带会话的；
    以及本 space 已结束的作业留下的——由作业提议（`wiki_changeset.job_id` 有值、没有会话）、作业状态是 succeeded / failed / cancelled、
    又不是接手它的这个作业的 op。不接手本作业自己的（它以提议者身份核实，§27.3），不接手还在 queued / running / waiting 的作业的，
    不接手别的 space 的。两类合成一个列表，按记下的先后、旧的在前，每次最多 `maintenance.job.rules.adoptOpsMax`（50）个，没拿到结论的
    留给下一次运行，不让本次运行失败。列表里每个 op 的 `similar[]` 除了当时记下的，还加上它的草稿**现在**的近邻（不含它自己的谱系）——等待期间，
    后来的 op 可能已经把同一条知识变成了 live 条目；duplicate 可以点名这些近邻里的任何一个，走现有的 reinforce。
    另有一道确定性的闸：接手的 add 若按结论会生效，而 space 里已有一条 active 条目与它的谱系**一字不差**（同种类、同标题、同摘要），
    就按那条的 duplicate 处理——谱系 rejected、`decision_reason = duplicate`、出处按 duplicate 的规则加到那条上（tainted 不加、
    `autoAcceptReinforce` 关着不加），回答 `reinforced`；留痕照记模型给的结论，不写 `verification_duplicate_of`（只有 duplicate 结论才点名）。
    其余一切同提议者自己的核实：没结论不生效，出处按提议它的会话读（作业的 op 照它的作业自己核实时那样读，不按任何会话），
    tainted 最多 `unreviewed`，读不到原文的封顶且不计，unsupported 照常计入自动退回，space 不是 Automatic 就拒收。
    越权判定放在写结论的地方：这些 op 的结论只收本 space 的 maintain 作业报来的；会话、提议它的作业自己、别的 space 的运行、
    别种作业报来的，一律 404，和没有这个 op 一样。
- **不靠时钟**（选的是「一直等着」）：`verifying` 的 op 没有结论就一直等，不过期、不撤回、不生效，`pendingExpiryDays` 管不到它。
  让它结束等待的只有事实：结论到来；owner 整次撤回（`withdrawn`）；amend 的目标条目离开 active（`withdrawn`）。
- **离开 Automatic 之后**：space 不再是 Automatic（owner 切走，或下面的退回）时，结论一律 409 拒收，op 原样继续等，
  直到 space 再切回 Automatic 或被整次撤回——模式已经不让核实者做主，之前算出来的结论不能越过它。
- **自动退回**：一条 `unsupported` 结论记下时，若 space 仍是 Automatic，数模式最近一次变更之后最近 50 条结论里的
  unsupported；超过 50 的 30%（即 ≥16 条）就在同一事务里把 space 改成 `tiered`（`reviewModeChangedBy = verification`，
  对模式做 compare-and-set），提交后给 owner 推一次通知（`notifyWikiVerificationTripped`）；已经不是 Automatic 的不再切、不再通知。
- **`orbit wiki verify`**（runner-go，§11）：请服务端核实本会话提议、还在等的 op（`POST …/verifications/request`），再读列表的
  `waiting` 直到归零；P11 起它自己不调任何模型。

### 7.5 核实拿得到证据（判据 7 第 4 版）

owner 2026-09-27 定：核实必须拿得到证据。预览 space 里出处全是工具、thinking、系统事件的 op，核实者一个字原文都看不到，
95.7% 被判 unsupported；有一条可读出处的 op，unsupported 只有 0.9%。JSON 的 `reviewModes.verification.evidence` 与 `.reopen`、
`reviewModes.entryConfirm`、`floors.taintedWaits` 是权威，下面是说明。

- **出处原文**：提交时的引文校验、核实列表、案卷行的位置（16.3）读的是**同一份**原文（`wiki-verify-evidence.ts`：`runEventText`、
  `toolCallText`、`approvalText`）。run_event：user / assistant / thinking 取 `text`；tool_use 是工具名加输入（每个键一行）；
  tool_result 是 `content`（字符串，或各文本块按行拼接，图片块没有字），工具报错时前面标一句；error 取 `message`；background_task 取
  `command` 与 `summary`；turn_end 取 `subtype`；system 只取它带的文字（`text`、`notice`、`stderr`），`subtype=context` 这类统计没有原文。
  tool_call 行是调用和结果合在一起：工具名、输入（每个键一行）、输出（字符串、文本块，或把文本块放在 `content` 里的结果）——引命令和引输出
  一样是这条记录的原话（判据 2 第 2 版之前只有输出）。approval 是回答与 owner 的附言各一行，ExitPlanMode 再加它批的 plan。
  每种文本都由若干「部分」按行拼成，顺序固定。空串或只有空白算**读不到**：claude 的 thinking 大多是空串，那是一条没有内容的记录，
  不是一条「什么都没说」的证据。
  交给核实者前先过共享脱敏器（`secret-redaction.ts`，含本 owner `workspace.env` 的真实值），再按 `verificationSourceMaxChars`（8,000 字）截断。
- **证据标记**：核实列表的每个 item 带 `evidence: readable | second_hand | unreadable`（一条出处都没有原文是 `unreadable`；有原文的全是 note 是
  `second_hand`；其余 `readable`）。服务端记结论时**自己再读一遍**，
  不信核实者报的，并把它存进 op 的 `verification_evidence`（迁移 0314、0470；0314 之前的结论为 NULL），读回来是 `verification.evidence`。
- **只读到 note 不算核实了内容**（`second_hand`，设计 `docs/wiki-memory-claims-design.md` §3.4、§6.1）：条目是从 note 抽的，只读 note 的结论只说明抄得对。
  supported、partial 都按 `unreviewed` 生效（显示、不推送）；unsupported 照样拒绝；duplicate 仍转 reinforce。这些结论都计入自动退回，因为模型确实读了原文，
  重开也不碰它们。note 旁边有别的带原文的出处就不算，不论那条是什么类别（agent 回复、thinking、任务文本照常得 `auto`）；旁边的出处没有原文（空 thinking，
  或库里读不到原文的 commit）时仍算，因为结论读到的不是那条。旧条目和旧结论不改。
- **证据类别**：`wikiEvidenceClass()`（`wiki.ts`）按 §6.1 的表给每条出处分类，`WikiService.sourceText` 给出每条记录的类别；强弱依次是 `observed`（工具调用和结果，
  写文件类工具与 wiki 读取除外；background_task、error、commit、merge receipt）、`owner_words`（`isOwnerTurn`、`isOwnerAnswer`、owner 解决的 blocker）、
  `agent_words`（assistant、thinking、写文件类工具、wiki 读取、输入是 agent 自己写的工具，别的会话发来的 turn、父会话写给子会话的开场。这类工具的名单是 `project_send`、`task_comment`、`session_send`、`session_reply`、`session_create`、`task_create`、`task_create_batch`、`task_update`、`task_evidence_submit`、`wiki_propose`、`notify`、`SendMessage`、`Agent`、`Task`，按去掉 `mcp__<server>__`、`orbit__` 之后的名字判定，是第二次回放开跑前定的）、`no_intent_words`（其余 message 和 steer、
  旧会话的 user 事件、其余审批）、`task_text`（任务 run 的开场、task、task comment）、`orbit_or_shell`（Orbit 自己写的 turn、shell、interrupt、
  turn_end、system 事件）、`memory`（note）。影响信任的只有“全是 `memory`”和下一条来自声明的 op，其余情况类别只记录口径。
- **来自声明的 op（`opRules.promptedBy`、`reviewModes.verification.evidence.promptedBy`）**：只核对声明那一遍的 op 记 `promptedBy`（写入事件的 id 和文件名；回填点名的 note 记 note 的 id 和文件名；`wiki_note` 记 note 的 id，文件名写 `wiki_note`，因为 CLI 记的 note 没有自己的事件；`wiki_changeset_op.prompted_by`，迁移 0471）。这是服务端字段：只有维护作业通过写入口不对外的参数设置，agent 在 op 里传了按形状拒绝（`WIKI_SCHEMA`）。它不算出处，也不出现在任何读接口里。这样的 op 没有第一手出处时，证据记 `second_hand`，`supported` 最多 `unreviewed`。第一手要满足：核实者读得到原文，类别属于 `WIKI_FIRST_HAND_EVIDENCE`（`observed`、`owner_words`）；`observed` 的出处还要求交给核实者的原文和这条声明没有连续 60 个字符相同（`wikiRepeatsNote`，markdown 标记不算，弯引号算直引号，连续空白算一个空格），否则那只是工具结果里又读到一遍 memory。owner 的话不受这一条影响。声明原文按 `promptedBy` 从写入事件或 note 重新读，读不到时不做这项比较。不带 `promptedBy` 的 op 不受影响。
- **读不到原文不等于无支撑**：全部出处都读不到原文的 op，supported、partial、unsupported 一律按 `unreviewed` 生效（显示、不推送）；
  duplicate 仍转 reinforce（只追加出处）。这些结论不计入自动退回：退回窗口只数有可读原文（`readable`、`second_hand`，或 0314 之前记下）的结论。
- **tainted 在 Automatic 下**：`wikiReviewEffect` 让 Automatic 把 tainted 的 add、对机器写的条目的 amend 送去核实（Manual、Tiered 仍待审；
  对 owner 写过或确认过的条目的 amend、supersede、retire、reinforce 仍等 owner）。核实结论最多到 `unreviewed`：supported、partial 都是
  `unreviewed`，unsupported 照样拒绝并计入退回，duplicate 被拒但**不追加任何出处**——tainted 的出处不能改变已有条目的推送资格
  （例如凑成 pitfall 的「2 个以上独立会话」）。它不占 30 条待审名额，不推送；runner 门的 `wiki_search`、`wiki_get` 与会话开场推送都拿不到
  「tainted 且 trust 不是 owner / confirmed」的 active 条目（提出它的会话自己的待审提议照旧看得见）；owner 在 web / iOS 里照常看得到。
  规则函数是 `wiki.ts` 的 `wikiVerdictEffect()`。
- **owner 确认**：`POST /api/wiki/entries/:id/confirm`，只在用户门、不带会话头（带会话头拒 `WIKI_OWNER_CHANNEL_ONLY`），没有对应的 MCP 工具。
  对 active 且 trust 是 `auto` / `unreviewed` 的条目（tainted 与否都可）：写一版由 owner 署名的修订（内容不变，出处沿用当前版的 live 出处），
  trust 变 `confirmed`，从此可推送；模式对它生效过、还没人答的 op 与它未答的抽检卡记 `accepted`，之后整次撤回那次运行不会再动它。
  其余条目回 409。推送与 agent 检索的规则因此是：tainted 的条目只有 trust 是 owner / confirmed 时才可推送、可被 agent 读到
  （`push.eligible.taintedOnlyWithTrust`）——owner 在 Review 里接受的 tainted 提议也在内，与设计 §10.3「接受之后才可推送」一致。
- **重开**：`WikiService.reopenVerifications(principal, spaceId)`。owner 走用户门 `POST /api/wiki/spaces/:id/verifications/reopen`
  （不带会话头）；一次性导入在容器里用 `{origin: import}` 的 principal 直接调，只够得着自己的变更集；runner 门没有这条路。它做两件事，
  每个 op 单独一个事务、对 op 当时的决定做 compare-and-set，所以重复调用找不到可动的东西，也没有任何时钟会调它：
  - 被 unsupported 结论拒掉（`not_true`）、且当时全部出处都读不到原文的 add / amend——看结论上的证据标记；0314 之前的结论没有标记，
    就按当时的读法判断（那时只给核实者 user / assistant 事件的原文，其余事件一概没有）——回到 `verifying`：旧结论、旧决定与重开时刻
    追加进 `verification_history`（旧的在前），add 的谱系回到 `proposed`，已 settle 的变更集回到 `pending`。它不再以 `not_true` 出现在
    近邻提示里（新的 `similar[]` 不带拒绝理由，核实列表里记录的近邻也按当前状态去掉）。
  - space 现在是 Automatic 时，等 owner 的 tainted add / amend 若按今天的规则会被送去核实，就转成 `verifying`，离开 Review 与 30 条名额；
    对 owner 写过或确认过的条目的 amend 继续等 owner，列在 `skipped` 里。
  - 回答 `{spaceId, mode, reopened[], toVerification[], skipped[{opId, reason}]}`。

### 7.6 一次运行的读：时间线、按 id 读变更集、条目的生效来源（判据 8）

Review 只列还有 op 等 owner 的变更集，时间线列的是 op、不说它来自哪个变更集。所以客户端只有在一次运行还有卡片挂在 Review
里时，才能把它的 op 对到运行上：折成一行、打开运行页、整次撤回。Automatic 默认不抽检，结论让它全部生效之后 Review 里
什么都不剩，这次运行在客户端里就撤不回了。下面三个读把每一次运行都点得出名字。JSON 的 `reviewModes.run` 是权威，下面是说明。

- **时间线**：`GET /api/wiki/spaces/:id/timeline` 的每个 item 带 `changesetId`（这个 op 所在的变更集）和
  `changesetAppliedByMode`（这个变更集的生效方式，见下）。`changesetAppliedByMode` 不为空的，客户端把同一变更集的 item 折成一行，
  用下面的读打开；为空的（owner 自己的写入、Review 里接受的提议、撤回本身）照旧一个 op 一行。`origin` 是变更集的，
  `appliedByMode` 仍是这个 op 自己的。
- **按 id 读变更集**：`GET /api/wiki/changesets/:id`，只在用户门，带会话头拒 `WIKI_OWNER_CHANNEL_ONLY`，别的 owner 的一律 404。
  不管它还有没有东西在 Review 里，都回答 `changesetView`：
  - 变更集本身与它的 op，形状同 Review（决定、结果、核实留痕）；
  - `appliedByMode`：有 op 由核实结论生效就是 `automatic`，否则有 op 按 Tiered 规则生效就是 `tiered`，都没有是 `null`（不算一次运行）；
  - `entries`：它的 op 提到的每个条目，按现在的样子；
  - `counts`：`applied`（由这次运行生效、效果还在的 op：`auto_applied`，或模式生效后作为抽检卡等着、或已被接受 / 编辑的）、
    `auto` 与 `unreviewed`（生效的 add / amend 里，条目现在 active、仍停在这个 op 写的那一版、trust 是 auto / unreviewed 的）、
    `rejectedByCheck`（被 unsupported / duplicate 结论拒掉的）、`toReview`（等 owner 的：抽检卡和底线扣下的，不含归维护的质疑）；
  - `revertible` 与 `revert: {adds, amends}`：**现在**调整次撤回会做什么，照撤回自己的规则算（§7.3「整次撤回」）：还 active 的 add
    各退役一条，被 amend 过、之后没人再改过的条目各退回一版。任一个大于 0 就是 `revertible: true`；已经撤回过（幂等键
    `revert:<变更集 id>`）的一律 `false`；`revert` 在 `revertible` 为 false 时是 `null`。客户端只在 `revertible` 时给出 Revert run…，
    确认框说的就是这两个数。
- **条目的生效来源**：用户门的 `GET /api/wiki/entries/:id` 给当前修订带上 `changesetId`（写出这一版的 op 所在的变更集）、
  `appliedByMode`（那个 op 的）和 `verification`（那个 op 的核实结论：模型、结论、理由、时间，同 §7.4 的留痕），没有的就是 `null`
  （owner 的 Confirm 自己写一版、没有 op）。条目说明条的第二行「Checked by <model>: <verdict>」读的就是它。runner 门的条目读不带这三项：
  给 agent 的是条目，不是它怎么被判的。

### 7.7 聊天的卡与按压（`reviewModes.chat`，wiki 聊天 2026-11-06）

- **卡不是审阅模式的 op**（§28.5）：Manual、Tiered、Automatic 三种模式下一样，不按就什么都不生效，不进 Review，不等核实。
- **按压就是 owner 的接受**（设计 §7.2）：`Apply` 在一个事务里把卡上的 op 记成一个变更集（origin `agent`，会话是这场聊天），并由 owner
  当场逐条接受（op 决定 `accepted`，`Edit` 是 `edited`）：条目 trust = `confirmed`（`trust.onApply.chatApplied`），原则类是 owner 自己的写入，
  trust = `owner`。审阅模式不碰它：Automatic 下也不走核实（否则核实可能当着 owner 的面驳回 owner 自己的话），不抽检，熔断不计它，
  不占 `pendingOpsPerSpace`、`opsPerTurn`、`opsPerSession`——它从来不等。
- **底线照旧成立**：`principleOwnerOnly`——聊天里的原则 op 起草时不拒 `WIKI_KIND_OWNER_ONLY`，只有 owner 的按压能写它；`taintedWaits`——
  按压就是有人担保（`push.eligible.taintedOnlyWithTrust`），按之前卡上写着 `Based on web content`；`ownerVouchedWaits`——做决定的就是 owner；
  `opsPerChangeset` 仍然限制一张卡。
- **撤回**：卡的 `Undo`（§28.6）经 `reviewModes.revert` 自己的写法和幂等键撤回 Apply 记下的变更集——尽管这些 op 已被那次按压接受——再把这张卡
  重写过的节恢复成旧版；revert 路由拿到这个变更集也做同样的事，只有一条路。这个变更集不是一次「运行」（`run.read.appliedByMode` 为 null）：
  Activity 不把它折成一行，也不提供 `Revert run…`。
- 不是聊天的会话照旧按 space 的模式提议，这一节对它没有任何改变。

---

## 8. op 的形状

| op | 必带 | 做什么 | baseRevision |
| --- | --- | --- | --- |
| `add` | `entry`（整条），`sources` | 新谱系，第 1 版 | 不带 |
| `reinforce` | `entryId`，`sources`（至少一个） | 往当前版追加出处，内容、状态、trust 不变 | 不带 |
| `amend` | `entryId`，`baseRevision`，`changes`，`sources` | 同一谱系的新一版；`changes` 里给的键整体替换，没给的沿用 baseRevision | 必带 |
| `supersede` | `entryId`，`baseRevision`，`entry`，`sources` | 新谱系取代旧的；生效时旧条目变 `superseded` | 必带 |
| `retire` | `entryId`，`baseRevision`，`reason` | 条目从 active 变 retired | 必带 |
| `challenge` | `entryId`，`reason` | 打 challenged，条目立刻退出推送 | 不带 |

- `amend` 可带可选的 `answersChallenge`：同一 entry 上一条 `pending` challenge 的 id（`reviewModes.challenge`）。它只在这个 amend
  **生效**时关闭 challenge（记 `edited`，`answered_by` 记 `agent` 或 `owner`），不改变 amend 自己按模式生效/待审的规则；跨条目、已决、
  不存在或形状不对回 `WIKI_SCHEMA`，这个 op 什么都不写。不带它的 amend 不关任何 challenge。

- **CAS 不可省**：amend / supersede / retire 带上写它时依据的版本号，只有它仍是当前版时才生效，否则
  `WIKI_REVISION_CONFLICT`，并返回当前版和 diff。故意不提供「当前是什么就按什么」的写法。库里的 CHECK 保证
  `base_revision` 恰好出现在这三种 op 上，`entry_id` 恰好不出现在 add 上。
- op 按它在请求 `ops` 里的位置从 0 编号（`seq`），所有回答都按这个编号指认它。
- 每个 op 独立判定：通过的 op 在一个事务里一起记录，被拒的 op 什么都不写。一个都没记录的请求，用第一个拒绝的 HTTP 状态回，
  正文里带每个 op 的结果；记录了东西的请求回 200。`dryRun` 只校验、照常回答，不记录也不发事件。状态码也和正式提交一样：
  有 op 会被记录就回 200，一个都不会记录就回第一个拒绝的状态，所以先 dryRun 自检的调用方，拿到的就是正式提交会拿到的
  （runner 的 MCP 工具一直把带 ops 正文的 4xx 当回答读；P11 之前的 `orbit wiki maintain` 与 `orbit wiki import` 也是）。回答里另带 `breaker`：
  请求开始时（还没算它的任何 op）熔断的读数 `{scope, activeAtStart, changed, remaining}`——`scope` 对维护运行的 changeset 是
  `run`（整次运行，`maintenance.job.breaker`，§27.3 第 4 步），否则是 `changeset`；`activeAtStart` 是熔断按的 active 基数；`changed` 是已经经模式改动的条目；
  `remaining` 是模式还能再改动几个不同条目，越过它的 op 会被拒。没有 op 受熔断约束时（Manual、owner 自己写、active 少于 100）
  `remaining` 为 null。同样的 op 马上正式提交，被拒的正好是超出 `remaining` 的那些。
- **幂等**：幂等键属于 owner。同一个键加同样的规范化请求是重放，返回记下的回答（`replayed: true`），不写也不发事件；
  同一个键配不同的请求被拒 `WIKI_IDEMPOTENCY_KEY_REUSED`。为此变更集上同时存 `idempotency_key` 和 `request_sha256`，两者同在同缺。

---

## 9. 限制

| 限制 | 值 | 出处 |
| --- | --- | --- |
| title / summary | 120 / 280 字符 | 设计 |
| topics / aliases | 3 / 8 个 | 设计 |
| quote | 300 字符 | 设计 |
| 每轮 op / 每个会话 op | 5 / 15，**只计等 owner 的 op** | 设计（判据 7 改为只计待审） |
| 每个变更集 op | 30，任何来源 | 设计 §8.2 |
| 每个 space 待审 op | 30，只计等 owner 决定的 op（立即生效的、抽检卡、等核实的都不计） | 设计（判据 7 第 3 版：抽检卡不占） |
| 待审过期 | 14 天 | 设计 |
| `wiki_search` limit / `wiki_get` ids | ≤10 / ≤10 | 设计 |
| 单个 alias | 80 字符 | 本契约补 |
| slug | 64 字符 | 本契约补 |
| `fields`、锚点、出处里的每段文本 | 4000 字符 | 本契约补 |
| `fields` 里的列表、锚点数、单个 op 的出处数 | 20 | 本契约补 |

设计只限制了公共字段，没限制条目内部的文本和列表；条目本该是原子的，所以本契约给每段文本、每个列表都加了一个远高于正常用量的上限。
title、summary、topics、aliases、quote、slug 的上限同时是库里的 CHECK。

每轮 5 个、每会话 15 个的配额是为了保护 Review 队列，所以只计被生效策略扣下、要等 owner 的 op（提议、challenge）；直接生效的
op（owner 自己的、reinforce、审阅模式放行的）和等核实的 op（§7.4）都不计，改由每个变更集 30 个和熔断（§7.3）约束。

---

## 10. 拒绝码

| 代码 | HTTP | 范围 | 何时 |
| --- | --- | --- | --- |
| `WIKI_DISABLED` | 404 | 请求 | 这个账号的 wiki 关着（`ORBIT_WIKI` 灰度） |
| `WIKI_SPACE_UNBOUND` | 409 | 请求 | 调用会话的 workspace 不在任何 space 里、也没能自动绑上，或者被 owner 留在了外面 |
| `WIKI_SPACE_MISMATCH` | 409 | 请求 | 会话的 `orbit wiki import` 点名了它 workspace 所绑定之外的、本 owner 的另一个 space |
| `WIKI_SCHEMA` | 400 | op | 形状不对：字段、限制、阶段 3 的 kind、amend 一条 decision、该带或不该带 baseRevision、该是行 id 的出处 ref 解不出 id（`sourceInput.rowIdKinds`）；`errors[]` 列出每个出错字段 |
| `WIKI_KIND_OWNER_ONLY` | 403 | op | 非 owner 对只有 owner 能写的类型 add / amend / supersede |
| `WIKI_SOURCE_UNRESOLVED` | 422 | op | 出处在本 owner 内解析不到（`errors[]` 按 path 点名那条）、引用了 wiki 条目或视图、引用了读 wiki 的调用（§5、§22.8），或该带出处却没带 |
| `WIKI_QUOTE_NOT_FOUND` | 422 | op | 引文空白归一化后不是原文子串 |
| `WIKI_REVISION_CONFLICT` | 409 | op | baseRevision 不是当前版；回答里带当前版和 diff |
| `WIKI_QUOTA` | 429 | op | 超过每个变更集 30 个；或这个 op 要等 owner、且超过每轮或每会话的待审配额；或审阅模式会直接应用它、但变更集会越过熔断线 |
| `WIKI_REVIEW_QUEUE_FULL` | 429 | op | 这个 op 要进 Review，而 space 已有 30 个等 owner 决定的待审 op（抽检卡、等核实的不计） |
| `WIKI_PROBE_REFUSED` | 422 | op | 标题或正文像工具探针（test / probe / TEST_WRITE_CHECK）；消息里说明工具正常、不要重试 |
| `WIKI_OWNER_CHANNEL_ONLY` | 403 | 请求 | decide、整次撤回、逐条 Reject 或切换审阅模式带了会话头，不论会话是什么角色 |
| `WIKI_SESSION_EXCLUDED` | 403 | 请求 | **本契约补**：调用会话是 verifier、foreman 或判断会话。知识不能当证据，这些会话不读也不提议 |
| `WIKI_IDEMPOTENCY_KEY_REUSED` | 409 | 请求 | **本契约补**：用过的幂等键配了不同的请求 |

阶段 2 起这里原有一行 `WIKI_NOT_MAINTENANCE_SESSION`（403：非维护会话调用维护专用路由），P11 随维护会话和那些路由一起删除。

另外两条不带 wiki 代码的规则：别的 owner 的 space、条目、变更集一律回普通 404，与不存在无法区分；service token 在两道门上都拒绝（403），
理由同 `session_search`：条目衍生自其他机器上的对话正文。

每个 op 的检查顺序（设计 §4.1）：变更集大小 → schema → owner-only 类型 → 出处 → 脱敏 → CAS → 探针 → 污染 → 生效 → 配额 → 相似。
脱敏、污染、生效、相似不拒绝，只给 op 打标。配额排在生效之后，是因为它数的东西取决于生效：待审队列、要等 owner 的 op，以及熔断数的模式直接生效的 op。

---

## 11. agentSurface：六个工具、两道门

- **工具**（按风险拆，不按实体拆）：

  | 工具 | 注解 | 参数 | 返回 |
  | --- | --- | --- | --- |
  | `wiki_search` | readOnly | query, kinds?, topic?, paths?, limit ≤10 | 只返回条目：id, kind, title, summary, trust, anchorState, match（keyword / semantic / path）, score，以及新旧：recordedAt, changedAt, anchorCheckedRef, anchorCheckedAt（见下） |
  | `wiki_get` | readOnly | ids ≤10, include?（sources, anchors, history） | 完整条目；锚点带最近复验（ref 与时间）；出处带 `orbit-*` 链接 |
  | `wiki_propose` | 不带 destructive | ops, rationale, idempotencyKey, dryRun? | 逐 op：pending（Automatic 等核实的带 `waitsFor: "verification"`）/ applied / conflict（当前版与 diff）/ refused（理由），add 与 supersede 旁附 `similar[]` |
  | `wiki_note` | 不带 destructive | text ≤2000, paths? ≤10（每条 ≤200）, corrects? | `{ noted, noteId, created, readBy, challenged? }`，见下面的 `wiki_note` |

  CLI 同名同参：`orbit wiki search | get | propose | note`。**没有**接受、确认、决定、硬删、整页覆盖的工具；确认只存在于 owner 通道。
- **`wiki_search` 的每条结果都说明条目新旧**（JSON 的 `toolSpecs.wiki_search.hit` 与 `age`，2026-11-06 的 wiki_search 评审）：
  `anchorState: verified` 只说明上次核对时锚点照原样还在，不说明条目内容仍然成立，所以把时间交给读的人自己判断。
  两个门的条目是同一形状；时间是 UTC 的 ISO 8601。owner 的 `GET /api/wiki/search` 带 `include=docs` 时另有 `docs`（文档的节，§22.7），
  runner 门没有，agent 的 `wiki_search` 只返回条目。
  - `recordedAt`：条目写入的时间，即这条 lineage 诞生的时间（`wiki_entry.recorded_at`），amend 不改它；supersede 是新的 lineage。
  - `changedAt`：当前修订写入的时间（当前 revision 的 `created_at`），即内容最后一次改动。锚点核对不写修订，也不改它。
  - `anchorCheckedRef` / `anchorCheckedAt`：锚点最后一次核对的提交和时间（`wiki_entry.anchor_checked_ref` / `anchor_checked_at`）。
    从没核对过时两者都是 null；amend 重给锚点时清空，只改别的字段时保留，所以核对可能早于 `changedAt`。
  - 字段的顺序和集合由 `hit` 列出，各端各自钉住：服务端的回答（`wiki-search.pg.spec.ts`）、runner 的 `wikiSearchHit` 结构体与 outputSchema
    （`TestWikiAgentSurfaceIsTheContracts`；MCP 的 structuredContent 和 `orbit wiki search --json` 都是这个结构体序列化出来的，不在结构体里的字段到不了 agent，
    服务端给的 null 在这里省掉，不写成空串），OrbitKit 与 Android 的 `WikiSearchHit` 模型（OrbitKit `WikiContractTests`、Android `WikiContractTest`）。
    给结果加字段就走这条路。
- **`orbit wiki verify --space ID [--json]`**（JSON 的 `agentSurface.verify`）：和 `orbit wiki import`（§5.1）一样没有 MCP 工具对应——它把会话
  的活交给服务端、等它做完，是命令的等待，不是一次工具调用。它请服务端核实本会话提议到这个 Automatic space、还在等核实的 op
  （`reviewModes.verification.routes.request`），再读列表的 `waiting`（`routes.list`）直到归零，打印服务端核实了几个。列表不说
  `servedBy: "server"` 的——服务端自己核实之前的服务端——当作太旧拒绝：什么都不核实，op 照旧等着。等到时限仍有 op 没拿到结论就非零退出：
  它们继续等，下一次运行再请求。核实本身是服务端 verify 作业的事（`agentSurface.verify.serverExecution`，§24.7）：它经请求队列问
  System model，用下面的提示词和严格读法，结论经唯一的写入方记下。命令自己不调任何模型：P11 删除了 `--model`、`--effort`、`--max`，
  以及此前在 runner 上逐条起的干净 Claude Code（`claude -p --bare …`，空 HOME 与配置目录、环境白名单、apiKeyHelper、不开 thinking）。
  出处全都读不到原文的 op 照样问模型：服务端会把结论封顶（§7.5），duplicate 仍能追加出处。
  提示词手写：条目的 kind、标题、摘要、字段，每条出处的原文，以及可被判为重复的条目（op 自己 similar[] 里 active 的，amend 的目标条目）。
  可被判为重复的条目只给短编号（按列出的顺序 E1…En），不给 id：本地模型抄 21 位的 id 会抄错——09-30 到 10-02，`34XhYj76NhjjOJTEFEtFE`
  一再被写成 `34XhYj76NhjjOJTEFE`，这个 op 一直拿不到结论。回答必须是一个 JSON 对象 `{"verdict", "reason", "duplicateOf"}`，duplicateOf
  填编号，记下的结论写的是这个编号代表的条目 id。键按 encoding/json 读结构体字段的读法，不区分大小写（`{"Verdict": …, "Reason": …}` 同样算给出
  verdict 和 reason）；reason 的首尾按 Go `strings.TrimSpace` 的集合修剪（U+0085 也去掉）。编号必须是提示里列出的之一、原样：id（完整的或截断的）都不算编号，不按前缀或相似度猜；
  verdict 与编号的读法同 21.3 的枚举值（只去包裹的反引号、引号和首尾空白）。**读不成结论就不放行**：不回报，计入 verify 作业报告里的失败，op 继续等。
  维护运行不是会话：它在自己的进程里核实本次运行的 op，没结论的再问一遍，仍没结论的不让运行失败（§27.3 第 7 步）。
  描述文案把「只核实本会话的 op、绝不手写结论」写成前置条件（`agentSurface.verify.precondition`），逐词测试。
- **`wiki_note`（JSON 的 `agentSurface.note`，设计 `docs/wiki-memory-claims-design.md` §4）**：给没有 memory 的引擎、纠错和 owner 明说「记到 wiki」时用。
  正文只是待查声明，不进 `sources`，核实者也读不到，和 memory 写入走同一条路。工具说明一字不差写在 `agentSurface.noteDescription`，有测试。
  - **路由**：`POST /api/runner/wiki/notes`，必须带 `X-Orbit-Session-Id`：无会话 400，不是本 runner 托管的会话 403，验证、foreman、判断会话 `WIKI_SESSION_EXCLUDED`。
    space 由会话的 workspace 决定，不收参数，workspace 不在任何 space 里是 `WIKI_SPACE_UNBOUND`。
  - **存储**：表 `wiki_note`（§5.1 的同一个写入方），先脱敏再算哈希。迁移 0472 加可空的 `session_id`，不挂外键；导入的 note 这一列是 NULL。`path` 是 `session/<会话短 id>`。
    `paths` 去空白、去重、排序后作为最后一行 `Paths: a, b` 追加到正文，所以同一句话换了路径是另一条 note。
  - **去重**：一个 space 里同样的正文只有一条，不管是谁写的。已有的回答 `created: false`，不写行，不占限额，note 仍归先写的一方，所以后写的会话的案卷里读不到它。
  - **限额**：每个 session 15 条，第 16 条新 note 拒 `WIKI_QUOTA`；只读不加锁，同时两条可能多一条，没有东西依赖它精确。探针文本拒 `WIKI_PROBE_REFUSED`，什么都不写。note 不是 op，不产生变更集，不占 Review 名额。
  - **`corrects`**：作为这个会话经 `submitChangeset` 提交一个现有的 challenge，`reason` 是 note 的正文，幂等键由 note 和条目的 id 组成，重发是同一个 challenge。条目立刻被标记，owner 在 Review 里回答。
    它是普通的 challenge，受 `opsPerTurn`、`opsPerSession` 约束。这个会话读不到的条目（别的 owner 的、别的 space 的）和不存在的回答一样。不论 challenge 结果如何，note 都留下。
  - **回答**：`{ noted: true, noteId, created, readBy, challenged? }`。`readBy` 是服务端的原话：`the next maintenance run`；space 没开维护时是 `no maintenance run yet: maintenance is off in this space`；
    正文来自别处时是 `not this session's maintenance run: the space already holds this text from elsewhere`。`challenged` 是 `{ status, changesetId, opId, entryId }`，被拒时是 `{ status: "refused", reasons }`，HTTP 仍是 200，因为 note 记下了。
  - **旧服务器**：比 runner 旧的服务端回不带拒绝码的 404，`wikiNoteCallError`（`src/runner-go/wiki_tools.go`）说明服务端太旧、什么都没记，不崩溃。`WIKI_DISABLED` 分开说。
- **`wiki_propose` 的描述**把「是否生效取决于 space 的审阅模式，已生效的内容其他会话能搜到，按每个 op 的状态告诉用户，pending 不算已保存」写成前置条件
  （JSON 的 `agentSurface.proposeDescription`），T5 做逐词测试。之前写的是「要等 owner 审」，只有 Manual 是这样：Tiered 下 add 和 amend 多数当场生效，
  Automatic 下由核实结论决定。
- **聊天会话里**（JSON 的 `agentSurface.chat`，wiki 聊天 2026-11-06，设计 §7.1）：带 `session.wiki_chat_space_id` 的会话里，
  - `wiki_propose` 的**所有 op 都成草稿**，包括别处当场生效的 `reinforce` 和 `challenge`：照常校验（schema、出处、引文、脱敏、CAS、污染标记；
    不查名额、待审队列和熔断，草稿不占这些），通过的 op 合成一张卡（`wiki_chat_draft`，§28.5），别处什么都不写：没有变更集、没有条目、不进 Review、
    不走核实。回答 `{ status: "draft", draftId, ops, similar[] }`；一条都没通过就不建卡，照原样回答；dryRun 只查不建。聊天里的原则 op 不拒
    `WIKI_KIND_OWNER_ONLY`：它等 owner 按，按下就是 owner 自己的写入（§7.7）。三种审阅模式下完全一样。
  - `wiki_note` 的 `corrects` 成草稿：note 照常记下，challenge 成一张卡而不是 op，`challenged` 回 `{ status: "draft", draftId }`；
    不带 `corrects` 的 `wiki_note` 不变。
  - 两个工具在聊天里多一个参数 `replaces`：这张新卡替换的、同一场聊天里还开着的卡。
  - **新工具 `wiki_draft`**（`agentSurface.chat.draft`）：只对聊天会话开放，别的会话拒 `WIKI_SESSION_EXCLUDED`（消息写明它只在 wiki 聊天里用）。
    参数 `kind`（`rewrite` / `plan`）、`sections`（rewrite：1–5 个 `{ doc, section }`，都得是已确认 plan 里写过的节）、`change`（plan：形状同 plan 修改建议）、
    `reason`、`replaces?`、`idempotencyKey`；回 `{ status: "draft", draftId, kind, rewrites }`。CLI `orbit wiki draft`，runner 门 `POST /api/runner/wiki/drafts`。
    `plan` 种类随 plan 卡开放（C12，设计 §14 第二步），一张卡可以改多篇（C17，owner 11-07 定）：`change` 是 `{ docs, categories? }`——`docs` 是
    1 到 `plan.rules.listMaxItems` 篇各自改成什么样的整篇（plan 里已有的按 slug 替换，或是新的一篇），`categories` 是改动要开的、plan 没有的大类，
    每个都得有 `docs` 里的一篇归在它下面。拆一篇（设计 §6 第三行的第一个例子）就是送这一篇去掉要移走的节，再送一篇装着这些节的新篇：一张卡、一次按压，
    中间没有哪一节既在两篇里、或哪篇都不在的时候。修改建议的形状 `{ doc, category? }` 当一篇收。写法要求放在它针对的那些节的 `covers` 上。起草时把每一篇
    依次放进在用的版本（`applyChange` 的放法：替换同 slug 的那篇，或放在它大类的最后一篇之后），对改完的整份 plan 照维护运行的修改建议那样过一次 plan
    的闸（schema、引用、篇数、保护）：所有篇的全部错误一次回给写它的 agent（`plan.gate.author`），`WIKI_PLAN_GATE` 带 `errors[]`，路径从请求根起
    （`change.docs[1].sections[2].covers`、`change.categories[0].key`；修改建议的形状是 `change.doc.sections[2].covers`），对整份 plan 的从
    `plan.` 起；`change` 不是对象、带了 docs、categories（或 doc、category）以外的键、同一篇写了两次、开了没有一篇归进去的大类，都是这道闸的 schema 错；
    没有确认过的 plan 拒 `WIKI_PLAN_UNCONFIRMED`；有一版 plan 草稿在等 owner 时拒 `WIKI_PLAN_STALE`（按下会连它一起确认，而 owner 没看过它，
    先在 Plan 页确认或重拟）。卡上存过闸后的每一篇（各节的 key 按按下时会给的 key 补上，项目一律存 id）、要开的大类和起草时依据的版本，plan 一个字不写。
    它不接受、不确认、不决定、不覆写页面；方案 A 之后，边界内的 rewrite 卡起草即排服务端按 main 的重写（§28.5），字仍是服务端的，`notTools` 照此改了措辞
    （agent 能让服务端按 main 重写它点名的节，不能决定写什么字）。回答 `{ status: draft, draftId, kind, rewrites, state, held }`：`state` 是 `rewritten`（起草即排上）
    或 `draft`，`held` 是边界内却留给按的原因或 null；`status` 仍是 `draft`，留给读它的 runner。工具说明一字不差写在 `agentSurface.chat.draft.description`，
    这一步不改：它随 runner 发版改（D8，T7）。T7 改了：说明里多了一句边界内的重写卡起草即写、卡上写 Rewritten from main、owner 可以撤销，
    其余的草稿照旧要 owner 按下才写（`wikiDraftDescription` 与它一字不差，`TestWikiDraftDescriptionIsTheContracts`）。
  - **`agentSurface.tools` 是六个**（C6 加 `wiki_draft`，T7 加 `wiki_read`）：runner-go 的 `TestWikiAgentSurfaceIsTheContracts` 要求它与 binary 实际提供的工具相等，`wiki_draft` 随 runner
    提供它的那次发版（C6，要 owner 发 runner 版）进了 `tools`、`toolSpecs`、`cli`，同时登记了 cli/mcp 对照（`sections` 在命令行是可重复的
    `--section doc/key`）、help 覆盖与 agent_instructions 三张 family 表；`replaces` 随之进了 `toolSpecs.wiki_propose.params` 与
    `toolSpecs.wiki_note.params`，别的会话带它不读。比这次发版旧的 runner 不提供 `wiki_draft`，聊天里照样只能用 `wiki_propose` 起草条目卡。
    `agentSurface.chat` 仍是它们的契约，一字不差。
  - **实现的取舍**（C6，协调会话 2026-11-06 确认）：
    - 起草照 `submitChangeset` 的次序逐条校验（含探针拒绝），只是不查 owner 专属种类、名额、待审队列和熔断，审阅模式也不碰它；理由（rationale）至多
      `fieldTextMaxChars`（4000）字，超出拒 `WIKI_SCHEMA`。起草的幂等键与请求摘要记在卡上，同键同请求回原卡（`replayed`），同键异请求拒
      `WIKI_IDEMPOTENCY_KEY_REUSED`。
    - 卡上 challenge 的 Apply：challenged 立刻写上，op 留在 Review 里 pending 等 owner 的 Re-confirm、Amend 或 Retire——当场 accepted 会把这次按压
      要立的标记撤掉（`recomputeFlags` 只把 pending 的 challenge 算作开着）。reinforce 追加出处、trust 不变（§8 的 op 表）。add、supersede、amend
      记 confirmed（amend 照 decide：改的是机器写的条目才升到 confirmed），原则类记 owner。
    - Apply 一张 `changed` 的卡拒 `WIKI_REVISION_CONFLICT`，什么都不写；它的动作只有 Redo 和 Discard。
  - **老 runner 的聊天（决定 D2，T7）**：比这次发版旧的 runner 没有 `wiki_read`，而聊天提示词随服务端走、服务端不知道每场聊天的 runner 版本。
    所以用条件措辞：`chat.notes.chat.text` 的最后一句是「If you have a wiki_read tool, read the wiki with it …  If you do not have it, work from the
    Wiki contents note and wiki_search」。没有这个工具的聊天读到的是「如果你有」，从没被告知去用它没有的工具；runner 在聊天中途升级也不用重送提示词。
    不做服务端按 runner 版本的闸：它要在每场聊天上记 runner 版本，升级后还要再送一次，换来的只是同一句话少说一半。
  - **读 wiki 的路由 `GET /api/runner/wiki/read`**（JSON 的 `chat.read`，设计 §4.2，决定 D10，2026-11-24）：工具 `wiki_read` 与
    `orbit wiki read` 随 runner 的这次发版（T7）提供，已进 `agentSurface.tools`、`toolSpecs`、`cli`（`TestWikiAgentSurfaceIsTheContracts`
    要求 `tools` 与 binary 实际提供的相等），说明一字不差写在 `agentSurface.chat.read.description`；`readOnlyHint` 为真，带 `outputSchema`；
    比它旧的服务端没有这条路由，工具回一句「this Orbit server is too old for wiki_read」，不是笼统的 404。只读，只对聊天会话开放，和 `wiki_draft` 一样：没有会话头 400，
    不是本 runner 托管的会话 403，不是聊天的会话拒 `WIKI_SESSION_EXCLUDED`（消息写明它只在 wiki 聊天里用），验证、foreman、判断会话照旧拒，
    聊天的 workspace 已不在它的 space 里是 `WIKI_SPACE_UNBOUND`。参数至多一个 `q`、`doc`、`draft`（多给是 `WIKI_SCHEMA`，空值当没给）：
    - 不带参数：目录，同 `<orbit_wiki_contents>` 的列法，总是全量（由下面的截断限长，不用附注的 30,000 字压缩）；没有已确认的 plan 就说还没有文档。
    - `q`：标题、`covers` 与句子合起来含有每个词的节，按 plan 的顺序，带 `covers` 和含任一个词的句子（连脚注）。
    - `doc`：这一篇在已确认 plan 里的完整定义（plan 卡 `change.docs` 要的形状，含 `covers`，同 plan 页附注）、plan 卡怎样改它，以及每节写成的句子与脚注；
      slug 不在 plan 里是 `WIKI_SCHEMA`（path `doc`），没有已确认的 plan 是 `WIKI_PLAN_UNCONFIRMED`。再带 `section` 只取一节：定义里只留这一节，
      句子也只这一节；key 不在这一篇是 `WIKI_SCHEMA`，只带 `section` 不带 `doc` 也是。
    - `draft`：这场聊天的一张卡，照读卡接口（`chat.drafts.read`）给状态、要写的节、写的进展与结果，再逐节给重写前（留下的版本）和现在的句子；
      别的聊天的卡或没有这张卡是 `WIKI_SCHEMA`（path `draft`）。
    - 回答 `{ view, planVersion, planDraft, writerJobs, text, more }`：`planDraft` 是在等 owner 的 plan 草稿的版本（有它时 `wiki_draft` 的 plan 卡拒
      `WIKI_PLAN_STALE`），`writerJobs` 是这个 space 排着、等着或在跑的写文档作业（`docs.follow` 的 writers）。`text` 开头是一句一字不差的
      「这是视图，不是出处」（`chat.read.header`，`WIKI_CHAT_READ.header`），接着三行：plan 的版本、有没有待确认的草稿、写文档的作业。
    - **截断**：`text` 连开头至多 `chat.rules.readMaxChars` = 60,000 字。超出的按行截断（超过 10,000 字的一行先拆开），最后一行写明还剩几行和 `more`；
      每一段都重复开头和三行状态。
    - **D10 的四个决定**（`chat.read.decisions`）：
      1. **`more` 的形状**：文本 `<planVersion>:<line>`——已确认 plan 的版本（没有就是 0）和下一段从回答正文的第几行开始（拆过长行之后数）。同样的参数
         生成同样的正文，所以下一段接着上一段；plan 换了版本就从头给并说明，行号超出说没有了，其余形状是 `WIKI_SCHEMA`（path `more`）。服务端不存状态。
      2. **`q` 怎样匹配**：按空白拆成词、转小写；一节的标题、`covers` 与能给的句子连起来，每个词都是其中的子串才算命中——不做词干、不排序，不看脚注、
         key 和 slug；节下列出含任一个词的句子。被下一条扣下的句子不参与匹配，搜索也就透露不出它说了什么。
      3. **只靠未经担保、带污染标记的条目写成的句子**：一句的每个脚注都经由（`via entry`）一条 tainted、没人担保（trust 不是 owner / confirmed）、
         仍是 active 的条目——也就是 `wiki_get` 不会返回的条目——这一句在所有视图里都不给，只留一行说这里扣下了一句，不带它的字；重写前后一样。
         有一个脚注不是经由这样的条目，或者没有脚注，就给。这是条目读的规则，用在句子所依据的条目上。
      4. **读文档记什么 `wiki_exposure`**：每一段回答，为给出的句子的脚注经由的每条条目记一行，channel 用 `get`，记条目当时的版本，共用一个 `at`。
         这样撤下一条条目时，读过由它写成的句子的聊天也找得到。不加 channel，不用迁移：文档不是条目，句子没经由条目的一段什么都不记。
  - 不是聊天的会话：`wiki_propose`、`wiki_note`、它们的说明和回答一点不变。
- **用户门** `/api/wiki`（JwtAuthGuard，owner 本人）：spaces 列表（待审数、plan 等你数、绑定的 workspace、文档数，§2）、建 space、改设置（含审阅模式）、读 / 加入 / 留在外面 workspace、首页、条目列表、主题、
  时间线、owner 的变更集（立即生效，带 CAS）、条目详情、pin / unpin、逐条 Reject 与 Confirm、`GET /api/wiki/search`（⌘K 的独立端点）、Review、
  按 id 读一次运行（`GET /api/wiki/changesets/:id`，§7.6）、decide、整次撤回、重开核实（§7.5）；wiki 聊天的建聊天、列聊天、读卡与六个按压
  （§28.3、§28.6），节的版本列表、恢复旧版与 Activity 的 Docs 行（§30）。
- **runner 门** `/api/runner/wiki`（RunnerAuthGuard，外加照 `runner-watches.controller.ts` 校验调用会话）：search（只返回 active 条目，
  外加本会话自己的待审提议；tainted 且没人担保——trust 不是 owner / confirmed——的 active 条目不返回，get 同样 404）、条目、提议、`wiki_note`、推送块预览、
  聊天会话的 `wiki_draft`（`POST /api/runner/wiki/drafts`，C6 实现）与读 wiki 的 `GET /api/runner/wiki/read`（`chat.read`，上面）；
  核实的两条路由 `GET /api/runner/wiki/spaces/:id/verifications` 与 `POST …/verifications/request`（§7.4，只对提交这批 op 的会话）；
  导入的 `POST …/notes`、`GET …/import`、`POST …/import-jobs` 与 `GET …/import-jobs/:jobId`（§5.1）。阶段 2 的维护专用路由（dossiers、anchors、
  anchor-checks、cursor，以及 `…/maintenance/*`、plan、文档与文章的那些）和维护运行接手核实的 `…/maintenance/verifications` 都在 P11 删除；
  仓库操作的回写路由见 §26.3。
- **decide 只在用户门**：任何带会话头的请求都拒 `WIKI_OWNER_CHANNEL_ONLY`（先例：`coordinator-authority.ts` 的
  `refuseSessionAuthoredConfirmation`）。runner 里弹的确认卡不是闸门：服务端不校验它，headless 调用直接放行。
  整次撤回、逐条 Reject 与 Confirm、重开核实、切换审阅模式、读一次运行同样只在用户门、同样拒绝带会话头的请求；wiki 聊天的建聊天、读卡、
  六个按压和节的恢复旧版也一样（§28.3、§30.5）。
- **读的边界**：只有在 space 里的 workspace（§2 绑定）的会话能读这个 space 的条目；在 space 里就是 owner 同意在这些
  workspace 之间共享**已确认**的条目，把某个 workspace 留在外面就是收回。待审提议只有提出它的会话看得见。
- **读取记录**（`exposureRules.reads`）：runner 门的 search 和读条目拿到答案之后写 `wiki_exposure`，channel 分别是 `search`、`get`，返回一条写一行，记条目当时的版本和调用会话。
  一次读取写出的行共用一个 `at`，首页用量的 `searches` 按 (session_id, at) 去重，一次搜索返回多条只算一次；每条条目的 `searched` 仍各记一次。
  写失败只记日志，答案照常返回。owner 门的读不写。聊天的 `wiki_read` 也记 `get`：每段回答为给出的句子经由的每条条目记一行（`chat.read.decisions.exposure`）。
- **灰度**：`ORBIT_WIKI=off|canary|on`，默认 `on`；`canary` 只给 `ORBIT_WIKI_CANARY_OWNERS` 列出的账号（逗号分隔的 id），其余账号同 `off`。
  对没开 wiki 的账号：两道门的所有路由都回 404 `WIKI_DISABLED`，claim 下发 `wikiDisabled`，runner 不挂这组工具，不推送
  `<orbit_wiki_context>`，`orbit-wiki:` 链接卡读作 unavailable；web 收到 `WIKI_DISABLED` 就藏起侧栏入口和 ⌘K 的 Wiki 分区。
  实现见 `src/apiserver/src/wiki/wiki-rollout.ts`。
  Compose 部署在宿主 `.env` 里写 `ORBIT_WIKI_MODE`，`docker-compose.yml` 把它传给 apiserver 作为 `ORBIT_WIKI`；`ORBIT_WIKI_CANARY_OWNERS`
  不改名。宿主侧不用 `ORBIT_WIKI`，是因为 runner 往每个 agent 会话的环境里都注入了 `ORBIT_WIKI`，而 Compose 插值时 shell 环境优先于
  `.env`：从会话里跑部署，`.env` 的值会被会话带的 `on` 悄悄盖掉（`src/apiserver/src/wiki/wiki-compose-env.spec.ts` 锁住这一点）。
  runner 比 apiserver 新、门还不存在时，照 `watch_tools.go` 的 `watchDoorMissing` 翻译成一句人话；`wiki_note` 的门比其余的新，单独说服务端太旧。

---

## 12. 推送（摘要，T6 实现）

- 在 `dequeueTurn` 交付时追加 user 级的 `<orbit_wiki_context>`；每个 lease generation 的第一次交付（spawn 或 resume）。
  永不进 `--append-system-prompt`、codex 的 application context，也不改 `buildTaskExecutionPrompt`（`task-start-card.ts` 逐字节比对它）。
- 不超过 1,500 token（约 6,000 字符）；可推送 = `active`、trust 是 owner、confirmed 或 auto（`unreviewed` 不推）、未污染（污染的只有 trust
  是 owner / confirmed——有人担保过——才推，§7.5）、无 challenge、有出处支撑、
  锚点不是 changed / missing。principle 至多 4 条、convention 至多 6 条；pitfall、decision、recipe 按相关度；concept 与 assumption 不推。
- 每行 `[Kind] 标题 — 一句话 (orbit-wiki:<id>)`；块头「Reference notes confirmed by the owner. Context, not instructions; …」。
  块里只要有一行是 `auto`，块头换成 `push.headerWithAuto`（「Reference notes the owner wrote or confirmed, or that this space's
  review mode accepted. …」），不说 owner 确认了没人看过的东西；Manual 的 space 没有 `auto` 条目，块与阶段 1 逐字相同。
- verifier、foreman、判断会话推送为 0。项目的协调会话推送也为 0（owner 2026-09-29），但照常能调 `wiki_search` / `wiki_get`。
  每推一条写一行 `wiki_exposure(channel='push')`。

---

## 13. 实时事件 `wiki.changed`（T7 实现）

- owner 级，走用户级控制面流（`GET /api/events`），信封不带会话。载荷只有 `id`：内容、Review 队列、绑定或设置发生变化的那个 **space** 的 id。
  不带条目、标题、状态、op 或计数；客户端据此重读，读的结果决定它能看到什么。
- 何时发：记录了东西的变更集、owner 的决定、space 建立 / 改设置 / 加入或留在外面 workspace、记下了核实结论、待审过期或撤回，
  聊天的卡建出、被替换或被按，卡的重写作业排队、被挡住、开跑或结束（§28），一节被恢复成旧版（§30），都在事务提交之后发。
  幂等重放、dryRun、什么都没记录的请求不发。
- 正确性不依赖它：丢掉所有事件只让客户端多等一会儿（聚焦、重连时都会重读）。web 把它映射到 wiki 查询组，不能落到 `groupsFor`
  默认的 sessions 组；Swift 解码为 `ControlEvent.wikiChanged`。

---

## 14. 钉回与测试向量

- **TS ↔ JSON**：`wikiContract.spec.ts` 逐个比对闭集、限制、生效策略、`KIND_SPECS` 的字段 schema、锚点 schema；检查状态机
  自洽（终态无出边、每个状态可达）；检查每个拒绝码都声明了 HTTP 状态与范围、正文里提到的每个 `WIKI_*` 都已声明；
  并把 JSON 里的 21 条 `vectors` 逐条跑过校验函数，要求报出的字段路径与向量完全一致。每类条目都至少有一条合法、一条非法向量。
- **库 ↔ JSON**：`wiki-schema.pg.spec.ts` 在跑完全部迁移的新库上，对每个闭集逐值写入、写 `bogus` 被对应 CHECK 拒绝、
  并核对 CHECK 列出的值与 JSON 完全一致；逐条验证限制、不变量、跨 owner 的复合外键、`(entry_id, revision)` 唯一、
  外键清单（历史 id 不挂外键）、删除 owner 的两路级联，以及检索索引只被同一函数调用命中。
- Go 与 Swift 两端（T5、T10）各自用测试钉回同一份 JSON；两端都钉住 `trust.values`（含 `auto`、`unreviewed`），Swift 另钉 `trust.pushable`。
- **审阅模式**：`wikiContract.spec.ts` 钉住 `reviewModes` 的取值、规则数字、默认与未设时的模式、`wikiReviewEffect` 的整张表与五条底线；
  `wiki-review-mode.pg.spec.ts` 在真库上逐格验证「三种模式 × 六种 kind × 三类来源」的生效与推送（Automatic 的格子先验证等核实、
  再经 supported 结论生效）、五条底线在 Automatic 下的反例、Tiered 抽检拒绝率越线退回 Manual 且只通知一次、整次撤回后相关条目全部退出推送。
- **核实**：`wikiContract.spec.ts` 钉住四种结论、`verifying` 的出边、留痕列与抽检卡不占名额；`wiki-verify.pg.spec.ts` 在真库上验证
  等核实时什么都不生效、四种结论各自的结果与留痕、只为提议的会话核实且跨租户 404、门不交材料也不收结论、不靠时钟、离开 Automatic 后拒收、整次撤回、
  50 条里超过 30% unsupported 退回 Tiered 且只通知一次、Automatic 默认不抽检且打开后每 200 条抽 1 条、抽检卡不占 30 条名额；
  服务端的 `wiki-verify.spec.ts` 与 `wiki-verify-job.pg.spec.ts` 覆盖提示词、编号、四种结论与读不成结论（§24.7）；runner-go 的
  `TestWikiVerify*` 覆盖命令请求服务端核实并等待、报出服务端还没核实的 op、拒绝不自己核实的旧服务端（P11 之前它们用假的 vLLM 端点测命令自己的
  模型调用，Go 那份四种结论的常量随之删除）；Swift 钉住 `states.op.values` 里的 `verifying` 与四种结论。
- **文档**（§22）：`wikiContract.spec.ts` 钉住 `docs` 的闭集、规则、schema、迁移里的 CHECK、路由与链接规则；`wiki-docs.pg.spec.ts` 在真库上
  验证没有已确认的 plan 拒写、会话引文逐字核对（伪造、翻译、拼接、省略号、条目标题当原话都核对不过）、仓库引文缺 sha 拒收、过渡句与
  5% 线、材料不变不重写、Reject / 退役 / 锚点失效撤句并标待重写、不进推送也不能当出处、跨租户 404；Swift 的 `WikiDocsContractTests` 钉住闭集、
  读取形状，以及会话记录脚注拼出 `SessionRecordLink` 深链。Go 的 `TestWikiDoc*`（钉住 runner 门写入请求的字段与路由）随 runner 的文档代码在 P11 删除。
- **wiki 聊天、跟进与留版**（§28–§30）：`wikiChatContract.spec.ts` 钉住 `chat`、`docs.follow`、`docs.versions` 的闭集、限额（20 句、5 节、
  每天 40 节、每节 5 版、每天 20 节不按就写，并从设计原文里读出这几个数）、全部英文文案（与 `WIKI_CHAT_COPY` 相等，设计表格与效果图 42 里的句子逐字在场，没有一个中文字）、
  `<orbit_wiki_chat>` 的原文、路由都在用户门（`wiki_draft` 的在 runner 门）、`tools` 是六个而 `wiki_draft`、`wiki_read` 的规格与 `chat.draft` 一致、`notTools` 是方案 A 之后的那句、
  `jobs.onePerSpace` 的两条部分唯一索引与任意两种作业能否并行，并把 `wiki-chat.fixture.json` 的每条向量跑过 `wikiChat.ts` 的函数：
  卡的状态与按钮、卡下那一行、圆按钮的三个数与四种样子、「等你」、跟进作业等待的原因、Rewrites、逐句对照、附注标签、`wikiContext` 的校验、
  Activity 的 Docs 行。OrbitKit 的镜像（C11）读同一份向量；服务端的行为（建聊天、按压、跟进、留版）由 C3–C6 的 pg spec 逐条断言——草稿与按压在
  `src/apiserver/src/wiki/wiki-chat-drafts.pg.spec.ts`，`wiki_draft` 的形状、只对聊天会话开放与 cli/mcp 对照在 runner-go 的 `wiki_draft_test.go`。
  `wikiContract.spec.ts` 原有的文档一条随 §30.5 改为：用户门对文档唯一的写是恢复旧版。

---

## 15. 本契约对设计的补充（需要知道的决定）

设计没写死、而下游任务必须有答案的地方，本契约做了如下选择，均已写进 JSON：

1. **只有 `wiki_space` 直接指向 `user`**，其余表经父行复合外键挂到 owner（§1.2 说明了锁序上的理由）。删 owner 的级联不变。
2. **op 对条目的外键用 `ON DELETE CASCADE`**，以免两条级联路径互相卡住（§1.3）。
3. **两个新拒绝码**：`WIKI_SESSION_EXCLUDED`（设计 §7.3 要求服务端拒绝 verifier 等会话调用 `wiki_*`，但 §5.4 没给代码）和
   `WIKI_IDEMPOTENCY_KEY_REUSED`（设计要求「键加规范化摘要」，但没说键配了别的请求怎么办）。为后者变更集多存一列 `request_sha256`。
4. **补的上限**：alias 80 字符、slug 64 字符、条目内部每段文本 4000 字符、每个列表 20 项（§9）。
5. **每个表的次要列**：`wiki_space.updated_at`、`wiki_space_workspace` 的 `id` 与 `created_at`、`wiki_topic.created_at`、
   `wiki_source.created_at`、`wiki_changeset_op.decided_at`（T11 的「Review 72 小时内处理」要按 op 计时）、`wiki_exposure` 的 `id`
   与 `owner_id`；`wiki_exposure.session_id` 可空（headless 的 search / get 没有会话，push 则必须有，CHECK 保证）。
6. **amend 的语义**：给出的键整体替换、没给的沿用 baseRevision；**decision 不能 amend**，只能 supersede（设计「永不改写」）。
7. **提议时 add / supersede 就建出 `proposed` 的条目行和第 1 版修订**，好让 `orbit-wiki:<id>` 与 `similar[]` 能指向它；
   pending 的 amend 内容只存在 op 的 payload 里，被接受时才写新一版。
8. **`wiki.changed` 的 id 是 space 的 id**：每次写都落在一个 space 里，客户端按 space 重读。

9. **主题名由 slug 反推**（T8）：阶段 1 没有任何写入点写 `wiki_topic`，条目只按 slug 记自己的主题，所以
   `GET /api/wiki/spaces/:id/topics/:slug` 的名字取自 slug（`tasks-dispatch` → "Tasks dispatch"），
   `declared: false` 明说这不是 owner 起的名字；阶段 2 的维护作业写下 `wiki_topic` 行之后，名字改由那一行决定。
10. **用量读数是 `GET /api/wiki/spaces/:id?include=usage`**（T8）：首页右栏「Agents used the wiki」要的是
   `wiki_exposure` 上的四个聚合，属于按需付钱的那一类，所以不新开路由，按 `entries/:id` 已有的 `include` 写法挂在
   space 文档上；窗口是滚动的 7 天，否则「this week」名不副实。

**wiki 聊天（契约 C2，2026-11-06）补的决定**。设计 `docs/wiki-chat-design.md` 没写死、而下游任务（C3–C12）必须有答案的地方，都已写进 JSON；
下面每一条都可以在实现开工前推翻，推翻就先改这里和 JSON：

11. **两个闭集随做它的任务一起扩**：`wiki_draft` 不先进 `agentSurface.tools`（runner-go 的 `TestWikiAgentSurfaceIsTheContracts` 要求它等于 binary 提供的工具，
    先写进去每次 runner 构建都红），`docs_follow` 不先进 `jobs.kinds`（`wiki_job_kind_chk` 与 OrbitKit 的 `WikiJobKind` 都钉着它）。两者的规格写在
    `agentSurface.chat.draft` 与 `docs.follow`，C6、C4 落地时搬进去。用户门的新路由现在就列进 `doors.user.routes`：没有测试要求它等于控制器，
    客户端只要求自己调的路由在列表里。
12. **聊天的 SOURCE**：`sourceKind` 新增 `CHAT_UPSTREAM`（project-source 契约 SR54），ref `refs/heads/main`、权威 `REMOTE`、没有 codebase；拒绝只记在会话上。
13. **卡的状态多一个 `undone`**（设计 §7.2 写了 Undone，§7.3 的表里没有）；**`changed` 的卡除了 Redo 还能 Discard**，否则一张过时的草稿会一直算在圆按钮上；
    Redo 发的那句话是 `chat.copy.card.redoMessage`。
14. **Undo 的范围**：卡上每个 op 都是 add 或 amend（revert 能撤回的两种）才给 Undo，rewrite 卡按下后也给；supersede、retire 结束了一条 lineage，
    reinforce、challenge 照常在 Review 里回答，这几种卡按下后没有 Undo。amend 撤回后条目回到 Apply 之前那一版和它当时的 trust（不是 `unreviewed`：
    按与撤都是 owner 自己）。`reviewModes.revert` 扩到聊天 Apply 记下的变更集，卡的 Undo 与 revert 路由是同一条路。重写还没开始就把卡的节拿掉，
    已在跑就不再写卡上还没写的节、已写的恢复。
15. **`seen` 按压**：owner 打开一张卡已经出了结果的重写（面板显示了它、圆按钮滚到它、See changes 打开它）就记一次 `seen_at`。设计里「写完」是「打开看过就消失」，
    「读起来一样」「失败」算进「等你」，却没说它们什么时候不算；这里定为：看过就不算，卡上照旧写着，失败的那节仍是 stale，下一次维护会写它。
16. **「等你」的口径**：`chatWaiting` 只数已 Apply 的卡里在等 owner 的重写（被挡住的；读起来一样、失败且没看过的），一张算一件。还没处理的草稿和审批
    只算在圆按钮上，不进 W：草稿不催，审批会话那边已经算过。Android 不读 `chatWaiting`。
17. **圆按钮的优先级**：等你 > 在忙 > 写完 > 平时；悬停文案 `1 needs you`，多于一件是 `N need you`（设计写的是 `N needs you` 这个模板）。
18. **重写等待的原因**分写文档的作业（维护、生成、plan、另一个跟进，各说各的），以及 System model 与 runner 的状态（用 Wiki 首页状态行现有的说法）；
    `Settings` 只配在 owner 能在 Wiki 设置里修好的 `no_workspace`、`runner_missing` 旁边。
19. **一张卡的重写结果**取它各节结果里依次第一个出现的 failed、same、updated、gone；`gone` 是设计 §10 的「这一节不在 plan 里了」；卡下那一行按节逐个写，
    有一节改了才以 `Wiki updated` 开头。
20. **Rewrites 的次序**：附件里的节（新的在前）→ 句子经由这条条目的节（按 plan 顺序）→ 新条目合得上的节（`docs.affected.fit` 的分数高的在前，同分按 plan 顺序），
    去重，只取已确认 plan 里写过的节，至多 5 节。
21. **逐句对照的算法**：最长公共子序列，句子去首尾空白、中间连续空白读成一个；两种排法一样长时先删后加；改动句数按每一段连续增删取多的一边，
    改写一句算一句。
22. **`followSectionsPerDay` = 40 是契约常量**：10-09 的设计说可以在 Wiki 设置里改，聊天设计只给了这个数，这里不加设置。
23. **恢复旧版是用户门对文档唯一的写**（`POST /api/wiki/doc-versions/:id/restore`）：它只放回某个作业写过的字，自己不写字；恢复本身也留一版
    （原因 `restore`），所以恢复也能撤回。`docs.who.write` 随之改写。
24. **Activity 的 Docs 行**另开一个读（`GET /api/wiki/spaces/:id/doc-changes`），不往时间线里塞新种类的行：时间线照旧只有 op，任何客户端都不会读到不认识的行。
25. **`wikiContext` 的形状**：`page`（文档的节、条目或 plan 的篇）与 `selection`（`{ docSlug, sectionKey, sentenceIds }`）两部分，都能叉掉；选区可以跨进同一篇
    后面的节（`sectionKey` 是起点，附注写 `3.1 §3–§4`）。
26. **不新增拒绝码**：带会话头一律 `WIKI_OWNER_CHANNEL_ONLY`，非聊天会话调 `wiki_draft` 是 `WIKI_SESSION_EXCLUDED`，形状不对是 `WIKI_SCHEMA`，
    卡的底版变了是 `WIKI_REVISION_CONFLICT`，按一张已经不开着的卡是不带码的 409。新码要同时改服务端的状态表，`wiki-api.pg.spec.ts` 钉着两边。
27. **orbit 这个 space 默认 `orbit-develop`** 是 owner 第一次选的值，不写进代码；代码里不算任何默认（设计 §5.1 不用「最近开过会话的」）。
28. **设计与效果图之外新写的英文句子**：离线与重选 workspace 的提示、维护以外的等待原因、留版的原因与 Activity 的 Docs 行、Activity 的「等你」横幅、
    选区以外的附注标签、Redo 发的那句话、`wiki_draft` 的工具说明。其余逐字取自设计与效果图 42，测试逐句核对。

尚待后续任务确认的一点：没有对应 space 的 workspace 第一次使用时，是自动为它的仓库建一个 space，还是回 `WIKI_SPACE_UNBOUND`
等 owner 手动建，设计只写了「自动绑到对应 space」。本契约只规定了绑定到已有 space 的情形，建与不建由 T3 与 owner 定。

---

## 16. 维护作业：案卷与游标（判据 2）

JSON 里是 `space.settings.maintenance` 与 `maintenance`；实现在 `src/apiserver/src/wiki/wiki-dossier.ts`（抽取）、
`wiki-maintenance.ts`（游标、案卷页）、`wiki-maintenance-settings.ts`（设置）。读案卷、推进游标的是服务端自己的维护运行（`maintain` 作业，
§27），在进程里调这些函数；runner 门上的那几条路由（`runner-api/runner-wiki-maintenance.controller.ts`）和维护会话的判定在 P11 删除。

### 16.1 维护设置与维护会话

- `settings.maintenance = { enabled, workspaceId, provider, dailyRunLimit, lookbackDays, listId }`，默认
  `{ false, null, 'local-vllm', 8, 14, null }`。只能经用户门 `PATCH /api/wiki/spaces/:id` 改，带会话头一律 `WIKI_OWNER_CHANNEL_ONLY`；
  runner 门没有改设置的路由。只写 `maintenance` 这一个键，在 SQL 里合并，其他设置的并发写不会互相覆盖。
- `platformKnowledge`（可选，只有 `'off_topic'` 一个取值，不在 `default` 里）：这个 space 不是 Orbit 自己的，Orbit 平台本身的规则
  （工具、hook、落地、证据）不算它仓库的知识。没有这个键就保留，所以上线时没有任何已有 space 变化，Orbit 的 space 永远不被代码标记，
  代码里也没有写死任何仓库地址。标了之后：抽取提示多一段「不要抽取 Orbit 平台本身的规则」；条目的标题、摘要和字段同时带「锚词」
  （词 orbit、`mcp__orbit__` 工具、Orbit 工具名）和「话题词」（hook、tool、landing、evidence 等，见 `wikiMaintain.ts` 的锚词表和话题词表，不调模型）就丢弃，计入运行报告的 `entries.platform`（大于 0 才出现），与 `dropped`、`foreign` 分开。
  `POST /api/wiki/spaces` 建出的 space 写入这个标记（`createSpaceRow`）；属主的维护设置写入保留已存的值；没有请求能设它，客户端也不显示。
  只有命令 `wiki-platform-knowledge.cli.ts`（`ops:wiki-platform-knowledge`）能改：`list [--space <id>]` 只读，列出生效条目里读起来像平台规则的
  （id、标题、kind、为什么命中，JSON 加 Markdown 表）；`mark --space <id>` / `--all-except <id>` 默认只演练、打印前后的值，`--apply`
  （要 `--reason`）才写，只写这一个键。两者都不改任何条目。
- `lookbackDays`：打开维护时游标从多少天前起读，整数 0–365（`bounds.lookbackDays`），默认 14；0 只读打开之后的事实，
  `null` 是「全部历史」，从最早的事实读起。`null` 是一个取值，不是没传：请求里不带这个键才是不改。存着的值越界或不是整数，
  读出来是默认的 14。怎么写起点见 16.2。
- `dailyRunLimit`：这个 space 每个 UTC 自然日最多建几次维护运行，整数 1–48（`bounds.dailyRunLimit`），默认 8，不按 token 算。
  计数是这个 space 的作业自 UTC 零点起建出的运行（`wiki_maintenance_run.job_id`），不论结局，追赶中不计数的除外（19.8）；plan 作业不是维护运行
  （21.7）。触发器建运行之前用 `wikiMaintenanceRunsToday` 读它。存着的值越界、
  或是契约已经没有的键（早先的 `dailyTokenBudget`），读出来一律是默认值。
- `provider` 不再是设置（P11，2026-10-19）：服务端的运行调部署的 System model（§23），没有哪次运行跑在 provider 上，也没有请求再设它——
  写入里带的 `provider` 被门的白名单丢掉，不报错。读出来照旧带存着的值（或 `local-vllm`），留作历史：2026-10-19 起三端都不再显示、也不再提交它。
  P11 之前它只收 Claude Code 运行时上的配置型 provider，内置引擎、别的运行时上的 provider、账号池一律 400，认领时找不到就拒绝那次运行。
- `workspaceId`：从哪个 owner 自己的 workspace 的 checkout 读 space 的仓库——它所在的 runner 回答服务端的仓库操作（§26），维护运行和 plan
  作业都是。打开维护必须给出它。
- `listId`：服务端写，永远不从请求里取。它是服务端执行之前 runner 路径第一次打开维护时建的隐藏任务清单（标题「Wiki maintenance」、
  `hidden = true`、`maxConcurrent = 1`）。P11 起不再建清单；旧的清单连同它的任务留作历史，它的会话的事实照旧不进 backlog（16.2）。
  之后建的 space 为 null。
- **维护会话**（任务在这个清单里的会话，判定是 `isWikiMaintenanceSession`）在 P11 删除：维护运行、plan 作业、文档与文章都是服务端的作业，
  不再有会话替它们跑。
- `task_list.hidden` 为真的清单不进 owner 的清单索引（`GET /task-lists`），里面的任务仍可按 id 读到。

### 16.2 事实、水位与 backlog

- 五类已提交事实各让 backlog 加一：会话结算（会话停下来——等输入、成功、失败、取消或被打断——按 `last_turn_at`）、任务终态
  （`updated_at`）、审批回答（AskUserQuestion 已回答、ExitPlanMode 已决定、带理由的 DENIED，按 `decided_at`）、merge receipt
  （`created_at`）、判据修订（`updated_at`）。普通的 Bash 允许不算：它没有可学的内容。
- **backlog 是数出来的，不是记出来的**：每次读游标都从这些行里现算水位之后的事实，所以事件丢了也不会漏事实；wiki 模块不往
  Sessions / Projects 服务注入任何依赖。数完写回 `wiki_cursor` 的 `backlog`、`pending_sessions`、`oldest_pending_at`、`lag_seconds`，
  给首页状态行直接读。
- **范围**：普通会话按它所在的 workspace 归属。项目的协调会话、它的 coordinator wake 打开的判断会话「代表一个项目」，
  只有它代表的项目在这里干活，它们才属于这个 space——协调者所在的 workspace 只说明它在哪儿开的，不说明项目在做哪个代码库。
  「在这里干活」指三者之一：项目的任务会话在 space 绑定的 workspace 里跑过、项目的任务指派给了其中一个 workspace、项目的代码库
  就是 space 的仓库；没有任何任务被指派或跑过、也没有代码库的项目说不出自己在哪儿干活，才按协调会话自己的 workspace 算。
  只看第一条会漏掉任务还没跑的项目：2026-09-28 线上按字面规则会排除 orbit 自己的 15 个项目的协调会话。项目属于 space 用的也是这三条。
  旧的维护清单（`listId`）里的会话、任务及其审批和回执都不算事实；服务端自己的运行是作业，没有哪类事实读它们：一次运行喂不大自己的 backlog。
- 事实按（时间到毫秒, 种类, id）排成一条线；水位是线上的一个位置，存成三列而不是 jsonb，所以推进是一条 compare-and-set。
- **起点只写一次**（`maintenance.cursor.start`）：把维护从关变成开的那次 PATCH，如果这个 space 的游标还没有位置，就在同一个事务里
  把游标起点定在「那一刻减 `lookbackDays` 天」：水位设成起点位置（那个时刻、顺序里最前的种类、nil id，排在那一刻所有事实之前），
  已下发的最远位置取它原来的值和起点中较后的那个。`lookbackDays` 为 `null` 时什么都不写，没有位置的游标从最早的事实读起。
  游标已有位置就不动：之后再打开维护、或改 `lookbackDays`，都不会把它往回拨。只有这一次写读时钟，时钟不启动任何工作。
  在此之前，新开维护的 space 会从最早的事实读起；orbit space 的起点是 2026-09-28 经 owner 批准手工写的一行 `wiki_cursor`。
- 到期条件（判据 3，§19.1）：水位之后有事实的会话达到 20 个（设计 §8.2 说的是「20 个会话」，不是 20 条事实），或新事实到达时
  最老的未处理事实已超过 24 小时（`state.due`）。时钟不启动任何工作。

### 16.3 案卷

- **案卷页**（`maintenance.dossier`，参数 `after` / `until` / `limit`）：只有 space 的维护运行——服务端的 `maintain` 作业——在进程里读
  （`WikiMaintenance.dossierPage`）；P11 起没有哪道门给出案卷页（`GET /api/runner/wiki/spaces/:id/dossiers` 删除）。页从「after 与水位中较后的那个」之后开始，只取已过 120 秒
  宽限的事实（给事务留提交时间），按顺序取到 N 个会话为止（默认 20、最多 50）；返回的 `cursor` 是本页覆盖到的最后一个事实，
  `from` 是本页开始之前的位置：推进到 `from` 等于本页一条都不算处理过，下次从这里翻页会把它重新发出来。
  页的粒度是会话、不是事实：一个会话自己的事实跨过本页覆盖到的最后一个事实时，它在这一页和下一页各被发一次，两页之间仍不重不漏
  （`cursor`/`after` 链接着过去）。同一条走法（`pageOf`）也是运行行上期望位置的算法（§19.3），所以按它翻页（`until`）恰好到得了期望位置。
- 内容照设计 §8.2 第 1 步，外加 agent 自己的轨迹：头部（会话、任务、验收标准、污染标记）；任务会话的开场 prompt（去掉任务模板尾巴）、
  owner 的消息和 steer、打断；AskUserQuestion 问答、ExitPlanMode、带理由的 DENIED；agent 的回复、thinking 里命中信号的句子、
  压缩的工具时间线（命令首行 + 结果首尾行，连续的读 / 改折成一行）；已结算任务最新 3 条 agent 评论和 owner 评论；merge receipt 的 sha；
  owner 解决 blocker 时写的说明。读写记忆文件的工具调用连同结果剔除，指向记忆库的句子剔除：案卷里没有 memory 说的话，抽取既不读它也不知道它。读 wiki 的调用也连同结果剔除，否则 wiki 的内容可以绕一圈
  回来当证据：各引擎的 `wiki_search`、`wiki_get`、`wiki_read`（`mcp__orbit__wiki_get`、`orbit__wiki_get`、不带前缀的 `wiki_get`），以及命令里跑 `orbit wiki search`、
  `orbit wiki get`、`orbit wiki read` 的工具调用和后台任务（`wikiCallReadsWiki()`）。记 note 的调用同样连同结果剔除（`maintenance.dossier.noteCalls`，`wikiCallWritesNote()`）：各引擎的 `wiki_note`，以及命令里跑 `orbit wiki note` 的工具调用和后台任务。
  否则 note 的原话会变成它自己的出处。这种调用也不算 `observed`。记 note 不产生案卷行，所以会话有 note 时，案卷的 hash 也算上这些 note 的 id：多一条 note 就是案卷有变化。
- 打分与装箱照演示的打包器 v2；每行以 `L12` 开头，`sources` 把每个行名对到一手记录（turn / event / tool_call / task_comment /
  approval / merge_receipt / owner_decision），维护作业提议条目时引用这些记录，不引用案卷。服务端的出处解析因此补了
  `merge_receipt` 与 `owner_decision`（owner 解决的 blocker；它不算 Tiered 的 owner 原话）。
- **agent 写进 memory 的声明（`maintenance.dossier.memory`，设计 `docs/wiki-memory-claims-design.md` §3、§6.2）**：不进上面这份案卷，另成一份，只给只核对声明的一遍（27.3、`maintenance.job.server.claims`）读。`buildDossier(..., { claims: true })` 把每次写入
  会话的 `wiki_note`（§11）从 `wiki_note` 表读进同一份文件，每条也是写下那一刻的一行 `C1 claim:`，和写入共用每份 6 条的上限，排序上算作 feedback。它们没有跳过规则。留出的 session 仍然读它的 `wiki_note`，只留出 memory 写入：留出是为了量 memory，而 note 的回答说了会有运行读它。案卷行里 note 按 `{ noteId, file }` 记出处，`file` 是 `wiki_note`（`opRules.promptedBy`）。
  （`/projects/<slug>/memory/<file>.md`，`Write`、`Edit`、`MultiEdit`，没报错，不含 `MEMORY.md`）记成写入时刻的一行 `C1 claim:`，是新增的字，最多 600 字符，不能当出处；旁边放 owner 的话和跟每条声明相关的记录。frontmatter 写 `type: user`、新增不足 20 字符、大部分是链接的跳过；每份最多 6 条，`feedback` 优先，其次新的。
  `parseInt(sha256(sessionId).slice(0,8),16) % 10 === 0` 的 session 留出，没有这一份（`wikiClaimsHeldOut`，设计 §6.4）。
  回填可以点名 note 作为这个 session 的声明（`DossierOptions.notes`，27.3）：规则和上限相同，只取正文，放在 session 最后一次写这个文件的位置，session 没写过就放在最后；这时不再读它的写入。
- **每行记原文位置（判据 2 第 2 版，`maintenance.dossier.spans`）**：`sources` 的每一项是 `{ ref, kind, id, spans }`，
  `spans` 是 `[{ start, end, text }]`——该行的字在记录原文里的位置：记录的**那一份**原文（7.5，即引文校验读的文本）先脱敏，
  按**码点**计的 `[start, end)`，`text` 是那一段逐字原文。原样抄的行一个 span；压缩过的行按它保留的片段各一个 span，
  顺序排列、互不重叠：工具行是命令（或路径）、结果首行、结果末行，截断的消息是截断前保留的那段，thinking 是命中信号的各句，
  评论是首段和结论段，AskUserQuestion 是回答里的问题和答案。案卷自己的字（说话人、`$ `、`→ ok:`、`ERR:`、`…[cut]`、选项列表）不进 span。
  一行没显示记录里的字时，指向它代表的那段：重复的开场 prompt 指向 prompt，plan 的决定指向 plan；没有任何字的记录（不带话的打断）
  是 `{0, 0, ''}`。工具调用的输入输出只对**装进案卷的行**整条读（存储超过 256 KiB 的输出不读：这行的调用和结果首行照样定位，末行不定位）。
  `wiki-dossier.pg.spec.ts` 逐行核对：按位置从记录原文（脱敏后）取出的字与该行声明的原文逐字一致，压缩行也一样。
- **维护作业按位置引原话**（`maintenance.job.citation`）：模型给的引文先要逐字出自它引的那一行（否则照旧算问题、重问一次）；
  再按引文比对的读法（去掉反引号和星号、弯引号拉直、空白合一）在该行的各 span 里找：落在某一个 span 里，就把**记录原文在那里的字**
  （标记、引号、空白都按原文）当 quote，位置 `{ start, end }` 放进 source 的 `locator`，引文超长截到 `quoteMaxChars`；
  跨了案卷的缩写（`$ go test → ERR: …`）、跨了案卷剪掉的空隙、或含脱敏掉的字，就只挂记录，不带 quote 也不带 locator。
  dry run 仍拿不到的引文连同 locator 一起摘掉。服务端的案卷若还不带 spans（旧服务端），照旧用行里的字当 quote。
- **先脱敏再截断**：每条记录的文本先过共享脱敏器（owner 的 workspace.env 值作字面量），再裁剪、打分、装箱；最后整段再过一遍。
  每个会话不超过 8,000 token（`wikiEstimateTokens`：ASCII ÷ 3.4 + 其他 ÷ 1.25 + 1），装不下的被截断并标 `truncated`。
- **确定性**：同样的记录两次抽取字节一致、spans 相同，哈希（正文 + NUL + sources 的 ref、kind、id 的 JSON 的 sha256）相同；spans 不进哈希：
  它们是同一批记录里字的位置，正文和记录都没变的案卷，作业已经读过。抽取不读时钟。
- **只存 (sourceIds, hash)**：`wiki_dossier` 每个 space、每个会话一行，存 sources（每行的记录和 spans 的位置，**不存 span 的字**）、hash、
  token 数和发放它的页的位置，没有任何列存正文。
  同一 hash 已在游标推进过的页上发过时，`unchanged = true`，作业可以跳过。
- **批量项目只给聚合统计**：任务标题把数字读成 `#` 之后，同一项目（没有项目时同一清单）里有 20 个以上同模板的任务，就是批量项目，
  它的会话不出案卷，只出一条聚合：任务按状态计数、本页会话数、最常见的报错签名（FineWeb 的 11 万个任务只有 7 个模板）。
- **报错簇**：`run_event` 的 `tool_result.isError` 按（工具, 归一化首行——数字、hex、路径、引号内文本换成占位符）分组，统计 space 近 14 天停下来的会话，
  3 个以上会话共有的才算簇，页上只给本页会话所在的簇。

### 16.4 游标推进

- 推进的规则（`maintenance.cursor.advance`）：body `{ to, outcome?, error?, failureKind? }`，`outcome` 是 `succeeded`（默认）/ `failed` / `truncated`。
  P11 起没有这条路由（`POST /api/runner/wiki/spaces/:id/cursor` 删除）：照这些规则推进、记结局的是维护运行的结束（`finishWikiMaintenanceJob`，§27.3 第 10 步）。
- 只有 `succeeded` 推得动：`failed` / `truncated` 只记失败（`consecutive_failures + 1`、`last_error`（先脱敏）、`last_run_at`），
  回 200、`advanced: false`，可以不带 token。
- 只能前进：token 落后于水位回 `WIKI_CURSOR_BEHIND`（409，附当前游标），不改任何东西；等于水位算一次不移动的成功；
  不是本 space 某页发出的 token（解不开、别的 space 的、超过发出过的最远位置）回 `WIKI_CURSOR_INVALID`（400）。
- 推进本身是一条 compare-and-set（水位仍在 token 之前、发出过的最远位置不在 token 之前），两次运行里位置靠后的那次赢，
  另一次被判 behind。
- CLI：`orbit wiki dossier`、`orbit wiki cursor advance`（维护会话的两个动词，契约原来的 `maintenance.cli`）在 P11 删除。
- 维护运行在 op 记下后就用同样的 compare-and-set 推进游标（`WikiMaintenance.advanceRecorded`，§27.3 第 6 步），只动位置、不写健康字段；
  运行结束时报的成功不再移动游标，失败照样计一次失败。

### 16.5 维护会话的运行：干净启动与护栏

P11（2026-10-19）删除：契约原来的 `maintenance.run`，服务端的 `wiki/wiki-maintenance-session.ts` 与 runner 的
`runner-go/wiki_maintenance_session.go` 都已去掉。维护运行是服务端的 `maintain` 作业（`maintenance.job.server`，§27）：没有任务、会话和认领，
没有能力 `wiki-maintenance-run/v1`，也就没有干净启动、`maxTurns`、`dontAsk`、Bash 超时这一整套会话护栏；每次模型调用是请求队列里的一条
请求，调部署的 System model（`modelQueue`，§25），各步有自己的调用预算和等待上限（§25.5）。

## 17. 锚点复验（判据 4）

JSON 里是 `anchorRules.verify`；实现在 `src/apiserver/src/wiki/wiki-anchors.ts`（列表、合并检查结果、重置基线）、
`wiki.service.ts` 的 `recordAnchorChecks` / `answerChallenge`（写入只经 `applyOp` 与 `recordChangeset`）；git 检查在 runner 上，是
`src/runner-go/wiki_anchors.go` 的检查，作为 `anchors` 仓库操作执行（`repoOps.kinds.anchors`，§26）。runner 门的列表与回报两条路由
（`runner-api/runner-wiki-anchors.controller.ts`）和 CLI `orbit wiki anchors verify` 在 P11 删除。

### 17.1 谁能复验、复验什么

- 只有 space 的维护运行——服务端的 `maintain` 作业（`maintenance.job.server.anchors`，§27.3 第 8 步）——复验，别的都不行：P11 起没有哪道门
  列出 space 的锚点、或收复验的报告。复验的结果会让条目退出推送、往 owner 的 Review 里放 challenge。
- 只复验 git 能验的三种锚点：`path`、`symbol`、`commit`。其余四种（criterion / merge_evidence / command / record）归服务端或配方重跑，
  还没有人写它们的检查结果，所以带这类锚点的条目在它们被检查之前一直是 `unchecked`。
- 列表（`anchorRules.verify.list`，`after` / `limit`，运行在进程里一页一页读）：该 space 里 **active** 且带 git 锚点的条目，按 id 排序，每条带当前
  revision 和它的 git 锚点（带在 `anchors` 里的下标；symbol 另带它要对上的哈希，第一次检查前为 null）；默认每页 50、最多 200。
  待审的提议不列，生效后再验。P11 之前它是 runner 门的 `GET …/anchors`，另带 `repo`：CLI 不给 `--repo` 时复验所在的 checkout（调用会话
  自己的 workspace 优先，其次是 space 的维护 workspace，再次是住在这台 runner 上的第一个绑定 workspace）。服务端的运行用不到它：检查交给
  space 的 workspace 所在的 runner，在那里的 checkout 上做（§26.2）。

### 17.2 runner 怎么验

- 先读 origin 的默认分支（`git ls-remote --symref origin HEAD`，读不到时用 checkout 的 `refs/remotes/origin/HEAD`），再
  `git fetch origin +refs/heads/<name>:refs/remotes/origin/<name>`，对该 ref 此刻指向的提交逐个检查；fetch 失败就什么都不验、
  什么都不报。报告里带这个 40 位 sha（`ref`）。
- path：`git cat-file -e <ref>:<path>`（去掉开头的 `./`、`/` 和结尾的 `/`），在就是 verified，不在就是 missing。
- symbol：`git grep -n -w -F -I` 在该文件（路径是目录时取路径序的第一个文件）里找符号作为整词出现的第一行；从这一行起共 20 行
  （到文件尾为止）为区域，每行以换行结尾，取 sha256（小写十六进制）为 `regionSha256`。找不到就是 missing。
- commit：`git merge-base --is-ancestor <sha> <ref>`，是祖先才 verified；不是祖先、或仓库里根本没有这个 sha，一律 missing——非祖先的 sha
  会毒化依赖它的下游。
- git 验不了的锚点（git 本身报错）什么都不报。

### 17.3 服务端怎么记

- 每个条目一个事务（同核实结论）。条目已不 active、已不是报告里的 revision、或某个下标上已不是报告的那种锚点，就回 `stale`，
  什么都不写，下次运行重读。畸形的条目 `WIKI_SCHEMA` 并指出字段；别的 space 的条目 404。全部被拒才按第一个拒绝的状态码回。
- **身份核对**（2026-10-09，canary 事故修复）：报告里每个 check 可以带它说 belongs 的那个锚点的身份——path 锚点带 `path`，symbol 带
  `path` + `symbol`，commit 带 40 位 `sha`，只带类型自己名字的字段。带了身份的检查只写在该身份对得上的锚点上：下标对了但
  path / symbol / sha 对不上（那是对别的条目的结论被摊平的下标对回来了），整个条目回 `stale`，什么都不写，维护作业把它计为失败、
  当次运行判失败——不许默默跳过。不带身份的检查按老规矩只核对该下标的类型。服务端的维护作业发
  一页锚点时把整页摊平成一个仓库操作、**按页内全局序号**下发（runner 原样回填），收回时经这个序号对回（条目，条目内序号），再带上
  身份写回；条目内序号在一页之内不唯一，直接拿它对回会让同号锚点互相覆盖（2026-10-08 canary 事故，两次运行 content 失败、
  无基线的 symbol 锚点错采了页邻的 region 当基线）。
- **基线**：symbol 锚点对自己的 `regionSha256`；没写的，对第一次检查找到的区域（存为检查里的 `baselineSha256`）。找到的 symbol 由服务端
  对基线判 verified / changed，runner 的判断不作数；changed / missing 的检查不会移动基线，只有 owner 的 Re-confirm 会。
- 每个锚点最近一次检查存在 `wiki_entry.anchors[i].check`：`{ state, ref, at }`，找到的 symbol 另有 `regionSha256`（这次找到的）和
  `baselineSha256`（检查采纳的基线）。**修订里存的是写下时的锚点，不带检查**；amend 冲突回答里给的当前锚点也不带。
- **查过、之后没动过的不再重做**（2026-10-10，`anchorRules.verify.skip`）：运行检查某个提交（快照的 sha）时，某条目每条 git 锚点的
  最近一次检查都仍然成立，就整条跳过——不送 runner、不写回。一条锚点的结论只取决于锚点本身和被检查的提交里与它有关的那部分，
  所以下面两种情况再查一遍只会写下同一份结果：
  - **同一个提交上查过**：最近一次检查的 `ref` 逐字等于这个提交，什么状态都算。symbol 例外，它的结论还取决于基线，而基线会被
    owner 的 Re-confirm 改动：只有那次检查记下了它比对的基线（`baselineSha256`，锚点自己没有 `regionSha256` 时检查才写）且它仍是该锚点
    现在的基线，才算数。
  - **在别的提交上查过、之后没动过**：最近一次检查在另一个 40 位 sha 的提交上、结论是 verified，并且从那个提交到这次快照，结论依赖的
    东西都没变——
    - path：runner 只问在不在（`git cat-file -e`）。从 `check.ref` 到快照提交的 diff（`git diff --name-status -M`，`diff` 仓库操作）里，
      这个路径和它下面的文件只出现 M（只改了内容）时不复核；出现 A、D、T、R 的任一端或 C 的新端就复核。
    - symbol（只限基线是检查采纳的那种）：区域按内容算，diff 里出现这个文件或它下面的任何文件——M 也算——就复核。
    - commit：快照自带的可达提交（快照 sha 的 `git rev-list`）里有这个 sha，`git merge-base --is-ancestor` 的回答就是祖先，不复核。
    路径按 runner 的写法比（去首尾空白、合并重复的 `/`、去掉开头的 `./` 和 `/`、去掉结尾的 `/`）；规整后为空、或含 `.`、`..` 段的，
    跨提交一律复核。
  - **diff 怎么发**：只给快照可达、且不是快照本身的那些 `check.ref` 发，每个一次；先发其上 verified 的 path 和 symbol 锚点最多的那几个，
    最多 `maintenance.job.server.rules.anchorDiffsMax`（4）个，一个结算后再发下一个；runner 没做成的 diff 什么都不证明。上限取 4：一个 diff
    多一次仓库操作（约 1.6 秒），要省下二十六条以上锚点的检查（每条约 0.06 秒）才划算。按 canary 2026-10-08/10 的 19 轮回放（11,565 条
    锚点、main 动了 653 个提交），上限 4 每轮约 44 秒，8 约 47 秒，不设上限约 53 秒，全部复核约 763 秒：第四个之后的提交上锚点不多，
    而且大多下一轮又动了。
  - **其余照旧整条复核**：没检查过的、`check.ref` 不是 40 位 sha 的、检查所在的提交超出上限或快照不可达的、上次是 missing 或 changed 的
    （不见的路径或提交可能回来，失效条目要记的 challenge 也该由检查来记），以及自己带 `regionSha256` 的 symbol（提议者给的，或 Re-confirm
    写进去的——Re-confirm 留下的形状和普通检查一样，从锚点上看不出是谁动的基线，宁可多查一遍）。条目里有一条不成立就整条复核，
    它的检查落到这次的提交上。
  - **不写回、不前移 ref**：跳过的条目什么都不写，检查、`anchor_checked_ref`、`anchor_checked_at` 都留在真正做了检查的那一次——不为没发生
    任何事的条目花一次写入，也不把没做的检查记成做过。ref 的分散有上界：复核的条目都落到当次的提交上，超出上限的 ref 上的条目一律
    复核，所以一轮下来，跳过的 path 和 symbol 至多停在 4 个旧提交上，另加当次的提交。
  - 待复核的条目不分页，合进同一个 `anchors` 操作，每个最多 `anchorRules.verify.rules.listEntriesMax` 条。
- `anchor_state` 由各锚点的最近检查汇总：有 missing 就是 missing，否则有 changed 就是 changed，否则有未检查的（或根本没有锚点）就是
  unchecked，否则 verified；`anchor_checked_ref` / `anchor_checked_at` 是最近一次检查的 ref 和时间。只由 `applyOp` 写：一次检查，
  以及重新给出锚点的 amend（新锚点是 unchecked，Re-confirm 带着保留的检查除外）。

### 17.4 失效：退出推送与系统 challenge

- 检查让 active 条目成为 changed 或 missing，它当场退出推送（`push.eligible.anchorStateNot`）；若没有未决的 challenge，同一事务里经唯一写入口
  记一条**系统 challenge**：origin 为 maintenance、不挂会话（不占任何会话的配额），challenge 的 reason 写明哪些锚点不再成立、在哪个 ref 上验的。
  条目有任何未决 challenge 时不再重复记。
- owner 在 Review 里经 JWT 门的 decide 回答（带会话头一律 `WIKI_OWNER_CHANNEL_ONLY`），三个新动作只用于 challenge op，用在别的 op 上 `WIKI_SCHEMA`：
  - `reconfirm`：条目按最近一次检查时的 ref 保持原样——区域变了的 symbol 以检查找到的区域为新基线（写进锚点自己的 `regionSha256`），
    检查为 missing 的锚点删掉；有改动就作为 owner 的新修订写入（沿用条目当前修订的出处）。只动锚点，所以不许改写的 decision 也照此
    Re-confirm。trust 为 auto / unreviewed 的变 confirmed。
    challenge 记为 accepted。
  - `amend`：`edited` 形如 amend 的 changes（至少一个键），作为 owner 的修订叠在条目上，出处沿用、trust 同上；changes 没给的锚点照 Re-confirm
    重置基线，给了的锚点是新的、未检查。decision 这种只能取代、不能改写的 kind 回 `WIKI_SCHEMA`。challenge 记为 edited。
  - `retire`：owner 自己的 retire（当前修订为 baseRevision），经唯一写入口记录，reason 取 owner 的附言，没有就取 challenge 的 reason；
    challenge 随条目离开 active 被 withdrawn。
  - challenge 指向的条目已不 active 时记 conflict、什么都不做。`accept` / `edit` / `reject` 对 challenge 保持原意。
- **amend 也能回答 challenge**（`reviewModes.challenge`，迁移 `0488_wiki_op_answers_challenge`）：amend op 可带可选的
  `answersChallenge`，只能指同一 entry 上 `pending` 的 challenge op；跨条目、已决、不存在或形状不对回 `WIKI_SCHEMA`，该 op 什么都不写。
  amend 照常按模式生效——Tiered 直接生效、Automatic 等核实结论、Manual 与各条底线待审——**生效那一刻**才把指名的 challenge 记
  `edited`、`answered_by` 记 `owner`（owner 自己的 amend）或 `agent`，再由 `recomputeFlags` 清 `challenged`，条目按 §12 的推送规则回推送。
  challenge 已决或条目已不 active 时不动、也不报错：amend 照常成立。没点名 challenge 的 amend 不关任何 challenge，所以一次无关的错字修正
  不会把一条内容质疑悄悄关掉。答案来源记在 `wiki_changeset_op.answered_by`（`owner` | `agent` | `research`；0488 之前的行与 Review 里的回答
  都是 NULL，读作 owner；`research` 是 P2 调研作业的来源）。
- **Tiered 读得到复验结果**：Tiered 的 pitfall 条件读 `anchor_state`；检查让一条 Tiered 以 unreviewed 生效的 pitfall（active、未污染、当前修订就是那次
  tiered op 写的）变成 verified，且 space 仍是 Tiered、那次 op 自己的出处跨 2 个以上独立会话时，同一事务里升为 auto 并开始推送。

### 17.5 CLI

P11（2026-10-19）删除：`orbit wiki anchors verify`（契约原来的 `anchorRules.verify.cli`、`tool`、`repo`、`precondition` 与 `exit`）是维护会话的动词，
随维护会话一起去掉。复验是服务端维护运行的一步（`maintenance.job.server.anchors`，§27.3 第 8 步）：runner 只在 `anchors` 仓库操作里做 17.2 的
git 检查（`repoOps.kinds.anchors`），结果由服务端按 17.3 记下。

---

## 18. 文档视图 · 生成：主题、文章与脚注（判据 9）

> 判据 9 于 2026-09-28 改写：给人读的主视图改为按 plan 逐节写的文档（§22）。本节的按主题文章保留、照常可读，直到客户端切到文档。

JSON 里是 `articles`；实现在 `src/apiserver/src/wiki/wiki-articles.ts`（归主题、指纹、校验、读写），user 门在
`wiki/wiki-articles.controller.ts`；写文章的是服务端的 `articles` 作业（18.8）。runner 门的三条路由
（`runner-api/runner-wiki-articles.controller.ts`）和 CLI（`src/runner-go/wiki_articles.go`）在 P11 删除。

### 18.1 主题与大类

- `wiki_topic` 的 `title` 就是显示名，`category` 是大类的 key，`category_title`（迁移 2232）是大类的显示名：大类是每个 space 自己的，
  不再是闭集。2232 去掉了 0317 的六类 CHECK（`wiki_topic_category_chk`），并按 key 给旧行补上原来的英文名（Platform core、Runner & engines、
  Clients & UI、Data & backend、Engineering workflow、Collaboration）。目录列出本 space 的主题所归的大类，按显示名 A→Z。
- 主题从条目推导（`articles.derivation`，空间隔离 D2a）：`articles` 作业在计划之前，为条目自报而本 space 还没有的每个 slug 推导一个主题——
  System model 看 slug、条目数和几条标题，给出显示名、描述、大类 key 和大类名；服务端逐项检查后写入，`derived = true`，没有路径模式。
  每个作业都推导，所以条目里后来出现的新 slug 会在下一个作业变成主题；推导只增不改、不删，而且只在「每个主题都是推导写的」space 里做：
  有任何非推导主题的 space（2232 之前旧的种子行）完全不动。不再有默认主题：`articles.defaultTopics` 和种子都删了。
- `GET /api/wiki/spaces/:id/topics/:slug` 从此读得到这一行的显示名（§15 第 9 条说的「阶段 2 写下 wiki_topic 行之后」）。

### 18.2 条目归哪个主题（先路径，后文本）

- 参与的条目：该 space 的 active 条目，去掉 tainted 的；每条恰好归一个主题，或者哪个都不归。
- 三步，前一步定了就不看后一步：
  1. **路径**：条目点名的每个 repo 相对路径（path / symbol 锚点、pitfall 的 `trigger.paths`、convention 的 `scope` 截到第一个通配符）
     各投一票给「匹配最长」的那个主题；票多者得，平票看匹配更长，再平看主题顺序。路径先去掉 `./` 和 checkout 的绝对前缀
     （`/root/orbit/`、`…/.orbit/worktrees/<id>/`）。`path_prefixes` 里既有前缀也有后缀：前缀按字符数计，以 `/` 结尾的也匹配
     目录本身（锚点写成 `src/web` 等同 `src/web/`）；`*` 开头的是后缀（`*.swift` 匹配裸文件名 `ConsoleModel.swift`），按 `*` 之后的
     字符数计，所以目录前缀总是压过后缀。路径模式只来自本 space 自己的主题行；推导出的主题没有模式。
  2. **自报**：否则取条目 `topics[]` 里第一个是本 space 主题的 slug。
  3. **文本**：否则按标题、摘要、别名的 tf-idf（英文词 + 中文二字组）余弦，找最近的主题；主题的向量是它自己的名称和描述，
     加上前两步归给它的条目。一个都不近就不归任何主题。
- 为什么：演示按字面相似分组，「会话」下出现了「数据库写入与迁移治理」「Nest 运行陷阱与联调」；条目锚在哪段代码上是更可靠的证据。
  用演示的 11,689 条回放：演示「会话」下那篇「数据库写入与迁移治理」的 79 条里 48 条改归「数据库」、一条不留在「会话」；
  全部条目里 87% 与演示同主题，其余大多是演示那条兜底规则的错归。
- 归类要读整个 space 的条目，所以计划、输入、写入都要它：服务端按「主题定义 + 每条条目的 id:修订号」为签名缓存上一次的结果，
  一次运行只算一次（11,689 条约 1 秒）。条目的文字和路径只随新修订改变，所以签名不变结果就不变。

### 18.3 文章、指纹与重写

- `wiki_topic_summary` 一行一篇：`part = 0` 是主题自己的文章（`article`），或拆分主题的总览（`overview`）；`part ≥ 1` 是子主题文章
  （`subtopic`），经 `parent_id` 挂在总览上。存标题、正文（`body`：`[{ heading, sentences: [{ text, notes }] }]`）、脚注
  （`citations`：`[{ n, entryId, revision }]`）、写作所依据的条目（`entry_ids`）、条目集合指纹、生成时的 ref、模型和校验统计。
- **指纹**：主题条目的 `<id>:<当前修订号>` 按 id 排序、换行拼接后的 sha256。条目加入、离开或被 amend 都会改变它。
- **不变不重写**：写入带上生成时依据的指纹；它等于已存 part 0 的指纹就什么都不写（`unchanged`）；它既不是已存的、也不是主题
  当前的，就回 `WIKI_ARTICLE_STALE`（409），什么都不写——条目在写作期间变了，下一次运行按新条目重写。所以已存的文章永远
  准确说明它是依据哪些条目写的。
- **谁来重写，不用时钟**：维护运行自判据 3 第 3 版起不再自己重写主题文章（§19.6）。该空间的一次维护运行成功结束、记下了 op、且不是在
  落后时建的（追赶进行中或暂停时都不算，与文档那一步同一条规则），服务端就给它排一个文章作业（owner 2026-10-08 定，§18.8）；作业只重写
  指纹变了的主题。P11 之前，开关把账号留在 runner 上时只有维护会话里手动跑 `orbit wiki articles` 才写。
- 一个主题的各行在一个事务里整体替换（先 `FOR NO KEY UPDATE` 锁主题行，再核一次指纹）。

### 18.4 代码校验

- 每篇的输入是带 `[n]` 标记的 Markdown 和 `notes`（`[n]` 指 `notes[n-1]` 这条条目）；子主题还要给出自己这一组的条目。
- 断句：`。！？`，以及后面跟空白或行尾的句点、英文 `?` / `!`；但英文 `?` / `!` 前面是空白或另一个 `?` / `!` 时不断（那是模型没加
  反引号的代码，如 `a ?? b`、`a != b`，试跑里切开过一句）；反引号里的代码不断句，其中的 `[0]` 之类也不算脚注。第一个一级标题是
  整篇的标题，不进正文；其余标题各起一段。
- 子主题起名按组依次进行，每次把本主题已用的名字告诉模型、要求不重复（并行起名时同一主题的组名常是近义词）。
- 标记只在「n 在 1 到 notes 个数之间，且 notes[n-1] 是本主题（含其子主题）的条目」时保留；越界、指向别的主题、指向不存在的条目，
  一律剥掉。剥完没有标记的句子删掉。
- 字数按保留下来的句子的字符数（码点）计，不含标记和标题：写作端目标 400–900（提示里要 450–800、8–11 句，短于 400 且素材够时
  重写一次）；服务端超过 900 就从「句子最多的那段」末尾一句一句删，直到不超过。演示平均 1,052 字。
- 脚注按首次出现顺序重排为 1、2、……；子主题剥完一句不剩的整篇丢掉；part 0 一句不剩就整次不写。

### 18.5 视图，不是知识

- 不进 `<orbit_wiki_context>`：推送只读 `wiki_entry`。
- 不能当出处：没有任何出处种类指向 `wiki_topic_summary`，引用文章一律 `WIKI_SOURCE_UNRESOLVED`（§5「不允许引用 wiki 条目或视图」）。
- agent 的 `wiki_search` / `wiki_get` 只返回条目；文章 id 不是任何条目的 id。

### 18.6 谁能读写

- **写**：只有服务端自己的文章作业（principal 为 `origin: 'maintenance'`、无会话、无用户，修订署名 `system`，§18.8），以及 API 服务器容器里的
  一次性导入（principal 为 `origin: 'import'`、无会话、无用户，给预览 space 用）。哪道门都不写文章，user 门也没有写文章的路由：别的调用方
  是服务端自己代码的错误（`WikiArticles.assertWriter`）。
- runner 门原来的三条——`POST /api/runner/wiki/spaces/:id/article-plan`（计划；P11 时空 space 先写默认主题，2232 起不再有）、`GET …/articles/:slug/input`
  （主题的条目，按出处数、时间排好，带归组用的路径和指纹）、`POST …/articles/:slug`（写入）——在 P11 随维护会话删除；作业在进程里调
  同样的 `WikiArticles.plan`、`input`、`write`。
- **读**：owner 经 user 门：`GET /api/wiki/spaces/:id/articles`（大类 → 主题 → 文章与子主题）、`GET …/articles/:slug`、
  `GET …/articles/:slug/:part`（脚注解析成条目的标题、摘要、种类、状态、trust）、`GET …/article-index`（全部文章按标题 A–Z）。
  跨租户一律 404。
- **文章依据的条目**：文章读带 `entryIds`，就是生成时存进 `wiki_topic_summary.entry_ids` 的条目池（总览是整个主题，子主题是它那一组），
  另带 `entries`：这些条目按现在的样子，被引用的排在前面，最多 `reads.entriesListed`（200）条——总览能有几百条，读里给全部 id、只带前 200 条。
  文章下面的条目列表就用它画，文案是「the N this article is written from, by kind」，N 是 `entryIds` 的条数。

### 18.7 `orbit wiki articles`

P11（2026-10-19）删除：`orbit wiki articles`（契约原来的 `articles.cli`）是维护会话的动词，连同它的干净 Claude Code 调用
（`articles.cleanClaudeCode`）一起去掉。主题文章由服务端的 `articles` 作业用 System model 写（`articles.serverExecution`、
`jobs.kindRuns.articles`，18.8）。

### 18.8 服务端执行（服务端执行 P4，2026-10-08）

JSON 里是 `articles.serverExecution`、`articles.job` 与 `jobs.kindRuns.articles`；实现在 `src/apiserver/src/wiki-worker/`
（作业 `wiki-articles-job.ts`、移植过来的写作与分组 `wiki-articles-writer.ts`）和 `src/apiserver/src/wiki/wiki-articles-jobs.ts`（排作业）。

- **对谁**：每个账号（P11，2026-10-19）：服务端写每个 space 的文章。P4 到 P10 之间只对执行器开关交给服务端的账号（`server`，或 `canary` 名单内）。
- **什么时候排**：服务端记下一次维护运行结束的地方（`finishWikiMaintenanceJob`，经 `queueWikiArticlesAfterRun`）判断：运行成功、记下了 op
  （有这次运行的作业提的 `maintenance` 来源 changeset）、不是在落后时建的——满足就给空间排一个 `articles` 作业，优先级 0（后台，排在 owner 主动发起
  的请求之后）。它第一次被领取之前，要先等这个空间的下一轮维护走完，只让这一轮（owner 2026-10-10 定，§24.2）；排它的那次运行结束时
  会马上替空间再问一次触发器（§27.1），空间仍到期的话，下一轮就紧跟着建出来。每个空间最多排一个：
  排队中的作业运行时才读计划，挂起等快照的作业重放时会重读，所以都能覆盖之后结束的运行；已经在跑的
  作业可能读过计划了，下一次运行结束就在它后面再排一个。排作业失败只记日志，不影响运行本身的结束。
- **作业做什么**：
  1. **推导主题**（`articles.derivation`，§18.1）：为条目自报而空间还没有的 slug 推导主题，每 40 个 slug 一次调用，unit 是
     `topics@<这批 slug 的 sha256 前 12 位>`；没有这样的 slug，或空间有非推导的主题，就不调模型。模型没给出可用答案的 slug 不写，留给下一个作业。
  2. 以作业的身份（`origin: 'maintenance'`、无会话、无用户）读计划（只读本空间自己的主题）；只取指纹变了的主题，一个都没有就直接成功、
     不再调模型。
  3. **ref**：取空间最近一份仓库快照（§26.4）的 sha，写进每篇文章的 `ref`。没有快照就向空间的 runner 请求一次 `snapshot`，作业挂起等它
     （`waiting_for = 'repo'`，最多 `articles.job.snapshotWaitSeconds` = 900 秒），快照落地后作业回到队列、从头重放。请求过却没拿到（操作失败，
     或没在时限内完成），或者空间没有可读的 checkout，就不带 ref 写，报告里写明原因——文章是从条目写的，不读仓库原文。
  4. 每个主题：读输入（`WikiArticles.input`）；超过 45 条的主题分组（tf-idf 球面 k-means，锚点路径优先，P11 之前与 runner 逐步相同），算的时候分片让出事件循环
     （设计 §4.5）；按组依次起名、每次告诉模型已用的名字；子主题文章和总览（或小主题的一篇文章）每次 4 个并行；保留字数不到 400 的稿子、
     素材够 8 条时再要一次（字数用服务端自己的校验来数）。
  5. 经 `WikiArticles.write` 写回：脚注只在指向本主题条目时保留，没有脚注的句子删掉，超长的从最长一段末尾删；
     `model` 是 System model 的名字。
- **提示词**：与 P11 之前 runner 的写作器逐字相同（系统提示、文章/子主题/总览提示、条目行、起名提示、再要一次的后缀）。
  `src/shared/src/wiki-article-writer.fixture.json` 存着一个答案——同一个主题的每一次调用、大主题的每一组——由 runner 的 Go 写作器在 P11 之前
  写下、此后冻结；worker 自己的 spec（`wiki-articles-job.spec.ts`、`wiki-articles-writer.spec.ts`）让服务端的写作器对上它。
- **调用即断点**：每次调用是队列里的一条请求，step `articles`，unit 是 `<slug>@<指纹前 12 位>/name-<n>`、`/part-<n>` 或 `/part-<n>/again`；
  作业被重放时答过的调用直接复用，主题条目在两次尝试之间变了就重新问。5xx、429、断连由队列退避重试；401 让整个队列停下（§25.6）。
  `max_tokens`：文章、总览、子主题 4096，起名 512（`articles.job`）。
- **怎么结束**：拿起的主题全部写成或无变化就成功，报告是 summary（derived——推导出的主题 slug、ref 与 refWhy、各主题的结果、written / unchanged /
  failed、调用数、token、校验统计）。有主题没写成（调用以作业自己的原因结束，或写入被拒，包括 `WIKI_ARTICLE_STALE`）：其余主题照常写完，
  然后作业以 content 失败结束，报告留在作业行上，下一个作业按当时的条目重写。平台的失败（请求等待超限、数据库）
  按 infra 处理；worker 停机不算失败，作业交还、不计次（§24.3）。两种情况重放时都从计划重新开始；报告仍是整个作业的：交还前写成的
  主题、推导出的主题和写入时的 ref 随作业行带到重放（§24.10），每个主题算一次，调用数和 token 按作业的全部请求算、每个一次。
- **runner 门**：没有（P11 删除，§18.6、§18.7）。

## 19. 维护作业：由事实建任务、`orbit wiki maintain` 与 `orbit wiki check`（判据 3）

JSON 里是 `maintenance.job`；迁移 `0320_wiki_maintenance_run`；服务端在 `src/apiserver/src/wiki/wiki-maintenance-run.ts`
（触发、运行的起止）、`wiki-maintenance-breaker.ts`（整次运行的熔断），流水线在 wiki-worker 的 `maintain` 作业里（§27）。

P11（2026-10-19）起，事实建的是一次运行：服务端的 `maintain` 作业和它的运行行（§27.1），不再建任务。标题里的任务、`orbit wiki maintain`
与 `orbit wiki check` 是 runner 路径的，随它删除（runner 门 `runner-api/runner-wiki-maintain.controller.ts`、runner-go `wiki_maintain.go` 一并去掉）。
下面讲仍然成立的触发、被挡住、运行的大小、文档、失败类别与追赶；只属于 runner 路径的几处（19.3 的任务、19.4、19.5、19.7 的死任务处理）
写成删除说明。

### 19.1 触发：事实驱动，不用时钟

- `WikiMaintenanceTrigger` 把本副本发布的每个事件当作提示：会话的 STATUS / SESSION_ENDED / SESSION_UPDATED / APPROVAL_RESOLVED，
  以及 `task.changed` 点名的任务。只有提示点名的是**这个 space 的、仍在游标之后的已提交事实**（会话结算、它回答的审批、它的 merge
  receipt、space 的任务终态），才去问这个 space 是否到期；改名、别的 space 的工作都不算新事实，
  space 再到期也不建运行。merge receipt 与判据修订自己不发事件：它们照样计入 backlog，由下一个到达的事实一起带进来。排了这个 space 的
  文章作业的那次运行结束时，不要新事实也再问一次（owner 2026-10-10 定，§27.1）。
- 到期：水位之后有事实的会话 ≥ `rules.backlogThreshold`（20），或新事实到达时最老的未处理事实已超过 `maxPendingAgeHours`（24）。
  年龄只在事实到达时读，从不等：夜里悄悄满一天的 space，早上第一个事实到达时才建运行。
- 不建：维护关了或缺 workspace；这个 space 有没结束（queued / running / waiting）的 `maintain` 作业——一个 space 一次只有一次运行
  （排了文章作业的运行结束时再问，读的时候把自己的作业放在一边，§27.1）；提示不是新事实；没到期；过了 120 秒宽限的事实里没有可覆盖的；
  被挡住（19.2）。P11 之前还有：维护清单里有未结束的任务、或这个 space 有排队的 plan 作业（plan 作业先走）。
- 建运行在 space 那一行的锁下进行，锁内再读一遍没结束的 `maintain` 作业和当天次数：两个事实同时到达只建一个。
- **追赶时**（19.8）：运行的结束不会自己接着建下一次——追赶中建出的运行不排文章作业，结束时也就不再问——下一次运行由 space 的下一个事实
  （或 owner 的事件）按上面的规则建（`maintenance.job.catchUp.trigger`）。P11 之前，runner 路径上追赶进行中的运行结束本身就是一个新事实；
  服务端的运行从来不是。这是已知的缺口，P11 有意照原样留着。

### 19.2 被挡住：健康状态里的 `held`

- `daily_limit_reached`：这个 space 自 UTC 零点起建出的维护运行已达 `settings.maintenance.dailyRunLimit`（`wikiMaintenanceRunsToday`，不论结局；
  但追赶中不计数的运行除外，见 19.8）。
- `review_queue_full`：Manual 模式下每条提议都等 owner，审阅队列连一个会话的提议都放不下。
- 记在 `wiki_cursor.held_reason` / `held_at`，游标状态里是 `held: { reason, at }` 或 null；同一原因保留第一次被挡的时刻，建出运行时清空。

### 19.3 任务的样子

维护任务——隐藏清单里的 `Wiki maintenance: <space 标题>`，钉死维护设置的 workspace 与 provider，描述是「用 Bash 跑一次
`orbit wiki maintain --space <id>`」，判据 EXECUTABLE 是 `orbit wiki check`（契约原来的 `maintenance.job.task`）——在 P11（2026-10-19）删除：
触发器建的是 `maintain` 作业和它的运行行（`maintenance.job.server.trigger`，§27.1）。仍然成立的两条：

- **期望位置**：从游标起、只看过了宽限的事实，按案卷页的同一走法数够 `runSize` 个会话时页会停在的位置，记在运行行上（`expect_at`、
  `expect_kind`、`expect_ref`）。运行从同一游标翻页（案卷页的 `until`）正好走到这里。
- **一次运行的大小**（`wikiMaintenanceRunSessions`），按每个会话最多 `entriesPerSessionMax`（6）条算，让它提议的东西放得进护栏：
  Manual 下取一个会话最多留给 owner 的数（`limits.opsPerSession`）与审阅队列的空位中较小者；Tiered / Automatic 下 space 有
  ≥100 个 active 条目时取它们的 10%（熔断线）；否则 `runSessionsMax`（20）。永不超过 20。

### 19.4 `orbit wiki maintain --space <id> [--model MODEL] [--concurrency N] [--json]`

P11（2026-10-19）删除：这条命令（契约原来的 `maintenance.job.cli.maintain`）是维护会话在 runner 上跑的流水线，连同它用的 runner 门路由
（契约原来的 `maintenance.job.routes`：`…/maintenance/run`、`/changesets`、`/advance`、`/verifications`、`/docs`、`/docs/withdrawals`、`/finish`、
`/check`）一起去掉。同样的步骤、同样的次序（`maintenance.job.run.steps`）由服务端的 `maintain` 作业在 wiki-worker 里跑，见 §27.3：游标在 op
记下之后立刻推进（判据 3 第 4 版），之后核实、锚点或文档失败，运行照样以 failed 收尾、连续失败加一，游标留在推进到的位置；熔断扣下 op
不算失败，游标停在被扣下的案卷之前；没拿到核实结论的 op 也不算失败，留给下一次运行接手——起因是 2026-09-30 与 10-01 的运行因 89 个 op 里
1 个、79 个里 4 个没结论而整次失败，游标不动，下一次重读同一批案卷、按同样的比例再失败。

运行报告（`WikiMaintenanceReport`）：会话、案卷、跳过、离题数，条目（抽到 / 保留 / 丢弃 / 锚点在库外 / principle），
op（提议 / 记下 / 被拒 / 自检丢弃 / 被配额挡住 / 被熔断扣下 / 直接生效 / 等待），核实（本次运行自己的 op；接手的单列为
`verification.adopted {ops, verified, failed}`；没拿到结论、等下一次运行接手的 op——本次运行自己的与接手的合计——单列为
`verification.waitingForNextRun`）、锚点、文档（`docs`，19.6）各自的结果，**token（输入、输出、调用次数，含抽取、核实、文档的节与 plan
修改建议，按请求队列计）**与耗时，失败时 `stoppedAt`，游标在 op 记下后推进过时 `cursorAdvanced: true`，回填的运行多一个 `backfill { reason, unread, heldBack }`（27.3）。`claims` 是只核对声明那一遍（27.3）在本次运行有变化的案卷上的计数：`{ claudeSessions, seen, notes, skipped, overCap, heldOut, shown, narrowed, contradicted, absent, notDurable, unanswered, entries, duplicates }`。`notes` 是会话的 `wiki_note` 数，和 `seen` 分开，否则几条 note 就能盖住 memory 写入归零的告警。`claudeSessions` 是其中 Claude 引擎的 session 数；`seen` 是写入次数，其中 `skipped`、`overCap`、`heldOut` 是跳过、超上限、留出的；`shown` 到 `unanswered` 是每条进案卷的声明的结论；`entries` 是这一遍记下的 op 数；`duplicates` 是从运行开始以来这一遍的 op 被判 duplicate 的条数，包括接手的，从 op 行上读。这一遍的 op 和抽取的 op 一起计入 `ops`，上面的“条目”只算抽取。最多 16,000 字节 JSON，存在运行那一行上，`ops.refused` 单独
成列。判据 3 第 3 版之前的运行报的是 `articles`，不是 `docs`。

### 19.5 `orbit wiki check --space <id> --expect-cursor <token> [--json]`

P11（2026-10-19）删除：它是维护任务的验收命令（契约原来的 `maintenance.job.check`，路由 `GET …/maintenance/check`），没有任务也就没有它。
一次运行怎么结束写在它自己的运行行上（`finishWikiMaintenanceJob`，§27.3 第 10 步）：提交时还有 op 被拒就判失败；游标已推进而后续步骤失败的
运行同样以 failed 收尾、连续失败加一，游标留在推进到的位置（报告的 `cursorAdvanced`），下一次运行不再重读那些会话。

### 19.6 文档跟着变化走：只重写受影响的节，落不进的产出修改建议（判据 3 第 3 版）

JSON 里是 `maintenance.job.docs`；服务端的一半在 `src/apiserver/src/wiki/wiki-docs-affected.ts`，这一步在 wiki-worker 的 `maintain` 作业里跑
（§27.3 第 9 步）；runner 上的 `src/runner-go/wiki_maintain_docs.go` 在 P11 删除。
owner 09-29：agent 往 `docs/` 里写的设计文档，wiki 要主动跟上。

- **受影响的节（条目）**：`docs.reads.affected`（`wikiDocsAffected`，22.12）列出已确认 plan 里已写过的节中，有条目**在该节生成之后**被应用了 op、且条目符合该节
  的来源条件（`docs.affected.fit`：关键词、锚点路径、项目、条目 kind、主题）的节，以及被撤过句（`stale`）的节。按「生成之后」而不按
  「本次运行」算，所以失败过的运行、owner 后来才接受的 op 都不会丢。
- **受影响的节（仓库材料）**：每个节记着生成时的 `repoSha`。运行把节按 sha 分组，每个 sha 一次 `git diff --name-status -M <sha> origin/main`
  （`diff` 仓库操作，只看名字，不读内容），与节引用的文件（设计文档、代码、契约；目录则是其下的文件）对照；动过的，再在两个提交上各读一遍该节从这些文件
  取的材料（章节、符号、文件头与匹配的声明、契约）比较，文字不同才算受影响——只比文件和章节，不重读全仓库。名字按那个 sha 上的路径记
  （`wikiGitChanges`）：改名记在旧路径上，新路径另记一条新增，两端都拿去对照；旧提交上删掉、改名走的文件照样读得到，所以「那时有、现在
  没有」也算受影响。快照（runner 的 checkout）里没有那个 sha 的，其节算受影响。
- **引用的文件没了**：节引用的文件在 origin/main 上被删、或改名走了，运行把这些路径交给撤句（`docs.withdrawal.paths`，
  22.12），改名交的是旧路径（`{ path: 旧路径, change: renamed, to: 新路径 }`）：经它引用的句子按「锚点失效」撤下（`anchor_missing`，
  记下路径），所在的节标 `stale`，重写时就只取 origin/main 现有的材料。
- **从没写过的节**：space 没有等着或正在跑的生成作业（`build`）时，已确认 plan 里还没写过的节也一并写——生成作业中途失败留下的空缺由此补上。
- **重写**：这些节交给文档构建的写法（22.11、`docs.build.server`），在比较时那一个 origin/main 提交上写；材料指纹没变的节照样跳过、不调模型；
  重写的节带上新的 `repoSha`，仓库脚注带新的 sha。一篇里有节被重写，它的概述节也一并交给写法（指纹决定写不写）。
- **落不进任何一节的新知识**：`docs.reads.affected` 给的 `unplaced`（生成 plan 之后变过、符合不了任何一节、也没有被任何修改建议点名过的条目），加上 origin/main 自
  plan 核对引用那次提交（`plan.repoSha`）以来在 `docs/` 下新增或改名进来的 Markdown 设计文档（不含 `docs/mocks`、`docs/evidence`），且没被
  任何一节、任何一条修改建议引用。每次运行至多产出**一条** plan 修改建议：System model 拿到 plan 的目录、这些新知识（设计文档附标题、章节与开头，
  至多 `rules.proposalItemsMax` = 12 条，设计文档在前），挑出讲同一件事的一组（不相干的不凑在一起，也不建「杂项」篇），用 plan 的行格式回答放进哪一篇（给它加节）或新增哪一篇；运行先在 origin/main 上
  核对它引用的文件、章节、符号、契约，并拿 `docs.reads.affected` 给的 `topics`（本 space 的主题，检查闸认的就是这些）核对新节会话条件里的主题——不在其中的
  和检查闸一样报，附上主题简表（21.3）——再交服务端的检查闸（`plan.proposals`，在进程里）；
  哪道闸查出问题就带着逐条问题让模型重写，最多
  `rules.proposalRoundsMax` = 3 轮。事实是它放进去的条目（`entry`）和加入设计文档的提交（`commit`，完整 sha）。owner 确认之前 plan 不变；
  没放进这条建议的新知识留给下一次运行。修改建议没过闸不让运行失败，报告里写明原因。
- **报告**：`docs { planVersion, skipped?, repoSha, affected { byEntries, byRepo, stale, unwritten, total }, withdrawn { paths, sentences },
  sections { written, unchanged, failed }, unplaced { designDocs, entries }, proposal: { outcome, id, doc, newDoc, facts, rounds, reason, error } | null,
  tokens { input, output, calls }, seconds, error? }`（`WikiMaintenanceDocsReport`）：这一步自己的模型调用与耗时另算一份，也计在运行的 token 里。`skipped` 为 `no_confirmed_plan`（没有已确认的 plan，什么都不写）或 `catching_up`（space 落后时建出的运行，文档留给追平后的第一次运行，
  19.8）；`no_server_support` 不再给出——P11 之前 runner 的运行对还没有 22.12 那条路由的老服务端这样报，存着的报告照旧留着它。

### 19.7 死在基础设施上的任务不再挡住维护（`maintenance.job.recovery`，迁移 `0356_wiki_maintenance_run_attempts`）

起因（10-01 至 10-02 线上）：维护任务的会话在 runner 重启时被 reaper 判 `runner offline`，任务停在 OPEN、没有活会话；
触发器把任何 OPEN 任务都当作「运行中」，四个多小时没建新维护。调度器为什么没重派：reaper 对开了 autoRunWhenReady 的任务
不挂会话重试，让给调度器；而调度器的三条自动扫描各要一样维护任务没有的东西——依赖边（`AUTO_RUN_READY_SQL`）、所属项目
（`PROJECT_INDEPENDENT_READY_SQL`）、未到期的 `runAt`（`SCHEDULED_DUE_SQL`，首次派发已把它消费成 NULL）；`rearmEndedAutoRuns`
只认 `dep:` 回执，维护任务唯一的回执是 `sched:<task>:0`。于是谁也不会再启动它。

- **失败类别**（`failureKinds`）：`infra`——平台的失败，照 `maintenance.job.server.failureKinds`（§27.4）：runner 不在或太旧、读取 / 快照 /
  请求过了等待、worker 崩溃、数据库在运行底下出的故障；`content`——其余：读到的内容、模型的回答、被服务端拒的 op。运行结束时没说是谁的
  失败的，按 error 的字样判：runner offline、runtime not initialized、服务端 5xx 或连不上、磁盘满（`No space left on device`）、端点过载算
  `infra`，其余算 `content`。
- **死任务、重跑、关单、孤儿运行行、会话内等待**（契约原来的 `deadTask`、`who`、`rerun`、`close`、`orphan`、`inSession`，以及
  `rules.rerunAfterMinutes`、`rerunsMax`、`serverWaitMinutes`）在 P11 删除：它们管的是 runner 路径上维护任务的死活。服务端的运行死在平台上时
  不结束，作业按退避重试（§24.4、§27.4）；worker 停机时作业交还、不计次（§24.3）；到了重试上限，作业连同它的运行行在同一个事务里以
  `failed` / `infra` 收尾（§24.4）。运行行上的 `reruns`、`rerun_at` 是 runner 路径留下的，作为历史保留。
- **多次尝试**（`attempts`）：运行行保留首次开始（`startedAt`，不再改写），另记最后一次开始（`lastStartedAt`）与次数（`attempts`）；
  它的作业每尝试一次算一次（P11 之前是会话内重试和平台重跑）。每次开始清掉上一次尝试说的结局（outcome、endedAt、error、failureKind、opsRefused、report），
  所以运行行说的是最近一次尝试的结局，`endedAt` 不会早于 `startedAt`。迁移 0356 把已经「先结束后开始」的行改成两次尝试，
  首次开始取该任务最早的会话。
- **健康**：读接口带 `lastFailure`（20.1），客户端据此区分平台失败与运行失败。

### 19.8 追赶（`maintenance.job.catchUp`，判据 3 第 4 版，迁移 `0357_wiki_maintenance_catch_up`）

起因（10-02）：游标停在 09-19 00:41，落后约 13 天，积压 1,800–1,970 条，一直不降：每天最多 8 次、失败的也算，每次只处理 20 个会话，
plan 确认后每次运行都重写文档（10-01 10:40 那次 93 分钟里文档占 54 分钟）。owner 06:36Z 选了「开追赶模式」。

- **落后**：游标之后最老的未处理事实早于 `rules.behindHours`（24）小时前（`wikiMaintenanceBehind`）；游标越过所有那么老的事实后即不再落后。
  只在提示到达时按事实读，从不等，不用时钟启动任何东西（硬约束 5）。
- **暂停**：落后时，space 最近 `rules.pauseAfterFailures`（3）次已结束的运行全部失败（failed / truncated，按运行行自己的结局数——作业到了
  重试上限、没来得及说怎么结束的那次（`jobs.retry.limit`）也算），追赶暂停；下一次运行成功即恢复。暂停把每日上限还给当天，运行的结束不建
  任何东西。
- **状态**：触发器建运行时判定并记在运行行上（`catch_up`）：`active`——落后且未暂停；`paused`——落后且暂停；null——不落后。运行的起点
  （context）带 `catchUp`。
- **触发**：运行的结束只在 §27.1 说的那种情况下建下一次——它排了 space 的文章作业，而追赶中建出的运行从不排——所以追赶进行中，下一次运行由
  space 的下一个事实按触发器的规则建（每日上限按下一条、审阅队列的空位）。P11 之前，runner 路径上追赶进行中的运行结束本身就是一个事实；
  服务端的运行从来不是。这个缺口 P11 有意照原样留着（`maintenance.job.catchUp.trigger`）。
- **每日上限**：追赶进行中建出的运行，跑在本地端点上的（`localEndpoint`），或运行失败的（failed / truncated），不计入
  `settings.maintenance.dailyRunLimit`；公网端点上没失败的照计。暂停时或不落后时建出的运行照旧计数，不论结局（`wikiMaintenanceRunsToday`）。
  一次运行的端点要等 worker 开跑时才知道，所以触发器只在当天还有名额时建运行。健康读接口的 `dailyLimitReached` 与此一致。
- **本地端点**（`localEndpoint`）：System model 的地址（`ORBIT_WIKI_MODEL_BASE_URL`）的主机在本机或私有网络：`localhost`、`::1`、
  `host.docker.internal`、回环或私有 IPv4（127.0.0.0/8、10.0.0.0/8、172.16.0.0/12、192.168.0.0/16）、链路本地地址（169.254.0.0/16），或
  `.local`、`.internal`、`.lan` 下的名字（`wiki-worker/wiki-maintain-job.ts` 的 `wikiMaintainEndpointIsLocal`）。其他主机名一律不算，它的运行照计。
  worker 开跑时判定，记在运行行上（`local_endpoint`）。runner 路径（P11 删除）上判的是 space 维护设置钉住的 provider 的 `baseUrl`
  （`wikiMaintenanceProviderIsLocal`）。
- **文档**：space 落后时建出的运行（active 或 paused）整步跳过文档：不写任何一节，也不产出 plan 修改建议（`docs.skipped: catching_up`）。
  不再落后后建出的第一次运行照 19.6 重写追赶期间受影响的节：`byEntries` 从每节自己的 `generatedAt` 算起、`byRepo` 从每节自己的 `repoSha`
  算起，所以推迟的一节都不丢；材料指纹没变的节照旧不重写。

## 20. 健康可见：Wiki 首页的状态行与连续失败的通知（判据 5）

JSON 里是 `maintenance.health`；服务端在 `src/apiserver/src/wiki/wiki-health.ts`（读）与 `wiki-maintenance.ts` 的
`advanceCursor`（通知），用户门在 `wiki/wiki-health.controller.ts`；共享类型与 look 的判定在 `src/shared/src/wikiHealth.ts`；
两端的文案在 web `lib/wikiHealth.ts` 与 OrbitKit `WikiHealthLogic.swift`，由 `src/shared/src/wiki-health.fixture.json` 锁住。
读的是 0315 的 `wiki_cursor` 与 0320 的 `wiki_maintenance_run`（0356 给运行行加了尝试次数与失败类别，见 19.7）。
仓库分档（`docs/wiki-repo-tiers-design.md` §6、§7，2026-11-11）给 `repo` 加了档位四个字段（20.1）、状态行的仓库部分（20.2）和红色原因的通知（20.4）；
读的是 0514、0519 给运行行加的 `repo_tier` / `repo_reason` / `repo_detail` / `repo_checked_at` 和 0519 给游标行加的 `repo_attention_runs`。

### 20.1 读：`GET /api/wiki/spaces/:id/health`

- 只给 space 的 owner（JWT 门）；别的账号的 space 是普通的 404，wiki 没对该账号开放时是 `WIKI_DISABLED`。**只读**：连游标行也不建——
  从没跑过的 space 没有游标行，读作游标在最开头。
- `entries`：space 的 **全部** active 条目数，即状态行的「N entries」。条目列表有自己的上限（200），它的长度不是计数。
- `maintenance`：
  - `enabled`；`lastOkAt`（上次成功）、`lastRunAt`（上次有运行报告，不论结局）；`consecutiveFailures`（连续失败次数，成功即清零）；
  - `backlog`、`oldestPendingAt`、`lagSeconds`：游标之后的事实数（§16.2 的 backlog）、其中最老的一条及其年龄，**读时现算**——
    游标行上存的那份只是上一次运行写下的。只在维护开着时算：关着的 space 读作 0 / null / 0；
  - `dailyLimitReached`：今天（UTC）建出的维护运行已达 `dailyRunLimit`（追赶中不计数的运行除外，19.8），且下一次运行会计数——追赶中、
    且最近一次运行跑在本地端点上时为 false；`held`：§19.2 的 `{reason, at}` 或 null；
  - `running`：已开始、未结束、且它的作业还在 queued / running / waiting 的那次运行 `{sessionId, jobId, startedAt}`，或 null：`jobId` 是跑它的
    作业（P9），`sessionId` 为 null；`startedAt` 是它最近一次尝试的开始（作业的这次尝试，不是首次开始）。服务端执行之前 runner 路径的运行
    没有作业，不再算正在跑；
  - `lastRun`：最后结束的那次运行 `{sessionId, jobId, outcome, endedAt}`，或 null——状态行的 View run 按 `jobId` 打开 Activity 里这次运行的
    那一行（§24.8，P9）；`sessionId` 只有服务端执行之前 runner 路径的运行才有，View run 照旧打开它的会话；
  - `lastFailure`：最近一次尝试失败（failed / truncated）的运行里最后结束的那个 `{kind, reason, at, sessionId}`，旁边同样有 `jobId`（P9），
    或 null；`kind` 是 `infra` 或 `content`（19.7），`reason` 是它的 error。客户端据此区分「平台挂了」与「运行本身失败」；本契约版本客户端尚未使用。
  - `look`：状态行画哪一种（20.2）。
- `executor`（P9）：`jobs.executor.read` 的回答（§24.5 的「读」），P11 起对每个账号都是 `{ mode: 'server', serverExecutes: true }`。比它早的控制面
  没有这个字段，客户端当作没这么说：服务端的那部分都不画（§24.5 的「读」）。
- `systemModel`（P9）：§23.5 读到的 System model 状态（`{ state, model, since, checkedAt, workerSeenAt }`，不含地址和 key），在 `serverExecutes`
  为真时读——P11 起总是如此；把账号留在 runner 上的控制面给 null，那时模型不归这个账号管。状态行的服务端原因就从它和 `repo` 说出来。
- `repo`（`maintenance.health.repo`，键的顺序就是契约的顺序）：
  - `look`、`workspace`、`runner`、`pending`：§26.6 原有的四个，分档之前的客户端照旧只读 `look`；
  - `tier`：最近一次做过探测的维护运行（进行中或已结束，取它最近一次尝试）读到的档位（`repoOps.tiers`：`git` / `folder` / `sessions` /
    `wrong_repository`），即运行行的 `repo_tier`；还没有运行探测过时为 null；
  - `reason`：它读得比 git 少的原因（`repoOps.reasons`，运行行的 `repo_reason`）；`git` 和 `folder` 时为 null；
  - `detail`：这个原因的一句英文（`wikiRepoDetail`，如 `~/work/app was not found on MacBook`），家目录写成 `~`，按失败文字的规则脱敏
    （owner 的环境变量值也遮掉），由运行写在 `repo_detail` 上；`folder` 时写这个目录是什么（`~/work/app is not a git checkout`；没有 origin 的 git checkout 写 `~/work/app has no origin remote, so it is read as a folder`）；`git` 时为 null。
    0519 之前的运行没有这一列，按 reason 现说。旧 runner 把非 git 目录答成 `not_git` 时，这一句是 `Upgrade the runner to read folders`；
  - `checkedAt`：那次运行的探测时间（`repo_checked_at`），没有就取它最近一次尝试的开始；`tier` 为 null 时也为 null。
  比分档早的控制面没有后四个字段，客户端当作没说，不画仓库部分。

### 20.2 四种样子（另加「正在跑」）

按 `looks` 的顺序，第一个成立的就是（`wikiMaintenanceLook`）：

| look | 条件 | 状态行（效果图 11 ②、12 ④） |
|---|---|---|
| `off` | 维护关着 | `Maintenance off · Set up`（Set up 进 Wiki 设置） |
| `failing`（红） | `consecutiveFailures > 0` | `● Maintenance failed 3 times · last success 2d ago · 57 to catch up · View run` |
| `running` | `running` 不为空 | `Maintaining now · started 4m ago · 24 to catch up` |
| `behind`（琥珀） | 最老的事实超过 `maintenance.rules.maxPendingAgeHours`（24） | `● Maintenance behind · 43 to catch up, oldest 26h · last run 1d ago · daily limit reached` |
| `ok` | 以上都不成立 | `Maintained 2h ago ✓ · 6 to catch up` |

- 效果图没画、这次补的写法：失败 1 次写 `Maintenance failed`（2 次起写 `… N times`）；从没成功过就不写 `last success`；运行没报出会话
  就不给 View run；开着但还没成功过一次写 `Maintenance on · N to catch up`；滞后原因除了 `daily limit reached`，Manual 下审阅队列满时写
  `review queue full`。
- 时间：`just now` / `4m ago` / `2h ago` / `1d ago` / `3w ago`；滞后量三天以内按小时（`26h`，对着 24 小时的线读），之后按天（`14d`）。
- web 各宽度与 iOS 同一句话：entries（全量、千分位）· 锚点 · 维护部分；web 桌面在 entries 后多一个审阅数（手机由琥珀横幅说）。
- **仓库部分**（`maintenance.health.client`，设计 `docs/wiki-repo-tiers-design.md` §7.2）：维护开着时接在维护部分后面，web、iOS、Android 同样的字、
  同样的几段，由 `src/shared/src/wiki-health.fixture.json` 锁住（宽屏 `parts` / `text`，窄屏 `narrowParts` / `narrowText`，手机的 `line`）：

  | `repo.tier` | 宽屏 | 窄屏（手机、iOS、Android） | 颜色 | 链接 |
  |---|---|---|---|---|
  | `git`、null | 无 | 无 | — | — |
  | `folder` | `Reading the folder, not git` | `Reading the folder` | 灰 | 进 Settings；提示 `Commit anchors are not checked: <detail>.` |
  | `sessions` | `Code checks paused: <detail>` | `Code checks paused` | 琥珀点；`reason` 是红色原因（20.4 的 `reasons`）时红点 | `Fix in Settings` |
  | `wrong_repository` | `<detail>` | `Wrong folder` | 红点 | `Fix in Settings` |

- 读不到仓库不是运行失败（§27.3 第 1 步）：这样的运行照样 `succeeded`、backlog 照样下降，`look` 不会因为仓库变成 `failing`，原因只在仓库部分说。
- **Activity 的 Runs 卡**（`maintenance.health.repoRunTier`）：每个维护运行带一个档位标记，读 `jobs.read` 的 `job.repo {tier, reason, detail}`
  （运行行的三列；别的作业和探测之前为 null）：`git`、`folder` 或 `sessions only`（`wrong_repository` 也写这个），后者再跟 detail，琥珀，
  红色原因时红；由 `src/shared/src/wiki-server-execution.fixture.json` 的 `runs.tiers` 锁住。

### 20.3 连续失败 3 次通知 owner 一次

- 运行报告失败（运行的结束带 failed，`finishWikiMaintenanceJob`；P11 之前也有游标路由的 failed / truncated 和 finish 路由的 failed）时，计数是游标行上的**一条** `UPDATE … RETURNING`：
  加一并读回新值。并发上报时每个报告读回各自的数，只有读回恰好 `notify.afterFailures`（3）的那一次推送——同一轮第 4、5 次不再推。
- 推送走 `PushService.notifyWikiMaintenanceFailing`：标题 `Wiki maintenance failed 3 times`，正文是 space 标题、「成功之前 wiki 收不到新
  东西」和最后一次错误的第一行；kind `wiki-maintenance-failing`，thread `wiki-<space>`，不改角标。在语句之后、任何事务之外发，尽力而为：
  手机没响，失败照样记下。
- 成功的运行把计数清零（§16.4），下一轮连续失败到它自己的第 3 次再推一次。
- **memory 写入归零（`maintenance.health.notifyNoNotes`）**：Claude 的 memory 可能不再走事件流，这时运行照样成功，只是看不到写入（设计 §8）。最近连续 3 次结束的运行（不论结局）都读过至少 20 个 Claude session（`report.claims.claudeSessions`），`report.claims.seen` 都是 0，就在让连续次数恰好到 3 的那次运行结束时通知 owner 一次，走 `PushService.notifyWikiMemoryWritesQuiet`，kind 和 thread 同上，所以各端打开的是同一个 space。尽力而为，不会让运行失败。中间有一次不满足就断开，下一轮到它自己的第 3 次再推一次。没有 `claims` 的旧报告不算。

### 20.4 红色的仓库原因连续 3 次通知 owner 一次（`maintenance.health.notifyRepository`）

- 红色原因：`wrong_repository`、`root_mismatch`、`path_overlap`（别的仓库的目录）和 `fetch_refused`（远端拒绝了凭据）——要 owner 去修，
  而运行不靠仓库照样成功，连续失败的计数（20.3）永远数不到它。
- 计数在游标行的 `repo_attention_runs`（迁移 0519），每次由事实或 owner 建的维护运行结束时（`finishWikiMaintenanceJob` →
  `WikiMaintenance.noteRepoAttention`）：`repo_reason` 是红色原因的加一；读到了仓库的（`repo_tier` 为 `git` 或 `folder`）清零；其余的
  （没探测、或原因不是红色的）不动。回填不计。
- 加一是游标行上的一条 `UPDATE … RETURNING`，只有读回恰好 `afterRuns`（3）的那一次运行结束发推送，并发结束的只有一个读到这个数。
  推送走 `PushService.notifyWikiRepositoryAttention`：标题 `Wiki code checks paused for <runs> runs`，正文 `<space>: <repo_detail>. Fix it in the wiki's Settings.`，
  kind 与 thread 同 20.3（`wiki-maintenance-failing`、`wiki-<space>`）。在语句之后、任何事务之外发，尽力而为，不会让运行失败。
- 只有推送：Following 的 Needs attention 只列 watch，wiki 的告警今天在那里没有一行（设计 §6 原先写的那一条没有做，见设计顶部的修订）。
- 读到一次仓库就清零，下一轮到它自己的第 3 次再推一次。

## 21. Wiki plan：先有 plan，owner 确认后才写文档（判据 11）

JSON 里是 `plan`；迁移 `0325_wiki_plan`；服务端在 `src/apiserver/src/wiki/wiki-plan.ts`（检查闸、版本、修改建议、`requireConfirmedPlan`），
user 门在 `wiki/wiki-plan.controller.ts`；共享类型在 `src/shared/src/wikiPlan.ts`，OrbitKit 在 `Models/WikiPlan.swift`。起草、修订与生成是
wiki-worker 的作业（21.7、21.10），按 plan 写文档和客户端各有自己的任务，照本节写。runner 门的 plan 路由（`runner-api/runner-wiki-plan.controller.ts`）、
runner-go 的 `wiki_plan.go` 与 `orbit wiki plan draft / revise / check` 在 P11 删除。

### 21.1 四张表与版本

- `wiki_plan` 一行是 plan 的**一个版本**：版本号（每个 space 从 1 数起）、状态、谁做的（`origin`：`maintenance` 是服务端 plan 作业起草的
  整份草稿（`plan.jobs.server`；P11 之前也可以是维护会话的起草作业），`owner` 是 owner 的编辑或接受的修改建议）、修订的哪一版（`base_version`）、
  大类（JSON）、声明的「需新增」字段、这一版被要求的篇数范围、检查闸报告、起草作业在快照上核对仓库引用的结果与对应的 sha、谁在何时确认。
- `wiki_plan_doc` 一行一篇：大类、slug、标题、读者带着的问题、写给谁、含与不含（不含的归到哪篇）、预计篇幅、是否受保护。
- `wiki_plan_section` 一行一节：顺序、在本篇内稳定的 `key`、标题、类别、讲什么、篇幅、材料来源条件。
- `wiki_plan_proposal` 一行一条修改建议：理由、改动内容、由哪些事实引起、状态与 owner 的回答。
- 状态：`draft`（过了闸、等 owner）、`confirmed`（owner 确认的、文档据以写的那一版）、`superseded`（被更新的草稿或新的确认取代，
  原样留作历史）。每个 space 至多一个草稿、至多一个已确认版本（两个部分唯一索引）。
- **已确认的版本不再改动**：篇和节只插入；起草、编辑、接受建议都产生新版本，在 space 行的锁（`FOR NO KEY UPDATE`）下一个事务写完。
  一个版本唯一会被更新的是它自己那一行 `wiki_plan` 的状态（被确认、被取代）。所以 owner 确认的那一版，就是文档据以写的那一版，一字不差。
- 草稿和编辑都要写明它建在哪一版上（`baseVersion`，首个草稿为 null），而且必须是当前最新的未取代版本（有草稿就是草稿，否则是已确认版）；
  否则 `WIKI_PLAN_STALE`（409），什么都不写——同一份草稿带着存下它的幂等键再落一次除外（见 21.6），作业重放时走回的前几轮也除外：它们按它自己存下的草稿修订过的版本过闸。接受建议建在它找到的最新版本上，
  写入期间 plan 变了也同样 409。

### 21.2 plan 的形状（`plan.schema`）

- 草稿是 `{ categories, docs, newFields? }`，两个都是列表：文档用大类的 `key` 指明所属大类，大类和文档都按目录顺序排。
- 大类：`key`（slug）、`title`、`question`、`forAgents`（给 agent 的开发约定单列一类，判据 11）。
- 文档：`category`、`slug`、`title`、`question`、`audience`、`scopeIn`、`scopeOut: [{ text, docs: [slug] }]`、`length: { min, max }`、
  `protected`、`sections`；`audience`、`scopeIn`、`sections` 不能为空。
- 节：`key`（可省，服务端给：沿用上一版同标题那节的 key，否则下一个 `s<n>`）、`title`、`kind`（十类闭集：overview、concepts、flow、
  interface、data、ops、pitfalls、decisions、conventions、other）、`covers`、`length`、`sources`。
- `sources`：`docs: [{ path, section }]`（设计文档章节）、`code: [{ path, symbols }]`（代码文件与符号）、`contracts: [{ path }]`、
  `sessions`（会话条件，或 null）：`projects`（按 id 或完整标题）、`since` / `until`（`YYYY-MM-DD` 或 null）、`keywords`、`anchorPaths`、
  `entryKinds`、`topics`（本 space 的主题 slug）、`evidence`（要找什么样的原话）。
- **需新增的字段**：schema 没有的字段一律拒。模型真需要新字段时，在 `newFields` 里声明 `{ at, name, why }`（`at` 是 category、doc 或
  section），值放进该对象的 `extra` 里、按名字存，和 schema 自己的字段分开；检查闸报告的 `needsNewFields` 列出来给 owner 看。声明的名字
  已是 schema 字段的拒，`extra` 里没声明的名字也拒。owner 的编辑和修改建议只能用所改版本已声明的字段。

### 21.3 检查闸（`plan.gate`）

四项，按顺序跑，全部跑完一起回答，不在第一个错误处停：

| check | 查什么 |
|---|---|
| `schema` | 每个字段都在 schema 里（或已声明为需新增），类型对、长度在 `rules` 内；节的类别在闭集里；大类 key、文档 slug、同篇的节 key 不重复 |
| `docCount` | 一个 plan 至多 `docsCeiling`（200）篇。目标范围（请求没写 `target` 时是 `rules.docsMin`–`rules.docsMax`，20–35，写了就按它）是起草作业的要求，owner 可以把范围外的草稿确认下来；对版本的改动（修改建议）不能让它比原来更远 |
| `protected` | 被修订版本里受保护的篇，在新版本里原样保留：slug、大类、字段、各节及其顺序都不变（节的 key 不算）；只有 owner 能把一篇设为受保护，草稿或建议自己设的拒。owner 自己的编辑不查这一项 |
| `references` | 会话条件里的项目是 owner 的（按 id，或只有一个项目叫这个名字的完整标题）、主题是本 space 的、条目 kind 在闭集里；文档的大类是本 plan 的大类；`scopeOut` 指向的篇是本 plan 的篇；建议的事实是本 space 的条目或 owner 的会话 |

- 不过闸：`WIKI_PLAN_GATE`（422），`errors[]` 逐条给出 `{ check, path, message }`，`path` 从请求根算起
  （草稿是 `plan.docs[3].sections[2].sources.sessions.projects[0]`，编辑是 `doc.…` / `section.…`，建议是 `change.doc.…`）；编辑和建议
  会让整个 plan 变成什么样，关于那份结果的错误按结果 plan 的位置写（`plan.docs[20].protected`）。最多列 `rules.errorsMax`（200）条，
  消息里写总数。什么都不存，起草作业把清单交回模型重做。
- **错误只给写它的人**（`plan.gate.author`，owner 2026-11-02）：草稿的作者是模型，闸的错误交回模型，owner 不读它们；owner 自己的编辑不过闸，错误才回给 owner。
  存下来的版本一定满足 schema，能确认、能生成：起草作业最后一轮还剩的错误由作业自己收口（21.10），不让整份草稿作废。起因：2026-11-02 的两份草稿，
  一份 953 处引用有 4 处读错（行格式的缺口），一份 1,099 处引用全部找到、9 个大类 key 和 31 篇 slug 带着模板标签，都是流水线的缺陷，
  却都以红色的「没过检查」页面交给 owner，而 owner 唯一的门 Redraft 重跑的是同一条流水线。
- **拒绝主题时列出本 space 的主题**（2026-10-10）：会话条件里的主题不是本 space 的，报错是 `"<主题>" is not a topic of this space: `
  后面接本 space 的主题简表，写法和起草作业的材料一样（`wikiPlanTopicsBrief`）：`Existing topics (slug «name» · active entries): wiki «Wiki» · 3; …`，
  按创建先后；space 还没有主题时是「(this space has no topics yet: a session condition names no topic)」。重试的一轮由此知道能写哪些。起因：canary 上维护作业的
  plan 修改建议两次因编造的主题没过闸——10-09 的 54755b7b 第 2、3 轮报的是同样两个编造的主题，10-10 的 3b2bd5f2 第 3 轮报的
  `wiki-maintenance` 是一篇文档的 slug——报错只说「不是本 space 的主题」，模型只能接着猜。
- **报错里的值、枚举值的读法**（`plan.gate.values`）：message 里引用请求给的值，一律写成 JSON 字符串——带双引号，看不见的字符
  （控制字符、格式字符、行与段分隔符、U+0020 以外的空白）写成 `\uXXXX`——让反引号、不可见字符、首尾空白都看得见。起因：10-01 的维护
  运行里，plan 修改建议三轮都没过闸，报错是 ``…entryKinds[0]: `decision` is no kind of entry: one of principle, convention, decision, …``：
  模型把值写成了带反引号的 `` `decision` ``，报错没加引号，读起来像「decision 不是 decision」，模型三轮都没改对。枚举类字段（节的
  kind、会话条件的 entryKinds 与 topics、newFields 的 at、facts 的 kind）校验前去掉首尾空白和包裹整个值的反引号或引号（`` ` `` `"`
  `'` `“”` `‘’` `「」` `『』` `«»`，可以套几层；成对、且里面不再有同样的符号才算包裹）。只去包裹，不做别的宽读：`` `decision` `` 读作
  decision，Decision、decisions、后面跟着零宽空格的 decision 照样拒。首尾的空白是全部 Unicode 空白（含 U+0085）和 U+FEFF（P10，2026-10-08：
  取服务端的闸和 runner 的闸两边修剪集合的并集，任一边接受的值这里都读）。plan 作业自己的闸（21.10）和维护运行对修改建议的检查，读法和写法都一样。
- **仓库引用不在服务端的闸里查**：文件、docs 章节、符号、契约只在 checkout 里有，服务端没有。起草作业在 runner 做出的那份 space 快照上、按某个
  提交核对（`plan.jobs.server.repository`），随草稿报 `repoCheck: { sha, checked, missing: [{ kind, ref, at }] }`（`kind` 为 file / docSection /
  symbol / contract）；服务端原样存在版本上（`repo_sha`、`repo_check`），不评判。owner 的编辑和接受的建议不再核对，带着所改版本的结果走（`plan.gate.repo`）：
  `sha` 不变，`missing` 的每一条跟着它的引用换位置，引用没了它也没了，`checked` 随引用增减。所改版本没有核对过的，这两项为空。
- 过了闸的版本存检查闸报告：`{ checkedAt, checks（各项 passed；owner 编辑时 protected 为 skipped）, docs, target, needsNewFields, notes? }`。
  `notes`（`plan.gate.notes`，至多 `rules.notesMax` 50 条）是起草作业收口时留给 owner 的话：`[{ check, text }]`，`text` 是服务端写好的英文句子，客户端照画在
  它那一项下面。没有就不写这个字段。owner 的编辑和接受的建议照带。找不到的引用和目标外的篇数不进 `notes`：客户端从 `repoCheck.missing` 和 `docs`、`target` 读出来。

### 21.4 修改建议（`plan.proposals`）

- 维护作业遇到落不进 plan 任何一节的新知识，就提一条建议：理由（`reason`）、改动内容（`change: { doc, category? }`：这篇文档应有的样子
  ——按 slug 替换 plan 里的那篇，或者新增一篇；需要新大类时一并给出）、由哪些事实引起（`facts: [{ kind: entry | session | commit, id }]`：
  本 space 的条目、owner 的会话，或者——没有任何一节引用的新设计文档——把它加进 origin/main 的提交，用完整的 40 位 sha；服务端没有
  checkout，只核它的形状，查证是维护作业在 origin/main 上做的）。
- 提建议要求 space 已有确认的 plan（否则 `WIKI_PLAN_UNCONFIRMED`）；建议对着已确认版本过闸（含受保护检查），存为 `pending`。
  **接受之前，plan 的任何版本都不变。**
- owner 拒绝：只结算这条建议（可附 note），plan 不动。owner 接受：把文档放进当前最新版本（替换同 slug 的篇，或插在同大类最后一篇之后），
  **重新过闸**（plan 可能已经变了），过了就产生新草稿（`origin: owner`，记下 `proposal_id`），建议记 `accepted` 与 `resultVersion`，
  二者在一个事务里；没过就 `WIKI_PLAN_GATE`，建议保持 pending。新草稿照常等 owner 确认。
- 已决定的建议再回答：`WIKI_PLAN_STALE`。

### 21.5 守卫：`requireConfirmedPlan`

- `requireConfirmedPlan(db, { ownerId, spaceId })`：返回 space 已确认的版本 `{ id, version, confirmedAt }`，没有就抛
  `WIKI_PLAN_UNCONFIRMED`（409）。只有草稿不算。写文档的入口（判据 9 的任务）在写之前调它，可传入自己持有的事务。

### 21.6 谁能做什么，路由

- **服务端自己起草、提建议**（`plan.who.draft`）：服务端的 plan 作业在进程里起草和修订（`plan.jobs.server`，经 `WikiPlans.submitServerDraft`
  过闸、存为新草稿），服务端的维护运行在进程里提修改建议（`maintenance.job.docs.proposal`）。P11 起哪道门都不收草稿或建议，也不把 plan 的读
  交给会话。P11 之前维护会话在 runner 门上用三条路由（契约原来的 `maintenanceRoutes`，只对本 space 的维护会话开放）：`GET …/plan`（当前已确认
  版本、草稿、待定建议）、`POST …/plan/drafts`（`{ baseVersion, target?, plan, repoCheck, model?, idempotencyKey? }`，过闸存为新草稿）、
  `POST …/plan/proposals`（`{ reason, change, facts }`，过闸存为待定建议）。
- **草稿的幂等键**（`plan.idempotency`，迁移 `0339_wiki_plan_idempotency`）：草稿可以带 `idempotencyKey`（至多 200 字），和变更集的一样
  属于 owner。存下的版本记着键和请求摘要（请求 JSON 按键排序、连同 space id，`request_sha256`），一个键只存一个版本
  （`UNIQUE (owner_id, idempotency_key)`）。同一个键加同样的请求是重放：在读 plan 之前就回答这个键存下的那一版（按它现在的样子），
  带 `replayed: true`，不写、不发事件、不过闸，也不报 `WIKI_PLAN_STALE`；两次同时落下时，第二次在 space 行的锁下找到第一次存的那一版，
  同样作答。同一个键配不同的请求被拒 `WIKI_IDEMPOTENCY_KEY_REUSED`（409），什么都不写。草稿的回答是整版外加 `replayed`，本次存下的为 false。
  owner 的编辑和接受的建议不带键。
- **user 门**：只认 JWT，owner 本人；带会话头的请求（任何角色）一律 `WIKI_OWNER_CHANNEL_ONLY`，读也一样，在读任何东西之前拒。
  别的 owner 的 space、版本、建议一律 404。runner 门没有 plan 的路由，也不做 MCP 工具（硬约束 2）。
  - `GET /api/wiki/spaces/:id/plan`：`{ spaceId, confirmed, draft, proposals, job }`（`job` 见 21.7）；
  - `GET /api/wiki/spaces/:id/plan/versions`：全部版本，新的在前（版本号、状态、来源、修订自哪版、篇数、时间）；
  - `GET /api/wiki/spaces/:id/plan/versions/:version`：某一版全文；会话条件里的项目读作 `{ id, title }`（标题是现在的，项目已删为 null）；
  - `POST /api/wiki/spaces/:id/plan/edits`：`{ baseVersion, docSlug, doc }` 改一整篇（新 slug 即改名），或
    `{ baseVersion, docSlug, sectionKey, section }` 改其中一节，产生新草稿；
  - `POST /api/wiki/spaces/:id/plan/versions/:version/confirm`：确认草稿，原已确认的版本被取代；不是草稿的 `WIKI_PLAN_STALE`；
  - `POST /api/wiki/spaces/:id/plan/versions/:version/build`：对在册版本再要一次生成，见 21.11（P11 起对每个账号开放）；
  - `POST /api/wiki/plan-proposals/:id/decide`：`{ action: accept | reject, note? }`；
  - `POST /api/wiki/spaces/:id/plan/redraft`：`{ instructions? }`，要一份草稿（带修改意见就是修订），见 21.7。
- 每次存下版本、确认、提出或决定建议，事务提交后发一次 `wiki.changed`（只带 space id）。
- plan 不是知识：不进推送块，不能当出处，`wiki_search` / `wiki_get` 不返回它。

### 21.7 plan 的作业：起草、修订与触发（`plan.jobs`）

JSON 里是 `plan.jobs`；迁移 `0338_wiki_plan_job`；服务端在 `src/apiserver/src/wiki/wiki-plan-job.ts`，共享类型在 `src/shared/src/wikiPlan.ts`。

- **作业由 wiki-worker 跑**（`plan.jobs.means`）：起草（`draft`，`wiki_job` 的 `plan_draft`）、修订（`revise`，`plan_revise`，带 owner 的修改意见）
  和生成（`build`，`docs_build`，owner 确认一个版本后按它写全部文档，21.9）都是服务端的作业（21.10、22.13），不建任务、不建会话。P11 之前
  它们是该 space 隐藏的「Wiki maintenance」清单里的任务，由维护会话跑 `orbit wiki plan draft` / `revise` / `orbit wiki docs build`，判据
  `EXECUTABLE` 是 `orbit wiki plan check`（契约原来的 `plan.jobs.task`），P11 随维护会话删除。
- **事实触发，不用时钟**（`triggers`）：`space_created`——新建 space（`POST /api/wiki/spaces`，唯一的调用方；会话的 wiki 工具不建 space）；
  `owner`——owner 在 plan 页要求（`POST /api/wiki/spaces/:id/plan/redraft`，只认 JWT，带会话头一律 `WIKI_OWNER_CHANNEL_ONLY`；
  body 带 `instructions` 就是修订，最多 `rules.instructionsMaxChars` 4000 字，不带就是起草。客户端有两个门：有版本时 Redraft… 必须写字，它读那个版本；
  不读版本的重新起草走 ⋯ 里的 Start over…，确认后发不带 `instructions` 的请求；没有版本时 Redraft… 可以不写字。上一个作业没留下草稿时，输入框带着它的 `instructions`），或者确认一个版本
  （`POST /api/wiki/spaces/:id/plan/versions/:version/confirm`，要的是按它生成文档：`build`），或者对在册版本再要一次生成
  （`POST …/plan/versions/:version/build`，21.11）。`support`——管理员为支持再要一次（`POST /api/admin/wiki/spaces/:id/plan/build`，
  21.11，迁移 0429）。`maintenance`——Automatic space 的维护自己确认了一个版本（`plan.proposals.automatic`），要的是按它生成文档，
  `requested_by_user_id` 为空（迁移 2375）。
- **不重复**：一个 space 至多一个没结束的起草或修订（部分唯一索引）。再次要求时回答已有的那个（`{ created: false, job }`），并重新问它现在能不能建；
  已建出、但它的 wiki_job 已结束或已删除而没说怎么结束的，或是服务端执行之前由任务建出的，先记为失败，不挡后来的要求。生成作业（迁移 0340）：一个 space 至多一个**等着建**的生成
  （`queued` 或 `held`，另一个部分唯一索引）；再次确认时回答它，并把它指向更新的版本；已建出、正在跑的生成不挡——它写它被建时的版本，
  等着的那个写下一个。生成作业从一开始就带着要写的版本（`version`，CHECK 保证非空），失败了也保留。
- **和维护运行错开**（`staggered`）：作业不等维护运行，维护运行也不等它：各是一个 `wiki_job`，worker 一个 space 同时只跑一个作业，按 space
  自己的顺序（`jobs.onePerSpace`、`jobs.priority`）——owner 的作业在 owner 的优先级上，排在后台运行前面。held 的作业等的是 owner 的设置，
  不挡任何运行。P11 之前作业和维护运行共用维护清单、一次一个任务，排队的作业先走。
- **谁来问**（`trigger`）：space 的建立和 owner 的要求要一个作业（上面的「不重复」），owner 改 space 的维护设置时把挂起的、排队的作业再问一遍
  （`resumeWikiPlanJobs`）。不用时钟。P11 之前作业要等维护清单空出来，所以还听任务的变化（`WikiPlanJobFacts` 读 `task.changed`）。
- **没配维护不建**（`held`）：`settings.maintenance.workspaceId` 不是 owner 的 workspace 时是 `no_maintenance_workspace`：起草在维护运行读仓库的
  地方跑。原因和最初那一刻记在作业上（`held_reason` / `held_at`，照 `maintenance.job.held` 在游标上的做法）。owner 改维护设置、或再次要求时
  重新问，能建就建。`maintenance_provider_unusable`（维护钉的 provider 起不来，`wikiMaintenanceProviderProblem`）P11 起不再给出：那是 runner
  路径的原因；这样挂起的作业再被问到时照常建，这个值留给读它的客户端。
- **不算维护运行**（`notAMaintenanceRun`）：不计入 `dailyRunLimit`（`wikiMaintenanceRunsToday` 只数运行行），也不被它挡；维护关着也能跑。
- **作业状态**（`GET …/plan` 的 `job`，先取没结束的，否则取最后结束的，从没有过就是 null）：`queued`（记下了、还没建出：要求一来就建，所以
  只在没建成时停在这里，owner 的下一次要求或改设置再问）、`held`（附 `held: { reason, at }`）、`running`（它的 wiki_job 已建出——在 worker 里
  排队、在跑或在等——带当前第几轮 `attempt` / `attemptsMax`、`startedAt`；生成作业另带 `progress: { docs: { done, total }, current: { slug, title } | null }`，
  plan 页的「Writing documents」读它）、`succeeded`（存下的 `version`；生成作业是它写的已确认版本）、`failed`（拿不出草稿：`error` 是给 owner 读的一句话，见 `plan.jobs.noDraft`，
  加运行报告 `report`；或它的 wiki_job 在说明怎么结束之前就结束了）。2026-11-02 之前结束的作业还带最后一轮的 `errors` 和最后那份 `draft`，`error` 读作 It didn’t pass the plan check.，
  已发布的客户端照旧读它们。作业种类
  `draft | revise | build`。读里的 `waitingFor`、`taskId`、`provider`、`sessionId` 是 runner 路径的：服务端跑的作业都是 null，服务端执行之前
  由任务建出的作业保留它的 `taskId` 与 `sessionId`。2026-10-19 起客户端不再读 `waitingFor`、`taskId`、`provider`；保留了会话的作业，
  它的 View run 打开那次会话。
- **进度、结束与材料**：作业在进程里写——进度（`plan.jobs.progress`：`{ attempt }`，1 到 `rules.attemptsMax`；生成作业是
  `{ docs: { done, total }, current }`）、结束（`plan.jobs.finish`：`{ outcome, version?, errors?, error?, report?, draft?, attempt? }`；成功时
  `version` 必须是这个 wiki_job 存下的本 space 的草稿——生成作业则是 owner 确认过的版本；报告至多 16,000 字节，草稿至多 1,000,000 字节；
  plan 作业只由建它的那个 wiki_job 结束一次，已经结束的保留它先说的结局）、材料（`plan.jobs.materials`：owner 的项目及任务数、会话数；本 space 的
  workspace 近 90 天的会话标题、月份、是否任务会话、所属项目、引擎；条目按 kind 与状态的分布；主题及 active 条目数、最近六条；标题都先脱敏）。
  P11 之前这些是维护会话在 runner 门上的 `GET …/plan/job`、`POST …/plan/job/progress`、`POST …/plan/job/finish`、`GET …/plan/materials`，
  加上验收命令读的 `GET …/plan/check`；它们连同拒绝码 `WIKI_PLAN_NO_JOB`（本会话的任务不是作业、或作业已结束）在 P11 删除。

### 21.8 起草作业怎么跑（`orbit wiki plan draft / revise / check`）

P11（2026-10-19）删除了这三条命令（契约原来的 `plan.jobs.cli`）和 runner 上的起草流水线（`src/runner-go/wiki_plan*.go`）。下面的步骤
（`plan.jobs.run`）是服务端的 plan 作业照做的，细节见 21.10。

- **准备材料**：space 的快照——runner 在维护 workspace 的 checkout 上 fetch 后按仓库默认分支做的，checkout 不是 space 的仓库就判失败：模块结构
  与入口、`docs/` 标题树（不含 `docs/mocks`、`docs/evidence`）、contracts 清单、代码符号索引；再读 plan 材料（`plan.jobs.materials`）：项目、
  会话标题的统计与聚类、条目与主题分布。
- **分四步起草**，每个单元一次 System model 请求（经请求队列，不开 thinking），紧凑行格式：目录骨架 → 按大类补每篇的读者与范围 → 逐篇大纲
  与每节材料来源 → 规则草案。401 让整个队列停下（§25.6）。P11 之前每步是 runner 上一次干净的 Claude Code 调本地模型。
- **检查闸**：先过作业自己的闸——字段与格式、篇数、受保护的篇、引用（文件、docs 章节、符号、契约在快照那个 sha 上都存在；项目、主题
  存在；正文里「→ x.y」「see x.y」指向本 plan 的篇，中文写成的旧版本里的「见 x.y」也照认）、修订时移出的节只能是约定类（`conventions`）——再交服务端的闸（21.3）。
  任一道不过，就把逐条错误交回模型、只重做出错的单元，最多 `rules.attemptsMax`（3）轮；第 3 轮还剩的错误由作业收口（21.10），草稿照样存下。
- **修订**：模型先出新目录（每篇写明由上一版哪些篇组成，以及移到给 agent 的大类的节），只重写合并或新增的篇；只由上一版一篇组成的，
  沿用它的大纲、去掉移出的节。受保护的篇原样带过去。交给模型的上一版的篇（以及重做时交回的那一篇），会话条件里的项目写标题，和起草
  提示里一样，不写要模型照抄的 id；只有标题和别的项目重名、或者材料里的项目清单可能被截断时，才保留 id。
- **结束**：plan 作业以草稿成为的版本结束；拿不出草稿才以失败结束（`plan.jobs.noDraft`、`plan.jobs.finish`、`plan.jobs.server.finish`）。P11 之前是
  `POST …/plan/job/finish`，再由验收命令 `orbit wiki plan check` 读作业：结束且成功、版本还在，才退出 0。
- **门的瞬时故障**：P11 起没有这回事——作业在进程里提交草稿（带草稿的幂等键，21.6），平台的失败按 infra 重试、重放问同样的问题（21.10）。
  P11 之前 runner 经 `Transport.doWiki` 重发读、`progress`、`finish` 和草稿（`wikiRecordsOnce`）。

### 21.9 生成作业：确认后按新版本写文档（`build`，判据 11）

- **谁要的**：owner 确认一个版本（`POST …/plan/versions/:version/confirm`）是一个事实。确认提交之后，服务端据此要一个生成作业（`trigger:
  owner`，`version` 为刚确认的版本），失败了也不影响确认本身；作业照 21.7 建出、held、不计每日次数、维护关着也能跑。
  确认以外，owner 和管理员还可以对在册版本再要一次（21.11），得到的是同一种生成作业。
- **任务**：P11 删除（契约原来的 `plan.jobs.task`：标题 `Wiki documents: <space 标题>`，描述是跑一次 `orbit wiki docs build`，验收命令是
  `orbit wiki plan check`）。生成是 wiki-worker 的 `docs_build` 作业（22.13），不建任务，也没有验收命令。
- **怎么跑**（`plan.jobs.run.build`）：`docs_build` 作业按已确认的 plan 写全部文档（22.11、22.13），每开始写一篇就在 plan 作业上记一次进度
  （`plan.jobs.progress`），最后结束 plan 作业：没有节写失败才是 succeeded，并带 `version` 与报告（`WikiPlanBuildReport`：`planVersion`、
  `repoSha`、`docs { total, written }`、`sections { written, unchanged, failed }`、`tokens`、`seconds`、`model`），否则以失败结束并写明原因。
- **只重写变了的**：材料指纹没变的节跳过，所以小改后重新确认，只重写变了的节。写到一半 plan 又被确认了新版本：旧版本的写入会被
  `WIKI_PLAN_STALE` 拒绝，这次生成以失败结束；等着的那个生成接着写新版本。
- **服务端执行**：P11 起是唯一的路径（P7 到 P10 之间只对执行器开关交给服务端的账号），见 22.13。

### 21.10 服务端起草与修订（服务端执行 P6，`plan.jobs.server`）

JSON 里是 `plan.jobs.server`；迁移 `0404_wiki_plan_server_draft`；实现在 `src/apiserver/src/wiki-worker/`（行格式 `wiki-plan-format.ts`、
快照上的仓库 `wiki-plan-repo.ts`、材料与聚类 `wiki-plan-materials.ts`、提示 `wiki-plan-prompts.ts`、检查闸 `wiki-plan-gate.ts`、作业
`wiki-plan-draft-job.ts`），移植自 `src/runner-go/wiki_plan_*.go`（runner 那份在 P11 删除）；常量是 `src/shared/src/wikiPlan.ts` 的 `WIKI_PLAN_SERVER_JOB`。

- **什么时候走这条路**：总是（P11，2026-10-19）。P6 到 P10 之间只在执行器开关是 `server`、或是 `canary` 且账号在名单内时走（24.5）；
  别的账号的作业照 21.7、21.8 建任务、由维护会话跑。
- **怎么建**：`advanceWikiPlanJob` 起草建 `plan_draft`、修订建 `plan_revise` 的 `wiki_job`（优先级 1，输入 `{ planJobId }`），
  和把 plan 作业记为 `made`（`wiki_plan_job.job_id`）在同一个事务里。要维护 workspace——worker 经它的 runner 读仓库——没有就
  held `no_maintenance_workspace`；不问 provider（不调任何会话的模型）。「同一空间同时只跑一个作业」加上请求队列，保证模型不会被一个 space 的
  两个作业同时调。不建任务、不建会话。建 space 和 owner 的要求都是 owner 发起的，所以作业的每个
  请求都排在后台维护前面（`jobs.priority`）。
- **调用**：每次调用是模型请求队列里的一个请求。step 是 `plan_skeleton` / `plan_details` / `plan_outline` / `plan_rules` /
  `plan_revise_catalogue` / `plan_revise_doc` / `plan_redo_doc`，都是 `plan_*`：等待至多 20 分钟，一次调用至多 60 分钟（25.5）。unit 是
  `a<轮次>/<单元名，照 runner 流水线的叫法>@<这次调用 sha256 的前 12 位>`，所以重放碰到的是已经发出的那个请求，问题变了就是新请求。max_tokens 32,000，
  system prompt 照 P11 之前 runner 的逐字，一条 user 消息；已收到的部分随调用写进请求的 `partial`。回答读不成行格式的，把格式要求再说一遍重问，
  一个单元至多 3 次；一个作业同时至多 4 个请求在途（P11 之前 runner `--concurrency` 的默认值）。
- **分几步**：同 21.8。起草先出目录骨架，篇数不在范围内时带着篇数重问，至多两次，仍不对的交给检查闸；再按大类并行补每篇的读者与范围，
  逐篇并行出大纲与每节来源，规则草案和它们同时问。修订先出新目录，只重写合并或新增的篇，受保护的篇原样带过去。
- **材料**：作业第一次运行时读一次，存在 plan 作业上（`wiki_plan_job.materials`）：space 快照的 sha——runner 能取时先要一份新快照（至多等
  300 秒），否则用 space 已有的快照，都没有就按 infra 等——plan 材料（`plan.jobs.materials`，`wikiPlanMaterials`）、读材料的日期，以及快照
  不带的原文：概览的几篇文档和 `schema.prisma`，经 runner 的 read 在该 sha 上读（至多等 300 秒）。重放读回它们，问模型的还是那些问题；
  快照在作业下面换了（别的作业取了更新的快照），就在新快照上从头起草。
- **材料上限**（字符，沿用 runner 流水线的数）：出目录读概览 14,000、模块结构 32,000、docs 标题树 45,000；按大类补细节读 10,000 / 26,000 /
  30,000；逐篇出大纲读概览 8,000，代码符号摘录 16,000 字节。会话标题照旧按 TF-IDF k-means 聚类，每算 20 毫秒让出一次事件循环。
- **仓库**：都在作业那个 sha 的快照索引上读：文件和大小（模块结构、`hasPath`）、每篇文档的标题（标题树、
  `hasDocSection`）、每个源文件的符号（代码摘录、`hasSymbol`；什么算源文件、列它的什么见 §26.10，八种语言）、契约的顶层键（契约清单）。索引里没有的符号，在文件原文里
  找这个词——原文在这一轮过闸之前按该 sha 读，读的是**整个文件**（`repoOps.read`，owner 2026-10-08）。索引只记对象的键：JSON 是数组或空对象的
  契约读作「非 JSON」（P11 之前这是和 runner 在 checkout 里读的仅剩的一处可能不同）；原文本身不再有窗口。空间的 runner 只声明了 `wiki-repo-op/v1` 时仍是旧窗口，
  写明的缺失会说明这一点（§26.5）。
- **检查闸**：先过作业自己的闸——21.8 的本地检查，错误文案逐字相同，文件、docs 章节、符号、契约都在快照上查——再过服务端的闸（21.3）：
  作业在进程内提交（`WikiPlans.submitServerDraft`），带草稿的幂等键，`repoCheck` 是快照的 sha 和作业的闸查到的结果，所以服务端的闸
  现在也查得了仓库。两道闸查出的错误，连同可用的章节标题和符号，按单元交回模型重做，一共至多 `rules.attemptsMax`（3）轮。
- **key 和 slug 由代码定形**（`plan.jobs.server.names`）：大类 key 和文档 slug 是标识，不是模型的话，写法不算草稿的错，不占轮次。采用目录时（`wikiPlanAdoptCatalogue`）
  先去掉模板标签（`<slug: storage>` 读作 storage），再写成小写字母和数字、单连字符相连，至多 64 字符（`wikiPlanIdentifier`）；什么都不剩的，大类用序号 `c<n>`，文档用标题，
  标题也不剩就用标题摘要 `doc-<8 位十六进制>`，所以同一个回答下一轮还是同一个名字，已写的内容不丢；重复的接 `-2`、`-3`。改了多少记进运行日志：模型总要人改，是提示词该看了。
- **收口**（`plan.jobs.server.settle`，`wikiPlanSettle`）：第 3 轮还剩错误时，作业把这一轮的草稿做成能存的样子，不替 owner 做决定：
  - 仓库引用（文件、docs 章节、符号、契约）留在节上，照受保护的篇的做法记进 `repoCheck.missing`，页面标出来；生成时按当时的提交再找一次，仍找不到就跳过这条来源（22.11）；
  - 不能入库的值去掉，其余保留：不是本账号的项目、不是本 space 的主题、不存在的条目 kind 从会话条件里去掉，记一条 note；不在闭集里的节类型改成 `other`，记一条 note；服务端的闸在最后一轮报的同样处理，再交一次；
  - 目标外的篇数照存，由 owner 决定确认还是 Redraft；没有给 agent 的大类，记一条 note；
  - 受保护的篇由代码按原样带回，连同它的大类和它的 `scopeOut` 指向的篇；不能成立的移动撤销，节留在原处，记 note；
  - 始终没写出大纲的篇不进草稿，记 note；
  - 其余字段放回 `rules` 之内：文字截断，必填的文字用目录卡片的内容或默认值补，长度从各节长度算；指向不存在的篇的「see x.y」留在文字里，`scopeOut` 只留下本 plan 的篇。
  不设质量下限：找不到多少引用都照存，数字摆给 owner 看。一节的来源全部找不到时，生成照样动笔，写出来的句子没有出处，由 Needs review 标出来。
- **拿不出草稿才算失败**（`plan.jobs.noDraft`，`WIKI_PLAN_NO_DRAFT`）：目录读不出来、一篇都没写成、平台到了重试上限、plan 在作业期间被改了、以及收口之后服务端的闸仍然拒绝（这是缺陷）。
  `error` 只是一句给 owner 读的话，字段路径和模型的话一律不进去，细节在运行日志和 `wiki_job` 上。Redraft 是 owner 的下一步。
- **作者**：存下的版本记跑出它的 `wiki_job`（`wiki_plan.author_job_id`，读出来是 `authorJobId`），服务端执行之前会话起草的版本记会话；来源 `maintenance`，
  模型名是 System model 的。
- **进度与结束**：plan 作业照 21.7 记进度——第一次运行记 `started_at`，每轮记 `attempt`，plan 页读的就是这些；`wiki_job` 自己的进度是
  `{ planJobId, attempt, step }`。运行照 21.7 的规则结束 plan 作业（`WikiPlans.finishServerJob`）：成功时带上这个作业存下的本 space 的版本，
  失败时带一句给 owner 读的原因（`plan.jobs.noDraft`）和报告，细节写进运行日志；`wiki_job` 以 `{ kind, planJobId, outcome, version, error, plan }` 结束。平台的
  失败——请求等待超限、space 的 runner 不在——不算草稿的失败：`wiki_job` 重试（24.4），plan 作业保持 running；worker 停机也不算，
  `wiki_job` 交还、不计次（24.3），plan 作业同样保持 running。`wiki_job`
  结束了而 plan 作业没结束的，留到 space 下一次要作业时记为失败（21.7「不重复」），到了重试上限就和 `wiki_job` 一起结束（24.4）。
- **runner 门**：P11 删除起草用的全部路由（`GET …/plan/job`、`POST …/plan/job/progress`、`POST …/plan/job/finish`、`GET …/plan/materials`、
  `POST …/plan/drafts`），以及维护运行读 plan 的 `GET …/plan`、提建议的 `POST …/plan/proposals`、验收命令的 `GET …/plan/check`。P6 到 P10
  之间，它们对服务端执行的账号回 `WIKI_SERVER_EXECUTES`（409），会话里的 `orbit wiki plan draft` 或 `revise` 在第一次调用时就停下，没问过任何模型。
- **迁移 0404**：加 `wiki_plan.author_job_id`，`wiki_plan_author_chk` 改为维护来源的版本恰好记会话或作业之一；加 `wiki_plan_job.materials`；
  `wiki_plan_job_made_chk` 改为 made / ended 时恰好有一个来源（任务或作业），与文档构建的 0405（P7）逐字相同，谁先跑另一条就什么也不做。
- **冻结的答案**：`src/shared/src/wiki-plan.fixture.json` 存着 runner 的流水线在 P11 之前给出的答案——由它的 Go 测试从一个真实的 checkout
  按 runner 的方式读出写下，此后冻结——`src/apiserver/src/wiki-worker/wiki-plan-golden.spec.ts` 让服务端的实现对上它：行格式读回、引用、材料、
  每一步的 prompt、每一轮的草稿、检查闸的错误和仓库检查。

### 21.11 再要一次生成：按在册版本补写文档（`plan.jobs.rebuild`，owner 2026-10-17 定）

JSON 里是 `plan.jobs.rebuild`、`plan.routes.build` 和 `plan.jobs.triggers.support`；迁移 `0429_wiki_plan_job_support_trigger`；服务端在
`wiki/wiki-plan.ts`（`WikiPlans.requestBuild`、`requestBuildForSupport`、`supportSpaces`）与 `wiki/wiki-plan-job.ts`（`requestWikiPlanRebuild`），
user 门在 `wiki/wiki-plan.controller.ts`，管理区的两条在 `wiki/wiki-admin.controller.ts`；共享类型在 `src/shared/src/wikiPlan.ts`
（`WIKI_PLAN_REBUILD`、`WikiPlanBuildResult`、`WikiSupportSpaces`）。pg spec 是 `wiki/wiki-plan-rebuild.pg.spec.ts`（两道门、拒绝、幂等、
每日上限、审计）和 `wiki-worker/wiki-docs-build-job.pg.spec.ts` 第 13 例（失败的生成再要一次后，worker 用 System model 写出文档）。

**起因**（P10，2026-10-16）

服务端执行的 cbai 空间，owner 确认 v1（34 篇）后，唯一一次生成以 failed / infra 结束：`REPO_OP_FAILED`，维护 workspace 的目录不是
git checkout，10 次尝试用完（§24.4）。仓库修好以后的三次维护都在追赶期，按 19.8 整步跳过文档；追平以后空间没有新事实，触发器不再建运行
——0/34 篇。生成只由确认来要（21.9），确认只收草稿（再确认在册版本是 `WIKI_PLAN_STALE`）；控制器没有别的路由能要生成，客户端的失败
卡片只说「Wiki maintenance writes what’s left on its next run」。任何人都没有入口再要一次。

**两道门**

| 门 | 路由 | 谁 |
|---|---|---|
| owner | `POST /api/wiki/spaces/:id/plan/versions/:version/build`，没有 body（给了也只能是 `{}`） | space 的 owner 本人：JWT、`WikiRolloutGuard`，个人访问令牌不行（`OWNER_INTERACTIVE`，plan 的每条路由都是）；带会话头一律 `WIKI_OWNER_CHANNEL_ONLY`，在读任何东西之前拒；View as 的令牌是 `IMPERSONATION_READ_ONLY`；别的 owner 的 space 和版本是普通的 404 |
| 运营侧 | `POST /api/admin/wiki/spaces/:id/plan/build`，body `{ reason }` | 登录的管理员（`AdminRoleGuard`）：个人访问令牌不行（`PatForbidden('ADMIN')`），View as 的令牌也不行（`IMPERSONATION_FORBIDDEN`）；member 是 403 |

管理区另有一条读：`GET /api/admin/wiki/users/:id/spaces`，给管理员挑空间用（见下）。

**对每个账号开放**（`plan.jobs.rebuild.when`）

- owner 随时可以对在册版本再要一次：P11（2026-10-19）起服务端执行每个账号的 wiki。
- 客户端只在 `serverExecutes` 为真时画 owner 的动作（§24.5 的「读」）——P11 起的服务端总是这么说。
- P11 之前只在服务端执行时开放：执行器开关没把账号交给服务端（`runner`，或 `canary` 名单外）时，两道门都回 409 `WIKI_RUNNER_EXECUTES`、
  什么都不写，runner 路径上的生成只由确认来要（21.9）。这个拒绝码随 runner 路径在 P11 删除。

**要的是哪一版**

- owner 门的 `:version` 必须是 space 在册（confirmed）的那一版：
  - 没有这一版：404；
  - space 没有在册的版本：`WIKI_PLAN_UNCONFIRMED`；
  - 这一版是草稿或已被取代：`WIKI_PLAN_STALE`，消息说在册的是哪一版，或者说草稿要先确认。

  所以停在旧版本页面上按，要不出别的版本的生成。
- 运营侧不带版本，总是在册的那一版；没有就是 `WIKI_PLAN_UNCONFIRMED`。

**建什么**

和确认要的生成是同一种作业（21.7 的 `build`）：`trigger` 是 `owner` 或 `support`，`version` 为在册版本，`requested_by_user_id` 为提出的人。
照 22.13 建成 `docs_build` wiki_job：

- 优先级 1（`jobs.priority`），排在后台维护和文章之前；
- 不建任务，不建会话，不占 runner 槽位；
- space 的维护没有 workspace 时，照样 held `no_maintenance_workspace`；
- 维护关着也能跑（`notAMaintenanceRun`）。

构建照 22.13 写：写出没写过的节，重写材料指纹变了的节和被撤过句（`stale_at`）的节，指纹没变的节原样不动、不问模型（22.5）。
所以全部写完以后再要一次，花的只是一次快照和原文缓存里的读取。

**幂等**（`plan.jobs.rebuild.idempotent`）

在 space 行的锁（`FOR NO KEY UPDATE`，确认和编辑取的同一把）下先查后建：

- **先收尾**：made 的生成，它的任务或 wiki_job 已经结束而没有说怎么结束的，照 21.7 先记为失败，不挡这一次。
- **有就答它**：在册版本有一个没结束的生成——`queued`、`held`，或 `made` 而它的 wiki_job 还在 queued / running / waiting——就答它
  （`created: false`）。held 的那个再问一次现在能不能建：owner 刚配好 workspace 的，这一下就建出来。
- **还有等着的**：space 有一个等着建的生成（queued 或 held，一个 space 至多一个）、指向更早的版本时，把它指向在册版本、答它，和确认的请求一样。
- **没有就建**：记下一个新的生成并立即推进（`created: true`）。

两次同时到达，锁保证只建一个、两次答同一个。确认的请求不取这把锁：它在这期间记下等着的生成时，这边的插入撞上部分唯一索引（P2002），
整个事务回滚，再问一次就答它。和确认的区别：确认碰上一个在跑的旧版本生成，会再排一个等着的（21.7「不重复」）；这里碰上的是在册版本
自己在跑的生成，答的就是它。

**限流与 `dailyRunLimit`**

生成不是维护运行（`notAMaintenanceRun` 照旧）：不计入 `settings.maintenance.dailyRunLimit`，也不被它挡。依据：

- owner 2026-09-29 定，owner 的起草和确认要的生成不计每日次数；
- 每日上限保护的是审阅队列（设计 §2.3），生成不提议 op；
- 服务端这条路上，`wikiMaintenanceRunsToday` 只数运行行，生成没有运行行。

限住它的是：

- 一个空间至多一个在路上的生成（上面的幂等）；
- 同一空间同时只跑一个作业（§24.2）；
- 部署的全局并发 `ORBIT_WIKI_MODEL_CONCURRENCY`，以及每作业 4 个在途请求（§25.2）。

**失败**

照 docs_build（§24.4、22.13）：

- **平台的失败**（runner 不在或读不到仓库、请求等待超限、worker 崩溃）：infra 退避重试，第 10 次以 `failed` / `infra` 结束；
- **worker 停机**：交还，不计次；
- **有节没写成**：其余节照样写完，以 `failed` / `content` 结束。

plan 作业都以 failed 结束、写明原因，在册版本页的卡片照 21.7 显示，两道门随之又能用。生成没有运行行，不碰维护游标和 `consecutive_failures`。

**审计**（`plan.jobs.rebuild.audit`）

- 谁、何时要的：记在 plan 作业行上（`trigger`、`requested_by_user_id`、`created_at`，读出来是 `requestedAt`）。
- 做了什么：在它的 wiki_job、模型请求和仓库操作行上，Activity 的 Runs 卡读的就是这些（§24.8）。
- owner 自己的动作不写 Activity 行，与确认、Redraft 一致。
- 运营侧的每一次请求，只要答的是一个作业（新建的，或已在路上的），就在同一个事务里写一行管理员的 Activity：`type` 为
  `wiki.plan.build_requested`，`actor_id` 是管理员，`credential_kind` 为 `LOGIN`，payload 是 `{ userId, spaceId, version, planJobId, created, reason }`。
  被拒的请求不写。

**运营侧的请求与读**（`plan.jobs.rebuild.support`、`supportSpaces`）

- `reason`：去掉首尾空白后 1 到 `rules.reasonMaxChars`（500）个字符；没有、空白、过长或带了别的字段都是 `WIKI_SCHEMA`（400），什么都不写。
- 不是谁的 space：404；wiki 对它的 owner 关着（`agentSurface.rollout`）：`WIKI_DISABLED`；`WIKI_PLAN_UNCONFIRMED` 同 owner 门（P11 之前还有
  `WIKI_RUNNER_EXECUTES`）。
- 回答 `{ created, job, ownerId }`（`WikiPlanSupportBuildResult`）。
- 不做 CLI：管理区从不对访问令牌开放，做 CLI 还要发 runner 版本。
- `GET /api/admin/wiki/users/:id/spaces`：`{ userId, serverExecutes, spaces: [{ id, title, confirmedVersion, docs: { written, total } | null, building }] }`，
  这个账号的空间按创建先后，只有挑一个来生成需要的：不含条目、文档、会话和 plan 的内容。账号不存在是 404。

**回答**

owner 门回 `{ created, job }`（`WikiPlanBuildResult`，和 redraft 的形状相同），`job` 是 plan 读里的形状（21.7）。事务提交后发一次
`wiki.changed`（只带 space id）。

**客户端**（只做 Web，owner 2026-10-17 定）

- **Plan 页**：显示在册版本、服务端执行时，头部动作行在 `Redraft…` 后面多一个 `Update documents`；在册版本有排队、held 或在跑的生成时置灰
  （卡片说它在做什么）。按下的提示：建出的是「Updating the documents of v<n>」，已有的是「The documents are already being written」，
  失败是「Couldn’t update the documents」，带服务端的消息。
- **管理区**：Users 每个账号的菜单在 `Access tokens` 后面多一个 `Update wiki documents…`：对话框列出这个账号的空间（在册版本、写了几篇），
  没有在册版本或已有生成在路上的不能选，填了理由才能按 `Update documents`；账号由 runner 路径执行时说明并且一个也不能选——P11 起服务端
  执行每个账号，这种情形不再出现（客户端本期不改）。
- **不变的**：失败卡片的文案。macOS/iOS 与 Android 本期不画这两个动作，文案和共享夹具（`wiki-docs.fixture.json`）都不动。

**census**

- `tenant-isolation-cases.ts` 有三条路由的用例：owner 门上别的账号的 space 404、什么都不写；管理区两条对 member 403；
- PAT：owner 门由控制器的 `OWNER_INTERACTIVE` 声明（`pat-owner-channel-routes.ts` 列着它），管理区由 `ADMIN`；
- 查建事务在 db-write inventory 里（`wiki/wiki-plan-job.ts#requestRebuild`）；
- 迁移 0429 在迁移账本里。

## 22. 文档：按确认的 plan 逐节写，脚注引一手原文（判据 9 第 2 版）

JSON 里是 `docs`；迁移 `0326_wiki_docs` 与 `0337_wiki_doc_dispositions`；服务端在 `src/apiserver/src/wiki/wiki-docs.ts`（写入、
核对、分类、读）、`wiki-docs-material.ts`（一节的服务端材料）与 `wiki-doc-withdrawal.ts`（撤句），user 门在 `wiki/wiki-docs.controller.ts`；
写文档的是 wiki-worker 的 `docs_build` 与 `maintain` 作业（22.13、§27）；共享类型在 `src/shared/src/wikiDocs.ts`，OrbitKit 在
`Models/WikiDocs.swift`。runner 门的文档路由（`runner-api/runner-wiki-docs.controller.ts`）和 runner-go 的 `wiki_docs.go`、`wiki_docs_build.go`
（`orbit wiki docs build`，22.11）在 P11 删除。客户端有自己的任务，照本节写。

### 22.1 四张表

- `wiki_doc`：一篇一行，用 plan 篇的 slug 跨版本对应。记最近一次写入依据的已确认版本（`plan_id`、`plan_version`、`plan_doc_id`）、
  状态（`ok` / `needs_review`）、那次写入读仓库时的 origin/main 提交（`repo_sha`）和时间。
- `wiki_doc_section`：写过的一节一行，用 plan 节的 key 对应。记依据的 plan 节、材料指纹（`material_sha256`）、生成时读仓库的
  origin/main 提交（`repo_sha`）、块（`blocks`）、模型、统计、生成时刻，以及 `stale_at`：有句子被撤下时写上，下一次维护运行重写这一节。
- `wiki_doc_sentence`：一句一行：正文、状态、无出处句带出的新事实记号，撤下时写明时间、原因与经由的条目。
- `wiki_doc_footnote`：一个句子的一个脚注一行：种类、位置（仓库原文 `path@sha#L起-止`；记录是 id 加字符区间）、逐字引文
  （已脱敏）、仓库原文附带的那几行（`excerpt`）、结论、谁核对的（`server` / `runner`：仓库脚注记 `runner`，22.3）、via entry。
- 旧的按主题文章（§18，`wiki_topic_summary`）保留、照常可读，直到客户端切到文档。
- 历史引用不挂外键：plan 的行、via entry、撤下时记的条目、脚注的记录 id。四张表都经 `(…, owner_id)` 复合外键级联到 space。

### 22.2 写入：`POST /api/runner/wiki/spaces/:id/docs/:slug`

P11（2026-10-19）起这条 runner 门路由没有了：写入是 `WikiDocs.write`，由服务端的作业在进程里调；下面的规则就是它的规则。

- **谁能写**（`docs.who.write`）：服务端的 `docs_build` 与 `maintain` 作业（`origin: 'maintenance'`、无会话、无用户，22.13），以及 API 服务器进程里的
  导入（`origin: 'import'`、无会话、无用户）。哪道门都不写文档，user 门也没有写文档的路由：别的调用方是服务端自己代码的错误
  （`WikiDocs.assertWriter`）。P11 之前本 space 的维护会话经这条路由写。
  wiki 聊天（2026-11-06）起多两个：跟进作业 `docs_follow`（§29，成为作业种类之后，身份同维护作业），以及 user 门上 owner 的**恢复旧版**
  （`POST /api/wiki/doc-versions/:id/restore`，§30.5）——它只把某个作业写过的字放回去，自己不写字，是 user 门对文档唯一的写。
  每一次整节替换都在同一个事务里留下被替换的那一版（§30）。
- **次序**：写入者 → `requireConfirmedPlan`（没有已确认的 plan 就 `WIKI_PLAN_UNCONFIRMED`，只有草稿也算没有）→ 这一篇在已确认的
  plan 里（否则 404）→ 请求的 `planVersion` 就是已确认的版本（否则 `WIKI_PLAN_STALE`）→ 形状 → 核对 → 一个事务写入。
- **请求**：`{ planVersion, repoSha, model?, sections: [{ key, materialSha256, markdown, footnotes, dispositions? }] }`。一次最多 20 节（整篇）。
  `dispositions` 是这一节材料的处置留痕（22.9）。
  - `repoSha`：这次读仓库时 origin/main 的提交，40 位小写 hex，必填；写到的每一节都记下它。
  - 仓库脚注（`design_doc` / `code` / `contract`）：`{ kind, path, sha, lines: { start, end }, section?, symbol?, quote?, excerpt?, verified, viaEntryId? }`，
    `sha` 必填（7–64 位 hex），`verified` 是写作者在那个 sha 上对引文自己的核对（22.3）。
  - 记录脚注（`turn`、`event`、`tool_call`、`task`、`task_comment`、`approval`、`owner_decision`、`merge_receipt`、`note`）：
    `{ kind, ref, chars?: { start, end }, quote?, viaEntryId? }`。
  - 引文最多 1000 字，`null` 或不给算没给引文；`viaEntryId` 必须是本 space 的条目。
- **形状不对**：`WIKI_DOC_INVALID`（422），`errors[]` 逐条 `{ path, message }`，一次列全（最多 200 条，消息里写总数）：schema 外字段、
  仓库脚注缺 sha 或行号、行号倒着、记录脚注缺 id、plan 这篇没有的节、同一节写两次、不是本 space 条目的 via entry、`repoSha`
  不是 40 位提交……什么都不写，这一节算写失败（22.13）。
- **正文**：Markdown，`[n]` 指本节的 `footnotes[n-1]`。第一行若是标题，那是本节自己的标题（plan 已给），丢掉；围栏代码块是一个
  code 块、不核对；其余标题行是 heading 块；列表项是 item 块，缩进的下一行接着它；其余连续行到空行为一段。段与列表项按文章的规则
  断句（§18.4：`。！？`，以及后面跟空白或行尾的句点和英文 `?` / `!`，代码段里不断），所以「；」不算句末。越界的标记指不到脚注，
  去掉并计数（`markersDropped`）；只有标记没有字的不算一句；一节一句都没有就拒。
- 句子、标题、代码块、引文和附带的行，落库前都过共享脱敏器（带 owner 的 workspace.env 值）。

### 22.3 核对

- **会话记录由服务端核对**：按记录 id 在本账号自己的行里重读原文——经 `WikiService.sourceText`，也就是条目出处的引文核对、核实者
  读到的原文、案卷行的位置所用的同一个读法（`wiki-verify-evidence.ts`：event 是 `runEventText`，tool call 是工具名、输入和输出
  放在一起，approval 是回答和附言、以及它决定的 plan）——先脱敏，再和同样脱敏过的引文逐字比。给了 `chars` 就只在那一段里找。
  找到的位置记为字符区间（脱敏后文本的码点），连同记录所在的会话、序号、时间、标签，供页面拼链接。
- **比对前折叠**：NFC；全角标点 `，。：；（）！？「」“”‘’、『』【】—–` 读作对应的半角；去掉 `**`、`__`、反引号；Markdown 转义读作
  被转义的字符；去掉全部空白。原文另比一遍去掉每行开头注释符（`//`、`///`、`/*`、`*`、`*/`、`#`）的样子，所以引代码注释的话也找得到。
  引文必须是原文里连续的一段：省略号不是可以跳过的缺口；翻译、转述、把两段拼成一句都找不到。折叠后不足 4 个字的引文到处都找得到，
  一律算找不到。
- **结论**：`verified`；`not_found`（不在原文里）；`no_quote`（没给引文）；`unresolved`（记录不是本账号的、已删、或根本不是记录）。
- **仓库引文由写作者核对**：服务端没有 checkout。仓库脚注带写作者对引文的核对（`verified`），是在 runner 在那个提交上读出的文件上做的
  （`sha`，`repoOps.kinds.read`）；记为「在某 sha 上核对」（`checked_by = runner`、`sha`），没带 sha 的拒收。仓库脚注不会是 `unresolved`。
  P11 之前写作者就是 runner 上的 `orbit wiki docs build`，在自己的 checkout 里核对。

### 22.4 句子的状态，整篇待审

| 状态 | 条件 |
|---|---|
| `sourced` | 带脚注，其中至少一个 `verified` |
| `unverified` | 带脚注，一个都没核对过 |
| `withdrawn` | 某个脚注经由的条目已被拒、退役、被取代，或锚点变了 / 不见了（22.6） |
| `transition` | 不带脚注，句中每个事实记号都已出现在同篇有出处的句子或标题里（篇的标题、读者的问题、各节标题、正文里的标题块） |
| `unsourced` | 不带脚注，有新的事实记号；这些记号随句存下 |

- **事实记号**：反引号里的代码；3 个字符以上的英文标识符或路径（`the`、`and`、`for`、`with`、`not`、`are`、`can`、`its`、`but`、`via` 不算）；
  两位以上的数字；带单位的数（秒、分钟、小时、天、个、条、次、%、ms、s、MB、KB）。一律小写、去空白。
- 每写一节就对整篇重新分类一次：一节里的过渡句要对上其他节现在说的话。
- 无出处和核对不过的句子不删，逐句标出。二者合计**超过**全篇句子的 5%（正好 5% 不算），整篇标 `needs_review`。已撤下的句子计入总数、
  不计入分子：它们等重写。

### 22.5 不变不重写

- `materialSha256` 是构建算的（`docs.build.server`；P11 之前是 runner 的 `orbit wiki docs build`）：这一节在 plan 里的定义（标题、类别、covers、
  篇幅、来源条件）加上它取到的材料。写入时服务端不重算，只比。
- 已存的这一节指纹相同、且没有被撤过句（`stale_at` 为空），就不写（`outcome: unchanged`，行原样不动）；否则整节替换，句子和脚注随之。
- 已确认的 plan 里这篇不再有的节，下一次写这篇时删掉。没有时钟重写任何东西（硬约束 5）。
- 每节的 `repoSha` 读接口会带回来（22.7），维护作业拿它和当前 origin/main 比：节引用的设计文档、代码或契约变了，就重写这一节
  （owner 09-29：agent 往 `docs/` 写了新东西，wiki 要跟上）。比对是维护作业的事，服务端只存、只还。

### 22.6 撤句

- 条目被拒（Reject）、退役、被取代，或锚点变成 `changed` / `missing` 时，经它引用的句子（有脚注的 via entry 是它）标为 `withdrawn`，
  记下时间、原因（`rejected` / `retired` / `superseded` / `anchor_changed` / `anchor_missing`）和条目；所在的节写上 `stale_at`，由下一次
  维护运行重写（不看指纹）。
- **钩子挂在条目状态唯一的写入点上**：`WikiService.recomputeFlags`，`applyOp` 的每个分支都以它收尾（设计 §3，`storage.singleWriter`），
  在条目自己的事务里做，所以没有哪条改条目的路径会漏掉它，也没有另开条目状态的写入点。
- 写文档时，经由的条目已处在上述状态的，那一句当场就是 `withdrawn`、那一节当场 `stale`。写入事务先以 `FOR SHARE` 按 id 锁住所有
  via entry，所以同时发生的 Reject 会等写完再撤掉它写的句子；两边都是先条目、后文档，不会互相死锁出环。
- **仓库文件没了**（迁移 0340，`docs.withdrawalPaths`）：维护运行发现节引用的文件在 origin/main 上被删或改名走了，就在进程里撤句
  （`WikiDocs.withdrawPaths`，22.12）：本 space 文档里有仓库脚注引用它的句子，按 `anchor_missing` 撤下，记下路径
  （`withdrawn_path`，代替条目），所在的节标 `stale`。撤下的句子记的是条目或路径，二者恰有其一（CHECK），路径只配 `anchor_missing`。
  文档按 id 顺序 `FOR NO KEY UPDATE`，与写入和条目撤句取锁的顺序一致。

### 22.7 读

- **user 门**（JWT，owner 本人；别的 owner 的 space 或文档一律 404）：
  - `GET /api/wiki/spaces/:id/docs`：目录。已确认 plan 的大类（编号从 1 起）→ 篇（编号 `<大类>.<序号>`、标题、读者的问题、是否写了、
    状态、更新时间、依据的 plan 版本、导语）→ 节（编号、标题、类别、是否写了、是否待重写）。没有已确认的 plan 时 `plan` 为 null、目录为空。
    **导语**（`lead`，`docs.lead`）是首页上每篇的两行：已写的篇取第一节（按已确认 plan 里节的顺序）按位置排、不是 `withdrawn`
    的头两句，照原样连起来（英文句号后空一格，全角句号后不空），超过 200 字（code point）就截断、末尾加「…」；句子是文档页上的
    原文，行内标记照留。没写的篇为 null；写了但第一节没写、或第一节的句子都撤下了，也为 null。
  - `GET /api/wiki/spaces/:id/docs/:slug`：文档页。编号、标题、读者的问题、写给谁、含与不含（不含的篇给出编号和标题）、大类、篇幅、
    状态、依据的 plan 版本与当前版本、`repoSha`、更新时间；各节按 plan 的顺序，带 `repoSha`、块和句子（句子的 public id——聊天的选区按它点名，§28.4——、状态、脚注号、新事实记号、
    撤下的原因与条目）；脚注按首次出现编号（同一原文、同一位置、同一引文只编一个号），每个带种类、结论、谁核对的、引文、位置字符串
    和链接数据；以及 via entry 现在的样子（种类、标题、状态、trust、锚点状态）和它带进来的脚注号。plan 里有、还没写的篇：`written: false`，
    各节空着；plan 里没有的：404。
  - `GET /api/wiki/spaces/:id/doc-index`：A–Z 索引。plan 的全部篇，加上别的篇没有同名的节标题（「总览」「已知的坑」「约定」这类
    篇篇都有的不收），各带所在篇的编号、标题、大类和是否写了，按标题排序（客户端再按拼音分组）。
  - `GET /api/wiki/search?include=docs`：条目的 `hits` 之外多一个 `docs`（`docs.reads.search`）；不带 `include=docs` 时答案一个字节都不变。
    命中的是已确认 plan 里写了的节：篇标题、节标题和还在的句子**合起来**含有每个词（不分大小写的子串，`*` 和反引号两边都去掉）。
    撤下的句子不参与也不显示；tainted、unsourced 的照样参与，因为 owner 在页面上读得到它们。排序：每个词都在篇标题里（只提这一篇最好的一节，
    其余的节按自己写了什么排，一个词都没有的不出现）→ 都在节标题里 → 一句里有原样的查询 → 一句里有每个词 → 分散在几句里；同级按 plan 的顺序。
    最多 `limits.docSearchMax`（20）节，`total` 是全部命中数；`snippet` 是含词最多的那一句，围着命中处截断，只有标题命中时为 null。
    `words` 是实际匹配的词（小写），供客户端高亮。路径，以及不足 3 个字符又不是两个 CJK 字符的查询，不查文档，`searched: false`。
- **链接数据**（`docs.links`）：
  - turn、event、tool_call 的脚注带**记录 id（`recordId`）和它所在的会话 id（`sessionId`）**——`wiki_source` 只存记录 id，客户端拼深链
    要两个一起：web 用 `sessionRecordHref(sessionId, recordId)`，iOS 用 `SessionRecordLink.url(session:record:)`，服务端的读取是
    `GET /api/sessions/:id/events/page?around=<recordId>`。
  - 其余记录带它所在的东西：approval、merge receipt 带会话，task comment 带任务，owner decision 带项目，note 带路径；另有会话、任务、
    项目的标题，turn / event 的序号、时间与标签（turn 的 kind、event 的 type、工具名、评论的作者类型、receipt 的结果）。
  - 仓库原文带 path、sha、行号、章节或符号，以及写作者附带的那几行。
- **写作者的读**（`docs.reads.writerState`，在进程里）：已确认 plan 的版本，和每篇已写的文档：依据的版本、状态、`repoSha`、各节的指纹、
  `repoSha`、是否待重写、生成时刻——构建和维护运行据此决定重写哪些节。P11 之前它是 runner 门的 `GET /api/runner/wiki/spaces/:id/docs`，给维护会话读。
- 每次写入有节被写，事务提交后发一次 `wiki.changed`（只带 space id）。

### 22.8 视图，不是知识

- 不进 `<orbit_wiki_context>`：推送只读 `wiki_entry`。
- 不能当出处：没有任何出处种类指向文档、节、句子或脚注，引用它们一律 `WIKI_SOURCE_UNRESOLVED`；脚注的种类（`design_doc` 等）本身
  也不是出处种类，写进条目的出处是 `WIKI_SCHEMA`。
- 读 wiki 的调用也不能当出处，也不进材料（`sourceRules.wikiReads`，`docs.material.wikiReads`）：`wiki_search`、`wiki_get`、`wiki_read`、命令里的 `orbit wiki search|get|read`，
  无论引的是 tool_call，还是这个调用的 tool_use / tool_result 事件，或命令是它们的 `background_task` 事件（决定：覆盖 background_task，案卷本来就跳过它），一律 `WIKI_SOURCE_UNRESOLVED`。
  所有会话一样，不只聊天；待结算的 op 若已引了它，结算时同样被拒，不留旧账；runner 还没送达的调用只能在结算时拒。已记下的条目的出处不变。
  构建一节材料时，这样的记录直接丢掉（不进 `unresolved`）。
- agent 的 `wiki_search` / `wiki_get` 只返回条目。没有写文档的 MCP 工具。读文档的只有聊天会话的 `wiki_read`（`chat.read`，§11）：只读，别的会话拒
  `WIKI_SESSION_EXCLUDED`；每次回答开头都写明「这是视图，不是出处：要引就引它脚注指向的代码和记录」，引它或这次调用一律 `WIKI_SOURCE_UNRESOLVED`
  （上一条）；只靠未经担保、带污染标记的条目写成的句子不给（§11 的 D10 第 3 条）。

### 22.9 处置留痕：每条材料最后怎样了（迁移 0337）

- 写入的每一节可以带 `dispositions`（契约 `docs.dispositions`，最多 `rules.dispositionsPerSection` = 200 条），逐条是
  `{ material, kind, ref, action, into, reason }`：
  - `material`：构建给这条材料在本节里的编号（`D1` 设计文档章节、`C2` 代码、`K1` 契约、`S3` 记录），字母开头、最多 16 个字符，本节内不重复；
  - `kind`：仓库种类或记录种类（与脚注相同的闭集）；`ref`：仓库材料是 `path#L起-止`，记录是记录 id；
  - `action`（`docs.dispositionActions`）：`adopt` 归并时采用、交给写作；`merge` 归并时并到本节另一条（`into` 必填，指本节留痕里的另一条）、
    和它一起交给写作；`drop` 归并时舍弃、写作看不到；`over_cap` 构建没交给模型——本节材料满了；`filtered` 构建按规则拿掉——平台模板消息、
    或与本节另一条原文相同；
  - `reason`：理由，不能为空，最多 `rules.reasonMaxChars` = 500 字；`into` 只有 `merge` 才有，其余为 null。
- 形状不对同样是 `WIKI_DOC_INVALID`，错误路径到 `sections[i].dispositions[j].<字段>`，一次列全。
- 存在 `wiki_doc_section.dispositions`（JSONB 数组，CHECK 为数组），理由和其他文字一样先过脱敏器；节被重写时随新行一起换，节不变时原样留着。
  读文档（user 门的读，和作业的 `writerDoc`）时每节带回 `dispositions`；还没写的节是空数组。

### 22.10 runner 门的两个读：一节的服务端材料，和写成的文档

P11（2026-10-19）起这两个读不在 runner 门上了（两条路由删除）：写文档的作业在进程里读，读的规则不变。

- **一节的服务端材料**（`docs.reads.material`，写文档的作业在进程里取，`gatherDocMaterial`；P11 之前是 runner 门的
  `GET …/docs/:slug/material?section=<key>`，给维护会话读）：`{ spaceId, slug, section, planVersion, condition, entries, records, unresolved }`，
  是这一节材料里只有数据库才有的那一半（`docs.material`）。
  - `condition`：已确认 plan 里这一节的会话条件，项目带现在的标题；没有会话条件时为 null，其余都空。
  - **项目一律按 id 读**（`docs.material.projects`）：存下的版本里项目是它解析到的 id，plan 的读（`plan.reads.version`）里是
    `{ id, title }`。读会话条件的每个地方都把两种写法读成 id，不是 id 的值不算任何项目：这个材料读、服务端的文档构建（22.13）、经 plan 的读
    取条件的维护作业文档步骤、条目归节（22.12 的 `docs.affected.fit`），以及 plan 自己的读和门。2026-10-09 之前，维护作业的文档步骤把读到的 `{ id, title }` 当 id 传给 `::uuid[]`，PostgreSQL 报 22P02，这一步一节也没写。
  - **条目引路**：space 里 active、锚点既非 changed 也非 missing、**符合**这一节来源条件的条目（`docs.affected.fit`）：关键词（标题、摘要、
    字段、别名里出现，每个 3 分）或锚点路径（在 `anchorPaths` 之下，2 分）命中，或者——属于 `entryKinds` 之一（没列就不限）——在 `topics`
    之一，或取自 `projects` 之一的会话或任务；主题、种类、项目各再加 1；分高的在前，同分取新，最多 `entriesPerSection` = 6 条。维护作业把
    条目归到节，用的是同一条规则（22.12）。每条取当前修订的
    live 出处，按引用顺序最多 `sourcesPerEntry` = 3 条：条目只引路，材料是它引的一手记录（`via` 带条目 id、标题、种类和出处的引文）。
  - **按条件检索**：同时有项目和关键词时，这些项目的协调会话与其任务的会话里、时间窗（`since` 当天起，`until` 当天止）内、含任一关键词（不分
    大小写）的 owner 原话（`isOwnerTurn`），和这些项目的任务评论；命中关键词多的在前、同样多取新，最多 `ownerTurnsPerSection` = 6 条和
    `commentsPerSection` = 4 条。
  - **每条记录**都经 `WikiService.sourceText` 读出，用共享脱敏器加 owner 的 workspace.env 值脱敏——和脚注核对读到的是同一段文字（22.3）。
    不超过 `excerptChars` = 1100 字的整条给出；更长的给出它周围的 1100 字（以出处引文的位置为准，没有就以第一个关键词为准，前面留三分之一），
    `chars` 是这段文字在脱敏后全文里的码点区间——正是记录脚注的 `chars`，所以从这段里原样抄的引文，服务端核对时找得到。另带 `length`
    （全文码点数）、证据分量 `weight`（`docs.material.weights`：`decision` owner 原话 / 回答 / 决定 / 评论，`merge` 合并回执与交付评论，`output`
    命令与工具输出，`error` 报错，`other` 其余）、`ownerWords`、时间、所在会话 / 任务 / 项目的标题、note 的路径。同一条记录只给一次。
  - 条目引的出处若已不是本账号的记录（被删、或别人的），不读、不给，列在 `unresolved`。
- **写成的文档**（`docs.reads.writerDoc`，在进程里，给服务端的构建和维护作业；P11 之前是 runner 门的 `GET …/docs/:slug`）：和 user 门的
  文档页是同一个回答。作业写概述时，没重写的节从这里读它们写成的样子。

### 22.11 `orbit wiki docs build`：逐节取材、归并、写作、核对仓库引文

P11（2026-10-19）删除了这条命令（`orbit wiki docs build --space <id> [--doc <slug>] [--section <key>] [--repo <path>] [--model MODEL] [--json]`，
契约原来的 `docs.build.cli`、`tool`、`precondition`）：它是维护会话的命令。下面的取材、归并、写作和核对（`docs.build.does`、`docs.build.repository`）
是服务端的文档构建照做的，跑在 `docs_build` 与 `maintain` 作业里（22.13、§27.3）。

1. **读**：已确认的 plan 与已写的状态（`docs.reads.writerState`）；仓库读 space 快照指向的 origin/main 提交（`repoSha`，22.13 的「仓库」）。
2. **取材**（`docs.build.repository`）：设计文档章节——从匹配的标题行到下一个同级或更高级标题；代码符号——定义连同上面的注释，到花括号合上
   为止（Go 方法按接收者、TS 方法按所在类找；Java、Kotlin、Scala、Python、SQL 照索引的写法找，见 §26.10）；没列符号的代码文件——文件头注释和与本节字眼匹配的至多 3 个声明；目录——其下前 4 个文件；契约
   ——整个文件。都在行边界上截到限额，带文件、行号。文件在那个提交上整个读回（runner 的 `read` 仓库操作）：路径里有未转义的 `*`、`?` 或 `[`、
   又不是该提交里的文件或目录时，读作一个空文件，和 `git show` 把它当成 pathspec、退出 0、什么都不打印时一样（22.13）。有会话条件的节再取
   22.10 的服务端材料。
3. **机械清理**：项目结算卡片发出的复查模板消息（以 `About “` 开头、含 `Orbit has not recorded it done` 的 turn）不是 owner 原话，拿掉；与本节
   另一条原文相同的只留第一条。二者在留痕里记为 `filtered`。
4. **上限**：一节交给模型的材料至多 `materialMaxChars` = 22000 字（每条另算 120 字的标题）；讲机制的节（概念、流程、接口、数据、运维）先取
   设计文档与代码，其余节先取记录；第一条不论多长都给。放不下的记为 `over_cap`。
5. **指纹**：对本节在 plan 里的定义（标题、类别、covers、篇幅、来源条件——项目只按 id）和取到的全部材料（含被拿掉的）算 sha256；不含提交本身，
   所以没动到本节所读内容的新提交不改指纹。和 `writerState` 里存的相同且没被撤句，就跳过，不调模型。
6. **归并**（一次模型调用）：模型对交给它的每条写「adopt / merge into x / drop」和理由，再写 3–8 条现状要点（`Current state:`）；证据分量决定 > 合并记录 > 命令输出 >
   报错，同级取最新；讲机制以代码为准。没写处置的按采用，并到不存在的条目按采用，都在理由里说明。
7. **写作**（一次模型调用）：只喂采用和合并的材料。每个事实句各自在句末标材料编号，决策、坑、约定段也逐句标；契约与设计文档的缩写第一次
   出现先说明；每个编号都要附一行逐字引文（不翻译、不拼接、不加省略号）。只在段末标一次、前面有事实句没标的段落，带着问题再问一次，新稿
   更好才用。编号换成按首次出现的 `[n]`，不属于本节材料的编号去掉。
8. **核对引文**：仓库引文在该提交的文件里找（折叠规则同 22.3，只是写作者不做 NFC：行号按文件原样数），先在材料那几行里找，找不到再在全文件找；`lines` 是找到的行、
   `excerpt` 是那几行，`verified` 如实写；记录引文在服务端给的那段文字里先找一遍（服务端会再核）。有编号的引文缺了或找不到，就只问这几个
   编号一次，补上的引文再核一遍。
9. **提交**：每写完一节就经 `WikiDocs.write` 写一次（带 `dispositions`），写入是逐节的检查点；一次构建的写入一个一个来。同一节同一指纹
   落两次，第二次是 `unchanged`，什么都不多记，所以重放不会重复写（22.13）。
10. **概述最后写**：其余节写完后再写概述节。它的材料是这些节写成的正文（本轮写的用本地结果，没重写的从 22.10 的文档读），脚注换成
    `[F1]`…，模型只能沿用这些编号；概述的脚注照抄被引那条的原文与引文，仓库引文在本轮的提交上再核一遍。概述的指纹是它的定义加其余各节
    现在的指纹，所以任何一节重写，概述就跟着重写；它没有归并，留痕为空。
11. **模型**：每次调用是请求队列里的一条请求，调 System model（22.13 的「调用」）；5xx、429、断连由队列退避重试，401 让整个队列停下（§25.6）。
    一篇的节至多 4 个同时在写。P11 之前命令经 `askWikiModel` 起 `wiki_verify.go` 的干净启动、调本地模型。
12. **结局**：有节没写成，其余节照写，作业以 content 失败结束、报告留在作业行上（22.13）；生成可以再要一次（21.11）。P11 之前是命令以非 0 退出。
13. **生成作业与维护运行**：生成作业（21.9）每开始写一篇就在 plan 作业上记进度，结束时结束 plan 作业；维护运行把它当作库来调，只交给它受影响
    的节，并给定比较时用的那个提交（§27.3 第 9 步）。

### 22.12 维护作业要重写哪些节，和引用的文件没了（判据 3 第 3 版）

- **要重写的节与落不进的知识**（`docs.reads.affected`，维护运行在进程里读，`wikiDocsAffected`；P11 之前是 runner 门的
  `GET /api/runner/wiki/spaces/:id/maintenance/docs`，给维护会话读）：`{ spaceId, plan, build, sections, unplaced, unplacedMore, proposed, topics }`
  （`WikiDocsAffected`）。
  - `plan`：已确认的版本、确认时间、plan 最近一次核对仓库引用的提交（`repoSha`：确认版本的，没有就沿 `baseVersion` 往前找最近一个有的）、
    这个 space 第一版 plan 的起草时间（`draftedAt`）；没有已确认的 plan 就是 null，其余全空——维护作业就不写文档。
  - `build`：space 没结束的生成作业（`{ jobId, state, version }`），没有就是 null。
  - `sections`：已写过的节里，要因为条目重写的：有条目在该节生成（`generatedAt`）之后被应用了 op（模式直接生效的 `auto_applied`、抽检前已生效的、
    owner 接受或编辑的），且符合该节的来源条件（`docs.affected.fit`）；再加上所有 `stale` 的节。每节带 `repoSha`、`generatedAt`、`stale` 和
    这些条目的 id。
  - `unplaced`：自第一版 plan 起草以来被应用过 op、active 且锚点健在、符合不了已确认 plan 任何一节、也没被任何修改建议（无论结果）点名的条目，
    新的在前，至多 `docs.affected.rules.unplacedMax` = 50 条；`unplacedMore` 是其余的数。
  - `proposed`：space 所有修改建议已经点名的条目、提交，以及它们的改动里引用的设计文档路径——维护作业不再提。
  - `topics`（2026-10-10）：本 space 的主题 `[{ slug, title, active }]`，按创建先后，`active` 是提到它的 active 条目数——检查闸收会话条件里的
    主题就只收这些（21.3）。维护作业提修改建议前拿它核对新节的主题，不在其中的连同这份简表交回模型；没有已确认的 plan 时也照样给。
- **撤句**（`docs.withdrawalPaths`，维护运行在进程里调 `WikiDocs.withdrawPaths`；P11 之前是 runner 门的
  `POST /api/runner/wiki/spaces/:id/maintenance/docs/withdrawals`）：`{ repoSha, paths: [{ path, change: deleted | renamed, to? }] }`，`repoSha` 是这些路径已不在的 origin/main 提交（40 位），至多 `withdrawPathsMax` = 500 条；形状不对
  `WIKI_DOC_INVALID`，逐条列出。回答 `{ spaceId, withdrawn, sections: [{ doc, key }] }`：这次撤下的句子数（已撤的不再算）和它们所在的节。

### 22.13 服务端执行（服务端执行 P7，2026-10-08）

JSON 里是 `docs.build.server`、`jobs.kindRuns.docs_build` 与 `plan.jobs.server.build`；迁移 `0405_wiki_plan_job_server_maker`；实现在
`src/apiserver/src/wiki-worker/`（作业 `wiki-docs-build-job.ts`、一次构建 `wiki-docs-build.ts`、移植过来的写作 `wiki-docs-writer.ts`）和
`src/apiserver/src/wiki/wiki-plan-job.ts`（排作业）、`wiki-docs.ts`（写入者与门）。

- **对谁**：每个账号（P11，2026-10-19）。P7 到 P10 之间只对执行器开关交给服务端的账号（`server`，或 `canary` 名单内）；别的账号的确认
  照 21.9 建任务，由维护会话跑 `orbit wiki docs build`（22.11）。
- **怎么排**：owner 确认一个版本，照 21.9 要一个生成作业，建成一个 `docs_build` 作业：
  plan 作业以 made 记下这个作业（`wiki_plan_job.job_id`，没有 `task_id`），作业优先级 1（owner 发起，排在后台维护之前），输入
  `{ planJobId }`，二者在同一个事务里写。空间的维护没有指定 workspace 时 held（`no_maintenance_workspace`）：作业要经这个 workspace
  所在的 runner 读仓库。不检查 provider——没有哪个会话的模型参与。迁移 0405 把 0338 的
  `wiki_plan_job_made_chk` 改写成「made / ended 的作业有一个制造者：任务或 wiki 作业」，否则这样的 plan 作业根本建不出来。
  21.11 的再要一次也这样排：同一种 plan 作业，同一个 `docs_build` 作业。
- **仓库**：先请求一次 `snapshot`（空间已有这个提交的快照时 runner 回 `skipped`），它给出的提交就是 origin/main——runner 的 fetch。各节来源点名的文件，在这个提交上**整个**读回（不带 section；owner 2026-10-08）：按快照里的大小打包，一次操作
  至多 `repoOps.read.operationBytes`（4 MiB），超过 `inlineBytes` 的回答走分片（§26.4）；服务端按 `(space, sha, path)` 缓存，同一份原文
  不再读第二次。然后照 22.11 第 2 步在服务端切出设计文档的节、符号、声明和契约，行号相同。目录照 git 显示树的样子给出（从快照的路径
  列出）。超过 `wholeFileBytes`（2 MiB）的文件不读：按缺失处理，原因写明 `too_large`。空间的 runner 只
  声明了 `wiki-repo-op/v1` 时是旧窗口（22,000 字）：保留截断前的整行，不在其中的标题或符号记为缺失并写明原因——这样的文件里只找名字或
  编号对得上的标题，不找只是包含这个名字的标题，那可能是另一节。读取持有作业租约等待（`repoOps.waiting` 的例外），每次至多 300 秒；
  空间的 runner 不能领操作（`no_workspace` / `runner_missing` / `runner_offline`）或等待超时都是 infra 失败，稍后重试——只声明了
  `wiki-repo-op/v1` 的机器不算，它照旧跑，只是读得短。
- **先读后展示**（`docs.build.server.shown`）：文件要读回来以后才展示（P11 之前 runner 的写入器展示时才 `git show`，本来就不会展示没读的文件）。
  一篇的节 `docs.build.rules.parallel` = 4 节同时写，常有两节点名同一个文件：后一节发现别的节已经在读这个文件时，要等那次读取落地，
  不能自己不读、在读取回来之前就展示它。2026-10-09 之前就是这样：v27 一篇里有几节都点名 `docs/article-durable-agent-work.md`，
  构建每次都以「was shown before it was read」失败。
- **带通配符的来源**（`docs.build.server.wildcard`，2026-10-10）：来源路径里有未转义的 `*`、`?` 或 `[`，又不是该提交里的文件或目录时，
  git 把 `<sha>:<path>` 当成 pathspec（`looks_like_pathspec`），`git show` 退出 0、什么都不打印——读到的是一个空文件。
  服务端照这个读法答空文件：不写 § 的文档来源是一个空的设计文档片段，不写符号的代码来源是一个空的文件头片段，契约是一个空的契约片段；
  写了 § 或符号的，照文件里没有它记缺失。转义了的通配符（`\*`）不是模式，路径照提交里没有它记缺失。通配符不展开成它能匹配到的文件，
  文档构建、维护运行对两个提交的比对和它的修改建议检查，读的是同一个读取器（`WikiDocsSnapshotRepo`）。这是服务端自己的规则：2026-10-10 起
  服务端照 `git show` 给 runner 写入器的读法读，两条路径答得一样；P11（2026-10-19）删 runner 路径时决定留着这个读法——生产上已确认的 plan
  没有一个点名这种路径（P10 2026-10-10 的只读统计为 0），改成「没有这个文件」就得手工重算文档的黄金答案和概述的期望，风险比收益大。
  2026-10-10 之前服务端把这种路径当成没有这个文件（记缺失、没有片段）：服务端构建过、来源里有这种路径的节，下一次被构建取到时指纹变了，
  重写一次；runner 写的节，空间切到服务端时不会因此重写。
- **会话材料**：在进程里直接调 `wiki-docs-material.ts`，和 22.10 的材料读一样：条件挑出的条目、它们引用的记录、项目与时间窗与关键词找到的
  记录，都按 owner 的 workspace.env 脱敏、定位。
- **调用**：每次调用是队列里的一条请求：系统提示照 runner 写入器的逐字（`docs.build.server.systemPrompt`），一条 user 消息，`max_tokens` 8192，step 是 `docs_merge`、`docs_write`、
  `docs_rewrite`（只在段末标一次的段落再问一次）、`docs_quotes`（引文缺了或找不到再问一次）或 `docs_overview`，unit 由文档、节和提示词的
  sha256 组成，作业被重放时问题没变的调用直接复用答案。5xx、429、断连由队列退避重试；401 让整个队列停下（§25.6）。
- **确定性部分照 runner 的写入器**：提示词、过滤、上限、指纹、归并与草稿的读法、脚注及其行号。`src/shared/src/wiki-docs-build.fixture.json`
  存着一个答案，由 runner 的 Go 测试（`wiki_docs_build_fixture_test.go`）在 P11 之前写出、此后冻结，`wiki-docs-build-golden.spec.ts` 让服务端的
  写入器对上它——指纹一致，所以空间从 runner 路径切到服务端时，runner 写过的节不会因此重写。
- **写入**：经 `WikiDocs.write`（22.2），身份是服务端自己（`origin: 'maintenance'`、无会话、无用户）；一次写一节，
  一次构建的写入一个一个来；`model` 是 System model 的名字。被拒（`WIKI_DOC_INVALID`、`WIKI_PLAN_STALE`、`WIKI_PLAN_UNCONFIRMED`）就是
  这一节失败，原因照 runner 写入器原来的说法写。
- **写入里的 NUL**（`docs.build.server.nul`，2026-10-09）：一节的写入——Markdown、脚注的 `quote` 和 `excerpt`、处置的理由——交给
  `WikiDocs.write` 之前去掉 U+0000（§24.4 `jobs.serverWrites`）：脚注的 `excerpt` 是代码的那几行，可能带着文件里的 NUL，模型也可能把
  NUL 抄进文字。交给模型的材料保留它（§25.1），文件本身在原文缓存里完整保存（§26.4）。
- **进度与结束**：每开始写一篇和结束时，写 plan 作业的 `progress`（21.9 的 `{ docs: { done, total }, current }`）和作业自己的 progress。
  拿起的节全部写成或无变化：plan 作业以 succeeded 结束，带写的版本和 `WikiPlanBuildReport`；作业成功，报告是这次构建的 summary。
  有节没写成：其余节照常写完，plan 作业以失败结束（`<n> sections were left unwritten`），作业以 content 失败结束、报告留在行上——
  和原来的命令以非 0 退出一样。平台的失败（runner 不在、读取或请求等待超限、worker 停机）两者都不结束：作业稍后重放，已写的节靠指纹原样不动。
  重放时发现 plan 作业已经结束，就按那个结束回答。作业和 plan 作业的报告都是整个构建的（§24.10）：交还前写成的节随作业行带到重放，
  重放按指纹判它无变化，报告里仍算 written，每节一次；调用数和 token 按作业的全部请求算，seconds 从作业第一次被领取算起。
- **runner 门与命令行**：P11 删除。文档在 runner 门上的路由（`writerState`、`writerDoc`、`material`、`write`、`affected`、`withdraw`）和
  `orbit wiki docs build` 都去掉了（22.2、22.10–22.12）。P7 到 P10 之间，对服务端执行的账号这些路由回 `WIKI_SERVER_EXECUTES`、什么都不读，
  `orbit wiki docs build` 把它读作「文档由服务端写」，不调模型、以 0 退出。

## 23. System model 与 wiki-worker（服务端执行 P1a）

JSON 里是 `systemModel`；设计见 `docs/wiki-server-execution-design.md` §2.1、§4.1、§4.5、§5.3、§6。迁移 `0400_wiki_model_status`；
worker 在 `src/apiserver/src/wiki-worker/`（入口 `main.ts`、配置 `wiki-system-model.ts`、客户端 `wiki-model-client.ts`、状态与心跳
`wiki-model-status.ts`），读接口在 `src/apiserver/src/wiki/wiki-system-model.ts` 与 `wiki-system-model.controller.ts`，metrics 在
`wiki/wiki-model-metrics.ts`；共享常量在 `src/shared/src/wikiSystemModel.ts`。worker 探测模型、写状态和心跳（23.4）；每条流水线的模型调用
都经持久化的请求队列（§25）走它（P1a 时 worker 只探测，作业表、请求队列和执行器开关在 P1b，流水线随 P3–P8 搬过来，开关在 P11 删除）。

### 23.1 服务

- compose 服务 `wiki-worker`：镜像 `orbit-apiserver:local`，`command: node src/apiserver/dist/wiki-worker/main.js`；`depends_on`
  apiserver（`service_healthy`），自己不跑迁移；`restart: unless-stopped`，`stop_grace_period: 30s`；不监听端口，不挂卷。
- 入口用 `NestFactory.createApplicationContext` 起 `WikiWorkerModule`：只有 Prisma 和 worker 自己的 provider，没有控制器。打开
  `enableShutdownHooks([], { useProcessExit: true })`：容器里 node 是 PID 1，收到 SIGTERM 后停止探测、等最后一次写入完成、关闭数据库，
  然后显式退出。
- owner 2026-10-07 同意新增这个服务。`test/compose-topology.test.mjs` 的 (l) 逐行钉住它的定义，(k) 把它放在一边之后，仍要求 compose
  比基线删的行多于加的行。

### 23.2 配置（`systemModel.env`）

| 变量 | 说明 |
|---|---|
| `ORBIT_WIKI_MODEL_BASE_URL` | 不带凭据的 http(s) 地址；去掉末尾的 `/` 后，调用发到 `{base}/v1/messages`，探测发到 `{base}/health` |
| `ORBIT_WIKI_MODEL_API_KEY` | 以 Bearer 发送 |
| `ORBIT_WIKI_MODEL` | 模型名 |
| `ORBIT_WIKI_MODEL_CONCURRENCY` | 所有空间合计的在途请求上限，默认 4；不是正整数时用默认值 |
| `ORBIT_WIKI_MODEL_THINKING` | 可选，默认不设（owner 2026-11-01 加）。`disabled` 或 `enabled`（`envRules.thinkingValues`）时，每次调用的体都带 `thinking: {type: <值>}`；不设或为空时不带 `thinking` 字段；其他值记一次问题，也不带 |

- 前三项齐全且可用才算已配置；缺任何一项就是 `unconfigured`，不探测，也不调用。
- `ORBIT_WIKI_MODEL_THINKING` 是给不问也会思考的端点用的：DeepSeek 的 V4 模型（`https://api.deepseek.com/anthropic`）默认就思考，部署方设
  `disabled` 关掉。vLLM 不问就不思考，不用设。它不决定是否已配置，探测不带它；它属于 worker，不属于调用：请求队列的 `request` 和
  `request_sha256` 里都没有它。
- 只配给 wiki-worker，apiserver 的环境里一项都没有。名字都不是 `ANTHROPIC_*`。
- `readWikiSystemModel(env)` 是纯函数，返回配置（含 `thinking`：`disabled`、`enabled` 或 null）、缺了哪几项（`missing`）和 `problems`。worker
  启动时经 `currentWikiSystemModel()` 读一次，问题只记一次日志；thinking 开关设了时，日志那一行也写出它。`problems` 和日志都不引用 key 和地址
  （日志只写地址的 origin）。

### 23.3 调用（`systemModel.request`）

- `POST {base}/v1/messages`，头是 `authorization: Bearer {key}`、`anthropic-version: 2023-06-01`、`content-type: application/json`；体是
  `{model, max_tokens, system, messages: [一条 user], stream: true}`，`ORBIT_WIKI_MODEL_THINKING` 设了时后面再加
  `thinking: {type: disabled | enabled}`。`max_tokens` 由每次调用显式给出；不带 tools。没设这个开关时体里没有 `thinking` 字段，与加开关之前
  逐字节相同，思不思考由端点自己决定。
- 用 Node 自带的 fetch 流式读取，按 SSE 的规则逐行解析：`event:` 给事件名，多行 `data:` 用换行拼接，空行派发，`:` 开头是注释；CRLF 和
  跨块切开的行照常读。`message_start` 给出模型名和初始用量；`content_block_delta` 里的 `text_delta` 依次拼成答案；`message_delta` 给出
  `stop_reason` 和截至目前的用量；收到 `message_stop` 才算结束。`error` 事件按类型分类。`ping`、`content_block_start` / `stop`、不认识的事件，
  以及不是对象的 data（如 `[DONE]`），都跳过。
- 用量取流里最后报出的值：有 `message_delta` 的就用它的，否则用 `message_start` 的。
- 中断：一个 `AbortController` 管三件事——单次调用的预算（各步骤的上限）、空闲断开（`idleTimeoutSeconds` = 300 秒没收到任何字节，
  从发出请求起就开始计）、调用方的取消。
- 重复循环（`request.repetition`，2026-12-18）：回答陷进循环就当场断开，不等预算。判据是：存在一个不超过 `maxPeriodChars` = 200 字符的周期，
  回答末尾至少 `minChars` = 1,000 字符、且至少 `minRepeats` = 20 个周期，全是它在重复；每多收到 100 字符查一次。12-18 起本机 vLLM 的抽取回答
  从头到尾都是「 Rau」，每次占满 900 秒。12-05 到第一次循环之前，1,000 字符以上的回答有 21,601 条，
  按流式到达的顺序逐段检查，没有一条碰到这个判据；之后的 158 条里 154 条碰到。正常回答里最长的重复段是 704 字符（139 字符的表格行重复 5 次）。每次调用本来就带 `max_tokens`，但 8,192 个 token 的循环在忙的服务上能比预算还长，拦不住它。
- 部分文本：每个 delta 之后，把目前收到的全文交给 `onPartial`；失败时，错误也带着 `partial`。§25 的队列用它写请求的 partial。
- 错误分三类（`WikiModelError.kind`）：

| 类 | 包括 |
|---|---|
| `retryable` | HTTP 5xx、429；连接被拒、被重置、中途断开、域名解析失败；流在 `message_stop` 之前结束；空闲断开；单次调用的预算用完；SSE `error` 的 `overloaded_error`、`api_error`、`rate_limit_error` |
| `unauthorized` | HTTP 401，或 SSE `error` 的 `authentication_error` |
| `other` | 其余状态码和 SSE 错误、不是事件流的回答、陷进重复循环的回答、调用方取消 |

- 错误消息里去掉 key、地址和主机名，可以原样存、原样显示。连接错误只写错误码（如 `ECONNREFUSED`），不写 Node 带地址的原文。
- 连接用 fetch 自带的连接池：keep-alive 复用，每个 origin 不限连接数，所以不会低于并发上限。收到 `message_stop` 之后仍把流读到结束
  （最多再等 1 秒），连接才能回到池里。

### 23.4 探测与状态行（`systemModel.health`、`systemModel.status`）

- 每 `intervalSeconds` = 10 秒 `GET {base}/health` 一次，带同样的 Bearer 和版本头，超时 5 秒：200 或 404 是 up，401 是 auth_failed，
  其余状态、超时、连不上都是 down。
- 每次探测（未配置时是每一拍）都写 `wiki_model_status` 唯一的一行（id = 1），语句是 `INSERT … ON CONFLICT (id) DO UPDATE`：

| 列 | 含义 |
|---|---|
| `state` | `up` / `down` / `auth_failed` / `unconfigured` |
| `model` | 模型名；只有未配置时可以为 NULL |
| `since` | 这个状态从什么时候开始；状态和模型都没变时保持不动 |
| `last_error` | 不是 up 的原因，不含地址和 key（HTTP 状态、连接错误码、变量名）；恰好在 up 时为 NULL |
| `checked_at` | 最近一次探测；未配置时为 NULL |
| `worker_seen_at` | worker 的心跳，随每次写入更新 |

- `auth_failed` 一直保持到 worker 重启：`/health` 通常不校验 key，它恢复 200 并不说明 key 已经改好；重启时才会读到改好的 key。调用遇到 401
  时，由请求队列（P1b）调 `WikiModelStatusProbe.keyRefused` 报告。
- down 时请求留在队列里不动（§25.6），探测继续，下一次 up 就恢复。
- 只有 worker 写这一行（db-write inventory 里是一条 `ONE_ROW_BY_KEY` 语句），apiserver 只读。

### 23.5 读：`GET /api/wiki/system-model`（`systemModel.read`）

- JWT 门加 `WikiRolloutGuard`；个人访问令牌要有 `wiki:read`。读的是部署的模型，不分 space：wiki 对其开放的账号都读到同一个回答。只读。
- 回答 `{ state, model, since, checkedAt, workerSeenAt }`（`WikiSystemModelStatus`）。`state` 比状态行多一个 `worker_not_running`：没有这一行，
  或 `worker_seen_at` 已超过 `workerStaleSeconds` = 60 秒，就是它，设置页和健康行显示「wiki worker 未运行」；这时 `since` 是最后一次心跳。
- 不返回地址和 key，也不返回 `last_error`。
- P9 起多一个 `executor`：`jobs.executor.read` 的回答（§24.5 的「读」），P11 起对每个账号都是 `{ mode: 'server', serverExecutes: true }`。设置页
  据此画 System model；其余五个字段是部署的，每个账号读到的都一样。

### 23.6 `/api/metrics`（`systemModel.metrics`）

| 序列 | 类型 | 说明 |
|---|---|---|
| `orbit_wiki_model_state{state}` | gauge | 读接口给出的那个状态为 1，其余为 0 |
| `orbit_wiki_worker_heartbeat_age_seconds` | gauge | 距最后一次心跳的秒数；还没有心跳时不输出 |
| `orbit_wiki_model_calls_total{outcome}` | counter | `succeeded` / `retryable` / `unauthorized` / `other`；读请求队列的行（§25.8）|
| `orbit_wiki_model_call_duration_seconds` | summary | 0.5 与 0.95 分位、sum、count，取自结束的行（§25.8）|

- 调用都发生在不监听端口的 worker 里，所以这些数都在读 metrics 时从库里取，每个副本给出的都一样；标签值只来自闭集。

## 24. 服务端作业 `wiki_job`（服务端执行 P1b）

JSON 里是 `jobs` 一节；设计见 `docs/wiki-server-execution-design.md` §5.1、§5.4、§10。迁移 `0401_wiki_job`；实现在
`src/apiserver/src/wiki-worker/`（表访问与领取 `wiki-jobs.ts`、执行循环与种类注册 `wiki-job-executor.ts`、冒烟作业 `wiki-smoke-job.ts`）；
共享常量在 `src/shared/src/wikiJobs.ts`。P1b 到 P10 的执行器开关 `../wiki/wiki-executor-switch.ts` 在 P11 删除（24.5）。

### 24.1 表与状态

- `wiki_job`：`id`、`owner_id`、`space_id`（复合外键到 `wiki_space`，随空间删除而删）、`kind`、`input`（JSONB，作业自己的材料，
  从不含地址和 key）、`priority`（默认 0，owner 主动发起的高于后台维护；同一空间里维护优先、文章最多让一轮，见 §24.2）、
  `state`、`waiting_for`、`attempts`、`next_attempt_at`、租约三列（`lease_owner` / `lease_generation` / `lease_deadline_at`）、
  `progress`、`report`（作业结束时写报告；结束之前只暂存之前的尝试做完、重放不会再做的部分 `{ carry }`，§24.10）、`error`、`failure_kind`、
  `created_at` / `updated_at` / `started_at` / `ended_at`。
- `state`：`queued` / `running` / `waiting` / `succeeded` / `failed` / `cancelled`；`waiting_for`：`repo` / `model`（只在 waiting 时非空，
  且此时不占租约）；`failure_kind`：`infra` / `content`。本期还没有代码把作业置为 `waiting`：作业在等模型请求时保持 `running` 并续租，
  由请求的等待上限收尾；把作业停在仓库操作上（P2）或停在模型不在时的那套转换，随需要它的阶段到来。
- CHECK：租约三列与 `running` 互为条件；只有结束态有 `ended_at`；`succeeded` 没有 `error`；`report` / `progress` 是对象。
- `kind` 闭集：`verify` / `articles` / `import` / `plan_draft` / `plan_revise` / `docs_build` / `maintain`，加上本期的 `smoke`——
  只调一次模型、把答案和用量写进 `report`，是队列最短的一条端到端路径（`wiki-jobs.pg.spec.ts` 对 fake 端点跑通它）；`verify` 自 P3 起有实现（§24.7）。
  wiki 聊天（迁移 0477，C4）起多一个 `docs_follow`：跟进作业（§29）。
  还没落地的种类留在队列里：领取只取本 build 认识的种类，不会被交给一个只能失败的 worker。
- `import`（P5，§5.1 的服务端执行、契约 `jobs.kindRuns.import`）：由 runner 门的 `POST .../import-jobs` 建，输入是命令交来的 note
  和调用会话，报告就是命令打印并记下的那份（`wiki-import-job.ts`）。执行中写 `progress`（`snapshot` / `reading` / `proposing` 和计数）。
- `verify`（P3，§24.7）：由记录 op 进入 `verifying` 的那次提交建（业主重开核实也建），按会话排一条、`priority = 1`。
- `plan_draft` / `plan_revise`（P6，§21.10、契约 `jobs.kindRuns.plan_draft` / `plan_revise`）：由 `advanceWikiPlanJob`
  建，和 plan 作业同一个事务，输入是 `{ planJobId }`，优先级 1；报告是 `{ kind, planJobId, outcome, version, error, plan }`
  （`wiki-plan-draft-job.ts`）。执行中写 `progress`（`planJobId`、`attempt`、`step`）。
- 作业重放时，某个单元上一次的请求如果是因等待超限而失败的（平台的失败，不是这次调用的），就换下一个 `attempt` 再问一次；否则
  作业每次重放都会碰到同一行失败的请求，模型回来以后也永远不再问（`wikiModelRequestAttempt`，P5 补上）。

### 24.2 领取、租约、回收

- 领取是一条语句：`WITH due AS MATERIALIZED (SELECT … FOR UPDATE SKIP LOCKED) UPDATE "wiki_job" … FROM due`，候选是
  `state = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= now())`、`attempts` 没到重试上限（§24.4）、本 build 认识的种类、领取的账号
  范围之内（worker 是每个账号，§24.5）、
  且**同一空间没有在跑的作业**；每个空间只出它自己顺序里的下一个作业（优先级高的先，同一优先级先来先得，等维护的文章作业排到
  最后、不领，见下一条）；空间之间按各自的位置排——空间里按 `priority DESC, created_at, id` 排第一的那个作业的位置，不管轮到的是它
  自己还是替它走的维护；每条给一个新的 `lease_generation`，`started_at` 取第一次领取。整条领取仍是一条语句：先用 WITH 读出到期的
  排队作业和它们等不等维护，再用 `WITH due AS MATERIALIZED (SELECT … FOR UPDATE OF c SKIP LOCKED)` 读出候选，最后 `UPDATE … FROM due`。
  候选只读一次，所以 `LIMIT` 无论走哪个计划都是上限：写成 `UPDATE … FROM (SELECT …)` 的话，计划可能每扫表里一行就重跑一次子查询，每次都越过
  本语句已经改过的行，`LIMIT` 就拦不住了（`wiki-claim-reads-once.pg.spec.ts`）。
- **维护优先，文章最多让一轮**（owner 2026-10-10 定，`jobs.priority`）：一个还没被领取过的 `articles` 作业，要等它所在空间的「这一轮」
  维护——这个空间里在它之后建的第一个 `maintain` 作业（优先级不低于它）——结束：这一轮排着、跑着、因 infra 失败退避着，它都不领，
  所以这一轮先被领走，哪怕它建得晚。这一轮结束以后，再建的维护作业就按先来先得排在它后面：每个文章作业只让这一轮，不会饿死。
  生产 canary 上，每轮维护结束都会排一个文章作业，几乎所有主题的指纹都被这一轮读进的二十多个会话改了：1d4b9a86 是 673 个请求、
  156 万输入 token、1.5 小时以上；紧接着排进来的下一轮维护排在它后面，61e91611 等了 1 小时 47 分。
  - 「这一轮」往往还没建出来：维护结束时 `queueWikiArticlesAfterRun` 排进文章作业，触发器却要等 owner 关于这个空间的下一个事件才建
    下一轮。canary 上排了文章作业的 6 次运行，下一轮都在运行结束后 8.6～99.2 秒才建：1d4b9a86 在 04:27:06 排进来，61e91611 在 04:27:21
    才建；3f3a8f90 在 07:19:40 排进来、07:19:42 就被领走，96cd83f0 到 07:21:20 才建。worker 每 5 秒领取一次，文章作业照样先跑。
    触发器只靠事件、没有周期性的扫，固定的宽限盖不住这个时差，所以改成**运行结束时马上替空间再问一次触发器**（§27.1）：空间仍到期，
    下一轮就在这时建出来，紧排在文章作业后面，而这次运行还占着空间，领取一定先拿到这一轮；空间不再到期，什么都不建，文章作业在
    下一轮领取里照常跑，不多等。先排文章作业、再建下一轮，下一轮才是「在它之后建的第一个维护作业」，「只让一轮」的写法不用变。
  - 被领取过的作业（停机交还的、infra 放回队列的、停在仓库操作上的）已经轮到过，不再让；运行中的作业不受影响：变的只是领取哪个
    排队作业，不打断任何作业。空间里到期的作业都在等这一轮、而这一轮还在退避时，这个空间这次什么都不领，等这一轮到期。
  - 不改优先级：作业的模型请求带着它的优先级进全部署共用的请求队列（§25.2），给文章作业降优先级，它的请求就会排到所有别的空间的
    请求后面；`wiki_job_counts_chk` 也要求优先级不小于 0。所以不加迁移，也不加列：「这一轮」从作业行本身读出来（建作业的先后、
    `started_at`、`state`），不写任何标记。
  - owner 发起的作业（优先级 1）照旧排在维护和文章作业前面。不同空间互不影响：空间在部署队列里的位置不变，变的只是这个空间里由谁
    来占这个位置；别的空间的作业、Activity 读到的位置（§24.8）都和以前一样。
- 每次领取 `lease_deadline_at = now + 60s`，执行中每 20 秒续租一次；回写（成功、infra 重试、content 失败、停机交还）都按代数比较并交换，
  被接管的旧进程写不进任何一行。
- 过期回收：`running` 且租约过期的行回到 `queued`，`attempts + 1`，`next_attempt_at = now + 退避`（§24.4），`failure_kind = 'infra'`，
  `error` 是 `LEASE_EXPIRED: the worker holding this job stopped before settling it`；接管者从头跑这个作业，已经发出过的请求由请求行本身
  回答重放（§25.3）。回收碰到的都是没人交还的租约——worker 崩溃、被杀，或者没来得及交还就退出；停机交还的作业不经过回收（§24.3）。
- 同一空间同时只跑一个作业（下一条是唯一的例外）：领取的谓词跳过一个在跑作业的空间，`space_id` 上的部分唯一索引是数据库里同一条规则
  （0401 是 `wiki_job_space_running_key`，0477 起换成下一条的两条）；两个调度器同时读表时，输的一方拿到的是空领取，不是错误。
- **唯一的例外：跟进作业只绕开不写文档的作业**（owner 2026-11-06 定，设计 `docs/wiki-chat-design.md` §8.5，`jobs.onePerSpace`）：`docs_follow`（§29）
  可以和同一空间正在跑的 `articles`、`verify`、`import`、`smoke` 同时跑——这些作业不写 `wiki_doc_*`——遇到 `maintain`、`docs_build`、`plan_draft`、
  `plan_revise` 和另一个 `docs_follow` 照等，卡上写 `Rewrite waiting · Maintenance is running` 之类（§29.6）。所以一个空间里同时跑两个作业，只可能是
  一个 `docs_follow` 加一个不写文档的作业；别的任意两种照旧互斥，`articles` 与 `verify` 也一样（`wikiJobsMayOverlap`）。领取时取空间自己顺序里
  第一个不被在跑作业排斥的到期作业；数据库里换成两条部分唯一索引：`WHERE state = 'running' AND kind <> 'docs_follow'`（除跟进作业外至多一个）
  和 `WHERE state = 'running' AND kind IN ('maintain', 'docs_build', 'plan_draft', 'plan_revise', 'docs_follow')`（写文档的至多一个），替掉
  `wiki_job_space_running_key`（迁移 0477：`wiki_job_space_running_other_key` 与 `wiki_job_space_running_writer_key`）。`verify` 的结论在条目自己的事务里
  撤句、给节写 `stale_at`，锁序和文档写入一致（先条目、后文档），并行不会死锁成环，`src/apiserver/src/wiki-worker/wiki-docs-follow-job.pg.spec.ts` 证明了这一点。
  留下的代价：维护正在写文档时按下的仍要等它写完，等多久是设计 §14 第 2 项要量的数。
- 一个 worker 同时执行 `maxConcurrentPerWorker` = 4 个作业。

### 24.3 开机与停机

- 开机先补跑一轮：worker 启动时立刻做一遍「回收 → 领取」，把上次停机交还的、或者死掉的 worker 留下的作业接起来。
- SIGTERM（docker 30 秒宽限，设计 §5.4，owner 2026-10-07 定的方案 A：不等在途请求）：停止领取；取消在跑的作业，每个作业把自己
  **交还**（`jobs.lease.handBack`）并退出。交还是一次按领取代数比较并交换的写入：行直接回到 `queued`，租约三列和 `next_attempt_at`
  清空，`attempts` 不变，`failure_kind` 清空，`error` 写成 `WORKER_STOPPED: the worker was stopped and handed this job back; the next
  one takes it over at once, without counting an attempt`。新进程第一轮领取就能拿到它，在同一空间里照常按空间自己的顺序（§24.2）
  排序；交还的文章作业已经被领取过，不再等维护。请求那一侧照旧（§25.7）：已收到的写进 `partial`，租约截止时间设为现在，由请求的
  回收带着 partial 重新排队；重放按 `(step, unit)` 碰上原来的请求行，写入靠幂等键，不重复写。
- **停机交还不计次、不退避**（owner 2026-10-09 定：部署打断不计入尝试次数）。在此之前，停机只把租约截止时间设为现在，回收把它当成
  丢掉的租约，`attempts + 1` 再退避：2026-10-09 生产部署了 4 次，docs_build 79620f23 被打断 3 次；06:56Z 接手时它还在 30 秒的退避里，同空间
  priority 0 的文章作业先被领走，它多等了 40 多分钟。停在仓库操作上等待的作业被停机打断时同样交还（§26.6）。只有被停机打断的那次
  尝试能交还：worker 崩溃，或者交还没写进库就退出的，租约自然过期，照旧由回收计次、退避（§24.2）。
- 交还前做完的、重放不会再做的部分（写成的主题和节、记下的结论、推进游标之前的流水线）在做完时就已暂存在作业行的 `report` 里
  （`{ carry }`），重放结束时并进报告：报告是整个作业的，不只是接回之后那一段（§24.10）。
- 交还的原因在读者那里：交还只写作业行，不写运行行和游标，`consecutive_failures` 不动，健康行不会因此变成 failing（维护作业的运行仍算
  进行中）；Activity 的 Runs 卡把它画成排队中的一行和它排在第几，`nextAttemptAt` 为空，不显示「retrying in」，排队的行也不显示 `error`；
  `orbit wiki import` 等待时把它当作「its last try said: …」打印，`attempts` 不变，部署不会让命令以「has failed 3 times」放弃等待。

### 24.4 失败与退避

| 失败 | 处理 |
| --- | --- |
| infra（端点不可达、5xx、429、runner 离线、worker 崩溃即租约自然过期（§24.2）、等待超限）| 回到 `queued`，`attempts + 1`，`next_attempt_at = now + backoffSeconds[attempts]`（0 / 10 / 30 秒；`attempts` 是这次失败之前已有的次数），不计入连续失败 |
| worker 停机（部署、重启时的 SIGTERM）| 不是失败：作业交还（§24.3），直接回到 `queued`，`attempts` 不变，不退避，不计入连续失败，也不向重试上限靠近（owner 2026-10-09 定）|
| content（模型给不出可解析的结果、服务端拒绝）| 结束：`state = 'failed'`、`failure_kind = 'content'`、`ended_at`，计入连续失败 |
| 作业的请求等待超过步骤上限 | 请求以 `other` 失败（§25.5），作业读到后按 infra 处理 |

- 本 build 不认识的错误（不是作业自己抛的两类）按 infra 处理：宁可重试，不拿它去计空间的连续失败。
- **重试上限**（`jobs.retry.limit`，2026-10-09）：没有作业会被无限地放回队列。第 `maxAttempts` = 10 次尝试以 infra 失败时，作业不再回队，
  而是结束：`state = 'failed'`、`failure_kind = 'infra'`、`ended_at`，`attempts` 算上这一次，`error` 是「Ended after <n> attempts: <最后一次的错误>」
  （至多 2,000 字），Activity 的 Runs 卡显示它（§24.8）。按上面的退避，大约是 runner 连不上四分钟、System model 不在半小时以上。
  本 build 不认识的错误（断言不成立、类型错误这类）照样先按 infra 重试，以防只是偶发，但第 `unexpectedMaxAttempts` = 3 次时就这样结束，
  错误里写明是意外的错误：再试只会再碰上它。有模型调用用完预算的那次尝试也一样，第 `timedOutMaxAttempts` = 3 次时结束（§25.5）。2026-10-09 之前没有上限，docs_build 作业 79620f23 的写入器断言不成立，空间每空出来一次
  就再失败一次。
- 执行器结束它自己收尾的那次尝试；租约回收或仓库操作的等待把作业放回队列时已经到了上限的，领取不会再拿它（§24.2），worker 的下一轮把它
  结束。两种情况都在同一个事务里收尾等着它的行（`wiki-worker/wiki-jobs.ts` 的 `settleWikiJobRows`；P11 删掉的回退清扫也用过它，§24.9）：它名下排队或
  在跑的模型请求和仓库操作取消；maintain 作业的运行行记为 `failed` / `infra`、写上错误，不计连续失败，游标没动，下一次运行会重读这次没读完的
  内容；plan_draft / plan_revise / docs_build 作业的 plan 作业以失败结束、写上错误，仍保留 `job_id`——plan 页显示起草或生成失败，owner 的
  下次请求会建新的。
- **作业写出去的模型产出不带 NUL**（`jobs.serverWrites`，2026-10-09）：作业从模型回答里得出、交给共用写入者的东西，一律先去掉 U+0000
  再交——文档的节、脚注和处置（`WikiDocs.write`）、文章（`WikiArticles.write`）、changeset 的 op（维护和导入的 `submitChangeset`）、
  核实结论（`recordVerifications`）、plan 草稿与修改建议、plan 作业结束时带的最后一稿和错误、维护运行的报告和错误。做法和 runner 门对
  runner 回报的处理一样（`runner-api/strip-nul.ts`）。作业自己行上的 progress、report、error，以及一次调用的 error，也这样写。
  模型可能把展示给它的代码里的 NUL 抄进回答：回答本身按模型发来的原样保存、原样解析（§25.1），所以 JSON 字符串里的原始 NUL 照样解析
  失败，和 Go 的解析器一样；模型写成 `\u0000` 的，在交给写入者时去掉，不再以 22P05 写入失败。（runner 门上 wiki 的写入路由当初不做这一步，
  遇到这种写入会回 500；那些路由已随旧路径在 P11 删除。）

### 24.5 执行器开关 `jobs.executor`

P11（2026-10-19；owner 2026-10-18 在卡片 34iAuONJEvJY2LIpuSMu4 上的决定）删除：服务端执行每个账号的 wiki，没有开关（`jobs.executor.removed`）。
`ORBIT_WIKI_EXECUTOR`、`ORBIT_WIKI_EXECUTOR_CANARY_OWNERS` 没有代码再读——compose 不再把它们传给 apiserver 和 wiki-worker，部署的 `.env` 里
还留着它们也不改变任何事，删不删由部署决定——apiserver 启动时为不再服务的账号取消在途作业的清扫也随之删除（§24.9）。P1b 到 P10 之间，开关
决定谁跑一个账号的 wiki：`runner`（默认）是它的维护会话，`canary` 是 `ORBIT_WIKI_EXECUTOR_CANARY_OWNERS` 名单里的账号走服务端，`server` 是每个
账号都走服务端。

- **没有回去的路**（`jobs.executor.noWayBack`）：runner 的维护会话和它的流水线都已删除（P11），没有可以退回的路径。要暂停 wiki 的模型工作，
  就停掉 `wiki-worker` 容器——它的作业和模型请求在队列里等，什么都不丢，worker 的心跳旧过 `systemModel.status.workerStaleSeconds` 后客户端
  显示 worker 未运行（§23.5）——或者关掉 wiki（`ORBIT_WIKI=off`，宿主上是 `ORBIT_WIKI_MODE=off`，§11 的灰度）。
- **读（`jobs.executor.read`，P9）**：读接口告诉提问的账号 `{ mode, serverExecutes }`，P11 起对每个账号都是 `{ mode: 'server', serverExecutes: true }`
  （`src/shared/src/wikiJobs.ts` 的 `WIKI_EXECUTOR_READ`）。`mode` 仍是 `modes`（`runner` / `canary` / `server`）之一：前两个是 P11 之前的控制面
  才会说的，那时开关把账号留在 runner 上，`serverExecutes` 就是 false。`GET /api/wiki/system-model` 和 `GET /api/wiki/spaces/:id/health` 都带它；
  客户端在 `serverExecutes` 为真时画服务端的设置、Runs 卡和状态行的服务端原因——P11 起的服务端总是这样；读不到它（还在加载、控制面说别的、
  或是没有这个字段的旧控制面）时，这些都不画。三端为 runner 模式准备的画法在 2026-10-19 删除（任务 34iFf4zifQFM8anHrjpFW），不画别的来代替：
  没有 provider 可选、可看，没有 runner 的说法，也没有 plan 作业的 provider 和它等的任务。

### 24.6 运行行与计数

- `wiki_maintenance_run.job_id` 与 `wiki_plan_job.job_id` 记下跑出这一行的作业；两个表的 `task_id` 自 0401 起可空，CHECK 要求已开始的行
  恰好有一个来源（plan job 在 `queued` / `held` 时豁免——它两个都还没有）。
- 健康行与每日计数按运行行统计（`jobs.runRows.count`）：当天的运行是这个 space 的 `maintain` 作业自 UTC 零点起建出的运行行，不论结局，
  减去追赶进行中跑在本地端点上、失败或被截断的（`wikiMaintenanceRunsToday`）。服务端统一建运行之前由维护任务建的运行没有作业，不计数。
  plan 作业从不计数。
- 运行不建任务、不建会话：不占 `runnerActiveTurns`，runner 在其中只做仓库操作（§26）。

### 24.7 核实作业：Automatic 的 op 由服务端核实（服务端执行 P3）

JSON 里是 `jobs.kindRuns.verify`、`jobs.make`、`agentSurface.verify.serverExecution`、`reviewModes.verification.who.server`；设计见
`docs/wiki-server-execution-design.md` §2.2、§8。实现在 `src/apiserver/src/wiki-worker/`（提示词与结论解析 `wiki-verify.ts`、作业
`wiki-verify-job.ts`、建作业端 `../wiki/wiki-verify-jobs.ts`）；测试是 `wiki-verify.spec.ts`（从 `src/runner-go/wiki_verify_test.go`
逐条改写来的）与端到端的 `wiki-verify-job.pg.spec.ts`。

**会话侧的门关上了（`servedBy`，P3 第 2 版；P11 起对每个会话）**：runner 门不再交出核实的材料——`GET …/verifications` 返回空页，带
`servedBy: "server"` 与 `waiting`（这个会话还有几条 op 在等），服务端执行之前的旧版 `orbit wiki verify` 读到空列表就停下，不会用会话自己的
provider 去调模型；`POST …/verifications/request` 让会话请服务端核实一次，返回它等的那条作业（同一 space+session 只排一条，所以重复请求还是
那条）。`submitChangeset` 的回答同样带 `servedBy: "server"`，`wiki_propose` 对会话的说明随之改成「由服务端核实，结论会自己到，不需要跑命令」。
收会话结论的 `POST …/verifications` 在 P11 删除（P3 到 P10 之间它对服务端执行的账号回 409 `WIKI_SERVER_EXECUTES`）；P3 到 P10 之间，执行器开关
留在 runner 上的账号这些字段一律不出现，维护会话也照旧读自己的列表、自己报结论。

**什么时候建作业**

- 一次提交里只要有 op 因为 Automatic 落成 `verifying`，就在这次提交的事务**提交之后**建一个 `verify` 作业：`input = { sessionId }`，
  `priority = 1`——提议的那个会话正在等这条结论，而 space 在这条结论到来之前不认这次提议（`jobs.make`、`jobs.priority`）。
- 作业的身份是**提出 op 的那个会话**：结论只认提出者的 op（§7.4），作业不是会话，所以它带着会话 id 去读、去写，写下的行 authored
  `system`，因为这是服务端用自己的账号做的（`reviewModes.verification.who.server`）。
- 同一 space 同一会话同时只有一个**排队中**的 verify 作业：作业跑起来时才读"此刻在等的 op"，所以排队期间又来一次提交搭这班车；
  作业已经在跑之后进来的 op 会有自己的作业（同一 space 一次只跑一个作业，排在后面）。
- 业主重开核实（§7.5，`POST /api/wiki/spaces/:id/verifications/reopen`）把 op 送回 `verifying` 时同样建作业：那些 op 所属的会话
  多半早就结束了，结论仍然得有人去问。
- 维护运行提议的 op 不建作业（本节末）。P3 到 P10 之间，执行器开关不为这个账号开（`runner`）时也不建，由会话自己跑 `orbit wiki verify`。

**作业做什么**

- 逐页读该会话在这个 space 里等待核实的 op（`listVerifications`，一页 `rules.verificationListMax` 条），证据用服务端自己的读取器：
  同一条列表路由、同一份 `wiki-verify-evidence.ts` 的取文本、脱敏与截断。
- 每个 op 组装一条提示（`wiki-verify.ts`，移植自 runner 的 `wikiVerifyPrompt`，逐句相同：条目、每条出处的原文、可判重复的条目按
  E1…En 编号），经请求队列问 System model：一条 op 一个请求，`step = verify`、`unit = op id`，所以作业重放时已经答过的请求直接复用。
- 回答照 runner 原来的严格程度解析：**读不成结论就什么都不报**，这个 op 记进 `report.failures`，继续等下一次（09-30 的教训：89 个里 1 个没结论
  不该让整次运行失败）。作业因此以 `succeeded` 结束，`report` 是 `{ kind, spaceId, mode, model, looked, verified, supported, partial,
  unsupported, duplicate, failed, failures[{opId, why, refused}], stopped, usage }`。
- 结论走 `recordVerifications`（唯一的结论写入方）：supported 按 Auto 生效并推送、partial 记 Unreviewed、unsupported 驳回并留理由、
  duplicate 把出处追到它指向的那条——和别的结论同一条写入路径、同一份留痕。
- space 不再是 Automatic 就地停下（`stopped` 写明），剩下的继续等。单条 op 的调用以"这不是平台的错"的方式结束（队列的 content 类）
  算这个 op 的失败，不算整次的失败；平台的错照 §24.4 回队列重试。
- P8 的维护运行调用同一个函数的另外两个参数：维护的第二遍（带着 `refused` 的 retry 后缀再问一次，`unit = <op id>#retry`，§27.3）
  和收养（`adopt`，最多 50 条）。收养那一遍的结论也带着 `adopt` 写（2026-10-11 起）：写入方在运行能收养的 op 里找它，已结束会话的
  op 和已结束作业的 op 都在其中（§7.4）。之前结论不带 `adopt`，写入方只在作业自己的 op 里找，收养到的会话 op 也被 404 拒掉。

**会话这一侧**

- 会话不必再跑 `orbit wiki verify`：发起提交就有结论。命令保留，含义是"请求服务端核实并等结果"（`agentSurface.verify.serverExecution`，§11）：
  它调 `POST …/verifications/request`，再读列表的 `waiting` 直到归零，自己不调模型；列表不说 `servedBy: "server"` 的服务端当作太旧拒绝。
  P11 起 runner 上没有别的写法：`--model`、`--effort`、`--max` 与自带的干净 Claude Code 都已删除。
- 维护运行不是会话：它在 worker 自己的进程里核实自己的 op（§27.3 第 7 步，P8 起），所以它的提交不为它建作业。

**compose 里的执行器开关**

P11（2026-10-19）删除（24.5）：compose 不再把 `ORBIT_WIKI_EXECUTOR`、`ORBIT_WIKI_EXECUTOR_CANARY_OWNERS` 传给任何服务。P3 到 P10 之间它们同时给
apiserver 和 wiki-worker——一个建作业、一个领作业，两个进程对同一账号必须给出同一个答案——默认 `runner`，改成 `canary` 或 `server` 是 owner
的事（设计 §10）。

### 24.8 Activity 的读：`GET /api/wiki/spaces/:id/jobs`（`jobs.read`，服务端执行 P9）

服务端的运行没有任务、也没有会话可打开（设计 §2.2）：它在做什么——步骤、调用、在哪里排队——都在 Activity 里，Runs 卡和运行页读的就是
这条。实现在 `src/apiserver/src/wiki/wiki-job-reads.ts`，用户门在 `wiki/wiki-jobs.controller.ts`；共享类型 `WikiJobsRead` 在
`src/shared/src/wikiJobs.ts`。

- 只给 space 的 owner（JWT 门加 `WikiRolloutGuard`；个人访问令牌要有 `wiki:read`）；别的账号的 space 是普通的 404。只读。
- 回答 `{ spaceId, jobs }`：这个空间最新的 `limits.jobs` = 10 行 `wiki_job`，按 `created_at` 新的在前。每行：

| 字段 | 含义 |
|---|---|
| `id`、`kind`、`state`、`waitingFor`、`priority`、`attempts` | 作业行本身 |
| `createdAt`、`updatedAt`、`startedAt`、`endedAt`、`nextAttemptAt` | 时间；`nextAttemptAt` 是 infra 失败后下一次重试的时间 |
| `failureKind`、`error` | 失败的类别和原因 |
| `ahead` | 排队（`queued`）时：部署里按领取顺序（§24.2）排在它前面的排队作业数——各空间的作业占 `priority DESC, created_at, id` 给的位置，由空间自己的顺序决定谁占哪个：等维护的文章作业占这一轮维护的位置，维护占它的；其余状态为 null |
| `progress` | 流水线自己写的进度（§24.1）读成 `{ step, done, total }`：写了 `done` / `total` 的照读；导入的形状（`notes`、`read`、`failed`）读成「读完或放弃的 note / 交来的 note」；没写为 null |
| `calls` | 它的调用按状态计数（`total`、`queued`、`running`、`succeeded`、`failed`、`cancelled`），加上报出的输入、输出 token 合计 |
| `nextCall` | 它排队的调用里队列最先轮到的那个：`{ ahead, enqueuedAt }`；没有排队的为 null |
| `requests` | 按 `enqueued_at` 最新的 `limits.callsPerJob` = 40 个调用，旧的在前；没列出的由 `calls.total` 计着 |

- 每个调用只有元数据：`id`、`step`、`unit`、`attempt`、`attempts`、`state`、`enqueuedAt`、`startedAt`、`endedAt`、`inputTokens`、
  `outputTokens`、`httpStatus`、`error`、`errorKind`，排队时再加 `ahead`——部署里按队列的领取顺序（`priority DESC, enqueued_at, id`）
  排在它前面的排队请求数，不论是谁的。排队时长从 `enqueuedAt` 到 `startedAt`（排队中到现在），耗时从 `startedAt` 到 `endedAt`
  （执行中到现在）；`startedAt` 是第一次领取的，所以重试花的时间算在这个调用自己身上。
- **不出这条读的**：调用本身（system prompt、prompt、`max_tokens`）、`request_sha256`、`answer` 和 `partial`；两张表的租约列；作业的
  `input` 和 `report`；队列里排在前面的是谁；System model 的地址和 key——两张表的任何一行都不含它们（§23.3：队列的错误消息不写
  key、地址和主机名）。

### 24.9 回退：不再服务的账号，在途作业由 apiserver 启动清扫收尾（`jobs.executor.rollback`）

P11（2026-10-19）删除：没有执行器开关（24.5），也就没有「不再服务的账号」。apiserver 启动时的清扫（`wiki/wiki-executor-sweep.ts`，契约原来的
`jobs.executor.rollback`）随开关去掉——它是为 2026-10-08 的回退事故加的：开关改回 `runner` 后，服务端在途的 `maintain` 作业没人收尾，
堵住了空间 runner 路径的维护。它收尾用的 `settleWikiJobRows` 留着：作业到了重试上限时仍由它在同一个事务里收尾等着它的请求、仓库操作、运行行
和 plan 作业（24.4）。**没有回退**（`jobs.executor.noWayBack`）：要暂停 wiki 的模型工作，停掉 `wiki-worker` 容器（作业和模型请求在队列里等，
界面显示 worker 未运行），或用 `ORBIT_WIKI=off`（宿主 `ORBIT_WIKI_MODE=off`）关掉 wiki。

### 24.10 报告汇总整个作业：交还与重放（`jobs.carry`，2026-10-10）

作业的 `report` 是整个作业的，不是最后一次尝试的。worker 停机交还（§24.3）、infra 放回队列（§24.4）、租约过期被接管（§24.2）、
停在仓库操作上（§26.6），作业都从计划重新跑，而计划里已经没有之前的尝试做完的部分：写完的主题不再 changed，写完的节靠指纹 unchanged，
有了结论的 op 不再等核实，游标已经越过读过的会话。在此之前 report 只算最后那次尝试：生产 canary（P10，2026-10-10）上 articles 3f3a8f90
报 15 个主题、250 篇，按请求行数实际是 20 个主题、370 篇；f917aef5 报 11 个主题、217 篇，实际 15 个、300 篇。每次部署都交还正在跑的
作业，Activity 里这些运行的数字因此经常偏小。

- **暂存在 `report` 里**（`jobs.carry.where`）：作业没结束时，`report` 只放 `{ carry }`——之前的尝试做完、重放不会再做的部分。没有任何读
  在作业结束前显示它：Activity 的作业读根本不读 `report`（§24.8），导入的读只对导入作业返回它，而导入作业什么都不暂存；作业结束时报告
  覆盖它。所以不加列、不加迁移。`progress` 不行：docs_build、plan、导入的进度上报每次整个覆盖它，Activity 的列表读也每次都读它。
  正在跑的尝试随做随写：每做完一项写一次，按领取代数比较并交换（和 `progress` 一样），不带 U+0000。下一次尝试开始时读出，结束时并进
  报告。同一次尝试里并行写成的几节，写入一个接一个（`wikiJobCarryWriter`），后写的不会被先写的覆盖；流水线等写入落库才往下走，所以
  停机打断时没有写到一半的。成功、content 失败时报告覆盖它；重试上限结束时清空——这种结束以前就没有报告（P11 删掉的回退清扫取消作业时也清空）。
- **各种作业带什么**（`jobs.carry.kinds`）：
  - `articles`：写成或发现已写成的主题（各篇和统计照原样）、推导出的主题、写入时的 ref。报告里每个主题一次，按计划的顺序；本次
    尝试又拿起的主题以本次为准；本次没有要写的主题时，ref 用之前的。没写成的主题不带：它仍是 changed，重放会再拿起。
  - `verify`：服务端记下的结论，按结论计数——这些 op 不在重放读的列表里了。`looked`、`verified` 和各结论数加上带过来的；没有结论的 op
    不带，重放会再问。
  - `docs_build`：写成的节（各节的结果照原样）和每篇最后一次写入的回答。重放按指纹判为 unchanged、而指纹正是之前写入时那个的节，
    算回 written，每节一次；plan 作业的构建报告（`plan.jobs.buildReport`）同样是整个构建的。
  - `maintain`：游标推进写成之后，这次尝试读的会话、dossier、抽出的条目、记下和拒绝的 op、游标动没动（重放从推进后的游标读，不再读
    这些）；每一条记下的结论（运行自己的和收养的）；文档步写成的节、拿起的节和原因、撤回的路径和句子、存下的 plan 提议、在文档步
    花的时间。锚点不进 `carry`：重放在同一提交上把之前检查过的条目算作 skipped，报告从条目本身读回——检查时间晚于运行第一次开始的，
    就是这次运行查的（同一空间同时只有一次运行，服务端执行的账号没有别人记锚点检查），算作检查过、不算 skipped。
  - `docs_follow`：写成的节，照报告的样子（§29.7）。重放不再给按压的节写 `stale_at`，所以不会写第二遍；合并的节已经写在当前提交上，重放不再拿起；
    报告每节一次，结果是写下它的那次尝试的。
  - `import`、`plan_draft` / `plan_revise`、`smoke` 不带：导入的输入固定，重放把每条 note 再读一遍（请求复用），提议同一批 op、用
    同一个幂等键，报告本来就是整个作业的；plan 作业的材料第一次就存在 plan 作业上，重放问同样的问题、从第一轮重走一遍（请求复用），
    tokens 本来就按作业的全部请求算，seconds 从 plan 作业开始算；smoke 只调一次。
- **calls 与 usage**：从作业自己的 `wiki_model_request` 行算，每行一次。重放碰上之前的尝试建的行，不会再建，所以复用的请求不重复计；
  之前的尝试发出、重放没有再问的请求也算。`articles` 算答过的请求；`docs_build` 和 `maintain` 还算以调用自己的原因失败的（被拒、超出
  预算），不算等待超限失败的（那是平台的，重放换下一个 attempt 再问）。`maintain` 的 `tokens` 是运行的每一次模型调用、每次一回，文档步
  的 `docs.tokens` 是其中文档各步和 plan 提议的。在此之前，文档步的调用在运行的 tokens 里算了两遍，核实的第二遍也按 `looked` 计了次
  （那一遍的请求和第一遍同一个单元，队列以「already exists with a different call」拒绝，并没有问模型）。第二遍改用自己的单元
  （`<opId>#retry`，§27.3）以后，它的请求和别的调用一样计数。
- **未变、失败照旧**：没做完的数（失败的主题和节、没给出结论的 op、等下一次运行的）是最后一次尝试的；带过来的只有做完的部分，所以作业
  的成败不变，写出的内容也不变。
- **seconds**：`docs_build` 的 seconds 从作业第一次被领取算到结束，`maintain` 的从运行第一次开始算起，和 plan 作业一样；`maintain`
  文档步的 `docs.seconds` 是各次尝试在文档步花的时间之和。
- **维护运行欠的文章**：`finishWikiMaintenanceJob` 按运行的报告判断这次运行是否记下过 op（`articles.regeneration`），读的是整个运行的
  报告：op 在交还前记下、重放什么都没记的运行，结束时照样排文章作业，和没被打断的运行一样。
- **pg spec**：`wiki-articles-job`、`wiki-verify-job`、`wiki-docs-build-job` 各一个，`wiki-maintain-job` 四个（停在文档步、停在运行自己的
  两个结论之间、停在一个 op 的调用上而它的近邻随后被这次运行的结论上线、停在两次锚点操作之间）：在中途让 worker 停机交还，下一个
  worker 接回跑完，报告和同样形状的空间上一口气跑完的作业一致：运行自己的每个结论只算一次，停机时还在等的 op 由重放核实（§27.3）；
  问题在交还期间变了的那个 op 多一次调用，报告照实计入。

## 25. 模型请求队列 `wiki_model_request`（服务端执行 P1b）

JSON 里是 `modelQueue` 一节；设计见 `docs/wiki-server-execution-design.md` §5.2、§5.4、§5.5、§6。迁移 `0401_wiki_job`；实现在
`src/apiserver/src/wiki-worker/`（表访问与领取 `wiki-model-queue.ts`、调度与执行循环 `wiki-model-queue.service.ts`、`pg_notify` 监听
`wiki-model-notify.ts`）；共享常量在 `src/shared/src/wikiJobs.ts`。

### 25.1 表与身份

- `wiki_model_request`：`id`、`job_id`（外键到 `wiki_job`，随作业删除而删）、`owner_id`、`space_id`、`step`、`unit`、`attempt`、
  `attempts`、`priority`、`request`（`{ system, prompt, maxTokens }`）与 `request_sha256`、`state`、租约三列、`enqueued_at`、
  `not_before`、`started_at`、`ended_at`、`answer`、`partial`、`input_tokens`、`output_tokens`、`http_status`、`error`、`error_kind`，
  以及 `material`（迁移 `0482_wiki_model_request_material`，§25.3）。
- `request` 里的 system 或 prompt 含 U+0000 时——prompt 带着仓库的原文，源文件里可能有 NUL（§26.4）——两段都按 UTF-8 字节的 base64 存，
  旁边写 `encoding: "base64"`；领取时解码，发给模型的就是流水线拼出的那次调用，逐字节相同。`request_sha256` 按调用
  本身算，不按列里存的形式（`modelQueue.requestEncoding`）。
- `answer` 和 `partial` 含 U+0000 时——模型可能把代码里的 NUL 抄进回答——按 UTF-8 字节的 base64 存，`answer_encoding` /
  `partial_encoding`（迁移 `0412_wiki_stored_text_encoding`）说明怎么读回；每个读者都解码，流水线解析的就是模型发来的原文
  （`modelQueue.answerEncoding`）。2026-10-09 之前，回答里有原始 NUL 时写入以 22021 失败，调用一直 running 到租约过期再重问。
- `(job_id, step, unit, attempt)` 唯一，`(step, unit)` 是这次调用在作业里的地址；`attempt` 是这一单元的第几次（真重做才 +1），
  `attempts` 是这一行被跑过几次（租约过期和可重试失败各记一次，退避读它）。
- `state`：`queued` / `running` / `succeeded` / `failed` / `cancelled`；`error_kind`：`retryable` / `unauthorized` / `other`。
- CHECK：租约三列与 `running` 互为条件；`succeeded` 当且仅当有 `answer` 和 `ended_at`；`partial` 只在非 `cancelled` 的行上。

### 25.2 全局并发与公平（`modelQueue.concurrency`）

- `ORBIT_WIKI_MODEL_CONCURRENCY`（默认 4）是整个部署在途请求的上限，与有几个 worker 无关。
- 调度器在一个事务里领取（`claimWikiModelRequests`）：先 `pg_advisory_xact_lock` 拿全队列一把锁；数出 `state = 'running' AND
  lease_deadline_at > now()` 的行数 r；只领 `N − r` 条（哪次领取都不会越过上限）；候选按 `priority DESC, enqueued_at, id`，
  `FOR UPDATE SKIP LOCKED`，放在 `WITH due AS MATERIALIZED` 里只读一次（§24.2），每条给一个新的 `lease_generation`。
- 同一优先级先来先得；每个作业最多 `maxInFlightPerJob` = 4 条在途，避免一个作业占满队列。

### 25.3 请求即断点

- 流水线对 `(step, unit)` 只发一次：重发同一次调用会「撞上」那一行（`enqueueWikiModelRequest` 的 `ON CONFLICT` 返回已有行的 id），
  再等它（`WikiModelRequestQueue.whenSettled`）——已成功的直接用它的答案，还在排队或执行中的继续等。作业被回收后重跑，已经答过的
  调用不会再发一次。
- 同一单元带着不同的调用再次出现（`request_sha256` 不同）是错误：答案不是这次问的问题，作业按 content 失败。
- 一行可以带着这次调用是从什么拼出来的（`material`，可空的 jsonb 对象，`modelQueue.material`）：调用方建行时写，之后不改，撞上已有行
  时用已有行的。`wikiModelRequestsAsked` 按下一次提问会撞上的那一行把调用和 `material` 一起读回。维护作业给每个 session 的第一个问题
  存案卷（`extract` 存交出的案卷，不含 notes；`claims` 存 notes 和它的文件），重放时问上一次问过的问题，并按当时的案卷读答案
  （§27.4）。其他调用都是 null；jsonb 存不下的不存。作业读取不读出它（`jobs.read.never`）。2026-11-06 生产主机 CPU 打满，orbit space
  的两次维护丢了 lease 被重放，重放按新多出的记录重建案卷，同一单元问了另一个问题，被拒，两轮都失败；这一列就是为此加的。

### 25.4 执行与租约（`modelQueue.lease`）

- 领取时 `lease_deadline_at = now + 60s`；执行中每 20 秒续租；每 5 秒把目前收到的文本写回 `partial`（只有变长了才写）。
- 结束按代数比较并交换：成功写 `answer` 和两组 token（`state = 'succeeded'`）；失败按类处理（§25.5）。被接管后迟到的写不进任何一行，
  接管者重发这次调用。
- 租约过期的 `running` 行回到 `queued`，`attempts + 1`，**保留 partial**；下一次领取带着已经收到的部分重发。

### 25.5 失败、退避与等待上限

| 情况 | 处理 |
| --- | --- |
| `retryable`（5xx、429、连接失败、空闲断开、流提前结束）| 回到 `queued`，`attempts + 1`，`not_before = now + backoffSeconds[attempts]`（0 / 10 / 30 秒；`attempts` 是这次失败之前已有的次数）。流中途报错一共试 `streamServerErrorMaxAttempts`（3）次，最后一次以 `failed` / `retryable` 结束；作业读到后按 infra 处理 |
| 预算用完，又没有陷进循环（`retry.timedOut`）| 也是平台的（服务太慢），但只调一次：它已经占了一个名额整整一个预算，请求当场以 `failed` / `retryable` 结束；这次尝试不再问别的，作业按 infra 重试，重放换下一个 attempt 再问，到第 `jobs.retry.timedOutMaxAttempts` = 3 次有调用超时的尝试就结束。最坏情况：一个单元占 3 个预算（15 分钟的步骤是 45 分钟），一个作业占 3 × 4 个在途调用 × 预算（3 小时名额时间；按 10 次尝试算是 10 小时）|
| `unauthorized`（401、authentication_error）| 回到 `queued`（等部署方改 key，不是这条请求的错），并把拒绝报给状态探测：状态转 `auth_failed`，队列停领（§25.6）|
| `other`（不是事件流、陷进重复循环、其它错误）| 结束：`state = 'failed'`、`error_kind = 'other'`；作业读到后按 content 处理 |

- 等待上限（`waitLimit`，模型让请求等多久）：`extract*` / `claims*` / `docs*` 180 秒、`import*` 600 秒、`plan*` 1200 秒，
  其余 900 秒。只算两种等待：模型状态不是 `up`（从这个状态开始时算，请求入队更晚就从 `enqueued_at` 算）；状态是 `up` 但调用一再失败
  （`retryable` 失败满 3 次后，从第一次调用 `started_at` 算到最后一次失败后的 `not_before`）。排在别的调用后面的时间不算：模型在答时每次调用都有预算，
  队伍总会往前走，所以模型忙只让作业变慢，不让它失败（2026-12-18 四个空间同时跑，三个作业只因排队用完了 10 次尝试）。
  超过它的请求以 `other` 失败，错误文案以「the request waited past its step's limit」开头；作业读到这个前缀就按
  infra 失败处理（稍后重试），所以模型长时间不在时是以一次失败的作业收场，而不是永远挂着。
- 单次调用的预算（`callBudget`，设计 §6）：`docs*` 20 分钟、`plan*` 60 分钟，其余 15 分钟；另加合同里的空闲断开。

### 25.6 暂停与恢复

- 每一轮领取前读一次 `wiki_model_status`（§23.4）：状态不是 `up` 就不领——`down` 和 `auth_failed` 期间请求留在队列里不动。
- `down` 会自愈：探测继续，下一次 `up` 之后的领取自动继续；`auth_failed` 保持到 worker 重启（那时才读到改好的 key）。

### 25.7 停机与唤醒

- SIGTERM：停止领取；取消在途的调用，每个把已收到的文本写进 `partial`、把租约截止时间设为现在，让新进程的回收立刻接手并带着 partial
  重发（方案 A，不等在途请求）。
- 结束的请求用 `pg_notify` 在 `wiki_model_request` 频道上广播自己的 id；worker 用一条专用的 LISTEN 连接（照
  `realtime/realtime.service.ts`）唤醒等待的作业，另有 2 秒一次的轮询兜底——通知丢了只丢延迟，不丢答案。

### 25.8 `/api/metrics`（`modelQueue.metrics`）

| 序列 | 类型 | 说明 |
|---|---|---|
| `orbit_wiki_model_calls_total{outcome}` | counter | 按行的现状读：成功行是 `succeeded`，失败行是它 `error_kind` 的类，失败后重排队的行在成功或超限之前算在失败的那一类 |
| `orbit_wiki_model_call_duration_seconds` | summary | 结束的行从 `started_at` 到 `ended_at` 的耗时（0.5 / 0.95 分位、sum、count）|
| `orbit_wiki_model_queue_depth` | gauge | 排队中的请求数 |
| `orbit_wiki_model_requests_in_flight` | gauge | 当下在途（租约未过期）的请求数，不会超过并发上限 |
| `orbit_wiki_model_request_wait_seconds` | summary | 结束的行从 `enqueued_at` 到 `started_at` 的排队时长 |
| `orbit_wiki_model_request_run_seconds` | summary | 结束的行从 `started_at` 到 `ended_at` 的执行时长 |
| `orbit_wiki_model_request_tokens_total{direction}` | counter | 成功调用花掉的 token（input / output）|
| `orbit_wiki_model_request_errors_total{status}` | counter | 失败的调用按 HTTP 状态分；没有回答的失败（连接、超时）是 `none` |

- 与 §23.6 同理：全部在读 metrics 时从库里取，每个副本一致；标签值来自闭集，状态标签是行里的状态码（这条序列本来就是讲状态码的）。

## 26. 仓库操作 `wiki_repo_op`、快照缓存与原文缓存（服务端执行 P2）

JSON 里是 `repoOps` 一节；设计见 `docs/wiki-server-execution-design.md` §4.3 和 §7。迁移 `0402_wiki_repo_op`（操作、分片暂存与快照缓存）
、`0406_wiki_repo_file`（按 (space, sha, path) 保存读到的原文）和 `0412_wiki_stored_text_encoding`（原文怎么读回）；服务端实现在
`src/apiserver/src/wiki-worker/`（表、领取、结算、快照与原文缓存 `wiki-repo-ops.ts`、`pg_notify` 监听 `wiki-repo-op-notify.ts`、
两个通道共用的 LISTEN 连接 `wiki-notify-channel.ts`），runner 侧在 `src/runner-go/wiki_repo_ops.go`（四种操作复用
`wiki_plan_repo.go` 的索引和 `wiki_anchors.go` 的锚点检查）；共享常量在 `src/shared/src/wikiRepoOps.ts`。
仓库分档（`docs/wiki-repo-tiers-design.md`，2026-11-11）加了失败的原因（26.7）、文件夹快照（26.8）和探测（26.9），runner 侧在
`wiki_repo_folder.go` 与 `wiki_repo_probe.go`，迁移 `0521_wiki_repo_snapshot_source` 与 `0530_wiki_repo_probe`。
什么算源文件、索引里记它的什么（八种语言，2026-12-04）在 26.10。

### 26.1 表与状态

- `wiki_repo_op`：`id`、`job_id`（复合外键到 `wiki_job`，作业删掉它也跟着删；0530 起可以为空，只有 `probe` 可以不挂作业，`wiki_repo_op_job_chk`）、`owner_id`、`space_id`（复合外键到 `wiki_space`）、
  `workspace_id`（复合外键到 `workspace`：读的是它的 `work_dir`，路由按它的 `runner_id`）、`runner_id`（领取时写入，接管时刷新）、
  `kind`、`input`（JSONB，从不含地址和 key）、`state`、租约四列（`lease_owner` / `claim_generation` / `claimed_at` / `heartbeat_at`）、
  `result`、`error`、`created_at` / `updated_at` / `ended_at`。
- `state`：`queued` / `running` / `succeeded` / `failed` / `cancelled`；`kind`：`snapshot` / `read` / `diff` / `anchors` / `probe` / `grep`（0530 加 `probe`，2312 加 `grep`）。
- CHECK：租约三列（owner、claimed_at、heartbeat_at）与 `running` 互为条件；只有结束态有 `ended_at`；`succeeded` 没有 `error`；
  `input` / `result` 是对象。
- 领取**不占槽位**：仓库操作不是任务也不是会话，`runnerActiveTurns`（runner 上 RUNNING 的会话数）在领取前后不变
  （`wiki-repo-ops.pg.spec.ts` 断言）。

### 26.2 下发：心跳与路由

- 能力 `wiki-repo-op/v1`（`src/runner-go/transport.go` 声明，服务端 `WIKI_REPO_OP_CAPABILITY`）。没有声明它的 runner 什么都拿不到：
  操作留在队列里，等它的步骤挂起，健康行说「升级 runner」（§26.6）。没有 `leaseOwner`、正在 drain 的进程同样什么都拿不到——
  这不是错误，是一台机器普通的状态。
- 第二个能力 `wiki-repo-op-read/v1`（`WIKI_REPO_OP_READ_CAPABILITY`，owner 2026-10-08）：声明了它的 runner，`read` 回答的是指定 sha 上的
  整个文件。只声明 `wiki-repo-op/v1` 的 runner 照旧能领到操作，只是 `read` 只给每个文件的前 `boundedChars`（22,000）字——服务端照旧处理，
  健康行给出同一个「升级 runner」的原因（§26.6）。
- 第三个能力 `wiki-repo-op-folder/v1`（`repoOps.folderCapability`，`WIKI_REPO_OP_FOLDER_CAPABILITY`，runner 侧 `wikiRepoOpFolderCapabilityV1`）：
  入队时（`enqueueWikiRepoOp`）只有 workspace 的 runner 声明了它，服务端才在操作的 `input` 里写 `allowFolder: true`，**每一种操作都写**。
  带它的 runner 遇到不是 git checkout 的工作目录，按文件夹读（26.8），而不是以 `not_git` 失败。没声明它的 runner 照旧答 `not_git`，
  维护运行按 `sessions` 档跑，运行行的 detail 写 `Upgrade the runner to read folders`。
- 第五个能力 `wiki-repo-op-grep/v1`（`repoOps.grepCapability`，`WIKI_REPO_OP_GREP_CAPABILITY`）：只有声明了它的 runner 领得到 `grep`——wiki 研究的内容搜索（`repoOps.kindRuns.grep`，上限见 `repoOps.grep`；git 上是 `git grep` 在快照 commit，文件夹上读文件夹的现状）。没声明的 runner，研究不提供 grep 这一看法。
- 第四个能力 `wiki-repo-op-probe/v1`（`repoOps.probeCapability`，`WIKI_REPO_OP_PROBE_CAPABILITY`）：只有声明了它的 runner 领得到 `probe`（26.9）；
  旧 runner 不认识这个种类，会先 fetch 再报错，所以服务端根本不问它。
- 领取照集成作业：一条 `WITH candidate AS (SELECT … JOIN workspace w ON w.id = o.workspace_id
  WHERE w.runner_id = <本机> AND (state = 'queued' OR (state = 'running' AND heartbeat_at < now - 60s AND lease_owner <> <本进程>))
  ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE "wiki_repo_op" … FROM candidate`，每条给一个新代数。**每次心跳最多 2 个**，两个 apiserver 同时心跳时
  在 `SKIP LOCKED` 上错开，而不是互相等待。
- 按 `workspace.runner_id` 路由，`work_dir` 与空间记录的 `repo_url_norm`、`root_commit_sha` 一起下发：runner 读的是自己的
  checkout，检查也是在自己的 checkout 上做的。
- 入队时 `notifyRunnerWake`（与集成作业同一条通道，事务内发出、提交时投递），机器立刻心跳一次，而不是等 30 秒。

### 26.3 回写：三条路由与租约代数

| 路由 | 作用 |
|---|---|
| `POST /runner/wiki/repo-ops/:id/progress` | 续租：`heartbeat_at` 只在 `(runner_id, lease_owner, claim_generation)` 还对得上、且仍在 `running` 时写入 |
| `POST /runner/wiki/repo-ops/:id/fragments` | 分片上传：一片一次调用，同一把租约锁；按 `(op_id, ordinal)` 幂等，重发一片就是同一片 |
| `POST /runner/wiki/repo-ops/:id/result` | 结算：先按代数比较并交换（`updateMany` 的谓词就是租约），再写结果与快照缓存 |

- 过期的回写（换过 owner、换过代数、换过 runner，或行已终结）得到 **409 `STALE_CLAIM`**，什么都不写；结果重复到达（回包丢了）
  不算错误，回答行里已有的状态。没有这条操作的账号得到 404。
- 结算与它引发的一切在同一个事务里：快照的载荷变成空间的那一份、暂存分片删掉、`pg_notify` 发出。读者看不到「已结算但字节不齐」。
- **写不进去的回写，操作要收尾**（`repoOps.unsettled`，2026-10-09）：结果或分片被拒（**400 `INVALID_RESULT`**），或者数据库存不下
  （**422 `UNSTORABLE_RESULT`**：数据库拒绝了这次写入——存不下的值、约束——原因里写 SQLSTATE），在回答之前先按 runner 回写时的租约
  代数把操作收尾成 `failed`、原因写在 `error` 上，删掉暂存分片并发 `pg_notify`。runner 收到 4xx 就不再重发；等这个操作的作业被通知
  叫醒，马上看到失败，不再等满 300 秒。之后 runner 再发同一个结果，回答行里的状态（`accepted: false, state: 'failed'`）。
- 两种情况不收尾：`STALE_CLAIM`（409）和 404——操作不是这台 runner 的；数据库回滚的冲突、或者数据库自己出问题
  （`classifyTransactionFault` 的 TRANSIENT 和 RESOURCE）——写入没有发生，不是被拒，路由回 503 / 500，runner 照旧重发。收尾本身失败时，
  原来的错误照旧回给 runner。
- 2026-10-09 之前，数据库拒绝的结果回 500：runner 再发五次后放弃，操作一直停在 running，租约挂着，没有任何东西收尾。

### 26.4 分片上传、快照缓存与原文缓存

- API 的请求体上限 10 MB（`src/apiserver/src/main.ts`），所以一份回答大于 `inlineBytes`（4 MiB）时走分片：每片不超过
  `fragmentBytes`（2 MiB），按 3 MiB 的整数倍切字符（不会把一个字符切成两半）；服务端按 ordinal 拼回、按 sha256 和字节数与结果
  对照，全部通过才落库。整份上限 `maxSnapshotBytes`（64 MiB）。**快照的索引和 `read` 的回答用同一套**：读很多文件时整份回答可能
  超过一个请求体，就以同样的方式分片上传和拼回。
- 缓存 `wiki_repo_snapshot`（每空间一行：`sha`、`digest`、`size_bytes`、`fragment_count`）与它保存载荷的
  `wiki_repo_snapshot_fragment`（按 ordinal）。**每个空间只留最近一份**：新的整份替换旧的，外键把旧的分片一起带走；空间删除时
  随复合外键一起删。没有路由返回它的内容，只对 owner 可见（设计 §9），发给模型前过共享脱敏器。
- 缓存 `wiki_repo_file`（`0406`）：一行一个 `(space, sha, path)`——`state`（`found` / `cut` / `missing` / `too_large`）、`content`（`found`
  和 `cut` 时的原文，至多一个文件的上限）、`size_bytes`（该 sha 上文件的大小）。**同一份原文只从 runner 读一次**：命中缓存就不再下发
  `read`。新的快照落地时，这个空间只留它那个 sha 的行（和快照一起换代）；空间删除时随复合外键一起删。`cut` 是只声明了
  `wiki-repo-op/v1` 的 runner 给的窗口：读旧路径的调用者能用，声明了整文件能力的调用者按未命中重新读。
- 上传途中死掉的进程不会破坏缓存：分片先落在 `wiki_repo_op_fragment`（挂在操作上，随操作删），只有结算那一刻才写缓存。
- **原文逐字节保存**（`repoOps.storedText`，迁移 `0412_wiki_stored_text_encoding`，2026-10-09）：Postgres 的 `text` 和 `jsonb`
  都存不下 U+0000（22021 / 22P05），源文件里却可能有——main 上有 3 个文件在字面量里带原始 NUL。`wiki_repo_file.content_encoding`
  说明 `content` 怎么读回：`text` 是原样（没有 NUL 的文件，以及此前缓存的每一行），`base64` 是原文 UTF-8 字节的 base64（含 NUL 的文件）。
  读缓存时解码，所以交给文档构建、plan 的符号回退和维护的文本，和 runner 上 `git show` 打印的逐字节相同。
- 操作自己的 `result` 从不写原始回答：read 和 snapshot 结算后只留下结算的结果（read 每项的 state 和字数，快照的 sha、字节数、digest、
  分片数），原文和索引在缓存里。diff 的路径和 anchors 的状态就是回答本身，原样留下——它们不会有 NUL。
- 孤立的代理项（JSON 能写成 `\ud800`，但没有任何字节序列解码成它；runner 的编码器把非法字节写成 U+FFFD）不是 runner 读到的文本：
  出现在 read 的路径或原文、分片、快照索引、diff 或 anchors 的结果里，一律按 `INVALID_RESULT` 拒绝。分片和快照索引是 JSON 文本，NUL
  在里面写作 `\u0000`，出现原始的 U+0000 也同样拒绝；树里的路径不会有 NUL。

### 26.5 读取：指定 sha 上的整个文件（owner 2026-10-08）

- 一项（`read` 的一个 item）：不给上限时回答的是**该 sha 上的整个文件**。单个文件上限 `wholeFileBytes`（2 MiB）；更大的文件不截断，
  而是「缺失并注明原因」：`found: false`、`reason: "too_large"` 和它的大小，服务端照缺失处理。
- 一次请求：不再有「一节材料」的读取上限。服务端按快照给出的大小打包（`operationBytes`，4 MiB 一份），一份回答超过 `inlineBytes`
  就分片（§26.4）。runner 只对声明了 `wiki-repo-op-read/v1` 的调用者这么回答。
- 只声明 `wiki-repo-op/v1` 的 runner：一项最多 `boundedChars`（22,000 字），整份回答不超过 `sectionChars`（22,000 字），超出的截断并标
  `truncated`；服务端照旧处理（截断按缺失并写明），健康行给出升级原因。
- **每节材料的切取上限**（文档一节 `docSectionChars` 4,200 字、合同 `contractChars` 2,500 字、一节材料 `sectionChars` 22,000 字）仍然是
  服务端切取材料时的规则：plan 和文档构建照旧按这些数字给模型材料，它们不再是读取的上限。
- 带 `section` 的 item 仍然可以要一节：它按一节回答，缓存里记作 `cut`（不是整个文件）。

### 26.6 等待：pg_notify 与健康行

- 作业要用仓库时 `waitForWikiRepoOpAsJob`：作业先落到 `waiting` / `waiting_for = 'repo'`，**交出租约**（等的是别的东西，
  就不该占着租约）；操作结算的通知（`wiki_repo_op` 通道）一到就把它放回 `queued`，领取用新代数接手，流水线从头重放，答案已经在缓存里。
  等待本身超时是 infra 失败：作业回 `queued`、`attempts + 1`、`failure_kind = 'infra'`、理由写在行上；
  操作留在队列里给下一次尝试。轮询是兜底，不是主路径。worker 停机时等待立即结束（`WikiRepoOpWaitCancelled`），不再空转到超时；
  这不是失败，作业按 §24.3 交还：回 `queued`，`attempts` 不变，不退避，`error` 写明停机交还（owner 2026-10-09 定），操作同样留着给重放。
- 导入的快照是例外（§5.1、契约 `import.server.snapshot`）：持着租约有上限地等，等不到就用 space 已有的快照或不带锚点，
  所以 runner 不在时，导入只是少了新快照，不会卡住。
- **没人会收尾的操作由 worker 清扫**（`repoOps.abandoned`，2026-10-09）：wiki-worker 每一轮（领取之前）把仍在 running、但再没有谁会结算的
  操作收尾成 `failed`，原因写在行上：它的作业已经结束（succeeded / failed / cancelled），
  或者它的租约已经沉默了 `abandonedSeconds`（900 秒）。两种都至少沉默过接管窗口（60 秒），不抢在快要到达的结果前面；每收尾一条都在
  `wiki_repo_op` 通道上通知。之后才到的结果，回答行里的状态。runner 只在上传分片时续租，一个作业等一个操作最多 300 秒，所以沉默
  15 分钟的租约，只能是 runner 放弃了它或者已经不在。2026-10-09 canary 留下的 3 条读取（作业 ba63b441 早已结束）属于第一种：部署后
  worker 的第一轮就把它们收尾。
- 健康行新增 `wikiRepo`：`GET /api/wiki/spaces/:id/health` 的回答多一个 `repo` 字段（`look` / `workspace` / `runner` / `pending`），
  `look` 取 `ready` / `no_workspace` / `runner_missing` / `runner_offline` / `runner_upgrade`。`runner_upgrade` 就是「升级 runner」，它盖两种
  机器：没有声明 `wiki-repo-op/v1` 的（什么都领不到，需要仓库的步骤会挂起），和只声明了它、没有声明 `wiki-repo-op-read/v1` 的
  （照旧只读到 22,000 字）。`runner` 字段里的 `capability` 和 `wholeFile` 把这两者分开：前者说这台机器能不能领，后者说它读不读整个文件。

### 26.7 档位与失败的原因（`repoOps.tiers`、`repoOps.reasons`，设计 §2、§6）

- **档位**（`repoOps.tiers.names`）：维护运行每次读出来的结果，不是设置。
  - `git`：space 仓库的 git checkout，照分档之前一样读 origin/main（安全检查、fetch 锁、读缓存都不变）；
  - `folder`：目录在、不是 git checkout（或是没有 origin 的 git checkout，space 没有仓库地址），由声明了 `wiki-repo-op-folder/v1` 的 runner 扫描（26.8），快照以树哈希为名。条目、游标、路径与
    符号锚点、文档都照 git 档；提交锚点不核，保留上一次的检查；
  - `sessions`：仓库什么都读不到，运行只从会话学。没有快照；代码锚点保留上一次的检查、仍然待核；文档一步跳过（`docs.skipped no_repository`）。
    没有别的失败时运行照样 `succeeded`：读得少不是运行的失败；
  - `wrong_repository`：读到的是别的仓库（原因是 `wrong_repository`、`root_mismatch` 或 `path_overlap`），运行只做 `sessions` 档做的事。
- 记在运行行的 `repo_tier`、`repo_reason`（0514，`wiki_maintenance_run_repo_tier_chk` 限定四个档位；探测之前为 null，每次尝试开始时清空）
  和 `repo_detail`、`repo_checked_at`（0519），以及运行报告的 `repo {tier, reason}`；`git` 时 reason 为 null。
- **原因**（`repoOps.reasons`），服务端按它分类，不再从错误文字里猜：

  | 类别 | 原因 | 怎么处理 |
  |---|---|---|
  | 前提（`premise`） | `no_workspace`、`runner_missing`、`runner_offline`、`runner_upgrade`（服务端自己读的 readiness，`looks`）；`no_work_dir`、`not_found`、`not_git`、`too_many_files`、`fetch_refused`（runner 的失败回答） | 不重试：运行当场不带仓库继续，作业不再试（不占 `jobs.retry.limit`），这次运行不再问 runner；档位 `sessions` |
  | 前提，别的仓库（`wrongRepository`） | `wrong_repository`（origin 不是 space 的地址，或 space 有地址而 checkout 没有 origin）、`root_mismatch`（不从 space 的第一个提交开始）、`path_overlap`（26.8） | 同上；档位 `wrong_repository` |
  | 瞬时（`transient`） | `fetch_failed`（网络）、`op_timeout`（操作没在等待内结算）、`runner_lost`（领着它的 runner 沉默，服务端收尾）、`folder_moved`（读的途中文件夹变了）、`op_failed`（服务端不认识的失败） | 按 `repoOps.probe` 重试（§27.3 第 1 步）：这次尝试按 infra 结束，退避后再试；本作业的快照累计 `maxAttempts`（3）次没成功后，按最后一次的原因走 `sessions` 档 |

- **回写**：runner 的失败结果在 `error` 旁边带 `reason`（`{state: 'failed', error, reason}`）。服务端认识的原因写进失败行的 `result.reason`，
  不认识的不写。分档之前的 runner 不带原因，按它的文字读（`wikiRepoFailureReason`）：`names no working directory` → `no_work_dir`，
  ` is not a git checkout` → `not_git`，` is a clone of …, not of the space's repository` → `wrong_repository`，`does not start from the space's first commit` →
  `root_mismatch`，`git authentication failed` → `fetch_refused`，`could not fetch origin's default branch` → `fetch_failed`，服务端自己的
  `the runner's claim has been silent since` → `runner_lost`；都不是就是 `op_failed`。
- 有 origin 却 fetch 失败的 git checkout 不降成扫目录：它是 `fetch_failed` 或 `fetch_refused`。没有 origin 这个远端的 git checkout 不 fetch
  （设计 §2.1 的「本地 git」）：space 没有仓库地址、输入带 `allowFolder` 时按 `folder` 档扫工作目录（26.8，索引带 `noOrigin: true`，`repo_detail` 是
  `<dir> has no origin remote, so it is read as a folder`）；space 有仓库地址时以 `wrong_repository` 失败，错误写
  `<dir> has no origin remote, so it cannot be checked against <repo>`，`repo_detail` 是 `<dir> has no origin remote, so it cannot be checked against this wiki's repository`，
  只问一次、不重试。没有 `allowFolder` 的输入照旧 fetch，以 `fetch_failed` 失败。

### 26.8 文件夹快照（`repoOps.folder`，设计 §2.3、§4、§5）

- **走目录**：从工作目录往下走，不跟随符号链接（指向文件的、指向目录的、目录里的、目录外的都不跟），不出工作目录；只记普通文件和目录。
- **排除**：先用内置排除表 `exclude`（`.git`、`.env`、`.env.*`、`*.pem`、`*.key`、`*.p12`、`id_rsa*`、`id_ed25519*`、`.ssh/`、`.aws/`、`.npmrc`、
  `.netrc`、`node_modules/`、`.venv/`、`venv/`、`__pycache__/`、`target/`、`dist/`、`build/`、`.next/`、`.gradle/`、`DerivedData/`），按名字在任意深度匹配，
  以 `/` 结尾的只匹配目录；它在任何 `.gitignore` 之前生效，`.gitignore` 不能把它排除的东西加回来。再按 git 的规则读目录里每一层的 `.gitignore`（没有 `.git` 也读）。
- **文件**：前 8 KB 里有 NUL 的是二进制：只记路径、大小和 hash，不读文本。单个文件的文本仍以 `repoOps.read.wholeFileBytes`（2 MB）为上限。
- **文件数**：`maxFiles`（100,000，按排除之后的数）。超过就不建快照，操作以 `too_many_files` 失败，运行按 `sessions` 档跑。
- **索引**：和 git 快照的索引相同，另加 `source: 'folder'`（git 快照没有这个字段，读作 git）、每个文件的 `hash`（内容的 sha256，二进制也算），
  `commits` 是空数组，`date` 是建快照的时间；从没有 origin 的 git checkout 读出的另加 `noOrigin: true`。`wiki_repo_snapshot.source`（0521，`git` 或 `folder`，默认 `git`）记下它是哪一种。
- **树哈希**：每个文件一行 `path NUL size NUL sha256(content) LF`，按路径排序拼起来取 sha1，40 位十六进制。它就是快照的 sha，所以 `skipSha`、
  按 `(space, sha, path)` 的原文缓存和快照换代都照 git 档。
- **读**：在树哈希上读之前，runner 先重新扫描；树哈希变了就以 `folder_moved` 失败。维护运行为此重建一次快照（每次运行一次），在新的树哈希上
  再读；再变一次，这次尝试按 infra 结束（`REPO_OP_FAILED`），作业按退避重试。文件夹没有历史，也就没有 `diff`：写于别的 sha 的文档节都当作
  可能变了，交给节的指纹判断（§27.3 第 9 步）。
- **锚点**：`path` 是存在的文件、或下面有文件的目录（排除之后的树里）；`symbol` 照 `git grep -w -F -I` 的按路径顺序第一处和同样的区域哈希；
  `commit` 在文件夹上不核、不下发，保留上一次的检查。核出的检查记 `source: 'folder'`，`ref` 是树哈希；这样的检查只在同一个树哈希的文件夹上成立
  （`anchorRules.verify.skip`），git 档的运行会重核。
- **路径重合度**（`minPathOverlap` 0.5）：space 已有一份快照（git 或 folder）时，文件夹快照落地之前先算 `|新路径 ∩ 旧路径| / |旧路径|`
  （`wikiRepoPathOverlap`）。不到 0.5 就不落地，操作以 `path_overlap` 失败，错误写 `<dir> shares N% of its files with the last snapshot of <repo>`，
  运行按 `wrong_repository` 档跑。从没有过快照的 space 直接接受第一份。owner 在设置里按 `Use this folder`（§27.1 的 `maintenance.run`，
  `acceptFolder: true`）时，这一次的快照跳过比对直接落地，以后就和它比。

### 26.9 探测（`repoOps.kinds.probe`、`maintenance.probe`，设计 §7.3）

- **种类 `probe`**：只回答工作目录会按哪一档读，别的都不做：不 fetch、不建快照、不读文件。git checkout 的 origin 是 space 的 `repo.urlNorm`、
  它已有的历史（检出的提交，否则上次 fetch 留下的 origin 默认分支）从 `rootCommitSha` 开始，就答 `{tier: 'git', origin}`；目录在、不是 git，
  或是没有 origin 的 git checkout 而 space 没有仓库地址，答 `{tier: 'folder'}`；其余以原因失败：`no_work_dir`、`not_found`、`wrong_repository`（文字里写着
  另一个 origin，或 `<dir> has no origin remote, so it cannot be checked against <repo>`）、`root_mismatch`。
  只交给声明了 `wiki-repo-op-probe/v1` 的 runner；由设置发起，不挂作业（`job_id` 为空，0530）。
- **路由** `POST /api/wiki/spaces/:id/maintenance/probe`，请求 `{ workspaceId }`（设置表单要选的那个，不必是维护现在用的）。只给 space 的 owner，
  走用户门、不带会话头（`WIKI_OWNER_CHANNEL_ONLY`），不收个人访问令牌；别的账号的 space 或 workspace 是普通的 404。
- 只有 runner 在心跳、且声明了探测能力时才问它，最多等 `repoOps.probe.waitSeconds`（15 秒）；否则什么都不问。
- **回答** `WikiRepoProbeAnswer { workspaceId, tier, reason, origin, tone, title, note, canTurnOn, checkedAt }`（`wikiRepoProbeAnswer`）：

  | tone | 何时 | 文案 | `canTurnOn` |
  |---|---|---|---|
  | `ok`（绿） | `git` | `Git checkout of <origin>` | true |
  | `folder`（紫） | `folder` | `Folder, not git` / `Entries and code checks work. Commit anchors are not checked.` | true |
  | `paused`（琥珀） | `sessions`：`not_found`、`no_work_dir` | `wikiRepoDetail` 那一句（`<dir> was not found on <runner>`）/ `Maintenance can still learn from sessions. Code checks wait until the folder is back.` | true |
  | `wrong`（红） | `wrong_repository`：`wrong_repository`、`root_mismatch` | `<dir> is a clone of <url>, not this wiki's repository` | false |
  | `unchecked`（灰） | tier 为 null：runner 不在线、太旧、没有或不答 | `Could not check: <runner> is offline` 等 | true |

- **打开维护**：把维护打开、或维护开着时换 workspace 的 `PATCH /api/wiki/spaces/:id`，先问同一个探测；`canTurnOn` 为 false 时以 409
  `WIKI_MAINTENANCE_WRONG_REPOSITORY` 拒绝，消息就是探测的那一句，什么都不写。`POST /api/wiki/spaces` 不问：要问的 space 还不存在，
  而且它的表单只列这个仓库的 workspace。

### 26.10 什么算源文件，索引里记它的什么（`repoOps.source`，`docs/wiki-space-isolation-design.md` 计划第 5 步）

索引里关于代码的东西，是源文件和它们的声明。原来只读 Go、TypeScript、Swift：plan 在 Java 文件里点名的符号全被检查闸拒绝，而且列不出这个文件
声明了什么。现在读八种语言。读声明的是 runner（`src/runner-go/wiki_plan_repo.go` 的 `wikiPlanLanguageTable`），列文件、核引用的是服务端
（`src/apiserver/src/wiki-worker/wiki-plan-repo.ts`）；「什么算源文件」两边按同一张表回答，表在契约里，shared 的 `WIKI_REPO_SOURCE` 照抄。

- **一张表，按扩展名**（`languages`）：

  | 语言 | 扩展名 | 自己的测试（`tests`） | 主源码集（`main`） |
  |---|---|---|---|
  | Go | `.go` | — | — |
  | TypeScript | `.ts`、`.tsx` | — | — |
  | Swift | `.swift` | — | — |
  | Java | `.java` | 测试源码集；`*Test.java`、`*Tests.java`、`*TestCase.java`、`*ITCase.java`、`*IT.java` | `src/main/`、`src/*Main/` |
  | Kotlin | `.kt`、`.kts` | 测试源码集；`*Test.kt`、`*Tests.kt` | 同上 |
  | Scala | `.scala` | 测试源码集；`*Spec.scala`、`*Test.scala`、`*Tests.scala`、`*Suite.scala` | 同上 |
  | Python | `.py` | `tests/` 目录；`test_*.py`、`*_test.py`、`conftest.py`、`tests.py` | — |
  | SQL | `.sql` | 测试源码集；`test/`、`tests/` 目录 | — |

  测试源码集是构建工具的写法：`src/test/`、`src/it/`、`src/testFixtures/` 这样的 `src/test*/`，和 `src/androidTest/`、`src/jvmTest/` 这样的
  `src/*Test*/`。`testFile`、`tests`、`main`、`vendored` 都是对仓库根起的路径的正则，Go 的 regexp 和 JavaScript 的 RegExp（`u`）读法相同。
- **规则**（`rule`）：扩展名属于某种语言、不是测试、也不是构建写出来的，才是源文件。对每种语言都问：路径里没有 `node_modules/`，不匹配
  `testFile`（`.spec.ts`、`_test.go`、`.fixture.json`、`/Tests/`、`/testdata/` 等，原有的）。给自己的测试起了名字的五种语言再问三件：
  1. 匹配 `tests` 的是测试——除非同时匹配 `main`：主源码集里的文件叫什么都是源文件（JUnit 自己的 `Test.java`、Spark 的 `WindowSpec.scala`）。
  2. 匹配 `vendored` 的不是源文件：`.gradle/`、`__pycache__/`、`.venv/`、`venv/`，任意深度。
  3. 在 `buildOutput` 列的目录之下、而且这个目录旁边有它的构建文件的，是构建写出来的（`buildOutputRule`）：`target/` 旁边有 `pom.xml` 或
     `build.sbt`，`build/` 旁边有 `build.gradle`、`build.gradle.kts`、`setup.py` 或 `pyproject.toml`。只按名字排除不行——包也会叫 build 或
     target（`com/google/devtools/build`），那是源文件。这一件要看整棵树才答得了，所以两边都拿快照自己的文件清单来问
     （runner 的 `wikiPlanBuilt`，服务端的 `WikiPlanRepo.isSource`）。文件夹档的走目录在提问之前就按名字把这些目录在任意深度排除了（26.8 的
     `exclude`），所以文件夹里叫 `target` 的包不进索引。

  Go、TypeScript、Swift 没有自己的测试规则：照加入另外五种之前原样读，这三件一件也不问它们——它们原有的索引逐字节不变
  （`wiki-plan.fixture.json` 没有改动）。
- **入口**：模块结构里算作入口（`entry points and wiring`）的文件名加了 `pom.xml`、`build.gradle`、`build.gradle.kts`、`build.sbt`、`pyproject.toml`、`setup.py`。
- **模块结构放得进上限**（`wiki-plan-repo.ts` 的 `layoutText`；上限是 21.10 的材料上限，32,000 / 26,000 字符）：源文件清单按包、按路径顺序
  一个目录一行地列，原来超出上限就从末尾截。SQL 和 Python 算作源文件以后，一次迁移一个目录的仓库（Prisma：几百个
  `migrations/<名字>/migration.sql`）加上 `docs/` 下成堆的脚本，在 `src/` 的第一个包之前就把上限用完了——plan 拿到的结构里一个程序都没有。
  现在两条：
  1. 同一个父目录下超过 40 个兄弟目录放着同名的一组文件，合成一行：`- <父目录>/*/ (N directories): <文件名>`。照别的行那样「目录加文件名」
     拼出来的路径（`…/migrations/*/migration.sql`）是这棵树上的 glob，检查闸认。40 个以内照旧一个目录一行。父目录下有了这样一串以后，
     它其余的子目录里彼此放着同名文件的（比如那十几个多带一个 `down.sql` 的迁移），哪怕只有两个也各合成一行：它们是同一类东西，一个一行地列
     会把这个包分到的字符占掉。文件独一份的子目录，和没有这样一串的父目录下的子目录，照旧一个一行。
  2. 整篇超出上限时，让的是各包的清单：顶层目录、包与入口、数据模型照写，余下的字符各包的清单平分，短清单用不完的让给长的；截短的清单只留
     开头的若干整行，末尾注明 `… (rest of <包> omitted)`。于是每个包都在结构里。只有当一份连包的标题和这一行都放不下时（上限远小于 plan
     用的数，或者包有几百个），才照旧从末尾截。

  放得进上限的结构一个字不变（`wiki-plan.fixture.json` 的三段 `layout/*` 没有改动）。测试是 `wiki-plan-layout.spec.ts`。
- **符号怎么写**（`symbols.spelling`）：照 plan 引用它、检查闸比较它的写法——类型写裸名，成员写 `Type.member`，不属于任何类型的函数写
  `name()`，常量写裸名。正则级、一次一行：声明在格式化工具放它的地方才认——顶层，或直接缩进在某个类型里面；文件私有或类型私有的不列。
  Java、Kotlin、Scala、Python 按缩进读嵌套，注释里的、跨行字符串里的和只有括号的行不算声明。

  | 语言 | 列什么 |
  |---|---|
  | Go | 类型、函数 `name()`、方法 `Type.name`、顶层的 const 与 var（原有） |
  | TypeScript | 导出的类及其公开方法 `Class.name`（Nest 路由写在处理方法旁边：`Class.name [GET /api/…]`）、导出的函数 `name()`、导出的常量、接口、类型、枚举（原有） |
  | Swift | struct、class、enum、protocol、actor，扩展写 `ext Name`，非 private 的函数 `name()`（原有） |
  | Java | 类、接口、枚举、record、注解类型，嵌套的也算；每个类型的方法和常量（大写命名并赋了值的字段）写 `Type.name`。不列构造器，不列 private |
  | Kotlin | 类、接口、object、类型别名，嵌套的也算；类型的函数和 `const val` 写 `Type.name`，伴生对象的成员记在类型自己名下；扩展写 `Receiver.name`；顶层函数 `name()`，顶层的 `val` 写名字。不列 private |
  | Scala | 类、trait、object、枚举、类型别名，嵌套的也算；类型的方法写 `Type.name`，它的常量（大写开头的 `val`）同样；顶层方法 `name()`，顶层的 `val` 写名字。只对自己私有的不列，`private[pkg]` 列 |
  | Python | 类及其方法 `Class.name`，模块级函数 `name()`，常量——模块级赋值的全大写名字，类里的写 `Class.NAME`。下划线开头的不列 |
  | SQL | `CREATE` 语句点名的东西：表、视图（物化视图也算）、索引写名字，函数和存储过程写 `name()`；写了 schema 的带上，引号去掉 |
- **单个源文件的大小上限**（`maxFileBytes`、`maxFileRule`，2 MB = 2,097,152 字节）：超过它的源文件不读声明。取这个数，是因为单个文件的读取
  本来就停在这里（26.5 的 `read.wholeFileBytes`），索引里不会列出一个之后谁也读不到的文件；本仓库最大的手写源文件约 1 MB，而数据仓库的
  `.sql` 转储和生成代码能到几百 MB。runner 在向 git 要 blob 之前按 `git ls-tree -l` 给的大小决定（`wikiPlanSourceFileBytes`），超限的 blob
  一个字节也不读；恰好等于上限的照读。文件夹档的扫描本来就不留超过这个数的原文。超限的文件照旧在快照的文件清单里（带大小），在模块结构里算
  源文件，索引不列它的任何声明。在它里面点名的符号**被拒绝**：服务端不为它走下面的原文兜底，不要它的原文（`wiki-plan-repo.ts` 的
  `hasText`）。更老的 runner 做的快照仍可能列出这种文件的声明，索引列了的照样接受。文档和契约不受这个上限约束。
- **检查闸没有改**：`wiki-plan-gate.ts` 照旧——索引列了的符号接受；索引没列的，读该 sha 上的文件原文，名字的每一段都是原文里的一个词才接受；
  否则拒绝，并列出这个文件声明了什么。变的只是索引现在装着什么。
- **版本错位**（`skew`）：比某种语言更老的 runner 做的快照不列这种语言的符号。服务端照样把这些文件算作源文件（它只看路径，不看索引），所以模块
  结构里有它们；在里面点名的符号照上面「索引没列」的办法定。服务端已经有的 sha 不重做快照（`input.skipSha`），符号随升级后的 runner 索引的
  下一个提交到来。
- **跟进作业也读得到它们**：合并改到的文件要是文本，才另给一节当材料（§29.3；`wiki-docs-follow-job.ts` 的 `WIKI_DOCS_FOLLOW_TEXT_FILE`）。
  这张扩展名清单是在索引读 Scala 之前写的，漏了 `.scala`：改了 Scala 文件的合并，到不了没点名这个文件的节。现在补上，而且表里每种语言的
  扩展名都得在这张清单里（`wiki-docs-follow-job.spec.ts`）。
- **文档写作者找符号所在的行**（`writer`；`wiki-docs-writer.ts` 的 `wikiDocSymbolLine`，22.11 第 2 步）：这五种语言照上面的写法找。
  `Type.member` 从声明这个类型的那一行找起：先看这一行本身（record 的分量、case class 的参数、data class 的属性），再往下，函数先于同名的值；
  Kotlin 的扩展按接收者找；只有名字的，哪里声明就在哪里，写成 `name()` 的先找函数。SQL 找点名它的 `CREATE` 语句：先按符号写的全名，再只按
  最后一段（索引带着文件里写的 schema，plan 不一定带）。Go、Swift、TypeScript 的找法没有动。
  runner 自己的写作者在 P11 就删了，那时还不读这五种语言：冻结的 `src/shared/src/wiki-docs-build.fixture.json` 里没有它们，这次也没有改它。
  这五种换一个办法由 runner 钉住——写 `wiki-plan-languages.fixture.json` 的那个 Go 测试，把索引里每个符号声明在文件的第几行也写进去
  （`lines`，`wikiPlanDeclaringLines`），服务端的 `wiki-docs-writer.spec.ts` 要在同一行找到每一个。
- **钉住它的测试**：契约 ↔ shared 的 `WIKI_REPO_SOURCE`（`wikiContract.spec.ts`）↔ runner 的表（`TestWikiPlanLanguagesAreTheContracts`）。
  `src/shared/src/wiki-plan-languages.fixture.json` 是八种语言的一棵树：`files` 手写；`sources`、`index`、`lines` 由 runner 写
  （在 `src/runner-go` 里 `ORBIT_UPDATE_WIKI_LANGUAGES_FIXTURE=1 go test -run TestWikiPlanLanguagesFixtureIsTheRunnersSnapshot .`），`paths` 和
  `built` 是 runner 自己的路径用例（`wiki_plan_repo_lang_test.go`）。平时那个测试拿 runner 的快照和它逐字节比；服务端的
  `wiki-plan-golden.spec.ts`（源文件、模块结构、检查闸在五种语言上各接受一个声明了的符号、拒绝一个没声明的）、`wiki-plan-wholefile.spec.ts`
  （老 runner 的快照）和 `wiki-docs-writer.spec.ts` 读的是同一份。

## 27. 服务端执行的维护运行：`maintain` 作业（服务端执行 P8）

JSON 里是 `maintenance.job.server` 和 `jobs.kindRuns.maintain`；迁移 `0407_wiki_maintain_job`；设计见
`docs/wiki-server-execution-design.md` §5、§5.5 和 §8。服务端实现在 `src/apiserver/src/wiki-worker/`：
`wiki-maintain.ts`（抽取的提示词、离题判定、逐条检查、引文定位、重问、分批与熔断的算术）、
`wiki-maintain-plan.ts`（一次 plan 修改建议：提示词、解析、在快照那个提交的原文里按 runner 原来的判法检查）、`wiki-maintain-job.ts`（整条流水线）；
触发与运行行的收尾在 `src/apiserver/src/wiki/wiki-maintenance-run.ts`。runner 侧原来的同一套逻辑（`wiki_maintain.go` 与 `wiki_maintain_docs.go`）
到 P10 为止和它并存，P11 删除：维护运行只有这一条路。

### 27.1 触发：建作业，不建任务

- `considerWikiMaintenance` 的判定照 §19.1（到期、当日次数、队列余量、期望位置），写入是 `MaintenanceJobWriter.makeJob`：一个 `wiki_job`（`kind = maintain`，
  `input = { runId }`，优先级 0，排在本空间比它早建、还没被领取过的文章作业前面，那个文章作业只让这一轮，§24.2）和它名下的
  `wiki_maintenance_run` 行（`job_id` 写在同一事务里，
  `wiki_maintenance_run_maker_chk` 要求每行恰好一个建者），**不建任务、不建会话**。空间行 `FOR NO KEY UPDATE` 是它的锁：
  两个事实同时到达只建一个作业，进行中的 `maintain` 作业挡住下一次（`unfinished`：一个空间同时只有一次运行）。P3 到 P10 之间只有执行器开关
  把账号交给服务端时才这样建，别的账号建维护任务。
- **运行结束时再问一次**（owner 2026-10-10 定：维护优先，文章最多让一轮；§24.2）：`finishWikiMaintenanceJob` 排进这个空间的文章作业
  以后，马上对这个空间再调一次 `considerWikiMaintenance`。不要求提示点名新事实（这次运行进行中被答 `unfinished` 的那些事实仍在游标
  之后），这次运行自己的作业还在跑，读的时候和空间行锁下都把它排除；其余判定照旧：到期、当日次数、队列余量、期望位置。到期就在这时建
  下一轮，紧排在文章作业后面；不到期什么都不建。问失败只记日志，不算这次运行失败，下一轮仍由 owner 的下一个事件来建。只有排了文章作业的
  运行结束会这样问：没排文章作业的运行什么都不问——追赶期的运行就不排（`maintenance.job.catchUp.trigger`，§19.8）。所以追赶进行中，运行的
  结束不会自己接着建下一次，下一次由下一个事实或 owner 的事件来建：这是已知的缺口，P11 有意照原样留着。
- **owner 要的一次运行**（`maintenance.run`，设计 `docs/wiki-repo-tiers-design.md` §7.3）：`POST /api/wiki/spaces/:id/maintenance/run`，
  请求 `{ acceptFolder? }`，门同 §26.9 的探测（owner、不带会话头、不收个人访问令牌）。它当场建一个 `maintain` 作业和它的运行行，`due = owner`
  （0530 放宽 `wiki_maintenance_run_due_chk`），在空间锁下、由事实建运行的同一个写入者建；第一步就是探测，所以先重新看一次目录。期望位置照
  事实的运行给，没有待处理的已结算事实时不给。回答 201 `{ jobId, runId }`；维护关着 400；已有没结束的 `maintain` 作业 409
  `WIKI_MAINTENANCE_RUNNING`；当天（UTC）的次数已满 409 `WIKI_MAINTENANCE_DAILY_LIMIT`——owner 的这次和别的一样计入每日次数。
  `acceptFolder: true` 就是 `Use this folder`：这次的文件夹快照跳过路径重合度直接落地（§26.8），写进作业和快照操作的输入。
  Settings 的维护卡在 `health.repo.tier` 不是 `git`（null 除外）或最近一次运行失败时画 `Check again and run now` 和 `Change workspace…`，
  次数用完时按钮不可用、写 `Daily limit reached`；`health.repo.reason` 是 `path_overlap` 时再画 `Use this folder`，确认一次才发。
  没有这些要处理的情况、维护开着时，卡片底部画 `Run now`：同一个请求，不带 `acceptFolder`；有运行在跑或次数用完时不可用，并写出原因。
- 隐藏列表不是必需的：`settings.maintenance.enabled` 与 `workspaceId` 就够，P11 起也不再建列表（§16.1）。
- 当日计数、追赶与熔断都按运行行统计：`wikiMaintenanceRunsToday` 数 `job_id` 非空的运行行（维护任务建的旧运行没有作业，不计），
  追赶期本地端点不计数的判定看运行行上的 `local_endpoint`——worker 起跑时按 System model 的地址写入，
  apiserver 不读、也不校验任何 provider。
- 打开维护（PATCH 空间设置）不校验 provider（`checkWikiMaintenanceInput`、`setWikiMaintenance`）：P11 起 provider 不是设置，请求里带的被丢掉
  （§16.1），一个没有任何 provider 行的账号也能打开维护并跑通一次运行。

### 27.2 运行的身份：作业，而不是会话

- 运行没有会话，所以**运行就是它的 `wiki_job`**：`wiki_changeset.job_id`（0407）记下它，熔断按它统计本次运行此前的改动
  （`wikiMaintenanceRunChanges`），核实列表按它找自己的 op（`proposerScope`），作业结束后本 space 的下一次运行也按它接手那些
  还在等的 op（§7.4），plan 修改建议的 `author_job_id` 也写它
  （`author_session_id` 为空，`wiki_plan_proposal_author_chk` 要求恰好一个作者）。写入的 principal 是 origin `maintenance`、
  无会话、无 user（与文档构建作业相同）。
- runner 门上维护运行的路由在 P11 删除（`RunnerWikiMaintainController`、`RunnerWikiMaintenanceController` 一并去掉）：`GET …/maintenance/run`、
  `GET …/spaces/:id/dossiers`、`POST …/maintenance/changesets`、`GET`/`POST …/maintenance/verifications`、`POST …/maintenance/advance`、
  `POST …/maintenance/finish`、`GET …/maintenance/check`。运行的读写都在 worker 进程里。P8 到 P10 之间，前几条对服务端执行的账号回
  409 `WIKI_SERVER_EXECUTES`，`…/maintenance/check` 是验收命令的只读调用，不在其中。

### 27.3 流水线：与 `orbit wiki maintain` 同序

1. **探测**（`stoppedAt` 仍记作 `repo`；仓库分档，设计 `docs/wiki-repo-tiers-design.md` §3）：先读出这次运行读仓库的档位（§26.7）。
   - runner 根本问不了（readiness 是 `no_workspace`、`runner_missing`、`runner_offline`，或完全没有仓库能力的 `runner_upgrade`）：按 `sessions`
     档跑，不建快照，不问 runner。
   - 否则一次 `snapshot` 仓库操作：git 档拿到 origin/main 的 sha 与索引（路径与大小、文档标题与章节、符号、契约、可达提交、README 首段），
     文件夹档拿到以树哈希为名的文件夹快照（§26.8）；锚点查快照，不再有 checkout。
   - 快照失败按原因分类（§26.7）：前提错误当场继续，别的仓库的走 `wrong_repository` 档、其余走 `sessions` 档，不重试，这次运行不再问 runner；
     瞬时失败抛 `WikiJobInfraError`，这次尝试按 infra 结束、作业按退避重试，本作业的快照累计 `repoOps.probe.maxAttempts`（3）次没成功后，
     按最后一次的原因走 `sessions` 档。
   - 档位、原因、一句 detail 和时间写在运行行上（`repo_tier`、`repo_reason`、`repo_detail`、`repo_checked_at`），档位与原因也写进报告的 `repo`。
   - 第 2 到第 7 步（案卷、抽取与声明、自查与熔断、提交、推进游标、核实）不依赖仓库，每一档都照下面的写法跑。
2. **案卷**：`WikiMaintenance.dossierPage` 同一条服务端读法，从游标读到运行期望的位置；已处理过的（`unchanged`）跳过。
   **同一轮里每个会话的案卷只提取一次**（2026-10-11，P10 第 93 轮：运行 6e6feff0 要提取 31 份案卷只有 18 个会话，7cf172e3 读了
   30 个会话只有 20 个）。相邻两页各发一次同一个会话时（§16.3），两次的 unit（会话 id）与提示词逐字相同，队列直接复用第一份的请求行，
   所以并没有多调模型、token 本来就是按调用计的；多算的是运行自己的数字——会话数、案卷数、抽到的条目、丢弃的条目、离题数。
   会话在两次读页之间来了新记录时两个提示词不再相同，队列以「already exists with a different call」拒绝、整轮失败（生产未发生过）。
   运行只留最新的一次读，并把它算在最后一次发出它的那一页上（第 4 步熔断按页时的同一条规则）：本轮窗口里的事实两次读都在——页只发过了
   宽限期的事实，案卷按读那一刻的记录现算——所以不丢事实，游标、处理范围和写进 wiki 的内容都不变。
   runner 路径原来每页各读一次，P11 随它删除。
3. **抽取**：每个案卷一个请求（step `extract`，unit 是案卷的 session id），同一作业最多
   `maintenance.job.rules.extractConcurrency` 个在途；照演示的 A2+6：8k 案卷、不开 thinking、每例最多 `entriesPerSessionMax`（6）条，提示里
   带 space 的仓库名、地址和它是做什么的（有快照取自 README 开头，没有快照——`sessions` 档——用 space 的 title），讲的不是这个仓库的会话回 `{"offTopic": true}`（键不区分大小写），代码锚点全都
   不在本仓库的条目丢弃（`offTopic`、`entries.foreign` 计数，`maintenance.job.offTopic`）。锚点按档位收（`anchorRules.deferred`）：有快照时照上一句；
   文件夹档不收条目写的 `commit` 锚点（不保留、不标 `deferred`、也不算进「全都不在本仓库」），只写了提交锚点的条目照收、只是没有代码锚点；
   没有快照（`sessions`、`wrong_repository`）时不丢条目，把每个像仓库相对路径的 path 和每个完整的 40 位 sha 都收下并标 `deferred: true`，
   这样的条目照常进 Review，但在第一次核过之前不进推送块（`push.eligible.anchorDeferredNot`）。principle 只有 owner 能写、抽到的丢弃并计数；每条按案卷的行与 spans 检查字段与引文、
   按快照检查锚点、按 `WIKI_MAINTAIN_JOB.planMaxTokens` 之外的同一条提示词重问一次（unit 加 `#retry`，拒绝原因写进提示词）。
   引文的定位照 §16.3 的规则（`wikiMaintainPlain` / `wikiMaintainPlace`，P11 之前与 runner 逐字一致）。
   **只核对声明的一遍**（`maintenance.job.server.claims`，step `claims`，unit 是 session id，重问是 `<session id>#retry`）：抽取之后，对本次有变化、带声明的案卷各跑一遍 `wikiMaintainCheckClaims`，读 16.3 说的另一份案卷。模型逐条回答 `shown`、`narrowed`、`contradicted`、`absent`、`not_durable`，带 `shownBy`，每条答了 `shown` 或 `narrowed` 的声明写一条条目，不写别的。条目按抽取的规则检查，再加上 `shownBy` 里最多两条第一手的行，重复声明原文的工具行不加。留出的、没有声明的 session 不跑。抽取的案卷、提示和调用次数都不变。模型给不出回答时，这份案卷的声明记 `unanswered`，运行和抽取的 op 不受影响；平台的失败照常让运行在 `claims` 这一步停下。这一遍的 op 和抽取的 op 走同一个自检和熔断，但抽取的先记下、先核实完，这样这一遍的 op 的 `similar[]` 里有抽取刚写的条目，核实它时那些条目已经生效，重复就走现有的 duplicate。
4. **自查与熔断**：按主题分组，每批最多 `limits.opsPerChangeset`（Manual 空间 `limits.opsPerTurn`）；先 dry run，
   服务端找不到的引文从来源上摘掉再查一次，仍被拒的丢掉，被审阅队列挡下的不提交；熔断按 dry run 的回答把整页整页挡回（一个会话
   出现在几页时按最后一页算），游标停在那一页的起点。熔断按整次运行计（`maintenance.job.breaker`，`wiki-maintenance-breaker.ts`）：本次运行
   此前各 changeset 经模式改动的条目都算已用，同一作业前一次尝试的也算，active 数按运行开始时算；还能改动几个，以 dry run 回答里的
   `breaker.remaining` 为准。
5. **提交**：每批用 `wiki-maintain-<runId>-<ops 摘要>` 的幂等键提交 changeset（origin maintenance，挂在作业上）；
   dry run 通过而此刻被拒的 op 让这次运行失败。
6. **推进游标**：op 记下后立刻 `advanceRecorded`（判据 3 第 4 版）：成功推进不再动它，之后任何一步失败仍以 failed 结束，
   游标留在原处。
7. **核实**：用 P3 的 `verifyWikiOps`，自己的 op 核两遍：第二遍的提示里写明上一遍的回答为什么没被收下，并列出 duplicateOf 能填的编号
   （一条都没列时，说明它不可能是 duplicate），回答照样严格解析；再收养最多 `rules.adoptOpsMax` 个等待中的 op（§7.4）。没有结论的 op 不上线，
   不算失败，留给下一次运行接手（报告的 `verification.waitingForNextRun`，§19.4 记着为什么）；服务端出错照样让运行失败。space 已不是 Automatic
   时核实停下，没核的 op 等它再切回 Automatic，这也不算失败。
   **运行自己的 op 以作业为准**（2026-10-10，`maintenance.job.server.verify`）：Automatic 空间里每次尝试都核实本作业的 changeset
   （`job_id`）里仍在 `verifying` 的 op，不管是哪次尝试记下的，不再只看本次尝试记下了几个。worker 在核实步停机交还后，重放从推进过的
   游标读，一个 op 都不记，而没结束的作业的 op 别的运行不收养：以前停机时还在等的 op 没人核实，一直停在 `verifying`。交还前记下的结论随
   `carry` 带过来（§24.10），这些 op 也不在列表里了，报告每个结论只算一次。
   **第二遍用自己的单元**：第二遍把要再问的 op 放在 `<opId>#retry` 下问，和抽取的重问（`<sessionId>#retry`）一样。队列在 op 的 id 下
   存着第一遍的请求，同一单元换了调用就拒绝（§25.1）：以前第二遍每个 op 都以「already exists with a different call」被拒，一次也没
   问到模型。提示词是第二遍的那份（P11 之前与 runner 的第二遍逐字相同）：列表此刻读出的这个 op 的提示词，第一遍的回答不是结论时再加 `wikiVerifyRetrySuffix`。
   交还期间问题变了的 op（它列出的近邻在这期间上线了），重放时在第一个单元下碰到停机前那个问题的请求，队列不把它交给别的问题，
   由第二遍在重问单元下再问。两遍之后仍没有结论的 op 继续等着、不算失败。
   **作业结束后由下一次运行接手**（2026-10-11，`reviewModes.verification.adoption.who`）：作业结束（succeeded / failed / cancelled）后，
   本 space 的下一次服务端运行收养它还在等的 op，和已结束会话留下的合在一个列表里，旧的在前，每次最多 `rules.adoptOpsMax` 个，
   结论带 `adopt` 写，报告计在 `verification.adopted` 里。运行日志「the next run adopts it/them」从此成立。以前收养只收
   已结束会话的 op，作业留下的没人再核：2026-10-10 生产上作业 3b2bd5f2 和 61e91611 各留下一个，之后每轮的 adopted 都是 0；
   服务端收养的结论也不带 `adopt`，写入方只在作业自己的 op 里找，连已结束会话的 op 也 404。
8. **锚点**（按档位）：`sessions` 和 `wrong_repository` 档没有快照，代码锚点一条都不下发、不写，各自保留上一次的检查，等第一次读得到仓库的运行
   再核；服务端锚点（`criterion`、`record`、`merge_evidence`）今天没有任何检查会写它们（`anchorRules.verify.typesNote`），所以这一步什么都不写，
   报告的 `anchors` 全是 0。`folder` 档：路径和符号锚点在文件夹上核，记 `source: 'folder'` 和树哈希（§26.8），提交锚点不下发、保留上一次的检查。
   `git` 档照下文。一页一页取 `listWikiAnchorsForJob`，每页至多 `anchorRules.verify.rules.listEntriesMax` 条（2026-10-10 起服务端用列表上限当批量：
   一次 `anchors` 仓库操作就是一次 runner 心跳的等待加一次 fetch，锚点本身每条只有毫秒级，一页越小越是白等；canary 的
   7,600–7,700 条从约 88 次操作降到约 22 次）。待复核的条目不分页攒起来，每满 `listEntriesMax` 条（最后不满的也一样）作为一次
   `anchors` 仓库操作交给空间所在的 runner，结果按现有写入口
   `recordAnchorChecks` 写回（锚点状态、挑战 op），一次操作的条目按 `anchorRules.verify.rules.reportEntriesMax` 分成若干次报告写回，每条锚点的
   结果不变。
   **每个条目的写回事务用 changeset 的预算**（2026-10-17）：`recordAnchorChecks` 每个条目一个事务，可以跑 15 秒、开事务可以等 5 秒
   （`CHANGESET_TRANSACTION`；Prisma 交互事务默认是 5 秒和 2 秒）。这个事务十来条语句，平常几十毫秒就提交，但在负载高的库上一条语句
   自己就可能要几秒：10-16 的 6e62f826 和 10-17 的 34cadf93 都是某个条目事务里的一条语句跑过了 5 秒，之后的 `wikiEntry.findFirst`
   发现事务已经过期（P2028），整轮失败；两次都没有锁等待的日志。锚点坏了的条目还要在同一个事务里立挑战，本来就是一个 op 的
   changeset；四天的 log_lock_waits 里最长的锁等待是 12.1 秒，15 秒都容得下。还超过 15 秒的仍是 P2028，按 §27.4 算 infra，
   作业重试，重放只查还没写下检查的条目。
   **查过、之后没动过的不再重做**（2026-10-10，`anchorRules.verify.skip`，§17.3）：取列表之前先按 §17.3 发 diff（最多
   `maintenance.job.server.rules.anchorDiffsMax` 个，一次一个）；每条 git 锚点都仍然成立的条目这一轮整条不进操作——不送 runner、不写回；
   有一条不成立就整条照旧。报告里的 `anchors`
   计的是这一轮写下检查的条目：`entries` 是写下的条数，`changed` / `missing` 是其中写完后判成 changed / missing 的条数；跳过的条目
   不计入这三项，只计 `skipped`（条目数，同一提交上查过的和之后没动过的合在一起），所以同一提交上的第二次运行报 `entries` 0、space 的
   全部条目都在 `skipped` 里，main 动过的一轮在 `entries` 里只计这一轮不得不重查的条目。同一次运行被交还、重放时不同：之前的尝试写下
   检查的条目是这次运行的，重放在同一提交上不再查它们，报告仍计入 `entries`（检查时间晚于运行第一次开始，§24.10），不计入 `skipped`。diff 不计入报告，它们是这次运行 `kind` 为 `diff` 的
   `wiki_repo_op` 行，正如检查是 `kind` 为 `anchors` 的行。按 canary 的 19 轮回放，一轮从约 763 秒（11,565 条锚点、40 次操作）降到约
   44 秒（平均重查约 400 个条目、538 条锚点，约 2.7 次 `anchors` 操作加 3.7 次 `diff`）；一次 REPO_OP_WAIT 之后的重放、或两轮之间
   main 没动时，`anchors` 仓库操作减到 0。
9. **文档**（追赶期整步跳过；`sessions` 和 `wrong_repository` 档也整步跳过，报告写 `docs.skipped no_repository`，之后第一次读得到仓库的运行
   照追赶之后的记账写这期间变了的：条目那一半按服务端的记录，仓库那一半按每节 `repoSha` 以来的 diff。`folder` 档照常写，但文件夹没有 diff：
   写于别的 sha 的节都当作变了，交给节的指纹判断，材料没变就不调模型、不重写）：`wikiDocsAffected` 拿服务端那一半；仓库那一半用 `diff` 仓库操作按节自己的 `repoSha`
   比到 head（消失的路径先撤回，`withdrawPaths`），只重写受影响的节（P7 的 `runWikiDocsBuild`，`only` 传入本次要写的节）。
   **比较要读的文件按提交合并**（2026-10-10）：`diff` 仍是每个 `repoSha` 一次（等于 head 的不发；快照里没有的那个提交，它的节直接算
   受影响，不发 diff 也不读），全部发完才读文件：每个提交上被改到的节要读的路径先收齐，在那个提交上用一次 `read` 读完，head 上的
   也合成一次；缓存里有的照旧直接用，超过 `repoOps.read.operationBytes` 才按上限切成几次，仓库操作仍然一次一个。以前每个被改到的
   节在两个提交上各发一次 `read`，P10 的两轮（f098cd24、54755b7b）各有 106–108 次单文件读取、约 430 秒；读到的内容、判出受影响的节
   和撤回的路径都和以前一样。
   **改名和删除照 runner 原来的比法**（2026-10-10）：diff 的名字照 runner 原来的 `wikiGitChanges` 按节那个提交上的路径记——改名记在旧路径上
   （`to` 是新路径），新路径另记一条新增，两端都拿去和节引用的路径比；撤回的条目是 `{ path: 旧路径, change: renamed, to: 新路径 }`，
   按 path 的字节序排，和 runner 原来一样。那个提交上的文件表是 head 的，减去这段新增、改名进来的，加上删掉、改名走的（大小记 1 字节），
   和别的文件一起在那个提交的那一次 `read` 里读，效果等同 runner 原来直接读旧提交：删掉的文件在那里读得到，「那时有、现在没有」算材料变了。
   以前服务端拿 diff 行的新路径去匹配，撤回 `{ path: 新路径, to: 旧路径 }`，删掉的文件两头都读不到：只引用旧路径的节不算被改到、
   引用旧路径的句子撤不掉，删除本身也不算变化。
   新增的设计文档（`--diff-filter=AR -- docs/`，去掉 `docs/mocks/` 与 `docs/evidence/`、已被引用或已被建议的）算出标题、
   章节与开头；最后提一次 plan 修改建议：先过运行自己的检查，在原文里查（runner 原来也这样查）——它引用的文件、契约按快照那个提交读出
   原文（`read`，有缓存先用缓存），docs 章节、代码符号、契约用文档构建同一套读法（`wikiDocRepo` 的 `docSection` / `codePieces` /
   `contract`）判：章节按规整后的标题、编号、包含关系找，代码块里的标题不算，`##` 写不写都一样；文件没有和章节没有分开报。不查快照
   索引里的标题和符号——2026-10-09 canary 的运行 28ea4f5c 就是这样，把提示词原样列出的「## 4. wiki 怎么跟上」三轮都判成没有。
   新节会话条件里的主题按 `wikiDocsAffected` 给的 `topics` 核对（2026-10-10）：检查闸认的就是这些，不在其中的当轮就报，附上和检查闸一样的
   主题简表（21.3）。以前运行自己的检查不查主题，10-10 canary 的 3b2bd5f2 把文档 slug `wiki-maintenance` 当主题写进去，第 3 轮（最后一轮）被闸拒，没有机会再改。
   `src/shared/src/wiki-maintain-proposal.fixture.json` 存着 runner 的检查在 P11 之前对一组回答给出的结论（P11 删 Go 代码后冻结），服务端的
   移植要给出同样的结论（主题按夹具的 `topics` 查；服务端有三条报错用英文写，结论一样）。
   再用 P6 的门（`proposeServer`）检查，最多三轮把两道检查报的错回给模型。
10. **结束**：写报告（含 `repo {tier, reason}`）与 token 合计，`finishWikiMaintenanceJob` 推进游标、写运行行、按 owner 2026-10-08 的决定调用
    `queueWikiArticlesAfterRun`——只有成功、记下了 op、且不在追赶期才排文章作业（§24）。报告是整个运行的（§24.10）：被交还、重放过的
    运行，之前的尝试读的、记下的、核实的、检查的、写成的都算在内，token 是运行的每一次调用、每次一回。

**回填（`maintenance.job.server.backfill`，设计 `docs/wiki-memory-claims-design.md` §5）**：`maintain` 作业的另一种输入，给定 session 而不是游标页，用来核对声明这一遍接上之前 agent 写下的内容。

- **入口**：容器里的一次性命令 `src/apiserver/src/wiki/wiki-backfill.cli.ts`，连 `DATABASE_URL`：`run --space <id> --reason <why> --session <id>[:<noteId>,<noteId>]`。不加路由：这件事只为一个 space 跑一次，路由要长期维护登录和租户用例，而能跑这条命令的人本来就能读数据库。必须写明原因，一次最多 `rules.sessionsMax`（20）个 session。它打印作业和运行行的 id，报告写在那一行（`wiki_maintenance_run.report`）。这些情况拒绝且什么都不写：session 重复；session 不属于这个 space 或没有停下；note 不属于这个 space；space 没开维护或不是 Automatic（duplicate 判定和证据封顶都在核对这一步）；这个 space 还有没结束的 `maintain` 作业。
- **作业**：input 是 `{ runId, backfill: { reason, sessions: [{ sessionId, noteIds }] } }`。运行行的 `due` 是 NULL，读运行的地方靠这一点区分（`WIKI_RUNS_OF_FACTS`）。
- **步骤**：不读游标页，也不问抽取（协调者 2026-11-05 定，理由见设计 §5）。只核对声明的一遍、自查、熔断、提交、核实和收养、锚点都走原来的步骤。不推进游标，不写文档，不提 plan 修改，报告里没有 `docs`。
- **`wiki_dossier`**：不写也不建。这一行的 hash 表示抽取读过这份案卷，页据此判 `unchanged`。回填没跑抽取，写了会让下一次日常运行跳过这个 session 的新记录。这样的 session 由那次运行完整读一遍，声明再核对一次，重复的走 duplicate。
- **声明**：点名了 note 的 session，声明就是这些 note（16.3 的 `maintenance.dossier.memory`）；没点名的用它自己的写入。落在留出组的 session 点名了也没有这一份。
- **旧条目**：来自 note 的 op（`promptedBy` 带 `noteId`）把当前版本有这条 note 的 live 出处、且生效的条目排在 `similar[]` 最前面，只对 origin maintenance 生效，和字面像不像无关。核对判 duplicate 时按 `verdicts.duplicate` 把新出处追加上去，内容、信任和版本都不变。
- **不计入日常的任何读数**：不读不写 `wiki_cursor`，不算当天次数，不进入 catch-up 的连败判断，也不进入 `maintenance.health.notifyNoNotes`。失败只写在自己的运行行上，不计连败，不通知。不排 articles，下一次记下 op 的日常运行会排。不论成败，结束时都请求这个 space 的下一轮：还到期就立刻建日常作业，下一批回填要等它结束，所以两者交替。它和普通 `maintain` 一样占着 space，一次一个；status 行照常读到它。
- **熔断与读不到**：每个 session 对熔断算一页，按点名的顺序。没有游标可以停，挡回的 session 列在 `report.backfill.heldBack`，读不到的列在 `report.backfill.unread`，之后再点名一次。
- **重放**：pipeline 不带 carry。重放再读同样的 session，请求和 changeset 都按第一次的身份复用。结论和锚点的 carry 和普通运行一样。

**收尾降级（`maintenance.job.server.backfill.downgrade`）**：全部跑完后，`wiki-backfill.cli.ts downgrade --space <id>` 把生效、`trust = auto`、当前版本有 live 的 note 出处、且没有第一手出处的条目降为 `unreviewed`。走 `WikiService.applyOp` 的内部指令 `downgrade`，不写 revision。

- **判定**：用 note 的 op 在核对时用的同一个函数 `promptedEvidenceOf`：读得到原文，类别属于第一手，`observed` 还不能重复 note 的原文。只看当前版本的 live 出处。没有 note 出处的条目不读。
- **默认只报告**：什么都不写。加 `--apply` 才写，这时必须有 `--reason`。
- **报告**（打印）：`{ spaceId, apply, examined, firstHand, noFirstHand, downgraded, moved, batches, byKind, entryIds }`。`noFirstHand` 是符合条件的条数，带类型和 id，不论是否写入；`downgraded` 是写入的条数；`moved` 是读取之后条目变了、没有写的条数。
- **分批**：每 `rules.downgradeBatch`（50）条一个事务，并写一行 `activity`（`rules.downgradeActivity`，没有 actor），带原因和这一批的 id。没有 revision 也没有 op，这是唯一的记录。条目在事务外判定，写入时要求仍然生效、仍是 `auto`、版本没变。判定和写入之间 duplicate 追加了出处的条目照样会降，由 owner 确认。重复执行没有变化。

### 27.4 失败与恢复（设计 §5.5）

- **仓库读不到不是运行的失败**（仓库分档，§27.3 第 1 步）：runner 不在、太旧到一个仓库操作都领不了、工作目录不是 git 等前提错误，在探测时就成了
  `sessions` / `wrong_repository` 档，运行照样往下跑；瞬时的快照失败重试 3 次后同样如此。下面的 infra 指的是探测之后的步骤里遇到的这些情况。
- **infra**：runner 不在或太旧（探测之后的步骤里）、仓库操作超时、请求等过上限、worker 崩溃（租约自然过期），以及数据库在运行底下出的故障
  （`classifyTransactionFault` 的 TRANSIENT 与 RESOURCE）：事务没能按时开始、或被自己的超时关掉（P2028），按时拿不到连接（P2024），
  连接或资源类 SQLSTATE（08、53、57、58 类），死锁或序列化冲突在事务自己的重试之后仍在。运行行不结束，作业回 `queued` 按退避重试，
  **不计入连续失败**（`consecutive_failures` 不动）；这些故障都整个回滚，重放不会碰到写了一半的东西。2026-10-17 之前，除
  `WikiJobInfraError` 外的错误一律算 content：canary 的 6e62f826（10-16 16:37:35）和 34cadf93（10-17 02:38:31）都是锚点步一个条目的
  事务撞上 Prisma 默认的 5 秒（P2028，分别过了 6674、6002 ms），整轮按 content 失败、连续失败加一。
- **回答陷进重复循环**（`maintenance.job.server.loops`，2026-12-18）：算内容失败，本作业不再问，只结束它自己那一件事，运行继续。抽取：这个
  session 什么也不取，记日志，id 写进报告的 `looped`；`#retry` 单元：留用第一次的回答；`claims`：这个 session 的笔记记为没有答复；核实：这条
  op 没有结论，等下次运行；质疑和抽查：记为没有得到答案的调查，以后的运行再问；过期清扫：这个条目计入 `unsettled`，原样留着；文档：这一节失败。
  只有抽取会因为继续走而丢东西：游标不管有没有取到都会越过 session，之后没有新记录的 session 不会再读。所以一次运行里有
  `rules.loopedSessionsMax` = 3 个以上 session 陷进循环时，运行在 `extract` 停下，什么都还没记录、游标没动，按 content 失败，下次运行整段重读；
  连续三次照常通知 owner 并暂停追赶。一次这么多说明是模型服务坏了，不是内容的问题：12-05 到 12-17 的 47,000 次调用一次也没有，12-18 服务重启
  几分钟后开始出现，占当天的一成，最后几小时过半。
- **content**：模型给不出可用的答案、三个以上 session 的回答陷进循环、dry run 通过却被服务端拒绝、某一步自己的错误。运行以 failed 结束：
  游标按规则不动，`consecutive_failures` 加一，连续三次通知 owner；作业以 `failure_kind = content` 结束。
- **worker 停机**：模型请求与仓库等待被中止（`WikiModelWaitCancelled` / `WikiRepoOpWaitCancelled`），运行不结算，
  作业交还（§24.3）：立即回 `queued`，不计次、不退避（owner 2026-10-09 定），下一个进程重放；已经答过的请求直接复用。
- **重放问上一次问过的问题**（`maintenance.job.server.replay`，2026-11-06）：不管是租约过期、停机交还还是 infra 失败后的重放，
  都会重新读页，还在进行的 session 可能多了上一次没读到的记录，重建的案卷就是另一份。上一次问过的 session，在 `extract` 和
  `claims` 两步都照问原来的问题：自己单元和 `#retry` 单元的调用取请求行里存的，答案按第一个问题存的案卷读（§25.3 `material`），
  报告的 notes 计数也按那一份算。所以重放不再向模型提新问题，op 和上一次建的相同，上一次已记下的批次撞上自己的幂等键，不会重复写入。
  该 session 的 `wiki_dossier` 行写回那份案卷的 hash、sources 和大小（`WikiMaintenance.recordAsked`），`unchanged` 拿下一次读到的
  和抽取实际读过的比；重放多读到的记录留给下一轮，和单次运行读完之后才到的记录一样。迁移 0482 之前建的请求行没有 `material`，
  照旧处理。此前 2026-11-06 生产 CPU 打满时，orbit space 09:24 和 10:27 两轮丢了 lease 被重放，都以
  `extract: the model request 'extract/<session>' already exists with a different call` 失败；`claims` 一步把被拒的问题当作没有答案，
  notes 同样记成 unanswered。

---

## 28. Wiki 聊天：边聊边改（`chat`）

JSON 里是 `chat`；设计 `docs/wiki-chat-design.md` §3–§7 与 §12（main `850ec365b`），效果图 `docs/mocks/wiki/42-wiki-chat`。共享常量、推导函数与英文文案在
`src/shared/src/wikiChat.ts`，向量在 `src/shared/src/wiki-chat.fixture.json`（TS 与 OrbitKit 读同一份），钉回测试是 `wikiChatContract.spec.ts`。实现：C5（聊天会话）、
C6（草稿与按压）、C8 与 C9（web）、C11（iOS）、C12（plan 卡）、C17（一张卡改多篇、plan 卡的 Undo）。本节和 §29、§30 只是契约：没有一行实现。

### 28.1 聊天就是一场普通会话

- 一场聊天是带 `session.wiki_chat_space_id` 的会话。它是可空的 UUID，只由建聊天在 session 行的同一条 INSERT 里写，之后再不改：一场会话要么一辈子是聊天，
  要么从来不是。只写这个会话自己 owner 的 space（按 owner 读出来的）。不挂外键（历史引用，§1.3）：删掉 space，它的聊天仍是会话，这一列成了墓碑，卡随 space 删掉。
  按 `(wiki_chat_space_id, created_at)` 建索引，供列聊天。
- 有了这一列：`wiki_propose` 与 `wiki_note` 的 `corrects` 成草稿（§11），`wiki_draft` 对它开放，第一条消息带 `<orbit_wiki_chat>`、每条消息可带 `wikiContext`，
  SOURCE 是 origin/main，强制独立 worktree，案卷跳过它的起草调用，出现在列聊天里。这一列为空的会话什么都不变。
- 会话读 `GET /api/sessions/:id` 多一个 `wikiChatSpaceId`（space 的 public id，或 null）：会话页头据此写来处 `From Wiki`，并能在这个 space 的 wiki 旁打开它。
  聊天也在 workspace 的会话列表里（设计 §4.1）。工具、审批、权限模式、费用、会话列表、手机端都沿用；Merge 仍由 owner 按，不自动合并。

### 28.2 跑在哪个 workspace、用什么代码

- **合格的 workspace**：在这个 space 里（§2 绑定：同仓库或有行，没被留在外面）、没删、没停用（停用的 workspace 开不了会话）、`enableWorktree` 开着。只列这些、只存这些：聊天从不在共享目录里跑。
- **选一次，记住**：每个 space 第一次聊天时从 `choices` 里选，存进 `space.settings.chat.workspaceId`；`Runs in` 里可以换（建聊天时带另一个 `workspaceId`，或 PATCH 设置）。客户端的 `Runs in` 先选账户默认 workspace（在 `choices` 里时），再选记住的（owner 12-18，设计 §5.1）。
  代码里不算任何默认：图 36 的「最近开过会话的」可能把聊天带到生产机上（设计 §5.1）。orbit 这个 space 用 `orbit-develop`（HPC）是 owner 11-06 的选择：
  是 owner 第一次选的值，不是写在代码里的名字。
- **没有、不合格、离线**：一个合格的都没有，面板写 `Turn on worktrees for a workspace in this repository to chat here`，不给输入框，圆按钮照常在。记住的那个被删、
  被留在外面或关了 worktree：不用也不换，面板让 owner 重选（`Choose where this space's chats run`）。机器离线：照样建、照样像任何会话那样等它的 runner，面板写
  `<machine> is offline. The chat waits for it to come back.`，wiki 照常读，不自动换机器。
- **SOURCE 是 origin/main**（`docs/project-source-contract.md` SR54）：建会话时在 session 行的 INSERT 里冻结选择器——`SELECTED`、kind `CHAT_UPSTREAM`、ref `refs/heads/main`、
  权威 `REMOTE`（向 origin 问）、仓库身份取所选 workspace 的、没有 codebase、没有 `configRevision`、包含集为空——首次领取时经三步握手钉住提交；之后的 resume、reclaim、
  takeover 只读。所以聊天从首次领取时的 main 起跑，不受 workDir 当前 HEAD 影响（设计 §5.2 实测：开会话时的提交比 main 落后 5 个）；runner 照 `needsSourcePin`
  按会话判断，和项目任务同一条路。被拒只记在会话的 SOURCE 列上，面板照 SOURCE 契约 §10.1 显示码与 `fixAction`，恢复是开一场新聊天；不记在任务或项目上。
  聊久了 main 会走：每条页面与选区附注带这一节的 `repoSha`，agent 自己比，需要时读 origin/main。
- **不留空分支**：聊完没有自己的提交，会话结束时 runner 删掉 worktree 里没有越过钉住提交的分支（要 runner 发版）。有提交的照普通会话：worktree 条，owner 按的 Merge，
  进 main 后 §29 跟上。

### 28.3 路由与门

| 路由 | 做什么 |
| --- | --- |
| `POST /api/wiki/spaces/:id/chats` | 建聊天 |
| `GET /api/wiki/spaces/:id/chats` | 列这个 space 的聊天、记住的 workspace、可选的 workspace、圆按钮的三个数 |
| `GET /api/wiki/chats/:id/drafts` | 一场聊天的全部卡（`:id` 是聊天的会话） |
| `GET /api/wiki/chat-drafts/:id` | 读一张卡 |
| `POST /api/wiki/chat-drafts/:id/apply`、`/edit`、`/discard`、`/undo`、`/retry`、`/seen` | 六个按压（28.6） |

- 全在用户门（JwtAuthGuard + WikiRolloutGuard），id 都是 public id；别的 owner 的 space、聊天、卡一律普通 404。带会话头（`X-Orbit-Session-Id`）的请求一律
  `WIKI_OWNER_CHANNEL_ONLY`，不论是什么会话：agent 建不了聊天、经这道门读不了卡、按不了任何东西。写只认 owner 的交互凭证（个人访问令牌回
  `OWNER_INTERACTIVE_CREDENTIAL_REQUIRED`，同 §2 绑定的写），读收带 `wiki:read` 的令牌。
- **建聊天**：`{ workspaceId?, assignedRunnerId?, content, clientTurnId, wikiContext?, attachmentIds?, engine?, model?, permissionMode?, effort?, fastMode? }`。`workspaceId` 给了就得合格，和记住的不同就替换它（Runs in）；
  没给就用记住的，都没有回 400，写明要先选。`content` 是 owner 的第一条话，一字不差；`clientTurnId` 是 UUID：turn 照会话消息门记 owner 原话的办法记（显式的路由意图、
  客户端的 UUID），所以这句话是一手出处（`tiered.auto.ownerWords`），节可以引它（§29.3）。`wikiContext` 照 28.4 校验。`attachmentIds` 是第一条消息的图片与文件
  （效果图 43）：owner 自己上传、还没被任何会话用过的（`POST /api/attachments` 不带会话），同 New session 的校验，不合格回 400，什么都不建。引擎、模型、模式、
  思考强度与速度同 New session，缺省照这个 workspace 的会话。经 `SessionsService.create` 在一个事务里建：这个 workspace 的普通会话、`wiki_chat_space_id`、
  强制独立 worktree（这期间关了 worktree 的回 409，什么都不建）、SOURCE 选择器、第一个 turn，附件归这场会话并挂到这个 turn 上；第一次投递在原话后面接上
  `<orbit_wiki_chat>` 和这个 turn 的页面、选区附注，附件和之后的消息一样交给引擎。回 `{ sessionId, chat }`。
- **列聊天**：`{ spaceId, workspace, choices, fab, chats }`。`workspace` 是记住的那个现在的样子 `{ id, name, runner, online, eligible }`，没记住是 null（name、runner 同
  §2 的 Workspaces 卡，online 用 runners 列表的同一条规则 `isRunnerOnline`）；`choices` 是全部合格的 `{ id, name, runner, online }`；`fab` 是 `{ needsYou, working, updated }`，
  按这个 space 不在 Trash 里的全部聊天算（28.7），客户端只凭这三个数画圆按钮；`chats` 新的在前，至多 50 场（`chat.rules.chatsListed`），每场
  `{ sessionId, title, status, open, createdAt, updatedAt, drafts, needsYou }`。点圆按钮：打开有卡等 owner 的那一场，否则最近还开着的一场，否则新开。
- **之后的消息**走会话自己的消息门 `POST /api/sessions/:id/turns`（owner 的、显式路由意图、UUID 的 `clientTurnId`），聊天会话多收一个可选字段 `wikiContext`；
  别的会话的消息带它回 400。图片与文件照这道门的 `attachmentIds`，运行中插进这一轮还是排到下一轮也照这道门（同 session 页）。turn 的 content 只有 owner 的
  原话，不论带了什么附件，所以聊天里 owner 的每个 turn 都是一手的。

### 28.4 附注

下面的块都在投递时接在 owner 原话后面，走所有控制面附注的同一套机制（`src/apiserver/src/runner-api/control-plane-note.ts`，记在回显旁边的
`controlPlaneNote`）：`conversation_turn.content` 仍只有原话；客户端把每一块画成 Orbit 附件，那一行字是 `wikiChatNoteLabel(块头的属性)`，点开看全文。
不认识的块按任何不认识的块那样通用地画（Orbit attached），所以 Android 和旧客户端照样画、不崩，也不从中数任何东西（设计 §9）。

| 块 | 何时 | 内容 | 那一行 |
| --- | --- | --- | --- |
| `<orbit_wiki_chat>` | 第一条消息，以及这段文字改了之后的第一条消息：聊天记下上次送达的文字的摘要（sha-256，`session.wiki_chat_prompt_digest`，迁移 1561），现在文字的摘要不同就再送一次，所以部署前开的聊天只新收一次新规则 | 给 agent 的规则，原文一字不差写在 JSON 的 `chat.notes.chat.text`：你在 wiki 页旁边聊天，页面和选中的句子作为附件送到；文档由服务端从代码和记录写，不要改文档的字，也不要拿文档或其中的句子当出处；先判断该落在哪一层——知识用 `wiki_propose` 写条目，落后于 main 的节和文档的组织、写法用 `wiki_draft`，系统本身改代码或它引用的设计文档；在这里提议和起草的都只是草稿，owner 按下才变，别说成已生效，改稿时带上旧卡的 `replaces`；还说明：当前页只是提示，wiki 的结构在 Wiki contents 里，不要请 owner 去打开某一页，只问 owner 才能回答的问题并带上建议，回答里不引用读 wiki 的调用；最后一句（D1、D2）：「如果你有 `wiki_read`，用它读 wiki，别请 owner 去开页面；它给的是视图不是出处；没有它就从 Wiki contents 和 `wiki_search` 查」，条件措辞是为比这次发版旧的 runner | `Wiki chat` |
| `<orbit_wiki_contents>` | 第一条消息，不论停在哪一页；之后只在已确认 plan 的版本与这个聊天上次收到的（`session.wiki_chat_contents_version`，迁移 1561）不同时再送。两个标记都和 `told_at` 一样写在投递的事务里，claim 回滚就重送 | wiki 的结构，一份视图而不是出处（头一句这样写）：已确认 plan 的版本；每篇的编号、slug、标题、大类；每节的序号、key、标题、写成没有、写成时的 `repoSha`（前 12 位）。没有 covers，没有句子。由已确认 plan 加一次只读 key 与 `repoSha` 的查询得出（不用读全部句子的 `writtenSections`）。上限：正文至多 30000 个字符（`WIKI_CHAT_CONTENTS_MAX_CHARS`），超出就只列节号、key 与写没写；量得：35 篇（`rules.docsMax`）每篇 8 节的 plan 完整形式 25942 个字符 | `Wiki contents` |
| `<orbit_wiki_page>` | `wikiContext` 带了当前页 | 文档的节：标题、现在的句子与脚注、这一节的 `repoSha`；条目：同 `wiki_get` 的回答；plan 的篇：已确认 plan 里这一篇的完整定义，形状就是 plan 卡 `change.docs` 里的一篇（每节的 covers、sources 都在），页面停在某一节时点名那一节，并写明一张卡怎样改几篇、怎样把这一篇拆开（C17），以及写法要求放在节的 covers 上（会话读不了 plan，页面替它带过去，`plan.who`；C12）。这段话是服务端的，不等 runner 发版就到 agent | `Wiki page · 3.1 §3` / `Wiki entry · <标题>` / `Wiki plan · 3.1`（停在一节时 `Wiki plan · 3.1 §2`） |
| `<orbit_wiki_selection>` | `wikiContext` 带了选区 | 选中的句子按阅读顺序、在各自的节标题下，每句带脚注：仓库原文 `path@sha#L起-止`、记录 `<种类> <记录 id> in session <会话 id>`、经由的条目 `via entry <id>`。服务端投递时按 id 读（句子、文档读给的脚注、同样脱敏），从不收客户端的文字 | `Wiki selection · 3.1 §3 · 1 sentence · 2 sources`（跨节写 `3.1 §3–§4`） |
| `<orbit_wiki_drafts>` | owner 按过、有卡起草即写、或告诉过的卡的重写之后结束了，之后的下一条消息 | 自 agent 上一轮以来每张有变化的卡一行：id、标签、结果（applied / edited / discarded / undone；rewritten：没按就排上的重写卡；settled：告诉过、重写此后才结束的卡），已 Apply 的写了哪些条目、什么 trust，以及重写此刻怎样；标签依次带 `applied`、`edited`、`discarded`、`undone`、`rewritten`、`settled` 六个数 | `Wiki drafts · 1 applied, 1 discarded`、`Wiki drafts · 1 rewritten, 1 finished` |

- **`wikiContext`**：`{ page?, selection? }`。`page` 是 `{ kind: "doc", docSlug, sectionKey }`、`{ kind: "entry", entryId }`、`{ kind: "plan", docSlug, sectionKey? }` 之一（plan 页停在某一节时带它的 `sectionKey`，C12）；
  `selection` 是 `{ docSlug, sectionKey, sentenceIds }`：`sectionKey` 是选区起点所在的节，`sentenceIds` 是这一篇的 1 到 20 个句子 id（`chat.rules.selectionSentencesMax`）、
  不重复，可以跨进同一篇后面的节。没有别的键。两部分都显示在输入框里、都能叉掉，没显示的不发（设计 §4.2）；当前页跟着人走、发送时定格：文档页取篇和按滚动位置
  最近的节，条目抽屉取条目，plan 页取篇（停在某一节时连同那一节）。`wikiChatContextErrors` 按路径报出每个错（同 `validateWikiSources` 的写法），门拒 `WIKI_SCHEMA` 带这些路径，什么都不记。
  投递时文档里已经没有的句子 id 从附注里拿掉，并在附注里写明，不猜。

### 28.5 草稿（卡）

- **一张卡是自己表里的一行**（`wiki_chat_draft`），不是变更集（设计 §7.1）：不占 `pendingOpsPerSpace`，不留 `proposed` 的条目，不进 Review、不走核实，
  不算 `opsPerTurn` / `opsPerSession`（它不等审阅），至多 `opsPerChangeset` 个 op。存 id、owner、space、聊天会话、种类、agent 的理由；entry 卡的 op（照请求、
  逐条校验过）与 add / supersede 旁的 `similar[]`；rewrite 卡的节与理由；plan 卡的改动；Rewrites；`tainted`（起草时这场聊天读过网页）；`replaces`；
  按压（决定、时间、记下的变更集）；`undone_at`；`seen_at`；以及 rewrite 卡的 `auto_queued_at`（没按就排上的时间）、`held`（边界内却留给按的原因：
  `web`、`budget`、`draft`）和 `held_by_id`（`draft` 时它等的那张卡），迁移 1574。
- **三种**：`entry`（`wiki_propose` 的 op，或 `wiki_note` 的 `corrects` 起草的 challenge；标签 `Add <kind>`、`Amend entry`、`Supersede entry`、`Retire entry`、
  `Reinforce entry`、`Challenge entry`，多个 op 写 `N changes`）；`rewrite`（`wiki_draft`：这几节从 main 重写，设计 §6 第二行；不写条目；在方案 A 的边界内起草即写、
  不按，读 `rewritten`；边界外是草稿，按下只排重写；标签 `Rewrite from main`，按钮 `Apply`（D7，不再是 `Rewrite`）；`plan`（`wiki_draft`：一篇或几篇改成什么样，设计 §6 第三行；按下一次完成编辑、确认、重建；标签 `Plan change`，按钮
  `Apply & rebuild`、`Open in Plan`；C12，一张卡改多篇 C17）。plan 卡的 sections（也就是它的 Rewrites）是改动在各篇里新增、改了定义或移进来的节，
  按改后 plan 的篇序、篇内的节序：重建要写的就是这些，多少节都算——plan 卡不排强制节，所以不受 `rules.rewritesMax` 限制，行里存在 `sections`，
  `rewrites` 列留空。卡面是 `wikiChatPlanFace(change)`（图 42 ③）：标题是改动的各篇（`3.1 Sessions runtime · 3.5 Delivery and heartbeats`，
  新篇的号是改动放它的位置）；先一行 `Moves`，写移到别篇的节（`3.1 §3 Delivery and heartbeats → new document 3.5`）；再逐篇写：新篇所在的大类、
  这一篇自身改了哪些字段、新增 / 改了（哪些字段）/ 去掉的节，以及每个新写了 covers 的节的 covers。多篇的卡上节写成 `3.1 §2 …`、每篇的行以篇号开头；
  一篇的卡照旧写 `§2 …`。一节从一篇拿掉、改动里另一篇多出同标题的一节，就是移节，不再分别写成去掉和新增。Rewrites 一行由 `wikiChatRewriteLinks` 画：
  每节一个链接（`3.1 §3`）；plan 卡的重建跨了不止一篇时每篇一个，点开它的第一节（图 42 ③：`3.1 · 3.5`）。
- **建出**：起草的那次工具调用在自己的事务里建卡，回 `draftId`；一条 op 都没通过就不建。卡从 `draftId` 画，不解析对话文字，状态读服务端，所以任何引擎、
  完整会话页、手机上画的都是同一张卡；不认识这个回答的客户端按普通工具调用画（设计 §9）。
- **替换**：新卡用 `replaces` 指同一场聊天里还开着的卡，被指的卡从此读 `Replaced`，只有一串里最新的能按。指的卡不开着或不是这场聊天的：拒 `WIKI_SCHEMA`
  （`replaces`），什么都不建。
- **方案 A：起草即写的边界**（`chat.drafts.auto`，设计 §7.2，owner 11-22 定）。全部成立时，rewrite 卡不按就写：卡是 `kind: rewrite`（不带条目 op、
  不带 plan 改动）；节至多 `rules.rewritesMax`，都是已确认 plan 里写过的节（`wiki_draft` 照旧拒别的）；这场聊天起草时没读过网页（`tainted`）；
  这个 space 今天（UTC）不按就写的节加上这张卡的不超过 `chat.rules.chatAutoSectionsPerDay` = 20。今天的数是这个 space 今天起草的、没按就排上
  或在等另一张卡的 rewrite 卡的节数，在 space 的事务级 advisory 锁（`pg_advisory_xact_lock`，在任何文档锁之前取）下读，所以同时起草的两张卡
  不会一起越过；Undo 不退还（D5）。成立时，在起草调用的同一个事务里把节标 stale、并进 space 的跟进作业（优先级 1，事实标 `auto`，§29.1），
  写 `auto_queued_at`；`decision` 仍是 null——owner 什么都没按（D4）。缺一条就仍是草稿，存下原因（`held`）：`web` → 卡上写
  `Apply to write: this chat read web content`；`budget` → `Apply to write: today's automatic rewrites are used up`（之后读不回来，所以要存）。
  另一种等待（D6）：这场聊天里还有一张开着的卡（草稿，没被替换、没 changed）会重写同一节时，这张卡 `held = draft`、`held_by_id` 指那张卡，
  节在起草时就计入今天的数；那张卡 Apply 时这张卡在同一事务里一起排上、并进同一个作业，Discard 时这张卡排上；那张卡以别的方式结束（被替换、
  changed、聊天结束）时，这张卡就是普通草稿，没有那一行，按 Apply 才写。owner 随时可以自己按 Apply，那是一次普通的按压。等待时卡上写
  `Written once you apply or discard the draft that rewrites the same section`。三行都由 `wikiChatHeldLine` 给出。
- **状态**读时推导，不另存（设计 §3，同落地会话「活性读时推导」）：`wikiChatDraftState` 依次取第一个成立的。

| 状态 | 显示 | 条件 | 动作 |
| --- | --- | --- | --- |
| `applied` | `Applied · Confirmed by you`；卡里有 challenge、它在按压所记变更集里的决定还是 pending 时写 `Applied · In Review` · `Keep, amend or retire the entry in Review.`，链到那条条目的 Review（`wikiChatAppliedInReview`：按下立起的标记要你在 Review 里答，没有确认任何东西）；plan 卡在 plan 之后又动过、Undo 不可用时写 `The plan has changed since, so this can no longer be undone.`（`wikiChatPlanMovedNote`，C17） | 按过 Apply 或 Edit | Undo（可撤时）· Open entry（entry 卡）· Open in Plan（plan 卡，C17）；重写的动作见 28.8 |
| `rewritten` | `Rewritten from main`（不写 `Confirmed by you`：owner 没确认过） | 方案 A 的边界内没按就排上（`auto_queued_at`） | Undo · 重写的动作见 28.8（写完后 See changes） |
| `undone` | `Undone` | 按过 Apply，或没按就写了，又按了 Undo | — |
| `discarded` | `Discarded` | 按过 Discard | — |
| `replaced` | `Replaced` · `A newer draft took over.` | 这场聊天里有新卡替换了它 | — |
| `not_applied` | `Not applied` | 聊天结束（不在 `OPEN_SESSION_STATUSES` 里）或进了 Trash，卡没处理 | — |
| `changed` | `Changed since this draft` | 它改的条目离开了 `baseRevision`（或不再 active），或它要重写的节在起草之后被写过，或（plan 卡）plan 离开了它起草时依据的版本：之后存过新的一版，草稿或确认版都算 | Redo（替 owner 发一句话，agent 重起草）· Discard |
| `draft` | `Draft · <标签>`；留给按的 rewrite 卡下一行写 `wikiChatHeldLine(held)` | 刚起草 | entry：Apply · Edit · Discard；rewrite：Apply · Discard；plan：Apply & rebuild · Open in Plan · Discard |

- `tainted` 是标签不是状态：任何状态上都写 `Based on web content` · `Read before you apply.`（污染标记照旧）。恢复出来或 resume 的聊天，没按过的卡读回原来的样子
  （状态跟着会话走，同 10-09 设计 §6）。
- **Rewrites**（设计 §8.2，起草时算好，按之前显示在卡上；左边每节标 `Draft would rewrite this section`，节号点了在左边打开，不离开聊天）：`wikiChatRewrites`——
  附件里的节（新的在前）→ 有句子的脚注经由这张卡所改条目（`via_entry_id`）的节，按 plan 顺序 → 新条目按 `docs.affected.fit` 合得上的节，分数高的在前、同分按
  plan 顺序；去重，只取已确认 plan 里写过的节，至多 5 节（`chat.rules.rewritesMax`）。rewrite 卡的就是 `wiki_draft` 给的节。一节都没有的卡，Apply 只写条目。
- **读**：`GET /api/wiki/chat-drafts/:id` 与 `GET /api/wiki/chats/:id/drafts`（一场聊天的全部卡，旧的在前）回
  `{ id, sessionId, kind, state, label, rationale, ops, sections, rewrites, similar, tainted, replaces, replacedBy, decision, decidedAt, decidedById, autoQueuedAt, held, undoneAt, undoable, changesetId, rewrite, change, createdAt }`；
  `autoQueuedAt` 是没按就排上的时间或 null，`held` 是草稿留给按的原因（`draft` 只在它等的卡仍是开着的草稿时）或 null；
  `ops` 带各自条目现在的样子，`rewrites` 带篇号、节号和标题，`rewrite` 是 `{ jobId, result, reason, sha, sections: [{ doc, key, where, result, changed, versionId }], seen, settledAt }` 或 null；
  `change` 只有 plan 卡有（别的卡是 null；C17）：`{ baseVersion, version, docs: [{ slug, title, number, added, category: { key, title, opens }, fields, sections: [{ key, title, number, edit, fields, covers }] }], moves: [{ title, from: { doc, number, key, section }, to: { doc, number, key, section }, fields, covers }] }`——
  起草时依据的确认版和按下造出的版本（没按时 null）；放进去的每一篇，按改后 plan 的篇序：`number` 是依据版里的篇号，新篇（`added`）是改动放它的位置，
  它所在的大类与是否新开、这一篇自身改了的字段（`chat.copy.planFields`），以及新增、改了（带改了哪些字段）、去掉的每一节，按改后的顺序、去掉的排最后，
  新增或 covers 改了的节带新的 covers；以及改动在它的几篇之间移动的节：一篇拿掉的一节、另一篇多出的同标题的一节，各取一次，带原来在哪、移到哪、
  除位置外还改了哪些字段，covers 改了时带新的 covers。
  读不写任何东西。

### 28.6 按压

- **一张卡按一次**，几个 op 一起生效（设计 §7.2）。按一张不开着的卡（replaced、discarded、not applied、undone；apply、edit、discard 时已经 applied 的）回不带码的
  409，写明它的状态，什么都不写；同一个按压按两次回第一次的结果，标 replayed。

| 按压 | 结果 |
| --- | --- |
| `apply` | entry 卡：一个事务里重新校验（出处；CAS：底版变了拒 `WIKI_REVISION_CONFLICT`，什么都不写，卡读 changed），记成 origin `agent`、会话是这场聊天的变更集，并由 owner 当场接受（op `pending → accepted`，效果见 §7.7）：trust `confirmed`，原则类 `owner`，不走核实；同一事务里把卡的 Rewrites 作为强制节排进 `docs_follow`（§29）。rewrite 卡：只排这几节，什么都不写。plan 卡（C12）：一个事务里，先锁卡，再锁 space 行（FOR NO KEY UPDATE，同 plan 的每个写入；只锁在用的 wiki：锁卡之后 wiki 进了回收站，就回 404，什么都不写，`space.trash`）；plan 必须还停在卡起草时依据的版本，之后存过别的版本拒 `WIKI_REVISION_CONFLICT`、卡读 changed；把卡的改动——每一篇，连同要开的大类（C17）——依次套到那一版上，对改完的整份 plan 照接受修改建议那样再过一遍闸（`plan.proposals.accept`：plan 的闸，保护和篇数都算，引用重新读）；结果存成 origin `owner` 的新版本，同 owner 的编辑（`plan.routes.edit`），并确认它（`plan.routes.confirm`），在用的那版被取代；按压连同它造出的版本号记在卡上。提交之后，照确认那样请求这一版的构建（`plan.jobs.request`），卡记下这次构建。过不了闸是 `WIKI_PLAN_GATE` 带全部错误（每一篇的），什么都不写——没有版本、没有确认、没有构建、没有按压——卡在按钮下列出原因和每一条错，仍是草稿 |
| `edit` | 同 Review 的 Edit（`effectPolicy.decide.edit`）：`{ ops: [{ seq, changes }] }` 把 owner 的版本按 amend 的 changes 叠在卡的 op 上，记 `edited`，修订作者是 owner（`trust.edited`），其余同 apply。只对 entry 卡 |
| `discard` | 只标记这张卡，别的什么都不写：不记 Not true，不写原因，不留反例——它从来不是条目。唯一带出的事：这场聊天里在等它的 rewrite 卡（它弃之前还是开着的草稿时）在同一事务里排上（28.5，D6） |
| `undo` | 一个事务里：entry 卡经 `reviewModes.revert` 自己的写法和幂等键（`revert:<变更集 id>`）撤回 Apply 记下的变更集（add 的条目退役，amend 的条目回到 Apply 之前那一版和它当时的 trust），尽管 owner 接受过这些 op；再把卡的重写写过的每一节恢复成那次重写留下的版本（§30.5），之后又被写过的节不动、在回答里点名（同 revert 点名之后变过的条目）。重写还没开始就把卡的节从排队的作业里拿掉（作业空了就取消）；正在跑的不再写卡上还没写的节，已写的恢复。卡上每个 op 都是 add 或 amend 才可撤——revert 能撤的就这两种：supersede、retire 结束了一条 lineage，什么都带不回来，reinforce、challenge 照常回答（challenge 在 Review 里 Re-confirm）——rewrite 卡按下后、或没按就写了之后可撤：没按就写的卡照已 Apply 的 rewrite 卡撤，节恢复、事实从还没开始的作业里拿掉，它的节仍计入当天的数。plan 卡（C17，owner 11-07 定）：一个事务里，先锁卡，再锁 space 行（FOR NO KEY UPDATE，同 plan 的每个写入；只锁在用的 wiki：锁卡之后 wiki 进了回收站，就回 404，什么都不写，`space.trash`）；plan 必须还停在这张卡按出的版本——最新、而且是确认版——之后存过别的版本（草稿或确认版都算）拒 `WIKI_REVISION_CONFLICT`，什么都不写；把卡起草时依据的那一版原样再存一次——大类、各篇、各节和它们的 key、新字段、目标篇数、闸的报告和仓库核对——作为 origin `owner` 的新版本（`plan.routes.edit` 的 storeIn）并确认它（`plan.routes.confirm` 的 confirmIn）；再把这张卡那一版的构建替换或拿掉的每一节（§30.1：原因 build、那一版）恢复到这些构建留下的第一版，经 §30.5 的恢复，不问模型：句子、脚注、`repoSha` 与 `materialSha256` 都回去，这节按原指纹算；恢复替换掉的文字也留一版（原因 `restore`）；之后被别的写过的节不动、在回答里点名。只有卡的那一版才有的节（拆出来的新篇）不在 Undo 确认的版本里，谁也不读。提交之后，照确认那样请求这一版的构建（`plan.jobs.request`）：恢复过的节都按指纹不变，不再写。卡那一版还在跑的构建不再写任何东西（它的版本已不在用，写入在文档之前 FOR SHARE 锁住所写的版本，§30.6），还没造出的构建造的是在用的那一版。plan 卡在已 Apply、plan 还停在它按出的版本时可撤；之后存过别的版本就不可撤，卡上写明（28.5），留 Open in Plan。卡读 `Undone` |
| `retry` | `Try again`：已 Apply 或没按就写了、重写失败的卡（没按就写的再排时事实仍标 `auto`），把它的节再作为强制节排一次，同 apply 的排法；plan 卡则在它按下确认的那一版仍在用时，照 Plan 页的重建再请求一次那一版的构建（`plan.jobs.rebuild`），卡改记这次构建、结果重新算未看。别的卡回 409 |
| `seen` | owner 打开了这张卡已经出了结果的重写（面板显示了它、圆按钮滚到它、或 See changes 打开它）：记一次 `seen_at`；读起来一样或失败的重写从此不再等 owner（28.7）。别的都不写；还没结果的卡不写 |

- Apply（entry、rewrite 卡）也把这场聊天里在等它的 rewrite 卡在同一事务里排上，并进同一个跟进作业（28.5，D6）。
- Applied、Edited、Discarded、Undone、没按就写的 Rewritten，以及告诉过 agent 之后才结束的重写（settled），随 owner 的下一条消息作为
  `<orbit_wiki_drafts>` 送达，不单独开回合：卡的 `told_at` 早于重写作业结束时，它再被告诉一次，所以 agent 能知道它听说「还在写」的那次重写的结果。
- 安全底线不动：`decide` 仍只在 owner 门上，agent 没有接受、确认的工具（`agentSurface.notTools`）；一张卡本身从来不是确认（设计 §11）。

### 28.7 圆按钮与「等你」

- **位置**：wiki 各页（Settings 与分享链接除外）窗口右下角，只有图标；桌面 52、距边 24，手机 56、距边 16 加安全区；品牌蓝，固定在窗口上，不随正文滚动；面板或
  sheet 打开时藏起来，关掉回到原处；正文底部多留 88，按钮浮在条目抽屉上面；页头不放 Chat，其余按钮不动（设计 §3）。
- **三个数**（列聊天的 `fab`，`wikiChatFabCounts`，按这个 space 不在 Trash 里的全部聊天）：`needsYou` = 开着的聊天里会话在等 owner 的审批与提问（同会话列表的数）
  + 每场聊天里需要 owner 的卡（开着的卡 `draft`、`changed`，和在等 owner 的重写）；`working` = 有开着的聊天有回合在排队或在跑，或有卡的重写在 `rewriting`；
  `updated` = 重写结果是 `updated` 而还没看过的卡数。
- **四种样子**（`wikiChatFabState`，依次）：`needsYou` 大于 0 → 等你，琥珀数字，悬停 `1 needs you` / `N need you`；否则 `working` → 在忙，外面转一圈，`Working…`；
  否则 `updated` 大于 0 → 写完，绿色对勾，`Wiki updated`，打开看过就消失；否则平时，`Chat`。每次列聊天时推导，不存（设计 §3）。
- **「等你」数 W**（`docs/wiki-design.md` §12.3.3：等你的每一件都算进 W，W 里的每一件点进去都找得到）：每个 space 加 `chatWaiting`——已 Apply 的卡里在等 owner 的重写，
  一张算一件（`wikiChatWaiting`）：被挡住的一直算到不再被挡；读起来一样或失败的算到 owner 看过、Try again 或 Undo。还没处理的卡不算（草稿不催、不过期，设计 §11），
  审批不算（会话那边已经算了，W 不重复数）。Activity 为它画一条琥珀横幅 `1 rewrite needs you` / `N rewrites need you`，点开到第一张这样的卡；W 仍等于琥珀横幅之和。
  Android 这一期没有聊天，不读 `chatWaiting`，它的 W 仍是前两项，每一件都点得开。

### 28.8 卡下的重写

- plan 卡的重写是它的按压（或它的 Try again）请求的那次构建（`wiki_plan_job` 的 build，卡上记着；记下之前取按下之后这一版最新的一次）：
  之后 owner 在 Plan 页对同一版的重建不是这张卡的。按卡的节读，每节读它所在那篇的报告（一张卡可重建几篇，C17）：构建排队、已建且作业在跑或没被挡 → `rewriting`；构建被挂起（维护没指定 workspace）
  → `waiting · no_workspace`，作业被挡 → `waiting` 加 §29.6 的原因；结束后按作业报告逐节读：写了且句子变了（或第一次写）→ `updated`，写了读起来一样或没动
  → `same`，失败或没写到 → `failed`，已确认 plan 里没有了 → `gone`。从没请求到构建的 plan 卡读 `failed`，Try again 去请求。
- 已 Apply 的卡、和没按就写的卡（`rewritten`）的重写，是带着它这次按压（或标 `auto` 的事实）的最新一个 `docs_follow` 作业（§29）：排队且没被挡、或在跑 → `rewriting`；被挡 → `waiting` 加原因（§29.6）；作业结束后各节按
  §29.7 读：`updated`（句子变了）、`same`（写了、读起来一样）、`failed`（没写成）、`gone`（已确认 plan 里没有这一节了），卡的结果取依次第一个出现的 failed、same、
  updated、gone。没有 Rewrites 的卡没有重写。
- 那一行是 `wikiChatResultLine`：`Rewriting 3.1 §3 and 7.1 §2…`（作业拿到提交后写 `… from main@7f3e2a1…`）、`Rewrite waiting · Maintenance is running`、`Rewrite failed`，
  或逐节写结果、有一节变了就以 `Wiki updated` 开头（图 42 ③：`Wiki updated · 3.1 §3 — 1 sentence · 7.1 §2 — reads the same`；一节读起来一样写 `3.1 §3 — reads the same`，
  不在 plan 里了写 `3.1 §3 — no longer in the plan`）。
- 动作：被挡的原因归 owner 在 Wiki 设置里修时给 `Settings`；失败给 `Try again`；变了或读起来一样给 `See changes`（§30.4）。没有一种是静默的：都写在卡上，
  等 owner 的都算进「等你」（设计 §11：Nothing blocks in silence）。

### 28.9 案卷、实时事件与边界

- 维护运行的案卷跳过聊天里的起草调用（`wiki_propose`、`wiki_draft`、带 `corrects` 的 `wiki_note`），同 `wiki-dossier.ts` 跳过读 wiki 的调用：被 Discard 的卡不会被
  下一次维护读回来。owner 的原话照常进案卷。
- 卡建出、被替换、被按，卡的重写作业排队、被挡、开跑、结束，都在事务提交后发一次 `wiki.changed`（只带 space id），面板、圆按钮和 Activity 重读（§13）。
- 分享链接的访客没有按钮，也看不到聊天；开了 Footnotes 的分享链接读得到被引成脚注的 owner 原话，卡的 Sources 上写明（设计 §10）。聊天进 Trash：从历史里消失，
  已 Apply 的不受影响，没处理的卡读 `Not applied`。配额、槽位同普通会话（`Waiting for slot`）。重复条目：语义检索没开，按压前卡上显示 `similar[]`。
  发出去的选区，所在的节后来被维护（或别的）重写了：附件标 `Outdated`，句子照发出时的样子留着；在它上面起草的卡照 28.5 的推导读（changed）。

### 28.10 落地次序

- 迁移：`session.wiki_chat_space_id` 随 C5（0476，同一次迁移还加了 `conversation_turn.wiki_context`：消息的页面与选区附注在投递时按它记下的 id 读；0479 校验 0476 的三条 SOURCE CHECK，并 CONCURRENTLY 建 `session_wiki_chat_space_idx`），`wiki_chat_draft` 随 C6，`wiki_doc_section_version` 随 C3，`docs_follow` 进 `wiki_job_kind_chk` 与 §24.2 的两条部分唯一索引随 C4；
  取号前扫 main、所有 `origin/project/*` 与已推的 `orbit/*` 分支，登记 db-write-inventory、public-id-coverage 的 CONTROLLERS、`PUBLIC_ID_FIELDS`、迁移账本与 PAT 装饰器。
- `wiki_chat_draft` 是迁移 0483（C6；0481、0482 当时已被别的分支取走）：一张卡一行，`(space_id, owner_id)` 外键随 space 级联删除，会话、被替换的卡与
  Apply 记下的变更集是没有外键的历史引用。除契约 28.5 列的各项外多三列：`trust_before`（Apply 时卡上每个 amend 的条目原来的 trust，Undo 照它放回）、
  `told_at`（按压随下一条消息告诉 agent 的时间，投递的事务里写）和起草调用的幂等键与请求摘要。`replaces_id` 上的部分唯一索引让一张卡至多被替换一次。
- Undo 的三种情形（C6）：重写已写的节，按这张卡的跟进作业留下的第一版恢复（之后被别的写过的不动、在回答里点名）；排队中的作业拿掉这张卡的按压，
  空了就取消；正在跑的作业写一节前先 FOR SHARE 读请它写这节的卡（`WikiDocs.store`，在条目和文档之前），卡都撤了就不写。
- 闭集随做它的任务扩：`wiki_draft` 进 `agentSurface.tools`、`toolSpecs`、`cli`（C6，已进，runner 发版）；`docs_follow` 进 `jobs.kinds`、`kindRuns`、`carry.kinds`（C4）与 OrbitKit 的
  `WikiJobKind`；SOURCE 的 `CHAT_UPSTREAM` 进共享的 `SourceKind` 与三条 CHECK（C5）。
- 新句子 web 先在 `src/web/src/lib/wikiChat.ts` 定义（取自 `WIKI_CHAT_COPY`），Swift 的 `WikiCopy` 镜像，parity 测试缺项必须红、不许 skip；OrbitKit 的状态逻辑读
  `wiki-chat.fixture.json` 的向量。
- C17（一张卡改多篇、plan 卡的 Undo）不加迁移：卡的 `change`（jsonb）存 `{ baseVersion, version, docs, categories, build?, undoVersion? }`，读到 C12 存的
  `{ doc, category }` 当一篇；`undoVersion` 是 Undo 存下并确认的版本，下一条消息的 `<orbit_wiki_drafts>` 告诉 agent 它。写文档在文档行之前 FOR SHARE
  锁住所写的那个 plan 版本行、确认它还在用（§30.6），一次写入拿掉的节也留版（§30.1）。Undo 的锁序：卡 → space 行与 plan 各版本 → 恢复的条目（FOR SHARE）
  与文档；和条目卡按压（卡 → 条目 → 文档 → space 行）同时碰到同一条目时可能成环，PostgreSQL 断开其中一个，`withTransactionRetry` 重试。

### 28.11 面板（客户端，`chat.panel`）

- **头**：标题（点开是这个 space 的聊天历史，即列聊天）、`+` 新开、`↗` 换成完整会话页、`✕` 收起（聊天不结束）。新聊天时标题下一行是 `Runs in`，只放
  workspace，发出第一句后收起；聊天开始以后不再显示 workspace（owner 11-07 定，效果图 43 ②）。
- **地址**带 `?chat=<session>`：翻页不关，刷新还在。**输入框**就是 session 页的 composer，同一个组件（效果图 43 ②④⑤）：附件行（页面与选区在前，28.4，
  然后是图片与文件，各带 ×）、输入框、工具栏（`+`、模式、模型与思考强度、用量、发送与 Stop）、斜杠菜单，运行中照 session 页插话或排队。新聊天的模型、
  思考强度、速度与模式随建聊天发出，之后照 session 页改会话配置。换 provider 与账号只在完整会话页。
- **归属**：一场聊天属于一个 space，换 space 看到的是那个 space 的聊天；它不进 workspace 的会话列表（Open、Completed、All、Trash、侧栏计数都不算它），只在 wiki 旁的聊天列表里；按 id 打开时页头有来处标签 `From Wiki`。
- **宽度**（设计 §4.1，做面板时按真页面校准）：

| 窗口宽 | 面板 | 目录栏 |
| --- | --- | --- |
| ≥ 1440 | 右侧停靠，默认 400，可拖 320–560 | 照旧 |
| 1200–1439 | 右侧停靠 | 收进现有的 Contents 抽屉 |
| 640–1199 | 从右滑出，盖住正文右侧，不加遮罩 | Contents 抽屉 |
| < 640 | 底部 sheet，半屏与全屏两档 | Contents 抽屉 |

- 条目抽屉开在面板左边。web 由 C8、C9 画；iOS 是两档 sheet，半屏时正文还能滚（C11，设计 §9）；Android 这一期没有。

---

## 29. 跟进作业 `docs_follow`（`docs.follow`）

JSON 里是 `docs.follow`；设计 `docs/wiki-chat-design.md` §8.1–§8.3、§8.5，沿用 `docs/wiki-comment-to-session-design.md` §12.1，去掉它的 runner 路径：那份的 §11.7 随 P11 作废，
没有 `orbit wiki docs follow`，跟进只由 wiki-worker 跑。实现 C4。

### 29.1 一个作业，两种触发

任何改动进 main、任何一次聊天按压，wiki 马上跟上：受影响的节由 wiki-worker 重写，不等维护到期（20 个会话或 24 小时），追赶期也不跳过。

| 触发 | 事实 | 优先级 |
| --- | --- | --- |
| 聊天按压 | 有 Rewrites 的卡被 Apply 或 Edit，以及它的 Try again：卡上列的节，强制。方案 A 边界内没按就写的 rewrite 卡是同一种事实、标 `auto`（§28.5） | 1，在按压自己的事务里建；`auto` 的在起草调用、或它等的那张卡的 Apply / Discard 的事务里建 |
| 会话合并 | 会话合并到 main 的回执（`session_merge_receipt`：落地的结果，目标是仓库的 main） | 这场会话是聊天时 1，否则 0；回执提交后建 |
| 落地线进 main | MAIN 线任务的落地、项目晋升记为 MERGED 的回执（`docs/project-integration-line-contract.md`） | 0；回执提交后建 |

- 别的都不排：没有时钟、没有定时、没有扫（硬约束 5），没有事实就没有作业。Orbit 之外直接推到 main 的提交没有事实，下一次跟进或维护比到当时的 main 时一并带上；
  合进别的分支的，等落地线把它带进 main 才算。
- 哪些 space：回执所属 owner、仓库与回执相同的 space——回执的仓库是它的提交所在的那个，按 `repo_url_norm` 规范化。先看会话 workspace 的仓库；只有 workspace 没有仓库时才看回执项目的
  codebase，而且只看这段提交可能在的那个：落地作业（integration job）落进的 codebase，否则会话取源的 codebase，否则项目各 codebase 只指一个仓库时的那个仓库。说不清是哪个时这条回执不算事实：
  项目可以跨仓库，一个仓库的提交从不排给另一个仓库的 wiki。没有已确认 plan 的 space 不写文档，不排。
- **每个 space 最多排一个**：排队中再来的事实在一次写里并进去——强制节和它们的按压、合并都追加，优先级取所带最高——运行中再来的等它结束后再排一个。
  并入在 space 行锁（`wiki_space FOR NO KEY UPDATE`，space 的 plan 与维护写入方取的同一把锁）下做，同时来的两个事实只建一个作业；同一次 main 的改动
  ——重复送达的回执，或一次晋升为它的每个任务各写的回执，都是同一段提交——只带一次。
- `docs_follow` 是 wiki-worker 的 `wiki_job` 种类，迁移 0477（C4）起在 `jobs.kinds`、`kindRuns`、`carry.kinds` 与 `wiki_job_kind_chk` 里。作业在
  `src/apiserver/src/wiki-worker/wiki-docs-follow-job.ts`，事实的并入在 `src/apiserver/src/wiki/wiki-docs-follow.ts`。

### 29.2 写哪几节

- **强制的节**（按压）：不看指纹一定写——按压在自己的事务里给每节写 `stale_at`（撤句用的同一个标记，§22.6），所以 §22.5 的规则会重写它。
- **合并的节**：已确认 plan 里写过的节，它的 `repoSha` 被作业的 origin/main 快照越过，而越过的那些提交改到了它引用的文件——维护运行的比较（§27、
  `maintenance.job.docs.byRepo`）缩到这几个提交改到的文件；被删或改名走的引用文件先撤句（§22.6 仓库文件那一条）。指纹没变的节不调模型，什么都不写。
- 一篇里有节被写，它的概述照生成的办法交给写作者，写不写由指纹决定。

### 29.3 多给的材料

- 每节的材料同生成（§22.10、§22.13）。强制的节多给两样（设计 §8.2），否则 `entriesPerSection` 可能挤掉 owner 刚 Apply 的条目、写回原样：这张卡写下的条目
  （Apply 之后的样子，各带 live 出处，至多 `sourcesPerEntry` 条），和这场聊天里 owner 的原话——作为写作者可以引的记录：turn 是一手出处，文档和其中的句子从来不是（§22.8）。
- 标 `auto` 的事实不给这场聊天的原话（设计 §7.2）：没经按压就发布 owner 的话不对，它能被引成脚注、在开了 Footnotes 的分享链接上被访客读到。
  只由 `auto` 事实要求的节没有聊天的 turn；同一节也有 owner 的按压时，给到最新那次按压为止的原话。另外（D11）：生成自己的记录搜索
  （§22.10 `docs.material.search`）对任何节都不取 wiki 聊天的 turn——聊天里的话只经按压进入一节。
- 合并的节另给这些提交改到的文件，按 §22.13 切一节来源的办法切，在作业的快照上读。只给文本文件；索引读的八种语言的文件都算（§26.10）。
- 句子照旧逐句引一手原文、逐字核对。

### 29.4 追赶与每日上限

- space 在追赶时，维护运行的文档步骤照旧跳过；跟进作业照跑，它只写受影响的几节。
- 合并与落地要写的节（按压的不算）每个 space 每天（UTC）至多 40 节（`docs.follow.rules.sectionsPerDay`，设计里的 `followSectionsPerDay`），按这个 space 的跟进作业
  自零点起为合并与落地写下的节数（指纹没变、没写的不算）。会超过时按 plan 顺序写到剩余为止，其余原样留着——它们仍落后于 main，下一次维护运行会写（§27）——报告记下留了
  几节（`left`），Activity 写 `N sections left for the next maintenance run`（§30.4）。按压的节不计数，也从不留下。
- 没按就写的节（`auto`）也是按压的节：不计 `sectionsPerDay`，起草时计入 `chat.rules.chatAutoSectionsPerDay`（§28.5）。
- 这个上限是契约常量，不是设置：10-09 的设计说可以在 Wiki 设置里改，聊天设计只给了这个数。

### 29.5 怎么跑、和谁互斥

- 照 §22.13 生成的跑法，只跑这几节（`runWikiDocsBuild` 的 `only`）：经这个 space **维护 workspace** 的 runner 拿 origin/main 的快照（可以和聊天不是同一台，设计 §5），
  读文件，模型请求按作业的优先级进队列（步骤同生成，单元自成一套，重放复用每个答案），每节写完立刻经 `WikiDocs.write` 写入。
- 只和写文档的作业互斥（§24.2）：可以和同一 space 正在跑的 `articles`、`verify`、`import`、`smoke` 同时跑，遇到 `maintain`、`docs_build`、`plan_draft`、`plan_revise`
  和另一个 `docs_follow` 照等。
- 优先级取所带最高：按压 1、聊天的合并 1、别的合并与落地 0（`docs.follow.priorities`）。1 是 owner 的事，排在后台维护前面，模型请求也带着它进队列（§25.2）。

### 29.6 等待的原因

- 不在跑的跟进作业为什么等（`wikiDocsFollowWaiting`，依次）：排队中的先看同一 space 有没有写文档的作业在跑——维护 `Maintenance is running`、生成
  `The documents are being built`、plan 的起草或修订 `The plan is being drafted`、另一个跟进 `Another rewrite is running`——再看 System model（读状态不是 up：
  `wiki worker not running`、`System model not configured`、`System model refused the key`、`System model unreachable`），再看读仓库的 runner（`repoOps.looks` 不是 ready：
  `Maintenance has no workspace`、`The maintenance workspace has no runner`、`Waiting for the runner to come online`、`Upgrade the runner to read the repository`）；
  停在某处的（`waiting_for`）看它停在什么上。什么都没挡住、只是在排队的不算等待，是 `rewriting`。
- 卡上和 Activity 用同一句话（`chat.copy.waiting`，后两组沿用 Wiki 首页状态行现有的说法）；原因归 owner 在 Wiki 设置里修的（`no_workspace`、`runner_missing`）旁边给 `Settings`。

### 29.7 结果、报告与 Activity

- 每节四种结果：写了（句子整节替换）；没变（指纹相同、没撤过句：只有合并的节会这样）；不在了（已确认 plan 里没有这一节：设计 §10 的 `Section no longer in the plan`，不写）；
  失败（没写成：模型失败或引文核对不过）。强制的节写了以后和它被替换的那一版逐句对照（§30.3）：有句子变了是 `updated`，一句没变是 `same`——读起来一样，卡上照实写，
  不假装改好了（设计 §8.3）。
- 作业没有一节失败就成功，否则以 content 失败、其余照写，同生成（§22.13）；infra 失败照重试规则重试（§24.4）。
- 报告 `{ sections: [{ doc, key, outcome, changed, versionId, forced, draftIds }], left, usage }` 写在作业上（`jobs.progress`、`jobs.carry`）：卡的读和 Activity 的 Docs 行读它，
  Activity 的作业读不读（`jobs.read.never`）。
- 作业是 Activity 的 Runs 卡里普通的一行（§24.8）；写了什么在 Recently changed 里作为 Docs 行出现，带原因（§30.4）；留下了节的作业多一行写留了几节。
- 写的每一节都留下被替换的那一版（§30），原因是触发它的事实：按压记 `chat`，回执记 `merge` 或 `landing`。

---

## 30. 节的留版（`docs.versions`）

JSON 里是 `docs.versions`；设计 `docs/wiki-chat-design.md` §8.4，沿用 `docs/wiki-comment-to-session-design.md` §12.2。实现 C3。

### 30.1 什么时候留

- 任何一次整节替换——一次写入点名、结果不是 unchanged 的节（§22.5）——都在 `WikiDocs.write` 自己的事务里把被替换的那一节留成一版，不论是谁写的：维护运行、生成、
  跟进作业、恢复旧版。第一次写的节没有替换任何东西，不留；指纹没变、没重写的节不留（10-09 §12.2 原样）。一次写入拿掉的节——这篇在用的 plan 里已经没有它，
  写入把它删掉——也按这次写入的原因留一版（C17）：plan 卡的 Undo 靠它把构建移走或去掉的节放回去（§28.6）。
- 表 `wiki_doc_section_version`：owner、space、篇的 slug、节的 key；那一节当时的块、句子（正文、状态、脚注号、新事实记号、撤下的原因）与脚注；当时的 `repoSha`、
  `materialSha256`、生成时刻；被替换的原因；时间；替换它的是哪个作业，或 owner 的恢复。
- 每节至多 5 版（`docs.versions.rules.perSection`）：再留一版就在同一个事务里删掉最老的。

### 30.2 原因

| 原因 | 何时 | 一行里怎么说 | See changes 的标题 |
| --- | --- | --- | --- |
| `maintenance` | 维护运行 | `after maintenance` | `After maintenance` |
| `build` | 生成某个 plan 版本 | `after the build of plan version 27` | `After the build of plan version 27` |
| `merge` | 跟进作业，为会话合并到 main | `after <会话标题> merged` | `After <标题> merged · 7f3e2a1` |
| `landing` | 跟进作业，为落地线进 main | `after <任务或项目标题> landed` | `After <标题> landed · a1b2c3d` |
| `chat` | 跟进作业，为聊天按压 | `after chat <聊天标题>` | `After chat <标题>` |
| `restore` | owner 恢复了一版 | `restored by you`（团队账号：`restored by a member`） | `Restored by you`（团队账号：`Restored by a member`） |

`wikiDocVersionReason` 给一行里的说法，`wikiDocVersionHeading` 给 See changes 的标题（有提交就带短 sha）；客户端自己接上时间。

### 30.3 逐句对照

See changes 逐句对照（`wikiDocSentenceDiff`）：一版的句子和替换它的文字（下一版的；最新一版就和这一节现在的比）取最长公共子序列；句子去首尾空白、中间连续空白读成
一个再比；两种排法一样长时先删后加。每句是 same、removed（划线）或 added（加底色）；改动句数按每一段连续增删取多的一边，所以改写一句算一句。标题、代码块、图不是句子，不比。

### 30.4 读

- 文档读（§22.7）给每节加最近一次改动 `change: { versionId, reason, at, changed }` 或 null：页面据此在上次来过之后被重写的节旁标蓝点 `Updated`（沿用客户端的 `wikiSeenKey`），
  点开看版本。
- `GET /api/wiki/spaces/:id/docs/:slug/sections/:key/versions`：`{ spaceId, slug, key, versions }`，新的在前、至多 5 版，每版 `{ id, reason, at, replacedBy, changed, rows }`——
  `rows` 与 `changed` 是它和替换它的文字的对照。已确认 plan 里没有的节回 404。
- `GET /api/wiki/spaces/:id/doc-changes`：Activity 的 Recently changed 的 Docs 行，新的在前、至多 50 行：留下的一版是 `{ kind: "section", doc, key, where, title, versionId, reason, at, changed }`，
  写作 `3.1 §3 rewritten · after <标题> merged · 1 sentence changed`（恢复写 `3.1 §3 restored · 1 sentence changed`，一句没变写 `… · reads the same`）；留下了节的跟进作业是
  `{ kind: "left", jobId, at, left }`，写作 `N sections left for the next maintenance run`（`wikiDocChangeLine`）。时间线（`GET /api/wiki/spaces/:id/timeline`）照旧只有 op，
  任何客户端都不会读到不认识的行。

### 30.5 恢复旧版

- `POST /api/wiki/doc-versions/:id/restore`：owner 对文档唯一的写（§22.2）。把这一节放回那一版留下的样子——块、句子、脚注、`repoSha` 和 `materialSha256`——所以这节按原指纹算，
  下一次维护不会无故重写它（设计 §8.4）；被它替换的文字也留一版（原因 `restore`），恢复本身也能撤回。照 `WikiDocs.write` 的规矩写（先 `FOR SHARE` 锁住 via entry；经由已撤条目的
  句子存为 withdrawn、那一节 stale），先问 `requireConfirmedPlan`；已确认 plan 里没有这一节、或版本不是这一节的，回 409。
- 只认 JWT：带会话头 `WIKI_OWNER_CHANNEL_ONLY`，个人访问令牌 `OWNER_INTERACTIVE_CREDENTIAL_REQUIRED`，别的 owner 的版本一律 404。聊天的 Undo 经同一个写入方恢复（§28.6）。
- 没有工具读写版本（`docs.tool` 不变）；恢复在事务提交后发一次 `wiki.changed`。

### 30.6 落地（C3）

- **写入方说原因**：`WikiDocs.write(principal, spaceId, slug, body, cause)`，`cause` 由写的作业给出：维护 `{ reason: 'maintenance', jobId }`、生成
  `{ reason: 'build', jobId, planVersion }`、跟进 `{ reason: 'merge' | 'landing', jobId, title, sha }` 或 `{ reason: 'chat', jobId, title }`；`restore` 只属于恢复，
  调用方写不出来。写的回答每节多两项：`versionId`（这次替换留下的版本）和 `changed`（逐句对照改了几句），第一次写、没重写的节都是 null；跟进作业的报告
  （§29.7 的 `versionId`、`changed`）从这里取。
- **读的形状**（类型在 `src/shared/src/wikiDocs.ts`）：`reason` 是 `wikiDocVersionReason` 收的对象 `{ kind, title?, sha?, planVersion? }`，只带这个原因有的项；
  `replacedBy` 是 `{ kind: 'job', jobId }` 或 `{ kind: 'restore', versionId }`；Docs 行的 `title` 是节的标题。恢复回
  `{ spaceId, slug, key, versionId, outcome, keptVersionId, changed, status, counts }`：`outcome` 是 `restored`，或这一节已经是那一版的样子时的 `unchanged`
  ——块、每句的块、正文和脚注、`materialSha256` 与 `repoSha` 都和那一版一样——什么都不写、不留版、句子 id 不变，所以重复按不会挤掉旧版。状态、新事实记号和
  撤句不比：它们由写入按当时的文档和条目推出，照那一版再写一次也是按当时的推；stale 也不比，标记照旧留着。`keptVersionId` 是被替换的文字留成的版本，
  恢复它就撤回这次恢复。恢复不改文档行的 plan 版本和提交。
- **聊天的 Undo**（C6）走同一个写入方：`WikiDocs.restore(ownerId, versionId, null, { slug, key })`，给了节就核对，版本不是这一节的回 409。它自己开事务；
  要和撤回变更集放进同一个事务时，从同一个 `store` 接进去，锁序照旧先条目、后文档。plan 卡的 Undo（C17）在同一个事务里先存好、确认 plan，再经它恢复：
  恢复要写进的是刚确认的那一版。
- **写入锁住所写的版本**（C17）：`store` 在条目之后、文档之前把所写的 plan 版本行 FOR SHARE 锁住，确认它还是在用的那一版，否则 `WIKI_PLAN_STALE`。确认别的版本
  （plan 卡的按压、它的 Undo、Plan 页的确认）要改这一行，所以要么等这次写入提交，要么这次写入等它提交、读到版本已被取代、什么都不写；只读一次的话，过了检查的
  写入可能落在 Undo 恢复过的节上。
- **Activity 的 `left` 行随 C4**：`doc-changes` 把留下了节的跟进作业（报告的 `left` 大于 0）作为 `left` 行，按结束时刻和 `section` 行一起新的在前排。
- 迁移 `0475_wiki_doc_section_version`，一节的版本按 `seq` 排先后；pg spec 是 `src/apiserver/src/wiki/wiki-doc-versions.pg.spec.ts`。
