// The remote page on a phone, inside a page like DSH's side panel, against the real browser: the keyboard comes up by
// itself and never covers what is typed, words show as they are written, a flick goes on, and fingers find the buttons.
// Chromium has no on-screen keyboard here: a stand-in takes up the lower part of the screen when a phone's would.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { BASE, registerRoutes } from "../lib/routes.js";
import { videoEncoders } from "../lib/video.js";
import { testChrome } from "./browser-paths.mjs";
import { setup } from "./harness.mjs";

const HEADER = 38, KEYBOARD = 330;
const FORM = `<!doctype html><meta name="viewport" content="width=device-width"><title>Form</title>
<style>body{margin:0;font:16px sans-serif;height:640px;position:relative}input,textarea,button,[contenteditable]{position:absolute;left:20px;width:300px;height:36px;box-sizing:border-box;font:16px sans-serif}</style>
<form novalidate onsubmit="document.title='sent '+this.mail.value;return false"><input name="mail" type="email" style="top:20px"><input name="pass" type="password" style="top:520px"><button style="top:570px;width:100px">Send</button></form>
<textarea style="top:100px;height:400px;width:340px" id="long"></textarea>
<script>document.addEventListener("input",(e)=>{document.title=(e.target.name||e.target.id)+":"+e.target.value.replaceAll("\\n","|")});document.addEventListener("keydown",(e)=>{if(e.key==="Backspace"&&e.ctrlKey)document.title="word"});</script>`;
const WIDE = `<!doctype html><title>Wide</title><style>body{margin:0;width:1000px;font:16px sans-serif}input{position:absolute;left:640px;top:900px;width:260px;height:34px;font:16px sans-serif}</style><p style="height:1200px;margin:0">A page with a fixed width of a thousand pixels</p><input name="q" type="search">`;
const LONG = `<!doctype html><meta name="viewport" content="width=device-width"><title>Long</title><style>body{margin:0}</style><a href="#hit" style="display:block;height:9000px;background:linear-gradient(#fff,#36c)">x</a>`;

// Another site's page inside the page, as a check with pictures to choose or a card form is, and one more inside that.
const FRAMES = `<!doctype html><meta name="viewport" content="width=device-width"><title>Frames</title><style>body{margin:0;height:640px;position:relative}iframe{position:absolute;left:20px;top:80px;width:340px;height:400px;border:3px solid #888;box-sizing:border-box}</style>
<script>document.write('<iframe src="http://localhost:'+location.port+'/squares"></iframe>');addEventListener("message",(e)=>{document.title=e.data});</script>`;
const SQUARES = `<!doctype html><style>body{margin:0;height:394px;position:relative}td{width:100px;height:90px;background:#9bd}iframe{position:absolute;left:10px;top:290px;width:300px;height:90px;border:0}</style><table><tr><td tabindex="0" role="button">1<td tabindex="0" role="button">2<td tabindex="0" role="button">3</table>
<script>document.write('<iframe src="http://127.0.0.1:'+location.port+'/card"></iframe>');for(const td of document.querySelectorAll("td"))td.onclick=()=>{td.focus();top.postMessage("square "+td.textContent.trim(),"*")};</script>`;
const CARD = `<!doctype html><style>body{margin:0}input{position:absolute;left:10px;top:20px;width:200px;height:36px;font:16px sans-serif}</style><form><input type="tel" oninput="top.postMessage('card '+this.value,'*')"></form>`;

// Blocks of 100 px, each its own shade, between a header and a round button that stay where they are; #grow makes the page longer above.
const PINNED = `<!doctype html><meta name="viewport" content="width=device-width"><title>Pinned</title><style>body{margin:0}.b{height:100px;overflow-anchor:none}header{position:fixed;top:0;left:0;right:0;height:50px;background:rgb(0,200,0)}#dot{position:fixed;right:10px;bottom:10px;width:60px;height:60px;border-radius:50%;background:rgb(0,0,220)}</style>
<script>for(let i=0;i<80;i++)document.write('<div class="b" style="background:rgb('+(20+i*2)+',30,30)"></div>');onclick=(e)=>{document.title='block '+[...document.querySelectorAll('.b')].indexOf(e.target)}</script><header></header><div id="dot"></div>`;

// The same blocks, and what stays in place for a part of the way only: on the left a bar that sticks below the top while its
// section lasts (from 840 to 2300), on the right one that sticks to the bottom until its section ends at 1800, in the
// middle a header that a script takes out of the page beyond 200, and pushes up beyond 3000.
const GROWS = `<!doctype html><meta name="viewport" content="width=device-width"><title>x</title><style>body{margin:0;font:20px sans-serif}p{margin:0;height:60px}</style><div id="above"></div>${"<p>On the page</p>".repeat(60)}<script>let far=false;addEventListener("scroll",()=>{if(scrollY>600)far=true;if(far&&scrollY<500&&document.title!=="grown"){above.style.height="260px";document.title="grown"}})</script>`;
// Heavy work at every scroll, so that Chrome shows the page scrolled some frames late.
const BUSY = LONG.replace("</a>", '</a><script>const work=(ms)=>{for(const end=performance.now()+ms;performance.now()<end;);};addEventListener("scroll",()=>work(40));addEventListener("wheel",()=>work(120),{passive:false})</script>');
// The same blocks in a box that scrolls between a header and a bar at the bottom: the page itself does not.
const APP = `<!doctype html><meta name="viewport" content="width=device-width"><title>App</title><style>html,body{margin:0;height:100%;overflow:hidden}#app{display:flex;flex-direction:column;height:100%}header,footer{flex:none;height:50px;background:rgb(0,200,0)}footer{background:rgb(0,0,220)}#box{flex:1;overflow-y:auto}.b{height:100px;text-align:right;font:20px sans-serif}</style>
<div id="app"><header></header><div id="box"><script>for(let i=0;i<80;i++)document.write('<div class="b" style="background:rgb('+(20+i*2)+',30,30)">'+(i*7919).toString(36)+'</div>');onclick=(e)=>{document.title='block '+[...document.querySelectorAll('.b')].indexOf(e.target)}</script></div><footer></footer></div>`;
// A box above the rest of a page that scrolls, too. (One that snaps scrolls by itself: from outside nobody knows where it stops.)
const ENDS = `<!doctype html><meta name="viewport" content="width=device-width"><title>x</title><style>body{margin:0;font:20px sans-serif}#box{height:420px;overflow-y:auto;background:#eee;scroll-snap-type:y mandatory}p{margin:0;height:60px}</style><div id="box">${"<p>In the box</p>".repeat(40)}</div>${"<p>On the page</p>".repeat(25)}`;
const PULLS = `<!doctype html><meta name="viewport" content="width=device-width"><title>x</title><style>body{margin:0;height:640px}div,iframe{height:100px;width:100%;border:0;display:block}#map{touch-action:none;background:#cde}#own,#chat{overflow-y:auto}#own{overscroll-behavior:contain}#chat{display:flex;flex-direction:column-reverse}p{flex:none;height:300px;margin:0;background:#eee}</style><div>Text</div><div id="map"></div><div id="own"><p>List</p></div><div id="chat"><p>Chat</p></div><iframe srcdoc="x"></iframe>`;
const HEADERS = `<!doctype html><meta name="viewport" content="width=device-width"><title>Headers</title><style>body{margin:0;height:8000px;position:relative}.b,section{position:absolute}.b{left:0;right:0;height:100px}section{width:80px}
#side{top:900px;left:0;height:1500px}#side div{position:sticky;top:60px;height:40px;background:rgb(0,190,190)}#low{top:0;right:0;height:1800px;display:flex;flex-direction:column;justify-content:flex-end}#low div{position:sticky;bottom:20px;height:40px;background:rgb(0,0,220)}
header{position:absolute;top:0;left:100px;right:100px;height:50px;background:rgb(0,200,0);will-change:transform}header.on{position:fixed;top:-10px}header.up{top:-30px}</style>
<script>for(let i=0;i<80;i++)document.write('<div class="b" style="top:'+i*100+'px;background:rgb('+(20+i*2)+',30,30)"></div>');addEventListener("scroll",()=>{const c=document.querySelector("header").classList;c.toggle("on",scrollY>200);c.toggle("up",scrollY>3000)})</script><section id="side"><div></div></section><section id="low"><div></div></section><header></header>`;
// The same, with another header, a little higher, in place of the first one further down.
const SWAPPED = HEADERS.replace("<header></header>", '<header></header><header id="other" class="on" hidden></header>').replace("header.up{top:-30px}", "#other{height:52px}[hidden]{display:none}")
	.replace('const c=document.querySelector("header").classList;c.toggle("on",scrollY>200);c.toggle("up",scrollY>3000)', 'const far=scrollY>200;document.querySelector("header").hidden=far;other.hidden=!far');

/** A phone showing DSH, its browser panel under a header. keyboard: "field" as an iPhone's, which follows the focused field; "api" as Chrome's on Android. */
const BOTH = ENDS.replace("scroll-snap-type:y mandatory", "").replace(/In the box/g, (_, at) => "In the box " + (at * 7919).toString(36)).replace(/On the page/g, (_, at) => "On the page " + (at * 7919).toString(36));
async function phone(t, path, { keyboard = "field", viewport = { width: 390, height: 760 }, around = true } = {}) {
	const h = await setup();
	if (!around) h.service.live.setAround = () => {}; // nothing of the page beyond the screen, as before it has arrived
	t.after(() => h.teardown());
	const site = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end({ "/form": FORM, "/wide": WIDE, "/long": LONG, "/busy": BUSY, "/pulls": PULLS, "/frames": FRAMES, "/squares": SQUARES, "/card": CARD, "/pinned": PINNED, "/app": APP, "/both": BOTH, "/headers": HEADERS, "/swapped": SWAPPED, "/ends": ENDS, "/grows": GROWS }[req.url] ?? "<title>Other</title>other"); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	const base = "http://127.0.0.1:" + site.address().port;
	let handler;
	registerRoutes({ webServer: { register: (route) => { handler = route.handler; } } }, () => h.service);
	let src = "";
	const server = createServer((req, res) => {
		if (req.url !== "/") return handler(req, res);
		res.setHeader("content-type", "text/html");
		res.end(`<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0;overflow:hidden}iframe{border:0;display:block;width:100vw;height:calc(100vh - ${HEADER}px)}</style><div style="height:${HEADER}px"></div><iframe title="DSH Browser" src="${src}"></iframe>`);
	}).listen(0, "127.0.0.1");
	await new Promise((r) => server.once("listening", r));
	const { tabId } = await h.service.humanNewTab("default", base + path, "person"), tab = h.service.tabs.get(tabId);
	src = `${BASE}/viewer?tab=${tabId}&surface=dock`;
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); for (const s of [server, site]) { s.closeAllConnections(); s.close(); } });
	const context = await browser.newContext({ viewport, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
	await context.addInitScript(({ keyboard, height }) => {
		if (window.top === window) {
			const seen = new EventTarget();
			Object.assign(seen, { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 });
			Object.defineProperty(window, "visualViewport", { value: seen });
			window.keyboard = { up: false, changes: 0, set(up) { if (up === this.up) return; this.up = up; this.changes++; setTimeout(() => { seen.height = innerHeight - (up ? height : 0); seen.dispatchEvent(new Event("resize")); }, 60); } };
			return;
		}
		const fake = keyboard === "api" ? { show: () => window.top.keyboard.set(document.activeElement?.id === "kb"), hide: () => window.top.keyboard.set(false) } : undefined;
		Object.defineProperty(navigator, "virtualKeyboard", { value: fake });
		addEventListener("DOMContentLoaded", () => {
			const follow = () => { const el = document.activeElement; window.top.keyboard.set(!!el?.matches("input,textarea") && el.inputMode !== "none"); };
			if (keyboard === "field") { for (const type of ["focusin", "focusout"]) document.addEventListener(type, () => setTimeout(follow)); new MutationObserver(follow).observe(document.getElementById("kb"), { attributes: true, attributeFilter: ["inputmode"] }); }
			else document.addEventListener("focusout", () => setTimeout(() => { if (!document.activeElement?.matches("input,textarea")) window.top.keyboard.set(false); }));
		});
	}, { keyboard, height: KEYBOARD });
	const page = await context.newPage(), errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	t.after(() => assert.deepEqual(errors, [], "no script errors"));
	await page.goto(`http://127.0.0.1:${server.address().port}/`);
	const frame = page.frames()[1] ?? await page.waitForEvent("frameattached");
	await frame.locator("#frame").waitFor({ state: "visible", timeout: 15_000 });
	const remote = async (expression) => (await (await h.service.backendFor(tab)).request("pageState", { tabId })).title;
	const until = async (what, check, ms = 6000) => { const end = Date.now() + ms; for (;;) { const v = await check(); if (v) return v; if (Date.now() > end) assert.fail(what + (await check() ?? "")); await wait(50); } };
	const viewport_ = async () => (await h.service.humanFrame("default", tabId)).viewport;
	await until("the page has the panel's size", async () => frame.evaluate(() => document.getElementById("frame").offsetWidth >= document.getElementById("page").clientWidth - 1));
	await wait(700);
	const size = await viewport_();
	/** Where a point of the remote page is on the phone's screen now. */
	const at = async (x, y) => frame.evaluate(({ x, y, size }) => { const r = document.getElementById("frame").getBoundingClientRect(), o = frameElement.getBoundingClientRect(); return { x: o.left + r.left + x / size.width * r.width, y: o.top + r.top + y / size.height * r.height }; }, { x, y, size });
	const tap = async (x, y) => { const p = await at(x, y); await page.touchscreen.tap(p.x, p.y); };
	const up = () => page.evaluate(() => window.keyboard.up);
	const top = viewport.height - KEYBOARD; // of the keyboard, on the screen
	const cdp = await context.newCDPSession(page);
	const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
	return { h, tab, page, frame, cdp, remote, until, tap, at, up, top, touch, size, viewport: viewport_, shot: async (name) => { if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/" + name + ".png" }); } };
}

for (const keyboard of ["field", "api"]) test("the keyboard comes up for a field by itself, never covers it, and goes with a tap elsewhere (" + (keyboard === "api" ? "Chrome's keyboard control" : "following the field, as on an iPhone") + ")", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/form", { keyboard });
	assert.equal(await p.up(), false, "none before a tap");
	await p.tap(100, 38);
	await p.until("the keyboard for the address field", p.up);
	assert.deepEqual(await p.frame.evaluate(() => { const kb = document.getElementById("kb"); return [kb.inputMode, kb.enterKeyHint, document.activeElement === kb]; }), ["email", "go", true]);
	await p.page.keyboard.type("ann");
	await p.until("typed", async () => await p.remote() === "mail:ann");
	await p.shot("phone-" + keyboard + "-1");

	// The next field is behind the keyboard: it moves into sight, with the page's size as it was. An iPhone's own arrows
	// above its keyboard put the focus on the next or previous field of this document; those stand for the page's.
	const arrow = (id) => p.frame.evaluate((id) => { const el = document.getElementById(id); if (!el.hidden) el.focus(); return [el.hidden, document.activeElement.id]; }, id);
	if (keyboard === "field") assert.deepEqual(await arrow("kbnext"), [false, "kb"]);
	else { assert.equal((await arrow("kbnext"))[0], true, "not on a phone without them"); await p.page.keyboard.press("Tab"); }
	await p.until("the password field in sight", async () => { const a = await p.at(100, 556); return a.y < p.top && a.y > 100; });
	assert.equal(await p.up(), true, "the keyboard stayed");
	await wait(300);
	assert.deepEqual(await p.viewport(), p.size, "the page kept its size");
	await p.page.keyboard.type("s3");
	await p.until("typed in the second field", async () => await p.remote() === "pass:s3");
	await p.shot("phone-" + keyboard + "-2");
	if (keyboard === "field") {
		await arrow("kbback"); await p.page.keyboard.type("ann");
		await p.until("back in the first one", async () => /^mail:/.test(await p.remote()));
		await arrow("kbnext");
		await p.until("and forth", async () => (await p.at(100, 556)).y < p.top);
		assert.equal(await p.up(), true, "the keyboard stayed all along");
	}

	// A finger moves the rest of the page out from behind the keyboard, and a tap lands where it shows.
	const from = await p.at(330, 400);
	await p.touch("touchStart", from.x, 200);
	for (let i = 1; i <= 8; i++) { await p.touch("touchMove", from.x, 200 - i * 12); await wait(12); }
	await wait(120); await p.touch("touchEnd");
	await wait(200);
	const button = await p.at(60, 588);
	assert.ok(button.y < p.top, "the button can be reached: " + JSON.stringify(button));
	await p.tap(60, 588);
	await p.until("sent", async () => await p.remote() === "sent ann");
	await p.until("the keyboard went", async () => !(await p.up()));
	const back = () => p.until("the picture is back in place", () => p.frame.evaluate(() => !document.getElementById("frame").style.transform && document.getElementById("kbbtn").getAttribute("aria-label") === "Show keyboard" && !document.getElementById("page").classList.contains("glide")));
	await back();

	// The button shows and hides it by hand.
	await p.frame.locator("#kbbtn").tap();
	await p.until("shown by its button", p.up);
	await p.until("the button says so", () => p.frame.evaluate(() => document.getElementById("kbbtn").getAttribute("aria-label") === "Hide keyboard"));
	await p.frame.locator("#kbbtn").tap();
	await p.until("hidden by its button", async () => !(await p.up()));
	await back();

	// A new page takes it away.
	await p.tap(100, 38);
	await p.until("up again", p.up);
	await p.h.service.humanNavigate("default", p.tab.tabId, p.tab.url.replace("/form", "/other"));
	await p.until("gone with the page", async () => !(await p.up()));
});

test("words show on the page while a phone's keyboard still writes them; it can delete in a field that looks empty; a long text stays in sight", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/form");
	await p.tap(100, 140);
	await p.until("the keyboard", p.up);
	for (const text of ["h", "he", "hel"]) await p.cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
	await p.until("the unfinished word", async () => await p.remote() === "long:hel");
	await p.cdp.send("Input.insertText", { text: "hello" });
	await p.until("the finished word once", async () => await p.remote() === "long:hello");
	await p.cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
	await p.until("another script", async () => await p.remote() === "long:helloに");
	await p.cdp.send("Input.insertText", { text: "日" });
	await p.until("the chosen character", async () => await p.remote() === "long:hello日");
	// Deletions as phones send them: no key, only an edit.
	const edit = async (command) => { for (const type of ["rawKeyDown", "keyUp"]) await p.cdp.send("Input.dispatchKeyEvent", { type, windowsVirtualKeyCode: 229, key: "Unidentified", ...(type === "rawKeyDown" ? { commands: [command] } : {}) }); };
	await edit("deleteBackward");
	await p.until("a character deleted", async () => await p.remote() === "long:hello");
	await edit("deleteBackward");
	await p.until("and the next", async () => await p.remote() === "long:hell");
	await edit("deleteWordBackward");
	await p.until("a word deleted", async () => ["long:", "word"].includes(await p.remote()));
	// A tap while a word is unfinished: the word comes first.
	await p.cdp.send("Input.imeSetComposition", { text: "wor", selectionStart: 3, selectionEnd: 3 });
	await p.until("unfinished", async () => await p.remote() === "long:wor");
	await p.tap(100, 38);
	await p.until("the other field's keyboard", () => p.frame.evaluate(() => document.getElementById("kb").inputMode === "email"));
	await p.page.keyboard.type("x");
	await p.until("typed there", async () => await p.remote() === "mail:x");
	// Lines typed in a field taller than what is left of the screen.
	await p.tap(100, 140);
	await p.until("back", () => p.frame.evaluate(() => document.getElementById("kb").inputMode === "text"));
	await p.page.keyboard.type("a");
	for (let i = 0; i < 18; i++) await p.page.keyboard.press("Enter");
	await p.page.keyboard.type("b");
	await p.until("typed far down", async () => /\|b/.test(await p.remote()));
	await p.until("its line in sight", async () => { const line = await p.at(100, 100 + 18.5 * 18); return line.y < p.top && line.y > 90; });
	await p.shot("phone-long");
});

test("a page shown small is magnified while typing in it, and whole again afterwards", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/wide");
	await p.until("the whole page shows", async () => (await p.viewport()).width > 900);
	await wait(600);
	const size = await p.viewport(), where = (x, y) => p.frame.evaluate(({ x, y, size }) => { const r = document.getElementById("frame").getBoundingClientRect(), o = frameElement.getBoundingClientRect(); return { x: o.left + r.left + x / size.width * r.width, y: o.top + r.top + y / size.height * r.height, k: r.width / size.width }; }, { x, y, size });
	const field = await where(700, 917);
	await p.page.touchscreen.tap(field.x, field.y);
	await p.until("the keyboard " + JSON.stringify({ field, size, now: await p.viewport() }), p.up);
	await p.until("readable and in sight", async () => { const a = await where(640, 900), b = await where(900, 934); return a.k > 0.95 && a.x >= 0 && b.x <= 391 && b.y < p.top && a.y > 80; });
	assert.equal(await p.frame.evaluate(() => document.getElementById("kb").inputMode), "search");
	await p.shot("phone-wide");
	await p.frame.locator("#kbbtn").tap();
	await p.until("whole again", async () => { const a = await where(0, 0); return Math.abs(a.k - field.k) < 0.01 && Math.abs(a.x) < 1; });
});

test("a flick goes on, slows down and ends where the page is, which goes ahead; a touch stops both and clicks nothing; swiping in from the right edge goes forward", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/long");
	const scrolls = [], real = p.h.service.humanInput.bind(p.h.service), kinds = [];
	p.h.service.humanInput = (profile, tabId, input, viewer) => { kinds.push(input.type); if (input.type === "wheel") scrolls.push({ at: Date.now(), by: input.deltaY }); return real(profile, tabId, input, viewer); };
	const flick = async (pause = 0) => { await p.touch("touchStart", 200, 600); for (let i = 1; i <= 8; i++) { await wait(12); await p.touch("touchMove", 200, 600 - i * 30); } await wait(pause); await p.touch("touchEnd"); return Date.now(); };
	const backend = await p.h.service.backendFor(p.tab), top = async () => (await backend.request("pageState", { tabId: p.tab.tabId })).metrics.scrollY;
	await p.until("the page beyond the screen", async () => p.frame.evaluate(() => document.querySelectorAll("#paper img").length >= 3));
	// Where this screen is on the page: the slid page while it is ahead of the picture, else the picture's own place.
	const here = () => p.frame.evaluate(() => { const a = document.getElementById("around"); return a.hidden ? null : -new DOMMatrix(getComputedStyle(document.getElementById("paper")).transform).f; });
	await flick();
	await wait(450);
	const early = await top(); await wait(500); const mid = await here(); await wait(300); const later = await here();
	await wait(1800);
	assert.ok(early > 400, "the page went ahead at once: " + early);
	assert.equal(await top(), early, "to where it ends");
	if (mid !== null && later !== null) assert.ok(mid <= later && later <= early + 1, `this screen follows: ${mid}, ${later}, ${early}`);
	assert.equal(await here(), null, "and is there: the picture shows again");
	await flick();
	await wait(150);
	await p.page.touchscreen.tap(200, 400);
	await wait(700);
	const stopped = await top();
	assert.ok(stopped > early && stopped < 2 * early - 40, `both stopped short of the end: ${early}, ${stopped}`);
	await wait(500);
	assert.deepEqual([await top(), await here()], [stopped, null], "in the same place");
	assert.equal(kinds.includes("click"), false, "which clicked nothing");
	const lifted = await flick(200);
	await wait(400);
	assert.ok(scrolls.filter((s) => s.at > lifted + 80).reduce((n, s) => n + s.by, 0) < 60, "a finger that stopped before lifting scrolls no further");

	await p.h.service.humanNavigate("default", p.tab.tabId, p.tab.url.replace("/long", "/form"));
	await p.until("the next page", async () => await p.remote() === "Form");
	await wait(1800);
	const swipe = async (x0, x1) => { await p.touch("touchStart", x0, 400); for (let i = 1; i <= 8; i++) await p.touch("touchMove", x0 + (x1 - x0) * i / 8, 402); await p.touch("touchEnd"); };
	assert.equal(await p.frame.locator("#fwd").isVisible(), false, "no forward button with nowhere to go");
	await swipe(6, 180);
	await p.until("back", async () => await p.remote() === "Long");
	await p.until("the forward button", () => p.frame.locator("#fwd").isVisible());
	await wait(500);
	await swipe(384, 200);
	await p.until("forward", async () => await p.remote() === "Form");
});

test("a phone's toolbar: buttons for fingers, room for the address, and no field small enough to make the phone zoom", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/form");
	const bar = () => p.frame.evaluate(() => ({ buttons: [...document.querySelectorAll("#bar > button")].filter((b) => b.offsetWidth).map((b) => [b.id, b.offsetWidth, b.offsetHeight]), address: document.getElementById("omniwrap").offsetWidth, wide: document.documentElement.scrollWidth > innerWidth }));
	await p.until("no forward button with nowhere to go", async () => !(await p.frame.locator("#fwd").isVisible()));
	const now = await bar();
	assert.ok(now.buttons.every(([, w, h]) => w >= 40 && h >= 40), JSON.stringify(now));
	assert.ok(now.address >= 200 && !now.wide, JSON.stringify(now));
	assert.deepEqual(await p.frame.evaluate(() => [...document.querySelectorAll("input:not([type=file]),textarea,select")].filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16 && el.id !== "pickinput").map((el) => el.id)), []);
	await p.shot("phone-bar");
	await p.frame.locator("#omni").tap();
	await p.until("the keyboard for the address", p.up);
	assert.ok((await bar()).address > 360, "the whole row while it is edited");
	await p.page.keyboard.type("form");
	await p.until("suggestions above the keyboard", () => p.frame.evaluate((top) => { const s = document.getElementById("suggest"); return !s.hidden && s.getBoundingClientRect().bottom + frameElement.getBoundingClientRect().top <= top; }, p.top));
	await p.shot("phone-address");
	await p.page.keyboard.press("Escape"); await p.page.keyboard.press("Escape");
	await p.until("away again", async () => !(await p.up()));
	// What an agent asks for gets its answers in a row of their own.
	await p.frame.evaluate(() => { for (const id of ["ret", "cancelhelp"]) document.getElementById(id).hidden = false; document.getElementById("bar").classList.add("asks"); });
	const asks = await p.frame.evaluate(() => { const y = (id) => document.getElementById(id).getBoundingClientRect(); return { below: y("ret").top >= y("omniwrap").bottom, level: y("ret").top === y("cancelhelp").top, width: y("ret").width, address: y("omniwrap").width }; });
	assert.ok(asks.below && asks.level && asks.width > 150 && asks.address >= 200, JSON.stringify(asks));
});

// ---- a weak connection, and fingers that do more than they should ----

/** The phone at a long page; what its fingers send, and pictures (or everything) held back as on a dead spot. */
async function weak(t, path = "/long") {
	const p = await phone(t, path, { around: path !== "/long" });
	const sent = [], real = p.h.service.humanInput.bind(p.h.service), live = p.h.service.live;
	p.h.service.humanInput = (profile, tabId, input, viewer) => { sent.push(input); return real(profile, tabId, input, viewer); };
	const scrolled = () => sent.filter((i) => i.type === "wheel").reduce((n, i) => n + i.deltaY, 0);
	const shown = () => p.frame.evaluate(() => { const m = new DOMMatrix(getComputedStyle(document.getElementById("frame")).transform); return { y: m.f, zoom: m.a }; });
	/** Hold a finger still before it lifts, so that nothing scrolls on. */
	const swipe = async (from, by) => { await p.touch("touchStart", 200, from); for (let i = 1; i <= 8; i++) { await wait(12); await p.touch("touchMove", 200, from - by * i / 8); } await wait(130); await p.touch("touchEnd"); };
	const fingers = (type, ...at) => p.cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
	const write = live.write, late = [];
	const hold = (what) => { live.write = function (...args) { if (what === "all" || args[2]) late.push(args); else write.apply(this, args); }; };
	const release = () => { live.write = write; for (const args of late.splice(0)) write.apply(live, args); };
	t.after(release);
	// The live picture has to be there, with where the page is scrolled to.
	await p.touch("touchStart", 200, 500); await p.touch("touchMove", 200, 470); await wait(130); await p.touch("touchEnd");
	await p.until("a first scroll", async () => scrolled() > 0 && Math.abs((await shown()).y) < 1);
	await wait(300); sent.length = 0;
	return { ...p, sent, scrolled, shown, swipe, fingers, hold, release };
}

test("pulling down scrolls a list inside the page, and reloads only where nothing can scroll up; a flick in the list runs out by itself, and a touch stops it", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/ends"), kinds = [], real = p.h.service.humanInput.bind(p.h.service);
	p.h.service.humanInput = (profile, tabId, input, viewer) => { kinds.push(input.type); return real(profile, tabId, input, viewer); };
	const places = async () => (await p.h.service.backendFor(p.tab)).request("humanInput", { tabId: p.tab.tabId, type: "wheel", x: 0.5, y: 0.3, deltaX: 0, deltaY: 0, viewer: "test" });
	const drag = async (from, to, hold = 200) => { await p.touch("touchStart", 200, from); for (let i = 1; i <= 8; i++) { await wait(25); await p.touch("touchMove", 200, from + (to - from) * i / 8); } await wait(hold); await p.touch("touchEnd"); await wait(200); };
	const seq = () => p.h.service.live.byTab.get(p.tab.tabId).lastFrame.seq;
	await drag(350, 150);
	assert.equal((await places()).above, true, "the list is scrolled down");
	await drag(150, 270);
	assert.equal((await places()).above, true, "a part of the way back up");
	assert.equal(kinds.includes("reload"), false, "that scrolled");
	await drag(150, 380);
	assert.equal((await places()).above, false, "at its top");
	assert.equal(kinds.includes("reload"), false, "getting there is no pull either");
	await drag(150, 380);
	await p.until("now it reloads", async () => kinds.includes("reload"));
	await wait(1200);
	// The picture shows the list moving on after the finger has gone, until another touch.
	kinds.length = 0;
	await p.touch("touchStart", 200, 380); for (let i = 1; i <= 6; i++) { await wait(12); await p.touch("touchMove", 200, 380 - i * 25); } await p.touch("touchEnd");
	await wait(250); const first = seq(); await wait(200); const second = seq();
	assert.ok(second > first, "it goes on");
	await p.page.touchscreen.tap(200, 300); await wait(200);
	const still = seq(); await wait(400);
	assert.ok(seq() - still <= 1, "stopped");
	assert.deepEqual([kinds.includes("halt"), kinds.includes("click")], [true, false], "by a touch that clicked nothing");
	await wait(300); await p.page.touchscreen.tap(200, 300);
	await p.until("the next one does", async () => kinds.includes("click"));
});

test("pulling down is the page's own where it says so, as on a phone", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/pulls"), backend = await p.h.service.backendFor(p.tab);
	const above = async (y) => (await backend.request("humanInput", { tabId: p.tab.tabId, type: "wheel", x: 0.5, y: y / p.size.height, deltaX: 0, deltaY: -1, viewer: "test" })).above;
	assert.equal(await above(30), false, "plain text");
	assert.equal(await above(130), true, "a map that takes every touch");
	assert.equal(await above(230), true, "a list that keeps its pulls to itself");
	assert.equal(await above(330), true, "a chat that begins at its bottom");
	assert.equal(await above(430), true, "another document");
});

test("the live pictures go on over the pages of a tab, without starting over", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/pinned"), streams = [];
	p.page.on("request", (r) => { if (r.url().includes("/api/stream?")) streams.push(r.url()); });
	await p.h.service.humanNavigate("default", p.tab.tabId, p.tab.url.replace("/pinned", "/form"));
	await p.until("the next page", async () => await p.remote() === "Form");
	await p.until("its field takes a tap", async () => { await p.tap(100, 38); await wait(100); return p.up(); });
	await p.page.keyboard.type("ann");
	await p.until("and what is typed", async () => await p.remote() === "mail:ann");
	assert.deepEqual(streams, []);
});

test("a finger on the part of the picture that has not arrived yet scrolls on, and taps nothing there", { timeout: 60_000 }, async (t) => {
	const p = await weak(t);
	p.hold("pictures");
	await p.swipe(600, 360);
	const ahead = await p.shown();
	assert.ok(ahead.y < -300, "the picture went with the finger: " + JSON.stringify(ahead));
	await p.shot("phone-ahead");
	const first = p.scrolled();
	assert.equal(await p.frame.evaluate(() => document.elementFromPoint(200, 640).id), "page", "nothing shows there yet");
	await p.swipe(680, 200);
	await p.until("the second swipe counts too: ", async () => p.scrolled() - first > 180 && p.scrolled());
	await p.page.touchscreen.tap(200, 720);
	await wait(300);
	assert.equal(p.sent.some((i) => i.type === "click"), false, "nothing to be seen, nothing tapped");
	p.release();
	await p.until("the picture is there again", async () => Math.abs((await p.shown()).y) < 1);
});

test("two fingers that only brush the picture leave it whole; a pinch never makes it smaller, and the finger that stays scrolls on", { timeout: 60_000 }, async (t) => {
	const p = await weak(t);
	const pinch = async (x0, x1, lift = true) => { await p.fingers("touchStart", [200 - x0, 400]); await p.fingers("touchStart", [200 - x0, 400], [200 + x0, 400]); for (let i = 1; i <= 8; i++) { await wait(12); const x = x0 + (x1 - x0) * i / 8; await p.fingers("touchMove", [200 - x, 400], [200 + x, 400]); } if (lift) await p.fingers("touchEnd"); };
	await pinch(60, 65);
	assert.equal((await p.shown()).zoom, 1, "a brush");
	await pinch(60, 72);
	await p.until("nearly whole is whole", async () => (await p.shown()).zoom === 1);
	await pinch(120, 40);
	assert.equal((await p.shown()).zoom, 1, "not smaller than its place");
	assert.equal(p.scrolled(), 0);

	// A second finger comes and goes while the first one scrolls (sent to the picture itself: DevTools lifts all fingers at once).
	const finger = (type, id, x, y) => p.frame.evaluate(([type, pointerId, clientX, clientY]) => { document.getElementById("frame").dispatchEvent(new PointerEvent(type, { pointerId, clientX, clientY, pointerType: "touch", bubbles: true, cancelable: true })); }, [type, id, x, y]);
	await finger("pointerdown", 11, 200, 560);
	for (let i = 1; i <= 4; i++) await finger("pointermove", 11, 200, 560 - i * 20);
	await finger("pointerdown", 12, 330, 480);
	await finger("pointerup", 12, 330, 480);
	await wait(100); const before = p.scrolled();
	for (let i = 1; i <= 6; i++) await finger("pointermove", 11, 200, 480 - i * 20);
	await wait(130); await finger("pointerup", 11, 200, 360);
	await p.until("the first finger scrolled on: ", async () => p.scrolled() - before > 100);
	assert.equal((await p.shown()).zoom, 1);
	assert.equal(p.sent.some((i) => i.type === "click"), false);
});

test("a magnified picture scrolls at once past its edge, and magnifying does not start the live pictures over", { timeout: 60_000 }, async (t) => {
	const p = await weak(t);
	let streams = 0; const open = p.h.service.live.open;
	p.h.service.live.open = function (...args) { streams++; return open.apply(this, args); };
	await p.fingers("touchStart", [150, 400]); await p.fingers("touchStart", [150, 400], [250, 400]);
	for (let i = 1; i <= 10; i++) { await wait(16); await p.fingers("touchMove", [150 - i * 8, 400], [250 + i * 8, 400]); }
	await p.fingers("touchEnd");
	const { zoom } = await p.shown();
	assert.ok(zoom > 1.8, "magnified: " + zoom);
	await wait(1000);
	assert.equal(streams, 0, "the same live pictures go on");
	p.hold("pictures");
	for (let i = 0; i < 3; i++) await p.swipe(700, 560); // to its lower edge, and on
	const edge = await p.frame.evaluate((zoom) => document.getElementById("frame").offsetHeight * (1 - zoom), zoom);
	await p.until("the page scrolled", async () => p.scrolled() > 50);
	assert.ok((await p.shown()).y < edge - 50, "and shows it before the next picture: " + JSON.stringify([await p.shown(), edge]));
	p.release();
});

/** The colour on the phone's screen at points of the picture's area, in page px from its top left. */
async function colours(p, ...points) {
	const shot = `data:image/png;base64,${(await p.page.screenshot()).toString("base64")}`, box = await p.frame.evaluate(() => { const r = document.getElementById("page").getBoundingClientRect(), o = frameElement.getBoundingClientRect(); return { x: o.left + r.left, y: o.top + r.top }; });
	return p.page.evaluate(async ({ shot, points, box }) => {
		const i = new Image(); i.src = shot; await i.decode();
		const c = document.createElement("canvas"), k = i.width / innerWidth; c.width = i.width; c.height = i.height;
		const g = c.getContext("2d"); g.drawImage(i, 0, 0);
		return points.map(([x, y]) => [...g.getImageData(Math.round((box.x + x) * k), Math.round((box.y + y) * k), 1, 1).data].slice(0, 3));
	}, { shot, points, box });
}

test("scrolling ahead of the live picture shows the page itself, with what stays in place where it is", { timeout: 60_000 }, async (t) => {
	const p = await weak(t, "/pinned"), at = () => p.frame.evaluate(() => { const a = document.getElementById("around"), m = new DOMMatrix(getComputedStyle(document.getElementById("paper")).transform); return a.hidden ? null : { y: -m.f, tiles: a.querySelectorAll("#paper img").length }; });
	await p.until("the page beyond the screen", async () => p.frame.evaluate(() => document.querySelectorAll("#paper img").length >= 4));
	await p.until("at rest the live picture, as before", async () => await at() === null);
	const height = p.size.height, near = (got, want, what) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 20), `${what}: ${got} is not ${want}`), HEAD = [0, 200, 0], DOT = [0, 0, 220];
	const block = (y) => [20 + Math.floor(y / 100) * 2, 30, 30];
	const looks = async (what) => {
		const { y } = await at(), ys = [80, 200, 350, 500, height - 100];
		const [head, dot, ...rows] = await colours(p, [200, 25], [350, height - 40], ...ys.map((v) => [150, v]));
		near(head, HEAD, what + ", the header"); near(dot, DOT, what + ", the button");
		rows.forEach((c, i) => near(c, block(y + ys[i]), `${what}, the page ${ys[i]} px down`));
		// Neither shows a second time, where the live picture had it.
		const all = await colours(p, ...Array.from({ length: Math.floor((height - 60) / 10) }, (_, i) => [150, 60 + i * 10]), ...Array.from({ length: Math.floor((height - 160) / 10) }, (_, i) => [350, 60 + i * 10]));
		assert.deepEqual(all.flatMap((c, i) => c[1] < 60 && c[2] < 60 ? [] : [[i, ...c]]), [], what + ": the page alone between them");
		return y;
	};
	p.hold("pictures");
	await p.swipe(680, 560);
	const first = await looks("a swipe ahead"); assert.ok(first > 480, "it went with the finger: " + first);
	await p.shot("phone-around");
	await p.swipe(680, 400);
	assert.ok(await looks("and another") > first + 300);
	await p.swipe(200, -300); await looks("and back");
	// A tap meets what shows there, though no live picture of it has come yet.
	const { y: now } = await at(); await p.tap(150, 420);
	await p.until("the block under the finger: ", async () => await p.remote() === "block " + Math.floor((now + 420) / 100));
	p.release();
	await p.until("the live picture again", async () => await at() === null);
	const y = (await (await p.h.service.backendFor(p.tab)).request("pageState", { tabId: p.tab.tabId })).metrics.scrollY;
	const [head, , row] = await colours(p, [200, 25], [350, height - 40], [150, 300]);
	near(head, HEAD, "the header"); near(row, block(y + 300), "the page");
	// Enlarged: the same page, under the same fingers.
	await p.fingers("touchStart", [150, 400]); await p.fingers("touchStart", [150, 400], [250, 400]);
	for (let i = 1; i <= 8; i++) { await wait(12); await p.fingers("touchMove", [150 - i * 6, 400], [250 + i * 6, 400]); }
	await p.fingers("touchEnd"); await wait(200);
	assert.ok((await p.shown()).zoom > 1.5);
	const boxes = () => p.frame.evaluate(() => ["frame", "around"].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); }));
	p.hold("pictures");
	for (let i = 0; i < 4 && !await at(); i++) await p.swipe(680, 500);
	assert.ok(await at(), "it slides enlarged, too");
	const [picture, around] = await boxes(); assert.deepEqual(around, picture, "exactly over the picture");
	await p.shot("phone-around-large");
	p.release();
	await p.until("and gone again", async () => await at() === null);
});

test("a page that ends up elsewhere than the finger brought it shows as it is, even when it draws nothing more; a new page starts clean", { timeout: 60_000 }, async (t) => {
	const p = await weak(t, "/pinned"), tiles = () => p.frame.evaluate(() => document.querySelectorAll("#paper img").length);
	await p.until("the page beyond the screen", async () => await tiles() >= 4);
	// The page answers the wheel by going back to where it was, as one that holds its place does.
	const real = p.h.service.humanInput.bind(p.h.service);
	p.h.service.humanInput = async (profile, tabId, input, viewer) => input.type === "wheel" ? { ok: true, top: false, page: true, max: { x: 0, y: 7000 } } : real(profile, tabId, input, viewer);
	await p.swipe(600, 300);
	assert.equal(await p.frame.locator("#around").isVisible(), true);
	await p.until("the page as it is", async () => !await p.frame.locator("#around").isVisible(), 4000);
	p.h.service.humanInput = real;
	await p.h.service.humanNavigate("default", p.tab.tabId, p.tab.url.replace("/pinned", "/form"));
	await p.until("nothing left of the page before", async () => await tiles() === 0);
});

/** The page above on a phone, and looks(): where each of the three has to show with the page as the finger brought it. */
async function headers(t, path = "/headers") {
	const p = await weak(t, path), high = p.size.height, page = await p.h.service.backendFor(p.tab);
	const at = () => p.frame.evaluate(() => { const a = document.getElementById("around"), m = new DOMMatrix(getComputedStyle(document.getElementById("paper")).transform); return a.hidden ? null : -m.f; });
	/** The live picture has come, and the page around it; from here on the phone gets no other. */
	const top = async () => (await page.request("pageState", { tabId: p.tab.tabId })).metrics.scrollY;
	const rest = async () => {
		p.release();
		const entry = p.h.service.live.byTab.get(p.tab.tabId);
		await p.until("the live picture, shown", async () => await at() === null && [...entry.subs].every((sub) => !sub.inflight.size && !sub.latest) && entry.lastFrame?.scroll.y === Math.round(await top()));
		await wait(900); p.hold("pictures");
	};
	const go = async (y) => { p.release(); for (let i = 0, left; i < 20 && (left = y - await top()); i++) { await p.h.service.humanInput("default", p.tab.tabId, { type: "wheel", x: 0.5, y: 0.5, deltaY: Math.max(-600, Math.min(600, left)) }, "person"); await wait(60); } assert.equal(await top(), y); await rest(); };
	const kind = ([r, g, b]) => g > 120 && b > 120 ? "side" : g > 120 ? "head" : b > 120 ? "low" : "page";
	/** Every 10 px down its own column: there, all of it, and nowhere else. */
	const looks = async (what, head) => {
		const y = await at(); assert.notEqual(y, null, what + ": ahead of the live picture");
		const rows = Array.from({ length: Math.floor(high / 10) - 1 }, (_, i) => 5 + i * 10), columns = { side: 40, head: 195, low: p.size.width - 40 };
		const seen = await colours(p, ...Object.values(columns).flatMap((x) => rows.map((v) => [x, v])));
		const places = { side: [Math.max(900 - y, Math.min(60, 2360 - y)), 40], low: [Math.min(1760 - y, high - 60), 40], head: [head ?? -y, 50] };
		for (const [i, name] of Object.keys(columns).entries()) {
			const [top, height] = places[name], got = seen.slice(i * rows.length, (i + 1) * rows.length).map(kind);
			const wrong = rows.map((v, k) => [v, got[k]]).filter(([v, is]) => Math.abs(v - top) > 4 && Math.abs(v - top - height) > 4 && is !== (v > top && v < top + height ? name : "page"));
			assert.deepEqual(wrong, [], `${what} (${Math.round(y)}): ${name} at ${Math.round(top)}`);
		}
		return y;
	};
	await p.until("the page beyond the screen", async () => p.frame.evaluate(() => document.querySelectorAll("#paper img").length >= 4));
	await rest();
	return { ...p, rest, go, looks, shownAt: at };
}

test("a box that scrolls in the page's place goes with the finger at once, and what is around it stays", { timeout: 60_000 }, async (t) => {
	const p = await weak(t, "/app"), at = () => p.frame.evaluate(() => { const a = document.getElementById("around"), m = new DOMMatrix(getComputedStyle(document.getElementById("paper")).transform); return a.hidden ? null : -m.f; });
	await p.until("the page beyond the screen", async () => p.frame.evaluate(() => document.querySelectorAll("#paper img").length >= 4));
	await p.until("at rest the live picture", async () => await at() === null);
	const height = p.size.height, near = (got, want, what) => assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 20), `${what}: ${got} is not ${want}`);
	const looks = async (what, y) => {
		const ys = [70, 200, 350, height - 70], [head, foot, ...rows] = await colours(p, [200, 25], [200, height - 25], ...ys.map((v) => [100, v]));
		near(head, [0, 200, 0], what + ", the header"); near(foot, [0, 0, 220], what + ", the bar at the bottom");
		rows.forEach((c, i) => near(c, [20 + Math.floor((y + ys[i] - 50) / 100) * 2, 30, 30], `${what}, the page ${ys[i]} px down`));
	};
	p.hold("pictures");
	await p.swipe(600, 460);
	const first = await at(); assert.ok(first > 400, "it went with the finger: " + first); await looks("a swipe ahead", first);
	await p.shot("phone-app");
	await p.swipe(600, 400); assert.ok(await at() > first + 300); await looks("and another", await at());
	await p.swipe(200, -300); await looks("and back", await at());
	const now = await at(); await p.tap(100, 420);
	await p.until("the block under the finger: ", async () => await p.remote() === "block " + Math.floor((now + 420 - 50) / 100));
	p.release();
	await p.until("the live picture again", async () => await at() === null);
	await looks("the live picture", now);
	// To the very top and no further, and pulling down there is for the browser again.
	for (let i = 0; i < 4; i++) await p.swipe(150, -500);
	await p.until("at the top", async () => (await (await p.h.service.backendFor(p.tab)).request("humanInput", { tabId: p.tab.tabId, type: "wheel", x: 0.5, y: 0.5, deltaX: 0, deltaY: 0, viewer: "test" })).above === false);
	await p.until("the live picture there", async () => await at() === null);
	await looks("at the top", 0);
});

test("where a page scrolls and a large box in it, too, the one under the finger goes with it", { timeout: 60_000 }, async (t) => {
	const p = await weak(t, "/both"), live = () => p.h.service.live.byTab.get(p.tab.tabId).lastFrame.scroll;
	const slides = () => p.frame.evaluate(() => !document.getElementById("around").hidden), rest = async () => { await p.until("the live picture", async () => !await slides()); await wait(300); };
	const drag = async (from, by) => { p.hold("pictures"); await p.swipe(from, by); const at = await slides(); p.release(); await rest(); return at; };
	await p.swipe(300, 60); await p.until("the box is what scrolls", () => live().box); await rest();
	const { y, box } = live(); assert.deepEqual([box.y, box.height], [0, 420]);
	assert.ok(await drag(300, 160), "the box, at once");
	assert.ok(live().box?.id === box.id && live().y > y + 100, JSON.stringify(live()));
	const inBox = live().y;
	// Below the box it is the page.
	await p.swipe(640, 60); await p.until("the page is what scrolls", () => !live().box && live().y > 0); await rest();
	const page = live().y; assert.ok(await drag(640, 100), "the page, at once");
	assert.ok(!live().box && live().y > page + 60, JSON.stringify(live()));
	// And the box again, which has moved with the page and is where it was left.
	await p.swipe(180, 40); await p.until("the box again", () => live().box); await rest();
	assert.ok(live().box.y < 0 && live().y > inBox, JSON.stringify([live(), inBox]));
});

test("past the end of a page nothing is pushed off the screen by the next swipe; a box that scrolls by itself still goes with the finger", { timeout: 60_000 }, async (t) => {
	const p = await weak(t, "/ends"), whose = [], real = p.h.service.humanInput;
	p.h.service.humanInput = async (...args) => { const r = await real(...args); if (args[2].type === "wheel") whose.push(r.page); return r; };
	await p.until("the page beyond the screen", async () => p.frame.evaluate(() => document.querySelectorAll("#paper img").length >= 2));
	const last = async (what) => { await p.until(what, async () => whose.length > 0); await wait(300); return whose.at(-1); };
	const shift = async (what) => { const { y } = await p.shown(); assert.ok(Math.abs(y) < 1, `${what}: the view is off by ${y}`); };
	await p.swipe(300, 60);
	assert.equal(await last("an answer"), false, "the box took it");
	// Down to the end, and on: there is no more, and still it is the page's.
	for (let i = 0; i < 5; i++) await p.swipe(680, 560);
	await wait(1500); whose.length = 0;
	await p.swipe(680, 300);
	assert.equal(await last("an answer at the end"), true, "the page is at its end");
	// Nothing comes from the computer meanwhile, and back up it goes.
	p.hold("pictures");
	await p.touch("touchStart", 200, 250); await p.touch("touchMove", 200, 280); await p.touch("touchMove", 200, 320); await wait(50);
	await shift("on the way");
	await p.touch("touchEnd"); await wait(100);
	await shift("let go");
	assert.ok(await p.frame.evaluate(() => !document.getElementById("around").hidden), "the page slides");
	p.release();
});

test("a swipe to the top gets there, though something comes in above meanwhile", { timeout: 60_000 }, async (t) => {
	const p = await weak(t, "/grows"), page = await p.h.service.backendFor(p.tab), top = async () => (await page.request("pageState", { tabId: p.tab.tabId })).metrics.scrollY;
	for (let i = 0; i < 2; i++) await p.swipe(680, 560);
	await p.until("down the page", async () => await top() > 700);
	await wait(400);
	// Nothing in sight moves when it comes in: the page is that much further down.
	const left = await top() - 1100; assert.ok(left > 0 && left < 200, "where it is: " + left);
	await p.swipe(150, -550); await p.swipe(150, -550); await p.swipe(150, -left - 30);
	await p.until("at the top: ", async () => await top() === 0, 1500);
	assert.equal(await p.remote(), "grown");
	await p.until("and that is what shows", async () => p.h.service.live.byTab.get(p.tab.tabId).lastFrame.scroll.y === 0 && await p.frame.evaluate(() => document.getElementById("around").hidden), 2500);
	assert.ok(Math.abs((await p.shown()).y) < 1);
});

test("what sticks to the screen for a part of the page does so while scrolling is ahead of the live picture", { timeout: 60_000 }, async (t) => {
	const p = await headers(t);
	await p.go(400);
	await p.swipe(680, 500); assert.ok(await p.looks("the bar on the left, with no picture of it there yet", -10) > 850);
	await p.shot("phone-sticky");
	await p.swipe(680, 560); await p.looks("the one on the right goes with its section", -10);
	await p.swipe(150, -560); await p.swipe(150, -300); assert.ok(await p.looks("and back", -10) < 840);
	await p.go(1900);
	await p.swipe(680, 560); assert.ok(await p.looks("the one on the left goes, too", -10) > 2400);
	await p.swipe(150, -400); assert.ok(await p.looks("and comes back", -10) < 2300);
});

test("a header that a script moves shows where the live picture has it", { timeout: 60_000 }, async (t) => {
	const p = await headers(t);
	await p.swipe(680, 100); await p.looks("a little way it goes with the page");
	await p.go(600); // (further down it stays: the phone cannot know before the picture has it)
	await p.swipe(680, 300); await p.looks("it stays", -10);
	// The page moves it meanwhile; it belongs where the picture has it until the next one comes.
	await p.go(2700);
	await p.swipe(680, 400); assert.ok(await p.looks("as in the picture", -10) > 3050);
	await p.rest();
	await p.swipe(680, 200); await p.looks("as in the next", -30);
	await p.shot("phone-header");
});

test("a header that gives way to another one like it stays while scrolling, also up to the top, and there once", { timeout: 60_000 }, async (t) => {
	const p = await headers(t, "/swapped");
	await p.go(700);
	await p.swipe(680, 300); await p.looks("the other one stays", -10);
	await p.go(400);
	await p.swipe(150, -375); assert.ok(await p.looks("still the other one: the page has not changed them yet", -10) < 30);
	await p.rest(); await p.swipe(680, 40); await p.looks("the first one, back in the page");
});

test("where a header is not certain in the picture (it is sliding in), nothing of it goes with the page, and it shows whole", { timeout: 60_000 }, async (t) => {
	const p = await headers(t, "/pinned"), { live } = p.h.service, entry = live.byTab.get(p.tab.tabId);
	await p.go(1200);
	// As told while it slides: just begun, though the picture has all of it already.
	const { max, lastFrame: { parts } } = entry, head = parts.find((q) => q.height === 50), told = (y) => live.onParts({ tabId: p.tab.tabId, navSeq: p.tab.navSeq, seq: entry.lastFrame.seq, max, images: {}, parts: parts.map((q) => q === head ? { ...q, y, loose: true } : q) });
	const rows = Array.from({ length: Math.floor(p.size.height / 4) - 1 }, (_, i) => 2 + i * 4), green = async () => (await colours(p, ...rows.map((y) => [195, y]))).flatMap(([r, g], k) => g > 120 && r < 120 ? [rows[k]] : []);
	told(-46); await wait(100); await p.swipe(150, -300);
	assert.deepEqual((await green()).filter((y) => y > 6), [], "none of it down the page");
	await p.rest(); told(0); await wait(100); await p.swipe(150, -300);
	assert.deepEqual(await green(), rows.filter((y) => y < 50), "all of it in its place");
});

test("where no tiles have come, the live pictures stay whole and stay where they were; past them it is the page's colour", { timeout: 60_000 }, async (t) => {
	const p = await headers(t, "/pinned"), { live } = p.h.service, entry = live.byTab.get(p.tab.tabId), onTile = live.onTile;
	live.onTile = () => {}; // none from here on: the phone has those of the page's top
	await p.go(5000);
	const { max, lastFrame: { parts, seq } } = entry, place = async () => { const y = await p.shownAt(); assert.notEqual(y, null, "ahead of the live picture"); return y; };
	// A video or a button that has only now appeared: nobody knows yet whether it stays in place.
	live.onParts({ tabId: p.tab.tabId, navSeq: p.tab.navSeq, seq, max, images: {}, parts: [...parts, { id: "x", x: 60, y: 90, width: 250, height: 200, new: true }] });
	await wait(100);
	const reds = async (what, ys) => { const y = await place(), seen = await colours(p, ...ys.map((v) => [150, v])); seen.forEach(([r], i) => assert.ok(Math.abs(r - (20 + 2 * Math.floor((y + ys[i]) / 100))) < 5, `${what}: ${r} at ${Math.round(y + ys[i])}`)); return y; };
	const first = await (await p.swipe(400, 60), reds("nothing is cut out of the picture", [80, 130, 180, 230, 280, 400]));
	assert.ok(first > 5030, "it went with the finger: " + first);
	// The page goes on ahead, as with a flick: what is between here and there was in the picture before.
	await p.h.service.humanInput("default", p.tab.tabId, { type: "wheel", x: 0.5, y: 0.5, deltaY: 500 }, "person");
	p.release();
	await p.until("the picture from further down", async () => entry.lastFrame.scroll.y > 5400); await wait(250);
	if (await p.shownAt() !== null) await reds("the picture before it is still there", [80, 180, 280, 380]);
	live.onTile = onTile;
});

test("a page that is slow to scroll is still taken to be the one that scrolls", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/busy"), said = [];
	for (let i = 0; i < 8; i++) { await wait(400); said.push(await p.h.service.humanInput("default", p.tab.tabId, { type: "wheel", x: 0.5, y: 0.5, deltaY: i % 2 ? -300 : 600, glide: 60 }, "person")); } // a flick, from standing still
	assert.deepEqual(said.map((r) => r.page).filter((page) => page === false), [], JSON.stringify(said));
	assert.ok(said.some((r) => r.page === true));
});

test("on a dead spot scrolling goes on and taps wait, and it says so", { timeout: 60_000 }, async (t) => {
	const p = await weak(t);
	p.hold("all");
	const note = p.frame.locator("#stream-status");
	await note.waitFor({ state: "visible", timeout: 8000 });
	assert.match(await note.textContent(), /Slow connection/);
	await p.shot("phone-delayed");
	await p.swipe(600, 240);
	await p.until("the scroll reached the page: ", async () => p.scrolled() > 200);
	const at = await p.shown();
	assert.ok(at.y < -200, "and shows at once: " + JSON.stringify(at));
	await wait(1700); // longer than a scroll that went nowhere would show
	assert.ok((await p.shown()).y < -200, "until a picture has it");
	await p.page.touchscreen.tap(200, 200);
	await wait(300);
	assert.equal(p.sent.some((i) => i.type === "click"), false, "a tap would land on something else by now");
	p.release();
	await note.waitFor({ state: "hidden", timeout: 8000 });
	await p.until("the picture has caught up", async () => Math.abs((await p.shown()).y) < 1);
	await p.page.touchscreen.tap(200, 200);
	await p.until("taps work again", async () => p.sent.some((i) => i.type === "click"));
});

test("the address bar has an ordinary keyboard, and is left when a finger is on the page or the keyboard is put away", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/long"), bar = p.frame.locator("#omni");
	const used = () => p.frame.evaluate(() => document.activeElement?.id === "omni");
	assert.equal(await bar.getAttribute("inputmode"), "search", "with a space bar, unlike an address keyboard");
	await bar.tap();
	await p.until("its keyboard", p.up);
	const from = await p.at(200, 200);
	await p.touch("touchStart", from.x, from.y);
	await p.touch("touchMove", from.x, from.y - 30); await p.touch("touchEnd");
	await p.until("left for the page", async () => !(await used()) && !(await p.up()));
	await bar.tap();
	await p.until("the keyboard again", p.up);
	await wait(150);
	await p.page.evaluate(() => window.keyboard.set(false)); // its own key puts it away; the field stays in use on an iPhone
	await p.until("left with its keyboard", async () => !(await used()));
	await bar.tap();
	await p.until("and entered again", async () => await used() && await p.up());
});

for (const keyboard of ["field", "api"]) test("squares to choose in another site's frame bring up no keyboard, a card field in one does (" + keyboard + ")", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/frames", { keyboard });
	await wait(500);
	for (const [x, n] of [[75, 1], [180, 2], [285, 3]]) {
		await p.tap(x, 130);
		await p.until("square " + n, async () => await p.remote() === "square " + n);
		await wait(500);
		assert.equal(await p.page.evaluate(() => window.keyboard.changes), 0, "no keyboard for square " + n);
	}
	await p.tap(120, 80 + 3 + 290 + 38);
	await p.until("the keyboard for the card number", p.up);
	assert.equal(await p.frame.evaluate(() => document.getElementById("kb").inputMode), "tel");
	await p.until("the field in sight, above the keyboard", async () => { const at = await p.at(130, 80 + 3 + 290 + 38); return at.y > HEADER && at.y < p.top; });
	await p.page.keyboard.type("42");
	await p.until("typed in the frame", async () => await p.remote() === "card 42");
	const inPage = async (x, y) => { const at = await p.at(x, y); return p.frame.evaluate(([x, y]) => { const o = frameElement.getBoundingClientRect(); return !!document.elementFromPoint(x - o.left, y - o.top)?.closest("#page"); }, [at.x, at.y]); };
	const y = 168; // the lower part of a square: its middle is behind the toolbar while the field is in sight
	let last = NaN;
	await p.until("the picture is still", async () => { const now = (await p.at(75, y)).y, still = Math.abs(now - last) < 0.5; last = now; if (!still) await wait(100); return still; });
	assert.ok(await inPage(75, y), "the square can be seen and tapped");
	await p.tap(75, y);
	await p.until("the keyboard goes for a square", async () => !(await p.up()));
	await p.until("the square", async () => await p.remote() === "square 1");
});

test("Save data sends video, in the colours of the page, and Sharp goes back to pictures", { skip: !videoEncoders().length && "no ffmpeg with an H.264 encoder", timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/pinned");
	const choose = async (name) => { await p.frame.locator("#viewbtn").click(); await p.frame.getByRole("button", { name, exact: true }).click(); await p.page.keyboard.press("Escape"); };
	const video = () => p.frame.locator("#vframe").isVisible();
	await choose("Save data");
	await p.until("video", video);
	const colors = await p.frame.evaluate(() => { const c = document.getElementById("vframe"), g = c.getContext("2d"); return [0.03, 0.12].map((y) => [...g.getImageData(c.width * 0.3, c.height * y, 1, 1).data].slice(0, 3)); });
	for (const [i, want] of [[0, 200, 0], [20, 30, 30]].entries()) assert.ok(want.every((v, k) => Math.abs(v - colors[i][k]) <= 6), JSON.stringify(colors));
	await choose("Sharp");
	await p.until("pictures", async () => !(await video()));
});
