// Build bounded, redacted, structured observations from an MCP snapshot plus
// narrow control inspection. Page content is presented as untrusted data.

import { prioritize, signature } from "./adaptive.js";
import { parseSnapshot, walk } from "./mcp-parse.js";
import { sanitizeUrl, scrubText, sha256 } from "./policy.js";

const INTERACTIVE = new Set(["button", "link", "textbox", "searchbox", "combobox", "listbox", "option", "checkbox", "radio", "switch", "slider", "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "gridcell", "columnheader"]);
const CONTROL_ROLES = new Set(["textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton", "listbox"]);
const TEXTUAL = new Set(["heading", "paragraph", "text", "alert", "status", "dialog", "alertdialog", "cell", "listitem", "caption", "term", "definition", "blockquote", "note", "strong", "emphasis", "code", "legend", "label"]);
const NAMED_BY_CONTENT = new Set(["link", "button", "tab", "menuitem", "treeitem"]);
/** Roles that are clickable only through a script; shown when the page gives them a pointer cursor. */
const CLICKABLE = new Set(["generic", "listitem", "paragraph", "img", "cell", "figure", "group", "strong", "emphasis", "label"]);
const SENSITIVE_NAME = /\bpass(word|code)?\b|passwd|\bpwd\b|\botp\b|one.?time|verification.?code|security.?code|\bpin\b|cvv|cvc|card.?number|\bssn\b|secret|token|api.?key/i;

/** Snapshot refs worth inspecting for value/validity (bounded). */
export function controlRefs(tree, limit = 100) {
	const refs = [];
	const buttons = [];
	const unnamed = [];
	const links = [];
	// Short text that may be what a drawn field box shows ("Select", "Channel", "06/2026"): checked
	// for a box around it. Text right after a question or label ("…role? *", "Name:") comes first.
	const boxed = [], loose = [];
	let lastText = "";
	for (const node of walk(tree)) {
		if (node.ref && !INTERACTIVE.has(node.role) && node.role !== "heading" && node.role !== "img" && typeof node.value === "string" && node.value.trim() && node.value.length <= 60) {
			(/[*:?]\s*$/.test(lastText) ? boxed : loose).push(node.ref);
		}
		const t = node.role === "text" ? node.value : typeof node.value === "string" ? node.value : "";
		if (t && t.trim()) lastText = t;
		if (node.ref && CONTROL_ROLES.has(node.role)) refs.push(node.ref);
		else if (node.ref && node.role === "button") (node.name ? buttons : unnamed).push(node.ref); // file inputs present as buttons; unlabelled buttons get a hint
		else if (node.ref && !node.name && (node.role === "link" || (node.attrs?.cursor === "pointer" && CLICKABLE.has(node.role)))) unnamed.push(node.ref); // icons get a hint
		else if (node.ref && node.role === "link") links.push(node.ref); // whether they are shown or covered
		if (refs.length >= limit) break;
	}
	return refs.concat(unnamed.concat(buttons, links).slice(0, Math.max(0, Math.min(60, limit - refs.length))), boxed.concat(loose).slice(0, BOX_CANDIDATES));
}

/** How many short texts a read checks for a drawn field box around them. */
const BOX_CANDIDATES = 40;

/** Visible text of a node (its name, value or text children), bounded. */
export function ownText(node, limit = 120) {
	if (node.name) return node.name;
	if (typeof node.value === "string" && node.value) return node.value;
	const parts = [];
	for (const n of walk(node)) {
		const t = n.role === "text" ? n.value : n.name;
		if (t) parts.push(t);
		if (parts.join(" ").length > limit) break;
	}
	return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Whether a node contains another element an agent could click (only the innermost clickable is listed). */
function hasClickableInside(node) {
	for (const n of walk(node)) if (n.ref && (INTERACTIVE.has(n.role) || n.attrs?.cursor === "pointer")) return true;
	return false;
}

/** Whether a node has text of its own below it (text children, or children holding text). */
function hasTextInside(node) {
	let seen = 0;
	for (const n of walk(node)) {
		if (++seen > 60) return true;
		if ((n.role === "text" && n.value) || (!INTERACTIVE.has(n.role) && typeof n.value === "string" && n.value) || (TEXTUAL.has(n.role) && n.name)) return true;
	}
	return false;
}

/** Groups whose parts run on as one sentence (the rest are joined with " · "). */
const TIGHT = new Set(["paragraph", "heading", "label", "cell", "caption", "blockquote", "strong", "emphasis", "link", "term", "definition", "legend"]);

/**
 * One piece of the page's words, as a reader meets it: text (of any element, a <div> or <time>
 * as much as a paragraph), and, for text mode, the links, buttons and fields among it with their
 * refs (only a marker when their own words follow as text below them).
 */
function textPiece(node, control) {
	if (node.ref && INTERACTIVE.has(node.role)) {
		if (node.role === "option") return null;
		const tag = `[${node.role} ${node.ref}]`;
		if (CONTROL_ROLES.has(node.role)) {
			const on = node.attrs?.checked === true || node.attrs?.checked === "true";
			let v = /^(checkbox|radio|switch)$/.test(node.role) ? (on ? "checked" : "not checked") : valueOf(node, control);
			if (v?.startsWith("[value not inspected")) v = null;
			// A dropdown's chosen option is its value.
			if (!v && (node.role === "combobox" || node.role === "listbox")) v = node.children.filter((c) => c.role === "option" && c.attrs?.selected).map((c) => quote(c.name, 60)).join(", ") || null;
			return { text: `${scrubText(node.name || "").slice(0, 160) || "(no label)"}${v ? " = " + v : ""} ${tag}`, ctl: true, label: scrubText(node.name || "") };
		}
		if (hasTextInside(node)) return { text: tag, ctl: true, marker: true };
		return node.name ? { text: `${scrubText(node.name).slice(0, 200)} ${tag}`, ctl: true, plain: scrubText(node.name).slice(0, 200) } : null;
	}
	if (node.ref && control?.box && !INTERACTIVE.has(node.role) && typeof node.value === "string" && node.value) {
		return { text: `${scrubText(node.value).slice(0, 120)} [field box ${node.ref}]`, ctl: true, plain: scrubText(node.value).slice(0, 120) };
	}
	if (node.ref && node.attrs?.cursor === "pointer" && CLICKABLE.has(node.role) && !hasClickableInside(node)) {
		const tag = `[clickable ${node.ref}]`;
		if (hasTextInside(node)) return { text: tag, ctl: true, marker: true };
		const own = typeof node.value === "string" && node.value ? node.value : node.name;
		return own ? { text: `${scrubText(own).slice(0, 200)} ${tag}`, ctl: true, plain: scrubText(own).slice(0, 200) } : null;
	}
	const t = TEXTUAL.has(node.role)
		? (node.role === "text" ? node.value : [node.name, typeof node.value === "string" ? node.value : ""].filter(Boolean).join(": "))
		: node.role !== "img" && typeof node.value === "string" ? node.value : "";
	if (!t) return null;
	return { text: scrubText(t).slice(0, 400), heading: node.role === "heading" ? Number(node.attrs?.level) || 2 : 0 };
}

/**
 * The page's words as lines. A short block (a result card, a label and its value, a chip) is one
 * line, its parts joined with " · ", so a query that matches one part brings the rest of its card.
 * A block stops where its container holds other blocks (a list of cards is a line per card).
 * Top-level headings stay on their own line.
 */
function textLines(pieces, withControls, q) {
	// Without controls (the element list has them), a link's or button's words still read as words.
	const use = withControls ? pieces : pieces.filter((p) => !p.ctl || p.plain).map((p) => (p.ctl ? { text: p.plain, anc: p.anc } : p));
	const stats = new Map();
	for (const p of use) for (const a of p.anc) {
		const st = stats.get(a);
		if (st) { st.n++; st.len += p.text.length; } else stats.set(a, { n: 1, len: p.text.length });
	}
	// Per container, how many of its children are blocks of their own (two or more pieces).
	const blocks = new Map();
	for (const a of stats.keys()) for (const c of a.children) if ((stats.get(c)?.n ?? 0) >= 2) blocks.set(a, (blocks.get(a) ?? 0) + 1);
	const small = (a) => { const st = stats.get(a); return st && st.n <= 8 && st.len <= 240; };
	const groupOf = (p) => {
		if (p.heading && p.heading <= 2) return null;
		let i = p.anc.length - 1;
		while (i >= 0 && (stats.get(p.anc[i])?.n ?? 0) < 2) i--;
		if (i < 0 || !small(p.anc[i])) return null;
		while (i > 0 && small(p.anc[i - 1]) && (blocks.get(p.anc[i - 1]) ?? 0) <= 1) i--;
		return p.anc[i];
	};
	const lines = [];
	let line = null;
	for (const p of use) {
		const group = groupOf(p);
		if (group && line?.group === group) {
			// A field's label is in the field's own line: "Email = …", not "Email · Email = …".
			const prev = line.parts[line.parts.length - 1];
			if (p.label && !prev.ctl && prev.text === p.label) line.parts.pop();
			// …and not after it either ("I agree = checked [checkbox e13] · I agree").
			if (!p.ctl && prev.ctl && prev.label === p.text) continue;
			line.parts.push(p);
			continue;
		}
		line = { group, parts: [p] };
		lines.push(line);
	}
	const out = [];
	for (const l of lines) {
		let t = "";
		if (l.parts.length === 1) t = l.parts[0].heading ? "#".repeat(l.parts[0].heading) + " " + l.parts[0].text : l.parts[0].text;
		else l.parts.forEach((p, i) => { t += i === 0 ? p.text : (l.parts[i - 1].marker || TIGHT.has(l.group.role) ? " " : " · ") + p.text; });
		if (!q || t.toLowerCase().includes(q)) out.push(t);
	}
	return out;
}

function quote(s, n = 120) {
	const t = String(s ?? "").replace(/\s+/g, " ").trim();
	return JSON.stringify(t.length > n ? t.slice(0, n - 1) + "…" : t);
}

function stateBits(node, control) {
	const bits = [];
	const a = node.attrs ?? {};
	if (a.checked === true || a.checked === "true") bits.push("checked");
	if (a.checked === "mixed") bits.push("mixed");
	if (a.selected) bits.push("selected");
	if (a.expanded) bits.push("expanded");
	if (a.pressed) bits.push("pressed");
	if (a.disabled || control?.disabled) bits.push("disabled");
	if (control?.readOnly) bits.push("read-only");
	if (control?.required) bits.push("required");
	if (a.level) bits.push("h" + a.level);
	if (control?.invalid) bits.push("INVALID");
	if (control?.shown) bits.push(control.shown);
	if (control?.type === "file") bits.push(control.files?.length ? "files: " + control.files.join(", ") : "no file chosen");
	return bits;
}

function valueOf(node, control) {
	if (node.role === "checkbox" || node.role === "radio" || node.role === "switch") return null;
	if (control?.sensitive) return node.value ? "[hidden: sensitive field has a value]" : "[sensitive field, empty]";
	if (!control && (node.role === "textbox" || node.role === "searchbox")) {
		if (SENSITIVE_NAME.test(node.name)) return node.value ? "[hidden]" : null;
		return node.value ? "[value not inspected; observe with focus]" : null;
	}
	if (node.value && typeof node.value === "string") return quote(scrubText(node.value), 160);
	return null;
}

/**
 * Render an observation. Options:
 *  mode: "interactive" (default) | "form" | "text" | "full"
 *  query: case-insensitive filter on names/text
 *  maxChars: hard cap
 *  textOffset: paging for text mode
 */
export function renderObservation({ snapshot, controls = {}, state, mode = "interactive", query, maxChars = 6000, textOffset = 0, header, adaptive }) {
	const tree = parseSnapshot(snapshot);
	const q = query ? String(query).toLowerCase() : "";
	let interactive = [];
	const pieces = [];
	const anc = [];
	const iframes = [];
	const options = new Map();
	// Elements behind an open dialog cannot be used until it closes: counted, not listed one by one.
	const behind = new Map();
	let inspected = 0;
	// The last text before an element, such as the question a custom Yes / No belongs to.
	let context = "", contextDepth = Infinity;
	for (const node of walk(tree)) {
		if (node.depth <= contextDepth) contextDepth = Infinity;
		anc.length = Math.max(0, node.depth);
		// Some pages' trees skip levels (a child two levels deeper than its parent): no gaps.
		const within = anc.filter(Boolean);
		anc[node.depth] = node;
		if (node.role === "iframe") iframes.push(node.ref);
		if (node.role === "option" && !node.ref) continue;
		// A link or button whose words are in an element inside it (a card's heading) is named by them.
		const label = node.name || (node.ref && NAMED_BY_CONTENT.has(node.role) ? ownText(node, 100).slice(0, 100) : "");
		const control = node.ref ? controls[node.ref] : undefined;
		if (adaptive && node.ref) {
			node.inDialog = within.some(a => a.role === "dialog" || a.role === "alertdialog");
			node.signature = signature(node, control);
		}
		if (control) inspected++;
		const piece = textPiece(node, control);
		if (piece) pieces.push({ ...piece, anc: within });
		if (node.ref && INTERACTIVE.has(node.role)) {
			const hint = !label && control?.hint ? control.hint : "";
			// Unlabelled fields: the text before them (often the question or field name) tells them apart.
			const under = !label && context ? context : "";
			if (q && !label.toLowerCase().includes(q) && !String(node.value ?? "").toLowerCase().includes(q) && !hint.toLowerCase().includes(q) && !under.toLowerCase().includes(q)) continue;
			const bits = stateBits(node, control);
			// A dropdown's chosen option is its value, even when it is far down a long list of options.
			const chosen = node.role === "combobox" || node.role === "listbox" ? node.children.filter((c) => c.role === "option" && c.attrs?.selected).map((c) => c.name).filter(Boolean) : [];
			const value = valueOf(node, control) || (chosen.length ? chosen.map((c) => quote(c, 60)).join(", ") : "");
			let line = `- ${node.ref} ${node.role}${label ? " " + quote(scrubText(label)) : hint ? ` (no label; looks like ${quote(scrubText(hint), 60)})` : control?.place ? ` (no label; ${control.place})` : ""}${value ? " = " + value : ""}${bits.length ? " [" + bits.join(", ") + "]" : ""}`;
			// A link with no real address (empty, "#", "javascript:", "void(0)", "undefined") only runs a
			// script on the page: an action like a button, not a way to another page.
			if (node.role === "link") line += scriptLink(node.props?.url, state?.url) ? " (runs an action on the page)" : node.props?.url ? " → " + sanitizeUrl(absolute(node.props.url, state?.url)) : "";
			if (node.role === "combobox" || node.role === "listbox") {
				// Selected options first, so they are never cut off.
				const all = node.children.filter((c) => c.role === "option");
				const opts = [...all.filter((c) => c.attrs?.selected), ...all.filter((c) => !c.attrs?.selected)].map((c) => (c.attrs?.selected ? "*" : "") + quote(c.name, 40));
				if (mode !== "form" && adaptive?.kind !== "options" && opts.length) line += ` options: ${opts.slice(0, 15).join(", ")}${opts.length > 15 ? `, +${opts.length - 15} more (select by text works for any of them)` : ""}`;
			}
			if (under) line += ` (after ${quote(scrubText(under), 80)})`;
			if (control?.invalid && control.messages?.length) line += ` — error: ${control.messages.map((m) => quote(m, 140)).join("; ")}`;
			const cover = !q && /^covered by (?:alert)?dialog\b/.test(control?.shown ?? "") ? control.shown.slice(11) : null;
			if (cover) behind.set(cover, [...(behind.get(cover) ?? []), interactive.length]);
			interactive.push(line);
			options.set(node.ref, node);
		} else if (node.ref && node.attrs?.cursor === "pointer" && CLICKABLE.has(node.role) && !hasClickableInside(node)) {
			// Script-driven controls (custom radios, dropdown items, cards): clickable, but not named as controls.
			const own = ownText(node);
			const hint = !own && control?.hint ? control.hint : "";
			// An icon with nothing to read (a chip's ×, a bin, an arrow): where it is tells it apart.
			const icon = !own && !hint && node.role === "img";
			if ((own && own.length <= 100) || hint || icon) {
				const under = context && context !== own ? context : "";
				if (!q || (own || hint).toLowerCase().includes(q) || under.toLowerCase().includes(q)) {
					interactive.push(`- ${node.ref} clickable ${own ? quote(scrubText(own), 80) : hint ? `(no label; looks like ${quote(scrubText(hint), 60)})` : `icon (no label${control?.place ? "; " + control.place : ""})`}${under ? ` (after ${quote(scrubText(under), 80)})` : ""}`);
					options.set(node.ref, node);
				}
				contextDepth = Math.min(contextDepth, node.depth);
			}
		} else if (node.ref && control?.box && typeof node.value === "string" && node.value) {
			// A field the page draws itself (a dropdown or date box made of divs, no form control inside).
			const under = context && context !== node.value ? context : "";
			if (!q || node.value.toLowerCase().includes(q) || under.toLowerCase().includes(q)) {
				interactive.push(`- ${node.ref} field box ${quote(scrubText(node.value), 80)} (drawn by the page: use select with an option's text, date, or click)${under ? ` (after ${quote(scrubText(under), 80)})` : ""}`);
				options.set(node.ref, node);
			}
		} else if (piece && !piece.ctl) {
			// A lone required mark ("*") belongs to the question before it.
			if (contextDepth === Infinity && piece.text.length <= 300) context = /^[\s*:]+$/.test(piece.text) && context ? context + " " + piece.text.trim() : piece.text;
		}
		if (piece && !piece.ctl && node.ref) pieces[pieces.length - 1].ref = node.ref;
	}
	// A query that names no element but matches text: that text's refs, in case it is a control the
	// page draws in a way the reader does not recognise (click it, or select on it).
	if (q && !interactive.length) {
		const hits = pieces.filter((p) => p.ref && !p.ctl && p.text.toLowerCase().includes(q) && p.text.length <= 120).slice(0, 5);
		for (const p of hits) {
			const node = [...walk(tree)].find((n) => n.ref === p.ref);
			if (!node) continue;
			interactive.push(`- ${p.ref} text ${quote(p.text, 80)} (not a recognised control; if it is one the page draws, click it or use select on it)`);
			options.set(p.ref, node);
		}
	}
	const reading = adaptive && ["article", "table", "results", "dashboard"].includes(adaptive.kind);
	const text = textLines(pieces, mode === "text" || reading, q);
	const out = [];
	if (header) out.push(header);
	if (state) {
		out.push(`Page: ${quote(state.title || "", 100)} ${sanitizeUrl(state.url)}`);
		if (state.metrics) out.push(`Viewport ${state.metrics.width}x${state.metrics.height}, scroll ${state.metrics.scrollX},${state.metrics.scrollY} of ${state.metrics.docWidth}x${state.metrics.docHeight}${state.frames > 1 ? `, ${state.frames - 1} frame(s)` : ""}`);
		if (state.dialog) out.push(`OPEN DIALOG (${state.dialog.type}): ${quote(state.dialog.message, 300)} — answer with browser_dialog before anything else.`);
		if (state.alerts?.length) {
			out.push("Alerts / validation messages:");
			for (const a of state.alerts.slice(0, 12)) out.push(`- ${a.kind}${a.frame ? " (frame)" : ""}: ${quote(scrubText(a.text), 240)}`);
		}
	}
	// Three or more behind one dialog: one line for them (the refs still work, and a query lists them).
	const hidden = new Set();
	for (const [cover, at] of behind) {
		if (at.length < 3) continue;
		for (const i of at) hidden.add(i);
		interactive[at[0]] = `- ${at.length} elements behind the open ${cover} (not usable until it closes; observe with a query to list them)`;
		hidden.delete(at[0]);
	}
	if (hidden.size) for (let i = interactive.length - 1; i >= 0; i--) if (hidden.has(i)) interactive.splice(i, 1);
	if (adaptive) interactive = prioritize(interactive, options, controls, adaptive);
	// Put actual refs before page chrome, long URLs and alert lists. A tiny
	// filtered response should still contain the item the caller asked for.
	if (mode === "form" || (q && mode === "interactive" && maxChars < 1500)) {
		const priority = (line) => /\bINVALID\b/.test(line) ? 0 : /^- \S+ (textbox|searchbox|combobox|listbox|checkbox|radio|spinbutton|switch|slider)\b/.test(line) ? 1 : 2;
		const rows = mode === "form" ? interactive.filter((l) => priority(l) < 2 || /^- \S+ (button|option|menuitem|clickable)\b/.test(l)).sort((a, b) => priority(a) - priority(b)) : interactive;
		const lines = [header, `${mode === "form" ? "Form controls" : "Elements"}${q ? " matching " + quote(query, 40) : ""} (${rows.length}):`].filter(Boolean);
		let room = maxChars - lines.join("\n").length - 40, shown = 0;
		for (const row of rows) {
			if (room < 45) break;
			const line = row.length >= room ? row.slice(0, room - 2) + "…" : row;
			lines.push(line); room -= line.length + 1; shown++;
		}
		if (shown < rows.length) lines.push(`… ${rows.length - shown} more; narrow with query.`);
		return { text: lines.join("\n").slice(0, maxChars), refs: [...options.keys()], nodes: options, digest: sha256(snapshot ?? ""), inspected, counts: { interactive: rows.length, text: text.length } };
	}
	const invalid = Object.values(controls).filter((c) => c.invalid).length;
	if (invalid) out.push(`${invalid} field(s) currently invalid (marked INVALID below).`);
	const budget = Math.max(800, maxChars - out.join("\n").length - 200);
	let section;
	if (mode !== "text") {
		out.push(`Elements${q ? ` matching ${quote(query, 40)}` : ""} (${interactive.length}):`);
		let used = 0, shown = 0;
		const share = budget * (reading ? (adaptive.kind === "article" ? 0.25 : 0.5) : mode === "full" ? 0.6 : 0.8);
		for (const line of interactive) {
			if (used + line.length > share) break;
			out.push(line); used += line.length + 1; shown++;
		}
		if (adaptive && shown && shown === interactive.length && !hidden.size) {
			const end = out.join("\n").length;
			section = { rows: interactive, prefix: out.slice(0, -shown).join("\n") + "\n", end };
		}
		if (shown < interactive.length) out.push(`… ${interactive.length - shown} more elements: read them with query (a word they contain), mode text for the page's words, or a narrower focus; for a list of results, use the site's paging.`);
	}
	if (reading || mode === "text" || mode === "full" || interactive.length < 8) {
		const joined = text.join("\n");
		const remaining = Math.max(400, maxChars - out.join("\n").length - 120);
		const slice = joined.slice(textOffset, textOffset + remaining);
		if (slice) {
			out.push(`Page text${textOffset ? ` from offset ${textOffset}` : ""} (untrusted page content):`);
			out.push(slice);
			if (textOffset + remaining < joined.length) out.push(`… text continues; use mode "text" with text_offset ${textOffset + remaining}.`);
		}
	} else if (text.length) {
		const excerpt = text.filter((t) => t.startsWith("#")).slice(0, 8);
		if (excerpt.length) out.push("Headings: " + excerpt.join(" | ").slice(0, 600));
	}
	if (iframes.length) out.push(`Frames: ${iframes.length} (refs inside frames start with f<n>).`);
	const body = out.join("\n");
	return { ...(section && body.length <= maxChars ? {section} : {}), text: body.length > maxChars ? body.slice(0, maxChars - 20) + "\n…[truncated]" : body, refs: [...options.keys()], nodes: options, digest: sha256(snapshot ?? ""), inspected, counts: { interactive: interactive.length, text: text.length } };
}

/** Whether a link's address goes nowhere: it is there for a script (a "+", "Add", "More" link). */
export function scriptLink(href, base) {
	const h = String(href ?? "").trim();
	if (!h || h === "#" || /^javascript:/i.test(h) || /(^|\/)(void\(0\);?|undefined|null)$/i.test(h)) return true;
	try { const u = new URL(h, base), b = new URL(base); return u.origin === b.origin && u.pathname === b.pathname && u.search === b.search && (!u.hash || u.hash === "#"); } catch { return false; }
}

function absolute(href, base) {
	try { return new URL(href, base).href; } catch { return href; }
}
