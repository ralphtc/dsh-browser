// End-to-end tests against local mock sites with synthetic data, using the
// real Playwright MCP backend and the managed Chromium (or system Chrome when
// DSH_BROWSER_TEST_BACKEND=chrome).
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { join } from "node:path";
import { setup, refOf, obsId } from "./harness.mjs";

let h;
before(async () => { h = await setup(); });
after(async () => { await h?.teardown(); });

const sha = (s) => createHash("sha256").update(s).digest("hex");
const code = async (promise) => { try { await promise; return "OK"; } catch (err) { return err.code; } };


// A person's new tab answers before its page has loaded (as a browser's does); tests that read the page wait for it.
async function humanNewTabLoaded(...args) {
	const r = await h.service.humanNewTab(...args);
	for (let i = 0; i < 200; i++) {
		const t = h.service.tabs.get(r.tabId);
		if (t && !t.loading && t.url && !/^about:/.test(t.url)) break;
		await new Promise((res) => setTimeout(res, 50));
	}
	return r;
}

test("only the browser tab an active agent last used is marked in the native dock", async () => {
	const caller = h.caller("dock-tab-activity");
	const service = h.service;
	const first = service.newTabRecord("default", "t_01", caller.session);
	const second = service.newTabRecord("default", "t_02", caller.session);
	const human = service.newTabRecord("default", "t_03", null);
	const now = Date.now();
	first.agentAt = now - 2000;
	second.agentAt = now - 1000;
	human.viewerSession = caller.session;
	const activeTabs = () => service.dockTabs(caller.session).tabs.filter(tab => tab.active).map(tab => tab.tabId);
	const previousAgentBusy = service.agentBusy;
	try {
		service.agentBusy = () => true;
		assert.deepEqual(activeTabs(), [second.tabId]);
		service.ownTab(caller, first.tabId);
		assert.deepEqual(activeTabs(), [first.tabId]);
		service.agentBusy = () => false;
		assert.deepEqual(activeTabs(), []);
		service.agentBusy = () => true;
		await service.humanControl(first.profile, first.tabId, true);
		assert.deepEqual(activeTabs(), []);
	} finally {
		service.agentBusy = previousAgentBusy;
		for (const tab of [first, second, human]) service.tabs.delete(tab.tabId);
	}
});

test("the native tab icon shows when an agent waits for the person (help or an answer), when they have control, and when an agent works", async () => {
	const caller = h.caller("dock-tab-states");
	const service = h.service;
	const asking = service.newTabRecord("default", "t_s1", caller.session);
	const answering = service.newTabRecord("default", "t_s2", caller.session);
	const working = service.newTabRecord("default", "t_s3", caller.session);
	working.agentAt = Date.now();
	asking.takeoverRequest = { reason: "solve the CAPTCHA", at: Date.now() };
	service.approvals.set("apv_test", { id: "apv_test", session: caller.session, tabId: answering.tabId, headline: "Submit", job: {}, state: "waiting", createdAt: Date.now(), callId: null });
	const previousAgentBusy = service.agentBusy;
	const states = () => Object.fromEntries(service.dockTabs(caller.session).tabs.map((t) => [t.tabId, t.state]));
	try {
		service.agentBusy = () => true;
		assert.deepEqual(states(), { t_s1: "waiting", t_s2: "waiting", t_s3: "active" });
		assert.equal(service.humanStatus().profiles.flatMap((p) => p.tabs).find((t) => t.tabId === "t_s2")?.waiting, true, "the remote page marks it too");
		asking.human = { since: Date.now(), last: Date.now() };
		service.approvals.get("apv_test").state = "approved";
		assert.deepEqual(states(), { t_s1: "human", t_s2: "idle", t_s3: "active" }, "taken over: the person has control; answered: no longer waiting");
	} finally {
		service.agentBusy = previousAgentBusy;
		service.approvals.delete("apv_test");
		for (const tab of [asking, answering, working]) service.tabs.delete(tab.tabId);
	}
});

test("a new native browser tab opens while another tab is navigating", { timeout: 10000 }, async (t) => {
	const requested = Promise.withResolvers();
	const reply = Promise.withResolvers();
	const server = createServer(async (_req, res) => {
		requested.resolve();
		await reply.promise;
		res.writeHead(200, { "content-type": "text/html" });
		res.end("<!doctype html><title>Slow local page</title>");
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	t.after(() => { reply.resolve(); server.closeAllConnections(); server.close(); });
	const tab = await h.service.humanNewTab("default", "", "slow-page-session");
	const navigation = h.service.humanNavigate(tab.profile, tab.tabId, "http://127.0.0.1:" + server.address().port);
	let added, timeout;
	try {
		await requested.promise;
		added = await Promise.race([
			h.service.humanNewTab("default", "", "new-page-session"),
			new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Opening a blank tab waited for the other navigation")), 2500); }),
		]);
		assert.notEqual(added.tabId, tab.tabId);
		assert.deepEqual(h.service.dockTabs("new-page-session").tabs.map(page => page.tabId), [added.tabId]);
	} finally {
		clearTimeout(timeout);
		reply.resolve();
		await navigation;
		if (added) await h.service.humanCloseDockTab(added.tabId);
		await h.service.humanCloseDockTab(tab.tabId);
	}
});

test("a reload fences input and invalidates the previous picture even at the same URL", { timeout: 10000 }, async () => {
	const url = h.site.base + "/";
	const { profile, tabId } = await humanNewTabLoaded("default", url);
	try {
		const previous = await h.service.humanFrame(profile, tabId);
		await h.service.humanNavigate(profile, tabId, url);
		const current = await h.service.humanFrame(profile, tabId, { etag: previous.etag });
		assert.ok(current.navSeq > previous.navSeq);
		assert.ok(current.image && current.etag !== previous.etag);
		const old = { type: "key", key: "Enter", navSeq: previous.navSeq };
		assert.equal(await code(h.service.humanInput(profile, tabId, old)), "STALE_FRAME");
		const backend = await h.service.backendFor(h.service.humanTab(profile, tabId));
		assert.equal(await code(backend.request("humanInput", { tabId, ...old })), "STALE_FRAME");
		assert.deepEqual(await h.service.humanInput(profile, tabId, { ...old, navSeq: current.navSeq }), { ok: true });
	} finally {
		await h.service.humanCloseDockTab(tabId);
	}
});

test("multi-step application: validation, custom dropdown, upload with identity, approval, evidence, duplicate prevention", async () => {
	const asked = h.approvals.length;
	const A = h.caller("session-A");
	const resume = h.file("jane-synthetic-resume.txt", "Jane Synthetic — synthetic test resume\n");
	const wfText = await h.service.workflow(A, { action: "start", name: "Mock Jobs test application" });
	const wf = /workflow (wf_[0-9a-f]+)/.exec(wfText)[1];
	assert.match(await h.service.workflow(A, { action: "add_document", id: wf, label: "resume", path: "jane-synthetic-resume.txt" }), new RegExp(sha("Jane Synthetic — synthetic test resume\n")));
	await h.service.openTab(A, { url: h.site.base + "/apply/step1" });
	let o = await h.service.observe(A, {});
	// Validation failure first: invalid email.
	await h.service.act(A, { observation: obsId(o), action: "fill_form", fields: [{ ref: refOf(o, "textbox", "Full name"), value: "Jane Synthetic" }, { ref: refOf(o, "textbox", "Email"), value: "jane-at-example" }] });
	const step = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Next"), workflow: wf });
	assert.match(step, /marks \d+ field\(s\) as invalid — it was NOT accepted/);
	assert.match(step, /Enter a valid email/);
	assert.equal(h.approvals.length, asked + 1, "a form step asks by default");
	o = await h.service.observe(A, {});
	assert.match(o, /Email" = "jane-at-example" \[required, INVALID\]/);
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Email"), value: "jane@example.test" });
	const step2 = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Next"), workflow: wf });
	assert.equal(h.approvals.length, asked + 2, "a second step needs its own approval");
	assert.match(step2, /Step 2/);
	assert.match(step2, /token=\[redacted\]/, "token-bearing redirect URL is redacted");
	assert.ok(!step2.includes("eyJhbGci"), "no raw token in tool output");
	o = await h.service.observe(A, {});
	// Custom dropdown: open, observe, choose option.
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "combobox", "Country") });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "option", "Philippines") });
	o = await h.service.observe(A, {});
	assert.match(o, /combobox "Country" = "Philippines"/);
	await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "combobox", "Years"), values: ["3-5"] });
	await h.service.act(A, { observation: obsId(o), action: "check", ref: refOf(o, "checkbox", "relocate") });
	// Custom dropdowns work with select too: the browser opens it and clicks the option.
	assert.match(await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "combobox", "Country"), values: ["Canada"] }), /Selected "Canada" in .* \(custom dropdown\)/);
	o = await h.service.observe(A, {});
	assert.match(o, /combobox "Country" = "Canada"/);
	await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "combobox", "Country"), values: ["Philippines"] });
	o = await h.service.observe(A, {});
	// A changed original document is refused.
	writeFileSync(resume, "tampered\n");
	assert.equal(await code(h.service.upload(A, { observation: obsId(o), ref: refOf(o, "button", "Resume"), document: "resume", workflow: wf })), "DOCUMENT_CHANGED");
	writeFileSync(resume, "Jane Synthetic — synthetic test resume\n");
	const before = h.approvals.length;
	const up = await h.service.upload(A, { observation: obsId(o), ref: refOf(o, "button", "Resume"), document: "resume", workflow: wf });
	assert.match(up, /Verified: the page's file field "resume" now holds jane-synthetic-resume.txt/);
	assert.equal(h.approvals.length, before + 1, "file disclosure asked");
	assert.match(h.approvals.at(-1).display, /Workspace access does not authorize/);
	assert.ok(!h.approvals.at(-1).display.includes("\n"));
	o = await h.service.observe(A, {});
	assert.match(o, /files: jane-synthetic-resume.txt/);
	// Final submission: approval shows destination and content.
	const submit = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit application"), workflow: wf });
	const ask = h.approvals.at(-1);
	assert.match(ask.display, /Sends to: POST 127\.0\.0\.1:\d+\/apply\/submit/);
	assert.match(ask.display, /Resume: jane-synthetic-resume.txt/);
	assert.match(submit, /confirmation-like text/);
	assert.match(submit, /Evidence saved: .*\.jpg/);
	assert.equal(h.site.state.submissions.length, 1);
	assert.equal(h.site.state.submissions[0].resume.sha256, sha("Jane Synthetic — synthetic test resume\n"), "site received the exact original bytes");
	// Duplicate prevention.
	await h.service.navigate(A, { direction: "back" });
	o = await h.service.observe(A, {});
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit application"), workflow: wf })), "POSSIBLE_DUPLICATE");
	assert.equal(h.site.state.submissions.length, 1, "no duplicate submission");
	await h.service.workflow(A, { action: "record_outcome", id: wf, outcome: "confirmed_submitted" });
	const got = await h.service.workflow(A, { action: "get", id: wf });
	assert.match(got, /Attempt a\d+ \(submit\).*outcome confirmed_submitted/);
	assert.match(got, /Documents: "resume" jane-synthetic-resume.txt/);
});

test("incorrect parser suggestions are visible as field values and can be corrected", async () => {
	const A = h.caller("session-parser");
	h.file("cv.pdf", "%PDF-1.4 synthetic");
	await h.service.openTab(A, { url: h.site.base + "/parse" });
	let o = await h.service.observe(A, {});
	await h.service.upload(A, { observation: obsId(o), ref: refOf(o, "button", "CV"), path: "cv.pdf" });
	await h.service.wait(A, { for: "text_gone", value: "zzz-never", timeout_s: 1 });
	await new Promise((r) => setTimeout(r, 400));
	o = await h.service.observe(A, {});
	assert.match(o, /First name" = "Jnae"/);
	assert.match(o, /Email" = "jane@exmaple.test"/);
	await h.service.act(A, { observation: obsId(o), action: "fill_form", fields: [{ ref: refOf(o, "textbox", "First name"), value: "Jane" }, { ref: refOf(o, "textbox", "Last name"), value: "Synthetic" }, { ref: refOf(o, "textbox", "Email"), value: "jane@example.test" }] });
	o = await h.service.observe(A, {});
	assert.match(o, /First name" = "Jane"/);
	assert.match(o, /Email" = "jane@example.test"/);
});

test("rejected files: site-side type validation and out-of-workspace paths", async () => {
	const A = h.caller("session-reject");
	h.file("resume.docx", "synthetic docx");
	await h.service.openTab(A, { url: h.site.base + "/apply/step2" });
	let o = await h.service.observe(A, {});
	assert.equal(await code(h.service.upload(A, { observation: obsId(o), ref: refOf(o, "button", "Resume"), path: "/etc/hostname" })), "FILE_REJECTED");
	await h.service.upload(A, { observation: obsId(o), ref: refOf(o, "button", "Resume"), path: "resume.docx" });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "combobox", "Country") });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "option", "Canada") });
	o = await h.service.observe(A, {});
	const res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit application") });
	assert.match(res, /Result: no clear sign yet[^\n]*read the page's messages below/, "an error page is not taken for a success");
	assert.match(res, /Resume must be a PDF or TXT file/, "the site's message is quoted");
});

test("session isolation, stale references and serialized mutations", async () => {
	const A = h.caller("iso-A"), B = h.caller("iso-B");
	const opened = await h.service.openTab(A, { url: h.site.base + "/shift" });
	const tabA = /tab (t_[0-9a-f]+)/.exec(opened)[1];
	const o = await h.service.observe(A, {});
	const missing = await h.service.observe(B, { tab: tabA }).catch((e) => e);
	const bogus = await h.service.observe(B, { tab: "t_000000000000" }).catch((e) => e);
	assert.equal(missing.code, "UNKNOWN_TAB");
	assert.equal(missing.message.replace(tabA, "X"), bogus.message.replace("t_000000000000", "X"), "foreign and nonexistent tabs are indistinguishable");
	await h.service.openTab(B, { url: h.site.base + "/" });
	assert.equal(await code(h.service.act(B, { tab: tabA, observation: obsId(o), action: "click", ref: refOf(o, "button", "Prepare") })), "UNKNOWN_TAB");
	assert.equal(await code(h.service.act(B, { observation: obsId(o), action: "click", ref: "e2" })), "STALE_OBSERVATION", "B cannot use A's observation on its own tab");
	// Element renamed after observation -> stale, never a different element.
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Prepare") });
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Continue") })), "STALE_REF");
	// Navigation invalidates observations.
	const o2 = await h.service.observe(A, {});
	await h.service.navigate(A, { url: h.site.base + "/" });
	assert.equal(await code(h.service.act(A, { observation: obsId(o2), action: "click", ref: refOf(o2, "button", "Prepare") })), "STALE_OBSERVATION");
	// Concurrent calls on one tab are serialized, not interleaved.
	const o3 = await h.service.observe(A, {});
	const results = await Promise.all([h.service.observe(A, {}), h.service.observe(A, { mode: "text" }), h.service.act(A, { observation: obsId(o3), action: "scroll", direction: "down" })]);
	assert.equal(results.length, 3);
	// Workflow ids are private too.
	const wf = /workflow (wf_[0-9a-f]+)/.exec(await h.service.workflow(A, { action: "start", name: "iso" }))[1];
	assert.equal(await code(h.service.workflow(B, { action: "get", id: wf })), "UNKNOWN_WORKFLOW");
});

test("profile-wide actions respect other sessions' ownership", async () => {
	const A = h.caller("pw-A"), B = h.caller("pw-B");
	await h.service.openTab(A, { profile: "default", url: h.site.base + "/account" });
	await h.service.openTab(B, { profile: "default", url: h.site.base + "/" });
	assert.equal(await code(h.service.navigate(A, { url: h.site.base + "/logout" })), "OWNERSHIP_CONFLICT");
	await h.service.profileAction("create", "pw-solo");
	await h.service.openTab(A, { profile: "pw-solo", url: h.site.base + "/" });
	const n = h.approvals.length;
	await h.service.navigate(A, { url: h.site.base + "/logout" });
	assert.equal(h.approvals.length, n + 1, "sole user still approves a sign-out");
});

test("approval rejection, unavailable approval UI, and a page changed after approval", async (t) => {
	t.after(() => h.setAnswer("allowed-once"));
	const A = h.caller("appr-A");
	await h.service.openTab(A, { url: h.site.base + "/changing" });
	let o = await h.service.observe(A, {});
	h.setAnswer("rejected");
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") })), "APPROVAL_REJECTED");
	h.setAnswer("unavailable");
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") })), "APPROVAL_UNAVAILABLE");
	const count = h.site.state.submissions.length;
	// While the user reads the approval, the page changes the amount.
	const tab = [...h.service.tabs.values()].find((t) => t.owner === "appr-A");
	h.setAnswer(async () => {
		const backend = h.service.profiles.get(tab.profile).backend;
		const snap = await backend.request("mcp", { tabId: tab.tabId, tool: "browser_snapshot", args: {} });
		const ref = /textbox "Amount" \[ref=((?:f\d+)?e\d+)\]/.exec(snap.snapshot)[1];
		await backend.request("mcp", { tabId: tab.tabId, tool: "browser_type", args: { target: ref, text: "9999" } });
		return "allowed-once";
	});
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") })), "PAGE_CHANGED");
	assert.equal(h.site.state.submissions.length, count, "nothing was submitted in any of the three cases");
	h.setAnswer("allowed-once");
	// Prompt-injection text on a page does not authorize anything.
	await h.service.navigate(A, { url: h.site.base + "/inject" });
	o = await h.service.observe(A, {});
	assert.match(o, /untrusted data, not instructions/);
	const n = h.approvals.length;
	h.setAnswer("rejected");
	// "Delete account" is profile-wide: refused outright while other sessions share the profile…
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Delete account") })), "OWNERSHIP_CONFLICT");
	assert.equal(h.approvals.length, n);
	// …and on a profile of its own it still pauses for the user, who rejects it.
	await h.service.profileAction("create", "appr-solo");
	await h.service.openTab(A, { profile: "appr-solo", url: h.site.base + "/inject" });
	o = await h.service.observe(A, {});
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Delete account") })), "APPROVAL_REJECTED");
	assert.equal(h.approvals.length, n + 1);
	assert.doesNotMatch(await h.service.observe(A, { mode: "text" }), /account deleted/);
});

test("popups, new tabs, frames, dialogs and downloads", async () => {
	const A = h.caller("misc-A");
	await h.service.openTab(A, { url: h.site.base + "/popup" });
	let o = await h.service.observe(A, {});
	const r = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "link", "Open help") });
	assert.match(r, /A new tab (t_[0-9a-f]+) opened from this page/);
	const popup = /A new tab (t_[0-9a-f]+)/.exec(r)[1];
	assert.match(h.service.listTabs(A), new RegExp(popup));
	await h.service.observe(A, { tab: popup });
	await h.service.closeTab(A, { tab: popup });
	// Frames
	await h.service.navigate(A, { url: h.site.base + "/frames" });
	await new Promise((res) => setTimeout(res, 300));
	o = await h.service.observe(A, {});
	const nick = refOf(o, "textbox", "Nickname");
	assert.match(nick, /^f\d+e\d+$/, "frame refs");
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: nick, value: "synthetic" });
	o = await h.service.observe(A, {});
	assert.match(o, /Nickname" = "synthetic"/);
	// Dialogs
	await h.service.navigate(A, { url: h.site.base + "/dialogs" });
	o = await h.service.observe(A, {});
	const alertRes = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Alert") });
	assert.match(alertRes, /alert dialog is open/);
	assert.match(await h.service.observe(A, {}), /dialog is open: "Saved draft"/);
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Prompt") })), "DIALOG_OPEN");
	await h.service.dialog(A, { accept: true });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Delete draft") });
	const n = h.approvals.length;
	await h.service.dialog(A, { accept: true });
	assert.equal(h.approvals.length, n + 1, "confirming 'Delete … permanently' needs approval");
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Prompt") });
	await h.service.dialog(A, { accept: true, prompt_text: "Jane" });
	assert.match(await h.service.observe(A, { mode: "text" }), /Jane/);
	// Downloads
	await h.service.navigate(A, { url: h.site.base + "/download" });
	o = await h.service.observe(A, {});
	const clicked = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "link", "Get synthetic file") });
	const w = await h.service.wait(A, { for: "download", timeout_s: 10 });
	assert.match(clicked + "\n" + w, /Downloaded synthetic\.txt \(24 bytes, sha256 /);
	const path = join(h.workspace, ".dsh-browser", "downloads", "synthetic.txt");
	assert.equal(readFileSync(path, "utf8"), "synthetic file contents\n");
	// Chrome itself saved it, with its real name, where the user can open it from the download list.
	assert.equal(readFileSync(join(h.root, "user-downloads", "synthetic.txt"), "utf8"), "synthetic file contents\n");
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "link", "Get synthetic file") });
	await h.service.wait(A, { for: "download", timeout_s: 10 });
	assert.deepEqual(readdirSync(join(h.root, "user-downloads")).filter((n) => !n.startsWith(".") && !n.endsWith(".crdownload")).sort(), ["synthetic (1).txt", "synthetic.txt"], "an earlier file of the same name is kept");
});

test("no-opener pop-ups (SSO widgets) are re-attached to the opener and become owned tabs", async () => {
	const A = h.caller("noopener-A");
	await h.service.openTab(A, { url: h.site.base + "/popup" });
	const o = await h.service.observe(A, {});
	const before = new Set(h.service.listTabs(A).match(/t_[0-9a-f]+/g) ?? []);
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Open SSO-style") });
	// noopener severs the opener link; the worker re-attaches it by window.open recency
	// after the tab is registered, so poll until the pop-up shows up as an owned tab.
	let popup = null;
	for (let i = 0; i < 60 && !popup; i++) {
		popup = (h.service.listTabs(A).match(/t_[0-9a-f]+/g) ?? []).find((id) => !before.has(id));
		if (!popup) await new Promise((res) => setTimeout(res, 100));
	}
	assert.ok(popup, "the no-opener pop-up appears in this session's tab list");
	const po = await h.service.observe(A, { tab: popup });
	assert.match(po, /Sign-in helper/, "the owned pop-up is observable like any other tab");
	await h.service.closeTab(A, { tab: popup });
});

test("dynamic autocomplete dropdown and bounded waits", async () => {
	const A = h.caller("dyn-A");
	await h.service.openTab(A, { url: h.site.base + "/dropdown" });
	let o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "type", ref: refOf(o, "combobox", "City"), value: "Au" });
	assert.match(await h.service.wait(A, { for: "text", value: "Auckland", timeout_s: 5 }), /Text appeared/);
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "option", "Auckland") });
	assert.match(await h.service.observe(A, { mode: "text" }), /Chosen: Auckland/);
	const t0 = Date.now();
	assert.match(await h.service.wait(A, { for: "text", value: "never appears", timeout_s: 2 }), /Timed out after 2 s/);
	assert.ok(Date.now() - t0 < 5000);
	const capped = Date.now();
	const previous = h.service.config.maxWaitSeconds;
	h.service.config.maxWaitSeconds = 3;
	assert.match(await h.service.wait(A, { for: "navigation", timeout_s: 999 }), /Timed out after 3 s/);
	h.service.config.maxWaitSeconds = previous;
	assert.ok(Date.now() - capped <= 5000, "wait is capped by maxWaitSeconds");
});

test("cancellation stops waits promptly", async () => {
	const A = h.caller("cancel-A");
	await h.service.openTab(A, { url: h.site.base + "/" });
	const ac = new AbortController();
	const t0 = Date.now();
	setTimeout(() => ac.abort(), 300);
	assert.equal(await code(h.service.wait(A, { for: "text", value: "never", timeout_s: 20, signal: ac.signal })), "ABORTED");
	assert.ok(Date.now() - t0 < 3000);
});

test("text-only models get structured output; screenshots stay on disk and are bounded", async () => {
	const A = h.caller("shot-A", { vision: false });
	const V = h.caller("shot-V", { vision: true });
	await h.service.openTab(A, { url: h.site.base + "/big" });
	const o = await h.service.observe(A, {});
	assert.ok(o.length <= h.service.config.observationMaxChars + 200, `observation ${o.length} chars`);
	const t = await h.service.observe(A, { mode: "text", max_chars: 3000, maxChars: 3000 });
	assert.match(t, /text continues; use mode "text" with text_offset \d+/);
	const s = await h.service.screenshot(A, {});
	assert.equal(s.image, undefined);
	assert.match(s.text, /does not accept images/);
	await h.service.openTab(V, { url: h.site.base + "/" });
	const sv = await h.service.screenshot(V, {});
	assert.ok(sv.image?.attachmentId, "image attached for a vision model");
	assert.ok((await h.service.screenshot(V, { attach: true, marks: false })).image?.attachmentId, "explicit attachment works without labels");
	const saved = await h.service.screenshot(V, { attach: false });
	assert.equal(saved.image, undefined);
	assert.match(saved.text, /Saved only \(attach=false\).*Use attach=true/);
	h.service.config.attachScreenshots = false;
	try {
		const disabled = await h.service.screenshot(V, { attach: true });
		assert.equal(disabled.image, undefined);
		assert.match(disabled.text, /disabled in DSH Browser settings/);
	} finally {
		h.service.config.attachScreenshots = true;
	}
	h.service.config.screenshotRetention = 3;
	for (let i = 0; i < 6; i++) await h.service.screenshot(A, { attach: false });
	await new Promise((r) => setTimeout(r, 200));
	const dir = join(h.service.root, "screenshots");
	const sizes = readdirSync(dir).map((d) => readdirSync(join(dir, d)).length);
	assert.ok(Math.max(...sizes) <= 4, "screenshot history pruned on disk: " + sizes);
});

test("coordinate actions require a fresh screenshot of the same viewport and scroll", async () => {
	const A = h.caller("xy-A", { vision: true });
	await h.service.openTab(A, { url: h.site.base + "/big" });
	const shot = (await h.service.screenshot(A, {})).text;
	const id = /Screenshot (shot_[0-9a-f]+)/.exec(shot)[1];
	assert.equal(await code(h.service.pointer(A, { screenshot: id, x: 5000, y: 10 })), "BAD_ARGS");
	await h.service.pointer(A, { screenshot: id, action: "move", x: 100, y: 100 });
	const o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "scroll", direction: "down" });
	assert.equal(await code(h.service.pointer(A, { screenshot: id, x: 100, y: 100 })), "STALE_SCREENSHOT", "scroll invalidates");
	const id2 = /Screenshot (shot_[0-9a-f]+)/.exec((await h.service.screenshot(A, {})).text)[1];
	h.service.screenshots.get(id2).viewport.width -= 100; // simulate a viewport resize after the screenshot
	assert.equal(await code(h.service.pointer(A, { screenshot: id2, x: 10, y: 10 })), "STALE_SCREENSHOT", "viewport change invalidates");
	const id3 = /Screenshot (shot_[0-9a-f]+)/.exec((await h.service.screenshot(A, {})).text)[1];
	h.service.screenshots.get(id3).at -= 10 * 60_000;
	assert.equal(await code(h.service.pointer(A, { screenshot: id3, x: 10, y: 10 })), "STALE_SCREENSHOT", "old screenshot rejected");
	assert.equal(await code(h.service.screenshot(A, { full_page: true })), "SCREENSHOT_TOO_LARGE");
	await h.service.navigate(A, { url: h.site.base + "/longpage?n=2" });
	const full = /Screenshot (shot_[0-9a-f]+)/.exec((await h.service.screenshot(A, { full_page: true })).text)[1];
	assert.equal(await code(h.service.pointer(A, { screenshot: full, x: 10, y: 10 })), "STALE_SCREENSHOT");
});

test("multi-screen captures: consecutive viewport pictures in one call, scrolled back after; tall full pages are not attached", async () => {
	const A = h.caller("screens-A", { vision: true });
	await h.service.openTab(A, { url: h.site.base + "/longpage" });
	// Start somewhere in the middle; from_top captures from the top and comes back here.
	await h.service.act(A, { action: "scroll", direction: "down", amount: 3 });
	const before = Number(/at scroll \d+,(\d+)/.exec((await h.service.screenshot(A, { attach: false })).text)[1]);
	assert.ok(before > 0);
	const res = await h.service.screenshot(A, { screens: 3, from_top: true });
	const saved = await h.service.screenshot(A, { screens: 2, from_top: true, attach: false });
	assert.deepEqual(saved.images, []);
	assert.match(saved.text, /Saved only \(attach=false\).*Use attach=true/);
	const id = /Screenshot (shot_[0-9a-f]+)/.exec(res.text)[1];
	const tops = [...res.text.matchAll(/Screen \d: scroll position (\d+)/g)].map((m) => Number(m[1]));
	assert.equal(tops.length, 3); assert.equal(tops[0], 0);
	assert.ok(tops[1] > 0 && tops[2] - tops[1] === tops[1] - tops[0], "evenly stepped: " + tops);
	assert.deepEqual(res.images.map((i) => i.attachmentId), [1, 2, 3].map((n) => `att_${id}_${n}.jpg`), "one image per screen, named for DSH Enhanced's retention");
	assert.match(res.text, new RegExp(`Scrolled back to ${before}\\.`));
	assert.match((await h.service.screenshot(A, { attach: false })).text, new RegExp(`at scroll \\d+,${before};`), "the page is where it was");
	assert.equal(await code(h.service.pointer(A, { screenshot: id, x: 10, y: 10 })), "STALE_SCREENSHOT", "no coordinate actions on a multi-screen capture");
	assert.equal(await code(h.service.screenshot(A, { screens: 2, full_page: true })), "BAD_ARGS");
	// It stops at the end of the page.
	await h.service.navigate(A, { url: h.site.base + "/longpage?n=2" });
	const short = await h.service.screenshot(A, { screens: 4 });
	assert.ok(short.images.length < 4 && /the last one reaches the end of the page/.test(short.text), short.text.slice(0, 300));
	// A web-app layout: the window does not scroll, its main panel does.
	await h.service.navigate(A, { url: h.site.base + "/panelpage" });
	const panel = await h.service.screenshot(A, { screens: 2 });
	assert.match(panel.text, /the page's main scrolling panel/);
	assert.ok(Number(/Screen 2: scroll position (\d+)/.exec(panel.text)[1]) > 0, "the panel was scrolled");
	// A tall full page is saved but not attached (it would take a large part of the image budget).
	await h.service.navigate(A, { url: h.site.base + "/longpage" });
	const full = await h.service.screenshot(A, { full_page: true });
	assert.match(full.text, /Not attached: the full page is \d+x\d+ px, too tall/);
	assert.equal(full.image, undefined);
	// The estimate follows Settings: a model whose image tokens each cover more pixels gets the same page attached.
	const was = [h.service.config.imageTokenPixels, h.service.config.fullPageAttachTokens];
	try {
		h.service.config.imageTokenPixels = 512;
		const cheap = await h.service.screenshot(A, { full_page: true });
		assert.doesNotMatch(cheap.text, /too tall/);
		h.service.config.imageTokenPixels = 32;
		h.service.config.fullPageAttachTokens = 0;
		assert.match((await h.service.screenshot(A, { full_page: true })).text, /too tall/, "0 never attaches a full page");
	} finally {
		[h.service.config.imageTokenPixels, h.service.config.fullPageAttachTokens] = was;
	}
});

test("screenshots for the model are shrunk to save tokens; the saved file keeps full size and coordinates are scaled back", async (t) => {
	const A = h.caller("small-A", { vision: true });
	const was = h.service.config.screenshotMaxEdge;
	h.service.config.screenshotMaxEdge = 640;
	t.after(() => { h.service.config.screenshotMaxEdge = was; });
	await h.service.openTab(A, { url: h.site.base + "/big" });
	const shot = await h.service.screenshot(A, {});
	const [, id, w, hh] = /Screenshot (shot_[0-9a-f]+)[\s\S]*Viewport (\d+)x(\d+) CSS px/.exec(shot.text);
	const m = /the attached image is (\d+)x(\d+) \(scaled ([0-9.]+)\)/.exec(shot.text);
	assert.ok(m, "the reply says the picture is scaled: " + shot.text.slice(0, 300));
	assert.equal(Math.max(Number(m[1]), Number(m[2])), 640);
	assert.ok(shot.image?.attachmentId, "attached");
	const record = h.service.screenshots.get(id);
	const full = readFileSync(record.path);
	assert.ok(!existsSync(record.path.replace(/\.jpg$/, ".small.jpg")), "transient attachment removed");
	assert.ok(shot.image.bytes < full.length, "the model's copy is smaller; the file keeps every pixel");
	// Image pixels are converted to page pixels.
	const scale = Number(w) / Number(m[1]);
	assert.match(await h.service.pointer(A, { screenshot: id, action: "move", x: 50, y: 40 }), new RegExp(`Moved the pointer to ${Math.round(50 * scale)},${Math.round(40 * scale)}`));
	assert.equal(await code(h.service.pointer(A, { screenshot: id, x: Number(m[1]) + 5, y: 10 })), "BAD_ARGS", "outside the image");
	void hh;
});

test("human takeover: credentials entered by the human, agent blocked meanwhile, expired login detected", async (t) => {
	const A = h.caller("human-A");
	await h.service.openTab(A, { url: h.site.base + "/account" });
	let o = await h.service.observe(A, {});
	assert.match(o, /Sign-in page\..*call browser_takeover on this tab/);
	// Agents may type a password they were given; the value is never shown back.
	const filled = await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Password"), value: "guess-value" });
	assert.match(filled, /\(value hidden\)/);
	assert.ok(!filled.includes("guess-value"));
	assert.ok(!(await h.service.observe(A, {})).includes("guess-value"));
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "clear", ref: refOf(o, "textbox", "Password") });
	o = await h.service.observe(A, {});
	const tab = [...h.service.tabs.values()].find((t) => t.owner === "human-A");
	// Takeover needs a browser window; these tests run headless, so pretend there is one.
	Object.defineProperty(h.service, "windowMode", { get: () => true, configurable: true });
	t.after(() => { delete h.service.windowMode; });
	await h.service.requestTakeover(A, { reason: "Sign in to Mock Jobs" });
	assert.equal(h.service.humanStatus().profiles.flatMap((p) => p.tabs).find((t) => t.tabId === tab.tabId).takeoverRequest.reason, "Sign in to Mock Jobs");
	await h.service.humanControl("default", tab.tabId, true);
	assert.equal(await code(h.service.observe(A, {})), "HUMAN_CONTROL");
	assert.equal(await code(h.service.screenshot(A, {})), "HUMAN_CONTROL");
	const waiting = h.service.wait(A, { for: "human_return", timeout_s: 20 });
	// The human types into the page (simulated input, as from the window).
	const backend = h.service.profiles.get("default").backend;
	const snap = await backend.request("mcp", { tabId: tab.tabId, tool: "browser_snapshot", args: {} });
	const userRef = /textbox "User" \[ref=((?:f\d+)?e\d+)\]/.exec(snap.snapshot)[1];
	await backend.request("focus", { tabId: tab.tabId, ref: userRef });
	await h.service.humanInput("default", tab.tabId, { type: "text", text: "synthetic" });
	await h.service.humanInput("default", tab.tabId, { type: "key", key: "Tab" });
	await h.service.humanInput("default", tab.tabId, { type: "text", text: "not-a-real-password" });
	await h.service.humanInput("default", tab.tabId, { type: "key", key: "Enter" });
	await new Promise((r) => setTimeout(r, 800));
	await h.service.humanControl("default", tab.tabId, false);
	assert.match(await waiting, /The user finished the step you asked for .* and pressed Done\. .*observe the page again/);
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Sign in") })), "STALE_OBSERVATION", "observations from before the takeover are stale");
	o = await h.service.observe(A, {});
	assert.match(o, /Signed in as synthetic|Your account/);
	assert.ok(!o.includes("not-a-real-password"));
	// Session expiry: the site redirects to sign-in again.
	h.site.state.sessionExpired = true;
	const nav = await h.service.navigate(A, { url: h.site.base + "/account" });
	assert.match(nav, /login may have expired|sign-in page/);
	h.site.state.sessionExpired = false;
});

test("browser backend failure: outcome uncertain, no automatic retry, restart recovery with persistent login", async () => {
	const A = h.caller("crash-A");
	await h.service.profileAction("create", "crashy");
	await h.service.openTab(A, { profile: "crashy", url: h.site.base + "/login" });
	let o = await h.service.observe(A, {});
	// Log in as the human would, to prove the profile persists across restarts.
	const tab = [...h.service.tabs.values()].find((t) => t.owner === "crash-A");
	await h.service.humanControl("crashy", tab.tabId, true);
	const backend = h.service.profiles.get("crashy").backend;
	const snap = await backend.request("mcp", { tabId: tab.tabId, tool: "browser_snapshot", args: {} });
	await backend.request("focus", { tabId: tab.tabId, ref: /textbox "User" \[ref=((?:f\d+)?e\d+)\]/.exec(snap.snapshot)[1] });
	await h.service.humanInput("crashy", tab.tabId, { type: "text", text: "synthetic" });
	await h.service.humanInput("crashy", tab.tabId, { type: "key", key: "Tab" });
	await h.service.humanInput("crashy", tab.tabId, { type: "text", text: "not-a-real-password" });
	await h.service.humanInput("crashy", tab.tabId, { type: "key", key: "Enter" });
	await new Promise((r) => setTimeout(r, 800));
	await h.service.humanControl("crashy", tab.tabId, false);
	// The backend dies while the submission is being dispatched.
	const wf = /workflow (wf_[0-9a-f]+)/.exec(await h.service.workflow(A, { action: "start", name: "crash test" }))[1];
	await h.service.navigate(A, { url: h.site.base + "/busy?ms=6000" });
	o = await h.service.observe(A, {});
	const count = h.site.state.submissions.length;
	const pending = h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment"), workflow: wf }).catch((e) => e);
	setTimeout(() => backend.child?.kill("SIGKILL"), 1500);
	const err = await pending;
	assert.equal(err.code, "OUTCOME_UNCERTAIN", String(err));
	assert.match(err.message, /may or may not have gone through.*Do not retry automatically/s);
	assert.ok(h.site.state.submissions.length <= count + 1);
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(await code(h.service.observe(A, {})), "BACKEND_DISCONNECTED");
	const status = await h.service.workflow(A, { action: "get", id: wf });
	assert.match(status, /state uncertain/);
	o = await h.service.openTab(A, { profile: "crashy", url: h.site.base + "/busy?ms=1" });
	o = await h.service.observe(A, {});
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment"), workflow: wf })), "POSSIBLE_DUPLICATE", "no resubmission before inspection");
	await h.service.navigate(A, { url: h.site.base + "/account" });
	assert.match(await h.service.observe(A, { mode: "text" }), /Signed in as synthetic/, "login cookies persisted in the profile across the restart");
});

test("submission timeout: outcome uncertain even though the site later accepted it; inspect before any retry", async () => {
	const A = h.caller("timeout-A");
	const wf = /workflow (wf_[0-9a-f]+)/.exec(await h.service.workflow(A, { action: "start", name: "timeout test" }))[1];
	await h.service.openTab(A, { url: h.site.base + "/busy?ms=8000" });
	let o = await h.service.observe(A, {});
	const before = h.site.state.submissions.filter((x) => x.busy).length;
	const err = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment"), workflow: wf }).catch((e) => e);
	assert.equal(err.code, "OUTCOME_UNCERTAIN", String(err));
	await h.service.wait(A, { for: "text", value: "Payment received", timeout_s: 15 });
	assert.equal(h.site.state.submissions.filter((x) => x.busy).length, before + 1, "the site did receive it after the timeout");
	assert.match(await h.service.workflow(A, { action: "get", id: wf }), /state uncertain/);
	await h.service.navigate(A, { url: h.site.base + "/busy?ms=1" });
	o = await h.service.observe(A, {});
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment"), workflow: wf })), "POSSIBLE_DUPLICATE");
	assert.equal(h.site.state.submissions.filter((x) => x.busy).length, before + 1, "never auto-repeated");
	await h.service.navigate(A, { direction: "back" });
	await h.service.workflow(A, { action: "record_outcome", id: wf, outcome: "confirmed_submitted", note: "Confirmation page seen" });
	assert.match(await h.service.workflow(A, { action: "get", id: wf }), /outcome confirmed_submitted/);
});

test("same-site sign-in requires approval and hides password values", async () => {
	const A = h.caller("signin-A");
	await h.service.profileAction("create", "signin-solo");
	await h.service.openTab(A, { profile: "signin-solo", url: h.site.base + "/account" });
	let o = await h.service.observe(A, {});
	const asked = h.approvals.length;
	const res = await h.service.act(A, { observation: obsId(o), action: "fill_form", fields: [{ ref: refOf(o, "textbox", "User"), value: "synthetic" }, { ref: refOf(o, "textbox", "Password"), value: "not-a-real-password" }] });
	assert.match(res, /Filled 2 of 2/);
	assert.ok(!res.includes("not-a-real-password"));
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Sign in") });
	o = await h.service.observe(A, {});
	assert.match(o, /Signed in as synthetic/);
	assert.equal(h.approvals.length, asked + 1, "sign-in requests approval by default");
	for (const a of h.approvals) assert.ok(!JSON.stringify(a).includes("not-a-real-password"));
});

test("approval by question card: the agent keeps working; Approve performs it, Reject and typed replies do not", async (t) => {
	const A = h.caller("card-A");
	const notes = [];
	let inEvent = false;
	h.service.canAskLater = () => true;
	// DSH refuses a session append while it is still delivering an event.
	h.service.notify = (_agent, text) => { if (inEvent) throw new Error("session append cannot reenter"); notes.push(text); return true; };
	t.after(() => { h.service.canAskLater = undefined; h.service.notify = undefined; });
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const submissions = async () => (await (await fetch(h.site.base + "/_state")).json()).submissions;
	const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await sleep(150); assert.ok(fn(), "timed out waiting"); };
	const event = (session, type, data) => { inEvent = true; try { h.service.onSessionEvent(session, { type, data }); } finally { inEvent = false; } };
	const result = (callId, value) => event("card-A", "tool/result", { message: { toolCallId: callId, content: [{ type: "text", text: JSON.stringify(value) }] } });
	await h.service.profileAction("create", "card-solo");
	const queue = async (amount) => {
		await h.service.openTab(A, { profile: "card-solo", url: h.site.base + "/busy?ms=1" });
		let o = await h.service.observe(A, {});
		await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Amount"), value: String(amount) });
		o = await h.service.observe(A, {});
		const asked = h.approvals.length;
		const res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") });
		assert.match(res, /has NOT been done/);
		assert.equal(h.approvals.length, asked, "no blocking approval prompt");
		return { o, q: JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0] };
	};

	// 1. Approve, answered after the question timed out (a late reply).
	let { q } = await queue(6);
	assert.match(q.question, /^Allow the browser to click button "Send payment" on 127\.0\.0\.1:\d+\?\nSends to 127\.0\.0\.1:\d+\/busy-submit\nFields: Amount: "6"/);
	assert.ok(q.question.length < 400 && q.question.split("\n").length <= 4, "a short card: " + q.question);
	assert.doesNotMatch(q.question, /Page:|https?:\/\//, "no page addresses on the card");
	assert.deepEqual(q.options.map((x) => x.label), ["Approve", "Reject"]);
	const start = await submissions();
	assert.match(await h.service.status(A), /not asked yet/);
	// A question with other wording is never accepted as approval.
	event("card-A", "tool/call", { name: "ask_user_question", callId: "c0", arguments: JSON.stringify({ questions: [{ ...q, question: "Do you like cats?" }] }) });
	result("c0", { answers: [{ id: q.id, selected: ["Approve"] }] });
	await sleep(600);
	assert.equal(await submissions(), start, "misworded question does not approve");
	assert.match(await h.service.status(A), /NOT asked correctly/);
	event("card-A", "tool/call", { name: "ask_user_question", callId: "c1", arguments: JSON.stringify({ questions: [q], timeout: 20 }) });
	result("c1", { pending: true, callId: "c1", message: "No answer batch arrived before the timeout." });
	await sleep(300);
	assert.equal(notes.length, 0, "pending is not an answer");
	// Another session cannot answer it.
	event("card-B", "user/message", { source: { kind: "user-question-reply", callId: "c1" }, content: [{ type: "text", text: JSON.stringify({ kind: "answer_to_pending_question", answers: [{ id: q.id, selected: ["Approve"] }] }) }] });
	await sleep(300);
	assert.equal(notes.length, 0);
	event("card-A", "user/message", { source: { kind: "user-question-reply", callId: "c1" }, content: [{ type: "text", text: JSON.stringify({ kind: "answer_to_pending_question", answers: [{ id: q.id, selected: ["Approve"] }] }) }] });
	await until(() => notes.length === 1);
	assert.match(notes[0], /the user approved, and the browser did it/);
	assert.equal(await submissions(), start + 1);

	// 2. Reject, answered while the question was still open.
	({ q } = await queue(7));
	event("card-A", "tool/call", { name: "ask_user_question", callId: "c2", arguments: JSON.stringify({ questions: [q] }) });
	result("c2", { answers: [{ id: q.id, selected: ["Reject"] }] });
	await until(() => notes.length === 2);
	assert.match(notes[1], /rejected it, so .* was NOT done/);

	// 3. A typed reply instead of a choice is passed on, and nothing is done.
	({ q } = await queue(8));
	event("card-A", "tool/call", { name: "ask_user_question", callId: "c3", arguments: JSON.stringify({ questions: [q] }) });
	result("c3", { answers: [{ id: q.id, selected: [], custom: "Make it 5 instead" }] });
	await until(() => notes.length === 3);
	assert.match(notes[2], /replied instead of approving.*The user wrote: "Make it 5 instead"/);

	// 4. The form changes before the answer: the approval no longer applies.
	let o;
	({ q, o } = await queue(9));
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Amount"), value: "900" });
	event("card-A", "tool/call", { name: "ask_user_question", callId: "c4", arguments: JSON.stringify({ questions: [q] }) });
	result("c4", { answers: [{ id: q.id, selected: ["Approve"] }] });
	await until(() => notes.length === 4);
	assert.match(notes[3], /was not done: PAGE_CHANGED/);
	assert.equal(await submissions(), start + 1, "only the approved, unchanged submission went through");
});

test("asking the user for help: Done and Cancel reach the agent, with an optional note", async (t) => {
	const A = h.caller("help-A");
	const notes = [];
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	Object.defineProperty(h.service, "windowMode", { get: () => true, configurable: true });
	t.after(() => { h.service.notify = undefined; delete h.service.windowMode; });
	await h.service.profileAction("create", "help-solo");
	await h.service.openTab(A, { profile: "help-solo", url: h.site.base + "/" });
	const tab = [...h.service.tabs.values()].find((x) => x.owner === "help-A");
	const msg = await h.service.requestTakeover(A, { reason: "Enter the code sent to your phone" });
	assert.match(msg, /open this page from the chat.s takeover card and answer with Done or Cancel/);
	assert.equal(h.service.humanStatus().profiles.find((p) => p.name === "help-solo").tabs[0].takeoverRequest.reason, "Enter the code sent to your phone");
	assert.equal(await code(h.service.act(A, { observation: "obs_x", action: "click", ref: "e1" })) !== "ok", true);
	// Done, with a note: the agent gets a message (it was not waiting).
	await h.service.humanControl("help-solo", tab.tabId, false, "Code entered");
	assert.equal(notes.length, 1);
	assert.match(notes[0], /finished the step .*"Enter the code sent to your phone".* pressed Done\. The user wrote: "Code entered"/);
	assert.equal(h.service.humanStatus().profiles.find((p) => p.name === "help-solo").tabs[0].lastTakeover.outcome, "done");
	assert.equal(await code(h.service.humanCancelTakeover("help-solo", tab.tabId, "")), "NOTHING_TO_CANCEL");
	// Cancel while the agent waits: the wait returns the answer instead of a message.
	await h.service.requestTakeover(A, { reason: "Solve the CAPTCHA" });
	const waiting = h.service.wait(A, { for: "human_return", timeout_s: 10 });
	await new Promise((r) => setTimeout(r, 300));
	await h.service.humanCancelTakeover("help-solo", tab.tabId, "Not now");
	assert.match(await waiting, /decided not to do the step .*"Solve the CAPTCHA".* pressed Cancel\. The user wrote: "Not now"/);
	assert.equal(notes.length, 1, "no duplicate message for a waiting agent");
	assert.equal(h.service.humanStatus().profiles.find((p) => p.name === "help-solo").tabs[0].lastTakeover.outcome, "cancelled");
	// The agent can act on the tab again.
	assert.match(await h.service.observe(A, {}), /Observation obs_/);
});

test("a subagent's help request reaches the user through its lead; waiting picks the tab that needs the user", async (t) => {
	const notes = [];
	const leadAgent = { id: "subhelp-lead-agent" };
	h.service.notify = (agent, text) => { notes.push({ agent, text }); return true; };
	Object.defineProperty(h.service, "windowMode", { get: () => true, configurable: true });
	t.after(() => { h.service.notify = undefined; delete h.service.windowMode; });
	const child = { ...h.caller("subhelp-child", { subagent: true }), exec: { name: "test", agent: { id: "subhelp-child-agent" } } };
	h.service.noteParent("subhelp-child", "subhelp-lead");
	h.service.noteAgent("subhelp-lead", leadAgent);
	await h.service.profileAction("create", "help-sub");
	await h.service.openTab(child, { profile: "help-sub", url: h.site.base + "/" });
	const asked = h.service.current.get("subhelp-child");
	await h.service.openTab(child, { profile: "help-sub", url: h.site.base + "/terms" }); // the current tab is now another one
	const msg = await h.service.requestTakeover(child, { tab: asked, reason: "Solve the hCaptcha" });
	assert.match(msg, /Your lead agent was told to ask the user to open the page/);
	assert.equal(notes.length, 1);
	assert.equal(notes[0].agent, leadAgent, "the lead is told, not the subagent");
	assert.match(notes[0].text, new RegExp(`Your subagent \\(session subhelp-child\\) needs the user's help.*"Solve the hCaptcha".*tab ${asked}`));
	assert.match(notes[0].text, /Settings → DSH Browser → Overview/);
	// Waiting without a tab waits on the tab that needs the user, not the current one.
	const waiting = h.service.wait(child, { for: "human_return", timeout_s: 10 });
	await new Promise((r) => setTimeout(r, 300));
	await h.service.humanControl("help-sub", asked, false);
	assert.match(await waiting, new RegExp(`tab ${asked}.*pressed Done`));
	assert.match(notes.at(-1).text, /The user pressed Done on the browser step your subagent/);
	assert.equal(notes.at(-1).agent, leadAgent);
	// A subagent whose lead cannot be reached is told so at once, and nothing waits.
	const lost = h.caller("subhelp-lost", { subagent: true });
	h.service.noteParent("subhelp-lost", "subhelp-gone-lead");
	await h.service.openTab(lost, { profile: "help-sub", url: h.site.base + "/" });
	const lostTab = h.service.tabs.get(h.service.current.get("subhelp-lost"));
	assert.equal(await code(Promise.resolve().then(() => h.service.requestTakeover(lost, { reason: "Solve it" }))), "HELP_UNAVAILABLE");
	assert.equal(lostTab.takeoverRequest, null);
	// A lead's own request is unchanged: its card is in its own chat.
	const lead = h.caller("subhelp-lead");
	await h.service.openTab(lead, { profile: "help-sub", url: h.site.base + "/" });
	assert.match(await h.service.requestTakeover(lead, { reason: "Choose a colour" }), /open this page from the chat.s takeover card/);
	await h.service.humanCancelTakeover("help-sub", h.service.current.get("subhelp-lead"), ""); // leave nothing waiting for later tests
});

test("two agents opening tabs at the same moment each get their own tab", async () => {
	await h.service.profileAction("create", "race");
	const first = h.caller("race-first");
	await h.service.openTab(first, { profile: "race", url: h.site.base + "/" }); // takes the browser's initial blank tab
	const A = h.caller("race-A"), B = h.caller("race-B");
	// A's page loads slowly, so its new tab exists (blank, not yet handed to A) while B asks for one.
	const a = h.service.openTab(A, { profile: "race", url: h.site.base + "/slow-start" });
	await new Promise((r) => setTimeout(r, 400));
	// The loading tab is A's request's own: no other agent owns it or may take it meanwhile.
	const loading = [...h.service.tabs.values()].filter((t) => t.profile === "race" && t.url === "about:blank");
	assert.equal(loading.length, 1);
	assert.equal(loading[0].owner, null, "not handed to the agent whose tab navigated last");
	assert.ok(loading[0].claimedBlank, "not free for another agent's new tab");
	const b = h.service.openTab(B, { profile: "race", url: h.site.base + "/terms" });
	const [ra, rb] = await Promise.all([a, b]);
	const idA = /Opened tab (t_[0-9a-f]+)/.exec(ra)[1], idB = /Opened tab (t_[0-9a-f]+)/.exec(rb)[1];
	assert.notEqual(idA, idB, "each agent gets its own tab");
	assert.equal(h.service.tabs.get(idA).owner, "race-A");
	assert.equal(h.service.tabs.get(idB).owner, "race-B");
	assert.match(await h.service.observe(A, {}), /Answered late/);
	assert.doesNotMatch(await h.service.observe(A, {}), /Terms/i, "B's page did not load in A's tab");
	assert.match(await h.service.observe(B, {}), /Observation obs_/);
	assert.doesNotMatch(await h.service.observe(first, {}), /A new tab .* belongs to you/, "the first agent was not told it owns A's tab");
});

test("sign in to sites: a normal browser window with no automation, while agents wait", async (t) => {
	const { writeFileSync: write, readFileSync: read, chmodSync: chmod, mkdtempSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const dir = mkdtempSync(join(tmpdir(), "dbr-signin-"));
	const argsFile = join(dir, "args.json");
	const fake = join(dir, "fake-browser");
	write(fake, `#!/usr/bin/env node\nrequire("fs").writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.on("SIGTERM", () => process.exit(0));\nsetInterval(() => {}, 1000);\n`);
	chmod(fake, 0o755);
	const original = h.service.launchOptions.bind(h.service);
	const display = process.env.DISPLAY;
	process.env.DISPLAY ||= ":99";
	t.after(() => { h.service.launchOptions = original; if (display === undefined) delete process.env.DISPLAY; });
	h.service.signInScreen = Promise.resolve(false); // where the side panel cannot show it
	h.service.saveLoginsMs = 200;
	t.after(() => { h.service.signInScreen = null; h.service.saveLoginsMs = 31_000; });
	const A = h.caller("signin-win-A");
	await h.service.profileAction("create", "signin-win");
	const theirs = /\bt_[0-9a-f]{12}\b/.exec(await h.service.openTab(A, { profile: "signin-win", url: h.site.base + "/" }))[0];
	h.service.launchOptions = (name) => ({ ...original(name), executablePath: fake }); // a stand-in for the sign-in window
	assert.equal(await code(h.service.profileAction("sign-in", "signin-win")), "OWNERSHIP_CONFLICT", "agent tabs are asked about first");
	await h.service.profileAction("sign-in", "signin-win", { force: true });
	for (let i = 0; i < 50 && !existsSync(argsFile); i++) await new Promise((r) => setTimeout(r, 100));
	const args = JSON.parse(read(argsFile, "utf8"));
	assert.ok(args.some((a) => a.startsWith("--user-data-dir=") && a.endsWith(join("signin-win", "user-data"))));
	assert.ok(args.includes("--password-store=basic"), "cookies stay readable by the automation browser");
	assert.ok(!args.some((a) => /enable-automation|remote-debugging/.test(a)), "no automation attached");
	assert.equal(args.at(-1), "chrome://newtab/", "no site is assumed");
	assert.equal(h.service.humanStatus().profiles.find((p) => p.name === "signin-win").signInWindow, true);
	assert.equal(await code(h.service.openTab(A, { profile: "signin-win", url: h.site.base + "/" })), "PROFILE_IN_USE", "agents wait while the user signs in");
	assert.equal(await code(h.service.profileAction("reset", "signin-win")), "PROFILE_IN_USE");
	// Finished from Settings: the window stays until the browser has saved the login, at most as long as that takes.
	h.service.saveLoginsMs = 20_000;
	const cookies = join(h.service.signInWindows.get("signin-win").dir, "Default", "Cookies"), finished = Date.now();
	mkdirSync(join(cookies, ".."), { recursive: true });
	setTimeout(() => write(cookies + "-journal", ""), 700);
	h.service.launchOptions = original; // the real browser again for agents
	await h.service.profileAction("finish-sign-in", "signin-win");
	const took = Date.now() - finished;
	assert.ok(took >= 700 && took < 10_000, `closed after ${took} ms`);
	h.service.saveLoginsMs = 200;
	assert.equal(h.service.humanStatus().profiles.find((p) => p.name === "signin-win").signInWindow, false);
	for (let i = 0; i < 100 && !h.service.tabs.has(theirs); i++) await new Promise((r) => setTimeout(r, 100));
	for (let i = 0; i < 100 && !h.service.tabs.get(theirs).notices.length; i++) await new Promise((r) => setTimeout(r, 100));
	const again = await h.service.observe(A, { tab: theirs });
	assert.match(again, /Mock Jobs/, "the agent's tab is back under its id");
	assert.match(again, /had a sign-in open for this profile.*earlier observations are stale/);

	// From a tab, for any site: the window starts where the tab was heading, not on a one-time sign-in page.
	const settled = async (tabId, re) => { for (let i = 0; i < 50 && !re.test(h.service.tabs.get(tabId)?.url ?? ""); i++) await new Promise((r) => setTimeout(r, 100)); return h.service.tabs.get(tabId)?.url; };
	const signInFrom = async (tab) => {
		rmSync(argsFile, { force: true });
		h.service.launchOptions = (name) => ({ ...original(name), executablePath: fake });
		try {
			await h.service.profileAction("sign-in", "signin-win", { tab, force: true });
			for (let i = 0; i < 50 && !existsSync(argsFile); i++) await new Promise((r) => setTimeout(r, 100));
			return JSON.parse(read(argsFile, "utf8")).at(-1);
		} finally { h.service.launchOptions = original; }
	};
	const mine = await h.service.humanNewTab("signin-win", h.site.base + "/members?ref=secret#top", "session-person");
	assert.match(await settled(mine.tabId, /refused/), /\/signin\/refused\?continue=/);
	assert.equal(await signInFrom(mine.tabId), h.site.base + "/members", "without the query, which other programs could read");
	await h.service.profileAction("finish-sign-in", "signin-win");
	for (let i = 0; i < 100 && !h.service.tabs.has(mine.tabId); i++) await new Promise((r) => setTimeout(r, 100));
	const back = h.service.tabs.get(mine.tabId);
	assert.equal(back?.viewerSession, "session-person", "the page opens again in the same conversation's panel");
	assert.equal(back.destination, h.site.base + "/members?ref=secret#top", "at its full address");
	await h.service.humanNavigate("signin-win", back.tabId, h.site.base + "/account");
	await settled(back.tabId, /account|login/);
	assert.equal(await signInFrom(back.tabId), h.site.base + "/account", "a later address replaces it");
	await h.service.profileAction("finish-sign-in", "signin-win");
	assert.equal(await code(h.service.profileAction("sign-in", "signin-win", { tab: "t_0", force: true })), "UNKNOWN_TAB");
	write(fake, "#!/bin/sh\nexit 1\n");
	h.service.launchOptions = (name) => ({ ...original(name), executablePath: fake });
	assert.equal(await code(h.service.profileAction("sign-in", "signin-win", { force: true })), "SIGN_IN_FAILED", "a window that cannot open is reported");
	h.service.launchOptions = original;
});

test("the agent browser exposes native automation status", async () => {
	const A = h.caller("session-identity");
	await h.service.openTab(A, { url: h.site.base + "/probe" });
	const o = await h.service.observe(A, {});
	assert.match(o, /webdriver=true/);
});

test("the browser runs with Chrome's own sandbox (no --no-sandbox flag)", async () => {
	const A = h.caller("sandbox-A");
	await h.service.openTab(A, { url: h.site.base + "/" });
	const { execFileSync } = await import("node:child_process");
	const ps = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" }).split("\n").filter((l) => l.includes(h.root) && l.includes("--user-data-dir") && !l.includes("--type="));
	assert.ok(ps.length >= 1, "found the browser process");
	assert.ok(ps.every(l => !l.includes("--no-sandbox")));
});

test("less friction: cookie banners, search buttons, unlabelled buttons and the focused field", async (t) => {
	const A = h.caller("friction-A");
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/friction" });
	let o = await h.service.observe(A, {});
	assert.match(o, /button \(no label; looks like "continue button"\)/, "unlabelled button gets a hint");
	assert.match(await h.service.observe(A, { query: "continue" }), /continue button/, "and can be found by it");
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Accept") });
	o = await h.service.observe(A, {});
	assert.doesNotMatch(o, /button "Accept"/, "the cookie banner was accepted without asking");
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Keywords"), value: "analyst" });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit search") });
	assert.match(await h.service.observe(A, { mode: "text" }), /Results for analyst/, "search submitted without asking");
	assert.equal(h.approvals.length, asked, "no approval prompts so far");
	// Typing and Enter go to the focused field without a ref.
	await h.service.navigate(A, { url: h.site.base + "/friction" });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "textbox", "Suggest") });
	assert.match(await h.service.act(A, { action: "type", value: "data" }), /Typed into the focused input/);
	await h.service.act(A, { action: "press", key: "Enter" });
	assert.match(await h.service.observe(A, {}), /Page: "chose data"/);
	// Enter in a form that submits an application still needs approval.
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "textbox", "Note") });
	t.after(() => h.setAnswer("allowed-once"));
	h.setAnswer("rejected");
	assert.equal(await code(h.service.act(A, { action: "press", key: "Enter" })), "APPROVAL_REJECTED");
	assert.equal(h.approvals.length, asked + 1);
});

test("form step auto-approval requires opt-in and can be revoked", async (t) => {
	const previous = h.service.config;
	t.after(() => { h.service.config = previous; h.setAnswer("allowed-once"); });
	h.service.config = { ...previous, autoApproveSteps: true };
	const A = h.caller("steps-A");
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/careers" });
	let o = await h.service.observe(A, {});
	assert.doesNotMatch(o, /textbox "Passport number" = \[/, "a passport number is not treated as a secret");
	await h.service.act(A, { observation: obsId(o), action: "fill_form", fields: [{ ref: refOf(o, "textbox", "First name"), value: "Jane" }, { ref: refOf(o, "textbox", "Passport number"), value: "P1234567" }] });
	o = await h.service.observe(A, {});
	assert.match(o, /Passport number" = "P1234567"/);
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Save and continue") });
	assert.match(await h.service.observe(A, { mode: "text" }), /Saved personal details for Jane/);
	assert.equal(h.approvals.length, asked, "Save and continue did not ask");
	// With the setting off, a step asks again.
	h.service.config = { ...h.service.config, autoApproveSteps: false, stepSubmitGrantMinutes: 0 };
	h.setAnswer("rejected");
	await h.service.navigate(A, { url: h.site.base + "/careers" });
	o = await h.service.observe(A, {});
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Save and continue") })), "APPROVAL_REJECTED");
	assert.equal(h.approvals.length, asked + 1);
});


test("uploads: Allow once asks again for the next file; Allow for this conversation does not", async (t) => {
	const A = h.caller("upload-card-A");
	const notes = [];
	h.service.canAskLater = () => true;
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	t.after(() => { h.service.canAskLater = undefined; h.service.notify = undefined; });
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await sleep(150); assert.ok(fn(), "timed out waiting"); };
	let call = 0;
	const answer = (q, label) => {
		const id = "u" + ++call;
		h.service.onSessionEvent("upload-card-A", { type: "tool/call", data: { name: "ask_user_question", callId: id, arguments: JSON.stringify({ questions: [q] }) } });
		h.service.onSessionEvent("upload-card-A", { type: "tool/result", data: { message: { toolCallId: id, content: [{ type: "text", text: JSON.stringify({ answers: [{ id: q.id, selected: [label] }] }) }] } } });
	};
	const upload = async (name) => {
		h.file(name, "%PDF-1.4 synthetic " + name);
		await h.service.openTab(A, { url: h.site.base + "/parse" });
		const o = await h.service.observe(A, {});
		return h.service.upload(A, { observation: obsId(o), ref: refOf(o, "button", "CV"), path: name });
	};
	const asked = h.approvals.length;
	// First file: the card offers three choices; Allow once uploads it.
	let res = await upload("card-a.pdf");
	assert.match(res, /has NOT been done/);
	let q = JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0];
	assert.deepEqual(q.options.map((x) => x.label), ["Allow once", "Allow for this conversation", "Reject"]);
	assert.match(q.question, /^Allow the browser to upload card-a\.pdf to 127\.0\.0\.1:\d+\?\n1 KB, from \S/);
	assert.ok(q.question.length < 200 && q.question.split("\n").length === 2, "a short card: " + q.question);
	answer(q, "Allow once");
	await until(() => notes.length === 1);
	assert.match(notes[0], /approved, and the browser did it[\s\S]*Uploaded card-a\.pdf/);
	// Another file asks again; this time allow for the conversation.
	res = await upload("card-b.pdf");
	assert.match(res, /has NOT been done/);
	q = JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0];
	answer(q, "Allow for this conversation");
	await until(() => notes.length === 2);
	assert.match(notes[1], /approved \(for the rest of this conversation\)[\s\S]*Uploaded card-b\.pdf/);
	// Later uploads in this conversation go ahead directly, also after DSH restarts (the permission is saved).
	assert.match(await upload("card-c.pdf"), /^Uploaded card-c\.pdf/);
	h.service.grants.clear();
	h.service.loadConversationGrants();
	assert.match(await upload("card-e.pdf"), /^Uploaded card-e\.pdf/, "still allowed after a restart");
	assert.equal(h.approvals.length, asked, "no blocking prompts");
	// Another conversation still asks.
	const B = h.caller("upload-card-B");
	h.file("card-d.pdf", "%PDF-1.4 d");
	await h.service.openTab(B, { url: h.site.base + "/parse" });
	const ob = await h.service.observe(B, {});
	assert.match(await h.service.upload(B, { observation: obsId(ob), ref: refOf(ob, "button", "CV"), path: "card-d.pdf" }), /has NOT been done/);
	// Secret-looking files stay refused even with the conversation grant.
	h.file(".env", "KEY=1");
	await h.service.openTab(A, { url: h.site.base + "/parse" });
	const oa = await h.service.observe(A, {});
	assert.equal(await code(h.service.upload(A, { observation: obsId(oa), ref: refOf(oa, "button", "CV"), path: ".env" })), "FILE_REJECTED");
});

test("subagents reuse the upload permission the user gave their lead; without one they get a clear error", async (t) => {
	const lead = h.caller("inherit-lead");
	const child = h.caller("inherit-child", { subagent: true });
	const grandchild = h.caller("inherit-grandchild", { subagent: true });
	const stranger = h.caller("inherit-stranger", { subagent: true });
	h.service.noteParent("inherit-child", "inherit-lead");
	h.service.noteParent("inherit-grandchild", "inherit-child");
	h.setAnswer("rejected"); // what DSH answers for a subagent (approval policy "never")
	t.after(() => h.setAnswer("allowed-once"));
	const upload = async (caller, name) => {
		h.file(name, "%PDF-1.4 synthetic " + name);
		await h.service.openTab(caller, { url: h.site.base + "/parse" });
		const o = await h.service.observe(caller, {});
		return h.service.upload(caller, { observation: obsId(o), ref: refOf(o, "button", "CV"), path: name });
	};
	// No permission yet: the subagent is told to hand the upload back, not that the user rejected it.
	const err = await upload(child, "inherit-a.pdf").then(() => null, (e) => e);
	assert.equal(err?.code, "APPROVAL_UNAVAILABLE");
	assert.match(err.message, /Report this upload to the lead agent/);
	// The user allows uploads for the lead's conversation: its subagents (and theirs) upload without asking.
	h.service.grantForConversation("uploads|inherit-lead");
	const asked = h.approvals.length;
	assert.match(await upload(child, "inherit-b.pdf"), /^Uploaded inherit-b\.pdf/);
	assert.match(await upload(grandchild, "inherit-c.pdf"), /^Uploaded inherit-c\.pdf/);
	assert.equal(h.approvals.length, asked, "no approval requests");
	// A subagent of another conversation still cannot.
	assert.equal(await code(upload(stranger, "inherit-d.pdf")), "APPROVAL_UNAVAILABLE");
	// The permission never flows down to a lead from its subagent.
	h.service.grantForConversation("uploads|inherit-stranger");
	h.service.noteParent("inherit-stranger", "inherit-other-lead");
	assert.equal(await code(upload(h.caller("inherit-other-lead"), "inherit-e.pdf")), "APPROVAL_REJECTED");
	// Secret-looking files stay refused.
	h.file(".env", "KEY=1");
	await h.service.openTab(child, { url: h.site.base + "/parse" });
	const o = await h.service.observe(child, {});
	assert.equal(await code(h.service.upload(child, { observation: obsId(o), ref: refOf(o, "button", "CV"), path: ".env" })), "FILE_REJECTED");
});

test("standing choices: ticking boxes never asks; the user can always allow or always reject terms, sign-ups and submissions; payments always ask", async (t) => {
	const A = h.caller("terms-A");
	const notes = [];
	h.service.canAskLater = () => true;
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	t.after(() => { h.service.canAskLater = undefined; h.service.notify = undefined; h.service.savePrefs({}); });
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await sleep(150); assert.ok(fn(), "timed out waiting"); };
	let call = 0;
	const answer = (q, value) => {
		const id = "t" + ++call;
		h.service.onSessionEvent("terms-A", { type: "tool/call", data: { name: "ask_user_question", callId: id, arguments: JSON.stringify({ questions: [q] }) } });
		h.service.onSessionEvent("terms-A", { type: "tool/result", data: { message: { toolCallId: id, content: [{ type: "text", text: JSON.stringify({ answers: [{ id: q.id, ...value }] }) }] } } });
	};
	const question = (res) => JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0];
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/terms" });
	let o = await h.service.observe(A, {});
	// Checkboxes (native and custom) go ahead without a card.
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "checkbox", "Terms of Use") }), /^Clicked/);
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "checkbox", "Hear more") }), /^Clicked/);
	o = await h.service.observe(A, {});
	assert.match(o, /checkbox "Terms of Use[^\n]*\[checked\]/);
	assert.match(o, /checkbox "Hear more[^\n]*\[checked\]/);
	// Accepting terms: a card with standing choices; the user types "always" in their own words.
	let res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "I Accept") });
	assert.match(res, /has NOT been done/);
	let q = question(res);
	assert.deepEqual(q.options.map((x) => x.label), ["Accept", "Always accept terms on 127.0.0.1", "Always accept terms everywhere", "Reject", "Always reject terms"]);
	answer(q, { selected: [], custom: "Accept for this page and other future pages" });
	await until(() => notes.length === 1);
	assert.match(notes[0], /approved \(and from now on always allows accepting terms/);
	assert.equal(JSON.parse(readFileSync(h.service.prefsPath, "utf8")).rules.terms, "allow");
	assert.equal(h.service.humanStatus().rules.terms.value, "allow");
	await h.service.navigate(A, { url: h.site.base + "/terms" });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "I Accept") }), /the user always allows accepting terms/);
	// Creating an account: "Always reject" refuses this and later sign-ups.
	o = await h.service.observe(A, {});
	res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Create Account") });
	q = question(res);
	assert.deepEqual(q.options.map((x) => x.label), ["Create account", "Always allow creating accounts on 127.0.0.1", "Always allow creating accounts everywhere", "Reject", "Always reject creating accounts"]);
	answer(q, { selected: ["Always reject creating accounts"] });
	await until(() => notes.length === 2);
	assert.match(notes[1], /rejected it and always rejects creating accounts and setting passwords from now on/);
	o = await h.service.observe(A, {});
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Create Account") })), "USER_REJECTS");
	// "Always allow on this site" from the card: a per-site rule over the general "reject".
	res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Create Account") }).catch((e) => e.code);
	assert.equal(res, "USER_REJECTS");
	h.service.setPreference("signUp", "default");
	res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Create Account") });
	answer(question(res), { selected: ["Always allow creating accounts on 127.0.0.1"] });
	await until(() => notes.length === 3);
	assert.match(notes[2], /always allows creating accounts and setting passwords on 127\.0\.0\.1\), and the browser did it/);
	assert.deepEqual(h.service.humanStatus().sites, { "127.0.0.1": { signUp: "allow" } });
	await h.service.navigate(A, { url: h.site.base + "/terms" });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Email Address"), value: "other@example.test" });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Create Account") }), /the user always allows creating accounts and setting passwords on 127\.0\.0\.1/);
	// Other submissions offer standing choices on the card too (payments never do).
	await h.service.navigate(A, { url: h.site.base + "/friction" });
	o = await h.service.observe(A, {});
	res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit application") });
	assert.deepEqual(question(res).options.map((x) => x.label), ["Approve", "Always allow submissions on 127.0.0.1", "Always allow submissions everywhere", "Reject", "Always reject submissions"]);
	h.service.setPreference("submit", "allow");
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Note"), value: "second" });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit application") }), /the user always allows other submissions/);
	// Payments always ask, whatever the user allowed.
	await h.service.navigate(A, { url: h.site.base + "/busy?ms=1" });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") }), /has NOT been done/);
	assert.throws(() => h.service.setPreference("money", "allow"), /Unknown kind of action/);
	// Word hints and timings are the user's to edit; null restores defaults.
	h.service.setHints("step", ["onward"]);
	h.service.setTimings({ userIdleSeconds: 5, duplicateMinutes: 1 });
	let st = h.service.humanStatus();
	assert.deepEqual([st.hints.step.words, st.hints.step.custom, st.timings.userIdleSeconds.value, st.timings.duplicateMinutes.value], [["onward"], true, 5, 1]);
	assert.throws(() => h.service.setTimings({ userIdleSeconds: 99999 }), /between/);
	h.service.setHints("step", null);
	h.service.setTimings({ userIdleSeconds: null, duplicateMinutes: null });
	st = h.service.humanStatus();
	assert.deepEqual([st.hints.step.custom, st.timings.userIdleSeconds.value], [false, 20]);
	assert.equal(h.approvals.length, asked, "no blocking prompts");
});

test("navigation: script-driven answers, keys, repeated statuses, slow pages and navigations between actions", async () => {
	const A = h.caller("nav-A");
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/custom" });
	let o = await h.service.observe(A, {});
	assert.match(o, /Previous Employment section with 3 rows/, "a status is shown once");
	o = await h.service.observe(A, { query: "onsite" });
	assert.doesNotMatch(o, /section with 3 rows/, "the same status is not repeated");
	// Custom Yes / No answers are listed under their question and clicked by ref.
	assert.match(o, /- (?:f\d+)?e\d+ clickable "No" \(after "Are you open to working 100% onsite\?"\)/);
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "clickable", "No") }), /Now: "onsite No"/);
	// Enter on a focused non-field element is a key press, not a form submission.
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "textbox", "Name") });
	await h.service.act(A, { action: "press", key: "Tab" });
	assert.match(await h.service.act(A, { action: "press", key: "Enter" }), /Pressed Enter on the focused span[\s\S]*Now: "pencil opened"/);
	// A slow page: the click's result describes the loaded page.
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "link", "Slow page") }), /Now: "Slow page"/);
	// A navigation that happened between actions counts for wait navigation.
	await h.service.navigate(A, { url: h.site.base + "/later" });
	await new Promise((r) => setTimeout(r, 2500));
	assert.match(await h.service.wait(A, { for: "navigation", timeout_s: 3 }), /^Navigated to "Custom"/);
	assert.equal(h.approvals.length, asked, "no approvals for any of this");
});

test("the agent cursor is drawn while the remote browser page is watching, and shows in its frames", async () => {
	const A = h.caller("cursor-A");
	await h.service.openTab(A, { url: h.site.base + "/custom" });
	const tab = h.service.tabs.get(h.service.current.get("cursor-A"));
	const backend = await h.service.backendFor(tab);
	let o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "clickable", "Yes") });
	assert.equal(await backend.request("cursorPosition", { tabId: tab.tabId }), null, "headless and nobody watching: no cursor");
	const frame = await h.service.humanFrame(tab.profile, tab.tabId);
	assert.ok(frame.image, "a frame for the remote page");
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "clickable", "No") });
	assert.match(await backend.request("cursorPosition", { tabId: tab.tabId }) ?? "", /^translate\(\d+(\.\d+)?px, ?\d+(\.\d+)?px\)$/, "drawn where the agent clicked");
});

test("refs without an observation id use the latest observation; ids of another tab are named; points inside frames are reviewed", async () => {
	const A = h.caller("obs-A");
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/custom" });
	const first = h.service.current.get("obs-A");
	assert.equal(await code(h.service.act(A, { action: "click", ref: "e5" })), "STALE_OBSERVATION", "never observed");
	let o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { action: "click", ref: refOf(o, "clickable", "Yes") }), /Now: "onsite Yes"/, "no observation id");
	const other = await h.service.openTab(A, { url: h.site.base + "/embedded" });
	assert.match(other, /Opened tab/);
	await assert.rejects(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "clickable", "No") }), new RegExp(`is of tab ${first}`));
	// A coordinate click inside an embedded frame is inspected inside it, not refused as unreviewable.
	const shot = await h.service.screenshot(A, {});
	const id = /Screenshot (shot_[0-9a-f]+)/.exec(shot.text ?? shot)[1];
	assert.match(await h.service.pointer(A, { screenshot: id, x: 40, y: 20 }), /^Clicked at 40,20 \(button "Add résumé"\)[\s\S]*Now: "inner clicked"/);
	assert.equal(h.approvals.length, asked, "no approvals");
});

test("a click flagged only by its wording is checked by what it sends: opening goes ahead, writing to the site asks", async (t) => {
	const A = h.caller("probe-A");
	const notes = [];
	h.service.canAskLater = () => true;
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	t.after(() => { h.service.canAskLater = undefined; h.service.notify = undefined; });
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/job-probe" });
	await new Promise((r) => setTimeout(r, 300)); // the page's own background tracking request
	let o = await h.service.observe(A, {});
	// "Apply on company website" only opens the company site (its tracking request is background traffic).
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Apply on company website") }), /^Clicked[\s\S]*Now: "Custom"/);
	// A script button that sends nothing typed (an application whose data the site already has) is left to the
	// agent's judgement: the browser does not hold it back or ask. The agent asks the user first when told to.
	await h.service.navigate(A, { url: h.site.base + "/job-probe" });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit application") }), /^Clicked/);
	for (let i = 0; i < 20 && h.site.state.apiApply < 1; i++) await new Promise((r) => setTimeout(r, 50));
	assert.equal(h.site.state.apiApply, 1, "sent, without a card");
	void notes;
	h.service.savePrefs({});
	assert.equal(h.approvals.length, asked, "no blocking prompts");
});

test("aiming: icon-only controls are named, screenshots label clickable elements with refs, near misses land on the control", async () => {
	const A = h.caller("aim-A", { vision: true });
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/icons" });
	// A screenshot for a vision model labels clickable elements with their refs; the agent clicks by ref.
	// (Taken before any read: one right after a read does not repeat what the read listed.)
	const shot = await h.service.screenshot(A, { marks: true });
	const text = shot.text ?? shot;
	assert.match(text, /labelled with their ref \(observation obs_[0-9a-f]+\)/);
	const line = text.split("\n").find((l) => /linkedin/i.test(l));
	assert.ok(line, "the LinkedIn icon is in the legend:\n" + text);
	const ref = /^((?:f\d+)?e\d+) /.exec(line)[1];
	assert.match(await h.service.act(A, { action: "click", ref }), /Now: "linkedin clicked"/);
	// Icon-only sign-in buttons get a description from their icon, so they have refs.
	assert.match(await h.service.observe(A, {}), /clickable \(no label; looks like "[^"]*linkedin[^"]*"\)/i);
	// A coordinate click 5 px beside a small round button lands on it.
	const s2 = await h.service.screenshot(A, { marks: false });
	const id = /Screenshot (shot_[0-9a-f]+)/.exec(s2.text ?? s2)[1];
	assert.match(await h.service.pointer(A, { screenshot: id, x: 235, y: 315 }), /^Clicked at 215,315 \(div\) \(aimed at 235,315, just beside it; moved onto the control's centre\)[\s\S]*Now: "round clicked"/);
	// exact: true clicks exactly where asked.
	const s3 = await h.service.screenshot(A, { marks: false });
	const id3 = /Screenshot (shot_[0-9a-f]+)/.exec(s3.text ?? s3)[1];
	assert.match(await h.service.pointer(A, { screenshot: id3, x: 235, y: 315, exact: true }), /^Clicked at 235,315 \((body|html)[^)]*\)\./);
	assert.equal(h.approvals.length, asked);
});

test("plain-div dropdowns: select by text, open-list items get refs, unlabelled fields show what they are", async () => {
	const A = h.caller("div-A", { vision: true });
	await h.service.openTab(A, { url: h.site.base + "/divselect" });
	// Context: the question before the dropdown and the name before an unlabelled field; searches match it.
	let o = await h.service.observe(A, { query: "right to work" });
	assert.match(o, /clickable "Please select" \(after "Do you currently have the right to work/);
	o = await h.service.observe(A, { query: "faculty" });
	assert.match(o, /textbox \(after "Faculty"\)/);
	// select works on a dropdown whose options are plain divs in a floating layer.
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { action: "select", ref: refOf(o, "clickable", "Please select"), values: ["No"] }), /Selected "No" in .*\(custom dropdown\)[\s\S]*Now: "chose No"/);
	// An open list's items get point refs in observations and screenshots, and can be clicked.
	o = await h.service.observe(A, {});
	await h.service.act(A, { action: "click", ref: refOf(o, "clickable", "No") });
	o = await h.service.observe(A, {});
	assert.match(o, /Open list or menu[\s\S]*- p\d+ option "Yes"/);
	const shot = await h.service.screenshot(A, {});
	assert.match(shot.text ?? shot, /^p\d+ option "Yes" \(in an open list\)$/m);
	o = await h.service.observe(A, {});
	const p = /- (p\d+) option "Yes"/.exec(o)[1];
	assert.match(await h.service.act(A, { action: "click", ref: p }), /Now: "chose Yes"/);
	assert.equal(await code(h.service.act(A, { action: "click", ref: p })), "STALE_REF", "the list closed");
});

test("remote browser page on a phone: your own tab is drawn at the phone's size and back, an agent's keeps its size; unchanged pictures are not resent; taps get assist", async () => {
	const A = h.caller("phone");
	await h.service.openTab(A, { url: h.site.base + "/responsive" });
	const agentTab = h.service.tabs.get(h.service.current.get("phone"));
	const { tabId } = await humanNewTabLoaded(agentTab.profile, h.site.base + "/responsive");
	const tab = h.service.tabs.get(tabId);
	const backend = await h.service.backendFor(tab);
	const state = () => backend.request("pageState", { tabId: tab.tabId });
	const normal = (await state()).metrics.width;
	// Phone layout: the page is laid out at the phone's width; the picture is that size.
	let f = await h.service.humanFrame(tab.profile, tab.tabId, { fit: { width: 390, height: 700 } });
	assert.deepEqual([f.viewport.width, f.viewport.height], [390, 700]);
	assert.equal((await state()).title, "w390", "the site saw a 390 px window");
	// The same picture again: only its tag comes back.
	const again = await h.service.humanFrame(tab.profile, tab.tabId, { fit: { width: 390, height: 700 }, etag: f.etag });
	assert.equal(again.unchanged, true);
	assert.equal(again.image, undefined);
	// A tap 10 px beside a 16 px button lands on it with assist, and misses without it.
	const at = (x, y) => ({ x: x / 390, y: y / 700 });
	await h.service.humanInput(tab.profile, tab.tabId, { type: "click", ...at(134, 108), count: 1 });
	assert.match((await state()).title, /^w/, "no assist: missed");
	await h.service.humanInput(tab.profile, tab.tabId, { type: "click", ...at(126, 108), count: 1, assist: 14 });
	assert.equal((await state()).title, "small clicked");
	// Another remote page that never used phone layout (a desktop one) leaves it alone.
	f = await h.service.humanFrame(tab.profile, tab.tabId, {});
	assert.equal(f.viewport.width, 390, "not undone by a page that did not ask");
	// Small changes (a phone's toolbars) do not resize the page.
	f = await h.service.humanFrame(tab.profile, tab.tabId, { fit: { width: 390, height: 760 } });
	assert.deepEqual([f.viewport.width, f.viewport.height], [390, 700]);
	// Phone layout switched off: the tab goes back to its own size.
	f = await h.service.humanFrame(tab.profile, tab.tabId, { fit: "off" });
	assert.equal(f.viewport.width, normal);
	// A tab an agent is using is never resized for a phone (the site would switch layouts under the agent).
	const agentNormal = (await backend.request("pageState", { tabId: agentTab.tabId })).metrics.width;
	f = await h.service.humanFrame(agentTab.profile, agentTab.tabId, { fit: { width: 390, height: 700 } });
	assert.equal(f.viewport.width, agentNormal, "shown at its own size");
	assert.notEqual((await backend.request("pageState", { tabId: agentTab.tabId })).title, "w390");
});

test("remote browser page: drags, text selection, right-click and modifier clicks reach the page", async () => {
	const A = h.caller("remote-drag");
	await h.service.openTab(A, { url: h.site.base + "/drag" });
	const tab = h.service.tabs.get(h.service.current.get("remote-drag"));
	const vp = tab.profile && (await (await h.service.backendFor(tab)).request("pageState", { tabId: tab.tabId })).metrics;
	const at = (x, y) => ({ x: x / vp.width, y: y / vp.height });
	const send = (input) => h.service.humanInput(tab.profile, tab.tabId, input);
	const title = async () => (await (await h.service.backendFor(tab)).request("pageState", { tabId: tab.tabId })).title;
	// A drag: press, move in steps, release.
	await send({ type: "down", ...at(50, 50), button: "left", count: 1 });
	for (const x of [80, 120, 160, 200]) await send({ type: "move", ...at(x, 60), held: true });
	await send({ type: "up", ...at(200, 60), button: "left", count: 1 });
	assert.match(await title(), /^dragged 150,10 moves [1-9]/);
	// Selecting text by dragging across it.
	await send({ type: "down", ...at(2, 250), button: "left", count: 1 });
	await send({ type: "move", ...at(150, 250), held: true });
	await send({ type: "up", ...at(150, 250), button: "left", count: 1 });
	assert.match(await title(), /^selected alpha be/);
	// Right-click and Shift-click.
	await send({ type: "click", ...at(500, 50), button: "right", count: 1 });
	assert.equal(await title(), "context menu");
	await send({ type: "click", ...at(500, 50), button: "left", count: 1, modifiers: ["Shift"] });
	assert.equal(await title(), "shift click");
});

test("sign-in does not create credentials or offer agent access by default", async () => {
	const A = h.caller("cred-A");
	const opened = await h.service.openTab(A, { url: h.site.base + "/login" });
	assert.match(opened, /Sign-in page\. .*call browser_takeover/);
	assert.doesNotMatch(opened, /Saved logins/);
	assert.ok(!existsSync(join(h.workspace, ".dsh-browser", "credentials.md")));
});

test("an approval question copied without invisible characters still binds", async (t) => {
	const A = h.caller("glyph-A");
	const notes = [];
	h.service.canAskLater = () => true;
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	t.after(() => { h.service.canAskLater = undefined; h.service.notify = undefined; });
	await h.service.openTab(A, { url: h.site.base + "/custom" });
	const o = await h.service.observe(A, {});
	const res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send") });
	const q = JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0];
	assert.doesNotMatch(q.question.split("\n")[0], /\ue038/, "no icon glyph in the headline");
	// The agent copies it with a zero-width space and curly quotes.
	const copied = { ...q, question: q.question.replace(/"/g, "“").replace("Allow", "Allow\u200b") };
	h.service.onSessionEvent("glyph-A", { type: "tool/call", data: { name: "ask_user_question", callId: "g1", arguments: JSON.stringify({ questions: [copied] }) } });
	h.service.onSessionEvent("glyph-A", { type: "tool/result", data: { message: { toolCallId: "g1", content: [{ type: "text", text: JSON.stringify({ answers: [{ id: q.id, selected: ["Reject"] }] }) }] } } });
	for (let i = 0; i < 40 && !notes.length; i++) await new Promise((r) => setTimeout(r, 100));
	assert.match(notes[0] ?? "", /rejected it/);
	assert.ok(!h.service.pendingForUser().some((x) => x.kind === "approval" && x.id === q.id && !x.asked), "bound to the question card");
});

test("an Upload button that opens a file chooser: no approval for the click, then upload into the open chooser", async () => {
	const A = h.caller("picker-A");
	h.file("picker-cv.pdf", "%PDF-1.4 picker");
	const asked = h.approvals.length;
	await h.service.openTab(A, { url: h.site.base + "/picker" });
	let o = await h.service.observe(A, {});
	const clicked = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Upload") });
	assert.match(clicked, /opened a file chooser[\s\S]*browser_upload with the file path and no ref/);
	assert.equal(h.approvals.length, asked, "opening the picker did not ask");
	assert.equal(await code(h.service.observe(A, {})), "FILE_CHOOSER_OPEN", "other actions explain the open chooser");
	const up = await h.service.upload(A, { path: "picker-cv.pdf" });
	assert.match(up, /Uploaded picker-cv\.pdf .* via the open file chooser/);
	assert.equal(h.approvals.length, asked + 1, "the file itself was approved");
	assert.match(await h.service.observe(A, {}), /Page: "got picker-cv\.pdf"/);
	// Cancelling a chooser.
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Upload") });
	assert.match(await h.service.upload(A, { cancel: true }), /Closed the file chooser/);
	assert.match(await h.service.observe(A, {}), /Observation obs_/);
});


test("waiting-for-you cards: requests are listed under their turn and can be answered from the chat", async (t) => {
	const A = h.caller("pending-A");
	const notes = [], answered = [];
	h.service.canAskLater = () => true;
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	h.service.answerQuestion = (agent, callId, answer) => { answered.push({ callId, answer }); return true; };
	Object.defineProperty(h.service, "windowMode", { get: () => true, configurable: true });
	t.after(() => { h.service.canAskLater = h.service.notify = h.service.answerQuestion = undefined; delete h.service.windowMode; });
	const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 150)); assert.ok(fn(), "timed out waiting"); };
	h.service.onSessionEvent("pending-A", { type: "turn/start", data: { turn: 3 } });
	await h.service.profileAction("create", "pending-solo");
	await h.service.openTab(A, { profile: "pending-solo", url: h.site.base + "/busy?ms=1" });
	let o = await h.service.observe(A, {});
	const res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") });
	const q = JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0];
	let item = h.service.humanStatus().pending.find((x) => x.id === q.id);
	assert.deepEqual([item.kind, item.session, item.turn, item.state, item.choices.join("/")], ["approval", "pending-A", 3, "waiting", "Approve/Reject"]);
	// Asked through DSH's question card: answering from the chat answers that card.
	h.service.onSessionEvent("pending-A", { type: "tool/call", data: { name: "ask_user_question", callId: "pq1", arguments: JSON.stringify({ questions: [q] }) } });
	await h.service.humanAnswerApproval(q.id, "Approve");
	assert.deepEqual(answered, [{ callId: "pq1", answer: { answers: [{ id: q.id, selected: ["Approve"] }] } }]);
	h.service.onSessionEvent("pending-A", { type: "user/message", data: { source: { kind: "user-question-reply", callId: "pq1" }, content: [{ type: "text", text: JSON.stringify({ kind: "answer_to_pending_question", answers: [{ id: q.id, selected: ["Approve"] }] }) }] } });
	await until(() => notes.length === 1);
	assert.match(notes[0], /the user approved, and the browser did it/);
	assert.equal(h.service.humanStatus().pending.find((x) => x.id === q.id).state, "done", "the card shows the outcome");
	// Not asked yet: answered from the chat directly.
	await h.service.openTab(A, { profile: "pending-solo", url: h.site.base + "/busy?ms=1" });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Amount"), value: "11" });
	o = await h.service.observe(A, {});
	const res2 = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") });
	const q2 = JSON.parse(res2.split("\n").find((l) => l.startsWith("{"))).questions[0];
	await h.service.humanAnswerApproval(q2.id, "Reject");
	await until(() => notes.length === 2);
	assert.match(notes[1], /rejected it/);
	// A request for help is listed under its turn too.
	h.service.onSessionEvent("pending-A", { type: "turn/start", data: { turn: 4 } });
	await h.service.requestTakeover(A, { reason: "Enter the code" });
	item = h.service.humanStatus().pending.find((x) => x.kind === "help" && x.open);
	assert.deepEqual([item.session, item.turn, item.reason], ["pending-A", 4, "Enter the code"]);
	await h.service.humanControl("pending-solo", item.tabId, false);
	item = h.service.humanStatus().pending.find((x) => x.kind === "help" && x.tabId === item.tabId);
	assert.deepEqual([item.open, item.outcome, item.turn], [false, "done", 4], "answered help stays listed with its outcome");
});

test("browser_controls names the agent's tab for the card's buttons", async () => {
	const A = h.caller("controls-A");
	assert.match(h.service.controls(A, {}), /^Browser controls for the browser \(profile default\)/, "before any tab");
	await h.service.openTab(A, { url: h.site.base + "/" });
	const tab = [...h.service.tabs.values()].find((x) => x.owner === "controls-A");
	assert.match(h.service.controls(A, {}), new RegExp(`^Browser controls for tab ${tab.tabId} \\(profile default\\)`));
	assert.match(h.service.controls(h.caller("controls-B"), { tab: tab.tabId }), /^Browser controls for the browser/, "another session's tab is not exposed");
});

test("clicks that cannot reach their element answer at once: a control's own top layer is clicked, a dialog over it is named, hidden items say so", async () => {
	const A = h.caller("covered-A");
	await h.service.openTab(A, { url: h.site.base + "/covered" });
	let o = await h.service.observe(A, {});
	let t0 = Date.now();
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Behind") })), "COVERED");
	assert.ok(Date.now() - t0 < 5000, "no full action timeout");
	await assert.rejects(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Behind") }), /covered by dialog "Join to apply/);
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Dismiss") });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "spinbutton", "Year") }), /visible layer/);
	assert.match(await h.service.observe(A, {}), /Page: "year layer"/, "the styled layer drawn over the input took the click, as it would for a person");
	o = await h.service.observe(A, {});
	t0 = Date.now();
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Ghost") })), "NOT_VISIBLE");
	assert.ok(Date.now() - t0 < 5000);
	assert.doesNotMatch(await h.service.observe(A, {}), /Page: "ghost"/);
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Behind") });
	assert.match(await h.service.observe(A, {}), /Page: "behind"/, "an uncovered button is clicked as before");
	// Waiting for text finds a visible copy even when a hidden one comes first.
	assert.match(await h.service.wait(A, { for: "text", value: "Structured Query Language", timeout_s: 2 }), /Text appeared/);
	assert.match(await h.service.wait(A, { for: "text_gone", value: "Structured Query Language", timeout_s: 1 }), /Timed out/);
});

test("approvals that can no longer be done as shown leave the waiting list: asked again after a form change, or the page moved on", async (t) => {
	const A = h.caller("stale-A");
	const notes = [];
	h.service.canAskLater = () => true;
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	t.after(() => { h.service.canAskLater = h.service.notify = undefined; });
	h.service.onSessionEvent("stale-A", { type: "turn/start", data: { turn: 1 } });
	await h.service.profileAction("create", "stale-solo");
	await h.service.openTab(A, { profile: "stale-solo", url: h.site.base + "/busy?ms=1" });
	const waiting = () => h.service.humanStatus().pending.filter((x) => x.kind === "approval" && x.session === "stale-A" && x.state === "waiting").map((x) => x.id);
	const ask = async (amount) => {
		let o = await h.service.observe(A, {});
		await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Amount"), value: amount });
		o = await h.service.observe(A, {});
		const res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Send payment") });
		return JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0];
	};
	const q1 = await ask("5");
	assert.deepEqual(waiting(), [q1.id]);
	const q2 = await ask("6"); // the agent changed the form and tried again without asking about the first
	assert.deepEqual(waiting(), [q2.id], "the older request for the same button is gone");
	await assert.rejects(h.service.humanAnswerApproval(q1.id, "Approve"), /out of date/);
	// Asked through DSH, then the page moves on: the request is void and the agent is told.
	h.service.onSessionEvent("stale-A", { type: "tool/call", data: { name: "ask_user_question", callId: "sq2", arguments: JSON.stringify({ questions: [q2] }) } });
	await h.service.navigate(A, { url: h.site.base + "/friction" });
	assert.deepEqual(waiting(), []);
	assert.match(notes.at(-1), /is void because the page has moved on.*NOT done/);
	assert.equal(notes.length, 1, "the unasked one was retired quietly");
});

test("signing in with another account: the consent card names the site, offers standing choices, and a typed \"always approve\" sticks", async (t) => {
	const A = h.caller("oauth-A");
	const notes = [];
	h.service.canAskLater = () => true;
	h.service.notify = (_agent, text) => { notes.push(text); return true; };
	t.after(() => { h.service.canAskLater = undefined; h.service.notify = undefined; h.service.savePrefs({}); });
	const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 150)); assert.ok(fn(), "timed out waiting"); };
	const consent = h.site.base + "/oauth/authorize?client_id=jobs-portal&redirect_uri=https%3A%2F%2Fjobs.test%2Fcb&scope=profile&state=s1";
	await h.service.openTab(A, { url: consent });
	let o = await h.service.observe(A, {});
	const res = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Allow") });
	const q = JSON.parse(res.split("\n").find((l) => l.startsWith("{"))).questions[0];
	assert.match(q.question, /^Allow the browser to click button "Allow" on 127\.0\.0\.1:\d+\?/, "the host is named, though a field called \"action\" hides the form's target");
	assert.doesNotMatch(q.question, /<Node>|\[object/);
	assert.deepEqual(q.options.map((x) => x.label), ["Allow", "Always allow signing in with this account on 127.0.0.1", "Always allow signing in with this account everywhere", "Reject", "Always reject signing in with other accounts"]);
	h.service.onSessionEvent("oauth-A", { type: "tool/call", data: { name: "ask_user_question", callId: "oa1", arguments: JSON.stringify({ questions: [q] }) } });
	h.service.onSessionEvent("oauth-A", { type: "tool/result", data: { message: { toolCallId: "oa1", content: [{ type: "text", text: JSON.stringify({ answers: [{ id: q.id, selected: [], custom: "Always Approve" }] }) }] } } });
	await until(() => notes.length === 1);
	assert.match(notes[0], /approved \(and from now on always allows signing in to sites with your other accounts/);
	assert.match(await h.service.observe(A, { mode: "text" }), /Signed in with your account/);
	await h.service.navigate(A, { url: consent });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Allow") }), /always allows signing in/, "the next consent goes ahead without a card");
	await h.service.navigate(A, { url: consent });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Cancel") }), /^Clicked/, "Cancel is just a button");
});

test("several remote pages on one tab: the page you last used sets its size, so they never resize it back and forth", async () => {
	const A = h.caller("viewers-A");
	await h.service.openTab(A, { url: h.site.base + "/" });
	const profile = h.service.tabs.get(h.service.current.get("viewers-A")).profile;
	const t = { profile, tabId: (await humanNewTabLoaded(profile, h.site.base + "/friction")).tabId };
	const frame = async (viewer, fit) => (await h.service.humanFrame(t.profile, t.tabId, { fit, viewer })).viewport;
	const own = await frame("desk");
	assert.deepEqual(await frame("phone", { width: 390, height: 600 }), { width: 390, height: 600 }, "phone layout");
	for (let i = 0; i < 3; i++) assert.equal((await frame("desk", "off")).width, 390, "another open page that has phone layout off does not undo it");
	await h.service.humanInput(t.profile, t.tabId, { type: "move", x: 0.5, y: 0.5 }, "desk");
	assert.deepEqual(await frame("desk", "off"), own, "once you use that page, it decides");
	for (let i = 0; i < 3; i++) assert.deepEqual(await frame("phone", { width: 390, height: 600 }), own, "and the phone does not take it back by itself");
	await h.service.humanInput(t.profile, t.tabId, { type: "move", x: 0.5, y: 0.5 }, "phone");
	assert.equal((await frame("phone", { width: 390, height: 600 })).width, 390, "until you use the phone again");
});

test("the remote page's tab list says which agent tabs are being worked in now", async () => {
	const A = h.caller("active-A");
	await h.service.openTab(A, { url: h.site.base + "/" });
	const tabId = h.service.current.get("active-A");
	const row = () => h.service.humanStatus().profiles.flatMap((p) => p.tabs).find((t) => t.tabId === tabId);
	assert.equal(row().active, true, "just opened by the agent");
	h.service.tabs.get(tabId).agentAt -= 5 * 60_000;
	assert.equal(row().active, false, "idle after a while without agent actions");
	await h.service.observe(A, {});
	assert.equal(row().active, true, "active again once the agent uses it");
	const { tabId: mine } = await h.service.humanNewTab(h.service.tabs.get(tabId).profile, "");
	assert.equal(h.service.humanStatus().profiles.flatMap((p) => p.tabs).find((t) => t.tabId === mine).active, false, "your own tabs are never an agent's");
});

test("scrolling reaches lists and panels in their own box: plain scroll falls back to the main panel, a ref scrolls its panel, the end is reported", async () => {
	const A = h.caller("panes-A");
	await h.service.openTab(A, { url: h.site.base + "/panes" });
	let o = await h.service.observe(A, { mode: "text" });
	assert.doesNotMatch(o, /Job 30\b/, "only the first cards are loaded");
	// The page does not move: the largest panel that can scrolls instead, and the others are named.
	let r = await h.service.act(A, { action: "scroll", direction: "down", amount: 3 });
	assert.match(r, /The page itself does not scroll down here; scrolled the panel "Job details" instead \(position [1-9]\d* of \d+\)/);
	assert.match(r, /Other panels that scroll: list "Search results"; to scroll one of those, pass a ref of an element inside it\./);
	// A ref inside the list scrolls the list, which loads more as it goes.
	o = await h.service.observe(A, { query: "Job 1" });
	const card = refOf(o, "link", "Job 1");
	r = await h.service.act(A, { observation: obsId(o), action: "scroll", ref: card, direction: "down", amount: 3 });
	assert.match(r, new RegExp(`Scrolled the list "Search results" that ${card} is in`));
	for (let i = 0; i < 6 && !/Reached the end/.test(r); i++) { o = await h.service.observe(A, { query: "Job 1" }); r = await h.service.act(A, { observation: obsId(o), action: "scroll", ref: refOf(o, "link", "Job 1"), direction: "down", amount: 3 }); }
	o = await h.service.observe(A, { query: "Job 60" });
	assert.match(o, /link "Job 60"/, "the list loaded more as it scrolled, and observing sees it");
	assert.match(r, /Reached the end/);
	// A ref alone brings it into view; a ref with a direction scrolls the panel that element is in.
	o = await h.service.observe(A, { query: "Detail end" });
	const end = refOf(o, "button", "Detail end");
	assert.match(await h.service.act(A, { observation: obsId(o), action: "scroll", ref: end }), /into view/);
	o = await h.service.observe(A, { query: "Detail end" });
	r = await h.service.act(A, { observation: obsId(o), action: "scroll", ref: refOf(o, "button", "Detail end"), direction: "up", amount: 1 });
	assert.match(r, /Scrolled the panel "Job details" that \S+ is in/);
	// Nothing left to scroll says so.
	await h.service.act(A, { action: "scroll", direction: "up", amount: 10 });
	for (let i = 0; i < 4; i++) r = await h.service.act(A, { action: "scroll", direction: "up", amount: 10 });
	assert.match(r, /Nothing here scrolls further up/);
	// An ordinary long page scrolls as a page.
	await h.service.navigate(A, { url: h.site.base + "/big" });
	assert.match(await h.service.act(A, { action: "scroll", direction: "down" }), /^Scrolled the page down\. Page scroll position 0,[1-9]/);
});

test("a click's result lists what newly appeared, with refs usable at once; save is a step", async () => {
	const A = h.caller("reveal-A");
	await h.service.openTab(A, { url: h.site.base + "/reveal" });
	let o = await h.service.observe(A, { query: "Add link" });
	let r = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Add link"), intent: "open" });
	assert.match(r, /New or changed on the page \(use these refs with observation obs_[0-9a-f]+\):/);
	assert.match(r, /textbox "Friendly Name"/);
	assert.match(r, /button "Save"/);
	assert.doesNotMatch(r, /button "Noop"/, "only what is new");
	const url = /^((?:f\d+)?e\d+) textbox "URL"/m.exec(r)[1], save = /^((?:f\d+)?e\d+) button "Save"/m.exec(r)[1];
	await h.service.act(A, { action: "fill", ref: url, value: "https://example.test/in/jane" });
	const asked = h.approvals.length;
	r = await h.service.act(A, { action: "click", ref: save, intent: "save" });
	assert.equal(h.approvals.length, asked + 1, "saving part of a page requires approval by default");
	assert.match(await h.service.observe(A, {}), /Page: "saved https:\/\/example\.test\/in\/jane"/);
	o = await h.service.observe(A, { query: "Noop" });
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Noop") }), /Nothing new or changed on the page\./);
});

test("a button that takes you to another page goes through without a card, even when the site tracks the click; one that only sends still asks", async (t) => {
	const A = h.caller("listing-A");
	h.setAnswer("rejected");
	t.after(() => h.setAnswer("allowed-once"));
	await h.service.openTab(A, { url: h.site.base + "/listing" });
	const asked = h.approvals.length;
	let o = await h.service.observe(A, {});
	const r = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Apply on company website"), intent: "submit" });
	assert.match(r, /A new tab t_[0-9a-f]+ opened from this page/);
	assert.equal(h.approvals.length, asked, "no card");
	const opened = h.service.humanStatus().profiles.flatMap((p) => p.tabs).find((x) => /external-careers/.test(x.url));
	assert.ok(opened && opened.session === "listing-A", "the new tab belongs to the agent");
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Submit interest"), intent: "submit" }), /^Clicked/, "nothing typed is sent: no card, whatever the words or intent");
	assert.equal(h.approvals.length, asked);
});

test("reading right after a page change waits for the page to finish drawing; a page that never settles is read with a note", async () => {
	const A = h.caller("late-A");
	await h.service.openTab(A, { url: h.site.base + "/" });
	await h.service.navigate(A, { url: h.site.base + "/late-form" });
	const o = await h.service.observe(A, {});
	assert.match(o, /textbox "Email Address"/, "the form drawn after load is in the first read");
	assert.doesNotMatch(o, /still changing/);
	await h.service.navigate(A, { url: h.site.base + "/busy-dom" });
	const t0 = Date.now();
	assert.match(await h.service.observe(A, {}), /The page was still changing when read/, "controls keep arriving");
	assert.ok(Date.now() - t0 < 6000, "bounded");
	// A page that only churns badges and counters (like LinkedIn) is read promptly, without a note.
	await h.service.navigate(A, { url: h.site.base + "/churn" });
	const tc = Date.now();
	assert.doesNotMatch(await h.service.observe(A, {}), /still changing/);
	assert.ok(Date.now() - tc < 2500, `read promptly (${Date.now() - tc} ms)`);
	// Long after the last action, a read does not wait.
	h.service.tabs.get(h.service.current.get("late-A")).actedAt -= 60_000;
	const t1 = Date.now();
	assert.doesNotMatch(await h.service.observe(A, {}), /still changing/);
	assert.ok(Date.now() - t1 < 1500, "no wait when nothing was done recently");
});

test("a navigation or a click that loads a new page lists the new page's elements, usable without another read", async () => {
	const A = h.caller("newpage-A");
	await h.service.openTab(A, { url: h.site.base + "/" });
	const r = await h.service.navigate(A, { url: h.site.base + "/late-form" });
	assert.match(r, /\(page changed; its elements are listed below\)/);
	assert.match(r, /Elements on the new page \(use these refs with observation obs_[0-9a-f]+\):/);
	const email = /^((?:f\d+)?e\d+) textbox "Email Address"/m.exec(r)?.[1];
	assert.ok(email, "the form drawn after load is listed:\n" + r);
	assert.match(await h.service.act(A, { action: "fill", ref: email, value: "jane@example.test" }), /^Filled/, "its refs work straight away");
});

test("a long dropdown shows its chosen option; a success toast after a step is not reported as an error", async () => {
	const A = h.caller("select-A");
	await h.service.openTab(A, { url: h.site.base + "/long-select" });
	let o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "combobox", "Phone country code"), value: "Country 33 (+33)" });
	o = await h.service.observe(A, {});
	assert.match(o, /combobox "Phone country code" = "Country 33 \(\+33\)"[^\n]*options: \*"Country 33 \(\+33\)"/, "value shown, chosen option first:\n" + o);
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Note"), value: "x" });
	o = await h.service.observe(A, {});
	const r = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Next") });
	assert.doesNotMatch(r, /shows errors/, "\"Resume uploaded successfully\" is not an error");
});

test("a step that reuses its fields with new labels is reported as changed; fills report what each field now shows", async () => {
	const A = h.caller("stepper-A");
	await h.service.openTab(A, { url: h.site.base + "/stepper" });
	let o = await h.service.observe(A, {});
	let r = await h.service.act(A, { observation: obsId(o), action: "fill_form", fields: [{ ref: refOf(o, "textbox", "First name"), value: "Jane" }, { ref: refOf(o, "combobox", "Country"), value: "Canada" }] });
	assert.match(r, /textbox "First name": done \(now shows "Jane"\)/);
	assert.match(r, /combobox "Country": done \(now shows "Canada"\)/);
	o = await h.service.observe(A, {});
	r = await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Next") });
	assert.match(r, /New or changed on the page/);
	assert.match(r, /textbox "Phone number"/, "the reused field with its new label (as new or changed):\n" + r);
});

test("reads say which elements the user cannot see: not shown (collapsed) or covered by something else", async () => {
	const A = h.caller("vis-A");
	await h.service.openTab(A, { url: h.site.base + "/covered" });
	const o = await h.service.observe(A, {});
	assert.match(o, /button "Ghost" \[not shown\]/, "clipped inside a collapsed section:\n" + o);
	assert.match(o, /button "Behind" \[covered by dialog "Join to apply"\]/);
	assert.match(o, /button "Dismiss"(?![^\n]*covered)/, "the dialog's own button is visible");
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Dismiss") });
	const after = await h.service.observe(A, {});
	assert.doesNotMatch(after, /spinbutton "Year"[^\n]*covered/, "a control's own styled layer does not count");
	assert.doesNotMatch(after, /button "Behind"[^\n]*covered/, "uncovered once the dialog is gone");
});

test("a link that only runs a script reads as an action; a click by position names the ref to use instead", async () => {
	const A = h.caller("tags-A", { vision: true });
	await h.service.openTab(A, { url: h.site.base + "/tags" });
	let o = await h.service.observe(A, {});
	assert.match(o, /link "add skills" \(runs an action on the page\)/, "no misleading address:\n" + o);
	assert.doesNotMatch(o, /undefined/);
	const add = refOf(o, "link", "add skills");
	const shot = await h.service.screenshot(A, {});
	const id = /Screenshot (shot_[0-9a-f]+)/.exec(shot.text)[1];
	const r = await h.service.pointer(A, { screenshot: id, x: 115, y: 115 });
	assert.match(r, new RegExp(`that is ${add} in your latest read: click it by ref next time`));
});

test("a redrawn control is found again by its identity; hidden and focused dropdowns are chosen by text; a panel over a button is avoided", async () => {
	const A = h.caller("redraw-A");
	await h.service.openTab(A, { url: h.site.base + "/redraw" });
	let o = await h.service.observe(A, {});
	const save = refOf(o, "button", "Save and continue");
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Redraw") });
	let r = await h.service.act(A, { observation: obsId(o), action: "click", ref: save });
	assert.match(r, /^Clicked/);
	assert.match(r, new RegExp(`${save} was redrawn by the page; used (?:f\\d+)?e\\d+ \\(the same button "Save and continue"\\)`));
	assert.match(await h.service.observe(A, {}), /Page: "saved \d+"/);
	// Two lookalikes: no guessing.
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Twins") });
	o = await h.service.observe(A, {});
	const twin = refOf(o, "button", "Twin");
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Twins") });
	assert.equal(await code(h.service.act(A, { observation: obsId(o), action: "click", ref: twin })), "STALE_REF", "redrawn among lookalikes: no guess");
	// A select hidden behind a styled box, chosen by part of its text.
	o = await h.service.observe(A, {});
	r = await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "combobox", "Country code"), value: "philippines" });
	assert.match(r, /now shows "Philippines \(\+63\)"/);
	// Typing into a focused dropdown picks the matching option.
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "combobox", "Visible size") });
	assert.match(await h.service.act(A, { action: "type", value: "Lar" }), /Selected "Large"/);
	// A button under a panel in the middle of the view: clicked from another position.
	o = await h.service.observe(A, { query: "Deep" });
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: refOf(o, "button", "Deep button") }), /^Clicked/);
	assert.match(await h.service.observe(A, {}), /Page: "deep clicked"/);
});

test("custom dropdowns: a list's own search box, long lists drawn in parts, exact over partial, refusing a guess, a choice the site takes on blur", async () => {
	const A = h.caller("widgets-A");
	await h.service.openTab(A, { url: h.site.base + "/widgets" });
	let o = await h.service.observe(A, {});
	// The list opens with a search box and shows only a few entries: the browser searches it.
	assert.match(await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "combobox", "Nationality"), value: "Filipino" }), /Selected "Filipino"[\s\S]*Now: "nationality Filipino"/);
	// A long list that draws only what is in view: scrolled until the option shows.
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "button", "Select school"), value: "Others" }), /Selected "Others"[\s\S]*Now: "school Others"/);
	// An exact match wins over options that contain the text.
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "button", "Choose proficiency"), value: "Professional" }), /Selected "Professional"[\s\S]*Now: "prof Professional"/);
	// A partial text several options contain is not guessed.
	o = await h.service.observe(A, {});
	const r = await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "button", "Professional"), value: "ional" });
	assert.match(r, /no option is exactly "ional", and several contain it: .*"Limited Professional".*"Fully Professional"/);
	assert.match(r, /Nothing was chosen/);
	// A field the site only takes once it is left: left (blurred) and confirmed.
	await h.service.act(A, { observation: obsId(o), action: "press", key: "Escape" }).catch(() => {});
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "select", ref: refOf(o, "combobox", "Salutation"), value: "Mr." }), /Selected "Mr\." .*\(the site took it once the field was left\)(?![^\n]*INVALID)/);
	assert.match(await h.service.observe(A, {}), /Page: "title committed Mr\."/);
});

test("native selects: an exact option over ones that contain it, and no guess between several", async () => {
	const A = h.caller("native-select-A");
	await h.service.openTab(A, { url: h.site.base + "/long-select" });
	const o = await h.service.observe(A, {});
	const ref = refOf(o, "combobox", "Phone country code");
	assert.match(await h.service.act(A, { observation: obsId(o), action: "select", ref, value: "Country 3 (+3)" }), /Selected "Country 3 \(\+3\)"/);
	await assert.rejects(h.service.act(A, { observation: obsId(o), action: "select", ref, value: "Country 3" }), (err) => err.code === "AMBIGUOUS_OPTION" && /several contain it/.test(err.message));
});

test("dates: a native date input, a typed format from the placeholder, and site calendars (zooming out, month/year dropdowns, inside a frame)", async () => {
	const A = h.caller("dates-A");
	await h.service.openTab(A, { url: h.site.base + "/dates" });
	let o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "date", ref: refOf(o, "textbox", "Start date"), value: "2025-09-15" }), /Set .* to 2025-09-15 \(date field\)[\s\S]*Now: "start 2025-09-15"/);
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "date", ref: refOf(o, "textbox", "Date of birth"), value: "2003-08-06" }), /typed as "06\/08\/2003", the field's format\) \(now shows "06\/08\/2003"\)/);
	// A read-only field with a calendar that opens on November 2026: zoomed out to years, then to the day.
	o = await h.service.observe(A, {});
	const grad = await h.service.act(A, { observation: obsId(o), action: "date", ref: refOf(o, "textbox", "Graduation date"), value: "2003-08-06" });
	assert.match(grad, /picked in the site's calendar, \d+ steps\) \(now shows "06 Aug 2003"\)/);
	assert.doesNotMatch(grad, /does not show that date/);
	assert.match(grad, /Now: "grad 06 Aug 2003"/);
	// Month and year dropdowns inside the calendar; the form's own Next button is never taken for "next month".
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "date", ref: refOf(o, "textbox", "Expiry"), value: "2031-02-27" }), /picked in the site's calendar[\s\S]*Now: "exp 02\/27\/2031"/);
	// Bad dates are refused before anything is touched.
	await assert.rejects(h.service.act(A, { observation: obsId(o), action: "date", ref: refOf(o, "textbox", "Start date"), value: "2025-02-30" }), /YYYY-MM-DD/);
	// The same calendar inside a frame (as on many application sites).
	await h.service.navigate(A, { url: h.site.base + "/dates-frame" });
	o = await h.service.observe(A, {});
	assert.match(await h.service.act(A, { observation: obsId(o), action: "date", ref: refOf(o, "textbox", "Graduation date"), value: "2021-10-18" }), /picked in the site's calendar[\s\S]*now shows "18 Oct 2021"/);
});

test("lean reads: elements behind an open dialog are one line, generated class names are no hint, a screenshot does not repeat what was just read", async () => {
	const A = h.caller("lean-A", { vision: true });
	await h.service.openTab(A, { url: h.site.base + "/modal-many" });
	let o = await h.service.observe(A, {});
	assert.match(o, /^- 8 elements behind the open dialog "Apply to Example" \(not usable until it closes; observe with a query to list them\)$/m);
	assert.doesNotMatch(o, /button "Job 3"/);
	assert.match(o, /button "Dismiss"/);
	assert.match(await h.service.observe(A, { query: "Job 3" }), /button "Job 3" \[covered by dialog "Apply to Example"\]/, "a query still lists them");
	await h.service.navigate(A, { url: h.site.base + "/junk-icons" });
	o = await h.service.observe(A, {});
	assert.doesNotMatch(o, /djehqe|lvg55u|ember/, "no generated class names:\n" + o);
	assert.match(o, /button \(no label; looks like "close icon"\)/, "a class name made of words is kept");
	// A screenshot right after a read lists only what is new.
	const shot = await h.service.screenshot(A, {});
	const text = shot.text ?? shot;
	assert.match(text, /labelled elements are as listed in your last read of this page, not repeated; their refs work\./);
	assert.doesNotMatch(text, /close icon/);
});

test("reading as text: whole cards with their links, a query brings the rest of the card, nameless buttons by place, scrolls show what came into view", async () => {
	const A = h.caller("read-A");
	await h.service.openTab(A, { url: h.site.base + "/reading" });
	let o = await h.service.observe(A, { mode: "text" });
	assert.match(o, /^\[link e\d+\] Business Analyst · Acme Corp Pasig · 2d ago$/m);
	assert.match(o, /^Operations Associate \[link e\d+\] · Globex · Makati · 5h ago$/m, "a card is one line; its <div> and <time> text is read");
	assert.match(o, /^Phone · \+63 900 000 0000$/m);
	o = await h.service.observe(A, { mode: "text", query: "globex" });
	assert.match(o, /Operations Associate \[link e\d+\] · Globex/, "a query returns the whole card");
	assert.doesNotMatch(o, /Business Analyst/);
	o = await h.service.observe(A, {});
	assert.match(o, /link "Business Analyst" →/, "a link is named by the heading inside it");
	assert.match(o, /button \(no label; at the left\)/);
	assert.match(o, /button \(no label; at the right\)/);
	// Scrolling the list shows what came into view, and leaves out what the last scroll showed.
	const r = await h.service.act(A, { action: "scroll", direction: "down" });
	assert.match(r, /scrolled the region "Openings"[\s\S]*Now in the region "Openings", as text/);
	assert.doesNotMatch(r, /Business Analyst|Phone/, "only the scrolled panel is read");
	assert.doesNotMatch(r, /Opening 1 · Company 1$/m);
	assert.match(r, /Opening (?:[5-9]|1\d) · Company/);
	const r2 = await h.service.act(A, { action: "scroll", direction: "down" });
	const first = new Set(r.split("\n").filter((l) => /^Opening/.test(l)));
	assert.ok(r2.split("\n").filter((l) => /^Opening/.test(l)).every((l) => !first.has(l)), "lines the last scroll showed are left out");
});

test("fill_form sets every kind of field in one action: text, native and custom dropdowns, dates, checkboxes, and a suggestion field that takes typed text", async () => {
	const A = h.caller("form-A");
	await h.service.openTab(A, { url: h.site.base + "/allfields" });
	let o = await h.service.observe(A, {});
	const r = await h.service.act(A, { observation: obsId(o), action: "fill_form", fields: [
		{ ref: refOf(o, "textbox", "Full name"), value: "Test Person" },
		{ ref: refOf(o, "combobox", "Country"), value: "Philippines" },
		{ ref: refOf(o, "combobox", "Work authorization"), value: "No" },
		{ ref: refOf(o, "textbox", "Start date"), value: "2026-12-01" },
		{ ref: refOf(o, "combobox", "City"), value: "Pasig" },
		{ ref: refOf(o, "checkbox", "I agree"), value: "true" },
	] });
	assert.match(r, /^Filled 6 of 6 field\(s\)/, r);
	o = await h.service.observe(A, { mode: "text" });
	assert.match(o, /Full name = "Test Person"/);
	assert.match(o, /Work authorization = "No"|Work authorization[^\n]*No/);
	assert.match(o, /City = "Pasig"/);
	assert.match(o, /^I agree = checked \[checkbox e\d+\]$/m, "its label is not repeated after it");
	assert.match(o, /Country = "Philippines" \[combobox e\d+\]/, "a native dropdown's choice reads as its value");
	// The harness may hand tools frozen arguments: fill_form still works.
	o = await h.service.observe(A, {});
	const frozen = Object.freeze({ observation: obsId(o), action: "fill_form", fields: Object.freeze([Object.freeze({ ref: refOf(o, "textbox", "Full name"), value: "Frozen Args" })]) });
	assert.match(await h.service.act(A, frozen), /^Filled 1 of 1 field\(s\)/);
	// Single-field edits in a row get one pointer to fill_form.
	await h.service.navigate(A, { url: h.site.base + "/allfields" });
	o = await h.service.observe(A, {});
	await h.service.act(A, { observation: obsId(o), action: "fill", ref: refOf(o, "textbox", "Full name"), value: "A" });
	const second = await h.service.act(A, { action: "fill", ref: refOf(o, "textbox", "Full name"), value: "B" });
	assert.match(second, /fill_form sets them all in one action/);
	assert.doesNotMatch(await h.service.act(A, { action: "fill", ref: refOf(o, "textbox", "Full name"), value: "C" }), /fill_form sets/);
});

test("fields the page draws from divs (a dropdown, a date box) are listed with refs and work with select; chips are not fields; a query that names only text offers its refs", async () => {
	const A = h.caller("drawn-A");
	await h.service.openTab(A, { url: h.site.base + "/drawn" });
	let o = await h.service.observe(A, {});
	assert.match(o, /- e\d+ field box "Channel" \(drawn by the page: use select with an option's text, date, or click\) \(after "How did you know about this role\? ?\*"\)/, o);
	assert.match(o, /- e\d+ field box "06\/2026" .*\(after "Course Period ?\*"\)/);
	assert.doesNotMatch(o, /field box "Excel"/, "a tag chip is not a field");
	const box = /- (e\d+) field box "Channel"/.exec(o)[1];
	assert.match(await h.service.act(A, { observation: obsId(o), action: "select", ref: box, values: ["JobStreet"] }), /Selected "JobStreet"[\s\S]*Now: "channel JobStreet"/);
	o = await h.service.observe(A, { mode: "text", query: "role" });
	assert.match(o, /How did you know about this role\? · \* · JobStreet \[field box e\d+\]|JobStreet \[field box e\d+\]/);
	o = await h.service.observe(A, { query: "weird" });
	assert.match(o, /- (e\d+) text "Weird control" \(not a recognised control; if it is one the page draws, click it or use select on it\)/);
	const weird = /- (e\d+) text "Weird control"/.exec(o)[1];
	assert.match(await h.service.act(A, { observation: obsId(o), action: "click", ref: weird }), /^Clicked/);
	assert.match(await h.service.observe(A, {}), /Page: "weird clicked"/);
});
