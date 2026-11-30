import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
	replaceControlCharacters,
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
}

const diffLinePattern = /^([+-\s])(\s*\d*)\s(.*)$/;
const maxWordDiffTokens = 120;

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

function parseDiffPairs(diffText: string): { pairs: DiffPair[]; maxNumWidth: number } {
	const rawLines = diffText.replace(/\r\n?/g, "\n").split("\n");
	const pairs: DiffPair[] = [];
	let maxNumWidth = 2;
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
			const count = Math.max(removed.length, added.length);
			for (let k = 0; k < count; k++) {
				pairs.push({ kind: "change", oldLine: removed[k], newLine: added[k] });
			}
		} else if (parsed.prefix === "+") {
			noteNum(parsed.lineNum);
			pairs.push({ kind: "change", newLine: parsed });
			i++;
		} else if (!parsed.lineNum && parsed.content.trim() === "...") {
			pairs.push({ kind: "ellipsis" });
			i++;
		} else {
			noteNum(parsed.lineNum);
			pairs.push({ kind: "context", oldLine: parsed, newLine: parsed });
			i++;
		}
	}
	return { pairs, maxNumWidth };
}

function tokenizeWords(text: string): string[] {
	return text.match(/\s+|[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g) ?? [];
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

function padRightVisible(text: string, targetWidth: number): string {
	const w = visibleWidth(text);
	if (w >= targetWidth) return truncateToWidth(text, targetWidth, "…");
	return text + " ".repeat(targetWidth - w);
}

function wrapPlain(text: string, maxWidth: number): string[] {
	if (maxWidth <= 0) return [""];
	if (visibleWidth(text) <= maxWidth) return [text];
	const chunks: string[] = [];
	let rest = text;
	while (rest.length > 0) {
		const piece = truncateToWidth(rest, maxWidth, "");
		if (!piece) break;
		chunks.push(piece);
		rest = rest.slice(piece.length);
	}
	return chunks.length > 0 ? chunks : [""];
}

function paintBgLine(inner: string, width: number, padding: number, theme: Theme): string {
	const margin = " ".repeat(padding);
	const contentWidth = width - padding * 2;
	const fitted = padRightVisible(inner, contentWidth);
	const bgAnsi = theme.getBgAnsi("toolSuccessBg");
	const safe = bgAnsi ? fitted.replaceAll("\x1b[0m", `\x1b[0m${bgAnsi}`) : fitted;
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

export function renderSplitDiffLines(options: {
	diff: string;
	width: number;
	padding: number;
	theme: Theme;
	header: string;
}): string[] {
	const { diff, width, theme, header } = options;
	const padding = Math.min(options.padding, Math.floor((width - 1) / 2));
	const inner = width - padding * 2;
	const separator = theme.fg("dim", " │ ");
	const sepWidth = 3;
	const paneWidth = Math.floor((inner - sepWidth) / 2);
	const { pairs, maxNumWidth } = parseDiffPairs(diff);
	const codeBudget = Math.max(8, paneWidth - maxNumWidth - 3);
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
			const left = renderCell(pair.oldLine, " ", "toolDiffContext", undefined, maxNumWidth, paneWidth, theme);
			const right = renderCell(pair.newLine ?? pair.oldLine, " ", "toolDiffContext", undefined, maxNumWidth, inner - paneWidth - sepWidth, theme);
			out.push(paintBgLine(left + separator + right, width, padding, theme));
			continue;
		}

		const oldPlain = pair.oldLine?.content ?? "";
		const newPlain = pair.newLine?.content ?? "";
		const overflows = (pair.oldLine && visibleWidth(oldPlain) > codeBudget) || (pair.newLine && visibleWidth(newPlain) > codeBudget);
		if (overflows) {
			// Preserve full readability when either side would clip in a half-width pane.
			if (pair.oldLine) {
				const wrapped = wrapPlain(oldPlain, fullCodeBudget);
				for (let w = 0; w < wrapped.length; w++) {
					const num = (w === 0 ? pair.oldLine.lineNum : "").padStart(maxNumWidth);
					const prefix = theme.fg("dim", num) + " " + theme.fg("toolDiffRemoved", w === 0 ? "−" : " ") + " ";
					out.push(paintBgLine(prefix + theme.fg("toolDiffRemoved", wrapped[w]!), width, padding, theme));
				}
			}
			if (pair.newLine) {
				const wrapped = wrapPlain(newPlain, fullCodeBudget);
				for (let w = 0; w < wrapped.length; w++) {
					const num = (w === 0 ? pair.newLine.lineNum : "").padStart(maxNumWidth);
					const prefix = theme.fg("dim", num) + " " + theme.fg("toolDiffAdded", w === 0 ? "+" : " ") + " ";
					out.push(paintBgLine(prefix + theme.fg("toolDiffAdded", wrapped[w]!), width, padding, theme));
				}
			}
			continue;
		}

		let oldStyled: string | undefined;
		let newStyled: string | undefined;
		if (pair.oldLine && pair.newLine) {
			const intra = renderWordDiff(oldPlain, newPlain, theme);
			oldStyled = intra.oldStyled;
			newStyled = intra.newStyled;
		}
		const left = renderCell(pair.oldLine, "−", "toolDiffRemoved", oldStyled, maxNumWidth, paneWidth, theme);
		const right = renderCell(pair.newLine, "+", "toolDiffAdded", newStyled, maxNumWidth, inner - paneWidth - sepWidth, theme);
		out.push(paintBgLine(left + separator + right, width, padding, theme));
	}

	out.push(blank);
	return out;
}
