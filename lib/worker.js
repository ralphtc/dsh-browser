import jpegjs from "jpeg-js";
import { documentAccess, classifyAccess, requestsHuman } from "./access.js";

// dsh-browser backend worker: one child process per browser profile.
//
// Owns one persistent Chromium context (launched here with playwright-core, the
// exact build Playwright MCP depends on) and drives it through Microsoft
// Playwright MCP's official in-process API, createConnection(config,
// contextGetter). MCP provides page snapshots with element references and the
// ref-based actions. This process adds what MCP does not expose:
//   - stable, unguessable tab ids (MCP addresses tabs by shifting indexes);
//   - main-frame navigation counters used to reject stale observations;
//   - download capture with size caps and SHA-256;
//   - narrow, reviewed read-only page inspection (lib/page-functions.js);
//   - simulated human input for tests;
//   - in window mode, one browser window whose tabs are shared by agents and
//     the user (pages asking for a pop-up window get a tab instead), and
//     detection of the user's own clicks and key presses (an isolated-world
//     binding the page's scripts cannot see), so agents pause while the user
//     works in a tab and do not switch tabs under the user's hands.
// Only an allowlist of MCP tools is reachable, and only from the DSH host over
// the IPC channel. browser_evaluate / browser_run_code_unsafe, cookie, storage,
// network and console tools are never forwarded.

import { visualProbe } from "./visual-probe.js";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants, copyFile, link, mkdir, readdir, readFile, rename, rm, stat, writeFile, chmod } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { blurElement, centerInView, collectAlerts, contentWidth, countControls, dateFieldInfo, scrollBox, scrolledTo, scrollList, elementAtPoint, hitCheck, inspectControl, inspectTarget, listFileInputs, locateText, pageMetrics, screenScroll, snapTarget, frameHere, textField, viewText, visibleTextItems, wheelSpot } from "./page-functions.js";
import { SANDBOX_FAILURE } from "./backend.js";
import { parseResponse } from "./mcp-parse.js";
import { pickOption } from "./choose.js";
import { siteOf } from "./policy.js";
import { routePreview, trackPreviewDiagnostics } from "./preview.js";
import { PageAround } from "./around.js";

const require = createRequire(import.meta.url);
const mcpEntry = require.resolve("@playwright/mcp");
const { createConnection } = require(mcpEntry);
const playwright = createRequire(mcpEntry)("playwright-core");

export const MCP_TOOLS = new Set([
	"browser_snapshot", "browser_click", "browser_type", "browser_fill_form", "browser_select_option",
	"browser_press_key", "browser_hover", "browser_file_upload", "browser_handle_dialog", "browser_navigate",
	"browser_navigate_back", "browser_tabs", "browser_take_screenshot", "browser_mouse_click_xy",
	"browser_mouse_move_xy", "browser_mouse_wheel", "browser_wait_for", "browser_drag",
]);

const state = {
	guards: new Map(), // tabId -> click being checked for what it sends (guardStart/guardStop)
	background: new Map(), // site -> endpoints it writes to in the background
	context: null,
	client: null,
	options: null,
	tabs: new Map(), // tabId -> { page, navSeq, openerTabId, dialog }
	marks: new Map(), // tabId -> mark its icon should show (working, ask, you), window mode
	viewers: new Map(), // remote page id -> when it last asked for a picture
	downloads: new Map(), // DevTools download guid -> { tabId, fileName }
	savedFiles: new Map(), // fileName -> { ino, mtimeMs, size } of the file that name currently holds on disk
	ids: new WeakMap(), // page -> tabId
	queue: Promise.resolve(),
	creatingPages: new Set(), // outstanding newTab requests
	requestedPages: new WeakSet(),
	stopping: false,
	browserVersion: "",
	headed: false,
	offscreen: false, // a normal window without a screen, for the side panel
	graphics: null, // what draws that window: "card" or "software"
	acting: 0, // agent operations dispatching input right now
	actingUntil: 0, // input events before this time are attributed to the agent
	lastHuman: 0, // last input or mouse movement by the user in any tab
	frontPage: null, // the tab shown in the window, as far as this process knows
};

// Window mode keeps everything in one window: a page asking window.open for a
// sized pop-up window gets a tab instead (only noopener/noreferrer are kept).
// Sites that open a pop-up with noopener (Google/GitHub SSO widgets) sever the
// opener link, so Playwright's page.opener() comes back null and the pop-up would
// be an ownerless tab; the __dsh_wopen_ts stamp lets the worker re-attach the
// opener by recency when that happens.
const POPUP_AS_TAB = `(() => { const open = window.open; if (typeof open !== "function") return; const wrapped = { open(url, target, features) { try { window.__dsh_wopen_ts = Date.now(); } catch {} const keep = String(features ?? "").match(/\\b(noopener|noreferrer)\\b/gi); return open.call(this, url, target, keep ? keep.join(",") : undefined); } }.open; try { Object.defineProperty(wrapped, "name", { value: "open" }); window.open = wrapped; } catch {} })();`;

/**
 * While the user has used the browser (clicks, keys, scrolling, mouse movement)
 * within this time, agents work in background tabs and never switch the tab the
 * user is looking at; after it, an agent's tab is brought forward so the user
 * can watch it.
 */
export const USER_IDLE_MS = 20_000; // default; Settings → DSH Browser → Advanced → Timings
const userActive = () => Date.now() - state.lastHuman < (state.userIdleMs ?? USER_IDLE_MS);
/**
 * Event kinds that only show the user is present; input kinds also make the agent's
 * observations of that tab stale. "attention" is a click or key press that could not
 * have changed the page (see humanWatch).
 */
const PRESENCE = new Set(["mousemove", "wheel", "attention"]);

const HUMAN_WORLD = "dsh-human-input";
/**
 * Runs in an isolated world: page scripts can neither see nor call the binding.
 * Only trusted (real input device) events are reported: input promptly, presence at
 * most once a second. Chrome also fires mousemove when the page changes under a
 * pointer that is resting still; only a pointer that really moved on screen counts.
 *
 * Input is judged by what it can do, not by its event type, so looking at a tab does
 * not count as working in it: a click into the window to focus it, Alt+Tab, a
 * shortcut or a scroll key changes nothing on the page. A click counts as input when
 * it lands on something actionable (HTML/ARIA interactive semantics or a pointer
 * cursor); a key when it can type or activate. Anything else is attention, and
 * becomes input only if a real effect follows: trusted input/change/submit, a
 * navigation, focus moving to a control, or elements added or removed.
 */
function humanWatch() {
	const ACTIONABLE = "a[href],area[href],button,input:not([type=hidden]),select,textarea,label,summary,option,[contenteditable]:not([contenteditable=false]),[onclick],[tabindex]:not([tabindex='-1']),"
		+ "[role=button],[role=link],[role=checkbox],[role=radio],[role=switch],[role=tab],[role=option],[role=combobox],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=slider],[role=spinbutton],[role=textbox],[role=searchbox],[role=treeitem]";
	// UI Events modifier keys: pressed alone they type or activate nothing.
	const MODIFIERS = new Set(["Alt", "AltGraph", "CapsLock", "Control", "Fn", "FnLock", "Hyper", "Meta", "NumLock", "OS", "ScrollLock", "Shift", "Super", "Symbol", "SymbolLock"]);
	const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "]);
	const element = (node) => node instanceof Element ? node : node?.parentElement ?? null;
	const editable = (el) => !!el && (el.isContentEditable || el.matches("input:not([type=hidden]),textarea,select"));
	const actionable = (el) => !!el && (!!el.closest(ACTIONABLE) || getComputedStyle(el).cursor === "pointer");
	const intent = (e) => {
		const el = element(e.composedPath?.()[0] ?? e.target);
		if (e.type === "pointerdown") return actionable(el);
		if (MODIFIERS.has(e.key)) return false;
		if ((e.ctrlKey || e.altKey || e.metaKey) && !editable(el)) return false; // window, browser and copy shortcuts
		if (SCROLL_KEYS.has(e.key) && !editable(el) && !actionable(el)) return false;
		return true;
	};
	const last = {};
	const report = (kind, presence) => {
		const now = Date.now(), key = presence ? "presence" : "input";
		if (now - (last[key] || 0) < (presence ? 1000 : 400)) return;
		last[key] = now;
		try { __dshHuman(kind); } catch {}
	};
	let armedUntil = 0, mutations = null;
	const disarm = () => { armedUntil = 0; mutations?.disconnect(); mutations = null; };
	const effect = (kind) => { if (Date.now() < armedUntil) { disarm(); report(kind, false); } };
	const arm = () => {
		armedUntil = Date.now() + 1500;
		if (mutations || !document.documentElement) return;
		mutations = new MutationObserver((records) => {
			// The agent-tab mark's own icon link is not a change to the page.
			if (records.some((r) => [...r.addedNodes, ...r.removedNodes].some((n) => n instanceof Element && !n.matches("link[data-dsh-mark]")))) effect("effect:dom");
		});
		mutations.observe(document.documentElement, { childList: true, subtree: true });
		setTimeout(() => { if (Date.now() >= armedUntil) disarm(); }, 1600);
	};
	const opts = { capture: true, passive: true };
	for (const type of ["pointerdown", "keydown"]) addEventListener(type, (e) => {
		if (!e.isTrusted) return;
		if (intent(e)) { disarm(); report(type, false); } else { report("attention", true); arm(); }
	}, opts);
	for (const type of ["input", "change", "submit"]) addEventListener(type, (e) => { if (e.isTrusted) effect("effect:" + type); }, opts);
	addEventListener("focusin", (e) => { if (e.isTrusted && actionable(element(e.target))) effect("effect:focus"); }, opts);
	addEventListener("pagehide", () => effect("effect:navigation"), opts);
	addEventListener("mousemove", (e) => { if (e.isTrusted) report("mousemove:" + e.screenX + "," + e.screenY, true); }, opts);
	addEventListener("wheel", (e) => { if (e.isTrusted) report("wheel", true); }, opts);
}
const HUMAN_WATCH = `(${humanWatch})();`;

function send(message) {
	if (process.connected) process.send(message);
}

function emit(event, data) {
	send({ event, data });
}

class WorkerError extends Error {
	constructor(code, message) { super(message); this.code = code; }
}

function tabOf(tabId) {
	const tab = state.tabs.get(tabId);
	if (!tab || tab.page.isClosed()) throw new WorkerError("TAB_GONE", "The tab is closed.");
	return tab;
}

async function acting(fn) {
	state.acting++;
	try { return await fn(); } finally { state.acting--; state.actingUntil = Date.now() + 600; }
}

/** MCP tools that read the page without dispatching input. */
const READ_ONLY_TOOLS = new Set(["browser_snapshot", "browser_take_screenshot", "browser_tabs", "browser_wait_for"]);

function serial(fn, { input = true } = {}) {
	const op = input ? () => acting(fn) : fn;
	const run = state.queue.then(op, op);
	state.queue = run.catch(() => {});
	return run;
}

function withTimeout(promise, ms, code, message) {
	let timer;
	return Promise.race([
		promise.finally(() => clearTimeout(timer)),
		new Promise((_, reject) => { timer = setTimeout(() => reject(new WorkerError(code, message)), ms); }),
	]);
}

function trackPage(page) {
	if (state.ids.has(page)) return state.ids.get(page);
	const tabId = "t_" + randomBytes(6).toString("hex");
	state.ids.set(page, tabId);
	const creating = [...state.creatingPages];
	const tab = { page, navSeq: 0, navAt: Date.now(), openerTabId: null, dialog: null, raise: null };
	state.tabs.set(tabId, tab);
	if (state.options.preview) {
		tab.diagnostics = trackPreviewDiagnostics(page, state.options.preview);
		page.once("close",()=>{ if(reusable?.tabId===tabId) forgetDownload(); });
		page.on("download",dl=>inspectPreviewDownload(tabId,dl).catch(()=>{}));
	}
	if (state.headed) {
		// Playwright MCP brings the selected tab to the front before every action.
		// While the user is active, agents keep working in the background (their
		// tabs have a fixed page size, so they render without being shown) and
		// the visible tab is left alone; once the user has been idle for
		// USER_IDLE_MS, the agent's tab is brought forward. Raising on purpose
		// (takeover, Show window) goes through tab.raise.
		const bring = page.bringToFront.bind(page);
		tab.raise = async (why = "shown on request") => {
			state.raises = (state.raises ?? 0) + 1;
			noteChurn("raise", `${tabId} (${why})`);
			await bring();
			state.frontPage = page;
			await unsizePage(page);
		};
		page.bringToFront = async () => {
			if (state.frontPage === page) { follow(null); return; }
			// A tab that draws unseen (its own size) works in the background: the window
			// follows the agent only once it stays on one tab (follow).
			if (await rendering(page)) { if (!userActive()) follow(tab); return; }
			if (userActive()) {
				// A tab without its own size cannot work unseen: wait for the user to pause.
				for (let waited = 0; userActive() && waited < 30000; waited += 250) await new Promise((r) => setTimeout(r, 250));
			}
			await tab.raise("it could not draw in the background");
		};
		watchHuman(page, tabId);
	}
	// Requests that write to the site (POST, PUT, PATCH, DELETE) seen outside a
	// guarded click: the site's background traffic (analytics, autosave), which
	// a guarded click then does not count as its own.
	// The page's own data and document loads in flight (for quiet: content drawn after they return).
	tab.inflight = new Map();
	const loading = (req) => /^(document|xhr|fetch|script)$/.test(req.resourceType());
	page.on("request", (req) => { if (loading(req)) { tab.inflight.set(req, Date.now()); tab.netAt = Date.now(); } });
	const settled = (req) => { if (tab.inflight.delete(req)) tab.netAt = Date.now(); };
	page.on("requestfinished", settled);
	page.on("requestfailed", settled);
	// Playwright MCP intercepts every file chooser (so agents can fill them): the browser's own file dialog never
	// appears for a person's click on an upload button. A click from a remote page gets that page's own file
	// picker (viewerFileChooser); a click in the desktop window gets the desktop's file dialog.
	page.on("filechooser", (chooser) => {
		if (state.acting > 0) return;
		const now = Date.now();
		if (now - (tab.viewerInputAt ?? 0) < 3000) viewerFileChooser(tab, tabId, chooser).catch(() => {});
		else if (state.headed && now - (tab.lastUserInput ?? 0) < 3000) userFileChooser(tab, tabId, chooser).catch((err) => emit("log", { message: "file dialog: " + String(err?.message ?? err).split("\n")[0] }));
	});
	// Loading, as a browser's tab shows it: from the request for a new document until its load event.
	const setLoading = (loading, progress) => {
		if (tab.loading === loading && (!loading || progress <= (tab.progress ?? 0))) return;
		tab.loading = loading; tab.progress = loading ? progress : 1;
		emit("tabState", { tabId, loading, progress: tab.progress });
	};
	tab.setLoading = setLoading;
	const mainNavigation = (req) => { try { return req.isNavigationRequest() && req.frame() === page.mainFrame(); } catch { return false; } };
	page.on("request", (req) => { if (mainNavigation(req)) { tab.navRequest = req; tab.pendingResponse = null; tab.navCommitted = false; setLoading(true, 0.1); } });
	// A failed subresource, redirect or download says nothing about the
	// document the user is looking at. Promote metadata only on commit.
	if (!state.options.preview) page.on("response", (response) => {
		if (response.request() !== tab.navRequest) return;
		const status = response.status();
		if (status === 204 || status === 205 || (status >= 300 && status < 400)) return;
		tab.pendingResponse = documentAccess(status, response.headers());
	});
	page.on("requestfailed", (req) => { if (req === tab.navRequest) { tab.navRequest = null; setLoading(false, 1); } });
	page.on("requestfinished", (req) => {
		// A response that brings no new document (204, a download) never commits: it is not loading any more.
		if (req === tab.navRequest) setTimeout(() => { if (tab.navRequest === req && !tab.navCommitted) { tab.navRequest = null; setLoading(false, 1); } }, 1500);
	});
	page.on("domcontentloaded", () => { if (tab.loading) setLoading(true, 0.7); readTabInfo(tab, tabId); });
	page.on("load", () => { tab.navRequest = null; setLoading(false, 1); readTabInfo(tab, tabId); });
	page.on("request", (req) => {
		if (state.guards.size || !WRITES.has(req.method())) return;
		const site = siteOf(req.url());
		if (!site || site !== siteOf(page.url())) return;
		const seen = state.background.get(site) ?? new Set();
		seen.add(endpointOf(req));
		if (seen.size > 300) seen.delete(seen.values().next().value);
		state.background.set(site, seen);
	});
	page.on("framenavigated", (frame) => {
		if (frame !== page.mainFrame()) return;
		tab.navSeq++;
		tab.navAt = Date.now();
		const newDocument = !!tab.navRequest && !tab.navCommitted;
		if (newDocument) tab.documentResponse = tab.pendingResponse;
		else if (!/^https?:/.test(frame.url())) tab.documentResponse = null;
		tab.pendingResponse = null;
		tab.navCommitted = true;
		if (tab.loading) setLoading(true, 0.3);
		readTabInfo(tab, tabId, 400); // a page that changes its address itself (history API) often changes its title too
		if (tab.mouseHeld) releaseMouse(tab, true).catch(() => {});
		// A file picker the page asked for belongs to the document that asked.
		if (tab.chooser) { tab.chooser = null; emit("fileChooser", { tabId, id: null }); }
		// A history or fragment change has no new HTTP response. Keep the
		// current document's handoff state and do not count a second visit.
		tab.around?.start(tab.navSeq);
		emit("navigated", { tabId, url: frame.url(), navSeq: tab.navSeq,
			sameDocument: !newDocument && /^https?:/.test(frame.url()),
			response: newDocument ? tab.documentResponse : undefined, access: classifyAccess(tab.documentResponse) });
	});
	page.on("dialog", (dialog) => {
		// Recorded; Playwright MCP answers it when it knows the tab (its modal state stays consistent for the
		// agent). A tab MCP has not seen yet (a person's own tab before any agent used the browser) is answered
		// through this handle instead.
		tab.dialogHandle = dialog;
		tab.dialog = { id: (tab.dialogSeq = (tab.dialogSeq ?? 0) + 1), type: dialog.type(), message: String(dialog.message()).slice(0, 500), defaultValue: dialog.type() === "prompt" ? String(dialog.defaultValue()).slice(0, 200) : undefined };
		emit("dialog", { tabId, ...tab.dialog });
	});
	// Main frame id: DevTools download events name the frame they started in.
	state.context.newCDPSession(page).then(async (s) => { try { tab.frameId = (await s.send("Page.getFrameTree")).frameTree.frame.id; } finally { s.detach().catch(() => {}); } }).catch(() => {});
	page.on("crash", () => emit("crashed", { tabId }));
	// A new document has the page's own icon again: put the mark back.
	page.on("domcontentloaded", () => { if (state.marks.has(tabId)) queuePaint(tab, tabId); });
	page.on("close", () => {
		state.tabs.delete(tabId);
		state.marks.delete(tabId);
		emit("tabClosed", { tabId });
	});
	Promise.resolve(page.opener ? page.opener() : null).catch(() => null).then(async (op) => {
		if (page.isClosed()) return;
		const direct = op ? state.ids.get(op) ?? null : null;
		if (!direct && creating.length && !state.requestedPages.has(page)) await Promise.allSettled(creating);
		if (page.isClosed()) return;
		const created = state.requestedPages.has(page);
		tab.openerTabId = direct;
		// A tab opened by an agent's page works like an agent tab.
		if (state.headed && state.tabs.get(direct)?.agent) await agentTab({ tabId }).catch(() => {});
		// Emit immediately (as before) so tab registration is not delayed by the
		// no-opener fallback below.
		// A page newTab created for an agent or the user: no pop-up, and never another tab's (the
		// no-opener fallback below would otherwise hand it to whichever agent tab navigated last).
		// A link a person middle-clicked or Ctrl-clicked opens in the background, as in a browser.
		const click = direct ? state.tabs.get(direct)?.lastViewerClick : null;
		const background = !!click && Date.now() - click.at < 3000 && click.background;
		emit("tabOpened", { tabId, openerTabId: direct, url: page.url(), ...(created && !direct ? { created: true } : {}), ...(background ? { background } : {}) });
		if (direct || created) return;
		// no-opener pop-ups (Google/GitHub SSO widgets open with noopener) sever the
		// opener link, so page.opener() is null. Re-attach the opener by the most
		// reliable available signal:
		//  1. the __dsh_wopen_ts stamp the init script leaves on the page that called
		//     window.open;
		//  2. else the single other real (non-about:blank) tab;
		//  3. else the most recently navigated real tab (within 15 s).
		// The stamp is absent when the widget opens the pop-up another way (e.g. from
		// a cross-origin gapi iframe), which is why the fallbacks exist. Runs after
		// the emit and probes in parallel so it never blocks registration.
		const others = [...state.tabs].filter(([otherId, other]) => otherId !== tabId && !other.page.isClosed());
		const probes = others.map(async ([otherId, other]) => {
			const ts = await withTimeout(other.page.evaluate(() => window.__dsh_wopen_ts ?? 0), 500, "TIMEOUT", "").catch(() => 0);
			return [otherId, typeof ts === "number" ? ts : 0];
		});
		let best = null, bestTs = 0;
		for (const [otherId, ts] of await Promise.all(probes)) if (ts > bestTs) { bestTs = ts; best = otherId; }
		// A person's click a moment ago (a link opened with the middle button or Ctrl, which leaves no opener).
		let clicked = null, clickedAt = 0;
		for (const [otherId, other] of others) { const at = other.lastViewerClick?.at ?? 0; if (at > clickedAt) { clickedAt = at; clicked = otherId; } }
		if (clicked && Date.now() - clickedAt < 3000 && !(best && bestTs > clickedAt)) { best = clicked; bestTs = clickedAt; }
		if (!(best && Date.now() - bestTs < 4000)) {
			best = null;
			const real = others.filter(([, other]) => !/^about:/.test(other.page.url()));
			if (real.length === 1) best = real[0][0];
			else if (real.length > 1) {
				let nav = 0;
				for (const [otherId, other] of real) { const at = other.navAt ?? 0; if (at > nav) { nav = at; best = otherId; } }
				if (!nav || Date.now() - nav >= 15000) best = null;
			}
		}
		if (best) {
			tab.openerTabId = best;
			if (state.headed && state.tabs.get(best)?.agent) await agentTab({ tabId }).catch(() => {});
			const click = state.tabs.get(best)?.lastViewerClick;
			emit("openerResolved", { tabId, openerTabId: best, url: page.url(), ...(click && Date.now() - click.at < 3000 && click.background ? { background: true } : {}) });
		}
	});
	return tabId;
}

async function rendering(page) {
	return (await withTimeout(page.evaluate(() => innerWidth > 0 && innerHeight > 0), 1500, "TIMEOUT", "").catch(() => false)) === true;
}

/**
 * Make a tab draw while it is not the one shown on the desktop: give it a fixed page
 * size (the window's, like agents' tabs) rather than bringing it to the front, so
 * watching or using it from the remote page never switches the desktop window's tab
 * (switching back and forth with an agent's tab made the window flicker). Raising
 * remains the last resort.
 */
async function ensureRendering(tab, { raise = true } = {}) {
	if (!state.headed || !tab.raise || (await rendering(tab.page))) return;
	if (!sizeOf(tab.page)) {
		await sizePage(tab.page, state.agentViewport ?? state.options.viewport);
		tab.sized = true;
		for (let i = 0; i < 10; i++) { if (await rendering(tab.page)) return; await new Promise((r) => setTimeout(r, 50)); }
	}
	// A sized tab that is slow to answer is busy, not hidden: raising it would only switch the
	// window's tab. The remote page never raises (it shows a picture of the tab either way).
	if (raise && !sizeOf(tab.page)) await tab.raise("it could not draw in the background");
}

/**
 * The window follows the agents' tabs, but only one an agent stays on for FOLLOW_MS: an
 * agent going back and forth between tabs (a sign-in pop-up and its page, two agents at
 * once) would otherwise switch the window's tab at nearly every step, which flickers,
 * all the more when those tabs are drawn at different sizes (one for a phone).
 */
const FOLLOW_MS = 2500;
function follow(tab) {
	if (!tab) { clearTimeout(state.followTimer); state.followTimer = 0; state.followTab = null; return; }
	if (state.followTab === tab && state.followTimer) return;
	clearTimeout(state.followTimer);
	state.followTab = tab;
	state.followTimer = setTimeout(() => {
		state.followTimer = 0;
		if (state.followTab !== tab || tab.page.isClosed() || state.frontPage === tab.page || userActive()) return;
		tab.raise("an agent is working in it").catch(() => {});
	}, FOLLOW_MS);
}

/** Log when the window switches tabs, or a page changes size, again and again (evidence for flicker). */
function noteChurn(kind, what) {
	const now = Date.now();
	const log = (state.churn ??= { raise: [], size: [], warned: {} })[kind];
	log.push({ at: now, what });
	while (log.length && now - log[0].at > 10_000) log.shift();
	if (log.length >= 4 && now - (state.churn.warned[kind] ?? 0) > 30_000) {
		state.churn.warned[kind] = now;
		emit("log", { message: `${kind === "raise" ? "the window switched tabs" : "pages were resized"} ${log.length} times in 10 s: ${log.map((x) => x.what).join(", ").slice(0, 400)}` });
	}
}

/**
 * Tab marks (window mode): a coloured dot on the icon of the tab an agent is working in,
 * like the remote viewer's badges. The worker fetches the site's own icon (no canvas, so
 * no cross-origin limits) and draws it with the dot as an SVG; an isolated world swaps
 * the page's icon links for it, so page scripts can see the <link> change but none of
 * this code. The state lives in the document: a reload drops it and the next load puts
 * it back. Bot-check pages are never touched.
 */
const MARK_COLORS = { working: "#1a73e8", ask: "#f9ab00", you: "#1e8e3e" }; // the viewer's badge colours
const MARK_WORLD = "dsh-tab-mark";
const iconCache = new Map(); // icon URL -> data URL of the image, or "" when unusable

/** In the page's isolated world: icon candidates, and whether the page is a bot check. */
function markProbe() {
	if (!/^https?:$/.test(location.protocol)) return { check: false, icons: [] };
	const body = (document.body?.innerText ?? "").trim();
	const text = document.title + "\n" + body.slice(0, 4000);
	// Strong markers name a check page; weak ones count only on
	// a near-empty page. Left out on purpose, because ordinary pages carry them too: the
	// bot-management script many sites load on every page, and captcha notices on forms
	// ("protected by reCAPTCHA"). A page misjudged while it loads is checked again soon.
	const strong = /just a moment\.\.\.|checking your browser|attention required! \| cloudflare|are you a robot|prove[rs]? your humanity|press (and|&) hold/i.test(text)
		|| !!document.querySelector("#challenge-form, [id^='cf-chl'], #px-captcha, .cf-browser-verification");
	const weak = body.length < 1000 && (/verify you are human|ddos-?guard|enable javascript and cookies/i.test(text)
		|| !!document.querySelector("iframe[src*='challenges.cloudflare.com'], iframe[src*='hcaptcha.com/captcha'], iframe[src*='captcha-delivery.com']"));
	const icons = [...document.querySelectorAll("link[rel~='icon' i]:not([data-dsh-mark]), link[data-dsh-rel]")].map((l) => l.href).filter(Boolean);
	return { check: strong || weak, icons: icons.length ? icons : [new URL("/favicon.ico", location.href).href] };
}

/** In the page's isolated world: show `mark.svg` as the tab's icon, or restore the page's own (null). */
function markApply(mark) {
	const root = () => document.head ?? document.documentElement;
	const ours = () => document.querySelector("link[data-dsh-mark]");
	// Turn the page's icon links off (kept, with their rel saved) and keep ours last.
	const fold = () => {
		const link = ours();
		if (!link) return false;
		for (const l of document.querySelectorAll("link[rel~='icon' i]:not([data-dsh-mark])")) { l.dataset.dshRel = l.rel; l.rel = "dsh-icon-off"; }
		if (link.parentNode !== root() || link.nextElementSibling) root().append(link);
		return true;
	};
	if (!mark) {
		globalThis.dshMarkWatch?.disconnect();
		globalThis.dshMarkWatch = null;
		ours()?.remove();
		for (const l of document.querySelectorAll("link[data-dsh-rel]")) { l.rel = l.dataset.dshRel; delete l.dataset.dshRel; }
		return null;
	}
	let link = ours();
	if (!link) { link = document.createElement("link"); link.rel = "icon"; root().append(link); }
	link.dataset.dshMark = mark.kind;
	link.href = mark.svg;
	fold();
	// A page that adds or rewrites its icon later is folded under the mark while it lasts.
	if (!globalThis.dshMarkWatch) {
		globalThis.dshMarkWatch = new MutationObserver(() => { if (!fold()) { globalThis.dshMarkWatch?.disconnect(); globalThis.dshMarkWatch = null; } });
		globalThis.dshMarkWatch.observe(root(), { childList: true, subtree: true, attributes: true, attributeFilter: ["rel", "href"] });
	}
	return mark.kind;
}

/** In the page's isolated world: the kind of mark the tab's icon shows, or null. */
function markRead() {
	return document.querySelector("link[data-dsh-mark]")?.dataset.dshMark ?? null;
}

// Common icon types, for servers that send icons without an image content type.
function sniffImage(buf) {
	if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return "image/x-icon";
	if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
	if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
	if (buf.subarray(0, 3).toString() === "GIF") return "image/gif";
	if (/^\s*(<\?xml|<svg)/i.test(buf.subarray(0, 100).toString())) return "image/svg+xml";
	return "";
}

/** The first usable icon among `urls`, as a data URL ("" when none is). */
async function iconData(urls) {
	if (state.options.preview) return ""; // APIRequestContext does not use the page's routes.
	for (const url of urls.slice(0, 4)) {
		if (!iconCache.has(url)) {
			let data = "";
			try {
				if (url.startsWith("data:image/")) data = url;
				else if (/^https?:/.test(url)) {
					const res = await state.context.request.get(url, { timeout: 4000, maxRedirects: 3, failOnStatusCode: false });
					try {
						const body = res.ok() ? await res.body() : null;
						const declared = (res.headers()["content-type"] ?? "").split(";")[0].trim();
						const type = /^image\//.test(declared) ? declared : body ? sniffImage(body) : "";
						if (body && type && body.length <= 512 * 1024) data = `data:${type};base64,${body.toString("base64")}`;
					} finally { await res.dispose(); }
				}
			} catch { /* unreachable icon: try the next */ }
			if (iconCache.size >= 300) iconCache.clear();
			iconCache.set(url, data);
		}
		if (iconCache.get(url)) return iconCache.get(url);
	}
	return "";
}

const markSvg = (icon, color) => "data:image/svg+xml;base64," + Buffer.from(
	`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${icon ? `<image href="${icon}" width="32" height="32"/><circle cx="24" cy="24" r="7"` : `<circle cx="16" cy="16" r="10"`} fill="${color}" stroke="#fff" stroke-width="2"/></svg>`).toString("base64");

/** In the page's isolated world: the cursor the page shows at a point, the link there and its tooltip. */
function hoverAt([x, y]) {
	let el = document.elementFromPoint(x, y);
	for (let i = 0; el?.shadowRoot && i < 10; i++) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
	if (!el) return { cursor: "default", link: "", title: "" };
	const KEYWORDS = /^(auto|default|none|context-menu|help|pointer|progress|wait|cell|crosshair|text|vertical-text|alias|copy|move|no-drop|not-allowed|grab|grabbing|all-scroll|col-resize|row-resize|n-resize|e-resize|s-resize|w-resize|ne-resize|nw-resize|se-resize|sw-resize|ew-resize|ns-resize|nesw-resize|nwse-resize|zoom-in|zoom-out)$/;
	// A cursor image (url(...) x y, fallback): its keyword fallback.
	let cursor = getComputedStyle(el).cursor.split(",").map((c) => c.trim()).reverse().find((c) => KEYWORDS.test(c)) ?? "auto";
	if (cursor === "auto") {
		const editable = el.isContentEditable || el.matches("textarea, input:not([type]), input[type=text], input[type=search], input[type=email], input[type=url], input[type=tel], input[type=number], input[type=password]");
		let overText = false;
		if (!editable) {
			const range = document.caretRangeFromPoint?.(x, y);
			if (range?.startContainer?.nodeType === 3 && range.startContainer.data.trim()) {
				const r = document.createRange(); r.selectNodeContents(range.startContainer);
				overText = [...r.getClientRects()].some((b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
			}
		}
		cursor = editable || (overText && getComputedStyle(el).userSelect !== "none") ? "text" : "default";
	}
	const link = el.closest("a[href], area[href]");
	const titled = el.closest("[title]");
	return { cursor, link: link?.href ? String(link.href).slice(0, 2000) : "", title: titled && titled !== document.documentElement ? String(titled.getAttribute("title") ?? "").slice(0, 300) : "" };
}

/** In the page's isolated world: the tab's title and its icon candidates, for the remote page's tab strip. */
function tabInfoProbe() {
	const title = String(document.title || "").replace(/\s+/g, " ").trim().slice(0, 200);
	if (!/^https?:$/.test(location.protocol)) return { title, icons: [] };
	const icons = [...document.querySelectorAll("link[rel~='icon' i]:not([data-dsh-mark]), link[data-dsh-rel]")].map((l) => l.href).filter(Boolean);
	const heading = document.querySelector('h1, [role="heading"][aria-level="1"]')?.textContent?.slice(0, 128);
	return { title, heading, icons: icons.length ? icons : [new URL("/favicon.ico", location.href).href] };
}

/** A tab's title and site icon (tabInfo), sent when they change. */
function readTabInfo(tab, tabId, wait = 150) {
	// A page can change its title without drawing (an unread count, a file it was given): while a remote page is
	// open, every tab's title is looked at every few seconds.
	state.titleWatch ??= setInterval(watchTitles, 2500);
	clearTimeout(tab.infoTimer);
	tab.infoTimer = setTimeout(async () => {
		if (tab.page.isClosed()) return;
		const navSeq = tab.navSeq;
		const probe = await inMarkWorld(tab, tabInfoProbe).catch(() => null);
		if (tab.page.isClosed()) return;
		if (!probe) { if (!tab.frameId && (tab.infoTries = (tab.infoTries ?? 0) + 1) < 20) readTabInfo(tab, tabId, 250); return; } // its frame is not known yet
		const history = await (await sessionOf(tab.page).catch(() => null))?.send("Page.getNavigationHistory").catch(() => null);
		// The blank page every new tab starts at is no page to go back to (Chrome does not offer it either).
		const canBack = history ? history.entries.slice(0, history.currentIndex).some((e) => !/^about:blank/.test(e.url)) : true;
		const canForward = history ? history.currentIndex < history.entries.length - 1 : true;
		if (tab.navSeq !== navSeq || tab.page.isClosed()) return;
		// Chrome handles its own icons. Don't send an extra plugin request
		// for the tab strip on an access or error page.
		const blocked = classifyAccess(tab.documentResponse, probe.title, probe.heading);
		const icon = !blocked && probe.icons.length ? await iconData(probe.icons).catch(() => "") : "";
		if (tab.navSeq !== navSeq || tab.page.isClosed()) return;
		const iconKey = icon ? createHash("sha1").update(icon).digest("hex").slice(0, 16) : "";
		if (probe.title === tab.info?.title && iconKey === tab.info?.iconKey && canBack === tab.info?.canBack && canForward === tab.info?.canForward) return;
		const newIcon = iconKey && iconKey !== tab.info?.iconKey;
		tab.info = { title: probe.title, iconKey, canBack, canForward };
		emit("tabInfo", { tabId, title: probe.title, iconKey, canBack, canForward, ...(newIcon ? { icon } : {}) });
	}, wait);
}

async function watchTitles() {
	const watched = [...state.tabs.values()].some((t) => t.streaming) || [...(state.viewers?.values() ?? [])].some((at) => Date.now() - at < 30_000);
	if (!watched) return;
	for (const [tabId, tab] of state.tabs) {
		if (tab.page.isClosed() || tab.dialog) continue;
		if (!tab.info) { readTabInfo(tab, tabId, 0); continue; }
		const title = await withTimeout(inMarkWorld(tab, () => String(document.title || "").replace(/\s+/g, " ").trim().slice(0, 200)), 500, "TIMEOUT", "").catch(() => undefined);
		if (typeof title === "string" && title !== tab.info.title) readTabInfo(tab, tabId, 0);
	}
}

/**
 * In the page's isolated world: arm a note of the next `type` event (contextmenu, keydown) the page gets:
 * whether the page cancelled it (its own menu or shortcut) and, for a menu, what is under the pointer.
 */
function reportArm(type) {
	const report = globalThis.dshReport = { type, seen: false };
	const listener = (e) => {
		if (globalThis.dshReport !== report) { removeEventListener(type, listener, true); return; }
		if (type === "keydown" && /^(Control|Shift|Alt|Meta|AltGraph)$/.test(e.key)) return; // a shortcut's modifiers come first
		removeEventListener(type, listener, true);
		const path = e.composedPath();
		const find = (test) => path.find((n) => n instanceof Element && test(n)) ?? null;
		const link = find((n) => n.matches("a[href], area[href]"));
		const image = find((n) => n.matches("img"));
		const field = find((n) => n.isContentEditable || n.matches("textarea, input:not([type]), input[type=text], input[type=search], input[type=email], input[type=url], input[type=tel], input[type=number], input[type=password]"));
		const selected = field && "selectionStart" in field && field.selectionStart !== null ? field.selectionEnd > field.selectionStart : String(getSelection() ?? "").length > 0;
		// Whether a page listener took it is read from the event itself when asked (reportRead), after them all.
		Object.assign(report, {
			seen: true, event: e,
			link: link?.href ? String(link.href).slice(0, 2000) : "",
			image: image?.currentSrc && /^https?:/.test(image.currentSrc) ? String(image.currentSrc).slice(0, 2000) : "",
			editable: !!field && !field.disabled && !field.readOnly, password: field?.type === "password", selection: !!selected,
		});
	};
	addEventListener(type, listener, true);
	return true;
}
function reportRead() {
	const r = globalThis.dshReport;
	if (!r?.seen) return null;
	globalThis.dshReport = null;
	const { event, ...seen } = r;
	return { ...seen, prevented: event.defaultPrevented };
}

/**
 * In the page's isolated world, at a person's click: a dropdown, date, time or colour field there. Chrome draws their
 * pop-ups outside the page, where its live pictures never show them, so the remote page shows its own (the field is
 * focused instead of clicked) and pickApply sets what was chosen.
 */
function pickerAt([x, y]) {
	let el = document.elementFromPoint(x, y);
	for (let i = 0; el?.shadowRoot && i < 10; i++) { const inner = el.shadowRoot.elementFromPoint(x, y); if (!inner || inner === el) break; el = inner; }
	const field = el?.closest?.("select, input[type=date], input[type=time], input[type=datetime-local], input[type=month], input[type=week], input[type=color]");
	if (!field || field.disabled || (field.tagName === "INPUT" && field.readOnly)) return null;
	if (field.tagName === "SELECT" && (field.multiple || field.size > 1)) return null;
	field.focus({ preventScroll: true });
	const r = field.getBoundingClientRect();
	const id = (globalThis.dshPickSeq = (globalThis.dshPickSeq ?? 0) + 1);
	globalThis.dshPick = { id, field };
	const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
	if (field.tagName === "SELECT") {
		return { id, kind: "select", rect, index: field.selectedIndex, options: [...field.options].slice(0, 1000).map((o) => ({
			label: String(o.label || o.text || "").replace(/\s+/g, " ").trim().slice(0, 200), disabled: o.disabled || !!o.closest("optgroup[disabled]"),
			group: o.parentElement?.tagName === "OPTGROUP" ? String(o.parentElement.label ?? "").slice(0, 100) : "",
		})) };
	}
	return { id, kind: field.type, rect, value: field.value, min: field.min, max: field.max, step: field.step };
}

/** In the page's isolated world: set what a person chose in the remote page's picker, as the field's own pop-up would. */
function pickApply({ id, index, value }) {
	const pick = globalThis.dshPick;
	if (!pick || pick.id !== id || !pick.field.isConnected) return false;
	const f = pick.field;
	if (f.tagName === "SELECT") {
		if (!(index >= 0 && index < f.options.length) || f.options[index].disabled) return false;
		if (f.selectedIndex === index) return true;
		f.selectedIndex = index;
	} else {
		const before = f.value;
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(f, String(value ?? ""));
		if (f.value === before) return true;
	}
	f.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
	f.dispatchEvent(new Event("change", { bubbles: true }));
	return true;
}

/**
 * In the page's isolated world: find text as a browser's find bar does. Every match is marked and the current one
 * scrolled into view, with CSS highlights (the page's content and selection are not touched). step: 1 the next
 * match, -1 the previous, 0 a new search from the top of the window; an empty query clears the marks.
 */
function findInPage({ query, step }) {
	const ALL = "dsh-find", CURRENT = "dsh-find-current";
	const unmark = () => { try { CSS.highlights.delete(ALL); CSS.highlights.delete(CURRENT); } catch { /* no highlights API */ } };
	let found = globalThis.dshFind;
	if (!query) {
		unmark();
		if (found?.sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== found.sheet);
		globalThis.dshFind = null;
		return { count: 0, index: -1 };
	}
	if (!found) {
		found = globalThis.dshFind = { query: "", ranges: [], index: -1, sheet: null };
		try {
			found.sheet = new CSSStyleSheet();
			found.sheet.replaceSync(`::highlight(${ALL}){background-color:#fde293;color:#202124}::highlight(${CURRENT}){background-color:#ff9632;color:#202124}`);
			document.adoptedStyleSheets = [...document.adoptedStyleSheets, found.sheet];
		} catch { found.sheet = null; }
	}
	const stale = found.ranges[found.index] && !found.ranges[found.index].startContainer.isConnected;
	if (query !== found.query || step === 0 || stale) {
		found.query = query; found.ranges = [];
		const needle = query.toLocaleLowerCase();
		const walker = document.createTreeWalker(document.body ?? document.documentElement, NodeFilter.SHOW_TEXT, { acceptNode: (n) => {
			const p = n.parentElement;
			if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE)$/.test(p.tagName)) return NodeFilter.FILTER_REJECT;
			return p.checkVisibility?.({ visibilityProperty: true }) === false ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
		} });
		for (let n = walker.nextNode(); n && found.ranges.length < 1000; n = walker.nextNode()) {
			const text = n.data.toLocaleLowerCase();
			for (let i = text.indexOf(needle); i >= 0 && found.ranges.length < 1000; i = text.indexOf(needle, i + needle.length)) {
				const range = document.createRange(); range.setStart(n, i); range.setEnd(n, i + needle.length); found.ranges.push(range);
			}
		}
		// As a browser starts: the first match from the top of the window down.
		found.index = found.ranges.length ? Math.max(0, found.ranges.findIndex((r) => r.getBoundingClientRect().bottom >= 0)) : -1;
		if (step < 0 && found.index >= 0) found.index = (found.index - 1 + found.ranges.length) % found.ranges.length;
	} else if (found.ranges.length) found.index = (found.index + step + found.ranges.length) % found.ranges.length;
	unmark();
	if (found.index >= 0) {
		try {
			CSS.highlights.set(ALL, new Highlight(...found.ranges));
			const current = new Highlight(found.ranges[found.index]); current.priority = 1;
			CSS.highlights.set(CURRENT, current);
		} catch { /* no highlights API: the match is still scrolled to */ }
		found.ranges[found.index].startContainer.parentElement?.scrollIntoView({ block: "center", inline: "nearest" });
	}
	return { count: found.ranges.length, index: found.index };
}

/** Run `fn(arg)` in the tab's mark world, one world per document. */
async function inMarkWorld(tab, fn, arg = null) {
	const cdp = await sessionOf(tab.page);
	if (!cdp || !tab.frameId) return undefined;
	for (let attempt = 0; attempt < 2; attempt++) {
		if (tab.markWorld?.navSeq !== tab.navSeq) {
			const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: tab.frameId, worldName: MARK_WORLD });
			tab.markWorld = { navSeq: tab.navSeq, contextId: executionContextId };
		}
		const r = await cdp.send("Runtime.evaluate", { contextId: tab.markWorld.contextId, expression: `(${fn})(${JSON.stringify(arg)})`, returnByValue: true, awaitPromise: true }).catch(() => null);
		if (r && !r.exceptionDetails) return r.result.value;
		tab.markWorld = null; // the document changed under us: once more in a fresh world
	}
	return undefined;
}

/** Bring one tab's icon in line with the mark wanted for it. */
async function paintMark(tabId) {
	const tab = state.tabs.get(tabId);
	if (!tab || tab.page.isClosed()) return "gone";
	const kind = state.marks.get(tabId);
	if (!kind) return (await inMarkWorld(tab, markApply)) === null ? "cleared" : "retry";
	const probe = await inMarkWorld(tab, markProbe);
	if (!probe) return "retry";
	if (probe.check || classifyAccess(tab.documentResponse)) { await inMarkWorld(tab, markApply); return "check"; }
	const svg = markSvg(await iconData(probe.icons), MARK_COLORS[kind]);
	if (state.marks.get(tabId) !== kind) return "changed";
	return (await inMarkWorld(tab, markApply, { kind, svg })) === kind ? "marked" : "retry";
}

/** Paint calls for one tab run one after another. */
function queuePaint(tab, tabId) {
	tab.markChain = (tab.markChain ?? Promise.resolve()).then(() => paintMark(tabId), () => paintMark(tabId));
	return tab.markChain.catch(() => "retry");
}

/**
 * Self-healing: every MARK_VERIFY_MS each marked tab is checked and repainted when its
 * page no longer shows the mark, whatever dropped it (a load the repaint missed, a site
 * that rewrites its head, a bot check that passed in place). Unchanged pages cost one
 * small read each.
 */
const MARK_VERIFY_MS = 2000;
function verifyMarks() {
	for (const [tabId, kind] of state.marks) {
		const tab = state.tabs.get(tabId);
		if (!tab || tab.page.isClosed() || tab.markVerifying) continue;
		tab.markVerifying = true;
		tab.markChain = (tab.markChain ?? Promise.resolve()).catch(() => {})
			.then(async () => { if (state.marks.get(tabId) === kind && (await inMarkWorld(tab, markRead)) !== kind) await paintMark(tabId); })
			.catch(() => {}).finally(() => { tab.markVerifying = false; });
	}
}

async function marks({ marks: wanted }) {
	const next = new Map((wanted ?? []).filter((m) => MARK_COLORS[m.kind] && state.tabs.has(m.tabId)).map((m) => [m.tabId, m.kind]));
	const changed = [...new Set([...state.marks.keys(), ...next.keys()])].filter((id) => state.marks.get(id) !== next.get(id) && state.tabs.has(id));
	state.marks = next;
	if (!state.markTimer) { state.markTimer = setInterval(verifyMarks, MARK_VERIFY_MS); state.markTimer.unref?.(); }
	const results = await Promise.all(changed.map((id) => queuePaint(state.tabs.get(id), id)));
	return { retry: results.includes("retry"), results: Object.fromEntries(changed.map((id, i) => [id, results[i]])) };
}

/** Tests and diagnostics: the mark each tab's icon shows. */
async function markState() {
	const out = {};
	for (const [tabId, tab] of state.tabs) out[tabId] = tab.page.isClosed() ? null : await inMarkWorld(tab, markRead) ?? null;
	return out;
}

/** Tests: the rel of each icon-related link of a tab's page, in document order. */
async function iconLinks({ tabId }) {
	const tab = tabOf(tabId);
	return inMarkWorld(tab, () => [...document.querySelectorAll("link[rel~='icon' i], link[data-dsh-rel], link[data-dsh-mark]")].map((l) => (l.hasAttribute("data-dsh-mark") ? "mark:" : "") + l.rel));
}

async function watchHuman(page, tabId) {
	try {
		const cdp = await state.context.newCDPSession(page);
		cdp.on("Runtime.bindingCalled", (e) => {
			if (e.name !== "__dshHuman" || state.acting > 0 || Date.now() < state.actingUntil) return;
			let kind = String(e.payload).slice(0, 40);
			const at = /^mousemove:(-?\d+),(-?\d+)$/.exec(kind);
			if (at) {
				// Same screen position as before (even on another page): the pointer is resting, not the user moving it.
				const [x, y] = [Number(at[1]), Number(at[2])];
				const still = state.pointer && Math.abs(state.pointer.x - x) + Math.abs(state.pointer.y - y) <= 2;
				state.pointer = { x, y };
				if (still) return;
				kind = "mousemove";
			}
			if (!PRESENCE.has(kind)) {
				const t = state.tabs.get(tabId);
				if (t) t.lastUserInput = Date.now();

			}
			state.lastHuman = Date.now();
			state.frontPage = page; // the user is looking at this tab
			emit("humanActivity", { tabId, kind, presence: PRESENCE.has(kind) });
		});
		await cdp.send("Runtime.enable");
		await cdp.send("Page.enable");
		await cdp.send("Runtime.addBinding", { name: "__dshHuman", executionContextName: HUMAN_WORLD });
		await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: HUMAN_WATCH, worldName: HUMAN_WORLD, runImmediately: true });
	} catch { /* page closed during setup */ }
}

/**
 * Give a page its own size. In a window, Playwright's setViewportSize also resizes the
 * desktop window to fit that page (with its own guess of the frame size), so sizing one
 * tab (an agent's, or a phone's fit) moved the window, which then resized the others:
 * the window flickered between sizes. Chrome's device-metrics override sizes only the
 * page and leaves the window alone. Headless pages have no window and keep Playwright's.
 */
const pageSizes = new WeakMap(), pageSessions = new WeakMap();
/** One DevTools session per page for sizing and captures (closed with the page). */
async function sessionOf(page) {
	let cdp = pageSessions.get(page);
	if (!cdp) {
		cdp = await (page.context() ?? state.context).newCDPSession(page).catch(() => null);
		if (!cdp) return null;
		pageSessions.set(page, cdp);
		page.once("close", () => cdp.detach().catch(() => {}));
	}
	return cdp;
}
/** Whether the page is the tab the window is showing (a minimized window shows none). */
async function shown(page) {
	return (await withTimeout(page.evaluate(() => document.visibilityState === "visible"), 800, "TIMEOUT", "").catch(() => false)) === true;
}
/**
 * The tab the window shows never keeps a size of its own: it follows the window like any
 * tab. Chrome resizes a page's on-screen view to its size override for every capture and
 * back (and to a crop area, for captures that use one), so an override on the shown tab
 * made it flicker between sizes whenever pictures were taken, for example every second
 * while a remote page was open. Background tabs keep theirs: it lets them draw unseen,
 * and resizing a view nobody sees shows nothing.
 */
function sizePage(page, size) {
	const set = (sizing.get(page)?.done ?? Promise.resolve()).then(async () => {
		const taking = captures.get(page);
		if (taking?.size) await Promise.race([Promise.allSettled([...taking]), new Promise((r) => setTimeout(r, 500))]);
		await setSize(page, size);
	});
	const turn = { size, done: set.catch(() => {}).then(() => { if (sizing.get(page) === turn) sizing.delete(page); }) };
	sizing.set(page, turn);
	return set;
}
/**
 * Pictures and sizes take turns: Chrome ends a capture by putting back the size the page had when it began, and a click
 * would then land where it does not show. A capture that does not end is not waited for; the size is set again after it.
 */
const sizing = new WeakMap(), captures = new WeakMap(); // page → the last size asked for, until it is set; page → captures under way
async function takePicture(page, take) {
	while (sizing.has(page)) await sizing.get(page).done;
	const before = sizeOf(page), under = captures.get(page) ?? new Set(), taking = take();
	captures.set(page, under.add(taking));
	try { return await taking; }
	finally {
		under.delete(taking);
		const now = sizeOf(page);
		if (now && before && !page.isClosed() && (now.width !== before.width || now.height !== before.height)) await sizePage(page, now).catch(() => {});
	}
}
async function setSize(page, size) {
	if (page.isClosed()) return;
	if (!state.headed) {
		await page.setViewportSize(size);
		if (state.offscreen) await screenBehind(page, size);
		return;
	}
	if (await shown(page)) return unsizePage(page);
	const cdp = await sessionOf(page);
	if (!cdp) return;
	await cdp.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 0, mobile: false, screenWidth: size.width, screenHeight: size.height }).catch(() => {});
	const was = pageSizes.get(page)?.size;
	pageSizes.set(page, { size: { width: size.width, height: size.height } });
	if (was && (was.width !== size.width || was.height !== size.height)) noteChurn("size", `${state.ids.get(page)} ${size.width}x${size.height}`);
}
async function unsizePage(page) {
	if (!pageSizes.has(page) || page.isClosed()) return;
	pageSizes.delete(page);
	await (await sessionOf(page))?.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
}
/**
 * Use the full viewport. A scale override is only safe in headless Chrome. Capturing
 * a clip in a visible Chrome window can resize its contents temporarily.
 */
async function capture(page, { format, quality, viewport, scale }) {
	const cdp = await sessionOf(page);
	if (!cdp) throw new WorkerError("BACKEND_ERROR", "The tab cannot be captured.");
	const taking = takePicture(page, async () => {
		// A clip lies on the page, not on the screen: it begins where the page is scrolled to.
		const from = scale > 1 ? (await cdp.send("Page.getLayoutMetrics")).cssLayoutViewport : null;
		return cdp.send("Page.captureScreenshot", { format, quality, captureBeyondViewport: false, ...(from ? { clip: { x: from.pageX, y: from.pageY, width: viewport.width, height: viewport.height, scale } } : {}) });
	});
	const { data } = await withTimeout(taking, 4000, "TIMEOUT", "The tab did not draw in time.");
	return data;
}

/** Playwright reports a page's own size as the whole screen. A window has a screen around it. */
async function screenBehind(page, size) {
	const screen = screenFor(size);
	await (await sessionOf(page))?.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: 0, mobile: false, screenWidth: screen.width, screenHeight: screen.height }).catch(() => {});
}

/** The size a page was given (null: it follows its window). */
function sizeOf(page) {
	return pageSizes.get(page)?.size ?? page.viewportSize();
}
/** The size it will have once what was asked for is set. */
const nextSizeOf = (page) => sizing.get(page)?.size ?? sizeOf(page);

async function viewportOf(page) {
	return sizeOf(page) ?? await withTimeout(page.evaluate(() => ({ width: innerWidth, height: innerHeight })), 2000, "TIMEOUT", "").catch(() => state.options.viewport);
}

// No original path or bytes reach the workspace, ordinary download handler or
// viewer. Inspect only completed browser-managed files. A short text excerpt
// stays in memory until requested explicitly or the record expires.
const previewLimit=()=>Math.min(8*1024*1024,state.options.downloadMaxBytes);
// One bounded, short-lived buffer per isolated preview worker. Only its originating
// tab can return it to a file control, through the normal upload approval flow.
let inspecting=0, reusable;
function forgetDownload() {
	clearTimeout(reusable?.timer);
	reusable=undefined;
}
async function inspectPreviewDownload(tabId,dl) {
	const result={tabId,fileName:safeFileName(dl.suggestedFilename()).replace(/[\u202a-\u202e\u2066-\u2069]/g,"_")};
	inspecting++;
	try {
		if(!state.options.previewDownloads || inspecting>2) {
			result.reason=state.options.previewDownloads?"concurrency limit":"disabled";
			await dl.cancel().catch(()=>{});
			return;
		}
		const file=await dl.path();
		const info=await stat(file);
		if(!info.isFile() || info.size>previewLimit()) {
			result.reason="size limit exceeded";
			return;
		}
		const bytes=await readFile(file);
		result.size=bytes.length;
		result.sha256=createHash("sha256").update(bytes).digest("hex");
		const page=state.tabs.get(tabId)?.page;
		if(page && !page.isClosed() && new URL(page.url()).origin===state.options.preview.origin) {
			forgetDownload();
			result.token="dl_"+randomBytes(12).toString("hex");
			reusable={tabId,token:result.token,bytes,name:result.fileName,until:Date.now()+120000,
				timer:setTimeout(forgetDownload,120000).unref()};
		}
		if(/\.(?:json|txt|csv|tsv|html?|md|xml)$/i.test(result.fileName) && !bytes.subarray(0,1024).includes(0)) {
			result.excerpt=bytes.subarray(0,1024).toString("utf8");
			result.partial=bytes.length>1024;
		}
	} catch {
		result.reason="blocked, interrupted or too large";
	} finally {
		inspecting--;
		await dl.delete().catch(()=>{});
		emit("previewDownload",result);
	}
}

function safeFileName(name) {
	const base = basename(String(name || "download")).replace(/[\u0000-\u001f<>:"/\\|?*]+/g, "_").replace(/^\.+/, "").slice(0, 120);
	return base || "download";
}

/**
 * Downloads are saved by Chrome itself, with their real names, into the
 * downloads folder (by default ~/Downloads/DSH Browser), so they open from
 * Chrome's download list like in any browser. (Playwright's own capture keeps
 * them as unnamed temporary files that disappear when the browser closes.)
 * The plugin follows them through DevTools download events.
 */

async function setupDownloads() {
	const { downloadsDir } = state.options;
	await mkdir(downloadsDir, { recursive: true, mode: 0o700 });
	// Remember what already occupies each name, so a later download of the same
	// name can keep the earlier file instead of clobbering it (Chrome overwrites
	// a file of the same name in this mode).
	for (const name of await readdir(downloadsDir)) {
		if (name.startsWith(".")) continue; // .dsh-prev/ and friends are ours
		try {
			const info = await stat(join(downloadsDir, name));
			if (!info.isFile()) continue;
			state.savedFiles.set(name, { ino: info.ino, mtimeMs: info.mtimeMs, size: info.size });
		} catch { /* the file vanished while listing */ }
	}
	await mkdir(join(downloadsDir, PREV_DIR), { recursive: true, mode: 0o700 });
	// A browser-level session: a tab's session would end with the tab, and Chrome
	// would fall back to Playwright's temporary unnamed files.
	const cdp = await state.context.browser().newBrowserCDPSession();
	cdp.on("Browser.downloadWillBegin", onDownloadBegin);
	cdp.on("Browser.downloadProgress", (e) => onDownloadProgress(e).catch(() => {}));
	await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadsDir, eventsEnabled: true });
}

const PREV_DIR = ".dsh-prev"; // hidden copies of saved files, so a re-download of the same name can keep the earlier one

function onDownloadBegin({ guid, frameId, suggestedFilename }) {
	const tab = [...state.tabs.entries()].find(([, t]) => t.frameId === frameId);
	const fileName = safeFileName(suggestedFilename);
	// Chrome may reserve a zero-byte target while writing the real file.
	// Leave new names alone and finish any previous-file handling before reading.
	const prior = state.savedFiles.get(fileName);
	const ready = prior && preservePreviousDownload(state.options.downloadsDir, fileName, guid, prior);
	state.downloads.set(guid, { tabId: tab?.[0] ?? null, fileName, ready });
	if (tab) emit("download", { tabId: tab[0], guid, fileName, state: "started" });
}

// Only a known previous download needs staging. Chrome can already have
// replaced it when the event arrives, so compare the staged file to the
// last saved identity before assigning a numbered name.
async function preservePreviousDownload(dir, fileName, guid, saved) {
	const target = join(dir, fileName);
	const shadow = join(dir, PREV_DIR, fileName);
	const ext = extname(fileName), stem = fileName.slice(0, fileName.length - ext.length);
	try {
		const staging = join(dir, PREV_DIR, fileName + ".keep-" + guid.slice(0, 8));
		await rename(target, staging);
		const grabbed = await stat(staging);
		const isEarlier = grabbed.ino === saved.ino && grabbed.mtimeMs === saved.mtimeMs && grabbed.size === saved.size;
		let kept = 0;
		for (let i = 1; i < 1000; i++) {
			try { await stat(join(dir, `${stem} (${i})${ext}`)); kept = i; } catch { break; }
		}
		const older = join(dir, `${stem} (${kept + 1})${ext}`);
		const hasShadow = await stat(shadow).then(() => true, () => false);
		if (isEarlier) {
			await rename(staging, older);
		} else {
			// Never replace a finished download with an earlier placeholder.
			await restoreStagedFile(staging, target);
			if (hasShadow) await copyFile(shadow, older); // the swap already clobbered the earlier file
		}
		state.savedFiles.delete(fileName);
		if (hasShadow) await rm(shadow, { force: true });
	} catch { /* nothing at the path yet: the file lands with the completed event */ }
}

export async function restoreStagedFile(staging, target) {
	try {
		await link(staging, target);
	} catch (err) {
		if (err.code !== "EEXIST") {
			// Some download volumes don't support hard links.
			await copyFile(staging, target, constants.COPYFILE_EXCL).catch(e => {
				if (e.code !== "EEXIST") throw e;
			});
		}
	}
	await rm(staging, { force: true });
}

export async function readCompletedDownload(path, receivedBytes, limit) {
	// DevTools can report completion before Chrome replaces its empty target.
	for (let i = 0; ; i++) {
		try {
			const info = await stat(path);
			if (info.size > limit) return { info };
			if (info.size || !receivedBytes) {
				const content = await readFile(path);
				if (content.length === info.size) return { info, content };
			}
		} catch (err) {
			if (err.code !== "ENOENT") throw err;
		}
		if (i >= 9) throw new Error("The downloaded file did not finish writing.");
		await new Promise(resolve => setTimeout(resolve, 150));
	}
}

async function onDownloadProgress({ guid, state: progress, filePath, receivedBytes }) {
	const record = state.downloads.get(guid);
	if (!record || progress === "inProgress") return;
	state.downloads.delete(guid);
	if (!record.tabId) return;
	if (progress === "canceled") { emit("download", { tabId: record.tabId, guid, fileName: record.fileName, state: "failed", reason: "canceled" }); return; }
	try {
		const path = filePath || join(state.options.downloadsDir, record.fileName);
		await record.ready;
		const { info, content } = await readCompletedDownload(path, receivedBytes, state.options.downloadMaxBytes);
		if (info.size > state.options.downloadMaxBytes) {
			emit("download", { tabId: record.tabId, guid, fileName: record.fileName, state: "rejected", reason: `larger than ${state.options.downloadMaxBytes} bytes`, size: info.size, path });
			return;
		}
		const sha256 = createHash("sha256").update(content).digest("hex");
		state.savedFiles.set(record.fileName, { ino: info.ino, mtimeMs: info.mtimeMs, size: info.size });
		// Keep a hidden copy of this saved file: if a re-download of the same
		// name overwrites it before its own begin event lands, the earlier
		// file can still be kept (see onDownloadBegin).
		try {
			await mkdir(join(state.options.downloadsDir, PREV_DIR), { recursive: true });
			await writeFile(join(state.options.downloadsDir, PREV_DIR, record.fileName), content);
		} catch { /* the shadow copy is best effort */ }
		emit("download", { tabId: record.tabId, guid, fileName: basename(path), path, size: content.length, sha256, state: "saved" });
	} catch (err) {
		emit("download", { tabId: record.tabId, guid, fileName: record.fileName, state: "failed", reason: String(err?.message || err).split("\n")[0] });
	}
}

// Shared launch options for managed and custom Chromium profiles.
export function launchArgs(options, headed) {
	return [
		"--disable-features=Translate,MediaRouter",
		// Pages see the same browser whoever uses it: Chrome does not tell them that software started it.
		"--disable-blink-features=AutomationControlled",
		"--no-first-run",
		"--no-default-browser-check",
		// Whatever scrolls is a layer of its own, as on screens with small pixels: pages in this plugin's side panel are slid by it (around.js).
		...(headed ? [] : ["--enable-prefer-compositing-to-lcd-text"]),
		...(headed ? [`--window-size=${options.window?.width ?? options.viewport.width},${options.window?.height ?? options.viewport.height}`, ...(options.window?.maximized ? ["--start-maximized"] : []), `--class=${WINDOW_CLASS}`] : []),
		"--hide-crash-restore-bubble",
		// Apply the language to every window of this profile.
		...(options.locale ? [`--lang=${String(options.locale).split(",")[0].trim()}`] : []),
		...(options.extraArgs || []),
	];
}

/** The screen a window without a real one is on: a common size, or larger when the page and its window need it. */
export const screenFor = (size) => ({ width: Math.max(1920, size.width + 40), height: Math.max(1080, size.height + 160) });

/** How the side panel's window can be drawn, best first. Every Linux graphics driver offers GL through EGL; software needs no card or driver. */
export const DRAWING = [{ graphics: "card", angle: "gl-egl" }, { graphics: "software", angle: "swiftshader-webgl" }];

/**
 * The side panel's Chrome is a normal window on the display Chrome has built in for computers
 * without a screen. It needs no desktop, and nothing appears on one.
 */
export function offscreenArgs(viewport, angle = DRAWING[0].angle) {
	const screen = screenFor(viewport);
	return [
		"--ozone-platform=headless",
		`--ozone-override-screen-size=${screen.width},${screen.height}`,
		`--window-size=${viewport.width},${viewport.height}`,
		`--use-angle=${angle}`,
		// As for a page without a window: nobody hears it here, the stream has no scrollbars of its
		// own, and the person's pointer is a mouse although this display has no devices.
		"--mute-audio", "--hide-scrollbars",
		"--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
	];
}

/** Whether a graphics card really draws this browser. Chrome also starts when its driver fails, sometimes without any 3D. */
async function drawnByCard(context) {
	const session = await context.browser().newBrowserCDPSession();
	try {
		const { gpu } = await withTimeout(session.send("SystemInfo.getInfo"), 5000, "TIMEOUT", "");
		return gpu?.featureStatus?.gpu_compositing === "enabled" && !/swiftshader|llvmpipe|softpipe/i.test(gpu.auxAttributes?.glRenderer ?? "");
	} catch { return false; }
	finally { await session.detach().catch(() => {}); }
}

/**
 * Start the side panel's window, drawn by the graphics card or else in software. Null when this
 * Chrome cannot open a window without a screen: the caller then starts without a window.
 */
export async function launchOffscreen(chromium, dir, launch, options, byCard = drawnByCard) {
	for (const { graphics, angle } of DRAWING) {
		let started;
		try {
			started = await launchProfile(chromium, dir, { ...launch, headless: false, timeout: 15000, screen: screenFor(options.viewport), args: [...launch.args, ...offscreenArgs(options.viewport, angle)] }, options.allowUnsandboxed);
		} catch (error) {
			if (/sandbox/i.test(String(error?.message))) throw error; // the same without a window
			continue;
		}
		if (graphics !== "card" || await byCard(started.context)) return { ...started, graphics };
		await started.context.close().catch(() => {});
	}
	return null;
}

export const WINDOW_CLASS = "dsh-browser";
export const PROFILE_NAME = "DSH Browser";
const THEME_COLOR = -11703298; // 0xFF4D6BFE, DeepSeek blue, as Chrome stores colours

/**
 * Name the profile "DSH Browser" and give it the DeepSeek blue window colour,
 * before the browser starts (Chrome rewrites these files while running). A
 * colour the user picked in Chrome is kept.
 */
export async function brandProfile(userDataDir, { offscreen = false } = {}) {
	const update = async (file, change) => {
		let data = {};
		try { data = JSON.parse(await readFile(file, "utf8")); } catch (err) { if (err.code !== "ENOENT") return; }
		const before = JSON.stringify(data);
		change(data);
		if (JSON.stringify(data) === before) return;
		await mkdir(dirname(file), { recursive: true, mode: 0o700 });
		await writeFile(file + ".dsh-tmp", JSON.stringify(data), { mode: 0o600 });
		await rename(file + ".dsh-tmp", file);
	};
	await update(join(userDataDir, "Local State"), (d) => {
		const entry = (((d.profile ??= {}).info_cache ??= {}).Default ??= {});
		entry.name = PROFILE_NAME;
		entry.is_using_default_name = false;
	});
	await update(join(userDataDir, "Default", "Preferences"), (d) => {
		const profile = (d.profile ??= {});
		profile.name = PROFILE_NAME;
		// Nobody can see or close a print dialog without a screen, and it would stop the page.
		if (offscreen) (d.printing ??= {}).enabled = false;
		else if (d.printing?.enabled === false) delete d.printing.enabled;
		// A reboot or killed browser leaves "Crashed", which makes Chrome offer to restore pages.
		if (profile.exit_type === "Crashed") profile.exit_type = "Normal";
		profile.using_default_name = false;
		const theme = ((d.browser ??= {}).theme ??= {});
		// Chrome keeps the colour under user_color2 once it has migrated theme settings
		// (any profile a recent Chrome has opened); older builds read user_color.
		if (theme.user_color === undefined && theme.user_color2 === undefined) theme.user_color = theme.user_color2 = THEME_COLOR;
		else if (theme.user_color2 === undefined) theme.user_color2 = theme.user_color;
		// The DSH colour is drawn only in Chrome's own theme mode: in the desktop's GTK or Qt
		// mode Chrome ignores it, and the window and the default avatar turn the desktop's
		// grey. A profile that still has the DSH colour goes back to Chrome's mode on every
		// start (a browser launched outside the plugin can switch it); one whose colour the
		// user changed keeps whatever mode they chose.
		const systemTheme = d.extensions?.theme?.system_theme;
		if (theme.user_color2 === THEME_COLOR && systemTheme !== undefined && systemTheme !== 0) d.extensions.theme.system_theme = 0;
	});
}

export async function launchProfile(chromium, dir, launch, allowUnsandboxed = false) {
	const open = chromiumSandbox => chromium.launchPersistentContext(dir, { ...launch, chromiumSandbox });
	try {
		return { context: await open(true), sandboxed: true };
	} catch (error) {
		// Match diagnostics, never command-line arguments or profile paths.
		if (!SANDBOX_FAILURE.test(String(error?.message))) throw error;
		if (allowUnsandboxed !== true) throw new Error("Chrome sandbox unavailable. Use a sandbox-capable host or system Chrome. Browser launch stopped.");
		emit("log", { message: "Sandbox unavailable. Retrying without isolation by explicit user preference." });
		return { context: await open(false), sandboxed: false };
	}
}

async function start(options) {
	state.userIdleMs = Number.isFinite(options.userIdleMs) ? options.userIdleMs : USER_IDLE_MS;
	state.options = options;
	await mkdir(options.userDataDir, { recursive: true, mode: 0o700 });
	await chmod(options.userDataDir, 0o700);
	await mkdir(options.outputDir, { recursive: true, mode: 0o700 });
	await mkdir(options.stagingDir, { recursive: true, mode: 0o700 });
	state.headed = !options.headless;
	// The window opens as it was last left (size, maximized), so a restart does not resize the
	// agents' pages a moment after they start (a resize can restart a site's checks).
	if (state.headed) try { const w = JSON.parse(await readFile(join(dirname(options.userDataDir), "window.json"), "utf8")); if (w.width >= 320 && w.height >= 240) { options.window = { width: Math.round(w.width), height: Math.round(w.height), maximized: w.state === "maximized" }; state.windowNormal = { width: options.window.width, height: options.window.height }; } } catch { /* first launch */ }
	const launch = {
		headless: options.headless,
		// A window follows its own size, like a normal browser; headless pages use a fixed viewport.
		viewport: state.headed ? null : { width: options.viewport.width, height: options.viewport.height },
		acceptDownloads: !options.preview || !!options.previewDownloads,
		...(options.preview && options.previewDownloads ? { downloadsPath:join(dirname(options.userDataDir),"preview-downloads") } : {}),
		...(options.preview ? { serviceWorkers: "block", offline: true } : {}),
		args: [...launchArgs(options, state.headed), ...(options.preview ? ["--force-webrtc-ip-handling-policy=disable_non_proxied_udp"] : [])],
		handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
	};
	if (options.executablePath) launch.executablePath = options.executablePath;
	if (options.env || options.timezone) launch.env = { ...process.env, ...(options.env ?? {}), ...(options.timezone ? { TZ: options.timezone } : {}) };
	const offscreen = options.headless && options.offscreen === true;
	await brandProfile(options.userDataDir, { offscreen }).catch(() => {});
	let started = offscreen ? await launchOffscreen(playwright.chromium, options.userDataDir, launch, options) : null;
	state.offscreen = !!started;
	state.graphics = started?.graphics ?? null;
	if (state.graphics === "software") emit("log", { message: "No usable graphics card: the browser window is drawn in software." });
	if (offscreen && !started) emit("log", { message: "This browser cannot open a window without a screen: starting headless." });
	started ??= await launchProfile(playwright.chromium, options.userDataDir, launch, options.allowUnsandboxed);
	const { context, sandboxed } = started;
	state.sandboxed = sandboxed;
	state.context = context;
	state.browserVersion = context.browser()?.version() ?? "";
	if (options.preview) {
		await routePreview(context, options.preview, { timeoutMs: options.navigationTimeoutMs });
		if(options.previewDownloads) {
			const session=await context.browser().newBrowserCDPSession();
			session.on("Browser.downloadProgress",({guid,state,receivedBytes,totalBytes})=>{
				if(state==="inProgress" && Math.max(receivedBytes,totalBytes)>previewLimit())
					session.send("Browser.cancelDownload",{guid}).catch(()=>{});
			});
		}
	}
	context.setDefaultTimeout(options.actionTimeoutMs);
	context.setDefaultNavigationTimeout(options.navigationTimeoutMs);
	for (const page of context.pages()) trackPage(page);
	if (state.headed) await context.addInitScript(POPUP_AS_TAB);
	// A page that returns under the id it had is known only once its request answers (see newTab).
	context.on("page", trackPage);
	if (!options.preview) await setupDownloads().catch((err) => emit("log", { message: "downloads: " + String(err?.message ?? err).split("\n")[0] }));
	if (state.headed) await startWindowSizing();
	context.on("close", () => {
		if (!state.stopping) emit("disconnected", { reason: "browser closed" });
		setTimeout(() => process.exit(state.stopping ? 0 : 3), 50);
	});
	const server = await createConnection({
		browser: { isolated: false },
		capabilities: ["core", "vision"],
		snapshot: { mode: "none" },
		imageResponses: "allow",
		outputDir: options.outputDir,
		codegen: "none",
		// settle: MCP's fixed pause after every action (default 500 ms). It then also waits for the
		// requests the action started and for navigations to load, so a short pause is enough.
		timeouts: { action: options.actionTimeoutMs, navigation: options.navigationTimeoutMs, settle: 150 },
		network: !options.preview && options.blockedOrigins?.length ? { blockedOrigins: options.blockedOrigins } : undefined,
	}, async () => context);
	const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
	await server.connect(serverSide);
	const client = new Client({ name: "dsh-browser", version: "0.9.0" });
	await client.connect(clientSide);
	state.client = client;
	state.mcpListed = false; // a new MCP server knows no tab yet (selectTab)
	// MCP watches a page's dialogs and file choosers only from when it lists the page. Listing now, before a
	// person's page can open one, keeps its view whole: a dialog it never saw would block its next tab select
	// (it reads every tab's title, and a page with an open dialog cannot answer).
	await withTimeout(rawMcp("browser_tabs", { action: "list" }), 5000, "TIMEOUT", "").then(() => { state.mcpListed = true; }, () => {});
	// Wait for opener resolution of the initial page.
	await new Promise((r) => setTimeout(r, 20));
	return { browserVersion: state.browserVersion, sandboxed: state.sandboxed, offscreen: state.offscreen, graphics: state.graphics, tabs: listTabs() };
}

function listTabs() {
	const pages = state.context.pages();
	return pages.map((page, index) => {
		const tabId = state.ids.get(page);
		const tab = state.tabs.get(tabId);
		return { tabId, index, url: page.url(), openerTabId: tab?.openerTabId ?? null, navSeq: tab?.navSeq ?? 0, dialog: tab?.dialog ?? null, front: state.frontPage === page };
	}).filter((t) => t.tabId);
}

async function rawMcp(name, args) {
	const result = await state.client.callTool({ name, arguments: args });
	const text = result.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
	const images = result.content.filter((c) => c.type === "image").map((c) => ({ data: c.data, mimeType: c.mimeType }));
	return { text, images, isError: !!result.isError };
}

async function selectTab(tabId) {
	const tab = tabOf(tabId);
	const pages = state.context.pages();
	const index = pages.indexOf(tab.page);
	if (index < 0) throw new WorkerError("TAB_GONE", "The tab is closed.");
	if (pages.length === 1) return tab;
	// Playwright MCP lists the context's pages the first time a tool needs the browser, and selecting a tab is
	// not one: before that it knows no tab at all ("Tab 1 not found"). Listing first makes it read them.
	if (!state.mcpListed) { await rawMcp("browser_tabs", { action: "list" }); state.mcpListed = true; }
	const out = parseResponse(await rawMcp("browser_tabs", { action: "select", index }));
	// Fail closed if MCP's view of the tab list disagrees with the context.
	const current = out.tabs?.find((t) => t.current);
	if (out.error || !current || current.index !== index || (out.tabs && out.tabs.length !== pages.length) || (current.url && current.url !== tab.page.url())) {
		throw new WorkerError("BACKEND_INCONSISTENT", "The browser backend's tab list did not match the requested tab; nothing was done.");
	}
	return tab;
}

/** Marker on the agent cursor overlay; screenshots taken for the agent leave it out. */
const CURSOR_ATTR = "data-dsh-agent-cursor";
const HIDE_CURSOR_CSS = `[${CURSOR_ATTR}]{display:none!important}`;

/**
 * Draw (or move) this tab's agent cursor: a DSH-blue pointer that never takes
 * clicks, so the user's own cursor works as usual. It lives in a closed shadow
 * root, hidden from assistive technology and from the agent's page snapshots.
 * It is placed in page coordinates, so it scrolls with the page and stays on
 * the element the agent used.
 */
function drawCursor([vx, vy, attr]) {
	const x = vx + window.scrollX, y = vy + window.scrollY;
	let host = document.querySelector(`[${attr}]`);
	if (!host) {
		host = document.createElement("div");
		host.setAttribute(attr, "");
		host.setAttribute("aria-hidden", "true");
		host.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;margin:0;z-index:2147483647;pointer-events:none;transition:transform .25s ease-out;contain:layout style";
		const root = host.attachShadow({ mode: "closed" });
		root.innerHTML = `<style>:host{all:initial}svg{display:block;filter:drop-shadow(0 1px 2px rgba(0,0,0,.35))}span{position:absolute;left:18px;top:18px;font:600 10px/1 system-ui,sans-serif;color:#fff;background:#4D6BFE;border-radius:6px;padding:3px 5px;white-space:nowrap}</style><svg width="22" height="24" viewBox="0 0 22 24"><path d="M2 2 L2 19 L6.5 14.8 L9.6 21.5 L12.6 20.1 L9.6 13.5 L15.8 13.5 Z" fill="#4D6BFE" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg><span>DSH</span>`;
		document.documentElement.appendChild(host); // its containing block starts at the document origin
		host.style.transform = `translate(${x}px,${y}px)`;
		return;
	}
	host.style.transform = `translate(${x}px,${y}px)`;
}

/** Someone is watching: the desktop window, or the remote browser page fetched a frame recently. */
const watched = () => state.headed || Date.now() - (state.lastFrameAt ?? 0) < 15000;

/** Move the agent cursor to where the agent is about to act, when someone is watching. */
async function cursorTo(tab, tool, args) {
	if (!watched() || state.options.showCursor === false || tab.page.isClosed()) return;
	let point = null;
	if (typeof args?.target === "string" && /^(f\d+)?e\d+$/.test(args.target)) {
		const locator = tab.page.locator("aria-ref=" + args.target);
		await locator.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
		const box = await locator.boundingBox({ timeout: 1500 }).catch(() => null);
		if (box) point = [box.x + box.width / 2, box.y + box.height / 2];
	} else if (Number.isFinite(args?.x) && Number.isFinite(args?.y)) point = [args.x, args.y];
	if (!point) return;
	await withTimeout(tab.page.evaluate(drawCursor, [point[0], point[1], CURSOR_ATTR]), 1500, "TIMEOUT", "").catch(() => {});
	await new Promise((r) => setTimeout(r, 260)); // let the user see where it goes
}

const CURSOR_TOOLS = new Set(["browser_click", "browser_type", "browser_hover", "browser_select_option", "browser_mouse_click_xy", "browser_mouse_move_xy", "browser_drag", "browser_file_upload"]);

async function mcp({ tabId, tool, args, timeoutMs }) {
	if (!MCP_TOOLS.has(tool)) throw new WorkerError("TOOL_NOT_ALLOWED", `${tool} is not available.`);
	return serial(async () => {
		const tab = await selectTab(tabId);
		const before = tab.navSeq;
		// A click that cannot reach its element would wait out the whole action timeout and
		// say nothing about why: check first, click a control's own top layer where a person
		// would, and name anything else in the way at once.
		const reach = tool === "browser_click" && typeof args?.target === "string" ? await reachable(tab, args.target) : null;
		if (reach?.state === "hidden") throw new WorkerError("NOT_VISIBLE", "The element is not visible (for example in a closed list, a collapsed section or a hidden tab), so it cannot be clicked. Nothing was clicked: open or expand what holds it, or use select for a dropdown option, then observe again.");
		if (reach?.state === "covered" && !reach.related) throw new WorkerError("COVERED", `The element is covered by ${reach.by}, which would take the click. Nothing was clicked: close or answer that first (or click it if it is what you meant), then observe again.`);
		if (CURSOR_TOOLS.has(tool)) await cursorTo(tab, tool, tool === "browser_drag" ? { target: args?.startTarget } : args);
		if (reach?.state === "covered") {
			const locator = await locatorFor(tab.page, args.target);
			await locator.click({ force: true, position: { x: reach.point[0], y: reach.point[1] }, clickCount: args.doubleClick ? 2 : 1, timeout: 3000 });
			return { text: "", navChanged: tab.navSeq !== before, navSeq: tab.navSeq, url: tab.page.isClosed() ? null : tab.page.url(), via: reach.by };
		}
		const res = await withTimeout(rawMcp(tool, args ?? {}), timeoutMs ?? (state.options.actionTimeoutMs + state.options.navigationTimeoutMs + 5000), "TIMEOUT", `${tool} did not finish in time; its effect is unknown.`);
		if (tool === "browser_handle_dialog" && !res.isError) { tab.dialog = null; tab.dialogHandle = null; }
		const parsed = parseResponse(res);
		return { ...parsed, images: res.images, navChanged: tab.navSeq !== before, navSeq: tab.navSeq, url: tab.page.isClosed() ? null : tab.page.url() };
	}, { input: !READ_ONLY_TOOLS.has(tool) });
}

/** hitCheck of a ref, after scrolling it into view if needed; a cover gets ~1.5 s to go away (animations, toasts). null when unknown. */
async function reachable(tab, ref) {
	const locator = await locatorFor(tab.page, ref).catch(() => null);
	if (!locator) return null;
	const check = () => locator.evaluate(hitCheck, undefined, { timeout: 1000 }).catch(() => null);
	const deadline = Date.now() + 1500;
	let res = await check();
	// Give a temporarily hidden control time to appear, without clicking a
	// substitute or expanding anything on the user's behalf.
	if (res?.state === "hidden") {
		// A clipped box can pass Playwright's visibility test. Re-run the
		// same hit test after layout settles, including clipping ancestors.
		const until = Math.min(deadline, Date.now() + 900);
		while (res?.state === "hidden" && Date.now() < until) {
			await new Promise((r) => setTimeout(r, 100));
			res = await check() ?? res;
		}
	}
	if (res?.state === "offscreen") { await locator.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {}); res = await check(); }
	if (res?.state === "offscreen") return null; // still not reachable by scrolling: leave it to the browser's own retries
	// A sticky header or footer over it: from the middle of the view it usually is clear.
	// A sticky header, footer or side panel over it: from another place in the view it usually is
	// clear (the middle, then the top, then the bottom).
	for (const block of ["center", "start", "end"]) {
		if (res?.state !== "covered" || res.related) break;
		await locator.evaluate(centerInView, block, { timeout: 1000 }).catch(() => {});
		res = await check();
	}
	while (res?.state === "covered" && !res.related && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 250));
		res = await check();
	}
	return res;
}

async function locatorFor(page, ref) {
	if (!/^(f\d+)?e\d+$/.test(ref)) throw new WorkerError("BAD_REF", "Invalid element reference.");
	return page.locator("aria-ref=" + ref);
}

async function inspect({ tabId, ref }) {
	const tab = tabOf(tabId);
	const locator = await locatorFor(tab.page, ref);
	try {
		return await locator.evaluate(inspectTarget, undefined, { timeout: 3000 });
	} catch (err) {
		throw new WorkerError("STALE_REF", "The element reference no longer resolves on this page; observe again.");
	}
}

/** The focused element of the page (inspected like a ref target), or null when nothing is focused. */
async function focused({ tabId }) {
	const tab = tabOf(tabId);
	const handle = await tab.page.evaluateHandle(() => { let a = document.activeElement; while (a?.shadowRoot?.activeElement) a = a.shadowRoot.activeElement; return a && a !== document.body && a !== document.documentElement ? a : null; });
	const el = handle.asElement();
	if (!el) { await handle.dispose(); return null; }
	try { return await el.evaluate(inspectTarget); } finally { await handle.dispose(); }
}

/** Keys and text to the focused element, as a keyboard would. */
async function keyboard({ tabId, key, text }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		if (typeof text === "string") await tab.page.keyboard.insertText(text);
		else await tab.page.keyboard.press(key);
		return { ok: true };
	});
}

async function controls({ tabId, refs }) {
	const tab = tabOf(tabId);
	const out = {};
	await Promise.all(refs.slice(0, 200).map(async (ref) => {
		try { out[ref] = await (await locatorFor(tab.page, ref)).evaluate(inspectControl, undefined, { timeout: 1500 }); } catch { /* unresolved */ }
	}));
	return out;
}

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** A request's endpoint with ids generalised: POST jobs.example.com/api/jobs/:id/apply. */
function endpointOf(req) {
	let u;
	try { u = new URL(req.url()); } catch { return req.method() + " ?"; }
	const path = u.pathname.split("/").map((seg) => /^\d+$|^[0-9a-f-]{8,}$|^[A-Za-z0-9_-]{20,}$/i.test(seg) ? ":id" : seg).join("/");
	return `${req.method()} ${u.host}${path}`;
}

/**
 * Guarded click (start): until guardStop, requests from this tab that would
 * write to the page's own site, and are not part of the site's background
 * traffic, are held back (aborted before they leave the browser) and recorded.
 */
async function guardStart({ tabId, allowed = [] }) {
	const tab = tabOf(tabId);
	const site = siteOf(tab.page.url());
	const background = state.background.get(site) ?? new Set();
	const ok = new Set(allowed); // endpoints the user always allows on this site
	const guard = { held: [], last: Date.now() };
	guard.handler = (route) => {
		const req = route.request();
		guard.last = Date.now();
		if (WRITES.has(req.method()) && siteOf(req.url()) === site && req.resourceType() !== "ping" && !background.has(endpointOf(req)) && !ok.has(endpointOf(req))) {
			let bytes = 0;
			try { bytes = req.postDataBuffer()?.length ?? 0; } catch { /* no body */ }
			guard.held.push({ endpoint: endpointOf(req), bytes });
			return route.abort("blockedbyclient").catch(() => {});
		}
		return route.fallback().catch(() => {});
	};
	state.guards.set(tabId, guard);
	await tab.page.route("**/*", guard.handler);
	return { ok: true };
}

/** Guarded click (end): wait while the click is still making requests (bounded), then report what was held back. */
async function guardStop({ tabId, waitMs = 1500, quietMs = 300 }) {
	const tab = tabOf(tabId);
	const guard = state.guards.get(tabId);
	if (!guard) return { held: [] };
	const until = Date.now() + waitMs;
	await new Promise((r) => setTimeout(r, quietMs));
	while (Date.now() < until && Date.now() - guard.last < quietMs) await new Promise((r) => setTimeout(r, 100));
	state.guards.delete(tabId);
	await tab.page.unroute("**/*", guard.handler).catch(() => {});
	return { held: guard.held.slice(0, 6) };
}

/** Visible text items of a tab's page (main frame), from what is drawn. */
async function textItems({ tabId }) {
	const tab = tabOf(tabId);
	return withTimeout(tab.page.evaluate(visibleTextItems, 600), 4000, "TIMEOUT", "").catch(() => []);
}

/** Where a text item seen earlier is now (null when it is gone). */
async function findText({ tabId, text, x, y, floating }) {
	const tab = tabOf(tabId);
	return withTimeout(tab.page.evaluate(locateText, [text, x, y, !!floating]), 4000, "TIMEOUT", "").catch(() => null);
}

/** Settings changed: how long the user must be idle before agents bring their tab forward. */
async function tune({ userIdleMs }) {
	if (Number.isFinite(userIdleMs)) state.userIdleMs = userIdleMs;
	return { ok: true };
}

/**
 * Wait (bounded) for a navigation the agent started to finish loading, so the
 * result describes the new page instead of Chrome's "Loading …" placeholder.
 */
async function settle({ tabId, timeoutMs = 8000, load = true }) {
	const tab = tabOf(tabId);
	const deadline = Date.now() + timeoutMs;
	let seq = tab.navSeq;
	for (;;) {
		const left = deadline - Date.now();
		if (left <= 0 || tab.dialog) break;
		await tab.page.waitForLoadState("domcontentloaded", { timeout: left }).catch(() => {});
		// Redirect chains: wait until no new navigation has started for a moment.
		await new Promise((r) => setTimeout(r, Math.min(400, Math.max(0, deadline - Date.now()))));
		if (tab.navSeq === seq) break;
		seq = tab.navSeq;
	}
	const left = deadline - Date.now();
	// A new document: also give its images and scripts a moment (bounded; some pages never finish loading).
	if (load && left > 0 && !tab.dialog) await tab.page.waitForLoadState("load", { timeout: Math.min(left, 3000) }).catch(() => {});
	return { navSeq: tab.navSeq };
}

async function pageState({ tabId, alerts, accessOnly = false }) {
	const tab = tabOf(tabId);
	const page = tab.page;
	let metrics = null;
	let title = "", heading = "";
	if (!tab.dialog) {
		if (!accessOnly) metrics = await withTimeout(page.evaluate(pageMetrics), 3000, "TIMEOUT", "page did not respond").catch(() => null);
		[title, heading] = await withTimeout(page.evaluate(() => {
			const h = document.querySelector('h1, [role="heading"][aria-level="1"]');
			return [document.title, h?.getClientRects().length ? h.innerText?.slice(0, 128) : ""];
		}), 2000, "TIMEOUT", "").catch(() => ["", ""]);
	}
	const result = { tabId, url: page.url(), title, navSeq: tab.navSeq, dialog: tab.dialog, metrics, frames: page.frames().length };
	if (!state.options.preview && !tab.dialog && /^https?:/.test(result.url))
		result.access = classifyAccess(tab.documentResponse, title, heading);
	// Only inspect visible control presence on a suspected interstitial.
	// No frame traversal, element refs, clicks or navigation during checks.
	if (result.access?.kind === "verification_pending" && requestsHuman(heading)) {
		const hasControl = await withTimeout(page.evaluate(() => {
			const controls = document.querySelectorAll('button, input[type="checkbox"], input[type="submit"], [role="checkbox"], [role="button"]');
			for (let i = 0; i < Math.min(controls.length, 24); i++) {
				const el = controls[i];
				if (!el.matches(":disabled") && !el.closest('[inert], [aria-hidden="true"], [aria-disabled="true"]') &&
					el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return true;
			}
			return false;
		}), 1000, "TIMEOUT", "").catch(() => false);
		if (hasControl && tab.navSeq === result.navSeq) result.access = classifyAccess(tab.documentResponse, title, heading, true);
	}
	if (alerts && !tab.dialog && !result.access) {
		const all = [];
		for (const frame of page.frames().slice(0, 12)) {
			const items = await withTimeout(frame.evaluate(collectAlerts), 2000, "TIMEOUT", "").catch(() => []);
			for (const item of items) all.push({ ...item, frame: frame === page.mainFrame() ? undefined : frame.url() });
		}
		result.alerts = all.slice(0, 30);
	}
	return result;
}

async function fileInputs({ tabId }) {
	const tab = tabOf(tabId);
	const out = [];
	for (const frame of tab.page.frames().slice(0, 12)) {
		const items = await withTimeout(frame.evaluate(listFileInputs), 2000, "TIMEOUT", "").catch(() => []);
		for (const item of items) out.push({ ...item, frame: frame === tab.page.mainFrame() ? "main" : frame.url() });
	}
	return out;
}

async function setInputFiles({ tabId, ref, path }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		const locator = await locatorFor(tab.page, ref);
		await locator.setInputFiles(path, { timeout: state.options.actionTimeoutMs });
		return { ok: true };
	});
}

async function focus({ tabId, ref }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		await (await locatorFor(tab.page, ref)).focus({ timeout: 3000 }).catch(() => { throw new WorkerError("STALE_REF", "The element reference no longer resolves; observe again."); });
		return { ok: true };
	});
}

/** Scroll the list a ref (or the main-frame point x, y) is in, never the page: for long dropdowns. */
async function listScroll({ tabId, ref, x, y, position, smart }) {
	const tab = tabOf(tabId);
	if (ref) return (await locatorFor(tab.page, ref)).evaluate(scrollList, { position, smart }, { timeout: 3000 }).catch(() => null);
	return withTimeout(tab.page.evaluate(scrollList, { xy: [x, y], position, smart }), 3000, "TIMEOUT", "").catch(() => null);
}

async function dateField({ tabId, ref }) {
	const tab = tabOf(tabId);
	return (await locatorFor(tab.page, ref)).evaluate(dateFieldInfo, undefined, { timeout: 3000 }).catch(() => { throw new WorkerError("STALE_REF", "The element reference no longer resolves; observe again."); });
}

async function blur({ tabId, ref }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		return { blurred: await (await locatorFor(tab.page, ref)).evaluate(blurElement, undefined, { timeout: 3000 }).catch(() => false) };
	});
}

async function hasText({ tabId, text }) {
	const tab = tabOf(tabId);
	if (tab.dialog) return { dialog: true };
	const needle = String(text ?? "").slice(0, 200);
	if (!needle) throw new WorkerError("BAD_ARGS", "text is required.");
	for (const frame of tab.page.frames().slice(0, 12)) {
		// Any visible copy counts: the first match is often a hidden one (a closed list, an off-screen menu).
		const visible = await frame.getByText(needle).filter({ visible: true }).count().catch(() => 0);
		if (visible) return { found: true };
	}
	return { found: false };
}

async function pointTarget({ tabId, x, y, exact }) {
	const tab = tabOf(tabId);
	// Into embedded frames (also other sites' frames), so a point inside one is
	// reviewed like any other element; viewport coordinates become the frame's own.
	let frame = tab.page.mainFrame(), px = x, py = y;
	for (let depth = 0; ; depth++) {
		const handle = await frame.evaluateHandle(elementAtPoint, [px, py]);
		const el = handle.asElement();
		if (!el) { await handle.dispose(); return null; }
		try {
			const inner = depth < 4 && await el.evaluate((n) => n.tagName === "IFRAME" || n.tagName === "FRAME") ? await el.contentFrame() : null;
			if (!inner) {
				// Just beside a small control: aim at its centre instead (reported to the agent).
				const snap = exact ? null : await frame.evaluate(snapTarget, [px, py, 12]).catch(() => null);
				if (!snap) return await el.evaluate(inspectTarget);
				const moved = await frame.evaluateHandle(elementAtPoint, [snap.x, snap.y]);
				try {
					const target = moved.asElement();
					const info = target ? await target.evaluate(inspectTarget) : await el.evaluate(inspectTarget);
					return { ...info, snap: { x: snap.x + (x - px), y: snap.y + (y - py) } };
				} finally { await moved.dispose(); }
			}
			const at = await el.evaluate((n) => { const r = n.getBoundingClientRect(), cs = getComputedStyle(n); return { x: r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft), y: r.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop) }; });
			frame = inner; px -= at.x; py -= at.y;
		} finally { await handle.dispose(); }
	}
}

async function navigate({ tabId, direction, url }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		const options = { timeout: state.options.navigationTimeoutMs, waitUntil: "domcontentloaded" };
		let response;
		if (url) response = await tab.page.goto(url, options);
		else if (direction === "forward") response = await tab.page.goForward(options);
		else if (direction === "reload") response = await tab.page.reload(options);
		else throw new WorkerError("BAD_ARGS", "Unknown direction.");
		return { url: tab.page.url(), status: response ? response.status() : null, navSeq: tab.navSeq };
	});
}

/**
 * Scroll. A ref alone brings that element into view. With a direction: the box the ref is
 * in (or the page), or with no ref the page, and when the page cannot move that way the
 * largest box on screen that can (a list or form in its own panel), by the box's own size.
 */
async function scroll({ tabId, ref, direction, amount }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		let box = null;
		if (ref && !direction) {
			await (await locatorFor(tab.page, ref)).scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => { throw new WorkerError("STALE_REF", "The element reference no longer resolves; observe again."); });
		} else {
			const dir = { down: [0, 1], up: [0, -1], right: [1, 0], left: [-1, 0] }[direction ?? "down"] ?? [0, 1];
			const args = [dir[0], dir[1], Math.max(0.1, Math.min(10, Number(amount) || 1))];
			box = ref
				? await (await locatorFor(tab.page, ref)).evaluate(scrollBox, args, { timeout: 3000 }).catch(() => { throw new WorkerError("STALE_REF", "The element reference no longer resolves; observe again."); })
				: await withTimeout(tab.page.evaluate(scrollBox, args), 3000, "TIMEOUT", "page did not respond");
		}
		const metrics = await withTimeout(tab.page.evaluate(pageMetrics), 3000, "TIMEOUT", "page did not respond").catch(() => null);
		// What came into view, as words: reading it needs no screenshot.
		const view = box?.moved ? await withTimeout(tab.page.evaluate(viewText, box.rect ?? null), 3000, "TIMEOUT", "").catch(() => null) : null;
		return { ...metrics, box, view };
	});
}

/**
 * A new agent tab. In window mode it opens behind the tab the user is using
 * while they are active (in front once they have been idle), and gets a fixed
 * page size so it can work while not shown.
 */
async function openAgentPage() {
	const anchor = state.context.pages().find((p) => !p.isClosed());
	if (!state.headed || !anchor) return state.context.newPage();
	const cdp = await state.context.newCDPSession(anchor);
	try {
		const before = new Set(state.context.pages());
		const background = userActive();
		const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background });
		for (const deadline = Date.now() + 10000; Date.now() < deadline;) {
			for (const page of state.context.pages()) {
				if (before.has(page) || page.isClosed()) continue;
				const s = await state.context.newCDPSession(page).catch(() => null);
				const info = s ? await s.send("Target.getTargetInfo").catch(() => null) : null;
				s?.detach().catch(() => {});
				if (info?.targetInfo?.targetId === targetId) {
					if (!background) state.frontPage = page;
					return page;
				}
			}
			await new Promise((r) => setTimeout(r, 50));
		}
		throw new WorkerError("BACKEND_ERROR", "The new tab did not appear.");
	} finally { cdp.detach().catch(() => {}); }
}

/** Mark a tab as an agent's: in window mode it gets a fixed page size so it renders in the background. */
async function agentTab({ tabId }) {
	const tab = tabOf(tabId);
	tab.agent = true;
	if (tab.fit && !tab.fit.managed) await unfitTab(tab);
	if (state.headed && !sizeOf(tab.page)) await sizePage(tab.page, state.agentViewport ?? state.options.viewport);
	return { ok: true };
}

/** Tests: how many times a tab was brought to the front of the desktop window. */
async function raiseCount() { return state.raises ?? 0; }

/** Tests: where this tab's agent cursor is drawn (page coordinates), or null. */
async function cursorPosition({ tabId }) {
	const tab = tabOf(tabId);
	return tab.page.evaluate((attr) => { const el = document.querySelector(`[${attr}]`); return el ? el.style.transform : null; }, CURSOR_ATTR).catch(() => null);
}

/** Tests: treat the user as idle since long ago (real mouse movement on a desktop in use would otherwise interfere). */
async function forgetUserActivity() {
	state.lastHuman = 0;
	return { ok: true };
}

/** Resize the browser window (tests; the user resizes it by hand). */
async function windowSize({ width, height }) {
	const page = state.context.pages().find((p) => !p.isClosed());
	const cdp = await state.context.newCDPSession(page);
	try {
		const { windowId } = await cdp.send("Browser.getWindowForTarget");
		await cdp.send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
		await cdp.send("Browser.setWindowBounds", { windowId, bounds: { width, height } });
		return { ok: true };
	} finally { cdp.detach().catch(() => {}); }
}

/**
 * Wait until the page has finished drawing (bounded): its count of controls (across frames)
 * has not changed for quietMs. Many sites change small things all the time (badges, counters,
 * live updates), so only controls count. The page's own data requests started in the last 2 s
 * are waited for too, but at most netMaxMs: some sites always have one running.
 */
async function quiet({ tabId, quietMs = 400, maxMs = 3000, netMaxMs = 1200 }) {
	const tab = tabOf(tabId);
	const start = Date.now();
	const count = async () => {
		let n = 0;
		for (const frame of tab.page.frames().slice(0, 12)) n += await withTimeout(frame.evaluate(countControls), 600, "TIMEOUT", "").catch(() => 0);
		return n;
	};
	const netBusy = () => { const now = Date.now(); if (now - start > netMaxMs) return false; for (const at of tab.inflight?.values() ?? []) if (now - at < 2000) return true; return false; };
	let last = await count(), stableSince = Date.now();
	while (Date.now() - start < maxMs) {
		await new Promise((r) => setTimeout(r, 120));
		const n = await count();
		if (n !== last) { last = n; stableSince = Date.now(); continue; }
		if (Date.now() - stableSince >= quietMs && !netBusy()) return { quiet: true, waited: Date.now() - start, controls: n };
	}
	return { quiet: Date.now() - stableSince >= quietMs, waited: Date.now() - start, controls: last };
}

/**
 * Choose options of a native <select> (by ref, or the focused one) by their visible text: exact,
 * then starts with, then contains, ignoring case. Sites often hide the real select behind a
 * styled box, where an ordinary select waits for it to become visible until it times out; the
 * choice is made on the element itself (the site still gets its input and change events).
 */
async function selectValue({ tabId, ref, values }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		let loc = null;
		if (ref) loc = await locatorFor(tab.page, ref);
		else for (const frame of tab.page.frames()) { const l = frame.locator("select:focus"); if (await l.count().catch(() => 0)) { loc = l.first(); break; } }
		if (!loc) throw new WorkerError("BAD_ARGS", "No dropdown has keyboard focus.");
		const labels = await loc.evaluate((el) => [...el.options].map((o) => (o.label || o.textContent || "").replace(/\s+/g, " ").trim()), undefined, { timeout: 3000 })
			.catch(() => { throw new WorkerError("STALE_REF", "The dropdown is not on the page any more; observe again."); });
		const want = (Array.isArray(values) ? values : [values]).map((v) => String(v).replace(/\s+/g, " ").trim().toLowerCase());
		const picks = want.map((w) => pickOption(labels, w));
		const unclear = picks.find((p) => p?.ambiguous);
		if (unclear) throw new WorkerError("AMBIGUOUS_OPTION", `No option is exactly ${JSON.stringify(unclear.want)}, and several contain it: ${unclear.ambiguous.slice(0, 12).map((l) => JSON.stringify(l)).join(", ")}. Nothing was chosen; select again with the full text of one.`);
		const missing = want.filter((_, i) => !picks[i]);
		if (missing.length) throw new WorkerError("NO_SUCH_OPTION", `No option matches ${missing.map((m) => JSON.stringify(m)).join(", ")}. Options: ${labels.slice(0, 30).map((l) => JSON.stringify(l)).join(", ")}${labels.length > 30 ? ` (+${labels.length - 30} more)` : ""}.`);
		await loc.selectOption(picks.map((label) => ({ label })), { force: true, timeout: 5000 });
		return { selected: picks };
	}, { input: true });
}

/** Tests: the browser window's bounds. */
async function windowBounds({ tabId } = {}) {
	const page = tabId ? tabOf(tabId).page : state.context.pages().find((p) => !p.isClosed());
	const cdp = await state.context.newCDPSession(page);
	try {
		const { bounds, windowId } = await cdp.send("Browser.getWindowForTarget");
		return tabId ? { ...bounds, windowId } : bounds;
	} finally { cdp.detach().catch(() => {}); }
}

/**
 * Agent tabs have their own page size so they work in the background. Keep it
 * equal to the window's content area, so resizing or maximizing the window
 * resizes the pages in it like any browser.
 */
async function startWindowSizing() {
	let session = null, sessionPage = null, warned = false;
	const windowBounds = async () => {
		const page = sessionPage && !sessionPage.isClosed() ? sessionPage : state.context.pages().find((p) => !p.isClosed());
		if (!page) return null;
		if (page !== sessionPage) { session?.detach().catch(() => {}); session = await state.context.newCDPSession(page); sessionPage = page; }
		return (await session.send("Browser.getWindowForTarget")).bounds;
	};
	// Browser chrome (tab strip, toolbar, borders) around the page. Measured on any
	// shown page without its own size (the first tab, or one the user opened), and
	// remembered between launches; until then a typical value is used.
	const insetFile = join(dirname(state.options.userDataDir), "window-inset.json");
	try { const saved = JSON.parse(await readFile(insetFile, "utf8")); if (saved.width >= 0 && saved.height > 0) state.chromeInset = saved; } catch { /* first launch */ }
	let measured = false;
	const measure = async (b) => {
		for (const page of state.context.pages()) {
			if (page.isClosed() || sizeOf(page)) continue;
			const inner = await withTimeout(page.evaluate(() => ({ width: innerWidth, height: innerHeight })), 1000, "TIMEOUT", "").catch(() => null);
			if (!inner || !(inner.width > 0) || !(inner.height > 0)) continue;
			const inset = { width: Math.max(0, b.width - inner.width), height: Math.max(0, b.height - inner.height) };
			if (inset.height > 400 || inset.width > 200) continue; // a background tab or an odd state, not the frame
			measured = true;
			if (JSON.stringify(inset) !== JSON.stringify(state.chromeInset)) {
				state.chromeInset = inset;
				writeFile(insetFile, JSON.stringify(inset), { mode: 0o600 }).catch(() => {});
			}
			return;
		}
	};
	state.chromeInset ??= { width: 24, height: 112 };
	const w = state.options.window;
	if (w && !w.maximized) state.agentViewport = { width: Math.max(320, w.width - state.chromeInset.width), height: Math.max(240, w.height - state.chromeInset.height) };
	const tick = async () => {
		if (state.stopping) return;
		try {
			const b = await windowBounds();
			if (b && b.windowState === "normal" && !measured) await measure(b);
			// The tab the user switched to in the window: drop its size override (see sizePage).
			for (const tab of [...state.tabs.values()].slice(0, 30)) if (pageSizes.has(tab.page) && await shown(tab.page)) await unsizePage(tab.page);
			if (b && b.windowState !== "minimized" && b.windowState !== "fullscreen") {
				// Maximized: keep the last normal size with it, so the window reopens maximized
				// and un-maximizes to that size (not to the size of the whole screen).
				if (b.windowState === "normal") state.windowNormal = { width: b.width, height: b.height };
				const normal = state.windowNormal ?? { width: b.width, height: b.height };
				const remember = { width: normal.width, height: normal.height, state: b.windowState };
				if (JSON.stringify(remember) !== JSON.stringify(state.windowSaved)) {
					state.windowSaved = remember;
					writeFile(join(dirname(state.options.userDataDir), "window.json"), JSON.stringify(remember), { mode: 0o600 }).catch(() => {});
				}
				const size = { width: Math.max(320, b.width - state.chromeInset.width), height: Math.max(240, b.height - state.chromeInset.height) };
				const current = state.agentViewport ?? state.options.viewport;
				if (size.width !== current.width || size.height !== current.height) {
					state.agentViewport = size;
					for (const tab of state.tabs.values()) if ((tab.agent || tab.sized) && !tab.fit && !tab.page.isClosed()) await sizePage(tab.page, size);
					emit("log", { message: `window ${b.windowState} ${b.width}x${b.height}: agent pages now ${size.width}x${size.height}` });
				}
			}
		} catch (err) {
			session = null; sessionPage = null;
			if (!warned) { warned = true; emit("log", { message: "window sizing: " + String(err?.message ?? err).split("\n")[0] }); }
		}
		state.sizeTimer = setTimeout(tick, 1000);
	};
	tick();
}

async function newTab({ url, human, reuseBlank }) {
	const open = async () => {
		const blank = reuseBlank && state.options.preview && state.context.pages().find((page) => page.url() === "about:blank");
		let page = blank;
		if (!page) {
			const creating = Promise.resolve().then(() => human ? state.context.newPage() : openAgentPage()).then(page => {
				state.requestedPages.add(page);
				return page;
			});
			state.creatingPages.add(creating);
			try { page = await creating; }
			finally { state.creatingPages.delete(creating); }
		}
		const tabId = trackPage(page);
		if (!human) await agentTab({ tabId });
		let response = null;
		// A person's new tab shows at once and loads in place, as in a browser (its loading state shows how far).
		if (url && human) startNavigation(state.tabs.get(tabId), () => page.goto(url, { timeout: state.options.navigationTimeoutMs, waitUntil: "commit" }));
		else if (url) response = await page.goto(url, { timeout: state.options.navigationTimeoutMs, waitUntil: "domcontentloaded" }).catch((err) => ({ error: String(err.message).split("\n")[0] }));
		return { tabId, url: page.url(), status: response && !response.error ? response.status() : null, error: response?.error };
	};
	// A person's page selects no tab in MCP and navigates no existing page: it does not wait for agents' work.
	return human ? open() : serial(open);
}

/**
 * A tab a person just sent somewhere (it answers before its page loads): its new document first. A picture asked
 * for while the old one is being swapped for it can stall until the swap is done.
 */
async function committed(tab, ms = 10000) {
	const pending = () => tab.navPending || (tab.navRequest && !tab.navCommitted);
	const end = Date.now() + ms;
	while (pending() && !tab.page.isClosed() && Date.now() < end) await new Promise((r) => setTimeout(r, 30));
}

/** Start a person's navigation without waiting for it; pictures wait for its new document (committed). */
function startNavigation(tab, go) {
	tab.navPending = true;
	const done = () => { tab.navPending = false; };
	Promise.resolve().then(go).then(done, done);
}

/** A person's address bar: the page starts loading and the answer comes at once (its loading state shows the rest). */
async function humanGo({ tabId, url }) {
	const tab = tabOf(tabId);
	startNavigation(tab, () => tab.page.goto(url, { timeout: state.options.navigationTimeoutMs, waitUntil: "commit" }));
	return { ok: true };
}

async function previewChecks({ tabId }) {
	const tab=tabOf(tabId);
	if (!tab.diagnostics || tab.dialog) return {};
	const report=await withTimeout(tab.page.evaluate(visualProbe,{limit:700}),1100,"TIMEOUT","").catch(()=>({}));
	return {...report,errors:[...tab.diagnostics].filter(line=>!line.startsWith("Console warning")).length};
}

async function previewDiagnostics({ tabId }) {
	const tab = tabOf(tabId);
	if (!tab.diagnostics) throw new WorkerError("NOT_A_PREVIEW", "Diagnostics are available for workspace previews.");
	const status = await withTimeout(tab.page.evaluate(() => ({
		readyState: document.readyState,
		canvases: document.querySelectorAll("canvas").length,
	})), 2000, "TIMEOUT", "").catch(() => null);
	return { status, items: [...tab.diagnostics] };
}

async function closeTab({ tabId }) {
	return serial(async () => {
		const tab = tabOf(tabId);
		const closed = tab.page.close({ runBeforeUnload: false });
		try { await withTimeout(closed, 1500, "TIMEOUT", ""); }
		catch {
			// Chrome can lose the request when the tab's page has only just arrived: the tab stays, and everything
			// after it would wait forever. Asked over the page's own connection it closes.
			if (!tab.page.isClosed()) void state.context.newCDPSession(tab.page).then((cdp) => cdp.send("Page.close")).catch(() => {});
			await withTimeout(closed, 5000, "TIMEOUT", "The tab did not close.");
		}
		return { closed: true };
	});
}

/**
 * A smaller copy of a JPEG for the model: the long edge at most maxEdge pixels (area
 * averaging, so text stays as legible as the size allows). A model's image cost grows
 * with its pixels, and a page screenshot at full window size costs several thousand
 * tokens. Pure JavaScript (Playwright's bundled codec); runs in this worker process.
 */
export function shrinkJpeg(buffer, maxEdge, quality = 72, marks) {
	const src = jpegjs.decode(buffer, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 512 });
	const scale = Math.min(1, maxEdge / Math.max(src.width, src.height));
	if (!(scale < 1)) {
		if(marks?.length) { labelPixels(src,marks,1); buffer=Buffer.from(jpegjs.encode(src,88).data); }
		return { buffer, width: src.width, height: src.height, scale: 1 };
	}
	const w = Math.max(1, Math.round(src.width * scale)), h = Math.max(1, Math.round(src.height * scale));
	const out = new Uint8Array(w * h * 4);
	const fx = src.width / w, fy = src.height / h;
	for (let y = 0; y < h; y++) {
		const y0 = y * fy, y1 = y0 + fy;
		for (let x = 0; x < w; x++) {
			const x0 = x * fx, x1 = x0 + fx;
			let r = 0, g = 0, b = 0, weight = 0;
			for (let sy = Math.floor(y0); sy < Math.min(src.height, Math.ceil(y1)); sy++) {
				const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
				for (let sx = Math.floor(x0); sx < Math.min(src.width, Math.ceil(x1)); sx++) {
					const wgt = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx));
					const i = (sy * src.width + sx) * 4;
					r += src.data[i] * wgt; g += src.data[i + 1] * wgt; b += src.data[i + 2] * wgt; weight += wgt;
				}
			}
			const o = (y * w + x) * 4;
			out[o] = r / weight; out[o + 1] = g / weight; out[o + 2] = b / weight; out[o + 3] = 255;
		}
	}
	if (marks?.length) labelPixels({data:out,width:w,height:h},marks,w/src.width);
	return { buffer: Buffer.from(jpegjs.encode({ data: out, width: w, height: h }, quality).data), width: w, height: h, scale: w / src.width };
}

/** A JPEG's pixel size from its frame header, without decoding it (null if not found). */
export function jpegSize(buf) {
	for (let i = 2; i + 9 < buf.length;) {
		if (buf[i] !== 0xff) return null;
		const marker = buf[i + 1], length = buf.readUInt16BE(i + 2);
		if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
		i += 2 + length;
	}
	return null;
}

/** The copy of a viewport picture the model gets: shrunk to attachMaxEdge (null: send the file itself). */
// Tiny ref alphabet in the already decoded attachment. The page cannot see
// the labels and both images represent exactly the same animation frame.
function labelPixels({data,width,height},boxes,scale) {
	const glyphs=[
		[14,17,19,21,25,17,14],[4,12,4,4,4,4,14],[14,17,1,2,4,8,31],[30,1,1,14,1,1,30],
		[2,6,10,18,31,2,2],[31,16,16,30,1,17,14],[6,8,16,30,17,17,14],[31,1,2,4,8,8,8],
		[14,17,17,14,17,17,14],[14,17,17,15,1,2,12]
	];
	glyphs.e=[0,0,14,17,31,16,15];
	glyphs.f=[6,8,8,30,8,8,8];
	glyphs.p=[0,30,17,17,30,16,16];
	const rect=(x,y,w,h,white=false)=>{
		for(let j=Math.max(0,y);j<Math.min(height,y+h);j++) for(let i=Math.max(0,x);i<Math.min(width,x+w);i++) {
			const k=(j*width+i)*4;
			data[k]=white?255:175; data[k+1]=white?255:14; data[k+2]=white?255:72;
		}
	};
	for(const box of boxes) {
		const [x,y,w,h]=[box.x,box.y,box.w,box.h].map(v=>Math.round(v*scale));
		rect(x,y,w,2); rect(x,y+h-2,w,2); rect(x,y,2,h); rect(x+w-2,y,2,h);
	}
	for(const box of boxes) {
		const w=box.ref.length*12+4;
		const x=Math.max(0,Math.min(width-w,Math.round(box.x*scale))),y=Math.max(0,Math.min(height-18,Math.round(box.y*scale)-18));
		rect(x,y,w,18);
		for(const [i,char] of [...box.ref].entries()) {
			glyphs[char]?.forEach((row,j)=>{for(let k=0;k<5;k++) if(row&(16>>k)) rect(x+2+i*12+k*2,y+2+j*2,2,2,true);});
		}
	}
}

async function attachCopy(buffer, path, attachMaxEdge, marks) {
	if (!(attachMaxEdge > 0)) return null;
	let small = { scale: 1 };
	try { small = shrinkJpeg(buffer, attachMaxEdge, marks?.length ? 86 : 72, marks); } catch (err) { emit("log", { message: "screenshot not shrunk: " + String(err?.message ?? err).slice(0, 120) }); }
	if (!small.buffer || (small.scale >= 1 && !marks?.length)) return null;
	const smallPath = path.replace(/\.jpg$/, "") + ".small.jpg";
	await writeFile(smallPath, small.buffer, { mode: 0o600 });
	return { path: smallPath, width: small.width, height: small.height, scale: small.scale };
}

/** Screens of a multi-screen capture overlap by this much, so no line is cut between two. */
const SCREEN_OVERLAP = 64;

/**
 * Several consecutive screens in one capture: scroll the page's main scroller one screen
 * at a time (no re-layout, unlike a full-page picture: the page looks as it does while
 * the user scrolls, lazy content loads as usual, nothing flickers), take a viewport
 * picture of each, and scroll back to where the page was. Stops at the end of the page.
 */
async function screenFrames(tab, { path, screens, fromTop, opts, attachMaxEdge }) {
	const page = tab.page;
	const start = await page.evaluate(screenScroll, null);
	const step = Math.max(200, start.view - SCREEN_OVERLAP);
	const frames = [];
	try {
		let top = fromTop ? 0 : start.top;
		for (let i = 1; i <= screens; i++) {
			const at = await page.evaluate(screenScroll, top);
			await page.waitForTimeout(350); // lazy images and sticky headers settle after a scroll
			const framePath = path.replace(/\.jpg$/, `_${i}.jpg`);
			const buffer = await takePicture(page, () => page.screenshot({ ...opts, fullPage: false }));
			await writeFile(framePath, buffer, { mode: 0o600 });
			frames.push({ path: framePath, top: at.top, max: at.max, attach: await attachCopy(buffer, framePath, attachMaxEdge) });
			if (at.top >= at.max) break;
			top = Math.min(at.top + step, at.max);
		}
	} finally { await page.evaluate(screenScroll, start.top).catch(() => {}); }
	return { frames, view: start.view, panel: start.panel, restoredTop: start.top };
}

async function screenshot({ tabId, path, fullPage, ref, quality, marks, extraMarks, separate, attachMaxEdge, screens, fromTop }) {
	const tab = tabOf(tabId);
	if (tab.dialog) throw new WorkerError("DIALOG_OPEN", "A JavaScript dialog is open; handle it first.");
	await ensureRendering(tab);
	const metrics = await tab.page.evaluate(pageMetrics);
	// Reject unencodable JPEGs and bound the full-page raster before allocating it.
	if (fullPage && !ref && (Math.max(metrics.docWidth, metrics.docHeight) > 65500 ||
		metrics.docWidth * metrics.docHeight > 64_000_000)) {
		throw new WorkerError("SCREENSHOT_TOO_LARGE", "This page exceeds the full-page capture limit. Use screens=2 to 4 or capture a single element.");
	}
	const opts = { type: "jpeg", quality: quality ?? 70, scale: "css", fullPage: !!fullPage, timeout: 8000, animations: "disabled", caret: "initial", style: HIDE_CURSOR_CSS };
	if (screens > 1 && !fullPage && !ref) {
		const shot = await screenFrames(tab, { path, screens: Math.min(screens, 4), fromTop, opts, attachMaxEdge });
		return { ...shot, metrics, navSeq: tab.navSeq, url: tab.page.url() };
	}
	// Numbered marks: each clickable element in view is outlined and labelled with its ref, so a
	// model can name the element instead of estimating pixel coordinates.
	const boxes = marks?.length && !fullPage && !ref ? await markBoxes(tab.page, marks, metrics) : [];
	if (!fullPage && !ref) for (const m of extraMarks ?? []) boxes.push({ ref: m.ref, x: Math.round(m.x - m.w / 2), y: Math.round(m.y - m.h / 2), w: m.w, h: m.h });
	// The attached copy is shrunk to attachMaxEdge: draw the labels larger by the same factor, so they stay readable in it.
	const labelScale = attachMaxEdge > 0 && !fullPage && !ref ? Math.max(1, Math.max(metrics.width, metrics.height) / attachMaxEdge) : 1;
	if (!separate && boxes.length) await tab.page.evaluate(drawMarks, [boxes, MARKS_ATTR, labelScale]).catch(() => {});
	let buffer;
	if (ref && (await reachable(tab, ref))?.state === "hidden") throw new WorkerError("NOT_VISIBLE", "The element is not visible (for example in a closed list or a collapsed section), so there is nothing to capture; take a screenshot of the page instead.");
	try { buffer = ref ? await (await locatorFor(tab.page, ref)).screenshot({ ...opts, fullPage: undefined }) : await takePicture(tab.page, () => tab.page.screenshot(opts)); }
	finally { if (!separate && boxes.length) await tab.page.evaluate((attr) => document.querySelectorAll(`[${attr}]`).forEach((n) => n.remove()), MARKS_ATTR).catch(() => {}); }
	await writeFile(path, buffer, { mode: 0o600 });
	// The file keeps every pixel (evidence); the model gets a smaller copy.
	// Viewport pictures only (a tall page shrunk by its long edge would be unreadable); if the
	// picture cannot be shrunk, the original is attached.
	const attach = !fullPage && !ref ? await attachCopy(buffer, path, attachMaxEdge, separate ? boxes : null) : null;
	return { path, bytes: buffer.length, metrics, navSeq: tab.navSeq, url: tab.page.url(), marked: separate && !attach ? [] : boxes.map((b) => b.ref), attach, size: jpegSize(buffer) };
}

const MARKS_ATTR = "data-dsh-marks";

/** Viewport boxes of the given refs that are at least partly in view (bounded). */
async function markBoxes(page, refs, metrics) {
	const out = [];
	await Promise.all(refs.slice(0, 150).map(async (ref) => {
		const box = await (await locatorFor(page, ref)).boundingBox({ timeout: 800 }).catch(() => null);
		if (box && box.width > 0 && box.height > 0 && box.x < metrics.width && box.y < metrics.height && box.x + box.width > 0 && box.y + box.height > 0) out.push({ ref, x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) });
	}));
	return out;
}

/** Outline and label elements for one screenshot (removed right after); clicks never reach it. */
function drawMarks([items, attr, scale = 1]) {
	const font = Math.round(11 * scale), line = Math.round(12 * scale), lift = Math.round(14 * scale);
	document.querySelectorAll(`[${attr}]`).forEach((n) => n.remove());
	const host = document.createElement("div");
	host.setAttribute(attr, "");
	host.setAttribute("aria-hidden", "true");
	host.style.cssText = "position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none";
	const root = host.attachShadow({ mode: "closed" });
	root.innerHTML = "<style>b{position:fixed;font:700 " + font + "px/" + line + "px system-ui,sans-serif;color:#fff;background:#c2255c;border:1px solid #fff;border-radius:4px;padding:0 3px;white-space:nowrap}i{position:fixed;border:1.5px solid rgba(194,37,92,.8);border-radius:3px}</style>"
		+ items.map((m) => `<i style="left:${m.x}px;top:${m.y}px;width:${m.w}px;height:${m.h}px"></i><b style="left:${m.x}px;top:${Math.max(0, m.y - lift)}px">${m.ref}</b>`).join("");
	document.documentElement.appendChild(host);
}


/**
 * The size a remote page asks for a tab it shows (`fit`: a phone layout, or "off").
 *
 * Phone layout: the tab is drawn at the remote screen's size (sites switch to their mobile layout); without it, the
 * tab goes back to its own size. Only a page that turned phone layout off undoes it: another remote page that never
 * asked for it (a desktop one) leaves it alone. Several remote pages can show one tab (a phone and a laptop, two tabs
 * of the viewer): the page you last used decides its size, so pages that want different sizes never resize it back
 * and forth. Another page takes over once you use it, or when that one is closed.
 */
async function sizeForViewer(tab, { fit, viewer, agent }) {
	if (viewer) state.viewers.set(viewer, Date.now());
	// A tab an agent is using keeps its own size for everyone: resizing it for a phone switched
	// the site between its mobile and desktop layouts under the agent (and in the desktop
	// window) each time the phone came and went. The remote page shows it scaled instead.
	if (agent) { if (tab.fit && !tab.fit.managed) await unfitTab(tab); }
	// A size the service manages (Fill: resize below) wins over this older per-picture one.
	else if (fit && !tab.fit?.managed && mayResize(tab, viewer)) {
		if (fit === "off") { if (tab.fit) await unfitTab(tab); } else await fitTab(tab, fit);
		tab.sizedBy = viewer || "";
	}
}

/** A picture of one tab for the remote browser page, with the agent cursor where the agent last acted. */
async function frame({ tabId, quality, fit, etag, viewer, agent, format = "jpeg", scale = 1 }) {
	const tab = tabOf(tabId);
	state.lastFrameAt = Date.now();
	await sizeForViewer(tab, { fit, viewer, agent });
	if (tab.dialog) return { dialog: tab.dialog, viewport: sizeOf(tab.page) ?? state.options.viewport, navSeq: tab.navSeq };
	await committed(tab);
	await ensureRendering(tab, { raise: false });
	await sizing.get(tab.page)?.done;
	const viewport = await viewportOf(tab.page);
	quality ??= fit ? 65 : 55;
	// Keep extra pixels for still frames bounded in both dimensions and total area.
	if (state.headed || viewport.width * scale > 1920 || viewport.height * scale > 1920 ||
		viewport.width * viewport.height * scale ** 2 > 2_250_000) scale = 1;
	const navSeq = tab.navSeq;
	const key = `${navSeq}:${format}:${quality}:${scale}:${viewport.width}x${viewport.height}`;
	const pending = tab.frameCaptures ??= new Map();
	let picture = pending.get(key);
	if (!picture) {
		picture = Promise.all([
			capture(tab.page, { format, quality, viewport, scale }),
			withTimeout(tab.page.title(), 1000, "TIMEOUT", "").catch(() => ""),
		]).finally(() => pending.delete(key));
		pending.set(key, picture);
	}
	const [image, title] = await picture;
	if (tab.navSeq !== navSeq) throw new WorkerError("STALE_FRAME", "The page changed while its picture was being captured.");
	const tag = createHash("sha1").update(key).update(image).digest("hex").slice(0, 16);
	// Unchanged since the picture the page already has: only say so.
	if (etag && etag === tag) return { unchanged: true, etag: tag, viewport, navSeq, title: String(title).slice(0, 200) };
	return { image, format, etag: tag, viewport, navSeq, url: tab.page.url(), title: String(title).slice(0, 200) };
}

/**
 * Live pictures of a tab: Chrome pushes a frame each time it draws the page (a screencast), and sends the next
 * only once the previous one is acknowledged. The service acknowledges when the remote pages watching are ready
 * for more, so the picture rate follows their connections and nothing piles up on a slow one; a still page sends
 * nothing. One screencast per tab, shared by every remote page that shows it. Side-panel browsers only: in a
 * desktop window a background tab is not drawn, so those pages keep asking for pictures.
 */
async function streamStart({ tabId, quality, maxWidth, maxHeight, fit, viewer, agent }) {
	if (state.headed) throw new WorkerError("UNSUPPORTED", "Live pictures need the side-panel browser.");
	const tab = tabOf(tabId);
	await sizeForViewer(tab, { fit, viewer, agent });
	const cdp = await sessionOf(tab.page);
	if (!cdp) throw new WorkerError("BACKEND_ERROR", "The tab cannot be shown.");
	if (!tab.screencastOn) {
		tab.screencastOn = true;
		cdp.on("Page.screencastFrame", (frame) => {
			const came = Date.now(), { navSeq } = tab, take = (scroll) => navSeq === tab.navSeq ? screencastFrame(tab, tabId, frame, came, scroll) : mayDraw(tab, frame.sessionId);
			if (!tab.around?.box && !tab.placing) return take();
			// A box scrolls in the page's place: where it is in this picture takes a look. One after the other.
			const placed = tab.placing = Promise.resolve(tab.placing).then(() => tab.around ? tab.around.scrolled(Buffer.from(frame.data, "base64"), came, frame.metadata.scrollOffsetY ?? 0) : null).catch(() => {}).then((scroll) => {
				if (tab.placing === placed) tab.placing = null;
				if (scroll !== undefined) return take(scroll);
				mayDraw(tab, frame.sessionId);
				drawSoon(tab);
			});
		});
	}
	const params = { format: "jpeg", quality: Math.round(Math.max(30, Math.min(90, Number(quality) || 70))), everyNthFrame: 1,
		...(maxWidth > 0 ? { maxWidth: Math.round(Math.min(4096, maxWidth)) } : {}), ...(maxHeight > 0 ? { maxHeight: Math.round(Math.min(4096, maxHeight)) } : {}) };
	const key = JSON.stringify(params);
	if (!tab.streaming || tab.streamKey !== key) {
		if (tab.streaming) await cdp.send("Page.stopScreencast").catch(() => {});
		tab.streaming = true; tab.streamKey = key; tab.streamPending = null; tab.lastStreamData = null;
		await cdp.send("Page.startScreencast", params);
	}
	return { ok: true, navSeq: tab.navSeq, viewport: await viewportOf(tab.page) };
}

/**
 * Pictures and clicks are sized by the size this worker set. Chrome says in each live picture how big it drew the
 * page, and the picture itself has a shape. If either keeps disagreeing with the size set (the override was lost,
 * or the stream kept drawing an old surface), the picture shows with bars and clicks land off: set the size again
 * and restart the stream, at most every few seconds, and say what was seen. Returns whether this picture is at a
 * size the tab had before and the new one is only just set.
 */
function checkDrawnSize(tab, metadata, data) {
	const set = pageSizes.get(tab.page)?.size ?? (state.headed ? null : tab.page.viewportSize());
	if (!set) return false;
	const drawn = { width: Math.round(metadata?.deviceWidth ?? 0), height: Math.round(metadata?.deviceHeight ?? 0) };
	const image = jpegSize(Buffer.from(data.slice(0, 4096), "base64"));
	const shapeOff = (w, h) => w > 0 && h > 0 && Math.abs(Math.log((w / h) / (set.width / set.height))) > 0.03;
	const off = (drawn.width > 0 && (Math.abs(drawn.width - set.width) > 2 || Math.abs(drawn.height - set.height) > 2)) || (image && shapeOff(image.width, image.height));
	if (!off) { tab.drawnOff = 0; clearTimeout(tab.redrawTimer); return false; }
	const now = Date.now();
	tab.drawnOff ||= now;
	if (now - tab.drawnOff < 1000) return true; // a picture drawn mid-resize is not a lost size
	if (now - (tab.drawnFixedAt ?? 0) < 5000) return false;
	tab.drawnFixedAt = now;
	emit("log", { message: `tab ${state.ids.get(tab.page)}: live picture ${image ? image.width + "x" + image.height : "?"} drawn at ${drawn.width}x${drawn.height}, size set ${set.width}x${set.height}; setting its size again and restarting the picture stream` });
	(async () => {
		if (state.headed) pageSizes.delete(tab.page); // sizePage sends the override again only for a size it has not recorded
		await sizePage(tab.page, set);
		await drawAgain(tab);
	})().catch(() => {});
	return false;
}

/** A new live picture of the page as it is now: Chrome draws a still page again only for a stream that starts. news: only if it is another one than the last. */
async function drawAgain(tab, news = false) {
	const cdp = await sessionOf(tab.page);
	if (!cdp || !tab.streaming || !tab.streamKey) return;
	await cdp.send("Page.stopScreencast").catch(() => {});
	if (!news) tab.lastStreamData = null;
	await cdp.send("Page.startScreencast", JSON.parse(tab.streamKey));
}

/** A picture was left out: another one, if nothing follows it by itself. */
function drawSoon(tab, still = () => true) {
	const { streamSeq } = tab;
	clearTimeout(tab.redrawTimer);
	tab.redrawTimer = setTimeout(() => { if (tab.streamSeq === streamSeq && still() && !tab.page.isClosed()) drawAgain(tab).catch(() => {}); }, 200);
	tab.redrawTimer.unref?.();
}

/** Chrome may draw the next live picture: it waits for this after two of them. */
async function mayDraw(tab, sessionId) {
	if (sessionId !== null) await (await sessionOf(tab.page).catch(() => null))?.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
}

function screencastFrame(tab, tabId, { data, metadata, sessionId }, came, place = null) {
	if (!tab.streaming || tab.page.isClosed()) return;
	// A picture identical to the last one sent (Chrome draws again when a still is captured, or for nothing at all):
	// not sent again, unless of another page: that one has no picture yet. Chrome may draw the next one at once.
	if (data === tab.lastStreamData && tab.navSeq === tab.lastStreamNav) { mayDraw(tab, sessionId); return; }
	tab.lastStreamData = data; tab.lastStreamNav = tab.navSeq;
	// Drawn before the tab's new size took effect: the remote pages could only throw it away, and one far away would
	// hold back the picture that follows until it had. Chrome goes on at once; if nothing follows, it draws again.
	if (checkDrawnSize(tab, metadata, data)) {
		mayDraw(tab, sessionId);
		drawSoon(tab, () => tab.drawnOff);
		return;
	}
	const seq = (tab.streamSeq = (tab.streamSeq ?? 0) + 1);
	// Where the page, or a box in its place, is scrolled to in this picture.
	const scroll = place ?? { x: Math.round(metadata.scrollOffsetX ?? 0), y: Math.round(metadata.scrollOffsetY ?? 0) };
	const parts = tab.around?.framed({ y: scroll.y, seq, at: came, box: scroll.box?.id });
	tab.streamPending = { seq, sessionId };
	if (Date.now() - (tab.titleAt ?? 0) > 500) {
		tab.titleAt = Date.now();
		// Looked up after the picture is sent; a title that changed goes out on its own, since a still page sends
		// no next picture to carry it.
		withTimeout(tab.page.title(), 1000, "TIMEOUT", "").then((t) => {
			const title = String(t ?? "").slice(0, 200);
			if (title === (tab.title ?? "")) return;
			tab.title = title;
			if (tab.streaming) emit("streamTitle", { tabId, title });
		}, () => {});
	}
	emit("streamFrame", { tabId, seq, navSeq: tab.navSeq, image: Buffer.from(data, "base64"),
		viewport: sizeOf(tab.page) ?? { width: Math.round(metadata.deviceWidth), height: Math.round(metadata.deviceHeight) }, title: tab.title ?? "",
		scroll,
		...(parts ? { parts } : {}) }); // and what stays in place in it (around.js)
}

async function streamAck({ tabId, seq }) {
	const tab = state.tabs.get(tabId);
	const pending = tab?.streamPending;
	if (!pending || (seq !== undefined && seq < pending.seq)) return { ok: true };
	tab.streamPending = null;
	await mayDraw(tab, pending.sessionId);
	// What Chrome draws while it waits for this it leaves out. When nothing follows, the page has gone still, perhaps
	// with something the last picture does not have (a photo that has just loaded).
	clearTimeout(tab.stillTimer);
	tab.stillTimer = setTimeout(() => { if (tab.streamSeq === pending.seq && !tab.page.isClosed()) drawAgain(tab, true).catch(() => {}); }, 100);
	tab.stillTimer.unref?.();
	return { ok: true };
}

/** Also send the page around the live picture, for phones (around.js), or stop that. */
function streamAround({ tabId, on }) {
	const tab = on ? tabOf(tabId) : state.tabs.get(tabId);
	if (!tab || !on === !tab.around || (on && state.headed)) return { ok: true };
	if (!on) { tab.around.stop(); tab.around = null; return { ok: true }; }
	const { page } = tab;
	tab.around = new PageAround({
		open: () => page.context().newCDPSession(page), frameId: () => tab.frameId, size: () => sizeOf(page) ?? state.options.viewport, pressed: () => tab.pressedAt ?? 0,
		nudge: async () => { if (!tab.dialog) await capture(page, { format: "jpeg", quality: 30, viewport: await viewportOf(page), scale: 1 }); },
		emit: (event, data) => { if (tab.streaming && data.navSeq === tab.navSeq) emit(event, { tabId, ...data }); },
		log: (message) => emit("log", { message: `tab ${tabId}: ${message}` }),
	});
	tab.around.start(tab.navSeq);
	return { ok: true };
}

async function streamStop({ tabId }) {
	const tab = state.tabs.get(tabId);
	streamAround({ tabId, on: false });
	if (!tab?.streaming) return { ok: true };
	tab.streaming = false; tab.streamKey = null; tab.streamPending = null;
	if (!tab.page.isClosed()) await (await sessionOf(tab.page))?.send("Page.stopScreencast").catch(() => {});
	return { ok: true };
}

function mayResize(tab, viewer) {
	const holder = tab.sizedBy;
	if (!holder || holder === (viewer || "")) return true;
	if (Date.now() - (state.viewers.get(holder) ?? 0) > 5000) return true; // that page is closed or hidden
	return tab.usedBy === viewer && !!viewer;
}

const FIT_AWAY_MS = 120_000;
async function fitTab(tab, { width, height }) {
	const size = { width: Math.round(Math.max(280, Math.min(1400, width))), height: Math.round(Math.max(300, Math.min(2000, height))) };
	const was = tab.fit;
	tab.fit = { at: Date.now(), resizedAt: was?.resizedAt ?? 0 };
	const now = sizeOf(tab.page);
	// Steady size: ignore small changes (a phone's toolbars, rounding) and resize at most every 1.5 s.
	const small = was && now && Math.abs(now.width - size.width) < 12 && Math.abs(now.height - size.height) < 90;
	const soon = was && Date.now() - was.resizedAt < 1500;
	if ((!now || now.width !== size.width || now.height !== size.height) && !small && !soon) {
		await sizePage(tab.page, size);
		tab.fit.resizedAt = Date.now();
	}
	state.fitTimer ??= setInterval(() => {
		// Only after the phone has been away a while (closed, not just locked or in the background).
		for (const t of state.tabs.values()) if (t.fit && !t.fit.managed && Date.now() - t.fit.at > FIT_AWAY_MS) unfitTab(t).catch(() => {});
	}, 5000);
}

/**
 * The size remote pages show a tab at, as the service decides it (BrowserService.applyView): "fit" gives the page
 * the size it is shown at (a person's own tab: the panel, at their page zoom); "agent" keeps the agents' width,
 * so an agent's layout never changes under it, with a height that gives the panel's shape; "own" is the tab's own
 * size. The service applies "agent" and an agent tab's other sizes only between the agent's steps.
 */
async function resize({ tabId, mode, width, height, auto = false }) {
	const tab = tabOf(tabId);
	const own = state.agentViewport ?? state.options.viewport;
	const clamp = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, Number(v) || 0)));
	let size = null;
	if (mode === "fit" && width > 0 && height > 0) size = { width: clamp(width, 200, 3840), height: clamp(height, 200, 3840) };
	else if (mode === "agent" && width > 0 && height > 0) size = { width: own.width, height: clamp(own.width * height / width, 200, 3840) };
	if (!size) {
		if (tab.fit) await unfitTab(tab);
		return { ok: true, viewport: await viewportOf(tab.page) };
	}
	const fit = tab.fit = { at: Date.now(), resizedAt: Date.now(), managed: true };
	if (mode === "fit") {
		if (auto && !state.headed) { fit.panel = size; size = widened(tab, size); watchWidths(); }
		else tab.wide = null; // the person chose a zoom: the next automatic one measures afresh
	}
	const now = nextSizeOf(tab.page);
	if (!now || now.width !== size.width || now.height !== size.height) await sizePage(tab.page, size);
	return { ok: true, viewport: size };
}

/**
 * A page made for a wide window does not fit a narrow panel (a phone's): its right part would be cut off. As a
 * phone does with such pages, it gets the width its content needs, and the panel shows it smaller. Pages that adapt
 * keep the panel's width. Only for a page shown at its automatic zoom; a page that grows along with its width, or
 * needs more than WIDEST, stays as it is. The width is kept for the site while the tab stays on it.
 */
const WIDEST = 1400, WIDTH_CHECK_MS = 1000;
const originOf = (page) => { try { return new URL(page.url()).origin; } catch { return ""; } };
function widened(tab, panel) {
	const width = tab.wide?.site === originOf(tab.page) ? tab.wide.width : 0;
	return width > panel.width ? { width, height: Math.round(Math.max(200, Math.min(3840, panel.height * width / panel.width))) } : panel;
}
const neededWidth = (page) => withTimeout(page.evaluate(contentWidth), 1500, "TIMEOUT", "").catch(() => 0);
async function checkWidth(tab) {
	const fit = tab.fit, { page } = tab, current = () => tab.fit === fit && !page.isClosed() && !tab.dialog;
	if (!fit?.panel || !current() || (tab.loading && Date.now() - tab.navAt < 5000)) return;
	const document = tab.navSeq, shown = async (size) => {
		const now = nextSizeOf(page);
		if (now?.width === size.width && now.height === size.height) return;
		await sizePage(page, size);
		emit("resized", { tabId: state.ids.get(page), viewport: size });
	};
	if (tab.wide && tab.wide.site !== originOf(page)) { tab.wide = null; await shown(fit.panel); }
	if (tab.keepsWidth === document) return;
	const start = widened(tab, fit.panel).width, over = (need, width) => need > width * 1.03 && need > width + 8;
	let need = await neededWidth(page);
	if (!over(need, start) || need > WIDEST) return;
	// Not what shows for a moment while a page builds itself.
	await new Promise((r) => setTimeout(r, 700));
	const again = await neededWidth(page);
	if (!current() || tab.navSeq !== document || Math.abs(again - need) > 8) return;
	for (let tries = 0; tries < 2; tries++) {
		tab.wide = { site: originOf(page), width: Math.ceil(need) };
		await shown(widened(tab, fit.panel));
		await new Promise((r) => setTimeout(r, 250));
		need = await neededWidth(page);
		if (!current() || tab.navSeq !== document || !over(need, tab.wide.width)) return;
		if (need > WIDEST) break;
	}
	tab.keepsWidth = document; tab.wide = null;
	await shown(fit.panel);
}
function watchWidths() {
	state.widthTimer ??= setInterval(() => {
		for (const tab of state.tabs.values()) {
			if (!tab.fit?.panel || tab.widthCheck) continue;
			tab.widthCheck = checkWidth(tab).catch(() => {}).finally(() => { tab.widthCheck = null; });
		}
	}, WIDTH_CHECK_MS);
}

/** Back to the tab's own size: the agents' size (the window's, in window mode) or the configured one. */
async function unfitTab(tab) {
	tab.fit = null;
	await sizePage(tab.page, state.agentViewport ?? state.options.viewport);
}

/** Bring a tab and its window to the front of the desktop (takeover, "Show window"). */
async function show({ tabId }) {
	const tab = tabOf(tabId);
	follow(null);
	if (tab.raise) await tab.raise("shown on request");
	else await tab.page.bringToFront();
	return { ok: true, headed: state.headed };
}

// Keys a person can press in their own tab: any named key or printable character, with any modifiers, written
// the way Playwright takes them ("Control+Shift+ArrowLeft", "Alt+F4" is not special here: it reaches the page).
const NAMED_KEYS = new Set(["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
	"Home", "End", "PageUp", "PageDown", "Insert", "Space", "ContextMenu", ...Array.from({ length: 12 }, (_, i) => "F" + (i + 1))]);
const KEY_MODIFIERS = ["Control", "Alt", "Shift", "Meta"];
function humanKey(key) {
	const parts = String(key ?? "").split("+");
	const last = parts.pop() || (parts.length ? (parts.pop(), "+") : "");      // "Control++" presses the plus key
	if (!last || parts.length > 4 || new Set(parts).size !== parts.length || parts.some((m) => !KEY_MODIFIERS.includes(m))) return null;
	if (NAMED_KEYS.has(last) || (last.length === 1 && last >= " " && last !== "\u007f")) return [...parts, last === " " ? "Space" : last].join("+");
	return null;
}
/** The text a person selected in a tab (never a password field's), from the frame that holds it. */
function selectedText() {
	const el = document.activeElement;
	if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA") && typeof el.selectionStart === "number") {
		if (el.type === "password") return "";
		return el.value.slice(el.selectionStart, el.selectionEnd);
	}
	return String(getSelection() ?? "");
}

/**
 * textField for the whole tab: with the focus or the point in an embedded page (a card form, a check with pictures to
 * choose), that page says whether there is a text field, and the place comes back in the tab's own fractions.
 */
async function fieldInFrames(tab, point) {
	let found = await inMarkWorld(tab, textField, point), frame = tab.page.mainFrame();
	let left = 0, top = 0, width = 1, height = 1; // of the page looked at, as fractions of the tab
	for (let depth = 0; found?.frame && depth < 4; depth++) {
		const spots = await Promise.all(frame.childFrames().slice(0, 24).map(async (child) => {
			const element = await child.frameElement().catch(() => null);
			const box = await element?.evaluate(frameHere, point).catch(() => null);
			element?.dispose().catch(() => {});
			return box && { child, box };
		}));
		const spot = spots.find(Boolean);
		if (!spot) return { mode: "" };
		const { child, box } = spot;
		left += box.x / box.width * width; top += box.y / box.height * height;
		width *= box.w / box.width; height *= box.h / box.height;
		if (point) point = [point[0] - box.x, point[1] - box.y];
		frame = child;
		found = await child.evaluate(textField, point);
	}
	if (found?.at) found.at = { x: left + found.at.x * width, y: top + found.at.y * height, w: found.at.w * width, h: found.at.h * height };
	return found;
}

async function humanInput({ tabId, type, x, y, count, key, text, deltaX, deltaY, glide, finger, accept, promptText, button, modifiers, assist, focus, viewer, navSeq, dialogId, report }) {
	const tab = tabOf(tabId);
	const page = tab.page;
	const verifyPage = () => {
		if (navSeq !== undefined && navSeq !== tab.navSeq) throw new WorkerError("STALE_FRAME", "The page changed. Try again.");
	};
	verifyPage();
	if (viewer) tab.usedBy = viewer;
	// Presses from a remote page (which names itself): a file chooser they open gets that page's own picker
	// (viewerFileChooser); a click in the desktop window gets the desktop's dialog.
	if (viewer && ["click", "down", "up", "key", "text"].includes(type)) tab.viewerInputAt = Date.now();
	if (!["wheel", "halt", "field"].includes(type) && (type !== "move" || tab.mouseHeld)) tab.pressedAt = Date.now();
	const viewport = type === "dialog" ? state.options.viewport : await viewportOf(page);
	const px = Math.max(0, Math.min(viewport.width - 1, Math.round(x * viewport.width)));
	const py = Math.max(0, Math.min(viewport.height - 1, Math.round(y * viewport.height)));
	if (type === "dialog") {
		// The human answers JavaScript dialogs through MCP too, so its modal state stays consistent.
		return serial(async () => {
			const dialog = tab.dialog;
			if (dialogId !== undefined && dialog?.id !== dialogId) throw new WorkerError("STALE_DIALOG", "The dialog has changed.");
			if (!dialog) return { ok: true };
			let viaMcp = true;
			// MCP may not know this dialog (it opened before MCP listed the tab): then its select waits on the
			// blocked page. A select that has not answered in a moment is left to finish once the dialog is gone.
			const selecting = selectTab(tabId).then(() => true, (error) => {
				if (error?.code !== "BACKEND_INCONSISTENT" || !tab.dialogHandle) throw error;
				return false;
			});
			const selected = await Promise.race([selecting, new Promise((r) => setTimeout(() => r("slow"), 1500))]);
			if (selected === "slow") {
				if (!tab.dialogHandle) await selecting;
				else { viaMcp = false; selecting.catch(() => {}); }
			} else viaMcp = selected;
			if (tab.dialog !== dialog) throw new WorkerError("STALE_DIALOG", "The dialog has changed.");
			const text = promptText ? String(promptText).slice(0, 2000) : undefined;
			// MCP may know the tab but not a dialog that opened before it listed it: then it answers with an error.
			if (viaMcp && (await rawMcp("browser_handle_dialog", { accept: !!accept, ...(text ? { promptText: text } : {}) }))?.isError) viaMcp = false;
			if (!viaMcp && tab.dialogHandle) {
				const handle = tab.dialogHandle;
				tab.dialogHandle = null;
				await (accept ? handle.accept(text) : handle.dismiss()).catch((e) => { if (!/already handled/i.test(String(e?.message))) throw e; });
			}
			if (tab.dialog === dialog) tab.dialog = null;
			return { ok: true };
		});
	}
	if (tab.dialog) throw new WorkerError("DIALOG_OPEN", "Answer the JavaScript dialog first.");
	if (type === "copy") return { ok: true, text: await humanCopy(tab) };
	// The text field for a remote page's keyboard: the one at a point (a finger just touched it), or the one with the focus.
	const fieldFor = async (at = null) => {
		const found = await withTimeout(fieldInFrames(tab, at), 600, "TIMEOUT", "").catch(() => null);
		return { ok: true, editable: found?.mode ?? "", ...(found?.at ? { field: { at: found.at, enter: found.enter } } : {}) };
	};
	if (type === "field") return fieldFor([px, py]);
	if (["halt", "down", "click", "dblclick"].includes(type)) tab.glide = null; // as on a phone, a touch stops it
	if (type === "halt") return { ok: true };
	if (type === "stop") {
		await (await sessionOf(page))?.send("Page.stopLoading").catch(() => {});
		tab.navRequest = null; tab.setLoading?.(false, 1);
		return { ok: true };
	}
	// A tab a person works in is the focused one: without this a headless page never has focus, so its
	// own Copy buttons (the clipboard needs a focused document) and focus-dependent widgets fail.
	if (!state.headed && !tab.focusEmulated) {
		tab.focusEmulated = true;
		await (await sessionOf(page))?.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => { tab.focusEmulated = false; });
	}
	await ensureRendering(tab);
	verifyPage();
	const btn = ["left", "right", "middle"].includes(button) ? button : "left";
	const clicks = Math.max(1, Math.min(3, Number(count) || 1));
	const mods = (modifiers ?? []).filter((m) => ["Shift", "Control", "Alt", "Meta"].includes(m));
	// Whether the page took a right-click (its own menu) or a shortcut, and what is under a right-click: the remote
	// page shows a browser's menu, or its find bar, only when the page did not.
	const reportType = type === "key" ? "keydown" : "contextmenu";
	const reporting = report && ((type === "click" && btn === "right") || type === "key") && !!(await inMarkWorld(tab, reportArm, reportType).catch(() => false));
	// The frames inside the page (an embedded form, a document viewer): their own worlds, armed the same way.
	const frames = reporting ? page.frames().filter((f) => f !== page.mainFrame()).slice(0, 8) : [];
	if (frames.length) await Promise.all(frames.map((f) => withTimeout(f.evaluate(reportArm, reportType), 500, "TIMEOUT", "").catch(() => false)));
	const result = await humanPress();
	if (reporting) {
		// The page's listeners have run once the press is answered; the note lands a task later.
		let seen = null;
		for (let i = 0; i < 8 && !seen; i++) {
			seen = await inMarkWorld(tab, reportRead).catch(() => null);
			for (const f of frames) if (!seen) seen = await withTimeout(f.evaluate(reportRead), 300, "TIMEOUT", "").catch(() => null);
			if (!seen) await new Promise((r) => setTimeout(r, 10));
		}
		return { ...result, report: seen ? { prevented: !!seen.prevented, link: seen.link, image: seen.image, editable: seen.editable, password: seen.password, selection: seen.selection } : null };
	}
	return result;
	async function humanPress() {
		if (type === "down") {
			await page.mouse.move(px, py);
			verifyPage();
			for (const m of mods) await page.keyboard.down(m);
			try { verifyPage(); await page.mouse.down({ button: btn, clickCount: clicks }); }
			catch (error) { for (const m of mods.reverse()) await page.keyboard.up(m).catch(() => {}); throw error; }
			holdMouse(tab, { button: btn, mods });
		} else if (type === "move") {
			await page.mouse.move(px, py);
			if (tab.mouseHeld) holdMouse(tab, tab.mouseHeld);
			// What the pointer is over, for the remote page's cursor, link address and tooltip, as Chrome shows them.
			else if (viewer) { const hover = await withTimeout(inMarkWorld(tab, hoverAt, [px, py]), 400, "TIMEOUT", "").catch(() => null); if (hover) return { ok: true, hover }; }
		} else if (type === "up") {
			await page.mouse.move(px, py);
			verifyPage();
			await page.mouse.up({ button: btn, clickCount: clicks });
			await releaseMouse(tab, false);
		} else if (type === "click") {
			// A finger tap just beside a small control lands on it (radius from the remote page, in page px).
			let cx = px, cy = py;
			if (assist > 0) { const snap = await page.evaluate(snapTarget, [px, py, Math.min(40, assist)]).catch(() => null); if (snap) { cx = snap.x; cy = snap.y; } }
			if (viewer) tab.lastViewerClick = { at: Date.now(), background: btn === "middle" || mods.includes("Control") || mods.includes("Meta") };
			// A dropdown, date, time or colour field: the remote page shows its own picker for it (pickerAt).
			if (btn === "left" && clicks === 1 && !mods.length) {
				const picker = await inMarkWorld(tab, pickerAt, [cx, cy]).catch(() => null);
				if (picker) return { ok: true, picker };
			}
			for (const m of mods) await page.keyboard.down(m);
			try { verifyPage(); await page.mouse.click(cx, cy, { button: btn, clickCount: clicks }); }
			finally { for (const m of mods.reverse()) await page.keyboard.up(m).catch(() => {}); }
			// A finger's tap: whether the phone's keyboard should come up.
			if (viewer && assist > 0) return await fieldFor();
		}
		else if (type === "dblclick") await page.mouse.dblclick(px, py);
		else if (type === "down" || type === "move" || type === "up") { /* handled above */ }
		else if (type === "wheel") {
			// Scroll what is under the pointer or finger: the wheel carries its own position. A finger leaves no pointer
			// there: nothing lights up, opens or starts to play under it. (Out at the side: at the top some pages take it
			// for somebody about to leave.)
			const spot = Number.isFinite(x) && Number.isFinite(y), touched = spot && finger ? await sessionOf(page) : null;
			if (spot) await page.mouse.move(touched ? -1 : px, py);
			const turn = (dx, dy) => { tab.around?.wheel(dy); return touched ? touched.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: px, y: py, deltaX: dx, deltaY: dy }) : page.mouse.wheel(dx, dy); };
			const most = glide ? 20_000 : 3000, clamp = (v) => Math.round(Math.max(-most, Math.min(most, Number(v) || 0))), dx = clamp(deltaX), dy = clamp(deltaY);
			const before = viewer ? await withTimeout(inMarkWorld(tab, wheelSpot, [px, py, dx, dy, tab.around?.box ?? null]), 300, "TIMEOUT", "").catch(() => null) : null;
			if (before && Math.abs(dy) > Math.abs(dx)) tab.around?.touched([px, py], before.box);
			if (glide || tab.glide) glideOn(tab, { dx, dy, turn, glide: glide || tab.glide.tau, from: before && !before.box ? before.y : null }); else await turn(dx, dy);
			// The page's own scroll after this wheel (after the frames that apply it: Chrome scrolls a wheel's distance a
			// frame later); whether there was anything to scroll up (a phone's pull to refresh), whether this wheel
			// was for the page itself (not a box inside it, unless that takes the page's place) and how far it can go, for the remote page's instant scroll.
			if (viewer) {
				const after = await withTimeout(inMarkWorld(tab, scrolledTo, [before, before && !before.box ? 8 : 2]), 400, "TIMEOUT", "").catch(() => undefined);
				if (after && typeof after.y === "number") {
					const moved = !before || before.x !== after.x || before.y !== after.y;
					// At its end the page has nowhere to go; that is no box's scroll either, unless there is one.
					const [from, delta, end] = Math.abs(dy) >= Math.abs(dx) ? [before?.y, dy, after.maxY] : [before?.x, dx, after.maxX];
					const ended = before && !before.box && (delta < 0 ? from <= 0 : from >= end - 1);
					return { ok: true, above: before?.above ?? true, ...(tab.glide ? {} : { y: after.y }), page: !(before?.box && tab.around?.box) && (moved || ended || !!(tab.glide && before && !before.box)), max: { x: Math.max(0, after.maxX), y: Math.max(0, after.maxY) } };
				}
			}
		} else if (type === "key") {
			const press = humanKey(key);
			if (!press) throw new WorkerError("BAD_ARGS", "Unsupported key.");
			// A character outside the keyboard layout (é, ü, 中) has no key to press: type it instead.
			await page.keyboard.press(press === "Space" ? " " : press).catch(async (error) => {
				if (!/Unknown key/i.test(String(error?.message)) || press.includes("+")) throw error;
				await page.keyboard.insertText(press);
			});
		} else if (type === "text") {
			await page.keyboard.insertText(String(text ?? "").slice(0, 4000));
		} else if (type === "compose") {
			// A word still being written by an input method or a phone's keyboard; the text that follows replaces it.
			const word = String(text ?? "").slice(0, 400);
			await (await sessionOf(page))?.send("Input.imeSetComposition", { text: word, selectionStart: word.length, selectionEnd: word.length });
		// Started, not awaited: the remote page's next input need not wait for the page to load.
		} else if (type === "back") startNavigation(tab, () => page.goBack({ timeout: 15000, waitUntil: "commit" }));
		else if (type === "forward") startNavigation(tab, () => page.goForward({ timeout: 15000, waitUntil: "commit" }));
		else if (type === "reload") startNavigation(tab, () => page.reload({ timeout: 15000, waitUntil: "commit" }));
		else throw new WorkerError("BAD_ARGS", "Unsupported input.");
		// Typed with a phone's keyboard over the picture: where the text is now, to keep it in sight.
		return viewer && focus ? await fieldFor() : { ok: true };
	}
}

/**
 * A scroll that runs out by itself, as after a flick: spread over the frames to come, each taking its part of what is
 * left (after `glide` ms about a third is). More of it is added to what is left. No frame goes further than the page is
 * high: what a page loads once it comes into view, it loads. The page itself (from: where it is) also waits for its live
 * pictures (pictured), so that they show all of the way: the phone comes along it a little later.
 */
const PICTURE_MS = 250; // the longest wait for one
function glideOn(tab, { dx, dy, turn, glide, from }) {
	if (tab.glide) { Object.assign(tab.glide, { dx: tab.glide.dx + dx, dy: tab.glide.dy + dy, turn, tau: glide }); return; }
	const run = tab.glide = { dx, dy, turn, tau: glide }, { page, navSeq } = tab, high = 0.8 * (sizeOf(page)?.height ?? 600);
	let y0 = from, waited = 0;
	const part = (rest, share) => Math.sign(rest) * Math.min(Math.abs(rest), high, Math.max(1, Math.round(1000 / run.tau), Math.round(Math.abs(rest) * share)));
	(async () => {
		for (let last = performance.now() - 16; tab.glide === run && tab.navSeq === navSeq && (run.dx || run.dy);) {
			const now = performance.now(), share = 1 - Math.exp((last - now) / run.tau), x = part(run.dx, share);
			let y = part(run.dy, share);
			const pictured = tab.around?.frame;
			if (pictured && y0 !== null) {
				const most = Math.max(0, high - Math.max(0, (y0 - pictured.y) * Math.sign(run.dy)));
				if (most < Math.abs(y) && (waited ||= now) && now - waited < PICTURE_MS) y = Math.sign(y) * Math.floor(most);
				else { if (waited) y0 = pictured.y; waited = 0; }
				y0 += y;
			}
			last = now; run.dx -= x; run.dy -= y;
			if (x || y) await run.turn(x, y);
			await new Promise((r) => setTimeout(r, Math.max(0, 16 - (performance.now() - now))));
		}
	})().catch(() => {}).finally(() => { if (tab.glide === run) tab.glide = null; });
}

/**
 * What a person copies from a tab: the selection (in any frame), else what the page itself last put on its
 * clipboard (its own Copy button). Reading that clipboard is allowed to the page's own site only, for this read.
 */
async function humanCopy(tab) {
	const page = tab.page;
	for (const frame of [page.mainFrame(), ...page.frames().filter((f) => f !== page.mainFrame())].slice(0, 12)) {
		const text = await withTimeout(frame.evaluate(selectedText), 1500, "TIMEOUT", "").catch(() => "");
		if (text) return String(text).slice(0, 100_000);
	}
	let origin;
	try { origin = new URL(page.url()).origin; } catch { return ""; }
	if (!/^https?:/.test(origin)) return "";
	const browserCdp = await state.context.browser()?.newBrowserCDPSession().catch(() => null);
	if (!browserCdp) return "";
	// The permission belongs to the tab's own browser context (Chrome's default one applies to no other).
	const browserContextId = (await (await sessionOf(page))?.send("Target.getTargetInfo").catch(() => null))?.targetInfo?.browserContextId;
	const permission = (setting) => browserCdp.send("Browser.setPermission", { permission: { name: "clipboard-read" }, setting, origin, ...(browserContextId ? { browserContextId } : {}) });
	try {
		await permission("granted");
		return String(await withTimeout(page.evaluate(() => navigator.clipboard.readText()), 1500, "TIMEOUT", "").catch(() => "") ?? "").slice(0, 100_000);
	} finally {
		await permission("prompt").catch(() => {});
		await browserCdp.detach().catch(() => {});
	}
}

/**
 * A mouse button held from the remote page (a drag in progress). If the page stops
 * sending (closed, lost connection), the button and modifier keys are released after 15 s.
 */
function holdMouse(tab, held) {
	clearTimeout(tab.mouseHeld?.timer);
	tab.mouseHeld = { ...held, timer: setTimeout(() => releaseMouse(tab, true).catch(() => {}), 15000) };
}

async function releaseMouse(tab, release) {
	const held = tab.mouseHeld;
	if (!held) return;
	clearTimeout(held.timer);
	tab.mouseHeld = null;
	if (release && !tab.page.isClosed()) await tab.page.mouse.up({ button: held.button }).catch(() => {});
	for (const m of [...(held.mods ?? [])].reverse()) await tab.page.keyboard.up(m).catch(() => {});
}

/** A file chooser a person opened from a remote page: that page shows its own file picker (fileChooser). */
async function viewerFileChooser(tab, tabId, chooser) {
	const id = (tab.chooserSeq = (tab.chooserSeq ?? 0) + 1);
	tab.chooser = { id, chooser };
	const accept = await withTimeout(chooser.element().getAttribute("accept"), 1000, "TIMEOUT", "").catch(() => "");
	if (tab.chooser?.id !== id) return;
	emit("fileChooser", { tabId, id, multiple: chooser.isMultiple(), accept: String(accept ?? "").slice(0, 300) });
}

/** The files a person picked in a remote page for the file chooser it showed (none: cancel). */
async function humanChooseFiles({ tabId, chooserId, paths = [] }) {
	const tab = tabOf(tabId);
	const pending = tab.chooser;
	if (!pending || pending.id !== chooserId) throw new WorkerError("STALE_CHOOSER", "The page no longer asks for a file.");
	tab.chooser = null;
	// Through Playwright MCP, which holds the chooser for agents; it only takes files from its own folder.
	const staged = [];
	for (const file of paths.slice(0, 20)) staged.push((await stageFile({ source: file, name: basename(file) })).path);
	await serial(async () => {
		let done = false;
		try { await selectTab(tabId); done = !(await rawMcp("browser_file_upload", staged.length ? { paths: staged } : {}))?.isError; }
		catch { /* MCP does not hold this chooser: answer it directly */ }
		if (!done && staged.length) await pending.chooser.setFiles(staged);
	}, { input: false });
	emit("userUpload", { tabId, chooserId, files: paths.map((p) => basename(p)) });
	return { ok: true };
}

/** Files a person dragged from their own device and dropped on the page, at x, y (fractions of the page). */
async function humanDrop({ tabId, x, y, paths = [] }) {
	const tab = tabOf(tabId);
	if (tab.dialog) throw new WorkerError("DIALOG_OPEN", "Answer the JavaScript dialog first.");
	const viewport = await viewportOf(tab.page);
	const px = Math.max(0, Math.min(viewport.width - 1, Math.round(Number(x) * viewport.width)));
	const py = Math.max(0, Math.min(viewport.height - 1, Math.round(Number(y) * viewport.height)));
	// Chrome's own drag of files from the desktop: enter, over, drop, with the files' paths (Chrome reads them).
	const staged = [];
	for (const file of paths.slice(0, 20)) staged.push((await stageFile({ source: file, name: basename(file) })).path);
	await committed(tab);
	await ensureRendering(tab); // drags are aimed at what the page has drawn
	const cdp = await sessionOf(tab.page);
	// A tab a person uses is the focused one (see humanInput); a headless page without focus takes no drop.
	if (!state.headed && !tab.focusEmulated) { tab.focusEmulated = true; await cdp?.send("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => { tab.focusEmulated = false; }); }
	const data = { items: [], files: staged, dragOperationsMask: 1 };
	for (const type of ["dragEnter", "dragOver", "drop"]) await cdp.send("Input.dispatchDragEvent", { type, x: px, y: py, data });
	emit("userUpload", { tabId, files: paths.map((p) => basename(p)) });
	return { ok: true };
}

/** What a person chose in the remote page's picker for a field (pickerAt): an option's index, or a value. */
async function humanPick({ tabId, id, index, value }) {
	const tab = tabOf(tabId);
	if (tab.dialog) throw new WorkerError("DIALOG_OPEN", "Answer the JavaScript dialog first.");
	const done = await inMarkWorld(tab, pickApply, { id: Number(id), index: Number(index), value: value === undefined ? undefined : String(value).slice(0, 100) });
	if (!done) throw new WorkerError("STALE_PICKER", "The field changed. Click it again.");
	return { ok: true };
}

/** Find text in a tab (findInPage); an empty query clears the marks. */
async function find({ tabId, query, step }) {
	const tab = tabOf(tabId);
	if (tab.dialog) throw new WorkerError("DIALOG_OPEN", "Answer the JavaScript dialog first.");
	const r = await withTimeout(inMarkWorld(tab, findInPage, { query: String(query ?? "").slice(0, 200), step: Math.sign(Number(step) || 0) }), 5000, "TIMEOUT", "Find in page took too long.");
	return { ok: true, count: r?.count ?? 0, index: r?.index ?? -1 };
}

/** The desktop's own file dialog for a file chooser the user opened; the chosen files go to the page. */
async function userFileChooser(tab, tabId, chooser) {
	if (tab.userChooserOpen) return;
	tab.userChooserOpen = true;
	try {
		const command = state.options.filePicker || "zenity";
		const args = state.options.filePicker ? [] : ["--file-selection", "--title=DSH Browser: choose a file to upload", ...(chooser.isMultiple() ? ["--multiple", "--separator=\n"] : [])];
		const picked = await new Promise((resolve) => {
			const child = spawn(command, args, { stdio: ["ignore", "pipe", "ignore"], env: process.env });
			let out = "";
			child.stdout.on("data", (d) => { out += d; });
			child.on("error", () => resolve(null));
			child.on("exit", (code) => resolve(code === 0 ? out.split("\n").map((l) => l.trim()).filter(Boolean) : []));
		});
		if (picked === null) { emit("log", { message: "no desktop file dialog (zenity) available for the user's file chooser" }); return; }
		// Hand the files over through Playwright MCP, which clears its waiting file chooser;
		// MCP only accepts files from its own folder, so copy them there first.
		const staged = [];
		for (const file of picked) staged.push((await stageFile({ source: file, name: basename(file) })).path);
		await serial(async () => {
			await selectTab(tabId);
			await rawMcp("browser_file_upload", staged.length ? { paths: staged } : {});
		}, { input: false });
		emit("userUpload", { tabId, files: picked.map((f) => basename(f)) });
		// (a remote page's picker: humanChooseFiles)
	} finally { tab.userChooserOpen = false; }
}

async function stageFile({ source, name, previewDownload, tabId }) {
	let bytes;
	if(previewDownload!==undefined) {
		if(!state.options.previewDownloads || !state.options.preview || !reusable || source!==undefined ||
			reusable.token!==previewDownload || reusable.tabId!==tabId || Date.now()>=reusable.until ||
			new URL(tabOf(tabId).page.url()).origin!==state.options.preview.origin)
			throw new WorkerError("DOWNLOAD_UNAVAILABLE","Export again in this preview. Temporary download unavailable.");
		({bytes,name}=reusable);
		forgetDownload();
	}
	const dir = join(state.options.stagingDir, randomBytes(6).toString("hex"));
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const target = join(dir, safeFileName(name));
	if(bytes) await writeFile(target,bytes,{flag:"wx",mode:0o600});
	else await copyFile(source, target);
	await chmod(target, 0o600);
	const sha256 = createHash("sha256").update(await readFile(target)).digest("hex");
	return { path: target, sha256, dir };
}

async function unstage({ dir }) {
	if (!dir || !dir.startsWith(state.options.stagingDir)) return { ok: false };
	await rm(dir, { recursive: true, force: true });
	return { ok: true };
}

async function stop() {
	state.stopping = true;
	clearTimeout(state.sizeTimer);
	try { await state.client?.close(); } catch { /* closing */ }
	try { await withTimeout(state.context?.close() ?? Promise.resolve(), 10000, "TIMEOUT", ""); } catch { /* forced below */ }
	setTimeout(() => process.exit(0), 50);
	return { stopped: true };
}

const OPS = { previewChecks, find, humanChooseFiles, humanDrop, humanGo, humanPick, resize, streamStart, streamAck, streamAround, streamStop, start, tune, settle, guardStart, guardStop, textItems, findText, focus, hasText, listScroll, dateField, blur, tabs: async () => listTabs(), mcp, inspect, controls, pageState, fileInputs, setInputFiles, pointTarget, navigate, scroll, newTab, previewDiagnostics, closeTab, screenshot, frame, show, agentTab, windowSize, windowBounds, quiet, selectValue, forgetUserActivity, cursorPosition, raiseCount, focused, keyboard, humanInput, stageFile, unstage, marks, markState, iconLinks, stop };

process.on("message", async (message) => {
	if (!message || typeof message !== "object" || typeof message.id !== "number") return;
	const op = OPS[message.op];
	try {
		if (!op) throw new WorkerError("BAD_OP", "Unknown operation.");
		if (message.op !== "start" && !state.context) throw new WorkerError("NOT_STARTED", "The browser is not running.");
		const result = await op(message.args ?? {});
		send({ id: message.id, ok: true, result });
	} catch (err) {
		const code = err?.code && typeof err.code === "string" && /^[A-Z_]+$/.test(err.code) ? err.code : classifyError(err);
		send({ id: message.id, ok: false, error: { code, message: String(err?.message || err).split("\n")[0].slice(0, 400) } });
	}
});

function classifyError(err) {
	const msg = String(err?.message || err);
	if (/Target page, context or browser has been closed|Browser has been closed|browser has disconnected/i.test(msg)) return "BACKEND_DISCONNECTED";
	if (/Timeout \d+ms exceeded/i.test(msg)) return "TIMEOUT";
	if (/net::ERR_|NS_ERROR_/i.test(msg)) return "NAVIGATION_FAILED";
	if (/Executable doesn't exist|Failed to launch|ENOENT/i.test(msg)) return "LAUNCH_FAILED";
	if (/ProcessSingleton|profile.*in use|SingletonLock/i.test(msg)) return "PROFILE_IN_USE";
	return "BACKEND_ERROR";
}

process.on("disconnect", () => { stop().catch(() => process.exit(0)); });
process.on("unhandledRejection", () => { /* contained; operations report their own errors */ });
emit("ready", { pid: process.pid });
