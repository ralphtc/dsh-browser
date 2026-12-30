// The page around a phone's picture. The live picture shows only what is on the screen, so a flick used to run into
// an empty band until the next picture had crossed the connection. A phone therefore also gets the page above and
// below the screen, as tiles, and slides those while it scrolls ahead of the live picture (viewer.js).
//
// They come from Chrome's own recording of the page: the compositor keeps the page's drawing commands to about
// 4000 px beyond the screen, layer by layer, and DevTools can replay a layer into a picture. Nothing about the page
// changes for that: no size, no scroll, no event. What stays in place while the page scrolls (a header, a bar at the
// bottom, a round button) is a layer of its own, so the tiles do not hold it, and the phone is told where it is: with
// each live picture, as it was in that picture (a header may slide in or out, or begin to stay only further down).
// Replaying runs on the page's main thread (some 20 to 100 ms), so it happens only while the page rests.
//
// Many apps do not scroll the page but a box in it, below a header or beside a menu (pageBox). It is the page here, then:
// a height on the page is one in the box plus where the box begins on the screen, the phone slides only what is in the
// box, and all around it stays as the live picture has it. Chrome tells where the page is scrolled to with a live
// picture, but not where a box is (scrolled).

import { Worker } from "node:worker_threads";
import { layerFacts, layerStill, pageBlanks, pageBox } from "./page-functions.js";
import { TILE } from "./around-pixels.js";

const REACH = 3500;        // how far beyond the screen the recording is relied on, page px
const AREA = 16e6;         // most pixels to replay at once: a longer page is replayed smaller
const AHEAD = 3, BEHIND = 1.5; // screens sent beyond the one shown
const REST_MS = 120;       // the page has not scrolled for this long
const TYPING_MS = 1500;    // nor has anyone typed or pressed
const LEAST_MS = 400, FRESH_MS = 2000, MOST_MS = 30_000; // between two replays: right after a scroll; while they show something new; while they do not
const REPLAYING = 1 / 6, SCROLLED = 1 / 3, SCROLLED_MS = 1500; // most of the time that goes to replaying; and for this long after a scroll, when many pages draw what comes next only now
const LAYERS = 250, PINS = 16, AT_ONCE = 6; // replayed at once: the page gets its turns in between
const STILLS = 6;          // videos whose picture of the moment is taken along, the nearest first
const CROWDED = 1500;      // layers; above this Chrome is not asked to report them all the time (up to here a report takes about 1 ms)
const PIN_BYTES = 60_000;  // of a pinned part's own picture; a larger one is cut out of the live picture
const PIN_AREA = 300_000;  // px² of a sticky element that does not stay yet; a larger one is left to the tiles
const ASK_MS = 120, ASK_LAYERS = 60; // between two looks at the styles of layers whose behaviour is unclear
const DRAWN_MS = 12;       // Chrome's report about a picture can come this much after it
const REPORTS = 40;
const MOVES_MS = 600, FIND_MS = 150; // this long after a scroll it is not certain where a box is in a picture; the longest look for it
const TURN_MS = 400;       // between two looks at what is under a finger
const ALIKE = 0.2, NEAR_MS = 50; // two places in a page are as good as the same by this share of a picture's edges; how far a report may be from its picture
const LOST_MS = 300;       // no longer than this without a picture because it is not clear where it is
const SLIDE_MS = 400;      // Chrome says nothing while it slides a header in or out: this long after a move, where it is is not certain
const SHADOW = 64;         // an element's own layer is at most this much larger than the element, page px
const GONE_MS = 300;       // a live picture can be older by this than what Chrome says: it may still have a part that is gone
const HELD_MS = 1000;      // a part that is being drawn in other layers shows as it was for at most this long

const at = (layer) => ({ x: layer.offsetX + (layer.transform?.[12] ?? 0), y: layer.offsetY + (layer.transform?.[13] ?? 0) });
/** Only moved, not turned or scaled: a replayed picture of it can be laid down as it is. */
const plain = ({ transform: t }) => !t || (Math.abs(t[0] - 1) + Math.abs(t[5] - 1) + Math.abs(t[1]) + Math.abs(t[4]) + Math.abs(t[3]) + Math.abs(t[7]) < 0.01);
const drawn = (layer) => layer.drawsContent && !layer.invisible && layer.width > 0 && layer.height > 0;
/** What a layer's picture is kept under: Chrome makes new layers for the same element all the time. */
const lookOf = (layer) => `${layer.backendNodeId ?? "l" + layer.layerId}:${layer.width}x${layer.height}`;
const visible = ({ fact }) => !fact || (fact.opacity >= 0.02 && fact.shows);
/** How far a sticky element is from where it stays, with the page scrolled to y: it stays from..to and goes with the page beyond. */
const strayed = ({ from, to }, y) => y < from ? from - y : y > to ? to - y : 0;
const meets = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const boxOf = (layer) => ({ ...at(layer), width: layer.width, height: layer.height });
export class PageAround {
	/**
	 * open(): a DevTools session of its own for the page. nudge(): have Chrome draw the page once (it reports the
	 * layers of a still page only then). size(): the page's size. pressed(): when somebody last typed or pressed.
	 * emit(event, data): "pageTile" and "pageParts" (about the newest live picture) for the pages that show this tab.
	 */
	constructor({ open, frameId, nudge, size, pressed = () => 0, emit, log = () => {}, now = () => Date.now() }) {
		Object.assign(this, { open, frameId, nudge, size, pressed, emit, log, now });
		this.nav = null; this.closed = false; this.timer = 0; this.takes = 0; this.wheels = []; this.lostAt = null; this.lookups = 0; this.waiting = new Map();
		this.thread = new Worker(new URL("./around-pixels.js", import.meta.url));
		this.thread.unref();
		this.thread.on("message", (m) => this.fromThread(m));
		this.thread.on("error", (error) => { this.log("the page around the picture: " + error.message); this.stop(); });
	}

	/** A document begins (its number; the same one again changes nothing). */
	async start(nav) {
		if (this.closed || nav === this.nav) return;
		this.nav = nav;
		Object.assign(this, { layers: null, root: null, sheet: null, beneath: new Set(), kinds: new Map(), reasons: new Map(), looks: new Map(), unsure: new Set(), sent: new Map(), reports: [], frame: null, askedY: 0, y: 0, up: false, movedAt: this.now(), wantedAt: null, taken: null, point: null, nudges: 0, dirty: true, notBefore: this.now() + 300, pause: LEAST_MS, told: "", held: null, lately: new Map() });
		this.thread.postMessage({ type: "forget" });
		try {
			this.opened ??= this.open().then((cdp) => { cdp.on("LayerTree.layerTreeDidChange", ({ layers }) => { if (layers) this.changed(layers); }); return cdp; });
			this.cdp = await this.opened;
			if (this.closed) { this.cdp.detach().catch(() => {}); return; }
			if (nav !== this.nav) return; // the next document has begun meanwhile, and sees to the rest
			await this.listen();
		} catch (error) { if (!this.closed && nav !== this.nav) return; if (!this.closed) this.log("the page around the picture is not available: " + String(error?.message ?? error).slice(0, 160)); return this.stop(); }
		this.later(300);
	}

	// Chrome forgets this with every new document.
	async listen() {
		await this.ask("DOM.enable");
		await this.ask("LayerTree.disable").catch(() => {});
		this.layers = null; // what was reported before may be long past
		await this.ask("LayerTree.enable");
		this.world = null; this.deaf = false; this.nudges = 0;
	}

	ask(method, params) {
		let timer;
		return Promise.race([this.cdp.send(method, params), new Promise((_, no) => { timer = setTimeout(() => no(new Error(method + " took too long")), 3000); timer.unref?.(); })]).finally(() => clearTimeout(timer));
	}

	/** Chrome drew the page anew: what stays in place may have moved, and the recording may hold something new. */
	changed(layers) {
		if (this.closed) return;
		const root = layers.find((l) => l.layerId === this.root), sheet = root ?? layers.filter(drawn).sort((a, b) => b.width * b.height - a.width * a.height)[0];
		if (sheet?.transform && Math.abs(sheet.transform[0] - 1) > 0.01) return; // enlarged for a sharper still, for a moment
		this.layers = layers;
		if (!root) { this.dirty = true; this.later(REST_MS); return; }
		const { height } = this.size(), y = 0 - this.begins(root).y, over = layers.filter((l) => !this.beneath.has(l.layerId));
		if (this.taken) this.max = this.ends(root);
		this.reports.push({ layers: over, y, at: this.now() });
		if (this.reports.length > REPORTS) this.reports.shift();
		this.compare(over, y);
		this.reports.at(-1).stays = new Map(over.map((l) => [l.layerId, this.kinds.get(l.layerId)?.stays])); // a picture is told by what was so when it was drawn
		if (!this.taken || this.signature(layers, root) !== this.taken.signature) { this.dirty = true; this.later(REST_MS); }
		if (this.unsure.size || Math.abs(y - this.askedY) > height / 2) this.askSoon();
		this.tell();
	}

	/** What scrolls in the page's place: { x, y, width, height, id }, on the screen; null for the page itself. */
	get box() { return this.taken ? this.sheet?.box ?? null : null; }
	/** Where the page's top left corner is on the screen, from the layer that scrolls with it. */
	begins(root) { const p = at(root), { from } = this.sheet ?? {}; return from ? { x: p.x - from.x, y: p.y - from.y } : p; }
	/** How far the page can go: it may grow as it is scrolled. */
	ends(root) { const { width, height } = this.size(), { box, most, tall } = this.sheet; return box ? { x: 0, y: Math.max(0, most + root.height - tall) } : { x: Math.max(0, root.width - width), y: Math.max(0, root.height - height) }; }
	/** What a box from pageBox is known by: another box, or one that is elsewhere on the screen, is another page, as it were. "" for the page itself. */
	idOf(scrolls) { return scrolls?.n ? [this.size().width, scrolls.n, scrolls.x, scrolls.y].join("/") : ""; }
	/** Somebody scrolls at this point. If that is something else than what the tiles are of, and can take the page's place, it does from now on. */
	async touched(point, other) {
		if (!other) { if (!this.box) this.point = null; return; }
		this.point = point;
		if (this.closed || !this.world || this.now() - (this.turnedAt ?? 0) < TURN_MS) return;
		this.turnedAt = this.now();
		const found = await this.call(pageBox, point, false).catch(() => undefined);
		if (found !== undefined && this.idOf(found) !== (this.sheet?.box?.id ?? "")) { this.dirty = true; this.later(REST_MS); }
	}
	/** The page was told to scroll by this much. */
	wheel(dy) { const now = this.now(); this.wheels = [...this.wheels.filter((w) => now - w.at < MOVES_MS), { at: now, dy }]; }
	/**
	 * Where the box is scrolled to in a live picture (a JPEG) that came at this time; null when the page itself scrolls
	 * (page: where that is in the picture).
	 * While it moves, Chrome's reports come before or after their pictures, up to some 100 ms on a busy page: the picture
	 * shows it itself, then, among the places where it can be by now. undefined if that is not clear: a picture in the
	 * wrong place would be worse than none, for a moment.
	 */
	async scrolled(image, time, page) {
		const { box, reports } = this, at = (y) => ({ x: 0, y: Math.round(y), box }), last = reports.findLast((r) => r.at <= time) ?? reports[0], told = last?.y ?? this.y;
		if (!box) return null;
		if (Math.abs(page - this.sheet.page) > 1) { this.dirty = true; this.later(REST_MS); return null; } // the box has moved with it
		const seen = [told, ...reports.filter((r) => r.at > time - 2 * NEAR_MS).map((r) => r.y)], since = this.wheels.filter((w) => time - w.at < MOVES_MS).map((w) => w.dy); // (a busy page scrolls long after it was told to)
		const from = Math.min(...seen) + since.reduce((sum, dy) => sum + Math.min(0, dy), 0), to = Math.max(...seen) + since.reduce((sum, dy) => sum + Math.max(0, dy), 0);
		if (to - from < 1) { this.lostAt = null; return at(told); }
		const { places = [] } = await this.inThread({ type: "find", view: box.id, box, from: Math.max(0, Math.floor(from) - 2), to: Math.min(this.max.y, Math.ceil(to) + 2), said: seen.map(Math.round), image }, FIND_MS) ?? {}, likely = places.filter(([, share]) => share > places[0][1] - ALIKE);
		// Posts can look the same: the one Chrome tells of at about that time, if it fits at all; of these the best, or one as good and nearer in time.
		const near = this.reports.filter((r) => Math.abs(r.at - time) < NEAR_MS).map((r) => ({ y: r.y, away: Math.abs(r.at - time), share: places.find(([y]) => Math.abs(r.y - y) < 3)?.[1] ?? 0 })).filter((r) => r.share);
		const fits = Math.max(...near.map((r) => r.share)), known = near.filter((r) => r.share > fits - 0.04).sort((a, b) => a.away - b.away)[0];
		const y = known ? known.y : likely.length === 1 ? likely[0][0] : undefined;
		if (y !== undefined) { this.lostAt = null; return at(y); }
		this.lostAt ??= time;
		return time - this.lostAt > LOST_MS ? at(told) : undefined;
	}
	/** An answer from the thread; null if it takes too long. */
	inThread(message, ms) {
		const id = ++this.takes;
		return new Promise((resolve) => {
			this.waiting.set(id, resolve);
			setTimeout(() => { if (this.waiting.delete(id)) resolve(null); }, ms).unref?.();
			this.thread.postMessage({ ...message, id });
		});
	}

	/** The sticky parts last told, where they are with the page scrolled to y: they come back into view without a word from the page. */
	stuck(y) { return (this.held?.parts ?? []).filter((p) => p.at !== undefined).map((p) => ({ ...p, y: p.at + strayed(p, y) })); }
	near(layer, y) { return this.onScreen(layer) || this.stuck(y).some((p) => meets(p, boxOf(layer))); }
	/** Whether a layer that is told as a part of its own has no picture yet. */
	lacks(layer, y = this.reports.at(-1)?.y ?? this.y) { return drawn(layer) && plain(layer) && this.apart(layer) && visible(this.kinds.get(layer.layerId)) && !this.looks.has(lookOf(layer)) && layer.width * layer.height <= PIN_AREA && this.near(layer, y); }
	onScreen(layer, p = at(layer)) { const { width, height } = this.size(); return p.x < width && p.y < height && p.x + layer.width > 0 && p.y + layer.height > 0; }

	/**
	 * Which layers go with the page and which stay in place. A scroll shows it, whatever their style says; a layer that
	 * does neither, is new, or moved by itself is unclear until its style has been looked at (a header that a script
	 * takes out of the page further down).
	 */
	compare(layers, y) {
		for (const layer of layers) if (drawn(layer)) {
			const p = at(layer), kind = this.kinds.get(layer.layerId), unsure = () => { if (this.near(layer, y)) this.unsure.add(layer.layerId); };
			if (!kind) { this.kinds.set(layer.layerId, { p, y, stays: undefined }); unsure(); continue; }
			if (kind.stick) {
				if (Math.abs(p.y - kind.stick.at - strayed(kind.stick, y)) < 1.5) { Object.assign(kind, { p, y, stays: strayed(kind.stick, y) === 0 }); continue; }
				kind.stick = null; kind.doubt = true; kind.moved = this.now(); unsure();
			}
			if (kind.stays === undefined) unsure();
			const scrolled = kind.y - y, moved = p.y - kind.p.y, still = Math.abs(moved) < 1, along = Math.abs(moved - scrolled) < 1;
			if (Math.abs(scrolled) < 1) { if (!still) { Object.assign(kind, { p, shown: false, moved: this.now() }); unsure(); } }
			else if (!still && !along) { Object.assign(kind, { p, y, shown: false, moved: this.now() }); unsure(); }
			else if (Math.abs(scrolled) >= 24) Object.assign(kind, { p, y, stays: still, shown: true });
		}
	}

	askSoon(ms = 0) {
		if (this.askTimer || this.asking || this.closed || !this.taken) return;
		this.askTimer = setTimeout(() => { this.askTimer = 0; this.askStyles(); }, Math.max(ms, (this.askedAt ?? 0) + ASK_MS - this.now()));
		this.askTimer.unref?.();
	}

	/** Look at the styles of the unclear layers, and again at what stays in place (it may fade in or out). */
	async askStyles() {
		const nav = this.nav;
		if (this.closed || this.asking || !this.taken) return;
		this.asking = true; this.askedAt = this.now(); this.askedY = this.y;
		const y = this.reports.at(-1)?.y ?? this.y, layers = this.layers.filter((l) => drawn(l) && plain(l) && !this.beneath.has(l.layerId) && this.near(l, y) && (this.unsure.has(l.layerId) || l.stickyPositionConstraint || this.kinds.get(l.layerId)?.stays)).slice(0, ASK_LAYERS);
		this.unsure.clear();
		try { if (layers.length) { const facts = await this.facts(layers); if (nav === this.nav && !this.closed) { this.learn(layers, facts, y); this.tell(); await this.look(nav, layers); } } }
		catch { /* the page is going, or busy: the next look tells */ }
		this.asking = false;
		if (nav !== this.nav || this.closed) return;
		this.tell();
		if (this.unsure.size || layers.some((l) => this.lacks(l))) this.askSoon();
	}

	/** The pictures of what has only now begun to stay in place: until then it shows as cut out of the live picture, with what is behind it. */
	async look(nav, layers) {
		const fresh = layers.filter((l) => this.lacks(l)).slice(0, AT_ONCE);
		if (fresh.length && !this.busy) await this.keepLooks(nav, fresh, await Promise.all(fresh.map((l) => this.replay(l, 1))));
	}

	/** What the styles say (see layerFacts) about layers as reported with the page scrolled to y. */
	learn(layers, facts, y) {
		const bounds = new Map(), shapes = new Set();
		for (const [i, layer] of layers.entries()) if (layer.stickyPositionConstraint && facts[i]?.stick) bounds.set(facts[i].stick.group, layer.stickyPositionConstraint);
		for (const [i, layer] of layers.entries()) {
			const fact = facts[i], kind = this.kinds.get(layer.layerId) ?? { p: at(layer), y };
			this.kinds.set(layer.layerId, kind);
			if (!fact) continue;
			// Chrome draws much of a page into one layer and names it after the first element in it, however small or hidden
			// that is: what its style says of itself is not so for the rest.
			if (layer.width > fact.width + SHADOW || layer.height > fact.height + SHADOW) Object.assign(fact, { opacity: 1, shows: true, clip: fact.held });
			// (all that scrolls in a box is in its own layers, also with the name of the box: these are longer than it, or wider)
			const { hold } = fact;
			if (hold && (layer.width > hold[2] - hold[0] + 2 || layer.height > hold[3] - hold[1] + 2)) fact.clip = fact.clip ? fact.clip.map((v, i) => i < 2 ? Math.max(v, hold[i]) : Math.min(v, hold[i])) : hold;
			// The shape an element is cut to can come as another layer of it, black, one or two pixels larger on each side.
			if (fact.shaped && [layer.width - fact.shaped[0], layer.height - fact.shaped[1]].every((more) => more > 1 && more < 6)) { fact.shows = false; shapes.add(layer.backendNodeId); }
			kind.fact = fact; kind.stick = null; kind.doubt = false;
			const box = fact.stick && bounds.get(fact.stick.group);
			if (box) {
				const { edge, at: place, height } = fact.stick, head = this.sheet?.box?.y ?? 0, own = head + box.stickyBoxRect.y - place, block = box.containingBlockRect;
				const range = edge === "top" ? { from: own, to: Math.max(own, head + block.y + block.height - height - place) } : { from: Math.min(own, head + block.y - place), to: own };
				// Chrome's numbers are only as good as they explain what the page has now.
				if (Math.abs(place + strayed(range, fact.stick.y) - fact.stick.top) < 2) kind.stick = { ...range, at: at(layer).y - strayed(range, y) };
			}
			if (kind.stick) kind.stays = strayed(kind.stick, y) === 0;
			else if (!kind.shown || layer.stickyPositionConstraint) kind.stays = fact.stays;
			for (const r of this.reports) { const was = r.stays && (r.y === y || kind.stays) && r.layers.find((l) => l.layerId === layer.layerId); if (was && drawn(was) && Math.abs(at(was).y - at(layer).y) < 1) r.stays.set(layer.layerId, kind.stays); }
		}
		for (const [i, layer] of layers.entries()) if (facts[i] && !shapes.has(layer.backendNodeId)) facts[i].fade = null; // the layer's own picture has it
	}

	/** Whether a layer is told as a part of its own, and so not in the tiles. */
	apart(layer) { const kind = this.kinds.get(layer.layerId); return !kind?.fact?.endless && !!(kind?.stays || (kind?.stick && (kind.ahead ?? (!!this.taken && !this.taken.page.has(layer.backendNodeId))))); } // (a new layer: unless the tiles have its element)

	signature(layers, root) {
		const down = this.begins(root), high = this.size().height;
		return (this.sheet?.box ? Math.round(down.x) + " " : "") + layers.filter((l) => drawn(l) && (l === root || (at(l).y + l.height > -REACH && at(l).y < high + REACH)))
			.map((l) => { const p = at(l); return [l.layerId, l.width, l.height, l.paintCount, this.apart(l) || this.beneath.has(l.layerId) ? 0 : Math.round(p.y - down.y)].join(":"); }).join(" ");
	}

	/** A live picture (its number, and where the page is scrolled to in it). Returns what stays in place in it, if known. */
	framed({ y, seq, at: time = this.now(), box = "" }) {
		if (this.closed || this.nav === null) return null;
		this.frame = { y, seq, at: time, box };
		if (y !== this.y) {
			this.up = y < this.y; this.y = y; this.movedAt = this.now();
			this.pause = LEAST_MS;
			this.want();
			this.later(REST_MS);
			this.askSoon(REST_MS);
		}
		if (!this.taken) return null;
		const parts = this.parts();
		this.told = JSON.stringify([this.max, this.box, parts]); // they go with the picture; only a part's own picture may be news
		this.tell(parts);
		return parts;
	}

	/** Chrome's report about the newest live picture: reports go on while no page takes another picture. */
	reported() {
		const { frame, reports } = this;
		if (!frame) return reports.at(-1);
		const then = reports.filter((r) => r.at <= frame.at + DRAWN_MS), same = (r) => Math.abs(r.y - frame.y) < 1;
		return then.findLast(same) ?? reports.find((r) => r.at > frame.at && same(r)) ?? then.at(-1) ?? reports[0];
	}

	want(again = false) {
		const { height } = this.size();
		if (!this.taken || (!again && this.wantedAt !== null && Math.abs(this.y - this.wantedAt) < TILE / 4)) return;
		this.wantedAt = this.y;
		this.thread.postMessage({ type: "want", y: this.y, height, up: this.up, ahead: AHEAD * height, behind: BEHIND * height });
	}

	/** Whether what was replayed ends less than a screen and a half from the one shown, with more page beyond. */
	short() {
		const t = this.taken, { height } = this.size();
		return !t || (this.up ? t.from > 0 && this.y - t.from < 1.5 * height : t.to < t.end && t.to - this.y - height < 1.5 * height);
	}

	later(ms) {
		if (this.closed) return;
		const due = this.now() + ms;
		if (this.timer && this.due <= due) return;
		clearTimeout(this.timer);
		this.due = due;
		this.timer = setTimeout(() => { this.timer = 0; this.step(); }, ms);
		this.timer.unref?.();
	}

	async step() {
		if (this.closed || this.busy || this.nav === null) return;
		const now = this.now(), moving = now - this.movedAt < REST_MS;
		if (!this.dirty && !this.short()) return;
		if (now < this.notBefore) return this.later(this.notBefore - now);
		if (moving && !(this.taken && this.short())) return this.later(REST_MS);
		const typed = now - this.pressed();
		if (typed < TYPING_MS) return this.later(TYPING_MS - typed);
		this.busy = true;
		const nav = this.nav, began = now;
		let cost = 0;
		try { cost = await this.take(nav); }
		catch (error) { if (!this.closed && nav === this.nav) { this.pause = Math.min(MOST_MS, this.pause * 2); this.dirty = true; if (!/closed|detached|took too long/i.test(error.message)) this.log("the page around the picture: " + String(error.message).slice(0, 160)); } }
		finally { this.busy = false; }
		if (this.closed) return;
		if (nav === this.nav) this.notBefore = began + Math.max(this.short() ? LEAST_MS : this.pause, cost / (this.now() - this.movedAt < SCROLLED_MS ? SCROLLED : REPLAYING));
		if (this.dirty || this.deaf) this.later(Math.max(50, this.notBefore - this.now()));
	}

	async take(nav) {
		if (this.deaf) await this.listen();
		// The first report about a page may not say yet which elements the layers are; the next one does.
		while (!this.layers?.some((l) => l.backendNodeId) && this.nudges++ < 3 && nav === this.nav) { await this.nudge(); await new Promise((r) => setTimeout(r, 80)); }
		if (!this.layers) this.deaf = true; // ask for them anew the next time
		if (!this.layers || nav !== this.nav) throw new Error("no layers yet: closed");
		const { width, height } = this.size(), scrolls = await this.call(pageBox, this.point, true), layers = this.layers; // (as reported when that was asked, or before: what has scrolled is reported at once)
		if (scrolls === undefined || nav !== this.nav) throw new Error("the page changed: closed");
		const id = this.idOf(scrolls), box = id ? { ...scrolls, id } : null;
		const other = id !== (this.sheet?.box?.id ?? "");
		if (other) Object.assign(this, { root: null, taken: null, reports: [], kinds: new Map(), held: null, lately: new Map(), wantedAt: null }); // another page, as it were
		const near = layers.filter((l) => drawn(l) && plain(l) && at(l).y + l.height > -REACH && at(l).y < height + REACH);
		let root = scrolls && !box ? await this.scroller(layers) : null, others = near.filter((l) => l !== root), facts = [];
		if (nav !== this.nav) return 0;
		if (box) {
			this.sheet = { box: { x: box.x, y: box.y, width: box.width, height: box.height, id: box.id }, from: { x: 0, y: 0 }, most: box.most, tall: 0, page: box.page };
			facts = await this.facts(others);
			if (nav !== this.nav) return 0;
			// The box has no layer that is known as its own: any will do that scrolls with it, the largest is most likely to stay.
			root = others.filter((l, i) => facts[i] && !facts[i].stays && !l.stickyPositionConstraint).sort((a, b) => b.width * b.height - a.width * a.height)[0];
			// What lies under it shows around it at most.
			const inIt = new Set(others.filter((l, i) => facts[i] && !facts[i].stays)), first = layers.findIndex((l) => inIt.has(l));
			this.beneath = new Set(layers.filter((l, i) => !inIt.has(l) && (i < first || !meets(boxOf(l), box))).map((l) => l.layerId));
			const kept = others.map((l, i) => [l, facts[i]]).filter(([l]) => !this.beneath.has(l.layerId));
			others = kept.map(([l]) => l); facts = kept.map(([, fact]) => fact);
			if (root) Object.assign(this.sheet, { from: { x: at(root).x, y: at(root).y + box.top }, tall: root.height });
		} else { this.sheet = null; this.beneath = new Set(); }
		// Nothing to scroll: the phone need not slide anything (a smaller box in the page may still scroll).
		if (!root || (!box && root.height <= height + 1)) { this.beneath = new Set(); this.dirty = this.layers !== layers; this.taken = null; this.sheet = null; this.max = { x: 0, y: 0 }; this.tell([]); return 0; }
		this.sheet ??= { box: null, from: null };
		this.root = root.layerId;
		const down = this.begins(root), y = Math.round(0 - down.y), end = box ? box.y + box.most + box.height : root.height;
		if (!box) facts = await this.facts(others);
		if (nav !== this.nav) return 0;
		this.learn(others, facts, -down.y);
		if ((this.frame?.box ?? "") !== id) { this.y = y; if (this.frame) Object.assign(this.frame, { y, box: id }); } // so it was scrolled there, too
		const pins = [], ahead = [], page = [];
		for (const [i, layer] of others.entries()) {
			const kind = this.kinds.get(layer.layerId), { fact, stick } = kind, p = at(layer), look = this.looks.get(lookOf(layer));
			kind.ahead = false;
			if (!facts[i] || !visible(kind)) continue;
			if (kind.stays) { if (this.onScreen(layer, p) && !fact.endless) pins.push(layer); }
			// Sticky, and not far from where it begins to stay: the phone lets it stay there by itself.
			else if (stick && stick.to > stick.from && Math.min(Math.abs(y - stick.from), Math.abs(y - stick.to)) < AHEAD * height && layer.width * layer.height <= PIN_AREA && !look?.large && ahead.length < PINS) ahead.push(layer);
			else if (kind.stays === false && page.length < LAYERS) page.push({ layer, x: p.x - down.x, y: p.y - down.y, opacity: fact.opacity, clip: fact.clip });
		}
		const own = [...pins, ...ahead].slice(0, PINS);
		// The tiles do not have these: the phone is told of them also once they go with the page again.
		for (const layer of own) { const kind = this.kinds.get(layer.layerId); if (kind.stick && !this.looks.get(lookOf(layer))?.large) kind.ahead = true; }
		const scale = Math.min(1, Math.sqrt(AREA / (root.width * root.height)));
		this.dirty = false;
		const began = this.now(), after = this.frame?.seq ?? 0;
		const from = Math.max(0, Math.floor((y - REACH) / TILE) * TILE), to = Math.min(end, Math.ceil((y + height + REACH) / TILE) * TILE);
		const blanks = (await this.call(pageBlanks, from, to).catch(() => null)) ?? [];
		const todo = [...(box ? [] : [[root, scale]]), ...page.map((l) => [l.layer, scale]), ...own.map((l) => [l, 1])], done = [];
		for (let i = 0; i < todo.length; i += AT_ONCE) done.push(...await Promise.all(todo.slice(i, i + AT_ONCE).map(([layer, size]) => this.replay(layer, size))));
		const sheet = box ? null : done.shift(), rest = done; // (a box's own layer is among the page's: under them is its colour)
		// A video is not in the recording: what is under it would show, black or empty.
		const away = ({ y: top, layer }) => Math.max(0, top - y - height, y - top - layer.height);
		for (const l of page.filter((_, i) => !rest[i]).sort((a, b) => away(a) - away(b)).slice(0, STILLS)) {
			const png = rest[page.indexOf(l)] = await this.still(l.layer, scale), box = [l.x, l.y, l.layer.width, l.layer.height].map(Math.round), known = blanks.findIndex(([x, y, width, height]) => Math.abs(x + width / 2 - box[0] - box[2] / 2) < 8 && Math.abs(y + height / 2 - box[1] - box[3] / 2) < 8); // (its picture may be cut to its box)
			if (png && known >= 0) blanks.splice(known, 1); else if (!png && known < 0) blanks.push(box);
		}
		const cost = this.now() - began;
		if ((!sheet && !box) || nav !== this.nav) throw new Error("the page changed: closed");
		this.max = this.ends(root);
		await this.keepLooks(nav, own, rest.slice(page.length));
		if (nav !== this.nav || this.closed) return cost;
		this.taken = { page: new Set(page.map(({ layer }) => layer.backendNodeId)), fixed: new Set(others.filter((l) => this.kinds.get(l.layerId).stays).map(lookOf)), signature: this.signature(layers, root), from, to, end };
		if (!this.reports.length) this.reports.push({ layers: layers.filter((l) => !this.beneath.has(l.layerId)), y: -down.y, at: this.now() });
		if (this.layers !== layers) this.changed(this.layers); // meanwhile
		else this.tell();
		this.thread.postMessage({ type: "lay", id: ++this.takes, nav, after, blanks, view: box?.id ?? width, scale, from, to, width: box ? width : root.width, end, page: sheet, colour: box?.colour, layers: page.map((l, i) => ({ ...l, layer: undefined, png: rest[i] })).filter((l) => l.png) });
		if (layers.length > CROWDED) { this.deaf = true; await this.ask("LayerTree.disable").catch(() => {}); this.dirty = true; }
		this.want(true);
		return cost;
	}

	/** The layer that scrolls with the page itself. */
	async scroller(layers) {
		for (const layer of layers.filter(drawn).sort((a, b) => b.width * b.height - a.width * a.height).slice(0, 4)) {
			if (!this.reasons.has(layer.layerId)) this.reasons.set(layer.layerId, (await this.ask("LayerTree.compositingReasons", { layerId: layer.layerId }).catch(() => null))?.compositingReasonIds ?? []);
			if (this.reasons.get(layer.layerId).includes("RootScroller")) return layer;
		}
		return null;
	}

	/** Where the page's scripts do not see what is read. */
	async inWorld() { return this.world ??= (await this.ask("Page.createIsolatedWorld", { frameId: await this.frameId(), worldName: "dsh-browser-around" })).executionContextId; }
	async call(fn, ...args) { return (await this.ask("Runtime.callFunctionOn", { functionDeclaration: String(fn), executionContextId: await this.inWorld(), arguments: args.map((value) => ({ value })), returnByValue: true })).result?.value; }

	/** What the page's styles say about the layers' elements (see layerFacts), read where the page's scripts do not see it. */
	async facts(layers) {
		if (!layers.length) return [];
		const objectGroup = "around" + this.lookups++; // of its own: another look may be going on, and let go of its own first
		const executionContextId = await this.inWorld(), nodes = await Promise.all(layers.map((l) => l.backendNodeId ? this.ask("DOM.resolveNode", { backendNodeId: l.backendNodeId, executionContextId, objectGroup }).then((r) => ({ objectId: r.object.objectId }), () => ({ value: null })) : { value: null }));
		const { result } = await this.ask("Runtime.callFunctionOn", { functionDeclaration: String(layerFacts), executionContextId, arguments: nodes, returnByValue: true });
		this.ask("Runtime.releaseObjectGroup", { objectGroup }).catch(() => {});
		return Array.isArray(result?.value) ? result.value : layers.map(() => null);
	}

	/** A layer as a PNG (base64); null for one that has no picture of its own (a video, another site's frame). */
	async replay(layer, scale) {
		try {
			const { snapshotId } = await this.ask("LayerTree.makeSnapshot", { layerId: layer.layerId });
			try { return (await this.ask("LayerTree.replaySnapshot", { snapshotId, scale })).dataURL.split(",")[1]; }
			finally { this.ask("LayerTree.releaseSnapshot", { snapshotId }).catch(() => {}); }
		} catch { return null; }
	}

	/** What a video or canvas shows at this moment, as a PNG like replay's; null where the page itself may not read it (another site's). */
	async still(layer, scale) {
		const objectGroup = "around" + this.lookups++;
		try {
			const { object } = await this.ask("DOM.resolveNode", { backendNodeId: layer.backendNodeId, executionContextId: this.world, objectGroup });
			const { result } = await this.ask("Runtime.callFunctionOn", { functionDeclaration: String(layerStill), objectId: object.objectId, arguments: [layer.width * scale, layer.height * scale].map((value) => ({ value: Math.max(1, Math.round(value)) })), returnByValue: true });
			return result.value ?? null;
		} catch { return null; }
		finally { this.ask("Runtime.releaseObjectGroup", { objectGroup }).catch(() => {}); }
	}

	/** The pictures of the parts that are told on their own: of use where the page shows through one, or it was not there yet. */
	async keepLooks(nav, layers, pngs) {
		const seen = pngs.some(Boolean) ? (await this.inThread({ type: "pins", pins: pngs.filter(Boolean) }, 3000))?.pins : [];
		if (nav !== this.nav || this.closed || !seen) return;
		const looks = [...seen];
		for (const [i, layer] of layers.entries()) {
			const key = lookOf(layer), look = pngs[i] ? looks.shift() : { clear: false, solid: true }; // no picture of its own: as the live picture has it
			const large = !!pngs[i] && pngs[i].length * 0.75 > PIN_BYTES;
			this.looks.delete(key); // (the newest last)
			this.looks.set(key, { clear: look.clear, solid: look.solid, core: look.core, large, image: look.clear || large ? null : pngs[i] });
			const kind = this.kinds.get(layer.layerId);
			if (large && kind?.stick && kind.ahead !== false) { kind.ahead = false; this.dirty = true; } // the tiles take it
		}
		for (const key of this.looks.keys()) { if (this.looks.size <= 4 * PINS) break; this.looks.delete(key); }
	}

	/**
	 * What stays in place in the newest live picture: { id, x, y, width, height, opacity }, and look, its picture's key,
	 * if it has one, with core, the box in it that is more than a shadow, glass if it blurs what is behind it, and fade, its mask.
	 * A sticky one also has where it stays: at the height at, with the page scrolled to from..to. One that may be
	 * somewhat elsewhere in that picture is loose: it moves by itself, or waits just outside the screen. One that has
	 * only now gone is gone: it may still be in the picture, and is not shown. And one that has only now appeared is new:
	 * it may be anything as yet, so it is not a piece of the page there. A header that was not there when the tiles were
	 * made may be in them, as a part of the page's top: it shows from the scroll since on.
	 */
	parts() {
		const report = this.reported(), { width, height } = this.size(), time = this.now(), parts = [];
		for (const layer of report?.layers ?? []) {
			if (parts.length >= PINS) break;
			if (!drawn(layer) || layer.layerId === this.root) continue;
			const kind = this.kinds.get(layer.layerId), { stick } = kind ?? {}, stays = stick ? kind.stays : report.stays?.get(layer.layerId) ?? kind?.stays;
			const p = at(layer), here = this.onScreen(layer, p), look = this.looks.get(lookOf(layer)), wide = layer.width * layer.height > 0.4 * width * height; // (that may well be an empty box over it all)
			const box = { id: layer.layerId, x: Math.round(p.x), y: Math.round(p.y), width: layer.width, height: layer.height };
			if (stays === undefined && !stick) { if (here && !wide && this.taken && !this.taken.page.has(layer.backendNodeId)) parts.push({ ...box, new: true }); continue; }
			// (one that moves without end, a light passing over the screen: as the live picture has it)
			if (!(stays || (stick && this.apart(layer))) || !visible(kind) || look?.clear || kind.fact?.endless) continue;
			const parked = !(stick && strayed(stick, report.y)) && !here && this.onScreen({ ...layer, height: 3 * layer.height }, { x: p.x, y: p.y - layer.height }), loose = parked || time - (kind.moved ?? -1e9) < SLIDE_MS;
			if (!(stick?.to > stick?.from || here || parked)) continue;
			if (!look?.image && (!stays || !here || (!look?.large && wide))) { if (parked) parts.push({ ...box, loose: true, new: true }); continue; }
			// An opaque one that is just there is best as the live picture has it.
			const own = look?.image && (stick || loose || !look.solid);
			const ends = !stick && !this.taken?.fixed.has(lookOf(layer)) && p.y < (this.box?.y ?? 0) + 10 && 3 * layer.height < height;
			parts.push({ ...box, opacity: kind.fact?.opacity ?? 1, ...(own ? { look: lookOf(layer), ...(look.solid ? { solid: true } : look.core ? { core: look.core } : {}), ...(kind.fact?.fade ? { fade: kind.fact.fade } : kind.fact?.glass ? { glass: true } : {}) } : {}), ...(loose ? { loose: true } : {}),
				...(stick ? { at: Math.round(stick.at), from: Math.round(Math.max(-1e6, stick.from)), to: Math.round(Math.min(1e9, stick.to)) } : {}), ...(ends ? { since: 2 * layer.height } : {}) });
		}
		return [...this.whole(parts, report), ...this.gone(parts, time)];
	}

	/** Parts, or larger sizes of one, that were there a moment ago: the picture may still have them, so they are not the page in it. */
	gone(parts, time) {
		const within = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height, left = [];
		for (const [key, { box, at: seen }] of this.lately) {
			if (time - seen > GONE_MS) this.lately.delete(key);
			else if (left.length < PINS && ![...parts, ...left].some((p) => !p.new && within(box, p))) left.push({ ...box, gone: true });
		}
		for (const p of parts) if (!p.new && p.at === undefined) this.lately.set([p.x, p.y, p.width, p.height].join(), { box: { id: p.id, x: p.x, y: p.y, width: p.width, height: p.height, ...(p.core ? { core: p.core } : {}) }, at: time });
		return left;
	}

	/**
	 * A page may draw the same bar in other layers from one moment to the next (an animation begins or ends). Until those
	 * have pictures of their own, the bar shows as it was: without this a piece of it would be missing, or cut out of the
	 * live picture with what shows through it.
	 */
	whole(parts, report) {
		const time = this.now(), { held } = this, had = new Set(parts.map((p) => p.look));
		const old = (held?.parts ?? []).map((p) => p.at === undefined ? p : { ...p, y: p.at + strayed(p, report.y) });
		const unknown = (report?.layers ?? []).filter((l) => drawn(l) && l.layerId !== this.root && !this.taken?.page.has(l.backendNodeId) && (this.lacks(l, report.y) || !this.kinds.get(l.layerId)?.fact || this.kinds.get(l.layerId).doubt)).map(boxOf).filter((u) => old.some((p) => meets(p, u)));
		const kept = old.filter((p) => !had.has(p.look) && this.looks.get(p.look)?.image && unknown.some((u) => meets(p, u))).map(({ glass, ...p }) => p); // (the live picture no longer has it as it was)
		if (!kept.length || time - (held.since ??= time) >= HELD_MS) { this.held = { parts, since: null }; return parts; }
		clearTimeout(this.heldTimer);
		this.heldTimer = setTimeout(() => { if (!this.closed) this.tell(); }, HELD_MS - (time - held.since));
		this.heldTimer.unref?.();
		// As it was means in the order it lay in, and without its new pieces, which would cover it.
		const was = new Set(held.parts.map((p) => p.look ?? p.id)), now = new Map(parts.filter((p) => was.has(p.look ?? p.id) || !kept.some((k) => meets(k, p))).map((p) => [p.look ?? p.id, p])), all = [];
		for (const key of was) { const same = now.get(key) ?? kept.find((k) => k.look === key); if (same) all.push(same); now.delete(key); }
		const told = [...all, ...now.values()].slice(0, PINS);
		// These may be in the live picture all the same: there they are not the page.
		return [...told, ...parts.filter((p) => !told.includes(p)).map((p) => p.new ? p : { ...p, gone: true })];
	}

	/** Tell the pages about it, when that is not what they know from the picture itself. */
	tell(parts = this.taken ? this.parts() : null) {
		if (!parts) return;
		const told = JSON.stringify([this.max, this.box, parts]), images = {};
		for (const { look } of parts) if (look) images[look] = this.looks.get(look).image;
		const news = Object.keys(images).some((key) => this.sent.get(key) !== images[key]);
		if (told === this.told && !news) return;
		this.told = told;
		for (const key in images) this.sent.set(key, images[key]);
		this.emit("pageParts", { navSeq: this.nav, seq: this.frame?.seq ?? 0, max: this.max, box: this.box?.id === this.frame?.box ? this.box : null, y: this.frame?.y ?? 0, parts, images });
	}

	fromThread(m) {
		if (this.closed || (m.nav !== undefined && m.nav !== this.nav)) return; // of the document before
		if (m.type === "tile") this.emit("pageTile", { navSeq: this.nav, after: m.after, blanks: m.blanks, view: m.view, y: m.y, width: m.width, height: m.height, image: Buffer.from(m.image) });
		else if (m.type === "pins" || m.type === "found") { const resolve = this.waiting.get(m.id); this.waiting.delete(m.id); resolve?.(m); }
		// The same page again, replayed for nothing (something on the screen moves, and shows in the live picture): less often.
		else if (m.type === "cut") this.pause = Math.min(m.fresh ? FRESH_MS : MOST_MS, this.pause * 1.5);
		else if (m.type === "failed") { this.waiting.get(m.id)?.(null); this.waiting.delete(m.id); this.log("the page around the picture: " + m.message); }
	}

	stop() {
		if (this.closed) return;
		this.closed = true;
		clearTimeout(this.timer); clearTimeout(this.askTimer); clearTimeout(this.heldTimer);
		for (const resolve of this.waiting.values()) resolve(null);
		this.thread.terminate().catch(() => {});
		this.cdp?.detach().catch(() => {});
	}
}
