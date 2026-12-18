#!/usr/bin/env node
// Install dsh-browser into a DSH profile as an out-of-tree plugin, entirely
// inside DSH's own home: the package (with its runtime dependencies bundled)
// is kept in <profile>/plugins/, unpacked into <profile>/node_modules/, and
// recorded in the profile's package.json, which is where DSH looks for a
// profile's own plugins. The package step uses the checkout's npm dependencies
// offline. The installed copy does not depend on this repository afterwards.
//
//   npm run install:dsh -- [--profile web] [--dsh-home <dir>] [--no-browser] [--check]
//
// It can also download Chrome for Testing into
// $DSH_HOME/browser-automation/browsers; --no-browser skips provisioning.
//
// DSH home: --dsh-home, else $DSH_HOME, else ~/.dsh. Restart DSH afterwards.

import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";
import { closeSync, existsSync, readdirSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: options } = parseArgs({ options: {
	profile: { type: "string", default: "web" },
	"dsh-home": { type: "string" },
	"no-browser": { type: "boolean" },
	check: { type: "boolean" },
} });
const profileName = options.profile;
if (options["dsh-home"] === "") throw Error("Expected a non-empty DSH home");
const home = resolve(options["dsh-home"] ?? (process.env.DSH_HOME || join(homedir(), ".dsh")));
const profileDir = join(home, "profiles", profileName);
const manifestPath = join(profileDir, "package.json");

const fail = (message) => { console.error("install-into-dsh: " + message); process.exit(1); };
if (profileName === "." || profileName === ".." || !/^[A-Za-z0-9._-]+$/.test(profileName)) fail(`invalid profile name ${JSON.stringify(profileName)}`);
if (!existsSync(manifestPath)) fail(`no DSH profile at ${profileDir} (run DSH once with --profile ${profileName}, or pass --dsh-home)`);

const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const bundled = Array.isArray(manifest.dsh?.profile?.bundles) && manifest.dsh.profile.bundles.includes(pkg.name);
const modules = join(profileDir, "node_modules");
const target = join(modules, pkg.name);
const patchPath = join(profileDir, "cordis.patch.yml");
const patch = existsSync(patchPath) ? readFileSync(patchPath, "utf8") : "";
if (options.check) {
	const runtime = join(home, "browser-automation");
	const list = path => existsSync(path) ? readdirSync(path) : [];
	const old = join(target, "package.json");
	const version = existsSync(old) ? JSON.parse(readFileSync(old, "utf8")).version : "none";
	console.log("Installed", version, "→", pkg.version, bundled ? "(host bundle)" : "(profile patch)");
	console.log("Default runtime · older workspace profiles", list(join(runtime, "profiles")).filter(n => /^ws-[a-z0-9-]{1,14}-[a-f0-9]{6}$/.test(n)).length);
	console.log("Local browser builds", list(join(runtime, "browsers")).filter(n => /^chrome-for-testing-[0-9.]+$/.test(n)).join(", ") || "none");
	const prefs = join(runtime, "preferences.json");
	const rules = existsSync(prefs) ? JSON.parse(readFileSync(prefs, "utf8")).rules : {};
	console.log("Review previously implicit allowances", ["signIn", "step", "remove"].filter(k => !rules?.[k]).join(", ") || "none");
	console.log("Check custom directories and profile scope in Settings. Login hints require opt-in. No changes made.");
	process.exit(0);
}
const work = mkdtempSync(join(tmpdir(), "dsh-browser-install-"));
try {
	// 1. Pack, with runtime dependencies bundled (package.json bundleDependencies).
	const report = join(work, "pack.json");
	const reportFd = openSync(report, "w");
	try {
		execFileSync("npm", ["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", work], { cwd: repo, stdio: ["ignore", reportFd, "inherit"] });
	} finally {
		closeSync(reportFd);
	}
	const [packed] = JSON.parse(readFileSync(report, "utf8"));
	const files = new Set(packed.files.map(file => file.path));
	const missing = pkg.bundleDependencies.filter(dep => !files.has(`node_modules/${dep}/package.json`));
	if (missing.length) {
		throw new Error(`Incomplete ${pkg.name} archive. Missing bundled dependencies: ${missing.join(", ")}. Run npm ci in the checkout and try again.`);
	}
	const tarball = join(work, packed.filename);
	console.log(`packed ${pkg.name}@${pkg.version} (${(packed.size / 1e6).toFixed(1)} MB, ${packed.bundled?.length ?? 0} bundled packages)`);

	// A fresh DSH profile contains a commented empty YAML sequence. Appending
	// another sequence to [] would make the profile unreadable on restart.
	let nextPatch = patch;
	if (!bundled && !/^\s*name:[ \t]*['"]?dsh-browser['"]?[ \t]*(?:#.*)?$/m.test(patch)) {
		const rows = patch.split(/\r?\n/).filter(row => !/^\s*(?:#.*)?$/.test(row));
		const empty = rows.length === 1 && /^\s*\[\s*\]\s*(?:#.*)?$/.test(rows[0]);
		if (!empty && rows.length && (!/^-\s/.test(rows[0]) || rows.some(row => /^(?:---|\.\.\.)/.test(row)))) {
			throw new Error("Expected a block list in cordis.patch.yml. Use the plugin manager for custom YAML.");
		}
		const prefix = empty ? patch.replace(/^[ \t]*\[[ \t]*\][ \t]*/m, "") : patch;
		nextPatch = prefix.trimEnd() + "\n\n# DSH Browser\n- insert:\n    - id: browser-automation\n      name: dsh-browser\n";
	}

	for (const path of [profileDir, modules, join(modules, ".pnpm"), join(profileDir, "plugins")]) {
		const stat = lstatSync(path, { throwIfNoEntry: false });
		if (stat && !stat.isDirectory()) throw Error("Unexpected profile entry " + path);
	}
	const { prepareLocks } = await import("./profile-locks.mjs");
	const locks = prepareLocks({ profile: profileDir, work, manifest, tarball });

	// 2. Provision before modifying the profile. The plugin's own Chrome (the DSH Browser), unless one is already installed.
	if (!options["no-browser"]) {
		const { installManagedChromium, managedChromium } = await import(new URL("../lib/backend.js", import.meta.url));
		const browsers = join(home, "browser-automation", "browsers");
		const current = managedChromium(browsers);
		if (current.kind === "chrome-for-testing") console.log(`DSH Browser: Chrome ${current.version} already installed in ${browsers}`);
		else {
			const res = await installManagedChromium(browsers, { onLine: (l) => { if (!/\d0%$/.test(l) || /[05]0%$/.test(l)) console.log("DSH Browser: " + l); } });
			console.log(`DSH Browser: Chrome ${res.version} installed in ${browsers}`);
		}
	}

	// 3. Stage on the profile filesystem. Preserve previous files together
	// so a failed rename can be reversed without touching browser data.
	const pluginsDir = join(profileDir, "plugins");
	mkdirSync(pluginsDir, { recursive: true });
	mkdirSync(modules, { recursive: true });
	const archive = join(pluginsDir, packed.filename);
	const stage = mkdtempSync(join(profileDir, ".dsh-browser-stage-"));
	const undo = [];
	let backup, keepStage = false;
	try {
		execFileSync("tar", ["-xzf", tarball, "-C", stage], { stdio: ["ignore", "inherit", "inherit"] });
		copyFileSync(tarball, join(stage, packed.filename));
		manifest.dependencies = { ...(manifest.dependencies ?? {}), [pkg.name]: "file:plugins/" + packed.filename };
		writeFileSync(join(stage, "package.json"), JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
		writeFileSync(join(stage, "cordis.patch.yml"), nextPatch, { mode: 0o600 });
		const upgrade = existsSync(target) || existsSync(archive);
		backup = upgrade ? mkdtempSync(join(profileDir, ".dsh-browser-backup-")) : stage;
		if (upgrade) {
			console.log("Rollback directory", backup);
			if (nextPatch === patch && existsSync(patchPath)) copyFileSync(patchPath, join(backup, "cordis.patch.yml"));
		}
		const replace = (src, dest, saved) => {
			const old = lstatSync(dest, { throwIfNoEntry: false });
			if (old && (old.isSymbolicLink() || (dest === target ? !old.isDirectory() : !old.isFile()))) throw Error("Unexpected profile entry " + dest);
			const prior = join(backup, upgrade ? saved : "old-" + saved);
			if (old) renameSync(dest, prior);
			undo.push(() => {
				if (existsSync(dest)) renameSync(dest, src);
				if (old) renameSync(prior, dest);
			});
			renameSync(src, dest);
		};
		replace(join(stage, packed.filename), archive, packed.filename);
		replace(join(stage, "package"), target, "dsh-browser");
		for (const [index, [file, contents]] of locks.entries()) {
			const temp = join(stage, "lock-" + index);
			writeFileSync(temp, contents, { mode: 0o600 });
			replace(temp, join(profileDir, file), file.replaceAll("/", "__"));
		}
		replace(join(stage, "package.json"), manifestPath, "package.json");
		if (nextPatch !== patch) replace(join(stage, "cordis.patch.yml"), patchPath, "cordis.patch.yml");
	} catch (error) {
		const errors = [error];
		for (const restore of undo.reverse()) {
			try { restore(); } catch (err) { errors.push(err); }
		}
		if (errors.length > 1) {
			keepStage = true;
			throw new AggregateError(errors, "Rollback incomplete. Review " + backup + " and " + stage);
		}
		throw error;
	} finally {
		if (!keepStage) rmSync(stage, { recursive: true, force: true });
	}
	console.log(`installed ${pkg.name}@${pkg.version} into ${target}`);
	console.log("Restart DSH to load it.");
} catch (error) {
	console.error(`install-into-dsh: ${error.message}`);
	process.exitCode = 1;
} finally {
	rmSync(work, { recursive: true, force: true });
}
