// H.264 for a remote page on a slow link (through Tailscale, from a phone away from home): the tab's screencast
// pictures (JPEG, as Chrome sends them) are encoded as video, which takes a fraction of the bytes for the same
// picture, and the page decodes them with WebCodecs. One encoder per stream (so each starts with a key picture),
// ffmpeg with NVIDIA's encoder where there is one, else x264; with neither the stream stays JPEG.
// Low latency throughout: no B-frames, no look-ahead, one encoded picture out for each picture in, in order.

import { spawn, execFileSync } from "node:child_process";

let probed = null;
/** The encoders this computer has, best first ([] when ffmpeg is missing). */
export function videoEncoders(ffmpeg = "ffmpeg") {
	if (probed) return probed;
	try {
		const list = execFileSync(ffmpeg, ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
		probed = ["h264_nvenc", "libx264"].filter((e) => new RegExp("\\s" + e + "\\s").test(list));
	} catch { probed = []; }
	return probed;
}

const ARGS = {
	// Single submissions remove refinement frames. Preserve detail at the
	// existing peak rate, with a keyframe every 80 source images as before.
	h264_nvenc: ["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ull", "-zerolatency", "1", "-delay", "0", "-rc", "vbr", "-cq", "26", "-b:v", "0", "-maxrate", "5M", "-bufsize", "1M", "-profile:v", "main"],
	// A fixed quantizer: a picture that did not change costs a few bytes (a quality target keeps refining it).
	libx264: ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-qp", "30", "-profile:v", "main"],
};

/**
 * Split an Annex B byte stream into access units at access unit delimiters (ffmpeg inserts one before each
 * picture). Returns the complete units and the bytes still waiting for the next delimiter.
 */
export function splitUnits(buf) {
	const starts = [];
	for (let i = 0; i + 4 < buf.length; i++) {
		if (buf[i] === 0 && buf[i + 1] === 0 && ((buf[i + 2] === 1 && (buf[i + 3] & 0x1f) === 9) || (buf[i + 2] === 0 && buf[i + 3] === 1 && (buf[i + 4] & 0x1f) === 9))) {
			starts.push(i);
			i += 3;
		}
	}
	const units = [];
	for (let k = 0; k + 1 < starts.length; k++) units.push(buf.subarray(starts[k], starts[k + 1]));
	return { units, rest: starts.length ? buf.subarray(starts.at(-1)) : buf };
}

/** Whether an access unit holds a key picture (IDR), and the codec string its SPS names (for VideoDecoder). */
export function describeUnit(unit) {
	let key = false, codec = null;
	for (let i = 0; i + 4 < unit.length; i++) {
		if (unit[i] !== 0 || unit[i + 1] !== 0) continue;
		const at = unit[i + 2] === 1 ? i + 3 : unit[i + 2] === 0 && unit[i + 3] === 1 ? i + 4 : -1;
		if (at < 0 || at >= unit.length) continue;
		const type = unit[at] & 0x1f;
		if (type === 5) key = true;
		if (type === 7 && at + 3 < unit.length) codec = "avc1." + [unit[at + 1], unit[at + 2], unit[at + 3]].map((b) => b.toString(16).padStart(2, "0")).join("");
		i = at;
	}
	return { key, codec };
}

export class VideoEncoder {
	/** onUnit(unit, meta, { key, codec }) for each encoded picture, with the metadata given with its picture. */
	constructor({ encoder, ffmpeg = "ffmpeg", onUnit, onExit = () => {}, log = () => {} }) {
		this.encoder = encoder;
		this.metas = [];
		this.buf = Buffer.alloc(0);
		this.closed = false;
		this.size = null;
		this.child = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error",
			// Start at the first picture: no probing ahead (by default ffmpeg reads megabytes before it begins).
			// Keep the first demuxed JPEG. nobuffer discards the probe packet.
			"-flags", "low_delay", "-probesize", "32", "-analyzeduration", "0",
			// Multipart JPEG with each part's length: ffmpeg knows where a picture ends without waiting for the next.
			"-f", "mpjpeg", "-strict_mime_boundary", "0", "-i", "-",
			// H.264 needs even sizes; pictures keep their size otherwise.
			"-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-pix_fmt", "yuv420p", ...ARGS[encoder], "-g", "80", "-bf", "0",
			"-bsf:v", "h264_metadata=aud=insert", "-flush_packets", "1", "-f", "h264", "-"], { stdio: ["pipe", "pipe", "pipe"] });
		let err = "";
		this.child.stderr.on("data", (d) => { err = (err + d).slice(-500); });
		this.child.stdin.on("error", () => {});
		this.child.stdin.write("--dshframe\r\n");
		this.child.on("exit", (code) => {
			this.closed = true;
			clearTimeout(this.stallTimer);
			if (this.stopping) return;
			log("video encoder " + encoder + " stopped: " + (err.trim().split("\n").pop() || "exit " + code));
			onExit(code, err);
		});
		this.child.on("error", (e) => { this.closed = true; if (!this.stopping) { log("video encoder " + encoder + ": " + e.message); onExit(-1, e.message); } });
		const emitUnit = (unit) => {
			const meta = this.metas.shift();
			if (!meta || this.closed) return;
			if (!this.metas.length) clearTimeout(this.stallTimer);
			else this.stallTimer.refresh();
			onUnit(unit, meta, describeUnit(unit));
		};
		this.child.stdout.on("data", (chunk) => {
			clearTimeout(this.flushTimer);
			this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
			const { units, rest } = splitUnits(this.buf);
			this.buf = rest;
			for (const unit of units) emitUnit(unit);
			// The newest picture ends where the next one begins; ffmpeg writes each picture at once (flush_packets),
			// so a few quiet milliseconds also end it: a still page has no next picture.
			if (this.buf.length) this.flushTimer = setTimeout(() => { if (this.buf.length) { emitUnit(this.buf); this.buf = Buffer.alloc(0); } }, 4);
		});
	}

	// Use a single multipart packet per frame. Cork batches the header and
	// immutable JPEG without building a second copy of the image in JS.
	encode(jpeg, meta) {
		if (this.closed) return false;
		if (!this.metas.length) {
			// An encoder that buffers indefinitely must release the viewer
			// to the existing next-encoder / JPEG fallback.
			this.stallTimer = setTimeout(() => {
				if (!this.closed && this.metas.length) this.child.kill("SIGKILL");
			}, 5000);
			this.stallTimer.unref?.();
		}
		this.metas.push(meta);
		const input = this.child.stdin;
		input.cork();
		try {
			input.write("Content-Type: image/jpeg\r\nContent-Length: " + jpeg.length + "\r\n\r\n");
			input.write(jpeg);
			input.write("\r\n--dshframe\r\n");
		} finally { input.uncork(); }
		return true;
	}

	close() {
		this.stopping = true;
		clearTimeout(this.flushTimer);
		clearTimeout(this.stallTimer);
		if (this.closed) return;
		this.closed = true;
		try { this.child.stdin.end(); } catch {}
		setTimeout(() => { try { this.child.kill("SIGKILL"); } catch {} }, 1000).unref?.();
	}
}
