// Pages the browser has visited, for the remote page's address bar suggestions (as a browser suggests from its
// history). Kept per profile in the runtime folder (owner-only, like the profiles themselves), addresses cleaned as
// everywhere else (sanitizeUrl: no credentials, token-like parameters or fragments), at most MAX entries a profile.

import { readFileSync, writeFileSync } from "node:fs";

const MAX = 1000;
const DAY = 86_400_000;

export class History {
	constructor(path, { log = () => {}, now = () => Date.now(), timers = { setTimeout, clearTimeout } } = {}) {
		this.path = path;
		this.log = log;
		this.now = now;
		this.t = timers;
		this.profiles = new Map(); // profile -> Map(url -> { url, title, visits, at })
		this.timer = 0;
		try {
			const saved = JSON.parse(readFileSync(path, "utf8"));
			for (const [name, list] of Object.entries(saved?.profiles ?? {})) {
				if (!Array.isArray(list)) continue;
				this.profiles.set(name, new Map(list.filter((e) => typeof e?.url === "string").map((e) => [e.url, { url: e.url, title: String(e.title ?? ""), visits: Number(e.visits) || 1, at: Number(e.at) || 0 }])));
			}
		} catch { /* none yet */ }
	}

	entries(profile) {
		if (!this.profiles.has(profile)) this.profiles.set(profile, new Map());
		return this.profiles.get(profile);
	}

	/** A page was opened at `url` (already cleaned). Only web pages count. */
	visit(profile, url, title) {
		if (!/^https?:\/\//i.test(url ?? "") || url.length > 2000) return;
		const map = this.entries(profile);
		const entry = map.get(url) ?? { url, title: "", visits: 0, at: 0 };
		entry.visits++;
		entry.at = this.now();
		if (title) entry.title = String(title).slice(0, 200);
		map.delete(url); map.set(url, entry); // newest last
		if (map.size > MAX) map.delete(map.keys().next().value);
		this.save();
	}

	/** The page at `url` is called `title`. */
	title(profile, url, title) {
		const entry = this.profiles.get(profile)?.get(url);
		if (!entry || !title || entry.title === title) return;
		entry.title = String(title).slice(0, 200);
		this.save();
	}

	clear(profile) {
		if (profile === undefined) this.profiles.clear(); else this.profiles.delete(profile);
		this.save();
	}

	/**
	 * Suggestions for what is typed in the address bar: open tabs first, then visited pages. Every word typed must
	 * be in the address or the title; addresses that start with it rank first, then pages visited often and lately.
	 */
	suggest(profile, query, openTabs = [], limit = 8) {
		const words = String(query ?? "").toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 6);
		if (!words.length) return [];
		const bare = (u) => u.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "");
		const matches = (url, title) => { const hay = bare(url) + " " + String(title ?? "").toLowerCase(); return words.every((w) => hay.includes(w)); };
		const first = words[0];
		const out = [], seen = new Set();
		for (const t of openTabs) {
			if (!/^https?:\/\//i.test(t.url ?? "") || seen.has(t.url) || !matches(t.url, t.title)) continue;
			seen.add(t.url); out.push({ url: t.url, title: t.title ?? "", kind: "tab", tabId: t.tabId });
		}
		const now = this.now();
		const ranked = [...(this.profiles.get(profile)?.values() ?? [])]
			.filter((e) => !seen.has(e.url) && matches(e.url, e.title))
			.map((e) => ({ e, score: (bare(e.url).startsWith(first) ? 100 : 0) + Math.log2(1 + e.visits) * 10 - Math.min(60, (now - e.at) / DAY) }))
			.sort((a, b) => b.score - a.score);
		for (const { e } of ranked) { if (out.length >= limit) break; out.push({ url: e.url, title: e.title, kind: "history" }); }
		return out.slice(0, limit);
	}

	save() {
		if (this.timer) return;
		this.timer = this.t.setTimeout(() => {
			this.timer = 0;
			const profiles = Object.fromEntries([...this.profiles].map(([name, map]) => [name, [...map.values()]]));
			try { writeFileSync(this.path, JSON.stringify({ version: 1, profiles }), { mode: 0o600 }); }
			catch (err) { this.log("could not save the address bar history: " + err.message); }
		}, 2000);
	}
}
