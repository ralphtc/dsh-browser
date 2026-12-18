// H.264 for slow links and instant scrolling: the encoder (ffmpeg, when this computer has it), how the stream sends
// video and falls back, and what the worker tells the remote page about scrolling.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { LiveStreams, decodeMessages } from "../lib/stream.js";
import { VideoEncoder, videoEncoders, splitUnits, describeUnit } from "../lib/video.js";
import { testChrome } from "./browser-paths.mjs";
import { setup } from "./harness.mjs";

class FakeRes extends EventEmitter {
	constructor() { super(); this.chunks = []; this.socket = { setNoDelay() {} }; }
	writeHead(status, headers) { this.status = status; this.headers = headers; }
	write(b) { this.chunks.push(b); return true; }
	end() { this.emit("close"); } destroy() { this.end(); }
	messages() { return [...decodeMessages(Buffer.concat(this.chunks))]; }
}

test("access units: split at their delimiters, key pictures and the codec their SPS names", () => {
	const aud = [0, 0, 0, 1, 9, 0xf0], sps = [0, 0, 0, 1, 0x67, 0x4d, 0x40, 0x1f, 1], idr = [0, 0, 1, 0x65, 1, 2], p = [0, 0, 1, 0x41, 3];
	const stream = Buffer.from([...aud, ...sps, ...idr, ...aud, ...p, ...aud, ...p]);
	const { units, rest } = splitUnits(stream);
	assert.equal(units.length, 2);
	assert.deepEqual(describeUnit(units[0]), { key: true, codec: "avc1.4d401f" });
	assert.deepEqual(describeUnit(units[1]), { key: false, codec: null });
	assert.equal(rest.length, aud.length + p.length, "the newest unit waits for its end");
});

test("a video stream: each picture goes to the page's own encoder; repeats are not waited for; a failed encoder falls back to the next, then to pictures", async () => {
	const made = [];
	const makeEncoder = (o) => {
		const e = { encoder: o.encoder, closed: false, got: [], encode(jpeg, meta) { this.got.push(meta.seq); o.onUnit(Buffer.from([0, 0, 0, 1, 9, 0xf0, 0, 0, 1, meta.seq === 0 ? 0x65 : 0x41]), meta, { key: meta.seq === 0, codec: meta.seq === 0 ? "avc1.4d401f" : null }); o.onUnit(Buffer.from([0, 0, 0, 1, 9]), { repeat: true, seq: meta.seq }, { key: false, codec: null }); return true; }, close() { this.closed = true; }, fail() { o.onExit(1); } };
		made.push(e); return e;
	};
	const control = { start: async () => {}, ack: async () => {}, stop: async () => {}, capture: async () => ({ image: Buffer.from([0xff, 0xd8]).toString("base64"), navSeq: 1, viewport: { width: 800, height: 600 }, title: "t" }) };
	const live = new LiveStreams({ encoders: () => ["h264_nvenc", "libx264"], makeEncoder });
	const res = new FakeRes();
	const id = await live.open({ tabId: "t1", profile: "p", navSeq: 1 }, res, control, { codec: "h264" });
	await delay(0);
	let m = res.messages();
	assert.equal(m[0].header.codec, "h264");
	const video = m.filter((x) => x.header.type === "video");
	assert.deepEqual(video.map((x) => [x.header.seq, !!x.header.repeat, x.header.key]), [[0, false, true], [0, true, false]]);
	assert.equal(video[0].header.codec, "avc1.4d401f");
	assert.equal(made[0].encoder, "h264_nvenc");
	live.ack(id, 0);
	live.onFrame({ tabId: "t1", seq: 1, navSeq: 1, image: Buffer.from([0xff, 0xd8, 1]), viewport: { width: 800, height: 600 }, title: "t", scroll: { x: 0, y: 40 } });
	assert.equal(res.messages().filter((x) => x.header.type === "video" && !x.header.repeat).at(-1).header.scroll.y, 40);
	made[0].fail(); // no NVENC session free: x264 takes over, from the last picture
	assert.equal(made[1].encoder, "libx264");
	assert.deepEqual(made[1].got, [1]);
	made[1].fail(); // nothing left: pictures
	m = res.messages();
	assert.ok(m.some((x) => x.header.type === "codec" && x.header.codec === "jpeg"));
	assert.equal(m.at(-1).header.type, "frame");
	res.end();
});

const ffmpegEncoders = videoEncoders();
test("the encoder: a picture comes out as soon as it goes in (no next picture needed), a key picture first", { skip: !ffmpegEncoders.length && "no ffmpeg with an H.264 encoder", timeout: 60000 }, async () => {
	const browser = await chromium.launch({ executablePath: testChrome(), headless: true });
	try {
		const page = await browser.newPage({ viewport: { width: 801, height: 601 } }); // an odd size: made even
		const jpegs = [];
		for (const c of ["#e33", "#3e3"]) { await page.setContent(`<body style="background:${c}"><h1>${c}</h1></body>`); jpegs.push(await page.screenshot({ type: "jpeg", quality: 70 })); }
		for (const encoder of ffmpegEncoders) {
			const out = [];
			const e = new VideoEncoder({ encoder, onUnit: (unit, meta, about) => out.push({ seq: meta.seq, repeat: !!meta.repeat, ...about, at: Date.now() }) });
			const t0 = Date.now();
			e.encode(jpegs[0], { seq: 1 });
			for (let i = 0; i < 100 && !out.some((o) => o.seq === 1 && !o.repeat); i++) await delay(20);
			const first = out.find((o) => o.seq === 1 && !o.repeat);
			assert.ok(first, encoder + ": the picture came out on its own");
			assert.equal(first.key, true);
			assert.match(first.codec, /^avc1\.[0-9a-f]{6}$/);
			e.encode(jpegs[1], { seq: 2 });
			for (let i = 0; i < 50 && !out.some((o) => o.seq === 2 && !o.repeat); i++) await delay(20);
			const second = out.find((o) => o.seq === 2 && !o.repeat);
			assert.ok(second && second.at - t0 < 3000, encoder + ": the next one too");
			await delay(60);
			assert.deepEqual(out.map(item=>[item.seq,item.repeat]),[[1,false],[2,false]]);
			e.close();
		}
	} finally { await browser.close(); }
});

test("pictures say where the page is scrolled; a scroll says whether it moved the page and how far it can go; an unchanged picture is not sent again", { timeout: 60000 }, async () => {
	const h = await setup();
	try {
		const { tabId, profile } = await h.service.humanNewTab("default", h.site.base + "/longpage?n=10", "s");
		await delay(1500);
		const res = new FakeRes();
		const id = await h.service.humanStream(profile, tabId, { viewer: "v1" }, res);
		const frames = () => res.messages().filter((m) => m.header.type === "frame");
		await delay(1200);
		for (const f of frames()) h.service.humanStreamAck(id, f.header.seq);
		const r = await h.service.humanInput(profile, tabId, { type: "wheel", deltaY: 500, x: 0.5, y: 0.5 }, "v1");
		assert.equal(r.page, true, "the page itself moved");
		assert.ok(r.max.y > 5000, "and can go much further: " + r.max.y);
		await delay(800);
		assert.equal(frames().at(-1).header.scroll.y, 500, "the picture is of the page at 500 px");
		for (const f of frames()) h.service.humanStreamAck(id, f.header.seq);
		const before = frames().length;
		await h.service.humanFrame(profile, tabId, { format: "webp", scale: 1.5, quality: 86 }); // Chrome draws again, the same
		await delay(800);
		assert.equal(frames().length, before, "an unchanged picture is not sent again");
		res.end();
	} finally { await h.teardown(); }
});
