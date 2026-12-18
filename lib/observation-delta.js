// Deltas reference exactly one complete tool result still on this session's
// surface. Only hashes and opaque element refs survive on the tab.
import { sha256 } from "./policy.js";

function visible(session, baseline) {
	const nodes = session.surface.nodes;
	for (let i = nodes.length - 1; i >= Math.max(0, nodes.length - 48); i--) {
		const event = session.eventAt(nodes[i]);
		if (event.type !== "tool/result" || event.surfaceOp !== "append") continue;
		const message = session.deriveEventMessage(event);
		if (message?.source?.kind !== "tool" || message.isError || message.content.length !== 1 ||
			message.toolCallId !== baseline.callId || message.source.callId !== baseline.callId) continue;
		const part = message.content[0];
		if (part.type === "text" && part.text.startsWith("Observation " + baseline.id + " ") &&
			sha256(part.text) === baseline.digest) return true;
	}
	return false;
}

export function observationDelta(tab, caller, scope, section, text, id) {
	const previous = tab.deltaBase;
	// Never chain patches. Even a reversion must be reported in full.
	delete tab.deltaBase;
	const session = caller.exec?.agent?.session;
	if (!section || !session || !caller.exec.callId || session.id !== caller.session || caller.exec.parent !== undefined ||
		section.rows.length > 256 || text.length < 900) return text;
	try {
		const key = sha256([caller.session, tab.tabId, tab.controlEpoch, scope]);
		const rows = new Map();
		for (const row of section.rows) {
			const ref = /^- ((?:f\d+)?e\d+) /.exec(row)?.[1];
			if (!ref || rows.has(ref)) return text;
			rows.set(ref, sha256(row));
		}
		if (previous?.key === key && visible(session, previous)) {
			const refs = [...rows.keys()];
			const keep = section.rows.filter((row, i) =>
				previous.rows.get(refs[i]) !== rows.get(refs[i]) || /\b(?:INVALID|focused|alert|dialog)\b/i.test(row));
			const missing = [...previous.rows.keys()].filter(ref => !rows.has(ref));
			const note = "Control changes since " + previous.id + ". " + (rows.size - keep.length) +
				" unchanged rows omitted. Use mode=interactive for a fresh list." +
				(missing.length ? "\nNo longer listed: " + missing.join(", ") : "");
			const short = section.prefix + [note, ...keep].join("\n") + text.slice(section.end);
			if (short.length < text.length * .8) return short;
		}
		tab.deltaBase = { key, id, rows, callId:caller.exec.callId, digest: sha256(text) };
	} catch { /* A host without session projections gets normal observations. */ }
	return text;
}
