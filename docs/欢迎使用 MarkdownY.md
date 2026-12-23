---
title: 欢迎使用 MarkdownY
tags: [入门指南, 离线知识库, Markdown]
---

# 欢迎使用 MarkdownY :rocket:

> [!TIP] 轻量、纯离线、单文件开箱即用的 Windows Markdown 编辑器与双链知识库
> 无需安装任何第三方依赖，双击 `MarkdownY.exe` 即可直接运行。集成了 **LaTeX 数学公式**、**Mermaid 流程图/时序图/饼图**、**`[[双向链接]]` 与交互式知识图谱**、**全工作区搜索**、**`/` 斜杠命令** 以及 **20+ 语言离线代码高亮**。

[TOC]

---

## 一、核心写作与知识库功能

- **多视图与沉浸专注**：按 <kbd>Ctrl</kbd> + <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd> 切换 **纯编辑 / 分栏 / 阅读** 模式；按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> 进入 **禅模式**，在「⚙ 设置」中还可开启 **打字机模式**。
- **斜杠命令与快捷补全**：在编辑器行首输入 `/` 呼出快捷插入菜单；输入 `[[` 自动补全工作区笔记名称。
- **双向链接与标签网络**：支持内部链接如 [[欢迎使用 MarkdownY#二、离线数学公式与 Mermaid 图表|跳转到图表章节]]，以及正文标签 #使用技巧/高效写作（点击标签可在左侧筛选相关笔记）。
- **交互任务清单**：点击预览区复选框，左侧 Markdown 源码会自动同步状态（支持 `Ctrl+Z` 撤销）：
  - [x] 原生 Windows 文件读取（自动识别 UTF-8 / UTF-16 / GB18030）与原子保存
  - [x] 剪贴板截图 <kbd>Ctrl</kbd> + <kbd>V</kbd> 或拖入图片自动保存到 `assets/`
  - [x] 按 <kbd>Ctrl</kbd> + <kbd>G</kbd> 查看交互式知识图谱，按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>P</kbd> 打开命令面板
  - [ ] 按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>T</kbd> 创建你的第一篇今日笔记

---

## 二、离线数学公式与 Mermaid 图表

### 1. LaTeX 数学公式（纯离线原生 MathML）

行内公式示例：质能方程 $E = mc^2$，欧拉公式 $e^{i\pi} + 1 = 0$，化学式 H~2~O 与幂运算 2^10^。

$$
\int_{-\infty}^{+\infty} e^{-x^2}\,dx = \sqrt{\pi}, \qquad
A = \begin{pmatrix} \alpha & \beta \\ \gamma & \delta \end{pmatrix}, \qquad
\sum_{k=1}^{n} k = \frac{n(n+1)}{2}
$$

### 2. Mermaid 流程图（支持右上角一键切换源码）

```mermaid
flowchart LR
  A([构思笔记]) --> B[Markdown 写作]
  B --> C{建立连接?}
  C -->|双链与标签| D[(本地知识库)]
  C -->|独立分享| E[导出单文件 HTML / PDF]
```

---

## 三、多语言离线代码高亮演示

所有代码高亮均由内置引擎离线实时渲染，支持 **5 套代码主题**、**一键复制** 与 **可选行号**。

```python
from dataclasses import dataclass
from typing import List

@dataclass
class NoteNode:
    title: str
    tags: List[str]

    def summary(self) -> str:
        # 返回笔记节点摘要
        return f"《{self.title}》 | 标签: {', '.join(self.tags)}"

node = NoteNode(title="MarkdownY 手册", tags=["离线", "双链", "公式图表"])
print(node.summary())
```

```st
(* IEC 61131-3 PLC 结构化文本示例 *)
PROGRAM MainCycle
VAR
    StartBtn : BOOL;
    MotorRun : BOOL;
    Counter  : INT := 0;
END_VAR

IF StartBtn THEN
    MotorRun := TRUE;
    Counter := Counter + 1;
END_IF;
END_PROGRAM
```

---

## 四、常用快捷键速查

支持 **粗体**、*斜体*、~~删除线~~、==文字高亮==、`行内代码` 以及脚注[^1]。

| 功能 | 快捷键 | 说明 |
| :--- | :---: | :--- |
| 命令面板 / 快速切笔记 | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>P</kbd> / <kbd>Ctrl</kbd> + <kbd>E</kbd> | 搜索执行全部命令或秒切文档 |
| 全工作区全文搜索 | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>F</kbd> | 跨文件关键词 / 正则检索跳行 |
| 交互式知识图谱 | <kbd>Ctrl</kbd> + <kbd>G</kbd> | 查看全局或当前文档局部关系图 |
| 打开 / 创建每日笔记 | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>T</kbd> | 自动创建 `daily/YYYY-MM-DD.md` |
| 禅模式（专注写作） | <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd> | 隐藏所有工具栏沉浸写作 |
| 移动 / 复制 / 删除当前行 | <kbd>Alt</kbd> + <kbd>↑/↓</kbd> / <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>D/K</kbd> | 源码行快捷编辑（保留撤销栈） |
| 导出 / 打印 PDF | <kbd>Ctrl</kbd> + <kbd>P</kbd> | 自动应用高对比度打印样式 |

> [!NOTE] 提示块支持 5 种语义卡片
> 可使用 `[!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]`、`[!CAUTION]` 创建高亮提示块。

[^1]: 这是脚注内容，点击右侧返回箭头可平滑跳回正文引用处。
