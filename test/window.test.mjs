// Window mode: agent tabs in one shared desktop window; the user's clicks never
// block agents (they only make observations stale); takeover holds a tab until
// Done. Opens real windows, so it runs only
// with DSH_BROWSER_TEST_DISPLAY=host in a desktop session, or with
// DSH_BROWSER_TEST_DISPLAY=offscreen (window mode, drawn off-screen by Chrome itself).

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { setup, refOf, obsId } from "./harness.mjs";

const offscreen = process.env.DSH_BROWSER_TEST_DISPLAY === "offscreen";
if (offscreen) { process.env.DSH_BROWSER_TEST_CHROME_ARGS = "--headless=new"; process.env.DISPLAY ||= ":99"; }
const enabled = (offscreen || process.env.DSH_BROWSER_TEST_DISPLAY === "host") && !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
let h;
const code = (p) => p.then(() => "ok", (e) => e.code);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("workspace previews open in a window of their own offline browser, drawn natively", { timeout: 45_000, skip: !enabled && "requires window mode" }, async (t) => {
	const preview = await setup({ display: "host", viewportWidth: 900, viewportHeight: 650 });
	t.after(() => preview.teardown());
	const caller = preview.caller("preview-window");
	await preview.service.openTab(caller, { url: preview.site.base });
	const original = preview.service.tabs.get(preview.service.current.get(caller.session));
	const desktop = preview.service.profiles.get(original.profile).backend;
	preview.file("demo.html", "<!doctype html><title>Workspace demo</title><button style='position:fixed;inset:0;width:100%;height:100%' onclick=\"this.textContent='Preview clicked'\">Preview ready</button>");
	const opened = await preview.service.openPreview(caller, { path: "demo.html" });
	assert.match(opened, /its own browser window on the user's desktop/);
	const previewTabId = preview.service.current.get(caller.session);
	const source = preview.service.tabs.get(previewTabId);
	const renderer = preview.service.profiles.get(source.profile);
	assert.equal(renderer.backend.launchOptions.headless, false, "the preview browser is a window, not a headless renderer");
	assert.ok(renderer.backend.launchOptions.preview, "and stays the offline preview browser");
	assert.ok(!(await desktop.request("tabs", {})).some((tab) => tab.tabId === previewTabId), "nothing of it is in the signed-in browser's window");
	assert.match(await preview.service.observe(caller, { mode: "text" }), /Preview ready/);
	await assert.rejects(preview.service.humanNavigate(source.profile, previewTabId, preview.site.base), { code: "PREVIEW_URL" });
	assert.equal((await renderer.backend.request("pageState", { tabId: previewTabId })).title, "Workspace demo");

	const until = async (read, description) => {
		for (const end = Date.now() + 5000; Date.now() < end; await sleep(75)) if (await read()) return;
		assert.fail(description);
	};
	// Input in that window reaches the page directly.
	await renderer.backend.request("humanInput", { tabId: previewTabId, type: "click", x: 0.5, y: 0.46 });
	await until(async () => /Preview clicked/.test(await preview.service.observe(caller, { mode: "text" })), "a click in the preview window reaches the workspace page");
	preview.file("demo.html", "<!doctype html><title>Workspace edited</title><h1>Reloaded file</h1>");
	await preview.service.navigate(caller, { direction: "reload" });
	await until(async () => (await renderer.backend.request("pageState", { tabId: previewTabId })).title === "Workspace edited", "reloading reads the edited file");
	// Previewing again replaces the earlier preview window instead of adding one per call.
	assert.match(await preview.service.openPreview(caller, { path: "demo.html" }), /earlier preview was closed/);
	const secondId = preview.service.current.get(caller.session);
	assert.notEqual(secondId, previewTabId);
	await until(() => !preview.service.profiles.has(renderer.name), "the earlier preview browser is released");
	assert.equal(preview.service.tabs.has(original.tabId), true, "the agent's ordinary tab is untouched");
	const secondProfile = preview.service.tabs.get(secondId).profile;
	await preview.service.closeTab(caller, { tab: secondId });
	await until(() => !preview.service.profiles.has(secondProfile), "closing the preview releases its browser");
});

before(async () => {
	if (!enabled) return;
	// A stand-in for the desktop file dialog: it "chooses" a test file.
	const { mkdtempSync, writeFileSync, chmodSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "dbr-picker-"));
	writeFileSync(join(dir, "user-picked.pdf"), "%PDF-1.4 user");
	writeFileSync(join(dir, "picker"), `#!/bin/sh\necho ${join(dir, "user-picked.pdf")}\n`);
	chmodSync(join(dir, "picker"), 0o755);
	process.env.DSH_BROWSER_FILE_PICKER = join(dir, "picker");
	h = await setup({ display: "host", viewportWidth: 900, viewportHeight: 650 });
});
after(async () => { await h?.teardown(); });

test("window mode: agents share one window's tabs; user input pauses and resumes them", { timeout: 120_000, skip: !enabled && "set DSH_BROWSER_TEST_DISPLAY=host in a desktop session" }, async () => {
	assert.equal(h.service.windowMode, true);
	const A = h.caller("win-A"), B = h.caller("win-B");
	await h.service.openTab(A, { url: h.site.base + "/account" });
	await h.service.openTab(B, { url: h.site.base + "/" });
	const tabA = [...h.service.tabs.values()].find((t) => t.owner === "win-A");
	const tabB = [...h.service.tabs.values()].find((t) => t.owner === "win-B");
	const backend = h.service.profiles.get("default").backend;
	assert.match(await h.service.status(A), /windows on this computer's desktop/);

	// Both agents work side by side in tabs of one window (background tabs are brought forward).
	for (let i = 0; i < 2; i++) {
		assert.match((await h.service.screenshot(A, {})).text, /Screenshot shot_/);
		assert.match((await h.service.screenshot(B, {})).text, /Screenshot shot_/);
	}
	let o = await h.service.observe(A, {});
	assert.match(o, /Sign-in form detected/);

	// Tab marks: the tab each agent is working in has a dot on its icon showing its state.
	const markOf = async (tabId) => (await backend.request("markState", {}))[tabId];
	const mark = async (tabId, kind) => {
		let m;
		for (let i = 0; i < 40 && (m = await markOf(tabId)) !== kind; i++) await sleep(250);
		assert.equal(m, kind, `tab ${tabId} shows ${kind}`);
		return m;
	};
	await mark(tabA.tabId, "working");
	await mark(tabB.tabId, "working");
	for (const [tabId, m] of Object.entries(await backend.request("markState", {}))) if (m) assert.ok(h.service.tabs.get(tabId)?.owner, "only agent tabs are marked");
	// The mark follows the tab the agent acts in, also one it reaches by id without
	// selecting it, and moving the mark never moves tabs.
	await h.service.openTab(A, { url: h.site.base + "/" });
	const tabA2 = [...h.service.tabs.values()].find((t) => t.owner === "win-A" && t !== tabA);
	await mark(tabA2.tabId, "working");
	const order = async () => (await backend.request("tabs", {})).sort((x, y) => x.index - y.index).map((x) => x.tabId).join(",");
	const placed = await order();
	await h.service.observe(A, { tab: tabA.tabId }); // the selected tab stays tabA2
	await mark(tabA.tabId, "working");
	await mark(tabA2.tabId, null);
	assert.equal(await order(), placed, "tabs keep their places");
	await h.service.closeTab(A, { tab: tabA2.tabId });
	h.service.selectTab(A, tabA.tabId);
	o = await h.service.observe(A, {});

	// Agent actions do not count as the user's.
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "textbox", "User") });
	await sleep(800);
	assert.equal(tabA.human, null, "the agent's own click must not pause it");

	// Looking at the tab is not working in it: a click on empty page space with Alt held
	// (switching into the window) changes nothing, so the observation stays valid.
	const epoch = tabA.controlEpoch;
	await backend.request("humanInput", { tabId: tabA.tabId, type: "click", x: 0.5, y: 0.9, modifiers: ["Alt"] });
	await sleep(2000); // past the window in which a following page change would still count
	assert.equal(tabA.controlEpoch, epoch, "a focus click on empty space is attention, not input");
	assert.equal(tabA.human, null);

	// Real input in the window (a key in the field the agent focused) does not block agent A:
	// its earlier observation goes stale, and a fresh one works straight away.
	await backend.request("humanInput", { tabId: tabA.tabId, type: "key", key: "Backspace" });
	await sleep(600);
	assert.equal(tabA.human, null, "user input does not pause the agent");
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Sign in") })), "STALE_OBSERVATION");
	o = await h.service.observe(A, {});
	assert.match(o, /clicked or typed in this tab/);
	assert.match(await h.service.observe(B, {}), /Observation obs_/, "other agents are unaffected");

	// Takeover: the window comes forward; user input then holds control until returned.
	const msg = await h.service.requestTakeover(A, { reason: "Sign in" });
	assert.match(msg, new RegExp(`Takeover requested for tab ${tabA.tabId} \\(profile default\\)`));
	assert.match(msg, /open this page from the chat.s takeover card and answer with Done or Cancel/);
	await mark(tabA.tabId, "ask");
	await backend.request("humanInput", { tabId: tabA.tabId, type: "click", x: 0.5, y: 0.9 });
	await sleep(600);
	assert.ok(tabA.human, "a requested takeover holds the tab once the user works in it");
	await mark(tabA.tabId, "you");
	assert.equal(await code(h.service.observe(A, {})), "HUMAN_CONTROL");
	await sleep(1000);
	assert.ok(tabA.human, "held until Done, however idle the user is");
	await h.service.humanShow("default", tabA.tabId);
	const waiting = h.service.wait(A, { for: "human_return", timeout_s: 10 });
	await h.service.humanControl("default", tabA.tabId, false);
	assert.match(await waiting, /pressed Done/);
	await mark(tabA.tabId, "working"); // back to the agent after Done

	// While the user is active, agents work in the background and never switch the visible tab.
	const front = async () => (await backend.request("tabs", {})).find((x) => x.front)?.tabId;
	await backend.request("humanInput", { tabId: tabA.tabId, type: "click", x: 0.5, y: 0.95 });
	await sleep(600);
	assert.equal(await front(), tabA.tabId, "the user's tab is in front");
	assert.match((await h.service.screenshot(B, {})).text, /Screenshot shot_/, "agent B works in a background tab");
	assert.match(await h.service.observe(B, {}), /Observation obs_/);
	const C = h.caller("win-C");
	await h.service.openTab(C, { url: h.site.base + "/" });
	assert.equal(await front(), tabA.tabId, "a new agent tab opens behind the user's tab");
	assert.match((await h.service.screenshot(C, {})).text, /Screenshot shot_/, "and works there");
	// After 20 s without input, an agent's tab is brought forward so the user can watch.
	// (Simulated: on a desktop in use, real mouse movement over the window counts as activity.)
	await backend.request("forgetUserActivity", {});
	await h.service.observe(B, {});
	await sleep(3000); // once the agent has stayed on it for a moment
	assert.equal(await front(), tabB.tabId, "idle user: the working agent's tab comes forward");
	// An agent going back and forth between tabs (a sign-in pop-up and its page, or two agents)
	// does not switch the window's tab at every step, and remote pictures never switch it.
	let raises = await backend.request("raiseCount", {});
	for (let i = 0; i < 6; i++) await h.service.observe(i % 2 ? B : C, {});
	assert.ok(await backend.request("raiseCount", {}) - raises <= 1, "no back and forth");
	raises = await backend.request("raiseCount", {});
	for (let i = 0; i < 4; i++) await h.service.humanFrame("default", tabA.tabId, {});
	assert.equal(await backend.request("raiseCount", {}), raises, "remote pictures do not switch the window's tab");

	// Resizing the window resizes the agents' pages, like any browser.
	const size = (text) => text.match(/Viewport (\d+)x(\d+)/).slice(1).map(Number);
	const [w0] = size(await h.service.observe(B, {}));
	await backend.request("windowSize", { width: 1300, height: 900 });
	await sleep(2500);
	const [w1, h1] = size(await h.service.observe(B, {}));
	assert.ok(w1 > w0 + 200 && h1 > 600, `page grew with the window: ${w0} -> ${w1}x${h1}`);
	assert.match((await h.service.screenshot(B, {})).text, /Screenshot shot_/, "and still works in the background");
	// The window's size is remembered for the next launch (so a restart resizes nothing).
	const { readFileSync, readdirSync } = await import("node:fs");
	const { join } = await import("node:path");
	const profileDir = h.service.profileDir("default");
	assert.ok(readdirSync(profileDir).includes("window.json"));
	assert.deepEqual(JSON.parse(readFileSync(join(profileDir, "window.json"), "utf8")), { width: 1300, height: 900, state: "normal" });

	// The user's own click on an upload button gets a desktop file dialog (stand-in here),
	// and the chosen file reaches the page; the agent is not blocked by the chooser afterwards.
	await h.service.navigate(B, { url: h.site.base + "/picker?big=1" });
	await h.service.observe(B, {});
	await sleep(800); // clicks right after an agent action count as the agent's
	await backend.request("humanInput", { tabId: tabB.tabId, type: "click", x: 0.02, y: 0.02 });
	let title = "";
	for (let i = 0; i < 40 && !/^got /.test(title); i++) { await sleep(250); title = (await h.service.observe(B, {}).catch(() => "")).match(/Page: "([^"]*)"/)?.[1] ?? ""; }
	assert.equal(title, "got user-picked.pdf", "the file chosen in the desktop dialog reached the page");

	// Scrolling an agent's tab changes nothing for the agent.
	await h.service.humanInput("default", tabB.tabId, { type: "wheel", deltaY: 200 });
	assert.equal(tabB.human, null);
	assert.match(await h.service.observe(B, {}), /Observation obs_/);

	// A click on a plain area still counts when the page reacts to it (judged by effect).
	await h.service.navigate(B, { url: h.site.base + "/plain-effect" });
	const plain = await h.service.observe(B, {});
	await sleep(800); // clicks right after an agent action count as the agent's
	await backend.request("humanInput", { tabId: tabB.tabId, type: "click", x: 0.5, y: 0.2 });
	await sleep(600);
	assert.equal(await code(h.service.act(B, { observation: obsId(plain), action: "click", ref: refOf(plain, "button", "Noop") })), "STALE_OBSERVATION");

	// The mark is put back after each page load, switches the page's own icon off while it
	// lasts and restores it after; bot-check pages are never marked.
	await h.service.navigate(B, { url: h.site.base + "/iconpage" });
	await mark(tabB.tabId, "working");
	assert.deepEqual(await backend.request("iconLinks", { tabId: tabB.tabId }), ["dsh-icon-off", "mark:icon"]);
	await h.service.navigate(B, { url: h.site.base + "/check" });
	await sleep(2500);
	assert.equal(await markOf(tabB.tabId), null, "a bot-check page is left alone");
	assert.deepEqual(await backend.request("iconLinks", { tabId: tabB.tabId }), ["icon"]);
	await h.service.navigate(B, { url: h.site.base + "/iconpage" });
	await mark(tabB.tabId, "working");
	h.service.configure({ ...h.service.config, markAgentTabs: false }, h.service.root);
	await mark(tabB.tabId, null);
	assert.deepEqual(await backend.request("iconLinks", { tabId: tabB.tabId }), ["icon"], "the page's own icon is back");

	// Reliability: a short sign-in page with a captcha notice is not a check page; a page
	// that rewrites its head after loading gets the mark back by itself.
	h.service.configure({ ...h.service.config, markAgentTabs: true }, h.service.root);
	await h.service.navigate(B, { url: h.site.base + "/signin-notice" });
	await mark(tabB.tabId, "working");
	await h.service.navigate(B, { url: h.site.base + "/rewrite-head" });
	await mark(tabB.tabId, "working");
	await sleep(2000); // the page has replaced its head, mark included
	await mark(tabB.tabId, "working");
	assert.deepEqual(await backend.request("iconLinks", { tabId: tabB.tabId }), ["dsh-icon-off", "mark:icon"]);
	// While its agent is in a turn, the tab stays marked however long the model thinks
	// between actions; when the turn ends the mark goes.
	tabB.agentAt = Date.now() - 120_000;
	h.service.agentBusy = () => true;
	await sleep(2500);
	assert.equal(await markOf(tabB.tabId), "working", "still marked while the agent thinks");
	h.service.agentBusy = () => false;
	await mark(tabB.tabId, null);
	h.service.agentBusy = undefined;
	assert.equal(await markOf(tabB.tabId), null, "without that signal, 90 s after the last action");
});
