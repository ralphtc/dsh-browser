import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { resolveServerPreview } from "../lib/preview.js";
import { obsId, refOf, setup } from "./harness.mjs";

/** A project's own web server on 127.0.0.1 (synthetic content only). */
async function startProjectServer(otherOrigin) {
	const requests = [];
	let label = "App loaded";
	const app = () => [
		"const params = new URLSearchParams(location.search);",
		"const settle = (p) => p.then(() => 'reached', () => 'blocked');",
		"const [post, other, away, moved] = await Promise.all([",
		"  fetch('/api', { method: 'POST', body: 'hello' }).then((r) => r.json()).then((j) => j.echo, () => 'failed'),",
		`  settle(fetch(${JSON.stringify(otherOrigin + "/terms")})),`,
		"  settle(fetch('/away')),",
		"  fetch('/moved.json').then((r) => r.json()).then((j) => j.v, () => 'failed'),",
		"]);",
		`document.querySelector('h1').textContent = [${JSON.stringify(label)}, 'gz=' + window.gzLoaded, 'post=' + post, 'other-port=' + other, 'redirect-away=' + away, 'redirect-same=' + moved, 'mode=' + params.get('mode'), 'seed=' + params.get('seed'), 'hash=' + location.hash].join(' ');`,
		"const ws = new WebSocket('ws://' + location.host + '/hmr');",
		"ws.onclose = () => { document.querySelector('#ws').textContent = 'ws=closed'; };",
		"console.warn('server fixture warning');",
		"throw Error('server fixture error');",
	].join("\n");
	const server = http.createServer((req, res) => {
		requests.push(req.method + " " + req.url);
		const path = new URL(req.url, "http://x").pathname;
		if (path === "/") {
			res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			return res.end("<!doctype html><title>Server fixture</title><h1>Loading</h1><p id='ws'>ws=pending</p><script src='/gz.js'></script><script type='module' src='/app.js'></script><script src='/missing.js'></script>");
		}
		if (path === "/app.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end(app()); }
		if (path === "/gz.js") { res.writeHead(200, { "content-type": "text/javascript", "content-encoding": "gzip" }); return res.end(gzipSync("window.gzLoaded = 'decoded';")); }
		if (path === "/api" && req.method === "POST") {
			let body = "";
			req.on("data", (chunk) => { body += chunk; });
			return req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ echo: body })); });
		}
		if (path === "/moved.json") { res.writeHead(302, { location: "/data.json" }); return res.end(); }
		if (path === "/data.json") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ v: "followed" })); }
		if (path === "/old") { res.writeHead(302, { location: "/?mode=moved" }); return res.end(); }
		if (path === "/away") { res.writeHead(302, { location: otherOrigin + "/terms" }); return res.end(); }
		res.writeHead(404, { "content-type": "text/plain" });
		res.end("not found");
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	return {
		base: "http://127.0.0.1:" + server.address().port, requests,
		setLabel: (text) => { label = text; },
		close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
	};
}

/** A loopback port with nothing listening on it. */
async function closedPort() {
	const probe = http.createServer();
	await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
	const { port } = probe.address();
	await new Promise((resolve) => probe.close(resolve));
	return port;
}

test("workspace preview renders local assets, reports browser errors, reloads edits, and closes", async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	const caller = h.caller("preview-chat");
	const other = h.caller("other-chat");
	mkdirSync(join(h.workspace, "preview", "with spaces"), { recursive: true });
	h.file("preview/with spaces/index.html", [
		"<!doctype html><title>Workspace fixture</title><link rel='stylesheet' href='../layout.css'>",
		"<h1>Loading</h1><canvas width='80' height='50'></canvas><button id='change'>Change</button>",
		"<script type='module' src='../app.js'></script><script src='../missing.js'></script>",
	].join("\n"));
	h.file("preview/layout.css", "body { --status: styled; }");
	const app = (heading) => [
		"const heading = document.querySelector('h1');",
		"heading.textContent = " + JSON.stringify(heading) + " + ' ' + getComputedStyle(document.body).getPropertyValue('--status').trim();",
		"document.querySelector('#change').onclick = () => { heading.textContent = 'Clicked preview'; };",
	].join("\n");
	const script = h.file("preview/app.js", app("Assets loaded") + "\nconsole.warn('fixture warning'); throw Error('fixture render error');");
	const result = await h.service.openPreview(caller, { path: "preview/with spaces/index.html", assets_dir: "preview" });
	assert.match(result, /Opened workspace preview in tab t_[a-f0-9]+/);
	const tabId = h.service.current.get(caller.session);
	const entry = [...h.service.profiles.values()].find((profile) => profile.preview);
	assert.equal(h.service.humanStatus().profiles.find((profile) => profile.name === entry.name)?.tabs[0].tabId, tabId);
	assert.equal(h.service.listProfiles().includes(entry.name), false);
	assert.match(await h.service.listTabs(caller), new RegExp(tabId));
	assert.doesNotMatch(await h.service.listTabs(other), new RegExp(tabId));
	await assert.rejects(h.service.observe(other, { tab: tabId, mode: "diagnostics" }), { code: "UNKNOWN_TAB" });
	await assert.rejects(h.service.navigate(caller, { url: h.site.base }), { code: "PREVIEW_URL" });

	const observation = await h.service.observe(caller, {});
	assert.match(observation, /Assets loaded styled/);
	const diagnostics = await h.service.observe(caller, { mode: "diagnostics" });
	assert.match(diagnostics, /Canvas elements 1/);
	assert.match(diagnostics, /JavaScript error: fixture render error/);
	assert.match(diagnostics, /Console warning: fixture warning/);
	assert.match(diagnostics, /HTTP 404.*missing\.js/);
	const frame = await h.service.humanFrame(entry.name, tabId);
	assert.equal(frame.title, "Workspace fixture");
	assert.equal(Buffer.from(frame.image, "base64").readUInt16BE(), 0xffd8, "preview can be viewed remotely");
	await h.service.act(caller, { action: "click", observation: obsId(observation), ref: refOf(observation, "button", "Change"), intent: "open" });
	assert.match(await h.service.observe(caller, { mode: "text" }), /Clicked preview/);
	writeFileSync(script, app("Updated assets"));
	h.file("preview/missing.js", "/* restored asset */");
	await h.service.navigate(caller, { direction: "reload" });
	assert.match(await h.service.observe(caller, { mode: "text" }), /Updated assets styled/);
	assert.match(await h.service.observe(caller, { mode: "diagnostics" }), /No JavaScript errors/);
	await h.service.closeTab(caller, { tab: tabId });
	assert.equal(h.service.profiles.has(entry.name), false);
	assert.equal(existsSync(entry.dir), false);
});

test("an agent sees and uses controls whose words have a colon, a # or braces", async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	const caller = h.caller("preview-chat");
	h.file("words.html", `<title>Words</title><h1>Inbox: 2 new</h1><p id="said">Nothing yet</p><a href="#a">Issue #12</a><label>Total: EUR <input></label>
		<button>Undo {last}</button><button onclick="document.querySelector('#said').textContent = 'Opened: ' + this.textContent">Re: it's "fine"</button>`);
	await h.service.openPreview(caller, { path: "words.html" });
	const seen = await h.service.observe(caller, {});
	assert.match(seen, /Inbox: 2 new/);
	for (const [role, name] of [["link", "Issue #12"], ["textbox", "Total: EUR"], ["button", "Undo {last}"]]) assert.ok(refOf(seen, role, name), name);
	const ref = /^- (e\d+) button "Re: it's/m.exec(seen)?.[1];
	await h.service.act(caller, { action: "click", observation: obsId(seen), ref, intent: "open" });
	assert.match(await h.service.observe(caller, { mode: "text" }), /Opened: Re: it's "fine"/);
});

test("standalone preview is scoped to its HTML file and current workspace", async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	const caller = h.caller("standalone-chat");
	const page = h.file("index.html", "<!doctype html><title>Standalone</title><h1>Standalone file</h1><script src='sibling.js'></script>");
	h.file("sibling.js", "document.querySelector('h1').textContent = 'Sibling content';");
	const outside = join(h.root, "outside.html");
	writeFileSync(outside, "<h1>Outside workspace</h1>");
	symlinkSync(outside, join(h.workspace, "linked.html"));
	for (const path of [outside, "linked.html", "sibling.js", "file://" + page]) {
		await assert.rejects(h.service.openPreview(caller, { path }), { code: "BAD_PREVIEW_PATH" });
	}
	await assert.rejects(h.service.openPreview(caller, { path: page, assets_dir: "." }), { code: "BAD_PREVIEW_PATH" });
	await assert.rejects(h.service.openPreview({ session: "missing-workspace" }, { path: page }), { code: "NO_WORKSPACE" });
	await h.service.openPreview(caller, { path: page });
	assert.match(await h.service.observe(caller, { mode: "text" }), /Standalone file/);
	assert.match(await h.service.observe(caller, { mode: "diagnostics" }), /HTTP 404.*sibling\.js/);
	const moved = join(h.workspace, "moved.html");
	renameSync(page, moved);
	await assert.rejects(h.service.navigate(caller, { direction: "reload" }), { code: "PREVIEW_NOT_AVAILABLE" });
	renameSync(moved, page);
	await h.service.navigate(caller, { direction: "reload" });
	assert.match(await h.service.observe(caller, { mode: "text" }), /Standalone file/);
	const entry = [...h.service.profiles.values()].find((profile) => profile.preview);
	await h.service.disposeSessionPreviews(caller.session);
	assert.equal(h.service.profiles.has(entry.name), false);
	assert.equal(existsSync(entry.dir), false);
});

test("previews take URL parameters (query, or ? and # after the file name); local web servers get a nudge to use previews", async (t) => {
	const h = await setup();
	t.after(() => h.teardown());
	const caller = h.caller("preview-query");
	h.file("game.html", "<!doctype html><title>Game</title><h1></h1><script>document.querySelector('h1').textContent = 'mode=' + new URLSearchParams(location.search).get('selftest') + ' seed=' + new URLSearchParams(location.search).get('seed') + ' hash=' + location.hash;</script>");
	assert.match(await h.service.openPreview(caller, { path: "game.html?selftest=1", query: "seed=42#debug" }), /game\.html\?selftest=1&seed=42#debug\)/);
	assert.match(await h.service.observe(caller, { mode: "text" }), /mode=1 seed=42 hash=#debug/);
	await h.service.openPreview(caller, { path: "game.html", query: "?selftest" });
	assert.match(await h.service.observe(caller, { mode: "text" }), /mode= seed=null hash=/);
	await h.service.navigate(caller, { direction: "reload" });
	assert.match(await h.service.observe(caller, { mode: "text" }), /mode= seed=null/, "a reload keeps the parameters");
	await assert.rejects(h.service.openPreview(caller, { path: "game.html", query: "x".repeat(2001) }), { code: "BAD_ARGS" });
	// A normal tab on a page served from this computer is told to use a preview for workspace HTML.
	const other = h.caller("preview-query-tab");
	assert.match(await h.service.openTab(other, { url: h.site.base + "/" }), /served from this computer.*browser_preview/s);
	assert.match(await h.service.navigate(other, { url: h.site.base + "/terms" }), /served from this computer/);
});

test("server previews: a project's own web server on this computer runs in the offline preview browser, reaching only its origin", async (t) => {
	const h = await setup();
	const project = await startProjectServer(h.site.base);
	t.after(async () => { await h.teardown(); await project.close().catch(() => {}); });
	const caller = h.caller("server-preview");
	const text = async () => h.service.observe(caller, { mode: "text" });
	const settled = async () => {
		for (let i = 0; i < 50; i++) {
			const page = await text();
			if (/post=/.test(page) && /ws=closed/.test(page)) return page;
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		return text();
	};

	// Only http addresses on this computer, given instead of (not with) a workspace path.
	assert.equal(resolveServerPreview("http://0.0.0.0:5173/app?x=1#y").url, "http://127.0.0.1:5173/app");
	assert.equal(resolveServerPreview("http://0.0.0.0:5173/app?x=1#y").search, "?x=1#y");
	assert.equal(resolveServerPreview("http://localhost:3000").origin, "http://localhost:3000");
	assert.equal(resolveServerPreview("http://[::1]:8080/").origin, "http://[::1]:8080");
	for (const url of ["https://127.0.0.1:5173/", "http://example.com/", "http://10.0.0.1:8080/", "http://user:pw@127.0.0.1:5173/", "ftp://127.0.0.1/", "127.0.0.1:5173", "http://127.0.0.1.example.com/"]) {
		await assert.rejects(h.service.openPreview(caller, { url }), { code: "BAD_PREVIEW_URL" }, url);
	}
	await assert.rejects(h.service.openPreview(caller, {}), { code: "BAD_ARGS" });
	await assert.rejects(h.service.openPreview(caller, { url: project.base, path: "index.html" }), { code: "BAD_ARGS" });
	await assert.rejects(h.service.openPreview(caller, { url: project.base, assets_dir: "." }), { code: "BAD_ARGS" });
	await assert.rejects(h.service.openPreview(caller, { url: "http://127.0.0.1:" + await closedPort() + "/" }), { code: "PREVIEW_NOT_AVAILABLE" });
	assert.equal([...h.service.profiles.values()].some((entry) => entry.preview), false, "failed opens leave no preview browser");

	const opened = await h.service.openPreview(caller, { url: project.base + "/?mode=a", query: "seed=7#x" });
	assert.match(opened, /Opened a preview of http:\/\/127\.0\.0\.1:\d+\/\?mode=a&seed=7#x in tab t_[a-f0-9]+, fetched from the web server/);
	assert.match(opened, /Only http:\/\/127\.0\.0\.1:\d+ is reachable from this tab/);
	const entry = [...h.service.profiles.values()].find((profile) => profile.preview);
	assert.equal(entry.preview.server, true);
	let page = await settled();
	assert.match(page, /App loaded gz=decoded post=hello other-port=blocked redirect-away=blocked redirect-same=followed mode=a seed=7 hash=#x/);
	assert.match(page, /ws=closed/);
	assert.equal(project.requests.filter((r) => r === "POST /api").length, 1, "same-origin requests, POSTs included, reach the server once");
	assert.equal(project.requests.some((r) => r.startsWith("GET /hmr")), false, "WebSockets never reach the server");

	const diagnostics = await h.service.observe(caller, { mode: "diagnostics" });
	assert.match(diagnostics, /JavaScript error: server fixture error/);
	assert.match(diagnostics, /Console warning: server fixture warning/);
	assert.match(diagnostics, /HTTP 404.*\/missing\.js/);
	assert.match(diagnostics, /Request failed.*http:\/\/127\.0\.0\.1:\d+/, "a blocked request to another port is reported");

	// Edits on the server show after a reload; same-origin redirects are followed.
	project.setLabel("App updated");
	await h.service.navigate(caller, { direction: "reload" });
	assert.match(await settled(), /App updated gz=decoded post=hello/);
	await h.service.navigate(caller, { url: project.base + "/old" });
	assert.match(await settled(), /App updated .* mode=moved/);
	await assert.rejects(h.service.navigate(caller, { url: h.site.base + "/" }), { code: "PREVIEW_URL", message: /reaches only http:\/\/127\.0\.0\.1:\d+/ });

	// The server stops: a reload says so instead of showing a blank page.
	await project.close();
	await assert.rejects(h.service.navigate(caller, { direction: "reload" }), { code: "PREVIEW_NOT_AVAILABLE", message: /Nothing answered at http:\/\/127\.0\.0\.1:\d+/ });
	await h.service.disposeSessionPreviews(caller.session);
	assert.equal(h.service.profiles.has(entry.name), false);
	assert.equal(existsSync(entry.dir), false);
});
