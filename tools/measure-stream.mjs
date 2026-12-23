// Measure bytes written by the JPEG stream on a local scrolling page.
// Absolute byte counts vary with Chrome, fonts and machine load.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { decodeMessages } from "../lib/stream.js";
import { setup } from "../test/harness.mjs";

async function measure(lite) {
	const { service, site, teardown } = await setup();
	const sink = new EventEmitter();
	let stream, viewport, navSeq, frames = 0, bytes = 0;
	sink.writeHead = status => assert.equal(status, 200);
	sink.write = chunk => {
		bytes += chunk.length;
		for (const { header } of decodeMessages(chunk)) {
			if (header.type === "hello") stream = header.stream;
			if (header.type !== "frame") continue;
			frames++;
			viewport = header.viewport;
			navSeq = header.navSeq;
			setImmediate(() => service.humanStreamAck(stream, header.seq));
		}
		return true;
	};
	try {
		const { profile, tabId } = await service.humanNewTab("default", site.base + "/interact");
		await delay(600);
		const options = lite ? { lite, fps: 5, quality: 52, maxWidth: 960, maxHeight: 960 } : { quality: 72 };
		await service.humanStream(profile, tabId, { viewer: "sample", ...options }, sink);
		for (let i = 0; !frames && i < 100; i++) await delay(50);
		assert.ok(frames, "missing first picture");
		const start = performance.now();
		for (let i = 0; i < 40; i++) {
			const deltaY = i % 10 < 5 ? 60 : -60;
			await service.humanInput(profile, tabId, { type: "wheel", x: 0.1, y: 0.5, deltaY, navSeq });
			await delay(Math.max(0, start + (i + 1) * 75 - performance.now()));
		}
		await delay(500);
		assert.ok(frames > 1, "no updates while scrolling");
		return { mode: lite ? "Low data" : "Full quality", frames, bytes, viewport };
	} finally {
		sink.emit("close");
		await teardown();
	}
}

const full = [], low = [];
for (let round = 0; round < 3; round++) {
	const pair = [];
	for (const lite of round % 2 ? [true, false] : [false, true]) {
		const result = await measure(lite);
		pair.push(result);
		console.log(result);
		(lite ? low : full).push(result.bytes);
	}
	assert.deepEqual(pair[0].viewport, pair[1].viewport);
}
const median = values => values.sort((a, b) => a - b)[1];
console.log("Median stream bytes", { full: median(full), low: median(low) });
