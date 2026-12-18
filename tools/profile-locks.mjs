// Rehearse an existing DSH bundle upgrade in a disposable pnpm workspace.
// Let pnpm generate both locks. Never run a package manager in the live profile.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { basename, join } from "node:path";

const lock = "pnpm-lock.yaml";
const inner = "node_modules/.pnpm/lock.yaml";
const metadata = "node_modules/.modules.yaml";
const map = "node_modules/.package-map.json";
const read = (dir, file) => readFileSync(join(dir, file), "utf8");
const json = (dir, file) => JSON.parse(read(dir, file));
const digest = file => "sha512-" + createHash("sha512").update(readFileSync(file)).digest("base64");
const workspace = "packages:\n  - .\n\nnodeLinker: hoisted\nautoInstallPeers: false\nstoreDir: ../../cache/plugin-package-store\n";

function requireLayout(valid, reason) {
	if (!valid) throw Error(reason + ". Use Plugins → Add plugin in DSH for this profile.");
}

export function prepareLocks({ profile, work, manifest, tarball }) {
	const present = name => existsSync(join(profile, name));
	requireLayout(!["package-lock.json", "yarn.lock", "bun.lock", "bun.lockb", "npm-shrinkwrap.json"].some(present), "Another package manager owns the profile");
	if (![lock, inner, metadata, map, "node_modules/.pnpm"].some(present)) return [];
	requireLayout([lock, inner, metadata, map, "pnpm-workspace.yaml"].every(present), "Incomplete pnpm profile");
	const spec = manifest.dependencies?.["dsh-browser"];
	requireLayout(/^file:plugins\/dsh-browser-[\w.-]+\.tgz$/.test(spec), "Expected an existing local Browser bundle");
	requireLayout(!["optionalDependencies", "devDependencies", "overrides", "pnpm"].some(field => Object.keys(manifest[field] ?? {}).length), "Custom dependency settings");
	const original = read(profile, lock);
	requireLayout(original === read(profile, inner), "The existing pnpm locks disagree");
	requireLayout(read(profile, "pnpm-workspace.yaml").replace(/\r/g, "").trim() === workspace.trim(), "Custom pnpm workspace");
	const meta = json(profile, metadata);
	requireLayout(meta.nodeLinker === "hoisted" && /^pnpm@11\.\d+\.\d+$/.test(meta.packageManager), "Unsupported pnpm layout");
	const cwd = join(work, "profiles", "web");
	mkdirSync(join(cwd, "plugins"), { recursive: true });
	const deps = { ...manifest.dependencies };
	for (const [name, ref] of Object.entries(deps)) {
		requireLayout(/^file:plugins\/[\w.-]+\.tgz$/.test(ref), "Expected self-contained local archives");
		const file = ref.slice(5);
		const src = join(profile, file);
		requireLayout(lstatSync(src).isFile() && original.includes(digest(src)), "Missing or changed local plugin archive");
		if (name !== "dsh-browser") copyFileSync(src, join(cwd, file));
	}
	const next = "file:plugins/" + basename(tarball);
	requireLayout(next !== spec || digest(tarball) === digest(join(profile, spec.slice(5))), "Archive changed without a new version");
	copyFileSync(tarball, join(cwd, next.slice(5)));
	deps["dsh-browser"] = next;
	writeFileSync(join(cwd, "package.json"), JSON.stringify({ name: manifest.name, private: true, dependencies: deps }));
	writeFileSync(join(cwd, "pnpm-workspace.yaml"), workspace);
	writeFileSync(join(cwd, lock), original);
	// Use a trusted executable on PATH or an explicit pnpm.cjs, never a
	// command supplied by the profile being upgraded.
	const cli = process.env.DSH_BROWSER_PNPM;
	const run = args => execFileSync(cli ? process.execPath : "pnpm", cli ? [cli, ...args] : args, {
		cwd, encoding: "utf8", timeout: 90000,
		env: { ...process.env, CI: "true", COREPACK_ENABLE_NETWORK: "0", npm_config_offline: "true" },
	});
	requireLayout("pnpm@" + run(["--version"]).trim() === meta.packageManager, "Use " + meta.packageManager + " to match the profile");
	const args = ["install", "--offline", "--ignore-scripts", "--ignore-pnpmfile"];
	run([...args, "--no-frozen-lockfile"]);
	run([...args, "--frozen-lockfile"]);
	const updated = read(cwd, lock);
	requireLayout(updated === read(cwd, inner) && updated.includes(digest(tarball)), "Invalid staged lockfile");
	// The standard profile only contains local, fully bundled packages.
	// Refuse unrelated resolution changes, including changes to a peer.
	const withoutBrowser = text => text.replace(/^      dsh-browser:\n(?:        .+\n)+/gm, "")
		.replace(/^  dsh-browser@file:plugins\/[^\n]+\n(?:    .+\n)*/gm, "");
	requireLayout(withoutBrowser(updated) === withoutBrowser(original), "Upgrade changes unrelated resolutions");
	const oldKey = "dsh-browser@" + spec;
	const newKey = "dsh-browser@" + next;
	const locations = meta.hoistedLocations;
	requireLayout(Object.hasOwn(locations, oldKey), "Missing Browser hoist entry");
	meta.hoistedLocations = Object.fromEntries(Object.entries(locations).map(([key, value]) =>
		[key === oldKey ? newKey : key, value]));
	requireLayout(isDeepStrictEqual(meta.hoistedLocations, json(cwd, metadata).hoistedLocations)
		&& isDeepStrictEqual(json(profile, map), json(cwd, map)), "Upgrade changes other package locations");
	// Keep the profile's store paths and unrelated settings intact.
	return [[lock, updated], [inner, updated], [metadata, JSON.stringify(meta, null, 2)]];
}
