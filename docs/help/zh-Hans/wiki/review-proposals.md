---
title: 审阅提议
summary: 接受、编辑或拒绝会话对 Wiki 的提议，并选择多少内容需要等你。
---

会话在工作时会提议新的 Wiki 条目和改动。需要人的提议会在 [Review](orbit:/wiki/review) 中等待。

## 决定一份提议

每份提议显示条目、它的依据，以及提出它的会话。Review 同时列出所有 Wiki 时，每张卡片还会写明它属于哪个 Wiki。

- **Accept** 应用它。接受后条目变为 Confirmed。
- **Edit** 让你在应用前修改措辞。
- **Reject** 拒绝它。选择一个原因：**Not true**、**Not useful**、**Duplicate** 或 **Too specific**。原因能帮助以后的会话提出更好的提议。

被某人质疑的条目会改为提供 **Keep**、**Amend…** 或 **Retire…**。

标着 **Spot check · already applied** 的卡片，是该空间的审阅模式已经做出的改动：在你回答之前它就已经生效。**Accept** 确认它。**Reject** 撤销它：新条目会被移除，被改动的条目会恢复到改动前的版本。如果你不处理，它会保持原样。

在开着维护的 Automatic 空间里，如果被质疑的条目不是你写的、你也没有确认过，维护会去核对。它不会等你，也不计入角标。在网页版 Review 末尾，“handled by maintenance” 那一行可以打开它们，并显示维护最近一次的结论。你仍然可以回答其中任何一个。

如果只是你确认过的条目所指向的文件被移动或删除了，维护也会核对这个质疑。条目仍然成立时，维护会把它改指向现在保存那些内容的文件，你写的内容和条目的 Confirmed 状态都不变；**Revert run** 可以撤销。其他结论（需要修改、退役或请你查看的条目）会带着维护的建议交给你，维护没能核对完的也一样。

“Nothing is waiting for you.” 表示 Review 是空的。

## 选择多少内容需要等你

打开该空间的 **Wiki settings**（`/wiki/:space/settings`），选择一个 **Review mode**：

- **Manual**：来自会话、维护和导入的每一处改动都会在 Review 里等你。
- **Tiered**（默认）：你自己的话和机器检查过的条目立即应用；其余显示为 Unreviewed，且不会发给 Agent。
- **Automatic**：System 模型先对照来源检查每处改动。有依据的改动会应用，部分有依据的显示为 Unreviewed，其余会被拒绝并给出原因。

Tiered 会把它应用的改动中每 10 条里的 1 条作为抽查送到 Review。使用 Automatic 时，**Spot-check Automatic** 会把它已应用的改动中每 200 条里的 1 条送到 Review，让你看到它放行了什么。

完整指南：[Self-hosting: Wiki System model](../../../self-hosting.md#wiki-system-model)。
