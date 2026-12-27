// Signing in to a site that refuses remote-controlled browsers, from the side panel itself.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { registerRoutes, BASE } from "../lib/routes.js";
import { SignInScreen, checkSignInScreen, screenSize } from "../lib/signin-screen.js";
import { setup } from "./harness.mjs";
import { testChrome } from "./browser-paths.mjs";

// Never a window on the desktop of whoever runs these tests.
delete process.env.DISPLAY; delete process.env.WAYLAND_DISPLAY;
const onScreen = await checkSignInScreen();
const skip = onScreen.ok ? false : "this computer has no invisible screen: " + onScreen.missing.join(", ");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ok, ms = 15_000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { const v = await ok(); if (v) return v; } assert.fail(`waited for ${what}: ${JSON.stringify(seenNow?.())}`); };
let seenNow; // the site's last report, for a failure's message
const code = (p) => p.then(() => "ok", (e) => e.code);

const tabId_ = (text) => /\bt_[0-9a-f]{12}\b/.exec(text)[0];
const PASSWORD = "Pässwörd-é日本!";
const listen = async (t, handler) => {
	const server = createServer(handler).listen(0, "127.0.0.1");
	await new Promise((r) => server.once("listening", r));
	t.after(() => { server.closeAllConnections(); server.close(); });
	return `http://127.0.0.1:${server.address().port}`;
};
const bodyOf = async (req) => { let b = ""; for await (const c of req) b += c; return b; };

/** A site that refuses to sign in a browser that reports being automated. It says what its page looks like. */
async function pickySite(t) {
	const site = { seen: null, tried: [] };
	seenNow = () => site.seen;
	site.url = await listen(t, async (req, res) => {
		const path = new URL(req.url, "http://x").pathname, signedIn = /member=yes/.test(req.headers.cookie ?? "");
		if (path === "/seen") { site.seen = JSON.parse(await bodyOf(req)); return res.end(); }
		if (path === "/login" && req.method === "POST") {
			const form = JSON.parse(await bodyOf(req)); site.tried.push(form);
			if (form.user === "maria" && form.password === PASSWORD) res.setHeader("set-cookie", "member=yes; Max-Age=86400; HttpOnly; Path=/");
			return res.end();
		}
		if (path === "/account" && !signedIn) return res.writeHead(303, { location: "/login?once=1" }).end();
		res.setHeader("content-type", "text/html; charset=utf-8");
		if (path === "/account") return res.end("<title>Account</title><h1>Welcome back</h1>");
		res.end(`<title>Log in</title><meta name="viewport" content="width=device-width"><body style="margin:0;height:3000px;font:20px sans-serif"><form hidden>
<input id="user" style="position:absolute;left:10%;top:60px;width:60%;height:40px"><input id="password" type="password" style="position:absolute;left:10%;top:160px;width:60%;height:40px"></form><p id="no"></p><script>
if (navigator.webdriver) no.textContent = "This browser may not be secure"; else document.forms[0].hidden = false;
document.forms[0].onkeydown = async (e) => { if (e.key !== "Enter") return; e.preventDefault(); await fetch("/login", { method: "POST", body: JSON.stringify({ user: user.value, password: password.value }) }); location = "/account"; };
const at = (e) => { const b = e.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; };
setInterval(() => fetch("/seen", { method: "POST", body: JSON.stringify({ automated: navigator.webdriver, width: innerWidth, height: innerHeight, sharp: devicePixelRatio, scroll: scrollY, focus: document.activeElement.id, user: at(user), password: at(password), typed: user.value }) }), 100);
</script>`);
	});
	return site;
}

/** The plugin's own routes, with the panel in a page as DSH shows it. */
async function panelHost(t, service) {
	let handler;
	registerRoutes({ webServer: { register: (route) => { handler = route.handler; } } }, () => service);
	return listen(t, (req, res) => {
		if (!req.url.startsWith("/dock")) return handler(req, res);
		res.setHeader("content-type", "text/html").end(`<meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"><iframe style="border:0;width:100vw;height:100vh;display:block" src="${BASE}/viewer${new URL(req.url, "http://x").search}&surface=dock"></iframe>`);
	});
}

async function openPanel(t, service, tabId, context) {
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(() => browser.close());
	const page = await (await browser.newContext(context)).newPage();
	const asked = [], errors = [];
	page.on("dialog", (d) => { asked.push(d.message()); d.accept(); });
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(await panelHost(t, service) + `/dock?tab=${tabId}&session=session-person`);
	return { page, asked, errors, view: page.frameLocator("iframe"), frame: () => page.frames().at(-1) };
}

/** Where a spot of the site's page is on this panel. */
async function spot(frame, site, [x, y]) {
	const box = await frame.evaluate(() => { const i = document.getElementById("signframe"), r = i.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, nw: i.naturalWidth, nh: i.naturalHeight }; });
	const k = Math.min(box.w / box.nw, box.h / box.nh), s = site.seen;
	return { x: box.x + (box.w - box.nw * k) / 2 + x * s.sharp * k, y: box.y + (box.h - box.nh * k) / 2 + (y * s.sharp + box.nh - s.height * s.sharp) * k };
}

for (const device of ["phone", "computer"]) test(`signing in inside the side panel on a ${device}: a browser nothing controls, agents locked out, the same tab back`, { skip, timeout: 90_000 }, async (t) => {
	const phone = device === "phone";
	const site = await pickySite(t), h = await setup();
	t.after(() => h.teardown());
	const agent = h.caller("session-agent");
	await h.service.signInScreenCheck();
	const { tabId } = await h.service.humanNewTab("default", site.url + "/account?token=secret", "session-person");
	await until("the site to refuse the controlled browser", () => site.seen?.automated === true);
	const theirs = tabId_(await h.service.openTab(agent, { profile: "default", url: site.url + "/login" }));
	const { page, asked, errors, view, frame } = await openPanel(t, h.service, tabId, phone ? { viewport: { width: 390, height: 760 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1100, height: 750 } });

	site.seen = null;
	await view.locator("#viewbtn").click();
	await view.locator("#signinbtn").click();
	await view.locator("#signframe").waitFor({ state: "visible", timeout: 20_000 });
	await until("the site in the sign-in browser", () => site.seen);
	assert.equal(site.seen.automated, false, "nothing controls it, so it says so");
	assert.equal(asked.length, 2, "the person is asked, and again about the agent's tab: " + asked);
	assert.match(asked[0], /only you can see and use it/);
	assert.match(asked[1], /reload afterwards/);
	assert.equal(await view.locator("#bar").isVisible(), false);

	// Agents: no page to see, none to use, and no way to start the browser meanwhile.
	assert.equal(h.service.tabs.size, 0);
	assert.equal(await code(h.service.openTab(agent, { profile: "default", url: site.url + "/login" })), "PROFILE_IN_USE");
	for (const refused of [h.service.humanInput("default", tabId, { type: "text", text: "x" }), h.service.humanFrame("default", tabId, {})]) assert.equal(await code(refused), "UNKNOWN_TAB");
	assert.doesNotMatch(JSON.stringify(h.service.humanStatus()), /secret/);
	const dock = h.service.dockTabs("session-person", [tabId]);
	assert.deepEqual([dock.gone, dock.tabs.map((x) => [x.tabId, x.title])], [[], [[tabId, "Sign in"]]], "the panel keeps its tab");

	// It has the panel's shape (Chrome's own window is at least 500 wide), sharp on a sharp display.
	await until("the panel's size", () => site.seen.width === (phone ? 500 : 1100));
	assert.equal(site.seen.sharp, phone ? 2 : 1);
	const press = async (where) => { await wait(400); const p = await spot(frame(), site, where); if (phone) await page.touchscreen.tap(p.x, p.y); else await page.mouse.click(p.x, p.y); };
	await press(site.seen.user);
	await until("the first field", () => site.seen.focus === "user");
	if (phone) await until("the keyboard", () => frame().evaluate(() => document.getElementById("kb").dataset.mode === "text"));
	await page.keyboard.type("mariX");
	await page.keyboard.press("Backspace");
	await page.keyboard.type("a");
	await until("the name", () => site.seen.typed === "maria");
	if (phone) {
		// Chromium has no on-screen keyboard here: the page is told that one covers its lower 330 px.
		const keyboard = (up) => page.evaluate((up) => { const real = window.phoneScreen ??= window.visualViewport; Object.defineProperty(window, "visualViewport", { configurable: true, value: up ? { height: innerHeight - 330, offsetTop: 0 } : real }); real.dispatchEvent(new Event("resize")); }, up);
		await keyboard(true);
		await view.locator("#keys").waitFor({ timeout: 3000 });
		await view.getByRole("button", { name: "Next field" }).tap();
		await until("the next field", () => site.seen.focus === "password");
		await view.getByRole("button", { name: "Previous field" }).tap();
		await until("and back", () => site.seen.focus === "user");
		await keyboard(false);
		await view.locator("#keys").waitFor({ state: "hidden", timeout: 3000 });
		// Tapped low on the screen, a field is moved above the keyboard.
		await page.touchscreen.tap(195, 700);
		await view.locator("#signkb").tap();
		await keyboard(true);
		await until("moved up", () => frame().evaluate(() => /translateY\(-\d/.test(document.getElementById("signframe").style.transform)));
		await keyboard(false);
		await until("back in place", () => frame().evaluate(() => !document.getElementById("signframe").style.transform));
		await press(site.seen.user);
		await until("the first field again", () => site.seen.focus === "user");
	}

	// Scrolling goes as far as the finger or the wheel, and comes back.
	const middle = phone ? { x: 195, y: 500 } : { x: 550, y: 450 };
	if (phone) {
		const cdp = await page.context().newCDPSession(page), touch = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ ...middle, y }] });
		const swipe = async (from, to) => { await touch("touchStart", from); for (let i = 1; i <= 10; i++) { await touch("touchMove", from + (to - from) * i / 10); await wait(16); } await touch("touchEnd"); };
		await swipe(500, 300); await until("the swipe", () => site.seen.scroll > 200 && site.seen.scroll < 700);
		await swipe(300, 700); await until("the way back", () => site.seen.scroll === 0);
	} else {
		await page.mouse.move(middle.x, middle.y);
		await page.mouse.wheel(0, 240); await until("the wheel", () => site.seen.scroll === 240);
		await page.mouse.wheel(0, -300); await until("the way back", () => site.seen.scroll === 0);
	}

	// The panel changes size: so does the page, and a click still lands where it looks.
	await page.setViewportSize(phone ? { width: 760, height: 390 } : { width: 700, height: 900 });
	await until("the new size", () => site.seen.width === (phone ? 760 : 700));
	await press(site.seen.password);
	await until("the second field", () => site.seen.focus === "password");
	await page.keyboard.insertText(PASSWORD); // as a phone's keyboard or a paste gives it: any language
	await wait(300);
	await page.keyboard.press("Enter");
	await until("the login", () => site.tried.length);
	assert.deepEqual(site.tried, [{ user: "maria", password: PASSWORD }]);
	await wait(500);

	await view.locator("#signdone").click();
	await until("the page to come back", () => h.service.tabs.get(tabId)?.url === site.url + "/account?token=secret");
	await view.locator("#frame").waitFor({ state: "visible", timeout: 15_000 });
	assert.equal(await view.locator("#signbar").isVisible(), false);
	assert.deepEqual(h.service.dockTabs("session-person", [tabId]).tabs.map((x) => x.tabId), [tabId], "the same tab, not another");
	await until("the agent's tab to come back", () => h.service.tabs.get(theirs)?.owner === "session-agent");
	assert.match(await h.service.navigate(agent, { tab: theirs, url: site.url + "/account" }), /Account/, "agents use the saved login, in the tab they had");
	assert.deepEqual(errors, []);
});

test("an agent asks for a sign-in: the person signs in from its card, all tabs come back, and the agent that asked is told", { skip, timeout: 100_000 }, async (t) => {
	const site = await pickySite(t), h = await setup(), told = [];
	t.after(() => h.teardown());
	h.service.viewerAvailable = () => true;
	h.service.notify = (agent, text) => { told.push([agent, text]); return true; };
	const A = h.caller("session-a", { exec: { agent: "agent A" } }), B = h.caller("session-b", { exec: { agent: "agent B" } });
	const a = tabId_(await h.service.openTab(A, { profile: "default", url: site.url + "/account" })), b = tabId_(await h.service.openTab(B, { profile: "default", url: site.url + "/login?b" }));
	const blank = tabId_(await h.service.openTab(B, { profile: "default" })), mine = (await h.service.humanNewTab("default", site.url + "/login?mine", "session-person")).tabId;
	const tabs = () => [a, b, blank, mine].map((id) => h.service.tabs.get(id)), allBack = () => until("every tab", () => tabs().every(Boolean) && !h.service.signInTabs.size);
	const find = (id) => h.service.humanStatus().profiles.find((p) => p.name === "default").tabs.find((x) => x.tabId === id);
	const signIn = (tab) => h.service.profileAction("sign-in", "default", { tab, force: true, width: 800, height: 600 });
	await until("the sign-in page", () => /login/.test(h.service.tabs.get(a).url));

	const asked = await h.service.requestTakeover(A, { tab: a, reason: "Sign in to Picky" });
	assert.match(asked, /browser of their own that you cannot see or use.*same ids/);
	assert.equal(find(a).takeoverRequest.signIn, true, "its card offers the sign-in");
	await h.service.requestTakeover(B, { tab: b, reason: "Choose a colour" }).then(() => { h.service.tabs.get(b).takeoverRequest.signIn = false; });
	assert.equal((await signIn(a)).tabId, a);

	// Meanwhile: every tab is known, none can be used, and the agents hear what to do.
	assert.equal(h.service.tabs.size, 0);
	const refused = await h.service.observe(A, { tab: a }).catch((e) => e);
	assert.equal(refused.code, "PROFILE_IN_USE");
	assert.match(refused.message, new RegExp(`same ids.*browser_wait for=human_return tab=${a}`));
	assert.match(await h.service.status(B), new RegExp(`${b} \\[default\\].*comes back`));
	assert.deepEqual([find(a).signIn, find(b).signIn, find(mine).signIn], ["open", "away", "away"]);
	assert.deepEqual(h.service.dockTabs("session-person", [mine]).gone, [], "the panel keeps the person's tab");
	assert.deepEqual(h.service.pendingForUser().filter((x) => x.kind === "help").map((x) => x.tabId).sort(), [a, b].sort());
	const waiting = h.service.wait(A, { for: "human_return", timeout_s: 40 });
	await wait(400);

	// The person signs in for real, in the browser only they can use.
	await until("the site", () => site.seen?.automated === false && site.seen.user);
	const type = (text) => h.service.humanSignInInput(a, [{ type: "text", text }]), key = (k) => h.service.humanSignInInput(a, [{ type: "key", key: k }]);
	await key("Tab"); await until("the first field", () => site.seen.focus === "user");
	await type("maria"); await key("Tab"); await until("the second field", () => site.seen.focus === "password");
	await type(PASSWORD); await wait(300); await key("Enter");
	await until("the login", () => site.tried.length); await wait(500);
	await h.service.humanControl("default", a, false, "used my work account");
	assert.match(await waiting, /done signing in themselves.*Sign in to Picky.*used my work account.*opened again under the same ids/);
	await allBack();
	assert.deepEqual(tabs().map((x) => x.owner), ["session-a", "session-b", "session-b", null]);
	assert.match(await h.service.observe(A, { tab: a, mode: "text" }), /Welcome back/, "signed in, at the page it wanted");
	assert.equal(told.length, 0, "it waited, so no message on top");
	assert.equal(find(b).takeoverRequest.reason, "Choose a colour", "another agent's request is still open");

	// Not waiting: a message. Cancelled: told so. An answer for a tab that is away waits for that tab.
	await h.service.navigate(A, { tab: a, url: site.url + "/login" });
	await h.service.requestTakeover(A, { tab: a, reason: "Log in again" });
	await signIn(a);
	await h.service.humanControl("default", b, false);
	assert.equal(find(b).takeoverRequest, null);
	assert.ok(h.service.signInWindows.size, "answering another tab does not end the sign-in");
	await h.service.humanCancelTakeover("default", a);
	await allBack();
	await until("both answers", () => told.length === 2);
	told.sort(([x], [y]) => x.localeCompare(y));
	assert.deepEqual(told.map(([who, text]) => [who, /pressed Cancel/.test(text), /pressed Done/.test(text)]), [["agent A", true, false], ["agent B", false, true]]);

	// Nobody came: the request stays open. A tab of the person's own that they close meanwhile stays closed.
	told.length = 0;
	await h.service.requestTakeover(A, { tab: a, reason: "Log in again" });
	await signIn(a);
	await h.service.humanCloseDockTab(mine);
	const screen = h.service.signInWindows.get("default").screen;
	screen.unwatched = true; await screen.close();
	await until("the agents' tabs", () => [a, b, blank].every((id) => h.service.tabs.has(id)) && !h.service.signInTabs.size);
	assert.equal(h.service.tabs.has(mine), false);
	assert.equal(h.service.tabs.get(a).destination, site.url + "/login", "nobody signed in: still at the form");
	assert.equal(find(a).takeoverRequest.reason, "Log in again");
	assert.equal(told.length, 0);

	// Closed instead of Done: the login is kept, the agent has its tab, and its question is answered.
	await signIn(a);
	await h.service.humanCloseDockTab(a);
	await until("the agent's tab", () => h.service.tabs.get(a)?.owner === "session-a" && !h.service.signInTabs.size);
	await until("the answer", () => told.length === 1);
	assert.equal(h.service.tabs.get(a).destination, site.url + "/", "a sign-in page does not come back: the site's home page does");
});

test("what counts as asking for a sign-in: the reason, the address or a password field, not a check or a card number", { skip, timeout: 40_000 }, async (t) => {
	const site = await pickySite(t), h = await setup();
	t.after(() => h.teardown());
	h.service.viewerAvailable = () => true;
	const A = h.caller("session-a"), ask = async (path, reason) => {
		const tab = tabId_(await h.service.openTab(A, { profile: "default", url: site.url + path }));
		await h.service.requestTakeover(A, { tab, reason });
		return h.service.tabs.get(tab).takeoverRequest.signIn;
	};
	assert.equal(await ask("/login", "Please help"), true);
	assert.equal(await ask("/home", "Log in to the site"), true);
	assert.equal(await ask("/home", "Enter the password"), true, "the page has a password field");
	h.service.signInScreen = Promise.resolve(false); h.service.signInOnScreen = false;
	assert.equal(await ask("/login", "Sign in"), false, "nowhere to show it");
});

test("closing the tab ends a sign-in, also one still opening, and nothing reopens", { skip, timeout: 60_000 }, async (t) => {
	const site = await pickySite(t), h = await setup();
	t.after(() => h.teardown());
	const open = async () => (await h.service.humanNewTab("default", site.url + "/login", "session-person")).tabId;
	let tabId = await open();
	const opening = h.service.profileAction("sign-in", "default", { tab: tabId, width: 800, height: 600 }).then(() => "ok", (e) => e.code);
	await until("the panel's tab", () => h.service.signInTabs.size);
	await wait(700);
	await h.service.humanCloseDockTab(tabId);
	assert.equal(await opening, "CANCELLED");
	assert.deepEqual([h.service.signInWindows.size, h.service.signInTabs.size, h.service.tabs.size], [0, 0, 0]);

	tabId = await open();
	assert.deepEqual(await h.service.profileAction("sign-in", "default", { tab: tabId, width: 800, height: 600 }), { ok: true, place: "panel", tabId });
	const next = h.service.humanSignInFrame(tabId, { after: 1e9 });
	await h.service.humanCloseDockTab(tabId);
	assert.equal((await next).ended, true, "a waiting picture request ends");
	assert.deepEqual(h.service.dockTabs("session-person", [tabId]), { ...h.service.dockTabs("session-person", [tabId]), gone: [tabId], tabs: [] });
	assert.equal(await code(Promise.resolve().then(() => h.service.humanSignInInput(tabId, []))), "UNKNOWN_TAB");
});

test("a sign-in nobody watches closes by itself", { skip, timeout: 40_000 }, async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "dbr-unwatched-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const screen = new SignInScreen({ executable: testChrome(), args: ["--user-data-dir=" + dir, "about:blank"], width: 600, height: 500, unwatchedMs: 1500 });
	await screen.started.promise;
	await Promise.race([screen.over, wait(12_000).then(() => assert.fail("still open"))]);
});

test("the screen has the panel's shape, never narrower than Chrome's window can be", () => {
	assert.deepEqual(screenSize(1200, 800, 1), { width: 1200, height: 800 });
	assert.deepEqual(screenSize(390, 780, 2), { width: 1000, height: 2000 });
	assert.deepEqual(screenSize(undefined, "x", 1), { width: 1000, height: 800 });
	assert.deepEqual(screenSize(99999, 99999, 1), { width: 2560, height: 1600 });
});
