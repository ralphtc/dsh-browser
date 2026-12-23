// Live pictures for the remote browser page (the side panel, a separate viewer window, a phone).
//
// The tab's Chrome pushes a JPEG each time it draws the page (a screencast; see streamStart in worker.js) and
// sends the next one only when told the last was taken. One long-lived response per remote page carries the
// pictures as they come (up to 30 a second, 60 on a link that keeps up), so there is no request per picture: the rate follows each connection (at most WINDOW
// pictures a page has not confirmed yet, and no new ones while its connection is still sending), and a still page
// sends nothing but a small ping each second, which keeps proxies open and tells the page it is still connected.
//
// The response is binary, one message after another:
//   u32 (big-endian) header length · header (JSON) · u32 image length · image (JPEG, may be empty)
// Headers: {type: "hello", stream, navSeq} · {type: "frame", seq, navSeq, viewport, title, scroll} · {type: "title", title} ·
//          {type: "loading", loading, progress} · {type: "chooser", chooser} (a file picker the page asks for) ·
//          {type: "opened", tab, background} (a tab this page opened) ·
//          {type: "video", seq, key, codec?, navSeq, viewport, title, scroll | repeat} + an H.264 access unit (Annex B),
//          for a page that asked for codec=h264; {type: "codec", codec: "jpeg"} when it falls back to pictures ·
//          {type: "dialog", dialog} · {type: "nav", navSeq} · {type: "ping", navSeq} · {type: "closed"}
// Its content type is a video type, so a streaming proxy streams it through instead of buffering it.
// The page confirms each picture it has shown (POST stream-ack), which is what lets the next ones go.

import { randomBytes } from "node:crypto";
import { VideoEncoder, videoEncoders } from "./video.js";

export const STREAM_TYPE = "video/x-dsh-browser-frames";
export const WINDOW = 3;
export const MIN_INTERVAL_MS = 1000 / 30;
// Up to 60 a second once the pages showing a tab keep up at full quality (a fast link: this computer, a home
// network); back to 30 as soon as they do not.
export const FAST_INTERVAL_MS = 1000 / 60;
const PING_MS = 1000;
const STOP_AFTER_MS = 3000;
const SILENT_PAGE_MS = 15000; // a page that confirms nothing for this long (gone, frozen) is closed
// JPEG quality steps: when the pages' connections are what holds the next picture back (Chrome has drawn it and
// waits for the earlier ones to be confirmed) for most of the time, the pictures get smaller, so each arrives
// sooner; quality comes back once they keep up again.
export const QUALITY_STEPS = [72, 60, 48, 38];
const TUNE_MS = 2000, RAISE_AFTER_MS = 6000;

export function encodeMessage(header, image) {
	const json = Buffer.from(JSON.stringify(header), "utf8");
	const body = image ? (Buffer.isBuffer(image) ? image : Buffer.from(image)) : null;
	const out = Buffer.allocUnsafe(8 + json.length + (body?.length ?? 0));
	out.writeUInt32BE(json.length, 0);
	json.copy(out, 4);
	out.writeUInt32BE(body?.length ?? 0, 4 + json.length);
	if (body) body.copy(out, 8 + json.length);
	return out;
}

/** Messages back out of a byte stream (for tests and tools; the page has its own reader). */
export function* decodeMessages(buffer) {
	let at = 0;
	while (at + 8 <= buffer.length) {
		const h = buffer.readUInt32BE(at);
		if (at + 8 + h > buffer.length) return;
		const n = buffer.readUInt32BE(at + 4 + h);
		if (at + 8 + h + n > buffer.length) return;
		yield { header: JSON.parse(buffer.subarray(at + 4, at + 4 + h).toString("utf8")), image: buffer.subarray(at + 8 + h, at + 8 + h + n), end: at + 8 + h + n };
		at += 8 + h + n;
	}
}

export class LiveStreams {
	constructor({ log = () => {}, now = () => Date.now(), timers = { setTimeout, clearTimeout, setInterval, clearInterval }, encoders = () => videoEncoders(), makeEncoder = (o) => new VideoEncoder(o) } = {}) {
		this.encoders = encoders;
		this.makeEncoder = makeEncoder;
		this.log = log;
		this.now = now;
		this.t = timers;
		this.byTab = new Map();    // tabId -> { tabId, profile, subs, control, pendingSeq, lastAckAt, ackTimer, stopTimer }
		this.byId = new Map();     // stream id -> subscriber
	}

	/**
	 * Show a tab live in one remote page. control: { start(), ack(seq), stop(), capture() } for this tab's
	 * worker. start() runs before anything is written, so an error (a desktop-window browser) is an ordinary
	 * error response and the page asks for pictures one at a time instead.
	 */
	async open(tab, res, control, { viewer = "", codec = "jpeg", fps, lite = false } = {}) {
		const tabId = tab.tabId;
		let entry = this.byTab.get(tabId);
		if (!entry) { entry = { tabId, profile: tab.profile, subs: new Set(), control, pendingSeq: null, lastAckAt: 0, ackTimer: 0, stopTimer: 0, lastFrame: null, step: 0, tunedAt: this.now(), keptUpSince: this.now(), heldSince: null, heldMs: 0, interval: MIN_INTERVAL_MS }; this.byTab.set(tabId, entry); }
		this.t.clearTimeout(entry.stopTimer); entry.stopTimer = 0;
		// Chrome has one capture per tab. A low-data viewer must not reduce a
		// full-quality viewer's picture. Delivery pacing stays per subscriber.
		const primary = lite && [...entry.subs].find(s => !s.lite);
		if (!primary) {
			try { await control.start(QUALITY_STEPS[entry.step]); }
			catch (err) { if (!entry.subs.size) this.byTab.delete(tabId); throw err; }
			entry.control = control;
		}
		const limit = [5, 10, 15, 24, 30].includes(fps) ? fps : lite ? 10 : 0;
		const sub = { id: randomBytes(9).toString("base64url"), res, entry, viewer, control, lite, period: limit ? 1000 / limit : 0, due: 0, paceTimer: 0, inflight: new Set(), latest: null, blocked: false, closed: false, lastAckAt: this.now(), ping: 0,
			// H.264 for a page that asks (a slow link) where this computer can encode it; else JPEG pictures.
			codec: codec === "h264" && this.encoders().length ? "h264" : "jpeg", encoderAt: 0, video: null };
		res.writeHead(200, { "content-type": STREAM_TYPE, "cache-control": "no-store, no-transform", "x-accel-buffering": "no", "x-content-type-options": "nosniff" });
		res.socket?.setNoDelay?.(true);
		this.byId.set(sub.id, sub);
		entry.subs.add(sub);
		if (res.destroyed) { this.close(sub); return sub.id; }
		const end = () => this.close(sub);
		res.on("close", end);
		res.on("error", end);
		this.write(sub, { type: "hello", stream: sub.id, navSeq: tab.navSeq, codec: sub.codec });
		if (tab.dialog) this.write(sub, { type: "dialog", dialog: tab.dialog });
		// The picture as it is now: Chrome draws again only when something changes.
		const recent = entry.lastFrame && entry.lastFrame.navSeq === tab.navSeq && this.now() - entry.lastFrame.at < 1500 ? entry.lastFrame : null;
		if (recent) { this.send(sub, recent); this.maybeAck(entry); }
		else control.capture().then((shot) => {
			if (sub.closed || !shot?.image || sub.shown) return; // a live picture got there first: it is newer
			this.send(sub, { seq: 0, navSeq: shot.navSeq, viewport: shot.viewport, title: shot.title ?? "", image: Buffer.from(shot.image, "base64") });
		}, () => {});
		sub.ping = this.t.setInterval(() => {
			if (sub.closed) return;
			if (sub.inflight.size && this.now() - sub.lastAckAt > SILENT_PAGE_MS) { this.log("live pictures: a page stopped confirming; closing its stream"); sub.res.destroy(); return; }
			if (!sub.blocked) this.write(sub, { type: "ping", navSeq: tab.navSeq });
			this.tune(sub.entry);
		}, PING_MS);
		return sub.id;
	}

	/** The page has shown pictures up to seq: let more go. */
	ack(id, seq) {
		const sub = this.byId.get(id);
		if (!sub) return false;
		for (const s of sub.inflight) if (s <= seq) sub.inflight.delete(s);
		sub.lastAckAt = this.now();
		this.pump(sub);
		this.maybeAck(sub.entry);
		return true;
	}

	/** A picture from the worker (worker event streamFrame). */
	onFrame({ tabId, seq, navSeq, image, viewport, title, scroll }) {
		const entry = this.byTab.get(tabId);
		if (!entry || !entry.subs.size) return false;
		const frame = { seq, navSeq, viewport, title, scroll, image: Buffer.isBuffer(image) ? image : Buffer.from(image), at: this.now() };
		entry.lastFrame = frame;
		entry.pendingSeq = seq;
		for (const sub of entry.subs) { sub.latest = frame; this.pump(sub); }
		this.maybeAck(entry);
		return true;
	}

	/** Tab events the pages show: a dialog (or its end), loading, a file chooser, a title, a new page, a closed tab. */
	onEvent(event, { tabId, ...data }) {
		const entry = this.byTab.get(tabId);
		if (!entry) return;
		if (event === "dialog") for (const sub of entry.subs) this.write(sub, { type: "dialog", dialog: { id: data.id, type: data.type, message: data.message, defaultValue: data.defaultValue } });
		else if (event === "dialogClosed") for (const sub of entry.subs) this.write(sub, { type: "dialog", dialog: null });
		else if (event === "loading") for (const sub of entry.subs) this.write(sub, { type: "loading", loading: !!data.loading, progress: data.progress });
		else if (event === "opened") for (const sub of entry.subs) this.write(sub, { type: "opened", tab: data.opened, background: !!data.background });
		else if (event === "chooser") for (const sub of entry.subs) this.write(sub, { type: "chooser", chooser: data.id ? { id: data.id, multiple: !!data.multiple, accept: data.accept ?? "" } : null });
		else if (event === "title") { if (entry.lastFrame) entry.lastFrame.title = data.title; for (const sub of entry.subs) this.write(sub, { type: "title", title: data.title }); }
		else if (event === "navigated") {
			entry.lastFrame = null;
			for (const sub of entry.subs) {
				sub.latest = null;
				this.write(sub, { type: "nav", navSeq: data.navSeq });
			}
		}
		else if (event === "tabClosed") { for (const sub of [...entry.subs]) { this.write(sub, { type: "closed" }); sub.res.end(); this.close(sub); } }
	}

	/** Every stream of a profile whose worker stopped. */
	closeProfile(profile) {
		for (const entry of [...this.byTab.values()]) if (entry.profile === profile) for (const sub of [...entry.subs]) { sub.res.end(); this.close(sub); }
	}

	send(sub, frame) {
		sub.shown = true;
		sub.due = this.now() + sub.period;
		if (sub.codec === "h264" && this.sendVideo(sub, frame)) return;
		sub.inflight.add(frame.seq);
		this.write(sub, { type: "frame", seq: frame.seq, navSeq: frame.navSeq, viewport: frame.viewport, title: frame.title, ...(frame.scroll ? { scroll: frame.scroll } : {}) }, frame.image);
	}

	/** A picture as H.264 (an encoder per page and picture size: each starts with a key picture). */
	sendVideo(sub, frame) {
		const size = frame.viewport ? frame.viewport.width + "x" + frame.viewport.height : "";
		const resized = !!sub.video && sub.video.size !== size;
		if (sub.video && (resized || sub.video.closed)) { sub.video.close(); sub.video = null; }
		if (!sub.video) {
			const encoder = this.encoders()[sub.encoderAt];
			if (!encoder) { this.dropVideo(sub); return false; }
			const video = sub.video = this.makeEncoder({ encoder, log: this.log,
				onUnit: (unit, meta, about) => {
					if (sub.video !== video) return;
					if (meta.repeat) this.write(sub, { type: "video", seq: meta.seq, repeat: true, key: about.key, ...(about.codec ? { codec: about.codec } : {}) }, unit);
					else this.write(sub, { type: "video", seq: meta.seq, navSeq: meta.navSeq, viewport: meta.viewport, title: meta.title, key: about.key, ...(about.codec ? { codec: about.codec } : {}), ...(meta.scroll ? { scroll: meta.scroll } : {}) }, unit);
				},
				// This encoder failed (no GPU encoder free, ffmpeg gone): the next one, else pictures again.
				onExit: () => { if (sub.closed || sub.video !== video) return; sub.video = null; sub.encoderAt++; sub.inflight.clear(); sub.latest = sub.entry.lastFrame; this.pump(sub); this.maybeAck(sub.entry); },
			});
			video.size = size;
			// A new size: its first picture as JPEG at once, while the new encoder starts (that takes a moment).
			if (resized) { video.encode(frame.image, { seq: -1, repeat: true }); return false; }
		}
		sub.inflight.add(frame.seq);
		sub.video.encode(frame.image, { seq: frame.seq, navSeq: frame.navSeq, viewport: frame.viewport, title: frame.title, scroll: frame.scroll });
		return true;
	}

	dropVideo(sub) {
		sub.codec = "jpeg"; sub.video = null;
		this.write(sub, { type: "codec", codec: "jpeg" });
	}

	pump(sub) {
		if (sub.closed || sub.blocked || !sub.latest || sub.inflight.size >= WINDOW) return;
		if (sub.paceTimer) return;
		const wait = sub.due - this.now();
		if (wait > 0) {
			sub.paceTimer = this.t.setTimeout(() => {
				sub.paceTimer = 0;
				this.pump(sub);
				this.maybeAck(sub.entry);
			}, wait);
			return;
		}
		const frame = sub.latest;
		sub.latest = null;
		this.send(sub, frame);
	}

	write(sub, header, image) {
		if (sub.closed) return;
		const ok = sub.res.write(encodeMessage(header, image));
		if (!ok && !sub.blocked) {
			sub.blocked = true;
			sub.res.once("drain", () => { sub.blocked = false; this.pump(sub); this.maybeAck(sub.entry); });
		}
	}

	// One ready viewer can drive capture. A lagging viewer keeps only the latest
	// unsent JPEG. Coalesce before its encoder so H.264 references stay intact.
	maybeAck(entry) {
		if (entry.pendingSeq === null || entry.ackTimer) return;
		let fastest = Infinity;
		for (const sub of entry.subs) {
			if (!sub.blocked && !sub.latest && sub.inflight.size < WINDOW) fastest = Math.min(fastest, sub.period);
		}
		if (fastest === Infinity) { entry.heldSince ??= this.now(); return; }
		if (entry.heldSince !== null) { entry.heldMs += this.now() - entry.heldSince; entry.heldSince = null; }
		const wait = entry.lastAckAt + Math.max(entry.interval, fastest) - this.now();
		const go = () => {
			entry.ackTimer = 0;
			if (entry.pendingSeq === null) return;
			const seq = entry.pendingSeq;
			entry.pendingSeq = null;
			entry.lastAckAt = this.now();
			Promise.resolve(entry.control.ack(seq)).catch(() => {});
		};
		if (wait > 0) entry.ackTimer = this.t.setTimeout(go, wait);
		else go();
	}

	/** Every TUNE_MS: smaller pictures while the connections hold the next one back most of the time; better ones once they keep up. */
	tune(entry) {
		const now = this.now();
		if (now - entry.tunedAt < TUNE_MS || !entry.subs.size) return;
		const held = (entry.heldMs + (entry.heldSince !== null ? now - entry.heldSince : 0)) / (now - entry.tunedAt);
		entry.heldMs = 0; if (entry.heldSince !== null) entry.heldSince = now;
		entry.tunedAt = now;
		if (held <= 0.15) { if (!entry.keptUpSince) entry.keptUpSince = now; } else entry.keptUpSince = 0;
		entry.interval = entry.keptUpSince && entry.step === 0 ? FAST_INTERVAL_MS : MIN_INTERVAL_MS;
		let step = entry.step;
		if (held > 0.5 && step < QUALITY_STEPS.length - 1) step++;
		else if (entry.keptUpSince && now - entry.keptUpSince >= RAISE_AFTER_MS && step > 0) { step--; entry.keptUpSince = now; }
		if (step === entry.step) return;
		entry.step = step;
		Promise.resolve(entry.control.start(QUALITY_STEPS[step])).catch(() => {});
	}

	close(sub) {
		if (sub.closed) return;
		sub.closed = true;
		this.t.clearInterval(sub.ping);
		this.t.clearTimeout(sub.paceTimer);
		sub.video?.close(); sub.video = null;
		this.byId.delete(sub.id);
		const entry = sub.entry;
		entry.subs.delete(sub);
		if (entry.subs.size) {
			if (entry.control === sub.control) {
				const remaining = [...entry.subs];
				const next = remaining.find(s => !s.lite) ?? remaining[0];
				entry.control = next.control;
				Promise.resolve(next.control.start(QUALITY_STEPS[entry.step])).catch(() => {});
			}
			this.maybeAck(entry);
			return;
		}
		// The last page left: stop drawing for it soon (a page reconnecting, or changing size, comes right back).
		this.t.clearTimeout(entry.stopTimer);
		entry.stopTimer = this.t.setTimeout(() => {
			if (entry.subs.size || this.byTab.get(entry.tabId) !== entry) return;
			this.byTab.delete(entry.tabId);
			this.t.clearTimeout(entry.ackTimer);
			Promise.resolve(entry.control.stop()).catch(() => {});
		}, STOP_AFTER_MS);
	}
}
