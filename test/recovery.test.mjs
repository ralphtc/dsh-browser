import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setup, refOf, obsId } from "./harness.mjs";

test("popup closure offers the opener only to its owner and never redirects explicit actions", async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	const s = h.service;
	const a = h.caller("owner");
	const parent = s.newTabRecord("default", "parent", a.session);
	s.newTabRecord("default", "child", a.session).openerTabId = parent.tabId;
	s.current.set(a.session, "child");
	s.onWorkerEvent("default", "tabClosed", { tabId: "child" });
	assert.equal(s.ownTab(a).tabId, parent.tabId);
	assert.throws(() => s.ownTab(a, "child"), /Observe its opener.*parent/);
	assert.throws(() => s.ownTab(h.caller("other"), "child"), /No tab child/);
});

test("open dropdown, restricted choice, stale field, upload and focus recovery on a synthetic form", { timeout: 60000 }, async (t) => {
	const h = await setup();
	const server = createServer((req, res) => {
		res.setHeader("Content-Type", "text/html");
		res.end(`<input aria-label="Full name">
		<input role="combobox" aria-label="Language" aria-expanded="true" aria-controls="list"
			onclick="const box=document.getElementById('list');box.hidden=!box.hidden; this.setAttribute('aria-expanded',!box.hidden)">
		<ul id="list" role="listbox"><li role="option" onclick="const input=document.querySelector('[role=combobox]');input.value='English';input.setAttribute('aria-expanded','false');document.getElementById('list').hidden=true;document.title='Chosen'">English</li></ul>
		<input type="file" aria-label="Upload">
		<button onclick="this.focus()">Focus here</button>`);
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	t.after(async () => { await h.teardown(); server.close(); });
	const s = h.service, a = h.caller("fixture");
	await s.openTab(a, { url: "http://127.0.0.1:" + server.address().port });
	const observe = () => s.observe(a, { mode: "form" });
	let o = await observe();
	const lang = refOf(o, "combobox", "Language");
	assert.match(await s.act(a, { ref: lang, action: "select", value: "English" }), /Selected "English".*\nNow: "Chosen"/);
	o = await observe();
	const res = await s.act(a, { action: "fill_form", observation: obsId(o), fields: [{ ref: lang, value: "Missing" }] });
	assert.match(res, /^Filled 0 of 1/);
	assert.match(res, /Options seen: "English"/);
	o = await observe();
	const field = refOf(o, "textbox", "Full name");
	const partial = await s.act(a, { action: "fill_form", fields: [{ ref: field, value: "Example" }, { ref: "e999999", value: "missing" }] });
	assert.match(partial, /Filled 1 of 2[\s\S]*stopped at e999999/);
	await assert.rejects(s.act(a, { action: "click", ref: "e999999" }), /Fresh controls[\s\S]*Full name/);
	o = await observe();
	const upload = refOf(o, "button", "Upload");
	await assert.rejects(s.act(a, { action: "click", ref: upload }), new RegExp("browser_upload.*" + upload));
	await assert.rejects(s.upload(a, { path: h.file("sample.txt", "test") }), new RegExp("Last file control.*" + upload));
	await s.act(a, { action: "click", ref: refOf(o, "button", "Focus here") });
	await assert.rejects(s.act(a, { action: "type", value: "do not type" }), /Fresh controls[\s\S]*Full name/);
});

test("a redraw cannot move a click to another frame, form or navigation", async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	const s = h.service, tab = s.newTabRecord("default", "test-tab", "session");
	const { parseSnapshot, walk } = await import("../lib/mcp-parse.js");
	const tree = '- form "First" [ref=f7e1]:\n  - button "Continue" [ref=f7e2]';
	const before = [...walk(parseSnapshot(tree))].at(-1);
	let inspects = 0;
	s.backendFor = async () => ({ request: async () => { inspects++; return {}; } });
	const check = () => s.verifyTarget(tab, before.ref, before, undefined, { refind: true });
	for (const other of [tree.replaceAll("f7", "f8"), tree.replace("First", "Second").replace("e2", "e9")]) {
		s.snapshot = async () => other;
		await assert.rejects(check(), { code: "STALE_REF" });
	}
	assert.equal(inspects, 0);
	s.snapshot = async () => tree.replace("e2", "e9");
	assert.equal((await check()).ref, "f7e9");
	s.snapshot = async () => { tab.navSeq++; return tree; };
	await assert.rejects(check(), { code: "STALE_OBSERVATION" });
});

test("a hidden preflight and corrected script form can proceed, but an identical submission stays blocked", { timeout: 45000 }, async (t) => {
	const h = await setup();
	const server = createServer((req, res) => {
		res.setHeader("Content-Type", "text/html");
		res.end(`<section>
			<input aria-label="Code" id="code" value="incomplete">
			<div id="clip" style="height:0;overflow:hidden">
				<button type="button" onclick="document.title='Attempts '+(++window.attempts);code.setAttribute('aria-invalid',code.value!=='complete')">Submit application</button>
			</div>
		</section>
		<button onclick="document.getElementById('clip').style.height='60px'">Expand</button>
		<script>window.attempts=0</script>`);
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	t.after(async () => { await h.teardown(); server.close(); });
	const s = h.service, a = h.caller("correction");
	await s.openTab(a, { url: "http://127.0.0.1:" + server.address().port });
	const o = await s.observe(a, {});
	const submit = () => s.act(a, { action: "click", intent: "submit", ref: refOf(o, "button", "Submit application") });
	await assert.rejects(submit(), { code: "NOT_VISIBLE" });
	await s.act(a, { action: "click", ref: refOf(o, "button", "Expand") });
	assert.match(await submit(), /invalid fields with browser_observe mode=form[\s\S]*Attempts 1/);
	await assert.rejects(submit(), { code: "POSSIBLE_DUPLICATE" });
	await s.act(a, { action: "fill", ref: refOf(o, "textbox", "Code"), value: "complete" });
	assert.match(await submit(), /Attempts 2/);
	await assert.rejects(submit(), { code: "POSSIBLE_DUPLICATE" });
});
