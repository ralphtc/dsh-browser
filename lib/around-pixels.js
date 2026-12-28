// The pixel work for the page around a phone's picture (see around.js), in a thread of its own: reading Chrome's
// PNGs, laying the page's layers over each other and cutting the result into tiles takes tens of milliseconds, in
// which the live pictures and a person's input must not wait.

import { parentPort } from "node:worker_threads";
import { createHash } from "node:crypto";
import { createInflate } from "node:zlib";
import jpegjs from "jpeg-js";

export const TILE = 512; // page pixels
const KEEP = 8;          // tiles this far from the screen are forgotten, here and by the pages that show them
const QUALITY = 60;

/** Rows from..to of a PNG as Chrome writes them (8 bits, RGB or RGBA, not interlaced), as RGBA. */
export async function readPng(png, from = 0, to = Infinity) {
	const width = png.readUInt32BE(16), height = png.readUInt32BE(20), channels = { 2: 3, 6: 4 }[png[25]];
	if (png[24] !== 8 || !channels || png[28]) throw new Error("unexpected PNG format");
	from = Math.max(0, Math.min(height, from)); to = Math.max(from, Math.min(height, to));
	const stride = width * channels, data = Buffer.alloc((to - from) * width * 4);
	let line = Buffer.alloc(stride + 1), above = Buffer.alloc(stride + 1), used = 0, y = 0;
	if (to === from) return { width, height, from, to, data };
	const inflate = createInflate({ chunkSize: 1 << 18 });
	for (let at = 8; at + 12 <= png.length;) {
		const size = png.readUInt32BE(at);
		if (png.toString("latin1", at + 4, at + 8) === "IDAT") inflate.write(png.subarray(at + 8, at + 8 + size));
		at += size + 12;
	}
	inflate.end();
	for await (const chunk of inflate) for (let at = 0; at < chunk.length;) {
		const n = Math.min(chunk.length - at, stride + 1 - used);
		chunk.copy(line, used, at, at + n);
		used += n; at += n;
		if (used <= stride) break;
		unfilter(line, above, channels);
		if (y >= from) {
			let o = (y - from) * width * 4;
			if (channels === 4) line.copy(data, o, 1);
			else for (let i = 1; i <= stride; i += 3) { data[o++] = line[i]; data[o++] = line[i + 1]; data[o++] = line[i + 2]; data[o++] = 255; }
		}
		if (++y >= to) return { width, height, from, to, data };
		[line, above] = [above, line]; used = 0;
	}
	throw new Error("the PNG ended early");
}

/** One PNG line (its filter in byte 0) back to its values, from the line above it. */
function unfilter(line, above, bpp) {
	const kind = line[0], end = line.length;
	if (kind === 1) for (let i = bpp + 1; i < end; i++) line[i] += line[i - bpp];
	else if (kind === 2) for (let i = 1; i < end; i++) line[i] += above[i];
	else if (kind === 3) for (let i = 1; i < end; i++) line[i] += ((i > bpp ? line[i - bpp] : 0) + above[i]) >> 1;
	else if (kind === 4) for (let i = 1; i < end; i++) {
		const a = i > bpp ? line[i - bpp] : 0, b = above[i], c = i > bpp ? above[i - bpp] : 0;
		const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
		line[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
	}
}

/** Lay an RGBA picture over an opaque one, its corner at x,y, within clip (left, top, right, bottom). */
export function layOver(under, over, x, y, opacity = 1, clip = [0, 0, Infinity, Infinity]) {
	const left = Math.max(0, x, clip[0]), right = Math.min(under.width, x + over.width, clip[2]);
	const top = Math.max(0, y, clip[1]), bottom = Math.min(under.height, y + over.height, clip[3]);
	for (let row = top; row < bottom; row++) {
		let u = (row * under.width + left) * 4, o = ((row - y) * over.width + left - x) * 4;
		for (let col = left; col < right; col++, u += 4, o += 4) {
			const a = over.data[o + 3] * opacity;
			if (a === 0) continue;
			for (let c = 0; c < 3; c++) under.data[u + c] = (over.data[o + c] * a + under.data[u + c] * (255 - a)) / 255;
		}
	}
}

/** Whether a picture shows nothing at all, and whether nothing shows through it. */
export function density({ data }) {
	let clear = true, solid = true;
	for (let i = 3; i < data.length && (clear || solid); i += 4) { if (data[i] > 2) clear = false; if (data[i] < 253) solid = false; }
	return { clear, solid };
}

/** The tiles between two heights of the page, nearest to what is on the screen first, what is ahead before what is behind. */
export function tileOrder({ y, height, up, ahead, behind, end }) {
	const [above, below] = up ? [ahead, behind] : [behind, ahead], middle = y + height / 2, order = [];
	for (let i = Math.max(0, Math.floor((y - above) / TILE)); i * TILE < Math.min(end, y + height + below); i++) {
		const away = (i + 0.5) * TILE - middle;
		order.push({ i, far: Math.abs(away) * ((away < 0) === up ? 1 : 2) });
	}
	return order.sort((a, b) => a.far - b.far).map((t) => t.i);
}

if (parentPort) {
	let sheet = null, wanted = null, cutting = false, take = 0;
	const sent = new Map(); // tile → hash of what the pages have
	const next = () => new Promise((r) => setImmediate(r));

	/** The page's own layer and those on it, around the screen, as one opaque picture. */
	async function lay({ id, nav, view, scale, from, to, width: wide, end, page, layers }) {
		const top = Math.round(from * scale), paper = await readPng(Buffer.from(page, "base64"), top, Math.round(to * scale));
		const data = paper.data, all = { width: paper.width, height: paper.to - paper.from, data };
		for (let i = 0; i < data.length; i += 4) {
			const a = data[i + 3];
			if (a !== 255) { for (let c = 0; c < 3; c++) data[i + c] = (data[i + c] * a + 255 * (255 - a)) / 255; data[i + 3] = 255; }
		}
		for (const layer of layers) {
			const { width, height, data: pixels } = await readPng(Buffer.from(layer.png, "base64"));
			const [l, t, r, b] = layer.clip ?? [0, 0, 1e9, 1e9];
			layOver(all, { width, height, data: pixels }, Math.round(layer.x * scale), Math.round(layer.y * scale) - top, layer.opacity,
				[Math.round(l * scale), Math.round(t * scale) - top, Math.round(r * scale), Math.round(b * scale) - top]);
		}
		if (id !== take) return;
		if (view !== sheet?.view) sent.clear(); // laid out for another width
		sheet = { ...all, nav, view, wide, scale, from, to, end, fresh: 0 };
	}

	/** Send the wanted tiles whose picture the pages do not have yet, one at a time: what is wanted may change meanwhile. */
	async function cut() {
		if (cutting) return;
		cutting = true;
		try {
			for (let more = true; more;) {
				more = false;
				if (!sheet || !wanted) break;
				const s = sheet, middle = (wanted.y + wanted.height / 2) / TILE;
				for (const i of sent.keys()) if (Math.abs(i + 0.5 - middle) > KEEP) sent.delete(i);
				for (const i of tileOrder({ ...wanted, end: s.end })) {
					const y = i * TILE, height = Math.min(TILE, s.end - y);
					if (y < s.from || y + height > s.to || Math.abs(i + 0.5 - middle) > KEEP || s.done?.has(i)) continue;
					(s.done ??= new Set()).add(i);
					const top = Math.round((y - s.from) * s.scale), rows = Math.min(s.height - top, Math.round(height * s.scale));
					if (rows < 1) continue;
					const data = s.data.subarray(top * s.width * 4, (top + rows) * s.width * 4), hash = createHash("sha1").update(data).digest("base64");
					if (sent.get(i) !== hash) {
						sent.set(i, hash);
						const image = jpegjs.encode({ data, width: s.width, height: rows }, QUALITY).data;
						const away = y + height <= wanted.y || y >= wanted.y + wanted.height;
						parentPort.postMessage({ type: "tile", nav: s.nav, view: s.view, y, width: s.wide, height, image });
						if (away) s.fresh++;
					}
					more = true;
					break;
				}
				await next();
				if (s !== sheet) more = true;
			}
			if (sheet && !sheet.told) { sheet.told = true; parentPort.postMessage({ type: "cut", nav: sheet.nav, fresh: sheet.fresh }); }
		} finally { cutting = false; }
	}

	parentPort.on("message", async (m) => {
		try {
			if (m.type === "forget") { sheet = wanted = null; take++; sent.clear(); }
			else if (m.type === "want") {
				const middle = (m.y + m.height / 2) / TILE;
				wanted = m;
				for (const i of sheet?.done ?? []) if (Math.abs(i + 0.5 - middle) > KEEP) sheet.done.delete(i); // to be sent again when it comes near
				await cut();
			} else if (m.type === "lay") { take = m.id; await lay(m); await cut(); }
			else if (m.type === "pins") parentPort.postMessage({ type: "pins", id: m.id, pins: await Promise.all(m.pins.map(async (png) => density(await readPng(Buffer.from(png, "base64"))))) });
		} catch (error) { parentPort.postMessage({ type: "failed", id: m.id, message: String(error?.message ?? error).slice(0, 160) }); }
	});
}
