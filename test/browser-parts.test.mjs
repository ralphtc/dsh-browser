// A browser's own parts in the remote page, against the real worker: loading and stop, titles and site icons,
// find in page, the right-click menu and shortcuts a page keeps for itself, a page asking for a file, downloads,
// and address bar suggestions.
import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync, readFileSync } from "node:fs";
import { setup } from "./harness.mjs";
import { History } from "../lib/history.js";

async function personTab(h, path) {
	const { tabId, profile } = await h.service.humanNewTab("default", h.site.base + path);
	return { tabId, profile, input: (i) => h.service.humanInput(profile, tabId, i, "v1") };
}
const viewerTab = (h, tabId) => h.service.humanStatus().profiles.flatMap((p) => p.tabs).find((t) => t.tabId === tabId);
async function until(check, ms = 8000) {
	const end = Date.now() + ms;
	for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) return v; await delay(100); }
}
const navSeq = (h, tabId) => h.service.tabs.get(tabId).navSeq;

test("history: suggestions match every word, open tabs first, then addresses that start with it and pages visited often", () => {
	let now = 1_000_000_000_000;
	const timers = { setTimeout: () => 1, clearTimeout: () => {} };
	const hist = new History("/nonexistent/history.json", { now: () => now, timers });
	hist.visit("p", "https://jobs.example.com/listing/42", "Analyst role");
	hist.visit("p", "https://example.org/jobs", "Jobs board");
	for (let i = 0; i < 5; i++) hist.visit("p", "https://news.example.net/jobs-report", "Jobs report");
	hist.visit("p", "about:blank", "");
	now += 86_400_000;
	const urls = (q, tabs) => hist.suggest("p", q, tabs).map((s) => s.kind + " " + s.url);
	assert.deepEqual(urls("jobs"), ["history https://jobs.example.com/listing/42", "history https://news.example.net/jobs-report", "history https://example.org/jobs"]);
	assert.deepEqual(urls("jobs analyst"), ["history https://jobs.example.com/listing/42"], "every word, in the address or the title");
	assert.deepEqual(urls("report", [{ tabId: "t1", url: "https://news.example.net/jobs-report", title: "Jobs report" }]), ["tab https://news.example.net/jobs-report"], "an open tab comes once, as a tab");
	assert.deepEqual(urls("blank"), [], "only web pages");
	assert.deepEqual(hist.suggest("q", "jobs"), [], "per profile");
});

test("loading shows from the request until the load event; stop ends it; the title and the site's icon reach the tab strip", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const states = [];
		const onEvent = h.service.onWorkerEvent.bind(h.service);
		h.service.onWorkerEvent = (profile, event, data) => { if (event === "tabState") states.push(data); return onEvent(profile, event, data); };
		const slow = await personTab(h, "/slow");
		const mine = () => states.filter((s) => s.tabId === slow.tabId);
		assert.ok(await until(() => mine().some((s) => s.loading === false)), "loading, then loaded");
		assert.ok(mine()[0].loading === true && mine()[0].progress < 0.5, "loading from the request on: " + JSON.stringify(mine()));
		assert.ok(await until(() => !viewerTab(h, slow.tabId)?.loading && viewerTab(h, slow.tabId)?.title === "Slow page"), "loaded, with its title");
		assert.equal(viewerTab(h, slow.tabId).progress, 1);

		const navigating = h.service.humanNavigate(slow.profile, slow.tabId, h.site.base + "/slow?again=1").catch(() => {});
		assert.ok(await until(() => viewerTab(h, slow.tabId)?.loading, 3000), "loading again");
		await slow.input({ type: "stop" });
		assert.equal(viewerTab(h, slow.tabId).loading, false, "stop ends it at once");
		await navigating;

		const iconPage = await personTab(h, "/iconpage");
		const tab = await until(() => viewerTab(h, iconPage.tabId)?.icon && viewerTab(h, iconPage.tabId));
		assert.equal(tab.title, "Icon page");
		assert.match(tab.icon, /^[a-f0-9]{16}$/);
		const icon = h.service.iconFor(tab.icon);
		assert.equal(icon.type, "image/png", "the icon, sniffed though the site sends no image type");
		assert.equal(icon.body.subarray(1, 4).toString(), "PNG");
	} finally { await h.teardown(); }
});

test("find in page counts and steps through matches, marks them without touching the page, and clears", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const t = await personTab(h, "/menu");
		await delay(500);
		let r = await h.service.humanFind(t.profile, t.tabId, "apple", 0);
		assert.deepEqual([r.count, r.index], [3, 0]);
		r = await h.service.humanFind(t.profile, t.tabId, "apple", 1);
		assert.deepEqual([r.count, r.index], [3, 1]);
		r = await h.service.humanFind(t.profile, t.tabId, "apple", -1);
		r = await h.service.humanFind(t.profile, t.tabId, "apple", -1);
		assert.deepEqual([r.count, r.index], [3, 2], "previous wraps to the last");
		r = await h.service.humanFind(t.profile, t.tabId, "APPLE BANANA", 0);
		assert.equal(r.count, 1, "case does not matter");
		const backend = await h.service.backendFor(h.service.tabs.get(t.tabId));
		const page = await backend.request("pageState", { tabId: t.tabId });
		assert.equal(page.title, "Menu", "the page itself is unchanged");
		r = await h.service.humanFind(t.profile, t.tabId, "", 0);
		assert.deepEqual([r.count, r.index], [0, -1]);
		r = await h.service.humanFind(t.profile, t.tabId, "durian", 0);
		assert.equal(r.count, 0);
	} finally { await h.teardown(); }
});

test("a right-click tells the remote page what is under it, or that the page has its own menu; Ctrl+F likewise", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const t = await personTab(h, "/menu");
		await delay(500);
		const vp = (await h.service.humanFrame(t.profile, t.tabId)).viewport;
		const at = (x, y) => ({ x: x / vp.width, y: y / vp.height });
		const right = (x, y) => t.input({ type: "click", ...at(x, y), button: "right", count: 1, report: true, navSeq: navSeq(h, t.tabId) });
		let r = (await right(20, 18)).report;
		assert.match(r.link, /\/popup-target$/);
		assert.equal(r.prevented, false);
		r = (await right(25, 75)).report;
		assert.match(r.image, /\/fav\.png$/);
		r = (await right(50, 130)).report;
		assert.equal(r.editable, true);
		r = (await right(100, 240)).report;
		assert.equal(r.prevented, true, "the page showed its own menu");
		await h.service.humanNavigate(t.profile, t.tabId, h.site.base + "/ownfind");
		await delay(600);
		r = (await t.input({ type: "key", key: "Control+f", report: true, navSeq: navSeq(h, t.tabId) })).report;
		assert.equal(r.prevented, true, "a site with its own find keeps Ctrl+F");
		await h.service.humanNavigate(t.profile, t.tabId, h.site.base + "/menu");
		await delay(600);
		r = (await t.input({ type: "key", key: "Control+f", report: true, navSeq: navSeq(h, t.tabId) })).report;
		assert.equal(r.prevented, false, "otherwise the remote page shows its find bar");
	} finally { await h.teardown(); }
});

test("a page asking for a file: the remote page gets the request, sends the file, and the page receives it; downloads can be fetched", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const t = await personTab(h, "/picker?big=1");
		await delay(500);
		const vp = (await h.service.humanFrame(t.profile, t.tabId)).viewport;
		await t.input({ type: "click", x: 0.1, y: 0.1, navSeq: navSeq(h, t.tabId) }); // "Upload", over the page's top left
		const chooser = await until(() => viewerTab(h, t.tabId)?.chooser);
		assert.ok(chooser?.id, "the remote page is asked for a file");
		assert.equal(chooser.multiple, false);
		const body = Buffer.from("synthetic resume\n");
		const req = Object.assign(Readable.from([body]), { headers: { "content-length": String(body.length) } });
		const staged = await h.service.humanStageUpload(t.profile, t.tabId, "../resume.txt", req);
		assert.match(staged.file, /^u_[a-f0-9]{24}$/);
		assert.equal(staged.size, body.length);
		await h.service.humanChooseFiles(t.profile, t.tabId, chooser.id, [staged.file]);
		const backend = await h.service.backendFor(h.service.tabs.get(t.tabId));
		assert.ok(await until(async () => (await backend.request("pageState", { tabId: t.tabId })).title === "got resume.txt"), "the page got the file, by its own name");
		assert.equal(viewerTab(h, t.tabId).chooser, null);
		await assert.rejects(h.service.humanChooseFiles(t.profile, t.tabId, chooser.id, []), /no longer asks/);

		const d = await personTab(h, "/download");
		await delay(500);
		await d.input({ type: "click", x: 40 / vp.width, y: 15 / vp.height, navSeq: navSeq(h, d.tabId) });
		const saved = await until(() => h.service.humanStatus().downloads.find((x) => x.state === "saved"));
		assert.equal(saved.fileName, "synthetic.txt");
		assert.equal(saved.path, undefined, "the remote page is not told where the file is");
		const file = h.service.humanDownload(saved.id);
		assert.ok(file.path.startsWith(h.service.config.downloadsFolder));
		assert.equal(readFileSync(file.path, "utf8").length, file.size);
		assert.throws(() => h.service.humanDownload("d_nope"), /not available/);
	} finally { await h.teardown(); }
});

test("address bar suggestions come from the tabs open and the pages visited", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		await personTab(h, "/iconpage");
		const t = await personTab(h, "/menu");
		await until(() => viewerTab(h, t.tabId)?.title === "Menu"); // a new tab answers before its page loads
		await h.service.humanNavigate(t.profile, t.tabId, h.site.base + "/dialogs");
		await delay(800);
		const items = h.service.humanSuggest("default", "menu").items;
		assert.ok(items.some((i) => i.kind === "history" && i.url.endsWith("/menu")), JSON.stringify(items));
		const open = h.service.humanSuggest("default", "icon page").items;
		assert.equal(open[0]?.kind, "tab", "an open tab first, found by its title");
		await delay(2200);
		assert.ok(existsSync(h.service.history.path), "kept for the next start");
	} finally { await h.teardown(); }
});

test("a dropdown, date or colour field opens the remote page's own picker (Chrome's pop-ups never show in its pictures); the choice reaches the page", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const t = await personTab(h, "/fields");
		await delay(500);
		const vp = (await h.service.humanFrame(t.profile, t.tabId)).viewport;
		const click = (x, y) => t.input({ type: "click", x: x / vp.width, y: y / vp.height, count: 1, navSeq: navSeq(h, t.tabId) });
		const title = async () => (await (await h.service.backendFor(h.service.tabs.get(t.tabId))).request("pageState", { tabId: t.tabId })).title;
		let { picker } = await click(60, 25);
		assert.equal(picker.kind, "select");
		assert.deepEqual(picker.options.map((o) => [o.label, o.group, o.disabled]), [["apple", "", false], ["orange", "Citrus", false], ["lemon", "Citrus", true]]);
		assert.equal(picker.index, 0);
		assert.deepEqual([Math.round(picker.rect.x), Math.round(picker.rect.y), Math.round(picker.rect.width)], [10, 10, 200]);
		await h.service.humanPick(t.profile, t.tabId, { id: picker.id, index: 1 });
		assert.equal(await title(), "s=orange", "chosen, with the change event the page listens for");
		await assert.rejects(h.service.humanPick(t.profile, t.tabId, { id: picker.id, index: 2 }), /changed/, "a disabled option cannot be chosen");
		({ picker } = await click(60, 75));
		assert.deepEqual([picker.kind, picker.value], ["date", ""]);
		await h.service.humanPick(t.profile, t.tabId, { id: picker.id, value: "2026-12-25" });
		assert.equal(await title(), "d=2026-12-25");
		({ picker } = await click(60, 125));
		assert.deepEqual([picker.kind, picker.value], ["color", "#ff0000"]);
		await h.service.humanPick(t.profile, t.tabId, { id: picker.id, value: "#00ff00" });
		assert.equal(await title(), "c=#00ff00");
		const plain = await click(400, 400);
		assert.equal(plain.picker, undefined, "elsewhere, an ordinary click");
	} finally { await h.teardown(); }
});

test("a person's new tab and address bar answer at once; the address shows where it is going while it loads", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		// Measure tab responsiveness after the browser has started.
		await h.service.running("default");
		let t0 = Date.now();
		const { tabId, profile } = await h.service.humanNewTab("default", h.site.base + "/slow", "s1");
		assert.ok(Date.now() - t0 < 1000, "a new tab answers before its page has loaded: " + (Date.now() - t0) + " ms");
		assert.ok(await until(() => viewerTab(h, tabId)?.loading, 2000));
		assert.match(viewerTab(h, tabId).url, /\/slow$/, "the address it is going to");
		assert.ok(await until(() => viewerTab(h, tabId)?.title === "Slow page"));
		t0 = Date.now();
		await h.service.humanNavigate(profile, tabId, h.site.base + "/slow?again=1");
		assert.ok(Date.now() - t0 < 1000, "the address bar answers at once: " + (Date.now() - t0) + " ms");
		assert.match(viewerTab(h, tabId).url, /again=1$/);
	} finally { await h.teardown(); }
});

test("hovering tells the remote page the page's cursor, the link and the tooltip there", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const t = await personTab(h, "/links");
		await delay(600);
		const vp = (await h.service.humanFrame(t.profile, t.tabId)).viewport;
		const hover = async (x, y) => (await t.input({ type: "move", x: x / vp.width, y: y / vp.height })).hover;
		assert.deepEqual(await hover(40, 48), { cursor: "pointer", link: h.site.base + "/popup-target?b=1", title: "" });
		assert.equal((await hover(40, 145)).cursor, "grab");
		assert.equal((await hover(40, 185)).cursor, "move");
		assert.equal((await hover(40, 305)).cursor, "not-allowed");
		assert.equal((await hover(40, 225)).title, "A helpful tooltip");
		assert.equal((await hover(60, 258)).cursor, "text", "over text: the text cursor");
		assert.equal((await hover(700, 600)).cursor, "default");
	} finally { await h.teardown(); }
});

test("a link opened with the middle button or Ctrl goes to a background tab that belongs with the tab it came from", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const { tabId, profile } = await h.service.humanNewTab("default", h.site.base + "/links", "session-x");
		await delay(1000);
		const vp = (await h.service.humanFrame(profile, tabId)).viewport;
		const before = new Set(h.service.tabs.keys());
		await h.service.humanInput(profile, tabId, { type: "click", x: 40 / vp.width, y: 48 / vp.height, button: "middle", count: 1, navSeq: navSeq(h, tabId) }, "v1");
		const opened = await until(() => [...h.service.tabs.values()].find((x) => !before.has(x.tabId) && x.openerTabId === tabId));
		assert.ok(opened, "a new tab, its opener the tab clicked in");
		assert.equal(opened.background, true, "opened in the background");
		assert.ok(h.service.dockTabs("session-x").tabs.some((x) => x.tabId === opened.tabId), "shown in the same side panel");
		const r = (await h.service.humanInput(profile, tabId, { type: "click", x: 60 / vp.width, y: 345 / vp.height, button: "right", count: 1, report: true, navSeq: navSeq(h, tabId) }, "v1")).report;
		assert.match(r?.link ?? "", /f=1$/, "a right-click inside a frame reports its link too");
	} finally { await h.teardown(); }
});

test("back and forward are offered only where the tab has somewhere to go; a tap in a field asks for the keyboard", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const t = await personTab(h, "/links");
		assert.ok(await until(() => viewerTab(h, t.tabId)?.title === "Links"));
		assert.equal(viewerTab(h, t.tabId).canBack, false);
		await h.service.humanNavigate(t.profile, t.tabId, h.site.base + "/menu");
		assert.ok(await until(() => viewerTab(h, t.tabId)?.title === "Menu" && viewerTab(h, t.tabId).canBack));
		assert.equal(viewerTab(h, t.tabId).canForward, false);
		await t.input({ type: "back" });
		assert.ok(await until(() => viewerTab(h, t.tabId)?.title === "Links" && viewerTab(h, t.tabId).canForward), "back, and now forward");
		await h.service.humanNavigate(t.profile, t.tabId, h.site.base + "/menu");
		await until(() => viewerTab(h, t.tabId)?.title === "Menu");
		await delay(400);
		const vp = (await h.service.humanFrame(t.profile, t.tabId)).viewport;
		const tap = async (x, y) => (await t.input({ type: "click", x: x / vp.width, y: y / vp.height, count: 1, assist: 14, navSeq: navSeq(h, t.tabId) })).editable;
		assert.equal(await tap(60, 130), "text", "a text field");
		assert.equal(await tap(600, 500), "", "elsewhere");
	} finally { await h.teardown(); }
});

test("a closed page can be reopened; files dragged from the person's device are dropped on the page; a scroll answers whether there was anything to scroll up", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const t = await personTab(h, "/menu");
		await until(() => viewerTab(h, t.tabId)?.title === "Menu");
		await h.service.humanCloseTab(t.profile, t.tabId);
		const closed = await until(() => h.service.humanStatus().closedTabs?.[0]);
		assert.equal(closed.title, "Menu");
		const again = await h.service.humanReopenTab("", "s2");
		assert.ok(await until(() => viewerTab(h, again.tabId)?.title === "Menu"), "the page is back");
		assert.equal(h.service.humanStatus().closedTabs.some((c) => c.id === closed.id), false);
		await assert.rejects(h.service.humanReopenTab("c_nope"), /No closed tab/);

		const d = await personTab(h, "/drop");
		await until(() => viewerTab(h, d.tabId)?.title === "Drop");
		const body = Buffer.from("a dropped file");
		const staged = await h.service.humanStageUpload(d.profile, d.tabId, "notes.txt", Object.assign(Readable.from([body]), { headers: {} }), { drop: true });
		await h.service.humanDropFiles(d.profile, d.tabId, { x: 0.5, y: 0.5, tokens: [staged.file] });
		const pageTitle = async () => (await (await h.service.backendFor(h.service.tabs.get(d.tabId))).request("pageState", { tabId: d.tabId })).title;
		assert.ok(await until(async () => (await pageTitle()) === "dropped notes.txt:" + body.length), "the page's drop handler got the file: " + await pageTitle());

		const long = await personTab(h, "/longpage?n=20");
		await until(() => viewerTab(h, long.tabId)?.title === "Long");
		const wheel = (dy) => long.input({ type: "wheel", deltaY: dy, x: 0.5, y: 0.5 });
		assert.equal((await wheel(-100)).above, false, "at the top");
		await wheel(600);
		assert.equal((await wheel(-100)).above, true, "scrolled down");
	} finally { await h.teardown(); }
});
