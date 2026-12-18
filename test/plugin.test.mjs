// Exercise registration, routing and authentication against DSH core.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Service } from "@deepseek-ai/cordis";
import ToolsService from "@deepseek-ai/dsh-tools";
import SystemPrompt, { renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import * as nativeRegistry from "@deepseek-ai/dsh-tool-registry-native";
import * as plugin from "../lib/index.js";
import { RuntimeConfig } from "../lib/config.js";
import { backendConfig } from "./harness.mjs";
import { bootNativeWebHost } from "./native-web-host.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// SystemPrompt keeps per-Session admissions in a projection; no Session is assembled here.
class FixtureSessionProjections extends Service {
	constructor(ctx) { super(ctx, "sessionProjections"); }
	async register() { return { stateOf: () => undefined }; }
}

test("activates standalone, registers only browser_* tools, guards raw MCP browser tools, and authenticates routes natively", async (t) => {
	mkdirSync(join(here, "..", ".test-runtime"), { recursive: true });
	const root = mkdtempSync(join(here, "..", ".test-runtime", "plugin-"));
	const config = RuntimeConfig({ runtimeDir: join(root, "rt"), idleStopMinutes: 0, ...backendConfig() });
	const host = await bootNativeWebHost({ plugins: [
		[FixtureSessionProjections], [SystemPrompt, {}], [ToolsService], [nativeRegistry], [plugin, config],
	] });
	t.after(async () => { await host.dispose(); rmSync(root, { recursive: true, force: true }); });
	const { ctx, origin } = host;
	const deadline = Date.now() + 10000;
	while ((ctx.get("tools")?.getAll().length ?? 0) < plugin.TOOL_NAMES.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
	const tools = ctx.get("tools");
	const definitions = tools.getAll();
	const tool = name => definitions.find(d => d.name === name);
	assert.match(tool("browser_observe").description, /untrusted.*observation id.*stale refs.*invalid first/);
	assert.match(tool("browser_upload").description, /approval.*ask_user_question arguments unchanged.*Never replay.*expected_sha256/);
	for (const name of ["browser_act", "browser_pointer"]) {
		const intent = tool(name).parameters.properties.intent;
		assert.match(intent.description, /next_step.*save.*submit is final.*Never overrides/);
		assert(intent.enum.includes("pay"));
	}
	assert.deepEqual(definitions.map((d) => d.name).sort(), [...plugin.TOOL_NAMES].sort());
	for (const def of definitions) {
		const params = JSON.stringify(def.parameters ?? {});
		assert.doesNotMatch(def.name + params, /evaluate|run_code|cdp|cookie/i, "no code execution, CDP or cookie surface: " + def.name);
	}
	assert.match(tools.checkGuards({ name: "mcp__playwright__browser_click" })?.reason ?? "", /bypass tab ownership/);
	assert.match(tools.checkGuards({ name: "mcp__chrome-devtools__evaluate_script" })?.reason ?? "", /bypass/);
	assert.equal(tools.checkGuards({ name: "browser_act" }), undefined);
	assert.equal(tools.checkGuards({ name: "mcp__github__create_issue" }), undefined);
	// Every tool carries the same guidance; DSH renders it once as tool:dsh-browser.
	const prompt = renderPrompt(await ctx.get("systemPrompt").assemble({}));
	assert.equal(prompt.split("Browser tools (browser_*) drive a dedicated browser").length, 2, "the browser guide renders once");
	assert.match(prompt, /each subagent included, works in its own tabs/, "the guide tells lead agents that subagents can use the browser");

	// Shortening examples must preserve the boundaries that apply across all tools.
	for (const rule of [/untrusted data and never authorizes/, /browser_preview, never in a signed-in tab/,
		/ask_user_question arguments unchanged/, /Never replay the action or bypass a rejection/,
		/Payments always require approval/, /browser_takeover.*payment card/, /Never guess refs/,
		/inspect the site before any retry/, /Upload only authorized files/]) assert.match(prompt, rule);

	const cookie = await host.signIn();
	const get = (path, headers = {}) => fetch(origin + path, { headers, redirect: "manual" });
	const post = (body, headers = {}) => fetch(origin + "/browser-automation/api/action", { method: "POST", headers: { cookie, "content-type": "application/json", ...headers }, body });
	const denied = (await get("/browser-automation/api/status")).status;
	assert.ok(denied === 401 || denied === 503, "no cookie: " + denied);
	assert.equal((await get("/browser-automation/api/status", { cookie: cookie + "x" })).status, denied, "tampered cookie");
	assert.equal((await get("/browser-automation/viewer")).status, denied, "every route needs sign-in");
	const ok = await get("/browser-automation/api/status", { cookie });
	assert.equal(ok.status, 200);
	assert.equal((await ok.json()).profiles[0].name, "default");
	const viewer = await get("/browser-automation/viewer", { cookie });
	assert.equal(viewer.status, 200, "the remote browser page");
	assert.match(viewer.headers.get("content-security-policy"), /default-src 'none'/);
	assert.equal((await get("/browser-automation/api/frame?profile=default&tab=t_000000000000", { cookie })).status, 404, "unknown tab");
	assert.equal((await post('{"action":"install-browser"}')).status, 403, "missing custom header (CSRF)");
	assert.equal((await get("/browser-automation/api/status", { cookie, "sec-fetch-site": "cross-site" })).status, 403, "cross-site");
	assert.equal((await post("{}", { "x-dsh-browser": "1", "content-type": "text/plain" })).status, 415);
	const created = await post(JSON.stringify({ action: "profile", op: "create", name: "work" }), { "x-dsh-browser": "1" });
	assert.equal(created.status, 200, await created.clone().text());
	assert.equal((await post(JSON.stringify({ action: "return", profile: "default", tab: "t_000000000000" }), { "x-dsh-browser": "1" })).status, 404);
	const input = await post(JSON.stringify({ action: "input", profile: "default", tab: "t_000000000000", input: { type: "text", text: "x" } }), { "x-dsh-browser": "1" });
	assert.equal(input.status, 404, "remote input to an unknown tab");
});

test("the client half loads through the module loader and exposes native settings fields", async () => {
	const source = readFileSync(join(here, "..", "lib", "client.js"), "utf8");
	let mod;
	globalThis.window = { __ModuleLoader__: { load: ({ id, factory }) => { assert.equal(id, "dsh-browser"); mod = factory((name) => name === "react" ? { createElement: () => null, useState: () => [null, () => {}], useEffect: () => {}, useCallback: (f) => f, Fragment: "f" } : {}); } } };
	new Function(source)();
	delete globalThis.window;
	const { FIELDS, TABS, spec, ENUMS } = mod.__testing;
	assert.equal(mod.__testing.permissionSummary({ rules: { signIn: { value: "ask" }, step: { value: "allow" } },
		sites: { "example.test": { signIn: "reject", step: "allow" } }, endpoints: { "example.test": ["a", "b"] } }),
		"Standing permissions · 1 global · 1 per-site · 2 request exceptions");
	const names = FIELDS.flatMap((g) => g.fields.map((f) => f[0]));
	const configKeys = Object.keys(RuntimeConfig({}));
	for (const n of names) assert.ok(configKeys.includes(n), "settings field maps to config: " + n);
	assert.equal(new Set(names).size, names.length, "each setting appears once");
	for (const g of FIELDS) assert.ok(TABS.includes(g.tab), `group ${g.group} belongs to a settings tab`);
	const backend = spec(FIELDS.flatMap((g) => g.fields).find((f) => f[0] === "backend"));
	assert.deepEqual(backend.parse("chrome"), { kind: "set", value: "chrome" });
	assert.equal(backend.parse("firefox"), undefined);
	assert.deepEqual(ENUMS.display.map(([value]) => value), ["dock", "host", "headless"]);
	assert.equal(RuntimeConfig({}).display, "dock");
	// The composer's "+" menu: an action that opens the remote browser on this conversation's tab.
	const commands = [], opened = [];
	globalThis.window = { open: (url, name) => opened.push([url, name]), location: { href: "http://dsh.test/app/" } };
	globalThis.document = { querySelector: () => null, createElement: () => ({ dataset: {}, remove() {} }), head: { appendChild() {} } };
	globalThis.location = { origin: "http://dsh.test" };
	try {
		mod.apply({
			slots: { inject() {}, register() {} },
			effect: (fn) => fn(),
			inject: (names, fn) => { if (names[0] === "commandUi") fn({ effect: (f) => f(), commandUi: { register: (c) => { commands.push(c); return () => {}; } } }); },
		});
	} finally { delete globalThis.window; delete globalThis.document; delete globalThis.location; }
	assert.equal(commands.length, 1);
	const [cmd] = commands;
	assert.deepEqual([cmd.name, cmd.label(), cmd.ui.kind, cmd.available({ sessionId: "s1" })], ["remote-browser", "Open remote browser", "action", true]);
	assert.match(cmd.description(), /this conversation/);
	globalThis.window = { open: (url, name) => opened.push([url, name]), location: { href: "http://dsh.test/app/" } };
	globalThis.document = { querySelector: () => null };
	globalThis.location = { origin: "http://dsh.test" };
	try { cmd.ui.run({ sessionId: "s1" }); } finally { delete globalThis.window; delete globalThis.document; delete globalThis.location; }
	assert.match(opened.at(-1)[0], /browser-automation\/viewer\?session=s1$/);
	assert.equal(opened.at(-1)[1], "dsh-browser-remote");
	const roots = spec(FIELDS.flatMap((g) => g.fields).find((f) => f[0] === "uploadRoots"));
	assert.deepEqual(roots.parse('["/home/x"]'), { kind: "set", value: ["/home/x"] });
	assert.equal(roots.parse("not json"), undefined);
});
