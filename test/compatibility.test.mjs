import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { workspaceProfile, workspaceNames, privateLoginFile, credentialPath } from "../lib/compatibility.js";
import { initializeLogins, registerDesktop } from "../lib/local-setup.js";
import { resolveUpload } from "../lib/files.js";
import { BrowserService } from "../lib/service.js";
import { RuntimeConfig } from "../lib/config.js";

function temp(t) {
	const root = mkdtempSync(join(tmpdir(), "browser-compat-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}
function fixture(t) {
	const root = temp(t);
	const service = new BrowserService({ root, config: RuntimeConfig({}), dshHome: root });
	t.after(() => service.dispose());
	const ws = { key: "--demo--example-workspace--", label: "/demo/example-workspace" };
	const legacy = "ws-example-worksp-" + createHash("sha256").update(ws.key).digest("hex").slice(0, 6);
	const current = workspaceNames(ws).current;
	service.createProfile(legacy, "Workspace " + ws.label);
	service.workspaces.set("s1", ws.label);
	mkdirSync(join(root, "sessions", ws.key, "s1"), { recursive: true });
	return { root, service, legacy, current, ws };
}

test("0.62 workspace resolution uses existing Chrome data in place and respects a newer profile", t => {
	const { root, service, legacy, current, ws } = fixture(t);
	const data = join(service.profileDir(legacy), "user-data", "sentinel");
	writeFileSync(data, "preserved");
	assert.equal(service.scopedProfile("s1"), legacy);
	assert.equal(service.humanStatus().legacyProfiles, 1);
	assert.equal(existsSync(service.profileDir(current)), false);
	assert.equal(workspaceProfile(root, ws, false), current);
	service.configure(RuntimeConfig({ reuseLegacyProfiles: false }), root);
	assert.equal(service.scopedProfile("s1"), current);
	service.configure(RuntimeConfig({}), root);
	assert.equal(service.scopedProfile("s1"), current);
	assert.equal(readFileSync(data, "utf8"), "preserved");
	assert.throws(() => service.profileForCall("s1", legacy), /its own browser profile/);
});

test("a colliding name, missing data, truncated label or symlink cannot claim an older profile", t => {
	const { root, service, legacy, current, ws } = fixture(t);
	const dir = service.profileDir(legacy);
	const meta = join(dir, "profile.json");
	for (const altered of ["{}", "not json", JSON.stringify({ name: legacy, label: "Workspace /other" })]) {
		writeFileSync(meta, altered);
		assert.equal(workspaceProfile(root, ws), current);
	}
	writeFileSync(meta, JSON.stringify({ name: legacy, label: "Workspace " + ws.label }));
	chmodSync(dir, 0o777);
	assert.equal(workspaceProfile(root, ws), current);
	chmodSync(dir, 0o700);
	const data = join(dir, "user-data");
	rmSync(data, { recursive: true });
	assert.equal(workspaceProfile(root, ws), current);
	symlinkSync(root, data);
	assert.equal(workspaceProfile(root, ws), current);
	const long = { ...ws, label: "/" + "x".repeat(80) + ws.label };
	assert.equal(workspaceProfile(root, long), workspaceNames(long).current);
});

test("applying old approvals only fills missing rules and survives restart", t => {
	const { root, service } = fixture(t);
	service.setPreference("step", "ask");
	service.setPreference("signIn", "reject", "example.test");
	service.setPreference("submit", "allow");
	service.allowEndpoints("example.test", ["POST /sample"], true);
	service.restoreApprovalDefaults();
	service.restoreApprovalDefaults();
	service.configure(RuntimeConfig({}), root);
	assert.equal(service.standingChoice("step").value, "ask");
	assert.equal(service.standingChoice("submit").value, "allow");
	assert.equal(service.standingChoice("signIn", "https://shop.example.test").value, "reject");
	assert.equal(service.standingChoice("signIn", "https://another.test").value, "allow");
	assert.equal(service.standingChoice("remove").value, "allow");
	assert.equal(service.standingChoice("money").value, "ask");
	assert.deepEqual(service.prefs.endpoints["example.test"], ["POST /sample"]);
});

test("explicit login setup is private, repeatable, does not change content, and refuses symlinks", t => {
	const workspace = temp(t);
	assert.equal(initializeLogins(workspace), true);
	const file = privateLoginFile(workspace);
	assert.equal(lstatSync(file).mode & 0o777, 0o600);
	assert.equal(readFileSync(join(workspace, ".dsh-browser/.gitignore"), "utf8"), "*\n");
	writeFileSync(file, "synthetic");
	assert.equal(initializeLogins(workspace), false);
	assert.equal(readFileSync(file, "utf8"), "synthetic");
	const other = temp(t);
	symlinkSync(workspace, join(other, ".dsh-browser"));
	assert.throws(() => initializeLogins(other));
	assert.equal(privateLoginFile(other), null);
});

test("custom login paths are relative, never returned as contents and blocked from uploads", async t => {
	const root = temp(t);
	const service = Object.create(BrowserService.prototype);
	service.workspaces = new Map([["s", root]]);
	for (const value of ["off", "../credentials.md", "/credentials.md", "secrets/../credentials.json", ".git/credentials.md", "notes.md", "dir\\credentials.md"]) assert.equal(credentialPath(value), null);
	mkdirSync(join(root, "private"), { mode: 0o700 });
	for (const ext of ["md", "txt", "json"]) {
		const relative = "private/credentials." + ext;
		const file = join(root, relative);
		writeFileSync(file, "synthetic", { mode: 0o600 });
		service.config = RuntimeConfig({ credentialsFile: relative });
		assert.equal(service.credentialsNote("s"), "");
		service.config = RuntimeConfig({ credentialsFile: relative, savedLogins: true });
		assert.ok(service.credentialsNote("s").includes(relative));
		assert.ok(!service.credentialsNote("s").includes("synthetic"));
		await assert.rejects(resolveUpload(file, { workspace: root, maxBytes: 1024 }), /credential/);
	}
});

test("desktop registration respects existing launchers", { skip: process.platform !== "linux" }, t => {
	const root = temp(t);
	assert.equal(registerDesktop(root), true);
	const path = join(root, "applications/dsh-browser.desktop");
	assert.match(readFileSync(path, "utf8"), /StartupWMClass=dsh-browser/);
	writeFileSync(path, "user entry");
	assert.equal(registerDesktop(root), false);
	assert.equal(readFileSync(path, "utf8"), "user entry");
});

test("an early viewer cannot lock the later tool call into a guessed workspace", t => {
	const { service, legacy, ws } = fixture(t);
	service.workspaces.delete("s1");
	assert.match(service.scopedProfile("s1"), /^s-/);
	service.workspaces.set("s1", ws.label);
	assert.equal(service.scopedProfile("s1"), legacy);
});

test("group-writable projects require separate opt-in, and never weaken file or subfolder checks", t => {
	const root = temp(t);
	chmodSync(root, 0o775);
	assert.throws(() => initializeLogins(root));
	assert.equal(initializeLogins(root, true), true);
	assert.equal(privateLoginFile(root), null);
	assert.ok(privateLoginFile(root, "", true));
	chmodSync(join(root, ".dsh-browser"), 0o775);
	assert.equal(privateLoginFile(root, "", true), null);
	chmodSync(join(root, ".dsh-browser"), 0o700);
	chmodSync(root, 0o777);
	assert.equal(privateLoginFile(root, "", true), null);
});
