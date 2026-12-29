# 设计文档：会话列表在上千条 Open 会话下不再卡

状态：v1 · 2026-11-26 · D1 = A1、D2 = 只做 Web、D3 = @tanstack/react-virtual（owner 2026-11-26） · 起因：一个 workspace 的 `GET /sessions?runnerId=…&workspaceId=…&view=open&since=` 返回 `full: true` 共 1348 行，页面明显卡顿
影响面：`src/apiserver`（sessions）、`src/web`（WorkspaceView、BootGate、lib/sessionFolders、lib/sessionProjects）；原生端不在本期（§6 D2）
关联：[list-freshness-design.md](./list-freshness-design.md)（Open 列表的 `since=` 增量与版本）、[session-folders-move-design.md](./session-folders-move-design.md)（文件夹行）、`docs/mocks/session-list-scale/`（架构板）

---

## 1. 问题

两段代价叠在一起，都随 Open 会话数线性增长，而 Open 会话只会越积越多（`lifecycleState = OPEN` 只有手动 Complete 才离开；结束一轮的会话停在 `AWAITING_INPUT`）。

**A · 读得太多。** 一个有文件夹或项目的 workspace 不分页，整读该 workspace 的 Open 列表：

- `WorkspaceView.tsx:3267-3274`：`foldersShown || projectsShown || onFolderPage` 时 `limit: null`；`BootGate.tsx:172-176` 用同一个 key 预热整读。
- 理由写在 `WorkspaceView.tsx:3209-3212`：文件夹行的计数、标记和文件夹页都要它里面的每一个会话；项目行的位置取成员里最新的 `listedAt`（`lib/sessionProjects.ts` `sessionProjectListing`）。分组全在客户端做，所以必须先拿到全部行。
- 增量游标只在内存里（`lib/openListDelta.ts` 的 `held`），每次刷新页面、每个新标签页都是 `since=` 空串 → `full: true` 整包。服务端注释里"几百行约 1.5 MB"，1348 行按比例是数 MB（本期 T4 实测）。
- 已知决定：分页的 Open 读走普通分页、不走 `since=`，因为 `since=` 忽略 `limit`、总回整个范围（wiki「Paged Open lists keep plain read, not since= delta」）。

**C · 画得太多。** 拿到的每一行都进 DOM、每次都重渲染：

- 没有虚拟化：`renderSection`（`WorkspaceView.tsx:10471` 起）把每一行都画成 `SessionListRow`。
- `SessionListRow` 没有 memo；父组件（约 1.4 万行、状态很多）每渲染一次，就为每一行新建菜单数组、`swipe` 对象和 `onOpen` 闭包，1348 行全部重渲染。
- `folderListing` 的 memo（`WorkspaceView.tsx:3880-3905`）依赖 `selectedSession`、`watchingBySession`、`cloneHeardVersion`：每一帧 watch、clone 进度、打开会话的变化，都为全部行重算 `sessionLine` / `statusGlyphMotion`，再重建 `listedSessions` 和时间分组。
- 每次轮询或事件还有全表排序（`:3335`）、`reviewDueAt` 扫描、delta 合并等线性开销。

## 2. 目标

1. 一个 workspace 无论有多少 Open 会话，首屏读和首屏渲染的代价只跟**一页**有关（40 条顶层条目 + 文件夹行 + 项目行）。
2. 滚到多深，DOM 里的会话行数都只是**视口附近**那几十行；一帧 watch/clone 进度只重算看得见的行。
3. 列表长什么样不变：文件夹行的计数和标记、项目行的位置和第二行、Pinned / 时间分组、拖动归档、滑动操作、方向键、Move 对话框，都与今天逐条一致。

不做：Open 会话自动离开 Open（产品决定，另议）；原生端改读法（§6 D2）。

## 3. A：服务端按顶层条目分页

### 3.1 今天 vs 新

| | 今天 | 新 |
|---|---|---|
| 读 | `GET /sessions?view=open&workspaceId=…`（整读，`since=` 增量） | `GET /sessions/listing?workspaceId=…&view=open[&folderId=…]&limit=40[&after=…]` |
| 文件夹行 | 客户端把会话按 `folderId` 分组后数 | 服务端回 `folders[]`：每个文件夹的行数、needsYou、running、jobs |
| 项目行 | 客户端按 `projectMembership` 把成员收成一行，取最新成员定位 | 服务端回一条 `kind: 'project'` 条目，带协调者行和定位时间；成员不在列表里 |
| 文件夹页 | 从整读里筛 `folderId` | 同一个读带 `folderId`，同样分页 |
| 新鲜度 | `since=` 增量 | 普通分页读 + 版本 ETag（304），与现在无文件夹的分页 workspace 一样 |

### 3.2 读法

```
GET /sessions/listing?workspaceId=<id>&view=open|completed[&folderId=<id>][&limit=40][&after=<entry cursor>]
→ {
    folders: Array<{ folderId, rowCount, needsYou, running, jobs }>,   // 只在首页（无 after）且无 folderId 时给
    entries: Array<
      | { kind: 'session', session: SessionListItem }
      | { kind: 'project', projectId, placedAt, spokeAt, memberCount, running, jobs, coordinator: SessionListItem | null }
    >,
    next: string | null,     // 下一页的 after；null = 到底了
    restarted?: true,        // 只在 after 失效时给：这是重新开始的首页，客户端丢掉已有的页、换成它
  }
```

规则逐条照搬 `sessionProjectListing` / `sessionFolderListing` 今天在客户端做的事，由一份共享夹具（`contracts/session-listing.fixtures.json`）钉住，服务端 pg spec 和 web 单测都读它：

- **谁是顶层条目**：不在本 workspace 某个现存文件夹里的会话；被项目行"收走"的会话（项目的协调者在本 workspace 运行，或项目没有协调者）不单列，由项目条目代替。协调者在别的 workspace 的成员照旧是自己的行，带项目标记。
- **项目条目的文件夹**：协调者的 `folderId`；在文件夹页里只列 `folderId` 命中的条目。
- **顺序**：与今天 web 画出来的一致。Open 按 `sessionTimeSections`（attention 开）的分区排：Pinned（0）、Needs you（1）、Working（2）、其余（3），分区号写进游标；分区内按 `compareListed`：`COALESCE(listed_at, created_at) DESC, created_at DESC, id`。会话的分区由它的列表行决定，规则照搬 `sessionGrouping.ts` 的 `sessionNeedsOwner`（`pendingApprovals > 0`，或失败且没有 `retryAt`）和 `sessionIsWorking`（有 session facts 时 phase 为 RUNNING / PENDING，否则看 legacy status；或失败但有 `retryAt`）；项目条目在它收走的成员有 `pendingApprovals` 时进 Needs you，`running` 为真时进 Working。这样第一页就包含 web 画在日期分组之上的所有行，不管它们多久以前被列出（T4 在 1,500 条的种子上测出：只按 Pinned + listedAt 分页时，740 条 Working 行里有 21 条要等到它们那一页加载才出现在顶部）。项目条目的 `placedAt` 取它收走的成员里最大的 `listedAt`（无则 `createdAt`），Pinned 跟协调者。Completed 没有 Pinned，且照 `sessionProjectListing` 按"有没有会话被项目收走"切换：一个都没有时保持 `GET /sessions?view=completed` 的顺序（`COALESCE(completed_at, archived_at) DESC, created_at DESC`），有一个就全部按 `listedAt ?? createdAt` 排。
- **游标与重新开始**：`next` 记着写它时用的是哪种顺序。两页之间顺序切换了（Completed 在收走与否之间变化），旧的 `after` 不再能定位，回答就是新顺序的首页，带 `restarted: true` 和首页才有的 `folders`（无 `folderId` 时）；客户端此时丢掉已有的页、换成这一页，不往后追加。正常的下一页没有 `restarted`。
- **文件夹计数**：一个文件夹的行数（项目算一行）；needsYou / running / jobs 复用 `workspaceSessionCounts`（`sessions.service.ts:4110`）已有的判定，按 `folder_id` 再分一层，所以文件夹行、侧栏 workspace 行和行上的图标不会说两样话。
- **项目条目的活动**：`running` / `jobs` 表示它收走的成员里有没有在跑、有没有后台作业在动，判定同文件夹计数（`workspaceSessionCounts`）。客户端不再持有这些成员，项目行的转圈和呼吸点只能由服务端给（T2 发现，owner 2026-11-26 定为本期补上）。
- **范围外不动**：Trash、按标签筛或按标签分组时列表是平的，继续走今天的 `GET /sessions` 分页读，不进这个新读。

项目行要的其余内容（等你的成员、跨 workspace 的会话数）今天已经由 `GET /sessions/project-placement`（`useSessionProjectData`）一次读回，不变。

### 3.3 新鲜度

- 首页和每一页都是普通 GET，带版本 ETag；版本没动回 304，不构建（`open-list-version.ts` 现有机制，scope 加上 `folderId` 和本 workspace 有哪些文件夹：新建一个空文件夹不动版本，却是一行）。
- 流在线时只在 `sessions.list_changed` 提示或 60 s 兜底读时重读已加载的页（wiki「Web reads only on sessions.list_changed hint or 60s fallback」），断流走现有退避。
- 乐观编辑（置顶、改名、移动、Complete）照旧改缓存，随后的读纠正。移动到文件夹后，该会话从顶层页消失、文件夹行计数 +1：乐观改两处，读回为准。

### 3.4 构建：一个状态只建一次

一次读（`SessionsService.sessionListing`）由三部分组成，前两部分跟文件夹、页、limit 无关：

1. **`listingScope`。** 整个 workspace 视图的会话（窄列，无 LIMIT）、每个会话的列表行事实（Open / All）、项目的协调者、等 owner 决定的事。
2. **`listingTallies`。** 文件夹计数和项目活动。只有要用的读才建：首页有文件夹行，或视图里有项目的会话。没有项目时，单读一个文件夹或（没有 `restarted` 的）下一页都不建。
3. **切页。** 用前两步的结果在内存里排序、按 `folderId` / `after` / `limit` 切出一页，只为这一页的会话和协调者建整行（`listRows`）。

前两部分各由同一状态下的所有读共享（`sharedBuild`，与平的 Open 列表同一套）：在途时到的读等它，建完后 5 秒（`OPEN_LIST_BUILD_KEEP_MS`）内的读直接用它，失败的构建不留。同一状态下读列表和几个打开的文件夹，每部分至多建一次，先到后到都一样。

- **键**：owner、数据版本、workspace、视图、token 的 `confinedTo`、文件夹的 id 和名字。文件夹单列，是因为新建、改名都不动版本；名字在键里，是因为文件夹行按名字排。版本先于构建读出，所以共享的结果只会比读者要的版本新，不会旧。
- **共享的部分只读**：发给读者的每个对象都是第三步为它新建的，因为响应拦截器会原地改写 id。
- **owner 决定每次构建只读一次，只读这个视图能显示的会话**：scope 的会话加上它们项目的协调者（`readOwnerDecisionSignals`）。行事实、计数（照旧去掉 `START_REQUEST`）和这一页的整行都按会话 id 从中取。以前一次首页读跑三遍（scope、整个账号、这一页），在下面的数据上占 120 条语句里的 92 条。整个账号那一遍还对账号里每个已收尾但未关闭的项目各读一遍，不管它在哪个 workspace。Completed 的行不分区，所以 scope 里不读：计数和每一页各读自己的，同以前。
- **长 id 列表不逐条绑定**：超过 256 个会话时，各决定查询不再把全部 id 交给 Prisma，而是读 owner 的候选行并先在内存里丢掉范围外的行，再做按项目、确认或证据卡展开的工作。范围外已收尾项目的逐项目语句因此仍然不花；256 个以内照旧在 SQL 里缩小行集。每种决定仍由原有 reader 读出，不依赖另一份“哪些会话可能有决定”的清单。项目外任务的证据卡是例外：它的候选行带着 `evidence` 和 `translation` JSON，全读再丢太贵。长列表先用一条扁平的原始语句只读任务 id 和卡片落在哪个会话（`tasksWithCardIn`），在内存里留下范围内的任务，再用原有的窄读只读这些任务；一个都没有时不读第二次。两条语句之间卡片可能换会话，所以第二次读完再按实际落点核对一次，不会报给没问到的会话。落点规则在 SQL 里和 `ownerEvidenceCard` 各写了一遍，由 `evidence-review-outside-projects.pg.spec.ts` 对照整个账号的读法钉住。
- **已知限制**：列表行还有四处变化不推动版本。
  - **证据审阅的时限。** 行从派发会话收到审阅 turn 的时刻（`delivered_at`）起数 30 分钟，版本从这个 turn 入队的时刻（`review_turn_at`）起数。turn 在收件箱里等过，版本就动早了，到真正轮到 owner 时不再动：派发会话的行晚显示这条等 owner 决定的证据。
  - **`project_criterion_confirmation`。** 一条验收标准被确认，或确认被撤回，决定项目是否看起来已完成：协调者的行晚显示（或晚撤下）"Record as done…"。
  - **`project_landing_policy` 的 `confirmed_at`。** 落地策略被确认后，还没落地的工作算"欠着落地"：协调者的行晚撤下"Record as done…"。
  - **`session_guest`。** 邀请的人加入或被移除：行上的访客图标晚变。

  只有它们变了时，不带 ETag 的读最多晚 5 秒（共享结果的保留时间）；带 ETag 的读一直得到 304，直到版本因为别的事动了，包括在线 runner 的一次心跳（约 30 秒一次）；没有 runner 在线时可以远不止 5 秒。拿到旧结果的读者同时拿到这个版本的 ETag，所以它也属于后一种。平的 Open 列表同样如此。
- **带 `scopes` 的提示流**：平的 Open 列表用 `since=` 读，提示流（`realtime/open-list-hints.ts`）只点名动了的 workspace。一行的内容来自另一个 workspace 的会话时，客户端只要去读，`since=` 读就能读对，但它要先被告知。
  - **证据卡随派发会话进出回收站。** 会告知：派发会话在回收站里时，它和任务的 run 是一对（规则 6），派发会话每次移入或移出都点名 run 所在的 workspace。run 已释放时没有这一对，不告知。
  - **`runningOverLimit` 和 `slotWait` 的数字。** 它们数的是同一台 runner 上的其他会话。那个会话在另一个 workspace 时，它开始或结束只点名它自己的 workspace，不告知这一行所在的 workspace（除非那里正好有 PENDING 行，规则 4）。后台作业或 SubAgent 占的 slot 变了时，最多 15 秒后有一次不带 `scopes` 的提示。

  不告知的两种，这一行会晚变，直到下一次点名它的 workspace 或不带 `scopes` 的提示；行自己的下一次写（比如 turn 往前走、拿到 slot）就会点名。没有为它们给每秒一次的语句加规则：这样的行很少，状态也短。不要 `scopes` 的流每次都会被告知。

主线程 CPU（2026-12-28，`session-listing-cpu.pg.e2e.ts`，本地库、造的数据；同一棵树，改前只把 owner 决定的三个 reader 换回 9a5a9e0b56 的版本，两边用同一份 benchmark 和确定性数据交替跑，除特别注明单次对照的表外，各 20 轮取中位数，再取三次的中位数）。机器当时很忙，绝对值偏高，看比例和语句条数。

一个 workspace，8 个文件夹、6 个有协调者的项目，"提示一轮" = 列表加 8 个文件夹同时到：

| Open 会话 | 读 | 改前 | 改后 |
|---|---|---|---|
| 1300 | 列表 | 30.1 ms，58 条语句 | 25.6 ms，57 条 |
| 1300 | 提示一轮 | 75 ms，142 条 | 72.7 ms，141 条 |
| 3000 | 列表 | 46.1 ms，58 条 | 34.6 ms，57 条 |
| 3000 | 提示一轮 | 91.6 ms，145 条 | 76.4 ms，144 条 |

列表降幅为 15% / 25%，整 scope 的 owner 决定读从 11.3 / 19.0 ms 降到 5.5 / 6.4 ms；各轮的列表、文件夹、分页和视图响应 digest 都逐一相同。"提示一轮"是一次提示的最好情况，不是平常情况：web 同时最多发 4 个这类读（`useControlPlane.tsx` 的 `FETCH_CONCURRENCY`），原地打开的文件夹最多每 10 秒随提示重读一次（`OPEN_FOLDERS_MIN_INTERVAL_MS`），所以多数提示只读列表，省的是"列表"那一行。

上表是证据卡改读法之前测的（9e7307cf8d）：那时长列表把账号里每个未收尾的项目外证据任务连同 JSON 读进主线程，再在内存里过滤，这类任务一多就比改前还贵。现在的读法（先 id，后范围内的 JSON）与前两版在同一进程里逐轮交替对照（2026-12-29，一次列表，每块各 20 轮取中位数，再取五块的中位数；证据任务都在另一个 workspace，各带约 8 KB JSON）：

| 会话 | 其他 workspace 的证据任务 | 改前（5b45c6e096） | 9e7307cf8d | 现在 |
|---|---|---|---|---|
| 1300 | 0 | 28.7 ms，58 条语句 | 23.1 ms，57 条 | 22.5 ms，54 条 |
| 1300 | 500 | 27.2 ms，58 条 | 33.6 ms，57 条 | 21.3 ms，54 条 |
| 1300 | 1000 | 26.7 ms，58 条 | 46.8 ms，57 条 | 22.1 ms，54 条 |
| 270 | 0 | 17.2 ms，57 条 | 15.6 ms，56 条 | 15.4 ms，53 条 |
| 270 | 500 | 17.6 ms，57 条 | 27.8 ms，56 条 | 15.9 ms，53 条 |

25 块里每一块都是现在的读法最低，三个版本的响应 digest 在每个场景都相同。代价不再随范围外的任务数增长：那条原始语句每个任务只带回两个 id。范围内的证据任务仍要读 JSON，因为判断卡片能不能决定要看证据引用的标准。

另一个 workspace，有文件夹、没有项目、300 个 Open 会话，每次读都不与别的读共享；同账号的其他 workspace 里有若干已收尾但未关闭的项目：

| 其他 workspace 的已收尾项目 | 读 | 改前 | 改后 |
|---|---|---|---|
| 0 | 一个文件夹 | 12.7 ms，33 条语句 | 10.7 ms，32 条 |
| 0 | 下一页 | 14.7 ms，33 条 | 13.6 ms，32 条 |
| 0 | 一个文件夹，Completed | 11.1 ms，32 条 | 11.1 ms，32 条 |
| 0 | 列表 | 17.3 ms，44 条 | 15.8 ms，43 条 |
| 60 | 一个文件夹 | 12.9 ms，33 条 | 10.8 ms，32 条 |
| 60 | 下一页 | 15 ms，33 条 | 13.3 ms，32 条 |
| 60 | 一个文件夹，Completed | 10.7 ms，32 条 | 10.2 ms，32 条 |
| 60 | 列表 | 17.5 ms，44 条 | 15.2 ms，43 条 |

0 个项目的四行各 20 轮，60 个项目的四行各 60 轮，都是新旧交替三次取中位数，响应 digest 也相同；范围外项目的逐项目语句没有回到这些读里。

把同样的已收尾项目放在正在读取的 workspace 里，列表每次仍是不共享的新构建：

| 本 workspace 的已收尾项目 | 改前 | 改后 |
|---|---|---|
| 0 | 19.8 ms，44 条语句 | 16.2 ms，43 条 |
| 5 | 46.8 ms，213 条 | 37 ms，212 条 |
| 60 | 246.1 ms，1918 条 | 217 ms，1917 条 |

这张表只有一对运行，不用来主张降幅；本次修改对本 workspace 内已收尾项目的代价没有实质改变。可复现的是每个项目约 3 ms 和 31 条语句的额外构建成本；本次只测量这个已知代价，没有改它。

最早的 CPU profile 把主要代价归于语句条数（Prisma 编译和解析、pg 收发），但后续对照说明这不是全部：3000 个会话时语句从 120 条减到 58 条，列表 CPU 却只从 51 ms 降到 47 ms（8%）。剩余的大头是八条语句各自绑定全部会话 id，所以长列表改为在内存里过滤。把 id 改成一个 `uuid[]` 参数的读法没有测过。

## 4. C：只画看得见的行

1. **虚拟化会话列**：把 folder 行、各分组标题和会话/项目行展平成一条带类型的列表，交给一个窗口化渲染器，只挂载视口上下各约一屏的行。分组标题照旧是行，不另做 sticky 层。
2. **每帧只算挂载的行**：`sessionLine`、`statusGlyphMotion`、菜单、滑动按钮从 `folderListing` 的 memo 挪到行组件里，只在行挂载时计算；`SessionListRow` 改成按 id 稳定的 props + `memo`，菜单只在打开时构建。`folderListing` 的 memo 不再依赖 `selectedSession` / `watchingBySession` / `cloneHeardVersion`。
3. **行为保持**：方向键选中屏外的行时先 `scrollToIndex` 再聚焦；"接近底部加载下一页"改成看虚拟列表的最后一个可见索引；拖动会话到文件夹行照旧（文件夹行在列表最上面，拖动时自动滚到顶）；手机滑动和长按在行组件内不变；切 workspace / 视图回到顶部，返回列表恢复滚动位置。
4. **已知取舍**：浏览器自带的页内查找（⌘F）找不到没挂载的行；列表已有自己的搜索（⌘K 面板 / 文件夹内搜索），接受。

## 5. 落地（按依赖排）

| # | 内容 | 依赖 | 证据 |
|---|---|---|---|
| T1 | 服务端 `GET /sessions/listing`：顶层条目分页、项目条目、文件夹计数、版本 ETag；共享夹具；登记到路由/公开 id/写入等普查；`docs/api-reference.md` | — | 夹具驱动的 pg spec；1500 会话种子下首页构建耗时与字节数 |
| T2 | Web 改读 `listing`：WorkspaceView 与 BootGate 的整读换成分页条目，文件夹行用服务端计数，项目行用项目条目 + placement；文件夹页同读带 `folderId` | T1、T3（与 T3 同改 WorkspaceView 的列表区段，排在它之后免冲突） | 夹具驱动的单测；Vitest 全量；Playwright 文件夹/项目/拖动/方向键 |
| T3 | Web 虚拟化 + 每帧只算挂载行（§4） | —（与 T1 并行） | Vitest 全量；Playwright 方向键、拖动、滑动、加载更多 |
| T4 | 端到端测量：1500 Open 会话（含文件夹和项目）的种子，改前/改后：首读字节、首屏可交互时间、一帧 watch 的提交耗时、DOM 行数 | T2、T3 | 测量脚本 + 数字表 |

## 6. 决定（owner 2026-11-26：D1 = A1，D2 = 只做 Web，D3 = @tanstack/react-virtual）

**D1 · A 的形状**
- **方案 A1（推荐）**：服务端按顶层条目分页（§3）。首读、首屏只跟一页有关，与总量无关；代价是把"谁是顶层条目、项目行怎么定位"这套规则搬到服务端，用共享夹具保证两边一致。
- 方案 A2：保留客户端分组，服务端加一个精简索引读（每会话只带分组要用的约 15 个字段），整行按可见窗口按 id 取。规则不搬，但仍是 O(N) 的索引（1348 行估计 200–400 KB），且要维护索引和整行两层缓存。

**D2 · 原生端**
- **只做 Web（推荐）**：iOS/macOS/Android 的列表本来就懒渲染（SwiftUI List / LazyColumn），整读只在启动时一次，之后走 `since=` 增量常驻内存，卡顿主要在 Web。新读是加出来的，原生端以后要用随时接。
- 三端一起：三端行为与读法一致，但本期工作量约翻三倍。

**D3 · 虚拟化实现**
- **`@tanstack/react-virtual`（推荐）**：无样式、约 5 KB，动态行高靠 `measureElement`，与已在用的 `@tanstack/react-query` 同一家。
- CSS `content-visibility: auto`：零依赖，省布局和绘制，但 React 仍为每一行建元素，渲染代价不降。
