import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

const owned = stat => typeof process.getuid === "function" && stat.uid === process.getuid() && !(stat.mode & 0o022);

export function workspaceNames({ key, label }) {
	const slug = (label.split("/").filter(Boolean).pop() || "workspace").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
	const hash = createHash("sha256").update(key).digest("hex");
	return { current: "ws-" + slug.slice(0, 10) + "-" + hash.slice(0, 18), legacy: "ws-" + slug.slice(0, 14) + "-" + hash.slice(0, 6) };
}

// A short hash alone cannot establish ownership. Reuse only exact,
// untruncated labels and a complete local profile. Never move Chrome data.
function belongsTo(profiles, name, label) {
	try {
		const dir = join(profiles, name);
		for (const path of [profiles, dir, join(dir, "user-data")]) {
			const stat = lstatSync(path);
			if (!owned(stat) || !stat.isDirectory()) return false;
		}
		const path = join(dir, "profile.json");
		const stat = lstatSync(path);
		if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || stat.size > 8192) return false;
		const meta = JSON.parse(readFileSync(path, "utf8"));
		if (meta.name !== name) return false;
		return meta.workspace === undefined ? label.length + 10 < 80 && meta.label === "Workspace " + label : meta.workspace === label;
	} catch { return false; /* Missing or uncertain ownership starts a separate profile. */ }
}

/**
 * The profile every conversation of a workspace uses. Its name comes from DSH's
 * folder for the workspace's sessions. A conversation without a stored session
 * yet has no such folder, so a profile recorded for the same directory wins
 * over a new name. An older 0.62 profile is reused when allowed.
 */
export function workspaceProfile(root, ws, reuse = true) {
	let { current, legacy } = workspaceNames(ws);
	if (!ws.label.startsWith("/")) return current;
	const profiles = join(root, "profiles");
	// DSH can map different paths to the same sessions folder. A matching
	// hash of that folder alone cannot grant access to a signed-in profile.
	const alternate = workspaceNames({ ...ws, key: ws.label }).current;
	for (const name of [current, alternate]) {
		try { lstatSync(join(profiles, name)); }
		catch (error) {
			if (error.code !== "ENOENT") throw new Error("Cannot check the workspace browser profile.");
			current = name;
			break;
		}
		if (belongsTo(profiles, name, ws.label)) return name;
		if (name === alternate) {
			throw new Error("Workspace browser profile ownership could not be verified. Check its metadata and permissions.");
		}
	}
	try {
		const names = readdirSync(profiles).sort();
		const same = names.find(name => /^ws-[a-z0-9-]{1,10}-[a-f0-9]{18}$/.test(name) && belongsTo(profiles, name, ws.label));
		if (same) return same;
		if (!reuse) return current;
		if (belongsTo(profiles, legacy, ws.label)) return legacy;
		// The older name also comes from that folder, so a new conversation finds it by its directory.
		return names.find(name => /^ws-[a-z0-9-]{1,14}-[a-f0-9]{6}$/.test(name) && belongsTo(profiles, name, ws.label)) ?? current;
	} catch { return current; /* no profiles folder yet */ }
}

export function credentialPath(setting) {
	const relative = setting?.trim() || ".dsh-browser/credentials.md";
	// Keep every supported basename covered by the browser upload denylist.
	if (!/^(?:[a-zA-Z0-9_.-]+\/)*credentials\.(?:md|txt|json)$/i.test(relative)
		|| relative.split("/").some(part => part === "." || part === ".." || part.toLowerCase() === ".git")) return null;
	return relative;
}

export function trustedWorkspace(stat, trustGroup = false) {
	return stat.isDirectory() && typeof process.getuid === "function" && stat.uid === process.getuid()
		&& !(stat.mode & 0o002) && (!(stat.mode & 0o020) || (trustGroup === true && process.getgroups().includes(stat.gid)));
}

export function privateLoginFile(workspace, setting, trustGroup = false) {
	const relative = credentialPath(setting);
	if (!relative || !workspace) return null;
	try {
		let dir = workspace;
		const root = lstatSync(workspace);
		if (!trustedWorkspace(root, trustGroup) || ((root.mode & 0o020) && !relative.includes("/"))) return null;
		for (const part of relative.split("/").slice(0, -1)) {
			dir = join(dir, part);
			const stat = lstatSync(dir);
			if (!stat.isDirectory() || !owned(stat)) return null;
		}
		const file = join(workspace, relative);
		const info = lstatSync(file);
		if (owned(info) && info.isFile() && info.nlink === 1 && !(info.mode & 0o077)) return file;
	} catch { /* No hint until the user has prepared a private file. */ }
	return null;
}
