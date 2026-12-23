// Live pictures (stream.js) and a person's input in their own tab: the stream's flow control on its own, then the
// real worker: pushed frames, scrolling where the pointer is, key events and shortcuts, copying out, and dialogs.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { LiveStreams, encodeMessage, decodeMessages, WINDOW, QUALITY_STEPS, STREAM_TYPE } from "../lib/stream.js";
import { setup } from "./harness.mjs";

// ---- the stream on its own ----

class FakeRes extends EventEmitter {
	constructor() { super(); this.chunks = []; this.full = false; this.ended = false; this.socket = { setNoDelay() {} }; }
	writeHead(status, headers) { this.status = status; this.headers = headers; }
	write(buf) { this.chunks.push(buf); return !this.full; }
	end() { this.ended = true; this.emit("close"); }
	destroy() { this.end(); }
	messages() { return [...decodeMessages(Buffer.concat(this.chunks))]; }
	frames() { return this.messages().filter((m) => m.header.type === "frame"); }
}
function clock() {
	let now = 0; const due = [];
	const timers = {
		setTimeout: (fn, ms) => { const t = { at: now + ms, fn }; due.push(t); return t; },
		clearTimeout: (t) => { const i = due.indexOf(t); if (i >= 0) due.splice(i, 1); },
		setInterval: (fn, ms) => { const t = { at: now + ms, fn, every: ms }; due.push(t); return t; },
		clearInterval: (t) => { const i = due.indexOf(t); if (i >= 0) due.splice(i, 1); },
	};
	const advance = (ms) => { const end = now + ms; for (;;) { due.sort((a, b) => a.at - b.at); const t = due[0]; if (!t || t.at > end) break; now = t.at; if (t.every) t.at += t.every; else due.shift(); t.fn(); } now = end; };
	return { timers, now: () => now, advance };
}
function control() {
	const c = { starts: [], acks: [], stops: 0, captures: 0 };
	c.start = async (q) => { c.starts.push(q); };
	c.ack = async (seq) => { c.acks.push(seq); };
	c.stop = async () => { c.stops++; };
	c.capture = async () => { c.captures++; return { image: Buffer.from([0xff, 0xd8, 1]).toString("base64"), navSeq: 3, viewport: { width: 800, height: 600 }, title: "now" }; };
	return c;
}
const frame = (seq, bytes = 10) => ({ tabId: "t1", seq, navSeq: 3, image: Buffer.alloc(bytes, seq), viewport: { width: 800, height: 600 }, title: "T" });

test("messages round-trip through the stream's framing", () => {
	const all = Buffer.concat([encodeMessage({ type: "hello", stream: "s" }), encodeMessage({ type: "frame", seq: 1 }, Buffer.from([1, 2, 3]))]);
	const out = [...decodeMessages(all)];
	assert.deepEqual(out.map((m) => m.header), [{ type: "hello", stream: "s" }, { type: "frame", seq: 1 }]);
	assert.deepEqual([...out[1].image], [1, 2, 3]);
	assert.equal([...decodeMessages(all.subarray(0, all.length - 1))].length, 1, "an incomplete message waits for its rest");
});

test("a page gets the picture as it is now, then at most WINDOW unconfirmed ones; Chrome waits while this sole page is full", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), res = new FakeRes();
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3, dialog: null }, res, ctl);
	await delay(0);
	assert.equal(res.status, 200); assert.equal(res.headers["content-type"], STREAM_TYPE);
	assert.deepEqual(res.messages().map((m) => m.header.type), ["hello", "frame"], "hello, then a captured picture");
	assert.deepEqual(ctl.starts, [QUALITY_STEPS[0]]);
	for (let seq = 1; seq <= WINDOW + 2; seq++) { live.onFrame(frame(seq)); c.advance(40); }
	assert.equal(res.frames().length, WINDOW, "the captured one and two pushed ones: the window is full");
	assert.deepEqual(ctl.acks, [1], "Chrome was let draw again only while the page had room");
	live.ack(id, 2);
	c.advance(40);
	assert.equal(res.frames().length, WINDOW + 1, "the newest waiting picture goes once the page confirms");
	assert.equal(res.frames().at(-1).header.seq, WINDOW + 2, "older waiting pictures are skipped");
});

test("a full viewer cannot throttle a second viewer and catches up with the newest frame", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control();
	const tab = { tabId: "t1", profile: "p", navSeq: 3 }, fast = new FakeRes(), slow = new FakeRes();
	ctl.capture = async () => null;
	const a = await live.open(tab, fast, ctl), b = await live.open(tab, slow, ctl);
	for (let seq = 1; seq <= 60; seq++) {
		live.onFrame(frame(seq));
		live.ack(a, seq);
		c.advance(40);
		assert.equal(ctl.acks.at(-1), seq);
	}
	assert.equal(fast.frames().length, 60);
	assert.equal(slow.frames().length, WINDOW);
	assert.equal(ctl.starts.at(-1), QUALITY_STEPS[0]);
	live.ack(b, 1);
	assert.equal(slow.frames().at(-1).header.seq, 60);
	fast.end();
	live.onFrame(frame(61)); c.advance(100);
	assert.equal(ctl.acks.at(-1), 60, "the remaining viewer is full");
	live.onEvent("navigated", { tabId: "t1", navSeq: 4 });
	live.ack(b, 60); c.advance(100);
	assert.equal(slow.frames().at(-1).header.seq, 60, "discard waiting pictures from the old page");
	assert.equal(ctl.acks.at(-1), 61);
});

test("a connection still sending holds the next picture back, and long holds lower the quality", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), res = new FakeRes();
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, ctl);
	await delay(0);
	res.full = true;                       // the socket keeps refusing more: a slow link
	live.onFrame(frame(1, 50_000));
	c.advance(100);
	assert.deepEqual(ctl.acks, [], "nothing more while the connection is still sending");
	for (let i = 0; i < 3; i++) c.advance(1000);
	assert.ok(ctl.starts.at(-1) < QUALITY_STEPS[0], "held most of the time: smaller pictures");
	res.full = false; res.emit("drain"); live.ack(id, 1);
	c.advance(100);
	assert.deepEqual(ctl.acks, [1]);
	for (let i = 0; i < 20; i++) { c.advance(1000); }
	assert.equal(ctl.starts.at(-1), QUALITY_STEPS[0], "keeping up brings quality back, a step every few seconds");
});

test("dialogs, a new page and a closed tab reach the page; the last page leaving stops the screencast", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), res = new FakeRes();
	await live.open({ tabId: "t1", profile: "p", navSeq: 3, dialog: { id: 1, type: "alert", message: "hi" } }, res, ctl);
	live.onEvent("dialogClosed", { tabId: "t1" });
	live.onEvent("navigated", { tabId: "t1", navSeq: 4 });
	c.advance(1000);
	assert.deepEqual(res.messages().map((m) => m.header.type).filter((t) => t !== "frame"), ["hello", "dialog", "dialog", "nav", "ping"]);
	live.onEvent("tabClosed", { tabId: "t1" });
	assert.ok(res.ended);
	assert.equal(ctl.stops, 0, "not at once: a page changing size reconnects right away");
	c.advance(3000);
	assert.equal(ctl.stops, 1);
});

test("a link that keeps up at full quality gets up to 60 pictures a second; one that falls behind goes back to 30", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), res = new FakeRes();
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, ctl);
	await delay(0);
	// A page that draws all the time: Chrome sends the next picture as soon as it may, and the page confirms at once.
	let seq = 0;
	const run = (ms) => {
		const before = ctl.acks.length;
		for (let t = 0; t < ms; t += 2) {
			if (seq === 0 || ctl.acks.at(-1) === seq) live.onFrame(frame(++seq));
			if (!res.full) live.ack(id, seq);
			c.advance(2);
		}
		return (ctl.acks.length - before) * 1000 / ms;
	};
	const first = run(1000);
	assert.ok(first > 26 && first <= 31, "30 a second to start with: " + first);
	run(2000);
	const fast = run(2000);
	assert.ok(fast > 50 && fast <= 61, "a page keeping up gets up to 60: " + fast);
	res.full = true;                       // the link falls behind
	run(2000);
	res.full = false; res.emit("drain");
	const after = run(1000);
	assert.ok(after <= 31, "back to 30 once it fell behind: " + after);
});

test("a title that changes after the picture reaches the page on its own", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), res = new FakeRes();
	await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, ctl);
	await delay(0);
	live.onFrame({ ...frame(1), title: "" });
	live.onEvent("title", { tabId: "t1", title: "Help" });
	assert.deepEqual(res.messages().filter((m) => m.header.type === "title").map((m) => m.header.title), ["Help"]);
	const late = new FakeRes();
	await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, late, ctl);
	await delay(0);
	assert.equal(late.frames().at(-1).header.title, "Help", "a page that opens later gets the title with the last picture");
});

// ---- the real worker ----

async function personTab(h, path) {
	const { tabId, profile } = await h.service.humanNewTab("default", h.site.base + path);
	await delay(700);
	return { tabId, profile, title: async () => (await h.service.humanFrame(profile, tabId)).title, input: (i) => h.service.humanInput(profile, tabId, i) };
}

test("live pictures: Chrome pushes JPEG frames through the service as the page draws", { timeout: 30000 }, async () => {
	const h = await setup();
	try {
		const { tabId, profile } = await personTab(h, "/interact");
		const res = new FakeRes();
		await h.service.humanStream(profile, tabId, { viewer: "v1" }, res);
		await delay(1500);
		const frames = res.frames();
		assert.ok(frames.length >= 1, "at least the picture as it is now");
		assert.equal(frames[0].image[0], 0xff); assert.equal(frames[0].image[1], 0xd8, "JPEG");
		assert.ok(frames[0].header.viewport.width > 0);
		const hello = res.messages()[0].header;
		assert.ok(h.service.humanStreamAck(hello.stream, Math.max(...frames.map((f) => f.header.seq))).ok, "the page confirms what it showed");
		await h.service.humanInput(profile, tabId, { type: "wheel", x: 0.1, y: 0.5, deltaY: 300, navSeq: frames[0].header.navSeq });
		await delay(800);
		assert.ok(res.frames().length > frames.length, "scrolling draws, and the new pictures are pushed");
		const seqs = res.frames().map((f) => f.header.seq);
		assert.deepEqual(seqs.filter((x) => x > 0), [...seqs.filter((x) => x > 0)].sort((a, b) => a - b), "in order");
		res.end();
	} finally { await h.teardown(); }
});

test("a person's input: scrolling lands where the pointer is (both ways), real key presses and shortcuts, copying out", { timeout: 40000 }, async () => {
	const h = await setup();
	try {
		const tab = await personTab(h, "/interact");
		const { viewport } = await h.service.humanFrame(tab.profile, tab.tabId);
		const at = (x, y) => ({ x: x / viewport.width, y: y / viewport.height });
		await tab.input({ type: "click", ...at(5, 205) });                                   // somewhere else first
		await tab.input({ type: "wheel", ...at(150, 30), deltaX: 150, deltaY: 0 });         // sideways over the strip
		await delay(300); assert.match(await tab.title(), /^h [1-9]/, "the horizontal strip scrolled sideways");
		await tab.input({ type: "wheel", ...at(150, 140), deltaY: 60 });                    // over the inner box
		await delay(300); assert.match(await tab.title(), /^v [1-9]/, "the box under the pointer scrolled, not the page");
		await tab.input({ type: "click", ...at(20, 210) });
		await tab.input({ type: "key", key: "q" });
		await delay(200); assert.equal(await tab.title(), "k q", "a typed letter is a real key press");
		await tab.input({ type: "key", key: "Control+Enter" });
		await delay(200); assert.equal(await tab.title(), "submitted");
		await tab.input({ type: "key", key: "Control+Shift+ArrowLeft" });
		await tab.input({ type: "key", key: "F2" });
		await tab.input({ type: "key", key: "End" });
		await assert.rejects(tab.input({ type: "key", key: "Hyper+x" }), /Unsupported key/);
		await tab.input({ type: "key", key: "é" });                                           // no key on the layout: typed
		await tab.input({ type: "key", key: "Control+a" });
		assert.equal((await tab.input({ type: "copy" })).text, "qé", "the field's selection");
		await tab.input({ type: "click", ...at(20, 250) });
		await tab.input({ type: "text", text: "hunter2" });
		await tab.input({ type: "key", key: "Control+a" });
		assert.equal((await tab.input({ type: "copy" })).text, "", "never a password field's text");
	} finally { await h.teardown(); }
});

test("a dialog in a person's own tab is answered from the viewer while other tabs are open", { timeout: 30000 }, async () => {
	const h = await setup();
	try {
		await personTab(h, "/");                                                              // another tab first
		const tab = await personTab(h, "/dialogs");
		const { viewport } = await h.service.humanFrame(tab.profile, tab.tabId);
		// Chrome finishes the click only once the dialog it opened is answered: the viewer answers on its own request.
		const click = tab.input({ type: "click", x: 120 / viewport.width, y: 18 / viewport.height }); // "Delete draft": confirm()
		await delay(800);
		const shown = await h.service.humanFrame(tab.profile, tab.tabId);
		assert.equal(shown.dialog?.type, "confirm");
		assert.deepEqual(await tab.input({ type: "dialog", dialogId: shown.dialog.id, accept: true }), { ok: true });
		await click;
		await delay(300);
		assert.equal(await tab.title(), "deleted", "the page went on as with OK");
	} finally { await h.teardown(); }
});

test("an agent's first step after a person opened tabs finds its own tab", { timeout: 30000 }, async () => {
	const h = await setup();
	try {
		await personTab(h, "/");                       // the browser's first tabs are a person's
		await personTab(h, "/interact");
		const A = h.caller("first-agent-step");
		await h.service.openTab(A, { url: h.site.base + "/dialogs" });
		const o = await h.service.observe(A, {});
		assert.doesNotMatch(o.text ?? String(o), /BACKEND_INCONSISTENT|not found/i);
		assert.match(o.text ?? String(o), /Delete draft/);
	} finally { await h.teardown(); }
});

test("tab sizes: a person's tab fills the window at its page zoom; an agent's keeps its width while it works, changes only between its steps, and fills when it is done", { timeout: 60000 }, async () => {
	const h = await setup();
	const previousBusy = h.service.agentBusy;
	try {
		const mine = await personTab(h, "/interact");
		const own = (await h.service.humanFrame(mine.profile, mine.tabId)).viewport;
		const size = async (t) => (await h.service.humanFrame(t.profile, t.tabId)).viewport;
		const settle = async (t) => { for (let i = 0; i < 50 && t.viewJob !== undefined && h.service.tabs.get(t.tabId).viewJob; i++) await delay(50); await delay(100); };
		const rec = (t) => h.service.tabs.get(t.tabId);
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v1", width: 900, height: 700, zoom: 1, fill: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 900, height: 700 }, "the window's size");
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v1", width: 900, height: 700, zoom: 0.75, fill: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 1200, height: 933 }, "75%: more room for the page, as in Chrome");
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v2", width: 400, height: 800, zoom: 1, fill: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 1200, height: 933 }, "another page does not take over while the first is in use");
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v2", width: 400, height: 800, zoom: 1, fill: true, claim: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 400, height: 800 }, "a page the person opens, focuses or uses takes over at once");
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v1", width: 900, height: 700, zoom: 1, fill: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 400, height: 800 }, "the first page renewing its size does not take it back");
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v1", width: 900, height: 700, zoom: 0.75, fill: true, claim: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 1200, height: 933 });
		// The page loses its size behind the service's back and the viewer streams (no polled picture checks it):
		// renewing the same size changes nothing, the viewer's repair applies it afresh.
		await (await h.service.backendFor(rec(mine))).request("resize", { tabId: mine.tabId, mode: "fit", width: 1165, height: 330 });
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v1", width: 900, height: 700, zoom: 0.75, fill: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 1165, height: 330 }, "a plain renewal trusts the recorded size");
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v1", width: 900, height: 700, zoom: 0.75, fill: true, claim: true, repair: true });
		await settle(rec(mine)); assert.deepEqual(await size(mine), { width: 1200, height: 933 }, "the viewer's repair re-applies the size");
		await h.service.humanResize(mine.profile, mine.tabId, { viewer: "v1", width: 900, height: 700, zoom: 1, fill: false });
		await settle(rec(mine)); assert.deepEqual(await size(mine), own, "Fill off: its own size");

		const agent = await personTab(h, "/interact");
		const tab = rec(agent);
		tab.owner = "agent-session"; tab.agentAt = Date.now();
		let busy = true; h.service.agentBusy = () => busy;
		await h.service.humanResize(agent.profile, agent.tabId, { viewer: "v1", width: 870, height: 1000, zoom: 0.75, fill: true });
		await settle(tab);
		assert.deepEqual(await size(agent), { width: own.width, height: Math.round(own.width * 1000 / 870) }, "the agent's width; the panel's shape; no page zoom");
		// Simulate a lost size override with the service still caching the tall pane.
		const backend = await h.service.backendFor(tab);
		await backend.request("resize", { tabId: tab.tabId, mode: "fit", width: 1280, height: 714 });
		assert.equal((await size(agent)).height, 714);
		await settle(tab);
		assert.deepEqual(await size(agent), { width: own.width, height: Math.round(own.width * 1000 / 870) }, "a fresh picture repairs a lost viewport override");
		// a step in progress: the size waits for it
		let release; const step = tab.mutex.run(() => new Promise((r) => { release = r; }));
		await delay(50);
		busy = false; tab.agentAt = 0;
		await h.service.humanResize(agent.profile, agent.tabId, { viewer: "v1", width: 870, height: 1000, zoom: 1, fill: true });
		await delay(400);
		assert.equal((await size(agent)).width, own.width, "not during the agent's step");
		release(); await step; await settle(tab);
		assert.deepEqual(await size(agent), { width: 870, height: 1000 }, "the agent is done: it fills the window");
		// the agent's next step starts at its own width again
		const inStep = await tab.mutex.run(() => size(agent));
		assert.equal(inStep.width, own.width, "before the agent's step, back to its width");
	} finally { h.service.agentBusy = previousBusy; await h.teardown(); }
});

test("a capped phone coalesces frames ahead of encoding without slowing the desktop", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers });
	const tab = { tabId: "t1", profile: "p", navSeq: 3 };
	const desktop = new FakeRes(), phone = new FakeRes(), full = control(), reduced = control();
	full.capture = reduced.capture = async () => null;
	const a = await live.open(tab, desktop, full);
	const b = await live.open(tab, phone, reduced, { lite: true, fps: 5 });
	assert.deepEqual(reduced.starts, []);
	for (let i = 1; i <= 60; i++) {
		live.onFrame(frame(i, 8192));
		live.ack(a, i); live.ack(b, i);
		c.advance(20);
	}
	assert.equal(desktop.frames().length, 60);
	assert.equal(phone.frames().length, 7);
	assert.equal(phone.frames().at(-1).header.seq, 60, "the last update is delivered even if the page stops drawing");
	desktop.end();
	assert.equal(reduced.starts.length, 1);
	live.onFrame(frame(61));
	phone.end(); c.advance(4000);
	assert.equal(phone.frames().length, 7);
	assert.equal(reduced.stops, 1);
	assert.equal(live.byId.size, 0);
});

test("a lone capped viewer paces Chrome and a navigation drops queued old images", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers });
	const ctl = control(), res = new FakeRes();
	ctl.capture = async () => null;
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, ctl, { lite: true, fps: -5 });
	live.onFrame(frame(1)); live.ack(id, 1); c.advance(99);
	assert.equal(ctl.acks.length, 0);
	c.advance(1); assert.deepEqual(ctl.acks, [1]);
	live.onFrame(frame(2)); live.onFrame(frame(3));
	live.onEvent("navigated", { tabId: "t1", navSeq: 4 });
	c.advance(200);
	assert.deepEqual(res.frames().map(f => f.header.seq), [1, 2]);
	live.onFrame({ ...frame(4), navSeq: 4 });
	assert.equal(res.frames().at(-1).header.seq, 4);
	res.end();
});
