---
title: 任务无法合并到 main
summary: 合入冲突或 Policy Agent 验收失败意味着什么，以及如何让工作合入。
---

候选代码树进入 `main` 之前，Orbit 会先准备组合树，再由独立的 Policy Agent 对照你的 **Landing policy** 进行验收（包括 Shell 检查与运行时 Verifier）。任一步冲突或失败时，什么都不会被推送，目标分支保持原样。

## 合入记录会显示什么

| 状态 | 发生了什么 |
| --- | --- |
| **Landing conflict**（“Could not merge · conflict”） | 候选改动与 `main` 上的新提交碰到了相同的行。 |
| **Landing checks failed**（“checks failed · exit N after …”） | Shell 命令或运行时 Verifier 步骤失败，或 Policy Agent 签字 `FAIL`。 |
| **Step stalled** | Shell 检查超过静默上限无任何输出，已被平台中止。 |
| **Landing error**（“Stopped with an error”） | 其他原因让它停止，例如机器掉线。 |

合入回执还会确认是否有内容被推送。“Nothing was pushed” 表示 `main` 未被改动。

## 怎么做

合入检查失败。打开合入回执，查看失败的日志或 Policy Agent 的说明。

候选改动与目标分支改了相同的行。打开合入回执，找到冲突的文件。

1. 从协调者对话、任务页或项目的 **Landings** 窗口打开这次合入，查看 Policy Agent 摘要、失败日志尾部或 Verifier 截图。
2. 单任务失败时，Orbit 会自动把失败回执交回原任务会话，让它在自己的分支上修复。
3. 批次冲突或跨任务失败时，项目协调者会收到完整回执并决定修复、拆分或升级。
4. 你可以点击 **Cancel** 中止进行中的落地，或通过 **Open Task** / **Open Coordinator** 直接介入。

协调者处理失败时，界面会显示 **Coordinator is resolving it**。若需要人工判断或协调者失去响应，事项会直接出现在 **Needs you** 中。

完整指南：[合并到 main](orbit:/help/projects-and-tasks/merging-to-main) 和 [Onboarding, step 7](../../../onboarding.md#7-recovery-when-a-run-stops)。
