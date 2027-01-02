# iPhone 欢迎页重做 · 设计板

| 板 | 内容 |
| --- | --- |
| [`01.png`](01.png) | 用自己的电脑：现在，改后 A 连接、B 等待、C 其他方式 |
| [`02.png`](02.png) | 有 Orbit Cloud：D 检查中、E 模型、F 第一件事、G 读取失败 |
| [`03.png`](03.png) | 中文、浅色、显示规则、待定的两件事 |

状态：已按建议实现（第一件事之前不填工作区表单；模型一步可以跳过）。实现后的模拟器截图在 [`after/`](after/)。

以上三块板是手绘 HTML，不是模拟器截图；「现在」一帧按 `WelcomeCard.swift` 重画，名字是虚构的。
重画：装好 Inter、Noto Sans SC、JetBrains Mono 后运行 `python3 render.py`。
