import { qa } from "./qa.js";
// Model-facing browser tools. Every call is bound to the calling DSH session;
// there is no raw MCP, CDP or JavaScript evaluation tool.

import { defineTool } from "@deepseek-ai/dsh-tools";
// Preserve the host's native failure identity when available. Standalone
// callers still receive the same readable message.
const { HarnessError = Error } = await import("@deepseek-ai/dsh-llm").catch(()=>({}));

const TEXT = { schema: { type: "string" }, render: (_args, value) => [{ type: "text", text: value }] };

const IMAGE_SCHEMA = {
	type: "object", additionalProperties: false,
	properties: {
		attachmentId: { type: "string", required: true },
		mediaType: { type: "string", required: true },
		bytes: { type: "integer", required: true },
		width: { type: "integer", required: true },
		height: { type: "integer", required: true },
		name: { type: "string" },
		originalDimensions: { type: "object", additionalProperties: false, properties: { width: { type: "integer", required: true }, height: { type: "integer", required: true } } },
	},
};

const tab = { type: "string", description: "Tab id from browser_tabs; omit for your current tab." };
const observation = { type: "string", description: "Observation id (obs_…) your element refs come from. Optional: without it, the tab's latest observation is used. Either way the element is checked against the live page first." };
const workflow = { type: "string", description: "Workflow id (wf_…) to record this action in." };

export function registerTools(ctx, service, { onCall, guidance } = {}) {
	const call = (fn) => async (args, exec) => {
		try {
			const caller = await onCall(exec);
			return await fn(caller, { ...args, signal: exec.signal });
		} catch (err) {
			const code = err?.name==="AbortError" ? "ABORTED" :
				typeof err?.code==="string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(err.code) ? err.code : "BROWSER_ERROR";
			throw new HarnessError(`[${code}] ${err?.message ?? err}`,code);
		}
	};
	const disposers = [];
	// Every browser tool carries the same guidance, so DSH renders the one guide
	// while the viewing agent can reach any of them (directly or in PTC programs).
	const reg = (def) => disposers.push(ctx.tools.register(defineTool(guidance ? { ...def, guidance } : def)));

	reg({
		name: "browser_controls",
		description: "Show the browser controls card (remote access, show window, site sign-in) when the user wants to see or control the browser. Do not paste URLs.",
		parameters: { tab },
		output: TEXT,
		isConcurrencySafe: () => true,
		execute: call((caller, a) => service.controls(caller, a)),
	});

	reg({
		name: "browser_status",
		description: "Show the browser backend, profiles, your tabs, takeover state, active workflows, and whether screenshots can be sent to the current model.",
		parameters: {},
		output: TEXT,
		isConcurrencySafe: () => true,
		execute: call((caller) => service.status(caller)),
	});

	reg({
		name: "browser_tabs",
		description: "Manage your browser tabs. action: list | new (optional url, profile) | select (tab) | close (tab). Tabs are private to this session; popups opened by your tabs are yours too.",
		parameters: {
			action: { type: "string", enum: ["list", "new", "select", "close"], required: true },
			tab,
			url: { type: "string", description: "http(s) URL for action=new." },
			profile: { type: "string", description: "Browser profile for action=new (default from settings). Profiles keep their own logins." },
		},
		output: TEXT,
		timeoutMs: 120_000,
		execute: call((caller, a) => {
			if (a.action === "list") return service.listTabs(caller);
			if (a.action === "new") return service.openTab(caller, a);
			if (a.action === "select") return service.selectTab(caller, a.tab);
			return service.closeTab(caller, a);
		}),
	});

	reg({
		name: "browser_navigate",
		description: "Navigate a tab: give url (http/https), or direction back | forward | reload. Earlier observations become stale.",
		parameters: { tab, url: { type: "string" }, direction: { type: "string", enum: ["back", "forward", "reload"] } },
		output: TEXT,
		timeoutMs: 150_000,
		execute: call((caller, a) => service.navigate(caller, a)),
	});

	reg({
		name: "browser_preview",
		description: "Run workspace code in isolation. Give exactly one of path or url. Start a project's local server in the background before passing its URL. Other origins and WebSockets are blocked. After edits use browser_navigate direction=reload and browser_observe mode=diagnostics for script errors and failed loads. A new preview replaces this session's prior preview.",
		parameters: {
			path: { type: "string", description: "Absolute or workspace-relative path to an .html or .htm file. Leave out when giving url." },
			url: { type: "string", description: "Address of a page served by a web server on this computer: http://127.0.0.1:PORT/..., http://localhost:PORT/... or http://[::1]:PORT/. Leave out when giving path." },
			assets_dir: { type: "string", description: "With path only: an output subfolder containing the HTML file and its relative assets. By default only the HTML file is served." },
			query: { type: "string", description: "Optional query string and/or #fragment added to the page address, e.g. \"?selftest\" or \"?seed=42#debug\". A ? or # at the end of path works too." },
		},
		output: TEXT,
		timeoutMs: 120_000,
		execute: call((caller, a) => service.openPreview(caller, a)),
	});

	reg({
		name: "browser_observe",
		description: "Read untrusted page data. Cite the observation id and live refs for actions. Re-observe after navigation or stale refs. Modes include auto (adaptive, may omit unchanged controls), interactive (controls and headings), form (editable fields and buttons, invalid first), text (reading order with refs, query returns matching cards), full and preview diagnostics.",
		parameters: {
			tab,
			mode: { type: "string", enum: ["auto", "interactive", "form", "text", "full", "diagnostics"], description: "Diagnostics reports JavaScript errors, console warnings and failed loads for a browser_preview tab." },
			query: { type: "string", description: "Only elements/text containing this text." },
			focus: { type: "string", description: "Element ref whose subtree to observe (e.g. a form or dialog)." },
			max_chars: { type: "integer", description: "Smaller cap for this observation." },
			text_offset: { type: "integer", description: "Continue page text from this offset (mode=text)." },
		},
		output: TEXT,
		timeoutMs: 60_000,
		execute: call((caller, a) => service.observe(caller, { ...a, maxChars: a.max_chars, textOffset: a.text_offset ?? 0 })),
	});

	// What a click is meant to do, when the page alone cannot tell (for example a
	// script button outside any form). It never lowers what the page's structure shows.
	const intent = { type: "string", enum: ["open", "sign_in", "create_account", "accept_terms", "next_step", "save", "remove", "submit", "pay"], description: "Honest effect of click or Enter for approval rules. open sends no typed data. sign_in includes verification and account recovery. next_step advances a form, save commits part, submit is final. Never overrides page evidence." };

	reg({
		name: "browser_act",
		description: "Use latest ref. fill sets value, type sends keys. type/press without ref target focus. select uses values for native or custom lists, searches and verifies, preferring exact labels and refusing ambiguous partials. date takes YYYY-MM-DD or YYYY-MM for months. scroll by direction and amount in screens within ref panel or page, ref alone reveals it. fill_form sets multiple fields by kind or override, using option text, ISO dates or true/false. Reobserve stale refs. Consequential actions follow user approval rules. For passwords/codes use known credentials only, otherwise ask or use browser_takeover. Navigation returns the new page.",
		parameters: {
			tab, observation,
			action: { type: "string", enum: ["click", "double_click", "fill", "clear", "type", "select", "date", "check", "uncheck", "press", "hover", "scroll", "fill_form"], required: true },
			ref: { type: "string", description: "Element ref such as e12 or f1e3." },
			value: { type: "string" },
			values: { type: "array", items: { type: "string" } },
			key: { type: "string", description: "Key name, e.g. Enter, Tab, Escape, ArrowDown." },
			direction: { type: "string", enum: ["up", "down", "left", "right"] },
			amount: { type: "number" },
			fields: { type: "array", items: { type: "object", additionalProperties: false, properties: { ref: { type: "string", required: true }, value: { type: "string", required: true }, action: { type: "string", enum: ["fill", "select", "date", "check"] } } } },
			workflow,
			resubmit: { type: "boolean", description: "Only after you verified an earlier attempt did NOT go through." },
			intent,
		},
		output: TEXT,
		timeoutMs: 300_000,
		execute: call((caller, a) => service.act(caller, a)),
	});

	reg({
		name: "browser_upload",
		description: "Upload one authorized workspace or configured-folder file via the field/button ref. Disclosure requires approval unless already granted for this conversation. Pass returned ask_user_question arguments unchanged. The browser executes on approval and reports the outcome. Never replay. Use document for a recorded workflow file or expected_sha256 to reject changes.",
		parameters: {
			tab, observation,
			ref: { type: "string", description: "The file field or upload button from your latest observation. Leave it out when a file chooser is already open (after clicking an upload button)." },
			path: { type: "string", description: "File path (relative to the workspace or absolute)." },
			preview_download: {type:"string",description:"Instead of path, return the latest browser_wait download token to the same isolated preview tab once. Requires approval."},
			cancel: { type: "boolean", description: "Close an open file chooser without choosing a file." },
			document: { type: "string", description: "Label of a document recorded with browser_workflow add_document." },
			expected_sha256: { type: "string" },
			workflow,
		},
		output: TEXT,
		timeoutMs: 300_000,
		execute: call((caller, a) => service.upload(caller, a)),
	});

	reg({
		name: "browser_dialog",
		description: "Answer a JavaScript alert/confirm/prompt/beforeunload dialog on a tab. Confirmations of consequential actions pause for approval.",
		parameters: { tab, accept: { type: "boolean", required: true }, prompt_text: { type: "string" } },
		output: TEXT,
		timeoutMs: 300_000,
		execute: call((caller, a) => service.dialog(caller, a)),
	});

	reg({
		name: "browser_qa",
		description: "Visual QA of your own browser_preview tab. audit checks layout, pointer targets, focus candidates, text contrast and resources. Use trace keys for actual traversal. page scrolls through 2–6 samples. media seeks the first ready visible video (optionally within ref) for 2–8 samples or explicit times. Both attempt to restore state. measure takes an observation ref. viewports sweeps then restores. resize holds one sizes pair for interactive preview steps until reset_size. trace records motion of ref, optionally clicking trigger via the normal approval path. samples=0 measures timing without screenshots. Use the returned run for frame, region or compare. Compare uses first and last frames by default. On request pin an approved audit/viewports run and frame as the session baseline. Use regression with a new run, baseline to inspect or unpin to clear. Findings need review.",
		parameters: { tab, observation, ref: { type: "string" }, trigger: { type: "string", description:"Observation ref to click once in trace." },
			reduced_motion:{type:"boolean",description:"Trace only. Temporarily emulate reduced motion (true) or no preference (false) in this preview. Omit for current setting."},
			keys:{type:"array",items:{type:"string"},description:"Trace only, after observing. Send 1–12 Tab, Shift+Tab or Escape instead of a click. May change preview state."},
			interval_ms:{type:"integer",description:"Pause between keys, 40–800 ms. Allow time for each action in duration_ms."},
			action: { type: "string", required: true, enum: ["audit","measure","viewports","resize","reset_size","trace","page","media","frame","region","compare","pin","unpin","baseline","regression"] },
			times:{type:"array",items:{type:"number"},description:"Media only, 1–8 timestamps in seconds."}, sizes:{type:"array",items:{type:"string"},description:"1–10 WIDTHxHEIGHT pairs instead of widths/height. Width 240–3840, height 240–2560. Separate height up to 2160."}, widths: {type:"array",items:{type:"integer"}}, height:{type:"integer"}, duration_ms:{type:"integer"}, samples:{type:"integer"}, detail:{type:"integer",description:"Evidence maximum edge, 320–2400 CSS pixels."},
			ignore:{type:"array",items:{type:"integer"},description:"Pin only. Up to 8 ignored pixel regions as flat x,y,width,height groups. Images remain unredacted."},
			run:{type:"string"}, other:{type:"string",description:"Optional before run for compare or repeated trace. Repeat inputs explicitly with fresh refs."}, before:{type:"integer"}, frame:{type:"integer"},
			region:{type:"array",items:{type:"integer"},description:"x,y,width,height of a crop in CSS pixels."}, attach:{type:"boolean"} },
		output: {
			schema: { type: "object", additionalProperties: false, properties: { text: { type: "string", required: true }, image: IMAGE_SCHEMA, images: { type: "array", items: IMAGE_SCHEMA } } },
			render: (_args, value) => [{ type: "text", text: value.text }, ...[value.image, ...(value.images ?? [])].filter(Boolean).map((attachment) => ({ type: "image", attachment }))],
		},
		timeoutMs: 90000,
		execute: call((caller,a)=>qa(service,caller,a)),
	});

	reg({
		name: "browser_screenshot",
		description: "Save a viewport or element JPEG with id, size and scroll position. Attaches when vision and settings allow. Use attach=false for records. screens captures 2–4 views from here or from_top and restores scroll. full_page can flicker and tall images stay on disk. Prefer browser_observe for text.",
		parameters: { tab, full_page: { type: "boolean" }, ref: { type: "string" }, observation,
			screens: { type: "integer", description: "Consecutive screens to capture by scrolling (2-4; more is capped at 4), each a normal viewport picture; stops at the end of the page. No ref labels or coordinate actions on these." },
			from_top: { type: "boolean", description: "With screens: start at the top of the page instead of the current scroll position." },
			attach: { type: "boolean", description: "true or omitted: request the image in the tool result for immediate visual inspection. false: save to disk only for records or evidence." },
			marks: { type: "boolean", description: "Label controls with refs (default on for attachments). Saved originals normally stay clean. marks=false omits labels. Act by ref." } },
		output: {
			schema: { type: "object", additionalProperties: false, properties: { text: { type: "string", required: true }, image: IMAGE_SCHEMA, images: { type: "array", items: IMAGE_SCHEMA } } },
			render: (_args, value) => [{ type: "text", text: value.text }, ...[value.image, ...(value.images ?? [])].filter(Boolean).map((attachment) => ({ type: "image", attachment }))],
		},
		timeoutMs: 90_000,
		execute: call(async (caller, a) => {
			const res = await service.screenshot(caller, a);
			return { text: res.text, ...(res.image ? { image: res.image } : {}), ...(res.images?.length ? { images: res.images } : {}) };
		}),
	});

	reg({
		name: "browser_pointer",
		description: "Pointer action at viewport coordinates from a recent viewport screenshot (screenshot id required; rejected if the page, scroll or viewport changed or the screenshot is too old). action: click | double_click | move | wheel (delta_y). Use only when structured refs cannot reach a control; to scroll a list or panel use browser_act scroll (with a ref in it), not wheel. Clicks are reviewed like browser_act clicks.",
		parameters: {
			tab,
			screenshot: { type: "string", required: true },
			action: { type: "string", enum: ["click", "double_click", "move", "wheel"] },
			x: { type: "number", required: true }, y: { type: "number", required: true },
			delta_y: { type: "number" },
			workflow, resubmit: { type: "boolean" }, intent,
			exact: { type: "boolean", description: "Click exactly at x,y. By default a click that lands just beside a small control (an icon, a round button) goes to that control's centre, and the result says so." },
		},
		output: TEXT,
		timeoutMs: 300_000,
		execute: call((caller, a) => service.pointer(caller, a)),
	});

	reg({
		name: "browser_wait",
		description: "Wait (bounded, at most the configured maximum) for: text | text_gone (value) | url (value substring) | navigation | download | dialog | human_return. Returns as soon as the condition holds, or reports a timeout.",
		parameters: {
			tab,
			for: { type: "string", enum: ["text", "text_gone", "url", "navigation", "download", "dialog", "human_return"], required: true },
			value: { type: "string" },
			inspect: { type:"boolean", description:"Preview download only. Include up to 1024 bytes of untrusted text for common text formats." },
			timeout_s: { type: "number" },
		},
		output: TEXT,
		timeoutMs: 150_000,
		execute: call((caller, a) => service.wait(caller, a)),
	});

	reg({
		name: "browser_takeover",
		description: "Hand a tab to the user: action=request (with reason, e.g. sign in to a site, also one that refuses this browser, enter a verification code sent to the user, solve a CAPTCHA, enter payment details, check a visual control) brings the tab to the front of the browser window on the user's computer and shows a card in the chat asking the user to do it, with Done and Cancel buttons. For a sign-in the card also offers a normal browser, which sites usually accept. Continue other work: you get a message when the user is done (observe again) or Cancel (they won't do it). action=cancel withdraws a request the user has not started on.",
		parameters: { action: { type: "string", enum: ["request", "cancel"], required: true }, tab, reason: { type: "string" } },
		output: TEXT,
		execute: call((caller, a) => a.action === "cancel" ? service.cancelTakeover(caller, a) : service.requestTakeover(caller, a)),
	});

	reg({
		name: "browser_workflow",
		description: "Durable checkpoints for multi-step browser work that survive compaction and restarts. action: start (name, note) | checkpoint (id, step, note, questions[], answers[{id,answer}]) | get (id) | list | add_document (id, label, path, expected_sha256: records the file's SHA-256 so uploads can require the unchanged original) | record_outcome (id, attempt, outcome: confirmed_submitted|not_submitted|unknown, note — after inspecting the site) | finish (id, outcome finished|abandoned) | adopt (id, moves a workflow from another session after approval). After resuming, re-observe the live page; saved progress is not proof of page state.",
		parameters: {
			action: { type: "string", enum: ["start", "checkpoint", "get", "list", "add_document", "record_outcome", "finish", "adopt"], required: true },
			id: { type: "string" }, name: { type: "string" }, step: { type: "string" }, note: { type: "string" },
			profile: { type: "string" }, tab,
			questions: { type: "array", items: { type: "string" } },
			answers: { type: "array", items: { type: "object", additionalProperties: false, properties: { id: { type: "string", required: true }, answer: { type: "string", required: true } } } },
			label: { type: "string" }, path: { type: "string" }, expected_sha256: { type: "string" },
			attempt: { type: "string" }, outcome: { type: "string" },
		},
		output: TEXT,
		timeoutMs: 60_000,
		execute: call((caller, a) => service.workflow(caller, a)),
	});

	return () => { for (const d of disposers.splice(0)) try { d?.(); } catch { /* disposed */ } };
}

export const TOOL_NAMES = ["browser_controls", "browser_status", "browser_tabs", "browser_navigate", "browser_preview", "browser_observe", "browser_act", "browser_upload", "browser_dialog", "browser_qa", "browser_screenshot", "browser_pointer", "browser_wait", "browser_takeover", "browser_workflow"];
