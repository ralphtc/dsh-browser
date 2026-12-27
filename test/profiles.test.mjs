// Separate browsers per workspace or conversation (Settings → Separate browsers): each gets its own profile (its own
// Chrome user data: cookies, logins, history, cache), agents and side panels there use only it.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { RuntimeConfig } from "../lib/config.js";
import { setup } from "./harness.mjs";

test("one browser profile per workspace: shared by its conversations, apart from other workspaces, the only one its agents and side panels use", { timeout: 120000 }, async () => {
	const h = await setup({ profileScope: RuntimeConfig({}).profileScope });
	try {
		for (const [ws, s] of [["--home-x-alpha--", "session-a"], ["--home-x-alpha--", "session-a2"], ["--home-x-beta--", "session-b"]]) mkdirSync(join(h.service.dshHome, "sessions", ws, s), { recursive: true });
		// DSH names a session folder after its directory: each workspace here has its own.
		const directory = (session) => "/home/x/" + (session === "session-b" ? "beta" : "alpha");
		const profileOf = async (session, args = {}) => { const c = h.caller(session); h.service.workspaces.set(session, directory(session)); await h.service.openTab(c, { url: h.site.base + "/", ...args }); return h.service.tabs.get(h.service.current.get(session)).profile; };
		const a = await profileOf("session-a"), a2 = await profileOf("session-a2"), b = await profileOf("session-b");
		assert.match(a, /^ws-[a-z0-9-]+-[0-9a-f]{18}$/);
		assert.equal(a2, a, "the workspace's conversations share its profile");
		assert.notEqual(b, a, "another workspace has its own");
		await assert.rejects(h.service.openTab(h.caller("session-a"), { url: h.site.base + "/", profile: "default" }), /its own browser profile/);
		const viewer = await h.service.humanNewTab("default", h.site.base + "/", "session-b");
		assert.equal(viewer.profile, b, "the conversation's side panel opens tabs in its workspace's profile");
		const listed = h.service.humanStatus().profiles.find((p) => p.name === a);
		assert.match(listed.label, /^Workspace /);
		// A person's own tab comes first here: DSH names the conversation's directory before any agent used the browser.
		const asked = [];
		h.service.sessionDirectory = async (session) => { asked.push(session); return { "session-new": directory("session-a"), "session-lost": undefined }[session]; };
		const first = await h.service.humanNewTab(undefined, h.site.base + "/", "session-new");
		assert.equal(first.profile, a, "a new conversation without a stored session joins its workspace's profile");
		assert.equal(h.service.workspaces.has("session-new"), false, "uploads and saved logins still wait for the agent's own directory");
		assert.equal(await profileOf("session-new"), a, "and its agent then works in the same one");
		assert.match((await h.service.humanNewTab(undefined, h.site.base + "/", "session-lost")).profile, /^s-/, "an unknown conversation stays apart");
		assert.deepEqual(asked, ["session-new", "session-lost"]);
		h.service.config.profileScope = "session";
		assert.equal((await h.service.humanNewTab(a, h.site.base + "/", "session-a2")).profile, h.service.scopedProfile("session-a2"), "one per conversation, for a person's tab too");
		const own = await profileOf("session-a2");
		assert.match(own, /^s-[0-9a-f]{12}$/, "one per conversation");
		assert.notEqual(own, await profileOf("session-a"));
		h.service.config.profileScope = "shared";
		assert.equal(await profileOf("session-a", { profile: a }), a, "shared again: agents may name any profile");
		assert.equal((await h.service.humanNewTab(undefined, h.site.base + "/", "session-b")).profile, "default", "a person's tab uses the shared profile");
		assert.deepEqual(asked, ["session-new", "session-lost"], "DSH is only asked when profiles follow workspaces");
	} finally { await h.teardown(); }
});

test("persistent synthetic login survives 0.62 profile selection and stays out of other workspaces", { timeout: 60000 }, async () => {
	const { chromium } = await import("playwright-core");
	const { createHash } = await import("node:crypto");
	const { testChrome } = await import("./browser-paths.mjs");
	const h = await setup({ profileScope: "workspace" });
	const key = "--demo--workspace--";
	const legacy = "ws-workspace-" + createHash("sha256").update(key).digest("hex").slice(0, 6);
	const cookies = async (name, seed = false) => {
		const context = await chromium.launchPersistentContext(join(h.service.profileDir(name), "user-data"), {
			executablePath: testChrome(), chromiumSandbox: true, headless: true,
		});
		try {
			if (seed) await context.addCookies([{ name: "mock", value: "synthetic", url: h.site.base, expires: Math.floor(Date.now() / 1000) + 3600 }]);
			return (await context.cookies(h.site.base)).some(cookie => cookie.name === "mock" && cookie.value === "synthetic");
		} finally { await context.close(); }
	};
	try {
		mkdirSync(join(h.service.dshHome, "sessions", key, "sample"), { recursive: true });
		h.service.workspaces.set("sample", "/demo/workspace");
		h.service.workspaces.set("other", "/other/workspace");
		h.service.createProfile(legacy, "Workspace /demo/workspace");
		assert.equal(await cookies(legacy, true), true);
		assert.equal(await cookies(h.service.profileForCall("sample")), true);
		assert.equal(await cookies(h.service.profileForCall("other")), false);
	} finally { await h.teardown(); }
});
