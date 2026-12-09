# 模型档位表：按模型定档，取代模型家族（设计）

状态：设计稿（2026-12-02）。看板：`docs/mocks/model-tier-table/board.html`（定档）、`docs/mocks/model-tier-table/admin.html`（Admin 配置）。
owner 2026-12-02 定了：后继沿用上一版档位；Codex 也按模型表；A2；B1；表进数据库、在 Admin 配置；每日新模型任务直接写表。

> **表会按表现自己调整（见 [`model-tier-adaptive-design.md`](./model-tier-adaptive-design.md)，下称「自适应设计」）。** 一行的档位不再只由人改：每天一次的任务按首次运行的通过情况
> 给一行加一档或去一档（只有 S 的行改为 benched，不再自动选它），也记录每个「行 × 档」的状态。自动改过的行在 `base_tiers`
> 里记着人最后设的档位；Admin → Model tiers 上可以撤销、锁定、放回，三个开关是 Adaptive tiers、Tier trials、Own-tier
> exploration（自适应设计 §4、§7、§8）。

## 1. 为什么改

今天 `MODEL_FAMILY_TIERS`（`src/apiserver/src/tasks/model-routing.ts`）按**家族**定档：一条正则对一组 id，每档取该家族
**版本号最新**的那个。owner 2026-12-02：同一家族里的模型性能也可能差很多，不该有「家族」这个概念，应该是
**模型 → 档位 → 匹配规则**（同一个模型在不同引擎、不同 key 上 id 写法不同）。

用 HPC runner 今天真实上报的目录（67 个 id）对照现在的规则，问题都是「家族」带来的：

| 现象 | 原因 |
|---|---|
| gemini key 上 `gemini-4-carbon`、`gemini-4-hydrogen`、旧的 `gemini-3.1-pro` 都是 L/XL | 「Gemini」正则把一切非 Flash 的 Gemini 都算 Pro 级；key 的模型逐个按家族定档（`familyTier`） |
| 内置 Antigravity 上三个 Gemini 4 只取一个进 L/XL，取谁只看目录顺序，另两个显示「Older」 | 内置目录每档只取家族里版本号最新的；三者版本号相同，打平就看排列 |
| GPT-6 七个 id、`deepseek-v4-*` 全无档位 | 测评过的家族只能钉死到 id，钉死后新版本就进不来 |
| OpenCode 的 `opencode/*` 永远匹配不上 | 正则从 `^` 开始，不认前缀 |
| `kimi-k3` 在 L/XL 要靠 `unless` 特例顶替 | 家族只能整体有档或无档，表达不了「替补」 |

Claude 引擎的内置表（`DEFAULT_MODEL_TIER_TABLE.claude`）按前缀 `claude-opus-`、`claude-sonnet-` 取，也是家族；
Codex 是「默认模型 × 四档 effort」，不看模型是谁。

## 2. 新模型：一张模型表

```ts
interface ModelTierRow {
  model: string;                                   // 'Claude Opus 5.5'：给人看的名字
  ids: readonly string[];                          // 这个模型的各种 id 写法：['kimi-k3', 'kimi-code/k3']
  tiers: Partial<Record<'S' | 'M' | 'L' | 'XL', string>>;  // 档 → effort
  measured: string | null;                         // 对着档位基准测评的日期；null = 没测过
}
export const MODEL_TIER_TABLE: readonly ModelTierRow[];   // 顺序 = 同一档里的优先顺序
```

- **同一档的先后只看表里的顺序。** 没有「取最新」，没有正则。
- **所有引擎共用这一张表**：Claude、Codex、Kimi Code 的内置表一并去掉（owner 2026-12-02 定 Codex 也按模型表）。
- 每档的 effort 写在行里，一个模型在不同档可以不同（Kimi K3：S low、M high）；仍按模型自己报的等级夹取（`clampEffort`）。
- Fable / Opus 的周额度闸门按 id 前缀判断账号窗口，那是 Anthropic 账号的事实，不属于定档，不变。

## 3. 匹配规则

一个目录 id 按顺序找它的行，找到即停：

1. **owner 的档位**（`builtinModelTiers`；key 上的 `model_provider.model_tiers`）和 **preset 自带的档位**：和今天一样优先。
2. **id 相同**：`modelRuleKey(id)`（`runner-api/model-identity.ts`，今天只用于显示）等于某行任一 id 的 key。它去掉
   大小写、`vendor/` 前缀（`opencode/x`、`kimi-code/k3`）、Cursor 变体 `[context=1m]`、DeepSeek Harness 的 token
   外壳，并把 `5.5` 写成 `5-5`。Antigravity 的 `-high` 等级后缀照旧由调用方先去掉（`antigravityBaseModel`）。
   `kimi-code/k3` 去掉前缀是 `k3`，和 `kimi-k3` 不同：这类写法差异直接列进行的 `ids`。
3. **后继版本**（owner 2026-12-02 定「暂时沿用上一版的档位」）：把 id 的 key 拆成「模板 + 版本号」——版本号是第一段
   只由数字和 `-` 组成的部分，其余是模板（`gpt-5-6-sol` → `gpt-{v}-sol`，版本 [5, 6]）。模板和某行一样、版本更高的 id，
   **每行只取版本最高的那一个**，沿用该行的档位，标「沿用 <行名> · 未测评」。名字不同的同版本模型（`gemini-4-hydrogen`
   对 `gemini-4-neon`）模板不同，**不**沿用。表里已有自己一行的 id 不算后继。
4. 都不是：**无档位**。路由不自动选它，只能按名字固定，或由 owner 在设置里给它定档。

DeepSeek 学到的身份（`model_identity` 表）不参与路由：它是异步、由模型判断的，路由要确定、可复现。

### 用今天的真实目录跑一遍（原型 `/var/tmp/model-table-mock/proto.mjs`）

- id 命中 15 个：四个 Claude、三个 GPT-5.6、`kimi-k3` / `kimi-code/k3`、`kimi-k3.1-pro`、`gemini-4-neon`、
  `gemini-3.8-flash`、`gemini-pro-orchestrator-neon`、`deepseek-flash` 和它的 Harness token。
- 沿用 3 个：`gpt-6.2-sol` ← GPT-5.6 Sol，`gpt-6.1-terra` ← GPT-5.6 Terra，`gpt-6-luna` ← GPT-5.6 Luna。
- 无档位：`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-3.1-pro`、`gemini-3.7/3.6-flash`、`gpt-6.2-astra`、
  `kimi-k3.1-pro-highspeed`、`deepseek-v4-*`、Qwen / GLM / MiniMax 等。

**自动调整之后的档位怎么落到各处**：引擎目录读表里的行；key 自己的模型列表只在模型原来就站在被改的那一档时跟着走，
学到的改动优先于 preset 带的档位；owner 手工设的档位永远不动（自适应设计 §7.3，取代上面第 1 条里 preset 档位的优先级）。

## 4. 初始表（从今天的规则平移）

| # | 模型 | S | M | L | XL | ids | 测评 |
|---|---|---|---|---|---|---|---|
| 1 | Claude Sonnet 5.5 | low | medium | | | `claude-sonnet-5-5` | |
| 2 | Claude Fable 5.2 | | | high | max | `claude-fable-5-2` | 2026-11-21 |
| 3 | Claude Opus 5.5 | | | high | max | `claude-opus-5-5` | |
| 4 | Gemini 3.8 Flash | low | medium | | | `gemini-3.8-flash` | |
| 5 | Gemini 4 Neon | | | high | max | `gemini-4-neon` | |
| 6 | Claude Haiku 5.5 | low | | | | `claude-haiku-5-5` | |
| 7 | Kimi K3.1 Pro | | | high | max | `kimi-k3.1-pro`, `kimi-code/k3.1-pro` | |
| 8 | Kimi K3 | low | high | high | max | `kimi-k3`, `kimi-code/k3` | |
| 9 | Gemini Pro Orchestrator Neon | | | high | max | `gemini-pro-orchestrator-neon` | 2026-11-21 |
| 10 | DeepSeek V4.1 Flash | low | medium | | | `deepseek-v41-flash-1017`, `deepseek-v4-1-flash-free`, `deepseek-flash` | 2026-11-21 |
| 11 | Grok 4.7 | low | medium | | | `grok-4.7` | 2026-11-21 |
| 12 | GPT-6.2 Sol | low | medium | | | `gpt-6.2-sol` | |
| 13 | GPT-6.1 Terra | low | medium | | | `gpt-6.1-terra` | |
| 14 | GPT-6 Luna | low | medium | | | `gpt-6-luna` | |
| 15 | Gemini 4 Carbon | | | high | max | `gemini-4-carbon` | |
| 16 | Gemini 4 Hydrogen | low | medium | | | `gemini-4-hydrogen` | |
| 17 | Gemini Pro Orchestrator | | | high | max | `gemini-pro-orchestrator` | |
| 18 | Gemini Pro Orchestrator Argon | | | high | max | `gemini-pro-orchestrator-argon` | |
| 19 | GPT-6.2 Astra | | | high | max | `gpt-6.2-astra` | |

第 10 行由迁移 2181 改成现在的名字和三个 id（owner 2026-12-03 定）：`model_identity` 种子（迁移 1433）里这三个写法是同一个模型。

第 12–18 行来自迁移 2191（owner 2026-12-03 定），都未测评：

- 第 12–14 行原是 GPT-5.6 Sol / Terra / Luna（测评 2026-11-21），原地换成生产环境现在提供的 6.x：位置和档位不变，
  测评日期清空；5.6 的 id 不再在表里，也就没有档位。只改仍是种子 id 的行（管理员改过的保持原样）。
- 第 15–18 行是新增的 Gemini，档位按「旗舰 L/XL；中型或快速 S/M；小型 S；拿不准取低」定，来源写在行的 `source_url`：
  - Carbon：Google 称它是自家最强的模型
    （<https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-carbon/>）。
  - Hydrogen：Google 定位为快速的日常主力
    （<https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-hydrogen/>）。
  - `gemini-pro-orchestrator`：Antigravity 的 Orchestrator，由 Gemini 4 Carbon 做规划、Hydrogen 执行
    （<https://antigravity.google/docs/models/>，写明的是 Gemini Enterprise / ADC 下的组合）。
  - `gemini-pro-orchestrator-argon`：由 Gemini 4 Argon 做规划的 Orchestrator。Antigravity CLI 的更新日志写了
    Orchestrator (Argon) 这个名字（<https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md>）；
    id 本身在 Google 的网页上没有列出，只在 `agy` 1.5.22 的程序里能看到。
- 两个 Orchestrator 和第 9 行 Neon 不是同一模型的两种写法，也不比它新（规划模型不同，Neon 是三者里最新的），所以各占一行。
- 新行排在表尾：GPT 保持 12–14，已有各行之间的先后不变，没测过的新模型在它的档里排在后面。表里已经有别的行占了某个
  id 时，迁移不再添它；位置接在当时的最后一行之后。

第 19 行来自迁移 2193（owner 2026-12-03 定），未测评：

- GPT-6.2 Astra：OpenAI 称它是自家旗舰、给最难项目用的前沿模型，所以 L/XL
  （<https://openai.com/index/introducing-gpt-6-2-astra-sol/>，模型页 <https://developers.openai.com/api/docs/models>）。
  它不是哪一行的另一种写法：同时发布的 GPT-6.2 Sol 是价格不同的日常模型，表里也没有别的 Astra。
- `gpt-6.1-sol`、`gpt-6-sol` 不入表：它们是 GPT-6.2 Sol（第 12 行）的旧版本，owner 对被取代的 5.6 id 也是移出表。
- 新行排在表尾。表里已经有别的行占了这个 id 时，迁移不添它。

去掉的：Composer（`composer-\d`，今天没有 Cursor 目录可查它测的是哪个 id，等 Cursor 解封后补一行）；
`gpt-oss-120b` 照旧不入表（S 档全挂）。

## 5. 行为变化

- **Codex 的 L/XL 只有 GPT-6.2 Astra**：Sol、Terra、Luna 行只到 S/M（GPT-5.6 在 2026-11-21 测评 XL 未过，迁移 2191
  换成的 6.x 行沿用这两档）；迁移 2193 之前表里的 GPT 都不上 L/XL。原先按家族定档时 Codex 是默认模型 high / xhigh。
- **Kimi K3 在 L/XL 永远是 K3.1 Pro 之后的替补**，不再是「目录里没有 Pro 才顶上」；Pro 因额度或健康被拿掉时 K3 会接上。
- **旧版本不再自动让位给新版本**：`gemini-3.7-flash` 今天显示「Older · uses gemini-3.8-flash」，以后就是无档位。
- **失败升档的「上一次算几档」**（`priorLevel`，只用于没记档的旧 run）：查表取该行最低档，不再按前缀。Sonnet 的旧 run 从 M 变成 S。

## 6. 客户端

Tier 列（web `ModelTiers.tsx` / `subagentTiers.ts`，Mac `SubagentSettings.swift`，Android `Subagents.kt`）：

- 去掉 `supersededBy` 和「Older · uses <newest>」。
- 新增 `inheritedFrom`：沿用的后继显示 `S · M · Inherits GPT-5.6 Sol · Unmeasured`，可以像未定档的模型一样由 owner 改档；
  owner 一改，就成了 owner 的档位，不再显示沿用。

## 7. 已定（owner 2026-12-02）

- **A2**：沿用的后继紧跟在它的前一版**前面**（新版通常更强）：`gpt-6.2-sol` 先于 GPT-5.6 Sol。
- **B1**：Kimi K3 一行四档，L/XL 排在 K3.1 Pro 之后作替补，不要 `unless` 特例。

## 7.1 表进数据库，在 Admin 配置

- 表 `model_tier`：`position`（全表一个顺序）、`name`、`ids text[]`、`rule_keys text[]`（`modelRuleKey(ids)`，跨行唯一由服务端检查）、
  `tiers jsonb`（档 → effort）、`measured_on date null`、`added_by`（`initial` / `admin` / `schedule`）、`added_by_id`、`source_url`、`updated_at`。
  迁移写入 §4 的行（2143 的初始 14 行，2181、2191、2193 改动和添加）；代码里不再有档位表。
- 路由读表的内存副本；本进程写入后立刻刷新，其他 apiserver 进程约 30 s 内重读。路由函数仍是纯函数：表作为输入传进去。
- Admin → Server → **Model tiers**（`AdminRoleGuard`，和 Users 同一道门）：表（拖动改顺序、每档 effort、IDs、Measured、Added by）、
  编辑框（Name、IDs、Sizes、Measured）、Delete，以及 **On this server now**（今天目录里每个 id 用到哪一行，可一键 Add as model）。
- 接口：`GET/POST /admin/model-tiers`、`PATCH/DELETE /admin/model-tiers/:id`、`PUT /admin/model-tiers/order`。
- 每日新模型任务**直接写表**：Admin 接口不接受 PAT（`PatForbidden('ADMIN')`），所以给它一个 MCP 工具 `model_tier_add`：只在
  会话的 owner 是 admin 时可用，只能加行（记 `added_by = schedule`、来源链接、未测评），新行放在表的最后。
- 每个人在 Providers 里给自己定的档（`builtinModelTiers`、key 的 `model_tiers`）仍然优先于这张表。
- 这张页面上的自适应部分（开关、每个格子的状态、标记、撤销 / 锁定 / 放回 / 历史）和个人视图里的
  `learned from N runs` 标记见自适应设计 §7.4、§7.6。

## 8. 落地（按代价排）

0. 数据库：`model_tier` 表 + 迁移写入初始 14 行；Admin 接口、`model_tier_add` 工具、Admin → Model tiers 页（§7.1）。
1. apiserver：读 `model_tier` + 匹配（id、后继），替换 `MODEL_FAMILY_TIERS`、`familyNewest`、`familyTier`、
   `DEFAULT_MODEL_TIER_TABLE`、`markSuperseded`；`priorLevel` 查表；spec 跟着改。
2. shared DTO：`supersededBy` → `inheritedFrom`（老客户端读不到新字段就显示无档位，不报错）。
3. web、Mac、Android 的 Tier 列文案和测试。
4. 文档：`docs/subagent-design.md` §4.2、`docs/model-routing-design.md` 的档位表、`mcp.go` 和 coordinator 开场里的「Fable · high, else Opus」。
5. 每日新模型定时任务的 prompt：从「加家族」改为「加一行：模型、档位、ids」。
