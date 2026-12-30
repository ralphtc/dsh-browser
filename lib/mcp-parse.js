// Parsers for Playwright MCP's Markdown tool responses and its YAML-like ARIA
// snapshot. The raw text is never returned to the model: observations are
// rebuilt from these parsed nodes so redaction and size limits always apply.

import { createHash } from "node:crypto";

/** Split an MCP response into its "### Section" blocks and pull out known facts. */
export function parseResponse({ text, isError } = {}) {
	const sections = {};
	let current = "_";
	for (const line of String(text ?? "").split("\n")) {
		const heading = /^###\s+(.+?)\s*$/.exec(line);
		if (heading) { current = heading[1]; sections[current] = []; continue; }
		(sections[current] ??= []).push(line);
	}
	const body = (name) => (sections[name] ?? []).join("\n").trim();
	const out = { sections: Object.keys(sections) };
	const error = body("Error") || (isError ? String(text ?? "").trim() : "");
	if (error) out.error = error.replace(/^Error:\s*/, "").split("\n")[0].slice(0, 400);
	const page = body("Page");
	if (page) {
		const url = /- Page URL:\s*(.+)/.exec(page);
		const title = /- Page Title:\s*(.*)/.exec(page);
		out.page = { url: url?.[1]?.trim(), title: title?.[1]?.trim() };
	}
	const tabsText = body("Open tabs") || (/^- \d+:/m.test(body("Result")) ? body("Result") : "");
	if (tabsText) out.tabs = parseTabs(tabsText);
	const modal = body("Modal state");
	if (modal) out.modal = modal.split("\n").map((l) => l.replace(/^-\s*/, "").trim()).filter(Boolean);
	const snapshot = /```yaml\n([\s\S]*?)```/.exec(body("Snapshot") || body("Result") || "");
	if (snapshot) out.snapshot = snapshot[1];
	const events = body("Events");
	if (events) out.events = events.split("\n").map((l) => l.replace(/^-\s*/, "").trim()).filter(Boolean);
	return out;
}

export function parseTabs(text) {
	const tabs = [];
	for (const line of text.split("\n")) {
		const m = /^-\s+(\d+):\s+(\(current\)\s+)?\[(.*)\]\((.*)\)\s*$/.exec(line.trim());
		if (m) tabs.push({ index: Number(m[1]), current: !!m[2], title: m[3], url: m[4] });
	}
	return tabs;
}

/**
 * Parse an ARIA snapshot into nodes:
 * { role, name, ref, attrs: {checked, disabled, ...}, value, url, depth, children }.
 */
export function parseSnapshot(yaml) {
	const root = { role: "root", children: [], depth: -1 };
	const stack = [root];
	for (const raw of String(yaml ?? "").split("\n")) {
		if (!raw.trim()) continue;
		const indent = raw.length - raw.trimStart().length;
		const line = raw.trim();
		if (!line.startsWith("- ")) continue;
		const depth = indent / 2;
		while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
		const parent = stack[stack.length - 1];
		const node = parseLine(plainKey(line.slice(2)), depth);
		if (!node) continue;
		if (node.prop) {
			// "/url: ...", "/placeholder: ..." attach to the parent node.
			parent.props ??= {};
			parent.props[node.prop] = node.value;
			continue;
		}
		// Redraw recovery must stay inside the originally observed form/row.
		node.scope = /^(form|dialog|alertdialog|group|row|listitem|region|tabpanel|iframe)$/.test(parent.role)
			? createHash("sha256").update(JSON.stringify([parent.scope, parent.role, parent.ref, parent.name])).digest("hex") : parent.scope;
		parent.children.push(node);
		stack.push(node);
	}
	return root;
}

function unquote(s) {
	try { return JSON.parse(s); } catch { return s.slice(1, -1); }
}

// The snapshot puts quotes around what YAML would misread, such as ": ", " #" or braces: single quotes around
// an element ('button "Re: hello" [ref=e4]'), double quotes around its text.
function plainKey(line) {
	const quoted = /^'((?:[^']|'')*)'(.*)$/.exec(line);
	return quoted ? quoted[1].replaceAll("''", "'") + quoted[2] : line;
}

function plainValue(s) {
	return /^".*"$/.test(s) ? s.slice(1, -1).replace(/\\(["\\])/g, "$1") : s;
}

function parseLine(text, depth) {
	const prop = /^\/([\w-]+):\s*(.*)$/.exec(text);
	if (prop) return { prop: prop[1], value: plainValue(prop[2]) };
	let rest = text;
	const role = /^([a-zA-Z][\w-]*)/.exec(rest);
	if (!role) return null;
	rest = rest.slice(role[1].length);
	const node = { role: role[1], name: "", attrs: {}, depth, children: [] };
	if (role[1] === "text" && rest.startsWith(":")) {
		node.value = plainValue(rest.slice(1).trim());
		return node;
	}
	const name = /^\s+("(?:[^"\\]|\\.)*")/.exec(rest);
	if (name) { node.name = unquote(name[1]); rest = rest.slice(name[0].length); }
	for (;;) {
		const attr = /^\s*\[([^\]=]+)(?:=([^\]]*))?\]/.exec(rest);
		if (!attr) break;
		const key = attr[1].trim();
		if (key === "ref") node.ref = attr[2];
		else node.attrs[key] = attr[2] === undefined ? true : attr[2];
		rest = rest.slice(attr[0].length);
	}
	const value = /^\s*:\s*(.*)$/.exec(rest);
	if (value && value[1] !== "") node.value = plainValue(value[1]);
	return node;
}

/** Every node under node, in document order. Iterative: very deep pages overflowed a recursive walk. */
export function* walk(node) {
	const stack = [...(node.children ?? [])].reverse();
	while (stack.length) {
		const child = stack.pop();
		yield child;
		for (let i = (child.children?.length ?? 0) - 1; i >= 0; i--) stack.push(child.children[i]);
	}
}
