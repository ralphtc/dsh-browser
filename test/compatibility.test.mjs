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
import { managedChromium } from "../lib/backend.js";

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

test("a new conversation without stored messages finds its workspace's older profile", t => {
	const { root, service, legacy, current, ws } = fixture(t);
	const fresh = { key: ws.label, label: ws.label }; // no session folder yet, so only the directory is known
	assert.equal(workspaceProfile(root, fresh), legacy);
	service.workspaces.set("s-new", ws.label);
	assert.equal(service.scopedProfile("s-new"), legacy, "a person's first tab shares the workspace's logins");
	assert.equal(workspaceProfile(root, fresh, false), workspaceNames(fresh).current, "unless older profiles are not reused");
	const other = { key: "/demo/other", label: "/demo/other" };
	assert.equal(workspaceProfile(root, other), workspaceNames(other).current, "another directory never gets it");
	service.createProfile(current, "Workspace " + ws.label);
	assert.equal(workspaceProfile(root, fresh), current, "a newer profile of the workspace comes first");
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

test("a workspace keeps one profile whether or not DSH stored the conversation yet", t => {
	const root = temp(t);
	const service = new BrowserService({ root, config: RuntimeConfig({}), dshHome: root });
	t.after(() => service.dispose());
	const label = "/demo/" + "long-folder-name/".repeat(6) + "project";
	service.workspaces.set("draft", label);
	const first = service.scopedProfile("draft");
	mkdirSync(join(root, "sessions", "--demo-long--", "stored"), { recursive: true });
	service.workspaces.set("stored", label);
	assert.notEqual(workspaceNames({ key: "--demo-long--", label }).current, first, "the names differ, the recorded directory decides");
	assert.equal(service.scopedProfile("stored"), first);
	service.workspaces.set("elsewhere", label + "-2");
	assert.notEqual(service.scopedProfile("elsewhere"), first);
	const meta = join(service.profileDir(first), "profile.json");
	writeFileSync(meta, JSON.stringify({ ...JSON.parse(readFileSync(meta, "utf8")), workspace: "/other" }));
	assert.notEqual(workspaceProfile(root, { key: "--demo-long--", label }), first, "a profile recorded for another directory is never claimed");
});

test("a blocked sandbox moves to the installed Chrome", async t => {
	const root = temp(t);
	const service = new BrowserService({ root, config: RuntimeConfig({}), dshHome: root });
	t.after(() => service.dispose());
	const managed = { userDataDir: join(root, "none"), executablePath: managedChromium(service.browsersPath).executable };
	service.launchOptions = () => ({ ...managed });
	const system = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/opt/google/chrome/chrome"].find(existsSync);
	service.sandboxWorks = async () => true;
	assert.deepEqual(await service.sandboxedOptions("default"), { options: managed, blocked: false });
	service.sandboxWorks = async path => path !== managed.executablePath;
	const moved = await service.sandboxedOptions("default");
	assert.equal(moved.blocked, !system);
	assert.equal(moved.options.executablePath, system ?? managed.executablePath);
	assert.equal(service.humanStatus().usingSystemChrome, !!system);
	service.sandboxWorks = async () => false;
	assert.equal((await service.sandboxedOptions("default")).blocked, true);
	service.config.backend = "custom";
	assert.equal((await service.sandboxedOptions("default")).blocked, false, "a browser the user chose is left to them");
});

test("two projects sharing a session folder key and basename keep separate signed-in profiles", t => {
	const { root, service, ws } = fixture(t);
	const other = { ...ws, label: "/elsewhere/example-workspace" };
	const name = workspaceProfile(root, ws, false);
	service.createProfile(name, "Workspace " + ws.label, ws.label);
	assert.equal(workspaceNames(other).current, name);
	const separate = workspaceProfile(root, other);
	assert.notEqual(separate, name);
	service.createProfile(separate, "Workspace " + other.label, other.label);
	assert.equal(workspaceProfile(root, other), separate);
	assert.equal(workspaceProfile(root, { ...other, key: other.label }), separate);
	assert.equal(workspaceProfile(root, ws), name);
	writeFileSync(join(service.profileDir(separate), "profile.json"), "{}");
	assert.throws(() => workspaceProfile(root, other), /ownership/);
});

test("a conversation that moves to another directory keeps its project's profile, and files follow the directory", async t => {
	const { service, ws } = fixture(t);
	const agents = ["one", "two"].map(id => ({ session: { id, header: { cwd: ws.label } } }));
	const names = [];
	for (const agent of agents) {
		const id = agent.session.id, own = ws.label + "/" + id;
		await service.refreshWorkspace(id, { get: () => own, ensure: async () => own }, agent);
		assert.equal(service.workspaces.get(id), own);
		names.push(service.scopedProfile(id));
	}
	service.sessionDirectory = () => ws.label;
	await service.learnWorkspace("viewer");
	names.push(service.scopedProfile("viewer"));
	assert.equal(new Set(names).size, 1);
	assert.match(names[0], /^ws-/);
});

test("workspace changes invalidate stale login paths while viewer hints never grant file access", async t => {
	const { service, ws } = fixture(t);
	const agent = { session: { id: "s1" } };
	let calls = 0, cwd = ws.label;
	const directories = { get: () => cwd, ensure: async () => { calls++; return cwd; } };
	await service.refreshWorkspace("s1", directories, agent);
	assert.equal(calls, 0);
	cwd = "/demo/second";
	await service.refreshWorkspace("s1", directories, agent);
	assert.equal(calls, 1);
	assert.equal(service.workspaces.get("s1"), cwd);
	service.sessionDirectory = () => { throw Error("not available"); };
	await service.learnWorkspace("s1");
	assert.equal(service.workspaceOf("s1").label, cwd);
	service.sessionDirectory = () => "/demo/third";
	await service.learnWorkspace("s1");
	assert.equal(service.workspaces.get("s1"), cwd, "a hint grants no file access");
	assert.equal(service.workspaceOf("s1").label, "/demo/third");
	service.workspaces.set("s1", ws.label);
	await service.refreshWorkspace("s1", { ensure() { throw Error("gone"); } }, agent);
	assert.equal(service.workspaces.has("s1"), false);
});
