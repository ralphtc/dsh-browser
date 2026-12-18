import { lstatSync, readFileSync } from "node:fs";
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
export function workspaceProfile(root, ws, reuse = true) {
	const { current, legacy } = workspaceNames(ws);
	if (!reuse || !ws.label.startsWith("/") || ws.label.length + 10 >= 80) return current;
	const profiles = join(root, "profiles");
	try { lstatSync(join(profiles, current)); return current; }
	catch (error) { if (error.code !== "ENOENT") return current; }
	try {
		const dir = join(profiles, legacy);
		for (const path of [profiles, dir, join(dir, "user-data")]) {
			const stat = lstatSync(path);
			if (!owned(stat) || !stat.isDirectory()) return current;
		}
		const path = join(dir, "profile.json");
		const stat = lstatSync(path);
		if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || stat.size > 4096) return current;
		const meta = JSON.parse(readFileSync(path, "utf8"));
		if (meta.name === legacy && meta.label === "Workspace " + ws.label) return legacy;
	} catch { /* Missing or uncertain ownership starts a separate profile. */ }
	return current;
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
