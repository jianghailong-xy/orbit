# 合入期间占住分支（Hold main）：交互设计

> 状态：**r2，owner 已定**（2026-12-30，§9 四项均按建议），第一期待实现。r2 已并入 Claude Fable 5.2 与 Gemini 4 Carbon 的独立评审，取舍见 §10。
> 交互图：[`docs/mocks/landing-hold/board.png`](mocks/landing-hold/board.png)
> 上游：[parallel-landing-queue.md](design/parallel-landing-queue.md)（下称 PLQ）、[agent-first-landing.md](design/agent-first-landing.md)、[landing-agent-first-design.md](landing-agent-first-design.md)

## 1. 结论

**可以支持，而且值得做。** 做成「某一次合入临时占住目标分支」，不做成一把通用的分支锁：

- 占住的主体是**一次合入**（一个 Landing Candidate 及其追赶链），不是人、会话或项目。合入有了结果就自动放开，没有「忘了解锁」。
- 占住期间，别人的合入**照样可以提交**，进入同一条队列，轮到时自动执行；谁都不用记得回来再点一次。
- 有时限，到点自动放开。占住会挡住 owner 的其他项目，所以**由 owner 批准**，agent 只能申请。
- 只管 Orbit 自己做的合入。在 GitHub 上直接合 PR、用自己的凭据 push，Orbit 拦不住，界面要如实说。

界面用词是 **Hold**（`main is held`），不用 Lock：Lock 让人以为 GitHub 上也推不进去。

## 2. 今天发生了什么（2026-12-30，北京时间）

| 时刻 | 事实 |
| --- | --- |
| 12:05–13:14 | Implement team accounts 的检查全部通过。期间 main 动了 3 次（12:11、12:13、12:34），没能合入 |
| 14:26 | 反馈报告合入 main，改了同一批翻译文件，正在检查的那一版即使通过也合不进去 |
| 14:36 | owner 在卡片上同意「让其他工作先别合入 main，约两小时」。协调会话给 11 个会话逐个发消息 |
| 14:42、14:54、15:16 | main 又动了 3 次。15:16 那次让检查从头再来 |
| 15:19 | 又请了 7 个会话。其中一个已提交候选，回复「撤不回来，也没有撤回的工具」 |

- 一轮检查 65–70 分钟；08:27–15:16 之间 main 的相邻两次移动最长只隔 55 分钟。不占住，这种长检查基本等不到空档。
- owner 已经做了「占住 main」这个决定，但产品没有这个动作，只能用十几条消息模拟：漏人、拦不住已提交的、放开时还要再逐个通知一遍。

## 3. 现有机制为什么不够

| 已有 | 管什么 | 缺什么 |
| --- | --- | --- |
| J1（`serial_key` 上 `LANDING` 唯一） | 同一分支同一时刻只有一个候选在推送 | 只在推送那一小段持有（PLQ §1.1 有意如此），不覆盖检查 |
| `QUEUED_TO_LAND` + `queuedToLandAt` | **已通过检查**的候选先来先合；追赶时保留号 | 追赶那一轮检查期间，后来的人照样先合，于是又得追赶 |
| fast-carry | main 的改动与本次无关时免检直接合 | PLQ §3.9 实测只有 9% 的移动算「无关」（§3.11.4 扩大范围之前） |
| `session_merge` | 会话分支直接 rebase 后推 main | **完全不经过上面的队列**：`drainMergeRequests` 看到 `mergeStatus = 'pending'` 就派发 |

最后一行是关键：只在候选队列上加锁，挡不住会话合并。Orbit 自己写 main 的路一共有五条，占住要全部管住：

| 路径 | 入口 |
| --- | --- |
| 候选合入 | `landing-candidate.service.ts#promoteQueueHead` |
| 会话合并，含恢复后的 apply | `sessions.service.ts#queueMerge` → `realtime.service.ts#drainMergeRequests` |
| Orbit 在 GitHub 检查变绿后替你合 PR | `pull-request-door.service.ts#readOnce` 的 `MERGE` 分支 |
| 主检出上的 Push 按钮 | `workspaces.controller.ts#mainCheckoutAct` → `main_checkout_push.go` |
| 带 `LAND` 的定时任务 | `schedule-runs.service.ts` 调 `sessions.land`；只认识 `pending`，要教它认识「已排队」 |

与 PLQ D1 的关系：J1 的语义和时长不变。Hold 是上面新的一层，回答「现在轮到谁可以去拿 J1」。D1 否决的 merge train（在推测的树上并行检查）仍然不做。

## 4. 规则

**R1 主体与生命周期。** Hold 绑定一条候选链（根候选及其 Smart Catch-Up / fast-carry 子候选）。

```
REQUESTED ─owner 同意─► TAKING ─在途的写入收尾─► HELD ─► DRAINING ─排空─► FREE
    └─ 不同意 / 候选已结束 ─► CLOSED              (LANDED | FAILED | CANCELLED | EXPIRED | RELEASED)
```

- `REQUESTED` 不占位、不挡任何人，候选照常检查。两个项目可以同时申请；一个获批，另一张卡随即改为「已被占」，不留一个按下去报错的按钮。
- `TAKING` 让已经在写 main 的操作做完，再以那时的 main 为基准准备候选。runner 失联的操作最多等 2 分钟。
- 释放由候选的终态在同一事务里写下，不靠 agent 记得。派发排队的合并在提交之后做（锁序：session 30 先于 landing 60）。

**R2 晚占。** 默认不在第一轮占：代码问题在第一轮暴露，不耽误别人。同一条链**第二次**因 main 移动而重来时，Orbit 提示协调会话可以申请。owner 随时可以在候选卡上主动占。

**R3 时限。** 默认取一轮的预计用时 ×1.5（Prepare + Plan + 各阶段最慢一步之和 + Judge；同阶段的步骤是并行的），取整到半小时，最长 3 小时，卡上可改。
- 到期自动放开，**候选不取消**。到期前 15 分钟提醒，可延长 30 分钟。
- 占住者已通过检查、正在合入时，到期不生效，否则会在最后一步被抢先。

**R4 失败就放开。** 只有候选真正结束（`FAILED` / `CONFLICT`）才算失败；单步变红后的基线对比和改计划仍在占住期内。放开后**不自动重占**：修复后的代码是新的第一轮，按 R2 本就不该占。

**R5 等人批准。** 候选停在 `AWAITING_OWNER` 时立即推送「main 正为你占着，N 个在等」，15 分钟没有答复就放开。补丁没变时批准会随追赶带过去（PLQ §1.3），所以晚占的那一轮通常不会停在这里。

**R6 占住期间别人怎么办。**

| 别人的合入 | 处理 |
| --- | --- |
| 会话合并 | 入队，记下当时的提交，轮到时合这个提交。之后的新提交不会被悄悄带上，行上写明 `2 newer commits not included`，可一键包含，名次不变 |
| 其他项目的候选 | **照常检查**，通过后停在 `QUEUED_TO_LAND`。占住者放开后走现有的免检搬运或追赶 |
| 等 GitHub 检查的 PR | 保持打开，轮到时再合 |
| 主检出 Push | 不排队，直接说明 main 被谁占着、到何时；owner 可以坚持推 |
| 任务落到项目分支 | 不受影响 |

占住者在自己的队列里**始终排第一**。否则一个号更早、又被占住挡着的候选会堵在队首，双方互等。

**R7 放开之后。** 进入 `DRAINING`，按入队时间**一次合一个**。
- 轮到时派不出去（runner 离线、90 秒没人领）就跳过，保留名次，通知请求的人，继续下一个。
- 冲突同样跳过，按现有的合并冲突流程处理。
- 会话进回收站或换机器即退队；完成（Completed）的会话仍然会合。
- 排空后才算 `FREE`，才触发「main is free」。
- Hold **不自动传给下一个**，否则几个慢候选会接力占满一整天。

**R8 插队（热修）。** owner 可让**已经就绪**的一项先合；还在检查的候选不能插队（J2）。确认框写明代价。Hold 不结束，时限不自动延长，剩余时间不够再查一轮时，确认框直接提供「同时延长」。

**R9 范围。** 键是（账户，仓库，目标分支）。**不跨账户生效**：`serial_key` 只含仓库地址，若跨账户，任何人建一个指向你仓库的项目就能挡住你。

**R10 诚实边界。** GitHub 网页上合 PR、Dependabot、自带凭据的 push、`AGENT_PUSH` 项目拦不住。发生时占住者的卡上写 `main moved outside Orbit · checking again`。

> Not built yet: the `main moved outside Orbit` line. Orbit records some of its own moves late, so it cannot yet reliably tell a move made outside it from one of its own. The rule above stands.

## 5. 谁能做什么

| 动作 | 个人账户 | 团队账户 |
| --- | --- | --- |
| 申请占住 | 协调会话；owner 可直接占 | 协调会话、项目负责人 |
| 同意、延长、插队 | owner | ADMIN、OWNER。它挡的是所有成员，不是一个人的工作 |
| 提前放开 | owner、占住者的协调会话 | 加上项目负责人、ADMIN |
| 退出自己的排队 | 请求的人或会话 | 同左 |
| 查看队列 | 全部 | 看得到占用与名次；别人的 PRIVATE 工作只显示 `Another member's work`，不给标题和链接 |

## 6. 交互（对应图中 A–F；`main` 处均为实际分支名）

**A 申请卡**

> **Hold main for “Implement team accounts”?**
> main moved during its last 2 checks, so they had to start over. One check takes about 70 min; main has moved 31 times today.
> While it's held, other merges into main wait in line and run automatically afterwards. Work on branches goes on.
> Up to **2 hours** ▾ · until 16:36
> `Not now` **`Hold main`**

数字由服务端算，不由 agent 写。

**B 占住者的卡**：现有候选卡加一行 `Holding main · until 16:36 · 3 waiting`，动作 `Extend…`、`Release main`。

**C 会话的合并按钮**
- 按之前：`Queue merge to main`，旁注 `main is held for “Implement team accounts” until 16:36, unless extended.` owner 另有 `Merge now instead…`（即 R8）。
- 按之后：`Merge queued · #2`，可见已记下的提交和 `Cancel queued merge`。
- 只给时刻，不做「还要等 N 分钟」的倒计时。

**D main 的队列**：从「#2」或「3 waiting」点开的浮层，不新增页面。就绪项的菜单里有 `Merge this first…`。

**E agent 看到的**
- `session_merge` 立即返回 `outcome: QUEUED_BEHIND_HOLD`，带占住者、名次、提交、ISO 时刻和 `next`；传了 `waitSeconds` 也不干等。
- 由 agent 发起的合并，合完或冲突都唤醒它。**由人按按钮发起的，只通知人**，不擅自唤醒 agent 改工作树。
- 要先接上最新 main 重测再合的会话（截图里的那个就是）不该排队，应订阅 `main is free`。
- 协调会话不再给别的会话发「请先别合」和「可以合了」。

**F 收尾**
- 批准的人收到一条结果：`“Implement team accounts” landed · 3 queued merges are next`，或 `“Implement team accounts” didn't pass its checks · main is no longer held`。
- 每个排队的人收到自己那次合并的结果。
- 到期前：`main is held for 15 more minutes`，动作 `Extend 30 min`、`Don't extend`。

## 7. 放到今天会怎样

- 14:36 owner 按下 Hold main，一张卡片代替 18 条消息。
- 14:42、14:54、15:16 的三次合入会入队，不再打断检查。
- 15:19 那个「撤不回来」的候选不用撤：即使通过，也只会停在 `QUEUED_TO_LAND`。
- 代价：这三次合入各晚最多 2 小时。**占住不增加吞吐，只是把等待从一个慢合入转给几个快合入**，所以要人批准、有时限、不接力。

占住治标。检查从 70 分钟降下来、fast-carry 覆盖率提上去才治本。

## 8. 实现要点（供估算，不是规格）

- 新表 `landing_hold`，部分唯一索引保证一键至多一个 `TAKING` / `HELD` / `DRAINING`。
- **一个判断、五个入口**：「这次写入现在可以动这个分支吗」只写一处，§3 的五条路都调它，并用守护测试保证新增的写入口也调。旧式的 `LAND_PROMOTION` 在领取时判断；已进 `LANDING` 的候选不再拦，否则占住者会卡住自己。
- **会话合并的「已排队」是新状态**，不复用 `mergeStatus = 'pending'`：旧 runner 上 `pending` 会挡住回合，新 runner 上未领取的 `pending` 又没有超时。存意图、到时再派发，参照 `mergeAfterTurnAt`。
- **合指定提交要新的 runner 能力**：今天 runner 只取分支最新提交（`worktree.go` 的 `rev-parse refs/heads/<branch>`），提交对不上就报 `BRANCH_TIP_MISMATCH`。没有该能力的旧 runner：分支有了新提交就不合，请人重新排队。
- **目标为空时不能放行**：`mergeTarget` 为空由 runner 自己认 main/master。runner 需上报解析出的分支；查不到时，同仓库有 Hold 就先入队，等 runner 答出目标再定。
- 仓库地址要归一到与 `canonicalRepoUrl` 相同的写法。**未核实**现有 `workspace.repoUrl` 是否都能对上，动手前先查一次生产数据。

分期：
- **P1** 五条路的判断、排队与依次执行、A–F、`main is free` 订阅、到期提醒、退队；Web 完整，手机与 Mac 至少能批准、能看懂「已排队」。
- **P2** 原生客户端的队列浮层；提前报「会与占住者冲突」。
- **P3** 视数据决定：项目设置里允许自动占住；用 GitHub ruleset 拦外部写入。

## 9. owner 的决定（2026-12-30）

四项均按建议定下，两位评审也都同意。

1. **谁批准**：每次由你批准（团队里是 ADMIN / OWNER），不做自动占住。
2. **会话合并也排队**：是。不包含它，今天的问题解决不了。
3. **排队时锁定提交**：是。代价是 runner 要先升级。
4. **失败即放开、不自动重占**：是。

## 10. 评审记录（r1 → r2）

Claude Fable 5.2 与 Gemini 4 Carbon 各自独立评审 r1，结论都是**修改后可行**。

| 评审指出 | 提出者 | 处理 |
| --- | --- | --- |
| 漏了 Orbit 替你合 PR 这条路 | 两者 | 采纳，已核对代码，§3 |
| 漏了主检出 Push、`LAND` 定时任务 | Carbon | 采纳，已核对代码，§3 |
| 占住者会被队首更早的候选堵死 | Fable | 采纳，R6 |
| 推送途中到期会被抢先 | 两者 | 采纳，R3 |
| 离线 runner 堵死整队 | 两者 | 采纳跳过。Fable 主张全部同时放行，Carbon 主张一次一个；取后者，避免互撞 |
| 不该冻结其他候选的检查 | Fable；Carbon 主张只冻结有重叠的 | 采纳 Fable：少一套机制，且能早发现错误 |
| 失败后自动重占自相矛盾 | Fable；Carbon 主张时间够才重占 | 采纳 Fable，直接去掉 |
| runner 合不了旧提交；目标为空会漏 | Carbon；两者 | 采纳，§8 |
| 团队里应由 ADMIN 批准；队列会泄露 PRIVATE 标题 | 两者；Carbon | 采纳，§5 |
| 回收站里的会话仍会被合 | Carbon | 采纳，R7 |
| P1 文案指向 P2 的功能 | 两者 | 采纳，提到 P1 |
| owner 睡着时预先同意一次自动延长 | Fable | **未采纳**：R3 已保护最后一步，先不加选项 |
| `at the latest`、`Let go`、`main is free` 等文案 | 两者 | 采纳，§6 |
