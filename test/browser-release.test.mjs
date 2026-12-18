import test from "node:test";
import assert from "node:assert/strict";
import { digest, releaseUrls } from "../tools/check-browser.mjs";
import { MANAGED_VERSION as version, TARGETS } from "../lib/browser-release.js";

test("release monitor accepts only exact Google URLs for both Linux archives", () => {
	const chrome = Object.values(TARGETS).map(({platform}) => ({platform, url:
		`https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`}));
	const stable = { version, downloads: { chrome } };
	assert.equal(releaseUrls(stable).length, 2);
	assert.throws(() => releaseUrls({ ...stable, version: "../" }));
	chrome[0].url += "?unexpected";
	assert.throws(() => releaseUrls(stable));
	chrome.shift();
	assert.throws(() => releaseUrls(stable));
});
test("transport check and release pin are separate requirements", async () => {
	const response = () => new Response("abc", { headers: { "x-goog-hash": "crc32c=ignored, md5=kAFQmDzST7DWlj99KOF/cg==" } });
	const hash = await digest(response());
	assert.equal(hash, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	await assert.rejects(digest(response(), "wrong"), /SHA-256/);
	await assert.rejects(digest(new Response("abc")), /checksum/);
});
