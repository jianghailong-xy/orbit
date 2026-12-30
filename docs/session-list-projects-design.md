# 会话列表里的项目条目：一个项目合成一个条目

状态：已定稿（2026-10-04），按项目「会话列表：一个项目合成一个条目」分任务落地。修订：10-05 点条目改为进项目会话页；10-17 条目在别的 Workspace 里，方向键跨过、默认打开不挑它（§4.3、§4.4）；10-27 项目会话页的落地合成一行 Landings 与这个项目的 Landings 窗口，合入行也挪进窗口（集成线契约修订 28；§2、§3.2、§3.4、§5）；11-07 项目条目只放在 coordinator 所在的 Workspace，别处的成员会话照普通会话显示、带进度小标签（取代 10-04 的跨 Workspace 条目和 10-17 的跨过规则），做完的项目条目可以 Complete，会话行的 “You:” 只指你自己（§3.5、§3.6、§4.2、§4.3、§4.4、§6、§9，效果图 `docs/mocks/project-rows-by-workspace/`）；11-19 项目条目加 Pause / Resume：`/projects/sidebar` 带暂停字段，第 2 行加 2a「到了每日上限」和 2b「你暂停的」，右滑第一格按项目状态放 Pause / Resume / Complete、全滑不触发任何操作，长按加 Pause / Resume，三个提示条（§3.3、§3.4、§4.2、§4.3、§6、§9，owner 11-19 定稿的效果图 `docs/mocks/project-row-swipe/02-pause-resume.png`，源文件 `02-pause-resume.html`，之前的滑动分析 `board.png`）。效果图在 `docs/mocks/session-list-projects/`：`01-web` 是真实 Web 控制台截图，新加的部分用控制台自己的样式画进页面；`02-ios` 是 iPhone 版式，照 `AgentSessionRow.compactRow` 画。
本文是执行会话的契约：写代码前读它；实现与本文冲突时，先说清楚再改，别悄悄偏离。

## 1. 为什么

一个项目跑起来，会话列表里就混进它的 coordinator、一串执行任务的会话、判断会话和 @ 任务的对话，按时间和普通会话搅在一起；你真正要找的 coordinator 被挤在中间。项目的主要交互是和 coordinator 对话，执行会话很少需要你直接进去。

所以：一个项目在会话列表里只占一行。这一行就是 coordinator 那一行，再带上项目进度；成员会话收在它后面，列表里不展开。

不做成“系统文件夹”：项目归属是推导出来的（会话 → 任务 → 项目），文件夹是用户手动归类，两者会抢 `folderId` 这一个槽；项目跨 Workspace（coordinator 在 `coordinatorWorkspaceId`，执行会话落在各任务 assignee 的 Workspace），文件夹只属于一个 Workspace。文件夹的列表规则仍是这里的先例（`docs/session-folders-move-design.md` §3.3、§7）。

## 2. 哪些会话算项目的成员

| role | 怎么认 |
|---|---|
| `COORDINATOR` | `project.coordinator_session_id = s.id` |
| `LANDING`（平台驱动的落地会话；集成线契约修订 12 §2.9，对实现的要求，落地会话迁移之前没有这种会话） | `s.kind = 'LANDING'` 且 `project_landing.session_id = s.id`；项目取落地主体的 `project_id` |
| `TASK` | `s.task_id → task.project_id` |
| `CONTEXT`（@ 任务发起的对话） | `s.context_task_id → task.project_id` |
| `JUDGMENT`（coordinator 的一次性判断会话） | `project_coordinator_wake.session_id`，`status = 'SESSION_OPENED'` |

- **不再通过 `root_session_id` 继承项目（owner 2026-12-08）**：原表格中的 `CHILD` 角色已移除。由项目会话（含 coordinator）通过 `session_create` 创建的新会话不属于原项目，保留为普通顶层会话，不进入原项目右侧栏，也不随已完成项目的批量 Complete 一起归档。类型定义里暂保留 `'CHILD'` 以兼容老服务端。

- 一个会话同时命中多条时按表格顺序取第一条（正常不会发生：coordinator 不执行任务，`task_id` 和 `context_task_id` 有 CHECK 互斥）。
- 被 `/coordinator/replace` 换掉的旧 coordinator 认不回来（项目不再指向它），它留在 Completed 里平铺。本期不处理。
- `LANDING`（修订 12，对实现的要求）的 `AWAITING_INPUT` 只表示容器未结案，不表示等用户回复；实时状态读 `landing` 视图。它的 `root_session_id` 为 NULL，不会以 `CHILD` 归属任何项目。平铺的列表（§3.2）默认不返回它；`GET /sessions?projectId=` 带 `includeLanding=1` 时才以 `LANDING` 角色返回，项目会话页拿它画这个项目的 Landings 窗口（页上只有一行 Landings，集成线契约修订 28）。项目条目与项目会话页的会话数、running 数、状态点都不计 `LANDING`。

## 3. 服务端

### 3.1 `projectMembership`

会话列表（`GET /sessions`）、会话详情（`GET /sessions/:id`）和 `session.updated` 推送的会话摘要（`buildSessionSummary`）都加（落地会话不发 `session.updated`，见 §3.4）：

```jsonc
"projectMembership": {              // 不属于任何项目时为 null
  "projectId": "…",
  "projectTitle": "后台作业生命周期",
  "projectStatus": "OPEN",          // OPEN | DONE | CANCELLED
  "role": "COORDINATOR"             // COORDINATOR | TASK | CONTEXT | JUDGMENT | CHILD；修订 12 起加 LANDING（只在 includeLanding=1 的 projectId 读口出现）
}
```

- **不改现有 `projectId` / `projectTitle`。** 它们的含义是“这个会话协调哪个项目”，只给 coordinator；Coordinator 标、会话里的卡片、iOS 的 `coordinatorPulses`、Back to project 都在读。
- 嵌套的 `projectId` 已在 `PUBLIC_ID_FIELDS` 里（`src/shared/src/codec.ts`），拦截器按字段名改写、不看层级，所以 codec 不用改。
- 成员关系写成**一段 SQL**，三处共用，免得列表、详情、推送算出来不一样。列表查询已经 `LEFT JOIN task t`、`LEFT JOIN project cp`（`sessions.service.ts` 的 `listRows`），在此基础上补 `context_task_id` 的任务、判断会话的 wake 和根会话。集成线契约修订 12（对实现的要求）：`sessions/session-project-membership.ts` 的 `directProjectMembershipSql` 与 `projectMembershipCandidatesSql` 两处都加落地主体的分支，否则 `projectId` 读口收不到落地会话。
- **集成线契约修订 12（§2.9、附录 B）取代本条原来的「本期不加列、不做迁移」（修订前第 45 行）。** 落地会话增加 `session.kind` 判别列（线上字段叫 `sessionKind`，不叫 `kind`：web 的列表条目写 `{ ...session, kind: 'session' }`）及落地主体、作业记录的存储；选型和迁移约束以该契约为准。项目分组本身仍不加列。

### 3.2 按项目列会话

`GET /sessions?projectId=<id>&view=<open|completed>`：这个项目在**所有 Workspace** 里属于调用者的成员会话（含 coordinator），行的形状和排序与列表相同。别人的项目返回空列表。项目会话页用它。

集成线契约修订 12（§2.9 LS6，对实现的要求）：平铺的 `GET /sessions`（不带 `projectId` 的各 view）、`GET /sessions/compact`、`GET /sessions/search`、`GET /sessions/counts`，以及 agent 工具 `session_list`、`session_search`，默认排除落地会话；`GET /sessions?projectId=` 只在带 `includeLanding=1` 时把该项目的落地会话以 `LANDING` 角色返回，项目会话页带上它。直接链接的 `GET /sessions/:id`、`session_get` 不受列表排除规则影响。

`includeLanding=1` 读回的 `LANDING` 行另带可选的 `landing` 摘要：`{ subject: 'TASK' | 'PROMOTION', state: 'IN_FLIGHT' | 'AWAITING_DECISION' | 'SETTLED', settledAs, settledAt }`（`settledAs` 只在 `SETTLED` 时有值）。`AWAITING_DECISION` 指段里有 OPEN 的集成类待办，或候选为 `BLOCKED`；`SETTLED` 的行在 `view=completed` 里。分组在客户端（集成线契约修订 28，owner 2026-10-27，取代 10-19 定的 24 小时窗口与折叠）：项目会话页只有一行 Landings，整行打开这个项目的 Landings 窗口；窗口列出全部落地会话，没结的（在途的与等决定的）在最下面，结了的按天分组、全部保留、不折叠；合入 main 的那一轮与 `promotions/merged` 的回执按 `landingSessionId` 合成一行 `Merged into main`。

### 3.3 `/projects/sidebar` 补进度数字

每个项目加 `taskCounts: { done, failed, total }`，取自触发器维护的 `project_task_status_count`：`done` 是 DONE，`failed` 是 FAILED，`total` 是除 CANCELLED 外的全部。`buckets.running`、`attention`、`coordinatorActivity` 已经有了。

**暂停字段（11-19）**：每个项目再加

- `pausedAt`（ISO 或 null）、`pausedReason`（`OWNER` | `LEGACY_AUTOMATIC_OFF` | null），取自项目行：`POST /projects/:id/pause` 写的暂停，或旧客户端的 Automatic 开关关掉时写的暂停；`POST /projects/:id/resume` 解除。
- `fuse: { paused, episodeId, observed, limit }`，取自这个项目还开着的 `project_fuse_episode`（每日花费上限触发的暂停，`docs/project-coordinator-status-contract.md` 的 `coordination.fuse`），`POST /projects/:id/fuse/:episodeId/resume` 解除。`observed` / `limit` 是触发时的读数，行上写 `<observed>/<limit> today`；没在暂停时是 `{ paused: false, episodeId: null, observed: null, limit: null }`，字段永远在。`episodeId` 和其余 id 一样以公开编码发出。

整页的 fuse 只读一条语句（`readOpenFuseEpisodes`，`project_id = ANY(...) AND resumed_at IS NULL`），不按项目逐个查：这个端点每个标签页 15 秒轮询一次（`project-sidebar-pause.spec.ts` 钉着语句数不随项目数增长）。三端的模型都把这几个字段当可选：旧服务端不给时就是没在暂停。

### 3.4 实时

不加新事件（集成线契约修订 12 确认这一条对落地会话同样成立）。客户端：

- 成员会话的 `session.updated` 本来就实时，条目上的状态点、第 2 行的话跟着它变。
- 落地会话（修订 12，对实现的要求）不发 `session.created` / `session.updated`，也不新增 `landing.updated`：它不进条目的状态点，项目会话页的 Landings 行与 Landings 窗口随页面轮询刷新，落地会话页按集成线契约 §2.7a 的节奏轮询。旧客户端因此收不到落地会话行，也不会为它弹「Session failed」通知。
- 进度数字（`taskCounts`、`buckets.running`）和 coordinator 处理中的例外来自 `/projects/sidebar`：照旧 15 秒轮询，另外收到成员会话的 `session.updated` 时去抖（约 2 秒）顺手刷新一次。
- 暂停与恢复（11-19）：`/pause`、`/resume` 本来就发 `project.changed`；花费上限触发暂停和 `/fuse/:episodeId/resume` 现在也发，于是别的标签页和设备随它刷新 `/projects/sidebar`。按下 Pause / Resume 的那一端自己立刻刷新，不等事件。
- 把两端都没处理的 `project.changed` 接上：Web 的 `groupsFor` 现在只刷会话，Swift 的 `ControlEventType` 把它解成 `.unknown`；收到时刷新项目摘要。

### 3.5 `lastUserFrom`（owner 11-07）

`lastUserText` 是「发进会话、还没回的那条消息」，不分是谁发的：owner 自己发的，和别的会话用 `session_send` / `project_send` 发来的，都记在这里。coordinator 收到的多是执行会话的汇报，于是项目条目第 2 行（§4.2 第 6 种）常写着 owner 没说过的 `You: …`。

- 会话列表行（`GET /sessions` 各口子）、详情（`GET /sessions/:id`）和 `session.updated` 推送的摘要（`buildSessionSummary`）都加 `lastUserFrom: { sessionId, title } | null`：`lastUserText` 来自别的会话时，记下发送会话的 id 和那一刻的标题；owner 发的为 `null`。和 `lastUserText` 在同一处写、同一处清。
- 写 `lastUserText` 的几处（`sessions.service.ts` 里带 `senderSessionId` 的那几处）同时写它；发送方的记法与对话里「From <会话名>」卡片（`sessionMessage`）同源，不从正文猜。
- 客户端：有 `lastUserFrom` 时，行上写 `<title>: <消息>`；没有时照旧 `You: <消息>`（§6）。老服务器不给这个字段，照旧。发送会话的标题为空或全是空白时写 `Untitled session: <消息>`，和对话里 From 卡片对没有标题的会话的叫法同一句（web `SESSION_MESSAGE_UNTITLED`、OrbitKit `SessionMessageCard.untitled`、Android `TaskDetailCopy.untitledSession`；coordinator 11-07）：`You:` 只在 `lastUserFrom` 为 null 时用。

**Orbit 开的会话的第一条**（owner 2026-11-11，效果图 `docs/mocks/orbit-turn-cards/`）：`prompt_by_orbit` 为真的会话（任务执行会话除外，它有任务卡片）的开场轮次，回显带 `sessionOpening`（`SessionOpeningCard`），按指向它的那一行判别种类，不从简报正文猜：项目的 `coordinator_session_id` → COORDINATOR；`project_coordinator_wake.session_id` → JUDGMENT（事实是任务的就指任务，否则指项目）；`task_list.owner_session_id` → DISPATCH；`task_comment_mention_delivery.target_session_id` → MENTION（带 owner 那条评论原文）；都对不上 → OTHER。客户端画成整宽的灰色一行 `Orbit started this session …`（目标是链接），简报默认折起（`Show brief` / `Hide brief`），不再是 owner 的气泡。

**Orbit 消息重发后的卡片**：Orbit 的消息投递失败后以 `auto-retry:orbit:` 重发时，键里写明被重发的那一轮（自动重发 `auto-retry:orbit:from:<turnId>:<nonce>`，失败卡片的 Retry 原本就是 `auto-retry:orbit:retry-message:<turnId>`），读卡片和 `lastUserFromOrbit` 时沿着它找到原来那一轮、读原来的卡片，所以重发的那条和原来画得一样。

**Orbit 自己发进会话的消息**（owner 11-07 拍板，问题 34tGg4je5fQXFyKY4m4AU：「改：写 Orbit: 加那条通知的一句话」）。`lastUserFrom` 只记别的会话；平台自己写进会话的消息过去记的发送方是空，行上写成 `You: From Orbit · project … has a revision of completion evidence…`，coordinator 处理通知的那几分钟最常见。

- 来源：三处读口同时带 `lastUserFromOrbit: { coordinatorDelivery: <卡片> | null } | null`（迁移 0491，`session.last_user_from_orbit`），与 `lastUserText`、`lastUserFrom` 同处写、同处清（`pendingMessageColumns`）；不是 Orbit 写的为 `null`，老客户端不认这个字段，照旧写 `You:`。`lastUserFrom` 不变，一条消息只有一个发送方：别的会话发的，不管它的 key 选了什么，都是那个会话的。
- 哪些算 Orbit 的：消息的 key 在平台自己的命名空间里（`isOrbitAuthoredTurn`：给 coordinator 的事实通知、criteria 提议的答复、watch 匹配的唤醒、owner 的回答转给 coordinator、例外条目的投递、项目开始、交给暂停中的运行的任务 brief、确认复核与退回、证据退回的说明），或对话里把这条画成平台自己的卡片——这一条补上任务运行开场的 brief：它和人开的会话同用 `initial-<id>`，只能靠 `taskStart` 卡片分开。后台作业唤醒和定时唤醒不带正文，不写 `lastUserText`，行上没有这一行。
- 通知卡片：给 coordinator 的事实通知与 criteria 提议的答复带 `coordinatorDelivery`（对话里画成一行的那张卡片，`coordinator-delivery-card.ts`）。排队时就一起记下（同一事务里 wake 先绑到这条消息），runner 回显时按回显存下的卡片再写一次，两次是同一张；老的投递路径先写消息、后绑 wake，排队时还没有卡片，先按第一行写，回显时补上。
- 客户端：有 `lastUserFromOrbit` 时写 `Orbit: <一句话>`（§6）。有卡片时这一句就是对话里那条通知的英文句子（web `coordinatorDeliverySentence`、OrbitKit `CoordinatorDeliveryCard.sentence`、Android `CoordinatorDeliveryLine.sentence`，卡片按对话的读法读）；没有卡片、或卡片这个版本读不出（后来的服务器新加的 kind）时，用消息的第一行（第一条非空行，按预览去掉 markdown）。owner 自己发的仍写 `You: …`，别的会话发来的仍写会话名。`Orbit` 这个词三端一字不差（web `SENT_BY_ORBIT`、OrbitKit `SessionLine.orbit`、Android `SessionLineCopy.orbit`），对照测试缺项会红。
- 重发与平台开场白（coordinator 11-07，request 34tVYHsIS2OJzoItz4Aif）：自动重试和失败卡片上的 Retry 重发一条 Orbit 写的消息时（按 `orbitMessageOf` 同一条规则判断原消息），写在保留的 `auto-retry:orbit:` 子命名空间下（sweep 用 `auto-retry:orbit:<uuid>`，Retry 用 `auto-retry:orbit:retry-message:<源>`），`isOrbitAuthoredTurn` 认它；owner 自己消息的重发仍用 `auto-retry:`，写 `You:`；别的会话的保留发送方。平台用自己写的开场 prompt 开的会话（coordinator 开场、判断会话、清单控制台、@ 提及回复）建会话时写 `session.prompt_by_orbit`（0493），开场消息的回显据此算 Orbit 的（`isOrbitAuthoredTurnOf`）。两类重发都没有卡片，行上写 `Orbit: <第一行>`；在队列上带 `authoredByOrbit`，撤下时不回填输入框，“发进当前回合”拒绝。
- 还没覆盖（11-07，另立任务）：对话里仍把这两类画成 owner 的气泡——重发的 key 下读不到原消息的卡片，平台开场白没有卡片。

### 3.6 做完的项目一起完成（owner 11-07）

项目 DONE 或 CANCELLED 后，项目条目菜单的 `Complete`（§4.3）把 coordinator 和这个项目还在 Open 的成员会话（含别的 Workspace 的）一起移进 Completed。

- 服务端一个口子做这件事（名字由实现定，例如 `POST /projects/:id/sessions/complete`）：只对 DONE / CANCELLED 的项目开放，OPEN 的拒绝；一次事务里逐条走现有的会话 Complete（还在跑的照 Complete 的规则结束运行），返回移动了几条；别人的项目 404。
- 不自动移走：项目做完后还在干活的 coordinator（比如还在看着某件事）由 owner 决定什么时候收。

## 4. 列表里的项目条目

### 4.1 版式

和会话行**一样高**：Web 64px，iPhone 75pt（`compactRow`），都是两行。iPad 用 `regularIOSRow` 的版式，同样两行。

- **第 1 行**：四宫格图标（Web 侧栏 Projects 的 `square.grid.2x2`，品牌蓝；iOS 标题前不放图标，这是 owner 10-05 的决定）、项目名（和会话行同一字重，不加粗：owner 10-04 的决定，效果图里的粗体以此为准）、状态点、时间。
  - 时间：组里成员会话最新的 `lastTurnAt ?? createdAt`。
  - 不再画 `Coordinator` 标：项目身份由第 2 行的进度小标签体现。
- **第 2 行**：开头是**进度小标签**，放在会话行放标签的位置（现在 coordinator 行放 `Coordinator` 标的位置）：迷你进度条（绿 done、蓝 running、红 failed、灰其余）加 `done/total`。项目 DONE 时小标签变绿。后面是“第 2 行的话”（§4.2）。
- **状态点**：组里任一会话的状态是“等你” → 琥珀；否则任一在跑 → 图标位置和会话行一样转圈（Web 蓝色转圈代替四宫格，iOS 灰色转圈：owner 10-04 的决定，效果图里的运行状态以此为准）；否则只剩后台作业 → 呼吸。读法和会话行、文件夹行同一套（Web `statusGlyphMotion` / `sessionNeedsYou`，iOS `SessionLiveIndicator`）。
- 条目上**没有琥珀计数**，也**没有子行**：列表里不展开。

### 4.2 第 2 行的话

按顺序取第一个成立的：

1. **coordinator 等你**：它会话行现在的原话（Web `sessionLine` / iOS `SessionLine.make`），如 `Approve merge to main`、`Question from coordinator`、`Escalated to you`、`Paused`、`Ready to start`，琥珀色。
2. **有执行会话等你**（coordinator 没在等）：`<那个会话行的等待原话> · <会话名>`，如 `Waiting for your confirmation · 额度恢复后自动重试`，琥珀色。几个都在等时取等得最久的那个。会话名在窄栏里会被截断，Web 悬停能看全。
   - **2a 到了每日上限**（11-19，`fuse.paused`）：`Paused at the daily limit · <observed>/<limit> today`，如 `Paused at the daily limit · 6/6 today`，琥珀色，前面一个暂停符号。琥珀是因为它在等你：只有你能让它继续。
   - **2b 你暂停的**（11-19，`pausedAt` 不为 null，`OWNER` 和 `LEGACY_AUTOMATIC_OFF` 一样写）：还有在跑的任务时 `Paused · <n> runs finishing`（`n` 是 `buckets.running`，1 时写 `1 run finishing`），没有时 `Paused · <ago>`（从 `pausedAt` 算，写法同行上其他时长，如 `Paused · 2h`），灰字，前面一个暂停符号；进度小标签也变灰。两种暂停同时成立时写 2a。
3. **coordinator 在处理例外**（`/projects/sidebar` 的 `attention.coordinatorItems`）：项目页那个蓝标签的话去掉 `Coordinator ·` 前缀、首字母大写，如 `Resolving a merge conflict · 18m`，蓝字。有在途的落地（第 5 条）时先写那条落地：异常要到工作落地才关闭，它的时长不说明眼前这次落地（2026-12-30，效果图 `docs/mocks/project-row-landing-first/`）。例外：落地作业因合并冲突排不上（`WAITING_MAIN_SYNC`）时仍写例外，因为它才是原因。
4. **coordinator 正在跑一轮**（转圈，runner 在线）：coordinator 会话行的原话（`Running …` 蓝字）。
5. **平台有在途的落地**（19555f614，本条此前漏写）：项目列表 / 侧栏的 `integration.inFlight` 描述的那个作业，选法同项目页的 landing 行（运行中优先，再按最早领取或入队）：`Merge to main · queued · 13m`、`Landing · checking · 4m · <task>`（几条同时在途时种类后写 `<n> jobs`，不带任务名）。运行中且心跳不超过 10 分钟用 `running` 语气（同 `Running …`），排队或心跳更旧用 `queued` 语气。旧服务端只给 `activeJobCount` 时写 `Landing · <n> job(s)`。web `sessionProjectLandingLine`，OrbitKit 同一文案。
6. **其余**：coordinator 会话行的其他原话（`You: …`、`<会话标题>: …` 或 `Orbit: …`、最后一条回复预览）。`You:` 只给你自己发的消息；别的会话发来的写那个会话的标题，Orbit 自己发的写 `Orbit:`（§3.5，owner 11-07）。
7. **没有 coordinator**（从没开过、在回收站或已清除）：`No coordinator`，灰字。

### 4.3 点击

- **点条目**：进项目会话页（§5），会话栏留在本 Workspace（10-05 起；之前是进第 2 行所说的那个会话）。
- **进度小标签**：不再是单独的点击区，点它就是点条目；Web 悬停时提示 `<n> sessions · <m> running`（n 含 coordinator）。
- **Web 悬停 ⋯ / 右键 / iOS 长按**：`Open Session`、`Sessions`、`Open Project`，分隔线，`Pin` / `Unpin`、`Move…`（owner 10-04 的决定）。`Open Session` 打开第 2 行所说的那个会话：第 1、3、4、6 种是 coordinator；第 2 种是那个等你的执行会话；第 5 种有 coordinator 时进 coordinator（集成线契约修订 12 对实现的要求：`inFlight` 带 `landingSessionId` 时进那个落地会话）；第 2 行说的不是一个会话时（第 5 种没有 coordinator、第 7 种）置灰。后两项作用在 coordinator 上，条目跟着走。
  - 项目 OPEN 时**不放** `Complete`、`Share`、`Delete`：完成 coordinator 会影响整个项目，要在对话里做。
  - 项目 DONE 或 CANCELLED 后，菜单第一项是 `Complete`，下面一条分隔线：把 coordinator 和这个项目还在 Open 的会话一起移进 Completed（§3.6）。iOS、Android 长按同样。不自动移走（owner 11-07）。
  - **不放任何回答按钮**：回答只在对话里的卡片上（`OwnerConfirmationCard.test` 钉着“会话列表上不能有回答入口”）。
- **方向键与默认打开**（Web，owner 11-07 的决定，取代 10-17 的跨过规则；效果图 `docs/mocks/project-rows-by-workspace/`）：↑ / ↓ 逐行切换打开的会话；从侧栏进 Workspace 时，默认打开列表里的一条。项目条目只出现在 coordinator 所在的 Workspace（§4.4），在那里它算作 coordinator 那一行，↑ / ↓ 走到它就打开 coordinator。别的 Workspace 里没有项目条目，项目的成员会话是普通行，方向键和默认打开照普通会话。没有 coordinator 的项目照 §4.4 的例外：条目像文件夹行，↑ / ↓ 跨过它，默认打开不挑它。
- **滑动**（iOS、Android、Web 手机；owner 11-19，效果图 `docs/mocks/project-row-swipe/02-pause-resume.png`，取代此前的「右滑 `Pin` / `Unpin`」）：
  - **右滑**：第一格是项目此刻能做的那一个状态操作，第二格 `Pin` / `Unpin`。
    | 项目状态 | 第一格 |
    |---|---|
    | 没开始（`startedAt` 为 null） | 没有，只有 `Pin` / `Unpin`。开始要花钱、会弹卡片，留在对话里（点条目进去） |
    | 已开始、OPEN、没暂停 | `Pause`（橙色），调 `POST /projects/:id/pause` |
    | 你暂停的（`pausedAt`）或到了每日上限（`fuse.paused`） | `Resume`（绿色）。你暂停的调 `POST /projects/:id/resume`；到了上限的调 `POST /projects/:id/fuse/:episodeId/resume`，请求体为空，**从不提高上限**；两种同时成立时先解每日上限 |
    | DONE / CANCELLED（Open 视图） | `Complete`（绿色，§3.6） |
  - **左滑**：`Move`，各状态一样。
  - **全滑不触发任何操作**：项目条目上拖到底只把行拉长再弹回，操作要点按（会话行全滑是 Complete，项目条目上不沿用）。
  - `Pause` / `Resume` 只给项目的 owner：共享项目里的访客看不到这一格（也不在长按菜单里）。
  - 不放 `Start`、`Delete`、`Share`、停掉在跑的工作和任何回答：要花钱、撤不回，或者要上下文，留在对话或项目页。
- **长按 / Web ⋯ 菜单里的 Pause / Resume**（11-19）：放进 `Pin` / `Move…` 那一组，排在最前：`Pause` 或 `Resume`、`Pin` / `Unpin`、`Move…`；规则同上表（DONE / CANCELLED 的 `Complete` 照旧是整个菜单第一项）。菜单是完整的列表，给 VoiceOver 和没有滑动的 macOS。
- **按下之后的提示条**（11-19）：
  - Pause 之后：`Project paused`，第二行 `<n> runs still going · nothing new starts or merges`（`n` 是 `buckets.running`，1 时 `1 run still going`，0 时只写 `Nothing new starts or merges`），带 `Undo`；`Undo` 就是 Resume（`/resume`）。没有确认框，因为可以撤回。已在跑的任务照常跑完，Pause 不提供停掉它们，停要到各自会话里。
  - Resume（你暂停的）之后：不弹提示条，第 2 行回到原样；Resume 不带 `Undo`，再暂停就是再滑一次。
  - 到了上限的 Resume 之后：`Resumed`，第二行 `The daily limit was not raised · Change on the project page`，点第二行进项目页。批准继续花，但上限不变；要提高上限在项目页里做。
  - 服务端拒绝时：`Couldn't pause the project`（Resume 时 `Couldn't resume the project`），第二行是原因的话，不写错误码：只有 owner 能按时（403）`Only the project's owner can pause it` / `Only the project's owner can resume it`；项目没开始（`PROJECT_NOT_STARTED`）`The project hasn't started yet`；其余写服务端回的 `message`。
- **选中态**（Web）：打开的会话是这个项目的成员时，条目高亮。

### 4.4 放在哪

- **位置**：占 coordinator 的位置。coordinator 置顶就在 Pinned；否则按组里最新的活动时间进时间分组。成员会话自己的置顶不影响条目。
- **Open / Completed**：视图里有这个项目的任何一个会话就显示条目，状态点、时间只算这个视图里的会话（同文件夹）。执行会话在任务 DONE 后会自动进 Completed（`docs/session-lifecycle-design.md` §3），所以 Completed 里的条目收着已完成的执行会话。
- **Trash、Filter by Tag、Group by Tag、搜索**：平铺，不合并，免得两套分组叠在一起（同文件夹）。
- **文件夹**：coordinator 在哪个文件夹，条目就在哪个文件夹（文件夹行的数字和标记把条目里的会话算进去）。成员会话一律收在条目后面，忽略它们自己的 `folderId`；非 coordinator 成员的 `Move…` 隐藏。这只在 coordinator 所在的 Workspace：别处的成员是普通行，按自己的 `folderId`，`Move…` 照常（11-07）。
- **跨 Workspace**（owner 11-07，方案 A；取代 10-04 的「每个有成员会话的 Workspace 列表里都出现这个条目」和 10-17 的跨过规则）：项目条目只出现在 coordinator 所在的 Workspace。别的 Workspace 里没有项目条目：项目在那里的成员会话照普通会话显示——自己的时间分组、状态点、置顶、文件夹、`Move…`、`Complete`、方向键——第 2 行开头带项目的小标签：写项目名缩写（owner 11-29 取代进度条和 `<done>/<total>`，效果图 docs/mocks/session-row-project-abbr；规则：标题以中日韩字开头取前 2 个字，否则取前 4 个词的首字母大写，跳过 a/an/the/of/for/and，除非只剩这些；标题里没有字母或数字时写项目状态），项目完成时标签变绿。悬停写 `<项目名> · <done>/<total> done · open its sessions`，项目不在 `/projects/sidebar` 里时写 `<项目名> · open its sessions`。Web 点小标签进项目会话页（会话栏留在本 Workspace）；iOS、Android、macOS 的小标签不单独点（macOS 11-29 起也画这个标签，悬停显示同样的文字），长按菜单或右键菜单加 `Sessions` 进项目会话页。Open 和 Completed 都按这条规则。规则只看 coordinator 在哪：coordinator 就在这个 Workspace 的项目照旧是一个条目。没有 coordinator 的项目（从没开过、在回收站或已清除）照旧：每个有成员会话的 Workspace 都出现条目，像文件夹行（§4.3）。从项目会话页或菜单的 `Open Session` 打开别的 Workspace 的会话时，会话栏跟着换到那个 Workspace（Web 本来就这样）。
- **老服务器**：没有 `projectMembership` 时平铺，和现在一样。项目不在 `/projects/sidebar` 里（比如已 DONE）时，进度小标签只显示 `projectStatus`，不画进度条。
- **Needs-you 提示条、推送**：不变，照旧直接跳到等你的那个会话。

## 5. 项目会话页

- **入口**：点条目（10-05 起）、菜单里的 `Sessions`。
- **Web**：会话栏原地换页。列表自己的地址带 `?project=<id>`，浏览器后退、刷新都对。会话的地址不带它（owner 2026-11-25）：会话开着时项目页记在控制台里（`lib/conversationProjectPage`，按标签页存，刷新还在），复制出去的 `/sessions/<id>` 不带项目页；旧链接带的 `?project=` 读一次后从地址上去掉。做法照文件夹页。
- **iOS**：iPhone 推进导航栈（`NavNode` 加一种页面）；iPad 中间栏原地换页。和文件夹页走同一套。
- **页头**：‹ 回到 Workspace 的列表；标题是项目名，下面一行小字 `Project · <n> sessions`；右上角一个按钮（iOS 用 `square.grid.2x2`）直接进项目页，不再是 ⋯ 菜单（owner 10-06 的决定）。这里没有 New session：项目的会话由 coordinator 派发。
- **进度条**：页头下面一条，迷你进度条 + `<done>/<total> done · <m> running`，不进项目页：Web 用 ↗，iOS 走页头右上角那个按钮（owner 10-06 的决定）。
- **合入 main**（owner 10-06 的决定，效果图 `docs/mocks/project-merge-sessions-page/`）：进度条下面一张合入卡，只在有话说时出现——检查中（`CHECK_PROMOTION` 在途，它那行合入状态从进度条挪进来，任务落到项目分支的 Landing 行仍在进度条里）、等你确认（可直接按 `Merge to main` / `Not now`，`Details ›` 打开完整的卡）、合入中（推送前可 `Cancel`）、暂时合不了（`Coordinator is resolving it · <age>`，`Open coordinator ›`）。合完卡片收起，这次合入作为一行 `Merged into main`（`<sha> · <n> tasks · by you`）排进这个项目的 Landings 窗口（集成线契约修订 28；此前按 `merged.at` 排进下面的时间分组），整行在原地展开回执与这一轮的记录。协调会话里只留一行。契约见 `docs/project-integration-line-contract.md` 修订 10。
- **搜索**：页头和进度条下面直接是列表，没有搜索框（owner 10-04 的决定）。Web 的 ⌘K 仍能打开全局搜索面板；iOS 项目页不接全局搜索。Workspace 列表和文件夹页的搜索保持原样。
- **列表**：`Coordinator` 一节放 coordinator（行上照旧带 `Coordinator` 标），下面是成员会话，按时间分组。列出全部 Workspace 的全部成员会话（Open 和 Completed，不含 Trash），每行操作按它自己的状态，行、悬停按钮、左右滑、长按和外面同状态的会话行一样（owner 10-04 的决定）。客户端分别请求 `GET /sessions?projectId=<id>&view=open` 和 `view=completed`，按 id 合并去重；页头会话数和进度条 running 数按合并后的全部会话计算（集成线契约修订 12 起，带 `includeLanding=1` 读回的 `LANDING` 成员只进 Landings 窗口（页上是一行 Landings），不计入这两个数）。
- **打开与轮询**（iOS，2026-10-06）：打开时先用 App 手里已有的会话填上——Open 列表里这个项目的成员、Workspace 列表里的行、这一页上次读到的 Completed 成员（OrbitKit `SessionProjectMembers`，和上面的合并去重同一条规则），不先清成 0，上面两个请求回来后再替换。之后每 4 秒的轮询不再重拉两份完整列表：Open 成员直接取 App 的 Open 列表（它有自己的轮询和实时推送），Completed 列表只在某个 Open 成员离开 Open 列表时、或距上次读满 60 秒（同 Web 的 `PROJECT_SESSION_REFRESH_MS`）时再读。landing 行、合入卡、开工行的读各自并行轮询，不排在成员列表后面。`view=completed` 回来空列表就是答案，不再用旧参数 `archived` 重问。
- **iPad 右侧栏**（owner 2026-12-28 的决定，效果图 `docs/mocks/ipad-right-sidebar/`，方案 A）：对话右边那一栏是一块通到屏幕顶的白底，不是卡片，也没有灰底，和左边两栏一样；停靠的任务栏同样。页头和对话的页头同一行（52pt 加一条线）：项目名一行，点它进项目页，右边 ✕ 收起（停靠时也有；Mac 停靠时仍没有）。线下面是进度条和 `<done> of <total> done · <m> running · <k> failed`（后两项为 0 时不写），右边是会话数。coordinator 不单独成节，那一行的标题就写 `Coordinator`；任务会话的标题去掉 `Task: `，最多两行；时间不写 `ago`。打开的那一行用强调色的浅色圆角底，左边会话列表里也是。分隔线可以左右拖动改宽度（线上有一个小把手）：默认 320pt，最窄 260，最宽到对话区的一半，并且对话至少留 480；宽度记在本机，停靠的任务栏另记一个。浮在对话上面时不能拖。

## 6. 文案（Web 与 OrbitKit 逐字一致）

| 用在哪 | 英文原文 |
|---|---|
| 进度小标签 | `<done>/<total>` |
| 小标签悬停（Web） | `<n> sessions · <m> running` |
| 执行会话等你 | `<等待原话> · <会话名>` |
| coordinator 处理例外 | `Resolving a merge conflict · <age>`、`Checks failed · <age>`、`Handling an integration error · <age>`、`Handling a failed task · <age>`、`Reviewing a delivery · <age>` |
| 没有 coordinator | `No coordinator` |
| 别处成员行的项目小标签悬停（Web，11-07；11-29 改） | `<项目名> · <done>/<total> done · open its sessions`；没有进度时 `<项目名> · open its sessions` |
| 别处成员行的长按菜单（iOS、Android，11-07） | `Sessions`（进项目会话页） |
| 做完的项目条目菜单（11-07） | `Complete` |
| 会话行里别的会话发来、还没回的消息（三端，11-07） | `<会话标题>: <消息>`，发送会话没有标题时 `Untitled session: <消息>`；你自己发的仍是 `You: <消息>` |
| 会话行里 Orbit 自己发进会话、还没回的消息（三端，owner 11-07） | `Orbit: <一句话>`：有通知卡片时是对话里那条通知的句子（`COORDINATOR_DELIVERY_SENTENCES`），如 `Orbit: Evidence revision 2 submitted: <任务名>`、`Orbit: Criteria proposal approved`；没有卡片时是消息的第一行，如 `Orbit: Orbit Watch <id> matched at generation 1: <原因>`、`Orbit: Start the task “<任务名>”.` |
| 条目菜单（owner 10-04 的决定） | `Open Session`、`Sessions`、`Open Project`、`Pin`、`Unpin`、`Move…` |
| 第 2 行 2a：到了每日上限（三端，owner 11-19） | `Paused at the daily limit · <observed>/<limit> today` |
| 第 2 行 2b：你暂停的（三端，owner 11-19） | `Paused · <n> runs finishing`、`Paused · 1 run finishing`、`Paused · <ago>` |
| 右滑与长按 / ⋯ 菜单的状态操作（三端，owner 11-19） | `Pause`、`Resume`、`Complete` |
| Pause 之后的提示条（三端，owner 11-19） | `Project paused`；`<n> runs still going · nothing new starts or merges`、`1 run still going · nothing new starts or merges`、`Nothing new starts or merges`；按钮 `Undo` |
| 到了上限的 Resume 之后的提示条（三端，owner 11-19） | `Resumed`；`The daily limit was not raised · Change on the project page` |
| 拒绝时的提示条（三端，owner 11-19） | `Couldn't pause the project`、`Couldn't resume the project`；原因 `Only the project's owner can pause it`、`Only the project's owner can resume it`、`The project hasn't started yet`，其余是服务端的 `message` |
| 项目会话页页头按钮（iOS，owner 10-06 的决定） | `Open Project` |
| 项目会话页 | `Project · <n> sessions`、`Coordinator`（节名）、`<done>/<total> done · <m> running` |
| 合入卡与合入行（owner 10-06 的决定；合入行修订 28 起在 Landings 窗口里） | `Merge into main?`、`Needs you`、`Merge into main queued` / `confirmed`、`Re-checking before merging into main…`、`Merging into main…`、`Can’t merge into main yet`、`Details`、`Merged into main`、`<sha> · <n> tasks · by you`；协调会话那一行 `Merge into main is waiting for you · Review`、`✓ Merged into main · <sha> · <n> tasks`（OrbitKit `PromotionCards`，web `lib/projectMerge.ts`，`ProjectMergeCopyParityTests` 对照） |

等待原话、coordinator 的话沿用会话行已有的常量，不另写。处理例外的五句来自 `projectAttention.ts` 的 `COORDINATOR_LEAD_COPY`，首字母大写。Swift 侧加对照测试，读取 `src/web/src/lib/sessionProjects.ts`（照 `ProjectAttentionCopyParityTests`）。

## 7. 客户端实现

- **分组在客户端做**：纯函数放 `src/web/src/lib/sessionProjects.ts` 和 OrbitKit 的 `SessionProjectGrouping`，带单测。输入会话、文件夹和项目摘要，输出文件夹行、项目条目、平铺的会话；接在文件夹分组之后。
- **Web 分页**：需要分组时像文件夹一样整页拉取列表（`limit: null`），不然组里的会话会漏。
- **读源码文本的测试**：iOS 的 `SessionFolderPageWiringTests`（`AgentsView` 里文件夹 `ForEach`、`SessionFolderGrouping.listing(` 那几行）；Web 的 `WorkspaceView.decisionStrip` / `exceptionPlacement` / `promotionPlacement` / `acceptanceConfirmationCard` / `projectBackLink`、`OwnerConfirmationCard` 等。改列表代码时别动这些行和字符串。
- **Swift**：本机没有 gh，用 swift:6.1 docker 跑 OrbitKit；iOS UI 的构建靠 CI。
- **新字段一律 `decodeIfPresent`**：老服务器不返回也能解码。

## 8. 这一期不做

- macOS（现在的列表连文件夹都不显示）。
- 进度改成验收标准进度（`3/5 criteria met`），要服务端新做汇总。
- 认回被替换的旧 coordinator（要存储列）。
- 服务端分组分页。

## 9. 分任务

1. 服务端：`projectMembership`（§3.1）。
2. 服务端：`GET /sessions?projectId=`（§3.2），依赖 1。
3. 服务端：`/projects/sidebar` 的 `taskCounts`（§3.3）。
4. Web：分组纯函数、文案和列表里的项目条目（§4、§6、§7），依赖 1、3。
5. Web：点击目标和项目会话页（§4.3、§5），依赖 2、4。
6. OrbitKit：`SessionProjectGrouping`、`projectMembership` 解码和文案对照测试，依赖 4。
7. iOS：列表里的项目条目、项目会话页、长按和滑动，依赖 2、3、6。
8. Owner 在部署后的 Web 控制台和 TestFlight 构建上对照效果图确认，依赖 5、7。

### 11-07 修订的分任务

0. 设计稿与效果图进仓库（本文这一版、`docs/mocks/project-rows-by-workspace/`）。
1. Web：§4.3、§4.4 的方案 A（`sessionProjects.ts`、`WorkspaceView.tsx`，原型见效果图旁的 `prototype-a.patch`），10-17 的跨过规则与它的测试改成新规则。
2. OrbitKit + iOS：同一条规则（`SessionProjectGrouping`），成员行的进度小标签，长按 `Sessions`。
3. Android：同一条规则（`SessionProjects.kt`），成员行的进度小标签，长按 `Sessions`。
4. 服务端：§3.5 的 `lastUserFrom`。
5. 三端：§3.5 的行上写法，依赖 4。
6. 服务端：§3.6 的一起完成。
7. 三端：§4.3 做完的项目条目的 `Complete`，依赖 6。
8. Owner 在部署后的 Web、TestFlight 和 Android 构建上对照效果图确认，依赖以上全部。
9. 服务端 + 三端：§3.5 的 Orbit 消息（`lastUserFromOrbit`，行上写 `Orbit: <一句话>`），依赖 5；8 也依赖它。

### 11-19 修订的分任务（Pause / Resume）

1. 服务端 + 模型 + 本文：§3.3 的暂停字段、§3.4 的 fuse 事件，三端模型解码（Web `SidebarProject`、OrbitKit `ProjectSummary`、Android `ProjectPause`），本文与效果图 `docs/mocks/project-row-swipe/`。
2. iOS / macOS：§4.2 的 2a、2b，§4.3 的右滑、长按与提示条（`SessionProjectPage.swift` 的 `SessionProjectRowActions`、`SessionProjectGrouping.swift` 的第 2 行），依赖 1。
3. Android：同上（`directory/SessionProjects.kt`），依赖 1。
4. Web：手机滑动与 ⋯ 菜单（`WorkspaceView.tsx`、`sessionProjects.ts`），依赖 1。
