# 会话的 Share / Move：文件夹与搬到其他 Workspace

状态：已定稿（2026-10-02）。文件夹用方案 B（进入单独的文件夹页），搬家规则已确认，按项目分任务落地。效果图在 `docs/mocks/session-move/01–03`（HTML 源 + PNG）。2026-10-03 起 web 也补齐了文件夹和 Move，见第 7 节，效果图在 `docs/mocks/session-move-web/01–03`。
本文是执行会话的契约：写代码前读它；实现与本文冲突时，先说清楚再改，别悄悄偏离。

## 1. 范围

- iOS 会话列表左滑新增 **Share** 和 **Move**，与原有的 **Delete** 并排。
- 新概念 **文件夹**：属于某个 Workspace，一个会话最多在一个文件夹里。
- **Move** 一个入口两种去处：移到当前 Workspace 的某个文件夹；或者搬到其他 Workspace（可同时选那边的文件夹）。
- iOS 和 web 都有文件夹和 Move（web 的做法见第 7 节）。macOS 共用 SwiftUI：列表和 iPad 一样显示文件夹行、可收起的 Pinned（2026-11-13 起，和 web 一致），文件夹页在会话列里打开，可右键改名/删除；行的右键菜单有 Move…（同一个 Move 面板，含搬到其他 Workspace），工具栏有 New Folder…；会话页工具栏在 Share 旁有 Move…，区域卡片也有 Move。

## 2. 左滑与长按

| 列表 | 左滑（从左到右） | 右滑 | 长按菜单新增 |
|---|---|---|---|
| Open | Share · Move · Delete | Complete · Pin（不变） | Share…、Move… |
| Completed | Share · Move · Delete | Move to Open · Pin（不变） | Share…、Move… |
| Trash | Delete Permanently（不变） | Move to Open（不变） | 无 |

- **Share**：蓝色，`square.and.arrow.up`。打开会话页右上角那个分享面板（同一个 `ShareSheet(kind: .session)`）。回收站的会话不能开分享（`share-links-design.md` §3），所以 Trash 不出现。
- **Move**：靛蓝，`folder`。打开 Move 面板（第 4 节）。
- **Delete**：红色，在最外侧，仍然 `allowsFullSwipe: false`。
- 按钮的形状（原生胶囊还是自绘圆形）由「滑动按钮圆形设计」那条线决定；这里只定清单、顺序、颜色。
- 长按菜单是左滑的“正本”：左滑有的动作，长按里都要有（`SessionRowActions.swift` 文件头的约定）。

### 会话详情菜单

iOS 会话详情右上角使用 `⋯` 菜单：Share… / Copy Link；Rename… / Pin（或 Unpin）/ Move… / Tags…；关联会话提供 Open Task 或 Open Project；末尾是 Complete Session 和红色 Move to Trash。Copy Link 复制需登录的会话地址，Share… 打开原分享设置面板。活跃运行的完成、移入回收站项注明 `Stops the current run`；Completed 将完成项替换为 Move to Open；Trash 只提供 Move to Open 与需确认的 Delete Permanently。详情页的 Move、Tags 复用列表面板，并在打开时加载数据，以支持直接通过链接进入会话。

## 3. 文件夹

### 3.1 模型

- 新表 `session_folder`：`id uuid`（uuid7）、`owner_id`、`workspace_id`（`ON DELETE CASCADE`）、`name text`、`created_at`、`updated_at`。
  - `UNIQUE (workspace_id, name)`：同一个 Workspace 里不重名。
- `session.folder_id uuid NULL`，外键指向 `session_folder(id)`，`ON DELETE SET NULL`，加索引。
  - 单列外键，不做 `(folder_id, workspace_id)` 复合外键：Prisma 的 `onDelete: SetNull` 会把复合外键的每一列都置空，删文件夹会连带清掉 `workspace_id`。同 Workspace 的约束放在服务层：只有 Move 接口写 `folder_id`，它在同一条 UPDATE 里一起写 `workspace_id` 和 `folder_id`，并校验文件夹属于目标 Workspace。
- 文件夹只是归类，不影响运行：派发、模型、权限、合并都不读 `folder_id`。
- 会话进回收站时保留 `folder_id`，Move to Open 后回到原文件夹；文件夹已被删则回到列表。

### 3.2 接口

- `GET /session-folders`：当前用户全部文件夹（各 Workspace 的都在内），按名字排序。返回 `id, workspaceId, name`。
- `POST /session-folders`：`{workspaceId, name}`，名字 1–60 字、去首尾空格；重名返回 409。
- `PATCH /session-folders/:id`：`{name}`。
- `DELETE /session-folders/:id`：只删文件夹，里面的会话由外键置空，回到列表。
- 会话的移动统一走 `POST /sessions/:id/move`（第 5 节）。
- `POST /sessions`（新建会话）接受可选的 `folderId`：文件夹页里新建的会话直接落在这个文件夹。文件夹必须属于这次新建所在的 Workspace，否则 400。
- 实时推送：文件夹的增删改发用户级事件 `FOLDER_CHANGED`（同 `TAG_CHANGED`，`run_event.type` 是字符串列，不用迁移）；会话移动发 `publishSessionUpdated`。
- 会话列表和详情的返回体加 `folderId`。

### 3.3 列表呈现

文件夹排在列表最上面，按名字排序；下面照旧是 Pinned 和时间分组。进了文件夹的会话不再出现在时间分组里。

文件夹行：`folder` 图标 + 名字 + 会话数。因为里面的会话不在外面露面，文件夹行要替它们报状态，规则同抽屉里的 Workspace 行（`WorkspaceNavigationStatusLogic`）：有会话等你 → 琥珀色数字；有会话在跑 → 转圈。

点文件夹行进入**文件夹页**（方案 B，见效果图 02 中间那台）：

- 标题是文件夹名，下面一行小字是 Workspace 名；返回回到这个 Workspace 的列表。
- 右上角 `⋯` 里是 `Rename…`、`Delete Folder…`；`✎` 新建的会话直接落在这个文件夹（新建请求带 `folderId`）。
- `⋯` 左边是和 Workspace 列表同一个范围菜单（触发器写当前视图，如 `Open ▾`）：Open / Completed 在页内切换，仍停在这个文件夹页；Trash 没有文件夹，选它就回到 Workspace 的 Trash；Filter by Tag、Group by Tag 只作用于这个文件夹的会话（平铺，不显示项目行）；没有 `New Folder…`（文件夹不嵌套）。owner 2026-11-22，`docs/mocks/session-folder-page-filter`。
- 标签筛选开着时，搜索框下面有一个标签 chip，点一下清掉；空页写清范围，如 `No completed sessions with “runner” in this folder.`，下面一个 `Clear filter`。
- 标签筛选和 Group by Tag 属于设置它的那一页：进文件夹页时没有，返回 Workspace 列表时清掉（列表照旧显示文件夹）；Open / Completed 两边共用。
- 列表和外面一样：Pinned 在前，然后按时间分组；行、左右滑、长按都相同。
- 文件夹页沿用打开它时列表的范围：从 Open 进来看 Open 的会话，从 Completed 进来看已完成的；之后可以用页头的范围菜单切换。
- iPhone：推到 Agents 那一栏的导航栈上（`NavNode` 新增一种页面），系统返回键和左缘右滑返回都可用；在文件夹页里点开会话，返回时回到文件夹页。
- iPad（三栏）：中间栏现在没有自己的导航栈。进文件夹时中间栏换成这个文件夹的列表，栏顶有返回按钮；右侧详情栏照旧跟着选中的会话走。中间栏和 iPhone 用同一个列表视图，只是进出方式不同。
- 被选中的会话搬出了当前文件夹（或文件夹被删）时，页面不跳走，列表里那一行消失即可；文件夹被删时退回 Workspace 列表。
- 切到其他 Workspace 再切回来（抽屉或侧栏的 Workspace 行、⌘1–9），回到离开时所在的文件夹页，而不是 Workspace 列表（owner 2026-10-27）。离开前已经退出了文件夹，或文件夹在这期间被删，就回到列表。iPad 和 Android 只回到文件夹页，不恢复上面开着的会话；web 桌面端照旧打开这个 Workspace 上次开着的会话。

其他规则：

- Open 显示全部文件夹（包括空的）；Completed 只显示里面有已完成会话的文件夹；Trash 平铺，不显示文件夹。
- Workspace 列表按标签筛选或 Group by Tag 时不显示文件夹，列表平铺，避免两套分组叠在一起。文件夹页里没有文件夹行，所以标签在文件夹页里照常可用（见上）。
- 搜索结果跨 Workspace 平铺。从文件夹页打开 ⌘K 时，搜索框里先带一个 `In <folder>` chip，只搜这个文件夹的会话（`GET /sessions/search?folderId=`，Wiki 不搜）；点 chip 的 ✕、在空输入框里按 Backspace、或空结果里的 `Search everywhere`，都会去掉范围、回到全局搜索。
- 以上文件夹页的范围菜单、标签和带范围的搜索先在 web 上做；iOS / Android 跟进。
- 文件夹的分组在客户端算：Open / Completed 列表本来就是整页拉取再按 Workspace 过滤（`AgentsModel.loadSessions`），按 `folderId` 再分一次即可。纯函数放 OrbitKit，带单测。

### 3.4 管理

- 新建：Move 面板里的 `New Folder…`（建好直接把当前会话放进去）；列表右上角 ≡ 菜单里的 `New Folder…`。
- 改名、删除：长按文件夹行 → `Rename…`、`Delete Folder…`。删除确认：`Delete “<name>”?` / `Its sessions move back to the list. No session is deleted.`

## 4. Move 面板

原生 sheet（medium / large 两档），样式同标题里的 Workspace 切换面板（`AgentSwitchSheet`）。

- 标题 `Move`，下面一行灰字是会话标题；右上 `Done`。
- 第一组 `Folder in <workspace>`：`No Folder`、各文件夹（带会话数）、`New Folder…`。当前所在的打勾。点一下立即移动、面板关闭，顶部 toast `Moved to “<name>”`。
- 第二组 `Move to Another Workspace`：列出其他 Workspace（品牌标 + 名字 + `<provider> · <runner>`）。点进去选放在那边哪个文件夹，再确认（第 5 节）。不能搬的 Workspace 置灰并写原因；会话本身不能搬时整组置灰，组下写原因。

## 5. 搬到其他 Workspace

一句话：**搬走的是对话，代码留在原地。** 下一条消息在新 Workspace 的目录、runner 和设置下继续这段对话；到目前为止的改动留在原 Workspace 仓库里这个会话的分支上，不删除，也不带走。

### 5.1 搬走什么、留下什么

| | 搬家后 |
|---|---|
| 会话本身（标题、Orbit 里的完整记录、标签、置顶、分享链接） | 跟着走 |
| 文件夹 | 换成目标 Workspace 里选的文件夹，或不在文件夹里 |
| Agent 记得的对话 | 跟着走。三种接法：原样接上、重建 Claude 自己的对话记录、交接给一段新对话；哪个运行时用哪种见 5.2 的表 |
| 运行环境：目录、runner、系统提示、环境变量、工具和权限规则、默认合并目标 | 下一轮起全部用新 Workspace 的 |
| 运行时、模型、effort | 不变（Claude 会话还是 Claude；运行时本来就不能中途换，见 `resolveProviderSwitch`） |
| 已做的代码改动 | 留在原仓库的会话分支上（结束时 runner 会把未提交的改动收成一次提交）。新 Workspace 里从它自己仓库的最新代码新建检出，分支名不变。例外：同一台 runner、两个 Workspace 是同一个仓库时，检出原样接上，代码也是连着的 |
| 账号槽位（`claudeAccount` / `codexAccount`） | 同一台 runner：把当前实际在用的账号写到会话上，不跟着新 Workspace 悄悄换账号（空值的意思是“跟随 Workspace”，Codex 的对话又存在账号目录里）。换 runner：清空，跟随新 Workspace（槽位 id 只在本机有效） |

### 5.2 什么时候能搬

会话自身：

- 搬之前必须先**释放**（没有 runner 在托管它）。只有释放时 runner 才会收尾提交；没释放就改归属，原 runner 会直接撒手，未提交的改动会被晾在原机器上。
  - 空闲但还没释放的会话：由服务端在 move 里先释放、等释放完成再搬（2026-11-27 起），用户只看到 `Move` 和 `Moving…`，不出现“结束会话”的字样。释放时写结束原因 `moved`（其余行为与 `ended` 相同）：各端把这样释放的会话画成普通的空闲会话，不显示 Ended 标记、不显示 “Session ended…” 提示，下一条消息照常恢复它（见 docs/mocks/session-move-released，2026-11-27 定）。已经在释放中的会话（已请求结束）同样等它释放完再搬。
  - 正在跑、有排队的消息、在等审批：不能搬，写 `Stop the session first.`
- 不能搬：回收站里的会话；任务的执行会话（归属跟着任务走，暂停的执行会话也按 Workspace 找回）；项目为单件事开的判断会话（`dispatch_origin = PROJECT_COORDINATOR`）；还在导入中的会话。
- 暂时不能搬，过一会儿再试：合并或提交进行中、合并修复还没处理完、等自动重试；服务端等释放超过 45 秒（`The session’s work is still being saved, so it wasn’t moved. Try again in a moment.`）。
- 派生出来的子会话可以搬（子会话本来就能建在别的 Workspace）。
- 需要释放时，原 runner 必须在线（收尾提交在它那里做），否则写 `<runner> has to be online to move this session.`。已经释放或正在释放的会话没有这个要求。

运行时 × 目标 runner：

| 会话的运行时 | 同一台 runner 上的其他 Workspace | 其他 runner 上的 Workspace |
|---|---|---|
| Claude | 原样接上：runner 把完整的对话记录从旧目录复制到新目录，内容一点不减 | 重建：用 Orbit 的记录重写一份精简的 Claude 对话记录，原来的会话 id 接着用 |
| Codex | 原样接上：按 thread 接，换个工作目录即可 | 交接：新开一个 thread（旧 thread 在原机器的账号目录里） |
| PI | 原样接上：会话文件 `session.jsonl` 按会话 id 存放，不随目录变；runner 只把文件头里的 `cwd` 改成新目录 | 交接：新开一个会话文件；目标机器上若留有这个会话以前的文件，先挪到一边，不续它 |
| Kimi | 交接：新开一段对话 | 交接，同左 |
| Grok | 交接：新开一段对话。没有交接标记时，对话找不到仍然报错，不会悄悄新开 | 交接，同左 |
| Antigravity | 交接：新开一段对话 | 交接，同左 |
| DeepSeek Harness | 交接：新开一个会话，清掉本机账本里的旧会话 id，`orbit-owner.json` 记的目录改成新目录；没有交接标记时，目录或 id 对不上仍报 `DSH_CONFIG_CONFLICT` | 交接，同左 |
| Cursor CLI | 交接：新开一段对话。没有交接标记时只续自己记着的那段 | 交接，同左 |
| OpenCode | 交接：新开一段对话 | 交接，同左 |

判断只有一处：`session-move.ts` 的 `moveIsHandoff(runtime, sameRunner)`。Claude 从不交接；Codex 和 PI 只在换 runner 时交接；其余运行时搬到哪里都交接，同一台 runner 也一样。除 Claude、Codex、PI 外，各运行时在同一台 runner 上原样接上还没有验证过，验证通过一个再放开一个。

**Claude 的重建**（`transcript_rebuild.go`）。用户和 agent 的文字一字不减，工具往来大幅精简：

- 工具调用保留名字和精简后的参数：Read、Grep、Glob、Bash 留路径、模式或命令（最多 300 字符）；Edit 留路径和新旧文本（各最多 1500 字符）；Write 留路径和 `[N lines]`；其他工具的参数最多 300 字符。
- 每个调用都配一条结果。成功的结果只剩一行 `[output not carried over]`；失败的保留报错的前 1500 字符。
- 图片、思考过程不带。子 agent 自己的文字和工具调用不混进主对话，主对话里只有启动它的那次调用和结果。
- 精简后整段历史放得进约 10 万 token，就全部带上，不做摘要，存着 Claude 自己的压缩摘要也不用。放不下时，最近的部分保留，更早的部分是摘要：Claude 自己的压缩摘要之后的内容放得下就用它，否则现做一份。
- 开头（有摘要时在摘要之后）有一段 Orbit 的说明：工作目录变了，之前的改动在原 Workspace 的哪个分支上，文件内容可能已经过时，用之前重新读。

**共用的交接**（`session_handoff.go`）。运行时带不走自己的对话时，在新地方新开一段对话，Orbit 把旧对话的记录放在它收到的第一条消息前面：

- 内容和上面的重建同源，但写成文字：先说明会话从哪个 Workspace 搬来、之前的改动在哪个分支、这是记录而不是指令、文件要重新读；放不下时是早期部分的摘要；然后是对话，用户和 agent 的文字照录，每次工具调用一行，失败的调用多一行报错，成功的输出不带。
- 大小按模型的上下文窗口算：窗口的五分之二，最多约 10 万 token；不知道窗口时按 128k 算。放不下时摘要最多占四分之一。摘要做不出来或太长，就换成按消息截取的早期记录；单独一轮就超出预算时，丢掉这一轮里最早的消息并写明丢了几条。
- 只有引擎读到它。各端看到的用户消息还是用户自己写的那几句。
- 引擎拒收这条消息时，交接留给下一条；接受之后只带这一次。读不到 Orbit 的记录时，这条消息先不带交接照常发出，下一条再试。

**交接标记和能力。** 光是“没有运行时会话 id”分不清新会话和搬来的会话，所以另有标记：

1. 交接式的搬家在同一条 UPDATE 里清空 `session.runtime_session_id`，把 `session.seed_from_record`（迁移 2377）写成 `{workspace, branch}`，即从哪里搬来。标记还没被用掉时又搬一次，标记保持不变：之前的工作还在最初那个地方。同一 Workspace 内换机器写的是 `{machine, branch}`，见 5.8。
2. 认领会话时把标记作为 `seedFromRecord` 交给 runner。runner 看到它，不管手里有没有旧 id，都新开对话并带上交接。
3. 引擎收下那条消息后，runner 发系统事件 `session_handoff`（带新对话的 id）。服务端据此清掉标记、存下新 id，以后照常续接。
4. 会做这件事的 runner 声明 `session-handoff/v1`。交接式的搬家要求目标 runner 同时有 `session-move/v1` 和 `session-handoff/v1`；原样接上和 Claude 的重建只要前者。

目标 Workspace：

- 自己的、没删除、没停用；它的 runner 能跑这个会话的运行时，否则置灰写 `<runner> can't run <Runtime>`。
- 目标 runner 必须已经升级到支持搬家的版本（5.5；需要交接时还要支持交接），否则置灰写 `Update <runner> to move sessions here`。
- runner 离线时可以选（只是改归属，下一条消息会排队等它上线），行上写 `Runner offline`。

### 5.3 确认框

标题 `Move to <workspace>?`，正文按情况拼，例子：

- `The conversation moves with it. Your next message continues it in <workspace>.`
- 再按对话怎么接（`move-targets` 的 `conversation`）说清 agent 记得什么，三端一字不差：

| `conversation` | 什么时候 | 加的一句 |
|---|---|---|
| `continues` | 同一台 runner 上的 Claude、Codex、PI | 不加 |
| `rebuilt` | 换 runner 的 Claude | `The agent keeps the messages but not most tool output. If the conversation is long, its earlier parts are summarized.` |
| `handedOver` | 换 runner 的 Codex、PI；Kimi、Grok、Antigravity、DeepSeek Harness、Cursor CLI、OpenCode 搬到哪里都是 | `The agent starts a new conversation with Orbit’s record of this one: the messages, and one line per tool call. If the record is long, its earlier parts are summarized.` |

  文案在 web 的 `MOVE_REBUILT` / `MOVE_HANDED_OVER`、OrbitKit 的 `SessionMoveCopy.rebuilt` / `.handedOver`、Android 的 `MoveCopy.REBUILT` / `HANDED_OVER`，Android 的 `MoveCopyParityTest` 核对三端一致。不认识 `handedOver` 的旧客户端不加这一句。
- 有改动时加一句：`Changes made so far stay on branch <branch> in <old workspace>.`；还有没合并的改动时写成 `3 changed files aren't merged into <target> yet. They stay on branch <branch> in <old workspace>.`
- 按钮：`Cancel` / `Move`。

搬完回到原列表，顶部 toast `Moved to <workspace>`；会话从当前列表消失，出现在目标 Workspace 的列表里。

### 5.4 控制面

- `GET /sessions/:id/move-targets`：给 Move 面板用。返回当前 Workspace 的文件夹，以及其他每个 Workspace 能不能搬、不能的原因（文案由服务端给，客户端只渲染），还有这次搬家要不要先释放（`needsEnd`，字段名保留给旧客户端；新客户端只用它决定协调者确认框里那句 Orbit 更新去向）。判断依据（runner 能力、在线状态、运行时）只有服务端齐全。
- `POST /sessions/:id/move`：`{workspaceId?, folderId?}`。
  - 只换文件夹：同一个 Workspace 内，任何非回收站状态都可以，运行中也可以。
  - 换 Workspace：先 `FOR SHARE` 锁目标 Workspace（`deleted_at IS NULL AND enabled`，同 `rebindCoordinator`；锁序 workspace 在 session 之前，`common/lock-order.ts`），再锁会话行，重新检查 5.2 的条件（不满足返回 409 和原因），然后一条 UPDATE 写完：
    - `workspace_id`、`folder_id`；
    - `assigned_runner_id` 改成目标 Workspace 的 runner。派发、续接、web 列表都按这一列找会话，它建好后从来没被改过，这里是第一处；
    - `branch` 保留原名，只在两边的 worktree 设置不同时生成或置空。`sessions.service.ts` 建会话处写着“分支一经确定不再改，因为 runner 可能已经建了检出”，5.5 的“检出认仓库”就是让这条在搬家时依然成立；
    - 清空描述旧检出的列：`base_sha`、`changed_files`、`isolation_status`、`merge_status` 一组、`branch_merged`、`worktree_branch`、`worktree_dirty`、`merge_target(s)`；
    - 账号槽位按 5.1 处理；
    - 交接式的搬家（5.2）：清空 `runtime_session_id`，写 `seed_from_record`。
    - 项目当前的协调会话（`project.coordinator_session_id`）可以搬（2026-11-11，docs/mocks/coordinator-move-workspace）：同一个事务里，会话行写完后再改 `project.coordinator_workspace_id`（project 锁序 40，在 session 之后；0126 的指针守卫此时读到的是新的一对）。`move-targets` 带 `coordinates`（项目 id 和名字）和每个目标的 `startsCoordinator`（对话带不过去时，能不能在那里新开一个 coordinator，走 `POST /projects/:id/coordinator/replace` 带 `workspaceId`）。被换下的旧协调会话就是普通会话，照常能搬，不动项目。
  - 之后：`publishSessionUpdated`；两个 Workspace 都发 `publishWorkspaceChanged`（Workspace 的默认运行时取自它最新的会话，搬家可能改变两边的默认值）；清掉 `RealtimeService` 里这个会话的 owner 缓存（缓存的 `workspaceId` 平时只在会话结束时淘汰）。
  - 新事务登记进 `common/db-write-inventory.ts`。
  - 释放由服务端在 move 里完成（`SessionsService.releaseForMove`）：先把会话、目标 Workspace、文件夹的规则都问一遍，不能搬就直接 409，不动会话；能搬才请求结束、轮询到 `finished_at` 落下（最多 45 秒），再进事务搬。事务里仍按锁住的行重判一遍，中间被新消息唤醒返回 409 `The session is working again. Try again when it’s idle.`。客户端只发一次 move，不再调 `/end`、不轮询。
- `POST /runner/sessions/worktrees-removable`：会话已搬到别的 runner 时，也算这台 runner 上的旧检出可回收。目前只看会话是否关闭，搬走的会话在原机器上的检出会一直留着。回收时分支保留，只删目录；有未提交改动的检出 runner 本来就不删。

### 5.5 Runner（能力 `session-move/v1` 和 `session-handoff/v1`）

1. **检出认仓库**：`setupWorktree` 复用 `worktreesDir()/<sessionId>` 下的旧检出之前，先核对它属于这次任务的仓库（`--git-common-dir`）且 HEAD 是这次的分支。不符就先退役旧检出：在它自己的仓库里 `worktree remove`，分支保留；有未提交改动就整个挪到旁边保存。然后新建检出。现在只看“是不是 git 目录”，同一台机器搬到另一个仓库时，agent 会悄悄继续改旧仓库，合并也会失败。
2. **Claude 对话搬目录**：`ensureClaudeTranscript` 在重建之前加一步：从本会话上次的执行目录（记在 `runs/<id>/meta.json`）的位置，把对话记录原样复制到新目录的位置，并改写 `cwd`（`copyTranscriptForSession` + `copyClaudeConversationDir`）。只认上次的确切目录，不去全盘搜同 id 的文件，和现有注释的立场一致。复制不成再走重建（5.2）。
   从别的 runner 搬回来时，这台机器可能还留着上次离开前的对话记录，缺了在别处的几轮。服务端按最新一条消息由哪台 runner 存入（`run_event.ingested_by_runner_id`）判断，认领时带 `ranElsewhere`；runner 在会话目录里记下它，把旧记录挪到一边，用 Orbit 的记录重建（`session_machine_move_conversation.go`）。最新一条消息就在这台 runner 上的（同一台 runner 内搬家）不带，照常原样接上。
3. **交接**：认领带 `seedFromRecord` 时新开对话、在第一条消息前带上交接、引擎收下后发 `session_handoff`（5.2）。各运行时共用 `session_handoff.go`。
4. 只有声明了 `session-move/v1` 的 runner 才会被列为可搬入的目标；需要交接的会话还要求 `session-handoff/v1`。

### 5.6 客户端要跟着改的地方

- `SessionUpsert` 收到会话更新时沿用行里原来的 `agent`，列表又按 `agent.id` 分组，搬走的会话会在旧 Workspace 里多待到下一次 4 秒刷新。`agentId` 变了就要换成更新里带的 `agent`。
- `FOLDER_CHANGED` 在 Swift 里要有自己的分支去重新加载文件夹。现在没认出的事件只会刷新 Open 列表（`TAG_CHANGED` 就是这样，别的设备改了标签库，这边不会重新加载）。
- 新增的 `Session.folderId` 等字段一律 `decodeIfPresent`，老服务器不返回也能解码。

### 5.7 这一期不做

- Moving code between different workspaces. Switching machines within one workspace is covered by §5.8.
- Kimi、Grok、Antigravity、DeepSeek Harness、Cursor CLI、OpenCode 在同一台 runner 上原样接上（现在用交接）。
- 换 runner 时重建 PI 自己的会话文件（现在用交接）。

### 5.8 Switching machines in the same workspace

The conversation keeps its session ID, workspace and branch name. Both machines must be online, advertise `session-machine-move/v1` and share a Git origin. The runner declares the capability in `X-Orbit-Runner-Capabilities` and the link Hello. The server keeps the old assignment until the new machine confirms the checkout. The old and new machine each have their own time limit, and a switch can outlast its request (see [Time limits](#time-limits)).

1. **Release and push.** Give each attempt a fresh `moveSyncId`. End a held session with `MOVED` and include that ID in the response to the source runner's final `POST /runner/sessions/:id/takeover-leases`. This check runs whether the end arrived through the inbox or a heartbeat. Omit the ID for a cross-workspace move, which also uses `MOVED` but leaves the code behind.
   The runner checkpoints pending work and pushes the actual tip to `refs/orbit/session-move/<publicSessionId>` on origin with an explicit lease. The `/release` (or legacy `/finalize`) body echoes `moveSyncId` and reports `moveSyncRef` and `moveSyncSha` on success or `moveSyncError` on failure. Require the matching successful report. The ordinary `branchSha` can exclude the checkpoint.
2. **Confirm the target.** Send a `fetch` command in the target's heartbeat response. The target fetches into a private ref, verifies the full commit SHA and checks out the branch. A returning session can fast-forward its old checkout. Conflicting commits or pending changes block the switch. The runner records the received tip locally, syncs managed storage and tries to delete the remote ref with a lease on that SHA. A failed cleanup is logged and a later push can replace the leftover ref.
3. **Reassign.** Only accept `fetched` from the selected target for the same attempt, session, ref and SHA. Recheck the session is still released and unchanged under lock before writing the new machine and runner. Pass `moveSyncRef` and `moveSyncSha` on claim/reclaim until the new checkout is recorded. A matching local receipt allows reuse after remote cleanup and keeps the transferred checkpoint in history. Without that receipt the runner must fetch and verify again. It refuses a failed checkout with `SESSION_MOVE_SYNC_FAILED`.

In a team, one of the two may be a member's own runner (docs/team-design.md §6.1). Not open to the team, it pushes and fetches only for its own person, in a session of theirs. The picker lists it with that reason, and the move is refused with the same words. A runner closed or taken back after the press is not sent the command or the `moveSyncId`.

#### What the changes are compared with

The changed files, line counts, commit list and merge state all start from one commit, the session's base. The new machine's own refs can't say which it is: its `main` can be behind the session's start, and its checkout can be on another branch. So the base goes with the code. The old machine reports it as `moveSyncBaseSha` beside `moveSyncSha`. The server keeps it on the attempt (`session_machine_move.base_sha`), sends it with `fetch`, writes it to `session.base_sha` in step 3 and sends it with each claim that carries the pair. The new machine takes it as it is, records it as its own base ref and moves none of its branches.

- **A base is used only if it is an ancestor of the moved commit.** Each runner checks that. Anything else is ignored and does not stop the switch.
- **Without one** (an older runner or server on either side) the new machine works the base out from its own refs, as `resolveBaseSha` does after any restart, or takes the pinned source's commit.
- **It wins over what a machine remembers.** On a return trip the base left there can be older than a merge of `main` made on the other machine. For a pinned session it wins over the pin, which has the same problem.
- **It never passes a commit the session made that `main` lacks.** Without a recorded merge target, a base is worked out from the workspace's checked-out branch. A `develop` can hold some of the session's own commits, and the base then moves up past them. They would be missing from the changed files, from what a merge replays and from the check that the work is in `main`. So the old machine lowers the base it sends to below the first such commit (`belowOwnCommits`), even if its own list had moved past it. `main` is this repository's local `main`, or `master` without one. The old machine does this with a recorded merge target too, because the new machine may not have that branch. If it does, the next step raises the base again.
- **Afterwards it is healed as on any machine** (`freshenBaseSha`): it moves forward when the session's branch shares a later commit with its merge target, or with the workspace's checked-out branch when no target is recorded. In the second case the rule above holds for a switched session. Other people's commits don't hold the base back: after a merge or a rebase of a newer `develop`, only the session's files are listed, whether or not `main` has the rest.
- **Which commits are the session's own** (`ownCommits`): what it arrived with (`refs/orbit/session-move-base/<id>` to `refs/orbit/session-move-received/<id>`), and everything the reflogs of its branch and its checkout show it made or took in. Only what came from a shared branch is someone else's: `main`, `master`, the workspace's checked-out branch or the merge target, local or from `origin`. A helper's branch merged in is the session's work, because nothing else would list it. When the reflog does not say where a commit came from, or no longer reaches back to the start of the branch, the commit counts as the session's. The list can then hold a file too many, but no work goes missing.
- **One case has no exact base.** If `develop` holds a commit of the session below someone else's commit, and the session takes both in, no single commit has the first after it and the second before it. The base stays below both. The other person's files are then listed too, and none of the session's work is missing.

#### The conversation

A switch changes the runner, so §5.2's rule applies with `moveIsHandoff(runtime, false)`. Claude is rebuilt from Orbit's record under the same session id, without a seed. Every other engine (Codex, PI, Kimi, Grok, Antigravity, DeepSeek Harness, Cursor CLI, OpenCode) is handed over: step 3's UPDATE also clears `runtime_session_id` and sets `seed_from_record`, and the target must advertise `session-handoff/v1` or the switch is refused with `Update <runner> to move sessions here`. A refused or failed switch changes neither column.

The branch comes along, so the seed is `{machine, branch}` rather than `{workspace, branch}`, and both the handoff's note and the rebuild's say the branch is checked out here with the uncommitted changes committed on it, and that files git ignores stayed on the other machine. If the session moves to another workspace before that handoff is taken, the code is left behind after all and the seed becomes that workspace's. A handoff still waiting from a workspace move keeps its seed through a switch.

A session can return to a machine it ran on before. The Claude conversation left there lacks the turns since, so the runner marks each switch in the session's run directory and rebuilds instead of resuming it (`session_machine_move_conversation.go`).

#### Heartbeat fields

- Server to runner, `sessionMoveRequests[]` with `{moveSyncId, leaseOwner, action, sessionId, workDir, branch, moveSyncRef?, moveSyncSha?, moveSyncBaseSha?}`. Use the heartbeat's process owner, the same session ID spelling as the claim and that machine's workspace path. Action `fetch` requires `moveSyncRef` and `moveSyncSha`. For an already released source, including a retry after failed confirmation, use action `push` without the pair. The runner checks for remaining edits and checkpoints them before pushing.
- Runner to server, `sessionMoveResults[]` with `{moveSyncId, sessionId, status, moveSyncRef?, moveSyncSha?, moveSyncBaseSha?, moveSyncError?}`. Success is `pushed` or `fetched` with the pair, and `pushed` adds the base when the runner knows it. Failure is `failed` with a reason. Repeat requests until the matching result is accepted, then omit them. Ignore late results for expired attempts.

#### Time limits

| Step | Limit | Why |
|---|---|---|
| Release and push | 45 s from the start (`moveReleaseWaitMs`). The runner's push has 30 s of it. | An Apple client waits 60 s for an answer. |
| Fetch and checkout | 10 min from when the new machine is asked (`moveCheckoutWaitMs`). The runner's fetch has 5 min of it. | The first live switch (2026-12-30) took about 52 s from release to finished checkout: 27 s before the checkout directory appeared and 25 s to fill it. Ten minutes is over ten times that, for a larger repository or a slower disk. |

The request answers when the switch ends, or 45 s after it began if the new machine is still working. The switch then goes on without it. That answer is `409` with `code: MACHINE_SWITCH_RUNNING` and `Still moving to <machine>. The conversation will say whether it moved.` It is not a 2xx, because installed Apple and Android clients draw any 2xx as `Moved from <machine> just now`. They show a 409's own words, in their error color. Web shows this one as information.

The result is in the session: its assigned machine, and the line `Moved from <old> to <new>` or `Couldn't move to <new>`. The server logs why a switch failed.

- **A message or an edit of the session** during the fetch ends the switch at the next poll (250 ms). The session stays on the old machine. A recap written meanwhile does not count as an edit: ending a session asks for one. If its engine is already running, the runner writes the failure line (a `notice` turn), because it numbers the events then.
- **Another switch** is refused with `A machine switch is already in progress.`
- **A server that stops** ends its switches, removes the attempts and writes the failure line. One that is killed cannot. Its attempt lapses within 45 s, because the waiting server renews `expiresAt` in small steps, and the next switch replaces it. The conversation then keeps `Moving to …` without an outcome line.
- **A retry** gets a new `moveSyncId` and pushes again. The new machine reuses the checkout from the earlier attempt. If that attempt is still working there, the retry is refused with `The session is still in use on this machine.`

A missing origin, failed capture, push or fetch, SHA mismatch, or missing confirmation leaves the assignment on the old machine. Its branch remains available. A failed verification leaves the remote ref in place. Return the failure reason to the person switching machines while their request is open.

## 6. 分两期做

1. **第一期：Share + 文件夹。** 迁移 0343（`session_folder` + `session.folder_id`）、文件夹接口、`POST /sessions/:id/move` 只支持换文件夹、新建会话带 `folderId`、`FOLDER_CHANGED`；iOS 的左滑 Share / Move / Delete、Move 面板的文件夹部分、列表里的文件夹行和文件夹页、文件夹管理。只动 apiserver 和 iOS，不碰 runner。
2. **第二期：搬到其他 Workspace。** `move-targets`、move 的换 Workspace 分支、`worktrees-removable` 的调整；runner 的 `session-move/v1`（检出认仓库 + Claude 对话搬目录）；iOS 面板下半、确认框、End and Move。
   - 发布顺序：先部署 runner 和 apiserver，再发 iOS beta。目标 runner 没升级时，面板里那一行是灰的，不会出错。

## 7. Web

规则全部沿用上面几节，文案和 iOS 一字不差（`src/web/src/lib/sessionFolders.ts` 照着 OrbitKit 的 `SessionFolderGrouping`、`SessionFolderCopy`、`SessionMoveCopy`、`SessionWorkspaceMove` 写）。下面只记 web 自己的做法，效果图在 `docs/mocks/session-move-web/01–03`。

- **列表要拉全。** web 的会话列表原本分页（每页 40 条，滚到底再拉）。文件夹在客户端分组，文件夹的数量、状态标记和文件夹页都需要看到里面的每个会话，所以 Workspace 有文件夹时，这个视图一次拉整个列表（不带 `limit`，和原生客户端每次的请求一样）；没有文件夹的 Workspace 照旧分页。
- **文件夹行。** 排在 Pinned 和时间分组上面，行高比会话行矮。标记沿用 web 侧栏里 Workspace 行的做法：有会话在跑时，文件夹图标上是静止的蓝点，只剩后台任务时是呼吸的蓝点；有会话等你时，行尾显示琥珀色数字。iOS 这里用转圈，web 的转圈只给会话行。文件夹图标用靛蓝色（Move 的颜色），和侧栏里灰色的 Workspace 文件夹区分开。
- **文件夹页。** 会话栏原地换成文件夹的列表：‹ 回到 Workspace 的列表，标题是文件夹名，下面一行小字是 Workspace 名，⋯ 里是 Rename… 和 Delete Folder…。右边的对话不动。列表自己的地址（`/workspaces/<id>`、它的 New session）把文件夹记在 `?folder=<id>` 上，浏览器后退和刷新都对。会话的地址不带它（owner 2026-11-25）：复制出去的 `/sessions/<id>` 在哪儿打开都一样，列表停在会话所在的地方——它的文件夹页，定时运行的会话是 Scheduled runs，否则是 Workspace 的列表；从当前页里打开的会话不挪列表，在会话开着时进出文件夹只改控制台自己的状态。旧链接带的 `?folder=` 读一次后从地址上去掉。文件夹页里点 New session，新会话直接建在这个文件夹（新建请求带 `folderId`）。手机上进出文件夹用和打开会话一样的左右滑动。
- **管理。** New Folder… 放在列表顶部的 Open ▾ 菜单最下面，只在显示文件夹的视图里出现；Move 对话框里也有一个。新建和改名都直接在行内输入名字：Enter 保存，Esc 取消，离开输入框时有名字就保存；重名（409）的提示写在输入框下面。鼠标移到文件夹行上，› 换成 ⋯；删除用 web 现有的确认框。手机没有悬停，用文件夹页的 ⋯。
- **Move 的入口。** Open 行鼠标悬停时，Pin、Complete 前面多一个 Move；会话页 ⋯ 菜单里，Move… 在 Complete 或 Move to Open 下面；Completed 行的 ⋯ 菜单里，Move… 在 Move to Open 下面；Trash 没有。手机左滑是 Share · Move · Delete，Share 打开会话页 ⋯ 里的同一个 Share… 对话框。
- **Move 对话框。** 内容同第 4 节。第一组的会话数取 `move-targets` 返回的 `folders[].sessionCount`。搬到其他 Workspace 失败时，弹 web 的错误提示，内容是服务端给的原因。搬走的如果是右边正开着的会话，对话不关，控制台跟着它到新 Workspace 的列表：web 的会话栏本来就显示打开着的会话所在的 Workspace。
- **实时。** `folder.changed` 刷新文件夹和会话列表；会话换文件夹是 `session.updated`，只刷新列表。
- **拖动（web 独有，iOS 没有）。** 桌面上，Workspace 的会话列表里，会话行和项目行（按它的协调会话算）都能拖；触屏不能拖，按住是菜单，横滑是左滑操作。Trash 里的行、跟着协调会话走的项目成员不能拖。规则在 `src/web/src/lib/sessionDrag.ts`。
  - 拖到本 Workspace 的文件夹行上，或文件夹页的标题上（表示 No Folder）：等同 Move 对话框第一组，立即归档，请求和提示与对话框相同。多选的行一起拖，一起归档。
  - 拖到侧栏里另一个 Workspace 的行上：等同 Move 对话框第二组选了这个 Workspace。先读 `move-targets`，服务端说不能去就弹错误提示，内容是它给的原因；能去就弹和对话框相同的确认框，确认后搬到那个 Workspace，不进文件夹（No Folder），提示 `Moved to <Workspace>`。会话自己所在的 Workspace 不接收；多选的行不接收（每个都要单独确认，走 Move…）。
  - 能接收的目标在拖过时用 Move 的靛蓝色高亮，不接收的不亮。
