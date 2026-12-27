// A person's sign-in browser on an invisible screen, shown in the side panel.
//
// Some sites refuse to sign in while a browser is remote-controlled, and say so
// truthfully: the DSH Browser reports being automated. This is the other way: an
// ordinary browser that nothing controls, on a private screen (signin-screen.py).
// The person sees that screen's picture and uses its mouse and keyboard. Only the
// viewer's routes reach it; no agent tool does.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { minimalEnv } from "./backend.js";

const HELPER = fileURLToPath(new URL("./signin-screen.py", import.meta.url));
/** The system's own Python first: another one on the PATH often lacks the system's libraries. */
const python = () => ["/usr/bin/python3", "/usr/local/bin/python3"].find((path) => existsSync(path)) ?? "python3";
const env = () => minimalEnv(Object.fromEntries(["XDG_DATA_DIRS", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "GST_PLUGIN_SYSTEM_PATH"].filter((k) => process.env[k]).map((k) => [k, process.env[k]])));

/** Chrome's window gets no narrower than this; a narrower panel shows it scaled down. */
const MIN_WIDTH = 500, MIN_HEIGHT = 320;
/** With nobody watching for this long, the sign-in ends, so that agents do not wait for ever. */
const UNWATCHED_MS = 10 * 60_000;
const START_MS = 30_000;

/** Whether this computer has what the invisible screen needs, and what is missing. */
export function checkSignInScreen() {
	if (process.platform !== "linux") return Promise.resolve({ ok: false, missing: ["Linux"] });
	return new Promise((resolve) => {
		const child = spawn(python(), ["-I", HELPER, "--check"], { env: env(), stdio: ["ignore", "pipe", "ignore"], timeout: 15_000 });
		let out = "";
		child.stdout.on("data", (d) => { out += d; });
		child.on("error", () => resolve({ ok: false, missing: ["Python 3"] }));
		child.on("close", () => { try { const r = JSON.parse(out); resolve({ ok: r.ok === true, missing: r.missing ?? [] }); } catch { resolve({ ok: false, missing: ["Python 3"] }); } });
	});
}

/** The screen for a panel of this size, in CSS pixels. */
export function screenSize(width, height, scale) {
	const w = Math.min(Math.max(Number(width) || 1000, 200), 2560), h = Math.min(Math.max(Number(height) || 800, 200), 1600);
	const up = Math.max(1, MIN_WIDTH / w, MIN_HEIGHT / h);
	const even = (n) => Math.round((n * up * scale) / 2) * 2; // picture encoders take even sizes
	return { width: even(w), height: even(h) };
}

export class SignInScreen {
	constructor({ executable, args, width, height, scale, touch = false, log = () => {}, unwatchedMs = UNWATCHED_MS }) {
		this.scale = Number(scale) >= 1.5 ? 2 : 1; // a phone's or sharp display's picture has twice the pixels
		this.log = log;
		this.frame = null;
		this.typing = false; // a text field has the focus (phones bring up their keyboard)
		this.waiting = new Set();
		this.ended = false;
		this.watchedAt = Date.now();
		this.started = Promise.withResolvers();
		const over = Promise.withResolvers();
		this.over = over.promise; // settles once the browser and its screen are gone
		this.settle = over.resolve;
		this.started.promise.catch(() => {});
		this.size = screenSize(width, height, this.scale);
		const command = [executable, ...args.slice(0, -1), "--ozone-platform=wayland", "--start-maximized", ...(this.scale > 1 ? [`--force-device-scale-factor=${this.scale}`] : []), args.at(-1)];
		this.child = spawn(python(), ["-I", HELPER, JSON.stringify({ ...this.size, touch: touch === true, command })], { env: env(), stdio: ["pipe", "pipe", "pipe"] });
		this.child.stdin.on("error", () => {});
		this.child.stdout.on("data", (chunk) => this.read(chunk));
		this.child.stderr.on("data", () => {});
		this.child.on("error", (err) => this.finish(err.message));
		this.child.on("close", () => this.finish(this.error ?? "The sign-in browser closed right away."));
		this.timer = setInterval(() => {
			if (this.shown && !this.waiting.size && Date.now() - this.watchedAt > unwatchedMs) { this.log("the sign-in browser closed: nobody was looking at it"); this.unwatched = true; void this.close(); }
		}, Math.min(15_000, unwatchedMs));
		this.timer.unref?.();
		const late = setTimeout(() => { this.error ??= "The sign-in browser did not appear."; void this.close(); }, START_MS);
		late.unref?.();
		this.started.promise.finally(() => clearTimeout(late)).catch(() => {});
	}

	read(chunk) {
		this.rest = this.rest?.length ? Buffer.concat([this.rest, chunk]) : chunk;
		for (;;) {
			if (this.incoming) {
				if (this.rest.length < this.incoming.bytes) return;
				this.frame = { seq: this.incoming.seq, width: this.incoming.width, height: this.incoming.height, body: Buffer.from(this.rest.subarray(0, this.incoming.bytes)) };
				this.rest = this.rest.subarray(this.incoming.bytes);
				this.incoming = null;
				this.wake();
				continue;
			}
			const end = this.rest.indexOf(10);
			if (end < 0) return;
			let message;
			try { message = JSON.parse(this.rest.subarray(0, end).toString()); } catch { message = {}; }
			this.rest = this.rest.subarray(end + 1);
			if (message.type === "frame") this.incoming = message;
			else if (message.type === "shown") { this.shown = true; this.watchedAt = Date.now(); this.started.resolve(); }
			else if (message.type === "typing") { this.typing = message.on === true; this.wake(); }
			else if (message.type === "error") { this.error = message.message; this.log(`sign-in screen: ${message.message}`); }
		}
	}

	wake() { for (const go of this.waiting) go(); }

	finish(reason) {
		if (this.ended) return;
		this.ended = true;
		clearInterval(this.timer);
		this.started.reject(new Error(reason));
		this.frame = null;
		this.wake();
		this.settle();
	}

	/** The newest picture after `seq`, or none when nothing changed for a while (its answer still says whether a text field has the focus). */
	async next(seq, typing, { ms = 15_000, signal } = {}) {
		const due = () => this.ended || (this.frame && this.frame.seq > seq) || (this.frame && typing !== undefined && typing !== this.typing);
		this.watchedAt = Date.now();
		if (!due() && !signal?.aborted) {
			await new Promise((resolve) => {
				const go = () => { if (due() || signal?.aborted) finish(); };
				const finish = () => { clearTimeout(timer); this.waiting.delete(go); signal?.removeEventListener("abort", finish); resolve(); };
				const timer = setTimeout(finish, ms);
				this.waiting.add(go);
				signal?.addEventListener("abort", finish, { once: true });
			});
			this.watchedAt = Date.now();
		}
		return { ended: this.ended, typing: this.typing, seq: this.frame?.seq ?? 0, frame: this.frame && this.frame.seq > seq ? this.frame : null };
	}

	say(message) { if (!this.ended && this.child.stdin.writable) this.child.stdin.write(JSON.stringify(message) + "\n"); }

	/** What the person did, in the viewer's own words (see sanitizeInput in routes.js). */
	input({ type, x, y, button = "left", modifiers, deltaX = 0, deltaY = 0, key, text, phase, id }) {
		const at = Number.isFinite(x) && Number.isFinite(y) ? { x, y } : {};
		if (type === "move") this.say({ type, ...at });
		else if (type === "down" || type === "up") this.say({ type: "button", down: type === "down", button, modifiers, ...at });
		else if (type === "click") for (const down of [true, false]) this.say({ type: "button", down, button, modifiers, ...at });
		else if (type === "touch" && phase && id >= 0 && id < 10 && (phase === "end" || "x" in at)) this.say({ type, phase, id, ...at });
		else if (type === "wheel" && Number.isFinite(deltaX) && Number.isFinite(deltaY)) this.say({ type, dx: deltaX, dy: deltaY, ...at });
		else if (type === "key" && key) this.say({ type, key });
		else if (type === "text" && text) this.say({ type, text });
	}

	resize(width, height) {
		const size = screenSize(width, height, this.scale);
		if (size.width === this.size.width && size.height === this.size.height) return;
		this.size = size;
		this.say({ type: "size", ...size });
	}

	/** End it as closing the window would: the browser saves its cookies first. */
	async close() {
		if (this.ended) return;
		const gone = new Promise((resolve) => this.child.once("close", resolve));
		this.child.stdin.end();
		const timer = setTimeout(() => this.child.kill("SIGKILL"), 12_000);
		await gone;
		clearTimeout(timer);
	}
}

export const newTabId = () => "t_" + randomBytes(6).toString("hex");
