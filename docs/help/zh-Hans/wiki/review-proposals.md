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

在开着维护的 Automatic 空间里，维护会自己处理质疑，包括针对你写的或你确认过的条目的质疑。它会阅读仓库，顺着名字找到它们指向的文件，然后保留条目（如果文件被移动了，就改指向现在保存那些内容的文件）、用新的措辞修改它，或者让它退役。条目的信任级别保持不变，新的措辞记为维护写的，而不是你写的。原则的措辞只有在你回答了相关问题之后才会改。这些质疑不会等你，也不计入角标。在网页版 Review 末尾，“handled by maintenance” 那一行可以打开它们，并显示维护最近一次的结论。你仍然可以回答其中任何一个。

“Nothing is waiting for you.” 表示 Review 是空的。

## 回答维护的问题

当维护需要你时，比如需要知道你的本意或你想要什么，它会在 Review 里问一个问题。问题会写明维护发现了什么、它建议哪个答案以及理由。建议的答案排在第一个。点一个答案，或者输入你自己的回答再点 **Send**。你的回答会交回给维护，它会从已经查到的地方继续，并很快处理好这个条目。

在网页版上，问题显示在 Review 里。macOS、iOS 和 Android 应用会把这个质疑显示为 **Keep**、**Amend…** 和 **Retire…**，你可以在那里自己处理。

## 撤销维护的处理

一次运行的页面会在 **Settled challenges** 下列出它为处理质疑而修改或退役的条目，并写明原因和每个条目之前的内容。**Undo** 撤销其中一项。**Revert run** 撤销整次运行。无论哪种方式，条目都会保持原来的信任级别。

## 选择多少内容需要等你

打开该空间的 **Wiki settings**（`/wiki/:space/settings`），选择一个 **Review mode**：

- **Manual**：来自会话、维护和导入的每一处改动都会在 Review 里等你。
- **Tiered**（默认）：你自己的话和机器检查过的条目立即应用；其余显示为 Unreviewed，且不会发给 Agent。
- **Automatic**：System 模型先对照来源检查每处改动。有依据的改动会应用，部分有依据的显示为 Unreviewed，其余会被拒绝并给出原因。

Tiered 会把它应用的改动中每 10 条里的 1 条作为抽查送到 Review。使用 Automatic 时，**Spot-check Automatic** 会把它已应用的改动中每 200 条里的 1 条送到 Review，让你看到它放行了什么。

完整指南：[Self-hosting: Wiki System model](../../../self-hosting.md#wiki-system-model)。
