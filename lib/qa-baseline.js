// One pinned layout per session. Ordinary age expiry still applies.
import { readFile, writeFile, rename, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export async function pinned(base) {
	try {
		const pin=JSON.parse(await readFile(join(base,"baseline.json"),"utf8"));
		if (/^qa_[a-f0-9]{24}$/.test(pin.run) && Number.isInteger(pin.frame)) {
			await access(join(base,pin.run,pin.frame+".jpg"));
			return pin;
		}
	} catch (err) { if (err.code!=="ENOENT") throw err; }
}
export async function pinLayout(base,report,frame,ignore=[]) {
	const layout=report.reports?.[frame];
	if (!layout?.capture || !report.pageKey || !["viewports","audit"].includes(report.action))
		throw Error("Pin a frame from a recent detailed audit or viewport run.");
	if (!layout.stability?.settled || !layout.capture.fontsReady)
		throw Error("Layout or fonts still settling. Capture again before pinning.");
	if (!Array.isArray(ignore) || ignore.length>32 || ignore.length%4 || !ignore.every(Number.isInteger))
		throw Error("Use at most eight x,y,width,height rectangles.");
	const masks=[];
	for(let i=0;i<ignore.length;i+=4) {
		const [x,y,w,h]=ignore.slice(i,i+4);
		if (x<0 || y<0 || w<1 || h<1 || x+w>layout.width || y+h>layout.height)
			throw Error("Ignored region outside viewport.");
		masks.push([x,y,w,h]);
	}
	// Check coverage by vertical strips to reject overlapping full masks.
	const cuts=[0,layout.width,...masks.flatMap(([x,,w])=>[x,x+w])];
	if (cuts.filter(x=>x<layout.width).every(x=>{
		let end=0;
		for(const [left,top,w,h] of masks.toSorted((a,b)=>a[1]-b[1]))
			if (left<=x && x<left+w && top<=end) end=Math.max(end,top+h);
		return end>=layout.height;
	})) throw Error("Ignored regions cover the entire frame.");
	const pin={run:report.run,frame,masks,width:layout.width,height:layout.height};
	const tmp=join(base,randomUUID()+".tmp");
	await writeFile(tmp,JSON.stringify(pin),{mode:0o600,flag:"wx"});
	await rename(tmp,join(base,"baseline.json"));
	return pin;
}
export const unpin=base=>rm(join(base,"baseline.json"),{force:true});

export function incompatible(prior,first,report,last) {
	const a=prior.reports?.[first], b=report.reports?.[last];
	if (!a?.capture || !b?.capture || !["viewports","audit"].includes(report.action))
		return ["detailed layout capture required"];
	const reasons=[];
	if (!prior.pageKey || prior.pageKey!==report.pageKey || a.route!==b.route) reasons.push("different preview or route");
	if (prior.threshold!==report.threshold) reasons.push("target threshold changed");
	for (const key of ["width","height"]) if (a[key]!==b[key]) reasons.push(key);
	for (const key of ["pixelRatio","theme","motion","scrollX","scrollY","scale"])
		if (JSON.stringify(a.capture[key])!==JSON.stringify(b.capture[key])) reasons.push(key);
	if (a.focus!==b.focus || JSON.stringify(a.panels)!==JSON.stringify(b.panels)) reasons.push("focus or panels changed");
	if (!a.capture.fontsReady || !b.capture.fontsReady) reasons.push("fonts pending");
	if (!a.stability?.settled || !b.stability?.settled) reasons.push("layout moving");
	return reasons;
}
