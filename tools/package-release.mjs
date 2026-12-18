import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
mkdirSync("dist", { recursive: true });
const dir = mkdtempSync("dist/staging-");
try {
	const [pack] = JSON.parse(execFileSync("npm", [
		"pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", dir,
	], { maxBuffer: 16 * 1024 ** 2 }));
	assert.equal(pack.filename, `dsh-browser-${pkg.version}.tgz`);
	const archive = join(dir, pack.filename);
	const list = flag => execFileSync("tar", [flag, archive], {
		encoding: "utf8", maxBuffer: 16 * 1024 ** 2,
	}).trimEnd().split("\n");
	const paths = new Set(list("-tzf"));
	for (const path of paths) {
		assert.match(path, /^package\/(?:(?:lib|locale|docs|node_modules)\/|(?:package\.json|LICENSE|(?:README|SECURITY|CONTRIBUTING|CHANGELOG)\.md|media\/(?:mark\.svg|demo\.html|mail-demo\.gif|settings-desktop-approvals\.png|settings-mobile-browser\.png)|cordis\.patch\.yml|tools\/(?:install-into-dsh|profile-locks)\.mjs)$)/);
		assert.doesNotMatch(path, /(?:^|\/)(?:\.\.|@deepseek-ai|\.git|\.env(?:\..*)?|\.test-runtime|\.dsh-browser)(?:\/|$)/);
	}
	for (const entry of list("-tvzf")) assert.match(entry, /^[-d]/, "Unexpected link or special file");
	for (const required of ["LICENSE", "lib/client.js", pkg.main, "lib/browser-release.js", pkg.dsh.bundle.patch.slice(2),
		"tools/install-into-dsh.mjs", "tools/profile-locks.mjs", "CHANGELOG.md", "SECURITY.md", "CONTRIBUTING.md", ...pkg.bundleDependencies.map(name => `node_modules/${name}/package.json`)]) {
		assert(paths.has("package/" + required), "Missing " + required);
	}
	// Check every relative documentation target against the actual tar listing.
	for (const path of paths) {
		if (path.startsWith("package/node_modules/") || !/\.(md|html)$/.test(path)) continue;
		const doc = readFileSync(path.slice(8), "utf8");
		for (const [, link] of doc.matchAll(/(?:\]\(|src="|href=")([^)"\s]+)/g)) {
			if (/^(?:https?:|#|mailto:)/.test(link)) continue;
			const file = join(path, "..", link.split("#")[0]);
			assert(paths.has(file), "Missing local link in " + path + " → " + link);
		}
	}
	const hash = createHash("sha256").update(readFileSync(archive)).digest("hex");
	renameSync(archive, join("dist", pack.filename));
	writeFileSync("dist/SHA256SUMS", hash + "  " + pack.filename + "\n");
	console.log(pack.filename, paths.size, "entries", hash);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
