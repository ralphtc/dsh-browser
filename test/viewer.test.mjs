// The remote browser page against a stand-in API: what it shows when tabs change.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { VIEWER_HTML } from "../lib/viewer.js";
import { testChrome } from "./browser-paths.mjs";

// A 1x1 JPEG: the "picture" of a page with something on it.
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");

test("a new tab opened from the remote page is shown, even when a tab list asked for earlier arrives after it", async (t) => {
	const tabs = [{ tabId: "t1", url: "https://example.test/jobs", owner: "you" }];
	let slowStatus = 0;
	const server = createServer(async (req, res) => {
		const url = new URL(req.url, "http://x");
		if (url.pathname === "/viewer") { res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML); }
		if (url.pathname === "/api/status") {
			const snapshot = JSON.parse(JSON.stringify(tabs)); // the list as it was when asked
			if (slowStatus) await new Promise((r) => setTimeout(r, slowStatus));
			res.writeHead(200, { "content-type": "application/json" });
			return res.end(JSON.stringify({ ok: true, profiles: [{ name: "default", state: "running", tabs: snapshot }] }));
		}
		if (url.pathname === "/api/frame") { res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": "1", etag: '"' + url.searchParams.get("tab") + '"' }); return res.end(JPEG); }
		if (url.pathname === "/api/action") {
			let body = ""; for await (const c of req) body += c;
			const { action } = JSON.parse(body);
			res.writeHead(200, { "content-type": "application/json" });
			if (action === "new-tab") { tabs.push({ tabId: "t2", url: "about:blank", owner: "you" }); return res.end(JSON.stringify({ ok: true, tabId: "t2" })); }
			return res.end(JSON.stringify({ ok: true }));
		}
		res.writeHead(404); res.end();
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); server.close(); });
	const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
	await page.goto(`http://127.0.0.1:${server.address().port}/viewer`);
	await page.waitForFunction(() => !document.getElementById("frame").hidden && getComputedStyle(document.getElementById("frame")).display !== "none", null, { timeout: 5000 });
	// A tab list is on its way (slow link) when + is pressed; it answers after the tab exists.
	slowStatus = 1200;
	await page.waitForRequest((r) => r.url().includes("/api/status"));
	slowStatus = 0;
	await page.click("#newtab");
	await page.waitForTimeout(2000);
	const shown = await page.evaluate(() => ({
		selected: document.querySelector(".tab.sel")?.title,
		// What is on screen, not just the attribute: a display rule can override hidden.
		picture: getComputedStyle(document.getElementById("frame")).display !== "none",
		empty: getComputedStyle(document.getElementById("empty")).display === "none" ? "" : document.getElementById("empty").textContent,
		address: document.getElementById("omni").value,
	}));
	assert.equal(shown.selected, "about:blank", "the new tab stays selected");
	assert.equal(shown.picture, false, "the previous tab's picture is not shown");
	assert.match(shown.empty, /Search or enter an address/);
	assert.equal(shown.address, "");
});

test("the viewer marks active tabs and forwards a drag to the selected page", async (t) => {
	const tabs = [
		{ tabId: "t1", url: "https://jobs.example.test/a", owner: "session 37f58b", session: "s1", active: true },
		{ tabId: "t2", url: "https://jobs.example.test/b", owner: "session 37f58b", session: "s1", active: false },
		{ tabId: "t3", url: "https://jobs.example.test/c", owner: "you" },
	];
	const input = [];
	const server = createServer(async (req, res) => {
		const url = new URL(req.url, "http://x");
		if (url.pathname === "/viewer") { res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML); }
		if (url.pathname === "/api/status") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, profiles: [{ name: "default", state: "running", tabs }] })); }
		if (url.pathname === "/api/frame") { res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": "1" }); return res.end(JPEG); }
		if (url.pathname === "/api/action") {
			let raw = ""; for await (const chunk of req) raw += chunk;
			const body = JSON.parse(raw);
			if (body.action === "input") {
				assert.equal(body.tab, "t2");
				input.push(...body.inputs);
			}
		}
		res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true }));
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { await browser.close(); server.close(); });
	const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
	const base = `http://127.0.0.1:${server.address().port}/viewer`;
	await page.goto(base + "?tab=t1");
	await page.waitForSelector(".tab .b");
	await page.getByRole("tab").first().focus();
	await page.keyboard.press("ArrowRight");
	assert.equal(await page.getByRole("tab").nth(1).getAttribute("aria-selected"), "true");
	await page.keyboard.press("Home");
	assert.equal(await page.getByRole("tab").first().getAttribute("aria-selected"), "true");
	const dots = await page.$$eval(".tab .b", (els) => els.map((e) => e.className));
	assert.deepEqual(dots, ["b agent", "b idle", "b "]);
	const banner = async () => page.evaluate(() => getComputedStyle(document.getElementById("info")).display !== "none" ? document.getElementById("infotext").textContent : "");
	await page.waitForTimeout(300);
	assert.match(await banner(), /is using this tab/);
	await page.goto(base + "?tab=t2");
	await page.waitForSelector(".tab .b");
	await page.waitForTimeout(300);
	assert.equal(await banner(), "", "no banner on an idle agent tab");
	const frame = page.locator("#frame");
	await frame.waitFor({ state: "visible" });
	await frame.evaluate(img => { img.style.width = "200px"; img.style.height = "160px"; });
	await page.getByRole("button", { name: "View options" }).click();
	await page.getByRole("button", { name: "Zoom in" }).click();
	assert.equal((await frame.boundingBox()).width, 250);
	await page.getByRole("button", { name: "Zoom out" }).click();
	await page.getByRole("button", { name: "Zoom out" }).click();
	assert.equal((await frame.boundingBox()).width, 160);
	await page.getByRole("button", { name: "Reset zoom" }).click();
	await page.getByRole("button", { name: "View options" }).click();
	const box = await frame.boundingBox();
	assert.equal(box.width, 200);
	const released = page.waitForResponse(response => response.url().endsWith("/api/action") &&
		(response.request().postDataJSON().inputs ?? []).some(event => event.type === "up"));
	await page.mouse.move(box.x + 20, box.y + 20);
	await page.mouse.down();
	await page.mouse.move(box.x + 140, box.y + 100, { steps: 4 });
	await page.mouse.up();
	await released;
	const drag = input.filter(event => ["down", "up"].includes(event.type) || event.held);
	assert.equal(drag[0].type, "down");
	assert.ok(drag.some(event => event.type === "move" && event.x > drag[0].x));
	assert.equal(drag.at(-1).type, "up");
});

test("pop-out keeps its controls and isolates delayed input and frames by tab", { timeout: 15000 }, async (t) => {
	const tabs = ["t1", "t2"].map(tabId => ({ tabId, url: "https://example.test/" + tabId, session: "test", owner: "you" }));
	const input = [];
	const inputGate = Promise.withResolvers();
	const frameGate = Promise.withResolvers();
	const delayedFrame = Promise.withResolvers();
	let holdFrames = false;
	let statusPolls = 0;
	const server = createServer(async (req, res) => {
		const url = new URL(req.url, "http://localhost");
		const json = value => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
		if (url.pathname === "/") {
			res.writeHead(200, { "content-type": "text/html" });
			return res.end('<button onclick="window.open(\'/viewer?surface=popup&session=test&tab=t1\',\'test\',\'popup\')">Pop out</button>');
		}
		if (url.pathname === "/viewer") { res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML); }
		if (url.pathname === "/api/status") {
			statusPolls++;
			return json({ ok: true, defaultProfile: "default", profiles: [{ name: "default", state: "running", tabs }] });
		}
		if (url.pathname === "/api/frame") {
			if (holdFrames && url.searchParams.get("tab") === "t1") {
				delayedFrame.resolve();
				await frameGate.promise;
			}
			res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": "1" });
			return res.end(JPEG);
		}
		if (url.pathname === "/api/action") {
			let raw = ""; for await (const chunk of req) raw += chunk;
			const body = JSON.parse(raw);
			input.push(body);
			if (body.action === "input" && body.tab === "t1" && body.inputs.some(event => event.type === "click" || event.type === "down")) await inputGate.promise;
			return json({ ok: true });
		}
		res.writeHead(404); res.end();
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { inputGate.resolve(); frameGate.resolve(); await browser.close(); server.closeAllConnections(); server.close(); });
	const opener = await browser.newPage({ viewport: { width: 1000, height: 700 } });
	await opener.goto("http://127.0.0.1:" + server.address().port);
	const [page] = await Promise.all([opener.waitForEvent("popup"), opener.getByRole("button", { name: "Pop out" }).click()]);
	const close = page.getByRole("tab").first().getByRole("button", { name: "Close tab" });
	await close.evaluate(button => { window.pressedClose = button; });
	const button = await close.boundingBox();
	const nextStatus = page.waitForResponse(r => r.url().endsWith("/api/status"));
	await page.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
	await page.mouse.down();
	await (await nextStatus).finished();
	assert.equal(await close.evaluate(button => button === window.pressedClose), true);
	const closeResponse = page.waitForResponse(r => r.url().endsWith("/api/action") &&
		r.request().postDataJSON().action === "close-tab", { timeout: 2000 });
	await page.mouse.up();
	await closeResponse;
	assert.ok(statusPolls >= 2);
	assert.ok(input.some(body => body.action === "close-tab" && body.tab === "t1"));

	const frame = page.locator("#frame");
	await frame.waitFor({ state: "visible" });
	await frame.evaluate(el => { el.style.width = "200px"; el.style.height = "160px"; });
	const box = await frame.boundingBox();
	const clickRequest = page.waitForRequest(r => r.url().endsWith("/api/action") &&
		r.postDataJSON().inputs?.some(x => x.type !== "move"));
	await page.mouse.click(box.x + 30, box.y + 30);
	assert.deepEqual((await clickRequest).postDataJSON().inputs.map(event => event.type), ["click"]);
	await page.keyboard.press("Enter");
	holdFrames = true;
	await delayedFrame.promise;
	const newFrame = page.waitForResponse(r => new URL(r.url()).searchParams.get("tab") === "t2" && r.url().includes("/api/frame"), { timeout: 2000 });
	await page.getByRole("tab").nth(1).click();
	await newFrame;
	await frame.waitFor({ state: "visible" });
	const newBox = await frame.boundingBox();
	const secondClick = page.waitForRequest(r => r.url().endsWith("/api/action") &&
		r.postDataJSON().tab === "t2" && r.postDataJSON().inputs?.some(event => event.type === "click"));
	await page.mouse.click(newBox.x + 20, newBox.y + 20);
	await secondClick;
	const oldKey = page.waitForRequest(r => r.url().endsWith("/api/action") &&
		r.postDataJSON().inputs?.some(event => event.key === "Enter"));
	inputGate.resolve();
	frameGate.resolve();
	assert.equal((await oldKey).postDataJSON().tab, "t1");
});

async function openDock(t, initialFrame = "image") {
	const tab = { tabId: "t1", url: "https://example.test/form", navSeq: 1, owner: "you" };
	const fixture = { tab, inputs: [], frameTags: [], frame: initialFrame, frameSerial: 0 };
	const server = createServer(async (req, res) => {
		const sendJson = (data, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
		switch (new URL(req.url, "http://localhost").pathname) {
			case "/": res.writeHead(200, { "content-type": "text/html" }); return res.end('<iframe style="width:960px;height:660px" src="/viewer?surface=dock&session=test&tab=t1"></iframe>');
			case "/viewer": res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML);
			case "/api/status": return sendJson({ ok: true, profiles: [{ name: "default", tabs: [{ ...tab }] }] });
			case "/api/frame": {
				fixture.frameTags.push(req.headers["if-none-match"]);
				if (tab.dialog) return sendJson({ ok: true, dialog: tab.dialog });
				if (fixture.frame === "error") return sendJson({ ok: false, error: "The tab did not draw in time." }, 409);
				const corrupt = fixture.frame === "corrupt";
				res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": String(tab.navSeq), "x-viewport": "800x550", etag: corrupt ? '"corrupt"' : '"ok-' + (++fixture.frameSerial) + '"' });
				return res.end(corrupt ? "broken JPEG" : JPEG);
			}
			case "/api/action": {
				let raw = ""; for await (const chunk of req) raw += chunk;
				const { action, inputs = [] } = JSON.parse(raw);
				if (action === "resize") return sendJson({ ok: true }); // the window's size (Fill), its own message
				fixture.inputs.push(...inputs);
				if (inputs.some(input => input.type === "dialog")) delete tab.dialog;
				return (await fixture.action?.(inputs, sendJson)) ?? sendJson({ ok: true });
			}
			default: res.writeHead(404); return res.end();
		}
	});
	await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { server.closeAllConnections(); server.close(); await browser.close(); });
	const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
	await page.goto("http://127.0.0.1:" + server.address().port);
	const dock = page.frameLocator("iframe");
	return { page, dock, fixture, img: dock.locator("#frame"), warning: dock.locator("#stream-status") };
}

test("docked input requires a decoded, current frame and stays with its displayed navigation", { timeout: 12000 }, async t => {
	const { page, dock, fixture, img, warning } = await openDock(t, "corrupt");
	await warning.waitFor({ state: "visible" });
	assert.equal(await img.isVisible(), false);
	assert.ok(!fixture.frameTags.includes('"corrupt"'));
	fixture.frame = "image";
	await img.waitFor({ state: "visible" });
	await warning.waitFor({ state: "hidden" });
	const gate = Promise.withResolvers();
	t.after(() => gate.resolve());
	const received = Promise.withResolvers();
	fixture.action = async inputs => {
		if (inputs.some(input => input.type === "click")) { received.resolve(); await gate.promise; }
	};
	await img.click();
	await received.promise;
	await page.keyboard.press("Enter");
	fixture.tab.url = "https://example.test/other";
	fixture.tab.navSeq = 2;
	await dock.getByRole("textbox", { name: "Address bar" }).evaluate(el => {
		const deadline = performance.now() + 4000;
		return new Promise((resolve, reject) => {
			const timer = setInterval(() => {
				if (!el.value.endsWith("/other") && performance.now() < deadline) return;
				clearInterval(timer);
				if (el.value.endsWith("/other")) resolve(); else reject(new Error("The viewer did not learn the new page URL"));
			}, 20);
		});
	});
	gate.resolve();
	await delay(200);
	assert.ok(!fixture.inputs.some(input => input.type === "key"));
	assert.equal(fixture.inputs.find(input => input.type === "click").navSeq, 1);
	fixture.frame = "error";
	await warning.waitFor({ state: "visible" });
	assert.equal(await img.isVisible(), true);
	const clicks = fixture.inputs.filter(input => input.type === "click").length;
	await img.click();
	await delay(100);
	assert.equal(fixture.inputs.filter(input => input.type === "click").length, clicks);
});

test("a failed hover does not discard the following deliberate click", { timeout: 10000 }, async t => {
	const { page, fixture, img } = await openDock(t);
	const hover = Promise.withResolvers();
	const failHover = Promise.withResolvers();
	const click = Promise.withResolvers();
	t.after(() => failHover.resolve());
	fixture.action = async (inputs, json) => {
		if (inputs.every(input => input.type === "move")) {
			hover.resolve(); await failHover.promise;
			json({ ok: false, error: "Temporary hover failure" }, 502);
			return true;
		}
		if (inputs.some(input => input.type === "click")) click.resolve();
	};
	await img.waitFor({ state: "visible" });
	const box = await img.boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await hover.promise;
	await img.click();
	failHover.resolve();
	await click.promise;
});

test("page dialogs clear canceled text, preserve active typing and handle Escape locally", { timeout: 10000 }, async t => {
	const { page, dock, fixture } = await openDock(t);
	const answer = dock.getByRole("textbox", { name: "Answer" });
	fixture.tab.dialog = { id: 1, type: "prompt", message: "First prompt", defaultValue: "default" };
	await answer.waitFor({ state: "visible" });
	assert.equal(await answer.inputValue(), "default");
	await answer.fill("temporary text");
	await delay(1650);
	assert.equal(await answer.inputValue(), "temporary text", "status polling does not erase the active prompt");
	await page.keyboard.press("Escape");
	await answer.waitFor({ state: "hidden" });
	assert.deepEqual(fixture.inputs.find(input => input.type === "dialog"), { type: "dialog", dialogId: 1, accept: false });
	fixture.tab.dialog = { id: 2, type: "prompt", message: "Second prompt" };
	await answer.waitFor({ state: "visible" });
	assert.equal(await answer.inputValue(), "");
	await answer.fill("new text");
	await page.keyboard.press("Enter");
	await answer.waitFor({ state: "hidden" });
	assert.deepEqual(fixture.inputs.find(input => input.dialogId === 2), { type: "dialog", dialogId: 2, accept: true, promptText: "new text" });
	assert.ok(!fixture.inputs.some(input => input.type === "key"));
});

test("the viewer shows pushed pictures and confirms them, and sends real key presses, shortcuts and positioned two-way scrolling", async (t) => {
	const { encodeMessage, STREAM_TYPE } = await import("../lib/stream.js");
	const tabs = [{ tabId: "t1", url: "https://jobs.example.test/a", owner: "you", navSeq: 1 }];
	const acks = [], inputs = []; let frameRequests = 0, streams = 0, live = null;
	const server = createServer(async (req, res) => {
		const url = new URL(req.url, "http://x");
		if (url.pathname === "/viewer") { res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML); }
		if (url.pathname === "/api/status") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, profiles: [{ name: "default", state: "running", tabs }] })); }
		if (url.pathname === "/api/frame") { frameRequests++; res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": "1" }); return res.end(JPEG); }
		if (url.pathname === "/api/stream") {
			streams++; live = res;
			res.writeHead(200, { "content-type": STREAM_TYPE });
			res.write(encodeMessage({ type: "hello", stream: "s1", navSeq: 1 }));
			res.write(encodeMessage({ type: "frame", seq: 7, navSeq: 1, viewport: { width: 800, height: 600 }, title: "Live page" }, JPEG));
			return; // stays open
		}
		let raw = ""; for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw || "{}");
		if (url.pathname === "/api/stream-ack") acks.push(body);
		if (url.pathname === "/api/action" && body.action === "input") inputs.push(...body.inputs);
		res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true }));
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { live?.destroy(); await browser.close(); server.close(); });
	const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
	await page.goto(`http://127.0.0.1:${server.address().port}/viewer?tab=t1`);
	await page.waitForFunction(() => !document.getElementById("frame").hidden, null, { timeout: 5000 });
	await page.waitForTimeout(500);
	assert.equal(streams, 1);
	assert.equal(frameRequests, 0, "no request per picture while the stream runs");
	assert.deepEqual(acks, [{ stream: "s1", seq: 7 }], "the shown picture is confirmed");
	const box = await page.locator("#frame").boundingBox();
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
	await page.keyboard.press("x");
	await page.keyboard.press("Control+Enter");
	await page.keyboard.press("Control+Shift+ArrowLeft");
	await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.75);
	await page.keyboard.down("Shift"); await page.mouse.wheel(0, 100); await page.keyboard.up("Shift");
	await page.waitForTimeout(600);
	const keys = inputs.filter((i) => i.type === "key").map((i) => i.key);
	assert.deepEqual(keys, ["x", "Control+Enter", "Control+Shift+ArrowLeft"], "a letter is a key press, shortcuts keep their modifiers");
	assert.ok(!inputs.some((i) => i.type === "text"), "no inserted text for a key that has one");
	const wheel = inputs.find((i) => i.type === "wheel");
	assert.equal(wheel.deltaY, 0); assert.equal(wheel.deltaX, 100, "Shift+wheel scrolls sideways");
	assert.ok(Math.abs(wheel.x - 0.25) < 0.02 && Math.abs(wheel.y - 0.75) < 0.02, "the wheel carries where the pointer is");
});

test("a stream that cannot open just now is tried again; a browser that has none is asked for single pictures", async (t) => {
	const { encodeMessage, STREAM_TYPE } = await import("../lib/stream.js");
	const errors = { busy: ["BACKEND_ERROR"], window: ["UNSUPPORTED"] }, streams = { busy: 0, window: 0 }, frames = { busy: 0, window: 0 }, open = [];
	const server = createServer((req, res) => {
		const url = new URL(req.url, "http://x"), tab = url.searchParams.get("tab");
		if (url.pathname === "/viewer") { res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML); }
		if (url.pathname === "/api/status") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, profiles: [{ name: "default", state: "running", tabs: Object.keys(errors).map((tabId) => ({ tabId, url: "https://example.test/", owner: "you", navSeq: 1 })) }] })); }
		if (url.pathname === "/api/frame") { frames[tab]++; res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": "1" }); return res.end(JPEG); }
		if (url.pathname === "/api/stream") {
			streams[tab]++;
			const code = errors[tab].shift();
			if (code) { res.writeHead(409, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: false, code, error: "no" })); }
			open.push(res); res.writeHead(200, { "content-type": STREAM_TYPE });
			res.write(encodeMessage({ type: "hello", stream: "s1", navSeq: 1 }));
			return res.write(encodeMessage({ type: "frame", seq: 1, navSeq: 1, viewport: { width: 800, height: 600 }, title: "T" }, JPEG));
		}
		res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true }));
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { for (const res of open) res.destroy(); await browser.close(); server.close(); });
	for (const tab of Object.keys(errors)) {
		const page = await browser.newPage();
		await page.goto(`http://127.0.0.1:${server.address().port}/viewer?tab=${tab}`);
		await page.waitForFunction(() => !document.getElementById("frame").hidden, null, { timeout: 5000 });
		await page.waitForTimeout(1200);
	}
	assert.deepEqual([streams, frames.busy, frames.window > 0], [{ busy: 2, window: 1 }, 0, true]);
});

test("Fill recovers a cropped live surface in a tall pane without stretching it or offsetting clicks", { timeout: 20000 }, async (t) => {
	const { encodeMessage, STREAM_TYPE } = await import("../lib/stream.js");
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	const page = await browser.newPage({ viewport: { width: 900, height: 1030 } });
	const picture = async (width, height) => Buffer.from(await page.evaluate(([w, h]) => {
		const c = document.createElement("canvas");
		c.width = w; c.height = h;
		return c.toDataURL("image/jpeg").split(",")[1];
	}, [width, height]), "base64");
	const crop = await picture(1280, 714);
	const tabs = [{ tabId: "t1", url: "https://fixture.test/", navSeq: 1, owner: "you" }];
	let live, full, viewport, clicks = [], stills = 0;
	const server = createServer(async (req, res) => {
		const url = new URL(req.url, "http://x");
		if (url.pathname === "/viewer") { res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML); }
		if (url.pathname === "/api/stream") {
			live = res;
			res.writeHead(200, { "content-type": STREAM_TYPE });
			res.write(encodeMessage({ type: "hello", stream: "s1", navSeq: 1 }));
			return;
		}
		if (url.pathname === "/api/frame") {
			stills++;
			res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": "1", "x-viewport": viewport.width + "x" + viewport.height });
			return res.end(full);
		}
		let raw = ""; for await (const chunk of req) raw += chunk;
		const body = JSON.parse(raw || "{}");
		if (url.pathname === "/api/stream-ack" && body.seq === 1) {
			live.write(encodeMessage({ type: "frame", seq: 2, navSeq: 1, viewport }, full));
		}
		if (body.action === "input") clicks.push(...body.inputs.filter((i) => i.type === "click"));
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ ok: true, defaultProfile: "default", profiles: [{ name: "default", state: "running", tabs }] }));
	});
	await new Promise((r) => server.listen(0, "127.0.0.1", r));
	t.after(async () => { server.closeAllConnections(); server.close(); await browser.close(); });
	await page.goto("http://127.0.0.1:" + server.address().port + "/viewer?tab=t1");
	for (let i = 0; !live && i < 50; i++) await delay(50);
	const pane = await page.locator("#page").boundingBox();
	viewport = { width: 1280, height: Math.round(1280 * pane.height / pane.width) };
	full = await picture(viewport.width, viewport.height);
	live.write(encodeMessage({ type: "frame", seq: 1, navSeq: 1, viewport }, crop));
	await page.waitForFunction((h) => document.querySelector("#frame").naturalHeight === h, viewport.height, { timeout: 5000 });
	await delay(500);
	assert.equal(stills, 0, "one stale frame during resize keeps the stream");
	live.write(encodeMessage({ type: "frame", seq: 3, navSeq: 1, viewport }, crop));
	for (let i = 0; !stills && i < 60; i++) await delay(40);
	assert.ok(stills > 0, "a persistent crop triggers a fresh full picture");
	await page.waitForFunction((h) => {
		const img = document.querySelector("#frame");
		return img.naturalHeight === h && !img.hasAttribute("data-stale");
	}, viewport.height, { timeout: 4000 });
	const box = await page.locator("#frame").boundingBox();
	assert.ok(Math.abs(box.height - pane.height) < 2 && Math.abs(box.width - pane.width) < 2, JSON.stringify({ box, pane }));
	await page.mouse.click(pane.x + pane.width * 0.25, pane.y + pane.height * 0.9);
	for (let i = 0; !clicks.length && i < 40; i++) await delay(50);
	assert.equal(clicks.length, 1);
	assert.ok(Math.abs(clicks[0].x - 0.25) < 0.01 && Math.abs(clicks[0].y - 0.9) < 0.01);
});

test("short view menu scrolls and Escape does not stop a loading page",async t=>{
	const {page,dock,fixture,img}=await openDock(t);
	await img.waitFor();
	await page.emulateMedia({reducedMotion:"reduce"});
	await page.locator("iframe").evaluate(el=>{el.style.height="196px";el.style.width="350px"});
	fixture.tab.loading=true;
	const trigger=dock.locator("#viewbtn"), options=dock.locator("#view-options");
	await trigger.click({timeout:3000});
	assert.ok(await options.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight && getComputedStyle(el).animationName==="none"));
	await page.keyboard.press("Escape");
	assert.ok(await options.isHidden());
	assert.ok(await trigger.evaluate(el=>el===document.activeElement));
	assert.ok(!fixture.inputs.some(i=>i.type==="stop"));
});
