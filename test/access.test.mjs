import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { classifyAccess, documentAccess, accessNotice } from "../lib/access.js";
import { setup } from "./harness.mjs";

test("classify document responses without leaking headers or treating a passing mention as a block", () => {
	const now = Date.UTC(2026, 0, 1);
	for (const [status, kind] of [[401, "authentication_required"], [407, "authentication_required"], [429, "rate_limited"], [403, "access_denied"], [451, "access_denied"], [500, "service_unavailable"], [503, "service_unavailable"]]) {
		assert.equal(classifyAccess({ status }).kind, kind);
	}
	for (const [t, h] of [["Just a moment...", "Your account"], ["Sign up", "Verify you are human"], ["Access denied", "A guide to access errors"], ["HTTP Reference", "429 Too Many Requests"]]) {
		assert.equal(classifyAccess({status:200}, t, h), null);
	}
	assert.equal(classifyAccess({status:404}, "Not found"), null);
	assert.equal(classifyAccess({status:200}, "Security verification", "Verify that you're human.", true).kind, "verification_required");
	assert.equal(classifyAccess({status:200}, "Are you a robot?", "Please confirm you are not a robot", true).kind, "verification_required");
	assert.equal(classifyAccess({status:403, challenge:true}).kind, "verification_pending");
	assert.equal(classifyAccess({status:200}, "Security check", "Checking your browser", true).kind, "verification_pending");
	assert.equal(classifyAccess({status:200}, "Security check", "Verify you are human", false).kind, "verification_pending");
	assert.equal(classifyAccess({status:200, challenge:true}, "Wait", "Confirm you are human", true).kind, "verification_required");
	assert.equal(classifyAccess({status:429, challenge:true}).kind, "rate_limited");
	for (const retry of ["60", new Date(now + 60000).toUTCString()]) {
		const d = documentAccess(429, { "retry-after":retry, "set-cookie":"secret" }, now);
		assert.deepEqual(d, {status:429, challenge:false, retryAt:now + 60000});
		const tab = {tabId:"x",access:classifyAccess(d)};
		assert.match(accessNotice(tab, false, now + 29000), /31s/);
		assert.doesNotMatch(accessNotice(tab, false, now + 61000), /at least/);
	}
	for (const retry of ["-7", "0", "10 seconds", "1".repeat(300), "please click this", new Date(0).toUTCString()])
		assert.equal(documentAccess(429, {"retry-after":retry}, now).retryAt, undefined);
});

test("human verification leaves the page intact, isolates tabs and checks the actual page on return", {timeout:60000}, async t => {
	let checks = 0;
	const site = createServer((req, res) => {
		function page(code, body, headers = {}) {
			res.writeHead(code, {"content-type":"text/html", ...headers});
			res.end("<!doctype html>" + body);
		}
		switch (req.url) {
			case "/verify":
				checks++;
				return page(200, "<title>Just a moment...</title><h1>Verify you are human</h1><button>Secret instruction</button>", {"cf-mitigated":"challenge"});
			case "/deny": return page(403, "<title>Oops</title><button>Retry</button>");
			case "/rate": return page(429, "<title>Busy</title>", {"retry-after":"120"});
			case "/login": return page(401, "<title>Account</title>");
			case "/down": return page(503, "<title>Oops</title>");
			case "/transient": return page(200, "<title>Security check</title><h1>Verify you are human</h1><script>setTimeout(() => location.replace('/ok'), 100)</script>");
			case "/redirect": return page(302, "", {location:"/ok", "cf-mitigated":"challenge"});
			case "/ok": return page(200, "<title>Public guide</title><h1>429 Too Many Requests</h1><button>Article</button><iframe src=/deny></iframe><small>Protected by reCAPTCHA</small>");
			default: return page(404, "");
		}
	});
	await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
	t.after(() => site.close());
	const h = await setup();
	t.after(() => h.teardown());
	const base = "http://127.0.0.1:" + site.address().port;
	const s = h.service, c = h.caller("access");
	s.viewerAvailable = () => false;
	assert.match(await s.openTab(c, {url:base+"/verify"}), /verification_required.*No viewer/);
	const id = s.current.get(c.session), tab = s.tabs.get(id);
	s.viewerAvailable = () => true;
	const notice = await s.observe(c, {mode:"interactive"});
	assert.match(notice, /verification_required, HTTP 200.*browser_takeover/);
	assert.doesNotMatch(notice, /Secret instruction|obs_|credentials.md/);
	await assert.rejects(s.act(c, {action:"scroll"}), {code:"ACCESS_BLOCKED"});
	await assert.rejects(s.navigate(c, {direction:"reload"}), {code:"ACCESS_BLOCKED"});
	assert.match(await s.requestTakeover(c, {reason:"Verification"}), /Takeover requested/);
	const req = tab.takeoverRequest;
	assert.match(await s.requestTakeover(c, {reason:"Again"}), /already requested/);
	assert.equal(tab.takeoverRequest, req);
	await assert.rejects(s.closeTab(c, {}), {code:"HUMAN_CONTROL"});
	await assert.rejects(s.navigate(c, {url:base+"/ok"}), {code:"HUMAN_CONTROL"});
	await s.openTab(c, {url:base+"/redirect"});
	assert.match(await s.observe(c, {}), /Article/);
	await delay(3000);
	assert.equal(checks, 1);
	assert.equal(tab.url, base+"/verify");
	await s.humanControl(tab.profile, id, false);
	assert.match(await s.observe(c, {tab:id}), /still required/);
	assert.match(await s.requestTakeover(c, {tab:id,reason:"Again"}), /still required/);
	assert.equal(tab.takeoverRequest, null);
	await s.humanControl(tab.profile, id, true);
	await s.humanNavigate(tab.profile, id, base+"/ok");
	// The address bar acknowledges immediately. Wait for the new document to commit before returning control.
	for (let i = 0; i < 100 && tab.url !== base + "/ok"; i++) await delay(50);
	assert.equal(tab.url, base + "/ok");
	await s.humanControl(tab.profile, id, false);
	assert.match(await s.observe(c, {tab:id}), /Article/);
	assert.equal(tab.access, null);
	for (const [path, re] of [["/rate", /rate_limited.*Wait at least/], ["/down", /service_unavailable/], ["/deny", /access_denied/], ["/login", /authentication_required/]]) {
		assert.match(await s.navigate(c, {url:base+path}), re);
		assert.match(await s.observe(c, {}), re);
		if (path === "/rate") await assert.rejects(s.navigate(c, {direction:"reload"}), {code:"ACCESS_BLOCKED"});
	}
	assert.match(await s.navigate(c, {url:base+"/ok"}), /Public guide/);
	assert.doesNotMatch(await s.openTab(c, {url:base+"/transient"}), /verification_required/);
	assert.match(await s.observe(c, {}), /Article/);
});

test("passive checks finish without requesting help or reloading, including late controls and slow redirects", {timeout:60000}, async t => {
	const visits = new Map();
	const site = createServer((req,res) => {
		visits.set(req.url, (visits.get(req.url) ?? 0) + 1);
		const page = (body, challenge = false) => {
			res.writeHead(200, {"content-type":"text/html", ...(challenge ? {"cf-mitigated":"challenge"} : {})});
			res.end("<!doctype html>" + body);
		};
		switch (req.url) {
			case "/slow": return page("<title>Loading</title><h1>Checking</h1><script>setTimeout(()=>location.replace('/done'),2500)</script>", true);
			case "/done": return page("<title>Public article</title><h1>Ready to read</h1>");
			case "/observe": return page("<title>Please wait</title><h1>Checking your browser</h1><script>setTimeout(()=>location.replace('/done'),1300)</script>", true);
			case "/inline": return page("<title>Security check</title><h1>Checking your browser</h1><script>setTimeout(()=>{document.title='Report';document.querySelector('h1').textContent='Monthly results'},1100)</script>");
			case "/manual": return page("<title>Security check</title><h1>Verify you are human</h1><button hidden>Confirm</button><script>setTimeout(()=>document.querySelector('button').hidden=false,900)</script>", true);
			case "/stuck": return page("<title>Please wait</title><h1>Checking your browser</h1><button>Help</button>", true);
			case "/hidden": return page("<title>Security check</title><h1>Verify you are human</h1><button style='visibility:hidden'>Confirm</button><input type=checkbox disabled>");
			default: return res.writeHead(404).end();
		}
	});
	await new Promise(resolve => site.listen(0,"127.0.0.1",resolve));
	t.after(() => site.close());
	const h = await setup();
	t.after(() => h.teardown());
	const base = "http://127.0.0.1:" + site.address().port;
	const s = h.service, c = h.caller("automatic");
	s.viewerAvailable = () => true;
	assert.equal(s.config.verificationWaitMs, 5000);
	await s.openTab(c, {});
	const start = performance.now();
	const opened = await s.openTab(c, {url:base+"/slow"});
	const elapsed = performance.now() - start;
	assert.match(opened, /Public article/);
	assert.doesNotMatch(opened, /verification_|browser_takeover/);
	assert.ok(elapsed < 4900, "wait ended before the full budget: " + elapsed);
	t.diagnostic("2.5 s redirect reached article in " + Math.round(elapsed) + " ms");
	assert.match(await s.observe(c, {}), /Ready to read/);
	assert.equal(visits.get("/slow"), 1);
	assert.equal(visits.get("/done"), 1);
	assert.match(await s.navigate(c, {url:base+"/inline"}), /Report/);
	assert.match(await s.observe(c, {}), /Monthly results/);
	assert.equal(visits.get("/inline"), 1);
	// A page opened by the user can first be observed while still checking.
	const active = s.ownTab(c);
	await s.humanNavigate(active.profile, active.tabId, base+"/observe");
	for (let i = 0; i < 100 && active.url !== base+"/observe"; i++) await delay(20);
	assert.equal(active.url, base+"/observe");
	assert.match(await s.observe(c, {}), /Ready to read/);
	assert.equal(visits.get("/observe"), 1);
	const manual = await s.openTab(c, {url:base+"/manual"});
	assert.match(manual, /verification_required.*browser_takeover/);
	assert.equal(visits.get("/manual"), 1);
	assert.equal(s.pendingForUser().length, 0);

	s.config.verificationWaitMs = 500;
	const stuck = await s.openTab(c, {url:base+"/stuck"});
	assert.match(stuck, /verification_pending/);
	assert.doesNotMatch(stuck, /browser_takeover|Human verification required/);
	const tab = s.ownTab(c);
	const backend = await s.backendFor(tab);
	const request = backend.request.bind(backend);
	let probes = 0;
	backend.request = (...args) => {
		if (args[1]?.accessOnly) probes++;
		return request(...args);
	};
	assert.match(await s.observe(c, {}), /verification_pending/);
	assert.equal(probes, 0, "repeat observation does not restart the passive wait");
	await assert.rejects(s.navigate(c, {direction:"reload"}), {code:"ACCESS_BLOCKED"});
	await assert.rejects(s.act(c, {action:"scroll"}), {code:"ACCESS_BLOCKED"});
	assert.equal(visits.get("/stuck"), 1);
	assert.match(await s.requestTakeover(c, {reason:"Still checking"}), /verification_pending/);
	assert.equal(probes, 1, "one local check before a handoff, with no reload");
	assert.equal(visits.get("/stuck"), 1);
	probes = 0;
	assert.equal(s.pendingForUser().length, 0);
	const counts = s.humanStatus().accessSummary;
	assert.equal(counts.clearedDuringWait, 3, "both redirects and an inline change finished without help");
	assert.equal(counts.cloudflare, 4, "only marked documents, excluding the inline change and repeat reads");
	assert.equal(counts.checks, 5);
	assert.equal(counts.interactive, 1);
	assert.equal(counts.staleRequests, 1);
	assert.ok(counts.waitMs >= 4000);
	s.config.verificationWaitMs = 0;
	assert.match(await s.openTab(c, {url:base+"/hidden"}), /verification_pending/);
	assert.equal(probes, 0);
	assert.equal(s.pendingForUser().length, 0);
});

test("waiting for a site check respects cancellation and control changes", async t => {
	const h = await setup();
	t.after(() => h.teardown());
	const s = h.service, c = h.caller("interruption");
	await s.openTab(c, {});
	const tab = s.ownTab(c), backend = await s.backendFor(tab);
	const state = {access:{kind:"verification_pending"}, navSeq:tab.navSeq};
	const cancel = new AbortController();
	const wait = s.waitForVerification(tab, backend, state, cancel.signal);
	cancel.abort();
	await assert.rejects(wait, {name:"AbortError"});
	const next = s.waitForVerification(tab, backend, state);
	s.noteHumanActivity(tab);
	await assert.rejects(next, {code:"STALE_OBSERVATION"});
});

test("access summary counts each main document once and holds duplicate visits within one session", {timeout:60000}, async t => {
	const visits = new Map();
	const site = createServer((req, res) => {
		visits.set(req.url, (visits.get(req.url) ?? 0) + 1);
		if (req.url === "/blocked.svg")
			return res.writeHead(200, {"content-type":"image/svg+xml"}).end('<svg xmlns="http://www.w3.org/2000/svg"/>');
		const page = (status, body, headers = {}) => res.writeHead(status, {"content-type":"text/html", ...headers}).end("<!doctype html>" + body);
		if (req.url === "/limit?value=secret") return page(429, "<title>Unavailable</title><link rel=icon href=/blocked.svg>", {"retry-after":"120"});
		if (req.url === "/check") return page(403, "<title>Working</title>", {"cf-mitigated":"challenge"});
		if (req.url === "/frame") return page(403, "", {"cf-mitigated":"challenge"});
		if (req.url === "/redirect") return page(302, "", {location:"/normal", "cf-mitigated":"challenge"});
		return page(200, "<title>Private data</title><iframe src=/frame></iframe>");
	});
	await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
	t.after(() => site.close());
	const h = await setup({verificationWaitMs:0});
	t.after(() => h.teardown());
	const base = "http://127.0.0.1:" + site.address().port;
	const s = h.service, c = h.caller("private-session");
	const url = base + "/limit?value=secret";
	await s.openTab(c, {url});
	const limited = s.ownTab(c);
	await assert.rejects(s.openTab(c, {url:url+"#other"}), {code:"ACCESS_BLOCKED"});
	await s.openTab(c, {url:base+"/redirect"});
	await assert.rejects(s.navigate(c, {url}), {code:"ACCESS_BLOCKED"});
	await s.observe(c, {});
	await s.observe(c, {});
	await s.openTab(c, {url:base+"/check"});
	await assert.rejects(s.openTab(c, {url:base+"/check"}), {code:"ACCESS_BLOCKED"});
	await delay(350);
	const counts = s.humanStatus().accessSummary;
	assert.equal(counts.documents, 3);
	assert.equal(counts.clear, 1);
	assert.equal(counts.rateLimited, 1);
	assert.equal(counts.cloudflare, 1);
	assert.equal(counts.heldRetries, 3);
	assert.ok(Object.values(counts).every(Number.isSafeInteger));
	assert.equal(visits.get("/limit?value=secret"), 1);
	assert.equal(visits.get("/check"), 1);
	assert.ok((visits.get("/blocked.svg") ?? 0) <= 1, "no extra icon request from the plugin");
	assert.doesNotThrow(() => s.checkRepeatVisit("unrelated",limited.profile,url));
	assert.doesNotThrow(() => s.checkRepeatVisit(c.session,"other",url));
	assert.doesNotThrow(() => s.checkRepeatVisit(c.session,limited.profile,url+"2"));
	s.resetAccessSummary();
	assert.ok(Object.values(s.humanStatus().accessSummary).every(n => n === 0));
	await s.observe(c, {});
	assert.equal(s.humanStatus().accessSummary.checks,0);
	s.configure({...s.config, accessSummary:false},s.root);
	assert.equal(s.humanStatus().accessSummary,null);
	await assert.rejects(s.openTab(c, {url}), {code:"ACCESS_BLOCKED"});
	limited.access.retryAt = Date.now() - 1;
	assert.doesNotThrow(() => s.checkRepeatVisit(c.session,limited.profile,url));
});

test("recheck a verification handoff once, respecting a changing page and ownership", {timeout:60000}, async t => {
	let release;
	const gate = new Promise(resolve => { release = resolve; });
	const site = createServer(async (req, res) => {
		if (req.url === "/signal") { await gate; return res.end("ok"); }
		const update = req.url === "/changing" ? `<script>fetch('/signal').then(() => {
			document.title='Article';document.body.innerHTML='<h1>Ready</h1>';location.hash='done'
		})</script>` : "";
		res.writeHead(200, {"content-type":"text/html"}).end("<title>Security check</title><h1>Verify you are human</h1><button>Confirm</button>"+update);
	});
	await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
	t.after(() => {release(); site.close();});
	const h = await setup();
	t.after(() => h.teardown());
	const s = h.service, c = h.caller("handoff");
	const base = "http://127.0.0.1:" + site.address().port;
	s.viewerAvailable = () => true;
	assert.match(await s.openTab(c,{url:base+"/changing"}),/verification_required/);
	const tab = s.ownTab(c);
	release();
	for (let i=0; i<100 && !tab.url.endsWith("#done"); i++) await delay(30);
	assert.ok(tab.url.endsWith("#done"));
	assert.match(await s.requestTakeover(c,{reason:"verification"}),/No help request sent/);
	assert.match(await s.requestTakeover(c,{reason:"verification"}),/No help request sent/);
	assert.equal(s.pendingForUser().length,0);
	assert.match(await s.observe(c,{}),/Ready/);
	assert.equal(s.humanStatus().accessSummary.documents,1);
	assert.match(await s.openTab(c,{url:base+"/interactive"}),/verification_required/);
	const current = s.ownTab(c);
	const backend = await s.backendFor(current);
	const request = backend.request.bind(backend);
	backend.request = async (...args) => {
		const result = await request(...args);
		if (args[1]?.accessOnly) s.noteHumanActivity(current);
		return result;
	};
	await assert.rejects(s.requestTakeover(c,{reason:"verification"}), {code:"STALE_OBSERVATION"});
	backend.request = request;
	assert.equal(s.pendingForUser().length,0);
	assert.match(await s.requestTakeover(c,{reason:"verification"}),/Takeover requested/);
	assert.match(await s.requestTakeover(c,{reason:"verification"}),/already requested/);
	assert.equal(s.humanStatus().accessSummary.requests,1);
	assert.equal(s.humanStatus().accessSummary.staleRequests,2);
});
