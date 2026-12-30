// The page around a phone's picture: the pixel work, and what Chrome's layers of a real page come to.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import jpeg from "jpeg-js";
import { PageAround } from "../lib/around.js";
import { density, layOver, placeIn, readPng, tileOrder } from "../lib/around-pixels.js";
import { layerFacts } from "../lib/page-functions.js";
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
	assert.deepEqual([density(plain(2, 2, 9, 9, 9, 0)), density(plain(2, 2, 9, 9, 9, 255)), density(plain(2, 2, 9, 9, 9, 90))], [{ clear: true, solid: false, core: null }, { clear: false, solid: true, core: [0, 0, 2, 2] }, { clear: false, solid: false, core: [0, 0, 2, 2] }]);
	const shadowed = plain(5, 4, 0, 0, 0, 12); for (const [x, y] of [[1, 1], [3, 2]]) shadowed.data[(y * 5 + x) * 4 + 3] = 200;
	assert.deepEqual(density(shadowed).core, [1, 1, 3, 2], "without its shadow");
});

test("the tiles on the screen come first, then those ahead, then those behind", () => {
	const at = { y: 5120, height: 700, ahead: 1500, behind: 700, end: 9000 };
	assert.deepEqual(tileOrder({ ...at, up: false }), [10, 11, 12, 9, 13, 14, 8]);
	assert.deepEqual(tileOrder({ ...at, up: true }), [10, 9, 11, 8, 7, 12]);
	assert.deepEqual(tileOrder({ ...at, y: 0, up: false, end: 1200 }), [0, 1, 2], "not beyond the page");
});

test("a live picture tells where the page is in it; posts that look the same are both told of", () => {
	// Squares on a page of 2000 px, its first 600 again from 1000 on; from 300 to 380 there is an image the sheet lacks.
	let seed = 7; const bars = Array.from({ length: 2000 }, () => (seed = seed * 16807 % 2147483647) % 16 < 6 ? 20 : 240);
	const bar = (y, x = 0) => bars[(((y >= 1000 && y < 1600 ? y - 1000 : y) >> 3) * 7 + (x >> 4)) % 2000], blank = (y) => y >= 300 && y < 380;
	const picture = (width, height, value) => { const data = Buffer.alloc(width * height * 4, 255); for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.fill(value(x, y), (y * width + x) * 4, (y * width + x) * 4 + 3); return { width, height, data }; };
	const sheet = { ...picture(100, 2000, (x, y) => blank(y) ? 240 : bar(y, x)), scale: 1, from: 0, to: 2000, wide: 100, blanks: [[0, 300, 100, 80]] };
	const box = { x: 10, y: 40, width: 80, height: 200 }, shot = (at) => picture(200, 600, (x, y) => { const down = Math.floor(y / 2); return down < 40 || down >= 240 ? 128 : blank(at + down) ? (x * 13 + y * 5) % 200 : bar(at + down, x >> 1); });
	const [best, ...rest] = placeIn(sheet, shot(700), box, 500, 900, [650]);
	assert.ok(Math.abs(best[0] - 700) < 2 && best[1] > 0.95 && rest.every(([, share]) => share < best[1] - 0.2), JSON.stringify([best, rest]));
	assert.deepEqual(placeIn(sheet, shot(50), box, 0, 1500, [1050]).filter(([, share]) => share > 0.9).map(([y]) => Math.round(y / 10) * 10).sort((a, b) => a - b), [50, 1050], "either");
	assert.ok(Math.abs(placeIn(sheet, shot(280), box, 200, 340, [])[0][0] - 280) < 2, "beside what the sheet lacks");
});

/** Follow a page (HTML) as the worker does; what it is told, by its events. */
async function follow(t, html, viewport = { width: 400, height: 600 }) {
	const site = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end(html); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true, args: ["--enable-prefer-compositing-to-lcd-text"] });
	t.after(async () => { await browser.close(); site.close(); });
	const page = await browser.newPage({ viewport }), tiles = new Map(), parts = [], logs = [];
	await page.goto("http://127.0.0.1:" + site.address().port);
	const main = await page.context().newCDPSession(page), frameId = async () => (await main.send("Page.getFrameTree")).frameTree.frame.id;
	const around = new PageAround({ open: () => page.context().newCDPSession(page), frameId, size: () => page.viewportSize(), nudge: () => page.screenshot(), log: (m) => logs.push(m), emit: (event, data) => { if (event === "pageTile") tiles.set(data.view + ":" + data.y, data); else parts.push(data); } });
	t.after(() => around.stop());
	const until = async (what, check) => { const end = Date.now() + 8000; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) assert.fail(what + " " + JSON.stringify([logs, [...tiles.keys()], parts.at(-1)]).slice(0, 1500)); await wait(40); } };
	/** The colour of the page at a height and a place across it, as a tile has it. */
	const colour = (view, y, x) => { const tile = tiles.get(view + ":" + Math.floor(y / 512) * 512); if (!tile) return null; const i = jpeg.decode(tile.image), at = (Math.floor((y - tile.y) * i.height / tile.height) * i.width + Math.floor(x * i.width / tile.width)) * 4; return [...i.data.subarray(at, at + 3)]; };
	return { page, around, tiles, parts, logs, until, colour };
}
const like = (got, want, what = "") => assert.ok(got?.every((v, i) => Math.abs(v - want[i]) < 16), `${what}: ${got} is not ${want}`);

test("a box that scrolls in the page's place is the page: its tiles, where it is in a picture, what sticks in it; and the page again after it", { timeout: 60_000 }, async (t) => {
	// Posts of 200 px, each its own red, between a header and a bar at the bottom; a heading that sticks to the top of the box.
	const p = await follow(t, `<!doctype html><title>x</title><style>html,body{margin:0;height:100%;overflow:hidden;font:20px sans-serif}#app{display:flex;flex-direction:column;height:100%}header,footer{flex:none;height:50px;background:rgb(0,200,0)}#box{flex:1;overflow-y:auto;background:rgb(240,240,200)}#sort{position:sticky;top:0;height:30px;background:rgb(0,0,220);z-index:1}.b{height:180px;margin-bottom:20px}#row{width:50px;height:100px;overflow:auto}</style>
<div id="app"><header></header><div id="box"><div id="sort"></div><script>for(let i=0;i<40;i++)document.write('<div class="b" style="background:rgb('+(20+i*5)+',30,30)">Post '+i+' '+(i*7919).toString(36).repeat(4)+'</div>')</script></div><footer></footer></div>`);
	await p.around.start(1); p.around.framed({ y: 0, seq: 1 });
	const { box, max } = await p.until("the box", () => p.parts.at(-1)?.box && p.parts.at(-1));
	assert.deepEqual([box.x, box.y, box.width, box.height, max], [0, 50, 400, 500, { x: 0, y: 30 + 40 * 200 - 500 }]);
	await p.until("its tiles", () => p.tiles.size >= 5);
	const post = (y) => [20 + Math.floor((y - 80) / 200) * 5, 30, 30]; // (the box begins 50 px down, the first post 30 px down in it)
	for (const y of [200, 700, 1300, 2300]) like(p.colour(box.id, y, 300), post(y), "the page at " + y);
	like(p.colour(box.id, 80 + 190, 300), [240, 240, 200], "between two posts the box's own colour");
	const sort = p.parts.at(-1).parts.filter((part) => part.height === 30);
	assert.deepEqual(sort.map((part) => [part.x, part.y]), [[0, 50]], "the heading stays at the top of the box");
	// Where it is in a picture: from the picture, however late or early Chrome's reports are.
	const picture = () => p.page.screenshot({ type: "jpeg", quality: 70 });
	const before = await picture();
	p.around.wheel(640); await p.page.evaluate(() => { document.getElementById("box").scrollTop = 640; });
	const after = await picture();
	const asked = Date.now(), place = (image) => p.until("a look at a picture in time", () => { p.around.lostAt = null; return p.around.scrolled(image, asked, 0); }); // (a busy computer may take too long)
	assert.deepEqual([(await place(before)).y, (await place(after)).y], [0, 640]);
	await wait(700);
	assert.deepEqual((await p.around.scrolled(Buffer.alloc(0), Date.now(), 0))?.y, 640, "at rest as Chrome says, without a look");
	p.around.framed({ y: 640, seq: 2, box: box.id });
	await p.until("the page further down", () => p.tiles.has(box.id + ":2560"));
	like(p.colour(box.id, 2750, 300), post(2750), "further down");
	// Not clear where a picture is: none, but not for long.
	p.around.wheel(300);
	const strange = jpeg.encode({ width: 400, height: 600, data: Buffer.from(Array.from({ length: 400 * 600 * 4 }, (_, i) => (i * 7919 >> 5) & 255)) }, 70).data, now = Date.now();
	assert.equal(await p.around.scrolled(strange, now, 0), undefined);
	assert.equal((await p.around.scrolled(strange, now + 350, 0))?.y, 640);
	// A dialog that scrolls over it, and then a page that scrolls itself.
	await p.page.evaluate(() => { const d = document.createElement("div"); d.id = "dialog"; d.style = "position:fixed;left:20px;top:80px;width:360px;height:460px;overflow:auto;background:rgb(200,200,250);z-index:9"; d.innerHTML = "<p style='height:3000px;margin:0'>In the dialog</p>"; document.body.append(d); });
	const dialog = await p.until("the dialog", () => p.parts.at(-1).box?.y === 80 && p.parts.at(-1));
	assert.deepEqual([dialog.box.x, dialog.box.width, dialog.max.y, dialog.y], [20, 360, 2540, 0]);
	await p.page.evaluate(() => { document.getElementById("dialog").remove(); document.getElementById("app").remove(); document.documentElement.style.overflow = document.body.style.overflow = "visible"; document.body.innerHTML = "<div style='height:4000px;background:rgb(90,30,30)'>A page</div>"; });
	await p.until("the page itself", () => p.parts.at(-1).box === null && p.parts.at(-1).max.y === 3400 && p.tiles.has("400:512"));
	like(p.colour(400, 1000, 200), [90, 30, 30], "the page");
	assert.deepEqual(p.logs, []);
});

test("what scrolls in a small box of a page is in the tiles as far as the box shows it", { timeout: 60_000 }, async (t) => {
	const p = await follow(t, `<!doctype html><title>x</title><style>body{margin:0}.code{margin:0 50px;height:200px;overflow:auto;background:rgb(250,200,200);white-space:pre}.row{margin:0 50px;overflow-x:auto}.row b{display:block;width:900px;height:100px;background:rgb(0,0,220)}hr{margin:0;border:0;height:100px;background:rgb(0,200,0)}</style>
<script>for(let i=0;i<20;i++)document.write('<div class="code"><b style="display:block;width:900px;height:800px;background:rgb(200,30,30)"></b></div><hr><div class="row" style="background:#efe"><b></b></div><hr>')</script>`);
	await p.around.start(1);
	await p.until("the page", () => p.tiles.size >= 4 && p.parts.length);
	assert.equal(p.parts.at(-1).box, null, "none of them takes the page's place");
	for (const y of [100, 600, 1100]) { like(p.colour(400, y, 200), [200, 30, 30], "in the box"); like(p.colour(400, y, 20), [255, 255, 255], "beside it"); }
	for (const y of [250, 750, 1450]) like(p.colour(400, y, 200), [0, 200, 0], "below a box");
	for (const y of [350, 850]) { like(p.colour(400, y, 200), [0, 0, 220], "in the row"); like(p.colour(400, y, 385), [255, 255, 255], "beside it"); }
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
	assert.deepEqual([parts.at(-1), tiles.size], [{ navSeq: 2, seq: 0, max: { x: 0, y: 0 }, box: null, y: 0, parts: [], images: {} }, 0]);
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

test("a page drawn into one layer named after something hidden is in the tiles; a header pushed off the screen, an endless light and many layers", { timeout: 40_000 }, async (t) => {
	// All that lies over the backdrop is one layer, which Chrome names after the first piece of it: a control that hardly shows.
	const PAGE = `<!doctype html><title>x</title><style>body{margin:0;height:8000px}.b{position:absolute;left:0;width:400px;height:200px}#back{position:absolute;top:0;left:0;width:400px;height:8000px;will-change:transform;background:#fff}#ctl{position:absolute;left:20px;top:20px;opacity:.01}
		header{position:sticky;top:0;height:50px;background:rgb(0,200,0);z-index:2;transition:transform .2s}.off{transform:translateY(-100%)}#light{position:fixed;inset:0;overflow:hidden;z-index:3;pointer-events:none}#light::after{content:"";position:absolute;top:0;bottom:0;width:132px;background:linear-gradient(90deg,#fff0,#fff6,#fff0);animation:go 2s linear infinite}@keyframes go{from{transform:translateX(-140px)}to{transform:translateX(420px)}}
		#top{position:fixed;top:60px;left:40px;width:300px;height:120px;background:rgb(0,0,220);z-index:1}i{position:absolute;width:8px;height:8px;left:380px;will-change:transform;background:#000}</style>
		<header></header><div id="back"></div><div id="ctl">controls</div><script>for(let i=0;i<40;i++)document.write('<div class="b" style="top:'+i*200+'px;background:rgb('+i*6+',30,30)"></div>');for(let i=0;i<200;i++)document.write('<i style="top:'+(i*18+4)+'px"></i>');
		let last=0;addEventListener("scroll",()=>{document.querySelector("header").classList.toggle("off",scrollY>last);last=scrollY;document.getElementById("top").style.transform="translateY("+-scrollY+"px)"})</script><div id="top"></div><div id="light"></div>`;
	const site = createServer((_, res) => { res.setHeader("content-type", "text/html"); res.end(PAGE); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); site.close(); });
	const page = await browser.newPage({ viewport: { width: 400, height: 600 } }), tiles = new Map(), logs = [];
	await page.goto("http://127.0.0.1:" + site.address().port);
	const main = await page.context().newCDPSession(page), frameId = async () => (await main.send("Page.getFrameTree")).frameTree.frame.id;
	const around = new PageAround({ open: () => page.context().newCDPSession(page), frameId, size: () => page.viewportSize(), nudge: () => page.screenshot(), log: (m) => logs.push(m), emit: (event, data) => { if (event === "pageTile") tiles.set(data.y, data); } });
	t.after(() => around.stop());
	await around.start(1);
	const until = async (what, check) => { for (const end = Date.now() + 8000; !check();) { assert.ok(Date.now() < end, what + " " + JSON.stringify([logs, [...tiles.keys()]])); await wait(40); } };
	await until("the tiles", () => tiles.size >= 5);
	const red = (y) => { const tile = tiles.get(Math.floor(y / 512) * 512), i = jpeg.decode(tile.image); return i.data[(Math.floor((y - tile.y) * i.height / tile.height) * i.width + Math.floor(200 * i.width / tile.width)) * 4]; };
	for (const y of [700, 1500, 2300]) assert.ok(Math.abs(red(y) - Math.floor(y / 200) * 6) < 16, `the page at ${y}: ${red(y)}`);
	assert.ok(around.layers.length > 200, "layers: " + around.layers.length);
	let seq = 0;
	const go = async (y) => { await page.evaluate((to) => new Promise((r) => { scrollTo(0, to); requestAnimationFrame(() => requestAnimationFrame(r)); }), y); await wait(400); return around.framed({ y, seq: ++seq }); };
	await go(60); const down = await go(130), box = down.find((p) => p.height === 120);
	assert.ok(!box || Math.abs(box.y + 70) < 2, "what a script takes along with the page is not told as staying: " + JSON.stringify(box));
	assert.deepEqual(down.filter((p) => p.width === 132), [], "nor the light, as something to cut out");
	const head = down.find((p) => p.height === 50);
	assert.ok(head && head.loose, "the header, just off the screen, may show in the picture at any moment: " + JSON.stringify(head));
	const back = (await go(90)).find((p) => p.height === 50);
	assert.equal(back?.y, 0, "and back in its place");
	assert.deepEqual(logs, []);
});

test("videos are in the tiles, what has not loaded is said to be blank; glass, fades, a button without its shadow, and a bar that has just gone", { timeout: 40_000 }, async (t) => {
	const PAGE = `<!doctype html><title>x</title><style>body{margin:0;height:5000px;background:#fff}.box{position:absolute;left:50px;width:300px;height:200px;border-radius:12px;overflow:hidden;background:#000}.box>*{width:100%;height:100%;object-fit:cover}
		header{position:fixed;top:0;left:0;right:0;height:50px;background:#fffb;backdrop-filter:blur(12px)}#pen{position:fixed;right:10px;bottom:90px;width:50px;height:50px;border-radius:50%;background:#024;box-shadow:0 2px 20px #0003;will-change:transform}#pill{position:fixed;left:10px;bottom:150px;width:240px;height:50px;border-radius:25px;background:#fffd;will-change:transform}
		.fade{-webkit-mask-image:linear-gradient(#000 60%,transparent);mask-image:linear-gradient(#000 60%,transparent)}#foot{position:fixed;left:0;right:0;bottom:0;height:80px;background:#fff8;backdrop-filter:blur(9px)}#list{position:absolute;left:50px;top:200px;width:300px;height:100px;background:#0a0}#list p{margin:0;width:20px;height:20px;will-change:transform;background:#00f}</style>
		<div style="position:absolute;top:600px">Words</div><div id="list" class="fade"><p></p></div><div id="foot" class="fade"></div><div class="box" style="top:700px"><video muted autoplay></video></div><div class="box" style="top:1100px"><video muted></video></div><div class="box" style="top:1500px;background:#fff"><img src="/never"></div><header></header><div id="pen"></div><div id="pill"></div>
		<script>const c=document.createElement("canvas");c.width=60;c.height=40;const g=c.getContext("2d");setInterval(()=>{g.fillStyle="rgb(0,"+(Date.now()%2?200:202)+",0)";g.fillRect(0,0,60,40)},30);const v=document.querySelector("video");v.srcObject=c.captureStream(20);v.play()</script>`;
	const site = createServer((req, res) => { if (req.url !== "/") return; res.setHeader("content-type", "text/html"); res.end(PAGE); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); site.closeAllConnections(); site.close(); });
	const page = await browser.newPage({ viewport: { width: 400, height: 600 } }), tiles = new Map(), logs = [];
	await page.goto("http://127.0.0.1:" + site.address().port, { waitUntil: "commit" });
	await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
	const main = await page.context().newCDPSession(page), frameId = async () => (await main.send("Page.getFrameTree")).frameTree.frame.id;
	const around = new PageAround({ open: () => page.context().newCDPSession(page), frameId, size: () => page.viewportSize(), nudge: () => page.screenshot(), log: (m) => logs.push(m), emit: (event, data) => { if (event === "pageTile") tiles.set(data.y, data); } });
	t.after(() => around.stop());
	await around.start(1);
	const until = async (what, check) => { for (const end = Date.now() + 8000; !check();) { assert.ok(Date.now() < end, what + " " + JSON.stringify([logs, [...tiles].map(([y, tile]) => [y, tile.blanks])])); await wait(40); } };
	const colour = (y, x = 200) => { const tile = tiles.get(Math.floor(y / 512) * 512), i = jpeg.decode(tile.image), at = (Math.floor((y - tile.y) * i.height / tile.height) * i.width + Math.floor(x * i.width / tile.width)) * 4; return [...i.data.subarray(at, at + 3)]; };
	await until("the tiles", () => [512, 1024, 1536].every((y) => tiles.has(y)));
	await until("the video in them", () => { const [r, g, b] = colour(800); return g > 170 && r < 40 && b < 40; });
	const has = (y) => tiles.get(y).blanks.map((b) => b[1]);
	assert.deepEqual([has(512), has(1024).sort(), has(1536)], [[], [1100, 1500], [1500]], "the video that plays is there; the other one and the photo are not");
	around.framed({ y: 0, seq: 7 });
	await page.evaluate(() => { document.body.style.background = "rgb(255,250,240)"; });
	await until("a tile made after the seventh picture", () => tiles.get(512).after === 7);
	const parts = around.framed({ y: 0, seq: 8 }), pen = parts.find((p) => p.look && p.core && p.y > 400 && p.x > 250), bar = parts.find((p) => p.height === 50 && p.y === 0);
	assert.equal(bar?.glass, true);
	// Chrome tells the shape of a fade as one more layer, black.
	const foot = parts.filter((p) => p.y > 510 && p.width >= 400), [r, g, b] = colour(215);
	assert.ok(foot.length === 1 && foot[0].height === 80 && foot[0].look && !foot[0].glass && /^linear-gradient/.test(foot[0].fade), "the fading bar once, and how it fades: " + JSON.stringify(foot));
	assert.ok(g > 130 && r < 40 && b < 40, "a fading box in the page has its colour: " + [r, g, b]);
	const [x, y, width, height] = pen.core;
	assert.ok(width >= 50 && width < pen.width - 6 && height >= 50 && Math.abs(pen.x + x + width / 2 - 365) < 4 && Math.abs(pen.y + y + height / 2 - 485) < 6, "the button without its shadow: " + JSON.stringify(pen));

	assert.ok(parts.some((p) => p.width === 240 && !p.gone));
	await page.evaluate(() => new Promise((r) => { document.getElementById("pill").remove(); requestAnimationFrame(() => requestAnimationFrame(r)); }));
	await until("the bar that is gone", () => !around.layers.some((l) => l.width === 240));
	assert.ok(around.framed({ y: 0, seq: 9 }).some((p) => p.width === 240 && p.gone), "a picture may still have it");
	await wait(400);
	assert.ok(!around.framed({ y: 0, seq: 10 }).some((p) => p.width === 240), "but not for long");

	// What cuts a layer off is measured on the page: it may have scrolled on since Chrome told where the layer is.
	const clip = () => page.evaluate((code) => { const [fact] = new Function("return " + code)()(document.querySelector("video")); return fact.clip; }, String(layerFacts));
	const before = await clip();
	await page.evaluate(() => scrollTo(0, 420));
	assert.deepEqual([before, await clip()], [[50, 700, 350, 900], [50, 700, 350, 900]]);
	assert.deepEqual(logs, []);
});

test("a finger's scroll leaves no pointer where it was: nothing lights up there; a mouse's does", { timeout: 40_000 }, async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	let told = null;
	// The page tells how far the list and the page have scrolled, whether a line is lit, and whether somebody seemed to leave at the top.
	const site = createServer((req, res) => { if (req.url.startsWith("/is?")) told = req.url.slice(4); res.setHeader("content-type", "text/html"); res.end(`<body style="margin:0"><style>p{margin:0;height:100px}#list{height:300px;overflow:auto}</style><div id="list">${"<p>in the list</p>".repeat(30)}</div>${"<p>on the page</p>".repeat(60)}<script>let up=0;document.addEventListener("mouseout",(e)=>{if(!e.relatedTarget&&e.clientY<=0)up++});setInterval(()=>fetch("/is?"+[document.getElementById("list").scrollTop,scrollY,document.querySelectorAll("p:hover").length,up]),50)</script>`); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	t.after(() => { site.closeAllConnections(); site.close(); });
	const { tabId } = await h.service.humanNewTab("default", "http://127.0.0.1:" + site.address().port, "person");
	const shows = async (want) => { for (const end = Date.now() + 6000; told !== want;) { assert.ok(Date.now() < end, `${told} is not ${want}`); await wait(50); } };
	const wheel = (y, more) => h.service.humanInput("default", tabId, { type: "wheel", x: 0.5, y, deltaY: 200, ...more }, "person");
	await shows("0,0,0,0");
	await wheel(0.1, { finger: true }); await shows("200,0,0,0");
	await wheel(0.9, { finger: true }); await shows("200,200,0,0");
	await wheel(0.9, { finger: true, glide: 60 }); await shows("200,400,0,0");
	await wheel(0.9, {}); await shows("200,600,1,0");
	await wheel(0.9, { finger: true }); await shows("200,800,0,0");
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

test("the page is replayed again sooner while somebody scrolls it, and in between it has its time to itself", async () => {
	let now = 100_000;
	const around = new PageAround({ open: async () => ({ on() {}, send: async () => ({}), detach: async () => {} }), frameId: () => "f", nudge: async () => {}, size: () => ({ width: 400, height: 600 }), emit: () => {}, now: () => now });
	await around.start(1);
	/** How long after the start of a replay that takes this long the next one may begin, somebody having scrolled this long ago. */
	const next = async (cost, scrolled) => {
		Object.assign(around, { dirty: true, notBefore: 0, movedAt: now - scrolled, pause: 400, taken: { from: 0, to: 9000, end: 9000 }, take: async () => { now += cost; around.dirty = false; return cost; } });
		const began = now;
		await around.step();
		return Math.round(around.notBefore - began);
	};
	assert.equal(await next(100, 200), 400, "the page draws what comes next only as it is scrolled");
	assert.equal(await next(200, 200), 600, "a page that takes long is not held up more than a third of the time");
	assert.equal(await next(200, 20_000), 1200, "a page that moves by itself, a sixth");
	around.stop();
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
