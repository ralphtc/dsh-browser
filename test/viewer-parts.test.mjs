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
	assert.equal(await page.locator("#choosertext").textContent(), "Choose a file for this page");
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
		for (let i = 1; i <= 8; i++) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x0 + (x1 - x0) * i / 8, y: y0 + (y1 - y0) * i / 8 }] }); await page.waitForTimeout(25); }
		await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
	};
	await swipe(box.x + 6, box.y + 200, box.x + 160, box.y + 205);
	assert.ok(await waitAction(inputOf("back")), "back");
	// Pulling down scrolls up; only when the page answers that nothing there could does it reload.
	const reloaded = () => fixture.actions.some((a) => a.inputs?.some((i) => i.type === "reload"));
	let above = true;
	fixture.reply = (b) => b.inputs?.some((i) => i.type === "wheel") ? { page: true, above } : undefined;
	await swipe(box.x + 300, box.y + 40, box.x + 302, box.y + 200);
	assert.ok(await waitAction(inputOf("wheel")), "it scrolls");
	await page.waitForTimeout(300);
	assert.equal(reloaded(), false, "there was more above");
	above = false;
	await swipe(box.x + 300, box.y + 40, box.x + 302, box.y + 200);
	assert.ok(await waitAction(inputOf("reload")), "reload");
	fixture.actions.length = 0;
	await swipe(box.x + 300, box.y + 40, box.x + 302, box.y + 80); // not far enough: nothing
	await page.waitForTimeout(400);
	assert.equal(reloaded(), false);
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

test("the panel says when the agent keeps the page at another size than the panel's, and does not ask to repair it", { timeout: 30000 }, async (t) => {
	const { page, fixture } = await openViewer(t);
	const note = page.locator("#frozen"), repairs = [], shape = (w) => page.evaluate((width) => { const p = document.getElementById("page"); return [Math.round(p.clientHeight * width), innerHeight - p.clientHeight, p.clientHeight]; }, w);
	let mode = "agent"; fixture.reply = (b) => { if (b.action !== "resize") return; if (b.repair) repairs.push(mode); return { mode }; };
	const [fits, bars] = await shape(800 / 550);
	await page.setViewportSize({ width: fits, height: 700 }); await page.waitForTimeout(300);
	assert.ok(await note.isHidden());
	mode = "frozen"; await page.setViewportSize({ width: fits + 2, height: 700 }); await page.waitForTimeout(300);
	assert.ok(await note.isHidden(), "the page has the panel's shape: nothing to explain");
	await page.setViewportSize({ width: 600, height: 700 }); await note.waitFor({ state: "visible" });
	assert.equal(await note.textContent(), "Page size is frozen while the agent uses it");
	await page.waitForTimeout(7000);
	assert.deepEqual(repairs, [], "a size the agent keeps is not a lost size");
	assert.ok(await note.isVisible());
	mode = "agent"; await note.waitFor({ state: "hidden", timeout: 4000 });
	assert.ok(bars > 0);
});

test("the picture setting survives reload, follows data saving and Sharp overrules it; a collapsed dock pauses", { timeout: 30000 }, async t => {
	const { page, fixture } = await openViewer(t, { phone: true });
	const reads = path => fixture.reads.filter(url => url.pathname === "/api/" + path);
	const stream = () => reads("stream").at(-1).searchParams;
	assert.equal(stream().get("lite"), null);
	await page.locator("#viewbtn").click();
	const pressed = () => page.locator("#picture-row button[aria-pressed=true]").allTextContents();
	assert.deepEqual(await pressed(), ["Auto"]);
	assert.equal(stream().get("codec"), null, "sharp pictures on this computer's own network");
	await page.getByRole("button", { name: "Save data" }).click();
	assert.deepEqual(await pressed(), ["Save data"]);
	assert.ok(await page.locator("#detail-once").isVisible());
	await page.reload();
	await page.locator("#frame").waitFor({ state: "visible" });
	assert.equal(stream().get("lite"), "1");
	assert.equal(stream().get("q"), "52");
	assert.equal(stream().get("codec"), await page.evaluate(() => typeof VideoDecoder === "function" ? "h264" : null), "as video wherever this browser can play it");
	assert.ok(Number(stream().get("mw")) <= 960 && Number(stream().get("mh")) <= 960);
	assert.equal(reads("frame").at(-1).searchParams.get("q"), "52");
	await page.locator("#viewbtn").click();
	await page.locator("#detail-once").click();
	await page.waitForTimeout(350);
	assert.ok(reads("frame").some(url => url.searchParams.get("q") === "86"), "detail is available on demand");
	await page.addInitScript(() => {
		if (!sessionStorage.fresh) { sessionStorage.fresh = "1"; localStorage.removeItem("dshBrowserDataMode"); }
		Object.defineProperty(navigator, "connection", { value: { effectiveType: "3g", saveData: true } });
	});
	await page.reload();
	await page.locator("#frame").waitFor({ state: "visible" });
	assert.equal(stream().get("lite"), "1", "Auto follows the browser's own data saving");
	await page.locator("#viewbtn").click();
	assert.deepEqual(await pressed(), ["Auto"]);
	await page.getByRole("button", { name: "Sharp", exact: true }).click();
	await page.waitForTimeout(400);
	assert.notEqual(reads("frame").at(-1).searchParams.get("q"), "52", "Sharp shows at once");
	assert.ok(await page.locator("#detail-once").isHidden());
	await page.reload();
	await page.locator("#frame").waitFor({ state: "visible" });
	assert.deepEqual([stream().get("lite"), stream().get("codec"), stream().get("q")], [null, null, "72"], "and stays chosen: always full pictures");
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

test("the pictures of the page while it is scrolled: the newest over those before it, and no old copy of what stays in place", { timeout: 30000 }, async (t) => {
	const from = VIEWER_HTML.indexOf(" const SCREENS = "), to = VIEWER_HTML.indexOf(" /** What stays in place, as it is with the page scrolled to y", from);
	assert.ok(from > 0 && to > from, "the drawing in the page's script");
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(() => browser.close());
	const page = await browser.newPage();
	await page.setContent('<canvas id="shown"></canvas><canvas id="cuts"></canvas>');
	const seen = await page.evaluate((code) => new Function(`
		const windowIn = () => scrolling.frame.box ?? { x: 0, y: 0, ...frameViewport };
		const dot = { id: "dot", x: 70, y: 170, width: 20, height: 20 }, around = { top: null, parts: [dot], tiles: new Map(), drawn: null, pictures: [], holes: new Set(), doubt: [] }, live = { seen: 0 }, scrolling = { frame: null }, frameViewport = { width: 100, height: 200 }, shown = document.getElementById("shown"), cuts = document.getElementById("cuts");
		${code}
		// The page is a tenth of its height in red; the dot is blue. Two picture pixels for one of the page.
		const picture = (y) => { const c = document.createElement("canvas"); c.width = 200; c.height = 400; const g = c.getContext("2d"); for (let r = 0; r < 200; r++) { g.fillStyle = "rgb(" + Math.floor((y + r) / 10) + ",100,50)"; g.fillRect(0, r * 2, 200, 2); } g.fillStyle = "rgb(0,0,250)"; g.fillRect(140, 340, 40, 40); return c; };
		const draw = (y, parts = [dot]) => { around.parts = parts; scrolling.frame = { x: 0, y }; drawShown(picture(y)); }, see = (y, parts) => { live.seen++; draw(y, parts); }, out = {};
		// Its red; "soft" where that is only about right.
		const at = (y, x = 20) => { const d = shown.getContext("2d").getImageData(x * 2, Math.round((y - around.top) * 2) + 1, 1, 1).data, page = Math.floor(y / 10); return !d[3] ? null : d[2] === 250 ? "dot" : d[0] === page ? page : Math.abs(d[0] - page) < 4 && Math.abs(d[2] - 50) < 4 ? "soft" : [...d].join(); };
		const tile = (y, blanks = []) => around.tiles.set(y, { height: 512, blanks });
		see(1000); out.first = [at(1000), at(1181, 80), at(1175, 60)];
		see(1100); out.second = [at(1050), at(1250), at(1175, 80), at(1281, 80)];
		see(1500); out.on = [at(1250), at(1650), at(1750)];
		tile(1024); tile(1536); see(1510); out.tiles = [at(1671, 80), at(1685, 80)];
		tile(1536, [[50, 1500, 50, 400]]); see(1600); out.blank = [at(1781, 80)]; wipeShown(1536, 512, 0); out.blank.push(at(1781, 80)); tile(1536); wipeShown(1536, 512, 0); out.blank.push(at(1781, 80));
		tile(1536, [[0, 1500, 30, 400]]); see(1640); out.elsewhere = at(1821, 80);
		wipeShown(1024, 512, 2); out.wiped = [at(1250), at(1530)];
		wipeShown(1024, 512, live.seen); wipeShown(1536, 512, live.seen); out.all = [at(1530), at(1600), at(1700)];
		around.tiles.clear(); see(1700, []); out.unknown = at(1880, 80);
		draw(1700); out.known = at(1880, 80);
		see(1720, [{ ...dot, new: true }]); out.piece = at(1900, 80);
		see(1760, [{ ...dot, gone: true }]); out.gone = [at(1900, 80), at(1940, 80)];
		see(2450); out.far = [at(2500), at(1780)];
		around.top = null; around.pictures = []; const box = { x: 0, y: 40, width: 100, height: 100, id: "box" };
		live.seen++; around.parts = []; for (const y of [0, 60]) { scrolling.frame = { x: 0, y, box }; drawShown(picture(y)); } out.box = [at(30), at(50), at(190), at(210)];
		return out;`)(), VIEWER_HTML.slice(from, to));
	assert.deepEqual(seen, {
		first: [100, "soft", 117], // nothing else is known of the page behind the dot: the colours around it
		second: [105, 125, 117, "soft"], // the picture before above it, and now what was behind the dot
		on: [125, 165, null],
		tiles: [167, null], // both the dot and its copy of the picture before are gone: the tile shows
		blank: ["soft", "soft", null], // the tiles were made before the image there had loaded, until the last one
		elsewhere: null, // that image is not behind the dot
		wiped: [null, 153], // a tile replaces the pictures it was made after,
		all: [null, null, 170], // but never the newest
		unknown: "dot", known: "soft", // the same picture, once it is known what stays in place in it
		piece: "dot", // what has only now appeared is most likely the page's:
		gone: [190, "soft"], // when it turns out to stay in place, or did until a moment ago, no copy of it is left
		far: [250, null],
		box: [null, 5, 19, null], // of a box that scrolls in the page's place only what is in it, not what is above or below
	});
});

test("a bar like frosted glass shows as the live picture has it, in its shape; one that moves, or fades out, shows its own picture", { timeout: 30000 }, async (t) => {
	const from = VIEWER_HTML.indexOf(" /** What stays in place, as it is with the page scrolled to y"), to = VIEWER_HTML.indexOf(" function placeAround()", from);
	assert.ok(from > 0 && to > from, "the drawing in the page's script");
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	t.after(() => browser.close());
	const page = await browser.newPage();
	await page.setContent('<canvas id="cuts" width="200" height="400"></canvas>');
	const seen = await page.evaluate(async (code) => {
		// The live picture is green; the bar is round at its ends, a white that half of the page shows through.
		const canvas = (width, height, draw) => { const c = document.createElement("canvas"); c.width = width; c.height = height; draw(c.getContext("2d")); return c; };
		const look = new Image(); look.src = canvas(80, 40, (g) => { g.fillStyle = "rgba(255,255,255,.5)"; g.roundRect(0, 0, 80, 40, 20); g.fill(); }).toDataURL(); await look.decode();
		const picture = canvas(200, 400, (g) => { g.fillStyle = "rgb(0,200,0)"; g.fillRect(0, 0, 200, 400); });
		return new Function("look", "picture", `
			const around = { looks: new Map([["bar", look]]), parts: [], picture, places: "" }, frameViewport = { width: 100, height: 200 }, cuts = document.getElementById("cuts"), partTop = (p) => p.top ?? p.y;
			${code}
			const bar = { id: 1, look: "bar", x: 10, y: 150, width: 80, height: 40, opacity: 1, glass: true }, at = (x, y) => [...cuts.getContext("2d").getImageData(x * 2, y * 2, 1, 1).data];
			const place = (part) => { around.parts = [{ ...bar, ...part }]; placeParts(0); return { own: !look.hidden, middle: at(50, 170), corner: at(11, 151)[3], mask: look.style.maskImage, blur: look.style.backdropFilter }; };
			return { glass: place({}), moved: place({ top: 140 }), loose: place({ loose: true }), fade: place({ glass: undefined, fade: "linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))" }), again: place({}) };`)(look, picture);
	}, VIEWER_HTML.slice(from, to));
	for (const glass of [seen.glass, seen.again]) {
		const [r, g, b, a] = glass.middle;
		assert.ok(!glass.own && r < 6 && Math.abs(g - 200) < 6 && b < 6 && a > 215 && glass.corner === 0, "cut out of the picture, with its round corners: " + JSON.stringify(glass));
	}
	for (const other of [seen.moved, seen.loose, seen.fade]) assert.ok(other.own && other.middle[3] === 0, "its own picture alone: " + JSON.stringify(other));
	assert.match(seen.fade.mask, /^linear-gradient/);
	assert.equal(seen.moved.mask + seen.fade.blur + seen.moved.blur, "", "nothing else is laid over the page");
});
