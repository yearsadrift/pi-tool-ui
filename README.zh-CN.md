# pi-tool-ui

[English](./README.md) | **简体中文**

> **适用于 Pi（`@earendil-works/pi-coding-agent`）的简洁、透明、高信噪比工具渲染扩展**

<p align="center">
  <img src="./assets/preview.svg" alt="pi-tool-ui 0.5.0 预览" width="840">
</p>

`pi-tool-ui` 将 Pi 中折叠的工具调用转换为清晰、透明的单行摘要，展示状态圆点、带语法高亮的 Shell 命令、包含目标行号的文件路径、差异统计、真正的错误行、搜索匹配数量、分页提示、截断内容链接和耗时，不再使用厚重的背景色块。需要查看完整细节时，点击对应行或按 `Ctrl+O`：在宽终端（`>= 100` 列）中，`edit` 会显示对齐的并排 Split Diff；其他工具则会逐像素还原为 Pi 的原生视图、图片或脚本源码。

---

## 为什么选择 `pi-tool-ui`？

- **零侵入，稳定可靠**：严格基于 Pi 官方的 `pi.registerToolRenderer()` API 构建。不会重复注册工具，不会修改 schema、`execute()`、`outputSchema` 或系统提示词，不注册任何命令、快捷键或事件监听器，也不使用任何猴子补丁。带有自定义渲染器的第三方扩展（`subagent`、`ask_user_question`、`plannotator`、自定义 MCP UI 等）会按原引用直接透传，完全不受影响。
- **信息密度高，没有视觉干扰**：用透明的单行摘要取代笨重的全宽背景色块，让更多对话内容保持可见；即使在狭窄的分屏中，关键警告（`exit 1`、`truncated`、`limit`、部分失败、`+N / −M`）也会通过优先级裁剪得到保留。
- **准确的宽屏 Split Diff**：在 Pi 1.7.0 中使用 `details.patch`（在 Pi 1.6.1 中自动跟踪行号偏移），提供真正的旧/新双栏行号；根据 token 相似度对齐修改块（灵感来自 `delta`），避免前置插入行导致单词级差异错误配对；通过 `sliceByColumn` 无损换行显示溢出内容和长上下文行（零字符丢失），并跨重绘缓存解析及渲染结果。
- **可直接定位问题的失败摘要**：去除重复的 Shell 退出状态（`exit N`、`timeout`、`aborted`），跳过样板日志页脚和堆栈帧，在分支行中显示真正失败的断言或错误，并提供指向截断完整输出文件的 OSC 8 可点击链接。
- **清晰统一的英文界面**：工具名称、状态、统计信息和错误摘要均使用简洁英文，配合固定宽度对齐，在不同工具之间保持一致的阅读体验。

---

## 适用场景

- **宽屏编程与代码审查**：在对齐的并排 Split Diff 中检查包含多个修改块的 `edit` 变更，查看准确行号、单词级高亮和无损换行；终端宽度低于 100 列时自动回退到原生 unified diff。
- **调试失败的测试和 Shell 管道**：快速定位带语法高亮的命令、实时流式输出、退出码、超时及真正的根因错误行，无需在冗长日志中反复滚动。
- **大量文件、搜索、网页和 MCP 操作**：获得准确的 `read` 行数、空行数和分页统计，真正的 `grep` 匹配数（排除上下文行），`pi-fff` 分页及模糊匹配标记，`pi-web-access` 部分或完全失败的原因，`codemode` 调用明细与成本，以及通用 MCP 工具的简洁摘要。
- **分屏与狭窄终端（Orca / tmux / WSL）**：基于优先级的指标裁剪、保留路径尾部的截断方式，以及基于 `visibleWidth` 的对齐，可确保 CJK/Unicode 内容整齐显示，避免意外换行或溢出。
- **重视可靠性的团队与日常用户**：完整兼容 `codemode` 结构化对象和图片、全屏模式鼠标命中测试、普通模式滚动缓冲区，以及 `/export` HTML 导出保真。

---

## 主要功能

- **极简圆点指示器与双层语义配色**：绿色圆点（`●`）表示成功，红色表示失败，琥珀色表示警告或部分失败；等待或运行时使用低开销的紫色（`accent`）四帧呼吸动画（`· → • → ● → •`，200ms）并显示实时耗时。只读工具使用中性色（`toolTitle`）；会修改内容或执行操作的工具（`edit`、`write`、`bash`、`pwsh`、`codemode`）使用暖金色（`syntaxFunction`）。
- **单行 Shell 语法高亮与智能错误提取**：为命令名、参数、引号字符串、环境变量、管道/操作符和注释着色，同时不会错误解析 URL 或引用中的 `#`。多行命令显示第一条有效命令及 `(+N lines)`；失败时从 `displaySummary` 切回原始命令，并突出显示信息量最高的错误行。
- **响应式宽屏 Split Diff 与渲染缓存**：在 `>= 100` 列时自动启用，动态分配标题路径宽度，按相似度对齐修改块，提供单词级反色强调，对修改行和上下文行进行无损按列换行，并以宽度为键缓存渲染结果。
- **流式参数生成进度**：Pi 流式生成较大的 `write`、`edit` 或 `codemode` 参数时，实时显示 `generating · N lines / N edits`。
- **通用终端支持**：不需要 Nerd Fonts；适配所有 Pi 主题（`dark`、`light`、`system` 和自定义主题）；在终端支持时，为本地文件、URL 和截断完整输出日志生成 OSC 8 可点击链接。

---

## 支持的工具

| 来源 | 工具 | 标签 | 折叠摘要 |
| --- | --- | --- | --- |
| Pi 内置 | `read` | `read` | 可点击路径（`SKILL.md` 带有 `[skill]` 标记）、高亮行号范围、准确的行数/空行数/分页统计（`more`、`N total`），或图片 MIME 类型 |
| Pi 内置 | `edit`、`write` | `edit`、`write` | `path:firstChangedLine`、`+added / −removed`、多处修改计数、宽屏并排 Split Diff；`write` 行数、流式生成进度与文件大小 |
| Pi 内置 | `bash`、`powershell` | `bash`、`pwsh` | 成功时显示 `displaySummary`；失败时显示带语法高亮的原始命令、`(+N lines)` 和根因错误行；支持实时输出、`exit N` / `timeout` / `aborted` |
| Pi 内置 | `grep`、`find`、`ls` | `grep`、`find`、`ls` | 高亮匹配模式、路径与 `glob`；真正的匹配数（排除 `grep -C` 上下文行）或文件/目录项数量；明确显示数量上限与截断状态 |
| Pi 内置 | `codemode` | `codemode` | 同时识别 `tools.*` 和 Pi 1.7.0 的 `models.*`，显示调用明细、实时嵌套调用预览、图片/成本摘要，以及失败与取消数量 |
| Pi 内置 | `tool_search` | `tools` | 查询字符串和已加载工具数量 |
| `npm:@ff-labs/pi-fff` | `ffgrep`、`fffind`（以及覆盖后的 `grep`/`find`） | `ffgrep`、`fffind` | FFF 命中数、`next page` / `more`、`fuzzy` / `literal fallback` / `weak match` 标记；展开后显示原生 FFF 视图 |
| `npm:pi-web-access` | `web_search`、`fetch_content`、`get_search_content`、`source_check` | `web`、`fetch`、`web_read`、`verify` | 查询、域名与偏移量，来源/字符/匹配数量，实时进度、整理器提示，以及部分或完全失败时提取的失败原因 |
| 通用 MCP / 无自定义 UI | 任何没有自定义渲染器的工具（例如 `mcp__server__tool`） | `server:tool` | 透明单行圆点摘要，包含关键参数、行数/图片数和耗时；展开后显示原生调用与结果 |

---

## 兼容性

| 维度 | 说明 |
| --- | --- |
| **宿主** | **Pi**（`@earendil-works/pi-coding-agent`）**1.6.1+**，使用 `pi.registerToolRenderer()` 和 `renderShell: "self"`。[原生 CI](https://github.com/yearsadrift/pi-tool-ui/actions/workflows/compatibility.yml) 会在 Windows、macOS 和 Linux 上测试 Pi 1.8.0。 |
| **终端模式** | **全屏模式**（鼠标点击逐行展开、`Ctrl+O`、原生滚动与 `Ctrl+End`）和**普通模式**（`Ctrl+O`、终端原生滚动缓冲区） |
| **主题** | 仅使用 Pi 语义主题 token，自动适配 `dark`、`light`、`system` 和自定义主题 |
| **导出与图片** | 完整保留 `/export` HTML 内容（包括完整 `write` 文件内容和 `codemode` 脚本源码）；遵循 `terminal.showImages` 和 `images.blockImages` 设置 |
| **扩展共存** | 零事件监听器；按原引用透传自定义渲染器（`subagent`、`ask_user_question`、`plannotator`、自定义 MCP） |

---

## 安装

请先安装 [Pi 1.6.1 或更新版本](https://github.com/earendil-works/pi#getting-started)。同一个软件包支持 Linux、macOS 和 Windows。请在系统 Shell（Bash、Zsh 或 PowerShell）中运行以下命令，而不是在 Pi 会话中运行：

```sh
pi --version
pi install npm:@yearsadrift/pi-tool-ui
pi list
```

安装后，重新启动 Pi，或在已打开的会话中运行 `/reload`。`pi list` 的用户软件包列表中应显示 `npm:@yearsadrift/pi-tool-ui`。（在 Windows PowerShell 中，如有需要请写成 `'npm:@yearsadrift/pi-tool-ui'`；如果执行策略阻止 `pi.ps1`，可以使用 `pi.cmd`。若要直接跟踪 GitHub 上最新的 `main` 提交，可改用 `pi install git:github.com/yearsadrift/pi-tool-ui`。）

本地开发时，使用 `git clone https://github.com/yearsadrift/pi-tool-ui.git` 克隆仓库，然后在其父目录运行 `pi install ./pi-tool-ui`。Pi 会直接加载该检出目录；请保持其路径不变，并且不要同时安装 npm 和本地两个来源。

- 如果还安装了其他会为相同内置工具设置样式的 UI 扩展（例如 `pi-tidy`、`pi-claude-code-ui`），请在 `pi config` 中禁用其中一个，避免渲染叠加。
- 如果不希望 `Ctrl+O` 同时展开 Pi 的启动帮助/资源标题，请在 Pi 设置中启用 `"quietStartup": true`。
- 使用 `pi remove <source>` 卸载（通过 `pi list` 查看准确名称），然后运行 `/reload`。

---

## 本地演示与测试

在仓库目录中运行离线演示或完整测试套件。演示使用临时隔离的 Pi 配置，按 `Ctrl+D` 退出。宿主查找逻辑会依次检查 Pi 的托管安装和全局 npm 安装，也可以通过 `PI_TOOL_UI_PI_ROOT` 指定某个 `@earendil-works/pi-coding-agent` 目录。

```sh
npm run demo -- fullscreen
npm run demo -- regular
npm test
```

运行 `npm run test:install` 可执行联网冒烟测试。它会分别从 GitHub 和当前提交的本地克隆安装，验证 Pi 能加载渲染器，并且不会修改你的正常 Pi 配置。

---

## 许可证

基于 [MIT 许可证](./LICENSE) 发布。
