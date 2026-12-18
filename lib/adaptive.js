// Structural signals only. Nothing here executes a browser action.
import { walk } from "./mcp-parse.js";
import { sha256 } from "./policy.js";

const fields = new Set(["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider", "radio", "switch", "checkbox"]);
export function pageKind(tree) {
	const counts = Object.create(null);
	let prose = 0;
	for (const n of walk(tree)) {
		counts[n.role] = (counts[n.role] || 0) + 1;
		if (n.role === "textbox" || n.role === "combobox") {
			if (n.attrs.expanded) return "options";
		}
		if (fields.has(n.role)) counts.fields = (counts.fields || 0) + 1;
		if (["paragraph", "text"].includes(n.role)) prose += (n.value || n.name || "").length;
	}
	if (counts.menu || (counts.listbox && counts.option)) return "options";
	if (counts.dialog || counts.alertdialog) return "dialog";
	if (counts.form || counts.fields >= 3) return "form";
	if (counts.table || counts.grid || counts.row >= 3) return "table";
	if (counts.link >= 5 && (counts.listitem >= 3 || counts.article >= 3 || counts.heading >= 3)) return "results";
	if (counts.article || prose > 900 || counts.paragraph >= 6) return "article";
	if (counts.region >= 2 || counts.tab || counts.meter) return "dashboard";
	return "interactive";
}

export function prioritize(lines, nodes, controls, { kind, previous, invalid, changed }) {
	const rank = (line) => {
		const ref = /^- (\S+) /.exec(line)?.[1], n = nodes.get(ref);
		if (!n) return 0;
		const c = controls[ref];
		if (c?.shown) return -1;
		let score = 0;
		if (kind === "options" && /^(option|menuitem|treeitem|searchbox)/.test(n.role)) score += 24;
		if (kind === "dialog" && n.inDialog) score += 24;
		if (kind === "form" && fields.has(n.role)) score += 4;
		if (kind === "results" && n.role === "link") score += 4;
		if (kind === "table" && n.role === "columnheader") score += 4;
		if (kind === "dashboard" && /^(tab|button|switch)$/.test(n.role)) score += 4;
		if (invalid && c?.invalid) score += 16;
		if (changed && previous && previous.get(ref) !== n.signature) score += 8;
		return score;
	};
	return lines.map(line => ({ line, score: rank(line) })).sort((a,b) => b.score - a.score).map(x => x.line);
}

export function signature(n, c) {
	return sha256([n.role, n.name, n.attrs, c?.invalid, c?.disabled, c?.sensitive ? null : c?.shows ?? n.value]);
}

// Binary positioning is a hint only. Always inspect the newly drawn choices.
// On inconsistent ordering, a repeated window or a missing target, scan from the top.
export class ListSearch {
	constructor() {
		this.compare = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
		this.low = 0; this.high = 1; this.position = null; this.scanning = false;
		this.windows = new Set();
	}
	next(labels, wanted) {
		if (this.scanning) return null;
		const rows = [...new Set(labels)];
		const key = JSON.stringify(rows);
		const direction = Math.sign(this.compare(rows.at(-1), rows[0]));
		const sorted = rows.length >= 3 && direction && rows.every((v, i) => !i || direction * this.compare(v, rows[i-1]) > 0);
		if (sorted && !this.windows.has(key) && this.windows.size < 12 && (!this.direction || direction === this.direction)) {
			this.windows.add(key);
			this.direction = direction;
			const side = direction * this.compare(wanted, rows[0]) < 0 ? -1 : direction * this.compare(wanted, rows.at(-1)) > 0 ? 1 : 0;
			// A sorted list may have a trailing catch-all outside its normal order.
			if (side < 0 && this.position == null) return 1;
			if (side && this.position != null) {
				if (side > 0) this.low = this.position;
				else this.high = this.position;
			}
			if (side && this.high - this.low > 0.0001) return (this.high + this.low) / 2;
		}
		this.scanning = true;
		return 0;
	}
}

// Compare attempts only within the same ownership, document and human-control epoch.
// Keep signatures in memory only. A changing scroll position counts as progress.
export function progress(tab, action, target, state, config) {
	const scope = [tab.owner, tab.navSeq, tab.controlEpoch].join("|");
	if (!config.detectLoops) { delete tab.progress; return null; }
	if (tab.progress?.scope !== scope) tab.progress = { scope, samples: [] };
	const samples = tab.progress.samples;
	const key = sha256([action, target, state]);
	samples.push(key);
	const limit = config.loopThreshold;
	if (samples.length > limit * 2) samples.shift();
	const repeated = samples.length >= limit && samples.slice(-limit).every(x => x === key);
	const cycle = samples.length === limit * 2 && samples.at(-2) !== key && samples.every((x,i) => i < 2 || x === samples[i-2]);
	if (!repeated && !cycle) { tab.progress.warned = false; return false; }
	if (tab.progress.warned) return false;
	tab.progress.warned = true;
	return true;
}
