# pi-tool-ui

> **Pi（`@earendil-works/pi-coding-agent`）清爽、透明、高信噪比的工具视图扩展（Tool Renderer Extension）**

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<p align="center">
  <img src="./assets/preview.svg" alt="pi-tool-ui 0.5.0 preview" width="840">
</p>

`pi-tool-ui` 是一款开源的 **Pi 插件**，用于将 Pi 的工具调用收起态渲染为透明、极简的单行摘要，一眼呈现圆点状态、语法高亮命令、路径与变更行号、diff 增删、真实报错根因、精准搜索命中、分页/截断与耗时等核心信号。需要查看原文时，随时点击或按 `Ctrl+O` 展开——宽屏（≥ 100 列）下 `edit` 自动呈现高精度左右分屏 Diff，其余工具像素级还原 Pi 原生视图、图片或脚本源码。

---

## 核心优点（为什么选择 `pi-tool-ui`）

- **零侵入与高稳定性**：严格只使用 Pi 官方公开的 `pi.registerToolRenderer()` API，不重注册任何工具、不改动 schema / `execute()` / `outputSchema` / 系统提示词，**零命令、零快捷键、零事件监听、零原型链补丁**。自带自定义 UI 的扩展（`subagent`、`ask_user_question`、`plannotator`、定制 MCP）按引用原样透传。
- **高信噪比，极简无噪**：去掉收起态占屏的大面积彩色底框，在单屏内保留更多对话上下文；窄屏下按优先级逐级退让次要指标，牢牢守住退出码、截断/上限警告、部分失败状态与 diff 增删数。
- **高精度宽屏左右分屏 Diff**：优先解析 Pi 1.7.0 `details.patch` 精确还原左右双栏行号（1.6.1 自动增量推算）；参考 `delta` 引入基于 token 相似度的变更块对齐，插行不会导致后续相似行错配反白；超长变更行与长上下文行使用 `sliceByColumn` 无损折行零丢字，并内置预解析与按宽缓存，避免重绘卡顿。
- **直击根因的失败摘要**：命令出错时头部清晰标注 `退出 N` / `超时` / `已中止`，分枝行不再重复退出码，并自动跳过日志提示与栈帧噪声，直接提炼真正的断言/报错行，同时附带可点击的 OSC 8 截断全文链接。
- **开箱支持中英双语**：默认英文（适配国际用户与开源生态），设置 `PI_TOOL_UI_LANG=zh` 即可切换为精准 8 列对齐的中文动作名（`读取文件`、`修改文件`、`运行命令`、`搜索文件`……）与中文摘要，无需额外配置或命令。

---

## 适用场景

- **宽屏终端写代码与 Code Review**：在 ≥ 100 列终端中用左右分屏 Diff 审查多处 `edit` 改动，双栏行号准确、词级高亮清晰、超长行不截断，缩窄到 < 100 列自动回退 Pi 原生 unified diff。
- **追踪命令执行与定位测试报错**：实时查看语法高亮 Shell 命令、流式输出进度、退出码/超时状态与真正失败的断言行，一键打开截断全文日志。
- **高频文件读写、搜索、联网与 MCP 工作流**：`read` 精准区分空文件与纯空白行并自动剥离分页提示（附 `可续读` / `共 N 行`）；内置 `grep` 排除上下文行只计真实命中；完整适配 `pi-fff`、`pi-web-access`（部分/全部失败直出原因）、`codemode`（费用/子调用/图片）及通用 MCP 工具。
- **分屏与窄终端环境（Orca / tmux / WSL）**：按 `visibleWidth` 列宽对齐、路径截断保留文件名、分级指标退让，中文与宽字符混排不错位、不溢出。
- **重视兼容与导出保真的用户**：完整保留 `codemode` 对象/图片契约、Fullscreen 点击展开与滚动、Regular 回滚以及 `/export` HTML 导出内容。

---

## 核心特性

- **极简圆点状态与两档语义配色**：成功绿点、失败红点、部分异常黄点（`●`）；等待与运行中统一采用紫罗兰色（`accent`）4 帧圆点呼吸动效（`· → • → ● → •`，200ms 步进，无冗余重绘）与 1 秒起实时计时。只读查询类工具保持中性高亮（`toolTitle`），文件修改与命令/脚本执行类使用暖金色（`syntaxFunction`）。
- **Shell 单行语法高亮与多行收纳**：着色命令名、标志参数、引号字符串、环境变量、管道/逻辑操作符与行尾注释（不误切 URL/引用中的 `#`）；多行命令展示首条有效行并附 `(+N 行)`；带 `displaySummary` 且成功时保持简洁语义摘要，出错时自动切回真实命令。
- **响应迅速的宽屏 Split Diff**：≥ 100 列自动分屏，标题路径随终端宽度动态分配，预解析与按宽缓存避免重复计算词级 diff。
- **流式参数生成进度**：大文件 `write`、多处 `edit` 或 `codemode` 脚本生成时实时显示 `生成中 · N 行/处`。
- **全终端通用**：无需 Nerd Font；全量使用 Pi 语义主题 token（自动适配 `dark`、`light`、`system` 及自定义主题）；支持 OSC 8 超链接点击文件、URL 与截断全文日志。

---

## 语言与标签切换

插件默认使用 **英文界面**，可通过环境变量随时切换为中文（零配置、不增加额外命令）：

| 环境变量 | 可选值 | 效果说明 |
| --- | --- | --- |
| `PI_TOOL_UI_LANG` | `en`（默认）/ `zh` | `en` 使用英文短名与英文摘要（`read`、`3 lines`、`exit 1`）；`zh` 使用 8 列对齐的中文动作名（`读取文件`、`运行命令`）与中文摘要（`3 行`、`退出 1`）。 |
| `PI_TOOL_UI_LABELS` | `raw` / `en` | 仅在 `zh` 模式下可选：保留英文短工具名（`read`、`bash`、`pwsh`），同时保持中文结果摘要。 |

启动 Pi 前，在 Bash/Zsh 中运行 `export PI_TOOL_UI_LANG=zh`，或在 PowerShell 中运行 `$env:PI_TOOL_UI_LANG = 'zh'`。改成 `en` 可切回英文。

---

## 支持的工具

| 来源 | 工具 | 英文 / 中文收起名 | 收起摘要 |
| --- | --- | --- | --- |
| Pi 内置 | `read` | `read` / `读取文件` | 文件路径（支持 OSC 8 点击、`SKILL.md` 显示 `[skill]` 徽标）、强调色行号范围、行数/空行/分页续读（`可续读`、`共 N 行`）或图片类型 |
| Pi 内置 | `edit`、`write` | `edit`, `write` / `修改文件`, `写入文件` | 文件路径与首行变更行号（`path:line`）、diff 增删与多处修改计数、宽屏高精度左右分屏 Diff；`write` 含流式生成行数与大小 |
| Pi 内置 | `bash`、`powershell` | `bash`, `pwsh` / `运行命令` | 成功优先显示 `displaySummary`，原始命令与失败态带语法高亮及 `(+N 行)`，含流式/最终行数、退出码/超时/中止与高信号报错提取 |
| Pi 内置 | `grep`、`find`、`ls` | `grep`, `find`, `ls` / `搜索内容`, `搜索文件`, `查看目录` | 高亮查询词、范围与 `glob` 过滤、精准匹配数（排除 `grep` 上下文行）或文件/目录项数、上限与截断提示 |
| Pi 内置 | `codemode` | `codemode` / `运行脚本` | 识别 `tools.*` 与 Pi 1.7.0 `models.*`，展示子调用分布、运行中分枝预览、图片/费用摘要、失败与取消计数 |
| Pi 内置 | `tool_search` | `tools` / `查找工具` | 查询词与已加载工具数量 |
| `npm:@ff-labs/pi-fff` | `ffgrep`、`fffind`（含 `override` 模式 `grep`/`find`） | `ffgrep`, `fffind` / `搜索内容`, `搜索文件` | FFF 命中数、续页/可翻页、近似匹配/正则回退/弱匹配提示；展开还原 FFF 原生视图 |
| `npm:pi-web-access` | `web_search`、`fetch_content`、`get_search_content`、`source_check` | `web`, `fetch`, `web_read`, `verify` / `联网搜索`, `抓取网页`, `读取缓存`, `核查来源` | 查询词/域名与分段偏移、来源/字符/匹配数、进度与 curator 提示、部分或全部失败自动跳过标题直出错误原因 |
| 通用 MCP / 无自定义 UI 工具 | 任意未提供自定义渲染器的工具（如 `mcp__server__tool`） | `server:tool` | 透明单行圆点摘要、关键参数、行数/图片数与耗时；展开使用原生参数与输出视图 |

---

## 适配与兼容

| 维度 | 适配说明 |
| --- | --- |
| **宿主软件** | **Pi**（`@earendil-works/pi-coding-agent`）**1.6.1+**，基于原生 `pi.registerToolRenderer()` 与 `renderShell: "self"`。[原生平台 CI](https://github.com/yearsadrift/pi-tool-ui/actions/workflows/compatibility.yml) 在 Windows、macOS 和 Linux 上测试 Pi 1.8.0。 |
| **终端运行模式** | **Fullscreen**（鼠标点击单行展开、`Ctrl+O` 全局切换、原生滚动与 `Ctrl+End`）与 **Regular**（`Ctrl+O` 切换、终端原生回滚） |
| **配色主题** | 全量使用 Pi 语义主题 token，自动适配 `dark`、`light`、`system` 及各类自定义主题 |
| **导出与图片** | 兼容 `/export` HTML 导出（展开完整保留 `write` 内容与 `codemode` 脚本）；内联图片遵循 `terminal.showImages` 与 `images.blockImages` |
| **扩展共存** | 零事件监听；自带自定义 UI 的扩展（`subagent`、`ask_user_question`、`plannotator` 等）严格按引用透传 |

---

## 安装

先安装 [Pi 1.6.1 或更高版本](https://github.com/earendil-works/pi#getting-started)和 Git。以下是终端命令，不是在 Pi 对话里输入的命令。

### Windows（PowerShell）

在 Windows Terminal 中打开 PowerShell。如果 `git --version` 找不到 Git，先安装 [Git for Windows](https://gitforwindows.org/)，再重新打开终端。

```powershell
pi --version
pi install 'git:github.com/yearsadrift/pi-tool-ui'
pi list
```

如果 PowerShell 的执行策略阻止 `pi.ps1`，把以上命令里的 `pi` 换成 `pi.cmd` 即可。若 Pi 是在 **WSL 内**运行的，请在 WSL 终端里按 Linux 步骤安装。

### macOS（Zsh）

在 Terminal 或 iTerm2 中先运行 `git --version`。如果 macOS 提示安装 Xcode Command Line Tools，安装完成后再执行下面的命令。

```sh
pi --version
pi install git:github.com/yearsadrift/pi-tool-ui
pi list
```

### Linux（Bash 或 Zsh）

确认 `git --version` 可用；如果没有安装 Git，通过发行版的包管理器安装 `git`。

```sh
pi --version
pi install git:github.com/yearsadrift/pi-tool-ui
pi list
```

安装后启动 Pi，或在已打开的 Pi 会话里执行 `/reload`。`pi list` 应在用户包列表中显示 `git:github.com/yearsadrift/pi-tool-ui`。

如果是为了本地开发，三个系统也都可以用 `git clone https://github.com/yearsadrift/pi-tool-ui.git` 克隆仓库，再从其父目录运行 `pi install ./pi-tool-ui`。Pi 会从原目录加载，请保留该目录，不要同时安装两种来源。

- 若已安装其他修改同一批工具外观的 UI 扩展（如 `pi-tidy`、`pi-claude-code-ui`），建议在 `pi config` 中停用其中之一以避免渲染叠加。
- 如希望 `Ctrl+O` 展开工具时不联动展开顶部启动帮助与资源列表，可在 Pi 配置中开启 `"quietStartup": true`。
- 卸载时运行 `pi remove <来源>`（来源名称可用 `pi list` 查看），然后执行 `/reload`。

---

## 本地试用与测试

在仓库目录运行以下命令即可离线体验或运行全套测试。演示使用临时隔离配置，按 `Ctrl+D` 退出。默认优先查找 Pi 托管安装中的当前版本，也支持 Node 全局 npm 安装；其他路径可通过环境变量 `PI_TOOL_UI_PI_ROOT` 指定 `@earendil-works/pi-coding-agent` 包目录（需包含 `dist` 并可解析对应 `@earendil-works/pi-tui`）。

```sh
npm run demo -- fullscreen
npm run demo -- regular
npm test
```

联网运行 `npm run test:install` 可核验安装流程。它分别从 GitHub 和当前提交的本地克隆安装，验证 Pi 能加载插件，不会改动日常使用的 Pi 配置。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
