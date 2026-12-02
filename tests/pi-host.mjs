import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const packageDir = fileURLToPath(new URL("../", import.meta.url));
export const fixture = fileURLToPath(new URL("fixtures/provider.ts", import.meta.url));
export const builtIns = ["read", "bash", "powershell", "edit", "write", "grep", "find", "ls"];
export const png = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGMMqFjAgA0wYRUdtBIAHTcBeMwxqO4AAAAASUVORK5CYII=";
const install = process.env.PI_MANAGED_INSTALL_ROOT ?? join(homedir(), ".pi", "agent", "install");
async function findPiRoot() {
	if (process.env.PI_TOOL_UI_PI_ROOT) return process.env.PI_TOOL_UI_PI_ROOT;
	const versionFile = join(install, "current-version");
	if (existsSync(versionFile) || process.env.PI_MANAGED_INSTALL_ROOT) {
		const version = (await readFile(versionFile, "utf8")).trim();
		return join(install, "releases", version, "node_modules", "@earendil-works", "pi-coding-agent");
	}
	const windows = process.platform === "win32";
	const nodePrefix = resolve(dirname(process.execPath), windows ? "." : "..");
	const modulesDir = windows ? "node_modules" : "lib/node_modules";
	for (const prefix of [nodePrefix, process.env.npm_config_global_prefix]) {
		if (!prefix) continue;
		const candidate = join(prefix, modulesDir, "@earendil-works", "pi-coding-agent");
		if (existsSync(join(candidate, "package.json"))) return candidate;
	}
	throw new Error("Set PI_TOOL_UI_PI_ROOT to the installed @earendil-works/pi-coding-agent package directory");
}
export const root = resolve(await findPiRoot());
const requireFromHost = createRequire(join(root, "package.json"));
const { version: hostVersion } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
export const importPi = (file) => import(pathToFileURL(join(root, "dist", file)).href);

export async function workspace() {
	const cwd = await mkdtemp(join(tmpdir(), "pi-tool-ui-"));
	const agentDir = join(cwd, "agent");
	await mkdir(agentDir);
	await Promise.all([
		writeFile(join(cwd, "probe.png"), Buffer.from(png, "base64")),
		writeFile(join(cwd, "中文-一.txt"), "PTY-ONE-FIRST\nPTY-ONE-DETAIL\n"),
		writeFile(join(cwd, "中文-二.txt"), "PTY-TWO-FIRST\nPTY-TWO-DETAIL\n"),
	]);
	return { cwd, agentDir };
}

export async function loadHost(agentDir) {
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	const [api, tui, { withBuiltInRenderers }] = await Promise.all([
		importPi("index.js"),
		import(pathToFileURL(requireFromHost.resolve("@earendil-works/pi-tui")).href),
		importPi("core/tools/renderers/index.js"),
	]);
	assert.equal(api.VERSION, hostVersion);
	return { api, tui, withBuiltInRenderers };
}

export async function createSession(api, paths, { enabled = true, extensionFactories = [], codemode = false } = {}) {
	const settingsManager = api.SettingsManager.inMemory({
		terminalTheme: false,
		defaultProvider: "tool-ui-fixture",
		defaultModel: "local",
	});
	const resourceLoader = new api.DefaultResourceLoader({
		...paths,
		settingsManager,
		noExtensions: true,
		noContextFiles: true,
		additionalExtensionPaths: [...(enabled ? [packageDir] : []), fixture, ...(codemode ? ["builtin:codemode"] : [])],
		extensionFactories: [
			...(codemode ? [{ name: "codemode", builtin: true, factory: api.createCodemodeExtension({ models: false }) }] : []),
			...extensionFactories,
		],
	});
	await resourceLoader.reload();
	const result = await api.createAgentSession({
		...paths,
		resourceLoader,
		settingsManager,
		sessionManager: api.SessionManager.inMemory(paths.cwd),
		tools: codemode ? [...builtIns, "codemode"] : builtIns,
	});
	assert.deepEqual(result.extensionsResult.errors, []);
	const model = result.session.extensionRunner.getModelRegistry().find("tool-ui-fixture", "local");
	assert.ok(model, "fixture provider did not load");
	await result.session.setModel(model);
	return result;
}
