# HISTORY — dependency revision：把 dispatch 版本边界从 `task.updated_at` 挪走

> **HISTORY. This whole document is a record, not a description of the live schema.** Migration 0132
> added `task_dependency_revision` (a table, four triggers, five functions) as the version a
> Coordinator dispatch decision locked. Its only reader was deleted with the coordinator loop in
> `6418a1e5` (2026-08-23), and migration **2341** (`2341_retire_task_dependency_revision`) dropped
> the table, its triggers and its functions. Nothing in the database or the application has a
> revision row any more.
>
> What 0132 did that still holds: the 0122 touch (`task_dependency_dispatch_touch`) is gone, so an
> edge write writes no `task` row and takes no Session lock (its statement triggers advance only
> `task_dispatch_epoch`, 0137); and `session_dispatch_dependency_check` refuses at COMMIT a session
> that starts work on a task whose prerequisites are not all DONE. Both are proven by
> `src/apiserver/src/deadlock/dispatch-dependency-check.pg.spec.ts`
> (`scripts/deadlock-barrier.sh dispatch-dependency-check`). The lock order without rank 70's
> revision is `src/apiserver/src/common/lock-order.ts`.

`docs/postgres-lock-order.md` §4 把 `task_dependency_dispatch_touch` 记成"**保留**，已标注替换路径"。
本文件是那条替换路径的交付：migration **0132**。

| | |
|---|---|
| migration | `src/apiserver/prisma/migrations/0132_task_dependency_revision/migration.sql`; dropped by `2341_retire_task_dependency_revision` |
| 锁序里的位置（秩 70） | `src/apiserver/src/common/lock-order.ts` (rank 70 is `task_dispatch_epoch` alone since 2341) |
| ~~dispatch 侧：秩 70 取锁~~ | ~~`src/apiserver/src/projects/project-authorization.service.ts`~~ **已删除（`6418a1e5`，见 §3）** |
| ~~dispatch 侧：秩 10 预锁（I4）~~ | ~~`src/apiserver/src/projects/project-task-dispatcher.service.ts`~~ **已删除（`6418a1e5`，见 §3）** |
| ~~真实 PG 回归（两种提交顺序、批量、回滚）~~ | ~~`src/apiserver/src/deadlock/dependency-revision.pg.spec.ts`~~ **Retired by 2341**; what still holds is `dispatch-dependency-check.pg.spec.ts` |
| ~~回归夹具 + 可执行的回滚 SQL（`ROLLBACK_0132`）~~ | ~~`src/apiserver/src/deadlock/dependency-revision-fixture.ts`~~ **Retired by 2341** (now `dispatch-dependency-check-fixture.ts`, without the rollback) |
| 基线要用的历史 touch 触发器 | `src/apiserver/src/deadlock/pre-0132-dispatch-touch.ts` |

```
scripts/deadlock-barrier.sh dispatch-dependency-check   # what 0132 left in force (was: dependency-revision)
scripts/deadlock-barrier.sh all                         # 两条基线 + 锁序回归 + 本回归 + 0130 事件域回归
```

## 1. (HISTORY) 被替换的是什么

0122 的注释说 touch 给决策"一行可锁、可比版本的东西"。**可比版本从来没被读过**——仓库里没有任何一处
把 `task.updated_at` 当 dispatch 版本比较。真正起作用的一直是那把**行锁**：

* 边写 → `UPDATE "task" SET "updated_at"` → 该 Task 行 `FOR NO KEY UPDATE`；
* dispatch 决策 → `SELECT … FROM "task" … FOR SHARE`（~~`project-task-dispatcher.service.ts`~~，**已删除**，见 §3）。

`FOR SHARE` 与 `FOR NO KEY UPDATE` 冲突，于是两者互斥：要么边先落、决策看到新边，要么决策先跑、边排在
Session 之后。**空边集**也因此可锁——边集为空时没有边行可以 `FOR SHARE`，但那个 Task 行永远在。

代价有三项，而且都与"依赖变了"这件事无关：

1. 写 `task` 行会把该行 `xmin` 改成当前事务，于是**同一事务里再写它就会重跑它的全部外键**
   （`ri_triggers.c` 的 `RI_FKey_fk_upd_check_required`），其中 `task_creator_session_id_fkey` 会去取
   该 Task 的 creator Session 的 `FOR KEY SHARE`——而 `FOR KEY SHARE` 只与一样东西冲突：runner 持有该
   Session 时的 `FOR UPDATE`。这就是 2026-08-21 05:47:43 三方环的第三条边，也是
   `addDependency`/`removeDependency`/`applyDag` 必须预锁 creator Session 的唯一原因。
2. `task` 上每个 FOR EACH ROW 触发器都会为这次"什么都没变"的写重跑一遍（`project_task_event_source`
   会做一次 `to_jsonb(NEW) - […] IS DISTINCT FROM …` 比较，结论是不发事件——白跑）。
3. `updated_at` 是用户可见的时钟，加一条依赖会把任务顶到"最近更新"的最前面。

## 2. (HISTORY) 换成什么

```sql
CREATE TABLE "task_dependency_revision" (
  "task_id" UUID PRIMARY KEY REFERENCES "task"("id") ON DELETE CASCADE,
  "revision" BIGINT NOT NULL DEFAULT 0
);
```

**每个 Task 都有一行**，这一点是空边集可锁的全部理由：

* migration 里 `INSERT … SELECT "id" FROM "task"` 一次回填；
* `task_dependency_revision_seed`（`AFTER INSERT ON "task"`，**语句级** + transition table）给之后每个
  Task 建行——包括**旧版 apiserver 建的** Task，它不知道这张表的存在。

**边变化推进 revision**，由三个语句级触发器（INSERT/UPDATE/DELETE 各一个，因为 PostgreSQL 只允许
单事件触发器带 transition table）调用同一个 `task_dependency_revision_advance(ids uuid[])`：

```sql
PERFORM 1 FROM "task_dependency_revision" r
 WHERE r."task_id" = ANY(ids) ORDER BY r."task_id" FOR NO KEY UPDATE;   -- 排序、一条语句
UPDATE "task_dependency_revision" r SET "revision" = r."revision" + 1
 WHERE r."task_id" = ANY(ids);                                          -- 每个 Task 恰好一次
```

* **按 Task UUID 排序**：`WHERE task_id = ANY(...)` 自己不保证加锁顺序，`LockRows` 节点在 `Sort` 之上，
  所以显式 `ORDER BY` 就是加锁顺序。两个重叠的批量边变更因此不可能反序取同一对行。
* **每个 Task 只推进一次**：主键行唯一，一条语句改十条边也只 +1。
* **级联也算**：删掉一个**前置** Task 会级联删掉指向它的边，那些 dependent 的前置集合确实变了，
  语句级 DELETE 触发器把它们一起推进。

## 3. (HISTORY) dispatch 侧：读/锁 + 提交边界复查

> **本节描述的 dispatch 侧两半今天都已删除**（`6418a1e5`，2026-08-23，随 coordinator 控制环一起：
> `ProjectAuthorizationService` 与 `ProjectTaskDispatcherService`）。HISTORY: the half 0132 put in the
> **database** outlived them until 2341 — the table, its seed trigger and its three advance triggers were dropped by
> `2341_retire_task_dependency_revision`; only the commit-time check `session_dispatch_dependency_check`
> is still installed. What follows is the record of that migration.

~~`ProjectAuthorizationService.authorizeInTransaction`~~（当时的 fencing transaction，已随控制环删除）
在锁完前置 Task 之后加一条：

```sql
SELECT r."revision" FROM "task_dependency_revision" r
 WHERE r."task_id" = $1::uuid FOR SHARE
```

`FOR SHARE` 是能挡住推进（`FOR NO KEY UPDATE`）的**最弱**模式（`FOR KEY SHARE` 挡不住）。它一直持有到
本事务提交，所以后面读到的 `incomplete` 计数在被用到之前不可能变——**"提交边界复查"由持锁到提交这件事
本身保证**，不需要再读一次。

**为什么它必须排在秩 50 之后（秩 70）。** 写入方是"先改边（60）再推进 revision（70）"，决策也按同一
方向取（前置 50 → 边 60 → revision 70），所以两边不可能反序取同一对行。

**为什么 dispatch 必须先拿秩 10 的 owner 行（I4）。** 这条是写这个 migration 时用真实 PG 撞出来的，
不是推出来的。边写入方从第一条语句起就持有 `lockOwnerTaskGraph`（`user` 行 `FOR UPDATE`），
最后一条语句才推进 revision；dispatch 天生相反——它在决策期间要 revision，而 `user` 行要等到几条语句
之后 Session INSERT 的 `session_owner_id_fkey` 才**隐式**取到。于是：

```
dispatch  持有 revision(70)  →  等 user(10)      （Session INSERT 的外键）
writer    持有 user(10)      →  等 revision(70)  （边写之后的推进）
                              = 40P01
```

修法是把 dispatch 那把本来就会取的锁提前，和 I2 对 Task 写做的事一模一样——
~~`dispatchInTransaction`~~ 的**第一条**语句改成 `FOR KEY SHARE OF u FOR SHARE OF t`。同一行、同一模式、
只是提前，因此既没加强也没削弱任何东西。回归里有一条专门把这一句去掉重跑同一对事务并断言拿到
`40P01`（`a dispatch that skips the owner pre-lock deadlocks against an edge write`）。

**这条语句今天不存在了**（**已删除：`6418a1e5`**）：`ProjectTaskDispatcherService` 与产生上面那个
`40P01` 的 `ProjectAuthorizationService` 一起随控制环删除，所以 I4 在应用侧的两半都没有现役实现。
HISTORY: that regression (`deadlock/dependency-revision.pg.spec.ts`) was kept while the table and its advance
triggers were installed, and 2341 retired it with them. Its successor, `deadlock/dispatch-dependency-check.pg.spec.ts`,
keeps only what is still in the database: `session_dispatch_dependency_check` and an edge write that leaves the Task alone.

它还有一个副作用值得写下来：`FOR KEY SHARE` 与 `FOR UPDATE` 冲突，所以**一次派发和本 owner 的任何边
写入现在完全串行**。这意味着今天所有边写入方（它们全都拿 owner mutex）与派发之间，秩 10 就已经是一道
围栏了；revision 的价值在于它**不依赖**这个巧合——它是本地的、显式的，且不要求写入方恰好拿了 owner
mutex、也不要求派发恰好会插一行外键指向 `user` 的 Session。回归因此故意用**不拿 owner mutex** 的裸边
写入来验证秩 70 那条等待边，否则测到的只是秩 10。

Session INSERT 在 revision 之后发生，但它触发的 `session_project_capacity_serialize`（project，秩 40）
与 `session_dispatch_authority_guard`（task，秩 50）要的都是本事务**已经持有**的行，不新增等待边。

### 提交边界那一半：`session_dispatch_dependency_check` (the check is still live; the revision it backed up is HISTORY)

```sql
CREATE CONSTRAINT TRIGGER "session_dispatch_dependency_check"
  AFTER INSERT ON "session" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW …
```

COMMIT 时重读该 Session（**不信 `NEW`**——延迟约束触发器在 COMMIT 才跑，拿到的却是事件当时的行），
若它开始任务工作（`starts_task_work` 且 `task_id` 非空）且该 Task 还有某个前置的 supersession 尾部任务不是
`DONE`，就 `RAISE EXCEPTION DISPATCH_DEPENDENCY_CHANGED`，插入该 Session 的事务整笔回滚。这是 0200 起的函数体，
不再看 `dispatch_origin`。

它不是装饰，它是**滚动升级期间的那张网**（HISTORY: the 0132 rollout）：新副本靠 revision 行锁互斥，旧副本不知道要取它——这条检查是
两个版本都绕不过去的。HISTORY: 0132 的谓词与授权适配器计数的那条同形，且只对 Coordinator 派发生效；
0200 之后手动、即时、定时、sweep 与批量开始的 session 都受同一条检查。

## 4. (HISTORY) 连带去掉的东西

| 位置 | 之前 | 现在 |
|---|---|---|
| `TasksService.addDependency` / `removeDependency` | 秩 10 + 秩 30 预锁 creator Session | **只有秩 10**。边写不再写 `task` 行，就没有第二次写去重跑外键 |
| `TasksService.applyDag` | 秩 10 + 整批 Task 的 creator Session | **只有秩 10** |
| `TasksService.update` 的 `rewritesTaskRow` | `dependsOnTaskIds !== undefined \|\| !!supersession` | **`!!supersession`**。依赖替换不再让 `task` 行被写第二次 |
| ~~`ProjectTaskDispatcherService.dispatchInTransaction` 第一条语句~~ | `FOR SHARE OF t` | **`FOR KEY SHARE OF u FOR SHARE OF t`**（I4，见上）——**已删除（`6418a1e5`）**：这个类、这条语句与它秩 70 的读取方 `ProjectAuthorizationService` 一起随控制环消失，今天应用侧没有 `task_dependency_revision` 的读者 |

这不是顺手清理：`FOR KEY SHARE` 与 runner 持有 Session 的 `FOR UPDATE` 冲突，所以旧的预锁会让一次改依赖
去等一个**无关的正在跑的 run**。这正是任务说的"扩大 Task/creator_session FK 锁域"。

## 5. (HISTORY) 上线、回滚、混版

**滚动升级（新 schema + 新旧副本混跑）** (HISTORY: the 0132 rollout)

* 新副本：取 revision 行，互斥成立。
* 旧副本：不取，但它的 dispatch 在 COMMIT 撞上 `session_dispatch_dependency_check`——要么本来就对，
  要么整笔回滚由 reconciler 重试。**不会静默错误 dispatch**，这一条有专门用例覆盖
  （`an old replica that skips the revision is refused at COMMIT`）。
* 旧副本建的 Task 照样有 revision 行（the seed trigger was in the database until 2341）。

**新代码 + 旧 schema（先发代码后跑 migration）**：新代码会查一张不存在的表 → dispatch 直接报错、
不 dispatch。所以顺序必须是**先 migration 后代码**，与本仓库既有的部署顺序（apiserver 启动时跑
migration）一致。

**回滚**（HISTORY: `ROLLBACK_0132` was retired with its fixture by 2341）：`ROLLBACK_0132`（`dependency-revision-fixture.ts`，回归里真的执行过一遍）。它**先装回 touch
再删 revision**——回程上边界必须每一刻都存在，否则回滚窗口里的 dispatch 会一条边界都没有。
没有需要撤销的数据：`task_dependency_revision` 全表丢弃，`task.updated_at` 只多了一些历史抖动。

**要看的量**：`task` 行上的锁等待应下降（改依赖不再写它）；`session` 行上来自 Task 侧的
`FOR KEY SHARE` 等待应基本消失；`DISPATCH_DEPENDENCY_CHANGED` 应为 0——升级期间偶发是预期的（那正是旧
副本被挡下），稳定期非零说明有一条 dispatch 路径没走 fencing transaction。

升级期间原先还要盯 `project_action` 里被回滚后卡住不动的 `DISPATCH_TASK` 认领。那张表随控制环
（6418a1e5）失去了写入方，已在迁移 0272 删除，现在只看上面的 `DISPATCH_DEPENDENCY_CHANGED`。

## 6. (HISTORY) 验证

HISTORY: until 2341, `scripts/deadlock-barrier.sh dependency-revision`, 9 个用例. Since 2341 the target is
`dispatch-dependency-check`, with four cases: the touch is gone and the commit-time check is deferred; an
edge write (insert, update, delete) leaves its Task's `xmin` and `updated_at` alone; a start whose
prerequisites changed after it read them is refused at COMMIT; ready work commits and a manual start is
held to the same rule. The nine cases were：

* schema 事实：touch 不在了、三个推进触发器都是语句级带 transition table、提交边界检查是 DEFERRED、
  **没有一个 Task 缺 revision 行**、夹具声称在重放的两个源文件仍含它们那一半；
* 边写**不写** dependent Task——直接读 `xmin`，不是论证；`updated_at` 不动；级联删前置照样推进；
* 一条语句改一个 Task 的两条边只 +1；一个持有者拿住低位 Task 时，反序列出的批量必须**还没拿到**高位
  Task（探针连接能在 2s 内拿到它）——排序失效时这一条会红；
* **两种提交顺序**：dispatch 先 → 边写在 revision 行上排队（并断言它排的 tuple 锁**只**在
  `task_dependency_revision` 上）、Session 落库、边随后落；依赖先 → 决策排队、放行后读到
  `incomplete = 1`、不 dispatch。两个等待都由 `pg_blocking_pids` 实测，不是 sleep；
* **I4**：把 dispatch 第一条语句的 owner 预锁去掉，同一对事务拿到 `40P01`；
* 旧副本（不取 revision）在 COMMIT 被 `DISPATCH_DEPENDENCY_CHANGED` 挡下，Session 与 action 全回滚；
  两条对照：前置全 DONE 的 Coordinator 派发能提交，用户手动 Session 不受影响；
* 回滚跑通（touch 回来了、边写又开始写 Task 行），随后把 0132 重新应用到一个**已经有 Task 和边**的库上，
  回填不漏一行——这同时就是数据迁移用例。

两条生产基线仍是修复前证据，因此
`three-party-40p01.baseline.ts` 与 `pg-barrier.pg.spec.ts` 那一个 harness 自检会先把历史 touch 装回去
（`pre-0132-dispatch-touch.ts`，定义直接从 0122 里读，不是重打一遍），跑完在 `finally` 里删掉。
被重放的语句一个字没改。
