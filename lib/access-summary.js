import { isVerification } from "./access.js";

// Aggregate only. A weak key gives each live tab one set of flags for its
// current document. No URL, time of visit or browsing history is retained.
export class AccessSummary {
	counts = {
		documents: 0, clear: 0, checks: 0, cloudflare: 0, interactive: 0,
		rateLimited: 0, denied: 0, authentication: 0, unavailable: 0,
		waitMs: 0, clearedDuringWait: 0, requests: 0, staleRequests: 0, heldRetries: 0,
	};
	#pages = new WeakMap();

	commit(tab, response, access) {
		this.#pages.delete(tab);
		if (!response) return;
		this.counts.documents++;
		if (response.challenge) this.counts.cloudflare++;
		this.#pages.set(tab, { ok: response.status >= 200 && response.status < 300, seen: new Set() });
		if (access) this.observe(tab, access);
	}

	observe(tab, access) {
		const page = this.#pages.get(tab);
		if (!page) return;
		const once = key => {
			if (page.seen.has(key)) return;
			page.seen.add(key);
			this.counts[key]++;
		};
		if (!access) {
			if (page.ok) once("clear");
		} else if (isVerification(access.kind)) {
			once("checks");
			if (access.kind === "verification_required") once("interactive");
		} else if (access.kind === "rate_limited") once("rateLimited");
		else if (access.kind === "access_denied") once("denied");
		else if (access.kind === "authentication_required") once("authentication");
		else if (access.kind === "service_unavailable") once("unavailable");
	}
}
