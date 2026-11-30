# pi-tool-ui

> **Pi（`@earendil-works/pi-coding-agent`）工具视图插件 / 扩展（Tool Renderer Extension）**

<p align="center">
  <img src="./assets/preview.svg" alt="pi-tool-ui 0.4.0 preview" width="840">
</p>

`pi-tool-ui` 是一款开源的 **Pi 插件**，用于将 Pi 的工具调用收起态渲染为透明、极简的单行摘要，展示圆点状态、语法高亮命令、路径与变更行号、diff 增删、退出码、截断/上限与耗时等关键信息。需要查看原文时，随时可点击或按 `Ctrl+O` 展开——宽屏下 `edit` 自动呈现左右分屏 Diff，其余工具完整还原原生输出、图片或脚本详情。

---

## 适用场景

- **追求清爽对话流的 Pi 用户**：去掉收起态默认的大面积彩色底框与多余留白，在单屏内保留更多对话上下文。
- **高频使用搜索、脚本、联网与 MCP 扩展的用户**：收起态即可一目了然地看到 diff 增删与行号、高亮 Shell 命令、退出码、搜索上限/截断、批量抓取部分失败、`codemode` 费用与子调用进度，避免关键信号被淹没。
- **要求零侵入与高稳定性的用户**：本插件**仅使用 Pi 官方公开的 `pi.registerToolRenderer()` API**，不重注册任何工具、不修改工具 schema/执行/提示词、**零原型链补丁、零事件监听**；展开态和 `/export` 导出完整保真。

---

## 适配与兼容

| 维度 | 适配说明 |
| --- | --- |
| **宿主软件** | **Pi**（`@earendil-works/pi-coding-agent`）**1.6.1+**（已实测 **Pi 1.6.1 / 1.7.0**），基于原生 `pi.registerToolRenderer()` 与 `renderShell: "self"` |
| **终端运行模式** | **Fullscreen**（支持鼠标点击单行独立展开、`Ctrl+O` 全局切换、原生滚动与 `Ctrl+End`）与 **Regular**（`Ctrl+O` 切换、终端原生回滚） |
| **配色主题** | 全量使用 Pi 语义主题 token，自动适配 `dark`、`light`、`system` 及各类自定义主题 |
| **终端能力** | 全字体通用（无需 Nerd Font）；支持 OSC 8 超链接点击路径、URL 与截断全文日志；窄屏中文/宽字符自动按优先级保留关键告警；内联图片遵循 `terminal.showImages` 与 `images.blockImages` |
| **会话导出** | 兼容 Pi `/export` HTML 导出，展开 `write` 与 `codemode` 时完整保留文件内容与脚本源码 |
| **扩展共存** | 精准适配内置工具、`@ff-labs/pi-fff`（实测 0.11.0）、`pi-web-access`（实测 0.48.0）以及无自定义渲染器的通用 MCP 工具；自带自定义 UI 的扩展（`subagent`、`ask_user_question`、`plannotator` 等）严格通过 `next()` 原样透传；零事件监听 |

---

## 核心特性

- **极简圆点状态、两档语义配色与全列对齐**：去除多余边框与左侧竖线，常规完成压缩为干净的单行——成功为绿点、失败为红点、部分异常为黄点（`●`）；工具名采用克制的两档语义色：只读与查询类（`read`/`ls`/`grep`/`find`/`web` 等）保持中性高亮（`toolTitle`），文件改动与命令/脚本执行类（`edit`/`write`/`bash`/`pwsh`/`codemode`）使用暖金色（`syntaxFunction`）。超长工具名在收起态使用 ≤ 8 列短别名（`pwsh`/`web`/`fetch`/`web_read`/`verify`/`tools`，展开态仍还原原工具名），宽屏（≥ 48 列）下全部工具严格对齐在同一列。
- **Shell 单行命令语法高亮**：`bash` / `pwsh` 展示原始命令（或出错切回真实命令）时，自动着色命令名、标志参数、引号字符串、环境变量与管道/逻辑操作符（`|`、`&&`、`>` 等）；多行命令提取首条有效行并附 `(+N 行)` 防止拼接混淆；带 Pi 原生 `displaySummary` 且未报错时保持简洁语义摘要。
- **`edit` 行号定位与宽屏左右分屏 Diff**：收起态利用 Pi 原生 `firstChangedLine` 显示 `path:line`（如 `src/index.ts:42`）与增删数；展开态在宽屏（≥ 100 列）自动渲染左右分屏 Diff（双栏行号对齐、词级变更强调、超长行自动上下全宽回退不截断），窄屏（< 100 列）无缝回退 Pi 原生 unified diff。
- **低开销呼吸动效与流式进度**：等待参数与执行中统一使用紫罗兰色（`accent`）4 帧圆点呼吸动效（`·` → `•` → `●` → `•`，200ms 步进，无冗余重绘）与 1 秒起实时计时，与 Pi 原生工作指示器保持同色，金黄色专留给告警与等待人工确认；生成大文件 `write`、多处 `edit` 或 `codemode` 脚本时实时显示 `生成中 · N 行/处`。
- **窄屏分级保留关键信息**：路径优先相对工作目录显示，裁剪时保留文件名；窄屏下按优先级逐级退让次要指标（耗时、辅助标签），优先保住退出码、截断/上限警告、部分失败状态与 diff 增删数。

---

## 支持的工具

| 来源 | 工具 | 收起摘要 |
| --- | --- | --- |
| Pi 内置 | `read` | 文件路径（支持 OSC 8 点击、`SKILL.md` 显示 `[skill]` 徽标）、强调色行号范围、行数或图片类型 |
| Pi 内置 | `edit`、`write` | 文件路径与首行变更行号（`path:line`）、diff 增删行数与多处修改计数、宽屏展开左右分屏 Diff；`write` 含流式生成行数与大小 |
| Pi 内置 | `bash`、`powershell`（收起显示 `pwsh`） | 正常优先显示 `displaySummary`、原始命令与失败态带语法高亮及多行 `(+N 行)` 标记，含流式/最终行数、最新输出与退出码 |
| Pi 内置 | `grep`、`find`、`ls` | 高亮查询词、范围与 `glob` 过滤、匹配或结果数量、无结果与具体上限/截断提示 |
| Pi 内置 | `codemode` | 同时识别 `tools.*` 与 Pi 1.7.0 `models.*` 调用，展示子调用分布、运行中分枝预览、图片/费用摘要、并列展示失败与取消计数 |
| Pi 内置 | `tool_search`（收起显示 `tools`） | 查询词与已加载工具数量 |
| `npm:@ff-labs/pi-fff` | `ffgrep`、`fffind`，以及 FFF `override` 模式下的 `grep`、`find` | FFF 命中数、续页/可翻页、近似匹配或正则回退提示；展开使用 FFF 原生视图 |
| `npm:pi-web-access` | `web_search`（`web`）、`fetch_content`（`fetch`）、`get_search_content`（`web_read`）、`source_check`（`verify`） | 查询词/域名与分段偏移摘要、来源数/字符量/匹配数/进度、部分或全部失败告警与 curator 回退提示；展开使用原扩展视图 |
| 通用 MCP / 无自定义 UI 工具 | 任意未提供自定义渲染器的工具（如 `mcp__server__tool` 显示为 `server:tool`） | 透明单行圆点摘要、关键参数、行数/图片数与耗时；展开使用原生参数与输出视图 |

---

## 安装

在 Pi 1.6.1+ 环境中直接通过 GitHub 仓库安装：

```sh
pi install git:github.com/yearsadrift/pi-tool-ui
```

也可以克隆到本地目录后安装：

```sh
git clone https://github.com/yearsadrift/pi-tool-ui.git
pi install ./pi-tool-ui
```

安装完成后，在当前 Pi 会话中执行 `/reload` 即可生效。

- 若已安装其他修改同一批工具外观的 UI 扩展（如 `pi-tidy`、`pi-claude-code-ui`），建议在 `pi config` 中停用其中之一以避免渲染叠加。
- 如希望 `Ctrl+O` 展开工具时不联动展开顶部启动帮助与资源列表，可在 Pi 配置中开启 `"quietStartup": true`。
- 卸载时运行 `pi remove <来源>`（来源名称可用 `pi list` 查看），然后执行 `/reload`。

---

## 本地试用与测试

在仓库目录运行以下命令即可离线体验或运行全套测试。演示使用临时 Pi 配置，按 `Ctrl+D` 退出。默认查找 Pi 托管安装中的当前版本；其他路径可通过环境变量 `PI_TOOL_UI_PI_ROOT` 指定 `@earendil-works/pi-coding-agent` 包目录（需包含 `dist` 并可解析对应 `@earendil-works/pi-tui`）。

```sh
npm run demo -- fullscreen
npm run demo -- regular
npm test
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
