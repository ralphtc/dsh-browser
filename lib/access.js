// Document-level evidence only. Never keep arbitrary response headers, page
// text or challenge tokens in the tab's access state.
export function documentAccess(status, headers, now = Date.now()) {
	const out = { status, challenge: headers["cf-mitigated"]?.toLowerCase() === "challenge" };
	const retry = headers["retry-after"]?.trim();
	if (retry && (status === 429 || status === 503)) {
		const at = /^\d{1,9}$/.test(retry) ? now + Number(retry) * 1000
			: /^[A-Za-z]{3}, .{20,32} GMT$/.test(retry) ? Date.parse(retry) : NaN;
		if (Number.isFinite(at) && at > now) out.retryAt = at;
	}
	return out;
}

const clean = value => (value ?? "").trim().replace(/\s+/g, " ").replace(/[.!…]+$/, "").toLowerCase();
export function isVerification(kind) {
	return kind === "verification_pending" || kind === "verification_required";
}

export function requestsHuman(heading) {
	return /^(?:verify (?:that )?you(?:'re| are) (?:a )?human|are you (?:a )?(?:human|robot)\?|(?:please )?confirm (?:that )?you(?: are|'re) (?:not a robot|human))$/.test(clean(heading));
}

export function classifyAccess(response, title, heading, hasControl = false) {
	const { status, challenge, retryAt } = response ?? {};
	const t = clean(title), h = clean(heading);
	// A mention, a generic loading screen or an embedded widget is weak
	// evidence. Require a verification title AND a corroborating heading.
	const check = value => requestsHuman(value) || /^(checking your browser|security verification|human verification)$/.test(value);
	const waiting = /^(just a moment|please wait|security check|attention required!? \| cloudflare)$/;
	let kind;
	if (status === 429) kind = "rate_limited";
	else if (challenge || ((check(t) || waiting.test(t)) && check(h))) {
		// The response marker covers *all* verification pages, including
		// automatic checks. A generic progress heading is not a user task.
		kind = hasControl && requestsHuman(h) ? "verification_required" : "verification_pending";
	}
	else if (status === 401 || status === 407) kind = "authentication_required";
	else if (status >= 500) kind = "service_unavailable";
	else if (status === 403 || status === 451 || (t === "access denied" && h === t)) kind = "access_denied";
	else return null;
	return { kind, status, retryAt };
}

export function accessNotice(tab, canTakeOver, now = Date.now()) {
	const { kind, status, retryAt } = tab.access;
	const prefix = "Tab " + tab.tabId + " [" + kind + (status ? ", HTTP " + status : "") + "] ";
	const wait = retryAt > now ? " Wait at least " + Math.ceil((retryAt - now) / 1000) + "s before retrying." : "";
	if (tab.takeoverRequest) return prefix + "Help requested. Leave this tab alone until browser_wait for=human_return, then observe again.";
	if (kind === "verification_pending") {
		if (tab.access.handled) return prefix + "The check is still pending after handoff. Report it as unresolved.";
		return prefix + "The site is still checking this page. No human step confirmed. Leave the tab intact and continue other work. Observe later if needed.";
	}
	if (kind === "verification_required" || kind === "authentication_required") {
		const why = kind === "verification_required" ? "Human verification" : "Sign-in";
		if (tab.access.handled) return prefix + why + " still required after handoff. Stop here and report the unresolved step.";
		return prefix + why + " required. Leave this page intact." + (canTakeOver
			? " If essential, request browser_takeover once, then observe after the user returns control."
			: " No viewer available. Report the step to the user.") + " Never request codes or passwords in chat.";
	}
	if (kind === "rate_limited") return prefix + "Rate limit. Pause requests to this site." + wait;
	if (kind === "service_unavailable") return prefix + "Service error. Defer this page." + wait;
	return prefix + "Access denied. Stop retries and report this source as inaccessible.";
}
