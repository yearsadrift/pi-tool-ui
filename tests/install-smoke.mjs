import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { importPi, packageDir, root } from "./pi-host.mjs";

const githubSource = process.env.PI_TOOL_UI_GIT_SOURCE ?? "git:github.com/yearsadrift/pi-tool-ui";
const localSource = "./pi-tool-ui";
const cli = join(root, "dist", "bundle", "cli.js");
const checkout = execFileSync("git", ["rev-parse", "HEAD"], { cwd: packageDir, encoding: "utf8" }).trim();

for (const source of [githubSource, localSource]) {
	const cwd = await mkdtemp(join(tmpdir(), "pi-tool-ui install "));
	const agentDir = join(cwd, "agent");
	const env = { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_SKIP_VERSION_CHECK: "1", GIT_TERMINAL_PROMPT: "0" };
	delete env.PI_OFFLINE;
	const options = { cwd, env, encoding: "utf8", timeout: 120_000 };
	try {
		if (source === localSource) execFileSync("git", ["clone", "--quiet", "--no-local", packageDir, localSource], options);
		execFileSync(process.execPath, [cli, "install", source], options);
		const listed = execFileSync(process.execPath, [cli, "list"], options);
		const entries = listed.split(/\r?\n/).map((line) => line.trim());
		if (source === localSource) {
			// Pi displays a stored path relative to its settings directory, not the CLI argument.
			const installedPath = join(cwd, localSource);
			assert.ok(entries.includes(installedPath) || entries.includes(await realpath(installedPath)), listed);
		} else {
			assert.ok(entries.includes(source), listed);
		}

		// Load only the package registered by the CLI, with no explicit -e or project config.
		process.env.PI_OFFLINE = "1";
		const { DefaultResourceLoader, SettingsManager } = await importPi("index.js");
		const loader = new DefaultResourceLoader({
			cwd, agentDir, settingsManager: SettingsManager.create(cwd, agentDir),
			noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		});
		await loader.reload();
		const { extensions, errors } = loader.getExtensions();
		assert.deepEqual(errors, []);
		assert.equal(extensions.length, 1);
		const [plugin] = extensions;
		assert.equal(basename(plugin.path), "index.ts");
		assert.equal(plugin.toolRenderers.length, 1);
		const expected = source === localSource ? checkout : /@([0-9a-f]{40})$/.exec(source)?.[1];
		if (expected) {
			const installed = execFileSync("git", ["rev-parse", "HEAD"], { ...options, cwd: dirname(plugin.path) }).trim();
			assert.equal(installed, expected);
		}
		console.log(`Installed and loaded ${source} on ${process.platform}`);
	} finally {
		await rm(cwd, { recursive: true, force: true, maxRetries: 4 });
	}
}
