// A page made for a wide window, in a narrow panel: shown whole, only smaller. Pages that adapt keep the panel's width.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { registerRoutes, BASE } from "../lib/routes.js";
import { setup } from "./harness.mjs";
import { testChrome } from "./browser-paths.mjs";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PANEL = { width: 390, height: 700 };
const list = (n) => Array.from({ length: n }, (_, i) => `<p>Line ${i}</p>`).join("");
const PAGES = {
	// an old page with a fixed width
	fixed: [`<div style="width:980px;background:#eee">${list(20)}<button id="b" style="position:absolute;left:900px;top:40px;width:60px;height:40px" onclick="location.hash='clicked'">Go</button></div>`, 980],
	// a mail or office app: it hides what sticks out, so nothing scrolls sideways
	app: [`<style>html,body{height:100%;overflow:hidden}#a{height:100%;display:flex;flex-direction:column}#h{display:flex}#h input{flex:none;width:500px}#m{flex:1;display:flex}nav{flex:none;width:256px}#l{flex:1 0 auto;min-width:640px;background:#ddd}</style><div id="a"><div id="h"><b>Mail</b><input></div><div id="m"><nav>Inbox</nav><div id="l"><button id="c" style="float:right;width:90px;height:60px" onclick="location.hash='clicked'">Right</button>${list(30)}</div></div></div>`, 896],
	// an app that scrolls inside a box as large as the window
	inner: [`<style>html,body{height:100%}#a{height:100vh;overflow:auto}#w{width:1100px;background:#ddd}</style><div id="a"><div id="w">${list(40)}</div></div>`, 1100],
	late: [`<main></main><script>setTimeout(()=>{document.querySelector("main").innerHTML='<div style="width:860px;height:900px;background:#ddd">built</div>'},1600)</script>`, 860],
	fluid: [`<p>${"Some text that wraps. ".repeat(40)}</p>`, 390],
	drawer: [`<style>body{overflow-x:hidden}nav{position:absolute;top:0;left:100%;width:300px;height:100vh;background:#999}</style><nav>Menu</nav>${list(30)}`, 390],
	pushed: [`<style>body{overflow-x:hidden}main{transform:translateX(280px);background:#ddd;height:100vh}</style><main>${list(30)}</main>`, 390],
	carousel: [`<style>#c{overflow:hidden}#s{display:flex;width:2000px}#s div{width:390px;height:650px;background:#bbb;border:1px solid}</style><div id="c"><div id="s">${"<div>Slide</div>".repeat(5)}</div></div>`, 390],
	table: [`<div style="overflow-x:auto"><table style="width:900px;height:500px;background:#ddd"><tr><td>Wide</td></tr></table></div>${list(5)}`, 390],
	huge: [`<div style="width:3000px;height:500px;background:#ddd">Map</div>`, 390],
	grows: [`<style>body{overflow-x:hidden}</style><div style="width:130vw;height:600px;background:#ddd">Decoration</div>`, 390],
	flash: [`<div id="f" style="width:1200px;height:600px;background:#ddd">Before its styles</div><script>onload=()=>setTimeout(()=>{f.style.width="auto"},450)</script>`, 390],
};
const SIZE = `<script>const say=()=>{document.title="width "+innerWidth};say();addEventListener("resize",say)</script>${list(60)}`; // its title says how wide it is
const serve = async (t) => {
	const server = createServer((req, res) => {
		const name = new URL(req.url, "http://x").pathname.slice(1), body = name === "size" ? SIZE : PAGES[name]?.[0];
		res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>page</title><style>body{margin:0}</style>${body ?? ""}`);
	}).listen(0, "127.0.0.1");
	await new Promise((r) => server.once("listening", r));
	t.after(() => { server.closeAllConnections(); server.close(); });
	return `http://127.0.0.1:${server.address().port}/`;
};

test("a page that needs more width than the panel has is shown whole; one that adapts, or hides a menu, keeps the panel's width", { timeout: 60_000 }, async (t) => {
	const h = await setup(), site = await serve(t);
	t.after(() => h.teardown());
	const tabs = {};
	for (const name of Object.keys(PAGES)) tabs[name] = await h.service.humanNewTab("default", site + name, "person");
	const show = (tab, more = {}) => h.service.humanResize("default", tab.tabId, { viewer: "v", ...PANEL, zoom: 1, auto: true, fill: true, ...more });
	for (let i = 0; i < 6; i++) { await Promise.all(Object.values(tabs).map((tab) => show(tab))); await wait(1000); }
	const seen = {};
	for (const [name, tab] of Object.entries(tabs)) seen[name] = (await h.service.humanFrame("default", tab.tabId)).viewport;
	for (const [name, [, width]] of Object.entries(PAGES)) {
		assert.ok(Math.abs(seen[name].width - width) <= 3, `${name}: ${seen[name].width} wide, not ${width}`);
		assert.ok(Math.abs(seen[name].height / seen[name].width - PANEL.height / PANEL.width) < 0.01, `${name} keeps the panel's shape`);
	}
});

test("a widened page: clicks land, the person's own zoom comes first, the site keeps its width, another site starts afresh", { timeout: 60_000 }, async (t) => {
	const h = await setup(), site = await serve(t), other = (await serve(t));
	t.after(() => h.teardown());
	const { tabId } = await h.service.humanNewTab("default", site + "fixed", "person"), tab = h.service.tabs.get(tabId);
	const width = async () => (await h.service.humanFrame("default", tabId)).viewport.width;
	const shown = async (want, more = {}, ms = 6000) => {
		let got;
		for (const end = Date.now() + ms; Date.now() < end; await wait(150)) { await h.service.humanResize("default", tabId, { viewer: "v", ...PANEL, zoom: 1, auto: true, fill: true, ...more }); if (Math.abs((got = await width()) - want) <= 3) return; }
		assert.fail(`${got} wide, not ${want}`);
	};
	await shown(980);
	assert.equal(tab.appliedViewport.width, await width(), "the service knows, so it does not set the panel's width again");
	await h.service.humanInput("default", tabId, { type: "click", x: 930 / 980, y: 60 / Math.round(700 * 980 / 390) });
	for (let i = 0; i < 100 && !/#clicked$/.test(tab.url); i++) await wait(50);
	assert.match(tab.url, /#clicked$/);
	await shown(390, { auto: false });
	await wait(2500);
	assert.equal(await width(), 390, "100% chosen by the person stays");
	await shown(780, { auto: false, zoom: 0.5 });
	await shown(980);
	await shown(980, { width: 700, height: 390 }); // the phone turned
	await shown(1100, { width: 1100, height: 700 }); // enough room
	await shown(980);
	await h.service.humanNavigate("default", tabId, other + "fluid");
	await shown(390);
	// An agent's step: its own width, as always.
	const agent = h.caller("agent");
	await h.service.openTab(agent, { url: site + "fixed" });
	const theirs = [...h.service.tabs.values()].find((x) => x.owner === "agent"), size = (await h.service.humanFrame("default", theirs.tabId)).viewport.width;
	h.service.agentBusy = () => true;
	await h.service.humanResize("default", theirs.tabId, { viewer: "v", ...PANEL, zoom: 1, auto: true, fill: true });
	await wait(2500);
	assert.equal((await h.service.humanFrame("default", theirs.tabId)).viewport.width, size);
});

test("in the panel on a phone: the whole page shows, and a tap at its far right lands", { timeout: 60_000 }, async (t) => {
	const h = await setup(), site = await serve(t);
	t.after(() => h.teardown());
	let handler;
	registerRoutes({ webServer: { register: (route) => { handler = route.handler; } } }, () => h.service);
	const server = createServer((req, res) => handler(req, res)).listen(0, "127.0.0.1");
	await new Promise((r) => server.once("listening", r));
	const { tabId } = await h.service.humanNewTab("default", site + "app", "person"), tab = h.service.tabs.get(tabId);
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); server.closeAllConnections(); server.close(); });
	const page = await browser.newPage({ viewport: { width: 390, height: 760 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
	await page.goto(`http://127.0.0.1:${server.address().port}${BASE}/viewer?tab=${tabId}&surface=dock`);
	// A one-pixel layout difference can change the rounded percentage. Check
	// the fitted width and the label independently on both automatic fits.
	const shown = async () => {
		const end = Date.now() + 15_000;
		const label = page.locator("#pzreset");
		let measured;
		do {
			const width = tab.appliedViewport?.width, panel = tab.view?.width;
			const text = await label.textContent();
			measured = { width, panel, text };
			if (panel === PANEL.width && Math.abs(width - PAGES.app[1]) <= 3 &&
				text === Math.round(100 * panel / width) + "%") return;
			await wait(100);
		} while (Date.now() < end);
		assert.fail("Expected the whole app at automatic zoom, measured " + JSON.stringify(measured));
	};
	await shown();
	await wait(1000);
	if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/wide-auto.png" });
	const box = await page.evaluate(() => { const r = [...document.querySelectorAll("#frame, #live, #page canvas, #page video")].filter((x) => x.offsetWidth).at(-1).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
	assert.ok(box.w > 380 && box.x >= -1, JSON.stringify(box));
	const k = box.w / 896;
	await page.touchscreen.tap(box.x + 850 * k, box.y + 52 * k);
	for (let i = 0; i < 100 && !/#clicked$/.test(tab.url); i++) await wait(50);
	assert.match(tab.url, /#clicked$/);
	// Chosen by hand it is as large as asked, and cut off as before; automatic brings the whole page back.
	await page.getByRole("button", { name: "View options" }).click();
	for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "Increase page zoom" }).click();
	await page.waitForFunction(() => document.getElementById("pzreset").textContent === "100%");
	for (let i = 0; i < 60 && (await h.service.humanFrame("default", tabId)).viewport.width !== 390; i++) await wait(100);
	assert.equal((await h.service.humanFrame("default", tabId)).viewport.width, 390);
	if (process.env.SHOTS) { await page.keyboard.press("Escape"); await wait(800); await page.screenshot({ path: process.env.SHOTS + "/wide-100.png" }); await page.getByRole("button", { name: "View options" }).click(); }
	await page.getByRole("button", { name: "Automatic page zoom" }).click();
	await shown();
});

test("a page resized while a picture of it is taken has the new size, so clicks land where they show", { timeout: 60_000 }, async (t) => {
	const h = await setup(), site = await serve(t);
	t.after(() => h.teardown());
	const { tabId } = await h.service.humanNewTab("default", site + "size", "person"), tab = h.service.tabs.get(tabId);
	const backend = await h.service.backendFor(tab), title = async () => (await backend.request("pageState", { tabId })).title;
	for (let i = 0; i < 12; i++) {
		const width = i % 2 ? 420 : 900;
		const pictures = [0, 15, 30, 45].map((ms) => wait(ms).then(() => h.service.humanFrame("default", tabId, { format: "jpeg", quality: 60 })));
		await wait(i * 3);
		await h.service.humanResize("default", tabId, { viewer: "v", width, height: 700, zoom: 1, fill: true });
		await Promise.all(pictures);
		await wait(120);
		assert.equal(await title(), "width " + width, "round " + i);
	}
});
