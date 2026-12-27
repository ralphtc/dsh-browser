// Human-facing routes: Settings status and actions, the cards' buttons, and the
// remote browser page (to use the DSH Browser from another device).
// The route is registered with `auth: "required"`, so DSH admits only a
// signed-in Peer (Token sign-in or another authentication provider) before the
// handler runs. Every request also rejects cross-site fetch metadata, and
// state-changing requests require a JSON body and a custom header (forces a
// CORS preflight). No VNC, CDP or MCP port is ever opened.

import { createReadStream } from "node:fs";
import { VIEWER_HEADERS, VIEWER_HTML } from "./viewer.js";

export const BASE = "/browser-automation";

function send(res, status, body, headers = {}) {
	const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
	res.writeHead(status, { "cache-control": "no-store", "x-content-type-options": "nosniff", "content-type": typeof body === "string" ? "text/plain; charset=utf-8" : Buffer.isBuffer(body) ? "application/octet-stream" : "application/json; charset=utf-8", ...headers });
	res.end(data);
}

/** Refuse cross-site requests; DSH has already admitted the Peer. */
export function sameSite(req, res) {
	if (req.headers?.["sec-fetch-site"] === "cross-site") { send(res, 403, { ok: false, error: "forbidden" }); return false; }
	return true;
}

async function readJson(req, limit = 64 * 1024) {
	if (!/^application\/json\b/i.test(req.headers?.["content-type"] ?? "")) throw Object.assign(new Error("JSON body required"), { status: 415 });
	if (req.headers?.["x-dsh-browser"] !== "1") throw Object.assign(new Error("missing request header"), { status: 403 });
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
		chunks.push(chunk);
	}
	const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
	if (!body || typeof body !== "object" || Array.isArray(body)) throw Object.assign(new Error("object required"), { status: 400 });
	return body;
}

/** The id a remote page gives itself (which open page asked); not a secret. */
const viewerId = (v) => String(v ?? "").replace(/[^a-z0-9]/gi, "").slice(0, 16);

export async function viewerFrame(service, profile, tabId, params, ifNoneMatch) {
	const fit = /^(\d{3,4})x(\d{3,4})$/.exec(params.get("fit") ?? "");
	const etag = String(ifNoneMatch ?? "").replace(/^W\//, "").replace(/"/g, "").slice(0, 40) || undefined;
	const frame = await service.humanFrame(profile, tabId, {
		fit: fit ? { width: Number(fit[1]), height: Number(fit[2]) } : params.get("fit") === "off" ? "off" : undefined,
		etag, quality: Number(params.get("q")) || undefined, viewer: viewerId(params.get("v")),
		format: params.get("format") === "webp" ? "webp" : "jpeg", scale: Number(params.get("scale")),
	});
	const headers = { etag: `"${frame.etag}"`, "cache-control": "private, no-cache", "x-title": encodeURIComponent(frame.title ?? ""), "x-browser-nav": String(frame.navSeq) };
	if (frame.unchanged) return { status: 304, headers, body: "" };
	if (frame.image) {
		const body = Buffer.from(frame.image, "base64");
		return { status: 200, headers: { ...headers, "content-type": frame.format === "webp" ? "image/webp" : "image/jpeg",
			"content-length": body.length, "x-viewport": `${frame.viewport.width}x${frame.viewport.height}` }, body };
	}
	return { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, body: JSON.stringify({ ok: true, dialog: frame.dialog, viewport: frame.viewport }) };
}

export async function viewerInput(service, profile, tabId, body) {
	const inputs = Array.isArray(body.inputs) ? body.inputs.slice(0, 60) : [body.input];
	let result, picker;
	for (const input of inputs) { result = await service.humanInput(profile, tabId, sanitizeInput(input), viewerId(body.viewer)); picker ??= result?.picker; }
	return picker && !result?.picker ? { ...result, picker } : result; // a picker opened by any of them
}

export function registerRoutes(ctx, getService) {
	const handler = async (req, res) => {
		const url = new URL(req.url ?? "/", "http://dsh.invalid");
		const path = url.pathname;
		if (!sameSite(req, res)) return;
		const service = getService();
		try {
			if (path === BASE + "/viewer" && req.method === "GET") {
				res.writeHead(200, VIEWER_HEADERS);
				return res.end(VIEWER_HTML);
			}
			if (!service) return send(res, 503, { ok: false, error: "DSH Browser is disabled." });
			if (path === BASE + "/api/dock-tabs" && req.method === "GET") {
				const session = url.searchParams.get("session");
				if (!session || session.length > 160) return send(res, 400, { ok: false, error: "A DSH session is required." });
				const open = (url.searchParams.get("open") ?? "").split(",").filter((id) => /^t_[0-9a-f]{1,64}$/.test(id)).slice(0, 100);
				return send(res, 200, { ok: true, ...service.dockTabs(session, open) });
			}
			if (path === BASE + "/api/status" && req.method === "GET") return send(res, 200, { ok: true, ...service.humanStatus() });
			if (path === BASE + "/api/frame" && req.method === "GET") {
				const frame = await viewerFrame(service, url.searchParams.get("profile") ?? "", url.searchParams.get("tab") ?? "", url.searchParams, req.headers["if-none-match"]);
				res.writeHead(frame.status, { "x-content-type-options": "nosniff", ...frame.headers });
				return res.end(frame.body);
			}
			// The person's sign-in browser (lib/signin-screen.js): each request waits for the next picture, so a slow link simply gets fewer.
			if (path === BASE + "/api/sign-in-frame" && req.method === "GET") {
				const q = url.searchParams, gone = new AbortController();
				res.on("close", () => gone.abort());
				const next = await service.humanSignInFrame(q.get("tab") ?? "", { after: Number(q.get("after")) || 0, typing: q.has("typing") ? q.get("typing") === "1" : undefined, signal: gone.signal });
				if (res.destroyed) return;
				const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff", "x-seq": String(next.seq), "x-typing": next.typing ? "1" : "0" };
				if (next.ended) return send(res, 200, { ok: true, ended: true });
				if (!next.frame) { res.writeHead(204, headers); return res.end(); }
				res.writeHead(200, { ...headers, "content-type": "image/jpeg", "content-length": next.frame.body.length });
				return res.end(next.frame.body);
			}
			if (path === BASE + "/api/stream" && req.method === "GET") {
				const q = url.searchParams;
				const fit = /^(\d{3,4})x(\d{3,4})$/.exec(q.get("fit") ?? "");
				const size = (k) => { const n = Number(q.get(k)); return Number.isFinite(n) && n >= 160 && n <= 4096 ? Math.round(n) : undefined; };
				await service.humanStream(q.get("profile") ?? "", q.get("tab") ?? "", {
					fit: fit ? { width: Number(fit[1]), height: Number(fit[2]) } : q.get("fit") === "off" ? "off" : undefined,
					quality: Number(q.get("q")) || undefined, maxWidth: size("mw"), maxHeight: size("mh"), viewer: viewerId(q.get("v")),
					codec: q.get("codec") === "h264" ? "h264" : "jpeg", fps: Number(q.get("fps")), lite: q.get("lite") === "1",
				}, res);
				return; // the response stays open; stream.js writes and ends it
			}
			if (path === BASE + "/api/icon" && req.method === "GET") {
				const icon = service.iconFor(url.searchParams.get("k"));
				if (!icon) return send(res, 404, { ok: false, error: "not found" });
				// Keyed by content, so cacheable; an SVG opened on its own runs no script (sandbox, no sources).
				res.writeHead(200, { "content-type": icon.type, "content-length": icon.body.length, "cache-control": "private, max-age=86400, immutable",
					"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox", "x-content-type-options": "nosniff" });
				return res.end(icon.body);
			}
			if (path === BASE + "/api/suggest" && req.method === "GET") {
				return send(res, 200, { ok: true, ...service.humanSuggest(url.searchParams.get("profile") ?? "", url.searchParams.get("q") ?? "") });
			}
			if (path === BASE + "/api/download" && req.method === "GET") {
				const file = service.humanDownload(url.searchParams.get("id"));
				const ascii = file.fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
				res.writeHead(200, { "content-type": "application/octet-stream", "content-length": file.size, "cache-control": "no-store",
					"content-disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
					"content-security-policy": "default-src 'none'; sandbox", "x-content-type-options": "nosniff" });
				return createReadStream(file.path).on("error", () => res.destroy()).pipe(res);
			}
			if (path === BASE + "/api/upload" && req.method === "POST") {
				// A file for the page's file chooser, as it is (one request a file). The custom header makes a
				// cross-site request preflight, which DSH does not allow.
				if (req.headers?.["x-dsh-browser"] !== "1") return send(res, 403, { ok: false, error: "missing request header" });
				if (!/^application\/octet-stream\b/i.test(req.headers?.["content-type"] ?? "")) return send(res, 415, { ok: false, error: "A file is required." });
				const q = url.searchParams;
				return send(res, 200, { ok: true, ...(await service.humanStageUpload(q.get("profile") ?? "", q.get("tab") ?? "", q.get("name") ?? "", req, { drop: q.get("for") === "drop" })) });
			}
			if (path === BASE + "/api/stream-ack" && req.method === "POST") {
				const body = await readJson(req, 1024);
				return send(res, 200, service.humanStreamAck(body.stream, body.seq));
			}
			if (path === BASE + "/api/action" && req.method === "POST") {
				const body = await readJson(req);
				const { action, profile, tab } = body;
				let result;
				switch (action) {
					case "reset-access-summary": service.resetAccessSummary(); break;
					case "take": result = await service.humanControl(profile, tab, true); break;
					case "return": result = await service.humanControl(profile, tab, false, typeof body.note === "string" ? body.note.slice(0, 500) : ""); break;
					case "cancel-takeover": result = await service.humanCancelTakeover(profile, tab, typeof body.note === "string" ? body.note.slice(0, 500) : ""); break;
					case "show": result = await service.humanShow(profile, tab); break;
					case "input": result = await viewerInput(service, profile, tab, body); break;
					case "new-tab": result = await service.humanNewTab(profile, typeof body.url === "string" ? body.url : "", typeof body.session === "string" && body.session.length <= 160 ? body.session : undefined); break;
					case "navigate": result = await service.humanNavigate(profile, tab, String(body.url ?? "")); break;
					case "pick": result = await service.humanPick(profile, tab, { id: Number(body.id), index: body.index === undefined ? undefined : Number(body.index), value: typeof body.value === "string" ? body.value.slice(0, 100) : undefined }); break;
					case "reopen-tab": result = await service.humanReopenTab(typeof body.id === "string" ? body.id.slice(0, 40) : "", typeof body.session === "string" && body.session.length <= 160 ? body.session : undefined); break;
					case "drop-files": result = await service.humanDropFiles(profile, tab, { x: body.x, y: body.y, navSeq: Number.isSafeInteger(body.navSeq) ? body.navSeq : undefined, tokens: Array.isArray(body.files) ? body.files.slice(0, 20).map(String) : [] }); break;
					case "find": result = await service.humanFind(profile, tab, typeof body.query === "string" ? body.query.slice(0, 200) : "", Number(body.step) || 0); break;
					case "choose-files": result = await service.humanChooseFiles(profile, tab, Number(body.chooser), Array.isArray(body.files) ? body.files.slice(0, 20).map(String) : []); break;
					case "resize": result = await service.humanResize(profile, tab, { viewer: viewerId(body.viewer), width: body.width, height: body.height, zoom: body.zoom, auto: body.auto === true, fill: body.fill, claim: body.claim === true, repair: body.repair === true }); break;
					case "close-tab": result = await service.humanCloseTab(profile, tab); break;
					case "close-dock-tab": result = await service.humanCloseDockTab(tab); break;
					case "answer-approval": result = await service.humanAnswerApproval(String(body.id ?? ""), String(body.choice ?? "")); break;
					case "profile": result = await service.profileAction(String(body.op), String(body.name ?? ""), { force: body.force === true, label: body.label, tab: typeof body.tab === "string" ? body.tab : undefined, width: body.width, height: body.height, scale: body.scale, touch: body.touch === true }); break;
					case "sign-in-input": result = service.humanSignInInput(String(tab ?? ""), (Array.isArray(body.inputs) ? body.inputs.slice(0, 60) : []).map(sanitizeInput)); break;
					case "sign-in-resize": result = service.humanSignInResize(String(tab ?? ""), body); break;
					case "install-browser": result = service.installBrowser(); break;
					case "restore-approval-defaults": result = service.restoreApprovalDefaults(); break;
					case "preference": result = service.setPreference(String(body.key ?? ""), String(body.value ?? ""), typeof body.site === "string" && body.site ? body.site : undefined); break;
					case "endpoint": result = service.allowEndpoints(String(body.site ?? ""), [String(body.endpoint ?? "")], body.allow === true); break;
					case "hints": result = service.setHints(String(body.name ?? ""), body.words === null ? null : body.words); break;
					case "timings": result = service.setTimings(body.values); break;
					default: return send(res, 400, { ok: false, error: "Unknown action." });
				}
				return send(res, 200, { ok: true, ...result });
			}
			return send(res, 404, { ok: false, error: "not found" });
		} catch (err) {
			return send(res, err.status ?? (err.code === "UNKNOWN_TAB" || err.code === "UNKNOWN_PROFILE" ? 404 : 409), { ok: false, code: err.code, error: String(err.message ?? err).slice(0, 400) });
		}
	};
	return ctx.webServer.register({ kind: "prefix", path: BASE, auth: "required", handler });
}

function sanitizeInput(input) {
	if (!input || typeof input !== "object") throw Object.assign(new Error("input required"), { status: 400 });
	const out = { type: String(input.type) };
	for (const k of ["x", "y", "deltaX", "deltaY", "count"]) if (input[k] !== undefined) out[k] = Number(input[k]);
	for (const k of ["navSeq", "dialogId"]) {
		if (input[k] === undefined) continue;
		if (!Number.isSafeInteger(input[k]) || input[k] < 0) throw Object.assign(new Error("Invalid browser revision."), { status: 400 });
		out[k] = input[k];
	}
	if (typeof input.key === "string") out.key = input.key.slice(0, 40);
	if (typeof input.text === "string") out.text = input.text.slice(0, 4000);
	if (typeof input.accept === "boolean") out.accept = input.accept;
	if (typeof input.promptText === "string") out.promptText = input.promptText.slice(0, 2000);
	if (["left", "right", "middle"].includes(input.button)) out.button = input.button;
	if (Array.isArray(input.modifiers)) out.modifiers = input.modifiers.filter((m) => ["Shift", "Control", "Alt", "Meta"].includes(m)).slice(0, 4);
	if (["start", "move", "end"].includes(input.phase)) { out.phase = input.phase; out.id = Number(input.id) | 0; }
	if (typeof input.held === "boolean") out.held = input.held;
	if (Number.isFinite(Number(input.assist))) out.assist = Math.max(0, Math.min(40, Number(input.assist)));
	if (input.report === true) out.report = true;
	if (input.focus === true) out.focus = true;
	return out;
}
