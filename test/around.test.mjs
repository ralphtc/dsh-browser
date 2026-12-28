// The page around a phone's picture: the pixel work, and what Chrome's layers of a real page come to.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import jpeg from "jpeg-js";
import { PageAround } from "../lib/around.js";
import { density, layOver, readPng, tileOrder } from "../lib/around-pixels.js";
import { testChrome } from "./browser-paths.mjs";
import { setup } from "./harness.mjs";

/** A PNG of given raw values, its lines using all five filters in turn. */
function png(width, height, channels, value) {
	const raw = Buffer.alloc((width * channels + 1) * height), stride = width * channels, at = (y, i) => y < 0 || i < 0 ? 0 : value(Math.floor(i / channels), y, i % channels);
	for (let y = 0; y < height; y++) {
		const kind = y % 5; raw[y * (stride + 1)] = kind;
		for (let i = 0; i < stride; i++) {
			const a = i < channels ? 0 : at(y, i - channels), b = at(y - 1, i), c = i < channels ? 0 : at(y - 1, i - channels), p = a + b - c, [pa, pb, pc] = [a, b, c].map((v) => Math.abs(p - v));
			raw[y * (stride + 1) + 1 + i] = at(y, i) - [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][kind];
		}
	}
	const chunk = (type, data) => { const b = Buffer.alloc(data.length + 12); b.writeUInt32BE(data.length); b.write(type, 4, "latin1"); data.copy(b, 8); return b; };
	const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = channels === 4 ? 6 : 2;
	const data = deflateSync(raw), half = data.length >> 1;
	return Buffer.concat([Buffer.alloc(8), chunk("IHDR", head), chunk("IDAT", data.subarray(0, half)), chunk("IDAT", data.subarray(half)), chunk("IEND", Buffer.alloc(0))]);
}

test("Chrome's PNGs are read as they are, whole or some rows of them", async () => {
	const value = (x, y, c) => (x * 7 + y * 13 + c * 50) & 255;
	for (const channels of [3, 4]) {
		const file = png(33, 21, channels, value);
		for (const [from, to] of [[0, Infinity], [6, 14], [20, 21]]) {
			const out = await readPng(file, from, to), rows = Math.min(to, 21) - from;
			assert.deepEqual([out.width, out.height, out.data.length], [33, 21, 33 * rows * 4]);
			for (let y = 0; y < rows; y++) for (let x = 0; x < 33; x++) for (let c = 0; c < 4; c++) assert.equal(out.data[(y * 33 + x) * 4 + c], c === 3 && channels === 3 ? 255 : value(x, y + from, c));
		}
	}
	await assert.rejects(readPng(png(33, 21, 3, value).subarray(0, 120)), "a broken one is an error");
});

test("layers are laid over the page at their place, within their box, as strongly as they show", () => {
	const plain = (width, height, ...rgba) => ({ width, height, data: Buffer.from(Array.from({ length: width * height }, () => rgba).flat()) });
	const under = plain(4, 4, 100, 100, 100, 255), px = (x, y) => under.data[(y * 4 + x) * 4];
	layOver(under, plain(3, 3, 200, 0, 0, 255), 2, -1, 0.5);
	assert.deepEqual([px(1, 0), px(2, 0), px(3, 1), px(3, 2)], [100, 150, 150, 100]);
	layOver(under, plain(4, 4, 250, 0, 0, 255), 0, 0, 1, [0, 3, 2, 4]);
	assert.deepEqual([px(0, 2), px(0, 3), px(1, 3), px(2, 3)], [100, 250, 250, 100]);
	assert.deepEqual([density(plain(2, 2, 9, 9, 9, 0)), density(plain(2, 2, 9, 9, 9, 255)), density(plain(2, 2, 9, 9, 9, 90))], [{ clear: true, solid: false }, { clear: false, solid: true }, { clear: false, solid: false }]);
});

test("the tiles on the screen come first, then those ahead, then those behind", () => {
	const at = { y: 5120, height: 700, ahead: 1500, behind: 700, end: 9000 };
	assert.deepEqual(tileOrder({ ...at, up: false }), [10, 11, 12, 9, 13, 14, 8]);
	assert.deepEqual(tileOrder({ ...at, up: true }), [10, 9, 11, 8, 7, 12]);
	assert.deepEqual(tileOrder({ ...at, y: 0, up: false, end: 1200 }), [0, 1, 2], "not beyond the page");
});

test("a real page: the tiles hold the page as it scrolls, what stays in place comes on its own, and the page notices nothing", { timeout: 60_000 }, async (t) => {
	// Blocks of 200 px, each its own red; a green header, a see-through round button, a layer of the page's own at 1000.
	const PAGE = `<!doctype html><title>x</title><style>body{margin:0}.b{height:200px}header{position:fixed;top:0;left:0;right:0;height:50px;background:rgb(0,200,0)}#dot{position:fixed;right:10px;bottom:10px;width:60px;height:60px;border-radius:50%;background:rgb(0,0,220)}#own{position:absolute;left:100px;top:1000px;width:80px;height:80px;background:rgb(250,250,0);will-change:transform}</style>
<script>for(let i=0;i<40;i++)document.write('<div class="b" style="background:rgb('+i*6+',30,30)"></div>');window.heard=[];for(const e of["scroll","resize","blur","visibilitychange"])addEventListener(e,()=>heard.push(e),true);</script><header></header><div id="dot"></div><div id="own"></div>`;
	const site = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end(req.url === "/short" ? "<body style='margin:0'>short" : PAGE); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); site.close(); });
	const page = await browser.newPage({ viewport: { width: 400, height: 600 } }), tiles = new Map(), parts = [], logs = [];
	await page.goto("http://127.0.0.1:" + site.address().port);
	const main = await page.context().newCDPSession(page), frameId = async () => (await main.send("Page.getFrameTree")).frameTree.frame.id;
	const around = new PageAround({ open: () => page.context().newCDPSession(page), frameId, size: () => page.viewportSize(), nudge: () => page.screenshot(), log: (m) => logs.push(m), emit: (event, data) => { if (event === "pageTile") tiles.set(data.y, data); else parts.push(data); } });
	t.after(() => around.stop());
	const until = async (what, check) => { const end = Date.now() + 8000; for (;;) { if (check()) return; if (Date.now() > end) assert.fail(what + " " + JSON.stringify([logs, [...tiles.keys()], parts.at(-1)])); await wait(40); } };
	const colour = (y, x) => { const tile = tiles.get(Math.floor(y / 512) * 512), i = jpeg.decode(tile.image), at = (Math.floor((y - tile.y) * i.height / tile.height) * i.width + Math.floor(x * i.width / tile.width)) * 4; return [...i.data.subarray(at, at + 3)]; };
	const near = (got, want) => got.every((v, i) => Math.abs(v - want[i]) < 16) || assert.fail(`${got} is not ${want}`);
	await around.start(1);
	await until("the page above and below", () => tiles.size >= 5 && parts.length);
	for (const y of [20, 700, 1500, 2300]) near(colour(y, 200), [Math.floor(y / 200) * 6, 30, 30]); // (the header is not in it)
	near(colour(1040, 140), [250, 250, 0]);
	const { max, parts: fixed } = parts.at(-1);
	assert.deepEqual(max, { x: 0, y: 7400 });
	assert.deepEqual(fixed.map((p) => [p.y, p.height, !!p.look && !!parts.at(-1).images[p.look]]).sort((a, b) => a[0] - b[0]), [[0, 50, false], [530, 60, true]], "the header as the live picture has it, the button with its own picture");
	assert.deepEqual(await page.evaluate(() => heard), [], "no event");

	await page.evaluate(() => scrollTo(0, 5000)); assert.deepEqual(around.framed({ y: 5000, seq: 1 }).map((p) => p.id), fixed.map((p) => p.id), "a picture comes with what stays in place in it");
	await until("the page around the new place", () => [4608, 5120, 5632, 6144].every((y) => tiles.has(y)));
	near(colour(5300, 200), [26 * 6, 30, 30]);
	const was = tiles.get(5120);
	await page.evaluate(() => { document.querySelectorAll(".b")[26].style.background = "rgb(20,20,240)"; });
	await until("what changed, again", () => tiles.get(5120) !== was);
	near(colour(5300, 200), [20, 20, 240]);

	await page.goto("http://127.0.0.1:" + site.address().port + "/short");
	tiles.clear(); parts.length = 0;
	await around.start(2);
	await until("a page that does not scroll", () => parts.length);
	assert.deepEqual([parts.at(-1), tiles.size], [{ navSeq: 2, seq: 0, max: { x: 0, y: 0 }, parts: [], images: {} }, 0]);
	assert.deepEqual(logs, []);
});

test("a bar that the page draws in other layers for a moment, in sight or out of it, is told whole all the time", { timeout: 40_000 }, async (t) => {
	// A box on a bar that sticks to the bottom of the first part of the page. While it glows, it is an empty layer with a light turning on it.
	const PAGE = `<!doctype html><title>x</title><style>body{margin:0}p{margin:0;height:40px}#bar{position:sticky;bottom:0;height:170px;background:linear-gradient(#fff0,#fff 30px)}#box{position:absolute;left:16px;right:16px;top:28px;height:108px;border-radius:24px;background:#fff;box-shadow:0 2px 12px #0003;will-change:transform}
		.glow{box-shadow:none!important;background:none!important;overflow:hidden}i{display:none;position:absolute;inset:0;background:#fff;will-change:transform}.glow i{display:block}i::before{content:"";position:absolute;left:0;top:-120px;width:358px;height:358px;background:conic-gradient(#f0f3,#0ff3,#f0f3);animation:turn 1s linear infinite}@keyframes turn{to{transform:rotate(360deg)}}</style>
		<div>${"<p>On the page</p>".repeat(40)}<div id="bar"><div id="box">Ask<i></i></div></div></div>${"<p>After it</p>".repeat(80)}`;
	const site = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(PAGE); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); site.close(); });
	const page = await browser.newPage({ viewport: { width: 400, height: 640 } }), told = [];
	await page.goto("http://127.0.0.1:" + site.address().port);
	const main = await page.context().newCDPSession(page), frameId = async () => (await main.send("Page.getFrameTree")).frameTree.frame.id;
	const around = new PageAround({ open: () => page.context().newCDPSession(page), frameId, size: () => page.viewportSize(), nudge: () => page.screenshot(), emit: (event, data) => { if (event === "pageParts") told.push(data.parts); } });
	t.after(() => around.stop());
	await around.start(1);
	const box = (parts) => parts.find((p) => p.look && p.width > 300 && p.height < 170), end = Date.now() + 8000;
	while (!box(told.at(-1) ?? [])) { if (Date.now() > end) assert.fail("the box, with a picture of its own: " + JSON.stringify(told.at(-1))); await wait(40); }
	await wait(300);
	told.length = 0;
	let y = 1000, seq = 0;
	const go = async (by, times) => { for (let i = 0; i < times; i++) { y += by; await page.evaluate((to) => new Promise((r) => { scrollTo(0, to); requestAnimationFrame(() => requestAnimationFrame(r)); }), y); told.push(around.framed({ y, seq: ++seq })); await wait(50); } };
	const glow = (on) => page.evaluate((now) => document.getElementById("box").classList.toggle("glow", now), on);
	await go(0, 1); await go(60, 4); await glow(true); await go(60, 6); // it goes with the page from about 1170 on
	await go(200, 4); await glow(false); await go(0, 3); // out of sight
	await go(-200, 4); await go(-60, 6);
	const without = told.map((parts, i) => [i, parts]).filter(([, parts]) => !box(parts));
	assert.ok(told.length > 28);
	assert.deepEqual(without.map(([i, parts]) => [i, parts.map((p) => p.look)]), [], "of " + told.length);
});

test("a header that slides in and out is told where it is in each picture, or as somewhat elsewhere", { timeout: 40_000 }, async (t) => {
	const PAGE = `<!doctype html><title>x</title><style>body{margin:0;height:6000px;background:#c33}header{position:fixed;top:0;left:0;right:0;height:50px;background:rgb(0,200,0);transition:transform .25s}.off{transform:translateY(-100%)}</style><header></header><script>let last=0;addEventListener("scroll",()=>{document.querySelector("header").classList.toggle("off",scrollY>last);last=scrollY})</script>`;
	const site = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(PAGE); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); site.close(); });
	const page = await browser.newPage({ viewport: { width: 400, height: 600 } }), seen = [];
	await page.goto("http://127.0.0.1:" + site.address().port);
	const main = await page.context().newCDPSession(page), frameId = async () => (await main.send("Page.getFrameTree")).frameTree.frame.id;
	const around = new PageAround({ open: () => page.context().newCDPSession(page), frameId, size: () => page.viewportSize(), nudge: () => page.screenshot(), emit: () => {} });
	t.after(() => around.stop());
	await around.start(1);
	for (const end = Date.now() + 8000; !around.taken;) { assert.ok(Date.now() < end, "the page around the picture"); await wait(40); }
	main.on("Page.screencastFrame", ({ data, metadata, sessionId }) => { seen.push({ data, parts: around.framed({ y: Math.round(metadata.scrollOffsetY), seq: seen.length + 1 }) }); main.send("Page.screencastFrameAck", { sessionId }).catch(() => {}); });
	await main.send("Page.startScreencast", { format: "jpeg", quality: 80 });
	const go = (y) => page.evaluate((to) => scrollTo(0, to), y);
	for (let round = 0; round < 3; round++) { await go(1000); await wait(500); await go(900); await wait(120); await go(850); await wait(500); }
	await main.send("Page.stopScreencast");
	const wrong = seen.flatMap(({ data, parts }, i) => {
		const { width, height, data: px } = jpeg.decode(Buffer.from(data, "base64")); let rows = 0;
		while (rows < height && px[(rows * width + 200) * 4 + 1] > 120) rows++; // of the header, in this picture
		const p = parts?.find((q) => q.height === 50), reach = p ? p.y + p.height + 16 + (p.loose ? p.height : 0) : 0;
		return rows > reach ? [[i, rows, p && [p.y, !!p.loose]]] : [];
	});
	assert.ok(seen.length > 20, "pictures: " + seen.length);
	assert.deepEqual(wrong, [], "in the picture beyond where it was told");
	assert.equal(seen.at(-1).parts.find((q) => q.height === 50).y, 0, "and at rest in its place");
});

test("a sharper still of a scrolled page shows what is on the screen", { timeout: 40_000 }, async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	const site = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(`<body style="margin:0"><div style="height:1000px;background:#c00"></div><div style="height:3000px;background:#00c"></div>`); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	t.after(() => { site.closeAllConnections(); site.close(); });
	const { tabId } = await h.service.humanNewTab("default", "http://127.0.0.1:" + site.address().port, "person");
	await h.service.humanInput("default", tabId, { type: "wheel", x: 0.5, y: 0.5, deltaY: 1500 }, "person");
	await wait(400);
	const { image } = await (await h.service.backendFor(h.service.tabs.get(tabId))).request("frame", { tabId, format: "jpeg", quality: 90, scale: 1.5 });
	const picture = jpeg.decode(Buffer.isBuffer(image) ? image : Buffer.from(image, "base64"));
	for (const y of [5, picture.height - 5]) { const [r, , b] = picture.data.subarray((y * picture.width + 20) * 4); assert.ok(b > 180 && r < 40, `blue at ${y}: ${r} ${b}`); }
});

test("a document that begins while the session for the last one is still being opened: one session, and what it reports is heard", async () => {
	const { EventEmitter } = await import("node:events"), opened = [], heard = [];
	const open = async () => { const cdp = Object.assign(new EventEmitter(), { send: async () => ({}), detach: async () => {} }); opened.push(cdp); await new Promise((r) => setTimeout(r, 20)); return cdp; };
	const around = new PageAround({ open, frameId: () => "f", nudge: async () => {}, size: () => ({ width: 400, height: 600 }), emit: () => {} });
	around.changed = (layers) => heard.push(layers);
	await Promise.all([around.start(1), around.start(2)]);
	around.cdp.emit("LayerTree.layerTreeDidChange", { layers: [] });
	around.stop();
	assert.equal(opened.length, 1);
	assert.equal(heard.length, 1);
});
