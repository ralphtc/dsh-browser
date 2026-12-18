// Read-only maintenance check. This tool never installs, launches or updates Chrome.
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { MANAGED_VERSION, TARGETS } from "../lib/browser-release.js";

const index = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
async function request(url) {
	const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(300_000) });
	if (!response.ok) throw Error("Browser release request failed with HTTP " + response.status);
	return response;
}

export async function digest(response, expected) {
	const hash = createHash("sha256");
	const checksum = createHash("md5"); // Google Storage transport checksum, not the release pin.
	let size = 0;
	for await (const bytes of response.body) {
		size += bytes.length;
		if (size > 512 * 1024 * 1024) throw Error("Unexpected browser archive size");
		hash.update(bytes);
		checksum.update(bytes);
	}
	const md5 = response.headers.get("x-goog-hash")?.match(/(?:^|,\s*)md5=([^, ]+)/)?.[1];
	if (!size || !md5 || checksum.digest("base64") !== md5) throw Error("Google Storage checksum mismatch or missing");
	const actual = hash.digest("hex");
	if (expected && actual !== expected) throw Error("Pinned SHA-256 mismatch");
	return actual;
}

export function releaseUrls(stable) {
	const version = stable?.version;
	if (!/^\d+\.\d+\.\d+\.\d+$/.test(version)) throw Error("Unexpected Chrome version");
	return Object.values(TARGETS).map(({ platform, sha256 }) => {
		const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`;
		if (!stable.downloads?.chrome?.some(item => item.platform === platform && item.url === url))
			throw Error("Missing or unexpected official URL for " + platform);
		return { platform, sha256, url };
	});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const stable = (await (await request(index)).json()).channels?.Stable;
	const urls = releaseUrls(stable);
	const current = stable.version === MANAGED_VERSION;
	console.log("Pinned", MANAGED_VERSION, "Google Stable", stable.version);
	if (!current && process.argv.includes("--verify")) {
		for (const { platform, sha256 } of Object.values(TARGETS)) {
			const url = `https://storage.googleapis.com/chrome-for-testing-public/${MANAGED_VERSION}/${platform}/chrome-${platform}.zip`;
			console.log("Pinned", platform, "SHA-256", await digest(await request(url), sha256));
		}
	}
	if (!current || process.argv.includes("--verify")) {
		for (const { platform, sha256, url } of urls) {
			console.log(platform, "SHA-256", await digest(await request(url), current ? sha256 : undefined));
		}
	}
	if (!current) {
		console.error("Review the new stable release. Verify both hashes independently before updating lib/browser-release.js.");
		process.exitCode = 2;
	}
}
