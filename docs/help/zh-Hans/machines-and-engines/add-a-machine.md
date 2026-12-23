---
title: 添加机器
summary: 在 Mac、Linux 主机或服务器上安装 Runner，并把它注册到你的账户。
---

任何你能打开终端的电脑都可以运行你的 Agent。每台机器运行 Runner（一个小服务），以及安装在它上面的引擎。

## 注册

1. 打开 **Settings**。在 **Machines** 下按 **Add a machine**（**+** 按钮）。
2. 两种方式任选其一：
   - **Ask the agent on that machine。** 按 **Copy prompt**，把它粘贴到新机器上的 Claude Code、Codex 或 Kimi 里。Agent 会安装 Runner、让它在后台运行、检查引擎，并在需要你批准这台机器时告诉你。
   - **Or run the command yourself。** 选择 **macOS**、**Linux** 或 **Windows**，按 **Copy**，然后在新机器上运行命令：

     ```bash
     curl -fsSL https://your-orbit-server/install.sh | bash
     ```

     在 Windows 上，请以普通用户身份打开 PowerShell（无需管理员权限），并使用 **Windows** 标签页中的命令：

     ```powershell
     irm https://your-orbit-server/install.ps1 | iex
     ```

     Windows 需要 Git for Windows，因为 Agent 会运行 `git` 和 Git Bash。如果缺少它，该命令会提示用 winget 安装。Windows Runner 目前尚未代码签名，所以如果 Smart App Control 或杀毒软件拦截了它，命令会说明是哪一个并停止。
3. 用应该运行 Agent 的用户账户运行它（让 Agent 来做时，它用 Agent 自己所在的账户运行）。Agent 会获得该账户对文件和凭据的访问权限，所以在共享机器上使用专用账户是个好主意。
4. 浏览器会打开以确认这台机器属于你。批准它。批准永远由你来做：Agent 不能替你批准。如果那台机器没有浏览器，比如你通过 SSH 连接的服务器，就在任意设备上打开它打印的链接，或者在 **Add a machine** 页面上按 **No browser on that machine? Enter its code**，在那里批准。
5. 页面会逐步打勾。机器上线后，页面列出它的编程 CLI 以及各自是否已登录。按 **Start a session**，或按 **Machine settings** 查看它。

如果出了问题，按 **Having trouble?**，拿到一段可以交给那台机器上 Agent 的提示。已批准的机器两分钟后仍未上线时，页面会自己给出这段提示。

::: platform ios
iPhone App 在 **Settings → Machines & models** 下列出你的机器。注册新机器需要它的终端；在那里运行命令，并在任意设备上批准浏览器页面。
:::

如果注册链接已过期，重新运行 `orbit register`，并在 10 分钟内打开新链接。

## 检查

在机器上：

```bash
orbit status    # 注册到的服务器，以及最后一次心跳
orbit doctor    # 找到的引擎、登录状态，以及服务的 PATH
```

## 在机器页面上

设置中每台机器的页面显示它是否 **Online**、当前运行多少个会话（相对于允许的数量）、它的引擎，以及 **Actions** 菜单：**Rename**、**Update Runner Now**、**Update engines**、**Refresh models**、**Rotate token** 和 **Delete**。Orbit Cloud 属于你的账户，因此它的菜单中没有 **Rotate token** 和 **Delete**。

如果 Runner 版本落后，让进行中的会话先结束，它就能更新；或者选择 **Update Runner Now**。

## 一台 Linux 服务器上的多个用户

管理员可以先用 `orbit host setup --server <url>`（以 root 身份）把机器设置一次；之后每个人在它上面注册自己的 Runner。参见长文指南。

完整指南：[Self-hosting: register a runner](../../../self-hosting.md#4-register-a-runner)。
