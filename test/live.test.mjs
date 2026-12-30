// Live pictures (stream.js) and a person's input in their own tab: the stream's flow control on its own, then the
// real worker: pushed frames, scrolling where the pointer is, key events and shortcuts, copying out, and dialogs.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import jpeg from "jpeg-js";
import { LiveStreams, encodeMessage, decodeMessages, WINDOW, QUALITY_STEPS, STREAM_TYPE } from "../lib/stream.js";
import { setup, refOf, obsId } from "./harness.mjs";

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

test("a far page that keeps up gets more pictures at a time; one whose confirmations come late gets as few as before", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), res = new FakeRes();
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, ctl);
	const sent = () => res.messages().filter((m) => m.header.type === "frame").map((m) => m.header.seq);
	let seq = 0; const under = [];
	/** Pictures come as fast as they are taken, and are confirmed some time after they were sent. */
	const run = (ms, late) => { for (const end = c.now() + ms; c.now() < end;) { live.onFrame(frame(++seq)); for (const s of sent()) if (!under.some((u) => u.s === s)) under.push({ s, at: c.now() }); for (const u of under) if (!u.done && c.now() - u.at >= late) { u.done = true; live.ack(id, u.s); } c.advance(20); } return under.filter((u) => !u.done).length; };
	assert.ok(run(400, 300) <= WINDOW + 1, "a few to begin with");
	const many = run(6000, 300);
	assert.ok(many >= 8 && many <= 12, "about as many as fit into the way there and back: " + many);
	run(4000, 700);
	assert.ok(run(1000, 700) <= WINDOW + 1, "they were waiting for each other");
	res.end();
});

test("as many pieces of the page are on their way as arrive about as soon as a picture; on a line that is full one, so pictures need not wait", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), res = new FakeRes(), tiles = () => res.messages().filter((m) => m.header.type === "tile").map((m) => m.header.tile);
	ctl.around = async () => {};
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, ctl, { around: true });
	live.onFrame({ ...frame(1), scroll: { x: 0, y: 0 } }); c.advance(300); live.ack(id, 1);
	for (let i = 0; i < 60; i++) live.onTile({ tabId: "t1", navSeq: 3, y: i * 64, width: 390, height: 64, image: Buffer.from([i]) });
	const done = new Set(), under = () => tiles().filter((s) => !done.has(s));
	/** All that are under way arrive, this long after they were sent. */
	const arrive = (ms) => { const now = under(); c.advance(ms); for (const s of now) { done.add(s); live.ackTile(id, s); } };
	assert.equal(under().length, 2, "two to begin with");
	arrive(330); arrive(330);
	assert.equal(under().length, 4, "they come as soon as a picture does: more at once");
	arrive(330);
	assert.equal(under().length, 4, "but no more than four");
	for (let i = 0; i < 4; i++) arrive(900);
	assert.equal(under().length, 1, "they wait for each other: one at a time");
	arrive(330); arrive(330);
	assert.ok(under().length >= 2, "there is room again");
	res.end();
});

test("a phone also gets the page around its picture: nearest first, two to begin with, after the picture; others get none of it", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), tab = { tabId: "t1", profile: "p", navSeq: 3 };
	const around = []; ctl.around = async (on) => { around.push(on); };
	const desk = new FakeRes(), lite = new FakeRes(), res = new FakeRes(), of = (r, type) => r.messages().filter((m) => m.header.type === type).map((m) => m.header);
	await live.open(tab, desk, ctl);
	await live.open(tab, lite, ctl, { around: true, lite: true });
	assert.deepEqual(around, [], "neither a desktop nor data saver has it made");
	const id = await live.open(tab, res, ctl, { around: true });
	assert.deepEqual(around, [true]);
	live.onFrame({ ...frame(1), scroll: { x: 0, y: 1000 } }); live.ack(id, 1);
	const tile = (y, navSeq = 3) => live.onTile({ tabId: "t1", navSeq, y, width: 390, height: 512, image: Buffer.from([y / 512]) });
	for (const y of [0, 512, 1024, 1536, 2048]) tile(y);
	assert.deepEqual(of(res, "tile").map((t) => t.y), [0, 512], "two on their way");
	live.ackTile(id, of(res, "tile")[0].tile);
	assert.deepEqual(of(res, "tile").map((t) => t.y), [0, 512, 1024, 1536], "then those nearest to the screen, one more at once as it came right away");
	live.ackTile(id, of(res, "tile")[1].tile); live.ackTile(id, of(res, "tile")[2].tile);
	assert.deepEqual(of(res, "tile").map((t) => t.y), [0, 512, 1024, 1536, 2048]);
	c.advance(7000); tile(1024);
	assert.equal(of(res, "tile").at(-1).y, 1024, "changed, so again; lost confirmations hold nothing up for good");
	live.ackTile(id, of(res, "tile").at(-1).tile);
	live.onTile({ tabId: "t1", navSeq: 3, y: 1024, width: 700, height: 512, image: Buffer.from([9]) });
	assert.deepEqual([of(res, "tile").at(-1).width, live.byTab.get("t1").tiles.size], [700, 1], "turned: only what is laid out for the new width");
	// What stays in place belongs to a picture, and comes with it or, when it turns out later, right after it.
	const part = (y) => [{ id: "9", x: 0, y, width: 390, height: 60, opacity: 1, look: "a" }], max = { x: 0, y: 5000 }, parts = (seq, y, image = "AAAA") => live.onParts({ tabId: "t1", navSeq: 3, seq, max, parts: part(y), images: { a: image } });
	const told = () => res.messages().map((m) => m.header).filter((h) => h.type === "parts" || h.type === "frame").map((h) => [h.type, h.seq, h.parts?.[0].y, h.images?.a]);
	parts(1, 0); parts(1, -20); parts(1, -20);
	assert.deepEqual(told().slice(-2), [["parts", 1, 0, "AAAA"], ["parts", 1, -20, undefined]], "its own picture once, where it is whenever that is news");
	for (const [seq, y] of [[2, -20], [3, -30], [4, -30]]) { live.onFrame({ ...frame(seq), parts: part(y) }); c.advance(40); }
	assert.deepEqual(told().slice(-3), [["frame", 2, undefined, undefined], ["frame", 3, -30, undefined], ["frame", 4, undefined, undefined]], "with the picture it changed in");
	live.onFrame({ ...frame(5), parts: part(-40) }); c.advance(40); parts(5, -50, "BBBB"); // (no room for picture 5 yet)
	assert.deepEqual(told().at(-1), ["parts", 4, undefined, "BBBB"], "not before its picture");
	live.ack(id, 4); c.advance(40);
	assert.deepEqual(told().at(-1), ["frame", 5, -50, undefined]);
	live.ack(id, 5);
	for (const other of [desk, lite]) assert.equal(of(other, "tile").length + of(other, "parts").length, 0);
	live.onEvent("navigated", { tabId: "t1", navSeq: 4 }); c.advance(7000);
	const before = of(res, "tile").length; live.onFrame({ ...frame(2), navSeq: 4 }); live.ack(id, 2);
	assert.equal(of(res, "tile").length, before, "nothing of the page before");
	res.end();
	assert.deepEqual(around, [true, false], "nobody to make it for");
});

test("what stays in place is told as it is when its picture leaves the encoder, not as it was when that went in", async () => {
	const c = clock(), out = [];
	const live = new LiveStreams({ now: c.now, timers: c.timers, encoders: () => ["any"], makeEncoder: ({ onUnit }) => ({ closed: false, close() { this.closed = true; }, encode(image, meta) { out.push(() => onUnit(Buffer.from("unit"), meta, { key: true })); } }) });
	const res = new FakeRes(), part = (look) => [{ id: "9", x: 0, y: 500, width: 390, height: 60, opacity: 1, ...(look ? { look } : {}) }], max = { x: 0, y: 5000 };
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, { ...control(), around: async () => {} }, { codec: "h264", around: true });
	while (out.length) out.shift()();
	live.onFrame({ ...frame(1), parts: part() }); // it has no picture of its own yet
	live.onParts({ tabId: "t1", navSeq: 3, seq: 1, max, parts: part("a"), images: { a: "AAAA" } }); // now it has, while the encoder is still at it
	while (out.length) out.shift()();
	const last = () => res.messages().map((m) => m.header).filter((h) => h.parts && h.seq === 1).at(-1)?.parts;
	assert.deepEqual(last(), part("a"));
	live.onParts({ tabId: "t1", navSeq: 3, seq: 1, max, parts: part("b"), images: { b: "BBBB" } });
	assert.deepEqual(last(), part("b"), "and what comes later is told at once");
	live.onFrame({ ...frame(2), parts: part("c") });
	live.onEvent("navigated", { tabId: "t1", navSeq: 4 });
	while (out.length) out.shift()(); // the last picture of the page before leaves the encoder only now
	live.ack(id, 2);
	live.onFrame({ ...frame(3), navSeq: 4, parts: part("c") });
	while (out.length) out.shift()();
	assert.deepEqual(res.messages().at(-1).header.parts, part("c"), "a new page is told all of it, though the last one had the same");
	res.end();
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

test("a picture that comes while the page is reconnecting is kept for it: the stream goes on, and so does the page around the picture", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers }), ctl = control(), tab = { tabId: "t1", profile: "p", navSeq: 3 }, around = [];
	ctl.around = async (on) => { around.push(on); };
	const first = new FakeRes(), again = new FakeRes(), late = new FakeRes();
	await live.open(tab, first, ctl, { around: true });
	first.destroy();
	assert.equal(live.onFrame(frame(1)), true, "nobody is told to stop drawing");
	await live.open(tab, again, ctl, { around: true });
	assert.deepEqual(again.frames().map((m) => m.header.seq), [1]);
	again.destroy(); live.onFrame(frame(2)); c.advance(2500);
	await live.open(tab, late, ctl, { around: true }); c.advance(100);
	assert.equal(ctl.acks.at(-1), 2, "Chrome may draw on, however long ago that was");
	assert.deepEqual([around, ctl.stops], [[true], 0]);
	late.destroy(); c.advance(3100);
	assert.equal(ctl.stops, 1);
	assert.equal(live.onFrame(frame(3)), false, "after that a picture is one too many");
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

test("a page that goes still while its pictures wait for a slow connection shows as it is once they are through", { timeout: 40000 }, async () => {
	const h = await setup(), site = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(`<!doctype html><body style="margin:0;height:600px;background:#fff"><script>
		onclick = () => { let n = 0; const timer = setInterval(() => { document.body.style.background = ++n < 12 ? "rgb(" + (250 - n * 15) + ",0,0)" : "#0000c8"; if (n >= 12) clearInterval(timer); }, 45); };</script>`); }).listen(0, "127.0.0.1");
	try {
		await new Promise((r) => site.once("listening", r));
		const { tabId } = await h.service.humanNewTab("default", "http://127.0.0.1:" + site.address().port + "/", "person"), res = new FakeRes(), tab = h.service.tabs.get(tabId);
		await delay(800);
		await h.service.humanStream("default", tabId, { viewer: "v1" }, res);
		const id = res.messages()[0].header.stream, confirm = () => { for (const f of res.frames()) h.service.humanStreamAck(id, f.header.seq); };
		await delay(500); confirm(); await delay(300); confirm();
		for (let round = 0; round < 5; round++) {
			await h.service.humanInput("default", tabId, { type: "click", x: 0.5, y: 0.5, navSeq: tab.navSeq });
			await delay(900); // nothing is confirmed meanwhile
			const through = setInterval(confirm, 20);
			await delay(600); clearInterval(through);
			const { data } = jpeg.decode(res.frames().at(-1).image, { maxMemoryUsageInMB: 64 });
			assert.ok(data[0] < 60 && data[2] > 150, "the last picture is the page as it is: " + [...data.subarray(0, 3)]);
		}
		res.end();
	} finally { site.closeAllConnections(); site.close(); await h.teardown(); }
});

/** A JPEG's own size. */
function sizeOfJpeg(b) { for (let i = 2; i + 9 < b.length; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] >= 0xc0 && b[i + 1] <= 0xc3) return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) }; }

test("a page loaded again that looks the same sends its live picture, too: the remote pages have dropped the last one", { timeout: 30000 }, async () => {
	const h = await setup();
	try {
		const { tabId, profile } = await personTab(h, "/interact"), res = new FakeRes();
		await h.service.humanStream(profile, tabId, { viewer: "v1" }, res);
		const { stream } = res.messages()[0].header, confirm = setInterval(() => h.service.humanStreamAck(stream, 1e9), 50);
		try {
			await delay(1500);
			const { navSeq } = res.frames().at(-1).header;
			await h.service.humanInput(profile, tabId, { type: "reload" });
			await delay(2500);
			assert.ok(res.frames().some((f) => f.header.seq > 0 && f.header.navSeq > navSeq), "a picture of the page as loaded again");
		} finally { clearInterval(confirm); }
		res.end();
	} finally { await h.teardown(); }
});

test("a tab that gets its size as it is first shown sends no picture in the old one, and the new one soon, also to a page that confirms late", { timeout: 40000 }, async () => {
	const h = await setup();
	try {
		const shape = (w, h) => Math.log(w / h), seen = [];
		for (const [width, height] of [[390, 670], [420, 800], [390, 670], [360, 640], [430, 760], [390, 670]]) {
			const { tabId, profile } = await personTab(h, "/interact"), res = new FakeRes(), from = Date.now(), frames = [];
			const write = res.write.bind(res); let id = "";
			res.write = (buf) => {
				for (const { header, image } of decodeMessages(buf)) {
					if (header.type === "hello") id = header.stream;
					if (header.type !== "frame") continue;
					frames.push({ at: Date.now() - from, ...header.viewport, jpeg: sizeOfJpeg(image) });
					setTimeout(() => h.service.humanStreamAck(id, header.seq), 400);
				}
				return write(buf);
			};
			await Promise.all([h.service.humanStream(profile, tabId, { viewer: "v1" }, res), h.service.humanResize(profile, tabId, { viewer: "v1", width, height, zoom: 1, fill: true, claim: true })]);
			const right = (f) => f.width === width && f.height === height && Math.abs(shape(f.jpeg.width, f.jpeg.height) - shape(width, height)) < 0.03;
			while (!frames.some(right) && Date.now() - from < 2500) await delay(20);
			assert.ok(frames.some(right), `a picture at ${width}x${height}: ` + JSON.stringify(frames));
			await delay(300);
			seen.push(...frames);
			res.end();
		}
		assert.deepEqual(seen.filter((f) => Math.abs(shape(f.jpeg.width, f.jpeg.height) - shape(f.width, f.height)) > 0.03), [], "each picture has the shape it says");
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
	const b = await live.open(tab, phone, reduced, { lite: true });
	assert.deepEqual(reduced.starts, []);
	for (let i = 1; i <= 60; i++) {
		live.onFrame(frame(i, 8192));
		live.ack(a, i); live.ack(b, i);
		c.advance(20);
	}
	assert.equal(desktop.frames().length, 60);
	assert.equal(phone.frames().length, 13);
	assert.equal(phone.frames().at(-1).header.seq, 60, "the last update is delivered even if the page stops drawing");
	desktop.end();
	assert.equal(reduced.starts.length, 1);
	live.onFrame(frame(61));
	phone.end(); c.advance(4000);
	assert.equal(phone.frames().length, 13);
	assert.equal(reduced.stops, 1);
	assert.equal(live.byId.size, 0);
});

test("a lone capped viewer paces Chrome and a navigation drops queued old images", async () => {
	const c = clock(), live = new LiveStreams({ now: c.now, timers: c.timers });
	const ctl = control(), res = new FakeRes();
	ctl.capture = async () => null;
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 3 }, res, ctl, { lite: true });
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

test("a page keeps the size of the screenshot an agent may still click on, and takes the panel's shape before the next one", { timeout: 60000 }, async () => {
	const h = await setup({ screenshotMaxAgeSeconds: 5 });
	const s = h.service, c = h.caller("agent", { vision: true });
	const site = createServer((_q, a) => a.setHeader("content-type", "text/html").end(`<!doctype html><title>x</title><style>body{margin:0;height:100vh}button{position:fixed;left:20px;width:100px;height:40px}</style>
		<p id=out>-</p><button id=low style="bottom:10px">Low</button><button id=above style="bottom:60px">Above</button>
		<script>let r=0;const hits=[],say=()=>out.textContent="sizes "+r+" hits "+hits.join(",")+" end";addEventListener("resize",()=>{r++;say()});for(const b of document.querySelectorAll("button"))b.onclick=()=>{hits.push(b.id);say()}</script>`));
	await new Promise((r) => site.listen(0, "127.0.0.1", r));
	let busy = true; const sizes = [];
	try {
		s.agentBusy = () => busy;
		await s.openTab(c, { url: `http://127.0.0.1:${site.address().port}/` });
		const tab = s.ownTab(c), own = (await s.humanFrame(tab.profile, tab.tabId)).viewport;
		const panel = (width, height) => s.humanResize(tab.profile, tab.tabId, { viewer: "v", width, height, zoom: 1, auto: true, fill: true, claim: true });
		const settle = async () => { while (tab.viewJob) await delay(20); return (await s.humanFrame(tab.profile, tab.tabId)).viewport; };
		const shaped = (width, height) => ({ width: own.width, height: Math.round(own.width * height / width) });
		const look = async () => { const id = /shot_[0-9a-f]+/.exec((await s.screenshot(c, {})).text)[0]; return s.screenshots.get(id); };
		const low = (shot) => ({ screenshot: shot.id, x: 60 * shot.scale, y: (shot.viewport.height - 30) * shot.scale });
		const hits = async () => /hits (\S*) end/.exec(await s.observe(c, { mode: "text" }))[1];
		assert.equal((await panel(900, 700)).mode, "agent");
		assert.deepEqual(await settle(), shaped(900, 700), "no screenshot yet: the height follows the panel");

		const shot = await look();
		assert.deepEqual(shot.viewport, shaped(900, 700));
		for (const [w, hh] of [[600, 700], [1000, 500], [700, 700]]) { assert.equal((await panel(w, hh)).mode, "frozen"); sizes.push((await settle()).height); }
		assert.deepEqual(new Set(sizes), new Set([shot.viewport.height]), "the panel's changes wait");
		assert.match(await s.pointer(c, low(shot)), /^Clicked at 60,/);
		await s.act(c, { action: "click", ref: refOf(await s.observe(c, {}), "button", "Above") });
		assert.match(await s.pointer(c, low(shot)), /^Clicked at 60,/, "still good after other steps on the page");
		assert.equal(await hits(), "low,above,low");

		// the next picture shows the page in the panel's shape of now
		const next = await look();
		assert.deepEqual(next.viewport, shaped(700, 700));
		await assert.rejects(s.pointer(c, low(shot)), /viewport size changed/, "the older picture no longer fits");
		// a size asked for while the picture is being taken waits as well
		const [during] = await Promise.all([look(), delay(5).then(() => panel(1200, 500))]);
		assert.deepEqual(await settle(), during.viewport);
		await s.pointer(c, low(during));
		assert.equal(await hits(), "low,above,low,low");
		// closing the panel changes nothing either
		tab.view = null; s.applyView(tab);
		assert.deepEqual(await settle(), during.viewport);
		await panel(800, 700);

		busy = false; assert.equal((await panel(800, 700)).mode, "fit");
		assert.deepEqual(await settle(), { width: 800, height: 700 }, "the agent is done: the page fills the panel at once");
		busy = true;
		await look(); assert.equal((await panel(500, 700)).mode, "frozen");
		s.noteHumanActivity(tab); assert.equal((await panel(500, 700)).mode, "agent", "the person used the page: that picture is void");
		await look(); assert.equal((await panel(600, 700)).mode, "frozen");
		await s.navigate(c, { direction: "reload" }); assert.equal((await panel(600, 700)).mode, "agent", "a new page");
		await look(); assert.equal((await panel(900, 700)).mode, "frozen");
		await delay(5100); assert.equal((await panel(900, 700)).mode, "agent", "too old to click on");
		assert.deepEqual(await settle(), shaped(900, 700));
	} finally { site.close(); await h.teardown(); }
});

test("a click by position finds its tab by the screenshot, and takes the latest one when the agent names none", { timeout: 60000 }, async () => {
	const h = await setup();
	const s = h.service, c = h.caller("agent", { vision: true }), other = h.caller("someone else", { vision: true });
	const site = createServer((_q, a) => a.setHeader("content-type", "text/html").end('<!doctype html><title>x</title><body style="margin:0"><button style="position:fixed;left:0;top:0;width:200px;height:80px" onclick="this.textContent=\'pressed\'">Press</button>'));
	await new Promise((r) => site.listen(0, "127.0.0.1", r));
	const url = `http://127.0.0.1:${site.address().port}/`, idOf = (r) => /shot_[0-9a-f]+/.exec(r.text)[0];
	try {
		await s.openTab(c, { url }); const first = s.ownTab(c), shot = idOf(await s.screenshot(c, {}));
		await s.openTab(c, { url: url + "second" }); const second = s.ownTab(c);
		assert.notEqual(first, second);
		assert.match(await s.pointer(c, { screenshot: shot, x: 50, y: 30 }), /^Clicked at 50,30 \(button "Press"/);
		assert.match(await s.observe(c, { tab: first.tabId }), /"pressed"/);
		assert.doesNotMatch(await s.observe(c, { tab: second.tabId }), /"pressed"/);
		await assert.rejects(s.pointer(c, { tab: second.tabId, screenshot: shot, x: 50, y: 30 }), new RegExp(`${shot} is of tab ${first.tabId}, not ${second.tabId}`));
		for (const none of ["true", null, "latest"]) await assert.rejects(s.pointer(c, { tab: second.tabId, screenshot: none, x: 50, y: 30 }), /Unknown screenshot/, "none taken of that tab");
		await s.screenshot(c, { tab: second.tabId, attach: false });
		await assert.rejects(s.pointer(c, { tab: second.tabId, screenshot: "true", x: 50, y: 30 }), /Unknown screenshot/, "one the agent never saw");
		const seen = idOf(await s.screenshot(c, { tab: second.tabId }));
		await assert.rejects(s.pointer(c, { tab: second.tabId, screenshot: "shot_000000000000", x: 50, y: 30 }), /Unknown screenshot/, "a wrong id is not guessed at");
		assert.match(await s.pointer(c, { tab: second.tabId, screenshot: "true", x: 50, y: 30 }), new RegExp(`^Clicked at 50,30 .*Used your latest screenshot, ${seen}`));
		assert.match(await s.observe(c, { tab: second.tabId }), /"pressed"/);
		await s.openTab(other, { url }); await assert.rejects(s.pointer(other, { screenshot: seen, x: 50, y: 30 }), /Unknown screenshot/, "another conversation's");
	} finally { site.close(); await h.teardown(); }
});
