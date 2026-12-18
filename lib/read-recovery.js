import { setTimeout as delay } from "node:timers/promises";
import { BrowserError } from "./backend.js";

const safe=new Set(["pageState","controls","previewDiagnostics","snapshot"]);
const temporary=new Set(["TIMEOUT","ETIMEDOUT","EAGAIN","EBUSY","ECONNRESET"]);
export function failureKind(error) {
	const code=error?.code;
	if (error?.name==="AbortError" || code==="ABORTED" || code==="ABORT_ERR") return "cancelled";
	if (/DENIED|REJECTED|APPROVAL|HUMAN_CONTROL|BLOCKED/.test(code)) return "denied";
	if (/^BAD_|INVALID|STALE|NOT_FOUND/.test(code)) return "invalid";
	if (temporary.has(code)) return "temporary";
	return "unknown";
}

// A single retry budget for the whole observation. The worker method is
// allowlisted here so no future click, navigation or submit can be replayed.
export function observationGuard(service,tab,backend,signal) {
	const {navSeq,controlEpoch,owner,tabId}=tab;

	const current=()=>service.tabs.get(tabId)===tab && !tab.human && tab.owner===owner &&
		tab.controlEpoch===controlEpoch && tab.navSeq===navSeq &&
		service.profiles.get(tab.profile)?.backend===backend && backend.state==="running";
	return state=>{
		signal?.throwIfAborted();
		if (!current() || (state?.navSeq!==undefined && state.navSeq!==navSeq))
			throw new BrowserError("STALE_OBSERVATION","Tab changed during observation. Observe again before acting.");
	};
}

export function observationReader(service,tab,backend,signal) {
	const guard=observationGuard(service,tab,backend,signal);
	let available=service.config.retryReads;
	const read=async (op,params,budget)=>{
		if (!safe.has(op)) throw Error("Unsupported observation read.");
		guard();
		const deadline=performance.now()+budget;
		// snapshot() routes through MCP with a fixed 5 s outer IPC allowance.
		const minimum=op==="snapshot"?5100:100;
		const send=timeoutMs=>op==="snapshot" ? service.snapshot(tab,signal,timeoutMs-5000)
			: backend.request(op,{...params,tabId:tab.tabId},{signal,timeoutMs});
		// Reserve the fixed IPC allowance on both snapshot attempts.
		const allowance=op==="snapshot"?5000:0;
		const first=available ? allowance+Math.ceil((budget-2*allowance)*.75) : budget;
		try {
			const value=await send(first);
			guard(op==="pageState"?value:undefined);
			return value;
		}
		catch (err) {
			guard();
			if (!available || failureKind(err)!=="temporary") throw err;
			available=false;
			const pause=Math.max(90,Number(err.retryAfterMs??0));
			if (!Number.isFinite(pause) || performance.now()+pause+minimum>=deadline) throw err;
			await delay(pause,undefined,{signal});
			const left=Math.floor(deadline-performance.now());
			guard();
			if (left<minimum) throw err;
			let result;
			try { result=await send(left); }
			catch (last) {
				guard();
				if (failureKind(last)!=="temporary") throw last;
				throw new BrowserError(last.code,"Observation read failed twice. Check tab status before observing again. No input was sent.");
			}
			guard(op==="pageState"?result:undefined);
			return result;
		}
	};
	read.assertCurrent=guard;
	return read;
}
