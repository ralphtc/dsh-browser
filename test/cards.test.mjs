// Chat cards: where they appear (DSH's real conversation assembler, from the installed DSH)
// and how they read through their states (a small React stand-in with hooks).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// The DSH this package resolves (its node_modules link), or DSH_INSTALL_DIR when set.
const conversationSource = process.env.DSH_INSTALL_DIR
	? join(process.env.DSH_INSTALL_DIR, "node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js")
	: (() => { try { return fileURLToPath(new URL("./lib/client.js", import.meta.resolve("@deepseek-ai/dsh-client-ui-conversation/package.json"))); } catch { return ""; } })();

// ---- a React stand-in: function components with useState / useEffect / useCallback / useSyncExternalStore ----
let current = null;
const React = {
	Fragment: "fragment",
	createElement: (type, props, ...children) => ({ type, props: { ...(props ?? {}), children: children.flat() } }),
	useState(initial) { const i = current.idx++; if (!(i in current.states)) current.states[i] = typeof initial === "function" ? initial() : initial; const inst = current; return [inst.states[i], (v) => { inst.states[i] = typeof v === "function" ? v(inst.states[i]) : v; }]; },
	useCallback: (fn) => fn,
	useRef(v) { const i = current.idx++; current.states[i] ??= { current: v }; return current.states[i]; },
	useEffect(fn, deps) { const i = current.idx++; const prev = current.effects[i]; if (!prev || !deps || deps.some((d, k) => d !== prev.deps[k])) { prev?.cleanup?.(); current.pending.push(() => { current.effects[i] = { deps: deps ?? [], cleanup: undefined }; const c = fn(); current.effects[i].cleanup = c; }); } },
	useSyncExternalStore(subscribe, get) { const i = current.idx++; if (!(i in current.states)) { current.states[i] = true; current.unsubscribe.push(subscribe(() => {})); } return get(); },
};
const mounted = [];
function mount(type, props) {
	const inst = { states: [], effects: [], pending: [], idx: 0, unsubscribe: [] };
	mounted.push(inst);
	const render = () => { inst.idx = 0; inst.pending = []; current = inst; const tree = expand(type(props)); current = null; for (const run of inst.pending) { const was = current; current = inst; run(); current = was; } return tree; };
	return { render };
}
// Plain function components without hooks (Card, Btn) are expanded in place.
function expand(node) {
	if (!node || typeof node !== "object") return node;
	if (typeof node.type === "function") { const saved = current; const out = expand(node.type(node.props)); current = saved; return out; }
	return { ...node, props: { ...node.props, children: (node.props.children ?? []).map(expand) } };
}
function* walk(node) { if (!node || typeof node !== "object") return; yield node; for (const c of node.props?.children ?? []) yield* walk(c); }
const textOf = (node) => node == null || node === false ? "" : typeof node !== "object" ? String(node) : (node.props?.children ?? []).map(textOf).join("");
const buttons = (tree) => [...walk(tree)].filter((n) => n.type === "button").map((b) => ({ label: textOf(b), disabled: !!b.props.disabled, primary: /button-info-fill/.test(b.props.style?.background ?? ""), click: b.props.onClick }));
const settle = () => new Promise((r) => setTimeout(r, 20));
test.after(() => { for (const inst of mounted) { for (const e of inst.effects) e?.cleanup?.(); for (const u of inst.unsubscribe) u(); } });

// ---- the client module, with a stand-in DSH API ----
let status = { ok: true, profiles: [], pending: [] };
const posts = [], storage = new Map();
globalThis.fetch = async (url, init) => {
	if (String(url).endsWith("/api/action")) { posts.push(JSON.parse(init.body)); return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
	return { ok: true, status: 200, json: async () => status };
};
globalThis.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) };
globalThis.document = { querySelector: () => null };
globalThis.location = { origin: "http://dsh.test" };
let mod;
globalThis.window = { __ModuleLoader__: { load: ({ factory }) => { mod = factory((name) => name === "react" ? React : {}); } }, confirm: () => true };
new Function(readFileSync(join(here, "..", "lib", "client.js"), "utf8"))();
const { ApprovalCard, TakeoverCard, definitions, NODE } = mod.__testing;

test("an approval card: live choices with the first filled; answered, it stays with greyed buttons and what happened; none for one asked in DSH's question card", async () => {
	const approval = { kind: "approval", id: "apv_1", session: "s1", turn: 1, headline: 'Allow the browser to click button "Allow" on www.linkedin.com?', details: "Sends to linkedin.com", choices: ["Allow", "Always allow signing in with this account on linkedin.com", "Reject"], state: "waiting", asked: false };
	status = { ok: true, profiles: [], pending: [approval] };
	const card = mount(ApprovalCard, { id: "apv_1" });
	card.render(); await settle(); mod.__testing.pendingStore.refresh(); await settle();
	let tree = card.render();
	assert.match(textOf(tree), /browser.*Approval needed.*Allow the browser to click button "Allow" on www\.linkedin\.com\?/);
	let b = buttons(tree);
	assert.deepEqual(b.map((x) => [x.label, x.disabled, x.primary]), [["Allow", false, true], ["Always allow signing in with this account on linkedin.com", false, false], ["Reject", false, false]]);
	await b[0].click();
	assert.deepEqual(posts.at(-1), { action: "answer-approval", id: "apv_1", choice: "Allow" });
	status = { ok: true, profiles: [], pending: [{ ...approval, state: "done" }] };
	mod.__testing.pendingStore.refresh(); await settle();
	tree = card.render();
	assert.match(textOf(tree), /Allow — ✓ Approved — the browser did it\./);
	b = buttons(tree);
	assert.ok(b.every((x) => x.disabled && !x.primary), "greyed once answered");
	// Gone from DSH Browser's list later (or after a restart): the outcome is remembered here.
	status = { ok: true, profiles: [], pending: [] };
	mod.__testing.pendingStore.refresh(); await settle();
	assert.match(textOf(mount(ApprovalCard, { id: "apv_1" }).render()), /✓ Approved/);
	assert.equal(mount(ApprovalCard, { id: "apv_unknown" }).render(), null, "an old approval this device never saw shows nothing");
	status = { ok: true, profiles: [], pending: [{ ...approval, id: "apv_2", asked: true }] };
	mod.__testing.pendingStore.refresh(); await settle();
	assert.equal(mount(ApprovalCard, { id: "apv_2" }).render(), null, "asked in DSH's question card: no second card");
});

test("a help request card: Done filled while open; done, it greys out and says so", async () => {
	const block = { kind: "tool-result", call: { name: "browser_takeover", argsRaw: JSON.stringify({ action: "request", reason: "Sign in to Kalibrr" }) }, content: [{ type: "text", text: "Takeover requested for tab t_0123456789ab (profile default). The tab is in front." }] };
	const tab = { tabId: "t_0123456789ab", url: "https://www.kalibrr.com/login", takeoverRequest: { reason: "Sign in to Kalibrr" } };
	status = { ok: true, profiles: [{ name: "default", tabs: [tab] }], pending: [] };
	const card = mount(TakeoverCard, { block });
	card.render(); await settle();
	let tree = card.render();
	assert.match(textOf(tree), /browser_takeover.*Your help is needed in the browser.*Sign in to Kalibrr/);
	let b = buttons(tree);
	assert.deepEqual(b.map((x) => [x.label, x.disabled, x.primary]), [["Done", false, true], ["Cancel", false, false], ["Open remote browser", false, false], ["Show window", false, false]]);
	status = { ok: true, profiles: [{ name: "default", tabs: [{ ...tab, takeoverRequest: null, lastTakeover: { outcome: "done", reason: "Sign in to Kalibrr" } }] }], pending: [] };
	await b[0].click(); await settle();
	assert.equal(posts.at(-1).action, "return");
	tree = card.render();
	assert.match(textOf(tree), /✓ Done\. The agent was told and continues\./);
	assert.ok(buttons(tree).every((x) => x.disabled && !x.primary));
	// After DSH restarts the tab is gone; the card still says how it ended.
	status = { ok: true, profiles: [], pending: [] };
	const later = mount(TakeoverCard, { block });
	later.render(); await settle();
	assert.match(textOf(later.render()), /✓ Done/);
});

test("a help request for a sign-in: Sign in first, a question only when other tabs would close, then Show sign-in and Done", async () => {
	const block = { kind: "tool-result", call: { name: "browser_takeover", argsRaw: JSON.stringify({ action: "request", reason: "Sign in to Kalibrr" }) }, content: [{ type: "text", text: "Takeover requested for tab t_00000000000a (profile default)." }] };
	const tab = { tabId: "t_00000000000a", url: "https://www.kalibrr.com/login", takeoverRequest: { reason: "Sign in to Kalibrr", signIn: true } };
	const show = async (tabs, more = {}) => { status = { ok: true, signInPlace: "panel", windowMode: false, ...more, profiles: [{ name: "default", tabs }], pending: [] }; const card = mount(TakeoverCard, { block }); card.render(); await settle(); return card.render(); };
	const labels = (tree) => buttons(tree).map((x) => [x.label, x.primary]);
	const asked = [], confirm = window.confirm;
	window.confirm = (text) => { asked.push(text); return asked.length > 1; };
	try {
		let tree = await show([tab]);
		assert.match(textOf(tree), /a normal browser that only you can see and use/);
		assert.deepEqual(labels(tree), [["Sign in", true], ["Done", false], ["Cancel", false], ["Open remote browser", false]]);
		await buttons(tree)[0].click();
		const { scale, touch, ...sent } = posts.at(-1);
		assert.deepEqual(sent, { action: "profile", op: "sign-in", name: "default", tab: tab.tabId, force: true });
		assert.deepEqual([scale, touch], [1, false], "sharp and touchable as this device is");
		assert.equal(asked.length, 0);

		const before = posts.length;
		tree = await show([tab, { tabId: "t_00000000000b", url: "https://other.example.test/" }, { tabId: "t_00000000000c", url: "about:blank" }]);
		await buttons(tree)[0].click();
		assert.match(asked[0], /Other tabs .* open again afterwards/);
		assert.equal(posts.length, before, "not without a yes");
		await buttons(tree)[0].click();
		assert.equal(posts.at(-1).op, "sign-in");

		tree = await show([{ ...tab, signIn: "open" }]);
		assert.match(textOf(tree), /You are signing in\. Press Done/);
		assert.deepEqual(labels(tree), [["Show sign-in", true], ["Done", false], ["Cancel", false]]);
		assert.match(textOf(await show([{ ...tab, signIn: "away" }])), /opens again when your sign-in on another page is done/);
		assert.deepEqual(labels(await show([tab], { signInPlace: null })), [["Done", true], ["Cancel", false], ["Open remote browser", false]], "nowhere to sign in: as before");
	} finally { window.confirm = confirm; }
});

test("the cards are blocks in the conversation where they were raised, outside the collapsed work (DSH's real assembler)", { skip: !existsSync(conversationSource) && "needs an installed DSH (DSH_INSTALL_DIR)" }, () => {
	const source = readFileSync(conversationSource, "utf8");
	// DSH 0.2.3 ships the UI as a ModuleLoader package; the assembler's module runs from
	// conversationContextKey() up to the definition registry that follows it.
	const region = (first, last) => { const a = source.indexOf(first), b = source.indexOf(last, a); assert.ok(a >= 0 && b > a, "assembler source found in the installed DSH"); return source.slice(a, b); };
	const store = { notifySubscribers: (ls) => { for (const l of ls) l(); }, createSnapshotStore: (v) => { const ls = new Set(); return { getSnapshot: () => v, set: (n) => { v = n; for (const l of ls) l(); }, subscribe: (l) => { ls.add(l); return () => ls.delete(l); } }; } };
	const Assembler = new Function("_deepseek_ai_dsh_client_store", region("function conversationContextKey(", "var ConversationDefinitionRegistry=class{") + "\nreturn ConversationNodeAssembler;")(store);
	const defs = definitions.map((d) => ({ ...d, match: (event) => d.match[event.type]?.(event) ?? null }));
	const events = { entries: () => defs, fallbackEntry: () => undefined };
	const view = { target: "chat", create: () => { let nodes = []; return { empty: [], replace: (i) => (nodes = i.nodes), apply: (i) => { const m = new Map(nodes.map((n) => [n.key, n])); for (const n of i.upserts) m.set(n.key, n); return (nodes = [...m.values()]); } }; } };
	const entry = (type, seq, data, surfaceOp) => ({ type: "session-event", event: { type, seq, time: seq, data, ...(surfaceOp ? { surfaceOp } : {}) } });
	const at = { turn: 1, step: 1 };
	const assembler = new Assembler(events, { entries: () => [view] });
	assembler.replaceWindow([
		entry("turn/start", 1, { turn: 1 }), entry("step/start", 2, at),
		entry("tool/call", 3, { ...at, callId: "c-act", name: "browser_act", arguments: "{}" }),
		entry("tool/result", 4, { ...at, message: { source: { callId: "c-act" }, content: [{ type: "text", text: "Needs the user's approval: Clicked f14e21 button \"Allow\". It has NOT been done.\n…(approval apv_ffe82ed6519c). If the user types a reply instead, you receive their words." }] } }, "append"),
		entry("tool/call", 5, { ...at, callId: "c-help", name: "browser_takeover", arguments: JSON.stringify({ action: "request", reason: "Sign in" }) }),
		entry("tool/result", 6, { ...at, message: { source: { callId: "c-help" }, content: [{ type: "text", text: "Takeover requested for tab t_0123456789ab (profile default)." }] } }, "append"),
		entry("tool/call", 7, { ...at, callId: "c-cancel", name: "browser_takeover", arguments: JSON.stringify({ action: "cancel" }) }),
		entry("tool/result", 8, { ...at, message: { source: { callId: "c-cancel" }, content: [{ type: "text", text: "Cancelled." }] } }, "append"),
		entry("tool/call", 9, { ...at, callId: "c-obs", name: "browser_observe", arguments: "{}" }),
		entry("tool/result", 10, { ...at, message: { source: { callId: "c-obs" }, content: [{ type: "text", text: "Observation obs_1" }] } }, "append"),
	], false);
	assembler.activateTarget("chat");
	assembler.flush();
	const nodes = assembler.snapshot("chat");
	assert.deepEqual(nodes.map((n) => n.kind).sort(), [NODE.approval, NODE.takeover].sort(), "one block per approval and help request; none for other calls");
	assert.ok(nodes.every((n) => n.groupTree === "turn" && n.location.turn.turn === 1));
	assert.equal(nodes.find((n) => n.kind === NODE.approval).data.approval, "apv_ffe82ed6519c");
	assert.equal(nodes.find((n) => n.kind === NODE.takeover).data.block.kind, "tool-result");
	// History replays to the same blocks.
	const keys = nodes.map((n) => n.key).sort();
	assembler.flush();
	assert.deepEqual(assembler.snapshot("chat").map((n) => n.key).sort(), keys);
});
