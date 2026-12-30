// Drives a throwaway DSH web instance (started by run-native.mjs) through its
// real UI: Settings page, native approval prompts, phone-style disconnects,
// image handling. The model is the scripted mock.
import { chromium } from "playwright-core";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const out = process.env.NATIVE_OUT;
const site = process.env.SITE_URL;
const dshLog = process.env.DSH_LOG;
const mockLog = process.env.MOCK_LLM_LOG;
const chrome = process.env.CHROME;
const sharedBrowsers = process.env.SHARED_BROWSERS;
mkdirSync(out, { recursive: true });
const results = [];
const record = (name, ok, detail = "") => { results.push({ name, ok, detail }); console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " — " + detail : "")); };
const url = /http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/.exec(readFileSync(dshLog, "utf8"))[0];
const origin = new URL(url).origin;
const browser = await chromium.launch({ executablePath: chrome, chromiumSandbox: true });

async function newPage(viewport = { width: 1280, height: 860 }, colorScheme = "light") {
	const context = await browser.newContext({ viewport, colorScheme, isMobile: viewport.width < 600, hasTouch: viewport.width < 600 });
	const page = await context.newPage();
	await page.goto(url);
	await page.getByRole("textbox", { name: /Describe what you want/ }).or(page.getByRole("button", { name: "Continue" })).first().waitFor({ timeout: 15000 });
	const welcome = page.getByRole("button", { name: "Continue", exact: true });
	if (await welcome.isVisible()) await welcome.click();
	await page.getByRole("textbox", { name: /Describe what you want/ }).waitFor();
	return page;
}

async function openSettings(page) {
	if (!(await page.getByRole("button", { name: "Account menu" }).isVisible().catch(() => false))) await page.getByRole("button", { name: /Open sidebar|Expand sidebar|Menu/ }).first().click().catch(() => {});
	await page.getByRole("button", { name: "Account menu" }).click();
	await page.getByRole("menuitem", { name: "Settings" }).click();
	await page.getByRole("button", { name: "DSH Browser" }).click();
	await page.getByRole("heading", { name: "DSH Browser" }).waitFor({ timeout: 10000 });
	await page.waitForTimeout(1200);
}

const pages = new Set();
async function closeDockTab(page, tab) {
	const ok = await page.evaluate(async tab => (await fetch("/browser-automation/api/action", {
		method: "POST", headers: { "content-type": "application/json", "x-dsh-browser": "1" },
		body: JSON.stringify({ action: "close-dock-tab", tab })
	})).ok, tab);
	assert.ok(ok, "dock tab closed");
}

async function step(name, fn) {
	if (process.env.ONLY && !name.includes(process.env.ONLY)) return;
	console.log("Running " + name);
	try { await fn(); } catch (err) {
		record(name, false, String(err.message).split("\n").slice(0, 3).join(" "));
		let i = 0;
		const open = browser.contexts().flatMap((c) => c.pages());
		for (const p of open) await p.screenshot({ path: join(out, `fail-${name.slice(0, 20).replace(/\W+/g, "-")}-${i++}.png`) }).catch(() => {});
		// A failed scenario can leave dock tabs restored in the next context.
		const host = open.find(p => p.url().startsWith(origin + "/"));
		if (host && name.startsWith("browser dock")) {
			const tabs = await host.evaluate(async () => {
				const status = await (await fetch("/browser-automation/api/status")).json();
				return status.profiles.flatMap(profile => profile.tabs.map(tab => tab.tabId));
			}).catch(() => []);
			for (const tab of tabs) await closeDockTab(host, tab).catch(() => {});
		}
	}
	for (const c of browser.contexts()) await c.close().catch(() => {});
}

const mockEntries = () => readFileSync(mockLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
const siteState = async () => (await (await fetch(site + "/_state")).json());

async function sendPrompt(page, text) {
	await page.getByRole("button", { name: "New session" }).first().click().catch(() => {});
	const box = page.getByRole("textbox", { name: /Describe what you want/ });
	await box.click();
	await box.fill(text);
	await page.getByRole("button", { name: "Send message" }).click();
}

async function waitText(page, re, timeout = 60000) {
	await page.waitForFunction((src) => new RegExp(src).test(document.body.innerText), re.source, { timeout });
}

/** The browser profile a tab runs in. */
const profileOfTab = (page, id) => page.evaluate(async (id) => {
	const status = await (await fetch("/browser-automation/api/status")).json();
	return status.profiles.find((p) => p.tabs.some((t) => t.tabId === id))?.name ?? "";
}, id);
let personProfile = "";

await step("browser dock opens, pops out and returns the same page", async () => {
	const page = await newPage();
	page.setDefaultTimeout(12000);
	const openSidebar = page.getByRole("button", { name: "Open right sidebar" });
	const launcher = page.getByRole("button", { name: /^DSH Browser(?: Open a new browser tab)?$/ });
	await openSidebar.or(launcher).first().waitFor();
	if (await openSidebar.isVisible()) await openSidebar.click();
	const launch = () => page.getByRole("button", { name: /^DSH Browser(?: Open a new browser tab)?$/ }).click();
	await launch();
	const frame = () => page.frameLocator('iframe[title="DSH Browser"]:visible');
	const tabs = page.getByRole("tab").and(page.locator("[data-dockkit-tab]"));
	const address = () => frame().getByRole("textbox", { name: "Address bar" });
	await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=t_"]');
	await frame().locator("#strip[hidden]").waitFor({ state: "attached" });
	await address().fill(site);
	assert.equal(await address().inputValue(), site);
	await address().press("Enter");
	await tabs.filter({ hasText: /^Mock Jobs$/ }).waitFor();
	assert.equal(await tabs.count(), 1);
	await page.screenshot({ path: join(out, "docked.png") });
	const original = new URL(await page.locator('iframe[title="DSH Browser"]:visible').getAttribute("src"));
	const id = original.searchParams.get("tab");
	assert.match(id, /^t_[0-9a-f]+$/);
	personProfile = await profileOfTab(page, id);
	assert.match(personProfile, /^ws-/, "the first tab a person opens, before any agent used the browser, is in the workspace's profile");
	// The composer's commands no longer offer the browser a second time; the side panel's launcher does.
	const composer = page.getByRole("textbox", { name: /Describe what you want/ });
	await composer.fill("/");
	await page.getByText("Compact older conversation history").waitFor();
	assert.equal(await page.getByText(/^Open (?:remote browser|in side panel)$/).count(), 0);
	await composer.fill("");
	// Fill (on by default): the page takes the panel's size, so the picture shows it 1:1.
	const panel = await frame().locator("#page").evaluate(el => el.clientWidth + "x" + el.clientHeight);
	const [width, height] = panel.split("x").map(Number);
	const expected = { viewport: panel, width: Math.round(width * 1.5), height: Math.round(height * 1.5) };
	const sharp = await page.evaluate(async ({ tab, expected }) => {
		const status = await (await fetch("/browser-automation/api/status", { cache: "no-store" })).json();
		const profile = status.profiles.find(p => p.tabs.some(t => t.tabId === tab))?.name;
		if (!profile) throw new Error("Docked tab has no matching browser profile");
		const params = new URLSearchParams({ profile, tab, format: "webp", q: "86", scale: "1.5" });
		const url = "/browser-automation/api/frame?" + params;
		const end = Date.now() + 8000;
		let etag;
		let last;
		// The title can arrive before the first full paint. Require a stable
		// frame at the requested scale and a 304 for that exact image.
		do {
			const response = await fetch(url, {
				cache: "no-store", headers: etag ? { "if-none-match": etag } : {}
			});
			if (response.status === 304 && etag) return { ...last, status: response.status };
			const type = response.headers.get("content-type");
			if (response.status !== 200 || type !== "image/webp")
				throw new Error("Expected WebP frame, got HTTP " + response.status + " " + type);
			const image = await createImageBitmap(await response.blob());
			last = { viewport: response.headers.get("x-viewport"), width: image.width, height: image.height };
			image.close();
			const next = response.headers.get("etag");
			if (!next || next === etag) throw new Error("Missing or unchanged ETag on a 200 frame response");
			etag = last.viewport === expected.viewport && last.width === expected.width && last.height === expected.height ? next : undefined;
			await new Promise(resolve => setTimeout(resolve, 150));
		} while (Date.now() < end);
		throw new Error("No stable 1.5x WebP frame with HTTP 304 for " + expected.viewport + ", last frame " + JSON.stringify(last));
	}, { tab: id, expected });
	assert.deepEqual(sharp, { ...expected, status: 304 });
	await page.locator("[data-dockkit-add-tab]:visible").click();
	await launch();
	const secondFrame = await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=t_"]:not([src*="tab=' + id + '"])');
	const secondId = new URL(await secondFrame.getAttribute("src")).searchParams.get("tab");
	await tabs.filter({ hasText: /^New tab$/ }).waitFor();
	assert.equal(await tabs.count(), 2);
	for (const title of [/^Mock Jobs$/, /^New tab$/]) {
		const globe = tabs.filter({ hasText: title }).getByRole("img", { name: "Browser tab, agent inactive" });
		assert.equal(await globe.getAttribute("data-active"), "false");
	}
	assert.equal(await address().inputValue(), "");
	await tabs.filter({ hasText: /^Mock Jobs$/ }).click();
	await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=' + id + '"]');
	const windowButton = page.getByRole("button", { name: "Open separate window" });
	await windowButton.waitFor();
	assert.equal(await page.locator("[data-dbr-window-control] + [data-dockkit-strip-chrome]").count(), 1);
	assert.equal(await page.getByRole("button", { name: "New browser tab", exact: true }).count(), 0);
	const popOut = async () => {
		const opened = page.waitForEvent("popup");
		await windowButton.click();
		const popup = await opened;
		await popup.getByRole("button", { name: "Return to DSH side panel" }).waitFor();
		assert.equal(new URL(popup.url()).searchParams.get("tab"), id);
		assert.equal(await page.locator('iframe[title="DSH Browser"]:visible').count(), 0);
		return popup;
	};
	const popup = await popOut();
	await popup.getByRole("tab", { name: /New tab/ }).waitFor();
	assert.equal(await popup.getByRole("tab").count(), 2);
	await popup.close();
	await address().waitFor();
	assert.equal(await tabs.count(), 2, "closing the window returns both pages");
	assert.equal(new URL(await page.locator('iframe[title="DSH Browser"]:visible').getAttribute("src")).searchParams.get("tab"), id);
	const second = await popOut();
	await second.getByRole("tab", { name: /New tab/ }).getByRole("button", { name: "Close tab" }).click();
	const waitClosed = id => page.waitForFunction(async id => {
		const response = await fetch("/browser-automation/api/status", { cache: "no-store" });
		const status = await response.json();
		return status.ok && status.profiles.every(profile => profile.tabs.every(page => page.tabId !== id));
	}, id, { polling: 200, timeout: 10000 });
	await waitClosed(secondId);
	await tabs.filter({ hasText: /^New tab$/ }).waitFor({ state: "hidden" });
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByRole("textbox", { name: /Describe what you want/ }).waitFor();
	const returned = second.waitForEvent("close");
	await second.getByRole("button", { name: "Return to DSH side panel" }).click();
	await returned;
	await address().waitFor();
	const chip = tabs.filter({ hasText: /^Mock Jobs$/ });
	await chip.hover();
	await chip.locator("[data-dockkit-tab-close]").click();
	await waitClosed(id);
	await tabs.filter({ hasText: /^Mock Jobs$|^New tab$/ }).first().waitFor({ state: "hidden" });
	record("browser dock opens, pops out and returns the same page", true);
});

await step("browser dock surfaces a linked site popup and opens the phone viewer in a tab", async () => {
	const page = await newPage({ width: 390, height: 820 });
	page.setDefaultTimeout(12000);
	const openSidebar = page.getByRole("button", { name: "Open right sidebar" });
	const launcher = page.getByRole("button", { name: /^DSH Browser(?: Open a new browser tab)?$/ });
	await openSidebar.or(launcher).first().waitFor();
	if (await openSidebar.isVisible()) await openSidebar.click();
	await page.getByRole("button", { name: /^DSH Browser(?: Open a new browser tab)?$/ }).click();
	const dock = page.locator('iframe[title="DSH Browser"]:visible');
	const frame = () => page.frameLocator('iframe[title="DSH Browser"]:visible');
	const selected = async () => new URL(await dock.getAttribute("src")).searchParams.get("tab");
	await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=t_"]');
	const opener = await selected();
	const address = () => frame().getByRole("textbox", { name: "Address bar" });
	await address().fill(site + "/viewer-popup");
	await address().press("Enter");
	await frame().locator('#frame[src^="blob:"]').click();
	await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=t_"]:not([src*="tab=' + opener + '"])', { timeout: 10000 });
	const child = await selected();
	await page.waitForFunction(() => [...document.querySelectorAll('iframe[title="DSH Browser"]')].find((f) => f.offsetParent)?.contentDocument?.querySelector("#omni")?.value.endsWith("/popup-target"));
	await page.evaluate(() => {
		const open = window.open;
		window.open = function (...args) { window.testWindowFeatures = args[2] ?? null; return open.apply(this, args); };
	});
	const opened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Open in new tab", exact: true }).click();
	const popup = await opened;
	assert.equal(await page.evaluate(() => window.testWindowFeatures), null);
	assert.equal(new URL(popup.url()).searchParams.get("tab"), child);
	await popup.getByRole("tab", { name: /Help/ }).waitFor();
	await popup.close();
	await address().waitFor();
	assert.equal(await selected(), child);
	for (const tab of [opener, child]) await closeDockTab(page, tab);
	record("browser dock surfaces a linked site popup and opens the phone viewer in a tab", true);
});

await step("browser dock auto-opens for the first agent page and lists additional pages", async () => {
	const page = await newPage();
	const collapse = page.locator("[data-sidebar-right-toggle]");
	if (await collapse.isVisible()) await collapse.click();
	await sendPrompt(page, "SCENARIO:browserpages SITE:" + site);
	await waitText(page, /Finished browserpages\. Last result: Opened tab/);
	await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=t_"]', { timeout: 10000 });
	const tabs = page.getByRole("tab").and(page.locator("[data-dockkit-tab]"));
	for (const title of ["Mock Jobs", "New tab"]) await tabs.filter({ hasText: title }).waitFor();
	assert.deepEqual((await tabs.allTextContents()).filter(title => title !== "Start").sort(), ["Mock Jobs", "New tab"]);
	await page.frameLocator('iframe[title="DSH Browser"]:visible').locator("#strip[hidden]").waitFor({ state: "attached" });
	const agentTab = new URL(await page.locator('iframe[title="DSH Browser"]:visible').getAttribute("src")).searchParams.get("tab");
	assert.equal(await profileOfTab(page, agentTab), personProfile, "agents in the workspace use the profile the person's own tab opened");
	record("browser dock auto-opens for the first agent page and lists additional pages", true);
});

await step("an agent needs a login: the person signs in on the page in the side panel, and the agent goes on by itself", async () => {
	const page = await newPage();
	await sendPrompt(page, "SCENARIO:login SITE:" + site);
	await waitText(page, /Finished login\. Last result: Takeover requested/);
	const card = page.locator("[data-dbr-takeover]").first(), tab = await card.getAttribute("data-dbr-takeover");
	await page.screenshot({ path: join(out, "login-card.png") });
	assert.equal(await card.getByRole("button", { name: "Sign in", exact: true }).count(), 0, "one way to sign in: on the page");
	await card.getByRole("button", { name: "Open in side panel" }).click();
	await page.waitForSelector(`iframe[title="DSH Browser"][src*="${tab}"]`);
	const frame = page.frameLocator('iframe[title="DSH Browser"]:visible');
	await frame.locator("#frame").waitFor({ state: "visible", timeout: 15000 });
	await page.waitForTimeout(1500);
	const press = async (key) => { await page.keyboard.press(key); await page.waitForTimeout(250); };
	await frame.locator("#frame").click({ position: { x: 5, y: 5 } });
	await press("Tab"); await page.keyboard.type("synthetic"); await press("Tab"); await page.keyboard.type("not-a-real-password");
	await page.waitForTimeout(500);
	await page.screenshot({ path: join(out, "login-signing-in.png") });
	await press("Enter"); await page.waitForTimeout(1500);
	await page.screenshot({ path: join(out, "login-signed-in.png") });
	await frame.getByRole("button", { name: "Done" }).click();
	await page.waitForFunction(() => (document.body.innerText.match(/Finished login\./g) ?? []).length > 1, null, { timeout: 40000 });
	const run = mockEntries().filter((e) => e.scenario === "login");
	assert.match(run.at(-1).lastResult, /Signed in as synthetic/, "the agent saw the signed-in page");
	await page.screenshot({ path: join(out, "login-finished.png") });
	await page.close();
	record("an agent needs a login: the person signs in on the page in the side panel, and the agent goes on by itself", true);
});

await step("tabs past the edge of a phone's tab strip are a swipe away", async () => {
	const page = await newPage({ width: 390, height: 760 });
	page.setDefaultTimeout(12000);
	const opened = [], strip = page.locator("[data-dockkit-strip-tabs]"), tabs = page.locator("[data-dockkit-tab]");
	try {
		await page.getByRole("button", { name: "Open right sidebar" }).tap();
		await page.waitForTimeout(500);
		const more = page.getByRole("button", { name: "More tools" }); // DSH 0.4 keeps plugins' pages there
		if (await more.isVisible()) await more.tap();
		await page.getByRole("button", { name: /^DSH Browser/ }).last().tap();
		const src = await page.locator('iframe[title="DSH Browser"][src*="tab=t_"]').first().getAttribute("src");
		const params = new URL(src, origin).searchParams, session = params.get("session");
		opened.push(params.get("tab"));
		for (let i = 0; i < 4; i++) opened.push(await page.evaluate(async (session) => (await (await fetch("/browser-automation/api/action", { method: "POST", headers: { "content-type": "application/json", "x-dsh-browser": "1" }, body: JSON.stringify({ action: "new-tab", session }) })).json()).tabId, session));
		for (let i = 0; i < 40 && await tabs.count() < 5; i++) await page.waitForTimeout(250);
		assert.equal(await tabs.count(), 5);
		const cdp = await page.context().newCDPSession(page), box = await strip.boundingBox(), y = box.y + box.height / 2;
		const swipe = async (from, to) => {
			await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y }] });
			for (let i = 1; i <= 10; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from + (to - from) * i / 10, y }] }); await page.waitForTimeout(16); }
			await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
			await page.waitForTimeout(600);
		};
		const order = () => tabs.evaluateAll((els) => els.map((el) => el.getAttribute("data-dockkit-tab"))), before = await order();
		for (let i = 0; i < 3; i++) await swipe(box.x + box.width - 20, box.x + 20);
		assert.ok(await strip.evaluate((el) => el.scrollLeft >= el.scrollWidth - el.clientWidth - 2), "the strip scrolled to its end");
		assert.deepEqual(await order(), before, "no tab moved");
		await tabs.last().tap();
		await page.waitForTimeout(400);
		assert.equal(await tabs.last().getAttribute("aria-selected"), "true");
		await page.locator('iframe[title="DSH Browser"]:visible').waitFor();
		await page.screenshot({ path: join(out, "phone-strip.png") });
		for (let i = 0; i < 3; i++) await swipe(box.x + 20, box.x + box.width - 20);
		assert.ok(await strip.evaluate((el) => el.scrollLeft <= 2), "and back");
		await tabs.first().tap();
		await page.waitForTimeout(400);
		assert.equal(await tabs.first().getAttribute("aria-selected"), "true");
		// An iPhone with a field of the page in use can turn a touch into no click: the strip answers the finger itself, once.
		await page.evaluate(() => { window.pressed = 0; addEventListener("click", (event) => { if (!event.target.closest("[data-dockkit-strip]")) return; if (event.isTrusted) event.stopImmediatePropagation(); else window.pressed++; }, true); });
		const bar = page.frameLocator('iframe[title="DSH Browser"]:visible').locator("#omni");
		await bar.tap();
		assert.equal(await bar.evaluate((el) => document.activeElement === el), true);
		await tabs.nth(1).tap();
		await page.waitForTimeout(400);
		assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
		assert.equal(await page.evaluate(() => [...document.querySelectorAll('iframe[title="DSH Browser"]')].some((f) => f.contentDocument.activeElement?.id === "omni")), false, "the address bar is left");
		await page.locator("[data-dockkit-add-tab]").tap();
		for (let i = 0; i < 40 && await tabs.count() < 6; i++) await page.waitForTimeout(250);
		assert.equal(await tabs.count(), 6, "+ opens a tab");
		for (const id of await page.evaluate(() => [...document.querySelectorAll('iframe[title="DSH Browser"]')].map((f) => new URL(f.src).searchParams.get("tab")))) if (id && !opened.includes(id)) opened.push(id);
		await page.locator("[data-dockkit-strip-chrome] button").last().tap();
		await page.waitForTimeout(700);
		assert.equal(await strip.isVisible(), false, "the side panel closes");
		assert.equal(await page.evaluate(() => window.pressed), 3, "one press each");
		await page.getByRole("button", { name: "Open right sidebar" }).tap();
	} finally { for (const id of opened) await closeDockTab(page, id).catch(() => {}); }
	record("tabs past the edge of a phone's tab strip are a swipe away", true);
});

await step("on a phone the panel's keyboard comes up for a field and leaves it in sight", async () => {
	const page = await newPage({ width: 390, height: 760 });
	// Chromium has no on-screen keyboard here: DSH's page is told that one covers its lower 330 px while the panel has the focus.
	await page.evaluate(() => {
		const seen = new EventTarget();
		Object.assign(seen, { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 });
		Object.defineProperty(window, "visualViewport", { value: seen, configurable: true });
		window.phoneKeyboard = (up) => { seen.height = innerHeight - (up ? 330 : 0); seen.dispatchEvent(new Event("resize")); };
	});
	await sendPrompt(page, "SCENARIO:screenshot SITE:" + site + "/search?from=");
	await waitText(page, /Finished screenshot/);
	const panel = page.locator('iframe[title="DSH Browser"]:visible');
	// DSH opens the panel by itself, unless it was left closed.
	if (!(await panel.waitFor({ timeout: 4000 }).then(() => true, () => false))) await page.getByRole("button", { name: "Open right sidebar" }).click();
	const frame = panel.contentFrame();
	await frame.locator("#frame").waitFor({ timeout: 10000 });
	await page.waitForTimeout(1500);
	const bar = await frame.locator("#bar").evaluate((b) => [...b.children].filter((x) => x.tagName === "BUTTON" && x.offsetWidth).map((x) => Math.min(x.offsetWidth, x.offsetHeight)));
	assert.ok(bar.length >= 4 && bar.every((size) => size >= 40), "buttons for fingers: " + bar);
	const box = await frame.locator("#frame").boundingBox();
	let mode = "";
	for (let y = 20; y < 320 && !mode; y += 24) { // the first field from the top, wherever this page has it
		await page.touchscreen.tap(box.x + 60, box.y + y);
		await page.waitForTimeout(350);
		mode = await frame.locator("#kb").getAttribute("data-mode");
	}
	assert.ok(mode, "a tap in a field asked for its keyboard");
	await page.evaluate(() => window.phoneKeyboard(true));
	await frame.locator('#kbbtn[aria-label="Hide keyboard"]').waitFor({ timeout: 3000 });
	await page.waitForTimeout(400);
	await page.screenshot({ path: join(out, "phone-keyboard.png") });
	await frame.locator("#kbbtn").tap();
	await page.evaluate(() => window.phoneKeyboard(false));
	await frame.locator('#kbbtn[aria-label="Show keyboard"]').waitFor({ timeout: 3000 });
	await page.close();
	record("on a phone the panel's keyboard comes up for a field and leaves it in sight", true);
});

await step("browser dock opens for a live agent preview", async () => {
	const page = await newPage();
	await sendPrompt(page, "SCENARIO:preview SITE:" + site);
	await waitText(page, /Finished preview\. Last result: Opened a preview/);
	await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=t_"]', { timeout: 10000 });
	const frame = page.frameLocator('iframe[title="DSH Browser"]:visible');
	await frame.getByRole("textbox", { name: "Address bar" }).waitFor();
	assert.match(await frame.getByRole("textbox", { name: "Address bar" }).inputValue(), /^http:\/\/127\.0\.0\.1:/);
	assert.equal(await page.getByRole("button", { name: "Open in side panel" }).count(), 0, "the panel opened by itself: no card for it");
	const opened = page.waitForEvent("popup");
	await page.getByRole("button", { name: "Open separate window" }).click();
	const popup = await opened;
	const tab = new URL(popup.url()).searchParams.get("tab");
	await page.getByRole("button", { name: "New session" }).first().click();
	await page.getByRole("textbox", { name: /Describe what you want/ }).waitFor();
	await popup.getByRole("button", { name: "Return to DSH side panel" }).click();
	await page.waitForSelector('iframe[title="DSH Browser"][src*="tab=' + tab + '"]');
	record("browser dock opens for a live agent preview", true);
});

await step("resizing the panel while an agent looks at a screenshot leaves the page alone and says so", async () => {
	const page = await newPage();
	await sendPrompt(page, `SCENARIO:thinking SITE:${site}`);
	const frame = page.frameLocator('iframe[title="DSH Browser"]:visible'), note = frame.getByText("Page size is frozen while the agent uses it");
	await frame.locator("#frame").waitFor({ timeout: 15000 });
	await page.waitForTimeout(2500);
	const { width, height } = page.viewportSize();
	await page.setViewportSize({ width, height: Math.round(height * 0.6) });
	await note.waitFor({ timeout: 5000 });
	await page.screenshot({ path: join(out, "frozen.png") });
	await waitText(page, /Finished thinking\. Last result: Clicked at 5,5/);
	await note.waitFor({ state: "hidden", timeout: 8000 });
	await page.close();
	record("resizing the panel while an agent looks at a screenshot leaves the page alone and says so", true);
});

// --- Settings page ---------------------------------------------------------
await step("settings page renders natively (desktop light/dark, mobile)", async () => {
	async function checkTabSpacing(page, name) {
		const firstText = name === "Advanced"
			? page.getByText(/^Launch settings apply the next time/)
			: page.locator("#dbr-panel .dbr-groupTitle").first();
		await firstText.waitFor();
		const gap = await firstText.evaluate((text) =>
			text.getBoundingClientRect().top - document.querySelector(".dbr-tabbar").getBoundingClientRect().bottom);
		assert.ok(Math.abs(gap - 28) < 1, `${name} first text starts 28px below the tabs (got ${gap}px)`);
	}
	const page = await newPage();
	await openSettings(page);
	// Four tabs; the page opens on Overview: status and profiles, no settings form.
	for (const name of ["Overview", "Approvals", "Browser", "Advanced"]) assert.ok(await page.getByRole("tab", { name: new RegExp("^" + name) }).isVisible(), name + " tab");
	await page.getByRole("tab", { name: /^Overview/ }).click();
	await checkTabSpacing(page, "Overview");
	await page.screenshot({ path: join(out, "settings-desktop-light.png") });
	const text = await page.locator("body").innerText();
	assert.match(text, /DSH Browser · Chrome \d+|Not installed/);
	assert.match(text, /Install browser|Update browser/);
	assert.match(text, /Human takeover/);
	await page.locator("#dbr-access summary").click();
	assert.match(await page.locator("#dbr-access").innerText(), /Cloudflare markers/);
	const reset = page.waitForResponse(r => r.url().endsWith("/browser-automation/api/action") && r.request().postData()?.includes("reset-access-summary"));
	await page.getByRole("button", { name: "Reset counts" }).click();
	assert.ok((await reset).ok());
	await page.locator("#dbr-access summary").click();
	assert.ok(!/When agents need your approval|Word hints|Viewport width/.test(text), "other tabs' content stays out of Overview");
	assert.ok(!(await page.getByRole("button", { name: "Save" }).isVisible()), "no Save bar without settings or edits");
	// Each tab holds its own part.
	const tabs = { Approvals: [/When agents need your approval/, /How submissions are approved/, /Per-site rules/], Browser: [/Offer saved logins to agents/, /Allow fallback without Chrome/, /Which browser/, /Mark the tab each agent is working in/, /Screenshots and evidence/], Advanced: [/Viewport width/, /Timings/, /Word hints/] };
	for (const [name, expect] of Object.entries(tabs)) {
		await page.getByRole("tab", { name: new RegExp("^" + name) }).click();
		await checkTabSpacing(page, name);
		await page.waitForTimeout(400);
		await page.screenshot({ path: join(out, `settings-desktop-${name.toLowerCase()}.png`) });
		const body = await page.locator("body").innerText();
		for (const re of expect) assert.match(body, re, name + " tab shows " + re);
	}
	assert.ok(!(await page.getByRole("textbox", { name: "Remove and delete buttons" }).isVisible()), "word hints start folded");
	await page.getByRole("button", { name: "Dark" }).first().click().catch(() => {});
	await page.close();
	const dark = await newPage({ width: 1280, height: 860 }, "dark");
	await openSettings(dark);
	await dark.getByRole("tab", { name: /^Approvals/ }).click();
	await dark.waitForTimeout(400);
	await dark.screenshot({ path: join(out, "settings-desktop-dark.png") });
	await dark.close();
	const mobile = await newPage({ width: 390, height: 844 });
	await openSettings(mobile).catch(async () => { await mobile.screenshot({ path: join(out, "settings-mobile-nav-fail.png") }); throw new Error("could not open settings on mobile"); });
	for (const name of ["Overview", "Approvals", "Browser", "Advanced"]) {
		await mobile.getByRole("tab", { name: new RegExp("^" + name) }).click();
		await checkTabSpacing(mobile, name);
		await mobile.waitForTimeout(400);
		await mobile.screenshot({ path: join(out, `settings-mobile-${name.toLowerCase()}.png`), fullPage: true });
		const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
		assert.ok(overflow <= 1, `no horizontal page scroll on mobile (${name}), got ${overflow}`);
	}
	await mobile.close();
	record("settings page renders natively (desktop light/dark, mobile)", true);
});

await step("settings edits persist through native configForms", async () => {
	const page = await newPage();
	await openSettings(page);
	await page.getByRole("tab", { name: /^Browser/ }).click();
	assert.equal(await page.getByRole("switch", { name: "Reuse matching 0.62 workspace profiles", exact: true }).getAttribute("aria-checked"), "true");
	await page.getByLabel("Saved login file", { exact: true }).waitFor();
	for (const name of ["Allow fallback without Chrome’s sandbox", "Offer saved logins to agents", "Trust group-writable workspace roots"]) {
		const toggle = page.getByRole("switch", { name, exact: true });
		let warning = "";
		page.once("dialog", async dialog => { warning = dialog.message(); await dialog.dismiss(); });
		await toggle.click();
		assert.equal(await toggle.getAttribute("aria-checked"), "false");
		assert.ok(warning, "risk confirmation appears for " + name);
		assert.ok(!(await page.getByRole("tab", { name: /^Browser •/ }).isVisible()), "cancel keeps settings unchanged");
	}
	await page.getByRole("tab", { name: /^Advanced/ }).click();
	const field = page.getByLabel("Managed browser directory");
	if ((await field.inputValue()) !== sharedBrowsers) await field.fill(sharedBrowsers);
	const idle = page.getByLabel("Stop idle browser after (minutes)");
	const idleValue = (await idle.inputValue()) === "45" ? "46" : "45";
	await idle.fill(idleValue);
	const wait = page.getByLabel("Automatic verification wait (ms)");
	assert.equal(await wait.inputValue(), "5000", "verification wait defaults to five seconds");
	await wait.fill("0");
	// Switching tabs keeps the unsaved edits (one form stays mounted): the tab is marked,
	// and Save is offered on a tab without settings, with a note saying why.
	await page.getByRole("tab", { name: /^Overview/ }).click();
	assert.ok(await page.getByRole("tab", { name: /^Advanced •$/ }).isVisible(), "the tab with unsaved edits is marked");
	assert.match(await page.locator("body").innerText(), /unsaved changes on another tab/);
	await page.waitForTimeout(400);
	await page.screenshot({ path: join(out, "settings-unsaved-elsewhere.png") });
	await page.getByRole("button", { name: "Save" }).click();
	await page.waitForTimeout(1500);
	assert.ok(await page.getByRole("tab", { name: /^Advanced$/ }).isVisible(), "the mark clears once saved");
	assert.ok(!(await page.getByRole("button", { name: "Save" }).isVisible()), "the Save bar leaves a tab without settings once saved");
	assert.match(readFileSync(process.env.TEST_PROFILE_PATCH, "utf8"), new RegExp("idleStopMinutes: " + idleValue));
	await page.waitForTimeout(3000);
	const status = await page.evaluate(async () => (await (await fetch("/browser-automation/api/status")).json()));
	assert.equal(status.managed.installed, true, "managed browser found after saving browsersPath");
	const patch = readFileSync(process.env.TEST_PROFILE_PATCH, "utf8");
	assert.match(patch, /browsersPath/);
	assert.match(patch, /verificationWaitMs: 0\b/);
	await page.reload();
	await openSettings(page);
	await page.getByRole("tab", { name: /^Advanced/ }).click();
	assert.equal(await wait.inputValue(), "0", "zero wait persists after reloading the settings page");
	await page.getByRole("tab", { name: /^Overview/ }).click();
	await page.screenshot({ path: join(out, "settings-after-save.png") });
	assert.match(await page.locator("body").innerText(), /Installed/);
	if (status.managed.updateAvailable) assert.ok((await page.locator('section[aria-labelledby="dbr-status"]').innerText()).includes(status.managed.availableVersion));
	await page.close();
	record("settings edits persist through native configForms", true);
});

await step("sample checkout stays pending until a person decides", async () => {
	const page = await newPage({ width: 1360, height: 850 });
	const before = (await siteState()).submissions;
	await sendPrompt(page, "Open the sample checkout and ask me before sending the payment.");
	const reject = page.getByRole("button", { name: "Reject", exact: true }).first();
	await reject.waitFor();
	await page.getByRole("tab", { name: /Fieldnotes/ }).first().waitFor();
	await page.waitForTimeout(1100);
	assert.equal((await siteState()).submissions, before);
	await page.screenshot({ path: join(out, "checkout.png") });
	await reject.click();
	await waitText(page, /Finished checkout/);
	assert.equal((await siteState()).submissions, before);
	record("sample checkout stays pending until a person decides", true);
});

// --- Native approvals ------------------------------------------------------
let approvalButtons = null;
await step("consequential submit pauses for native approval; approve submits once", async () => {
	const page = await newPage();
	const before = (await siteState()).submissions;
	await sendPrompt(page, `SCENARIO:submit SITE:${site}`);
	await waitText(page, /Send payment|approval|Allow|Approve/i, 60000);
	await page.waitForTimeout(1500);
	await page.screenshot({ path: join(out, "approval-prompt.png") });
	const buttons = await page.getByRole("button").allInnerTexts();
	approvalButtons = buttons.filter((b) => /allow|approve|deny|reject|decline|yes|no/i.test(b));
	writeFileSync(join(out, "approval-buttons.json"), JSON.stringify(buttons, null, 1));
	assert.ok(approvalButtons.length >= 2, "approval buttons: " + approvalButtons.join("|"));
	assert.equal((await siteState()).submissions, before, "nothing submitted before approval");
	await page.getByRole("button", { name: /^(Allow|Approve|Allow once|Yes)/i }).first().click();
	await waitText(page, /Finished submit/, 60000);
	await page.screenshot({ path: join(out, "approval-done.png") });
	assert.equal((await siteState()).submissions, before + 1);
	const last = mockEntries().filter((e) => e.scenario === "submit").at(-1);
	assert.match(last.lastResult, /Clicked .*Send payment/);
	await page.close();
	record("consequential submit pauses for native approval; approve submits once", true, approvalButtons.join(" / "));
});

await step("rejected approval performs nothing", async () => {
	const page = await newPage();
	const before = (await siteState()).submissions;
	await sendPrompt(page, `SCENARIO:submit SITE:${site}`);
	await page.getByRole("button", { name: /^(Reject|Deny|Decline|No)/i }).first().waitFor({ timeout: 60000 });
	await page.getByRole("button", { name: /^(Reject|Deny|Decline|No)/i }).first().click();
	await waitText(page, /Finished submit/, 60000);
	const last = mockEntries().filter((e) => e.scenario === "submit").at(-1);
	assert.match(last.lastResult, /APPROVAL_REJECTED/);
	assert.equal((await siteState()).submissions, before);
	await page.close();
	record("rejected approval performs nothing", true);
});

await step("phone disconnect while approval is pending: host work waits, prompt survives reconnect", async () => {
	const page = await newPage({ width: 390, height: 844 });
	const before = (await siteState()).submissions;
	await sendPrompt(page, `SCENARIO:submit SITE:${site}`);
	await waitText(page, /Send payment|Allow|Approve/i, 60000);
	const right = page.getByRole("button", { name: "Open right sidebar", exact: true });
	if (await right.isVisible()) await right.click();
	const dockTab = page.getByRole("tab").and(page.locator("[data-dockkit-tab]")).filter({ hasText: /^(Busy|127\.0\.0\.1)$/ });
	await dockTab.click();
	await page.locator('iframe[title="DSH Browser"]:visible').waitFor();
	await page.context().close(); // the phone goes away
	await new Promise((r) => setTimeout(r, 4000));
	assert.equal((await siteState()).submissions, before, "no submission without an answer");
	const again = await newPage({ width: 390, height: 844 });
	await again.getByRole("button", { name: "Open sidebar" }).click().catch(() => {});
	await again.getByRole("treeitem", { name: /Waiting for approval/ }).first().click();
	await again.getByRole("button", { name: /^(Allow|Approve|Allow once|Yes)/i }).first().waitFor({ timeout: 30000 });
	await again.screenshot({ path: join(out, "approval-after-reconnect-mobile.png") });
	await again.getByRole("button", { name: /^(Allow|Approve|Allow once|Yes)/i }).first().click({ timeout: 6000 });
	await waitText(again, /Finished submit/, 60000);
	assert.equal((await siteState()).submissions, before + 1);
	await again.close();
	record("phone disconnect while approval is pending: host work waits, prompt survives reconnect", true);
});

// --- Images ------------------------------------------------------------------
await step("text-only model: screenshot saved, no image sent; vision model: image attached natively", async () => {
	const page = await newPage();
	await sendPrompt(page, `SCENARIO:screenshot SITE:${site}`);
	await waitText(page, /Finished screenshot/, 60000);
	const textRun = mockEntries().filter((e) => e.scenario === "screenshot");
	assert.ok(textRun.every((e) => e.images === 0), "no image parts sent to the text model");
	assert.match(textRun.at(-1).lastResult, /does not accept images/);
	await page.getByRole("button", { name: /Select model/ }).click();
	await page.getByRole("menuitem", { name: /^Model / }).click();
	await page.waitForTimeout(500);
	await page.screenshot({ path: join(out, "model-menu.png") });
	await page.getByRole("menuitem", { name: /mock-vision/ }).or(page.getByRole("menuitemradio", { name: /mock-vision/ })).or(page.getByRole("option", { name: /mock-vision/ })).first().click();
	await sendPrompt(page, `SCENARIO:screenshot SITE:${site} vision`);
	await waitText(page, /Finished screenshot/, 60000);
	await page.waitForTimeout(1000);
	await page.screenshot({ path: join(out, "vision-screenshot-result.png") });
	const visionRun = mockEntries().filter((e) => e.scenario === "screenshot" && e.model === "mock-vision");
	assert.ok(visionRun.some((e) => e.images > 0), "image part reached the vision model through native attachments");
	assert.ok(visionRun.at(-1).attached, "the result says the screenshot is attached:\n" + visionRun.at(-1).lastResult);
	await page.close();
	record("text-only model: screenshot saved, no image sent; vision model: image attached natively", true);
});

await step("older profiles offer opt-in approvals, cancellation keeps Ask", async () => {
	const profile = join(out, "..", "dsh-home/browser-automation/profiles/ws-demo-abcdef");
	mkdirSync(join(profile, "user-data"), { recursive: true, mode: 0o700 });
	writeFileSync(join(profile, "profile.json"), JSON.stringify({ name: "ws-demo-abcdef", label: "Workspace /demo" }));
	const page = await newPage();
	await openSettings(page);
	await page.getByText(/Older workspace profiles/).first().waitFor();
	await page.getByRole("tab", { name: /^Approvals/ }).click();
	const apply = page.getByRole("button", { name: "Apply 0.62 defaults" });
	const status = () => page.evaluate(async () => (await fetch("/browser-automation/api/status")).json());
	page.once("dialog", dialog => dialog.dismiss());
	await apply.click();
	assert.equal((await status()).rules.signIn.value, "ask");
	page.once("dialog", dialog => dialog.accept());
	await apply.click();
	await apply.waitFor({ state: "hidden" });
	const after = await status();
	for (const key of ["signIn", "step", "remove"]) assert.equal(after.rules[key].value, "allow");
	assert.equal(after.rules.submit.value, "ask");
	await page.close();
	record("older profiles offer opt-in approvals, cancellation keeps Ask", true);
});

writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} native UI scenarios passed`);
process.exit(failed ? 1 : 0);
