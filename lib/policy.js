// Action classification, approval fingerprints and output redaction.
//
// Actions are classified by what they do, not by what the button says: whether
// the click sends data at all, where to, and which data (passwords, one-time
// codes, payment details, files, personal details). Words are only hints for
// what the structure cannot tell (a script button outside any form, which step
// of a form this is, terms text), and the user can edit every hint list.

import { createHash } from "node:crypto";

/**
 * Word hints, used only where the page's structure cannot tell what an action
 * does. Settings → DSH Browser can extend or replace each list.
 */
export const DEFAULT_HINTS = {
	step: ["next", "continue", "proceed", "save and continue", "save & continue", "save & next", "go on", "forward", "back", "previous", "prev", "siguiente", "continuar", "weiter", "suivant", "avanti", "próximo", "下一步", "继续", "次へ", "다음"],
	irreversible: ["submit", "apply", "send", "confirm", "publish", "post", "book", "reserve", "subscribe", "unsubscribe", "finish", "complete", "authorize", "authorise", "approve", "enroll", "enrol", "register", "claim", "redeem", "accept", "agree", "e-sign", "share", "invite", "report", "cancel order", "cancel subscription", "enviar", "confirmar", "absenden", "senden", "bestätigen", "envoyer", "confirmer", "提交", "确认", "送信"],
	remove: ["remove", "delete", "discard", "erase", "clear", "withdraw", "trash", "yes, remove", "yes, delete", "eliminar", "quitar", "löschen", "entfernen", "supprimer", "retirer", "删除", "移除", "削除"],
	money: ["pay", "payment", "purchase", "buy", "order", "place order", "checkout", "check out", "donate", "transfer", "withdraw", "deposit", "bid", "top up", "pagar", "comprar", "bezahlen", "kaufen", "payer", "acheter", "支付", "购买", "付款", "購入"],
	acceptTerms: ["accept", "agree", "acknowledge", "consent", "i accept", "i agree", "acepto", "aceptar", "akzeptieren", "zustimmen", "accepter", "j'accepte", "同意", "接受"],
	termsText: ["terms", "conditions", "privacy policy", "privacy statement", "privacy notice", "data privacy", "user agreement", "eula", "license agreement", "licence agreement", "términos", "privacidad", "nutzungsbedingungen", "datenschutz", "conditions générales", "confidentialité", "条款", "隐私", "利用規約"],
	searchField: ["q", "query", "search", "keyword", "keywords", "term", "terms", "find", "location", "where", "what", "filter", "sort"],
	profileWide: ["log out", "logout", "sign out", "signout", "switch account", "switch user", "change password", "change email", "delete account", "delete my account", "close account", "forget this device", "forget this browser"],
};

/** Compile hint lists (each list from the user's overrides, else the defaults) into matchers. */
export function compileHints(overrides = {}) {
	const out = {};
	for (const [name, defaults] of Object.entries(DEFAULT_HINTS)) out[name] = matcher(Array.isArray(overrides?.[name]) ? overrides[name] : defaults, name === "step");
	return out;
}

function matcher(words, anchored) {
	const list = [...new Set(words.map((w) => String(w).trim().toLowerCase()).filter(Boolean))].slice(0, 300);
	if (!list.length) return () => false;
	const esc = list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
	const re = new RegExp((anchored ? "^[\\s\\p{P}]*" : "(?:^|[^\\p{L}\\p{N}])") + "(?:" + esc.join("|") + ")(?=$|[^\\p{L}\\p{N}])", "iu");
	// Scripts without spaces between words (Chinese, Japanese): plain containment.
	const cjk = list.filter((w) => /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(w));
	return (text) => { const t = String(text ?? ""); return re.test(t) || (anchored ? cjk.some((w) => t.trim().startsWith(w)) : cjk.some((w) => t.includes(w))); };
}

export const DEFAULT_MATCH = compileHints();
const PROFILE_WIDE_URL = /\/(logout|log-out|signout|sign-out|sessions?\/end|account\/delete)(\/|$|\?)/i;
const SECRET_PARAM = /^(token|access_token|id_token|refresh_token|code|auth|authorization|session|sessionid|sid|sig|signature|key|api_key|apikey|password|pass|pwd|otp|secret|ticket|jwt|state|nonce|x-amz-[a-z-]+|samlresponse|credential)$/i;

const CARD_FIELD = /card.?number|\bcvv\b|\bcvc\b|security.?code|expir/i;

/** What a set of form fields would send. */
export function analyzeFields(fields = []) {
	const visible = fields.filter((f) => !f.hidden && !["submit", "button", "image", "reset"].includes(f.type));
	const isPayment = (f) => /(^|\s)cc-/.test(f.autocomplete || "") || (f.sensitive && CARD_FIELD.test(`${f.name || ""} ${f.label || ""}`));
	const filled = (f) => f.type === "file" ? !!f.files?.length : f.sensitive ? !!f.hasValue : !!f.value;
	const typed = visible.filter((f) => f.type !== "checkbox" && f.type !== "radio" && filled(f));
	return {
		visible: visible.length,
		typed: typed.length,
		payment: visible.some((f) => isPayment(f) && filled(f)),
		credentials: visible.some((f) => f.sensitive && filled(f) && !isPayment(f)),
		passwords: visible.filter((f) => f.type === "password" && filled(f)).length,
		newPassword: visible.some((f) => /new-password/.test(f.autocomplete || "")),
		files: visible.some((f) => f.type === "file" && f.files?.length),
		personal: typed.some((f) => f.type === "email" || f.type === "tel" || /(^|\s)(email|tel|name|given-name|family-name|street-address|address-line\d|postal-code|bday)/.test(f.autocomplete || "")),
	};
}

/** Remove credentials and token-like query/fragment values from a URL for display, logs and checkpoints. */
export function sanitizeUrl(input) {
	if (typeof input !== "string" || input === "") return "";
	let url;
	try { url = new URL(input); } catch { return scrubText(input).slice(0, 300); }
	if (url.username || url.password) { url.username = ""; url.password = ""; }
	for (const key of [...url.searchParams.keys()]) {
		const value = url.searchParams.get(key) ?? "";
		if (SECRET_PARAM.test(key) || looksSecret(value)) url.searchParams.set(key, "[redacted]");
	}
	if (url.hash.length > 1 && (/token|code|session|key|secret|auth/i.test(url.hash) || looksSecret(url.hash.slice(1)))) url.hash = "#[redacted]";
	return url.href.replace(/%5Bredacted%5D/g, "[redacted]");
}

function looksSecret(value) {
	if (value.length >= 24 && /^[A-Za-z0-9_\-.=+/]+$/.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value)) return true;
	return /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(value);
}

/** Scrub obvious bearer tokens, JWTs and URL credentials from free text. */
export function scrubText(text) {
	return String(text ?? "")
		.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(\.[A-Za-z0-9_-]+)?/g, "[redacted-token]")
		.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, "$1 [redacted]")
		.replace(/https?:\/\/[^\s)\]"'<>]+/g, (u) => sanitizeUrl(u));
}

export function originOf(url) {
	try { return new URL(url).origin; } catch { return ""; }
}

export function sha256(value) {
	return createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
}

/** Intents an agent can declare for a click; they never lower a classification the structure contradicts. */
export const INTENTS = ["open", "sign_in", "create_account", "accept_terms", "next_step", "save", "remove", "submit", "pay"];

const ok = (reason) => ({ kind: "interaction", reason });
/** An action covered by one of the user's rules: signIn | signUp | terms | step | submit | money. */
const gated = (category, reason) => ({ kind: category, category, reason });

/**
 * Whether the page (or the form's target) is an OAuth / OpenID / SAML authorization step:
 * a site asking to use the user's account on this provider. Judged by the protocol's own
 * parameters and paths, not by button words.
 */
const AUTH_PATH = /\/(oauth2?|authori[sz]e|authorization|consent|openid|saml2?|sso)(\/|$|\?|[-_.])/i;
// A query parameter, or a key of JSON packed into one (LinkedIn's flow={"redirectUri":...}), encoded or not.
const AUTH_CLIENT = /(?:[?&#]|%22|")(client_?id|app_?id)(?:=|%22|")/i;
const AUTH_FLOW = /(?:[?&#]|%22|")(redirect_?uri|response_?type|scope|code_?challenge|SAMLRequest)(?:=|%22|")/i;
export function authorizationFlow(info) {
	const urls = [info?.frameUrl, info?.form?.action, info?.link?.href].filter((u) => typeof u === "string");
	if (urls.some((u) => AUTH_CLIENT.test(u) && AUTH_FLOW.test(u))) return true;
	if (urls.some((u) => /SAMLRequest=|SAMLResponse=/.test(u))) return true;
	const names = new Set((info?.form?.fields ?? []).map((f) => String(f.name ?? "").toLowerCase()));
	if ((names.has("client_id") || names.has("app_id")) && ["redirect_uri", "response_type", "scope", "state"].some((n) => names.has(n))) return true;
	return urls.some((u) => { try { return AUTH_PATH.test(new URL(u).pathname) && AUTH_FLOW.test(u); } catch { return false; } });
}

/**
 * Classify a click/press/submit on an inspected element by what it sends.
 * Returns { kind, category?, reason }: kind is interaction | file_chooser |
 * profile_wide, or one of the rule categories signIn | signUp | authorize | terms | step |
 * remove | submit | money (then category is the same).
 */
export function classifyActivation(info, { via = "click", intent, hints = DEFAULT_MATCH, names: extraNames = [] } = {}) {
	if (!info) return gated("submit", "the target could not be inspected");
	if (info.disabled) return ok("disabled element");
	if (info.isFileInput) return { kind: "file_chooser", reason: "opens a file chooser; use browser_upload" };
	// Every name the control goes by (its label, its text, the name the agent saw): a word
	// hint holds when any of them matches.
	// Enter in a text field submits through the form's default button, so that button's name counts too.
	const textField = info.tag === "input" && !/^(button|submit|reset|checkbox|radio|file|image|hidden|range|color)$/.test(info.type || "text");
	const implicit = via === "enter" && info.form && textField ? (info.form.submitters?.[0] ?? "") : "";
	const names = [...new Set([info.name, info.text, ...extraNames, implicit].map((n) => String(n ?? "").replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean))];
	const name = names[0] ?? "";
	const any = (match) => names.some((n) => match(n));
	const label = names.join(" ").slice(0, 200);
	if (hints.profileWide(label) || (info.link && PROFILE_WIDE_URL.test(info.link.href))) return { kind: "profile_wide", reason: "may change the signed-in account for every tab using this profile" };
	const pay = intent === "pay" || any(hints.money);
	const hard = any(hints.irreversible) || intent === "submit";
	if (info.link && !info.submitter) {
		if (info.link.download) return ok("download link");
		if (info.link.javascript || !/^https?:/i.test(info.link.href)) return pay ? gated("money", `"${name}" looks like a payment or purchase`) : hard ? gated("submit", `script link "${name}" may do something hard to undo`) : ok("script link");
		return ok("link navigation");
	}
	const form = info.form;
	// Only Enter in a text field submits its form (HTML implicit submission); Enter or Space anywhere else is a key press.
	const submits = !!(info.submitter || (via === "enter" && form && textField));
	if (info.toggle && !submits) return ok("ticks or unticks a checkbox or option");
	const buttonLike = info.tag === "button" || /^(button|menuitem)$/.test(info.role || "") || (info.tag === "input" && /^(button|submit|image|reset)$/.test(info.type || "")) || !!info.hasClickHandler;
	// A script button sends the fields around it, when it looks like it sends anything at all.
	// Empty fields are not data: a script button only "sends" the fields around it when some are filled.
	const around = !submits && buttonLike ? (form ?? info.group) : null;
	const group = around?.fields?.length && analyzeFields(around.fields).typed > 0 && (hard || pay || any(hints.step) || (INTENTS.includes(intent) && intent !== "open")) ? around : null;
	const sending = submits ? form : group;
	const terms = !!info.contextText && hints.termsText(info.contextText) || hints.termsText(label);
	const accepting = any(hints.acceptTerms) || intent === "accept_terms";
	const removing = any(hints.remove) || intent === "remove";
	const authorizing = authorizationFlow(info);
	const consentWhy = "lets another site use your account here (sign-in with this account / OAuth consent)";
	if (!sending) {
		// Nothing the user typed leaves the page: words (or the agent's declared intent) are all there is to go on.
		if (info.consent && buttonLike) return ok("cookie / consent banner choice");
		if (terms && accepting) return gated("terms", "accepts the site's terms of use or privacy statement");
		if (pay && buttonLike) return gated("money", `"${name}" looks like a payment or purchase`);
		if (intent === "open") return ok("opens or shows something (as the agent declared; sends nothing typed)");
		if (authorizing && buttonLike && !removing && (hard || accepting || any(hints.step) || intent === "sign_in" || intent === "accept_terms")) return gated("authorize", consentWhy);
		if (removing && buttonLike) return { ...gated("remove", `removes or deletes something ("${name}")`), probe: true };
		// Only the wording (or the agent's declared intent) suggests risk, and nothing typed leaves the
		// page: the agent's own judgement decides (it asks the user before what they asked to review).
		// Holding back the site's requests here caught its tracking of ordinary clicks (opening links,
		// Apply buttons, dialogs) and asked the user about it again and again.
		return ok(buttonLike ? (hard ? `"${name}" sends nothing typed; left to the agent's judgement` : "page control") : "page element");
	}
	const method = sending === form && submits ? form.method : "script";
	if (method === "dialog") return ok("closes an in-page dialog");
	const d = analyzeFields(sending.fields);
	const target = method !== "script" ? originOf(form.action) : "";
	const crossOrigin = !!target && !!info.origin && target !== info.origin;
	const what = method === "script" ? "the filled fields around this button" : `a ${method.toUpperCase()} form`;
	if (d.payment || pay) return gated("money", d.payment ? "sends payment card details" : `"${name}" looks like a payment or purchase`);
	// Non-submitting controls inside a populated form can open its terms or
	// remove a row. Require both the declared intent and the control's own words.
	if (method === "script" && buttonLike && !hard && !authorizing && !info.link &&
		(!form?.action || originOf(form.action) === info.origin)) {
		if (intent === "accept_terms" && any(hints.termsText)) return gated("terms", "opens or accepts the site's terms or privacy statement");
		if (intent === "remove" && any(hints.remove) && !d.credentials && !d.files) return gated("remove", `removes or deletes something ("${name}")`);
	}
	if (info.consent && buttonLike && !d.typed) return ok("cookie / consent banner choice");
	if (authorizing && !d.typed && !d.files && !removing) return gated("authorize", consentWhy);
	if (method === "get" && !d.credentials && !d.files && !crossOrigin) return ok("GET form (search or filter)");
	const searchy = sending.fields.some((f) => !f.hidden && (f.type === "search" || hints.searchField(`${f.name || ""} ${f.label || ""}`)));
	if (searchy && d.typed <= 2 && !d.credentials && !d.files && !d.personal && !crossOrigin) return ok("search or filter form");
	if (!d.typed && !crossOrigin && accepting && (terms || intent === "accept_terms")) return gated("terms", "accepts the site's terms of use or privacy statement (sends no typed data)");
	if (!d.typed && !d.credentials && removing) return gated("remove", `removes or deletes something ("${name}")`);
	if (d.credentials && !d.files && !crossOrigin) {
		const newAccount = d.newPassword || d.passwords >= 2 || intent === "create_account" || (d.typed > 3 && intent !== "sign_in");
		return newAccount
			? gated("signUp", `creates an account or sets a password (sends ${d.typed} filled field(s) including a password)`)
			: gated("signIn", "signs in (sends a password or one-time code)");
	}
	if (d.credentials) return gated("submit", `sends a password or one-time code to another site (${target})`);
	if (intent === "sign_in" && !d.files && !crossOrigin && d.typed <= 3) return gated("signIn", "signs in, verifies or recovers an account (as the agent declared; a small form)");
	if (intent === "create_account" && !d.files && !crossOrigin) return gated("signUp", "creates an account (as the agent declared)");
	if (!hard && intent === "save") return gated("step", `saves part of the form on the page (as the agent declared)${name ? ` ("${name}")` : ""}`);
	if (!hard && (any(hints.step) || intent === "next_step")) return gated("step", `submits this step of a multi-page form${name ? ` ("${name}")` : ""}`);
	// Nothing the user typed is sent (only the page's own hidden data) and nothing about the
	// control sounds final: moving through the site's flow, like a step.
	if (!hard && !d.typed && !d.files && !crossOrigin) return gated("step", `continues the site's flow and sends nothing typed${name ? ` ("${name}")` : ""}`);
	return gated("submit", `submits ${what}${crossOrigin ? " to another site" : ""}${d.files ? " with files" : ""}${name ? ` ("${name}")` : ""}`);
}

/** Classify a JavaScript dialog answer. */
export function classifyDialog(dialog, accept, hints = DEFAULT_MATCH) {
	if (!dialog) return ok("no dialog");
	if (!accept) return ok("dismiss dialog");
	if (dialog.type === "beforeunload") return ok("leave the page (unsaved form data is lost)");
	if (dialog.type === "confirm") return hints.money(dialog.message) ? gated("money", `confirms a payment: "${dialog.message.slice(0, 160)}"`) : gated("submit", `confirms: "${dialog.message.slice(0, 160)}"`);
	return ok("acknowledge dialog");
}

/** Classify a direct navigation request. */
export function classifyNavigation(url) {
	let parsed;
	try { parsed = new URL(url); } catch { return { kind: "blocked", reason: "not a valid absolute URL" }; }
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:" && url !== "about:blank") return { kind: "blocked", reason: `${parsed.protocol} URLs are not allowed` };
	if (PROFILE_WIDE_URL.test(parsed.pathname)) return { kind: "profile_wide", reason: "looks like a sign-out or account change URL" };
	return { kind: "interaction", reason: "navigation" };
}

/**
 * Fingerprint the parts of a consequential action that approval covers: where
 * the data goes, which control, and the field contents (secrets by hash only).
 */
export function actionFingerprint(info, extra = {}) {
	const form = info?.form ?? info?.group;
	const material = {
		origin: info?.origin ?? "",
		frame: stripQuery(info?.frameUrl ?? ""),
		control: [info?.tag, info?.type, info?.role, info?.name || info?.accessibleName || info?.text].join("|"),
		field: info?.field ? [info.field.name, info.field.valueHash ?? info.field.value, info.field.checked] : undefined,
		row: extra.kind === "remove" || extra.kind === "step" ? info?.rowKey : undefined,
		link: info?.link ? stripQuery(info.link.href) : "",
		form: form ? {
			action: form.action, method: form.method,
			fields: form.fields.map((f) => [f.name, f.type, f.value ?? f.valueHash ?? "", f.checked ?? "", (f.files ?? []).map((x) => x.name + ":" + x.size).join(",")]),
		} : null,
		...extra,
	};
	return sha256(material);
}

function stripQuery(url) {
	try { const u = new URL(url); return u.origin + u.pathname; } catch { return ""; }
}

/**
 * A URL as people read it on a card: site and path, without the query string or
 * fragment (long, unbreakable and often tracking or session data), shortened.
 */
export function displayUrl(input, max = 90) {
	let u;
	try { u = new URL(input); } catch { return sanitizeUrl(input).slice(0, max); }
	const path = u.pathname === "/" ? "" : decodeURIComponentSafe(u.pathname);
	let out = u.host + path;
	if (out.length > max) out = out.slice(0, max - 1) + "…";
	return out + (u.search || u.hash ? " (+ parameters)" : "");
}

function decodeURIComponentSafe(s) {
	try { return decodeURIComponent(s); } catch { return s; }
}

/** A human-readable summary shown in approval prompts. Never includes secret values. */
export function describeForApproval(info, classification, { pageUrl, pageTitle, workflow, attempt, extra } = {}) {
	const lines = [];
	lines.push(`Action: ${classification.reason}`);
	lines.push(`Page: ${pageTitle ? pageTitle.slice(0, 120) + " — " : ""}${displayUrl(pageUrl)}`);
	if (info?.form) {
		lines.push(`Sends to: ${info.form.method.toUpperCase()} ${displayUrl(info.form.action)}`);
		const fields = info.form.fields.filter((f) => !f.hidden && f.type !== "submit" && f.type !== "button");
		const shown = fields.slice(0, 14).map((f) => {
			const label = (f.label || f.name || f.type).slice(0, 40);
			if (f.sensitive) return `${label}: ${f.hasValue ? "•••• (hidden)" : "(empty)"}`;
			if (f.type === "file") return `${label}: ${f.files?.length ? f.files.map((x) => x.name).join(", ") : "(no file)"}`;
			if (f.type === "checkbox" || f.type === "radio") return `${label}: ${f.checked ? "checked" : "unchecked"}`;
			return `${label}: ${f.value ? JSON.stringify(f.value.slice(0, 60)) : "(empty)"}`;
		});
		lines.push("Fields: " + (shown.join("; ") || "(none)") + (fields.length > 14 ? `; +${fields.length - 14} more` : ""));
		const hidden = info.form.fields.filter((f) => f.hidden).length;
		if (hidden) lines.push(`Hidden fields: ${hidden}`);
	} else if (info?.group?.fields?.length) {
		const fields = info.group.fields.filter((f) => !f.hidden && f.type !== "submit" && f.type !== "button");
		lines.push("Fields around the button: " + fields.slice(0, 14).map((f) => `${(f.label || f.name || f.type).slice(0, 40)}: ${f.sensitive ? (f.hasValue ? "•••• (hidden)" : "(empty)") : f.type === "checkbox" || f.type === "radio" ? (f.checked ? "checked" : "unchecked") : f.value ? JSON.stringify(String(f.value).slice(0, 60)) : "(empty)"}`).join("; "));
	} else if (info?.link) {
		lines.push(`Link: ${displayUrl(info.link.href)}`);
	}
	if (info && info.frameUrl && !info.topFrame) lines.push(`Inside frame: ${displayUrl(info.frameUrl)}`);
	if (workflow) lines.push(`Workflow: ${workflow.name} (${workflow.id})${attempt ? `, submission attempt ${attempt}` : ""}`);
	if (extra) lines.push(extra);
	return scrubText(lines.join("\n"));
}

/** The site a page belongs to: its registrable domain (career10.successfactors.com → successfactors.com). */
export function siteOf(url) {
	let host;
	try { host = new URL(url).hostname.toLowerCase(); } catch { return ""; }
	if (/^[0-9.]+$/.test(host) || host === "localhost") return host;
	const parts = host.replace(/^www\./, "").split(".");
	const n = parts.length >= 3 && parts.at(-1).length === 2 && /^(com|co|net|org|gov|edu|ac|or|ne|go)$/.test(parts.at(-2)) ? 3 : 2;
	return parts.slice(-n).join(".");
}
