// The remote browser page's own browser parts, against a stand-in API: the tab strip's titles and icons, the lock,
// loading and stop, a browser's shortcuts, the find bar, the right-click menu, a page asking for a file, downloads
// and address bar suggestions.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { VIEWER_HTML } from "../lib/viewer.js";
import { testChrome } from "./browser-paths.mjs";

const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

async function openViewer(t, { tabs, downloads = [], phone = false } = {}) {
	const fixture = {
		tabs: tabs ?? [
			{ tabId: "t1", url: "https://shop.example.test/cart?x=1", title: "Cart", icon: "aaaaaaaaaaaaaaaa", navSeq: 1, owner: "you" },
			{ tabId: "t2", url: "http://news.example.test/today", title: "News", navSeq: 1, owner: "you", loading: true, progress: 0.3 },
		],
		downloads, actions: [], uploads: [], suggest: [], reads: [],
		reply: null, // (body) => answer for /api/action, or undefined for { ok: true }
	};
	const server = createServer(async (req, res) => {
		const url = new URL(req.url, "http://localhost");
		fixture.reads.push(url);
		const sendJson = (data, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
		switch (url.pathname) {
			case "/dock": res.writeHead(200, { "content-type": "text/html" }); return res.end('<iframe style="display:none" src="/viewer?tab=t1&surface=dock"></iframe>');
			case "/viewer": res.writeHead(200, { "content-type": "text/html" }); return res.end(VIEWER_HTML);
			case "/api/status": return sendJson({ ok: true, defaultProfile: "default", downloads: fixture.downloads, profiles: [{ name: "default", state: "running", tabs: fixture.tabs }] });
			case "/api/frame": res.writeHead(200, { "content-type": "image/jpeg", "x-browser-nav": "1", "x-viewport": "800x550", etag: '"' + url.searchParams.get("tab") + '"' }); return res.end(JPEG);
			case "/api/icon": res.writeHead(200, { "content-type": "image/png" }); return res.end(PNG);
			case "/api/suggest": return sendJson({ ok: true, items: fixture.suggest });
			case "/api/upload": {
				const chunks = []; for await (const c of req) chunks.push(c);
				fixture.uploads.push({ name: url.searchParams.get("name"), tab: url.searchParams.get("tab"), type: req.headers["content-type"], header: req.headers["x-dsh-browser"], body: Buffer.concat(chunks).toString() });
				return sendJson({ ok: true, file: "u_" + fixture.uploads.length });
			}
			case "/api/action": {
				let raw = ""; for await (const c of req) raw += c;
				const body = JSON.parse(raw);
				if (body.action !== "resize") fixture.actions.push(body);
				return sendJson({ ok: true, ...(fixture.reply?.(body) ?? {}) });
			}
			default: res.writeHead(404); return res.end();
		}
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(async () => { server.closeAllConnections(); server.close(); await browser.close(); });
	const page = await browser.newPage(phone ? { viewport: { width: 412, height: 800 }, hasTouch: true, isMobile: true } : { viewport: { width: 1100, height: 700 } });
	await page.goto("http://127.0.0.1:" + server.address().port + "/viewer?tab=t1");
	await page.locator("#frame").waitFor({ state: "visible" });
	const lastAction = (test) => fixture.actions.findLast(test);
	const waitAction = async (test, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const a = lastAction(test); if (a) return a; await page.waitForTimeout(40); } return null; };
	const inputOf = (type) => (a) => a.action === "input" && a.inputs?.some((i) => i.type === type);
	return { page, fixture, waitAction, inputOf };
}

test("the tab strip shows each tab's title and site icon (a spinner while loading); the address bar shows a lock or Not secure; reload stops a loading page", { timeout: 30000 }, async (t) => {
	const { page, waitAction, inputOf } = await openViewer(t);
	const tabs = page.getByRole("tab");
	assert.deepEqual(await tabs.allTextContents(), ["Cart×", "News×"]);
	assert.match(await tabs.nth(0).locator(".ic img").getAttribute("src"), /api\/icon\?k=aaaaaaaaaaaaaaaa$/);
	assert.equal(await tabs.nth(1).locator(".ic .spin").count(), 1, "a loading tab spins");
	assert.equal(await page.locator("#lock").getAttribute("title"), "Connection is secure");
	assert.deepEqual(await page.locator("#omnifmt span").allTextContents(), ["shop.example.test", "/cart?x=1"], "the site in full, the rest quieter");
	assert.equal(await page.locator("#omni").inputValue(), "https://shop.example.test/cart?x=1", "editing shows the whole address");
	assert.equal(await page.getByRole("button", { name: "Reload" }).count(), 1);
	await tabs.nth(1).click();
	await page.getByRole("button", { name: "Stop loading" }).waitFor();
	assert.equal((await page.locator("#lock").textContent()).trim(), "Not secure");
	assert.equal(await page.locator("#progress.on").count(), 1, "the progress bar shows");
	await page.getByRole("button", { name: "Stop loading" }).click();
	assert.ok(await waitAction(inputOf("stop")), "stop goes to the page");
});

test("the loading bar never slides back: a load shown as the last one ends, or one that is less far, begins from the left", { timeout: 30000 }, async (t) => {
	const tab = (id, more) => ({ tabId: id, url: "https://" + id + ".example.test/", title: id, navSeq: 1, owner: "you", ...more });
	const { page } = await openViewer(t, { tabs: [tab("t1"), tab("far", { loading: true, progress: 0.8 }), tab("near", { loading: true, progress: 0.1 })] });
	// Every frame's width in percent while the bar is visible.
	await page.evaluate(() => {
		const bar = document.getElementById("progress"), fill = bar.firstElementChild; window.seen = [];
		const frame = () => { if (bar.classList.contains("on")) window.seen.push(fill.getBoundingClientRect().width / bar.clientWidth * 100); requestAnimationFrame(frame); };
		frame();
	});
	const open = (n) => page.evaluate((k) => document.querySelectorAll('[role="tab"]')[k].click(), n);
	const width = (low, high) => page.waitForFunction(([a, b]) => { const w = window.seen.at(-1); return w > a && w < b; }, [low, high], { timeout: 5000 });
	const slidBack = () => page.evaluate(() => { const s = window.seen.splice(0); return s.filter((w, i) => i && w > 12 && w < s[i - 1] - 0.5).map(Math.round); });
	await open(1); await width(79, 81);
	await open(2); await width(9, 11);
	assert.deepEqual(await slidBack(), [], "from a tab at 80% to one at 10%");
	await open(1); await width(79, 81);
	await open(0); await width(90, 101); // the finished bar is still closing
	await open(2); await width(9, 11);
	assert.deepEqual(await slidBack(), [], "from a finished load to a new one");
});

test("a browser's shortcuts: F5 and Ctrl+R reload, Alt+arrows go back and forward, Ctrl+L goes to the address bar, Ctrl+= zooms the page", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction, inputOf } = await openViewer(t);
	await page.locator("#frame").click({ position: { x: 5, y: 5 } });
	const count = (type) => fixture.actions.flatMap((a) => a.inputs ?? []).filter((i) => i.type === type).length;
	await page.keyboard.press("F5");
	await page.keyboard.press("Control+r");
	await page.waitForTimeout(300);
	assert.equal(count("reload"), 2);
	await page.keyboard.press("Alt+ArrowLeft");
	assert.ok(await waitAction(inputOf("back")));
	await page.keyboard.press("Alt+ArrowRight");
	assert.ok(await waitAction(inputOf("forward")));
	assert.ok(!fixture.actions.some((a) => a.inputs?.some((i) => i.type === "key" && /F5|Control\+r|Alt\+Arrow/.test(i.key))), "none of them went to the page as keys");
	await page.keyboard.press("Control+l");
	assert.equal(await page.evaluate(() => document.activeElement.id), "omni");
	await page.keyboard.press("Escape");
	await page.locator("#frame").click({ position: { x: 5, y: 5 } });
	await page.keyboard.press("Control+=");
	assert.equal(await page.locator("#pzreset").textContent(), "110%");
});

test("Ctrl+F: the page first; a page without its own find gets the find bar, which counts and steps through matches", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction } = await openViewer(t);
	let prevented = true, index = 0;
	fixture.reply = (b) => {
		if (b.action === "input" && b.inputs?.[0]?.report) return { report: { prevented } };
		if (b.action === "find") { if (!b.query) return { count: 0, index: -1 }; index = b.step === 0 ? 0 : (index + b.step + 3) % 3; return { count: 3, index }; }
	};
	await page.locator("#frame").click({ position: { x: 5, y: 5 } });
	await page.keyboard.press("Control+f");
	await waitAction((a) => a.inputs?.some((i) => i.key === "Control+f" && i.report));
	await page.waitForTimeout(200);
	assert.equal(await page.locator("#findbar").isVisible(), false, "the site took Ctrl+F for its own find");
	prevented = false;
	await page.keyboard.press("Control+f");
	await page.locator("#findbar").waitFor();
	await page.keyboard.type("apple");
	await page.locator("#findcount", { hasText: "1/3" }).waitFor();
	await page.keyboard.press("Enter");
	await page.locator("#findcount", { hasText: "2/3" }).waitFor();
	await page.keyboard.press("Shift+Enter");
	await page.locator("#findcount", { hasText: "1/3" }).waitFor();
	await page.keyboard.press("Escape");
	await page.locator("#findbar").waitFor({ state: "hidden" });
	assert.ok(await waitAction((a) => a.action === "find" && a.query === ""), "closing clears the marks");
});

test("a right-click shows a browser's menu only where the page has none; its items act on the link", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction } = await openViewer(t);
	let report = { prevented: true };
	fixture.reply = (b) => b.action === "input" && b.inputs?.[0]?.report ? { report } : undefined;
	const frame = page.locator("#frame");
	await frame.click({ button: "right", position: { x: 40, y: 40 } });
	await waitAction((a) => a.inputs?.some((i) => i.button === "right" && i.report));
	await page.waitForTimeout(200);
	assert.equal(await page.getByRole("menu").isVisible(), false, "the page's own menu");
	report = { prevented: false, link: "https://example.test/help" };
	await frame.click({ button: "right", position: { x: 40, y: 40 } });
	await page.getByRole("menu").waitFor();
	assert.deepEqual(await page.getByRole("menuitem").allTextContents(), ["Open link in new tab", "Copy link address", "Back", "Forward", "Reload"]);
	await page.getByRole("menuitem", { name: "Open link in new tab" }).click();
	const opened = await waitAction((a) => a.action === "new-tab");
	assert.equal(opened.url, "https://example.test/help");
	assert.equal(await page.getByRole("menu").isVisible(), false);
	report = { prevented: false, editable: true, selection: true };
	await frame.click({ button: "right", position: { x: 40, y: 40 } });
	await page.getByRole("menu").waitFor();
	assert.deepEqual(await page.getByRole("menuitem").allTextContents(), ["Cut", "Copy", "Paste", "Select all", "Back", "Forward", "Reload"]);
	await page.keyboard.press("Escape");
	await page.getByRole("menu").waitFor({ state: "hidden" });
});

test("a page asking for a file shows a bar; the file chosen on this device is sent and handed to the page, or the request cancelled", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction } = await openViewer(t);
	fixture.tabs[0].chooser = { id: 7, multiple: false, accept: ".txt" };
	await page.locator("#chooserbar").waitFor();
	assert.equal(await page.locator("#choosertext").textContent(), "This page asks for a file.");
	assert.equal(await page.locator("#chooserfile").getAttribute("accept"), ".txt");
	await page.locator("#chooserfile").setInputFiles({ name: "résumé.txt", mimeType: "text/plain", buffer: Buffer.from("hello file") });
	const chosen = await waitAction((a) => a.action === "choose-files");
	assert.deepEqual([chosen.tab, chosen.chooser, chosen.files], ["t1", 7, ["u_1"]]);
	assert.deepEqual(fixture.uploads, [{ name: "résumé.txt", tab: "t1", type: "application/octet-stream", header: "1", body: "hello file" }]);
	fixture.tabs[0].chooser = { id: 8, multiple: true, accept: "" };
	await page.getByRole("button", { name: "Choose files…" }).waitFor();
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	const cancelled = await waitAction((a) => a.action === "choose-files" && a.chooser === 8);
	assert.deepEqual(cancelled.files, []);
});

test("downloads: a button with the list; a finished file can be saved on this device", { timeout: 30000 }, async (t) => {
	const { page, fixture } = await openViewer(t);
	assert.equal(await page.locator("#dlbtn").isVisible(), false, "no downloads, no button");
	fixture.downloads = [{ id: "d_2", fileName: "big.zip", state: "started" }, { id: "d_1", fileName: "report.pdf", state: "saved", size: 2048 }];
	await page.getByRole("button", { name: "Downloads" }).waitFor();
	await page.getByRole("button", { name: "Downloads" }).click();
	const panel = page.getByRole("group", { name: "Downloads" });
	await panel.waitFor();
	assert.deepEqual(await panel.locator(".n").allTextContents(), ["big.zip", "report.pdf"]);
	assert.equal(await panel.locator(".m").first().textContent(), "Downloading…");
	const save = panel.getByRole("link", { name: "Save to this device" });
	assert.equal(await save.count(), 1, "only a saved file");
	assert.match(await save.getAttribute("href"), /api\/download\?id=d_1$/);
	assert.equal(await save.getAttribute("download"), "report.pdf");
});

test("address bar suggestions: open tabs and visited pages; arrows pick one, Enter opens it", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction } = await openViewer(t);
	fixture.suggest = [{ kind: "tab", url: "http://news.example.test/today", title: "News", tabId: "t2" }, { kind: "history", url: "https://example.test/jobs", title: "Jobs board" }];
	const omni = page.getByRole("textbox", { name: "Address bar" });
	await omni.click();
	await omni.fill("ne");
	const rows = page.getByRole("option");
	await rows.nth(2).waitFor();
	assert.deepEqual(await rows.allTextContents(), ["neGoogle search", "Newsnews.example.test/todaySwitch to this tab", "Jobs boardexample.test/jobs"]);
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("Enter");
	await page.locator(".tab.sel", { hasText: "News" }).waitFor();
	assert.equal(fixture.actions.some((a) => a.action === "navigate"), false, "an open tab is switched to, not opened again");
	await omni.click();
	await omni.fill("jobs");
	await rows.nth(2).waitFor();
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("Enter");
	const go = await waitAction((a) => a.action === "navigate");
	assert.equal(go.url, "https://example.test/jobs");
});

test("a click on a dropdown shows the remote page's own list at the field; a date field gets this device's picker", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction } = await openViewer(t);
	let picker = { id: 4, kind: "select", rect: { x: 10, y: 10, width: 200, height: 30 }, index: 0, options: [{ label: "apple", group: "", disabled: false }, { label: "orange", group: "Citrus", disabled: false }, { label: "lemon", group: "Citrus", disabled: true }] };
	fixture.reply = (b) => b.action === "input" && b.inputs?.some((i) => i.type === "click") ? { picker } : undefined;
	await page.locator("#frame").click({ position: { x: 30, y: 20 } });
	const list = page.getByRole("listbox", { name: "Options" });
	await list.waitFor();
	assert.deepEqual(await list.getByRole("option").allTextContents(), ["apple", "orange", "lemon"]);
	assert.equal(await list.locator(".g").textContent(), "Citrus", "the option group's label");
	const box = await list.boundingBox(), img = await page.locator("#frame").boundingBox();
	assert.ok(box.y > img.y + 20 && box.width >= 120, "under the field: " + JSON.stringify(box));
	await page.keyboard.press("ArrowDown");
	await page.keyboard.press("ArrowDown"); // lemon is disabled: stays on orange
	await page.keyboard.press("Enter");
	const chosen = await waitAction((a) => a.action === "pick");
	assert.deepEqual([chosen.id, chosen.index], [4, 1]);
	await list.waitFor({ state: "hidden" });
	picker = { id: 5, kind: "date", rect: { x: 10, y: 60, width: 200, height: 30 }, value: "2026-01-02", min: "2026-01-01", max: "", step: "" };
	await page.locator("#frame").click({ position: { x: 30, y: 70 } });
	const field = page.locator("#pickinput");
	await field.waitFor({ state: "attached" });
	await page.waitForFunction(() => !document.getElementById("pickinput").hidden);
	assert.deepEqual([await field.getAttribute("type"), await field.inputValue(), await field.getAttribute("min")], ["date", "2026-01-02", "2026-01-01"]);
	await field.fill("2026-12-25");
	const dated = await waitAction((a) => a.action === "pick" && a.id === 5);
	assert.equal(dated.value, "2026-12-25");
});

test("hovering shows the page's cursor, a link's address in the corner and the element's tooltip; leaving clears them", { timeout: 30000 }, async (t) => {
	const { page, fixture } = await openViewer(t);
	fixture.reply = (b) => b.inputs?.[0]?.type === "move" ? { hover: { cursor: "pointer", link: "https://example.test/jobs/42", title: "Open the job" } } : undefined;
	const img = page.locator("#frame");
	const box = await img.boundingBox();
	await page.mouse.move(box.x + 50, box.y + 50);
	await page.locator("#linkhint").waitFor();
	assert.equal(await page.locator("#linkhint").textContent(), "example.test/jobs/42");
	assert.equal(await img.evaluate((i) => getComputedStyle(i).cursor), "pointer");
	assert.equal(await img.getAttribute("title"), "Open the job");
	await page.mouse.move(box.x + 30, box.y + box.height - 10); // over the corner: the address moves out of the way
	await page.waitForFunction(() => document.getElementById("linkhint").classList.contains("right"));
	await page.mouse.move(5, 5); // off the page
	await page.locator("#linkhint").waitFor({ state: "hidden" });
	assert.equal(await img.evaluate((i) => getComputedStyle(i).cursor), "default");
});

test("back and forward follow the tab's history; a tab a page opened goes next to it and comes forward, one opened in the background stays behind", { timeout: 30000 }, async (t) => {
	const { page, fixture } = await openViewer(t, { tabs: [
		{ tabId: "t1", url: "https://example.test/a", title: "A", navSeq: 1, owner: "you", canBack: false, canForward: true },
		{ tabId: "t2", url: "https://example.test/b", title: "B", navSeq: 1, owner: "you" },
	] });
	assert.equal(await page.getByRole("button", { name: "Back" }).isDisabled(), true);
	assert.equal(await page.getByRole("button", { name: "Forward" }).isDisabled(), false);
	await page.locator("#frame").click({ position: { x: 5, y: 5 } }); // the person is using the page
	fixture.tabs.push({ tabId: "t3", url: "https://example.test/c", title: "C", navSeq: 1, owner: "you", openerTabId: "t1", background: true });
	await page.getByRole("tab", { name: /^C/ }).waitFor();
	assert.deepEqual(await page.getByRole("tab").allTextContents(), ["A×", "C×", "B×"], "next to the tab it came from");
	assert.equal(await page.locator(".tab.sel").textContent(), "A×", "opened in the background: A stays in front");
	fixture.tabs.push({ tabId: "t4", url: "https://example.test/d", title: "D", navSeq: 1, owner: "you", openerTabId: "t1" });
	await page.locator(".tab.sel", { hasText: "D" }).waitFor();
	assert.deepEqual(await page.getByRole("tab").allTextContents(), ["A×", "C×", "D×", "B×"], "after the tabs A opened before");
});

test("the tab strip: the middle button closes a tab, a right-click offers its menu, a double-click on the strip opens a new tab", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction } = await openViewer(t);
	await page.getByRole("tab", { name: /^News/ }).click({ button: "middle" });
	const closed = await waitAction((a) => a.action === "close-tab");
	assert.equal(closed.tab, "t2");
	await page.getByRole("tab", { name: /^Cart/ }).click({ button: "right" });
	assert.deepEqual(await page.getByRole("menuitem").allTextContents(), ["Reload", "Duplicate", "Reopen closed tab", "Close tab"]);
	await page.getByRole("menuitem", { name: "Duplicate" }).click();
	const dup = await waitAction((a) => a.action === "new-tab");
	assert.equal(dup.url, "https://shop.example.test/cart?x=1");
	fixture.actions.length = 0;
	const strip = await page.locator("#strip").boundingBox();
	await page.mouse.dblclick(strip.x + strip.width - 40, strip.y + 10);
	assert.ok(await waitAction((a) => a.action === "new-tab" && a.url === ""), "a new tab");
});

test("page zoom is automatic until the person picks one: it says how much smaller a wide page shows, and steps from there", { timeout: 30000 }, async (t) => {
	const { page, fixture } = await openViewer(t, { phone: true }), sent = [];
	await page.route("**/api/action", async (route) => {
		const body = route.request().postDataJSON();
		if (body.action !== "resize") return route.continue();
		sent.push(body);
		await route.fulfill({ json: { ok: true, mode: "fit" } });
	});
	const last = async (ok) => { for (let i = 0; i < 100; i++) { if (sent.length && ok(sent.at(-1))) return; await page.waitForTimeout(50); } assert.fail(JSON.stringify(sent.at(-1))); };
	const label = (text) => page.waitForFunction((x) => document.getElementById("pzreset").textContent === x, text, { timeout: 8000 });
	await last((b) => b.auto === true && b.zoom === 1);
	await label("52%"); // the fixture's page is 800 wide, this phone 412
	assert.equal(await page.locator("#zoomchip").isVisible(), false);
	await page.getByRole("button", { name: "View options" }).click();
	await page.getByRole("button", { name: "Increase page zoom" }).click();
	await last((b) => b.auto === false && b.zoom === 0.67);
	for (const zoom of [0.75, 0.8, 0.9, 1]) { await page.getByRole("button", { name: "Increase page zoom" }).click(); await last((b) => b.auto === false && b.zoom === zoom); }
	await page.locator("#zoomchip", { hasText: "100%" }).waitFor(); // also 100% is a choice, and stays
	assert.equal(await page.evaluate(() => localStorage.getItem("dshBrowserSiteZoom")), '{"shop.example.test":1}');
	await page.getByRole("button", { name: "Automatic page zoom" }).click();
	await last((b) => b.auto === true && b.zoom === 1);
	assert.equal(await page.evaluate(() => localStorage.getItem("dshBrowserSiteZoom")), "{}");
	void fixture;
});

test("tabs that are away for a sign-in say so and offer nothing to press; one signing in on the computer has Done", { timeout: 30000 }, async (t) => {
	const tab = (id, signIn) => ({ tabId: id, url: "https://" + id + ".example.test/", title: id, navSeq: 0, owner: "you", signIn });
	const { page, waitAction } = await openViewer(t, { tabs: [{ tabId: "t1", url: "https://t1.example.test/", title: "t1", navSeq: 1, owner: "you" }, tab("other", "away"), tab("desk", "window")] });
	await page.getByRole("tab", { name: /^other/ }).click();
	await page.getByText("You are signing in on another page. This one opens again when you are done.").waitFor();
	assert.equal(await page.locator("#signbar").isVisible(), false);
	await page.getByRole("tab", { name: /^desk/ }).click();
	await page.getByText("Sign in in the window on the computer running DSH, then press Done.").waitFor();
	await page.locator("#signdone").click();
	assert.ok(await waitAction((a) => a.action === "profile" && a.op === "finish-sign-in" || a.action === "return"));
});

test("page zoom is remembered per site, shown in the address bar, and reset from there", { timeout: 30000 }, async (t) => {
	const { page } = await openViewer(t);
	assert.equal(await page.locator("#zoomchip").isVisible(), false);
	await page.getByRole("button", { name: "View options" }).click();
	await page.getByRole("button", { name: "Increase page zoom" }).click();
	await page.keyboard.press("Escape");
	await page.locator("#zoomchip", { hasText: "110%" }).waitFor();
	await page.getByRole("tab", { name: /^News/ }).click();
	await page.locator("#zoomchip").waitFor({ state: "hidden" }); // another site: 100%
	await page.getByRole("tab", { name: /^Cart/ }).click();
	await page.locator("#zoomchip", { hasText: "110%" }).waitFor();
	await page.locator("#zoomchip").click();
	await page.locator("#zoomchip").waitFor({ state: "hidden" });
	assert.equal(await page.evaluate(() => localStorage.getItem("dshBrowserSiteZoom")), "{}");
});

test("files dragged onto the page are sent and dropped where they were let go; the tab menu reopens a closed tab", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction } = await openViewer(t);
	const box = await page.locator("#frame").boundingBox();
	const dt = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(["hello"], "cv.txt", { type: "text/plain" })); return d; });
	const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 4 };
	await page.dispatchEvent("#page", "dragenter", { dataTransfer: dt, ...at });
	assert.equal(await page.locator("#dropzone").isVisible(), true, "where to drop is shown");
	await page.dispatchEvent("#page", "drop", { dataTransfer: dt, ...at });
	const dropped = await waitAction((a) => a.action === "drop-files");
	assert.deepEqual(dropped.files, ["u_1"]);
	assert.ok(Math.abs(dropped.x - 0.5) < 0.02 && Math.abs(dropped.y - 0.25) < 0.02, JSON.stringify(dropped));
	assert.equal(fixture.uploads[0].name, "cv.txt");
	assert.equal(await page.locator("#dropzone").isVisible(), false);
	fixture.reply = (b) => b.action === "reopen-tab" ? { tabId: "t9", profile: "default" } : undefined;
	await page.getByRole("tab", { name: /^Cart/ }).click({ button: "right" });
	assert.equal(await page.getByRole("menuitem", { name: "Reopen closed tab" }).isDisabled(), true, "nothing closed yet");
	await page.keyboard.press("Escape");
});

test("phone gestures: a swipe in from the left edge goes back; pulling down a page at its top reloads it", { timeout: 30000 }, async (t) => {
	const { page, fixture, waitAction, inputOf } = await openViewer(t, { phone: true });
	const box = await page.locator("#frame").boundingBox();
	const cdp = await page.context().newCDPSession(page);
	const swipe = async (x0, y0, x1, y1) => {
		await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x0, y: y0 }] });
		for (let i = 1; i <= 8; i++) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + (x1 - x0) * i / 8, y: y0 + (y1 - y0) * i / 8 }] });
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	};
	await swipe(box.x + 6, box.y + 200, box.x + 160, box.y + 205);
	assert.ok(await waitAction(inputOf("back")), "back");
	await swipe(box.x + 300, box.y + 40, box.x + 302, box.y + 200);
	assert.ok(await waitAction(inputOf("reload")), "reload");
	fixture.actions.length = 0;
	await swipe(box.x + 300, box.y + 40, box.x + 302, box.y + 80); // not far enough: nothing
	await page.waitForTimeout(400);
	assert.equal(fixture.actions.some((a) => a.inputs?.some((i) => i.type === "reload")), false);
});

test("resizing the window resizes the page (while it is being resized, too) but never reopens the picture stream", { timeout: 30000 }, async (t) => {
	const { page, fixture } = await openViewer(t);
	const streams = [];
	page.on("request", (r) => { if (r.url().includes("/api/stream?")) streams.push(new URL(r.url()).searchParams.get("mw")); });
	const sizes = () => fixture.resizes;
	fixture.resizes = [];
	const reply = fixture.reply;
	await page.route("**/api/action", async (route) => { const b = route.request().postDataJSON(); if (b.action === "resize") fixture.resizes.push([b.width, b.height, Date.now()]); await route.continue(); });
	const t0 = Date.now();
	for (let i = 0; i < 8; i++) { await page.setViewportSize({ width: 900 + i * 40, height: 650 }); await page.waitForTimeout(50); }
	await page.waitForTimeout(500);
	assert.ok(sizes().some(([, , at]) => at - t0 < 300), "a size went out while the window was still changing");
	assert.equal(sizes().at(-1)[0], 1180, "and the final size last");
	assert.ok(new Set(streams).size <= 1, "the stream kept its size limits: " + JSON.stringify(streams));
	fixture.reply = reply;
});

test("phone stream preferences survive reload, respect the network and pause in a collapsed dock", { timeout: 30000 }, async t => {
	const { page, fixture } = await openViewer(t, { phone: true });
	const reads = path => fixture.reads.filter(url => url.pathname === "/api/" + path);
	const stream = () => reads("stream").at(-1).searchParams;
	assert.equal(stream().get("lite"), null);
	await page.locator("#viewbtn").click();
	await page.locator("#data-mode").selectOption("lite");
	await page.locator("#frame-limit").selectOption("5");
	assert.ok(await page.locator("#detail-once").isVisible());
	await page.reload();
	await page.locator("#frame").waitFor({ state: "visible" });
	assert.equal(stream().get("fps"), "5");
	assert.equal(stream().get("lite"), "1");
	assert.equal(stream().get("q"), "52");
	assert.ok(Number(stream().get("mw")) <= 960 && Number(stream().get("mh")) <= 960);
	assert.equal(reads("frame").at(-1).searchParams.get("q"), "52");
	await page.locator("#viewbtn").click();
	await page.locator("#detail-once").click();
	await page.waitForTimeout(350);
	assert.ok(reads("frame").some(url => url.searchParams.get("q") === "86"), "detail is available on demand");
	await page.addInitScript(() => {
		localStorage.removeItem("dshBrowserFrameLimit");
		localStorage.removeItem("dshBrowserDataMode");
		Object.defineProperty(navigator, "connection", { value: { effectiveType: "3g" } });
	});
	await page.reload();
	await page.locator("#frame").waitFor({ state: "visible" });
	assert.equal(stream().get("fps"), "5");
	assert.equal(stream().get("lite"), "1");
	await page.goto(new URL("/dock", page.url()).href);
	const panel = page.locator("iframe");
	const toggle = visible => panel.evaluate((el, on) => { el.style.display = on ? "block" : "none"; }, visible);
	await toggle(true);
	await page.frameLocator("iframe").locator("#frame").waitFor({ state: "visible", timeout: 5000 });
	await toggle(false);
	await page.waitForTimeout(400);
	const before = fixture.reads.length;
	await page.waitForTimeout(3300);
	assert.equal(fixture.reads.length, before, "no frames, status or resize reads when clipped");
	await toggle(true);
	await page.waitForTimeout(500);
	assert.ok(fixture.reads.length > before);
});
