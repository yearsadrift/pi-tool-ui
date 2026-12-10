import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { after, test } from "node:test";
import { builtIns, createSession, importPi, loadHost, packageDir, png, workspace } from "./pi-host.mjs";

const paths = await workspace();
const { api, tui, withBuiltInRenderers } = await loadHost(paths.agentDir);
const { KeybindingsManager } = await importPi("core/keybindings.js");
const { theme } = await importPi("modes/interactive/theme/theme.js");
const { createInteractiveTui } = await importPi("modes/interactive/tui-renderer.js");
const { createChatViewport } = await importPi("modes/interactive/chat-viewport.js");
const { session } = await createSession(api, paths, { codemode: true });
api.initTheme("dark");
tui.setKeybindings(new KeybindingsManager());
const prevLangEnv = process.env.PI_TOOL_UI_LANG;
delete process.env.PI_TOOL_UI_LANG;
after(async () => {
	if (prevLangEnv === undefined) delete process.env.PI_TOOL_UI_LANG;
	else process.env.PI_TOOL_UI_LANG = prevLangEnv;
	session.dispose();
	await rm(paths.cwd, { recursive: true, force: true });
});

const plain = (lines) => lines.map((line) => tui.stripTerminalSequences(line).trim()).filter(Boolean);
const result = (text, extra = {}) => ({ content: [{ type: "text", text }], details: undefined, ...extra });
const native = (name) => withBuiltInRenderers(name, session.getToolDefinition(name));
const decorate = (name) => session.extensionRunner.resolveToolRenderers(name, () => native(name));

function toolRow(name, args, { ui = { requestRender() {} }, definition = decorate(name), showImages = false, id = name, cwd = paths.cwd } = {}) {
	return new api.ToolExecutionComponent(name, id, args, { showImages }, definition, ui, cwd);
}

async function executeRow(name, args, options) {
	const ctx = session.extensionRunner.createToolContext(name);
	const result = await session.getToolDefinition(name).execute(name, args, undefined, undefined, ctx);
	const row = toolRow(name, args, options);
	row.updateResult(result);
	return row;
}

test("native ls excludes the limit notice from its entry count", async () => {
	const dir = join(paths.cwd, "listing");
	await mkdir(dir);
	await Promise.all(["(empty directory)", "z"].map((name) => writeFile(join(dir, name), "")));
	const row = await executeRow("ls", { path: dir, limit: 1 });
	assert.match(plain(row.render(100))[0], / · 1 item · limit 1$/);
});

test("ls counts retained entries when a filename resembles a limit notice at the byte cutoff", async () => {
	const limitLikeName = "\n[500 entries limit reached.notes";
	const names = [
		...Array.from({ length: 200 }, (_, i) => (`\t${i}`).padEnd(254, "a")),
		limitLikeName,
		...Array.from({ length: 300 }, (_, i) => (`z${i}`).padEnd(254, "z")),
	];
	const ls = api.createLsTool(paths.cwd, { operations: {
		exists: async () => true,
		stat: async (path) => ({ isDirectory: () => path === paths.cwd }),
		readdir: async () => names,
	} });
	const outcome = await ls.execute("limits", { path: ".", limit: 500 });
	assert.equal(outcome.details.entryLimitReached, 500);
	assert.ok(outcome.details.truncation.truncated);
	assert.ok(outcome.details.truncation.content.endsWith(`\n${limitLikeName}`));
	const row = toolRow("ls", { path: ".", limit: 500 });
	row.updateResult(outcome);
	assert.match(plain(row.render(100))[0], /201 items · limit 500/);
});

test("read renders literal backslashes in a POSIX filename", { skip: process.platform === "win32" }, async (t) => {
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	t.after(() => tui.setCapabilities(caps));
	const name = "a\\b.txt";
	const file = join(paths.cwd, name);
	await writeFile(file, "literal backslash");
	for (const path of [name, file]) {
		const lines = (await executeRow("read", { path })).render(100);
		assert.ok(lines.join("\n").includes(pathToFileURL(file).href));
		assert.match(plain(lines)[0], /read\s+a\\b\.txt\b/);
	}
});

test("native read links an @ reference to the file it opened", async (t) => {
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	t.after(() => tui.setCapabilities(caps));
	await writeFile(join(paths.cwd, "space\u00a0name"), "decoy");
	const cases = [
		["@ref.txt", "ref.txt"], ["@@ref.txt", "@ref.txt"], ["@space\u00a0name", "space name"],
		[pathToFileURL(join(paths.cwd, "file url")).href, "file url"], ["@photo 1 PM.png.txt", "photo 1\u202fPM.png.txt"],
	];
	if (process.platform === "win32" && /^[A-Z]:/i.test(paths.cwd)) {
		cases.push([`@/mnt/${paths.cwd[0].toLowerCase()}${paths.cwd.slice(2).replaceAll("\\", "/")}/drive.txt`, "drive.txt"]);
	}
	for (const [i, [arg, name]] of cases.entries()) {
		const marker = `READ-TARGET-${i}`;
		await writeFile(join(paths.cwd, name), marker);
		const row = await executeRow("read", { path: arg });
		assert.ok(row.render(100).join("\n").includes(pathToFileURL(join(paths.cwd, name)).href), arg);
		row.setExpanded(true);
		assert.ok(plain(row.render(100)).some((line) => line.includes(marker)), name);
	}
	const directory = toolRow("read", { path: "@" });
	assert.match(plain(directory.render(100))[0], /read\s+\. /);
	assert.ok(directory.render(100).join("\n").includes(pathToFileURL(paths.cwd).href));
});

test("macOS shows paths relative to cwd across the /tmp and /private/tmp aliases", { skip: process.platform !== "darwin" }, async (t) => {
	const alias = await mkdtemp("/tmp/pi-tool-ui-");
	t.after(() => rm(alias, { recursive: true, force: true }));
	const physical = await realpath(alias);
	assert.notEqual(alias, physical, "the test requires two spellings of the same directory");
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	t.after(() => tui.setCapabilities(caps));
	const name = "native résumé.txt";
	await writeFile(join(alias, name), "MACOS-PATH-MARKER");
	for (const [cwd, other] of [[alias, physical], [physical, alias]]) {
		const path = join(other, name);
		const row = await executeRow("read", { path }, { cwd });
		const lines = row.render(100);
		assert.ok(lines.join("\n").includes(pathToFileURL(path).href), "keep the original link target");
		assert.match(plain(lines)[0], /read\s+native résumé\.txt\s+· 1 line/);
		row.setExpanded(true);
		assert.ok(plain(row.render(100)).some((line) => line.includes("MACOS-PATH-MARKER")));
	}
});

test("PowerShell rows highlight Windows paths, escaped quotes and scoped variables without swallowing the pipeline", (t) => {
	const spans = [];
	const fg = api.Theme.prototype.fg;
	t.mock.method(api.Theme.prototype, "fg", function (color, value) {
		spans.push([color, value]);
		return fg.call(this, color, value);
	});
	for (const argument of ['"C:\\Temp\\"', '"quote `"here`""', "'it''s'"]) {
		spans.length = 0;
		const command = `Write-Output ${argument} | ForEach-Object { $_ }; Write-Output $env:OS`;
		const row = toolRow("powershell", { command });
		row.updateResult(result("output"));
		assert.ok(plain(row.render(150))[0].includes(command));
		for (const span of [["syntaxVariable", argument], ["accent", "|"], ["text", "ForEach-Object"], ["syntaxFunction", "$env:OS"]]) {
			assert.ok(spans.some(([color, value]) => color === span[0] && value === span[1]), JSON.stringify({ argument, missingSpan: span }));
		}
	}
});

test("native Windows PowerShell renders a path ending in a backslash and keeps the real output", { skip: process.platform !== "win32" }, async () => {
	const command = 'Write-Output "C:\\Temp\\" | ForEach-Object { $_ }; Write-Output $env:OS';
	const row = await executeRow("powershell", { command });
	assert.match(plain(row.render(150))[0], /pwsh\s+Write-Output.*· 2 lines/);
	row.setExpanded(true);
	const output = plain(row.render(150));
	assert.ok(output.includes("C:\\Temp\\"));
	assert.ok(output.includes("Windows_NT"));
});

test("wide edit highlighting preserves graphemes and pairs dotted property renames", async (t) => {
	// Emit inverse video even when Chalk disables colors for a non-interactive test run.
	const inverse = (token) => `\x1b[7m${token}\x1b[27m`;
	t.mock.method(api.Theme.prototype, "inverse", inverse);
	const path = "emoji.txt";
	const oldText = "unchanged greeting 😀 👩‍💻\naccount.profile.name\norder.payment.status";
	const newText = "unchanged greeting 🙂 👩‍🔬\naccount.profile.email\norder.payment.method";
	await writeFile(join(paths.cwd, path), oldText);
	const row = await executeRow("edit", { path, edits: [{ oldText, newText }] });
	row.setExpanded(true);
	const output = row.render(110).join("\n");
	assert.equal(Buffer.from(output).toString("utf8"), output);
	for (const token of ["😀", "🙂", "👩‍💻", "👩‍🔬", "name", "email", "status", "method"]) {
		assert.ok(output.includes(inverse(token)), `missing inverse span for ${token}`);
	}
	assert.match(tui.stripTerminalSequences(output), /account\.profile\.name[^\n]*│[^\n]*account\.profile\.email/);
});

test("built-ins use transparent self-framed single-line layout when settled and drop background slabs", () => {
	const bgToken = theme.getBgAnsi("toolSuccessBg");
	const labelOf = (name) => name === "powershell" ? "pwsh" : name;
	const padName = (name) => {
		const label = labelOf(name);
		const pad = Math.max(0, 8 - tui.visibleWidth(label));
		return label + " ".repeat(pad);
	};
	for (const name of builtIns) {
		const shell = name === "bash" || name === "powershell";
		const subject = shell ? "echo Chinese-output" : "中文-文件.txt";
		const args = shell ? { command: subject } : name === "write" ? { path: subject, content: "a\nb\nc" } : { path: subject };
		const row = toolRow(name, args);

		// Pending & streaming args before result: 1 clean line (plus Pi's single leading blank separator)
		const pendingRaw = row.render(90);
		assert.equal(pendingRaw.length, 2, name + " pending total rows");
		if (name === "write") {
			assert.deepEqual(plain(pendingRaw), [`· ${padName(name)}  ${subject}  · generating · 3 lines`]);
			row.setArgsComplete();
			assert.deepEqual(plain(row.render(90)), [`· ${padName(name)}  ${subject}  · waiting`]);
		} else {
			assert.deepEqual(plain(pendingRaw), [`· ${padName(name)}  ${subject}  · waiting`]);
		}

		row.markExecutionStarted();
		assert.deepEqual(plain(row.render(90)), [`· ${padName(name)}  ${subject}  · running`]);

		// Streaming shell shows live output on 2nd branch line and live line count; other tools stay compact
		row.updateResult(result("测试实时输出"), true);
		if (shell) {
			assert.deepEqual(plain(row.render(90)), [`· ${padName(name)}  ${subject}  · running · 1 line`, "└─ 测试实时输出"]);
		} else {
			assert.equal(plain(row.render(90)).length, 1, name + " partial");
		}

		// Finalized normal call: 1 compact transparent line (no toolSuccessBg slab, no left rail, green dot)
		row.updateResult(result("测试最终输出", { durationMs: 42 }));
		const settledRaw = row.render(90);
		assert.equal(settledRaw.length, 2, name + " settled total rows (1 blank + 1 line)");
		assert.equal(plain(settledRaw).length, 1, name + " settled content lines");
		assert.match(plain(settledRaw)[0], new RegExp(`^● ${padName(name)}  `));
		assert.match(plain(settledRaw)[0], /42ms$/);
		assert.ok(settledRaw[1].includes(theme.fg("success", "●")), name + " settled should show green dot");
		assert.ok(!settledRaw.join("\n").includes("▏"), name + " should not render left vertical rail");
		if (bgToken) {
			assert.ok(!settledRaw.join("\n").includes(bgToken), name + " should not paint toolSuccessBg when collapsed");
		}
	}
});

test("per-tool smart metrics, colored diff stats, relative paths and tail-preserving path truncation", () => {
	// read with relative cwd shortening + line count + duration
	const readRow = toolRow("read", { path: join(paths.cwd, "sub", "中文.ts"), offset: 10, limit: 25 });
	readRow.updateResult(result("l1\nl2\nl3", { durationMs: 12 }));
	assert.deepEqual(plain(readRow.render(90)), ["● read      sub/中文.ts:10-34  · 3 lines · 12ms"]);

	// edit with colored +added / -removed diff counts
	const editRow = toolRow("edit", { path: join(paths.cwd, "src", "app.ts"), edits: [{ oldText: "a", newText: "b" }] });
	editRow.updateResult(result("ok", { details: { diff: "- 1 old1\n- 2 old2\n+ 1 new1\n+ 2 new2\n+ 3 new3" }, durationMs: 18 }));
	const editRaw = editRow.render(90).join("\n");
	assert.deepEqual(plain(editRow.render(90)), ["● edit      src/app.ts  · +3 · −2 · 18ms"]);
	assert.ok(editRaw.includes(theme.fg("toolDiffAdded", "+3")));
	assert.ok(editRaw.includes(theme.fg("toolDiffRemoved", "−2")));

	// write with line count and KB size
	const writeRow = toolRow("write", { path: "notes.md", content: "x".repeat(2048) + "\nsecond" });
	writeRow.updateResult(result("ok", { durationMs: 5 }));
	assert.deepEqual(plain(writeRow.render(90)), ["● write     notes.md  · 2 lines · 2.0 KB · 5ms"]);

	// grep / find / ls counts
	const grepRow = toolRow("grep", { path: "src", pattern: "renderShell" });
	grepRow.updateResult(result("a.ts:1:renderShell\nb.ts:4:renderShell"));
	assert.deepEqual(plain(grepRow.render(90)), ['● grep      "renderShell"  src  · 2 matches']);

	const findRow = toolRow("find", { path: ".", pattern: "*.ts" });
	findRow.updateResult(result("a.ts\nb.ts\nc.ts"));
	assert.deepEqual(plain(findRow.render(90)), ['● find      "*.ts"  · 3 files']);

	const lsRow = toolRow("ls", { path: "." });
	lsRow.updateResult(result("a.ts\nb.ts"));
	assert.deepEqual(plain(lsRow.render(90)), ["● ls        .  · 2 items"]);

	// Deep path preserves basename when truncated
	const deepPath = "very/deeply/nested/workspace/directory/structure/components/tool-execution.js";
	const deepRow = toolRow("read", { path: deepPath });
	deepRow.updateResult(result("line 1"));
	const narrow = plain(deepRow.render(48))[0];
	assert.match(narrow, /…\/.*tool-execution\.js/);
	assert.ok(tui.visibleWidth(deepRow.render(48)[1]) <= 48);
});

test("renders bash displaySummary, OSC 8 file hyperlinks, and duration color tiers", () => {
	const bashRow = toolRow("bash", { command: "npm --prefix pi-tool-ui test", displaySummary: "Run test suite" });
	bashRow.updateResult(result("ok\nok", { durationMs: 6200 }));
	const bashRaw = bashRow.render(90).join("\n");
	assert.deepEqual(plain(bashRow.render(90)), ["● bash      Run test suite  · 2 lines · 6.2s"]);
	assert.ok(bashRaw.includes(theme.fg("syntaxFunction", theme.bold("bash    "))), "mutating/executing tools should use warm gold syntaxFunction");
	assert.ok(bashRaw.includes(theme.fg("warning", "6.2s")), "slow calls (>=5s) should tint duration warning");

	const mediumRow = toolRow("read", { path: "中文-一.txt" });
	mediumRow.updateResult(result("line 1", { durationMs: 1800 }));
	const readRaw = mediumRow.render(90).join("\n");
	assert.ok(readRaw.includes(theme.fg("toolTitle", theme.bold("read    "))), "read-only tools should use clean neutral toolTitle");
	assert.ok(readRaw.includes(theme.fg("success", "●")), "settled success should show green dot");
	assert.ok(readRaw.includes(theme.fg("muted", "1.8s")));

	const editColored = toolRow("edit", { path: "中文-一.txt", edits: [{ oldText: "a", newText: "b" }] });
	editColored.updateResult(result("ok"));
	assert.ok(editColored.render(90).join("\n").includes(theme.fg("syntaxFunction", theme.bold("edit    "))));

	const grepColored = toolRow("grep", { path: "src", pattern: "needle" });
	grepColored.updateResult(result("src/a.ts:1:needle"));
	const grepRaw = grepColored.render(90).join("\n");
	assert.ok(grepRaw.includes(theme.fg("toolTitle", theme.bold("grep    "))));
	assert.ok(grepRaw.includes(theme.fg("syntaxVariable", '"needle"')));

	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	try {
		const linked = toolRow("read", { path: "中文-一.txt", offset: 1, limit: 2 });
		linked.updateResult(result("a\nb"));
		const line = linked.render(90)[1];
		assert.ok(line.includes(pathToFileURL(join(paths.cwd, "中文-一.txt")).href), "file path should emit OSC 8 hyperlink");
		assert.ok(line.includes(theme.fg("accent", ":1-2")), "read line range should use accent color");

		const globSearch = toolRow("grep", { path: "src/**/*.ts", pattern: "foo" });
		globSearch.updateResult(result("src/a.ts:1:foo"));
		assert.ok(!globSearch.render(90)[1].includes("\x1b]8;;"), "glob paths must not emit file:// hyperlinks");
	} finally {
		tui.setCapabilities(caps);
	}
});

test("FFF search results use the compact layout with the original expanded renderers", async () => {
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	let source = "npm:@ff-labs/pi-fff@0.11.0";
	runtime.getAllTools = () => ["ffgrep", "fffind", "grep", "find"].map((name) => ({ name, sourceInfo: { source } }));
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	assert.deepEqual(loaded.errors, []);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const base = {
		renderCall: () => new tui.Text("FFF search", 0, 0),
		renderResult: (value) => new tui.Text(value.content[0].text, 0, 0),
	};
	const contextOutput = "src/file.ts\n 13- preceding context\n 14: needle\n 15- following context";
	const found = result(contextOutput + '\n\n[Continue with cursor="fff_c1"]', { details: { totalMatched: 1 } });
	const cases = [
		["ffgrep", "ffgrep  ", found, "1 match · more"],
		["ffgrep", "ffgrep  ", result("No matches found\n\n[Invalid regex: bad bracket, used literal match]", { details: { totalMatched: 0 } }), "no matches · literal fallback"],
		["fffind", "fffind  ", result("No files found matching pattern"), "no files"],
		["fffind", "fffind  ", result('src/file.ts\n\n[2 more matches available. cursor="1" to continue]', { details: { totalMatched: 3 } }), "3 files · more"],
		["grep", "grep    ", result(contextOutput, { details: { totalMatched: 1 } }), "1 match"],
	];
	for (const [name, label, value, summary] of cases) {
		const args = { pattern: "needle", path: "src" };
		const row = toolRow(name, args, { definition: renderer(name, () => base) });
		row.updateResult(value);
		assert.deepEqual(plain(row.render(100)), [`● ${label}  "needle"  src  · ${summary}`]);
		assert.ok(!row.render(100).some((line) => line.includes(theme.getBgAnsi("toolSuccessBg"))));
		row.setExpanded(true);
		const reference = toolRow(name, args, { definition: base });
		reference.updateResult(value);
		reference.setExpanded(true);
		assert.deepEqual(row.render(100), reference.render(100));
	}

	const error = toolRow("ffgrep", { pattern: "needle" }, { definition: renderer("ffgrep", () => base) });
	error.updateResult(result("无法访问指定路径", { isError: true }));
	assert.match(plain(error.render(80))[1], /无法访问指定路径/);
	source = "npm:some-other-search-package";
	assert.equal(renderer("ffgrep", () => base), base);
	assert.equal(renderer("find", () => base), base);
});

test("pi-web-access and builtin tool_search use transparent compact rows while preserving curator hints and expanded views", async () => {
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	let webSource = "npm:pi-web-access@0.48.0";
	runtime.getAllTools = () => [
		{ name: "web_search", sourceInfo: { source: webSource } },
		{ name: "fetch_content", sourceInfo: { source: webSource } },
		{ name: "get_search_content", sourceInfo: { source: webSource } },
		{ name: "source_check", sourceInfo: { source: webSource } },
		{ name: "tool_search", sourceInfo: { path: "builtin:tool-search" } },
	];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	assert.deepEqual(loaded.errors, []);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const base = {
		renderCall: () => new tui.Text("WEB CALL", 0, 0),
		renderResult: (value) => new tui.Text(value.content[0].text, 0, 0),
	};

	const ws = toolRow("web_search", { queries: ["Pi themes", "Pi TUI", "Pi extensions"] }, { definition: renderer("web_search", () => base) });
	ws.markExecutionStarted();
	ws.updateResult(result("waiting", { details: { phase: "curating", curatorUrl: "http://127.0.0.1:4321", shortcut: "ctrl+shift+w" } }), true);
	const curating = plain(ws.render(100));
	assert.match(curating[0], /^· web       "Pi themes" \+2  · awaiting approval/);
	assert.match(curating[1], /http:\/\/127\.0\.0\.1:4321.*ctrl\+shift\+w reopen/);

	const wsDone = result("Full web search results", { details: { queryCount: 3, successfulQueries: 3, totalResults: 14, summary: { text: "ok" } }, durationMs: 1800 });
	ws.updateResult(wsDone);
	assert.deepEqual(plain(ws.render(100)), ['● web       "Pi themes" +2  · 3/3 queries · 14 sources · summarized · 1.8s']);
	assert.ok(!ws.render(100).some((line) => line.includes(theme.getBgAnsi("toolSuccessBg"))));
	ws.setExpanded(true);
	const wsRef = toolRow("web_search", { queries: ["Pi themes", "Pi TUI", "Pi extensions"] }, { definition: base });
	wsRef.updateResult(wsDone);
	wsRef.setExpanded(true);
	assert.deepEqual(ws.render(100), wsRef.render(100));

	const fetchRow = toolRow("fetch_content", { url: "https://www.github.com/earendil-works/pi" }, { definition: renderer("fetch_content", () => base) });
	fetchRow.updateResult(result("page", { details: { urlCount: 1, totalChars: 12400, imageCount: 2, truncated: true }, durationMs: 900 }));
	assert.deepEqual(plain(fetchRow.render(100)), ["● fetch     github.com/earendil-works/pi  · 12.4k chars · 2 imgs · truncated · 900ms"]);

	const getRow = toolRow("get_search_content", { responseId: "abc123456", findText: "renderShell" }, { definition: renderer("get_search_content", () => base) });
	getRow.updateResult(result("matched", { details: { matchCount: 4, returnedMatches: 4 } }));
	assert.deepEqual(plain(getRow.render(100)), ['● web_read  "renderShell"  · 4 matches']);

	// source_check and tool_search do not supply custom renderCall/renderResult on base
	const toolSearchRow = toolRow("tool_search", { query: "calendar" }, { definition: renderer("tool_search", () => ({ name: "tool_search" })) });
	toolSearchRow.updateResult(result("Loaded 2 tools", { details: { loaded: ["gcal_list", "gcal_create"] }, durationMs: 3 }));
	assert.deepEqual(plain(toolSearchRow.render(100)), ['● tools     "calendar"  · loaded 2 · 3ms']);
	toolSearchRow.setExpanded(true);
	assert.match(plain(toolSearchRow.render(100)).join("\n"), /Loaded 2 tools/);

	const sourceCheckRow = toolRow("source_check", { claim: "Pi uses OKHSL" }, { definition: renderer("source_check", () => ({ name: "source_check" })) });
	sourceCheckRow.updateResult(result("Evidence passage"));
	assert.deepEqual(plain(sourceCheckRow.render(100)), ['● verify    "Pi uses OKHSL"  · verified']);

	webSource = "npm:other-web-package";
	assert.equal(renderer("web_search", () => base), base);
});

test("animates waiting and running rows with breathing dot, live elapsed time, and clean stop", async () => {
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const frames = [];
	const rawLines = [];
	let renders = 0;
	let row;
	const ui = {
		requestRender() {
			renders++;
			const lines = row.render(90);
			rawLines.push(lines[1]);
			frames.push(plain(lines)[0]);
		},
	};
	row = toolRow("bash", { command: "sleep 1" }, { ui, id: "anim-bash" });
	const initial = row.render(90);
	frames.push(plain(initial)[0]);
	rawLines.push(initial[1]);
	assert.equal(frames[0], "· bash      sleep 1  · waiting");

	// Waiting uses gentle 200ms breathing dots (· -> • -> ● -> •) without width jitter
	await sleep(680);
	assert.ok(renders >= 3, `expected >= 3 animation ticks, got ${renders}`);
	assert.ok(frames.some((line) => line.startsWith("• bash")), frames.join("\n"));
	assert.ok(frames.some((line) => line.startsWith("● bash")), frames.join("\n"));
	const widths = new Set(rawLines.map((line) => tui.visibleWidth(line)));
	assert.equal(widths.size, 1, "waiting animation must not shift line width");

	// Verify live elapsed seconds appear after 1s while waiting, then reset and keep unified pulse dots in accent color across waiting & running
	const realNow = Date.now;
	let offset = 1500;
	Date.now = () => realNow() + offset;
	try {
		row.invalidate();
		const waitingRaw = row.render(90)[1];
		assert.match(plain([waitingRaw])[0], /waiting · 2s$/);
		assert.ok(waitingRaw.includes(theme.fg("accent", "waiting")), "waiting state should use unified accent color");
		row.markExecutionStarted();
		const runningRaw = row.render(90)[1];
		const runningLine = plain([runningRaw])[0];
		assert.match(runningLine, /^[·•●] bash/);
		assert.match(runningLine, /running$/);
		assert.ok(runningRaw.includes(theme.fg("accent", "running")), "running state should keep unified accent color");
		offset += 3100;
		row.updateResult(result("仍在运行"), true);
		const liveRaw = row.render(90);
		const live = plain(liveRaw);
		assert.match(live[0], /running · 1 line · 3s$/);
		assert.ok(liveRaw[1].includes(theme.fg("accent", "running")), "partial result running state should keep unified accent color");
		assert.equal(live[1], "└─ 仍在运行");
	} finally {
		Date.now = realNow;
	}

	// Expanding pauses our collapsed animation ticks; collapsing resumes them
	row.setExpanded(true);
	const rendersWhileExpanded = renders;
	await sleep(300);
	assert.equal(renders, rendersWhileExpanded, "collapsed animation must pause while expanded");
	row.setExpanded(false);
	row.render(90);
	await sleep(300);
	assert.ok(renders > rendersWhileExpanded, "collapsed animation must resume after collapsing partial row");

	// Settling stops the animation completely
	row.updateResult(result("完成输出", { durationMs: 420 }));
	assert.deepEqual(plain(row.render(90)), ["● bash      sleep 1  · 1 line · 420ms"]);
	const rendersAfterSettle = renders;
	await sleep(300);
	assert.equal(renders, rendersAfterSettle, "animation must stop after settling");

	// Detached/unrendered rows automatically stop ticking instead of leaking intervals
	let detachedTicks = 0;
	const detached = toolRow("read", { path: "中文-一.txt" }, { ui: { requestRender() { detachedTicks++; } }, id: "anim-detached" });
	detached.render(90);
	await sleep(700);
	const afterAutoStop = detachedTicks;
	assert.ok(afterAutoStop >= 1 && afterAutoStop <= 3, `expected auto-stop within 2-3 ticks, got ${afterAutoStop}`);
	await sleep(300);
	assert.equal(detachedTicks, afterAutoStop, "unrendered row must stop ticking automatically");
});

test("keeps the tool name, error color and real failure at narrow Unicode widths", () => {
	const row = toolRow("powershell", { command: "Write-Output " + "宽路径 👩‍💻 é ".repeat(500) });
	row.updateResult(result("\x1b[32m缺失文件或权限失败\x1b[0m\nstack trace", { isError: true }));
	const full = row.render(120).join("\n");
	assert.ok(full.includes(theme.fg("error", "●")), "error row should show red dot");
	assert.ok(full.includes(theme.fg("error", "缺失文件或权限失败")));
	assert.ok(!full.includes("\x1b[32m"), "foreign ANSI formatting reached the compact view");
	for (const width of [14, 21, 38, 70]) {
		const lines = row.render(width);
		assert.equal(plain(lines).length, 2);
		assert.match(plain(lines)[0], /^● pwsh/);
		assert.match(plain(lines)[1], /缺失/);
		assert.ok(lines.every((line) => tui.visibleWidth(line) <= width));
	}
});

test("retains the native truncation notice when a read has no preview content", async () => {
	const path = join(paths.cwd, "long-line.txt");
	await writeFile(path, "x".repeat(55 * 1024));
	const outcome = await session.getToolDefinition("read").execute("long-line", { path }, undefined, undefined,
		session.extensionRunner.createToolContext("long-line"));
	assert.equal(outcome.details.truncation.firstLineExceedsLimit, true);
	const row = toolRow("read", { path });
	row.updateResult(outcome);
	assert.match(plain(row.render(90))[1], /Line 1 is .*truncated/);
	row.setExpanded(true);
	assert.match(plain(row.render(90)).join("\n"), /First line exceeds/);
});

test("keeps a full-output link, truncation and shell failures across current and saved results", () => {
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	try {
		const fullOutputPath = join(paths.cwd, "完整输出.log");
		const row = toolRow("bash", { command: "fixture command" });
		row.updateResult(result("line one\n\n最新输出", { details: { truncation: { truncated: true }, fullOutputPath } }), true);
		const url = pathToFileURL(fullOutputPath).href;
		for (const width of [36, 100]) {
			const line = row.render(width).find((line) => line.includes("最新输出"));
			assert.match(tui.stripTerminalSequences(line), /truncated/);
			assert.ok(line.includes(url));
			assert.ok(tui.visibleWidth(line) <= width);
		}
		row.updateResult(result("原始错误\n\n[Showing lines 2-10 of 10. Full output: " + fullOutputPath + "]\n\nCommand exited with code 7", { isError: true }));
		const raw = row.render(170).join("\n");
		assert.ok(raw.includes(url));
		assert.match(tui.stripTerminalSequences(raw), /exit 7/);
		assert.match(tui.stripTerminalSequences(raw), /└─ 原始错误.*truncated/);
		assert.ok(!tui.stripTerminalSequences(raw).includes("Command exited with code 7"), "exit code must not be duplicated in detail line");
		row.updateResult(result("tail output", { details: { fullOutputError: "Access denied" } }));
		assert.match(plain(row.render(100))[1], /save failed Access denied/);
	} finally { tui.setCapabilities(caps); }
});

test("the actual truncated Bash output file is available from the compact view", async (t) => {
	const ctx = session.extensionRunner.createToolContext("long-output");
	const command = "printf 'head of fixture\\n'; for i in {1..2010}; do printf 'output-%04d\\n' \"$i\"; done";
	const outcome = await session.getToolDefinition("bash").execute("long-output", { command }, undefined, undefined, ctx);
	const fullOutputPath = outcome.details?.fullOutputPath;
	assert.ok(fullOutputPath);
	t.after(() => rm(fullOutputPath, { force: true }));
	const full = await readFile(fullOutputPath, "utf8");
	assert.match(full, /^head of fixture/);
	assert.match(full, /output-2010/);
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	try {
		const row = toolRow("bash", { command });
		row.updateResult(outcome);
		const line = row.render(110).find((line) => line.includes("output-2010"));
		assert.ok(line.includes(pathToFileURL(fullOutputPath).href));
		assert.match(tui.stripTerminalSequences(line), /truncated · full/);
	} finally { tui.setCapabilities(caps); }
});

test("expanded frames match Pi's native result and call pixel-for-pixel while surviving repeated toggles", () => {
	const cases = {
		read: [{ path: "code.txt", offset: 3, limit: 20 }, result("中文完整内容\nlast line")],
		bash: [{ command: "echo test\nprintf test" }, result("line 1\nline 2", { durationMs: 450 })],
		powershell: [{ command: "Write-Output test" }, result("first\nlast", { durationMs: 450 })],
		edit: [{ path: "中文-一.txt", edits: [{ oldText: "old", newText: "new" }] }, result("Successfully replaced 1 block", { details: { diff: "- 1 old\n+ 1 new", firstChangedLine: 1 } })],
		write: [{ path: "code.txt", content: Array.from({ length: 22 }, (_, i) => "Line " + i).join("\n") }, result("Successfully wrote")],
		grep: [{ path: ".", pattern: "target" }, result("file.txt:2:target\nfile.txt:9:target")],
		find: [{ path: ".", pattern: "*.txt" }, result("code.txt\n中文-一.txt")],
		ls: [{ path: "." }, result("code.txt\n中文-一.txt")],
	};
	for (const [name, [args, outcome]] of Object.entries(cases)) {
		const base = toolRow(name, args, { definition: native(name) });
		const row = toolRow(name, args);
		for (const component of [base, row]) component.updateResult(outcome);
		base.setExpanded(true);
		for (let i = 0; i < 3; i++) {
			assert.equal(plain(row.render(92)).length, 1, name + " collapsed should be 1 crisp line");
			row.setExpanded(true);
			assert.deepEqual(row.render(92), base.render(92), name + " expanded must match native Pi");
			row.setExpanded(false);
		}
	}
});

test("codemode collapses clean runs to one breakdown line and surfaces nested or script failures on a branch line", () => {
	const args = { code: Array.from({ length: 20 }, (_, i) => `text("SCRIPT-${i}");`).join("\n") };
	const row = toolRow("codemode", args);
	const cleanOutcome = {
		content: [
			{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" },
			{ type: "text", text: "ok" },
		],
		details: {
			calls: [
				{ name: "read", args: "{}", status: "ok" },
				{ name: "read", args: "{}", status: "ok" },
				{ name: "ls", args: "{}", status: "ok" },
				{ name: "bash", args: "{}", status: "ok" },
			],
		},
		durationMs: 140,
	};
	row.markExecutionStarted();
	row.updateResult({ content: [], details: { calls: [{ name: "read", args: "{}", status: "running" }] } }, true);
	assert.deepEqual(plain(row.render(80)), ["· codemode  read  · 1 call · running read"]);

	row.updateResult({ content: [], details: { calls: [{ name: "read", args: '{"path":"src/app.ts"}', status: "running" }] } }, true);
	assert.deepEqual(plain(row.render(80)), ["· codemode  read  · 1 call · running read", "└─ read  src/app.ts"]);

	row.updateResult(cleanOutcome);
	assert.deepEqual(plain(row.render(80)), ["● codemode  read×2, ls, bash  · 4 calls · 140ms"]);

	const errorOutcome = {
		content: [
			{ type: "text", text: "Script completed\nWall time 0.2 seconds\nOutput:\n" },
			{ type: "text", text: "SCRIPT-OUTPUT\n".repeat(20) },
		],
		details: { calls: [{ name: "read", args: '{"path":"missing.txt"}', status: "error", error: "ENOENT: missing.txt" }] },
		durationMs: 200,
	};
	row.setExpanded(true);
	row.setExpanded(false);
	row.updateResult(errorOutcome);
	const compactErr = ["● codemode  read  · 1 call · 1 failed · 200ms", "└─ read ENOENT: missing.txt"];
	assert.deepEqual(plain(row.render(80)), compactErr);
	assert.ok(row.render(80)[1].includes(theme.fg("error", "●")), "nested codemode error should show red dot");
	assert.equal(plain(row.render(14)).length, 2);
	assert.ok(row.render(14).every((line) => tui.visibleWidth(line) <= 14));

	row.setExpanded(true);
	const reference = toolRow("codemode", args, { definition: native("codemode") });
	reference.updateResult(errorOutcome);
	reference.setExpanded(true);
	assert.deepEqual(row.render(80), reference.render(80));
	assert.match(plain(row.render(80)).join("\n"), /SCRIPT-19[\s\S]*missing.txt[\s\S]*SCRIPT-OUTPUT/);
	row.setExpanded(false);
	assert.deepEqual(plain(row.render(80)), compactErr);

	row.updateResult({ ...errorOutcome, isError: true, details: { calls: [] }, content: [{ type: "text", text: "Earlier output" },
		{ type: "text", text: "Script error:\nTypeError: missing value\nstack trace" }] });
	assert.deepEqual(plain(row.render(80)), ["● codemode  script  · script failed · 200ms", "└─ TypeError: missing value"]);
	assert.ok(row.render(80)[1].includes(theme.fg("error", "●")), "script failure should show red dot");
});

test("Pi keeps the image renderer and model-compatibility notice", () => {
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, images: "kitty" });
	try {
		const row = toolRow("read", { path: "probe.png" }, { showImages: true });
		const outcome = result("Read image file [image/png]", {
			content: [{ type: "image", mimeType: "image/png", data: png }],
			details: { imageUnsupportedByModel: "fixture text-only model" },
		});
		row.updateResult(outcome);
		assert.match(plain(row.render(100))[0], /image image\/png/);
		assert.match(plain(row.render(100))[1], /model does not support images/);
		assert.ok(row.render(100).some((line) => line.includes("\x1b_G")));
		row.setExpanded(true);
		assert.ok(row.render(100).some((line) => line.includes("\x1b_G")));
		assert.match(plain(row.render(100)).join("\n"), /fixture text-only model does not support images/);
	} finally { tui.setCapabilities(caps); }
});

test("native fullscreen hit testing opens adjacent calls independently and follows later updates per Pi", (t) => {
	const terminal = { columns: 90, rows: 24, isTTY: true, write() {}, onData: () => () => {}, setRawMode() {},
		getColorMode: () => "truecolor", start() {}, stop() {}, showCursor() {}, hideCursor() {} };
	const renderer = createInteractiveTui({ tuiMode: "fullscreen", showHardwareCursor: false, terminal, logDirectory: paths.cwd });
	renderer.altScreenActive = true;
	renderer.requestRender = () => { renderer.contentChanged = true; };
	t.after(() => renderer.stop());
	const doc = new tui.Container();
	doc.addChild(new tui.Text(Array.from({ length: 40 }, (_, i) => "earlier transcript " + i).join("\n"), 0, 0));
	const a = toolRow("read", { path: "相邻-一.txt" }, { ui: renderer, id: "a" });
	const b = toolRow("read", { path: "相邻-二.txt" }, { ui: renderer, id: "b" });
	const c = toolRow("bash", { command: "fixture live command" }, { ui: renderer, id: "c" });
	a.updateResult(result("first A\nfull-result-A"));
	b.updateResult(result("first B\nfull-result-B"));
	c.markExecutionStarted();
	c.updateResult(result("流式第一行"), true);
	for (const row of [a, b, c]) doc.addChild(row);
	const view = createChatViewport({ document: doc, pendingMessages: new tui.Container(), status: new tui.Container(),
		editor: new tui.Text("editor", 0, 0), footer: new tui.Container(), scrollbar: "always" });
	renderer.setLayoutRoot(view.root);
	const frame = () => {
		renderer.contentChanged = true;
		renderer.doRender();
		return renderer.getScreenLines().map(tui.stripTerminalSequences);
	};
	const click = (label) => {
		const lines = frame();
		const y = lines.findIndex((line) => line.includes(label)) + 1;
		assert.ok(y, label + " missing\n" + lines.join("\n"));
		renderer.handleViewportInput("\x1b[<0;3;" + y + "M");
		renderer.handleViewportInput("\x1b[<0;3;" + y + "m");
		return frame().join("\n");
	};
	assert.match(click("相邻-一.txt"), /full-result-A/);
	assert.equal(a.expanded, true);
	assert.equal(b.expanded, false);
	assert.match(click("相邻-二.txt"), /full-result-B/);
	assert.equal(b.expanded, true);
	click("相邻-二.txt");
	assert.equal(b.expanded, false);
	assert.match(click("fixture live command"), /流式第一行/);
	assert.equal(c.expanded, true);
	c.updateResult(result("流式第一行\n流式第二行"), true);
	assert.match(frame().join("\n"), /流式第二行/);
	click("fixture live command");
	assert.equal(c.expanded, false);
	c.updateResult(result("流式第一行\n流式最终输出", { durationMs: 320 }));
	assert.match(frame().join("\n"), /● bash      fixture live command  · 2 lines · 320ms/);
	assert.equal(c.expanded, false);

	renderer.handleViewportInput("\x1b[1;5H");
	frame();
	assert.equal(view.transcript.isFollowingEnd, false);
	for (let i = 0; i < 24; i++) doc.addChild(new tui.Text("later output " + i, 0, 0));
	assert.match(frame().join("\n"), /earlier transcript 0/);
	renderer.handleViewportInput("\x1b[1;5F");
	assert.match(frame().join("\n"), /later output 23/);
	assert.equal(view.transcript.isFollowingEnd, true);
});

test("priority-based metric trimming preserves critical errors, truncation, and diff stats on narrow widths", async () => {
	const editRow = toolRow("edit", {
		path: "src/components/editor-panel.ts",
		edits: [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }, { oldText: "e", newText: "f" }],
	});
	editRow.updateResult(result("ok", {
		details: { diff: "+ 1 a\n+ 2 b\n+ 3 c\n- 1 x\n- 2 y" },
		durationMs: 18,
	}));
	assert.deepEqual(plain(editRow.render(100)), ["● edit      src/components/editor-panel.ts  · +3 · −2 · 3 edits · 18ms"]);
	const narrowEdit = editRow.render(38);
	const narrowEditPlain = plain(narrowEdit)[0];
	assert.match(narrowEditPlain, /\+3 · −2/);
	assert.ok(!narrowEditPlain.includes("18ms"), "duration should drop before diff counts on narrow width");
	assert.ok(narrowEdit.every((line) => tui.visibleWidth(line) <= 38));

	const bashRow = toolRow("bash", { command: "npm --prefix pi-tool-ui test" });
	bashRow.updateResult(result("boom\n\nCommand exited with code 7", { isError: true, durationMs: 12400 }));
	const narrowBash = bashRow.render(32);
	assert.match(plain(narrowBash)[0], /exit 7/);
	assert.ok(!plain(narrowBash)[0].includes("12.4s"), "duration should drop before exit code on narrow width");
	assert.ok(narrowBash.every((line) => tui.visibleWidth(line) <= 32));

	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [{ name: "ffgrep", sourceInfo: { source: "npm:@ff-labs/pi-fff@0.11.0" } }];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const base = {
		renderCall: () => new tui.Text("FFF", 0, 0),
		renderResult: (value) => new tui.Text(value.content[0].text, 0, 0),
	};
	const fffRow = toolRow("ffgrep", { pattern: "needle", path: "src/components", cursor: "c2" }, { definition: renderer("ffgrep", () => base) });
	fffRow.updateResult(result('[0 exact matches. Maybe you meant this?]\nsrc/a.ts:1:needl\n\n[Continue with cursor="c3"]', {
		details: { totalMatched: 12, truncated: true },
		durationMs: 125,
	}));
	assert.match(plain(fffRow.render(120))[0], /12 matches · next page · fuzzy · more · truncated · 125ms/);
	const narrowFff = fffRow.render(50);
	const narrowFffPlain = plain(narrowFff)[0];
	assert.match(narrowFffPlain, /fuzzy/);
	assert.match(narrowFffPlain, /truncated/);
	assert.ok(!narrowFffPlain.includes("125ms"), "duration should drop before warning badges");
	assert.ok(narrowFff.every((line) => tui.visibleWidth(line) <= 50));
});

test("HTML export expanded rendering retains write file content and codemode script source", async () => {
	const { createToolHtmlRenderer } = await importPi("core/export-html/tool-renderer.js");
	const htmlRenderer = createToolHtmlRenderer({
		getToolRenderers: (name) => decorate(name),
		theme,
		cwd: paths.cwd,
		width: 100,
	});

	const writeArgs = {
		path: "exported.txt",
		content: Array.from({ length: 20 }, (_, i) => `EXPORTED-LINE-${i}`).join("\n"),
	};
	htmlRenderer.renderCall("write-export", "write", writeArgs);
	const writeHtml = htmlRenderer.renderResult("write-export", "write", [{ type: "text", text: "Successfully wrote" }], undefined, false);
	assert.ok(writeHtml?.expanded, "write HTML export should produce expanded output");
	assert.match(writeHtml.expanded, /EXPORTED-LINE-19/, "write HTML export expanded view must include full written file content");
	assert.ok(writeHtml.collapsed && writeHtml.collapsed !== writeHtml.expanded, "write HTML export should preserve collapsed summary");

	const codemodeArgs = {
		code: Array.from({ length: 16 }, (_, i) => `text("EXPORT-SCRIPT-${i}");`).join("\n"),
	};
	htmlRenderer.renderCall("cm-export", "codemode", codemodeArgs);
	const cmHtml = htmlRenderer.renderResult(
		"cm-export",
		"codemode",
		[
			{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\n" },
			{ type: "text", text: "EXPORT-OUTPUT" },
		],
		{ calls: [{ name: "read", args: '{"path":"a.txt"}', status: "ok" }] },
		false,
	);
	assert.ok(cmHtml?.expanded, "codemode HTML export should produce expanded output");
	assert.match(cmHtml.expanded, /EXPORT-SCRIPT-15/, "codemode HTML export expanded view must include full script source");
	assert.match(cmHtml.expanded, /EXPORT-OUTPUT/);
});

test("surfaces partial failures, curator-fallback details, codemode cost/images/cancelled, and fallback error color", async () => {
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [
		{ name: "web_search", sourceInfo: { source: "npm:pi-web-access@0.48.0" } },
		{ name: "fetch_content", sourceInfo: { source: "npm:pi-web-access@0.48.0" } },
		{ name: "get_search_content", sourceInfo: { source: "npm:pi-web-access@0.48.0" } },
		{ name: "tool_search", sourceInfo: { path: "builtin:tool-search" } },
	];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const base = {
		renderCall: () => new tui.Text("WEB", 0, 0),
		renderResult: (value) => new tui.Text(value.content[0].text, 0, 0),
	};

	// fetch_content all-failed (0/3) -> red dot, partial (1/3) -> warning dot
	const fetchAllFail = toolRow("fetch_content", { urls: ["https://a.test", "https://b.test", "https://c.test"] }, { definition: renderer("fetch_content", () => base) });
	fetchAllFail.updateResult(result("failed", { details: { urlCount: 3, successful: 0 } }));
	const fetchAllFailRaw = fetchAllFail.render(100).join("\n");
	assert.match(plain(fetchAllFail.render(100))[0], /^● fetch     .* 0\/3 pages$/);
	assert.ok(fetchAllFailRaw.includes(theme.fg("error", "●")));
	assert.ok(fetchAllFailRaw.includes(theme.fg("error", "0/3 pages")));

	const fetchPartial = toolRow("fetch_content", { urls: ["https://a.test", "https://b.test", "https://c.test"] }, { definition: renderer("fetch_content", () => base) });
	fetchPartial.updateResult(result("partial", { details: { urlCount: 3, successful: 1 } }));
	const fetchPartialRaw = fetchPartial.render(100).join("\n");
	assert.match(plain(fetchPartial.render(100))[0], /^● fetch     .* 1\/3 pages$/);
	assert.ok(fetchPartialRaw.includes(theme.fg("warning", "●")));
	assert.ok(fetchPartialRaw.includes(theme.fg("warning", "1/3 pages")));

	// web_search partial failure + curator-fallback details
	const wsPartial = toolRow("web_search", { queries: ["q1", "q2", "q3"] }, { definition: renderer("web_search", () => base) });
	wsPartial.markExecutionStarted();
	wsPartial.updateResult(result("fallback", {
		details: {
			phase: "curator-fallback",
			curatorUrl: "http://127.0.0.1:4321",
			browserOpenError: "xdg-open failed",
			timeoutSeconds: 30,
		},
	}), true);
	const fallbackLines = plain(wsPartial.render(110));
	assert.match(fallbackLines[0], /awaiting approval/);
	assert.match(fallbackLines[1], /http:\/\/127\.0\.0\.1:4321 \(xdg-open failed\).*auto-submit in 30s/);

	wsPartial.updateResult(result("done", { details: { queryCount: 3, successfulQueries: 1, totalResults: 4 } }));
	const wsPartialRaw = wsPartial.render(100).join("\n");
	assert.match(plain(wsPartial.render(100))[0], /^● web       .* 1\/3 queries · 4 sources$/);
	assert.ok(wsPartialRaw.includes(theme.fg("warning", "●")));
	assert.ok(wsPartialRaw.includes(theme.fg("warning", "1/3 queries")));

	// codemode: error + cancelled coexist, cost & image count, leading blank line in script error
	const cm = toolRow("codemode", { code: "tools.read({});" });
	cm.updateResult({
		content: [
			{ type: "text", text: "Script completed\nWall time 0.4 seconds\nOutput:\n" },
			{ type: "image", mimeType: "image/png", data: png },
		],
		details: {
			calls: [
				{ name: "models.call", args: "{}", status: "ok", cost: 0.025 },
				{ name: "read", args: "{}", status: "error", error: "ENOENT" },
				{ name: "bash", args: "{}", status: "cancelled" },
				{ name: "ls", args: "{}", status: "cancelled" },
			],
		},
		durationMs: 400,
	});
	const cmLine = plain(cm.render(120))[0];
	assert.match(cmLine, /4 calls · 1 failed · 2 cancelled · 1 img · \$0\.03 · 400ms/);

	cm.updateResult({
		isError: true,
		content: [{ type: "text", text: "\n\nReferenceError: boom\nstack" }],
		details: { calls: [] },
	});
	assert.match(plain(cm.render(100))[1], /ReferenceError: boom/);

	// fallbackResultComponent uses error color and strips foreign ANSI
	const tsErr = toolRow("tool_search", { query: "bad" }, { definition: renderer("tool_search", () => ({ name: "tool_search" })) });
	tsErr.updateResult(result("\x1b[32mTool search failed\x1b[0m", { isError: true }));
	tsErr.setExpanded(true);
	const tsErrRaw = tsErr.render(100).join("\n");
	assert.ok(tsErrRaw.includes(theme.fg("error", "Tool search failed")));
	assert.ok(!tsErrRaw.includes("\x1b[32m"));
});

test("preserves critical call arguments, bash error command fallback, SKILL.md badges, and explicit limit counts", async () => {
	// bash switches from displaySummary to raw command when execution fails
	const bashFail = toolRow("bash", { command: "npm --prefix pi-tool-ui test", displaySummary: "Run test suite" });
	bashFail.updateResult(result("AssertionError\n\nCommand exited with code 1", { isError: true }));
	assert.match(plain(bashFail.render(100))[0], /^● bash      npm --prefix pi-tool-ui test  · exit 1$/);
	assert.ok(bashFail.render(100)[1].includes(theme.fg("error", "●")));

	// read SKILL.md renders [skill] badge with clickable file link
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	try {
		const skillPath = join(paths.cwd, "skills", "orca-cli", "SKILL.md");
		const skillRow = toolRow("read", { path: skillPath, offset: 1, limit: 40 });
		skillRow.updateResult(result("a\nb"));
		const skillRaw = skillRow.render(100)[1];
		assert.deepEqual(plain([skillRaw]), ["● read      [skill] orca-cli:1-40  · 2 lines"]);
		assert.ok(skillRaw.includes(pathToFileURL(skillPath).href), "SKILL.md badge must link to the original file");
	} finally {
		tui.setCapabilities(caps);
	}

	// grep glob + explicit matchLimitReached / resultLimitReached / entryLimitReached
	const grepRow = toolRow("grep", { pattern: "foo", path: "src", glob: "*.ts" });
	grepRow.updateResult(result("src/a.ts:1:foo", { details: { matchLimitReached: 100 } }));
	assert.deepEqual(plain(grepRow.render(100)), ['● grep      "foo"  src (*.ts)  · 1 match · limit 100']);

	const findRow = toolRow("find", { pattern: "*.ts", path: "." });
	findRow.updateResult(result("a.ts", { details: { resultLimitReached: 200 } }));
	assert.deepEqual(plain(findRow.render(100)), ['● find      "*.ts"  · 1 file · limit 200']);

	const lsRow = toolRow("ls", { path: "." });
	lsRow.updateResult(result("a.ts", { details: { entryLimitReached: 500 } }));
	assert.deepEqual(plain(lsRow.render(100)), ["● ls        .  · 1 item · limit 500"]);

	// get_search_content offset
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [{ name: "get_search_content", sourceInfo: { source: "npm:pi-web-access@0.48.0" } }];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const gscRow = toolRow("get_search_content", { url: "https://example.com/guide", offset: 4000 }, {
		definition: renderer("get_search_content", () => ({ name: "get_search_content" })),
	});
	gscRow.updateResult(result("chunk", { details: { contentLength: 2000 } }));
	assert.deepEqual(plain(gscRow.render(100)), ["● web_read  example.com/guide @4000  · 2.0k chars"]);

	// Invalid non-string arguments show [invalid arg] in error color
	const badRead = toolRow("read", { path: 12345 });
	badRead.updateResult(result("invalid path", { isError: true }));
	assert.ok(badRead.render(100).join("\n").includes(theme.fg("error", "[invalid arg]")));

	const badBash = toolRow("bash", { command: { bad: true } });
	badBash.updateResult(result("invalid command", { isError: true }));
	assert.ok(badBash.render(100).join("\n").includes(theme.fg("error", "[invalid arg]")));
});

test("shows streaming argument progress, multi-line shell formatting, and Pi 1.7.0 codemode models.* recognition", () => {
	// write streaming args: live line count grows while !argsComplete, then switches to waiting once complete
	const writeRow = toolRow("write", { path: "src/gen.ts", content: "line1\nline2" });
	assert.deepEqual(plain(writeRow.render(90)), ["· write     src/gen.ts  · generating · 2 lines"]);
	writeRow.updateArgs({ path: "src/gen.ts", content: "line1\nline2\nline3\nline4" });
	assert.deepEqual(plain(writeRow.render(90)), ["· write     src/gen.ts  · generating · 4 lines"]);
	writeRow.setArgsComplete();
	assert.deepEqual(plain(writeRow.render(90)), ["· write     src/gen.ts  · waiting"]);

	// edit streaming args: live block count while !argsComplete
	const editRow = toolRow("edit", { path: "src/app.ts", edits: [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }] });
	assert.deepEqual(plain(editRow.render(90)), ["· edit      src/app.ts  · generating · 2 edits"]);

	// codemode streaming args + Pi 1.7.0 models.generateImages() recognition
	const cmRow = toolRow("codemode", { code: "const imgs = await models.generateImages({ prompt: 'cat' });\nconsole.log(imgs.length);\nreturn imgs;" });
	assert.deepEqual(plain(cmRow.render(100)), ["· codemode  models.generateImages  · generating · 3 lines"]);

	// Multi-line shell command shows first line + (+N lines) instead of smearing commands together
	const multiBash = toolRow("bash", { command: "git status\nnpm test\ngit diff --stat" });
	multiBash.updateResult(result("clean", { durationMs: 40 }));
	assert.deepEqual(plain(multiBash.render(90)), ["● bash      git status (+2 lines)  · 1 line · 40ms"]);

	// Multi-line shell with displaySummary keeps summary on success, shows first line + (+1 line) on error
	const multiSummary = toolRow("bash", { command: "git status\nnpm test", displaySummary: "Check and test" });
	multiSummary.updateResult(result("ok"));
	assert.deepEqual(plain(multiSummary.render(90)), ["● bash      Check and test  · 1 line"]);
	multiSummary.updateResult(result("failed\n\nCommand exited with code 2", { isError: true }));
	assert.deepEqual(plain(multiSummary.render(90)), ["● bash      git status (+1 line)  · exit 2", "└─ failed"]);
});

test("highlights single-line shell commands, shows edit firstChangedLine + wide split diff, and styles generic MCP tools", async () => {
	// Shell single-line syntax highlighting: command (text), flags (muted), operators (accent), strings (syntaxVariable), vars (syntaxFunction)
	const shellRow = toolRow("bash", { command: 'git diff --stat | rg "needle" && echo $HOME' });
	shellRow.updateResult(result("ok", { durationMs: 25 }));
	const shellRaw = shellRow.render(100)[1];
	assert.deepEqual(plain([shellRaw]), ['● bash      git diff --stat | rg "needle" && echo $HOME  · 1 line · 25ms']);
	assert.ok(shellRaw.includes(theme.fg("text", "git")), "command name should use text color");
	assert.ok(shellRaw.includes(theme.fg("muted", "--stat")), "flags should use muted color");
	assert.ok(shellRaw.includes(theme.fg("accent", "|")), "pipe operator should use accent color");
	assert.ok(shellRaw.includes(theme.fg("accent", "&&")), "logical operator should use accent color");
	assert.ok(shellRaw.includes(theme.fg("syntaxVariable", '"needle"')), "quoted strings should use syntaxVariable color");
	assert.ok(shellRaw.includes(theme.fg("syntaxFunction", "$HOME")), "env vars should use syntaxFunction color");
	assert.ok(tui.visibleWidth(shellRow.render(44)[1]) <= 44, "highlighted shell line must truncate safely on narrow widths");

	// edit collapsed firstChangedLine + responsive expanded split diff (>=100 cols) with narrow fallback (<100 cols)
	const editArgs = { path: "src/index.ts", edits: [{ oldText: "const interval = 100;", newText: "const interval = 200;" }] };
	const longOld = "const veryLongIdentifierNameForTestingOverflowStacking = 'before-overflow-tail-marker';";
	const longNew = "const veryLongIdentifierNameForTestingOverflowStacking = 'after-overflow-tail-marker';";
	const editOutcome = result("Successfully replaced 2 blocks", {
		details: {
			firstChangedLine: 42,
			diff: [
				" 41 const keep = true;",
				"-42 const interval = 100;",
				"+42 const interval = 200;",
				"    ...",
				`-90 ${longOld}`,
				`+90 ${longNew}`,
			].join("\n"),
		},
		durationMs: 15,
	});
	const editRow = toolRow("edit", editArgs);
	editRow.updateResult(editOutcome);
	const editCollapsedRaw = editRow.render(100)[1];
	assert.deepEqual(plain([editCollapsedRaw]), ["● edit      src/index.ts:42  · +2 · −2 · 15ms"]);
	assert.ok(editCollapsedRaw.includes(theme.fg("accent", ":42")), "edit firstChangedLine should use accent color");

	editRow.setExpanded(true);
	// Narrow width (< 100) falls back pixel-for-pixel to Pi's native unified diff
	const editNative = toolRow("edit", editArgs, { definition: native("edit") });
	editNative.updateResult(editOutcome);
	editNative.setExpanded(true);
	assert.deepEqual(editRow.render(92), editNative.render(92), "edit expanded below 100 cols must match native Pi unified diff");

	// Wide width (>= 100) renders side-by-side split diff with word-level emphasis and non-clipping overflow fallback
	const wideLines = editRow.render(116);
	const widePlain = wideLines.map((line) => tui.stripTerminalSequences(line));
	assert.ok(wideLines.every((line) => tui.visibleWidth(line) <= 116), "every split diff row must fit within width");
	assert.ok(widePlain.some((line) => line.includes("edit src/index.ts:42") && line.includes("+2") && line.includes("−2")), widePlain.join("\n"));
	assert.ok(widePlain.some((line) => line.includes("const interval = 100;") && line.includes("│") && line.includes("const interval = 200;")), widePlain.join("\n"));
	assert.ok(wideLines.join("\n").includes(theme.inverse("100")) && wideLines.join("\n").includes(theme.inverse("200")), "paired line should emphasize changed word");
	assert.ok(widePlain.join("\n").includes("before-overflow-tail-marker") && widePlain.join("\n").includes("after-overflow-tail-marker"), "overflowing lines must stack full-width instead of clipping");

	// Generic no-renderer MCP tool uses transparent compact dot row; custom-rendered MCP tool still passes through by reference
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [
		{ name: "mcp__github__list_issues", sourceInfo: { source: "mcp:github" } },
		{ name: "mcp__custom__widget", sourceInfo: { source: "mcp:custom" } },
	];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	assert.deepEqual(loaded.errors, []);
	const [renderer] = loaded.extensions[0].toolRenderers;

	const mcpRow = toolRow("mcp__github__list_issues", { repo: "pi-tool-ui", state: "open" }, {
		definition: renderer("mcp__github__list_issues", () => ({ name: "mcp__github__list_issues" })),
	});
	mcpRow.updateResult(result("Issue #1\nIssue #2", { durationMs: 310 }));
	const mcpCollapsed = mcpRow.render(100);
	assert.deepEqual(plain(mcpCollapsed), ['● github:list_issues  repo="pi-tool-ui" +1  · 2 lines · 310ms']);
	assert.ok(!mcpCollapsed.join("\n").includes(theme.getBgAnsi("toolSuccessBg")), "generic MCP row should stay transparent when collapsed");
	mcpRow.setExpanded(true);
	assert.match(plain(mcpRow.render(100)).join("\n"), /Issue #1[\s\S]*Issue #2/);

	const customMcpBase = {
		name: "mcp__custom__widget",
		renderCall: () => new tui.Text("CUSTOM MCP", 0, 0),
		renderResult: () => new tui.Text("CUSTOM OUT", 0, 0),
	};
	assert.equal(renderer("mcp__custom__widget", () => customMcpBase), customMcpBase, "custom-rendered MCP tool must pass through by reference");
});

test("split-diff preserves right-side line numbers, similarity alignment, lossless wrapping, context tails, and render caching", async () => {
	// 1. Insertion shifts right-side context line numbers (both via details.patch and details.diff fallback)
	const insertedDiff = [" 1 alpha", "+2 added", " 2 keep", " 3 end"].join("\n");
	const insertedPatch = [
		"--- a.ts",
		"+++ a.ts",
		"@@ -1,3 +1,4 @@",
		" alpha",
		"+added",
		" keep",
		" end",
	].join("\n");
	for (const details of [{ diff: insertedDiff, patch: insertedPatch, firstChangedLine: 2 }, { diff: insertedDiff, firstChangedLine: 2 }]) {
		const row = toolRow("edit", { path: "a.ts", edits: [{ oldText: "alpha", newText: "alpha\nadded" }] });
		row.updateResult(result("ok", { details }));
		row.setExpanded(true);
		const lines = plain(row.render(110));
		const keepLine = lines.find((line) => line.includes("keep"));
		const endLine = lines.find((line) => line.includes("end"));
		assert.match(keepLine ?? "", /^2\s+keep\s+│\s+3\s+keep$/, details.patch ? "patch keep line numbers" : "diff fallback keep line numbers");
		assert.match(endLine ?? "", /^3\s+end\s+│\s+4\s+end$/, details.patch ? "patch end line numbers" : "diff fallback end line numbers");
	}

	// 2. Leading insertion inside a hunk aligns similar lines instead of pairing old[0] with inserted log()
	const alignDiff = [
		" 1 start();",
		"-2 setColor(old);",
		"-3 size(old);",
		"+2 log();",
		"+3 setColor(new);",
		"+4 size(new);",
		" 4 done();",
	].join("\n");
	const alignRow = toolRow("edit", { path: "paint.ts", edits: [{ oldText: "setColor(old);\nsize(old);", newText: "log();\nsetColor(new);\nsize(new);" }] });
	alignRow.updateResult(result("ok", { details: { diff: alignDiff, firstChangedLine: 2 } }));
	alignRow.setExpanded(true);
	const alignRaw = alignRow.render(116);
	const alignPlain = alignRaw.map((l) => tui.stripTerminalSequences(l));
	assert.ok(alignPlain.some((l) => !l.includes("setColor(old)") && l.includes("│") && l.includes("+ log();")), alignPlain.join("\n"));
	assert.ok(alignPlain.some((l) => l.includes("setColor(old);") && l.includes("│") && l.includes("setColor(new);")), alignPlain.join("\n"));
	assert.ok(alignPlain.some((l) => l.includes("size(old);") && l.includes("│") && l.includes("size(new);")), alignPlain.join("\n"));
	assert.ok(alignPlain.some((l) => /\b4\s+done\(\);.*│.*\b5\s+done\(\);/.test(l)), alignPlain.join("\n"));
	assert.ok(alignRaw.join("\n").includes(theme.inverse("old")) && alignRaw.join("\n").includes(theme.inverse("new")));

	// 3. Lossless wrapping of 265-char ASCII line and long context line tail preservation
	const ascii265 = "abcdefghijklmnopqrstuvwxyz".repeat(12).slice(0, 265);
	const longContext = "const contextPrefix = " + "'x'".repeat(22) + " + 'CONTEXT-TAIL-MARKER';";
	const wrapDiff = [` 1 ${longContext}`, `-2 ${ascii265}`, `+2 ${ascii265}Z`].join("\n");
	const wrapRow = toolRow("edit", { path: "wide.ts", edits: [{ oldText: ascii265, newText: ascii265 + "Z" }] });
	wrapRow.updateResult(result("ok", { details: { diff: wrapDiff, firstChangedLine: 2 } }));
	wrapRow.setExpanded(true);
	const wrappedRaw = wrapRow.render(100);
	assert.ok(wrappedRaw.every((line) => tui.visibleWidth(line) <= 100), "all wrapped rows must fit within 100 cols");
	const wrappedPlain = wrappedRaw.map((line) => tui.stripTerminalSequences(line));
	assert.ok(wrappedPlain.join("\n").includes("CONTEXT-TAIL-MARKER"), "long context line must wrap instead of clipping tail");
	// Reconstruct removed line content across wrapped rows and verify zero characters lost
	const headerIdx = wrappedPlain.findIndex((l) => l.includes("edit wide.ts"));
	const bodyLines = wrappedPlain.slice(headerIdx + 2, -1);
	const removedStart = bodyLines.findIndex((l) => l.includes("− abcdef"));
	const addedStart = bodyLines.findIndex((l) => l.includes("+ abcdef"));
	assert.ok(removedStart >= 0 && addedStart > removedStart, bodyLines.join("\n"));
	const reconstructed = bodyLines
		.slice(removedStart, addedStart)
		.map((l) => l.slice(l.indexOf("−") >= 0 ? l.indexOf("−") + 2 : bodyLines[removedStart].indexOf("−") + 2).trimEnd())
		.join("");
	assert.equal(reconstructed, ascii265, "wrapped 265-char line must roundtrip with zero dropped characters");

	// 4. Caching avoids recomputing word-level inverse diffs on repeated identical-width renders
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [{ name: "edit", sourceInfo: { path: "builtin:edit" } }];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const base = {
		renderCall: () => new tui.Text("EDIT CALL", 0, 0),
		renderResult: () => new tui.Text("EDIT RESULT", 0, 0),
	};
	const decorated = renderer("edit", () => base);
	let inverseCalls = 0;
	const themeProbe = new Proxy(theme, {
		get(target, key) {
			if (key === "inverse") {
				return (s) => {
					inverseCalls++;
					return target.inverse(s);
				};
			}
			return Reflect.get(target, key, target);
		},
	});
	const bigDiff = Array.from({ length: 50 }, (_, i) => `-${i + 1} case ${i} old value`)
		.concat(Array.from({ length: 50 }, (_, i) => `+${i + 1} case ${i} new value`))
		.join("\n");
	const ctx = { cwd: paths.cwd, state: {}, args: { path: "big.ts" }, isPartial: false, expanded: true, isError: false, outputPad: 2, invalidate() {} };
	decorated.renderCall(ctx.args, themeProbe, ctx);
	const expanded = decorated.renderResult(result("ok", { details: { diff: bigDiff, firstChangedLine: 1 } }), { expanded: true, isPartial: false }, themeProbe, ctx);
	expanded.render(120);
	const firstRenderInverseCalls = inverseCalls;
	assert.ok(firstRenderInverseCalls > 0);
	expanded.render(120);
	assert.equal(inverseCalls, firstRenderInverseCalls, "repeated render at same width must hit cache with 0 inverse calls");
	// Resizing reuses precomputed word diffs without recomputing theme.inverse
	expanded.render(132);
	assert.equal(inverseCalls, firstRenderInverseCalls, "resizing wide split diff must reuse prepared word diffs");
	// Non-self edit narrow fallback (<100) preserves native toolSuccessBg box
	const narrowFallback = expanded.render(88);
	const bgAnsi = theme.getBgAnsi("toolSuccessBg");
	if (bgAnsi) {
		assert.ok(narrowFallback.some((line) => line.includes(bgAnsi)), "non-self edit narrow fallback should preserve Box background");
	}
});

test("accurately summarizes shell errors, grep context matches, read whitespace/pagination, web failures, bilingual EN/ZH UI, and shell # fragments", async () => {
	// 1. Shell error extracts real assertion failure and avoids repeating exit status (English default)
	const testFail = toolRow("bash", { command: "npm test" });
	testFail.updateResult(result("Error: Expected 2, received 3\nSee the test log for details\nCommand exited with code 1", { isError: true, durationMs: 25 }));
	assert.deepEqual(plain(testFail.render(100)), [
		"● bash      npm test  · exit 1 · 25ms",
		"└─ Error: Expected 2, received 3",
	]);

	// Timeout and abort surface clearly in header
	const timedOut = toolRow("bash", { command: "sleep 60", timeout: 5 });
	timedOut.updateResult(result("Command timed out after 5s", { isError: true }));
	assert.match(plain(timedOut.render(100))[0], /timeout 5s/);
	const aborted = toolRow("bash", { command: "sleep 60" });
	aborted.updateResult(result("Command aborted", { isError: true }));
	assert.match(plain(aborted.render(100))[0], /aborted/);

	// 2. Built-in grep excludes context lines and -- hunk separators from match count
	const grepCtx = toolRow("grep", { pattern: "needle", context: 1 });
	grepCtx.updateResult(result("sample.md-4- before\nsample.md:5: needle\nsample.md-6- after\n--\nother.md-9- ctx\nother.md:10: needle", { durationMs: 25 }));
	assert.deepEqual(plain(grepCtx.render(100)), ['● grep      "needle"  · 2 matches · 25ms']);

	// 3. read distinguishes whitespace-only files from truly empty files, and strips pagination footers
	const wsRead = toolRow("read", { path: "notes.md" });
	wsRead.updateResult(result("\n\n", { durationMs: 25 }));
	assert.deepEqual(plain(wsRead.render(100)), ["● read      notes.md  · 2 blank lines · 25ms"]);

	const emptyRead = toolRow("read", { path: "empty.md" });
	emptyRead.updateResult(result("", { durationMs: 10 }));
	assert.deepEqual(plain(emptyRead.render(100)), ["● read      empty.md  · empty file · 10ms"]);

	const pagedRead = toolRow("read", { path: "LICENSE", offset: 1, limit: 1 });
	pagedRead.updateResult(result("MIT License\n\n[20 more lines in file. Use offset=2 to continue.]"));
	assert.deepEqual(plain(pagedRead.render(100)), ["● read      LICENSE:1-1  · 1 line · more"]);

	const showingRead = toolRow("read", { path: "big.txt", offset: 1, limit: 2 });
	showingRead.updateResult(result("line 1\nline 2\n\n[Showing lines 1-2 of 40 (50KB limit). Use offset=3 to continue.]"));
	assert.deepEqual(plain(showingRead.render(100)), ["● read      big.txt:1-2  · 2 lines · 40 total"]);

	// 4. fetch_content missing successful count does not falsely report 0/2; failures skip ## Fetched URLs heading
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [
		{ name: "fetch_content", sourceInfo: { source: "npm:pi-web-access@0.48.0" } },
	];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const webBase = {
		renderCall: () => new tui.Text("WEB", 0, 0),
		renderResult: (v) => new tui.Text(v.content[0].text, 0, 0),
	};

	const missingCount = toolRow("fetch_content", { urls: ["https://a.example", "https://b.example"] }, { definition: renderer("fetch_content", () => webBase) });
	missingCount.updateResult(result("done", { details: { urlCount: 2 }, durationMs: 25 }));
	const missingRaw = missingCount.render(100).join("\n");
	assert.deepEqual(plain(missingCount.render(100)), ["● fetch     a.example +1  · 2 pages · 25ms"]);
	assert.ok(missingRaw.includes(theme.fg("success", "●")), "missing successful count should not paint error dot");

	const allFailMd = toolRow("fetch_content", { urls: ["https://a.example", "https://b.example"] }, { definition: renderer("fetch_content", () => webBase) });
	allFailMd.updateResult(result("## Fetched URLs\n\n- https://a.example: Error - HTTP 403 Forbidden\n- https://b.example: Error - Timed out", {
		details: { urlCount: 2, successful: 0 },
		durationMs: 25,
	}));
	assert.deepEqual(plain(allFailMd.render(100)), [
		"● fetch     a.example +1  · 0/2 pages · 25ms",
		"└─ https://a.example: Error - HTTP 403 Forbidden",
	]);

	// 5. Shell syntax highlighting preserves mid-word # fragments (URLs) while dimming real comments
	const urlHashRow = toolRow("bash", { command: "curl https://example.com#section # note" });
	urlHashRow.updateResult(result("ok"));
	const urlHashRaw = urlHashRow.render(100)[1];
	assert.ok(urlHashRaw.includes(theme.fg("toolOutput", "https://example.com#section")), "mid-word # must stay part of token");
	assert.ok(urlHashRaw.includes(theme.fg("dim", "# note")), "token-leading # must still highlight as comment");

	// 6. PI_TOOL_UI_LANG=zh switches to 8-col Chinese action labels & Chinese summaries; PI_TOOL_UI_LABELS=raw keeps English tool aliases
	const prevLang = process.env.PI_TOOL_UI_LANG;
	const prevLabels = process.env.PI_TOOL_UI_LABELS;
	process.env.PI_TOOL_UI_LANG = "zh";
	delete process.env.PI_TOOL_UI_LABELS;
	try {
		const zhFind = toolRow("find", { pattern: "*.ts", path: "." });
		zhFind.updateResult(result("a.ts\nb.ts"));
		assert.deepEqual(plain(zhFind.render(90)), ['● 搜索文件  "*.ts"  · 找到 2 个文件']);

		const zhRead = toolRow("read", { path: "LICENSE", offset: 1, limit: 1 });
		zhRead.updateResult(result("MIT\n\n[20 more lines in file. Use offset=2 to continue.]"));
		assert.deepEqual(plain(zhRead.render(90)), ["● 读取文件  LICENSE:1-1  · 1 行 · 可续读"]);

		const zhFail = toolRow("bash", { command: "npm test" });
		zhFail.updateResult(result("Error: Expected 2, received 3\nSee the test log for details\nCommand exited with code 1", { isError: true, durationMs: 25 }));
		assert.deepEqual(plain(zhFail.render(90)), [
			"● 运行命令  npm test  · 退出 1 · 25ms",
			"└─ Error: Expected 2, received 3",
		]);

		process.env.PI_TOOL_UI_LABELS = "raw";
		const zhRawBash = toolRow("bash", { command: "echo hi" });
		zhRawBash.updateResult(result("hi"));
		assert.deepEqual(plain(zhRawBash.render(90)), ["● bash      echo hi  · 1 行"]);
	} finally {
		if (prevLang === undefined) delete process.env.PI_TOOL_UI_LANG;
		else process.env.PI_TOOL_UI_LANG = prevLang;
		if (prevLabels === undefined) delete process.env.PI_TOOL_UI_LABELS;
		else process.env.PI_TOOL_UI_LABELS = prevLabels;
	}
});

test("regression: split-diff handles -- / ++ lines in unified patches and closes wrapped inverse SGR", async (t) => {
	const inverse = (token) => `\x1b[7m${token}\x1b[27m`;
	t.mock.method(api.Theme.prototype, "inverse", inverse);
	const { generateEditDiff } = await importPi("core/tools/edit-diff.js");

	// 1. Removed "-- " and added "++ " lines inside a unified patch hunk must not infinite-loop or drop content
	const base = "SELECT 1;\n-- old sql comment\nSELECT 2;\n";
	const next = "SELECT 1;\n++ new prefix line\nSELECT 2;\n";
	const editDiff = generateEditDiff("query.sql", base, next, [{ matchIndex: 10, matchLength: 18, newText: "++ new prefix line" }]);
	assert.ok(editDiff.patch.includes("--- old sql comment"), "patch must contain --- line inside hunk");
	assert.ok(editDiff.patch.includes("+++ new prefix line"), "patch must contain +++ line inside hunk");

	const sqlRow = toolRow("edit", { path: "query.sql", edits: [{ oldText: "-- old sql comment", newText: "++ new prefix line" }] });
	sqlRow.updateResult(result("ok", { details: editDiff }));
	sqlRow.setExpanded(true);
	const sqlPlain = plain(sqlRow.render(110));
	assert.ok(sqlPlain.some((line) => line.includes("2 − -- old sql comment") && line.includes("│") && line.includes("2 + ++ new prefix line")), sqlPlain.join("\n"));
	assert.ok(sqlPlain.some((line) => /^3\s+SELECT 2;\s+│\s+3\s+SELECT 2;$/.test(line)), sqlPlain.join("\n"));

	// 2. Wrapped inverse word-diff lines must close inverse/foreground SGR before right padding and margin
	const longOld = 'const payload = "' + "A".repeat(120) + '";';
	const longNew = 'const payload = "' + "B".repeat(120) + '";';
	const wrapRow = toolRow("edit", { path: "wrap.ts" });
	wrapRow.updateResult(result("ok", { details: { diff: `-1 ${longOld}\n+1 ${longNew}`, firstChangedLine: 1 } }));
	wrapRow.setExpanded(true);
	const wrappedLines = wrapRow.render(100);
	assert.ok(wrappedLines.some((line) => line.includes("\x1b[7m")), "expected inverse highlight in wrapped diff");
	for (const line of wrappedLines) {
		const lastOpen = line.lastIndexOf("\x1b[7m");
		if (lastOpen === -1) continue;
		const closedAt = Math.max(line.lastIndexOf("\x1b[27m"), line.lastIndexOf("\x1b[27;39m"), line.lastIndexOf("\x1b[0m"));
		assert.ok(closedAt > lastOpen, `wrapped diff line leaked open inverse SGR: ${JSON.stringify(line)}`);
		assert.ok(tui.visibleWidth(line) <= 100);
	}
});

test("regression: find/grep footers, bash shellExit timeout, normalized tool links, duration/cost rounding, and single-URL fetch failure", async (t) => {
	// 1. Native find limit notice must not inflate file count; empty byte-truncated preview must not count notice
	const nativeFind = api.createFindTool(paths.cwd, {
		operations: {
			exists: async () => true,
			glob: async () => ["a.ts", "b.ts", "c.ts", "d.ts"],
		},
	});
	const findOutcome = await nativeFind.execute("find-limit", { path: ".", pattern: "*.ts", limit: 3 });
	assert.equal(findOutcome.details.resultLimitReached, 3);
	const nativeFindRow = toolRow("find", { path: ".", pattern: "*.ts", limit: 3 });
	nativeFindRow.updateResult(findOutcome);
	assert.deepEqual(plain(nativeFindRow.render(100)), ['● find      "*.ts"  · 3 files · limit 3']);

	const fdFindLimit = toolRow("find", { pattern: "*.ts", limit: 3 });
	fdFindLimit.updateResult(result("a.ts\nb.ts\nc.ts\n\n[3 results limit reached. Use limit=6 for more, or refine pattern]", {
		details: { resultLimitReached: 3 },
	}));
	assert.deepEqual(plain(fdFindLimit.render(100)), ['● find      "*.ts"  · 3 files · limit 3']);

	const findByteEmpty = toolRow("find", { pattern: "*.ts" });
	findByteEmpty.updateResult(result("\n\n[50KB limit reached]", {
		details: { truncation: { truncated: true, content: "", totalLines: 1, outputLines: 0 } },
	}));
	assert.deepEqual(plain(findByteEmpty.render(100)), ['● find      "*.ts"  · no files · truncated']);

	const grepByteEmpty = toolRow("grep", { pattern: "needle" });
	grepByteEmpty.updateResult(result("\n\n[50KB limit reached]", {
		details: { truncation: { truncated: true, content: "", totalLines: 1, outputLines: 0 } },
	}));
	assert.deepEqual(plain(grepByteEmpty.render(100)), ['● grep      "needle"  · no matches · truncated']);

	// 2. Bash timeout with background-process shellExit note keeps concise header metric and surfaces note on branch
	const bgTimeout = toolRow("bash", { command: "sleep 1 & echo hi", timeout: 5 });
	bgTimeout.updateResult(result(
		"hi\n\nCommand timed out after 5 seconds. The shell exited with code 0 after 0.1 seconds, but background processes it started kept writing output until the timeout.",
		{ isError: true },
	));
	const bgLines100 = plain(bgTimeout.render(100));
	assert.equal(bgLines100[0], "● bash      sleep 1 & echo hi · 5s  · timeout 5 seconds");
	assert.match(bgLines100[1] ?? "", /^└─ The shell exited with code 0 after 0\.1 seconds, but background processes/);
	assert.deepEqual(plain(bgTimeout.render(220)), [
		"● bash      sleep 1 & echo hi · 5s  · timeout 5 seconds",
		"└─ The shell exited with code 0 after 0.1 seconds, but background processes it started kept writing output until the timeout.",
	]);

	// High-signal error before background timeout still takes precedence on branch line
	const errBgTimeout = toolRow("bash", { command: "node server.js", timeout: 5 });
	errBgTimeout.updateResult(result(
		"Error: listen EADDRINUSE\n\nCommand timed out after 5 seconds. The shell exited with code 1 after 0.1 seconds, but background processes it started kept writing output until the timeout.",
		{ isError: true },
	));
	assert.deepEqual(plain(errBgTimeout.render(100)), [
		"● bash      node server.js · 5s  · timeout 5 seconds",
		"└─ Error: listen EADDRINUSE",
	]);

	// 3. Normalized OSC 8 links for edit/write/read (tilde, @ prefix, bracketed route) and ..-prefixed filename in cwd
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	t.after(() => tui.setCapabilities(caps));

	const editTilde = toolRow("edit", { path: "~/notes.txt" });
	editTilde.updateResult(result("ok", { details: { diff: "-1 a\n+1 b", firstChangedLine: 1 } }));
	assert.ok(editTilde.render(100).join("\n").includes(pathToFileURL(join(homedir(), "notes.txt")).href), "edit ~/ path must expand home in OSC 8 link");

	const editAt = toolRow("edit", { path: "@src/app.ts" });
	editAt.updateResult(result("ok", { details: { diff: "-1 a\n+1 b", firstChangedLine: 1 } }));
	assert.ok(editAt.render(100).join("\n").includes(pathToFileURL(join(paths.cwd, "src/app.ts")).href), "edit @ path must strip @ in OSC 8 link");

	const bracketRead = toolRow("read", { path: "app/users/[id]/page.tsx" });
	bracketRead.updateResult(result("export default function Page() {}"));
	assert.ok(bracketRead.render(100).join("\n").includes(pathToFileURL(join(paths.cwd, "app/users/[id]/page.tsx")).href), "bracketed route path must keep OSC 8 link");

	const dotDotFile = toolRow("read", { path: join(paths.cwd, "..env") });
	dotDotFile.updateResult(result("KEY=1"));
	assert.deepEqual(plain(dotDotFile.render(100)), ["● read      ..env  · 1 line"]);

	// 4. Duration rounding boundaries and tiny positive codemode cost
	for (const [ms, expected] of [[999.6, "1.0s"], [59_960, "1m0s"], [119_600, "2m0s"]]) {
		const row = toolRow("bash", { command: "echo ok" });
		row.updateResult(result("ok", { durationMs: ms }));
		assert.match(plain(row.render(100))[0], new RegExp(`· ${expected}$`), `durationMs=${ms}`);
	}

	const tinyCost = toolRow("codemode", { code: "models.fast()" });
	tinyCost.updateResult(result("ok", { details: { calls: [{ name: "models.fast", status: "ok", cost: 0.00001 }] } }));
	assert.deepEqual(plain(tinyCost.render(100)), ["● codemode  models.fast  · 1 call · <$0.0001"]);

	// 5. Single-URL fetch_content failure (urlCount: 1, successful: 0) shows error dot and failure reason
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [{ name: "fetch_content", sourceInfo: { source: "npm:pi-web-access@0.48.0" } }];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const webBase = { renderCall: () => new tui.Text("WEB", 0, 0), renderResult: (v) => new tui.Text(v.content[0].text, 0, 0) };
	const singleFetchFail = toolRow("fetch_content", { url: "https://fail.example" }, { definition: renderer("fetch_content", () => webBase) });
	singleFetchFail.updateResult(result("## Fetch Failed\n\n- https://fail.example: HTTP 502 Bad Gateway", {
		details: { urlCount: 1, successful: 0 },
	}));
	const singleFailRaw = singleFetchFail.render(100).join("\n");
	assert.ok(singleFailRaw.includes(theme.fg("error", "●")), "single-URL fetch failure must use error dot");
	assert.deepEqual(plain(singleFetchFail.render(100)), [
		"● fetch     fail.example  · 0/1 pages",
		"└─ https://fail.example: HTTP 502 Bad Gateway",
	]);
});

test("regression: consistent path normalization, space-preserving links, POSIX symlink cwd shortening, and search link rules", async (t) => {
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, hyperlinks: true });
	t.after(() => tui.setCapabilities(caps));

	// 1. Leading/trailing spaces in POSIX filenames keep exact OSC 8 link targets across edit/write/ls/grep/find and wide split-diff header
	if (process.platform !== "win32") {
		const leadSpace = " lead-space.txt";
		const trailSpace = "trail-space.txt ";
		await writeFile(join(paths.cwd, leadSpace), "a\n");
		await writeFile(join(paths.cwd, trailSpace), "b\n");
		for (const file of [leadSpace, trailSpace]) {
			const expectedHref = pathToFileURL(join(paths.cwd, file)).href;
			const editRow = toolRow("edit", { path: file, edits: [{ oldText: "a", newText: "b" }] });
			editRow.updateResult(result("ok", { details: { diff: "-1 a\n+1 b", firstChangedLine: 1 } }));
			assert.ok(editRow.render(100).join("\n").includes(expectedHref), `edit collapsed link for ${JSON.stringify(file)}`);
			editRow.setExpanded(true);
			assert.ok(editRow.render(110).join("\n").includes(expectedHref), `edit wide split-diff link for ${JSON.stringify(file)}`);

			const writeRow = toolRow("write", { path: file, content: "ok" });
			writeRow.updateResult(result("ok"));
			assert.ok(writeRow.render(100).join("\n").includes(expectedHref), `write link for ${JSON.stringify(file)}`);

			const lsRow = toolRow("ls", { path: file });
			lsRow.updateResult(result("a"));
			assert.ok(lsRow.render(100).join("\n").includes(expectedHref), `ls link for ${JSON.stringify(file)}`);
		}
	}

	// 2. Consistent display normalization (@, file://, ././, ~ inside cwd) across non-read tools and wide edit header
	const fileUrlInCwd = pathToFileURL(join(paths.cwd, "sub", "app.ts")).href;
	for (const [arg, expectedDisplay] of [
		["@sub/app.ts", "sub/app.ts"],
		[`@${join(paths.cwd, "sub", "app.ts")}`, "sub/app.ts"],
		[fileUrlInCwd, "sub/app.ts"],
		["././sub/app.ts", "sub/app.ts"],
	]) {
		const editRow = toolRow("edit", { path: arg, edits: [{ oldText: "a", newText: "b" }] });
		editRow.updateResult(result("ok", { details: { diff: "-1 a\n+1 b", firstChangedLine: 1 } }));
		assert.match(plain(editRow.render(100))[0], new RegExp(`^● edit\\s+${expectedDisplay.replace(".", "\\.")}:1\\b`), `edit display for ${arg}`);
		editRow.setExpanded(true);
		assert.ok(plain(editRow.render(110))[0].includes(`edit ${expectedDisplay}:1`), `wide edit header for ${arg}`);

		const writeRow = toolRow("write", { path: arg, content: "x" });
		writeRow.updateResult(result("ok"));
		assert.match(plain(writeRow.render(100))[0], new RegExp(`^● write\\s+${expectedDisplay.replace(".", "\\.")}\\b`), `write display for ${arg}`);
	}

	const homeSubCwd = join(homedir(), "pi-tool-ui-tilde-cwd");
	const tildeInsideCwd = toolRow("edit", { path: "~/pi-tool-ui-tilde-cwd/src/index.ts" }, { cwd: homeSubCwd });
	tildeInsideCwd.updateResult(result("ok", { details: { diff: "-1 a\n+1 b", firstChangedLine: 1 } }));
	assert.deepEqual(plain(tildeInsideCwd.render(100)), ["● edit      src/index.ts:1  · +1 · −1"]);

	// 3. POSIX symlinked cwd and realpath targets shorten to relative paths without altering link targets
	if (process.platform !== "win32") {
		const realDir = join(paths.cwd, "sym-real");
		const linkDir = join(paths.cwd, "sym-link");
		await mkdir(join(realDir, "nested"), { recursive: true });
		await writeFile(join(realDir, "nested", "mod.ts"), "export const x = 1;\n");
		await symlink(realDir, linkDir);

		for (const [cwd, filePath] of [
			[linkDir, join(realDir, "nested", "mod.ts")],
			[realDir, join(linkDir, "nested", "mod.ts")],
			[linkDir, join(realDir, "nested", "not-yet-created.ts")],
		]) {
			const row = toolRow("write", { path: filePath, content: "ok" }, { cwd });
			row.updateResult(result("ok"));
			const rendered = row.render(100);
			const expectedRel = filePath.endsWith("mod.ts") ? "nested/mod.ts" : "nested/not-yet-created.ts";
			assert.deepEqual(plain(rendered), [`● write     ${expectedRel}  · 1 line`]);
			assert.ok(rendered.join("\n").includes(pathToFileURL(filePath).href), "must keep original link target");
		}
	}

	// 4. Built-in grep links existing bracketed route paths, still skips globs; pi-fff skips negated constraints
	const routeDir = join(paths.cwd, "app", "[id]");
	await mkdir(routeDir, { recursive: true });
	const routeFile = join(routeDir, "page.tsx");
	await writeFile(routeFile, "export default function Page() {}\n");

	const grepBracket = toolRow("grep", { path: "app/[id]/page.tsx", pattern: "Page" });
	grepBracket.updateResult(result("page.tsx:1:export default function Page() {}"));
	assert.ok(grepBracket.render(100).join("\n").includes(pathToFileURL(routeFile).href), "built-in grep should link existing bracketed path");

	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [{ name: "ffgrep", sourceInfo: { source: "npm:@ff-labs/pi-fff@0.11.0" } }];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [fffRenderer] = loaded.extensions[0].toolRenderers;
	const fffBase = { renderCall: () => new tui.Text("FFF", 0, 0), renderResult: (v) => new tui.Text(v.content[0].text, 0, 0) };
	const fffNegated = toolRow("ffgrep", { pattern: "needle", path: "src/ !test/" }, { definition: fffRenderer("ffgrep", () => fffBase) });
	fffNegated.updateResult(result("src/a.ts\n 1: needle", { details: { totalMatched: 1 } }));
	const fffRendered = fffNegated.render(100);
	assert.ok(!fffRendered.join("\n").includes("\x1b]8;;"), "FFF negated path constraints must not emit file:// links");
	assert.deepEqual(plain(fffRendered), ['● ffgrep    "needle"  src/ !test/  · 1 match']);

	// 5. Generic tool path with trailing slash keeps directory name highlighted in text color
	const rt2 = createExtensionRuntime();
	rt2.getAllTools = () => [{ name: "mcp__fs__stat", sourceInfo: { source: "mcp:fs" } }];
	const loaded2 = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, rt2);
	const [mcpRenderer] = loaded2.extensions[0].toolRenderers;
	const slashRow = toolRow("mcp__fs__stat", { path: "src/*/" }, { definition: mcpRenderer("mcp__fs__stat", () => ({ name: "mcp__fs__stat" })) });
	slashRow.updateResult(result("ok"));
	const slashRaw = slashRow.render(100).join("\n");
	assert.ok(slashRaw.includes(theme.fg("text", "*")), "trailing-slash paths should keep final segment highlighted in text color");
});

test("regression: codemode mid-run expand timer, generic fallback image/ANSI handling, and split-diff mouse/zh header", async (t) => {
	// 1. Expanding codemode mid-run preserves true elapsed time; settling without durationMs freezes completion time
	const realNow = Date.now;
	let fakeNow = 2_000_000;
	Date.now = () => fakeNow;
	t.after(() => { Date.now = realNow; });
	{
		const args = { code: "return await tools.read({ path: 'a.txt' });" };
		const dec = toolRow("codemode", args);
		const nat = toolRow("codemode", args, { definition: native("codemode") });
		dec.markExecutionStarted();
		nat.markExecutionStarted();
		dec.updateResult({ content: [], details: { calls: [{ name: "read", args: "{}", status: "running" }] } }, true);
		nat.updateResult({ content: [], details: { calls: [{ name: "read", args: "{}", status: "running" }] } }, true);
		dec.render(90);
		nat.render(90);

		fakeNow += 5000;
		dec.setExpanded(true);
		nat.setExpanded(true);
		const decTimer = plain(dec.render(90)).find((l) => l.startsWith("Elapsed"));
		const natTimer = plain(nat.render(90)).find((l) => l.startsWith("Elapsed"));
		assert.equal(decTimer, natTimer);
		assert.equal(decTimer, "Elapsed 5.0s");

		// Collapse, settle at +2s (total 7s) without durationMs, then wait 10s before expanding
		dec.setExpanded(false);
		nat.setExpanded(false);
		fakeNow += 2000;
		const settled = { content: [{ type: "text", text: "ok" }], details: { calls: [] } };
		dec.updateResult(settled, false);
		nat.updateResult(settled, false);
		fakeNow += 10_000;
		dec.setExpanded(true);
		nat.setExpanded(true);
		assert.equal(plain(dec.render(90)).find((l) => l.startsWith("Took")), "Took 7.0s");
	}

	// 2. Generic fallback expanded view renders image placeholders when images are disabled and strips ANSI from args
	const { createExtensionRuntime, loadExtensions } = await importPi("core/extensions/loader.js");
	const runtime = createExtensionRuntime();
	runtime.getAllTools = () => [
		{ name: "mcp__img__snap", sourceInfo: { source: "mcp:img" } },
		{ name: "edit", sourceInfo: { path: "builtin:edit" } },
	];
	const loaded = await loadExtensions([join(packageDir, "index.ts")], paths.cwd, undefined, runtime);
	const [renderer] = loaded.extensions[0].toolRenderers;
	const caps = tui.getCapabilities();
	tui.setCapabilities({ ...caps, images: null });
	t.after(() => tui.setCapabilities(caps));

	const mcpDef = renderer("mcp__img__snap", () => ({ name: "mcp__img__snap" }));
	const mcpRow = toolRow("mcp__img__snap", { label: "\x1b[31mred\x1b[0m" }, { definition: mcpDef, showImages: false });
	mcpRow.updateResult({ content: [{ type: "image", mimeType: "image/png", data: png }], details: undefined });
	mcpRow.setExpanded(true);
	const mcpExpanded = mcpRow.render(90);
	assert.ok(!mcpExpanded.join("\n").includes("\x1b[31m"), "fallbackCallComponent must strip foreign ANSI from string args");
	assert.ok(plain(mcpExpanded).some((line) => line.includes("[Image: [image/png] 8x8]")), "generic fallback expanded view must show image placeholder when images are disabled");

	// 3. Wide edit SplitDiffExpandedComponent does not forward mouse events to hidden fallbackBox at width >= 100
	let fallbackMouseCalls = 0;
	const editBase = {
		renderCall: () => ({ render: () => ["EDIT CALL"], invalidate() {}, handleMouse() { fallbackMouseCalls++; return { handled: true }; } }),
		renderResult: () => ({ render: () => ["EDIT RESULT"], invalidate() {}, handleMouse() { fallbackMouseCalls++; return { handled: true }; } }),
	};
	const decoratedEdit = renderer("edit", () => editBase);
	const ctx = { cwd: paths.cwd, state: {}, args: { path: "a.ts" }, isPartial: false, expanded: true, isError: false, outputPad: 1, invalidate() {} };
	decoratedEdit.renderCall(ctx.args, theme, ctx);
	const splitComp = decoratedEdit.renderResult(result("ok", { details: { diff: "-1 a\n+1 b", firstChangedLine: 1 } }), { expanded: true, isPartial: false }, theme, ctx);
	assert.equal(splitComp.handleMouse({ type: "click", button: "left", x: 5, y: 2, screenX: 5, screenY: 2, width: 120, height: 6 }), undefined);
	assert.equal(fallbackMouseCalls, 0, "wide split diff must not dispatch mouse events to hidden fallback");
	assert.equal(splitComp.handleMouse({ type: "click", button: "left", x: 5, y: 1, screenX: 5, screenY: 1, width: 80, height: 4 })?.handled, true);
	assert.equal(fallbackMouseCalls, 1, "narrow fallback must still forward mouse events");

	// 4. PI_TOOL_UI_LANG=zh uses localized label in wide split-diff header without mixing English/Chinese
	const prevLang = process.env.PI_TOOL_UI_LANG;
	const prevLabels = process.env.PI_TOOL_UI_LABELS;
	process.env.PI_TOOL_UI_LANG = "zh";
	delete process.env.PI_TOOL_UI_LABELS;
	try {
		const zhEdit = toolRow("edit", { path: "src/app.ts", edits: [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }] });
		zhEdit.updateResult(result("ok", { details: { diff: "-1 a\n+1 b\n-5 c\n+5 d", firstChangedLine: 1 } }));
		zhEdit.setExpanded(true);
		const zhHeader = plain(zhEdit.render(110))[0];
		assert.match(zhHeader, /^修改文件 src\/app\.ts:1\s+\+2 −2 2 处$/);
	} finally {
		if (prevLang === undefined) delete process.env.PI_TOOL_UI_LANG;
		else process.env.PI_TOOL_UI_LANG = prevLang;
		if (prevLabels === undefined) delete process.env.PI_TOOL_UI_LABELS;
		else process.env.PI_TOOL_UI_LABELS = prevLabels;
	}
});
