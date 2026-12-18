import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { BrowserError } from "./backend.js";
import { SECRET_FILE, within } from "./files.js";
import { scrubText } from "./policy.js";

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_REPORTS = 24;
const TYPES = new Map(Object.entries({
	".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".json": "application/json", ".csv": "text/csv; charset=utf-8", ".txt": "text/plain; charset=utf-8",
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".svg": "image/svg+xml", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon",
	".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
	".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav",
	".wasm": "application/wasm", ".gltf": "model/gltf+json", ".glb": "model/gltf-binary", ".bin": "application/octet-stream",
}));
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; object-src 'none'; form-action 'self'; base-uri 'self'; frame-ancestors 'self'";
const HEADERS = { "Cache-Control": "no-store", "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const TEXT_HEADERS = { ...HEADERS, "Content-Type": "text/plain; charset=utf-8" };

function publicPart(part) {
	return part && !part.startsWith(".") && !/[/\\:\u0000-\u001f\u007f]/.test(part) && !SECRET_FILE.test(part);
}

function requestedPath(workspace, root, path) {
	if (typeof path !== "string" || !path.trim() || /^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
		throw new BrowserError("BAD_PREVIEW_PATH", "Give a relative or absolute path inside the current workspace.");
	}
	const source = resolve(workspace, path);
	const file = within(source, workspace) ? resolve(root, relative(workspace, source)) : source;
	if (!within(file, root) || (file !== root && !relative(root, file).split(sep).every(publicPart))) {
		throw new BrowserError("BAD_PREVIEW_PATH", "Use a non-hidden workspace path that does not contain credential files.");
	}
	return file;
}

export async function resolvePreview(workspace, path, assetsDir, name) {
	if (!workspace) throw new BrowserError("NO_WORKSPACE", "DSH did not resolve a workspace for this session.");
	const root = await realpath(workspace).catch(() => null);
	if (!root) throw new BrowserError("NO_WORKSPACE", "The session workspace is unavailable.");
	const entry = requestedPath(workspace, root, path);
	if (!/^\.html?$/i.test(extname(entry))) throw new BrowserError("BAD_PREVIEW_PATH", "Select an .html or .htm file.");
	const assetRoot = assetsDir == null ? null : requestedPath(workspace, root, assetsDir);
	if (assetRoot && (assetRoot === root || !within(entry, assetRoot)
		|| await realpath(assetRoot).catch(() => null) !== assetRoot || !(await lstat(assetRoot).catch(() => null))?.isDirectory())) {
		throw new BrowserError("BAD_PREVIEW_PATH", "assets_dir must be an existing output subfolder containing the HTML file.");
	}
	const file = await lstat(entry).catch(() => null);
	if (!file?.isFile() || file.nlink !== 1 || await realpath(entry).catch(() => null) !== entry) {
		throw new BrowserError("BAD_PREVIEW_PATH", "The HTML file must be a regular workspace file without file links.");
	}
	if (file.size > MAX_FILE_BYTES) throw new BrowserError("PREVIEW_TOO_LARGE", "The HTML file exceeds the 32 MiB preview limit.");
	const directory = assetRoot ?? dirname(entry);
	const origin = "https://" + name + ".dsh-preview.invalid";
	const url = origin + "/" + relative(directory, entry).split(sep).map(encodeURIComponent).join("/");
	return { origin, url, entry, directory, assets: !!assetRoot };
}

// Hash only the HTML entry already authorized by resolvePreview. Never
// resolve a file from a report or infer a server-side revision.
const documents=new WeakMap();
const digest=body=>createHash("sha256").update(body).digest("hex");
export function loadedRevision(page) { return documents.get(page.mainFrame()); }
export async function entryRevision(preview) {
	if (!preview?.entry || preview.server) return;
	const result=await serveFile(preview,preview.entry,"GET");
	if (result?.status===200) return digest(result.body);
}

async function serveFile(preview, file, method) {
	const type = TYPES.get(extname(file).toLowerCase());
	if (!type || (!preview.assets && file !== preview.entry)) return null;
	let handle;
	try {
		// Compare the opened file with the expected workspace file before reading its contents.
		if (await realpath(file) !== file) return null;
		const expected = await lstat(file);
		if (!expected.isFile() || expected.nlink !== 1) return null;
		const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
		handle = await open(file, flags);
		const info = await handle.stat();
		if (!info.isFile() || info.nlink !== 1 || info.ino !== expected.ino || info.dev !== expected.dev) return null;
		if (await realpath(process.platform === "linux" ? "/proc/self/fd/" + handle.fd : file) !== file) return null;
		if (info.size > MAX_FILE_BYTES) return { status: 413, headers: TEXT_HEADERS, body: "Preview file exceeds 32 MiB." };
		const headers = { ...HEADERS, "Content-Type": type };
		if (method === "HEAD") return { status: 200, headers: { ...headers, "Content-Length": String(info.size) } };
		const buffer = Buffer.alloc(info.size);
		const { bytesRead } = await handle.read({ buffer, position: 0 });
		return { status: 200, headers, body: buffer.subarray(0, bytesRead) };
	} catch {
		return null;
	} finally {
		await handle?.close().catch(() => {});
	}
}

/** This computer's own addresses: the only hosts a server preview may name. */
function loopbackHost(hostname) {
	const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
	return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * A preview of a page that a web server on this computer serves (a project's own dev or
 * start server). The page runs in the same offline preview browser as a workspace file;
 * DSH fetches its requests from that one origin, and nothing else is reachable.
 * @param address - http address on localhost, 127.x.x.x or [::1] (0.0.0.0 means 127.0.0.1).
 * @returns origin, the address without its query and fragment, and those (search) apart.
 */
export function resolveServerPreview(address) {
	let url;
	try { url = new URL(String(address ?? "").trim()); } catch {
		throw new BrowserError("BAD_PREVIEW_URL", "Give the full address of a web server on this computer, such as http://127.0.0.1:5173/.");
	}
	if (url.protocol !== "http:") throw new BrowserError("BAD_PREVIEW_URL", "Use an http:// address of a web server on this computer.");
	if (url.username || url.password) throw new BrowserError("BAD_PREVIEW_URL", "Leave credentials out of the address.");
	if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
	if (!loopbackHost(url.hostname)) {
		throw new BrowserError("BAD_PREVIEW_URL", "Only web servers on this computer can be previewed (localhost, 127.0.0.1 or [::1]). Open other sites in a normal tab with browser_navigate.");
	}
	return { origin: url.origin, url: url.origin + url.pathname, search: url.search + url.hash, server: true };
}

/** Status a server preview answers when nothing is listening at its origin. */
export const SERVER_UNREACHABLE = 502;

/** Redirects DSH follows for one request of a server preview. */
const MAX_REDIRECTS = 10;

/** A page that moves to a same-origin address (a redirect the offline browser cannot follow itself). */
function redirectPage(href) {
	const attribute = href.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
	return `<!doctype html><meta http-equiv="refresh" content="0;url=${attribute}"><script>location.replace(${JSON.stringify(href).replace(/</g, "\\u003c")})</script>`;
}

/**
 * One request of a server preview, fetched by DSH: the preview browser itself stays
 * offline. The offline browser cannot follow a redirect it is handed, so DSH follows
 * same-origin ones (a page load moves to the new address, so its relative links stay
 * right; other requests are fetched again), and one that leaves the origin is blocked
 * like any other request.
 */
async function fromServer(route, preview, timeoutMs) {
	const request = route.request();
	let url = request.url(), method = request.method(), postData = request.postDataBuffer() ?? undefined;
	try {
		for (let hop = 0; ; hop++) {
			const response = await route.fetch({ url, method, postData, maxRedirects: 0, maxRetries: 0, timeout: timeoutMs });
			const status = response.status(), location = response.headers().location;
			if (status < 300 || status >= 400 || !location || hop === MAX_REDIRECTS) return await route.fulfill({ response }).catch(() => {});
			const next = new URL(location, url);
			if (next.origin !== preview.origin) return await route.abort("blockedbyclient").catch(() => {});
			if (request.isNavigationRequest()) {
				return await route.fulfill({ status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" }, body: redirectPage(next.href) }).catch(() => {});
			}
			if (status === 303 || ((status === 301 || status === 302) && method === "POST")) { method = "GET"; postData = undefined; }
			url = next.href;
		}
	} catch (err) {
		const reason = String(err?.message ?? err).split("\n")[0].replace(/^[\w.]+: /, "").slice(0, 200);
		return route.fulfill({ status: SERVER_UNREACHABLE, headers: TEXT_HEADERS, body: `Nothing answered at ${preview.origin}: ${reason}` }).catch(() => {});
	}
}

export async function routePreview(context, preview, { timeoutMs = 30_000 } = {}) {
	// WebSockets (a dev server's live reload) stay closed: they cannot be passed through
	// while the preview browser is offline, so a server preview is reloaded after edits.
	await context.routeWebSocket("**/*", (socket) => socket.close({ code: 1008, reason: "Workspace preview" }));
	await context.route("**/*", async (route) => {
		const request = route.request();
		const url = new URL(request.url());
		if (url.origin !== preview.origin) return route.abort("blockedbyclient").catch(() => {});
		if (preview.server) return fromServer(route, preview, timeoutMs);
		const method = request.method();
		if (method !== "GET" && method !== "HEAD") return route.fulfill({ status: 405, headers: HEADERS }).catch(() => {});
		let parts;
		try { parts = url.pathname.slice(1).split("/").map(decodeURIComponent); } catch { parts = []; }
		let result;
		if (parts.length && parts.every(publicPart)) {
			const file = resolve(preview.directory, ...parts);
			if (within(file, preview.directory)) result = await serveFile(preview, file, method);
			if (request.isNavigationRequest?.()) {
				// An early navigation need not have an associated frame yet.
				const frame=(()=>{try{return request.frame();}catch{return null;}})();
				if (frame && !frame.parentFrame()) {
					documents.delete(frame);
					if (file===preview.entry && method==="GET" && result?.status===200) documents.set(frame,digest(result.body));
				}
			}
		}
		const missing = url.pathname === "/favicon.ico"
			? { status: 204, headers: HEADERS }
			: { status: 404, headers: TEXT_HEADERS, body: "Workspace preview file not found." };
		return route.fulfill(result ?? missing).catch(() => {});
	});
}

function locationOf(value, origin) {
	try {
		const url = new URL(value);
		return url.origin === origin ? url.pathname : url.origin;
	} catch { return ""; }
}

export function trackPreviewDiagnostics(page, { origin }) {
	const items = new Set();
	const add = (kind, message, location) => {
		const detail = scrubText(String(message).slice(0, 1600)).replace(/\s+/g, " ").slice(0, 400);
		const entry = [kind + ": " + detail, location].filter(Boolean).join(" — ");
		if (items.has(entry)) return;
		if (items.size >= MAX_REPORTS) items.delete(items.values().next().value);
		items.add(entry);
	};
	page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) items.clear(); });
	page.on("pageerror", (error) => add("JavaScript error", error.message));
	page.on("console", (message) => {
		if (!["error", "warning"].includes(message.type())) return;
		const location = message.location();
		const path = locationOf(location.url, origin);
		add("Console " + message.type(), message.text(), path ? path + ":" + (location.lineNumber + 1) : "");
	});
	page.on("requestfailed", (request) => {
		const path = locationOf(request.url(), origin);
		if (path) add("Request failed", request.failure()?.errorText || "Load failed", path);
	});
	page.on("response", (response) => {
		if (response.status() >= 400) add("Asset load", "HTTP " + response.status(), locationOf(response.url(), origin));
	});
	return items;
}
