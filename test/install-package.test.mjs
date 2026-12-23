import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repo = fileURLToPath(new URL("../", import.meta.url));
const peers = resolve(process.env.DSH_INSTALL_DIR || repo, "node_modules", "@deepseek-ai");
function install(source, home) {
	const log = join(home, "install.log");
	const fd = openSync(log, "w");
	try {
		const { status } = spawnSync(process.execPath, [join(source, "tools/install-into-dsh.mjs"), "--dsh-home", home, "--no-browser"], {
			env: { ...process.env, DSH_BROWSER_PNPM: process.env.DSH_BROWSER_TEST_PNPM || "", npm_config_cache: join(home, "package-cache") }, stdio: ["ignore", fd, fd], timeout: 30000
		});
		return { status, log: readFileSync(log, "utf8") };
	} finally {
		closeSync(fd);
	}
}

function fixture(t) {
	const work = mkdtempSync(join(tmpdir(), "dsh-browser-package-"));
	t.after(() => rmSync(work, { recursive: true, force: true }));
	const home = join(work, "home");
	const profile = join(home, "profiles/web");
	mkdirSync(profile, { recursive: true });
	writeFileSync(join(profile, "package.json"), "{\"private\":true}\n");
	return { work, home, profile };
}

test("rejects a clean checkout archive before touching the profile", t => {
	const { work, home, profile } = fixture(t);
	const source = join(work, "source");
	mkdirSync(join(source, "tools"), { recursive: true });
	for (const file of ["package.json", "tools/install-into-dsh.mjs"]) copyFileSync(join(repo, file), join(source, file));
	const result = install(source, home);
	assert.equal(result.status, 1, result.log);
	assert.match(result.log, /Missing bundled dependencies: .*yauzl.*Run npm ci/u);
	assert.equal(readFileSync(join(profile, "package.json"), "utf8"), "{\"private\":true}\n");
	assert.equal(existsSync(join(profile, "plugins")), false);
	assert.equal(existsSync(join(profile, "node_modules")), false);
});

test("installs the prepared package offline and loads it using only DSH peers", t => {
	const { home, profile } = fixture(t);
	mkdirSync(join(profile, "plugins"));
	const previous = join(profile, "plugins", "dsh-browser-previous.tgz");
	writeFileSync(previous, "previous");
	const overlay = join(profile, "cordis.patch.yml");
	writeFileSync(overlay, "# Preserved profile comment\n[]\n");
	const result = install(repo, home);
	assert.equal(readFileSync(previous, "utf8"), "previous");
	assert.equal(result.status, 0, result.log);
	assert.ok(existsSync(join(profile, "node_modules/dsh-browser/lib/worker.js")));
	const enabled = readFileSync(overlay, "utf8");
	assert.match(enabled, /^# Preserved profile comment/);
	assert.doesNotMatch(enabled, /\[\]/);
	assert.match(enabled, /^- insert:/m);
	const again = install(repo, home);
	assert.equal(again.status, 0, again.log);
	assert.equal(readFileSync(overlay, "utf8"), enabled);
	symlinkSync(peers, join(profile, "node_modules/@deepseek-ai"), "dir");
	const check = spawnSync(process.execPath, ["--input-type=module", "-e",
		"const plugin = await import('dsh-browser'); if (typeof plugin.apply !== 'function') process.exitCode = 1;"],
	{ cwd: profile, encoding: "utf8", timeout: 10000 });
	assert.equal(check.status, 0, check.stderr);
});

test("host bundle upgrade preserves the config and prepares an independent rollback", t => {
	const { home, profile } = fixture(t);
	const manifest = join(profile, "package.json");
	const target = join(profile, "node_modules/dsh-browser");
	const original = JSON.stringify({ dependencies: { "dsh-browser": "file:plugins/old.tgz", other: "1" }, dsh: { profile: { bundles: ["dsh-browser"] } } });
	const patch = "- id: browser-automation\n  config:\n    profileScope: workspace\n    qaSamples: 8\n";
	writeFileSync(manifest, original);
	writeFileSync(join(profile, "cordis.patch.yml"), patch);
	mkdirSync(target, { recursive: true });
	writeFileSync(join(target, "package.json"), '{"version":"0.62.0"}');
	const check = spawnSync(process.execPath, [join(repo, "tools/install-into-dsh.mjs"), "--dsh-home", home, "--check"], { encoding: "utf8" });
	assert.equal(check.status, 0, check.stderr);
	assert.match(check.stdout, /0\.62\.0.*host bundle/);
	assert.equal(existsSync(join(profile, "plugins")), false);
	const result = install(repo, home);
	assert.equal(result.status, 0, result.log);
	const backup = result.log.match(/Rollback directory (.+)/)[1];
	assert.equal(readFileSync(join(profile, "cordis.patch.yml"), "utf8"), patch);
	assert.equal(readFileSync(join(backup, "cordis.patch.yml"), "utf8"), patch);
	assert.equal(readFileSync(join(backup, "package.json"), "utf8"), original);
	assert.equal(JSON.parse(readFileSync(join(backup, "dsh-browser/package.json"))).version, "0.62.0");
	assert.ok(existsSync(join(target, "lib/local-setup.js")));
	assert.equal(JSON.parse(readFileSync(manifest)).dependencies.other, "1");
});

test("late install failure restores the previous package and manifest", t => {
	const { home, profile } = fixture(t);
	const target = join(profile, "node_modules/dsh-browser");
	mkdirSync(target, { recursive: true });
	writeFileSync(join(target, "old"), "keep");
	writeFileSync(join(home, "external"), "[]\n");
	symlinkSync(join(home, "external"), join(profile, "cordis.patch.yml"));
	const result = install(repo, home);
	assert.equal(result.status, 1);
	assert.match(result.log, /Unexpected profile entry/);
	assert.equal(readFileSync(join(target, "old"), "utf8"), "keep");
	assert.equal(readFileSync(join(profile, "package.json"), "utf8"), "{\"private\":true}\n");
	assert.equal(readFileSync(join(home, "external"), "utf8"), "[]\n");
});

test("incomplete package manager state fails before any profile edits", t => {
	const { home, profile } = fixture(t);
	writeFileSync(join(profile, "pnpm-lock.yaml"), "untouched\n");
	const result = install(repo, home);
	assert.equal(result.status, 1);
	assert.match(result.log, /Incomplete pnpm profile/);
	assert.equal(readFileSync(join(profile, "pnpm-lock.yaml"), "utf8"), "untouched\n");
	assert.equal(existsSync(join(profile, "plugins")), false);
	assert.equal(existsSync(join(profile, "node_modules")), false);
});

test("pnpm upgrade rolls back both locks on failure and survives frozen reinstall", {
	skip: !process.env.DSH_BROWSER_TEST_PNPM && "Set DSH_BROWSER_TEST_PNPM to pnpm 11's pnpm.cjs",
}, t => {
	const { home, profile, work } = fixture(t);
	const run = (...args) => execFileSync(process.execPath, [process.env.DSH_BROWSER_TEST_PNPM, "install", "--ignore-scripts", "--offline", ...args], {
		cwd: profile, env: { ...process.env, CI: "true" }, timeout: 30000,
	});
	const file = name => join(profile, name);
	const load = name => readFileSync(file(name), "utf8");
	mkdirSync(file("plugins"));
	const dependencies = {};
	for (const name of ["dsh-browser", "fixture-sibling"]) {
		const dir = join(work, name);
		mkdirSync(join(dir, "package"), { recursive: true });
		writeFileSync(join(dir, "package/package.json"), JSON.stringify({ name, version: "0.62.0" }));
		const path = "plugins/" + name + "-0.62.0.tgz";
		execFileSync("tar", ["-czf", file(path), "-C", dir, "package"]);
		dependencies[name] = "file:" + path;
	}
	writeFileSync(file("package.json"), JSON.stringify({ name: "test-profile", private: true, dependencies }));
	writeFileSync(file("pnpm-workspace.yaml"), "packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\nstoreDir: ../../cache/plugin-package-store\n");
	run("--no-frozen-lockfile");
	const locks = ["pnpm-lock.yaml", "node_modules/.pnpm/lock.yaml", "node_modules/.modules.yaml"];
	const capture = () => [...locks, "package.json", "node_modules/dsh-browser/package.json", "node_modules/fixture-sibling/package.json"].map(load);
	const baseline = capture();
	const patch = file("cordis.patch.yml");
	writeFileSync(join(home, "external"), "[]\n");
	symlinkSync(join(home, "external"), patch);
	const failed = install(repo, home);
	assert.equal(failed.status, 1, failed.log);
	assert.match(failed.log, /Unexpected profile entry/);
	assert.deepEqual(capture(), baseline);
	run("--frozen-lockfile");
	const beforeUpgrade = capture();
	rmSync(patch);
	const result = install(repo, home);
	assert.equal(result.status, 0, result.log);
	const backup = result.log.match(/Rollback directory (.+)/)[1];
	for (const [index, path] of locks.entries()) {
		assert.equal(readFileSync(join(backup, path.replaceAll("/", "__")), "utf8"), beforeUpgrade[index]);
		assert.notEqual(load(path), beforeUpgrade[index]);
	}
	assert.equal(load(locks[0]), load(locks[1]));
	const upgraded = capture();
	assert.equal(upgraded.at(-1), baseline.at(-1));
	assert.equal(JSON.parse(upgraded.at(-2)).version, JSON.parse(readFileSync(join(repo, "package.json"))).version);
	run("--frozen-lockfile");
	// pnpm 11 can reorder hoistedLocations when it rewrites .modules.yaml.
	const afterReinstall = capture();
	const comparable = files => files.map((text, index) => locks[index] === "node_modules/.modules.yaml" ? JSON.parse(text) : text);
	assert.deepEqual(comparable(afterReinstall), comparable(upgraded));
});
