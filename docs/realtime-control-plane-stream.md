# 设计文档:用户级实时控制面流(Realtime Control-Plane Stream)

状态:定稿 v1(§10 全部决议) · 2026-06-26 · **P1-P7 已落地**(P1-P3 于 06-26 首次落地但未提交,07-05 从 git dangling blobs 找回并重建;P4 心跳与 P5 客户端接入同日完成;P6 web 接入见 `src/web/src/lib/useControlPlane.tsx`;P7 事件级 upsert 2026-08-03)
作者:Claude(应 jianghailong 评估请求)
影响面:`src/apiserver`(新增端点 + RealtimeService 扩展)、`src/macos`(OrbitKit + OrbitApp)、`src/web`(可选复用)
关联:[macos-client-design.md](./macos-client-design.md)、[interactive-claude-runner-design.md](./interactive-claude-runner-design.md)

---

## 1. 背景与问题

### 1.1 现状

Orbit 当前的实时推送是 **per-session、单端点** 的:

- **唯一的 SSE 端点**:`GET /api/sessions/:id/events`
  (`src/apiserver/src/sessions/sessions.controller.ts:180`)
  - 按 session 作用域,先回放持久化的 `RunEvent`(`?sinceSeq=N` 之后的),再接入实时流。
  - 鉴权:浏览器用 `?access_token=`(EventSource 不能设 header);**原生 macOS 端直接用 `Authorization: Bearer`**(`EventStream.swift:53`)。
  - 连接前用 `session.ownerId == user` 做归属校验。

- **内部扇出**:`RealtimeService`(`src/apiserver/src/realtime/realtime.service.ts:30`)
  - 进程内一个 RxJS `Subject<{ runId, event }>` 全局 hub;
  - 跨副本走 Postgres `LISTEN/NOTIFY`(`orbit_event` / `orbit_inbox` 频道,instance-id 去重,超 7000 字节的事件降级成「按 seq 发信号 + 对端从持久化日志取」);
  - `streamForRun(runId)` 只是 **按 runId 过滤** 整个 hub。

- **客户端拿列表的方式 = REST 轮询**:
  - macOS Open 侧栏每 4 秒轮询 `GET /sessions?view=active`(`AppModel.startPolling`);
  - 每个 agent 的 Sessions 列表此前**完全不刷新**(只在切换时拉一次),最近才补了同样的 4 秒轮询;
  - web 端同样靠 `refetchInterval` 轮询。

### 1.2 痛点

1. **没有"全局/用户级"的事件流。** 客户端要感知"某个非聚焦会话状态变了 / 新建了会话 / 后台任务完成了 / 来了个审批",只能靠轮询各个列表端点。延迟(最坏 4s)+ 无谓流量 + 每加一种通知就要再加一处轮询。
2. **不可扩展。** 产品后续会有更多需要推到客户端的通知(审批、后台任务、合并结果、未来的协作/系统消息……)。继续往"多处轮询"上叠,是技术债。
3. **macOS 尤其吃亏。** 这是个菜单栏常驻 app,期望"app 在后台也能及时收到通知"。靠多条 per-session 轮询/连接在后台保活既费电又不可靠。

### 1.3 这份文档要解决什么

设计一条 **用户级、常驻、承载所有通知的实时流**(控制面),让客户端登录后开一条连接就能驱动侧栏/列表/角标/系统通知,**取代现在所有列表轮询**;同时明确它与现有 per-session transcript 流(数据面)的分工,以及协议选型理由和能力边界。

---

## 2. 目标与非目标

### 目标

- G1 一条 per-user 的常驻流,推送 **会话生命周期 + 状态 + 审批 + 后台任务 + 未来通知**。
- G2 客户端据此 **撤掉所有列表轮询**;列表/角标/通知近实时更新(亚秒级)。
- G3 **复用现有基建**:RxJS hub、Postgres NOTIFY 多副本桥、JWT 鉴权,不引入新中间件(无 Redis、无 WebSocket Gateway)。
- G4 **向后兼容**:老客户端继续轮询照常工作;新端点是增量能力。
- G5 web 端也能复用同一端点替掉它的轮询(非 macOS 专属投入)。

### 非目标(本期不做)

- N1 **app 完全退出后的推送**。SSE/长连接只在 app 运行(含后台/菜单栏)时有效。退出态通知必须走 **APNs**,是独立的、更重的工作,见 §9。
- N2 把高频 transcript 增量(`text_delta` 等)也塞进这条流。明确**不做**,理由见 §3。
- N3 替换 per-session transcript 流。它继续存在、继续负责聚焦会话的逐字流式渲染。

---

## 3. 核心设计:控制面 / 数据面分离

把实时流拆成**两条职责不同的流**,而不是一条大 firehose:

| | **控制面(本文档新增)** | **数据面(沿用现状)** |
|---|---|---|
| 端点 | `GET /api/events`(用户级) | `GET /api/sessions/:id/events`(会话级) |
| 何时开 | 登录即开,**常驻一条** | 仅为**当前聚焦的 console** 开 |
| 内容 | 生命周期 / 状态 / 审批 / 后台任务 / 通知 | 全量 transcript(含 `text_delta` 逐字增量) |
| 频率 | 低频 | 高频 |
| 驱动的 UI | 侧栏列表、agent 会话列表、角标、系统通知 | 聚焦会话的实时 transcript |
| 补发策略 | **连接时一次性 REST 快照重建**(见 §4.5) | 现有 `?sinceSeq=N` 持久化逐事件回放 |

**为什么必须拆,而不是一条流推所有东西:**
若把所有运行中会话的 `text_delta` 都灌进这条常驻连接,一个挂着 5 个 running agent 的桌面端,**空闲时每分钟会收到几千条它根本不渲染的增量**。控制面/数据面分离让常驻连接保持廉价 —— 这正是后台/菜单栏常驻最需要的。这是经典的 control-plane / data-plane 划分。

**一个关键洞见(决定了补发策略的繁简):**
- 数据面需要**逐事件持久化回放**(`sinceSeq`)—— 因为漏掉一个 delta / tool_result 会让渲染出来的 transcript 损坏。
- 控制面**不需要**逐事件持久化回放 —— 因为它驱动的是**派生状态**(列表/计数),而这些状态**用一次 REST 快照就能完整重建**。所以控制面的补发 = "(重)连接时拉一次列表快照,然后实时流保持新鲜",彻底绕开 per-user 持久化事件日志的复杂度。

```
                         ┌─────────────────────────────────────┐
   runner ──ingest──▶    │  RealtimeService.hub (RxJS Subject)  │
                         │  {runId, event}  ── Postgres NOTIFY ─┼─▶ 其他副本
                         └───────────┬──────────────┬──────────┘
                                     │              │
                  streamForRun(id)   │              │  streamForUser(userId)   ← 新增
                  (按 runId 过滤)     │              │  (按 ownerId 过滤 + 事件子集 + 信封)
                                     ▼              ▼
                   GET /sessions/:id/events   GET /events
                        (数据面,已存在)        (控制面,新增)
                                     │              │
                                     ▼              ▼
                          聚焦 console 的 transcript   侧栏/列表/角标/通知
```

---

## 4. 服务端设计(`src/apiserver`)

### 4.1 新端点 `GET /api/events`

挂在一个新的轻量控制器(如 `EventsController`),或复用合适的现有控制器。签名与现有 SSE 端点对称:

```ts
@AllowQueryToken()          // 浏览器 EventSource 用 ?access_token=;原生用 Authorization header
@Sse('events')              // 路由:GET /api/events
events(@CurrentUser() user: AuthUser): Observable<MessageEvent> {
  return this.realtime.streamForUser(user.userId).pipe(
    map((env) => ({ data: env }) as MessageEvent),
  );
}
```

- 鉴权与归属:`@CurrentUser()` 给出 `userId`,流**只**推该用户拥有的会话事件(`ownerId === userId`)。
- 不做 `sinceSeq` 回放(见 §4.5)。
- 复用现有 `@AllowQueryToken()` 装饰器,使 web 端 EventSource 可用。

### 4.2 事件信封 Schema

一条连接复用给多个会话,每条事件必须自带作用域。控制面事件类型用**独立命名空间**(`session.*` / `approval.*` / …),避免和 `RunEventType` 混淆:

```ts
// src/shared/src/realtime.ts(新增)
export interface ControlEvent {
  type: ControlEventType;     // 见下
  sessionId: string;
  agentId: string | null;     // 用于 per-agent 列表的客户端过滤
  ts: string;                 // ISO-8601
  data: Record<string, unknown>;  // 按 type 定义的载荷
}

export enum ControlEventType {
  SESSION_CREATED  = 'session.created',   // 用户新建/系统创建了会话
  SESSION_UPDATED  = 'session.updated',   // status / title / lastTurnAt / pendingApprovals 变化
  SESSION_ENDED    = 'session.ended',     // 生命周期移出 Open(兼容事件名,不等同运行终态)
  SESSION_ERROR    = 'session.error',     // 运行错误(含非终态的中途错误)—— 决议 Q3:独立事件
  APPROVAL_REQUESTED = 'approval.requested',
  APPROVAL_RESOLVED  = 'approval.resolved',
  BACKGROUND_TASK    = 'background.task', // 后台进程结束(completed/failed/killed)
  // 以下为后续按同一机制补的「库变了,去刷一下」提示,`data` 只带 { id }(§4.6 / §4.6.1)
  TASK_CHANGED       = 'task.changed',      // sessionId = 创建该 task 的 session
  AGENT_CHANGED      = 'agent.changed',     // sessionId = 调用方(编排者)session
  TASK_LIST_CHANGED  = 'task.list.changed', // 用户级:sessionId 为空串
  TAG_CHANGED        = 'tag.changed',       // 用户级
  PROVIDER_CHANGED   = 'provider.changed',  // 用户级(admin 改 shared provider 时对所有人广播)
  PROJECT_CRITERIA_DECISIONS_CHANGED = 'project.criteria_decisions.changed', // 用户级:data.id = 项目;提案被扣下/被决定时推,不带提案内容与 commitToken
  PROJECT_CHANGED    = 'project.changed',   // 用户级:data.id = 项目;项目被暂停/继续之后推(Pause project,或旧客户端的 Automatic 开关),只带 id
  WATCH_CHANGED      = 'watch.changed',     // 用户级:data.id = watch;载荷只有 id,不带状态/目标/快照/reason(docs/watch-contract.md §8.1)
  WIKI_CHANGED       = 'wiki.changed',      // 用户级:data.id = wiki space;changeset 落库 / owner 决定之后推,载荷只有 id,不带条目/标题/状态/op/计数(contracts/wiki.contract.json 的 realtime)
  SESSIONS_LIST_CHANGED = 'sessions.list_changed', // 用户级:data = { version };只发给声明了 ?hints=list_changed 的连接(§4.8)
  // 预留:未来任意通知都走这个泛化类型,不用每次改协议
  NOTIFICATION       = 'notification',
}
```

真值以 `src/shared/src/realtime.ts` 为准 —— 那里每个值都带用途注释,Swift 侧镜像在
`OrbitKit/Models/ControlEvent.swift`(带 `.unknown` 兜底,所以服务端加类型不会打空老客户端)。

`data` 载荷约定(够驱动列表/通知即可,**不塞 transcript 正文**):
- `SESSION_CREATED` / `SESSION_UPDATED`(决议 Q2:**推完整精简摘要**,客户端无脑 upsert):
  `{ id, title, status, runStatus, sessionState, runState, lifecycleState, capabilities?, agentId, agent:{id,name,model}, pendingApprovals, lastTurnAt }` —— 字段对齐 `GET /sessions` 列表行所需(`agent` 复用 `SessionAgentRef`)。`runStatus` 是 runner/进程原始态；`runState` 是用户可见的执行态/结果；`lifecycleState` 是 `OPEN|COMPLETED|TRASH`,唯一决定列表归属；`capabilities` 是服务端统一派生的发送/恢复/Complete/还原权限(滚动升级期间可缺失)。`sessionState`、`filingState` 和 `status` 只为旧客户端兼容保留,其中 `filingState=ARCHIVED` 对应 `lifecycleState=COMPLETED`,`status` 是 `runStatus` 的兼容别名。**不做字段级 delta**(避免客户端做易错的字段合并)。
- `SESSION_ENDED`:`{ status, runStatus, sessionState, runState, lifecycleState, endReason }`。例如运行中的 Session 被用户 Complete 后,是 `runState=ENDED`(中性终态)、`lifecycleState=COMPLETED`;新客户端分别展示执行结果与所在位置,"是哪个动作结束的"读 `endReason` 而不是读 `runState`(见 [session-lifecycle-design.md](./session-lifecycle-design.md) §2.1)。兼容 payload 可额外携带 `filingState=ARCHIVED`。
- `SESSION_ERROR`(决议 Q3):`{ message, recoverable }`。`recoverable=false` 通常伴随 status→FAILED 的 `session.updated`(列表行由后者更新);`recoverable=true` 是中途错误(如内容过滤),status 仍可能停在 `AWAITING_INPUT`,此事件携带 `session.updated` 没有的信息。**客户端通知去重见 §5.2**。
- `APPROVAL_*`:`{ approvalId, pendingApprovals }`(计数用于角标/红点;明细仍走现有 approvals 端点)。
- `BACKGROUND_TASK`:`{ name, status, exitCode?, toolUseId?, kind? }`。`toolUseId` and `kind` are sent when the runner reported them: a runner-hosted job re-reports itself `running` once a minute, and they are what lets a client tell that heartbeat (same `toolUseId`) and a `service` (which no tally counts) from a counted job starting.

### 4.3 控制面事件子集(从 hub 里筛什么)

hub 携带全部 `RunEventType`。`streamForUser` 只转发**派生列表/通知所需的粗粒度子集**,其余(transcript 正文)一律丢弃:

| 转发 → 控制面 | 丢弃(数据面专属) |
|---|---|
| `STATUS` → `session.updated` | `TEXT_DELTA` / `THINKING` / `THINKING_DELTA` |
| `TURN_END` → `session.updated`(刷新 lastTurnAt) | `ASSISTANT` / `TOOL_USE` / `TOOL_RESULT` |
| `APPROVAL_REQUEST` → `approval.requested` | `SYSTEM` / `USER` / `RESULT` |
| `APPROVAL_RESOLVED` → `approval.resolved` | `BACKGROUND_OUTPUT`(逐行 tail) |
| `BACKGROUND_TASK` → `background.task` | |
| `ERROR` → `session.error`(决议 Q3:独立事件) | |

`SESSION_CREATED` / `SESSION_ENDED` 是**合成事件**,见 §4.6。

### 4.4 ownerId 解析(关键实现点)

hub tuple 是 `{ runId, event }`,**不带 ownerId**;7 个 publish 调用点都只知道 `sessionId`。三种方案:

| 方案 | 做法 | 评估 |
|---|---|---|
| A 改 hub tuple | 让每个 publish 调用点带上 ownerId | ✗ 改 7+ 处调用点 + ingest 路径,侵入大 |
| **B 惰性缓存(推荐)** | `RealtimeService` 内置 `Map<sessionId, {ownerId, agentId}>`,miss 时一次 Prisma 查询后缓存 | ✓ 改动集中在新代码;命中率高(同一会话事件密集) |
| C 每事件查库 | 订阅整个 hub,逐事件查 owner | ✗ 高频时打爆 DB |

**推荐方案 B**。因为控制面只转发**粗粒度子集**(§4.3),进入解析的事件量本就不大,缓存几乎全命中。
**决议 Q4 —— 驱逐策略:有界 LRU(上限如 10k)+ 会话进终态(映射出 `session.ended`)时立即驱逐该条**。会话结束后 hub 不再产生它的事件,缓存只随"见过的不同 session"增长,LRU 封顶即足够;evict-on-ended 让常驻进程不至长期囤死会话。

```ts
// RealtimeService 新增（有界 LRU）
private ownerCache = new LruMap<string, { ownerId: string; agentId: string | null }>(10_000);

streamForUser(userId: string): Observable<ControlEvent> {
  return this.hub.asObservable().pipe(
    // 只看子集(同步过滤,先砍掉绝大多数高频事件)
    filter((m) => CONTROL_SUBSET.has(m.event.type)),
    // 解析 owner(异步、带缓存),非本用户的丢弃
    mergeMap(async (m) => {
      const meta = await this.resolveOwner(m.runId);  // 查缓存→miss 查库
      if (!meta || meta.ownerId !== userId) return null;
      return toControlEvent(m.runId, meta.agentId, m.event); // 映射成信封
    }),
    filter((env): env is ControlEvent => env !== null),
  );
}
```

### 4.5 补发策略:连接时一次性快照,不做逐事件回放

控制面**不实现** `sinceSeq` 式持久化回放。重连/首连流程由客户端负责"快照 + 跟随":

1. 客户端(重)连 `GET /events`,**先**或**同时**调一次 `GET /sessions?view=...` 拉当前列表快照,把列表 set 成快照;
2. 之后控制面实时事件做增量 upsert/移除。

由此**短暂连接缝隙不会丢状态**:重连后的快照即真值。这正是 §3 的洞见 —— 控制面驱动的是可被一次 REST 完整重建的派生状态,所以无需 per-user 持久事件日志。(数据面的 `sinceSeq` 逐事件回放保持不变,因为 transcript 不可用快照重建。)

### 4.6 合成生命周期事件(session.created / ended)

`SESSION_CREATED` / `SESSION_ENDED` 在 hub 里没有天然对应的 RunEvent,需要在状态变更处显式发。**机制(已落地 P3)**:在 shared `RunEventType` 加两个**控制面内部值** `session_created` / `session_ended`(`run_event.type` 是 String 列,**无需迁移**;且这俩**从不持久化**),经现有 `realtime.publish()` 走 hub —— 顺带白拿 NOTIFY 多副本桥;`RealtimeService` 上封装 `publishSessionCreated/publishSessionEnded`。`streamForRun`(transcript)用 `isLifecycleType` **过滤掉**它俩(永不污染 per-session 流),`streamForUser` 识别后映射为 `session.created/ended`。

发的位置:

- **created**:`SessionsService.create`(新建)+ `restore`(从 Completed/Trash 移回 Open)→ `publishSessionCreated`。`streamForUser` 补全完整 summary。
- **ended**:`SessionsService.complete` + `remove`(移入 Trash)→ `publishSessionEnded(id, status, actualEndReason, actualLifecycleState)`。`actualEndReason` 可为空,并保留数据库中已经形成的运行结束原因；`actualLifecycleState` 来自行锁事务提交后的真实位置,不能根据本次请求猜测。`session.ended` 是为旧客户端保留的事件名,新语义是 **lifecycle changed**,不表示执行结果。**这俩是“列表成员变化但不带 STATUS 事件”的场景**;而**终态运行状态**(SUCCEEDED/FAILED/ENDED)已被 `STATUS → session.updated` 覆盖(客户端按 `runState` 展示执行结果,按 `lifecycleState` 判断列表位置),而**优雅回收**(原始运行态落 CANCELLED、带 `endReason`)虽然 `runState=ENDED`,却仍留在 Open(`lifecycleState=OPEN`)故不算 ended —— 因此**不在终态/recycle 处重复发 ended**,避免双信号。
- **evict-on-ended(Q4)**:`session.ended` 映射时顺手 `ownerCache.delete(sessionId)`。

后续按同一机制补的合成信号(都进 `isLifecycleType`,都不持久化):`session_updated`(改名/打标签这类"列表行变了但没有 turn"的场景,复用 `session.updated` 的完整 summary)、`task_changed`(MCP `task_create/update/comment`)、`agent_changed`(MCP `agent_create/update`)。

### 4.6.1 用户级作用域(没有 session 可借的变更)

hub 以 sessionId 为 key,但**owner 级的库**——任务清单、会话标签、模型 provider——压根不属于任何一个 session(MCP `tasklist_create`、原生端建标签、admin 配 provider 都是)。这类变更走 `RealtimeService.publishForUser(ownerId, type, id)`:

- hub key 用保留前缀 `user:<ownerId>`。session id 是 UUID,**永不冲突**;`streamForRun` 因此天然匹配不到它,`toControlEvent` 认出前缀后**直接按 owner 路由,不查库**。多副本 NOTIFY 桥照旧白拿。
- 事件类型:`task.list.changed` / `tag.changed` / `provider.changed`,`data` 统一是 `{ id }`(和 `task.changed` 一样,只是"去重新拉一下列表"的提示)。
- `project.criteria_decisions.changed` 也走这条路:放松验收标准的提案被扣下、或被所有者决定之后发,`data.id` 是项目 id。它只是「去重读该项目待决」的提示,不带提案内容,也不带 `commitToken`(钥匙仍只在所有者那条待决读上)。证据提交/裁决不另立类型,复用 `task.changed`(`taskIds` 为该任务)。
- `project.changed` 同理,`data.id` 是项目 id:项目「动不动」变了——owner 按了 Pause project / Resume project,或旧客户端的 Automatic 开关把它暂停或放开——在写入**提交之后**发,什么都没改的请求不发。它只是「去重读这个项目」的提示,不带暂停时间和原因;那些在项目的读上。
- `watch.changed` 同理,`data.id` 是 watch id。它是**服务端 worker** 发的居多(求值落地、交付落定),那些副本上一个客户端都没连,靠的就是同一座 NOTIFY 桥。**载荷只有 id**:watch 的状态、目标、目标状态、快照、Match reason 一律不进事件——脱敏规则(`contracts/watch.contract.json` 的 `deliveryGuards.redaction`)在这条不逐事件鉴权的通道上照样成立,客户端收到后重读 `GET /watches`,从那条(会脱敏的)读里知道变了什么。发出点与不发的地方见 `factSource.announces`,语义见 [`watch-contract.md` §8.1](./watch-contract.md)。
- `wiki.changed` 同理,`data.id` 是 wiki space id。发出点是两个写路径——changeset 记下了东西、owner 在 Review 里决定——都在各自事务**提交之后**发,幂等重放、`dryRun` 和什么都没记下的请求不发(`contracts/wiki.contract.json` 的 `realtime.publishedWhen` / `notPublishedWhen`)。**载荷只有 space id**:条目、标题、状态、op、计数一律不进事件(同处的 `realtime.redaction`),客户端重读自己展示的那些读。web 把它映射到 wiki 查询组 `['wiki']`,而不是 `groupsFor` 的默认分支 `['sessions']`——不映射就会误触发会话列表重拉。
- 这些事件的 **`sessionId` 是空串**。客户端必须**按 `type` 派发**,不能再用"有没有 sessionId"来判断帧是否有效(keepalive ping 是**整个字段都没有**,原生解码器仍然靠这个把它丢掉)。
- 全局变更(admin 管的 shared provider,人人可见)用 `publishForAllUsers`,内部 key 是 `user:*`,对每条流都放行。仅限真正全局、低频的编辑。

### 4.7 多副本、心跳、网关、鉴权

- **多副本**:零改动。事件本来就经 `orbit_event` NOTIFY 桥到达每个副本的本地 hub;`streamForUser` 订阅的是同一个本地 hub,所以无论用户连到哪个副本都能收到全量。
- **多端同账号(决议 Q6,确认无副作用)**:`streamForUser(userId)` 订阅的是共享 hub `Subject`,同一用户 N 个设备各开各的 SSE → 各自拿到独立的过滤 Observable,互不影响。`ownerCache` 是只读式共享、无 per-connection 可变状态。天然支持多端。
- **心跳(决议 Q5,需新增;数据面也建议补)**:服务端在控制面流上每 **~20s** 发一个 SSE 注释帧 `: keepalive\n\n`。现有解析器已忽略 `:` 注释(`SSEFrameParser.swift:50`),但**客户端需在传输层加"最后收到字节时间"看门狗**:超过 2× 心跳间隔没有任何字节 → 判定连接半死 → 主动断开重连。心跳的**真正职责是让客户端快速发现半死连接**(不是顶反代超时);它修掉当前纯靠 TCP/TLS keepalive 探活、长 idle 连接半死不自知的问题。
- **网关(决议 Q5,查证 `gateway/nginx.conf`)**:
  - `GET /api/events` 落在现有 `location /api/` 块,**已自带正确的 SSE 代理**(`proxy_buffering off` + `proxy_read_timeout 3600s` + `Connection ''` + `chunked_transfer_encoding off`)。3600s 读超时对 20s 心跳极宽松,**长连接无需改网关代理配置**。
  - **唯一要补的网关改动**:web 端 `GET /api/events?access_token=…` 会把 token 写进 nginx 访问日志。现有只有 `~ ^/api/runs/[^/]+/events$` 配了 `access_log off`,应把 `/api/events` 也纳入一个 `access_log off` 块(原生 macOS 走 `Authorization` header、URL 不带 token,不受影响)。
- **鉴权**:复用 JWT。原生 macOS 用 `Authorization: Bearer`;web EventSource 用 `?access_token=` + `@AllowQueryToken()`。每条事件已按 ownerId 过滤,天然租户隔离。


### 4.8 `sessions.list_changed`:Open 列表的提示(需声明)

背景与取舍见 [list-freshness-design.md](./list-freshness-design.md) §3。

**声明参数。** 客户端在连接时用查询参数声明自己懂这个提示:

```
GET /api/events?hints=list_changed
```

`hints` 是逗号分隔的列表(也可重复给出),目前只认 `list_changed`(`CONTROL_HINT_LIST_CHANGED`),其余值忽略。**没有声明的连接永远收不到 `sessions.list_changed`**:已发布的客户端把未知事件当作"全部重读"(Apple 全量读 Open 列表,Android 重读 5 个列表,Web 重拉会话组),每秒一次的提示会让它们在上线期间读得更多,而不是更少。

**语义。**

- 信封 `{ type: 'sessions.list_changed', sessionId: '', agentId: null, ts, data: { version } }`,用户级(`sessionId` 为空串)。
- 含义是"该账户的 Open 列表**可能**读出来不一样了",不是变更本身。客户端收到后发一次条件增量读 `GET /sessions?view=open&since=<cursor>`;版本没变时服务端回空 delta、不构建。**正确性只来自那次读**,提示丢了只是晚一点,由客户端的慢兜底读补上。
- `data.version` 是**不透明令牌**,不是 Open 列表的数据版本,也不是 `W/"ol1-…"` ETag 的一部分。它由账户的计数器总和与时钟部分(各 runner 的 id、名称、状态与是否在线,runner 当前持有后台任务的会话,分享链接,外部运行中的回合,以及各时钟阈值的计数)合成,**不含 runner 心跳**。客户端只拿它和同一连接上一条提示比较,不做任何其他用途。
- **新连接先收到一条**:每条声明了提示的流在订阅后的第一个 tick(约 1 s 内)收到一条带当前版本的提示,不管有没有变化。客户端连接前后各自会读一次列表(先后顺序不定),这第一条提示就是重连读要对齐的版本(见 [list-freshness-design.md](./list-freshness-design.md) R4);连接与读之间提交的写不会被吞进"基线"里。
- 之后,**"上次告知的版本"按流记录,不按账户**:某条流只在版本与它上次收到的不同时才收到下一条,每条流**每秒至多一条**。同一账户后连上的流不会继承别的流已经收到的版本。

**来源(不依赖任何写路径发布)。** 每个 apiserver 进程对"本进程有声明了提示的在线流"的账户:

1. 每 1 s 用一条语句(`owner_id = ANY($owners)`)读 `open_list_epoch` 的计数和(0484/0487 的计数器覆盖 Open 列表全部源表的写)。某账户的和变了,就算一次版本,变了就发。裸 SQL 写、别的副本的写、不发事件的写都会被覆盖。
2. 每 15 s 对这些账户都算一次完整版本,覆盖只随时钟翻转的阈值(runner 离线、后台任务变安静、评审窗口、升级期限、分享链接过期)。

实现在 `src/apiserver/src/realtime/open-list-hints.ts`;只读、不写、不加锁。同一时刻只有一条 tick 链:tick 进行中到来的新流,由这次 tick 结束后排下一次。多副本下每个进程只管连在自己身上的流。

**Which workspaces moved: `scopes` (opt-in, `hints=list_changed,list_scopes`).** Design and soundness argument: [list-freshness-scope-hints.md](./list-freshness-scope-hints.md) §5.1 and §6.

- A stream that also declares `list_scopes` (`CONTROL_HINT_LIST_SCOPES`) gets the same event with one more field, `data: { version, scopes? }`. `scopes` is the public ids of the workspaces whose Open lists may read differently since the previous hint to this stream, never empty. When it is absent, any list may.
- It is absent on the first hint after a connect, when an account-wide source moved (a task, a project, a decision, a tag…), when a clock threshold flipped, and when a runner's id, name, status or liveness changed.
- Such a stream gets **no hint at all** on a tick in which only rows outside every Open list moved (a completed session, a scheduled run) and no workspace depends on them.
- Where the names come from: since migration 1464 the sources that hang on one session or one workspace (`session`, `conversation_turn`, `approval`, `session_tag_link`, `scheduled_wakeup`, `watch`, `workspace`, `managed_sandbox` since migration 2473, and `session_request` for both of its sessions) bump `open_list_epoch` keys `<source>@w:<workspace>` (a row in an Open list) or `<source>@c:<workspace>` (one in none); a session's root, task or workspace change also bumps the account's `session` key. Every other source stays account-wide. The poller reads the keys apart in the same 1 s statement, and also names the workspace at the other end of each OPEN request whose peer moved, including a request whose two peers sit in one workspace, and, whenever any workspace moved, the workspaces holding an Open PENDING row (rebuilt on every `since=` read, since its queued gate counts other sessions on its runner). A row rooted in a LANDING session is not read for this: the landing's own writes move no counter, and its progress writes account-wide sources, which name no workspace.
- **The client rule:** with `scopes` present, read an Open list only if it has no workspace filter or its workspace is among the scopes, unioning the scopes of every hint in the 1 s window. Without `scopes`, read every list, as before.
- **A stream that does not declare `list_scopes`** (the shipped Mac, iPhone and Android apps) gets exactly what it got before: `{ version }` whenever the token moved. An old server ignores `list_scopes` and never sends `scopes`, so a new client on it reads every list.

**同版本只构建一次。** 一次变化会同时提示该账户的所有设备。`SessionsService.list` / `listOpenSince` 对同一 `(owner, 过滤条件(含 confinedTo 与 limit), version)` 的并发读共享一次构建:在途的读等同一个 promise,构建完成后约 5 s 内的同版本读直接用它(每个读拿一份拷贝)。

**事件摘要每事件只读一次。** `session.created/updated` 的 `ControlSessionSummary`(以及其它需要查库的事件载荷)按 hub 消息读一次,在该账户本进程的所有连接间共享;每个连接拿到的内容与各自读一次时相同。

---

### 4.9 `owner_requests.changed`: a request changed (opt-in)

```
GET /api/events?hints=owner_requests
```

`hints` is comma-separated (`list_changed,owner_requests` declares both); unknown values are ignored (`CONTROL_HINT_OWNER_REQUESTS`). **A stream that did not declare it never receives `owner_requests.changed`**, for the reason §4.8 gives: shipped clients re-read everything on a type they do not know. Nothing changes for them, and the asking session's `session.updated` is still published exactly as before.

- Envelope `{ type: 'owner_requests.changed', sessionId: '', agentId: null, ts, data: { version } }`, user-scoped (`sessionId` empty). `version` is opaque. It is a nudge to make a conditional `GET /owner-requests?state=open`, never a change to apply.
- **Derived, not published by the writers** (`realtime/owner-request-hints.ts`), like §4.8. An owner request is written by an agent's own filing and answer, the expiry sweep, a wiki being made, schedules, conditions (can't-read and still-waiting items) and secret delivery, in five services and about thirty call sites, mostly inside transactions with no commit hook. Every write moves the row's `updated_at`, so once a second one statement reads the count and newest `updated_at` of each watched account's PENDING requests (all the open list draws, through the `(owner_id, state, created_at)` index, so its cost follows what is open and not the account's history); the signal therefore covers filed, answered, expired, withdrawn, declined and any other change of a request, by any writer including a later one, and is sent after the commit.
- A new stream is told the current version about a second after it connects, whether or not anything moved; a client's connect-time read is answered against it. After that a stream is told only a version that differs from the one it holds, at most once a second (several writes in a second are one event). An event unrelated to requests (a plain `session.updated`) moves nothing and sends nothing.
- A request that passes its deadline is read as expired before the sweep writes it; the event follows the sweep's write, and a client keeps its safety read for the gap.

### 4.10 `schedule_cards.changed`: a session's schedule cards changed (opt-in)

```
GET /api/events?hints=schedule_cards
```

Declared like §4.9 (`CONTROL_HINT_SCHEDULE_CARDS`); **a stream that did not declare it never receives it**, and every event a shipped client re-reads the cards on is still published exactly as before.

- Envelope `{ type: 'schedule_cards.changed', sessionId: '', agentId: null, ts, data: { cardSessionIds, resync } }`, user-scoped. `cardSessionIds` names the sessions whose `GET /sessions/:id/schedule-cards` may read differently, at most `SCHEDULE_CARDS_CHANGED_MAX_SESSIONS` (100); a wider change is `{ cardSessionIds: [], resync: true }`, every session's cards. A nudge to re-read those cards, never a change to apply.
- **Published by the writers**, after their commit (`SchedulesService.announceCards`): every write of `SchedulesService` that moves a card, a change record or a schedule they draw — create, update, decide, pause, resume, end, remove, undo. It names the session that wrote, the session a card was asked by, and every session whose cards or records name the schedule. A run's own state (the `run` of a scheduled run's session) is not announced: it moves with that session's run, whose own `session.*` events a client follows while the run is open.
- An accelerant: what a card says by the clock alone (expiry) and a workspace rename are left to the cards' safety read.

### 4.11 `task.changed` names its rows' creators and projects (additive)

A bounded `task.changed` (`resync: false`) also carries `creatorSessionIds`: the sessions that created the rows `taskIds` names (`task.creator_session_id`), each once; and `rowProjectIds`, the projects those rows are in (`task.project_id`), each once, which a client scopes a project's integration line by. Read once per event, after the publish, for every stream of the owner. It is **absent** from a resync, from a change naming a row that is not found (deleted, another owner's), when the read fails, and from an older server — and a client that scopes a session's "Tasks created here" read by it reads that row again whenever it is absent. Every other reader ignores the field. Because the read happens on the way out, a bounded `task.changed` may reach a stream after a nudge published just after it, as a session's events already can.

## 5. 客户端设计(macOS,`src/macos`)

### 5.1 OrbitKit:`ControlPlaneStream` + 解析

- 在 `Realtime/` 下新增 `ControlEvent`(Codable,镜像 §4.2 信封)与解析(复用现有 `SSEFrameParser`,新增 `SSEDecoding.controlEvent(from:)`)。
- 新增 `ControlPlaneStreaming` 协议 + `URLSessionControlStream`(`URLSession.bytes`,带 `Authorization` header,**复用** §4.7 的看门狗式重连),与现有 `EventStreaming`/`URLSessionEventStream` 对称。纯逻辑(reducer/重连决策)放 OrbitKit 可在 Linux 上 `swift test`。

### 5.2 OrbitApp:`AppModel` 接入,撤掉轮询

- 登录成功后开一条 `ControlPlaneStream`,常驻于 `AppModel`(与现有 `startPolling` 同位置)。
- 收到事件 → 更新 `sessions` / `groups` / `menuSummary` / Dock 角标 / 发系统通知(复用现有 `SessionDelta` → `Notifications.content(for:)` 那套,但输入从"轮询前后快照 diff"换成"控制面事件"驱动)。
- **错误通知去重(决议 Q3)**:`session.error` 是错误的**唯一通知来源**。客户端在 `recoverable=false` 时**不要**再对随后的 `session.updated`(status→FAILED)重复弹通知 —— FAILED 只更新列表行,不二次通知;`recoverable=true` 的中途错误由 `session.error` 单独提示。
- **撤掉** `AppModel.startPolling` 的 4 秒列表轮询,以及 `AgentsView` 上一轮新加的 per-agent 轮询(§1.1)—— 改为:
  - 进入某个列表视图时,调一次 REST 拉快照(§4.5 的"连接时快照");
  - 之后由控制面事件做增量更新。
  - per-agent 列表 = 对同一份 `sessions` 按 `agent.id` 客户端过滤(`SessionFilter.forAgent` 已有),不再单独拉。
- **保留** per-session `ConsoleModel`/`EventStream`:聚焦 console 仍走数据面,逐字渲染不受影响。

### 5.3 后台保活与 App Nap

- 菜单栏常驻 app:一条轻量控制面连接比多条 per-session 轮询更易在后台保活、更省电 —— 又一条支持拆分方案的理由。
- 注意 macOS **App Nap** 可能在 app 后台时节流 `URLSession`。需验证后台仍能持流;必要时调整 `URLSessionConfiguration`(如 `isDiscretionary=false`、合适的 `waitsForConnectivity`)或声明活动。**此项需真机验证**(Linux 验不了)。

---

## 6. Web 客户端复用(`src/web`)

**已落地**:`src/web/src/lib/useControlPlane.tsx`,由 `AppShell` 挂载一次(每个 tab 一条流)。
与原设想有一处刻意的简化:

- 登录后开一条 `EventSource('/api/events?access_token=…')`;
- **不做 per-event `setQueryData` 增量**,而是把事件当作"去重新拉一下"的 nudge:一张
  `groupsFor(type)` 的类型前缀表决定这条事件弄脏了哪几组缓存,500ms 去抖后一次性
  `invalidateQueries`。注意其中的**成对刷新**:`agent.*` 刷 agents **和** sessions、`tag.*` 刷
  tags **和** sessions —— 改个 agent 名或标签颜色会改变会话列表行的渲染内容。
  web 的列表查询本来就在 react-query 缓存里、拉一次很便宜;原生端做原地 upsert 是因为它要
  自己维护 `sessions` 数组(§8 P7),web 没有这个负担,于是少一套易错的字段合并逻辑。
- (重)连上时**刷新全部分组**,而不只是"会话列表快照":断线期间任何一个库都可能变过,
  §4.5 的"快照 + 跟随"在这里落地为 `onopen` 里对每组各拉一次。
- 连上后列表**停掉 `refetchInterval`**:`useControlPlaneLive()` 是那些查询的轮询开关,断流即
  自动恢复轮询,所以没有该端点的老服务器照常工作(§7 的优雅回退在这里落地为一个布尔)。
- Open 列表(§4.8):流以 `?hints=list_changed` 声明提示。本连接收到第一条 `sessions.list_changed`
  后,Open 列表与 `session-counts` 只在提示上读(1 s 合并,同一列表至多一个读在途),其它事件不再读它们;
  整份(无 `limit`)的 Open 列表用 `since=` 增量读,delta 应用在服务端上次给的基底上(`lib/openListDelta.ts`)。
  项目页 panorama 的读由 `project.changed`、成员会话事件与 `task.changed` 驱动(≥ 5 s 一次),兜底 60 s。
- A session page's "Tasks created here" (`GET /sessions/:id/created-tasks`) is read on a `task.changed` that names this
  session in `creatorSessionIds` or names one of its rows (§4.11), on a resync or a change without creators, and on the
  `session.*` events of this session and of the runs of its rows; besides that, the list budget's safety read. Its schedule
  cards are read on `schedule_cards.changed` naming the session (§4.10, `hints=schedule_cards`), and, for a scheduled
  run's session while its run is open, on that session's own `session.*` events; a session's approvals and background
  jobs read neither.
- One read serves a page: the project integration line and the session detail have one interval owner each, every
  other part of the page reads the same cache entry, which the stream keeps current for the safety read's minute.
- 看门狗与原生端同构:服务端每 ~20s 一个 ping,**45s 无任何消息**判定半死并重连
  (`EventSource` 没有读超时,`onerror` 不一定触发)。

---

## 7. 向后兼容与灰度

- **纯增量**:新增端点,不改 `GET /sessions/:id/events` 与 REST 列表端点。
- **老客户端**:继续轮询,行为不变。
- **新客户端探测**:`GET /events` 404 / 连接失败 → 优雅回退到轮询(保留轮询代码到下个版本,确认线上稳定后再删)。
- **无 DB 迁移**(方案选 §4.5,不持久化控制事件)。若日后要做 §9 的 APNs 离线投递,再单独引入持久化与设备表。

---

## 8. 实施阶段拆分

| 阶段 | 内容 | 可验证产物 |
|---|---|---|
| **P1 协议层(✅ 2026-06-26 已落地)** | shared `realtime.ts`(`ControlEventType` + `ControlEvent` + 5 个 typed payload)+ OrbitKit `Models/ControlEvent.swift` 镜像(`.unknown` 兜底 + `payload(_:)` 解码) | **已验证**:shared `tsc --noEmit` 0 错 + vitest 2 passed(`realtime.spec.ts`);OrbitKit `swift test` 123 passed(+9 `ControlEventCodableTests`) |
| **P2 服务端流(✅ 2026-06-26 已落地)** | `RealtimeService.streamForUser` + ownerCache(有界 LRU)+ `buildSessionSummary`/`countPendingApprovals` + 纯映射 `realtime/control-events.ts` + `GET /api/events`(`EventsController`/`EventsModule` 入 AppModule) | **已验证**:apiserver 全量 `tsc` 0 错;`node --test` 9 passed(`control-events.spec` 纯映射 5 + `stream-for-user.spec` 集成 4:owner 过滤、session.updated 全摘要、approval 计数、transcript 丢弃)。**手测 curl SSE 待部署后在运行栈上做**(端点是 `/sessions/:id/events` 的同构镜像,已编译+单测) |
| **P3 合成生命周期(✅ 07-05)** | created/ended 于 create/restore(created)与 complete/remove(ended)发信号;终态运行状态走 session.updated 不重复发 | node --test 46 passed(realtime 13:含 created/ended 映射 + transcript 隔离) |
| **P4 心跳 + 看门狗(✅ 07-05)** | 服务端 20s keepalive(Nest @Sse 发不了 `:` 注释帧 → 改发 `{type:"ping"}` data 帧,客户端按类型丢弃、字节喂看门狗——效果等同) + OrbitKit 传输层字节看门狗(2× 间隔无字节 → 断开重连) | ControlStreamTests |
| **P5 客户端接入(✅ 07-05,macOS+iOS 共享层)** | OrbitKit `ControlEvent.swift`+`URLSessionControlStream`;`AppModel` 常驻流:连上→快照重建+停轮询tick,断→回退 4s 轮询(老服务器兼容);通知复用 SessionDelta(upsert 前后快照 diff) | swift test;真机后台保活待验 |
| **P6 web 复用(✅ 已落地)** | `lib/useControlPlane.tsx`:`AppShell` 挂一条 EventSource,按事件类别去抖 500ms `invalidateQueries`;`useControlPlaneLive()` 作为列表查询的轮询开关(连上停轮询、断流恢复) | 列表实时、轮询流量下降;断流自动回退轮询 |
| **P7 事件级 upsert(✅ 2026-08-03,起因:iOS 并发 session 多时卡顿)** | P5 的"每个事件都 `loadSessions()`"让开销随并发运行数增长(事件比 200ms 合并窗口更密 → 常驻"全量拉取+全树重渲"):现在 `session.created/updated` + `approval.*` 按 payload 原地 upsert 行(OrbitKit `SessionUpsert.swift` 纯逻辑,决议 Q2 真正落地),library 事件只刷自己的模型(对齐 web `groupsFor`);摘要装不下的字段(preview 行 / tags / pin / runningBgCount)改由**常驻** 4s tick 兜底(不再"连上就停 tick"),剩下的 nudge 合并窗口 200→500ms;agent pane 的 Open 列表改吃同一份快照(`AgentsModel.applyOpenSnapshot`),删掉第二条全量轮询 | OrbitKit `swift test`(新增 `SessionUpsertTests`);iOS/macOS 编译门在 PR 跑;真机手感待 TestFlight |

P1–P4 大多可在 Linux 上闭环(单测 + curl);P5 的运行时/后台行为需真机。

---

## 9. 能力边界:退出态通知 → APNs(已单独立项并落地)

**本方案的长连接只在 app 运行(含后台/菜单栏)时有效。** "app 完全退出了也能弹通知"需要
**Apple Push Notification service (APNs)**:客户端注册 device token,服务端持久化 token,关键
事件经 APNs 推送。这与 SSE 长连接正交,当时的建议是先做控制面流、APNs 另立项。

**该立项已完成**:服务端 `src/apiserver/src/push/push.service.ts`(token-based APNs,ES256
provider JWT)+ `DeviceToken` 表,客户端 `src/ios/Sources/Push.swift`。两条推送各司其职 ——
新建审批发 alert,角标变化发静默 background 同步 —— 触发点就挂在本文 `RealtimeService.publish()`
的一个事件子集上。详见 [cross-platform-badge-sync.md](./cross-platform-badge-sync.md)。

---

## 10. 决议记录(Resolved · 2026-06-26)

| # | 问题 | 决议 | 依据 |
|---|---|---|---|
| Q1 | 端点命名 | **`GET /api/events`** | 鉴权已隐含用户作用域,与 `/sessions/:id/events` 对称且更简洁(§4.1) |
| Q2 | `session.updated` 粒度 | **完整精简摘要**(客户端无脑 upsert) | 简单优先、不易错,体量也小;不做字段级 delta(§4.2) |
| Q3 | 运行错误通知 | **独立 `session.error` 事件** | 能携带非终态中途错误(如内容过滤)等 status 没有的信息;客户端按 §5.2 去重避免与 status→FAILED 双通知(§4.2/§4.3/§5.2) |
| Q4 | ownerCache 驱逐 | **有界 LRU(~10k)+ 终态即驱逐** | 子集事件量小、命中率高;封顶 + evict-on-ended 防囤积(§4.4) |
| Q5 | 心跳 & 网关 | **~20s 心跳 + 客户端字节看门狗**;网关 `/api/` 已正确代理 SSE,**无需改代理**,仅补 `/api/events` 的 `access_log off` | 查证 `gateway/nginx.conf`:`proxy_read_timeout 3600s` 对 20s 极宽松;心跳职责是客户端探活(§4.7) |
| Q6 | 多端同账号 | **天然支持,无副作用** | 各设备各订阅共享 hub,`ownerCache` 只读式共享(§4.7) |

---

## 11. 小结

- **协议选型:SSE 正确,不换 WebSocket/gRPC**。Orbit 是"服务端下推、客户端 REST 上行"的非对称模式,SSE 正好对口;且 `sinceSeq` 持久回放、原生 header 鉴权、已测的字节级 parser 都是现成资产,换协议要全部重造。
- **架构方向:控制面 / 数据面分离**。新增一条 per-user 常驻控制面流承载所有通知,取代列表轮询;per-session transcript 流保持不动。
- **实现成本可控**:复用 hub + NOTIFY + JWT,无新中间件、无 DB 迁移;主要新增是 `streamForUser` + ownerCache + 一个 SSE 端点 + 客户端一条流。
- **边界清晰**:退出态推送走 APNs,单独立项。
