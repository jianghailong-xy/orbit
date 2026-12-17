<h1 align="center">Orbit — 智能体任务控制中心</h1>

<p align="center"><strong>自托管的编程智能体任务控制中心</strong></p>

<p align="center">
  在你自己的机器上运行编程智能体。计划、历史与控制，集中在一个自托管的地方。
</p>

<p align="center">
  <a href="README.md">English</a> ·
  简体中文
</p>

<p align="center">
  <a href="https://github.com/jianghailong-xy/orbit/releases"><img alt="GitHub release" src="https://img.shields.io/github/v/release/jianghailong-xy/orbit?include_prereleases&sort=semver"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-3370ff"></a>
  <a href="https://github.com/jianghailong-xy/orbit/actions/workflows/client.yml"><img alt="Native client CI" src="https://github.com/jianghailong-xy/orbit/actions/workflows/client.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="https://orbitd.io">orbitd.io</a> ·
  <a href="https://orbitd.io/download">下载</a> ·
  <a href="#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B">快速开始</a> ·
  <a href="docs/90-second-demo.md">90 秒演示</a> ·
  <a href="docs/README.md">文档</a> ·
  <a href="docs/self-hosting.md">自托管</a> ·
  <a href="SECURITY.md">安全</a> ·
  <a href="CHANGELOG.md">更新日志</a>
</p>

<p align="center">
  <img alt="浏览器和 iPhone 上的 Orbit：左侧是一个项目的会话列表，中间是一次正在进行的智能体运行" src="docs/readme/01-hero.jpg" width="900">
</p>

Orbit 面向已经在用编程智能体处理私有代码或内部系统的小型工程与基础设施团队；需要在多台机器间协调多个
智能体会话的个人重度用户也是很好的次要受众。它让工作跨会话、跨机器、跨上下文窗口保持可见且可恢复，而执行
始终发生在你选择的机器上。

> [!NOTE]
> **托管或自托管：** 立即在 [orbitd.io](https://orbitd.io) 试用 Orbit——注册对所有人开放，开箱即有
> **Orbit Cloud** 托管运行器，也可以接入你自己的机器（pre-1.0，尽力而为，无 SLA）。如果要改为在自己的
> 基础设施上运行控制面，请按[快速开始](#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B)操作：由你运行服务器、注册
> 运行器、安装并认证智能体运行时，并自行选择访问控制、TLS、备份与主机加固。无论哪种方式，Orbit 负责协调
> 和监督编程智能体——它不是免配置的自主编程服务，你自己的运行器主机也不是安全沙箱。

## 三个发布场景

命名与顺序遵循[发布信息简报](docs/messaging-brief.md)。

**1. 比聊天更持久的工作。** 把跨多天的迁移、重构或测试修复变成持久的任务图。依赖关系、评论和会话历史能
在上下文限制、重启和关闭浏览器之后保留下来，下一个会话无需重建计划即可继续。

**2. 并行智能体，无检出冲突。** 把待办拆分到多个运行器，每个会话一个独立的 git worktree。智能体并行
工作；由你审查 diff 并决定合并什么。worktree 能防止文件冲突，但它不是安全边界。

**3. 访问私有基础设施。** 把运行器放在已经拥有代码仓库、内部 CLI、VPN 或集群访问权限的机器上。运行器
向外连接，高风险命令可以先以审批卡片的形式出现，再继续执行。运行器账户仍拥有你授予它的操作系统访问权限。

## 功能导览

以下所有内容都是同一台服务器在网页应用和 iPhone 应用中的样子。macOS 和 Android 客户端展示相同的页面。
带解说的完整走查见 [90 秒演示](docs/90-second-demo.md)。

<table>
  <tr>
    <td width="50%"><img alt="一个项目页面，包含目标、验收标准和任务计数" src="docs/readme/02-projects.jpg"></td>
    <td width="50%"><img alt="一个项目的任务图，展示任务之间的依赖关系" src="docs/readme/03-task-graph.jpg"></td>
  </tr>
  <tr>
    <td><b>以项目来规划工作。</b>一个目标、它的验收标准，以及智能体一路执行到完成的任务。</td>
    <td><b>看清工作如何衔接。</b>依赖关系决定下一步运行什么；前置条件未完成，什么都不会开始。</td>
  </tr>
  <tr>
    <td><img alt="一台机器的实时 CPU、内存和磁盘，以及 iPhone 上的机器列表" src="docs/readme/04-machines.jpg"></td>
    <td><img alt="会话中的模型选择器，网页端和 iPhone 端" src="docs/readme/05-models.jpg"></td>
  </tr>
  <tr>
    <td><b>每台机器都在一个控制台里。</b>笔记本、构建服务器，以及开启
      <a href="docs/self-hosting.md#managed-runners">托管运行器</a>（Orbit Cloud）后的沙箱化云运行器。</td>
    <td><b>为每件工作选对模型。</b>Claude Code、Codex、OpenCode、Kimi、DeepSeek 等，按会话选择。</td>
  </tr>
  <tr>
    <td><img alt="一次会话的实时实录，包含命令、文件改动和测试结果" src="docs/readme/06-live.jpg"></td>
    <td><img alt="一个等待确认的任务，附有验收标准和运行记录" src="docs/readme/07-approve.jpg"></td>
  </tr>
  <tr>
    <td><b>实时观看每一次运行。</b>命令、文件改动、测试与回答，发生时即呈现。</td>
    <td><b>一键批准。</b>智能体在关键环节等你；无论身在何处，由你决定。</td>
  </tr>
  <tr>
    <td><img alt="一个由智能体撰写的 Wiki 页面，带有目录" src="docs/readme/08-wiki.jpg"></td>
    <td><img alt="网页端和 iPhone 端的 Drive 文件夹" src="docs/readme/09-drive.jpg"></td>
  </tr>
  <tr>
    <td><b>由智能体维护的 Wiki。</b>约定、设计笔记和操作指南，从代码中写出并持续更新。</td>
    <td><b>文件，无处不在。</b>智能体读写的规格、报告和素材，在每台设备上可用。</td>
  </tr>
</table>

## Orbit 的工作原理

<p align="center">
  <img alt="客户端通过 REST 和 SSE 与 Orbit 服务器通信；你的机器上和 Orbit Cloud 中的运行器向外连接到服务器的 runner link，驱动 Claude Code 或 Codex 之类的执行框架，执行框架通过 orbit mcp 调用 Orbit 的工具并调用模型 API；托管运行器还能把账户的 Drive 挂载为本地文件夹，一个运行器上的会话可以调用另一个运行器上的子代理，由服务器中转" src="docs/readme/10-architecture.jpg" width="900">
</p>

1. **你描述工作**：在网页应用、Mac、手机或 Android 上——一次与智能体对话的会话、一个任务，或者一个带验收
   标准和任务图的项目。服务器在任何执行开始前先把它存下来。
2. **运行器接手。** 运行器与服务器保持一条长开的 WebSocket，所以服务器无需任何连入运行器的通道。你自己
   机器上的运行器能看到那台机器能看到的一切：它的代码仓库、CLI、VPN 和凭据。开启 Orbit Cloud 后，托管
   运行器也可以接手工作。一个运行器上的会话还可以调用另一个运行器上的子代理——从你的机器到 Orbit Cloud
   或反向，由服务器中转请求和结果（[详见下文](#%E5%A4%9A%E5%8F%B0%E6%9C%BA%E5%99%A8%E5%8D%8F%E5%90%8C%E5%AE%8C%E6%88%90%E4%B8%80%E9%A1%B9%E5%B7%A5%E4%BD%9C)）。
3. **运行器启动一个执行框架**（Claude Code、Codex、OpenCode、Kimi 等），可选地放在它自己独立的 git
   worktree 中。执行框架直接调用它的模型（使用某些账号池时经由服务器的模型网关），并通过 `orbit mcp`
   使用 Orbit 的工具来登记任务、更新 Wiki、读写 Drive，以及向你请求决策。在 Orbit Cloud 运行器上开启
   Drive 后，Drive 还会挂载为本地文件夹 `~/Drive`：智能体像读写任何其他文件一样读写你的文件，没有上传或
   下载步骤。
4. **你观察并决策。** 实录实时流向每一块屏幕。被权限模式拦下的命令会以审批卡片的形式等待，直到你允许或
   拒绝；你也可以中断或调整一次运行的方向。
5. **记录留存。** 会话、任务结果和评论都留在服务器上，因此下一个会话——在任何运行器上——从计划继续，而
   不是从丢失的上下文窗口重来。由你审查改动并决定合并什么。

### 多台机器协同完成一项工作

<p align="center">
  <img alt="一个项目的协调者通过 Orbit 服务器把任务分派给一台 Linux 构建服务器和一个 Orbit Cloud 运行器；iOS 任务在 Linux 服务器上的会话调用一台 Mac 上的子代理来构建和测试，并拿回由服务器中转的结果" src="docs/readme/11-many-machines.jpg" width="900">
</p>

不同机器上的智能体通过服务器协作，从不直接相连：

- **项目。** 项目的协调者会话把目标拆成带依赖关系的任务。每个任务在被指派的智能体上运行，因此 iOS 应用
  可以在 Linux 服务器上编写，而文档在 Orbit Cloud 上撰写，任务会等它依赖的任务完成。每个完成的任务都会
  对照项目的验收标准汇报它证明了什么，由协调者审查。
- **子代理。** 任何会话都可以请另一台机器承担它的一部分工作。iOS 任务在 Linux 服务器上的会话没有
  Xcode，于是它以 `needs: ["os:darwin"]` 把构建和测试委派给一个子代理，由它挑选一台 Mac；也可以直接
  指定要用的智能体。会话继续运行，并在子代理完成时被其结果唤醒。
- **消息。** 一个会话可以向另一个会话、或项目的协调者提问并等待回复。

## 在 orbitd.io 上试用

如果你想先不搭建服务器就试用 Orbit，[**orbitd.io**](https://orbitd.io) 是我们运营的托管 Orbit 实例。
注册对所有人开放。

- **用 Orbit Cloud 立即开始：** 每个账户都有一个托管的 **Orbit Cloud** 运行器——一个空闲时休眠、收到
  消息时唤醒的沙箱化云运行器——因此你无需先准备机器就能运行会话。
- **同时接入你自己的机器：** 在任何笔记本、工作站或私有服务器上安装运行器，并用你的 `orbitd.io` 账户
  登记它；当工作需要你本地的代码仓库、CLI、VPN 或凭据时就用它。运行器通过 WebSocket 向外拨号，你本地的
  引擎登录信息留在你的机器上。
- **网页与原生应用：** 在浏览器中使用 `orbitd.io`，或在
  [orbitd.io/download](https://orbitd.io/download) 下载 macOS、iPhone/iPad 和 Android 应用。原生客户端
  默认连接 `orbitd.io`，也可以指向任何自托管服务器。

`orbitd.io` 是 pre-1.0、尽力而为的托管服务，无 SLA。如需私有部署控制面并完全拥有你的数据，请按下文自托管
Orbit。

## 快速开始

从一台全新的 Linux 主机到一个在线运行器和第一个任务。在 HTTPS 和主机管控就位之前，让服务器和运行器保持
在私有网络内——见[加固指南](docs/self-hosting.md)和[安全政策](SECURITY.md)。

### 1. 启动控制面

需要带 Compose 插件的 Docker Engine、Git 和 OpenSSL（无需 Node 或 Go）。

```bash
git clone https://github.com/jianghailong-xy/orbit.git
cd orbit
# 建议：固定到一个经过审阅的发布标签（包版本加 v 前缀）
# git checkout vX.Y.Z
scripts/install-server.sh
docker compose ps
```

打开 <http://localhost:2086>。第一位访客会被重定向到 `/setup` 并成为管理员。

<details>
<summary>安装脚本做了什么，以及可选项</summary>

- 写入 `.env`（各项密钥独立生成，绝不提交），配置
  [runner link](docs/self-hosting.md#runner-link)，构建镜像并启动整套服务。runner link 不需要自己的端口
  或证书：运行器通过与网页相同的端口访问它，网页加密的地方它同样加密。
- **公网源地址：** 面向网络的部署，在构建网页镜像之前提供外部 HTTPS 源地址：
  `scripts/install-server.sh --public-origin https://orbit.example.com`（或在 `.env` 中设置
  `PUBLIC_ORIGIN`）。
- **托管运行器**（[Orbit Cloud](docs/self-hosting.md#managed-runners)）默认关闭，除非传入
  `--managed-runners`。开启后，每个账户登录时都会得到自己的运行器——本机 Docker 上的一个容器。开放注册
  之前，请先阅读谁会得到运行器，以及一个容器能隔离到什么程度。
- **源码归档：** 构建会用检出的提交为可下载的运行器打标。没有 Git 元数据时，显式指定：
  `ORBIT_SOURCE_SHA=<40 位提交哈希> docker compose up -d --build`。不要把它写进 `.env`，否则升级后会
  过期。
- **手动方式：** 按[自托管](docs/self-hosting.md#1-configure-the-deployment)的描述写好 `.env`，然后运行
  `docker compose up -d --build`。

</details>

### 2. 添加运行器

在网页 UI 中打开 **Infrastructure → Add → Register a machine**，选择 Linux 或 macOS，然后**在拥有代码
仓库、内部工具、VPN 和智能体凭据的那台机器上**运行它给出的命令：

```bash
curl -fsSL http://localhost:2086/install.sh | bash
```

它会下载静态运行器、运行 `orbit register`，并打开（或打印）一个浏览器审批 URL。批准这台机器；第一次心跳
后 UI 会显示 **Runner online**。然后检查运行器：

```bash
orbit status
orbit doctor   # 哪些引擎已安装并登录？
```

在运行器上安装并认证至少一个受支持的运行时；Orbit 不会把引擎凭据搬到控制面。开启托管运行器后，每个账户
已经有一个运行器，运行时登录后即可接手会话——当工作需要某台机器的代码仓库、网络或凭据时，再注册你自己的
机器。

<details>
<summary>非交互式注册</summary>

登录状态下，用 `POST /api/runners/enrollment-tokens` 创建一个一次性登记令牌（网页 UI 没有对应按钮，个人
访问令牌会被拒绝），并把它传给 `orbit register --token`。绝不要把长期有效的运行器令牌放进源码仓库。

</details>

### 3. 运行第一个任务

选择 **Create a workspace**，选中运行器，并指向一个 Git 检出——如果不想用私有项目，也可以把很小的
[演示仓库](examples/demo-repo/)复制成一个独立仓库。创建一个任务，例如“运行测试并解释结果”，把它指派给
这个工作区并启动。即使你关掉浏览器，任务图、实录、审批和结果也都留在 Orbit 里。

下一步：升级、备份、TLS 和故障排查见[自托管](docs/self-hosting.md)。
[净室安装记录](docs/evidence/clean-install-2026-09-29.md)展示了这条路径的一次带日期、脱敏的完整执行——
精确提交、工具版本、耗时，以及提供商可用性在哪里挡住了第一个真实任务。

## Orbit 提供什么

| 需求 | Orbit 的答案 |
| --- | --- |
| 比聊天更持久的工作 | 持久的项目、任务列表、依赖关系、评论、可恢复的会话和可搜索的历史 |
| 并行工作 | 可选的每会话 git worktree、diff 审查，以及明确的人工合并决定 |
| 私有基础设施 | 向外连接的运行器，部署在你选择开放的代码仓库、CLI、凭据、VPN 和内部网络旁边 |
| 人工控制 | 权限模式、实时审批卡片、状态、用量，以及中断或调整一次运行的能力 |
| 多种运行时 | Claude Code、Codex、Kimi Code、Antigravity CLI、OpenCode、DeepSeek Harness、Cursor CLI、Grok Build 和 Pi，以及配置过的兼容提供商 |
| 多块屏幕 | 响应式网页 UI，加上原生 macOS、iPhone/iPad 和 Android 客户端（[orbitd.io/download](https://orbitd.io/download)） |

Orbit 负责协调和监督智能体；它不保证智能体在没有审查、审批或人工合并决定的情况下正确完成工作。

## 架构与安全

图示见 [Orbit 的工作原理](#orbit-%E7%9A%84%E5%B7%A5%E4%BD%9C%E5%8E%9F%E7%90%86)。

- **控制面：** NestJS、Prisma 和 PostgreSQL，管理用户、工作区、会话、项目、任务、审批、运行器、附件和
  用量。
- **运行器：** 一个小型静态 Go CLI，注册机器、领取工作、驱动选定的本地运行时，并上报心跳、实录、审批和
  结果。
- **执行框架：** 运行器为每个会话启动的编程智能体（Claude Code、Codex、OpenCode、Kimi 等）。它从运行器
  直接调用自己的模型（使用某些账号池时经由服务器的模型网关），并通过 `orbit mcp`（由运行器经 stdio
  提供）使用 Orbit 的工具（任务、Wiki、Drive、审批）。
- **Orbit Cloud：** 可选的[托管运行器](docs/self-hosting.md#managed-runners)，默认关闭：每个账户一个容器
  （服务器主机上的 Docker，或 Kubernetes），空闲时休眠，像任何其他运行器一样连接服务器。
- **客户端与网关：** Vite/React 网页端、macOS 和 iPhone/iPad 共用的 SwiftUI 客户端，以及 Android 客户端；在
  Compose 部署中，nginx 以同一源地址提供网页、`/api` 和运行器链路。

运行器向外连接；控制面无需对运行器的任何入站访问。这是一种网络拓扑，不是沙箱：智能体进程继承运行器
OS 账户的权限。请使用最小权限账户、独立密钥、网络暴露前先上 HTTPS、异地备份和经过演练的恢复。接入敏感
基础设施之前，请阅读[架构](docs/architecture.md)、[安全](SECURITY.md)、
[自托管加固](docs/self-hosting.md)和 [HUMAN_ONLY 权限](docs/human-only-authority.md)。

## 常见问题

<details>
<summary><strong>Orbit 有托管服务吗？</strong></summary>

两种方式任选：

- **托管（`orbitd.io`）：** 在 [orbitd.io](https://orbitd.io) 注册——对所有人开放。它包含 **Orbit
  Cloud** 托管运行器，可以立即开始，你也可以把自己的机器注册到它上面。原生 macOS、iPhone/iPad 和
  Android 应用默认连接 `orbitd.io`。`orbitd.io` 处于 pre-1.0 阶段，尽力而为，无 SLA。
- **自托管：** 自己运行控制面和 PostgreSQL（见[快速开始](#%E5%BF%AB%E9%80%9F%E5%BC%80%E5%A7%8B)），并决定
  它们在哪里可达。附带的 Compose 网关仅支持 HTTP，只是一个起点；把它暴露到网络之前，请在前面加上 TLS
  和访问控制。

</details>

<details>
<summary><strong>我的模型或引擎凭据会离开运行器吗？</strong></summary>

受支持的编程智能体 CLI 使用运行器本地的配置和凭据。控制面存储协调所需的元数据和实录；提供商行为和计费
仍是提供商的责任。自托管的 Codex 池是另一项控制面功能，文档见[自托管](docs/self-hosting.md)。

</details>

<details>
<summary><strong>worktree 是安全沙箱吗？</strong></summary>

不是。它减少并发会话之间的检出冲突。进程仍以运行器 OS 账户运行，能访问该账户能访问的一切。当信任边界有
要求时，请使用单独的最小权限主机或账户。

</details>

<details>
<summary><strong>如果运行器或浏览器掉线会怎样？</strong></summary>

任务图和会话历史存在控制面里。停止发送心跳的运行器会被视为离线，其他符合条件的运行器可以继续排队中的
工作。恢复行为、模型特性和用量数据因引擎和提供商而异，依赖之前请先验证你需要的行为。

</details>

<details>
<summary><strong>支持哪些智能体运行时？</strong></summary>

Claude Code、Codex、Kimi Code、Antigravity CLI、OpenCode、DeepSeek Harness、Cursor CLI、Grok Build 和 Pi。
运行时必须在运行器上安装并认证；`orbit doctor` 是第一步诊断。不承诺各引擎之间的功能对齐。

</details>

<details>
<summary><strong>可以不用 Docker 运行服务器吗？</strong></summary>

开发时可以——见[本地开发](#%E6%9C%AC%E5%9C%B0%E5%BC%80%E5%8F%91)。文档化的运维路径是 Docker Compose，
因为它把网关、API、PostgreSQL 和备份 sidecar 放在一起。

</details>

## 项目状态与发布

Orbit 是一个 **pre-1.0、积极开发中的开源项目**。部署请固定到带标签的发布版本，更换版本前请审阅升级说明。
最新发布的版本会获得尽力而为的安全修复；`main` 是开发分支，更早的版本不受支持。

核心功能已经就位：分布式运行器、交互式会话、项目协调、任务图、审批、worktree 隔离、多运行时支持、网页与
原生客户端、运行器恢复、备份和用量报告。周期性调度和入站任务来源（工单/聊天接入）已有设计但尚未构建。

- **唯一版本号：** 根目录 `package.json` 的 version 是版本记录的唯一来源，发布标签就是该版本加 `v` 前缀。
  GitHub Release、macOS DMG、TestFlight 构建、Android APK、运行器二进制和更新源都由此派生（见
  [发布流程](docs/release-process.md)；用 `node scripts/release-identity.mjs check-tag <tag>` 校验标签）。
  此规则之前发布的标签不与包版本一致；把它们当作历史，而不是范例。
- **可验证的产物：** 每个发布版本都发布 `SHA256SUMS`、CycloneDX SBOM、in-toto/SLSA 出处声明和 GitHub
  artifact attestation——见[可验证的发布供应链](docs/supply-chain.md)。
- **变更内容：** [精选更新日志](CHANGELOG.md)和
  [Releases 页面](https://github.com/jianghailong-xy/orbit/releases)上每个标签的说明。
- **发展方向：** [公开路线图](ROADMAP.md)（以采用度为门槛，而非日期）和
  [成熟度路线图](docs/project-maturity.md)列出了把一个发布称为生产可用之前所需的证据。

## 本地开发

贡献者需要 Node.js 26+、Docker 或 PostgreSQL 16，改动运行器时需要 Go 1.27+：

```bash
npm install
cp .env.example .env
npm run db:up
npm run prisma:generate
npm run prisma:migrate -w @orbit/apiserver
npm run dev:apiserver
```

在另一个终端运行 `npm run dev:web`。API 在 <http://localhost:3000>，Vite 在
<http://localhost:5173>。[开发指南](docs/development.md)涵盖测试、仓库结构和原生客户端。

## 社区与支持

- **提问：** 先看[文档索引](docs/README.md)和[支持指南](SUPPORT.md)，然后是
  [GitHub Discussions](https://github.com/jianghailong-xy/orbit/discussions)。对升级到的版本有反馈，请在
  [发布反馈讨论](https://github.com/jianghailong-xy/orbit/discussions/159)中提出。
- **缺陷与提案：** 使用 [GitHub issue 表单](https://github.com/jianghailong-xy/orbit/issues)。
- **安全漏洞：** 遵循 [SECURITY.md](SECURITY.md)；绝不要发在公开 issue 里。
- **参与贡献：** 阅读 [CONTRIBUTING.md](CONTRIBUTING.md)、[行为准则](CODE_OF_CONDUCT.md)和
  [GOVERNANCE.md](GOVERNANCE.md)，然后挑一个
  [good first issue](https://github.com/jianghailong-xy/orbit/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)。
  [社区指南](COMMUNITY.md)有更多内容。
- **延伸阅读：** [持久的智能体工作](docs/article-durable-agent-work.md)和
  [私有多运行时控制面](docs/article-private-multi-runtime-control-plane.md)。

支持由社区维护，尽力而为——不是紧急通道、SLA 或企业支持合同。请脱敏日志，绝不要发布令牌、Cookie、API
密钥、私有主机名、仓库内容或运行器配置。

## 许可证

[MIT](LICENSE)。
