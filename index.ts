import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	formatReadLineRange,
	type AgentToolResult,
	type ExtensionAPI,
	type Theme,
	type ThemeBg,
	type ThemeColor,
	type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import {
	Box,
	type Component,
	getCapabilities,
	getImageDimensions,
	hyperlink,
	imageFallback,
	type MouseEvent,
	type MouseEventResult,
	replaceControlCharacters,
	stripTerminalSequences,
	Text,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { prepareSplitDiff, renderPreparedSplitDiff, splitDiffMinWidth, type PreparedSplitDiff } from "./split-diff.ts";

const searchTools = new Set(["grep", "find", "ffgrep", "fffind"]);
const webTools = new Set(["web_search", "fetch_content", "get_search_content", "source_check"]);
const tools = new Set(["read", "bash", "powershell", "edit", "write", "ls", "codemode", "tool_search", ...searchTools, ...webTools]);
const fffPackage = /^npm:@ff-labs\/pi-fff(?:@[^/]+)?$/;
const webAccessPackage = /^npm:pi-web-access(?:@[^/]+)?$/;
const scriptHeader = /^Script (?:completed|failed)\r?\nWall time [\d.]+ seconds\r?\nOutput:\s*$/;
const shellStatusPattern = /^Command (?:exited with code (\d+)|timed out after (.+?)(?:\.\s+(.+))?|aborted|terminated without an exit code)$/;
const shellFooterPattern = /^\[Showing (?:lines |last ).+?\. (?:Full output: (.+)|Could not save the full output: (.+))\]$/;
const readMoreFooterPattern = /^\[(\d+) more lines in file\. Use offset=(\d+) to continue\.\]$/;
const readShowingFooterPattern = /^\[Showing lines (\d+)-(\d+) of (\d+)(?: \([^)]*\))?\. Use offset=(\d+) to continue\.\]$/;
const genericFooterPattern = /^\[(?:Showing lines |Truncated |Matches truncated|Results truncated|Entries truncated|Line \d+ is |\d+ more lines in file\.|\d+ (?:matches|results|entries) limit reached\b|\d+(?:\.\d+)?\s*(?:B|KB|MB|GB) limit reached\b|Some lines truncated to \d+ chars\.)/;
const lowSignalErrorLine = /^(?:see\b.*\blog|for details\b|npm err!\s*(?:a complete log|code\b|path\b|errno\b|syscall\b)|yarn\s+error\b.*exit code|exit status \d+|at\s+(?:Object\.|async\s+)?[^\s]+(?:\s*\([^)]+\))?|stack trace:?|\^+~*|\|\s*\^+|[=\-*_─━·.]{3,})$/i;
const highSignalErrorLine = /(?:^|\b)(?:assertionerror|typeerror|referenceerror|syntaxerror|rangeerror|error:|err!|expected\b|received\b|fail(?:ed|ure)?\b|fatal:|panic:|traceback|exception\b|enoent|eacces|eperm|econnrefused|etimedout|command not found|not recognized|permission denied|no such file|cannot find|failed to|segmentation fault|killed|abort(?:ed)?|timed out)|错误|失败|不存在|拒绝访问/i;
const webFailureLinePattern = /\b(?:error|failed|timeout|timed out|http\s+\d{3}|forbidden|not found|unreachable|refused|denied)\b|失败|错误|超时/i;
const rowState = Symbol("pi-tool-ui row");
const pulseFrames = ["·", "•", "●", "•"];
const animationIntervalMs = 200;
const maxMissedAnimationTicks = 2;
const activeColor: ThemeColor = "accent";
const toolNamePadWidth = 8;
const minAlignedRowWidth = 48;
const collapsedRawNames: Record<string, string> = {
	powershell: "pwsh",
	web_search: "web",
	fetch_content: "fetch",
	get_search_content: "web_read",
	source_check: "verify",
	tool_search: "tools",
};
const collapsedChineseNames: Record<string, string> = {
	read: "读取文件",
	edit: "修改文件",
	write: "写入文件",
	ls: "查看目录",
	bash: "运行命令",
	powershell: "运行命令",
	grep: "搜索内容",
	ffgrep: "搜索内容",
	find: "搜索文件",
	fffind: "搜索文件",
	codemode: "运行脚本",
	tool_search: "查找工具",
	web_search: "联网搜索",
	fetch_content: "抓取网页",
	get_search_content: "读取缓存",
	source_check: "核查来源",
};
type RenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type Line = (width: number) => string;

interface RowState {
	args?: Record<string, unknown>;
	callSlot?: ToggleSlot;
	expandedBox?: Box;
	nativeCall?: Component;
	nativeCallExpanded?: boolean;
	nativeResult?: Component;
	nativeTimerPending?: boolean;
	frame?: number;
	animating?: boolean;
	ticking?: boolean;
	missedTicks?: number;
	invalidate?: () => void;
	pendingStartedAt?: number;
	execStartedAt?: number;
}

interface ResultDetails {
	diff?: string;
	patch?: string;
	firstChangedLine?: number;
	truncation?: {
		truncated?: boolean;
		content?: string;
		totalLines?: number;
		outputLines?: number;
		firstLineExceedsLimit?: boolean;
	};
	fullOutputPath?: string;
	fullOutputError?: string;
	matchLimitReached?: number;
	resultLimitReached?: number;
	entryLimitReached?: number;
	totalMatched?: number;
	linesTruncated?: boolean;
	imageUnsupportedByModel?: string;
	loaded?: string[];
	error?: string;
	phase?: string;
	progress?: number;
	currentQuery?: string;
	curatorUrl?: string;
	shortcut?: string;
	browserOpenError?: string;
	timeoutSeconds?: number;
	queryCount?: number;
	successfulQueries?: number;
	totalResults?: number;
	curated?: boolean;
	summary?: { text?: string };
	fetchId?: string;
	fetchUrls?: string[];
	urlCount?: number;
	successful?: number;
	title?: string;
	totalChars?: number;
	truncated?: boolean;
	imageCount?: number;
	hasImage?: boolean;
	matchCount?: number;
	returnedMatches?: number;
	resultCount?: number;
	contentLength?: number;
	nextOffset?: number;
	calls?: { name: string; args?: string; status: "running" | "ok" | "error" | "cancelled"; error?: string; cost?: number }[];
}

interface MetricSegment {
	text: string;
	color: ThemeColor;
	priority?: 0 | 1 | 2;
}

class CompactLines implements Component {
	private cache?: { width: number; lines: string[] };

	constructor(private lines: Line[], private padding: number, private onRender?: () => void) {}

	invalidate(): void {
		this.cache = undefined;
	}

	render(width: number): string[] {
		this.onRender?.();
		if (width < 1) return [];
		if (this.cache?.width === width) return this.cache.lines;

		const padding = Math.min(this.padding, Math.floor((width - 1) / 2));
		const margin = " ".repeat(padding);
		const inner = width - padding * 2;
		const lines = this.lines.map((line) => margin + line(inner) + margin);
		this.cache = { width, lines };
		return lines;
	}
}

class ToggleSlot implements Component {
	private hidden = false;

	constructor(private inner: Component) {}

	hide(): void {
		if (!this.hidden) {
			this.hidden = true;
			this.inner.invalidate();
		}
	}

	invalidate(): void {
		this.inner.invalidate();
	}

	handleMouse(event: MouseEvent): MouseEventResult | undefined {
		if (this.hidden) return undefined;
		return this.inner.handleMouse?.(event);
	}

	render(width: number): string[] {
		if (this.hidden) return [];
		return this.inner.render(width);
	}
}

class SplitDiffExpandedComponent implements Component {
	private prepared?: PreparedSplitDiff;
	private cache?: { width: number; lines: string[] };

	constructor(
		private diff: string,
		private patch: string | undefined,
		private buildHeader: (innerWidth: number) => string,
		private padding: number,
		private theme: Theme,
		private fallbackCall: Component | undefined,
		private fallbackResult: Component,
		private fallbackBox?: Box,
	) {}

	invalidate(): void {
		this.cache = undefined;
		this.fallbackBox?.invalidate();
		this.fallbackCall?.invalidate();
		this.fallbackResult.invalidate();
	}

	handleMouse(event: MouseEvent): MouseEventResult | undefined {
		if (event.width >= splitDiffMinWidth) return undefined;
		if (this.fallbackBox) return this.fallbackBox.handleMouse?.(event);
		return this.fallbackResult.handleMouse?.(event) ?? this.fallbackCall?.handleMouse?.(event);
	}

	render(width: number): string[] {
		if (width < splitDiffMinWidth) {
			if (this.fallbackBox) return this.fallbackBox.render(width);
			const lines: string[] = [];
			if (this.fallbackCall) lines.push(...this.fallbackCall.render(width));
			lines.push(...this.fallbackResult.render(width));
			return lines;
		}
		if (this.cache?.width === width) return this.cache.lines;
		this.prepared ??= prepareSplitDiff(this.diff, this.theme, this.patch);
		const padding = Math.min(this.padding, Math.floor((width - 1) / 2));
		const inner = width - padding * 2;
		const lines = renderPreparedSplitDiff({
			prepared: this.prepared,
			width,
			padding: this.padding,
			theme: this.theme,
			header: this.buildHeader(inner),
		});
		this.cache = { width, lines };
		return lines;
	}
}

const activeAnimations = new Set<RowState>();
let animationTimer: ReturnType<typeof setInterval> | undefined;

function getRow(context: RenderContext): RowState {
	return context.state[rowState] ??= {};
}

function tickAnimations(): void {
	for (const row of [...activeAnimations]) {
		if (!row.animating || !row.invalidate || (row.missedTicks ?? 0) >= maxMissedAnimationTicks) {
			activeAnimations.delete(row);
			continue;
		}
		row.missedTicks = (row.missedTicks ?? 0) + 1;
		row.frame = ((row.frame ?? 0) + 1) % pulseFrames.length;
		row.ticking = true;
		try {
			row.invalidate();
		} finally {
			row.ticking = false;
		}
	}
	if (activeAnimations.size === 0 && animationTimer) {
		clearInterval(animationTimer);
		animationTimer = undefined;
	}
}

function prepareAnimation(row: RowState, context: RenderContext): void {
	const now = Date.now();
	row.pendingStartedAt ??= now;
	if (context.executionStarted) row.execStartedAt ??= now;
	row.frame ??= 0;
	row.animating = true;
	row.invalidate = context.invalidate;
}

function scheduleAnimation(row: RowState): void {
	if (!row.animating || !row.invalidate) return;
	row.missedTicks = 0;
	if (!activeAnimations.has(row)) {
		activeAnimations.add(row);
		if (!animationTimer) {
			animationTimer = setInterval(tickAnimations, animationIntervalMs);
			animationTimer.unref?.();
		}
	}
}

function stopAnimation(row: RowState): void {
	row.animating = false;
	row.invalidate = undefined;
	row.missedTicks = 0;
	activeAnimations.delete(row);
	if (activeAnimations.size === 0 && animationTimer) {
		clearInterval(animationTimer);
		animationTimer = undefined;
	}
}

function activeSymbol(row: RowState): string {
	return pulseFrames[(row.frame ?? 0) % pulseFrames.length]!;
}

function getElapsedMs(row: RowState, executionStarted: boolean): number {
	const startedAt = executionStarted ? (row.execStartedAt ?? row.pendingStartedAt) : row.pendingStartedAt;
	return startedAt === undefined ? 0 : Math.max(0, Date.now() - startedAt);
}

function formatLiveElapsed(ms: number): string {
	const totalSeconds = Math.floor(ms / 1000);
	if (totalSeconds < 1) return "";
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}m${seconds}s`;
}

function durationColor(ms: number | undefined): ThemeColor {
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1000) return "dim";
	return ms >= 5000 ? "warning" : "muted";
}

function isChineseUi(): boolean {
	const lang = process.env.PI_TOOL_UI_LANG?.trim().toLowerCase();
	return Boolean(lang && (lang === "zh" || lang.startsWith("zh-") || lang.startsWith("zh_") || lang === "chinese"));
}

function plural(n: number, singular: string, pluralForm = `${singular}s`): string {
	return `${n} ${n === 1 ? singular : pluralForm}`;
}

function formatCharCount(chars: number, zh: boolean): string {
	if (chars < 1000) return zh ? `${chars} 字` : `${chars} chars`;
	return zh ? `${(chars / 1000).toFixed(1)}k 字` : `${(chars / 1000).toFixed(1)}k chars`;
}

function formatCost(cost: number): string {
	if (!Number.isFinite(cost) || cost <= 0) return "";
	if (cost < 0.01) {
		const fixed = cost.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
		return fixed === "0" ? "<$0.0001" : `$${fixed}`;
	}
	return `$${cost.toFixed(2)}`;
}

function isInvalidStringArg(value: unknown): boolean {
	return value !== undefined && value !== null && typeof value !== "string";
}

function safeHomedir(): string {
	try { return homedir(); } catch { return ""; }
}

function isLinkablePath(raw: string): boolean {
	return Boolean(raw) && !/[*?[\]{}]/.test(raw);
}

function isFffLinkablePath(raw: string): boolean {
	return Boolean(raw.trim()) && isLinkablePath(raw) && !/(?:^|\s)!/.test(raw);
}

function isBuiltinSearchLinkablePath(raw: string, target: string | undefined): boolean {
	if (!raw || /[*?{}]/.test(raw)) return false;
	if (/[\[\]]/.test(raw)) return Boolean(target && existsSync(target));
	return true;
}

// Pi's built-in tools normalize path arguments via core/tools/path-utils (private to Pi).
function resolveToolTarget(raw: string, cwd: string): string | undefined {
	if (!raw) return undefined;
	let path = raw.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ").replace(/^@/, "");
	if (process.platform === "win32" && !path.includes("\\")) {
		path = path.replace(/^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i,
			(_, drive: string, tail = "") => `${drive.toUpperCase()}:\\${tail.replaceAll("/", "\\")}`);
	}
	if (path === "~") {
		const home = safeHomedir();
		if (!home) return undefined;
		path = home;
	} else if (path.startsWith("~/") || (process.platform === "win32" && path.startsWith("~\\"))) {
		const home = safeHomedir();
		if (!home) return undefined;
		path = join(home, path.slice(2));
	} else if (path.startsWith("file://")) {
		try { path = fileURLToPath(path); } catch { return undefined; }
	}
	return resolve(cwd, path);
}

// Pi's read tool additionally tries alternate macOS on-disk spellings.
function resolveReadTarget(raw: string, cwd: string): string | undefined {
	const target = resolveToolTarget(raw, cwd);
	if (!target) return undefined;
	const nfd = target.normalize("NFD");
	const curly = target.replaceAll("'", "’");
	const screenshot = target.replace(/ (AM|PM)\./gi, "\u202f$1.");
	if (target === nfd && target === curly && target === screenshot) return target;
	return [target, screenshot, nfd, curly, nfd.replaceAll("'", "’")].find(existsSync) ?? target;
}

function pathToFileLink(absolutePath: string | undefined): string | undefined {
	if (!getCapabilities().hyperlinks || !absolutePath) return undefined;
	try {
		return pathToFileURL(absolutePath).href;
	} catch {
		return undefined;
	}
}

function shortenUrl(raw: string): string {
	const cleaned = oneLine(raw);
	if (!cleaned) return "";
	try {
		const url = new URL(cleaned);
		const host = url.host.replace(/^www\./i, "");
		const pathname = url.pathname === "/" ? "" : url.pathname.replace(/\/+$/, "");
		return `${host}${pathname}`;
	} catch {
		return cleaned.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/+$/, "");
	}
}

function buildWebLink(raw: string): string | undefined {
	if (!getCapabilities().hyperlinks) return undefined;
	const cleaned = oneLine(raw);
	return /^https?:\/\//i.test(cleaned) ? cleaned : undefined;
}

function extractStringList(single: unknown, list: unknown): string[] {
	if (Array.isArray(list)) {
		return list.map(oneLine).filter(Boolean);
	}
	const item = oneLine(single);
	return item ? [item] : [];
}

function formatShellCommand(raw: unknown): { text: string; extraLines: number } {
	if (typeof raw !== "string") return { text: "", extraLines: 0 };
	const lines = stripTerminalSequences(raw)
		.split(/\r\n?|\n/)
		.map((line) => replaceControlCharacters(line).trim())
		.filter(Boolean);
	if (lines.length === 0) return { text: "", extraLines: 0 };
	return { text: lines[0]!, extraLines: lines.length - 1 };
}

function countTextLines(text: string): number {
	return text.length === 0 ? 0 : text.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n").length;
}

const mcpToolPattern = /^mcp__([^_]+(?:_[^_]+)*)__(.+)$/;
const maxGenericToolNameWidth = 18;

function useRawToolLabels(): boolean {
	const mode = process.env.PI_TOOL_UI_LABELS?.trim().toLowerCase();
	return mode === "raw" || mode === "en";
}

function displayToolName(name: string): string {
	const useChineseLabel = isChineseUi() && !useRawToolLabels();
	const alias = useChineseLabel ? collapsedChineseNames[name] : collapsedRawNames[name];
	if (alias) return alias;
	const mcpMatch = name.match(mcpToolPattern);
	const formatted = mcpMatch ? `${mcpMatch[1]}:${mcpMatch[2]}` : name;
	return visibleWidth(formatted) > maxGenericToolNameWidth
		? truncateToWidth(formatted, maxGenericToolNameWidth, "…")
		: formatted;
}

function stripReadPaginationFooter(rawText: string): { body: string; moreLines?: number; totalLines?: number } {
	const normalized = rawText.replace(/\r\n?/g, "\n");
	const parts = normalized.split("\n");
	while (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
	if (parts.length === 0) return { body: normalized };
	const last = parts[parts.length - 1]!.trim();
	const moreMatch = last.match(readMoreFooterPattern);
	const showingMatch = moreMatch ? undefined : last.match(readShowingFooterPattern);
	if (!moreMatch && !showingMatch) return { body: normalized };

	parts.pop();
	if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
	return {
		body: parts.join("\n"),
		moreLines: moreMatch ? Number.parseInt(moreMatch[1]!, 10) : undefined,
		totalLines: showingMatch ? Number.parseInt(showingMatch[3]!, 10) : undefined,
	};
}

function countGrepMatches(lines: string[]): number {
	const nonSeparator = lines.filter((line) => line.trim() !== "--");
	let matchLines = 0;
	let contextLines = 0;
	for (const line of nonSeparator) {
		if (/^.+?:\d+:/.test(line)) matchLines++;
		else if (/^.+?-\d+-/.test(line)) contextLines++;
	}
	return matchLines > 0 || contextLines > 0 ? matchLines : nonSeparator.length;
}

function pickShellErrorLine(lines: string[]): string | undefined {
	const meaningful = lines.filter((line) => line !== "(no output)" && !/^[=\-*_─━·.]{3,}$/.test(line));
	if (meaningful.length === 0) return undefined;
	const nonNoise = meaningful.filter((line) => !lowSignalErrorLine.test(line));
	const pool = nonNoise.length > 0 ? nonNoise : meaningful;
	for (let i = pool.length - 1; i >= 0; i--) {
		if (highSignalErrorLine.test(pool[i]!)) return pool[i]!;
	}
	return pool[pool.length - 1];
}

function pickWebFailureLine(lines: string[]): string | undefined {
	const bodyLines = lines.filter((line) => !/^#{1,6}\s+/.test(line));
	const stripBullet = (line: string) => line.replace(/^[-*]\s+/, "").trim();
	const explicit = bodyLines.find((line) => webFailureLinePattern.test(line));
	if (explicit) return stripBullet(explicit);
	return bodyLines[0] ? stripBullet(bodyLines[0]) : lines[0];
}

function shellQuoteEnd(command: string, start: number, powershell: boolean): number {
	const quote = command[start];
	const escape = powershell ? "`" : "\\";
	let end = start + 1;
	while (end < command.length) {
		const ch = command[end];
		if (quote === '"' && ch === escape && end + 1 < command.length) end += 2;
		else if (ch !== quote) end++;
		else if (powershell && command[end + 1] === quote) end += 2;
		else return end + 1;
	}
	return end;
}

function shellVariableEnd(command: string, start: number, powershell: boolean): number {
	const body = start + 1;
	if (command[body] === "{") {
		const close = command.indexOf("}", body + 1);
		return close < 0 ? command.length : close + 1;
	}
	const pattern = powershell ? /^(?:\w+(?::\w+)?|[?^$])/ : /^(?:[?*@#0-9]|\w+)/;
	return body + (pattern.exec(command.slice(body))?.[0].length ?? 0);
}

function highlightShellCommand(command: string, theme: Theme, powershell: boolean): string {
	let out = "";
	let i = 0;
	let expectCommand = true;
	const len = command.length;

	while (i < len) {
		const ch = command[i]!;
		if (/\s/.test(ch)) {
			let j = i + 1;
			while (j < len && /\s/.test(command[j]!)) j++;
			out += command.slice(i, j);
			i = j;
			continue;
		}
		if (ch === "#") {
			out += theme.fg("dim", command.slice(i));
			break;
		}
		const two = command.slice(i, i + 2);
		const four = command.slice(i, i + 4);
		if (four === "2>&1" || four === "1>&2") {
			out += theme.fg("accent", four);
			i += 4;
			continue;
		}
		if (two === "&&" || two === "||") {
			out += theme.fg("accent", two);
			expectCommand = true;
			i += 2;
			continue;
		}
		if (two === ">>" || two === "<<" || two === "2>" || two === "1>") {
			out += theme.fg("accent", two);
			i += 2;
			continue;
		}
		if (ch === "|" || ch === ";" || ch === "&" || ch === "(" || ch === ")") {
			out += theme.fg("accent", ch);
			if (ch !== ")") expectCommand = true;
			i++;
			continue;
		}
		if (ch === ">" || ch === "<") {
			out += theme.fg("accent", ch);
			i++;
			continue;
		}
		if (ch === "'" || ch === '"') {
			const j = shellQuoteEnd(command, i, powershell);
			out += theme.fg("syntaxVariable", command.slice(i, j));
			expectCommand = false;
			i = j;
			continue;
		}
		if (ch === "$") {
			const j = shellVariableEnd(command, i, powershell);
			out += theme.fg("syntaxFunction", command.slice(i, j));
			expectCommand = false;
			i = j;
			continue;
		}

		let j = i;
		while (j < len && !/[\s|;&<>()'"]/.test(command[j]!)) j++;
		if (j === i) {
			out += command[i]!;
			i++;
			continue;
		}
		const word = command.slice(i, j);
		if (expectCommand) {
			const envMatch = word.match(/^([A-Za-z_][A-Za-z0-9_]*)(=)(.*)$/);
			if (envMatch) {
				out += theme.fg("syntaxFunction", envMatch[1]!) + theme.fg("dim", "=") + theme.fg("syntaxVariable", envMatch[3]!);
			} else {
				out += theme.fg("text", word);
				expectCommand = false;
			}
		} else if (/^-{1,2}[A-Za-z0-9]/.test(word)) {
			out += theme.fg("muted", word);
		} else {
			out += theme.fg("toolOutput", word);
		}
		i = j;
	}
	return out;
}

const genericArgPriorityKeys = ["query", "url", "file_path", "path", "command", "title", "name", "repo", "id", "pattern", "text", "prompt"];

function renderGenericSubject(args: Record<string, unknown> | undefined, cwd: string, maxWidth: number, theme: Theme): string {
	if (!args || typeof args !== "object") return "";
	const entries = Object.entries(args).filter(([, value]) => value !== undefined && value !== null && value !== "");
	if (entries.length === 0) return "";
	const preferred = genericArgPriorityKeys.map((key) => entries.find(([k]) => k === key)).find(Boolean) ?? entries[0]!;
	const [key, value] = preferred;
	const extra = entries.length > 1 ? ` +${entries.length - 1}` : "";
	const extraWidth = visibleWidth(extra);
	const keepExtra = extraWidth > 0 && maxWidth > extraWidth + 8;
	const budget = keepExtra ? maxWidth - extraWidth : maxWidth;

	let rendered: string;
	if (typeof value === "string") {
		const cleaned = oneLine(value);
		if (!cleaned) return "";
		if (key === "url" || /^https?:\/\//i.test(cleaned)) {
			rendered = styleUrl(shortenUrl(cleaned), budget, theme, buildWebLink(cleaned));
		} else if (key === "path" || key === "file_path") {
			const target = isLinkablePath(value) ? resolveToolTarget(value, cwd) : undefined;
			const display = target ? shortenPath(target, cwd) : shortenPath(cleaned, cwd);
			rendered = stylePath(display, "", budget, theme, pathToFileLink(target));
		} else if (key === "query" || key === "pattern" || key === "title" || key === "prompt") {
			rendered = theme.fg("syntaxVariable", truncateToWidth(`"${cleaned}"`, budget, "…"));
		} else {
			const keyPrefix = `${key}=`;
			const keyWidth = visibleWidth(keyPrefix);
			if (budget > keyWidth + 4) {
				rendered = theme.fg("dim", keyPrefix) + theme.fg("syntaxVariable", truncateToWidth(`"${cleaned}"`, budget - keyWidth, "…"));
			} else {
				rendered = theme.fg("syntaxVariable", truncateToWidth(`"${cleaned}"`, budget, "…"));
			}
		}
	} else if (typeof value === "number" || typeof value === "boolean") {
		const text = `${key}=${String(value)}`;
		rendered = theme.fg("toolOutput", truncateToWidth(text, budget, "…"));
	} else {
		const serialized = oneLine(JSON.stringify(value) ?? String(value));
		const text = `${key}=${serialized}`;
		rendered = theme.fg("dim", truncateToWidth(text, budget, "…"));
	}
	return keepExtra ? rendered + theme.fg("dim", extra) : rendered;
}

function formatNestedCallPreview(call: NonNullable<ResultDetails["calls"]>[number] | undefined, cwd: string, zh: boolean): string {
	if (!call) return "";
	const name = oneLine(call.name);
	if (!name) return "";
	const rawArgs = typeof call.args === "string" ? call.args.trim() : "";
	if (!rawArgs || rawArgs === "{}") return "";
	let target = "";
	try {
		const parsed = JSON.parse(rawArgs) as Record<string, unknown> | null;
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			const summary = oneLine(parsed.displaySummary);
			const cmdInfo = formatShellCommand(parsed.command);
			const command = cmdInfo.text
				? (cmdInfo.extraLines > 0
					? `${cmdInfo.text} (+${zh ? `${cmdInfo.extraLines} 行` : plural(cmdInfo.extraLines, "line")})`
					: cmdInfo.text)
				: "";
			const rawFilePath = typeof parsed.file_path === "string"
				? parsed.file_path
				: typeof parsed.path === "string"
					? parsed.path
					: "";
			const fileTarget = rawFilePath && isLinkablePath(rawFilePath) ? resolveToolTarget(rawFilePath, cwd) : undefined;
			const filePath = fileTarget ? shortenPath(fileTarget, cwd) : shortenPath(oneLine(rawFilePath), cwd);
			const pattern = oneLine(parsed.pattern);
			const query = oneLine(parsed.query) || extractStringList(undefined, parsed.queries)[0] || "";
			const url = oneLine(parsed.url) || extractStringList(undefined, parsed.urls)[0] || "";
			if (summary) target = summary;
			else if (command) target = command;
			else if (pattern && filePath && filePath !== ".") target = `"${pattern}"  ${filePath}`;
			else if (pattern) target = `"${pattern}"`;
			else if (filePath) target = filePath;
			else if (query) target = `"${query}"`;
			else if (url) target = shortenUrl(url);
		}
	} catch {
		target = oneLine(rawArgs);
	}
	return target ? `${name}  ${target}` : "";
}

function oneLine(value: unknown): string {
	return typeof value === "string" ? replaceControlCharacters(stripTerminalSequences(value)).trim() : "";
}

function normalizeSlashes(value: string): string {
	return sep === "/" ? value : value.replaceAll("\\", "/");
}

function isWithinBase(rel: string): boolean {
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function canonicalizeExistingPrefix(absPath: string): string {
	if (process.platform === "win32" && absPath.startsWith("\\\\")) return absPath;
	let current = absPath;
	const tail: string[] = [];
	while (true) {
		try {
			const real = realpathSync(current);
			return tail.length > 0 ? join(real, ...tail.reverse()) : real;
		} catch {
			const parent = dirname(current);
			if (parent === current) return absPath;
			tail.push(basename(current));
			current = parent;
		}
	}
}

function relativeIfWithin(base: string, target: string): string | undefined {
	const rel = relative(base, target);
	if (rel === "") return "";
	return isWithinBase(rel) ? normalizeSlashes(rel) : undefined;
}

function shortenPath(raw: string, cwd: string): string {
	const cleaned = oneLine(raw);
	if (!cleaned) return "";
	if (!isAbsolute(cleaned)) {
		const rel = normalizeSlashes(cleaned).replace(/^(?:\.\/)+/, "");
		return rel || ".";
	}
	const resolved = resolve(cleaned);
	const resolvedCwd = resolve(cwd);
	const lexicalCwd = relativeIfWithin(resolvedCwd, resolved);
	if (lexicalCwd !== undefined) return lexicalCwd || ".";

	const home = safeHomedir();
	const resolvedHome = home ? resolve(home) : "";

	// Resolve symlinks (e.g. macOS /tmp -> /private/tmp, Linux symlinked cwd or $HOME)
	// only when the lexical check missed, so symlinks inside cwd keep their lexical label.
	const canonicalTarget = canonicalizeExistingPrefix(resolved);
	const canonicalCwd = canonicalizeExistingPrefix(resolvedCwd);
	if (canonicalTarget !== resolved || canonicalCwd !== resolvedCwd) {
		const canonicalRelCwd = relativeIfWithin(canonicalCwd, canonicalTarget);
		if (canonicalRelCwd !== undefined) return canonicalRelCwd || ".";
	}

	if (resolvedHome) {
		const lexicalHome = relativeIfWithin(resolvedHome, resolved);
		if (lexicalHome !== undefined) return lexicalHome ? `~/${lexicalHome}` : "~";
		const canonicalHome = canonicalizeExistingPrefix(resolvedHome);
		if (canonicalTarget !== resolved || canonicalHome !== resolvedHome) {
			const canonicalRelHome = relativeIfWithin(canonicalHome, canonicalTarget);
			if (canonicalRelHome !== undefined) return canonicalRelHome ? `~/${canonicalRelHome}` : "~";
		}
	}
	return normalizeSlashes(resolved);
}

function truncatePath(displayPath: string, maxWidth: number): string {
	if (maxWidth <= 0) return "";
	if (visibleWidth(displayPath) <= maxWidth) return displayPath;
	if (maxWidth <= 2) return truncateToWidth(displayPath, maxWidth, "…");
	const parts = displayPath.split("/").filter(Boolean);
	if (parts.length < 2) return truncateToWidth(displayPath, maxWidth, "…");

	let tail = parts[parts.length - 1]!;
	if (visibleWidth(`…/${tail}`) > maxWidth) {
		return truncateToWidth(tail, maxWidth, "…");
	}
	for (let i = parts.length - 2; i >= 0; i--) {
		const candidate = `${parts[i]}/${tail}`;
		if (visibleWidth(`…/${candidate}`) > maxWidth) break;
		tail = candidate;
	}
	return `…/${tail}`;
}

function stylePath(displayPath: string, range: string, maxWidth: number, theme: Theme, linkUrl?: string): string {
	if (maxWidth <= 0) return "";
	const rangeWidth = visibleWidth(range);
	const keepRange = rangeWidth > 0 && maxWidth > rangeWidth + 4;
	const pathBudget = keepRange ? maxWidth - rangeWidth : maxWidth;
	const fitted = truncatePath(displayPath, pathBudget);
	const trailingSlash = fitted.length > 1 && fitted.endsWith("/");
	const body = trailingSlash ? fitted.slice(0, -1) : fitted;
	const slash = body.lastIndexOf("/");
	const styledPath = slash >= 0
		? theme.fg("dim", body.slice(0, slash + 1)) + theme.fg("text", body.slice(slash + 1)) + (trailingSlash ? theme.fg("dim", "/") : "")
		: theme.fg("text", body) + (trailingSlash ? theme.fg("dim", "/") : "");
	const linkedPath = linkUrl ? hyperlink(styledPath, linkUrl) : styledPath;
	return keepRange ? linkedPath + theme.fg("accent", range) : linkedPath;
}

function formatDuration(durationMs: number | undefined): string {
	if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return "";
	if (durationMs < 999.5) return `${Math.round(durationMs)}ms`;
	if (durationMs < 59_950) return `${(durationMs / 1000).toFixed(1)}s`;
	const totalSeconds = Math.round(durationMs / 1000);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	return `${minutes}m${seconds}s`;
}

function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function countDiffLines(diff: string | undefined): { added: number; removed: number } | undefined {
	if (typeof diff !== "string" || !diff) return undefined;
	let added = 0;
	let removed = 0;
	for (const line of diff.split(/\r\n?|\n/)) {
		if (line.startsWith("+") && !line.startsWith("+++")) added++;
		else if (line.startsWith("-") && !line.startsWith("---")) removed++;
	}
	return { added, removed };
}

function summarizeCallNames(calls: NonNullable<ResultDetails["calls"]>): string {
	const counts = new Map<string, number>();
	for (const call of calls) {
		const key = oneLine(call.name);
		if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
	}
	const entries = [...counts.entries()];
	if (entries.length === 0) return "";
	const shown = entries.slice(0, 4).map(([tool, count]) => count > 1 ? `${tool}×${count}` : tool);
	const rest = entries.length - shown.length;
	return rest > 0 ? `${shown.join(", ")} +${rest}` : shown.join(", ");
}

function inferCodemodeTools(code: unknown): string {
	if (typeof code !== "string" || !code) return "";
	const names: string[] = [];
	const seen = new Set<string>();
	for (const match of code.matchAll(/\b(?:tools\.([A-Za-z_][A-Za-z0-9_]*)|(models\.[A-Za-z_][A-Za-z0-9_]*))/g)) {
		const name = match[1] ?? match[2]!;
		if (!seen.has(name)) {
			seen.add(name);
			names.push(name);
			if (names.length === 3) break;
		}
	}
	return names.join(", ");
}

const actionTools = new Set(["edit", "write", "bash", "powershell", "codemode"]);

function toolAccent(name: string): ThemeColor {
	return actionTools.has(name) ? "syntaxFunction" : "toolTitle";
}

function renderMetrics(theme: Theme, segments: MetricSegment[]): { text: string; width: number } {
	if (segments.length === 0) return { text: "", width: 0 };
	const sep = theme.fg("dim", " · ");
	const parts = segments.map((seg) => theme.fg(seg.color, seg.text));
	const text = parts.join(sep);
	return { text, width: visibleWidth(text) };
}

function fitMetrics(theme: Theme, segments: MetricSegment[], maxWidth: number): { text: string; width: number } {
	if (segments.length === 0 || maxWidth <= 0) return { text: "", width: 0 };
	const full = renderMetrics(theme, segments);
	if (full.width <= maxWidth) return full;

	const kept = [...segments];
	for (const dropPriority of [2, 1, 0] as const) {
		for (let i = kept.length - 1; i >= 0; i--) {
			if ((kept[i]!.priority ?? 1) !== dropPriority) continue;
			kept.splice(i, 1);
			if (kept.length === 0) return { text: "", width: 0 };
			const candidate = renderMetrics(theme, kept);
			if (candidate.width <= maxWidth) return candidate;
		}
	}
	return { text: "", width: 0 };
}

function styleSkill(skillName: string, range: string, maxWidth: number, theme: Theme, linkUrl?: string): string {
	if (maxWidth <= 0) return "";
	const rangeWidth = visibleWidth(range);
	const keepRange = rangeWidth > 0 && maxWidth > rangeWidth + 4;
	const budget = keepRange ? maxWidth - rangeWidth : maxWidth;
	const badge = "[skill] ";
	const badgeWidth = visibleWidth(badge);
	let styled: string;
	if (budget > badgeWidth + 2) {
		const fittedName = truncateToWidth(skillName, budget - badgeWidth, "…");
		styled = theme.fg("accent", "[skill]") + " " + theme.fg("text", fittedName);
	} else {
		styled = theme.fg("text", truncateToWidth(skillName, budget, "…"));
	}
	const linked = linkUrl ? hyperlink(styled, linkUrl) : styled;
	return keepRange ? linked + theme.fg("accent", range) : linked;
}

function styleUrl(displayUrl: string, maxWidth: number, theme: Theme, linkUrl?: string): string {
	if (maxWidth <= 0) return "";
	const fitted = truncatePath(displayUrl, maxWidth);
	const slash = fitted.indexOf("/");
	const styled = slash >= 0
		? theme.fg("mdLink", fitted.slice(0, slash)) + theme.fg("muted", fitted.slice(slash))
		: theme.fg("mdLink", fitted);
	return linkUrl ? hyperlink(styled, linkUrl) : styled;
}

function styleCodemodeLabel(label: string, maxWidth: number, theme: Theme): string {
	const fitted = truncateToWidth(label, maxWidth, "…");
	let out = "";
	let last = 0;
	for (const match of fitted.matchAll(/×\d+|\+\d+/g)) {
		const index = match.index!;
		if (index > last) out += theme.fg("toolOutput", fitted.slice(last, index));
		out += theme.fg("accent", match[0]);
		last = index + match[0].length;
	}
	if (last < fitted.length) out += theme.fg("toolOutput", fitted.slice(last));
	return out;
}

function renderQuotedList(items: string[], maxWidth: number, theme: Theme, emptyFallback = "…"): string {
	if (items.length === 0) return theme.fg("dim", truncateToWidth(emptyFallback, maxWidth, "…"));
	const extra = items.length > 1 ? ` +${items.length - 1}` : "";
	const extraWidth = visibleWidth(extra);
	const keepExtra = extraWidth > 0 && maxWidth > extraWidth + 6;
	const budget = keepExtra ? maxWidth - extraWidth : maxWidth;
	const quoted = theme.fg("syntaxVariable", truncateToWidth(`"${items[0]}"`, budget, "…"));
	return keepExtra ? quoted + theme.fg("dim", extra) : quoted;
}

function renderSubject(
	name: string,
	args: Record<string, unknown> | undefined,
	cwd: string,
	maxWidth: number,
	theme: Theme,
	codemodeLabel?: string,
	preferRawCommand = false,
	editLine?: number,
	genericFallback = false,
	fffSearch = false,
): string {
	if (maxWidth <= 0) return "";

	if (genericFallback) {
		return renderGenericSubject(args, cwd, maxWidth, theme);
	}

	if (name === "bash" || name === "powershell") {
		const zh = isChineseUi();
		const parsedCmd = formatShellCommand(args?.command);
		const rawCmd = parsedCmd.text;
		const invalidCmd = isInvalidStringArg(args?.command);
		const summary = oneLine(args?.displaySummary);
		const useSummary = Boolean(summary) && (!preferRawCommand || !rawCmd);
		if (!useSummary && invalidCmd) {
			return theme.fg("error", truncateToWidth(zh ? "[无效参数]" : "[invalid arg]", maxWidth, "…"));
		}
		const primary = (useSummary ? summary : rawCmd) || summary || "…";
		const extraLines = !useSummary && parsedCmd.extraLines > 0
			? ` (+${zh ? `${parsedCmd.extraLines} 行` : plural(parsedCmd.extraLines, "line")})`
			: "";
		const timeout = typeof args?.timeout === "number" ? ` · ${args.timeout}s` : "";
		let suffix = "";
		if (extraLines && maxWidth > visibleWidth(extraLines) + 6) {
			suffix = extraLines;
		}
		if (timeout && maxWidth > visibleWidth(suffix + timeout) + 6) {
			suffix += timeout;
		}
		const cmdBudget = suffix ? maxWidth - visibleWidth(suffix) : maxWidth;
		const styled = useSummary || primary === "…"
			? theme.fg(useSummary ? "text" : "toolOutput", truncateToWidth(primary, cmdBudget, "…"))
			: truncateToWidth(highlightShellCommand(primary, theme, name === "powershell"), cmdBudget, "…");
		return suffix ? styled + theme.fg("dim", suffix) : styled;
	}

	if (name === "codemode") {
		const zh = isChineseUi();
		const label = codemodeLabel || inferCodemodeTools(args?.code) || (zh ? "脚本" : "script");
		return styleCodemodeLabel(label, maxWidth, theme);
	}

	if (name === "tool_search") {
		const zh = isChineseUi();
		if (isInvalidStringArg(args?.query)) {
			return theme.fg("error", truncateToWidth(zh ? "[无效参数]" : "[invalid arg]", maxWidth, "…"));
		}
		const query = oneLine(args?.query);
		return query ? theme.fg("syntaxVariable", truncateToWidth(`"${query}"`, maxWidth, "…")) : theme.fg("dim", "…");
	}

	if (name === "web_search") {
		return renderQuotedList(extractStringList(args?.query, args?.queries), maxWidth, theme);
	}

	if (name === "source_check") {
		const claim = oneLine(args?.claim);
		return claim ? theme.fg("syntaxVariable", truncateToWidth(`"${claim}"`, maxWidth, "…")) : renderQuotedList(extractStringList(undefined, args?.queries), maxWidth, theme);
	}

	if (name === "fetch_content") {
		const urls = extractStringList(args?.url, args?.urls);
		if (urls.length === 0) return theme.fg("dim", "…");
		const extra = urls.length > 1 ? ` +${urls.length - 1}` : "";
		const extraWidth = visibleWidth(extra);
		const keepExtra = extraWidth > 0 && maxWidth > extraWidth + 6;
		const budget = keepExtra ? maxWidth - extraWidth : maxWidth;
		const linked = styleUrl(shortenUrl(urls[0]!), budget, theme, buildWebLink(urls[0]!));
		return keepExtra ? linked + theme.fg("dim", extra) : linked;
	}

	if (name === "get_search_content") {
		const offsetVal = typeof args?.offset === "number" && Number.isFinite(args.offset) && args.offset > 0
			? ` @${Math.floor(args.offset)}`
			: "";
		const offsetWidth = visibleWidth(offsetVal);
		const keepOffset = offsetWidth > 0 && maxWidth > offsetWidth + 6;
		const budget = keepOffset ? maxWidth - offsetWidth : maxWidth;
		let main: string;
		const findTerms = extractStringList(args?.findText, Array.isArray(args?.findText) ? args.findText : undefined);
		if (findTerms.length > 0) {
			main = renderQuotedList(findTerms, budget, theme);
		} else {
			const query = oneLine(args?.query);
			if (query) {
				main = theme.fg("syntaxVariable", truncateToWidth(`"${query}"`, budget, "…"));
			} else {
				const url = oneLine(args?.url);
				if (url) {
					main = styleUrl(shortenUrl(url), budget, theme, buildWebLink(url));
				} else {
					const responseId = oneLine(args?.responseId);
					main = theme.fg("dim", truncateToWidth(responseId ? responseId.slice(0, 8) : "…", budget, "…"));
				}
			}
		}
		return keepOffset ? main + theme.fg("accent", offsetVal) : main;
	}

	const rawPathArg = args?.file_path ?? args?.path;
	const invalidPath = isInvalidStringArg(rawPathArg);
	const invalidArgText = isChineseUi() ? "[无效参数]" : "[invalid arg]";
	if (name === "read") {
		if (invalidPath) return theme.fg("error", truncateToWidth(invalidArgText, maxWidth, "…"));
		const target = typeof rawPathArg === "string" ? resolveReadTarget(rawPathArg, cwd) : undefined;
		const fileLink = pathToFileLink(target);
		const range = formatReadLineRange(args?.offset, args?.limit);
		if (target && basename(target) === "SKILL.md") {
			const skillDir = oneLine(basename(dirname(target))) || "SKILL.md";
			return styleSkill(skillDir, range, maxWidth, theme, fileLink);
		}
		const label = target ? shortenPath(target, cwd) : oneLine(rawPathArg);
		return stylePath(label || "…", range, maxWidth, theme, fileLink);
	}

	const rawPathStr = typeof rawPathArg === "string" ? rawPathArg : "";
	const rawPath = oneLine(rawPathArg);
	const isSearch = searchTools.has(name);
	let target: string | undefined;
	let displayPath: string;
	let fileLink: string | undefined;
	if (!isSearch) {
		target = rawPathStr ? resolveToolTarget(rawPathStr, cwd) : undefined;
		displayPath = target ? shortenPath(target, cwd) : shortenPath(rawPath, cwd);
		fileLink = pathToFileLink(target);
	} else if (fffSearch) {
		if (isFffLinkablePath(rawPathStr)) {
			target = resolveToolTarget(rawPathStr, cwd);
			displayPath = target ? shortenPath(target, cwd) : shortenPath(rawPath, cwd);
			fileLink = pathToFileLink(target);
		} else {
			displayPath = shortenPath(rawPath, cwd);
		}
	} else {
		const candidate = rawPathStr && !/[*?{}]/.test(rawPathStr) ? resolveToolTarget(rawPathStr, cwd) : undefined;
		const linkable = isBuiltinSearchLinkablePath(rawPathStr, candidate);
		target = linkable ? candidate : undefined;
		displayPath = candidate ? shortenPath(candidate, cwd) : shortenPath(rawPath, cwd);
		fileLink = pathToFileLink(target);
	}

	if (isSearch) {
		if (isInvalidStringArg(args?.pattern)) {
			return theme.fg("error", truncateToWidth(invalidArgText, maxWidth, "…"));
		}
		const pattern = oneLine(args?.pattern);
		const glob = name === "grep" ? oneLine(args?.glob) : "";
		if (!pattern) {
			if (invalidPath) return theme.fg("error", truncateToWidth(invalidArgText, maxWidth, "…"));
			return stylePath(displayPath || ".", "", maxWidth, theme, fileLink);
		}
		const quoted = `"${pattern}"`;
		const scopePath = displayPath && displayPath !== "." ? displayPath : "";
		const globSuffix = glob ? `(${glob})` : "";
		if (!scopePath && !globSuffix) {
			return theme.fg("syntaxVariable", truncateToWidth(quoted, maxWidth, "…"));
		}
		const patternWidth = visibleWidth(quoted);
		if (patternWidth + 4 >= maxWidth) {
			return theme.fg("syntaxVariable", truncateToWidth(quoted, maxWidth, "…"));
		}
		const scopeBudget = maxWidth - patternWidth - 2;
		if (scopePath && globSuffix) {
			const globWidth = visibleWidth(globSuffix);
			if (scopeBudget > globWidth + 5) {
				const fittedPath = truncatePath(scopePath, scopeBudget - globWidth - 1);
				const styledPath = theme.fg("dim", fittedPath);
				return `${theme.fg("syntaxVariable", quoted)}  ${fileLink ? hyperlink(styledPath, fileLink) : styledPath} ${theme.fg("dim", globSuffix)}`;
			}
			const fittedPath = truncatePath(scopePath, scopeBudget);
			const styledPath = theme.fg("dim", fittedPath);
			return `${theme.fg("syntaxVariable", quoted)}  ${fileLink ? hyperlink(styledPath, fileLink) : styledPath}`;
		}
		if (scopePath) {
			const fittedPath = truncatePath(scopePath, scopeBudget);
			const styledPath = theme.fg("dim", fittedPath);
			return `${theme.fg("syntaxVariable", quoted)}  ${fileLink ? hyperlink(styledPath, fileLink) : styledPath}`;
		}
		return `${theme.fg("syntaxVariable", quoted)}  ${theme.fg("dim", truncateToWidth(globSuffix, scopeBudget, "…"))}`;
	}

	if (invalidPath) return theme.fg("error", truncateToWidth(invalidArgText, maxWidth, "…"));
	const editRange = name === "edit" && typeof editLine === "number" && Number.isFinite(editLine) && editLine > 0
		? `:${Math.floor(editLine)}`
		: "";
	return stylePath(displayPath || (name === "ls" ? "." : "…"), editRange, maxWidth, theme, fileLink);
}

function headerLine(
	theme: Theme,
	options: {
		name: string;
		args: Record<string, unknown> | undefined;
		cwd: string;
		symbol: string;
		statusColor: ThemeColor;
		metrics: MetricSegment[];
		codemodeLabel?: string;
		preferRawCommand?: boolean;
		editLine?: number;
		genericFallback?: boolean;
		fffSearch?: boolean;
	},
): Line {
	const {
		name,
		args,
		cwd,
		symbol,
		statusColor,
		metrics,
		codemodeLabel,
		preferRawCommand = false,
		editLine,
		genericFallback = false,
		fffSearch = false,
	} = options;
	return (width) => {
		const label = displayToolName(name);
		const pad = width >= minAlignedRowWidth ? toolNamePadWidth - visibleWidth(label) : 0;
		const paddedName = pad > 0 ? label + " ".repeat(pad) : label;
		const prefix = `${theme.fg(statusColor, symbol)} ${theme.fg(toolAccent(name), theme.bold(paddedName))}`;
		const prefixWidth = visibleWidth(prefix);
		if (width <= prefixWidth) return truncateToWidth(prefix, width, "…");

		const gap = width >= prefixWidth + 2 ? "  " : " ";
		const available = width - prefixWidth - gap.length;
		if (available <= 0) return prefix;

		const renderedMetrics = fitMetrics(theme, metrics, available - 10);
		const showMetrics = renderedMetrics.width > 0;
		const metricJoin = showMetrics ? theme.fg("dim", "  · ") + renderedMetrics.text : "";
		const subjectBudget = showMetrics ? available - renderedMetrics.width - 4 : available;
		const subject = renderSubject(name, args, cwd, subjectBudget, theme, codemodeLabel, preferRawCommand, editLine, genericFallback, fffSearch);
		if (!subject) {
			const fallbackMetrics = fitMetrics(theme, metrics, available);
			return fallbackMetrics.width > 0
				? `${prefix}${gap}${fallbackMetrics.text}`
				: prefix;
		}
		return `${prefix}${gap}${subject}${metricJoin}`;
	};
}

function detailLine(
	theme: Theme,
	text: string,
	color: ThemeColor,
	notice = "",
	outputUrl?: string,
): Line {
	return (width) => {
		const branch = width >= 12 ? "  └─ " : width >= 8 ? "└─ " : width >= 5 ? "└ " : "";
		const prefix = theme.fg("dim", branch);
		const available = width - visibleWidth(prefix);
		if (available <= 0) return truncateToWidth(prefix, width, "…");
		// At narrow widths, keep enough room to recognize the real error or output.
		const label = notice && available >= 10 ? truncateToWidth(notice, Math.floor(available / 2), "…") : "";
		const contentWidth = available - (label ? visibleWidth(label) + 1 : 0);
		const body = theme.fg(color, truncateToWidth(text, contentWidth, "…"));
		const suffix = theme.fg("warning", label);
		return prefix + body + (label ? ` ${outputUrl ? hyperlink(suffix, outputUrl) : suffix}` : "");
	};
}

function fullOutputDetail(
	theme: Theme,
	preview: string,
	color: ThemeColor,
	path: string,
	cwd: string,
	zh = isChineseUi(),
): Line {
	const target = resolveToolTarget(path, cwd);
	const url = pathToFileLink(target);
	const display = target ? shortenPath(target, cwd) : shortenPath(path, cwd);
	const notice = zh ? `截断 · 全文 ${display}` : `truncated · full ${display}`;
	return detailLine(theme, preview, color, notice, url);
}

function buildCodemodeLines(
	args: Record<string, unknown> | undefined,
	result: AgentToolResult<unknown>,
	context: RenderContext,
	theme: Theme,
	row: RowState,
): Line[] {
	const zh = isChineseUi();
	const details = result.details as ResultDetails | undefined;
	const calls = Array.isArray(details?.calls) ? details.calls : [];
	const errors = calls.filter((call) => call.status === "error");
	const cancelled = calls.filter((call) => call.status === "cancelled").length;
	const running = calls.filter((call) => call.status === "running");
	const blocks = result.content.flatMap((block) => block.type === "text" && !scriptHeader.test(block.text) ? [block.text] : []);
	const issue = Boolean(result.isError || context.isError);
	const hasNestedError = errors.length > 0;
	const animating = context.isPartial && !issue;
	const scriptError = issue ? blocks.findLast((text) => /^Script error:\s*/.test(text)) : undefined;
	const lastError = errors.at(-1);
	const nestedError = lastError ? [oneLine(lastError.name), oneLine(lastError.error)].filter(Boolean).join(" ") : "";

	const symbol = animating ? activeSymbol(row) : "●";
	const statusColor: ThemeColor = issue || hasNestedError ? "error" : context.isPartial ? activeColor : cancelled > 0 ? "warning" : "success";

	const breakdown = summarizeCallNames(calls);
	const codemodeLabel = breakdown || undefined;
	const imageCount = result.content.filter((block) => block.type === "image").length;
	const totalCost = calls.reduce(
		(sum, call) => sum + (typeof call.cost === "number" && Number.isFinite(call.cost) && call.cost > 0 ? call.cost : 0),
		0,
	);

	const metrics: MetricSegment[] = [];
	if (calls.length > 0) {
		metrics.push({ text: zh ? `${calls.length} 次` : plural(calls.length, "call"), color: "muted", priority: 1 });
	}
	if (issue) {
		metrics.push({ text: zh ? "脚本失败" : "script failed", color: "error", priority: 0 });
	} else {
		if (hasNestedError) {
			metrics.push({ text: zh ? `${errors.length} 失败` : `${errors.length} failed`, color: "error", priority: 0 });
		}
		if (context.isPartial) {
			const active = oneLine(running.at(-1)?.name);
			metrics.push({
				text: active ? (zh ? `正在执行 ${active}` : `running ${active}`) : (zh ? "运行中" : "running"),
				color: activeColor,
				priority: 1,
			});
		}
		if (cancelled > 0) {
			metrics.push({ text: zh ? `${cancelled} 取消` : `${cancelled} cancelled`, color: "warning", priority: 0 });
		}
		if (!hasNestedError && !context.isPartial && cancelled === 0 && calls.length === 0) {
			metrics.push({ text: zh ? "完成" : "done", color: "dim", priority: 1 });
		}
	}
	if (!issue && imageCount > 0) {
		metrics.push({ text: zh ? `${imageCount} 图` : plural(imageCount, "img"), color: "syntaxVariable", priority: 1 });
	}
	const costText = formatCost(totalCost);
	if (costText) {
		metrics.push({ text: costText, color: "syntaxVariable", priority: 2 });
	}
	const elapsedMs = animating ? getElapsedMs(row, context.executionStarted) : context.durationMs;
	const duration = animating ? formatLiveElapsed(elapsedMs ?? 0) : formatDuration(context.durationMs);
	if (duration) metrics.push({ text: duration, color: durationColor(elapsedMs), priority: 2 });

	const lines: Line[] = [
		headerLine(theme, {
			name: "codemode",
			args,
			cwd: context.cwd,
			symbol,
			statusColor,
			metrics,
			codemodeLabel,
		}),
	];

	if (issue) {
		const rawError = scriptError?.replace(/^Script error:\s*/, "") ?? blocks.at(-1);
		const firstLine = rawError?.split(/\r?\n/).map(oneLine).find(Boolean);
		const message = firstLine || nestedError || (zh ? "脚本执行失败" : "Script execution failed");
		lines.push(
			details?.fullOutputPath
				? fullOutputDetail(theme, message, "error", details.fullOutputPath, context.cwd, zh)
				: detailLine(theme, message, "error"),
		);
	} else if (hasNestedError) {
		const message = nestedError || (zh ? `${errors.length} 个子调用失败` : `${plural(errors.length, "nested call")} failed`);
		lines.push(
			details?.fullOutputPath
				? fullOutputDetail(theme, message, "error", details.fullOutputPath, context.cwd, zh)
				: detailLine(theme, message, "error"),
		);
	} else if (details?.fullOutputPath) {
		const tail = oneLine(blocks.at(-1)?.split(/\r?\n/).filter(Boolean).at(-1)) || (zh ? `${calls.length} 个子调用` : plural(calls.length, "call"));
		lines.push(fullOutputDetail(theme, tail, "toolOutput", details.fullOutputPath, context.cwd, zh));
	} else if (animating) {
		const activePreview = formatNestedCallPreview(running.at(-1), context.cwd, zh);
		if (activePreview) {
			lines.push(detailLine(theme, activePreview, "toolOutput"));
		}
	}

	return lines;
}

function buildToolLines(
	name: string,
	args: Record<string, unknown> | undefined,
	result: AgentToolResult<unknown>,
	context: RenderContext,
	theme: Theme,
	fffSearch: boolean,
	webAccess: boolean,
	genericFallback: boolean,
	row: RowState,
): Line[] {
	const zh = isChineseUi();
	const shell = name === "bash" || name === "powershell";
	const details = result.details as ResultDetails | undefined;
	const isError = Boolean(result.isError || context.isError || (webAccess && !context.isPartial && typeof details?.error === "string" && details.error));
	const animating = context.isPartial && !isError;
	const output = result.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n");
	const truncatedText = details?.truncation?.content;
	const hasPreview = !isError && typeof truncatedText === "string" && (name === "ls" || name === "find" || name === "grep" || truncatedText.length > 0);
	const rawText = hasPreview ? truncatedText : output;
	const rawLines = stripTerminalSequences(rawText).split(/\r\n?|\n/);
	const lines = rawLines.map(oneLine).filter(Boolean);
	const tail = lines.at(-1);

	const shellStatusMatch = shell && isError && tail ? tail.match(shellStatusPattern) : undefined;
	const shellStatus = shellStatusMatch ? lines.pop() : undefined;
	const exitCode = shellStatusMatch?.[1];
	const timeoutDuration = shellStatusMatch?.[2];
	const timeoutDetail = shellStatusMatch?.[3];
	const shellAborted = Boolean(shellStatus && /^Command aborted$/.test(shellStatus));
	const shellTerminated = Boolean(shellStatus && /^Command terminated/.test(shellStatus));

	// Shell timeouts and aborts can carry the native truncation footer only in their error text.
	const footer = shell ? lines.at(-1)?.match(shellFooterPattern) : undefined;
	if (footer) lines.pop();

	const fullOutputPath = details?.fullOutputPath ?? footer?.[1];
	const fullOutputError = details?.fullOutputError ?? footer?.[2];
	const truncated = Boolean(
		footer ||
		details?.truncation?.truncated ||
		details?.truncated ||
		details?.matchLimitReached ||
		details?.resultLimitReached ||
		details?.entryLimitReached ||
		details?.linesTruncated,
	);
	const image = result.content.find((block) => block.type === "image");

	const fetchChecked = name === "fetch_content" && !context.isPartial && !isError && typeof details?.urlCount === "number" && details.urlCount > 0 && typeof details.successful === "number";
	const fetchAllFailed = fetchChecked && details.successful === 0;
	const fetchPartialFailed = fetchChecked && details.urlCount! > 1 && details.successful! > 0 && details.successful! < details.urlCount!;

	const searchMulti = name === "web_search" && !context.isPartial && !isError && typeof details?.queryCount === "number" && details.queryCount > 0 && typeof details.successfulQueries === "number";
	const searchAllFailed = searchMulti && details.successfulQueries === 0;
	const searchPartialFailed = searchMulti && details.successfulQueries! > 0 && details.successfulQueries! < details.queryCount!;

	const allFailed = fetchAllFailed || searchAllFailed;
	const partialFailed = fetchPartialFailed || searchPartialFailed;

	const awaitingApproval = Boolean(
		context.isPartial && webAccess &&
		(details?.phase === "curating" || details?.phase === "waiting-for-approval" || details?.phase === "curator-fallback"),
	);
	const symbol = animating ? activeSymbol(row) : "●";
	const statusColor: ThemeColor = isError || allFailed ? "error" : context.isPartial ? (awaitingApproval ? "warning" : activeColor) : partialFailed ? "warning" : "success";

	// Count meaningful content lines (excluding trailing Pi truncation footers).
	const contentLines = rawLines.filter((l, idx) => {
		const trimmed = l.trim();
		if (!trimmed) return false;
		// Structured previews for ls/find/grep contain entries only, even if one looks like a notice.
		if ((name === "ls" || name === "find" || name === "grep") && hasPreview) return true;
		if (idx >= rawLines.length - 3 && (shellFooterPattern.test(trimmed) || genericFooterPattern.test(trimmed))) {
			return false;
		}
		return true;
	});

	const metrics: MetricSegment[] = [];
	const elapsedMs = animating ? getElapsedMs(row, context.executionStarted) : context.durationMs;
	const duration = animating ? formatLiveElapsed(elapsedMs ?? 0) : formatDuration(context.durationMs);

	if (isError) {
		if (exitCode) metrics.push({ text: zh ? `退出 ${exitCode}` : `exit ${exitCode}`, color: "error", priority: 0 });
		else if (timeoutDuration) metrics.push({ text: zh ? `超时 ${timeoutDuration}` : `timeout ${timeoutDuration}`, color: "error", priority: 0 });
		else if (shellAborted) metrics.push({ text: zh ? "已中止" : "aborted", color: "error", priority: 0 });
		else if (shellTerminated) metrics.push({ text: zh ? "异常终止" : "terminated", color: "error", priority: 0 });
	} else if (context.isPartial) {
		if (webAccess) {
			const phase = details?.phase;
			const pct = typeof details?.progress === "number" && details.progress > 0 && details.progress < 1
				? ` ${Math.round(details.progress * 100)}%`
				: "";
			if (phase === "curating" || phase === "waiting-for-approval" || phase === "curator-fallback") {
				metrics.push({ text: zh ? "等待确认" : "awaiting approval", color: "warning", priority: 0 });
			} else if (phase === "generating-summary") {
				metrics.push({ text: zh ? "生成摘要" : "summarizing", color: activeColor, priority: 1 });
			} else if (name === "fetch_content") {
				metrics.push({ text: zh ? `抓取中${pct}` : `fetching${pct}`, color: activeColor, priority: 1 });
			} else if (name === "web_search") {
				metrics.push({ text: zh ? `搜索中${pct}` : `searching${pct}`, color: activeColor, priority: 1 });
			} else {
				metrics.push({ text: zh ? "运行中" : "running", color: activeColor, priority: 1 });
			}
		} else {
			metrics.push({ text: zh ? "运行中" : "running", color: activeColor, priority: 1 });
			if (shell && contentLines.length > 0 && !(contentLines.length === 1 && contentLines[0] === "(no output)")) {
				metrics.push({ text: zh ? `${contentLines.length} 行` : plural(contentLines.length, "line"), color: "syntaxVariable", priority: 1 });
			}
		}
	} else if (name === "read") {
		if (image) {
			metrics.push({ text: `${zh ? "图片" : "image"} ${oneLine(image.mimeType)}`, color: "syntaxVariable", priority: 1 });
		} else if (details?.truncation?.firstLineExceedsLimit) {
			metrics.push({ text: zh ? "首行超限" : "first line too long", color: "warning", priority: 0 });
		} else if (details?.truncation?.truncated && details.truncation.outputLines && details.truncation.totalLines) {
			metrics.push({
				text: zh
					? `${details.truncation.outputLines}/${details.truncation.totalLines} 行`
					: `${details.truncation.outputLines}/${details.truncation.totalLines} lines`,
				color: "muted",
				priority: 1,
			});
		} else {
			const readInfo = stripReadPaginationFooter(rawText);
			if (readInfo.body.length === 0) {
				metrics.push({ text: zh ? "空文件" : "empty file", color: "dim", priority: 1 });
			} else {
				const count = countTextLines(readInfo.body);
				const whitespaceOnly = readInfo.body.trim().length === 0;
				metrics.push({
					text: whitespaceOnly
						? (zh ? `${count} 空行` : plural(count, "blank line"))
						: (zh ? `${count} 行` : plural(count, "line")),
					color: whitespaceOnly ? "dim" : "muted",
					priority: 1,
				});
			}
			if (readInfo.totalLines) {
				metrics.push({ text: zh ? `共 ${readInfo.totalLines} 行` : `${readInfo.totalLines} total`, color: "dim", priority: 2 });
			} else if (readInfo.moreLines) {
				metrics.push({ text: zh ? "可续读" : "more", color: "accent", priority: 2 });
			}
		}
		if (truncated && !fullOutputPath && !details?.truncation?.firstLineExceedsLimit) {
			metrics.push({ text: zh ? "截断" : "truncated", color: "warning", priority: 0 });
		}
	} else if (name === "edit") {
		const counts = countDiffLines(details?.diff);
		if (counts) {
			if (counts.added > 0) metrics.push({ text: `+${counts.added}`, color: "toolDiffAdded", priority: 0 });
			if (counts.removed > 0) metrics.push({ text: `−${counts.removed}`, color: "toolDiffRemoved", priority: 0 });
			if (counts.added === 0 && counts.removed === 0) metrics.push({ text: zh ? "无变更" : "no changes", color: "dim", priority: 1 });
		} else {
			metrics.push({ text: zh ? "已修改" : "edited", color: "muted", priority: 1 });
		}
		if (Array.isArray(args?.edits) && args.edits.length > 1) {
			metrics.push({ text: zh ? `${args.edits.length} 处` : plural(args.edits.length, "edit"), color: "dim", priority: 2 });
		}
	} else if (name === "write") {
		if (typeof args?.content === "string") {
			const writeLines = countTextLines(args.content);
			const bytes = Buffer.byteLength(args.content, "utf8");
			metrics.push({ text: zh ? `${writeLines} 行` : plural(writeLines, "line"), color: "muted", priority: 1 });
			if (bytes >= 1024) metrics.push({ text: formatBytes(bytes), color: "syntaxVariable", priority: 2 });
		} else {
			metrics.push({ text: zh ? "已写入" : "written", color: "muted", priority: 1 });
		}
	} else if (searchTools.has(name)) {
		const find = name === "find" || name === "fffind";
		const noMatches = find ? /^No files found/i : /^No matches found/i;
		const total = fffSearch
			? details?.totalMatched
			: (find ? contentLines.length : countGrepMatches(contentLines));
		const empty = !contentLines.length || total === 0 ||
			((fffSearch || contentLines.length === 1) && noMatches.test(contentLines[0]!));
		const summary = empty
			? (find ? (zh ? "无匹配文件" : "no files") : (zh ? "无匹配" : "no matches"))
			: typeof total === "number" && Number.isSafeInteger(total) && total > 0
				? (find
					? (zh ? `找到 ${total} 个文件` : plural(total, "file"))
					: (zh ? `${total} 处匹配` : plural(total, "match", "matches")))
				: (find ? (zh ? "有结果" : "found") : (zh ? "有匹配" : "matched"));
		metrics.push({ text: summary, color: empty ? "dim" : "muted", priority: 1 });
		if (fffSearch) {
			if (oneLine(args?.cursor)) metrics.push({ text: zh ? "续页" : "next page", color: "accent", priority: 2 });
			const notice = lines.at(-1) ?? "";
			if (lines[0] === "[0 exact matches. Maybe you meant this?]") metrics.push({ text: zh ? "近似匹配" : "fuzzy", color: "warning", priority: 0 });
			if (notice.startsWith("[Invalid regex:")) metrics.push({ text: zh ? "正则回退" : "literal fallback", color: "warning", priority: 0 });
			if (notice.startsWith("[Query ") && notice.includes("produced only weak scattered fuzzy matches.")) {
				metrics.push({ text: zh ? "弱匹配" : "weak match", color: "warning", priority: 0 });
			}
			if (notice.startsWith("[") && /Continue with cursor="[^"]+"|cursor="[^"]+" to continue/.test(notice)) {
				metrics.push({ text: zh ? "可翻页" : "more", color: "accent", priority: 2 });
			}
		}
		const limitReached = details?.matchLimitReached ?? details?.resultLimitReached;
		if (typeof limitReached === "number" && limitReached > 0 && !fullOutputPath) {
			metrics.push({ text: zh ? `上限 ${limitReached}` : `limit ${limitReached}`, color: "warning", priority: 0 });
		} else if (truncated && !fullOutputPath) {
			metrics.push({ text: zh ? "截断" : "truncated", color: "warning", priority: 0 });
		}
	} else if (name === "tool_search") {
		const loaded = Array.isArray(details?.loaded) ? details.loaded.length : undefined;
		if (typeof loaded === "number") {
			metrics.push({
				text: loaded === 0 ? (zh ? "无匹配" : "no match") : (zh ? `加载 ${loaded} 个工具` : `loaded ${loaded}`),
				color: loaded === 0 ? "dim" : "syntaxVariable",
				priority: 1,
			});
		} else {
			const empty = contentLines.length === 0 || /^No matching tools/i.test(contentLines[0]!);
			metrics.push({ text: empty ? (zh ? "无匹配" : "no match") : (zh ? "已加载" : "loaded"), color: empty ? "dim" : "muted", priority: 1 });
		}
	} else if (name === "web_search") {
		if (typeof details?.queryCount === "number" && (details.queryCount > 1 || searchAllFailed)) {
			const okQueries = details.successfulQueries ?? details.queryCount;
			const queryColor: ThemeColor = searchAllFailed ? "error" : searchPartialFailed ? "warning" : "dim";
			const queryPriority: 0 | 2 = searchAllFailed || searchPartialFailed ? 0 : 2;
			metrics.push({ text: zh ? `${okQueries}/${details.queryCount} 组` : `${okQueries}/${details.queryCount} queries`, color: queryColor, priority: queryPriority });
		}
		if (typeof details?.totalResults === "number") {
			metrics.push({
				text: details.totalResults > 0
					? (zh ? `${details.totalResults} 来源` : plural(details.totalResults, "source"))
					: (zh ? "无结果" : "no results"),
				color: details.totalResults > 0 ? "syntaxVariable" : "dim",
				priority: 1,
			});
		} else {
			metrics.push({ text: contentLines.length > 0 ? (zh ? "已完成" : "done") : (zh ? "无结果" : "no results"), color: contentLines.length > 0 ? "muted" : "dim", priority: 1 });
		}
		if (details?.summary?.text) metrics.push({ text: zh ? "已摘要" : "summarized", color: "accent", priority: 2 });
		if (details?.curated) metrics.push({ text: zh ? "已精选" : "curated", color: "accent", priority: 2 });
		if (details?.fetchId && details.fetchUrls?.length) {
			metrics.push({ text: zh ? `抓取 ${details.fetchUrls.length} 页` : `fetched ${details.fetchUrls.length}`, color: "muted", priority: 2 });
		}
	} else if (name === "fetch_content") {
		if (details?.urlCount === 1 && !fetchAllFailed) {
			if (typeof details.totalChars === "number") {
				metrics.push({ text: formatCharCount(details.totalChars, zh), color: "muted", priority: 1 });
			}
			const imgCount = details.imageCount ?? (details.hasImage ? 1 : 0);
			if (imgCount > 0) metrics.push({ text: zh ? `${imgCount} 图` : plural(imgCount, "img"), color: "syntaxVariable", priority: 1 });
			if (details.truncated) metrics.push({ text: zh ? "截断" : "truncated", color: "warning", priority: 0 });
		} else if (typeof details?.urlCount === "number") {
			if (typeof details.successful === "number") {
				const pageColor: ThemeColor = fetchAllFailed ? "error" : fetchPartialFailed ? "warning" : "muted";
				const pagePriority: 0 | 1 = fetchAllFailed || fetchPartialFailed ? 0 : 1;
				metrics.push({ text: zh ? `${details.successful}/${details.urlCount} 页` : `${details.successful}/${details.urlCount} pages`, color: pageColor, priority: pagePriority });
			} else {
				metrics.push({ text: zh ? `${details.urlCount} 页` : plural(details.urlCount, "page"), color: "muted", priority: 1 });
			}
		} else {
			metrics.push({ text: contentLines.length > 0 ? (zh ? "已抓取" : "fetched") : (zh ? "无内容" : "no content"), color: contentLines.length > 0 ? "muted" : "dim", priority: 1 });
		}
	} else if (name === "get_search_content") {
		if (typeof details?.matchCount === "number") {
			metrics.push({
				text: details.matchCount > 0
					? (zh ? `${details.matchCount} 处匹配` : plural(details.matchCount, "match", "matches"))
					: (zh ? "无匹配" : "no matches"),
				color: details.matchCount > 0 ? "syntaxVariable" : "dim",
				priority: 1,
			});
		} else if (typeof details?.resultCount === "number") {
			metrics.push({ text: zh ? `${details.resultCount} 条结果` : plural(details.resultCount, "result"), color: "muted", priority: 1 });
		} else if (typeof details?.contentLength === "number") {
			metrics.push({ text: formatCharCount(details.contentLength, zh), color: "muted", priority: 1 });
		} else {
			metrics.push({ text: contentLines.length > 0 ? (zh ? "已读取" : "read") : (zh ? "无内容" : "no content"), color: contentLines.length > 0 ? "muted" : "dim", priority: 1 });
		}
		if (details?.nextOffset !== undefined) metrics.push({ text: zh ? "可翻页" : "more", color: "accent", priority: 2 });
	} else if (name === "source_check") {
		metrics.push({ text: contentLines.length > 0 ? (zh ? "已核查" : "verified") : (zh ? "无结果" : "no results"), color: contentLines.length > 0 ? "muted" : "dim", priority: 1 });
	} else if (name === "ls") {
		const limit = details?.entryLimitReached;
		// Pi has counted complete entries, including filenames that span multiple lines.
		const hasLimitFooter = limit && !hasPreview && rawLines.at(-2) === "" &&
			rawLines.at(-1)?.startsWith(`[${limit} entries limit reached.`);
		const count = hasLimitFooter ? limit : contentLines.length;
		const empty = !limit && !details?.truncation?.truncated &&
			(count === 0 || rawText.trim() === "(empty directory)");
		metrics.push({ text: empty ? (zh ? "空目录" : "empty dir") : (zh ? `${count} 项` : plural(count, "item")), color: empty ? "dim" : "muted", priority: 1 });
		if (typeof details?.entryLimitReached === "number" && details.entryLimitReached > 0 && !fullOutputPath) {
			metrics.push({ text: zh ? `上限 ${details.entryLimitReached}` : `limit ${details.entryLimitReached}`, color: "warning", priority: 0 });
		} else if (truncated && !fullOutputPath) {
			metrics.push({ text: zh ? "截断" : "truncated", color: "warning", priority: 0 });
		}
	} else if (shell) {
		if (details?.truncation?.truncated && details.truncation.totalLines) {
			metrics.push({ text: zh ? `${details.truncation.totalLines} 行` : plural(details.truncation.totalLines, "line"), color: "muted", priority: 1 });
		} else if (contentLines.length > 0 && !(contentLines.length === 1 && contentLines[0] === "(no output)")) {
			metrics.push({ text: zh ? `${contentLines.length} 行` : plural(contentLines.length, "line"), color: "muted", priority: 1 });
		} else {
			metrics.push({ text: zh ? "无输出" : "no output", color: "dim", priority: 1 });
		}
		if (truncated && !fullOutputPath && !fullOutputError) {
			metrics.push({ text: zh ? "截断" : "truncated", color: "warning", priority: 0 });
		}
	} else if (genericFallback) {
		const imageCount = result.content.filter((block) => block.type === "image").length;
		if (contentLines.length > 0) {
			metrics.push({ text: zh ? `${contentLines.length} 行` : plural(contentLines.length, "line"), color: "muted", priority: 1 });
		} else if (imageCount === 0) {
			metrics.push({ text: zh ? "无输出" : "no output", color: "dim", priority: 1 });
		}
		if (imageCount > 0) {
			metrics.push({ text: zh ? `${imageCount} 图` : plural(imageCount, "img"), color: "syntaxVariable", priority: 1 });
		}
		if (truncated && !fullOutputPath) {
			metrics.push({ text: zh ? "截断" : "truncated", color: "warning", priority: 0 });
		}
	}

	if (duration) metrics.push({ text: duration, color: durationColor(elapsedMs), priority: 2 });

	const editLine = name === "edit" && typeof details?.firstChangedLine === "number" && details.firstChangedLine > 0
		? details.firstChangedLine
		: undefined;

	const out: Line[] = [
		headerLine(theme, {
			name,
			args,
			cwd: context.cwd,
			symbol,
			statusColor,
			metrics,
			preferRawCommand: isError,
			editLine,
			genericFallback,
			fffSearch,
		}),
	];

	// Determine whether a 2nd branch detail line is genuinely needed.
	let preview = shell && !isError ? lines.at(-1) : lines[0];
	if (shell && isError) {
		const shellErrorLine = pickShellErrorLine(lines);
		preview = shellErrorLine && (!timeoutDetail || highSignalErrorLine.test(shellErrorLine))
			? shellErrorLine
			: (timeoutDetail ?? shellErrorLine ?? shellStatus);
	} else if (webAccess && (isError || allFailed || partialFailed)) {
		preview = pickWebFailureLine(lines);
	} else if (preview && lines.length > 1) {
		preview = shell && !isError ? `… ${preview}` : `${preview} …`;
	}

	if (isError) {
		const errText = oneLine(details?.error) || preview || (zh ? "执行失败" : "Execution failed");
		if (typeof fullOutputPath === "string" && fullOutputPath) {
			out.push(fullOutputDetail(theme, errText, "error", fullOutputPath, context.cwd, zh));
		} else if (fullOutputError) {
			out.push(detailLine(theme, errText, "error", zh ? `截断 · 保存失败 ${oneLine(fullOutputError)}` : `truncated · save failed ${oneLine(fullOutputError)}`));
		} else {
			out.push(detailLine(theme, errText, "error", truncated ? (zh ? "截断" : "truncated") : ""));
		}
	} else if (typeof fullOutputPath === "string" && fullOutputPath) {
		out.push(fullOutputDetail(theme, preview || (zh ? "输出已截断" : "Output truncated"), context.isPartial ? "warning" : "toolOutput", fullOutputPath, context.cwd, zh));
	} else if (fullOutputError) {
		out.push(detailLine(theme, preview || (zh ? "输出已截断" : "Output truncated"), "toolOutput", zh ? `截断 · 保存失败 ${oneLine(fullOutputError)}` : `truncated · save failed ${oneLine(fullOutputError)}`));
	} else if (allFailed || partialFailed) {
		const failReason = oneLine(details?.error) || preview;
		if (failReason) {
			out.push(detailLine(theme, failReason, allFailed ? "error" : "warning"));
		}
	} else if (details?.imageUnsupportedByModel) {
		out.push(detailLine(
			theme,
			`${zh ? "图片" : "image"} ${oneLine(image?.mimeType) || "image"}`,
			"muted",
			zh ? `模型不支持图片 · ${oneLine(details.imageUnsupportedByModel)}` : `model does not support images · ${oneLine(details.imageUnsupportedByModel)}`,
		));
	} else if (details?.truncation?.firstLineExceedsLimit) {
		out.push(detailLine(theme, preview || (zh ? "首行超出大小限制" : "First line exceeds size limit"), "warning", zh ? "截断" : "truncated"));
	} else if (context.isPartial && webAccess && (details?.curatorUrl || details?.phase === "curator-fallback")) {
		const hintParts: string[] = [];
		const shortcut = oneLine(details.shortcut);
		if (shortcut) hintParts.push(zh ? `${shortcut} 重开` : `${shortcut} reopen`);
		if (typeof details.timeoutSeconds === "number" && details.timeoutSeconds > 0) {
			hintParts.push(zh ? `${details.timeoutSeconds}s 后自动提交` : `auto-submit in ${details.timeoutSeconds}s`);
		}
		const curatorUrl = oneLine(details.curatorUrl);
		const openErr = oneLine(details.browserOpenError);
		if (openErr) {
			const body = curatorUrl ? `${curatorUrl} (${openErr})` : openErr;
			const notice = hintParts.join(" · ") || (zh ? "浏览器打开失败" : "browser open failed");
			out.push(detailLine(theme, body, "warning", notice, curatorUrl ? buildWebLink(curatorUrl) : undefined));
		} else if (curatorUrl) {
			const notice = hintParts.join(" · ") || (zh ? "浏览器中确认" : "review in browser");
			out.push(detailLine(theme, curatorUrl, "accent", notice, buildWebLink(curatorUrl)));
		} else if (hintParts.length > 0) {
			out.push(detailLine(theme, hintParts.join(" · "), "warning"));
		}
	} else if (context.isPartial && webAccess && details?.currentQuery) {
		out.push(detailLine(theme, `"${oneLine(details.currentQuery)}"`, "toolOutput"));
	} else if (context.isPartial && shell && preview) {
		out.push(detailLine(theme, preview, "toolOutput", truncated ? (zh ? "截断" : "truncated") : ""));
	}

	return out;
}

function sanitizeMultiline(text: string): string {
	return stripTerminalSequences(text)
		.replace(/\r\n?/g, "\n")
		.split("\n")
		.map((line) => replaceControlCharacters(line.replace(/\t/g, "   ")))
		.join("\n");
}

function fallbackCallComponent(name: string, args: unknown, theme: Theme): Component {
	const header = theme.fg("toolTitle", theme.bold(name));
	if (args == null) return new Text(header, 0, 0);
	const entries: [string, unknown][] = typeof args === "object" && !Array.isArray(args)
		? Object.entries(args as Record<string, unknown>)
		: [["args", args]];
	if (entries.length === 0) return new Text(header, 0, 0);
	const lines = entries.map(([key, value]) => {
		const raw = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? String(value));
		const text = sanitizeMultiline(raw).split("\n").join("\n    ");
		return `  ${oneLine(key) || key}: ${text}`;
	});
	return new Text(`${header}\n${theme.fg("muted", lines.join("\n"))}`, 0, 0);
}

function fallbackResultComponent(result: AgentToolResult<unknown>, theme: Theme, isError = false, showImages = true): Component {
	const textParts = result.content.flatMap((block) => block.type === "text" ? [block.text] : []);
	const imageBlocks = result.content.filter((block) => block.type === "image");
	let output = textParts.join("\n");
	if (imageBlocks.length > 0 && (!getCapabilities().images || !showImages)) {
		const indicators = imageBlocks.map((img) => {
			const mimeType = img.mimeType ?? "image/unknown";
			const dims = img.data && img.mimeType ? (getImageDimensions(img.data, img.mimeType) ?? undefined) : undefined;
			return imageFallback(mimeType, dims);
		}).join("\n");
		output = output ? `${output}\n${indicators}` : indicators;
	}
	if (!output) return new Text("", 0, 0);
	const color: ThemeColor = isError ? "error" : "toolOutput";
	const styled = sanitizeMultiline(output).split("\n").map((line) => theme.fg(color, line)).join("\n");
	return new Text(styled, 0, 0);
}

function getNativeBoxBg(theme: Theme, isPartial: boolean, isError: boolean): (text: string) => string {
	const token: ThemeBg = isPartial ? "toolPendingBg" : isError ? "toolErrorBg" : "toolSuccessBg";
	return (text) => theme.bg(token, text);
}

function buildSplitDiffHeader(
	args: Record<string, unknown> | undefined,
	details: ResultDetails | undefined,
	cwd: string,
	theme: Theme,
	innerWidth: number,
): string {
	const rawPathArg = args?.file_path ?? args?.path;
	const target = typeof rawPathArg === "string" ? resolveToolTarget(rawPathArg, cwd) : undefined;
	const displayPath = (target ? shortenPath(target, cwd) : shortenPath(oneLine(rawPathArg), cwd)) || "…";
	const fileLink = pathToFileLink(target);
	const range = typeof details?.firstChangedLine === "number" && details.firstChangedLine > 0
		? `:${Math.floor(details.firstChangedLine)}`
		: "";
	const counts = countDiffLines(details?.diff);
	const statParts: string[] = [];
	if (counts?.added) statParts.push(theme.fg("toolDiffAdded", `+${counts.added}`));
	if (counts?.removed) statParts.push(theme.fg("toolDiffRemoved", `−${counts.removed}`));
	if (Array.isArray(args?.edits) && args.edits.length > 1) {
		const zh = isChineseUi();
		statParts.push(theme.fg("dim", zh ? `${args.edits.length} 处` : plural(args.edits.length, "edit")));
	}
	const stats = statParts.length > 0 ? `  ${statParts.join(" ")}` : "";
	const prefix = `${theme.fg("syntaxFunction", theme.bold(displayToolName("edit")))} `;
	const pathBudget = Math.max(12, innerWidth - visibleWidth(prefix) - visibleWidth(stats));
	const styledPath = stylePath(displayPath, range, pathBudget, theme, fileLink);
	return `${prefix}${styledPath}${stats}`;
}

export default function (pi: ExtensionAPI): void {
	pi.registerToolRenderer((name, next) => {
		const base = next();
		if (!base) return base;
		const source = pi.getAllTools().find((tool) => tool.name === name)?.sourceInfo;
		const builtin = tools.has(name) && (source?.path === `builtin:${name}` || (name === "tool_search" && source?.path === "builtin:tool-search"));
		const fffSearch = searchTools.has(name) && fffPackage.test(source?.source ?? "");
		const webAccess = webTools.has(name) && webAccessPackage.test(source?.source ?? "");
		const genericFallback = !builtin && !fffSearch && !webAccess && !tools.has(name) && !base.renderCall && !base.renderResult && base.renderShell !== "self";
		if (!builtin && !fffSearch && !webAccess && !genericFallback) return base;
		if (!webAccess && !genericFallback && name !== "tool_search" && (!base.renderCall || !base.renderResult)) return base;

		const renderCall = base.renderCall ?? ((args: unknown, theme: Theme) => fallbackCallComponent(name, args, theme));
		const renderResult = base.renderResult ?? ((result: AgentToolResult<unknown>, _opts: unknown, theme: Theme, ctx?: RenderContext) =>
			fallbackResultComponent(result, theme, Boolean(result.isError || ctx?.isError), ctx?.showImages ?? true));
		const nativeSelf = base.renderShell === "self";
		const shell = name === "bash" || name === "powershell";
		const edit = name === "edit";
		const codemode = name === "codemode";
		const nativeTimer = shell || codemode;

		return {
			...base,
			renderShell: "self",
			renderCall(args, theme, context) {
				const row = getRow(context);
				row.args = args as Record<string, unknown> | undefined;

				// Keep Pi's native codemode timer in sync without highlighting the script while collapsed.
				if (codemode && context.executionStarted && !context.expanded) {
					const timerState = context.state as { startedAt?: number; endedAt?: number };
					if (timerState.startedAt === undefined) {
						timerState.startedAt = Date.now();
						timerState.endedAt = undefined;
					}
				}

				// Edit's result renderer updates its call's diff component. Shell tools
				// record the start here. Codemode highlights the script on demand.
				if (context.expanded || ((edit || shell) && (!row.ticking || !row.nativeCall))) {
					row.nativeCall = renderCall(args, theme, { ...context, lastComponent: row.nativeCall });
					row.nativeCallExpanded = context.expanded;
					if (context.expanded) {
						stopAnimation(row);
						if (nativeSelf) {
							if (edit) {
								row.callSlot = new ToggleSlot(row.nativeCall);
								return row.callSlot;
							}
							row.callSlot = undefined;
							return row.nativeCall;
						}
						const box = new Box(context.outputPad, 1, getNativeBoxBg(theme, context.isPartial, context.isError));
						box.addChild(row.nativeCall);
						row.callSlot = new ToggleSlot(box);
						return row.callSlot;
					}
				}

				const animating = context.isPartial && !context.isError;
				if (animating) {
					prepareAnimation(row, context);
				} else {
					stopAnimation(row);
				}

				const zh = isChineseUi();
				const pendingColor: ThemeColor = context.isError ? "error" : activeColor;
				const streamingWrite = !context.isError && !context.executionStarted && !context.argsComplete && name === "write" && typeof row.args?.content === "string" && row.args.content.length > 0;
				const streamingCode = !context.isError && !context.executionStarted && !context.argsComplete && codemode && typeof row.args?.code === "string" && row.args.code.length > 0;
				const streamingEdit = !context.isError && !context.executionStarted && !context.argsComplete && edit && Array.isArray(row.args?.edits) && row.args.edits.length > 0;
				const metrics: MetricSegment[] = [];
				if (streamingWrite) {
					const n = countTextLines(row.args!.content as string);
					metrics.push({ text: zh ? "生成中" : "generating", color: pendingColor, priority: 1 });
					metrics.push({ text: zh ? `${n} 行` : plural(n, "line"), color: "syntaxVariable", priority: 1 });
				} else if (streamingCode) {
					const n = countTextLines(row.args!.code as string);
					metrics.push({ text: zh ? "生成中" : "generating", color: pendingColor, priority: 1 });
					metrics.push({ text: zh ? `${n} 行` : plural(n, "line"), color: "syntaxVariable", priority: 1 });
				} else if (streamingEdit) {
					const n = (row.args!.edits as unknown[]).length;
					metrics.push({ text: zh ? "生成中" : "generating", color: pendingColor, priority: 1 });
					metrics.push({ text: zh ? `${n} 处` : plural(n, "edit"), color: "syntaxVariable", priority: 1 });
				} else {
					metrics.push({
						text: context.executionStarted ? (zh ? "运行中" : "running") : (zh ? "等待结果" : "waiting"),
						color: pendingColor,
						priority: 1,
					});
				}
				const elapsedMs = animating ? getElapsedMs(row, context.executionStarted) : undefined;
				const elapsed = animating ? formatLiveElapsed(elapsedMs ?? 0) : "";
				if (elapsed) metrics.push({ text: elapsed, color: durationColor(elapsedMs), priority: 2 });

				const pendingLine = headerLine(theme, {
					name,
					args: row.args,
					cwd: context.cwd,
					symbol: animating ? activeSymbol(row) : "●",
					statusColor: pendingColor,
					metrics,
					genericFallback,
					fffSearch,
				});
				row.callSlot = new ToggleSlot(
					new CompactLines([pendingLine], context.outputPad, animating ? () => scheduleAnimation(row) : undefined),
				);
				return row.callSlot;
			},
			renderResult(result, options, theme, context) {
				const row = getRow(context);
				const details = result.details as ResultDetails | undefined;
				const isError = Boolean(result.isError || context.isError || (webAccess && !options.isPartial && typeof details?.error === "string" && details.error));

				// A native timer may stay active after a tool was expanded during execution.
				// Pass it the final result even if the row has been collapsed in the meantime.
				if (nativeTimer && (!options.isPartial || isError)) {
					const timerState = context.state as { startedAt?: number; endedAt?: number };
					if (timerState.startedAt !== undefined) timerState.endedAt ??= Date.now();
				}
				if (options.expanded || (edit && (!row.ticking || !row.nativeResult)) || (row.nativeTimerPending && !options.isPartial)) {
					if (options.expanded && (!nativeSelf || edit) && (!row.nativeCall || !row.nativeCallExpanded)) {
						const callArgs = row.args ?? (context.args as Record<string, unknown> | undefined);
						row.nativeCall = renderCall(callArgs, theme, { ...context, expanded: true, lastComponent: row.nativeCall });
						row.nativeCallExpanded = true;
					}
					row.nativeResult = renderResult(result, options, theme, { ...context, lastComponent: row.nativeResult });
					row.nativeTimerPending = nativeTimer && options.isPartial;
					if (options.expanded) {
						stopAnimation(row);
						if (edit && !isError && typeof details?.diff === "string" && details.diff) {
							row.callSlot?.hide();
							const callArgs = row.args ?? (context.args as Record<string, unknown> | undefined);
							const buildHeader = (innerWidth: number) => buildSplitDiffHeader(callArgs, details, context.cwd, theme, innerWidth);
							let fallbackBox: Box | undefined;
							if (!nativeSelf) {
								fallbackBox = row.expandedBox ??= new Box(context.outputPad, 1, getNativeBoxBg(theme, options.isPartial, isError));
								fallbackBox.setPaddingX(context.outputPad);
								fallbackBox.setBgFn(getNativeBoxBg(theme, options.isPartial, isError));
								fallbackBox.clear();
								if (row.nativeCall) fallbackBox.addChild(row.nativeCall);
								fallbackBox.addChild(row.nativeResult);
							}
							return new SplitDiffExpandedComponent(
								details.diff,
								details.patch,
								buildHeader,
								context.outputPad,
								theme,
								row.nativeCall,
								row.nativeResult,
								fallbackBox,
							);
						}
						if (nativeSelf) return row.nativeResult;
						row.callSlot?.hide();
						const box = row.expandedBox ??= new Box(context.outputPad, 1, getNativeBoxBg(theme, options.isPartial, isError));
						box.setPaddingX(context.outputPad);
						box.setBgFn(getNativeBoxBg(theme, options.isPartial, isError));
						box.clear();
						if (row.nativeCall) box.addChild(row.nativeCall);
						box.addChild(row.nativeResult);
						return box;
					}
				}

				const animating = options.isPartial && !isError;
				if (animating) {
					prepareAnimation(row, context);
				} else {
					stopAnimation(row);
				}

				row.callSlot?.hide();
				const args = row.args ?? (context.args as Record<string, unknown> | undefined);
				const lines = codemode
					? buildCodemodeLines(args, result, context, theme, row)
					: buildToolLines(name, args, result, context, theme, fffSearch, webAccess, genericFallback, row);
				return new CompactLines(lines, context.outputPad, animating ? () => scheduleAnimation(row) : undefined);
			},
		};
	});
}
