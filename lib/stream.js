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
//          {type: "dialog", dialog} · {type: "nav", navSeq} · {type: "ping", navSeq} · {type: "closed"} ·
//          for a page that asked for around=1 (a phone; see around.js): {type: "tile", tile, navSeq, after, blanks, view, y, width, height}
//          + a JPEG of the page there; what stays in place as the page scrolls comes with each picture it is about, as
//          its header's parts when they are not as in the picture before, and in {type: "parts", navSeq, seq, max,
//          parts, images}, when they turn out otherwise than picture seq said, or have pictures of their own
// Its content type is a video type, so a streaming proxy streams it through instead of buffering it.
// The page confirms each picture it has shown (POST stream-ack), which is what lets the next ones go.

import { randomBytes } from "node:crypto";
import { VideoEncoder, videoEncoders } from "./video.js";

export const STREAM_TYPE = "video/x-dsh-browser-frames";
export const WINDOW = 3, WINDOW_MOST = 12;
const IDLE_LINK_MS = 40, BUSY_LINK_MS = 120; // how much later than at best a confirmation comes on a link with room for more, or with too much under way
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
const TILES = 2, TILES_MOST = 4; // unconfirmed tiles a page can have, at first and at most: more as long as they arrive about as soon as a picture does, fewer (down to one) once they would queue up before the live pictures
const TILE_LOST_MS = 6000; // a confirmation that has not come by then was lost on the way
const LOOKS_KEPT = 64;  // pictures of what stays in place
const TILES_KEPT = 5200; // page px from the screen; the worker sends one again that comes back near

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
	async open(tab, res, control, { viewer = "", codec = "jpeg", lite = false, around = false } = {}) {
		const tabId = tab.tabId;
		let entry = this.byTab.get(tabId);
		if (!entry) { entry = { tabId, profile: tab.profile, subs: new Set(), control, pendingSeq: null, lastAckAt: 0, ackTimer: 0, stopTimer: 0, lastFrame: null, step: 0, tunedAt: this.now(), keptUpSince: this.now(), heldSince: null, heldMs: 0, interval: MIN_INTERVAL_MS, around: false, tiles: new Map(), tileSeq: 0, parts: null, max: null, images: new Map() }; this.byTab.set(tabId, entry); }
		this.t.clearTimeout(entry.stopTimer); entry.stopTimer = 0;
		// Chrome has one capture per tab. A low-data viewer must not reduce a
		// full-quality viewer's picture. Delivery pacing stays per subscriber.
		const primary = lite && [...entry.subs].find(s => !s.lite);
		if (!primary) {
			try { await control.start(QUALITY_STEPS[entry.step]); }
			catch (err) { if (!entry.subs.size) this.byTab.delete(tabId); throw err; }
			entry.control = control;
		}
		const sub = { id: randomBytes(9).toString("base64url"), res, entry, viewer, control, lite, period: lite ? 100 : 0, due: 0, paceTimer: 0, inflight: new Map(), window: WINDOW, best: Infinity, latest: null, blocked: false, closed: false, lastAckAt: this.now(), ping: 0,
			// H.264 for a page that asks (a slow link) where this computer can encode it; else JPEG pictures.
			codec: codec === "h264" && this.encoders().length ? "h264" : "jpeg", encoderAt: 0, video: null, around: around && !lite, tiles: new Map(), tilesOut: new Map(), tileWindow: TILES, images: new Map(), told: "", seq: 0 };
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
		this.setAround(entry);
		if (sub.around && entry.parts) this.tellParts(sub);
		// The picture as it is now: Chrome draws again only when something changes.
		const recent = entry.lastFrame && entry.lastFrame.navSeq === tab.navSeq && this.now() - entry.lastFrame.at < 1500 ? entry.lastFrame : null;
		if (recent) this.send(sub, recent);
		else control.capture().then((shot) => {
			if (sub.closed || !shot?.image || sub.shown) return; // a live picture got there first: it is newer
			this.send(sub, { seq: 0, navSeq: shot.navSeq, viewport: shot.viewport, title: shot.title ?? "", image: Buffer.from(shot.image, "base64") });
		}, () => {});
		this.maybeAck(entry); // a picture that came while no page was there
		sub.ping = this.t.setInterval(() => {
			if (sub.closed) return;
			if (sub.inflight.size && this.now() - sub.lastAckAt > SILENT_PAGE_MS) { this.log("live pictures: a page stopped confirming; closing its stream"); sub.res.destroy(); return; }
			if (!sub.blocked) this.write(sub, { type: "ping", navSeq: tab.navSeq });
			this.tune(sub.entry);
		}, PING_MS);
		return sub.id;
	}

	/** Have the worker send the page around the picture while a page that shows this tab wants it. */
	setAround(entry) {
		const on = [...entry.subs].some((sub) => sub.around);
		if (on === entry.around) return;
		entry.around = on;
		if (!on) { entry.tiles.clear(); entry.images.clear(); entry.parts = null; }
		Promise.resolve(entry.control.around?.(on)).catch(() => { if (on) entry.around = false; }); // the next page to come asks again
	}

	/** A piece of the page beyond the screen (worker event pageTile). */
	onTile({ tabId, navSeq, after = 0, blanks = [], view, y, width, height, image }) {
		const entry = this.byTab.get(tabId);
		if (!entry?.around) return;
		// Another width, of the page or of the window it is laid out for (view): nothing of it is where it was.
		if (entry.width !== width || entry.view !== view) { Object.assign(entry, { width, view }); entry.tiles.clear(); for (const sub of entry.subs) sub.tiles.clear(); }
		entry.tiles.set(y, { seq: ++entry.tileSeq, navSeq, after, blanks, view, y, width, height, image: Buffer.isBuffer(image) ? image : Buffer.from(image) });
		const here = entry.lastFrame?.scroll?.y ?? y;
		for (const at of entry.tiles.keys()) if (Math.abs(at - here) > TILES_KEPT) entry.tiles.delete(at);
		for (const sub of entry.subs) this.pumpTiles(sub);
	}

	/** What stays in place as the page scrolls, in picture seq, the newest one (worker event pageParts). */
	onParts({ tabId, navSeq, seq, max, box = null, y = 0, parts, images }) {
		const entry = this.byTab.get(tabId);
		if (!entry?.around) return;
		Object.assign(entry, { parts, max, partsNav: navSeq });
		for (const [key, image] of Object.entries(images ?? {})) { entry.images.delete(key); entry.images.set(key, image); }
		for (const key of entry.images.keys()) { if (entry.images.size <= LOOKS_KEPT) break; entry.images.delete(key); }
		const frame = entry.lastFrame?.seq === seq ? entry.lastFrame : null;
		if (frame) frame.parts = parts;
		// A box scrolls in the page's place now, or another one, or the page again: so it did in that picture.
		if (frame?.scroll && frame.scroll.box?.id !== box?.id) frame.scroll = { x: box ? 0 : frame.scroll.x, y, ...(box ? { box } : {}) };
		for (const sub of entry.subs) if (sub.around) this.tellParts(sub);
	}

	/** Those of the picture a page has already been sent; one still waiting to be sent brings its own. */
	tellParts(sub) {
		const { parts, max, partsNav, images, lastFrame } = sub.entry, fresh = {};
		for (const [key, image] of images) if (sub.images.get(key) !== image) { sub.images.set(key, image); fresh[key] = image; }
		const told = JSON.stringify(parts), newest = sub.seq >= (lastFrame?.seq ?? 0), now = newest && told !== sub.told, far = JSON.stringify(max);
		const scroll = lastFrame?.scroll, other = newest && scroll && scroll.box?.id !== sub.box;
		if (!now && !other && !Object.keys(fresh).length && far === sub.max) return;
		if (other) sub.box = scroll.box?.id;
		if (now) sub.told = told;
		sub.max = far;
		this.write(sub, { type: "parts", navSeq: partsNav, seq: sub.seq, max, images: fresh, ...(now ? { parts } : {}), ...(other ? { scroll } : {}) });
	}

	/** What stays in place in a picture, for its header: only when it is not as the page was last told. */
	partsOf(sub, frame) {
		if (frame.navSeq < (sub.nav ?? 0)) return {}; // a late one of the page before
		sub.seq = frame.seq; sub.box = frame.scroll?.box?.id;
		if (!sub.around || !frame.parts) return {};
		const told = JSON.stringify(frame.parts);
		if (told === sub.told) return {};
		sub.told = told;
		return { parts: frame.parts };
	}

	/** The nearest tile a page does not have yet, those ahead before those behind, after the live picture it is about; a few at a time. */
	pumpTiles(sub) {
		if (!sub.around || sub.closed || sub.blocked || !sub.shown) return;
		const { tiles, lastFrame, up = false } = sub.entry, middle = (lastFrame?.scroll?.y ?? 0) + (lastFrame?.viewport?.height ?? 0) / 2, now = this.now();
		const far = (tile) => { const away = tile.y + tile.height / 2 - middle; return Math.abs(away) * ((away < 0) === up ? 1 : 2); };
		for (const [seq, at] of sub.tilesOut) if (now - at > TILE_LOST_MS) sub.tilesOut.delete(seq);
		while (sub.tilesOut.size < sub.tileWindow && !sub.blocked) {
			let next = null;
			for (const tile of tiles.values()) if (sub.tiles.get(tile.y) !== tile.seq && (!next || far(tile) < far(next))) next = tile;
			if (!next) return;
			sub.tiles.set(next.y, next.seq); sub.tilesOut.set(next.seq, now);
			this.write(sub, { type: "tile", tile: next.seq, navSeq: next.navSeq, after: next.after, blanks: next.blanks, view: next.view, y: next.y, width: next.width, height: next.height }, next.image);
		}
	}

	ackTile(id, seq) {
		const sub = this.byId.get(id);
		if (!sub) return false;
		if (sub.tilesOut.has(seq)) {
			const late = this.now() - sub.tilesOut.get(seq) - sub.best;
			if (late < BUSY_LINK_MS) sub.tileWindow = Math.min(TILES_MOST, sub.tileWindow + 1);
			else if (late > 2 * BUSY_LINK_MS) sub.tileWindow = Math.max(1, sub.tileWindow - 1);
		}
		sub.tilesOut.delete(seq);
		sub.lastAckAt = this.now();
		this.pumpTiles(sub);
		return true;
	}

	/** The page has shown pictures up to seq: let more go. */
	ack(id, seq) {
		const sub = this.byId.get(id);
		if (!sub) return false;
		if (sub.inflight.has(seq)) this.pace(sub, this.now() - sub.inflight.get(seq));
		for (const s of sub.inflight.keys()) if (s <= seq) sub.inflight.delete(s);
		sub.lastAckAt = this.now();
		this.pump(sub);
		this.maybeAck(sub.entry);
		this.pumpTiles(sub);
		return true;
	}

	/**
	 * How many pictures may be under way: far away it takes a third of a second until one is confirmed, in which a few
	 * would leave the link idle. More as long as confirmations come about as fast as they ever did; fewer once they
	 * take longer, since pictures then wait for each other.
	 */
	pace(sub, took) {
		sub.best = Math.min(sub.best * 1.002, took);
		const late = took - sub.best;
		if (late < IDLE_LINK_MS) sub.window = Math.min(WINDOW_MOST, sub.window + 0.5);
		else if (late > BUSY_LINK_MS) sub.window = Math.max(WINDOW, sub.window - 1);
	}

	/** A picture from the worker (worker event streamFrame). */
	onFrame({ tabId, seq, navSeq, image, viewport, title, scroll, parts }) {
		const entry = this.byTab.get(tabId);
		if (!entry) return false; // (one without a page keeps the picture: a page is about to come, or to come back; close() stops the rest)
		const frame = { seq, navSeq, viewport, title, scroll, parts, image: Buffer.isBuffer(image) ? image : Buffer.from(image), at: this.now() };
		if (scroll && entry.lastFrame?.scroll && scroll.y !== entry.lastFrame.scroll.y) entry.up = scroll.y < entry.lastFrame.scroll.y;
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
			entry.lastFrame = null; entry.tiles.clear(); entry.images.clear(); entry.parts = null;
			for (const sub of entry.subs) {
				sub.latest = null; sub.tiles.clear(); sub.images.clear(); sub.told = sub.max = ""; sub.nav = data.navSeq;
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
		sub.inflight.set(frame.seq, this.now());
		const parts = this.partsOf(sub, frame);
		this.write(sub, { type: "frame", seq: frame.seq, navSeq: frame.navSeq, viewport: frame.viewport, title: frame.title, ...(frame.scroll ? { scroll: frame.scroll } : {}), ...parts }, frame.image);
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
					else this.write(sub, { type: "video", seq: meta.seq, navSeq: meta.navSeq, viewport: meta.viewport, title: meta.title, key: about.key, ...(about.codec ? { codec: about.codec } : {}), ...(meta.frame.scroll ? { scroll: meta.frame.scroll } : {}), ...this.partsOf(sub, meta.frame) }, unit); // (not before: it would undo what tellParts sent meanwhile)
				},
				// This encoder failed (no GPU encoder free, ffmpeg gone): the next one, else pictures again.
				onExit: () => { if (sub.closed || sub.video !== video) return; sub.video = null; sub.told = ""; sub.encoderAt++; sub.inflight.clear(); sub.latest = sub.entry.lastFrame; this.pump(sub); this.maybeAck(sub.entry); },
			});
			video.size = size;
			// A new size: its first picture as JPEG at once, while the new encoder starts (that takes a moment).
			if (resized) { video.encode(frame.image, { seq: -1, repeat: true }); return false; }
		}
		sub.inflight.set(frame.seq, this.now());
		sub.video.encode(frame.image, { seq: frame.seq, navSeq: frame.navSeq, viewport: frame.viewport, title: frame.title, frame });
		return true;
	}

	dropVideo(sub) {
		sub.codec = "jpeg"; sub.video = null;
		this.write(sub, { type: "codec", codec: "jpeg" });
	}

	pump(sub) {
		if (sub.closed || sub.blocked || !sub.latest || sub.inflight.size >= Math.floor(sub.window)) return;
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
			sub.res.once("drain", () => { sub.blocked = false; this.pump(sub); this.maybeAck(sub.entry); this.pumpTiles(sub); });
		}
	}

	// One ready viewer can drive capture. A lagging viewer keeps only the latest
	// unsent JPEG. Coalesce before its encoder so H.264 references stay intact.
	maybeAck(entry) {
		if (entry.pendingSeq === null || entry.ackTimer) return;
		let fastest = Infinity;
		for (const sub of entry.subs) {
			if (!sub.blocked && !sub.latest && sub.inflight.size < Math.floor(sub.window)) fastest = Math.min(fastest, sub.period);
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
			this.setAround(entry);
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
