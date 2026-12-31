---
title: 查看你做的应用
summary: 在任何设备上打开 Agent 在 Orbit Cloud 上做好的网页应用，并在它停止后重新启动。
---

让 Orbit Cloud 机器上的 Agent 做一个网页应用，它会回复一个以 `orbitd.app` 结尾的链接。应用运行在沙箱里，也就是 Orbit Cloud 上一台单独的计算机，而不是你的电脑。

## 打开它

- 按 Agent 回复里的链接。如果浏览器还没有登录 Orbit，会先让你登录。
- 要在手机上使用，在手机上打开同一个链接并登录 Orbit。
- 也可以从它的会话打开：按输入框上方的 **Sandboxes**，然后按 **Open** 或 **Copy URL**。

只有你能打开这个链接。你把它发给别人，对方也看不到应用。

以 `http://localhost` 开头的链接打不开：它指的是 Agent 所在的机器，不是你的。请让 Agent 给你一个能打开的链接。

## 边改边看

告诉 Agent：“我想边改边看效果。”它会给你一个跟随会话文件的链接，保存的改动通常一两秒内就会显示。这个链接同样只有你能打开。

在 **Orbit Cloud 托管 Runner** 上，只要沙箱仍在运行，链接就可用；Agent 回合失败不会断开文件连接，预览会在沙箱停止或你结束、完成、删除会话时停止。**Sandboxes** 行里的 **Start again** 会自动重新连接文件并在同一链接上启动应用，不需要 Agent 或模型。那一行会显示当前在等什么（例如 **Connecting the app's files**）。如果失败，原因旁边的 **Try again** 作用相同。

在 **你自己的机器** 上，或对 **此功能发布之前** 做的预览，Orbit 不会替你重连文件。Agent 的回合彻底失败时链接也会停止。请让 Agent 重新启动它；链接地址不变。

## 它什么时候停止

即使 Agent 的回合失败，应用也会继续运行，例如免费模型达到用量上限时。以下情况它会停止：

- 15 分钟没有人使用
- 时间用完：两小时，除非 Agent 要求了更长时间
- 你在 **Sandboxes** 下它那一行按了 **Stop**，或者你结束、完成或删除了会话

之后链接会显示 **This preview is stopped**。有些应用会让浏览器把副本保留一段时间。如果你仍然看到应用，请重新加载页面。

## 重新启动

1. 在那个页面上按 **Open the session**。（或者在 Orbit 网页版中打开该会话。）
2. 按输入框上方的 **Sandboxes**。
3. 在应用那一行按 **Start again**。

它通常在一分钟内启动，链接不变，并再运行两小时。机器很忙时，应用本身最多可能需要三分钟：启动完成前，那一行显示 **Starting**。如果 Orbit Cloud 已满，那一行会显示 **Waiting for room, then it starts**。如果托管 Runner 当时在休眠，**Start again** 会唤醒它，按钮旁有说明。这不需要 Agent 或模型，所以模型用量用完时也能用，在 Orbit Cloud Runner 上 [边改边看](#边改边看) 的链接也适用。

- 如果那一行说没有保存启动命令，**Start again** 会唤醒沙箱，但你需要让 Agent 启动应用。
- 如果它说会话已结束，先给会话发一条消息重新打开它。
- 停止的沙箱会保留文件 30 天。之后请让 Agent 重新做一个链接。

完整指南：[Orbit Cloud deploys: preview URLs](../../../cloud-services-design.md)。
