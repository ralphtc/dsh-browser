// The side panel's browser: a normal Chrome window that has no screen, on any graphics hardware or none.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup } from "./harness.mjs";
import { brandProfile, DRAWING, launchOffscreen, offscreenArgs, screenFor } from "../lib/worker.js";

const PAGE = `<title>Seen</title><script>
let resizes = 0; addEventListener("resize", () => resizes++);
async function report() {
	const gl = document.createElement("canvas").getContext("webgl"), info = gl?.getExtension("WEBGL_debug_renderer_info");
	print();
	const location = await new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("allowed"), (e) => r("refused " + e.code)));
	return { sampled: performance.now(), agent: navigator.userAgent, automated: navigator.webdriver, graphics: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "", location, resizes,
		view: [innerWidth, innerHeight], window: [outerWidth, outerHeight], screen: [screen.width, screen.height], mouse: matchMedia("(hover:hover) and (pointer:fine)").matches };
}
setInterval(async () => fetch("/seen", { method: "POST", body: JSON.stringify(await report()) }), 200);
</script>`;

async function seenBy(t) {
	let seen;
	const site = createServer((req, res) => {
		if (req.url !== "/seen") return res.setHeader("content-type", "text/html").end(PAGE);
		let body = "";
		req.on("data", (d) => { body += d; }).on("end", () => { const sample = JSON.parse(body); if (!seen || sample.sampled > seen.sampled) seen = sample; res.end(); });
	}).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	t.after(() => { site.closeAllConnections(); site.close(); });
	return { url: `http://127.0.0.1:${site.address().port}/`, async until(ok) { for (let i = 0; i < 60; i++) { if (seen && ok(seen)) return seen; await new Promise((r) => setTimeout(r, 100)); } assert.fail("No matching page report before timeout"); } };
}

for (const card of [true, false]) test(`the side panel's page is in a normal window ${card ? "with this computer's graphics" : "without a graphics driver"}`, { skip: process.platform !== "linux" }, async (t) => {
	const drivers = process.env.__EGL_VENDOR_LIBRARY_FILENAMES;
	if (!card) process.env.__EGL_VENDOR_LIBRARY_FILENAMES = "/nonexistent";
	t.after(() => { if (drivers === undefined) delete process.env.__EGL_VENDOR_LIBRARY_FILENAMES; else process.env.__EGL_VENDOR_LIBRARY_FILENAMES = drivers; });
	const h = await setup({ display: "dock" });
	t.after(() => h.teardown());
	const site = await seenBy(t);
	const tab = await h.service.humanNewTab(undefined, site.url);
	const backend = h.service.profiles.get(tab.profile).backend;
	const first = await site.until(() => true);
	assert.ok(first, "printing does not stop the page");
	assert.equal(first.automated, false, "pages do not see that software started it");
	assert.equal(first.location, "refused 1", "a permission prompt nobody can see is refused at once");
	assert.equal(first.mouse, true);
	assert.equal(backend.offscreen, true);
	assert.doesNotMatch(first.agent, /Headless/);
	if (!card) assert.equal(backend.graphics, "software");
	assert.ok(first.graphics, "3D pages work with any graphics");
	assert.equal(/swiftshader|llvmpipe/i.test(first.graphics), backend.graphics === "software");
	assert.deepEqual(first.screen, [1920, 1080]);
	assert.ok(first.window[0] >= first.view[0] && first.window[1] > first.view[1], "the page is inside its window");

	await backend.request("resize", { tabId: tab.tabId, mode: "fit", width: 620, height: 900 });
	// Chrome can report the new dimensions before dispatching their resize event.
	const narrow = await site.until((s) => s.view[0] === 620 && s.resizes > first.resizes);
	assert.deepEqual([narrow.view, narrow.screen], [[620, 900], [1920, 1080]], "the panel's size is the page's, not the screen's");
	assert.ok(narrow.window[1] <= narrow.screen[1], "the window fits its screen");
	for (let i = 0; i < 3; i++) await backend.request("frame", { tabId: tab.tabId, quality: 70, scale: 1.5, viewer: "v" + i });
	const after = await site.until(s => s.sampled >= narrow.sampled + 500);
	assert.deepEqual(after.view, narrow.view);
	assert.equal(after.resizes, narrow.resizes, "sharp pictures do not resize the page");
});

for (const how of ["card", "software", "headless"]) test(`a workspace preview is ${how === "headless" ? "headless when tabs are" : `drawn like every other tab ${how === "card" ? "with this computer's graphics" : "without a graphics driver"}`}, and stays offline`, { skip: process.platform !== "linux" }, async (t) => {
	const drivers = process.env.__EGL_VENDOR_LIBRARY_FILENAMES;
	if (how === "software") process.env.__EGL_VENDOR_LIBRARY_FILENAMES = "/nonexistent";
	t.after(() => { if (drivers === undefined) delete process.env.__EGL_VENDOR_LIBRARY_FILENAMES; else process.env.__EGL_VENDOR_LIBRARY_FILENAMES = drivers; });
	const h = await setup({ display: how === "headless" ? "headless" : "dock" });
	t.after(() => h.teardown());
	let reached = 0;
	const site = createServer((_req, res) => { reached++; res.setHeader("access-control-allow-origin", "*"); res.end("reached"); }).listen(0, "127.0.0.1");
	await new Promise((r) => site.once("listening", r));
	t.after(() => { site.closeAllConnections(); site.close(); });
	h.file("scene.html", `<title>Scene</title><h1>Waiting</h1><script>
(async () => {
	const gl = document.createElement("canvas").getContext("webgl"), info = gl?.getExtension("WEBGL_debug_renderer_info");
	const graphics = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : "none";
	const location = await new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("allowed"), (e) => r("refused")));
	const network = await fetch("http://127.0.0.1:${site.address().port}/").then(() => "reached", () => "blocked");
	document.querySelector("h1").textContent = ["Report", graphics, location, network, /Headless/.test(navigator.userAgent) ? "headless" : "window", navigator.webdriver].join("|") + "|";
})();
</script>`);
	const caller = h.caller("preview-chat");
	await h.service.openPreview(caller, { path: "scene.html", size: "390x844" });
	const { backend } = [...h.service.profiles.values()].find((profile) => profile.preview);
	let seen;
	for (let i = 0; i < 30 && !seen; i++) { seen = /Report\|(.*)\|/.exec(await h.service.observe(caller, { mode: "text" }))?.[1].split("|"); if (!seen) await new Promise((r) => setTimeout(r, 100)); }
	assert.ok(seen, "the preview reports what it sees");
	const [graphics, ...page] = seen;
	assert.equal(backend.offscreen, how !== "headless");
	if (how !== "card") assert.equal(backend.graphics, how === "software" ? "software" : null);
	assert.notEqual(graphics, "none", "3D pages work with any graphics");
	assert.equal(/swiftshader|llvmpipe/i.test(graphics), backend.graphics !== "card");
	assert.deepEqual(page, ["refused", "blocked", how === "headless" ? "headless" : "window", "false"]);
	assert.equal(reached, 0, "nothing on this computer was contacted");
	assert.match(await h.service.observe(caller, { mode: "text" }), /Viewport 390x844/);
	assert.equal((await h.service.humanFrame(backend.profile, h.service.current.get(caller.session))).title, "Scene");
});

test("headless stays available", async (t) => {
	const h = await setup({ display: "headless" });
	t.after(() => h.teardown());
	const site = await seenBy(t);
	const tab = await h.service.humanNewTab(undefined, site.url);
	assert.match((await site.until(() => true)).agent, /HeadlessChrome/);
	assert.equal(h.service.profiles.get(tab.profile).backend.offscreen, false);
});

test("the window is drawn by the card, then in software; headless is last, and a blocked sandbox is not retried", async () => {
	const options = { viewport: { width: 1280, height: 800 }, allowUnsandboxed: false };
	const run = async (open, byCard) => {
		const angles = [];
		let closed = 0;
		const chromium = { launchPersistentContext: async (_dir, o) => { assert.equal(o.headless, false); angles.push(/--use-angle=(\S+)/.exec(o.args.join(" "))[1]); open?.(angles.length); return { close: async () => { closed++; } }; } };
		const started = await launchOffscreen(chromium, "/x", { headless: true, args: ["--a"] }, options, async () => byCard);
		return { graphics: started?.graphics ?? null, angles, closed };
	};
	const [card, software] = DRAWING.map((d) => d.angle);
	assert.deepEqual(await run(null, true), { graphics: "card", angles: [card], closed: 0 });
	assert.deepEqual(await run(null, false), { graphics: "software", angles: [card, software], closed: 1 }, "Chrome without the card is closed first");
	assert.deepEqual(await run((n) => { if (n === 1) throw new Error("driver crashed"); }, true), { graphics: "software", angles: [card, software], closed: 0 });
	assert.deepEqual(await run(() => { throw new Error("Unknown display platform"); }, true), { graphics: null, angles: [card, software], closed: 0 });
	await assert.rejects(run(() => { throw new Error("No usable sandbox!"); }, true), /sandbox unavailable/);
	assert.deepEqual(screenFor({ width: 2560, height: 1300 }), { width: 2600, height: 1460 }, "a large panel gets a larger screen");
	assert.ok(offscreenArgs(options.viewport).includes("--ozone-override-screen-size=1920,1080"));
});

test("print dialogs are off only while nobody could see them", async (t) => {
	const dir = mkdtempSync(join(tmpdir(), "dbr-print-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const printing = () => JSON.parse(readFileSync(join(dir, "Default", "Preferences"), "utf8")).printing?.enabled;
	await brandProfile(dir, { offscreen: true });
	assert.equal(printing(), false);
	await brandProfile(dir);
	assert.equal(printing(), undefined, "a visible window prints again");
});
