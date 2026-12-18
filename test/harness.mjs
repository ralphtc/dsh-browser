import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { RuntimeConfig } from "../lib/config.js";
import { BrowserService } from "../lib/service.js";
import { managedChromium } from "../lib/backend.js";
import { startSite } from "./fixtures/site.mjs";

import { SHARED_BROWSERS, testChrome } from "./browser-paths.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export function backendConfig() {
	if (process.env.DSH_BROWSER_TEST_BACKEND === "chrome" || !managedChromium(SHARED_BROWSERS).installed) return { backend: "chrome", executablePath: testChrome(), display: process.env.DSH_BROWSER_TEST_DISPLAY || "headless" };
	return { backend: "managed", browsersPath: SHARED_BROWSERS, display: process.env.DSH_BROWSER_TEST_DISPLAY || "headless" };
}

export async function setup(overrides = {}) {
	const base = join(here, "..", ".test-runtime");
	mkdirSync(base, { recursive: true });
	const root = mkdtempSync(join(base, "rt-"));
	const workspace = join(root, "workspace");
	mkdirSync(workspace, { recursive: true });
	const site = await startSite();
	const approvals = [];
	let answer = "allowed-once";
	// The general fixtures exercise named and shared profiles. profiles.test
	// exercises the production workspace default and conversation isolation.
	const config = RuntimeConfig({ profileScope: "shared", runtimeDir: join(root, "runtime"), downloadsFolder: join(root, "user-downloads"), idleStopMinutes: 0, actionTimeoutMs: 5000, navigationTimeoutMs: 15000, ...backendConfig(), ...overrides });
	const service = new BrowserService({
		config, root: config.runtimeDir, dshHome: join(root, "dsh-home"), log: () => {},
		approve: async (_caller, req) => { approvals.push(req); return typeof answer === "function" ? answer(req) : answer; },
		modelAcceptsImages: async (caller) => caller.vision,
		attachImage: async (buffer, name) => ({ attachmentId: "att_" + name, mediaType: "image/jpeg", bytes: buffer.length, width: 1, height: 1 }),
	});
	const caller = (session, extra = {}) => { service.workspaces.set(session, workspace); return { session, exec: { name: "test" }, ...extra }; };
	return {
		root, workspace, site, service, approvals, caller,
		setAnswer: (a) => { answer = a; },
		file: (name, content) => { const p = join(workspace, name); writeFileSync(p, content); return p; },
		async teardown() { await service.dispose(); await site.close(); if (!process.env.KEEP_TEST_RUNTIME) rmSync(root, { recursive: true, force: true }); },
	};
}

/** Find a ref in observation text by role and name substring. */
export function refOf(text, role, name) {
	const re = new RegExp(`^- ((?:f\\d+)?e\\d+) ${role} "([^"]*)"`, "m");
	for (const line of text.split("\n")) {
		const m = re.exec(line);
		if (m && m[2].toLowerCase().includes(name.toLowerCase())) return m[1];
	}
	throw new Error(`no ${role} "${name}" in observation:\n${text}`);
}

export function obsId(text) {
	const m = /Observation (obs_[0-9a-f]+)/.exec(text);
	if (!m) throw new Error("no observation id in:\n" + text);
	return m[1];
}

export { existsSync };
