// Choosing what an agent asked for among what a page offers: dropdown options by
// their text, and dates in a field's own format or a calendar's month and day.

const norm = (t) => String(t ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * The option a wanted text means: an exact match (ignoring case and spacing), else the one option
 * starting with it, else the one containing it. Several partial matches are not guessed between:
 * { ambiguous: [...] }. null when none matches.
 */
export function pickOption(labels, want) {
	const w = norm(want);
	const exact = labels.find((l) => norm(l) === w);
	if (exact !== undefined) return exact;
	for (const test of [(l) => norm(l).startsWith(w), (l) => norm(l).includes(w)]) {
		const found = [...new Set(labels.filter(test))];
		if (found.length === 1) return found[0];
		if (found.length > 1) return { ambiguous: found, want };
	}
	return null;
}

export const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";

/** 0-11 for a month name or its abbreviation, else -1. */
export function monthOf(word) {
	const w = norm(word).replace(/\.$/, "");
	if (w.length < 3) return -1;
	return MONTHS.findIndex((m) => m.startsWith(w.slice(0, 3)) && m.startsWith(w));
}

/** "2003-08-06" → { y: 2003, m: 7, d: 6 }; "2003-08" → { y: 2003, m: 7, d: null }; else null. */
export function parseTarget(value) {
	const m = /^\s*(\d{4})-(\d{1,2})(?:-(\d{1,2}))?\s*$/.exec(String(value ?? ""));
	if (!m) return null;
	const y = Number(m[1]), mo = Number(m[2]) - 1, d = m[3] ? Number(m[3]) : null;
	if (mo < 0 || mo > 11 || (d !== null && (d < 1 || d > new Date(Date.UTC(y, mo + 1, 0)).getUTCDate()))) return null;
	return { y, m: mo, d };
}

/** A date format spelled with d / m / y letters ("DD/MM/YYYY", "MMM D, YYYY") as tokens, or null. */
export function parseFormat(text) {
	const s = String(text ?? "").trim();
	if (!/^[dmy]+(?:[^a-z0-9]+[dmy]+){1,2}$/i.test(s)) return null;
	const tokens = s.match(/[dmy]+|[^dmy]+/gi).map((t) => /^[dmy]+$/i.test(t) ? t.toLowerCase() : t);
	const kinds = tokens.filter((t) => /^[dmy]+$/.test(t)).map((t) => t[0]);
	if (!kinds.includes("y") || !kinds.includes("m") || new Set(kinds).size !== kinds.length) return null;
	if (tokens.some((t) => /^(y{1}|y{3}|y{5,}|m{5,}|d{3,})$/.test(t))) return null;
	return tokens;
}

/** The format a text field shows dates in, from its own hints: a placeholder, a format attribute, or one written in its label. */
export function formatFromHints({ placeholder, format, label } = {}) {
	for (const hint of [format, placeholder]) {
		const tokens = parseFormat(hint);
		if (tokens) return tokens;
	}
	for (const hint of [placeholder, label]) {
		for (const m of String(hint ?? "").matchAll(/\b[dmy]{1,4}(?:[^a-z0-9\s]\s?|\s)[dmy]{1,4}(?:(?:[^a-z0-9\s]\s?|\s)[dmy]{1,4})?\b/gi)) {
			const tokens = parseFormat(m[0]);
			if (tokens) return tokens;
		}
	}
	return null;
}

const pad = (n, w) => String(n).padStart(w, "0");
const title = (s) => s[0].toUpperCase() + s.slice(1);

/** A date in a field's format; null when the format needs a day the date does not have. */
export function formatDate(tokens, { y, m, d }) {
	let out = "";
	for (const t of tokens) {
		if (t[0] === "y") out += t.length === 2 ? pad(y % 100, 2) : String(y);
		else if (t[0] === "m") out += t.length === 4 ? title(MONTHS[m]) : t.length === 3 ? title(MONTHS[m].slice(0, 3)) : t.length === 2 ? pad(m + 1, 2) : String(m + 1);
		else if (t[0] === "d") { if (d === null) return null; out += t.length === 2 ? pad(d, 2) : String(d); }
		else out += t;
	}
	return out;
}

/** Whether what a field now shows is the date (read in its format, or as any common spelling of that date). */
export function showsDate(text, tokens, target) {
	const s = norm(text);
	if (!s) return false;
	if (tokens && norm(formatDate(tokens, target)) === s) return true;
	const got = readDate(s, tokens);
	return !!got && got.y === target.y && got.m === target.m && (target.d === null || got.d === target.d);
}

/** A date written out in text: "6 August 2003", "Wednesday, August 6, 2003", "2003-08-06", or numbers in a known format. */
export function readDate(text, tokens) {
	const s = norm(text);
	let m = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(s);
	if (m) return { y: +m[1], m: +m[2] - 1, d: +m[3] };
	m = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`).exec(s);
	if (m) return { y: +m[3], m: monthOf(m[1]), d: +m[2] };
	m = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s-]+${MONTH}[,\\s-]+(\\d{4})\\b`).exec(s);
	if (m) return { y: +m[3], m: monthOf(m[2]), d: +m[1] };
	if (tokens) {
		const fields = tokens.filter((t) => /^[dmy]+$/.test(t));
		const parts = s.split(/[^a-z0-9]+/).filter(Boolean);
		if (parts.length === fields.length) {
			const out = { y: NaN, m: NaN, d: null };
			fields.forEach((f, i) => {
				const p = parts[i];
				if (f[0] === "y") out.y = p.length === 2 ? 2000 + Number(p) : Number(p);
				else if (f[0] === "m") out.m = /^\d+$/.test(p) ? Number(p) - 1 : monthOf(p);
				else out.d = Number(p);
			});
			if (Number.isFinite(out.y) && out.m >= 0) return out;
		}
	}
	return null;
}

/** A calendar heading naming a month and year ("August 2003", "Aug, 2003"): { m, y }, else null. */
export function readMonthHeading(text) {
	const m = new RegExp(`^\\s*${MONTH},?\\s+(\\d{4})\\s*$`, "i").exec(String(text ?? ""));
	return m ? { m: monthOf(m[1]), y: Number(m[2]) } : null;
}

/** The text of a written-out date as a full date, when a calendar names its days that way. */
export function readDayName(text) {
	const s = norm(text);
	if (!/\d{4}/.test(s)) return null;
	const got = readDate(s);
	return got && got.d ? got : null;
}
