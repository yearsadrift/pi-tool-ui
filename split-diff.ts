import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
	replaceControlCharacters,
	sliceByColumn,
	stripTerminalSequences,
	truncateToWidth,
	visibleWidth,
} from "@earendil-works/pi-tui";

export const splitDiffMinWidth = 100;

interface ParsedLine {
	prefix: "+" | "-" | " ";
	lineNum: string;
	content: string;
}

interface DiffPair {
	kind: "context" | "ellipsis" | "change";
	oldLine?: ParsedLine;
	newLine?: ParsedLine;
	oldStyled?: string;
	newStyled?: string;
}

export interface PreparedSplitDiff {
	pairs: DiffPair[];
	maxNumWidth: number;
}

const diffLinePattern = /^([+-\s])(\s*\d*)\s(.*)$/;
const hunkHeaderPattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const maxWordDiffTokens = 120;
const maxAlignMatrixCells = 2500;
const minPairSimilarity = 0.45;

function sanitizeCode(text: string): string {
	return replaceControlCharacters(stripTerminalSequences(text).replace(/\t/g, "   "));
}

function parseDiffLine(line: string): ParsedLine | undefined {
	const match = line.match(diffLinePattern);
	if (!match) return undefined;
	return {
		prefix: match[1] as "+" | "-" | " ",
		lineNum: match[2]!.trim(),
		content: sanitizeCode(match[3]!),
	};
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

function tokenizeWords(text: string): string[] {
	if (/^[\x00-\x7f]*$/.test(text)) return text.match(/\s+|\w+|[^\s\w]/g) ?? [];
	const tokens: string[] = [];
	let previousGroup = "";
	for (const { segment } of graphemes.segment(text)) {
		const group = /^\w$/.test(segment) ? "identifier" : /^\s+$/.test(segment) ? "space" : "";
		if (group && group === previousGroup) tokens[tokens.length - 1] += segment;
		else tokens.push(segment);
		previousGroup = group;
	}
	return tokens;
}

interface LineProfile {
	text: string;
	counts: Map<string, number>;
	weight: number;
}

function profileLine(line: ParsedLine): LineProfile {
	const text = line.content.trim();
	const counts = new Map<string, number>();
	let weight = 0;
	for (const token of tokenizeWords(text)) {
		if (/^\s+$/.test(token)) continue;
		counts.set(token, (counts.get(token) ?? 0) + 1);
		weight += token.length;
	}
	return { text, counts, weight };
}

function lineSimilarity(a: LineProfile, b: LineProfile): number {
	if (a.text === b.text) return a.text ? 1 : 0.5;
	if (!a.weight || !b.weight) return 0;
	let matchedWeight = 0;
	for (const [token, count] of a.counts) {
		matchedWeight += token.length * Math.min(count, b.counts.get(token) ?? 0);
	}
	return (2 * matchedWeight) / (a.weight + b.weight);
}

function alignChangeBlock(removed: ParsedLine[], added: ParsedLine[]): DiffPair[] {
	const rLen = removed.length;
	const aLen = added.length;
	if (rLen === 0) {
		return added.map((newLine) => ({ kind: "change", newLine }));
	}
	if (aLen === 0) {
		return removed.map((oldLine) => ({ kind: "change", oldLine }));
	}
	if (rLen === 1 && aLen === 1) {
		return [{ kind: "change", oldLine: removed[0], newLine: added[0] }];
	}
	if (rLen * aLen > maxAlignMatrixCells) {
		const count = Math.max(rLen, aLen);
		const out: DiffPair[] = [];
		for (let k = 0; k < count; k++) {
			out.push({ kind: "change", oldLine: removed[k], newLine: added[k] });
		}
		return out;
	}

	const oldProfiles = removed.map(profileLine);
	const newProfiles = added.map(profileLine);
	const dp: number[][] = Array.from({ length: rLen + 1 }, () => new Array<number>(aLen + 1).fill(0));
	// 0 = skip removed, 1 = skip added, 2 = pair (i, j)
	const choice: number[][] = Array.from({ length: rLen + 1 }, () => new Array<number>(aLen + 1).fill(0));

	for (let i = rLen - 1; i >= 0; i--) {
		for (let j = aLen - 1; j >= 0; j--) {
			const skipOld = dp[i + 1]![j]!;
			const skipNew = dp[i]![j + 1]!;
			let best = skipOld;
			let dir = 0;
			if (skipNew > best) {
				best = skipNew;
				dir = 1;
			}
			const sim = lineSimilarity(oldProfiles[i]!, newProfiles[j]!);
			if (sim >= minPairSimilarity) {
				const pairScore = sim + dp[i + 1]![j + 1]!;
				if (pairScore > best) {
					best = pairScore;
					dir = 2;
				}
			}
			dp[i]![j] = best;
			choice[i]![j] = dir;
		}
	}

	const pairs: DiffPair[] = [];
	let i = 0;
	let j = 0;
	while (i < rLen || j < aLen) {
		if (i < rLen && j < aLen && choice[i]![j] === 2) {
			pairs.push({ kind: "change", oldLine: removed[i], newLine: added[j] });
			i++;
			j++;
		} else if (i < rLen && (j === aLen || choice[i]![j] === 0)) {
			pairs.push({ kind: "change", oldLine: removed[i] });
			i++;
		} else {
			pairs.push({ kind: "change", newLine: added[j] });
			j++;
		}
	}
	return pairs;
}

function parseUnifiedPatchPairs(patchText: string): { pairs: DiffPair[]; maxNumWidth: number } | undefined {
	const rawLines = patchText.replace(/\r\n?/g, "\n").split("\n");
	const pairs: DiffPair[] = [];
	let maxNumWidth = 2;
	const noteNum = (num: string) => {
		if (num.length > maxNumWidth) maxNumWidth = num.length;
	};

	let hunkCount = 0;
	let inHunk = false;
	let oldNum = 1;
	let newNum = 1;
	let oldRemaining = 0;
	let newRemaining = 0;
	let i = 0;

	while (i < rawLines.length) {
		const raw = rawLines[i]!;
		if (raw === "" && i === rawLines.length - 1) break;

		const hunkMatch = raw.match(hunkHeaderPattern);
		if (hunkMatch) {
			if (hunkCount > 0) pairs.push({ kind: "ellipsis" });
			hunkCount++;
			inHunk = true;
			oldNum = Number.parseInt(hunkMatch[1]!, 10);
			oldRemaining = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
			newNum = Number.parseInt(hunkMatch[3]!, 10);
			newRemaining = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;
			if (oldRemaining === 0 && newRemaining === 0) inHunk = false;
			i++;
			continue;
		}

		if (!inHunk) {
			i++;
			continue;
		}

		if (raw.startsWith("\\ No newline")) {
			i++;
			continue;
		}

		if (raw.startsWith("-") && oldRemaining > 0) {
			const removed: ParsedLine[] = [];
			while (i < rawLines.length && oldRemaining > 0 && rawLines[i]!.startsWith("-")) {
				const num = String(oldNum++);
				oldRemaining--;
				noteNum(num);
				removed.push({ prefix: "-", lineNum: num, content: sanitizeCode(rawLines[i]!.slice(1)) });
				i++;
			}
			// Skip "\ No newline at end of file" between removed and added lines in a hunk.
			while (i < rawLines.length && rawLines[i]!.startsWith("\\ No newline")) i++;
			const added: ParsedLine[] = [];
			while (i < rawLines.length && newRemaining > 0 && rawLines[i]!.startsWith("+")) {
				const num = String(newNum++);
				newRemaining--;
				noteNum(num);
				added.push({ prefix: "+", lineNum: num, content: sanitizeCode(rawLines[i]!.slice(1)) });
				i++;
			}
			pairs.push(...alignChangeBlock(removed, added));
			if (oldRemaining === 0 && newRemaining === 0) inHunk = false;
			continue;
		}

		if (raw.startsWith("+") && newRemaining > 0) {
			const added: ParsedLine[] = [];
			while (i < rawLines.length && newRemaining > 0 && rawLines[i]!.startsWith("+")) {
				const num = String(newNum++);
				newRemaining--;
				noteNum(num);
				added.push({ prefix: "+", lineNum: num, content: sanitizeCode(rawLines[i]!.slice(1)) });
				i++;
			}
			pairs.push(...alignChangeBlock([], added));
			if (oldRemaining === 0 && newRemaining === 0) inHunk = false;
			continue;
		}

		if (raw.startsWith(" ") && oldRemaining > 0 && newRemaining > 0) {
			const oldStr = String(oldNum++);
			const newStr = String(newNum++);
			oldRemaining--;
			newRemaining--;
			noteNum(oldStr);
			noteNum(newStr);
			const content = sanitizeCode(raw.slice(1));
			pairs.push({
				kind: "context",
				oldLine: { prefix: " ", lineNum: oldStr, content },
				newLine: { prefix: " ", lineNum: newStr, content },
			});
			if (oldRemaining === 0 && newRemaining === 0) inHunk = false;
			i++;
			continue;
		}

		// File header for a subsequent file or unknown line ends current hunk.
		inHunk = false;
		i++;
	}

	return hunkCount > 0 ? { pairs, maxNumWidth } : undefined;
}

function parseLineNumber(raw: string): number | undefined {
	if (!raw) return undefined;
	const parsed = Number.parseInt(raw, 10);
	return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function parseDiffPairs(diffText: string): { pairs: DiffPair[]; maxNumWidth: number } {
	const rawLines = diffText.replace(/\r\n?/g, "\n").split("\n");
	const pairs: DiffPair[] = [];
	let maxNumWidth = 2;
	let lineDelta = 0;
	let lastContextOldNum: number | undefined;
	const noteNum = (num: string) => {
		if (num.length > maxNumWidth) maxNumWidth = num.length;
	};

	let i = 0;
	while (i < rawLines.length) {
		const raw = rawLines[i]!;
		if (raw === "" && i === rawLines.length - 1) break;
		const parsed = parseDiffLine(raw);
		if (!parsed) {
			pairs.push({ kind: "context", oldLine: { prefix: " ", lineNum: "", content: sanitizeCode(raw) } });
			lastContextOldNum = undefined;
			i++;
			continue;
		}
		if (parsed.prefix === "-") {
			const removed: ParsedLine[] = [];
			while (i < rawLines.length) {
				const p = parseDiffLine(rawLines[i]!);
				if (!p || p.prefix !== "-") break;
				noteNum(p.lineNum);
				removed.push(p);
				i++;
			}
			const added: ParsedLine[] = [];
			while (i < rawLines.length) {
				const p = parseDiffLine(rawLines[i]!);
				if (!p || p.prefix !== "+") break;
				noteNum(p.lineNum);
				added.push(p);
				i++;
			}
			const firstOld = parseLineNumber(removed[0]?.lineNum ?? "");
			const firstNew = parseLineNumber(added[0]?.lineNum ?? "");
			if (firstOld !== undefined && firstNew !== undefined) {
				lineDelta = (firstNew - firstOld) + (added.length - removed.length);
			} else {
				lineDelta += added.length - removed.length;
			}
			lastContextOldNum = undefined;
			pairs.push(...alignChangeBlock(removed, added));
		} else if (parsed.prefix === "+") {
			const added: ParsedLine[] = [];
			while (i < rawLines.length) {
				const p = parseDiffLine(rawLines[i]!);
				if (!p || p.prefix !== "+") break;
				noteNum(p.lineNum);
				added.push(p);
				i++;
			}
			const firstNew = parseLineNumber(added[0]?.lineNum ?? "");
			if (lastContextOldNum !== undefined && firstNew !== undefined) {
				lineDelta = (firstNew - (lastContextOldNum + 1)) + added.length;
			} else {
				lineDelta += added.length;
			}
			lastContextOldNum = undefined;
			pairs.push(...alignChangeBlock([], added));
		} else if (!parsed.lineNum && parsed.content.trim() === "...") {
			pairs.push({ kind: "ellipsis" });
			lastContextOldNum = undefined;
			i++;
		} else {
			noteNum(parsed.lineNum);
			const oldNum = parseLineNumber(parsed.lineNum);
			let newLine: ParsedLine = parsed;
			if (oldNum !== undefined) {
				const newNum = Math.max(1, oldNum + lineDelta);
				const newNumStr = String(newNum);
				noteNum(newNumStr);
				newLine = { ...parsed, lineNum: newNumStr };
				lastContextOldNum = oldNum;
			} else {
				lastContextOldNum = undefined;
			}
			pairs.push({ kind: "context", oldLine: parsed, newLine });
			i++;
		}
	}
	return { pairs, maxNumWidth };
}

function renderWordDiff(oldText: string, newText: string, theme: Theme): { oldStyled: string; newStyled: string } {
	let commonIndent = 0;
	while (commonIndent < oldText.length && oldText[commonIndent] === newText[commonIndent] && oldText[commonIndent] === " ") {
		commonIndent++;
	}
	const indent = oldText.slice(0, commonIndent);
	const oldTokens = tokenizeWords(oldText.slice(commonIndent));
	const newTokens = tokenizeWords(newText.slice(commonIndent));
	if (oldTokens.length > maxWordDiffTokens || newTokens.length > maxWordDiffTokens || oldTokens.length * newTokens.length > 6400) {
		return {
			oldStyled: theme.fg("toolDiffRemoved", oldText),
			newStyled: theme.fg("toolDiffAdded", newText),
		};
	}

	const m = oldTokens.length;
	const n = newTokens.length;
	const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
	for (let i = m - 1; i >= 0; i--) {
		for (let j = n - 1; j >= 0; j--) {
			dp[i]![j] = oldTokens[i] === newTokens[j]
				? dp[i + 1]![j + 1]! + 1
				: Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
		}
	}

	let oldOut = indent;
	let newOut = indent;
	let i = 0;
	let j = 0;
	while (i < m || j < n) {
		if (i < m && j < n && oldTokens[i] === newTokens[j]) {
			oldOut += oldTokens[i]!;
			newOut += newTokens[j]!;
			i++;
			j++;
		} else if (i < m && (j === n || dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
			const tok = oldTokens[i]!;
			oldOut += /^\s+$/.test(tok) ? tok : theme.inverse(tok);
			i++;
		} else {
			const tok = newTokens[j]!;
			newOut += /^\s+$/.test(tok) ? tok : theme.inverse(tok);
			j++;
		}
	}
	return {
		oldStyled: theme.fg("toolDiffRemoved", oldOut),
		newStyled: theme.fg("toolDiffAdded", newOut),
	};
}

export function prepareSplitDiff(diff: string, theme: Theme, patch?: string): PreparedSplitDiff {
	const parsed = (typeof patch === "string" && patch ? parseUnifiedPatchPairs(patch) : undefined) ?? parseDiffPairs(diff);
	const pairs = parsed.pairs.map((pair): DiffPair => {
		if (pair.kind !== "change" || !pair.oldLine || !pair.newLine) return pair;
		const intra = renderWordDiff(pair.oldLine.content, pair.newLine.content, theme);
		return { ...pair, oldStyled: intra.oldStyled, newStyled: intra.newStyled };
	});
	return { pairs, maxNumWidth: parsed.maxNumWidth };
}

function padRightVisible(text: string, targetWidth: number): string {
	const w = visibleWidth(text);
	if (w >= targetWidth) return truncateToWidth(text, targetWidth, "…");
	return text + " ".repeat(targetWidth - w);
}

function wrapByColumn(text: string, maxWidth: number): string[] {
	if (maxWidth <= 0) return [""];
	const total = visibleWidth(text);
	if (total <= maxWidth) return [text];
	const hasAnsi = text.includes("\x1b");
	const chunks: string[] = [];
	let col = 0;
	while (col < total) {
		let piece = sliceByColumn(text, col, maxWidth, true);
		let pieceWidth = visibleWidth(piece);
		if (pieceWidth <= 0) {
			piece = sliceByColumn(text, col, maxWidth, false);
			pieceWidth = visibleWidth(piece);
			if (pieceWidth <= 0) break;
		}
		// Close inverse/foreground SGR state so wrapped slices never bleed into right padding or margins.
		chunks.push(hasAnsi && piece.includes("\x1b") ? `${piece}\x1b[27;39m` : piece);
		col += pieceWidth;
	}
	return chunks.length > 0 ? chunks : [""];
}

function paintBgLine(inner: string, width: number, padding: number, theme: Theme): string {
	const margin = " ".repeat(padding);
	const contentWidth = width - padding * 2;
	const fitted = padRightVisible(inner, contentWidth);
	const bgAnsi = theme.getBgAnsi("toolSuccessBg");
	const safe = bgAnsi ? fitted.replace(/\x1b\[(?:0|49)m/g, (seq) => `${seq}${bgAnsi}`) : fitted;
	return theme.bg("toolSuccessBg", margin + safe + margin);
}

function renderCell(
	line: ParsedLine | undefined,
	marker: string,
	color: ThemeColor,
	styledContent: string | undefined,
	numWidth: number,
	paneWidth: number,
	theme: Theme,
): string {
	if (!line) return " ".repeat(paneWidth);
	const num = line.lineNum.padStart(numWidth);
	const gutter = theme.fg("dim", num) + " " + theme.fg(color, marker) + " ";
	const codeBudget = Math.max(1, paneWidth - numWidth - 3);
	const body = styledContent
		? truncateToWidth(styledContent, codeBudget, "…")
		: theme.fg(color, truncateToWidth(line.content, codeBudget, "…"));
	return padRightVisible(gutter + body, paneWidth);
}

function renderWrappedContextCell(
	lineNum: string,
	chunk: string,
	numWidth: number,
	paneWidth: number,
	theme: Theme,
): string {
	const num = lineNum.padStart(numWidth);
	const gutter = theme.fg("dim", num) + "   ";
	const body = theme.fg("toolDiffContext", chunk);
	return padRightVisible(gutter + body, paneWidth);
}

export function renderPreparedSplitDiff(options: {
	prepared: PreparedSplitDiff;
	width: number;
	padding: number;
	theme: Theme;
	header: string;
}): string[] {
	const { prepared, width, theme, header } = options;
	if (width < 1) return [];
	const { pairs, maxNumWidth } = prepared;
	const padding = Math.max(0, Math.min(options.padding, Math.floor((width - 1) / 2)));
	const inner = width - padding * 2;
	const separator = theme.fg("dim", " │ ");
	const sepWidth = 3;
	const leftPaneWidth = Math.floor((inner - sepWidth) / 2);
	const rightPaneWidth = inner - leftPaneWidth - sepWidth;
	const codeBudget = Math.max(8, leftPaneWidth - maxNumWidth - 3);
	const rightCodeBudget = Math.max(8, rightPaneWidth - maxNumWidth - 3);
	const fullCodeBudget = Math.max(12, inner - maxNumWidth - 3);

	const out: string[] = [];
	const blank = theme.bg("toolSuccessBg", " ".repeat(width));
	out.push(blank);
	out.push(paintBgLine(header, width, padding, theme));
	out.push(blank);

	for (const pair of pairs) {
		if (pair.kind === "ellipsis") {
			const rule = theme.fg("dim", "···");
			out.push(paintBgLine(" ".repeat(maxNumWidth + 2) + rule, width, padding, theme));
			continue;
		}
		if (pair.kind === "context") {
			const oldLine = pair.oldLine;
			const newLine = pair.newLine ?? pair.oldLine;
			const oldText = oldLine?.content ?? "";
			const newText = newLine?.content ?? "";
			if (visibleWidth(oldText) <= codeBudget && visibleWidth(newText) <= rightCodeBudget) {
				const left = renderCell(oldLine, " ", "toolDiffContext", undefined, maxNumWidth, leftPaneWidth, theme);
				const right = renderCell(newLine, " ", "toolDiffContext", undefined, maxNumWidth, rightPaneWidth, theme);
				out.push(paintBgLine(left + separator + right, width, padding, theme));
			} else {
				const contextBudget = Math.min(codeBudget, rightCodeBudget);
				const leftWrapped = oldLine ? wrapByColumn(oldText, contextBudget) : [];
				const rightWrapped = newLine ? wrapByColumn(newText, contextBudget) : [];
				const rowCount = Math.max(leftWrapped.length, rightWrapped.length, 1);
				for (let w = 0; w < rowCount; w++) {
					const left = w < leftWrapped.length
						? renderWrappedContextCell(w === 0 ? (oldLine?.lineNum ?? "") : "", leftWrapped[w]!, maxNumWidth, leftPaneWidth, theme)
						: " ".repeat(leftPaneWidth);
					const right = w < rightWrapped.length
						? renderWrappedContextCell(w === 0 ? (newLine?.lineNum ?? "") : "", rightWrapped[w]!, maxNumWidth, rightPaneWidth, theme)
						: " ".repeat(rightPaneWidth);
					out.push(paintBgLine(left + separator + right, width, padding, theme));
				}
			}
			continue;
		}

		const oldPlain = pair.oldLine?.content ?? "";
		const newPlain = pair.newLine?.content ?? "";
		const overflows = (pair.oldLine && visibleWidth(oldPlain) > codeBudget) || (pair.newLine && visibleWidth(newPlain) > rightCodeBudget);
		if (overflows) {
			// Preserve full readability (and word-level highlights) when either side would clip in a half-width pane.
			if (pair.oldLine) {
				const source = pair.oldStyled ?? theme.fg("toolDiffRemoved", oldPlain);
				const wrapped = wrapByColumn(source, fullCodeBudget);
				for (let w = 0; w < wrapped.length; w++) {
					const num = (w === 0 ? pair.oldLine.lineNum : "").padStart(maxNumWidth);
					const prefix = theme.fg("dim", num) + " " + theme.fg("toolDiffRemoved", w === 0 ? "−" : " ") + " ";
					out.push(paintBgLine(prefix + wrapped[w]!, width, padding, theme));
				}
			}
			if (pair.newLine) {
				const source = pair.newStyled ?? theme.fg("toolDiffAdded", newPlain);
				const wrapped = wrapByColumn(source, fullCodeBudget);
				for (let w = 0; w < wrapped.length; w++) {
					const num = (w === 0 ? pair.newLine.lineNum : "").padStart(maxNumWidth);
					const prefix = theme.fg("dim", num) + " " + theme.fg("toolDiffAdded", w === 0 ? "+" : " ") + " ";
					out.push(paintBgLine(prefix + wrapped[w]!, width, padding, theme));
				}
			}
			continue;
		}

		const left = renderCell(pair.oldLine, "−", "toolDiffRemoved", pair.oldStyled, maxNumWidth, leftPaneWidth, theme);
		const right = renderCell(pair.newLine, "+", "toolDiffAdded", pair.newStyled, maxNumWidth, rightPaneWidth, theme);
		out.push(paintBgLine(left + separator + right, width, padding, theme));
	}

	out.push(blank);
	return out;
}

export function renderSplitDiffLines(options: {
	diff: string;
	patch?: string;
	width: number;
	padding: number;
	theme: Theme;
	header: string;
}): string[] {
	const prepared = prepareSplitDiff(options.diff, options.theme, options.patch);
	return renderPreparedSplitDiff({
		prepared,
		width: options.width,
		padding: options.padding,
		theme: options.theme,
		header: options.header,
	});
}
