# 移除 Task List：任务只由项目管理

状态：owner 2026-12-31 确认效果图（`docs/mocks/task-list-removal/board.png`），并决定 Batches 一起去掉。第 1、2、3 步的代码已写完，还没有落地，生产数据还没有迁移；第 2 步的界面必须和第 3 步的迁移一起发布，否则暂停列表里的任务会从运行队列消失，却没有地方恢复。
来源：owner 2026-08-25 的决定（[wiki](orbit-wiki:34xtYO1Q6gMM4ud5qm3rr)）；2026-12-31 定下 FineWeb 的并发和先出效果图。取代已取消的同名项目，那 23 个任务不再沿用。

## 1. 结论

- 只剩 项目 → 任务 → 会话。不属于项目的任务在 Tasks 页，用标签分组。不加新概念，不加新页面。
- 8 月计划里的“项目内打开任务详情”“Tasks 页只放项目外的任务”已经做完，不再列入。剩下的是去掉 Task List 本身。

## 2. Task List 的能力去哪

| 现在 | 以后 |
|---|---|
| 标题（分组） | 任务上的同名标签；Tasks 页已有标签筛选 |
| instructions | 项目的 instructions，并开始进入任务的 prompt（§3） |
| maxConcurrent | 项目的 maxConcurrentTasks |
| paused | 项目的 Pause；单个任务关掉自动运行 |
| foreman、Steering session | 项目的 coordinator |
| tasklist_propose_dag | task_create_batch、task_dependency_add / remove |
| verifyOnDone | 去掉；验收由任务自己的完成标准负责 |
| revisions、events | 去掉，不迁移历史 |

## 3. 先补的缺口：项目说明进 prompt

`task-execution-prompt.ts` 只拼 `task.list.instructions`；`Project.instructions` 在 schema 里注明没有接进任何运行。直接删列表，说明就到不了执行会话。

- 新增一段 `Project instructions (the same for every task in this project)`，位置与列表说明相同；foreman 和验证运行同样不带。
- 影响：**所有写了说明的项目，之后每次运行都会带上它**，prompt 变长。
- 上限在第 2 步从 10,000 提到 20,000 字符（说明文字在 runner 的工具描述里，一起改）：FineWeb 的四份列表说明加项目说明约 13,200 字符。整个 prompt 的上限仍是 50,000。
- 过渡期两段都在。开工卡（`task-start-card.ts`）会重建 prompt 做比对，两处必须同一个提交改。

## 4. 数据迁移

列表最大的有 27,470 个任务。2026-09-14 在请求事务里整表改 `dispatch_hold` 曾拖垮同一用户的全部请求，所以迁移不放在启动时的 SQL 里，而是一个手动运行的分批脚本 `scripts/task-list-migration.sh`：每个事务最多 500 个任务，中断后重跑会接着做。脚本先把原来的行存成 CSV，留在数据库所在的机器上。

每个可见的列表：

1. 说明追加到它的未完成任务所在的项目，一份一节，标题是标签名；项目并发改成更小的那个上限，只降不升。
2. 任务加上同名标签（超过 64 字符就截断），移出列表。`updated_at` 不动：它被当作“最后活动时间”用。
3. 列表是暂停的，或者任务被挂起：同时 `autoRunWhenReady = false`、`dispatchHold = false`，与现在删除列表的规则一致。不会自己跑，人仍可点 Run。
4. 任务都移出后删除列表。

隐藏的列表不动：它们属于 Wiki，`wiki-maintenance.ts` 靠它们把旧的维护任务排除在素材之外。第 4 步删表前要先给这个判断换一个依据。

有下面任何一种情况，脚本拒绝执行，什么都不写：未完成的任务不属于任何项目（先把它放进项目）、列表没有标题、任务已有 16 个标签、项目说明会超过 20,000 字符。

写入前后按用户核对：任务数、各状态数、依赖边数、会话数不变；可自动运行的任务数不增加。

2026-12-31 在临时库上用 110,114 个任务试跑，中途杀掉一次再续跑：约 220 批，每批 0.1–0.4 秒，共约一分钟；任务数、各状态数和可自动运行的任务数前后相等（试跑数据里没有依赖和会话）。

### 生产预演（2026-12-31，全部账号）

`scripts/task-list-migration-dry-run.sql` 在生产主库上跑过一次：只读，约 1.5 秒，只输出 id、数量和长度。共 21 个列表，属于 2 个账号；另一个账号只有 1 个隐藏的空列表。

| 列表 | 任务 | 结果 |
|---|---|---|
| FineWeb 下载 / WARC / 合并 / 校验 | 27,470 / 27,466 / 27,468 / 27,468 | 四个标签；四节项目说明（2,713 → 约 13,988 字符）；项目并发 3 → **1**（owner 定），项目里另外 2 个不在列表的未完成任务也受它限制；项目保持暂停；下载那份列表是暂停的，27,193 个任务关掉自动运行 |
| Project 349Zy 多 Agent 执行主线 | 44（25 未完成） | 标签；一节项目说明（401 → 约 821 字符）；并发保持 3；项目现在是暂停的 |
| 7 个已完成的列表 | 523 | 只加标签 |
| 5 个空列表 | 0 | 删除 |
| 4 个隐藏的列表（2 个有任务） | 242 | 不动 |

- 要加标签的任务共 110,439 个。没有任务的标签已满，没有标签要截断，没有空标题。
- 不需要新建项目，也没有跨到新项目的依赖；没有项目说明超过 20,000 字符。
- 写入前要再跑一次预演，以那次的数字为准。

## 5. 界面

- Tasks 页：标题菜单去掉，标题就是 Tasks；`/lists/*` 转到 `/tasks`；Steering session 按钮去掉。
- Batches 视图去掉：Tasks 页只剩项目外的任务，不再有成批的标签要一屏对比；Labels 筛选会让进度条和状态数量跟着变。`?view=batches` 打开 Tasks。标签、多选批量操作和 `task_labels` 工具保留。
- 任务详情：去掉 List 一行；副标题里的 “List: … / No list” 去掉。
- 项目 Ready to run：去掉 “List paused” 状态和 Resume list；服务端同时不再返回这类行，列表仍暂停的任务在迁移前不出现在这里。
- 开工卡：“List instructions” 换成 “Project instructions”。
- macOS、iPhone、iPad、Android 同样处理；手机上的列表目录页去掉。
- 帮助文章 `task-lists` 改写为 “Tasks outside projects”，中英文各一份。

## 6. 接口和 agent 工具

- `tasklist_*` 六个工具、`orbit task-list`、各处的 `listId` 参数从新 runner 里去掉，Agent Contract 升版本。
- 服务端发给 agent 的文字还提到 `tasklist_get` / `tasklist_update`（列表的 foreman、Steering session、消息里引用列表时的展开）：没有列表后都不会再发出，第 4 步随表一起删。定时检查的禁用工具清单里的这几个名字也留到第 4 步，旧 runner 还在用。
- 旧 runner 和旧 App 还会调用一段时间，由 `common/task-lists-removed.ts` 在路由之前统一回答：`GET /task-lists` 返回空数组；其余列表接口，以及带 `listId` 的建任务和改任务，返回 410 `TASK_LISTS_REMOVED`，说明改用项目或标签。按列表筛选的读取照常。
- 410 记日志计数。连续 14 天为 0 再做第 4 步。

## 7. 步骤

| 步 | 内容 | 前提 | 怎么算完 |
|---|---|---|---|
| 1 | 项目说明进 prompt | 无 | prompt 与开工卡的 spec 通过 |
| 2 | 三端去掉列表界面、runner 去掉工具、项目说明上限 20,000 | 效果图确认 | 三端测试与截图；界面文案里没有 Task List |
| 3 | 预演报告 → 分块迁移 → 接口改 410 | 第 1、2 步已发布，owner 看过预演 | §4 的核对全部相等 |
| 4 | 删掉 `task_list*` 三张表、`task.list_id`、列表接口与服务、调度里的列表预算、暂停投影；Wiki 改用别的依据排除旧维护任务 | 410 计数连续 14 天为 0 | 全量 pg spec 通过 |

第 3 步写生产数据、第 4 步不可逆，各自动手前单独征得 owner 同意。
