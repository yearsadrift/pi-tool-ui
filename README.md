# pi-tool-ui

> **Clean, transparent, high-signal tool renderer extension for Pi (`@earendil-works/pi-coding-agent`)**

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="./assets/preview.svg" alt="pi-tool-ui 0.5.0 preview" width="840">
</p>

`pi-tool-ui` turns Pi's collapsed tool calls into crisp, transparent single-line summaries—surfacing status dots, syntax-highlighted shell commands, file paths with target line numbers, diff stats, real error lines, search match counts, pagination hints, truncation links, and durations without heavy background boxes. Whenever you want the full details, click a row or press `Ctrl+O`: wide terminals (`>= 100` cols) render an aligned side-by-side Split Diff for `edit`, while every other tool expands pixel-for-pixel to Pi's native view, images, or script source.

---

## Why `pi-tool-ui`?

- **Zero-intrusion stability**: Built *strictly* on Pi's official `pi.registerToolRenderer()` API. It never re-registers tools, never alters schemas, `execute()`, `outputSchema`, or system prompts, registers **zero** commands, shortcuts, or event listeners, and applies **zero** monkey-patches. Third-party extensions with custom renderers (`subagent`, `ask_user_question`, `plannotator`, custom MCP UIs) pass through untouched by reference.
- **High signal, zero visual clutter**: Replaces bulky full-width background slabs with transparent single-line rows so more of your conversation stays visible, while keeping critical alerts (`exit 1`, `truncated`, `limit`, partial failures, `+N / −M`) protected by priority trimming even on narrow splits.
- **Accurate wide-screen Split Diff**: Uses Pi 1.7.0 `details.patch` (with automatic line-delta tracking on Pi 1.6.1) for true dual-column old/new line numbers, aligns modified hunks by token similarity (inspired by `delta`) so leading insertions never mispair word diffs, wraps overflowing lines and long context lines losslessly via `sliceByColumn` (zero dropped characters), and caches parsed/rendered frames across redraws.
- **Actionable failure summaries**: Deduplicates shell exit status (`exit N`, `timeout`, `aborted`) and skips boilerplate log footers or stack frames to surface the actual failing assertion/error on the branch line, paired with clickable OSC 8 links to truncated full output files.
- **Bilingual EN / ZH out of the box**: Defaults to clean English; set `PI_TOOL_UI_LANG=zh` for aligned 8-column Chinese action labels (`读取文件`, `修改文件`, `运行命令`, `搜索文件`, …) and Chinese summaries—no extra commands or config files needed.

---

## Best Fit / Ideal Use Cases

- **Wide-screen coding & code review**: Inspect multi-hunk `edit` changes in an aligned side-by-side Split Diff with accurate line numbers, word-level emphasis, and lossless wrapping, then drop back to native unified diff automatically below 100 columns.
- **Debugging failing tests & shell pipelines**: Quickly spot syntax-highlighted commands, live streaming output, exit codes/timeouts, and the real root-cause error line without scrolling through verbose logs.
- **Heavy file, search, web & MCP workflows**: Get accurate `read` line/blank-line/pagination counts, true `grep` match counts (excluding context lines), `pi-fff` pagination/fuzzy badges, `pi-web-access` partial/full failure reasons, `codemode` call breakdowns & cost, and clean rows for generic MCP tools.
- **Split panes & narrow terminals (Orca / tmux / WSL)**: Priority-based metric trimming, tail-preserving path truncation, and `visibleWidth`-aware alignment keep CJK/Unicode rows clean without wrapping or overflow.
- **Teams & daily users who prioritize reliability**: Full compatibility with `codemode` structured objects/images, Fullscreen mouse hit-testing, Regular scrollback, and `/export` HTML fidelity.

---

## Key Features

- **Minimal dot indicators & two-tier semantic palette**: Green dot (`●`) for success, red for failure, amber for warnings/partial failures, and a low-overhead violet (`accent`) 4-frame pulse (`· → • → ● → •`, 200ms) with live elapsed time while waiting or running. Read-only tools stay neutral (`toolTitle`); mutating/executing tools (`edit`, `write`, `bash`, `pwsh`, `codemode`) use warm gold (`syntaxFunction`).
- **Single-line shell syntax highlighting & smart error extraction**: Colors command names, flags, quoted strings, env vars, pipes/operators, and comments (without misparsing `#` inside URLs or refs). Multi-line commands display the first meaningful line + `(+N lines)`. On failure, switches from `displaySummary` back to the raw command and highlights the highest-signal error line.
- **Responsive wide Split Diff with render caching**: Automatically activates at `>= 100` columns with dynamic header path budgeting, similarity-aligned hunks, word-level inverse emphasis, lossless column wrapping for both changed and context lines, and width-keyed caching.
- **Streaming argument progress**: Live `generating · N lines / N edits` indicators while Pi streams large `write`, `edit`, or `codemode` payloads.
- **Universal terminal support**: No Nerd Fonts required; adapts to all Pi themes (`dark`, `light`, `system`, custom); emits OSC 8 clickable links for local files, URLs, and truncated full-output logs when supported.

---

## Language & Label Options

`pi-tool-ui` defaults to **English**. You can switch to Chinese at any time with an environment variable (no config file or extra slash command required):

| Environment Variable | Values | Behavior |
| --- | --- | --- |
| `PI_TOOL_UI_LANG` | `en` (default) / `zh` | `en` renders English tool aliases and metrics (`read`, `3 lines`, `exit 1`). `zh` renders aligned 8-column Chinese action labels (`读取文件`, `运行命令`) and Chinese summaries (`3 行`, `退出 1`). |
| `PI_TOOL_UI_LABELS` | `raw` / `en` | Optional in `zh` mode: keeps raw English short tool names (`read`, `bash`, `pwsh`) while keeping Chinese summaries. |

Set `export PI_TOOL_UI_LANG=zh` in Bash/Zsh or `$env:PI_TOOL_UI_LANG = 'zh'` in PowerShell before starting Pi. Use `en` to switch back.

---

## Supported Tools

| Source | Tools | EN / ZH Label | Collapsed Summary |
| --- | --- | --- | --- |
| Pi Built-in | `read` | `read` / `读取文件` | Clickable path (`[skill]` badge for `SKILL.md`), accented line range, accurate line / blank-line / pagination counts (`more`, `N total`), or image MIME |
| Pi Built-in | `edit`, `write` | `edit`, `write` / `修改文件`, `写入文件` | `path:firstChangedLine`, `+added / −removed`, multi-edit count, wide side-by-side Split Diff; `write` line count, streaming progress & size |
| Pi Built-in | `bash`, `powershell` | `bash`, `pwsh` / `运行命令` | `displaySummary` on success, syntax-highlighted raw command + `(+N lines)` & root-cause error line on failure, live output, `exit N` / `timeout` / `aborted` |
| Pi Built-in | `grep`, `find`, `ls` | `grep`, `find`, `ls` / `搜索内容`, `搜索文件`, `查看目录` | Highlighted pattern, path & `glob`, true match count (excluding `grep -C` context lines) or file/item counts, explicit limits & truncation |
| Pi Built-in | `codemode` | `codemode` / `运行脚本` | Recognizes both `tools.*` and Pi 1.7.0 `models.*`, call breakdown, live nested call preview, image/cost summary, failure & cancel counts |
| Pi Built-in | `tool_search` | `tools` / `查找工具` | Query string and number of loaded tools |
| `npm:@ff-labs/pi-fff` | `ffgrep`, `fffind` (and `override` `grep`/`find`) | `ffgrep`, `fffind` / `搜索内容`, `搜索文件` | FFF hit count, `next page` / `more`, `fuzzy` / `literal fallback` / `weak match` badges; expands to native FFF view |
| `npm:pi-web-access` | `web_search`, `fetch_content`, `get_search_content`, `source_check` | `web`, `fetch`, `web_read`, `verify` / `联网搜索`, `抓取网页`, `读取缓存`, `核查来源` | Queries/domains & offsets, source/char/match counts, live progress, curator hints, and extracted failure reasons on partial/full failures |
| Generic MCP / No Custom UI | Any tool without a custom renderer (e.g. `mcp__server__tool`) | `server:tool` | Transparent single-line dot row with key arg, line/image count & duration; expands to native call & result |

---

## Compatibility

| Dimension | Details |
| --- | --- |
| **Host** | **Pi** (`@earendil-works/pi-coding-agent`) **1.6.1+**, using `pi.registerToolRenderer()` and `renderShell: "self"`. [Native CI](https://github.com/yearsadrift/pi-tool-ui/actions/workflows/compatibility.yml) tests Pi 1.8.0 on Windows, macOS, and Linux. |
| **Terminal Modes** | **Fullscreen** (mouse click per-row expand, `Ctrl+O`, native scroll & `Ctrl+End`) and **Regular** (`Ctrl+O`, native terminal scrollback) |
| **Themes** | Semantic Pi theme tokens only—automatically adapts to `dark`, `light`, `system`, and custom themes |
| **Exports & Images** | Full `/export` HTML fidelity (retains full `write` content and `codemode` script source); respects `terminal.showImages` and `images.blockImages` |
| **Coexistence** | Zero event listeners; passes through custom renderers (`subagent`, `ask_user_question`, `plannotator`, custom MCP) by reference |

---

## Installation

Install [Pi 1.6.1 or newer](https://github.com/earendil-works/pi#getting-started) and Git first. Run the commands in your system shell, not inside Pi.

### Windows (PowerShell)

Open PowerShell in Windows Terminal. Install [Git for Windows](https://gitforwindows.org/) if `git --version` is not available, then reopen the terminal so it sees Git on `PATH`.

```powershell
pi --version
pi install 'git:github.com/yearsadrift/pi-tool-ui'
pi list
```

If the PowerShell execution policy blocks `pi.ps1`, use `pi.cmd` in place of `pi`. If you run Pi **inside WSL**, use the Linux instructions in the WSL terminal instead.

### macOS (Zsh)

In Terminal or iTerm2, check `git --version`. If macOS prompts for the Xcode Command Line Tools, install them and run the commands again.

```sh
pi --version
pi install git:github.com/yearsadrift/pi-tool-ui
pi list
```

### Linux (Bash or Zsh)

Make sure `git --version` works; if not, install `git` with your distribution's package manager.

```sh
pi --version
pi install git:github.com/yearsadrift/pi-tool-ui
pi list
```

After installation, start Pi or run `/reload` in the session you already have open. `pi list` should show `git:github.com/yearsadrift/pi-tool-ui` under user packages.

For development on any of these systems, you can instead clone the repository with `git clone https://github.com/yearsadrift/pi-tool-ui.git` and run `pi install ./pi-tool-ui` from its parent directory. Pi loads the checkout in place; keep it at that path. Do not install both sources at the same time.

- If you also have another UI extension that styles the same built-in tools (e.g. `pi-tidy`, `pi-claude-code-ui`), disable one in `pi config` to avoid stacked rendering.
- To prevent `Ctrl+O` from also expanding Pi's startup help/resource header, set `"quietStartup": true` in Pi settings.
- Uninstall with `pi remove <source>` (check exact name via `pi list`), then run `/reload`.

---

## Local Demo & Testing

Run the offline demo or full test suite in the repository directory (the demo uses a temporary isolated Pi config; press `Ctrl+D` to exit). Host discovery checks Pi's managed install first, then global npm installs, or you can point `PI_TOOL_UI_PI_ROOT` to a specific `@earendil-works/pi-coding-agent` directory.

```sh
npm run demo -- fullscreen
npm run demo -- regular
npm test
```

Run `npm run test:install` for the networked smoke test. It installs from GitHub and from a clone of the checked-out commit, verifies that Pi loads the renderer, and leaves your normal Pi configuration alone.

---

## License

Released under the [MIT License](./LICENSE).
