// Host-side handle to one profile's worker process. Requests are bounded by
// timeouts; a worker exit rejects every pending request as
// BACKEND_DISCONNECTED. Starting is attempted at most once per caller request
// (no retry loops) and a recent failure is reported instead of relaunching.

import { createHash } from "node:crypto";
import { fork } from "node:child_process";
import { EventEmitter } from "node:events";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scrubText } from "./policy.js";
import yauzl from "yauzl";

const WORKER = join(dirname(fileURLToPath(import.meta.url)), "worker.js");

export class BrowserError extends Error {
	constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

import { MANAGED_VERSION, TARGETS } from "./browser-release.js";
export { MANAGED_VERSION };
const build = process.platform === "linux" ? TARGETS[process.arch] : undefined;

const CFT_DIR = /^chrome-for-testing-(\d+\.\d+\.\d+\.\d+)$/;

export function compareVersions(a, b) {
	const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
	for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
	return 0;
}

/**
 * The plugin's own browser: the newest Chrome for Testing installed under
 * browsersPath.
 */
export function managedChromium(browsersPath) {
	const names = build && existsSync(browsersPath) ? readdirSync(browsersPath) : [];
	const builds = names.map((n) => CFT_DIR.exec(n)).filter(Boolean)
		.filter((m) => existsSync(join(browsersPath, m[0], "INSTALLATION_COMPLETE")) && existsSync(join(browsersPath, m[0], `chrome-${build.platform}`, "chrome")))
		.map((m) => ({ version: m[1], dir: join(browsersPath, m[0]) }))
		.sort((x, y) => compareVersions(y.version, x.version));
	if (builds.length) return { version: builds[0].version, executable: join(builds[0].dir, `chrome-${build.platform}`, "chrome"), installed: true, kind: "chrome-for-testing" };
	return { version: "", executable: "", installed: false, kind: "none" };
}

/** Keep the last working browser until a complete verified replacement is ready. */
export async function installManagedChromium(browsersPath, { timeoutMs = 20 * 60_000, onLine = () => {} } = {}) {
	if (!build) throw new BrowserError("INSTALL_FAILED", "Managed Chrome supports Linux x64 and ARM64. Choose a custom executable on other hosts.");
	const signal = AbortSignal.timeout(timeoutMs);
	const version = MANAGED_VERSION;
	const folder = `chrome-${build.platform}`;
	const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/${build.platform}/${folder}.zip`;
	const current = managedChromium(browsersPath);
	if (current.installed && compareVersions(current.version, version) >= 0) {
		onLine(`Chrome ${current.version} is already installed.`);
		return { ok: true, version: current.version };
	}
	const target = join(browsersPath, `chrome-for-testing-${version}`);
	mkdirSync(browsersPath, { recursive: true });
	const work = mkdtempSync(join(browsersPath, ".chrome-install-"));
	const zip = join(work, "download.zip");
	const staging = join(work, "unpacked");
	try {
		onLine(`Downloading Chrome ${version}…`);
		const res = await fetch(url, { signal, redirect: "error" });
		if (!res.ok || !res.body) throw new BrowserError("INSTALL_FAILED", `Download failed (HTTP ${res.status}).`);
		const total = Number(res.headers.get("content-length")) || 0;
		let got = 0, shown = 0;
		const hash = createHash("sha256");
		const progress = new Transform({ transform(chunk, _enc, done) {
			got += chunk.length;
			if (got > 512 * 1024 * 1024) return done(new BrowserError("INSTALL_FAILED", "Browser archive exceeds size limit."));
			hash.update(chunk);
			const pct = total ? Math.floor(got * 100 / total) : 0;
			if (pct >= shown + 10) {
				shown = pct - (pct % 10);
				onLine(`Downloading Chrome ${version}… ${shown}%`);
			}
			done(null, chunk);
		} });
		await pipeline(Readable.fromWeb(res.body), progress, createWriteStream(zip), { signal });
		if (hash.digest("hex") !== build.sha256) throw new BrowserError("INSTALL_FAILED", "Chrome download failed SHA-256 verification. No browser was installed.");
		onLine("Verified SHA-256. Unpacking…");
		mkdirSync(staging, { recursive: true });
		const archive = await yauzl.openPromise(zip, { strictFileNames: true });
		try {
			for await (const entry of archive.eachEntry()) {
				signal.throwIfAborted();
				const mode = entry.externalFileAttributes >>> 16;
				const type = mode & 0o170000;
				if (!entry.fileName.startsWith(folder + "/") || (type && type !== 0o040000 && type !== 0o100000)) {
					throw new BrowserError("INSTALL_FAILED", "Unexpected file in the Chrome for Testing archive.");
				}
				const file = join(staging, entry.fileName);
				if (entry.fileName.endsWith("/")) {
					mkdirSync(file, { recursive: true });
					continue;
				}
				mkdirSync(dirname(file), { recursive: true });
				const input = await archive.openReadStreamPromise(entry);
				await pipeline(input, createWriteStream(file, { flags: "wx", mode: mode & 0o111 ? 0o755 : 0o644 }), { signal });
			}
		} finally {
			archive.close();
		}
		if (!existsSync(join(staging, `chrome-${build.platform}`, "chrome"))) throw new BrowserError("INSTALL_FAILED", "The download did not contain a Chrome executable.");
		writeFileSync(join(staging, "INSTALLATION_COMPLETE"), version + "\n");
		try {
			renameSync(staging, target);
		} catch (error) {
			// A CLI installer or a second profile may have finished the same build.
			if (!["EEXIST", "ENOTEMPTY"].includes(error.code) || !existsSync(join(target, "INSTALLATION_COMPLETE")) || !existsSync(join(target, folder, "chrome"))) throw error;
		}
		onLine(`Installed Chrome ${version}.`);
		return { ok: true, version };
	} catch (err) {
		throw err instanceof BrowserError ? err : new BrowserError("INSTALL_FAILED", "Browser installation failed: " + String(err?.message ?? err).slice(0, 200));
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

/** The Chrome version that last opened a profile (from its "Last Version" file), or "". */
export function profileBrowserVersion(userDataDir) {
	try { return readFileSync(join(userDataDir, "Last Version"), "utf8").trim(); } catch { return ""; }
}

const PASS_ENV = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "TMPDIR", "XDG_RUNTIME_DIR", "FONTCONFIG_PATH"];
// Where this computer keeps its graphics drivers and which card to use, when it says so.
const GRAPHICS_ENV = ["__EGL_VENDOR_LIBRARY_DIRS", "__EGL_VENDOR_LIBRARY_FILENAMES", "LIBGL_DRIVERS_PATH", "GBM_BACKENDS_PATH", "DRI_PRIME", "__NV_PRIME_RENDER_OFFLOAD"];
const DISPLAY_ENV = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS", "XDG_SESSION_TYPE"];

/** Environment for browser processes: no API keys or DSH secrets are inherited. */
/** What Chrome prints when it cannot start its sandbox. */
export const SANDBOX_FAILURE = /no usable sandbox|failed to move to new namespace|suid sandbox helper|running as root without --no-sandbox|namespace sandbox failed/i;

export function minimalEnv(extra = {}, { display = false } = {}) {
	const env = {};
	for (const key of PASS_ENV.concat(GRAPHICS_ENV, display ? DISPLAY_ENV : [])) if (process.env[key] !== undefined) env[key] = process.env[key];
	return { ...env, ...extra };
}

export class ProfileBackend extends EventEmitter {
	constructor({ profile, launchOptions, log = () => {} }) {
		super();
		this.profile = profile;
		this.launchOptions = launchOptions;
		this.log = log;
		this.child = null;
		this.state = "stopped";
		this.lastError = null;
		this.lastFailureAt = 0;
		this.browserVersion = "";
		this.startedAt = 0;
		this.pending = new Map();
		this.nextId = 1;
		this.stderrTail = [];
		this.starting = null;
	}

	status() {
		return { profile: this.profile, state: this.state, lastError: this.lastError, browserVersion: this.browserVersion, sandboxed: this.sandboxed, offscreen: this.offscreen === true, startedAt: this.startedAt || null, pid: this.child?.pid ?? null, stderr: this.stderrTail.slice(-8) };
	}

	async ensure(signal) {
		if (this.state === "running") return;
		if (this.starting) return this.starting;
		if (this.state === "failed" && Date.now() - this.lastFailureAt < 5000) throw new BrowserError(this.lastError?.code ?? "LAUNCH_FAILED", "The browser failed to start a moment ago: " + (this.lastError?.message ?? "unknown error"));
		this.starting = this.start(signal).finally(() => { this.starting = null; });
		return this.starting;
	}

	async start(signal) {
		this.state = "starting";
		this.emit("state");
		const opts = this.launchOptions;
		const env = minimalEnv(opts.browsersPath ? { PLAYWRIGHT_BROWSERS_PATH: opts.browsersPath } : {}, { display: !opts.headless });
		const child = fork(WORKER, [], { stdio: ["ignore", "ignore", "pipe", "ipc"], env, cwd: opts.outputDir, serialization: "advanced" });
		this.child = child;
		child.stderr.on("data", (chunk) => {
			for (const line of String(chunk).split("\n")) if (line.trim()) { this.stderrTail.push(scrubText(line.trim()).slice(0, 300)); if (this.stderrTail.length > 30) this.stderrTail.shift(); }
		});
		child.on("message", (msg) => this.onMessage(msg));
		child.on("exit", (code, sig) => this.onExit(child, code, sig));
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new BrowserError("LAUNCH_FAILED", "The browser worker did not become ready.")), 15000);
			const onReady = (msg) => { if (msg?.event === "ready") { clearTimeout(timer); child.off("message", onReady); resolve(); } };
			child.on("message", onReady);
			child.once("exit", () => { clearTimeout(timer); reject(new BrowserError("LAUNCH_FAILED", "The browser worker exited during startup: " + (this.stderrTail.at(-1) ?? "no output"))); });
		}).catch((err) => { this.fail(err); throw err; });
		try {
			const started = await this.request("start", opts, { timeoutMs: 60000, signal, allowStarting: true });
			this.browserVersion = started.browserVersion;
			this.sandboxed = started.sandboxed;
			this.offscreen = started.offscreen === true;
			this.graphics = started.graphics ?? null;
			this.state = "running";
			this.startedAt = Date.now();
			this.lastError = null;
			this.emit("state");
			this.emit("started", started);
			return started;
		} catch (err) {
			this.fail(err);
			try { child.kill("SIGKILL"); } catch { /* gone */ }
			throw err;
		}
	}

	fail(err) {
		this.state = "failed";
		this.lastFailureAt = Date.now();
		this.lastError = { code: err.code ?? "LAUNCH_FAILED", message: scrubText(err.message).slice(0, 400), at: Date.now() };
		this.emit("state");
	}

	onMessage(msg) {
		if (!msg || typeof msg !== "object") return;
		if (msg.event) { this.emit("worker-event", msg.event, msg.data); return; }
		const entry = this.pending.get(msg.id);
		if (!entry) return;
		this.pending.delete(msg.id);
		entry.cleanup();
		if (msg.ok) entry.resolve(msg.result);
		else entry.reject(new BrowserError(msg.error?.code ?? "BACKEND_ERROR", msg.error?.message ?? "Browser backend error."));
	}

	onExit(child, code, sig) {
		if (this.child !== child) return;
		this.child = null;
		const wasRunning = this.state === "running";
		for (const [, entry] of this.pending) { entry.cleanup(); entry.reject(new BrowserError("BACKEND_DISCONNECTED", "The browser backend disconnected before the operation finished; its effect is unknown.")); }
		this.pending.clear();
		if (this.state !== "failed") this.state = this.stopping ? "stopped" : "disconnected";
		if (!this.stopping && wasRunning) this.lastError = { code: "BACKEND_DISCONNECTED", message: `Browser worker exited (${sig ?? code}).`, at: Date.now() };
		this.stopping = false;
		this.emit("state");
		this.emit("exit", { wasRunning, code, signal: sig });
	}

	request(op, args, { timeoutMs = 30000, signal, allowStarting = false } = {}) {
		if (!this.child || (!allowStarting && this.state !== "running")) return Promise.reject(new BrowserError("BACKEND_DISCONNECTED", "The browser is not running."));
		if (signal?.aborted) return Promise.reject(new BrowserError("ABORTED", "Cancelled."));
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				cleanup();
				reject(new BrowserError("TIMEOUT", `The browser did not answer within ${Math.round(timeoutMs / 1000)} s; the operation's effect is unknown.`));
			}, timeoutMs);
			// Cancellation stops waiting; the worker still completes or times out
			// the in-flight operation on its own, so the effect may still happen.
			const onAbort = () => { this.pending.delete(id); cleanup(); reject(new BrowserError("ABORTED", "Cancelled while the browser was working; the operation may still complete.")); };
			const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); };
			signal?.addEventListener("abort", onAbort, { once: true });
			this.pending.set(id, { resolve, reject, cleanup });
			try { this.child.send({ id, op, args }); } catch (err) { this.pending.delete(id); cleanup(); reject(new BrowserError("BACKEND_DISCONNECTED", "Could not reach the browser backend.")); }
		});
	}

	async stop() {
		const child = this.child;
		if (!child) { this.state = "stopped"; this.emit("state"); return; }
		this.stopping = true;
		const exited = new Promise((resolve) => child.once("exit", resolve));
		try { await this.request("stop", {}, { timeoutMs: 12000, allowStarting: true }); } catch { /* fall through to signals */ }
		const term = setTimeout(() => { try { child.kill("SIGTERM"); } catch { /* gone */ } }, 3000);
		const kill = setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* gone */ } }, 8000);
		await exited;
		clearTimeout(term);
		clearTimeout(kill);
	}
}
