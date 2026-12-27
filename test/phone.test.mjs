// The remote page on a phone, inside a page like DSH's side panel, against the real browser: the keyboard comes up by
// itself and never covers what is typed, words show as they are written, a flick goes on, and fingers find the buttons.
// Chromium has no on-screen keyboard here: a stand-in takes up the lower part of the screen when a phone's would.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { chromium } from "playwright-core";
import { BASE, registerRoutes } from "../lib/routes.js";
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

/** A phone showing DSH, its browser panel under a header. keyboard: "field" as an iPhone's, which follows the focused field; "api" as Chrome's on Android. */
async function phone(t, path, { keyboard = "field", viewport = { width: 390, height: 760 } } = {}) {
	const h = await setup();
	t.after(() => h.teardown());
	const site = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end({ "/form": FORM, "/wide": WIDE, "/long": LONG }[req.url] ?? "<title>Other</title>other"); }).listen(0, "127.0.0.1");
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
	await p.until("the keys above it", () => p.frame.locator("#keys").isVisible());
	const keys = await p.frame.locator("#keys").evaluate((el) => { const r = el.getBoundingClientRect(), o = frameElement.getBoundingClientRect(); return { bottom: o.top + r.bottom, least: Math.min(...[...el.children].map((b) => Math.min(b.offsetWidth, b.offsetHeight))) }; });
	assert.ok(Math.abs(keys.bottom - p.top) <= 1 && keys.least >= 43, JSON.stringify(keys));
	await p.page.keyboard.type("ann");
	await p.until("typed", async () => await p.remote() === "mail:ann");
	await p.shot("phone-" + keyboard + "-1");

	// The next field is behind the keyboard: it moves into sight, with the page's size as it was.
	await p.frame.getByRole("button", { name: "Next field" }).tap();
	await p.until("the password field in sight", async () => { const a = await p.at(100, 556); return a.y < p.top - 44 && a.y > 100; });
	assert.equal(await p.up(), true, "the keyboard stayed");
	await wait(300);
	assert.deepEqual(await p.viewport(), p.size, "the page kept its size");
	await p.page.keyboard.type("s3");
	await p.until("typed in the second field", async () => await p.remote() === "pass:s3");
	await p.shot("phone-" + keyboard + "-2");

	// A finger moves the rest of the page out from behind the keyboard, and a tap lands where it shows.
	const from = await p.at(330, 400);
	await p.touch("touchStart", from.x, 200);
	for (let i = 1; i <= 8; i++) { await p.touch("touchMove", from.x, 200 - i * 12); await wait(12); }
	await wait(120); await p.touch("touchEnd");
	await wait(200);
	const button = await p.at(60, 588);
	assert.ok(button.y < p.top - 44, "the button can be reached: " + JSON.stringify(button));
	await p.tap(60, 588);
	await p.until("sent", async () => await p.remote() === "sent ann");
	await p.until("the keyboard went", async () => !(await p.up()));
	const back = () => p.until("the picture is back in place", () => p.frame.evaluate(() => !document.getElementById("frame").style.transform && document.getElementById("keys").hidden && !document.getElementById("page").classList.contains("glide")));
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
	await p.until("its line in sight", async () => { const line = await p.at(100, 100 + 18.5 * 18); return line.y < p.top - 44 && line.y > 90; });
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
	await p.until("readable and in sight", async () => { const a = await where(640, 900), b = await where(900, 934); return a.k > 0.95 && a.x >= 0 && b.x <= 391 && b.y < p.top - 44 && a.y > 80; });
	assert.equal(await p.frame.evaluate(() => document.getElementById("kb").inputMode), "search");
	await p.shot("phone-wide");
	await p.frame.getByRole("button", { name: "Hide", exact: true }).tap();
	await p.until("whole again", async () => { const a = await where(0, 0); return Math.abs(a.k - field.k) < 0.01 && Math.abs(a.x) < 1; });
});

test("a flick scrolls on and slows down; a touch stops it and clicks nothing; swiping in from the right edge goes forward", { timeout: 60_000 }, async (t) => {
	const p = await phone(t, "/long");
	const scrolls = [], real = p.h.service.humanInput.bind(p.h.service), kinds = [];
	p.h.service.humanInput = (profile, tabId, input, viewer) => { kinds.push(input.type); if (input.type === "wheel") scrolls.push({ at: Date.now(), by: input.deltaY }); return real(profile, tabId, input, viewer); };
	const flick = async (pause = 0) => { await p.touch("touchStart", 200, 600); for (let i = 1; i <= 8; i++) { await wait(12); await p.touch("touchMove", 200, 600 - i * 30); } await wait(pause); await p.touch("touchEnd"); return Date.now(); };
	let lifted = await flick();
	await wait(1500);
	const after = scrolls.filter((s) => s.at > lifted + 60).reduce((n, s) => n + s.by, 0);
	assert.ok(after > 300, "it went on: " + after);
	const early = scrolls.filter((s) => s.at > lifted + 60 && s.at < lifted + 360).reduce((n, s) => n + s.by, 0), late = scrolls.filter((s) => s.at > lifted + 1100 && s.at < lifted + 1400).reduce((n, s) => n + s.by, 0);
	assert.ok(late < early, `slower and slower: ${early}, ${late}`);
	await wait(1200);
	lifted = await flick();
	await wait(150);
	await p.page.touchscreen.tap(200, 400);
	await wait(150);
	const stopped = scrolls.length;
	await wait(400);
	assert.equal(scrolls.length, stopped, "stopped by the touch");
	assert.equal(kinds.includes("click"), false, "which clicked nothing");
	lifted = await flick(200);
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
