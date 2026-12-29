# Task / Session / dependency 的 canonical 锁序

`docs/postgres-deadlock-barrier.md` 记录的是**病**：2026-08-21 的两次 `40P01`，以及把它们变成确定性
夹具的那套 barrier。本文件是**答**：一套写下来、可执行、由真实 `pg_locks` 而不是由 SQL 长相推导出来的
全局锁序，以及每一个 Task/Session/dependency 写入来源在其中的位置。

| | |
|---|---|
| 锁序本身（可执行的那一份） | `src/apiserver/src/common/lock-order.ts` |
| 静态清单 + 不变量的静态守卫 | `src/apiserver/src/common/lock-order.spec.ts` |
| 修复后的 barrier 回归（正反两个到达顺序） | `src/apiserver/src/deadlock/lock-order.pg.spec.ts` |
| 回归用的修复后剧本 | `src/apiserver/src/deadlock/lock-order-fixture.ts` |
| 两条生产基线（**保持原样**，仍是修复前证据） | `src/apiserver/src/deadlock/orbit-lock-fixture.ts` |
| 0132 的 dependency revision（HISTORY: dropped by 2341） | `docs/task-dependency-revision.md` |

```
scripts/deadlock-barrier.sh lock-order   # 只跑本文件的回归
scripts/deadlock-barrier.sh all          # harness 自检 + 两条基线 + 本回归 + 0132 commit-time check 等
```

## 0. 为什么锁序必须写成"关系级"而且必须算上隐式锁

两次生产死锁里，**每一次至少有一把锁不出现在任何一条 SQL 文本里**：

* `INSERT "task"`（带 `creator_session_id`）会由 `task_creator_session_id_fkey` 的**内部约束触发器**
  替它取走那条 Session 行的 `FOR KEY SHARE`；
* 一条事务里**第二次**写同一行 `session`，会让 PostgreSQL 重跑该行的**全部**外键
  （`ri_triggers.c` 的 `RI_FKey_fk_upd_check_required`：旧行 `xmin` 等于当前事务时，即使外键列一个字节都
  checked even when unchanged), so the five tables `user` (`creator_id`) / `account` (`owner_id`, also `user` before 2346) / `workspace` /
  `runner` / `task` each have one `FOR KEY SHARE` taken on them.

所以任何只看"应用代码写了哪些 `FOR UPDATE`"的锁序都是假的。下面每一条都由实测得来，
`lock-order.pg.spec.ts` 把关键的两条钉成了断言：

```
BEGIN; SELECT … FROM "session" … FOR UPDATE;
UPDATE "session" SET last_turn_at = …                 → 持有 session                     （仅此一张表）
UPDATE "session" SET last_assistant_text = …          → holds session "user" account runner task workspace
```

第一条同时否掉了一个很容易想当然的假设：**`SELECT … FOR UPDATE` 不会武装外键重查**——它不改 `xmin`，
只写 `xmax` 与 lock-only 标志位。所以"先 `FOR UPDATE` 再写一次"是干净的；脏的是"写第二次"。

## 1. Canonical partial order

秩由小到大。一个事务按**非递减**的秩取锁；同一关系需要多行时，**按 id 排序、一条语句、一次取到本事务
将会需要的最强模式**（`orderedIds`）。

| 秩 | 关系 | 这些路径取的模式 | 为什么在这个位置 |
|---|---|---|---|
| 10 | `user` | `FOR NO KEY UPDATE` (first half of the owner graph mutex; settings writes) · `FOR UPDATE` (account closure, account purge) · `FOR KEY SHARE` (foreign keys pointing at a person, such as `session.creator_id`) | The first lock of every multi-row Task write. See I1. The mutex does not take `FOR UPDATE` here: a transaction that has already inserted an owned row (12) and then inserts a Session (rechecking creator, 10) would otherwise form a cycle with a mutex waiting on that `account` row; `FOR NO KEY UPDATE` does not conflict with `FOR KEY SHARE`. |
| 12 | `account` / `account_member` | `FOR UPDATE` (second half of the owner graph mutex, account closure, account purge) · `FOR KEY SHARE` (every `owner_id` foreign key: task, session and so on, since 2344–2353, and `managed_sandbox.account_id`, since 2430; before that `user`) · `FOR NO KEY UPDATE` (Drive quota; a user rename carried to their PERSONAL account) · `FOR SHARE` (one member's row, while a report of their sign-in on a team's runner is applied, `runners/team-logins.ts`) · inserted/deleted along with the user | Inserting one row of owned data waits for the mutex here. Directly after `user`: the trigger 2342 puts on `user` writes this row within the statement that has just written the user row. It comes before everything the account owns, so a purge takes it here first instead of meeting it only when the user is deleted. A sign-in on a team's runner takes its member's row first, then the `runner` row, then writes `runner_login`; a member who leaves writes that row after their own, so the two wait for each other here. `runner_login` is a leaf: neither takes anything after it. Under a team's row its Cloud Machines are made, assigned and given back too (`managed-runners/team-machines.ts`): `managed_runner`, then `runner`, as the manager takes them. |
| 13 | `added_runner` | `FOR UPDATE` (a member opening, closing or taking back their own runner, and deleting that runner) · `FOR KEY SHARE` (attaching a machine to such a runner) · inserted/deleted along with the runner or the membership | After `account` (12): a team's membership changes under that lock, a member must still be one when they add, open or take back their own runner, and leaving takes it back under the same lock. Before `workspace` (15) and `workspace_machine` (18): taking a runner back takes this row first, then the workspaces with a machine on it, then those machines (which the ON DELETE CASCADE of `workspace_machine_added_runner_fkey` reaches), and last the Sessions (30) whose merge nobody has picked up. A transaction that attaches a machine takes this row through the foreign key, so by I4 it takes it early, before the workspace. |
| 20 | `task_list` | `FOR UPDATE`（列表策略写）· `FOR KEY SHARE`（`task.list_id` 外键） | 暂停一个列表要先写列表行、再写列表里的每个 Task，所以列表在 Task 之前。 |
| 30 | `session` | `FOR UPDATE`（runner lease fence / inbox / lifecycle）· `FOR KEY SHARE`（`task.creator_session_id` 外键） | 见 I2、I3。也是 runner events 事务的**全部**锁集合。 |
| 40 | `project` | `FOR NO KEY UPDATE`（容量 fence、verdict 门、acceptance reopen、reconcile）· `FOR KEY SHARE`（外键；HISTORY: until 0164 也有 outbox） | 在 `session` 之下：`session_project_capacity_serialize` 是 Session 写入的 BEFORE 触发器，那时 Session 行已经在手。在 `task` 之上：这是全系统那一个顺序（project → task）——`session_admission_lock_order`（0130）在**同一条 Session 写入**里先取 project、再取它的 task `FOR SHARE`，而现役取锁方也都取这个方向（`SessionsService.resume` 先取 project `FOR NO KEY UPDATE`、再用 `FOR SHARE OF t NOWAIT` 确认 scope；`ProjectHandoffService.declare` 先两个 project、再它声明的那些 task）。 |
| 50 | `task` | `FOR UPDATE`（删除）· `FOR NO KEY UPDATE`（更新）· `FOR SHARE`（准入与权限复核：`SessionsService.resume`、`taskWorkRefusalFor`、`ProjectHandoffService.declare`、`TasksService.assertPlanAuthorityUnchanged`）· `FOR KEY SHARE`（边、`session.task_id` 外键） | 多行一律 `ORDER BY id`。 |
| 60 | `task_dependency` / `task_comment` / `task_completion_evidence` / `task_completion_evidence_idempotency` / `conversation_turn` / `run_event` / `attachment` / `project_acceptance_criterion_definition` | 只插入/更新/删除 | 子行：到这一步它们的外键父行都已经在手，不会引入新的等待边。完成证据先锁 `task`(50)，再追加 evidence 与幂等键子行；来源 Session/Attempt 是不取锁、无外键的审计快照。Acceptance definition 的整组替换先锁 `project`(40)，再移动/删除/写入这些子行。0179 的 conclusion 子行原本也在这一秩，0229 随项目验收判定一起删除。0210–0212 的失败 receipt/obligation/outbox/route/handoff 子行原本也在这一秩，0226 随失败路由一起删除，它们在等待图中不复存在。HISTORY: until 0164 这一秩还有 `project_event`。 |
| 70 | `task_dispatch_epoch` | `FOR NO KEY UPDATE`（0137：边写或 Task 写之后由语句级触发器推进；触发器之外有两个写入方：auto-run sweep 的 re-arm `TasksService.rearmAutoRunMoment`，以及 startWhen 触发时的 `TasksService.onStartWhenFired`，后者在持有该 condition 行 `FOR UPDATE` 的触发事务里调 `task_dispatch_epoch_advance`） | 最后一把。在边（60）与 Task（50）**之下**，因为推进它的语句级触发器在边或 Task 写之后才触发，写入方那时已经持有它们。一个 Task 一行，`ORDER BY task_id FOR NO KEY UPDATE` 一次取到（0154）。HISTORY: until 2341 this rank also held 0132's `task_dependency_revision`, the dispatch decision's version, unread since `6418a1e5`; see `docs/task-dependency-revision.md`. |

### 三条让它可执行的不变量

**I1 — owner graph mutex 先行。** 写超过一行 `task`、或者写 `task_dependency` 的事务，第一件事是
`lockOwnerTaskGraph(tx, ownerId)`: first the `user` row (10), then the `account` row (12); a TEAM account has no `user` row,
so the second lock serialises it alone. This one rule is more useful than all the others combined: **two transactions that both hold it, no matter what they touch later:
哪些行都不可能互相死锁**，于是整张锁图只剩下"Task 写入方 vs Session 写入方"和"Task 写入方 vs Project
协调方"两类需要推理。

**I2 — Session 行在第一条 Task 写之前锁掉。** 一次 `task` 写会重查
`task_creator_session_id_fkey` 并取该 Task 的 creator Session 的 `FOR KEY SHARE`。把这些锁**提前、
排序、一条语句**取到，就是二方 05:53:11 那个环消失的原因——那个环的形状正是"一个事务在自己的 Task 写
之间穿插着取 Session 锁"。

**边写曾经也算在内**（`task_dependency_dispatch_touch` 让一次边写去重写它的 dependent Task），
**0132 之后不再是**：边写一个 `task` 行都不写（它的语句级触发器只推进秩 70 的 `task_dispatch_epoch`；
HISTORY: until 2341 they also advanced 0132's `task_dependency_revision`), so the pure edge path is left with the mutex alone (ranks 10 and 12).

`FOR KEY SHARE` 恰好就是外键本来会取的模式，所以这条预锁**没有加强也没有削弱**任何东西，它只改变
**什么时候**取：它挡不住读者、挡不住另一个 Task 事务（同模式相容），只与一样东西冲突——runner 持有该
Session 时的那把 `FOR UPDATE`。

**I4 — 一个外键稍后会隐式取的锁，作为第一条语句以同一模式先取。** HISTORY of where it comes from
(0132 to 2341)：边写入方从第一条语句就持有
`lockOwnerTaskGraph` (10 and 12; only 10 before 2344), and only in its last statement advanced the then `task_dependency_revision` (70, HISTORY);
dispatch 天生是反的——它在决策期间就要 revision，而 owner 行要等到几条语句之后 Session INSERT 的
`session_owner_id_fkey` 才**隐式**取到。0132 给这条不变量的解，是让 dispatch 的第一条语句就把 owner 行
取到手：~~`ProjectTaskDispatcherService.dispatchInTransaction`~~ 在**第一条**语句里就
`FOR KEY SHARE OF u`——同一行、同一模式、只是提前，和 I2 对 Task 写做的事一模一样。实测（HISTORY）：
`dependency-revision.pg.spec.ts`（retired by 2341）把这一句删掉重跑同一对事务，拿到 `40P01`。

HISTORY: the dispatch side of I4 has had no live implementation since the coordinator loop was deleted
(`6418a1e5`, 2026-08-23): `ProjectTaskDispatcherService`, which produced the `40P01` above, and its rank-70
partner `ProjectAuthorizationService`, the revision's only reader. 2341 then dropped the revision table, its
three advance triggers and its seed trigger, with their five functions. What 0132 left in force is the
Session INSERT's commit-time check `session_dispatch_dependency_check` (see §4), proven by
`dispatch-dependency-check.pg.spec.ts`. The path that starts a run today (`TasksService.execute` →
`sessions.create` / `sessions.resume`) does not reach rank 70 in the transaction that inserts the Session:
its Session INSERT takes only `user`(10), `account`(12) and `workspace`/`runner`/`task` `FOR KEY SHARE` through its foreign
keys. Afterwards `clearFailedForRetry` and `consumeRunAt` (`tasks.service.ts`) update `task` in statements of
their own, and when they change `status` or `run_at` the trigger `task_dispatch_epoch_update` (0137; its
function since 0154) advances `task_dispatch_epoch`, which is rank 70. The rule itself stays, and other
writers follow it (`runner-api/scheduled-wakeup.ts` takes the session `FOR KEY SHARE` first for its tick
insert).

**I3 — 一个事务对同一行 `session` 只写一次。** 理由见 §0。修复前 `POST /runner/sessions/:id/events`
一个批次最多写八次同一行（telemetry 一次、runtime id 一次、预览反规范化一次、每个后台 shell / 子 Agent
once per id), so every write from the second on, **while already holding that Session `FOR UPDATE`**, went on to take the owner row's
`FOR KEY SHARE`——正是 Task 事务取这两把锁的相反方向，也就是三方 05:47:43 环的第三条边。

## 2. 每个 Task 写入来源

完整清单在 `src/apiserver/src/common/lock-order.spec.ts` 的 `TASK_WRITE_SOURCES`，并且是**双向校验**的：
扫描器会在两个 service 里找出每一条 `task` / `task_dependency` 写语句，清单里没有的就红；清单里每个
`holds` 字符串也必须还能在它声称的方法里找到。**新增一个 Task 写入而不写明锁计划，测试会挂。**

| 来源 | 10 owner | 20 list | 30 session | 40 project | 备注 |
|---|---|---|---|---|---|
| `TasksService.create` | 有依赖/父/verifies/supersedes 时 | ✔ | ✔ | supersedes 时 ✔ | 普通 create 不排队；failure successor 在同一事务锁 source、推进 current generation、重绑边并设置 durable `run_at` |
| `TasksService.createMany` | ✔ 无条件 | ✔ | ✔ | — | 批量按 item 顺序写多行 `task`，别人无法共享这个顺序 |
| `TasksService.update` | 仅当重构 | 仅当改 `listId` | 仅当会**两次**写该行（0132 起只剩 supersession；依赖替换不再算） | 兼容性预锁或 scope fence | 0182 已删除 task → acceptance 触发器；现存预锁不参与 DONE 语义 |
| `TasksService.dispatchStalledListForemen` | — | — | — | — | 裸 INSERT；0182 后不再触发 project acceptance 写 |
| `TasksService.applyDag` | ✔ | — | — | — | 0132 起只写边，一个 `task` 行都不写 ⇒ 没有第二次写、没有外键重查 |
| `TasksService.addDependency` / `removeDependency` | ✔ | — | — | — | 同上；两侧推进同一个 `task_dispatch_epoch` 行（秩 70；HISTORY: until 2341 also 0132's revision row） |
| `TasksService.deleteAndStopRuns` | ✔ | — | ✔（附着的 run） | ✔（这些 task 的 project） | 锁序**唯一声明的例外**，见 §5 |
| `TasksService.consumeRunAt` | — | — | — | — | 单行单语句；改 `run_at` 会让语句级触发器 `task_dispatch_epoch_update` 接着推进该 Task 的 `task_dispatch_epoch`（秩 70） |
| `TasksService.clearFailedForRetry` | — | — | — | — | 0182 后单行 `status` 写不再触发 project acceptance 写 |
| `TasksService.batchAssign` | ✔ | — | — | — | 多行 `task` 写 ⇒ I1；`assignee_id` 不进任何触发器 |
| `TaskListsService.writePolicy` | ✔ | ✔ | — | — | 先写列表行再写列表里每个 Task |
| `TaskListsService.remove` | ✔ | — | — | — | 两次多行 `task` 写（disarm + `listId` SET NULL 级联），现在同一个事务 |

**`0182_project_done_gate_acceptance_only` 之后 INSERT 与验收锁无关。** `project_acceptance_task_fact` 及其预锁触发器已经删除；新增、删除、
改状态或改 verdict 都不会因为任务清单变化而取 project acceptance 锁。原因不是优化，而是
[DONE 的定义](project-done-gate.md)不再读取任务状态。

## 3. Runner / Session 侧

| 事务 | 锁序列 | 说明 |
|---|---|---|
| `POST /runner/sessions/:id/events` | `session`(30, `FOR UPDATE`) → run_event(60) → **one** `session` write | I3. After the fix this transaction's lock set is just `{the session row, its own child rows}`, with none of `user`/`account`/`workspace`/`runner`/`task`. Since 0484 its `session` write also bumps the `open_list_epoch` counter rows; since 0487 that step takes only rows no other transaction holds (see §4) and waits for nobody; since 1420 this write no longer bumps when it changes only columns the Open list does not read (such as `updated_at` or context metering). |
| `POST /runner/sessions/:id/turn-complete` | `session`(30) → typed executable 时 `project`(40) → `task`(50) → conversation/attempt/continuation 等子行(60) → **一次** `session` 写 | merge 状态清理已折进 park 那一次写；只有 park 一行都没匹配上（UPDATE 匹配 0 行不改任何元组，也就不动 `xmin`）或提前 ack 返回时，才单独发一条 —— 两条路径上都仍然只有一次真正的写。0226 删除失败路由后，这个事务不再追加 receipt/obligation/outbox，提交后也不再有 `kick()`。 |
| `POST /runner/sessions/:id/inbox`（dequeue） | `session`(30) → conversation_turn(60) | 不写 `session` 行 |
| `QueueService.trySessionClaim` | advisory → `session`(30) → `project`(40，容量 fence) | 顺序合规 |
| `SessionsService` 生命周期（cancel/end/complete/delete） | `session`(30) → `project`(40，容量 fence) | 每条分支都只写一次 `session` 行（分支互斥） |
| ~~`ProjectTaskDispatcherService.dispatchInTransaction`（0132 起）~~ | 曾经是 `project`(40，由 `applyDecisionAction` 取) → **`user`(10, `FOR KEY SHARE`) + `task`(50, `FOR SHARE`) 同一条语句** → 前置 `task`(50) / 边(60) → `task_dependency_revision`(70) → Session INSERT / `task` 状态写 | **已删除（`6418a1e5`，2026-08-23）**。这就是 I4 的 dispatch 侧：`user` 那一半是 Session INSERT 本来就会取的锁，提前到第一条语句；它顺带也让本 owner 的边写入方与一次派发完全串行。秩 70 的另一半——读取方 `ProjectAuthorizationService`——同一次删除，所以应用侧对 `task_dependency_revision` 只剩触发器在写、没有读者（HISTORY: 2341 dropped the table and those triggers）。今天启动一条 run 的路径见 §1 I4 末段。 |

## 4. 逐项审查：trigger / constraint trigger / fencing

| 机制 | 取什么锁 | 裁决 | 理由 |
|---|---|---|---|
| `task_creator_session_id_fkey`（内部约束触发器） | 目标 `session` 行 `FOR KEY SHARE` | **保留**（本来也删不掉） | 它是 I2 的全部动机：把这把锁提前、排序、一次取到。 |
| Session foreign keys such as `session_owner_id_fkey` | `user`/`account`/`workspace`/`runner`/`task` rows `FOR KEY SHARE` | **Kept; I3 stops them firing repeatedly** | The first write of a row does not recheck; only a second write does. The answer is "write once", not "drop the foreign keys". |
| ~~`task_dependency_dispatch_touch`~~ | — | **已删除（0132）** | 它一直是 dispatch 快照的版本边界，但起作用的是它那条 `UPDATE` 取的**行锁**而不是 `updated_at` 的值——仓库里没有一处读过那个值。0132 把这把锁挪到 `task_dependency_revision`（秩 70）上：同样的互斥、同样能锁住空边集，但不写 `task` 行，于是既不重查 `task_creator_session_id_fkey`、也不重跑 `task` 上的每个行级触发器。HISTORY: 2341 dropped that table too, since nothing had read it after `6418a1e5`; an edge write still writes no `task` row.见 `docs/task-dependency-revision.md`。 |
| ~~`task_dependency_revision_insert/update/delete`~~（HISTORY） | — | **已删除（2341）** | 0132 added them at rank 70 to advance a dependent's revision row, sorted by Task UUID, once per statement. Their reader went with `6418a1e5`; 2341 dropped them with the seed trigger, the five functions and the table. |
| `session_dispatch_dependency_check`（0132，DEFERRABLE INITIALLY DEFERRED，AFTER INSERT ON session） | 不取行锁，只在 COMMIT 重读 | **新增（0132）** | 提交边界那一半，也是滚动升级期间**旧副本**绕不过去的网：旧副本不知道要取 revision（HISTORY: the revision is gone since 2341; this check stays），它的错误 dispatch 会在 COMMIT 拿到 `DISPATCH_DEPENDENCY_CHANGED` 并整笔回滚。0200 起对每个开始任务工作的 session 生效（`starts_task_work` 且 `task_id` 非空），不再只限 `PROJECT_COORDINATOR`。 |
| `session_project_capacity_serialize`（0122）→ `session_admission_lock_order`（main 的 0130 换掉了它） | 该 Session 的 Task 所属 `project` 行 `FOR NO KEY UPDATE`，**0130 起是 NOWAIT**：拿不到就抛 `SESSION_PROJECT_BUSY`(55P03)，什么都不写、让调用方重试 | **保留，不再收窄** | 它是 Project/Agent 准入线性化的那把锁：准入按 Session 行计数，进出"活跃认领集合"的变化必须和那些先取 project、再取它的 task 的路径排成序（`ProjectHandoffService.declare`、`SessionsService.resume`、`TasksService.refenceProjectScope` 都取这个方向）。它已经是**秩 30 → 秩 40**，即**顺序内**的一步，不是倒序；而且 0122 的 `UPDATE OF` + 函数开头的提前返回已经把 telemetry 写完全挡在外面（`lock-order.pg.spec.ts` 的 `a telemetry-only Session write takes no Project lock` 实测锁集合只有 `session`）。正反两个到达顺序都有回归（`capacityFenceScenario`）。 |
| ~~`project_session_event_source` / `_update`（0117/0130）~~ | — | **已删除（0164_drop_project_event_outbox）** | HISTORY: 它取 `task`/`project` 的 `AccessShareLock` 并插入 `project_event`；0130 收窄过触发条件，见 `docs/session-event-trigger-scope.md`。 |
| ~~`project_task_event_source` / `project_task_dependency_event_source`（outbox）~~ | — | **已删除（0164_drop_project_event_outbox）** | HISTORY: 经 `project_event` 的外键取 `project` 行 `FOR KEY SHARE`，是 §5 第 2 条那个 50 → 40 倒序的来源。 |
| ~~`session_dispatch_authority_guard`（0122，BEFORE INSERT ON session）~~ | — | **已删除（0164_drop_project_event_outbox）** | 它当时是派发权限的插入时门，为 Session INSERT 定下 50 → 30 的锁形状：先取被派发 `task` 行的 `FOR SHARE`，再写秩 30 的 Session 行；而那个 Session 行同样是别人看不见的新行，与 §2 的 INSERT 论证同构。0164 把它和另外四个 `PROJECT_COORDINATOR` 守卫一起删掉（那批 session 那时已是封闭集合），它读 `project_action` 的 `EXISTS` 子句随函数一起消失；那张表本身到 0272_drop_project_action 才被删（`session.project_action_id` 列同去）。锁序里这条边不再存在。 |
| ~~0207 的验证 subject 派发守卫（`session` 上两个、`task` 上一个）~~ | — | **已删除（0224_verification_subject_dispatch_guard_removal）** | 它守的规则本来就由服务门执行：`taskStartOwnedByCompletion` 在插入 Session 的同一个事务里以 `FOR SHARE OF t` 读 Task，`manualRunnableTaskSql` 把同一条子句带进每个 Ready 面。0207 自己的注释也这么说——它是"滚动升级期和裸写入者"的第二份副本。删掉后 Session 准入的锁形状回到 50 → 30，与 §2 的 INSERT 论证同构，等待图没有新增边——但这句话引的不是现役机制：当年在 Session INSERT 上取那把 `task` `FOR SHARE` 的 `session_dispatch_authority_guard` 已由 0164_drop_project_event_outbox 删除（见上一行）。 |
| ~~`project_acceptance_task_fact` / `_update`（0127）~~ | — | **已删除（0182_project_done_gate_acceptance_only）** | 任务是手段，不是项目完成判据；同时移除了配套的两个 `task_acceptance_fact_lock_order` 预锁触发器。 |
| ~~`project_acceptance_criteria_fact`（0172）~~ | — | **已删除（0229_project_acceptance_judgment_removal）** | 它把 `project.acceptance_criteria` 遗留文本同步成定义行，并维护 digest/format 两列。0229 连同这三列一起删除：逐条表是唯一的表示，`acceptanceCriteriaItems` 直接写它，等待图里不再有这条 project → definition/audit/run 的边。`project_acceptance_definition_normalize` 保留，它只改正在写入的同一行。 |
| `task_judgment_delivery_file` / `_stop`（0182） | 已持有 `task`(50) 后插入 request，并由 trigger 写 inbox/push 子行(60)；request 终结只更新它自己的 push 子行 | **新增** | 收件项/outbox 与 request 同事务，且 recipient 由 request 的 `owner_id` 快照约束，不另建 `user` FK，因而不会在 50 之后倒取 owner(10)。worker 的 APNs 调用在事务外，靠 delivery 行 lease/CAS fencing。 |
| ~~`task_executable_attempt_start_guard`（0200，BEFORE INSERT ON task_executable_attempt）、`task_executable_plan_bind`（0200，BEFORE INSERT/UPDATE ON task）、`project_acceptance_run_closure_guard`（0215）~~ | — | **已删除（0227_executable_acceptance_runtime_removal）** | EXECUTABLE 验收运行时整体移除。start guard 曾在每次 attempt INSERT 上取 `task` FOR UPDATE(50) 再取 admission(60) 并回写 `task.execution_attempt_count`；plan bind 在每次 task 声明写入上重算两个 digest；0215 的闭合守卫挂在 `project_acceptance_run` 上。三者与它们的表一起消失，等待图里不再有 attempt→task 这条边。EXECUTABLE 仍按退出码判定（0177 的两列 + 0181 的 request/result + `task-completion-criterion.ts`），那条路径不取额外行锁。 |
| ~~`task_executable_attempt_failure_continuation_receipt` / `task_executable_continuation_failure_wakeup`（0210）、`failure_successor_task_binding_immutable`（0212）、`failure_continuation_route_claim`（0211）~~ | — | **已删除（0226_failure_continuation_successor_removal）** | 失败路由与 successor 接管整体移除。两个 0210 的 AFTER trigger 曾在 `task_executable_*` 的每次 typed termination 上追加 receipt → obligation → outbox(60)，0212 的 `task` 触发器在每次 status/supersession 更新上点火，0211 的路由 reducer 串行追加 decision——三者连同它们的表一起消失，等待图里不再有这些边。普通 supersede 仍由 0128/0130 的既有守卫把关，形状不变。 |
| ~~`outcome_binding_transition_append_only`、`outcome_obligation_reduction_append_only`、`outcome_obligation_successor_append_only`、`outcome_obsolete_obligation_append_only`、`outcome_proof_obsolescence_append_only`、`outcome_proof_successor_append_only`（0196）~~ | — | **已删除（0222）** | 义务代数整体移除；六个 append-only 边界随各自的表一起消失，等待图中不再有它们。 |
| ~~`outcome_matching_fact_invalidates_reduction`、`outcome_authority_revocation_invalidates_reduction`、`outcome_binding_transition_record`（0196）~~ | — | **已删除（0222）** | 三个 producer 触发器随 canonical fact / binding / authority 表一起删除，它们那条 stream → 义务 的链在等待图中不复存在。 |
| `project_action_intent_bind_full_revision`（0196，0222 收窄） | 无锁读取 completion contract，把 `contract_revision` 写入 `NEW` | **保留（不再取任何行锁）** | 0222 删掉了它的 binding/watermark 那一半，连同它对已删除 fact stream 表取的 `FOR UPDATE`。剩下的只有一次无锁 contract 读取与对 `NEW` 的赋值，因此它在等待图中已经没有边。 |
| N8 legacy import / request backfill（0184） | import 先取 owner `FOR KEY SHARE`(10)，再锁单个 task(50)；backfill 的 batch owner FK 先取得同等锁，再按 UUID 以 `FOR UPDATE SKIP LOCKED` 锁有界 task 集(50)；两者最后写 evidence/request/inbox/delivery/audit 子行(60) | **新增** | import 的 reviewer FK 不会在 task 之后倒取 owner；backfill 在锁任何 task 前先创建审计 batch。schema migration 不扫描 task，批次默认把设备 ledger 终结为 `IN_APP_ONLY`，只有显式 allowlist 产生 due push。 |
| ~~`project_acceptance_conclusion_validate` / `_reconcile`（0179）、`project_acceptance_done_gate` / `_advance_epoch` / `_epoch_audit`（0150）~~ | — | **已删除（0229_project_acceptance_judgment_removal）** | 项目验收判定整体移除：四张判定表、`project` 上的四个触发器与六个列一起消失。0179 的 conclusion → project 预锁边、0150 的 DONE 闸与 epoch 审计边在等待图中不复存在。`project.status = 'DONE'` 现在是普通列写入，没有任何数据库守卫。 |
| ~~`project_dispatch_authority_fanout`（0122，AFTER UPDATE OF `coordinator_enabled` ON project）~~ | — | **已删除（0290_retire_dispatch_authority_fanout）** | 它在 `project` 行(40)上点火后一次改写该 project **全部** `task` 行(50)。锁序本身没错（40 → 50），错的是它**没有上界**：2026-09-19 01:36 UTC 生产库对 109,874 行的 project 翻一次开关，这条语句在 `wait_event=(none)` 下跑了 648 s，持着 project 行与 109,874 个 task 行锁，十条写排队在它后面，apiserver 的连接池被拖垮约 11 分钟。它维护的 `task.dispatch_authority` 此时已经**没有读者**——唯一的读者 `session_dispatch_authority_guard` 已由 0164_drop_project_event_outbox 删除（它读的 `project_action` 表到 0272_drop_project_action 才被删）。0290 只删触发器与函数，不删列；该列本身（连同 `task_dispatch_authority_derive` 与 `task_dispatch_authority` enum）已由 0329_drop_task_dispatch_authority 删除，值先存档在 `/root/orbit/data/archive/task_dispatch_authority-2026-09-19/`。 |
| `task_list_task_count_insert` / `_delete` / `_relist`（0280，语句级 + transition table；0287 在同一函数里加维护 `task_done_count`） | 被计数的 `task_list` 行 `FOR NO KEY UPDATE`，每条语句每个列表一次 | **新增（0280）**，50 → 20，见 §5 第三条 | `GET /task-lists` 的 `_count` 原本编译成对整张 `task` 的无过滤聚合（占全库执行时间 22.1%），改成按写维护的列；0287 把 `completed` 需要的 DONE 数也放进同一列组，去掉同一个方法里第二条分组读（该读走 `task_status_idx`，代价是**全库 DONE 行数**，2026-09-19 实测 935 块/次、约 370 次/小时）。`_relist` 挂在**全部** UPDATE 上（PG 不允许带列清单的触发器用 transition table），但函数是把两张 transition table 按列表**净增量**相加，`model` / progress / `dispatch_hold` 这类两个增量都为 0 的写被 `HAVING` 丢掉，一行都不写也不锁。0287 之后 `HAVING` 的条件是「总数增量非 0 **或** DONE 增量非 0」：跨越 DONE 的 status 写（全库约 5 次/天，窗口内 160 次调用）现在会写并锁这一行，这是这条边上唯一的行为变化，锁本身仍是同一行的同一个秩。 |
| `project_task_status_count_insert` / `_delete` / `_move`（0282，语句级 + transition table） | `project_task_status_count` 行 `FOR NO KEY UPDATE`，每条语句每个 (project, status) 一次 | **新增（0282）**，50 → 60，**顺序内**，不是例外 | `GET /projects/:id` 的 `tasksByStatus` 原本是 `task.groupBy`：谓词真有过滤、索引也对，但代价是**项目的行数**而非页面的行数——全表 111,738 行里有 109,872 行属于同一个 project，对它一次读就是 3,679 块（生产实测 76–124 ms）的整条覆盖索引遍历。改成按写维护的计数行。表放在秩 60 而不是 `project` 列上：`project` 是秩 40，从 `task` 写(50)去写它就是 40 ← 50 的倒序（正是 §6 记的那条 residual 的形状），而计数行自己的 FK 父行（`project`）在触发时已经由 `task_project_id_fkey` 以 `FOR KEY SHARE` 持有，所以这是 40 → 50 → 60 的正序一步步。行按 (project_id, status) 排序、一条语句取到；`_move` 挂在**全部** UPDATE 上，函数把两张 transition table 按 (project, status) 净增量相加，`HAVING` 丢掉零增量，于是 `dispatch_hold`、`title` 这类写一行都不锁。 |
| `project_rollup_candidate_task_insert` / `_task_update`（AFTER INSERT/UPDATE ON task）、`project_rollup_candidate_edge_delete` / `_edge_update`（AFTER DELETE/UPDATE ON task_dependency）（0441，语句级 + transition table） | 只向 `project_rollup_candidate` **追加新行**：没有唯一键、没有外键，不取任何别的事务能持有的锁 | **新增（0441）**，50/60 → 60，**顺序内**，不加等待边 | `GET /projects` 不再对每个 task 跑分类 CASE：按状态推得出的桶从 `project_task_status_count` 取，只对"可能偏离默认桶"的 task 跑共享分类器。这张表是那批 task 的**超集**，触发器在每一次可能让 task 进入该集合的写入时追加它（task 变成 OPEN 或 gate、前置变成 DONE 或退役、依赖边被删或改），从不删除——删除会与"前置完成"的事务互相看不见对方未提交的写，把一个 READY 的 task 永久漏掉；追加则没有这种交错，也不等任何锁。收紧由 `rebuildProjectRollupCandidates` 做：启动时一次、之后每 10 分钟一次，批量导入追加超过一千行时提前；一条 autocommit 语句，删掉它快照里看得见的行、插入同一快照算出的精确集合；它锁的只有这些行，而别的写入者从不更新或删除它们。 |
| `<表>_open_list_epoch_insert` / `_update` / `_delete`（0484，29 张表上的语句级 + transition table；0487 换掉了它们调用的函数） | `open_list_epoch` 的计数行。0484：每个 (owner, source) 一行，`INSERT … ON CONFLICT DO UPDATE`，持到提交。0487：`open_list_bump` 以 `FOR UPDATE SKIP LOCKED` 取一行别的事务没持有的，全被持有时用 `open_list_epoch_shard_seq` 的新键插一行 | **0484 新增；0487 起不等待任何事务**，不加等待边 | 0484 的单行计数让同一账户对同一张源表的写全部排队，哪怕两者不碰同一行：runner 链路的 ingest 先写 Session、再插 run_event、最后提交，整段都持着该账户的 session 计数行。两条事务按相反的**写入**顺序取两个计数还会死锁；这把锁跟着写入顺序走，任何秩都管不住它。0487 之后一次 bump 不会等任何事务：别人持有的行跳过，自己持有的行直接更新，或者插入一个别人不可能持有的新键。探针读每个 source 的 `sum(epoch)`；每次提交的 bump 恰好给一行加一，所以"可以多变、不能落后于写入"的保证不变。表结构和主键都没改，所以迁移不锁任何表，滚动升级期间旧探针也读得到每一行。见 `LOCK_ORDER_COMPATIBLE` 与 `open-list-version.pg.spec.ts`。0512（landing 续租）、0641（watch 的时钟列）与 1420（`session` / `conversation_turn` 只改了 Open 列表不读的列，见 `OPEN_LIST_UNDRAWN_SESSION_COLUMNS` / `OPEN_LIST_UNDRAWN_TURN_COLUMNS`）让一部分 UPDATE 根本不 bump：判断只比较语句的 transition table，不取任何锁，所以跳过的 bump 只是少取上面那一把锁，不会多出一条等待边。见 `open-list-undrawn-writes.pg.spec.ts`。 1428 (a `workspace` UPDATE that changes only a heartbeat's directory and disk probe columns, `OPEN_LIST_UNDRAWN_WORKSPACE_COLUMNS`, bumps only when its free bytes cross the disk floor of a never-started PENDING session's runner) decides the same way; for a free-bytes change it also reads that workspace's PENDING sessions and their runners with plain, lock-free reads, so it adds no wait edge either. See `open-list-workspace-probes.pg.spec.ts`. 1464 keys the sources that hang on one session or one workspace by that workspace (`<source>@w:<ws>` for a row in an Open list, `<source>@c:<ws>` otherwise, the shard suffix after the key; `session_request` bumps both of its sessions' keys, and a session's root or workspace change also bumps the account's `session` key). It finds those keys with plain reads of the transition tables and the session rows they name, and calls the unchanged `open_list_bump` with them, so each key is taken without waiting exactly as before; a statement that writes rows of k workspaces takes k rows instead of one, none of which anybody waits for. See `open-list-scope-keys.pg.spec.ts`. |
| `Task.updated_at` 作为版本边界 | — | **已取消（0132）** | 现在没有任何 fencing 依赖 `task.updated_at`；它退回成一个普通的实现时钟。 |
| `Session.inbox_lease_owner` / `inbox_lease_generation` fencing | 与 `SELECT … FOR UPDATE` 同一条语句 | **保留，未触碰** | 本次没有任何改动会改变 lease fencing 的语义：`lockSessionLeaseOwner` 一字未动，`runner-write-lease-owner.spec.ts` 与 `inbox-lease-generation.spec.ts` 全绿。 |

## 5. 声明的例外（三条，各自附论证）

三条都写在 `LOCK_ORDER_EXCEPTIONS` 里，因为**没写下来的例外等于没有锁序**。

1. **`TasksService.deleteAndStopRuns`：`task`(50) 先于级联出来的 `session` 写(30)。**
   Task 行必须在扫描"还在跑的 run"之前锁住，否则一次派发会挤在扫描和 DELETE 之间、被这段本来就是为了
   防止它的代码搞成孤儿（Session INSERT 会取该 Task 的 `FOR SHARE`，与 `FOR UPDATE` 冲突）。
   缓解：**先在秩 30 排序锁掉当前附着的 run，秩 40 锁掉它们的 project**，于是常规情况完全在序内；只有
   "在这条语句和 Task 锁之间刚好提交了一次派发"这一个窄窗口是倒序的，而这个事务持有 owner mutex，
   所以它的对手永远不可能是另一个 Task 写入。

2. **`project_event` outbox 插入：`project`(40) 在 `task`/`session` 写(50/30)之后。**（HISTORY: until 0164）
   当时的模式是 `FOR KEY SHARE`，只与 `FOR UPDATE` 冲突。0164 删除了 `project_event`，今天没有任何取锁方；
   `LOCK_ORDER_EXCEPTIONS` 仍列着这一条并说明了这一点。

3. **`task_list_task_count_sync`（0280；0287 在同一函数里加维护 `task_done_count`）：`task_list`(20) 在 `task` 写(50)之后。**
   这三个语句级触发器把列表的任务计数与 DONE 计数按写维护，取的是被计数列表行的 `FOR NO KEY UPDATE`。
   形状与论证和暂停投影器的 watermark 写完全相同：多行 `task` 写一律先持 owner mutex（I1），而唯一
   The path that takes `FOR UPDATE` on `task_list`, `TaskListsService.writePolicy`, first takes the same owner mutex,
   所以一次 `task` 写不可能插进它中间。单行 DELETE 不取 owner 锁，但要成环，对手必须**同时**以冲突模式
   持有 `task_list` 且回过头去等一个 `task` 行——两个持有者都不是：0276 之后 `writePolicy` 一个 `task`
   行都不写，投影器的 watermark 是它那笔事务的最后一把锁。
   插入路径上 `task_list_id_fkey` 本来就已经取了同一行的 `FOR KEY SHARE`，而 `FOR NO KEY UPDATE` 与
   `FOR KEY SHARE` **不冲突**，所以同一个列表的两个并发插入是在计数上串行，不是在锁升级上死锁。
   0287 没有新增触发器、没有新增关系、也没有改秩：它把第二个数写进**同一条 UPDATE 的同一行**。它改变的
   只是「哪些写会到这里」——`HAVING` 现在还要看 DONE 增量，于是跨越 DONE 的 status 写不再净增量为 0。
   量到的规模是每天约 5 条语句（窗口内全库 160 次调用，对 538,480 次 `task` UPDATE），而且它们取的是
   同一行的同一把锁，所以这条边既没有变长，也没有出现第二个持有者。

## 6. 已解决：任务状态造成的 `task → project` 验收边

`0182_project_done_gate_acceptance_only` 删除 `project_acceptance_task_fact` / `_update` 以及两个配套预锁触发器。任务 INSERT、DELETE、
状态、完成策略或任务 verdict 的变化不再触发项目验收重开，因此这里原先记录的
`task → project` 验收等待边已经不存在。0229 之后连被调用的那个函数本身也不存在了。

这项锁图变化来自完成语义的修正：[项目 DONE 只由验收标准与显式 blocker 决定](project-done-gate.md)。
与任务验收触发器无关的 project/task 锁边仍按各自条目审计，不能从本节的删除推导为全部消失。

## 7. 验证

### 7.1 修复后的 barrier 回归（正反两个到达顺序）

`scripts/deadlock-barrier.sh lock-order`，12/12，全部在 30s 预算内、无一 `40P01`：

```
✔ a second write of one Session row is what takes the parent locks
✔ one Task create against a runner events batch (task-first / runner-first)
✔ createMany against a runner events batch (task-first / runner-first)
✔ a dependency mutation against two runner transactions (task-first / runner-first)
  —— 0132 之后这两条的断言变了：不再是"链而不是环"，而是**根本不相交**（依赖事务的 `pg_locks` 里
  没有 `session`，有 `task_dependency` 与 `task_dispatch_epoch`；HISTORY: until 2341 it asserted the
  revision table instead），只剩"两个写同一 Session 行"那一条等待边。
✔ the Project admission fence still serializes admission (task-first / runner-first)
  —— 后一个方向在 main 的 0130 之后不再是"等待"而是"拒绝"（`SESSION_PROJECT_BUSY`/55P03，什么都没写），
  所以它由一条直接的两连接用例证明，不再是 barrier 剧本；前一个方向（Session 写先到、project 那一方后到）仍然是等待——那个后到的取锁方是 `capacityFenceScenario` 对 0132 时代授权适配器的**历史重放**（~~`ProjectAuthorizationService`~~，**已删除（`6418a1e5`，2026-08-23）**），今天取这同一对行（project 40 → task 50）的现役路径是 `SessionsService.resume`——它那一把 task 是 NOWAIT，理由与 0130 相同：拒绝，而不是等待。
✔ a telemetry-only Session write takes no Project lock
✔ the owner graph mutex serializes two reverse edge writes
```

每条剧本都写明了它替换的是基线的哪一步（`lock-order-fixture.ts`），并断言：

* **每一方都 COMMIT**，且没有任何语句拿到 `40P01`；
* **等待边的条数和方向**：二方场景恰好 1 条（不是环），三方场景恰好 2 条（**链**，不是环——基线的三条
  边少了一条，因为 telemetry 事务不再去要 owner 行）；
* 业务结果确实落库：单个 create 的边在、批量两行都在、dependency 的状态写和边都在。

### 7.2 两条生产基线仍然是修复前的证据

`orbit-lock-fixture.ts` **一字未改**。它跑的是修复**前**的字面 SQL，所以它继续复现两个环——这是刻意的：
基线是那两份生产报告的证据，不是回归。回归是 7.1，它跑的是修复**后**每条路径实际发出的语句。

### 7.3 单元与静态守卫

* `src/apiserver` 全量单测：**2442 / 2170 pass / 0 fail / 272 skipped**（修改前的同一棵树：
  2433 / 2162 / 0 / 271；新增 `lock-order.spec.ts` 的 7 个用例和 2 个 Task 用例，多出的 1 个 skip
  是无 `COORDINATOR_PG_URL` 时跳过的 `lock-order.pg.spec.ts`）。
* `lock-order.spec.ts`：清单双向闭合、每条 `holds` 仍在源码里、runner 两个 Session 写入者的语句数、
  秩严格递增、`workspace`/`runner` 的相容性论证仍然描述真代码；0182 的静态守卫另行确认四个已退休
  task-acceptance 触发器不在 live inventory 中。

### 7.4 探针（本文件里引用的实测）

```
# §0：FK 重查只在"本事务已写过这一行"时发生
BEGIN; SELECT … FOR UPDATE; UPDATE session …              → session
       ; UPDATE session … (second time)                    → session "user" account runner task workspace

# §4：0132 之前，dispatch touch 一次只写一行
INSERT task_dependency(dependent, prerequisite)           → dependent.updated_at 变，prerequisite 不变
# §4：0132 之后，它一行都不写（读 xmin，不读 updated_at——见 dispatch-dependency-check.pg.spec.ts）
INSERT task_dependency(dependent, prerequisite)           → dependent.xmin 不变（HISTORY, 0132 to 2341: revision +1）

# §6：task-acceptance 触发器已由 0182 删除
task status/insert/delete 不再通过该路径取得 project lock
```

## 8. 上线与回滚

> **0132 之后**：`用 dependency revision 取代无关 Task updated_at touch` 在本文件之上加了一个
> migration（`0132_task_dependency_revision`，HISTORY since 2341）。它的上线、回滚与混版说明在
> `docs/task-dependency-revision.md` §5，不在本节——本节说的仍然是锁序那次纯应用层改动。

> **2341 之后**: `2341_retire_task_dependency_revision` drops that table, its four triggers and its five
> functions. The release before it does not read the table, so rolling the code back needs no schema change;
> the migration's header says so.

> **0182 之后**：本节下方的“没有 migration”仍只描述最初的锁序修复。N4 的语义修正有 migration：
> 它删除四个 task/acceptance 触发器并把数据库 DONE 硬门升级到 digest v4。混版期间 v3/v4 不匹配会
> fail closed，要求重新验收；回滚不能只换旧应用，必须同时恢复与旧 digest 版本相容的数据库函数和触发器。

> **After 2344–2353**: every `owner_id` foreign key moves from `user(id)` to `account(id)`, and the owner graph mutex becomes two rows with it:
> `user` `FOR NO KEY UPDATE` (10), then `account` `FOR UPDATE` (12). While old and new replicas are online together the two mutexes still exclude each other: the old replica
> takes `FOR UPDATE` on the same `user` row, which conflicts with `FOR NO KEY UPDATE`. Only one thing is lost during the handover: the old replica's mutex does not touch
> `account`, so a single-row INSERT that takes no mutex no longer waits for it, until the old replica exits. How the migration takes locks and how to roll it back are written in the header of the 2344 file.

**没有 migration。** 本次改动全在应用层：预锁语句、写语句的合并、以及两处事务边界。数据库 schema、
触发器、外键一个都没动。

* **滚动升级安全（双向）**：新旧 apiserver 副本可以同时在线。锁序是每个事务**自己**的属性——一个旧副本
  按旧顺序取锁，最坏情况是它自己那一对事务仍可能撞上修复前的环，和升级前完全一样；它不会让新副本变坏，
  因为新副本取的锁是旧副本本来也会取的那些（`FOR KEY SHARE` 预锁 = 外键本来就要取的模式），只是更早。
* **回滚**：直接部署上一版应用即可，没有需要撤销的数据变更，也没有需要跑的数据检查。
* **Quantity to watch**: lock wait time on `session` rows and owner rows. The expected direction: 40P01 disappears, short waits on owner rows rise slightly
  （create/批量创建现在无条件持有 owner mutex），events 摄入的写放大显著下降（一批最多 8 次 Session 行写
  变成 1 次）。若要现场确认：

```sql
-- 谁在等谁（生产上排查用；夹具里 barrier 自己会读）
SELECT a.pid, a.wait_event_type, a.wait_event, pg_blocking_pids(a.pid) AS blocked_by,
       left(a.query, 120) AS query
  FROM pg_stat_activity a
 WHERE cardinality(pg_blocking_pids(a.pid)) > 0;
```
