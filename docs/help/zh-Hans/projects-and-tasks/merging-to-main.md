---
title: 合并到 main
summary: 已完成的工作如何快速暂存、Policy Agent 如何按你的落地策略验收候选，以及什么时候合并到 main 会等你。
---

代码任务完成后，Orbit 会在几秒内无检查地把提交干净暂存，不再为每条任务等待漫长 CI。协调者提交 `main` 落地候选（单任务或批次）后，独立的 **Policy Agent** 会读取你封存的 **Landing policy**、候选 diff 以及已验证的 **Repo Wiki** 指南，规划并执行针对性检查，再给出签字裁决。只有通过验收的代码树（`verified tree == landed tree`）才会被推送或创建 Pull Request。

## 跟踪合入

任务或落地候选会显示当前所处阶段：

- **Staging** / **Preparing**，随后进入 **Planning**、**Verifying** 与 **Judging**，展示 Policy Agent 的计划、Shell 与运行时 Verifier 步骤以及最终签字。
- **Awaiting approval**：策略为 **Ask me** 或 Policy Agent 标记需要人工复核时等待你确认。
- **On main**：已验收的代码树成功合入目标分支。
- **Already landed** 或 **Nothing to land**：任务没有新的提交需要合并。

项目的 **Landings** 窗口列出每一次落地候选：实时检查计划、步骤日志与 Verifier 证据、明确跳过的检查及理由，以及签字回执。

## 把项目合并到 main

你可以在 **Start this project?** 卡片上设定每个项目的 **Landing policy** 与 **Into main** 权限（**Automatic** 或 **Ask me**），也可以随时在 **Settings → Landing** 中编辑（含默认折叠的可选 **Hard guardrails**）。

- 在 **Automatic** 模式下，Policy Agent 签字 `PASS` 后 Orbit 会自动合入 `main`（除非 Policy Agent 明确标记需要你复核）。
- 在 **Ask me** 模式下（或被标记需要复核时），界面会呈现带裁决摘要与证据回执的 **Merge into main** 卡片：点击 **Merge into main** 落地已验代码树，或点击 **Not now** 留待稍后。
- 遇到受保护分支或启用了 **Require GitHub PR** 时，Orbit 会在 Policy Agent 签字后自动创建或更新 Pull Request。

如果合入失败，参见 [合并失败时](orbit:/help/projects-and-tasks/when-a-merge-fails)。

完整指南：[Onboarding, step 5](../../../onboarding.md#5-organize-work-as-a-project-and-read-its-task-graph)。
