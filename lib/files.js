// Upload path authorization and runtime directory housekeeping.
//
// A workspace filesystem permission is not a disclosure grant: these checks
// only decide which files are *eligible*; disclosing one to a site still needs
// a per-site approval bound to the file's SHA-256.

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readdir, realpath, rm, stat, chmod } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { BrowserError } from "./backend.js";

export const SECRET_FILE = /(^|[\\/])(\.ssh|\.gnupg|\.aws|\.kube|\.docker|\.password-store|\.mozilla|\.config[\\/](google-chrome|chromium|BraveSoftware))([\\/]|$)|(^|[\\/])(id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.env(\..*)?|\.netrc|\.npmrc|\.pypirc|credentials?(\.[a-z0-9]+)?|passwords?(\.[a-z0-9]+)?|.*\.(pem|key|p12|pfx|kdbx|keychain|gpg|asc))$/i;

export function within(child, parent) {
	const rel = relative(parent, child);
	return rel === "" || (!!rel && !rel.startsWith("..") && !isAbsolute(rel));
}

export async function fileSha256(path) {
	const hash = createHash("sha256");
	await new Promise((ok, fail) => createReadStream(path).on("data", (d) => hash.update(d)).on("end", ok).on("error", fail));
	return hash.digest("hex");
}

/**
 * Resolve an upload candidate. Rejects paths outside the workspace and the
 * configured upload roots, secrets-looking files, the DSH home, special files
 * and oversize files.
 */
export async function resolveUpload(requested, { workspace, roots = [], dshHome, maxBytes }) {
	if (typeof requested !== "string" || !requested.trim()) throw new BrowserError("BAD_ARGS", "path is required.");
	if (!workspace && !isAbsolute(requested)) throw new BrowserError("BAD_ARGS", "Use an absolute path; no workspace is known for this session.");
	const candidate = isAbsolute(requested) ? requested : resolve(workspace, requested);
	let real;
	try { real = await realpath(candidate); } catch { throw new BrowserError("FILE_NOT_FOUND", `No such file: ${basename(candidate)}`); }
	const info = await stat(real);
	if (!info.isFile()) throw new BrowserError("FILE_REJECTED", "Only regular files can be uploaded.");
	if (info.size > maxBytes) throw new BrowserError("FILE_REJECTED", `The file is ${info.size} bytes, above the ${maxBytes}-byte upload limit.`);
	const allowed = [];
	for (const root of [workspace, ...roots].filter(Boolean)) {
		try { allowed.push(await realpath(root)); } catch { /* missing root */ }
	}
	if (!allowed.some((root) => within(real, root))) throw new BrowserError("FILE_REJECTED", "The file is outside the session workspace and the configured upload folders.");
	if (dshHome) {
		let home = dshHome;
		try { home = await realpath(dshHome); } catch { /* missing */ }
		if (within(real, home)) throw new BrowserError("FILE_REJECTED", "Files inside the DSH home directory cannot be uploaded.");
	}
	if (SECRET_FILE.test(real) || within(real, join(homedir(), ".ssh"))) throw new BrowserError("FILE_REJECTED", "This looks like a credential or key file; it cannot be uploaded.");
	const link = await lstat(candidate).catch(() => null);
	return { path: real, name: basename(real), size: info.size, mtimeMs: info.mtimeMs, symlinked: !!link?.isSymbolicLink(), sha256: await fileSha256(real) };
}

export async function ensurePrivateDir(dir) {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await chmod(dir, 0o700).catch(() => {});
	return dir;
}

/** Keep the newest `keep` files of a directory. */
export async function pruneNewest(dir, keep) {
	let names;
	try { names = await readdir(dir); } catch { return 0; }
	const entries = await Promise.all(names.map(async (n) => ({ n, s: await stat(join(dir, n)).catch(() => null) })));
	const files = entries.filter((e) => e.s?.isFile()).sort((a, b) => b.s.mtimeMs - a.s.mtimeMs);
	let removed = 0;
	for (const e of files.slice(keep)) { await rm(join(dir, e.n), { force: true }); removed++; }
	return removed;
}

/** Remove entries older than `days` below dir (one level of subdirectories). */
export async function pruneOlder(dir, days) {
	const cutoff = Date.now() - days * 86400_000;
	let names;
	try { names = await readdir(dir); } catch { return 0; }
	let removed = 0;
	for (const n of names) {
		const p = join(dir, n);
		const s = await stat(p).catch(() => null);
		if (s && s.mtimeMs < cutoff) { await rm(p, { recursive: true, force: true }); removed++; }
	}
	return removed;
}

export function sessionDirName(sessionId) {
	return createHash("sha256").update(String(sessionId)).digest("hex").slice(0, 16);
}

export { sep };
