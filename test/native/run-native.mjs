// Run DSH Web against local fixtures in a disposable profile.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { SHARED_BROWSERS as shared } from "../browser-paths.mjs";
import { managedChromium } from "../../lib/backend.js";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const dshRoot = process.env.DSH_INSTALL_DIR || process.env.DSH_INSTALL;
if (!dshRoot) throw new Error("Set DSH_INSTALL_DIR to a dedicated DSH test installation.");
const cli = join(dshRoot, "node_modules", ".bin", "dsh");
if (!existsSync(cli)) throw new Error("DSH_INSTALL_DIR must contain node_modules/.bin/dsh.");
const uiChrome = process.env.CHROME || managedChromium(shared).executable;
if (!uiChrome) throw new Error("Install a managed browser or set CHROME for the UI driver.");
const run = join(repo, ".test-runtime", "native-run");
const home = join(run, "dsh-home");
rmSync(run, { recursive: true, force: true });
mkdirSync(home, { recursive: true, mode: 0o700 });
// Initialize from the host's shipped template. Never copy a real profile.
execFileSync(cli, ["web", "--dump-config"], {
	cwd: dshRoot, env: { ...process.env, DSH_HOME: home }, stdio: ["ignore", "ignore", "inherit"],
});
const patch = join(home, "profiles", "web", "cordis.patch.yml");
// A fresh account may have no system Documents directory. Keep the first
// workspace inside the disposable profile on desktop machines as well.
const documents = join(home, "Documents");
mkdirSync(documents, { mode: 0o700 });
const template = readFileSync(join(repo, "test", "native", "test-profile.patch.yml"), "utf8");
writeFileSync(patch, template + `        browsersPath: ${JSON.stringify(shared)}
- id: workspace-controller
  config:
    documentsDirectory: ${JSON.stringify(documents)}
`);
const children = [];
const start = (name, cmd, args, env = {}, cwd = repo) => {
	const child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
	const log = join(run, name + ".log");
	writeFileSync(log, "");
	child.stdout.on("data", (d) => writeFileSync(log, d, { flag: "a" }));
	child.stderr.on("data", (d) => writeFileSync(log, d, { flag: "a" }));
	children.push(child);
	return log;
};
const waitFor = async (file, re, ms = 60000) => { const end = Date.now() + ms; while (Date.now() < end) { if (existsSync(file) && re.test(readFileSync(file, "utf8"))) return; await new Promise((r) => setTimeout(r, 300)); } throw new Error("timeout waiting for " + re + " in " + file); };
let code = 1;
try {
	const siteLog = start("site", process.execPath, ["test/native/serve-site.mjs"], { SITE_PORT: "3198" });
	const mockLog = join(run, "mock-llm.jsonl");
	start("mock", process.execPath, ["test/native/mock-llm.mjs"], { DEMO_SITE: "http://127.0.0.1:3198", MOCK_LLM_LOG: mockLog, MOCK_LLM_PORT: "3199" });
	await waitFor(siteLog, /site on/);
	const dshLog = start("dsh", cli, ["web", "--port", "3181", "--no-open"], {
		DSH_HOME: home, MOCK_LLM_KEY: "mock",
		NODE_OPTIONS: "--import=" + pathToFileURL(join(repo, "test", "native", "standalone-hook.mjs")).href,
	}, dshRoot);
	await waitFor(dshLog, /dsh web: http/, 90000);
	const ui = spawn(process.execPath, ["test/native/ui-scenarios.mjs"], { cwd: repo, stdio: "inherit", env: { ...process.env, NATIVE_OUT: join(run, "screens"), SITE_URL: "http://127.0.0.1:3198", DSH_LOG: dshLog, MOCK_LLM_LOG: mockLog, CHROME: uiChrome, SHARED_BROWSERS: shared, TEST_PROFILE_PATCH: patch } });
	code = await new Promise((r) => ui.on("exit", status => r(status ?? 1)));
	const dshText = readFileSync(dshLog, "utf8");
	if (/standalone check blocked/.test(dshText)) { console.log("FAIL a blocked peer plugin was requested"); code = 1; }
	else console.log("PASS no other local plugin was requested during the run");
} finally {
	// Each child leads its own process group (dsh → browser workers).
	for (const c of children.reverse()) { try { process.kill(-c.pid, "SIGTERM"); } catch { /* gone */ } }
	await new Promise((r) => setTimeout(r, 4000));
	for (const c of children) { try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ } }
}
process.exit(code);
