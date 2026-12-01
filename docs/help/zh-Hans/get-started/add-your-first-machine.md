---
title: 添加你的第一台机器
summary: 让那台电脑上的 Agent 帮你设置，或在那里运行一条命令，Orbit 会自动进入下一步。
---

Agent 会在你连接的一台机器上运行：Mac、Linux 主机或服务器。在一台机器上线之前，Orbit 无处运行任何东西，所以新账户会从欢迎卡片开始。

## 连接机器

1. 在欢迎卡片上找到 **A computer to work on**。（之后也可以在设置里使用 [Register a machine](orbit:/settings/machines/new)，它会打开 **Add a runner**。）
2. 如果那台机器上有 Claude Code、Codex 或 Kimi，按 **Copy prompt**，把它粘贴给那里的 Agent。它会安装 Runner、让它在后台运行，并在需要你批准这台机器时告诉你。
3. 或者自己动手：在 **Or run this there yourself:** 下选择机器的操作系统（**macOS**、**Linux** 或 **Windows**），按 **Copy**，然后在那台机器上运行命令。在 macOS 和 Linux 上它看起来像：

   ```bash
   curl -fsSL https://your-orbit-server/install.sh | bash
   ```

   保持终端打开，直到它显示服务已安装。它会在 Linux 上建立 systemd 服务、在 macOS 上建立 launchd 服务，所以关闭终端后 Runner 仍会继续运行。
4. 无论哪种方式，浏览器都会打开以确认这台机器属于你。请在登录同一个 Orbit 账户的状态下批准。如果那台机器没有浏览器，就在任意设备上打开它打印的链接，或者在卡片上按 **No browser on that machine? Enter its code**，在那里批准。

卡片会显示 **Waiting for it to connect… approve it in the browser tab that opens, and this page moves on by itself.** 你不需要刷新。如果出了问题，按 **Having trouble?**，拿到一段可以交给那台机器上 Agent 的提示。

## 在机器上检查

```bash
orbit status
orbit doctor
```

`orbit status` 显示它注册到的服务器，以及距离上次签到过了多久。`orbit doctor` 列出它找到的引擎，并为缺失的引擎打印安装或登录命令。

## Orbit 替你启动的 Runner

有些服务器开启了托管 Runner。此时欢迎卡片会显示 **Orbit is starting one for you. You don't need to install anything.** 如果你更想连接自己的电脑，选择 **Use my own computer instead**。

## 如果没有自动进入下一步

参见 [机器显示为离线](orbit:/help/machines-and-engines/machine-offline) 或下面的长文指南。

完整指南：[Clean-machine first-run checklist](../../../first-run.md#4-enroll-a-runner-and-authenticate-one-runtime)。
