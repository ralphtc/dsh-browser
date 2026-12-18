import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeConfig } from "../lib/config.js";
import { BrowserService } from "../lib/service.js";
import { installManagedChromium, managedChromium, MANAGED_VERSION } from "../lib/backend.js";
import { launchProfile } from "../lib/worker.js";

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "browser-release-"));
	t.after(() => rmSync(root, { force: true, recursive: true }));
	return root;
}

test("saved login hints require current permission, private ownership and a regular file", t => {
	const root = fixture(t);
	const service = Object.create(BrowserService.prototype);
	service.workspaces = new Map([["user", root]]);
	service.config = RuntimeConfig({});
	const dir = join(root, ".dsh-browser");
	const file = join(dir, "credentials.md");
	assert.equal(service.credentialsNote("user"), "");
	assert.equal(existsSync(dir), false);
	mkdirSync(dir, { mode: 0o700 });
	writeFileSync(file, "synthetic-token", { mode: 0o600 });
	assert.equal(service.credentialsNote("user"), "");
	service.config = RuntimeConfig({ savedLogins: true });
	assert.match(service.credentialsNote("user"), /credentials\.md/);
	assert.doesNotMatch(service.credentialsNote("user"), /synthetic-token/);
	service.config = RuntimeConfig({});
	assert.equal(service.credentialsNote("user"), "");
	service.config = RuntimeConfig({ savedLogins: true });
	chmodSync(file, 0o644);
	assert.equal(service.credentialsNote("user"), "");
	chmodSync(file, 0o600);
	const other = join(root, "other");
	linkSync(file, other);
	assert.equal(service.credentialsNote("user"), "");
	rmSync(file);
	symlinkSync(other, file);
	assert.equal(service.credentialsNote("user"), "");
	rmSync(dir, { recursive: true });
	const target = join(root, "elsewhere");
	mkdirSync(target);
	writeFileSync(join(target, "credentials.md"), "fixture", { mode: 0o600 });
	symlinkSync(target, dir);
	assert.equal(service.credentialsNote("user"), "");
});

test("sensitive actions ask by default, site rules remain scoped and payments always ask", () => {
	const s = Object.create(BrowserService.prototype);
	s.config = RuntimeConfig({});
	s.prefs = { rules: {}, sites: {} };
	assert.equal(s.config.stepSubmitGrantMinutes, 0);
	assert.equal(s.config.allowUnsandboxed, false);
	for (const category of ["signIn","step","remove","money","terms","authorize","submit","signUp"])
		assert.equal(s.standingChoice(category, "https://example.test").value, "ask");
	s.prefs.sites["example.test"] = { step: "allow", money: "allow" };
	assert.equal(s.standingChoice("step","https://example.test").value,"allow");
	assert.equal(s.standingChoice("money","https://example.test").value,"ask");
	assert.equal(s.standingChoice("step","https://other.test").value,"ask");
});

test("sandbox refusal stops by default and unrelated failures never downgrade", async () => {
	const calls = [];
	let message = "No usable sandbox!";
	const chromium = { async launchPersistentContext(dir, options) {
		calls.push(options.chromiumSandbox);
		if (options.chromiumSandbox) throw Error(message);
		return {};
	} };
	await assert.rejects(launchProfile(chromium, ".", {}), /sandbox unavailable/);
	assert.deepEqual(calls, [true]);
	assert.equal((await launchProfile(chromium, ".", {}, true)).sandboxed, false);
	assert.deepEqual(calls, [true,true,false]);
	message = "Failed to launch /example/sandbox/chrome";
	await assert.rejects(launchProfile(chromium, ".", {}, true), /Failed to launch/);
	assert.deepEqual(calls,[true,true,false,true]);
});

test("corrupt Chrome downloads leave the existing install alone and never follow redirects",
	{ skip: process.platform !== "linux" || !["x64","arm64"].includes(process.arch) }, async t => {
	const root = fixture(t);
	const folder = process.arch === "x64" ? "linux64" : "linux-arm64";
	const old = join(root, "chrome-for-testing-1.0.0.0");
	mkdirSync(join(old, "chrome-" + folder), { recursive: true });
	writeFileSync(join(old, "INSTALLATION_COMPLETE"), "1.0.0.0");
	writeFileSync(join(old, "chrome-" + folder, "chrome"), "fixture");
	t.mock.method(globalThis, "fetch", async (url, options) => {
		assert.equal(options.redirect, "error");
		assert.equal(url, `https://storage.googleapis.com/chrome-for-testing-public/${MANAGED_VERSION}/${folder}/chrome-${folder}.zip`);
		return new Response("wrong archive");
	});
	await assert.rejects(installManagedChromium(root), /SHA-256/);
	assert.deepEqual(readdirSync(root), ["chrome-for-testing-1.0.0.0"]);
	assert.equal(managedChromium(root).version, "1.0.0.0");
});
