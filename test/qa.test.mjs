import test from "node:test";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { setup, refOf, obsId } from "./harness.mjs";
import { qa } from "../lib/qa.js";
import { registerTools } from "../lib/tools.js";
import { summarize } from "../lib/qa-worker.js";

test("registered QA tool and bounded timing",()=>{
	const names=[];
	registerTools({tools:{register(t){names.push(t.name)}}},{});
	assert.ok(names.includes("browser_qa"));
	assert.equal(summarize({rows:[[0],[20],[80]]},40).gapsOverThreshold,1);
});
test("workspace QA with real preview, replay and native actions",async t=>{
	const h=await setup({qaSettle:40,qaEdge:640}); t.after(()=>h.teardown());
	const c=h.caller("a",{vision:true}), service=h.service;
	h.file("index.html", '<style>body{width:700px}button{width:29px;height:22px;transition:transform .28s}</style><button onclick="this.style.transform=\'translateX(65px)\'">Go</button>');
	await service.openPreview(c,{path:"index.html"});
	const run=async opts=>{
		const result=await qa(service,c,opts);
		assert.equal(!!result.image,opts.attach!==false && opts.samples!==0);
		return JSON.parse(result.text.split("\n")[1]);
	};
	const before=await run({action:"audit",attach:false});
	assert.ok(before.reports[0].findings.some(x=>x.reason==="small target"));
	const sizes=await run({action:"viewports",widths:[390,800],height:680});
	assert.deepEqual(sizes.reports.map(x=>x.width),[390,800]);
	assert.ok(sizes.reports[0].overflowPx>0);
	assert.equal((await run({action:"audit"})).reports[0].width,before.reports[0].width);
	assert.ok((await run({action:"compare",run:sizes.run})).difference.dimensionsChanged);
	await run({action:"region",run:sizes.run,frame:1,region:[0,0,60,60]});
	await assert.rejects(run({action:"frame",run:"../"}));
	await assert.rejects(run({action:"region",run:sizes.run,region:[0,0,5000,5000]}));
	const text=await service.observe(c,{});
	const ref=refOf(text,"button","Go"), observation=obsId(text);
	const motion=await run({action:"trace",duration_ms:1050,ref,observation,trigger:ref,samples:4});
	assert.ok(motion.timing.samples>3);
	assert.equal(motion.frameChanges.length,motion.frames.length-1);
	assert.match(await readFile(motion.viewer,"utf8"),/type="range"/);
	assert.ok(motion.timing.events.some(e=>e[1]==="transitionend"));
	assert.ok(motion.timing.last[1]>motion.timing.first[1]);
	assert.ok((await run({action:"compare",run:motion.run})).difference.changedPixels>0);
	const timing=await run({action:"trace",duration_ms:250,samples:0});
	assert.deepEqual(timing.frames,[]);
	assert.ok(timing.timing.samples>1);
	c.vision=false;
	assert.equal((await qa(service,c,{action:"audit"})).image,undefined);
	await assert.rejects(qa(service,h.caller("b"),{action:"frame",run:motion.run}));
});

import { motionMetrics, stateDelta } from "../lib/qa-analysis.js";
test("motion analysis adapts to cadence and excludes hidden frames",()=>{
	for(const dt of [8,16,33]){
		const rows=Array.from({length:12},(_,i)=>[i*dt,i,2,10,10,1]);
		assert.equal(motionMetrics({rows}).total,0);
		rows[11][0]+=200;
		rows[11][1]+=500;
		const a=motionMetrics({rows},[0,800]);
		assert.equal(a.medianMs,dt);
		assert.deepEqual(a.candidates[0].flags,["long interval","position jump"]);
		assert.equal(motionMetrics({rows,hidden:{11:true}}).total,0);
	}
	assert.equal(motionMetrics({rows:[]}).gapFraction,null);
	assert.equal(stateDelta(null,{}),undefined);
});
test("paired heights reveal an overlay and compare state without changing original dimensions",async t=>{
	const h=await setup({qaSettle:20,qaEdge:420});t.after(()=>h.teardown());
	const c=h.caller("short"), s=h.service;
	h.file("view.html",'<style>button{height:48px}aside{display:none}@media(max-height:400px){aside{display:block;position:fixed;inset:0;background:white}}</style><button>Open</button><aside aria-label="cover"></aside>');
	await s.openPreview(c,{path:"view.html"});
	const run=async args=>JSON.parse((await qa(s,c,args)).text.split("\n")[1]);
	const before=await run({action:"audit"});
	const out=await run({action:"viewports",sizes:["700x320","700x650"]});
	assert.equal(out.reports[0].findings.find(f=>f.cover==="cover").blockedFraction,1);
	assert.equal(out.reports[1].reachable,1);
	assert.equal(out.visual.length,2);
	assert.deepEqual((await run({action:"compare",run:out.run})).stateChange.reachable,[0,1]);
	assert.equal((await run({action:"audit"})).reports[0].height,before.reports[0].height);
	await assert.rejects(run({action:"viewports",sizes:["600x-1"]}));
});

test("abort restores preview dimensions before the next audit and a modal reports escaped focus",async t=>{
	const h=await setup({qaSettle:150}); t.after(()=>h.teardown());
	const c=h.caller("interrupt"),s=h.service;
	h.file("view.html",'<button autofocus>Outside</button><div role="dialog" aria-modal="true"><button>Inside</button></div>');
	await s.openPreview(c,{path:"view.html"});
	const audit=async()=>JSON.parse((await qa(s,c,{action:"audit"})).text.split("\n")[1]).reports[0];
	const before=await audit();
	assert.ok(before.focusOutsideModal);
	const controller=new AbortController();
	const pending=qa(s,c,{action:"viewports",sizes:["500x320","500x420"],signal:controller.signal});
	setTimeout(()=>controller.abort(),100);
	await assert.rejects(pending);
	const after=await audit();
	assert.deepEqual([after.width,after.height],[before.width,before.height]);
});

test("issue deltas retain duplicate counts, separate field boundaries and disclose limits",()=>{
	const item={reason:"small target",element:"button",label:"Open",container:"main"};
	const report=n=>({findings:Array.from({length:n},(_,index)=>({...item,index}))});
	const delta=stateDelta(report(3),report(1));
	assert.equal(delta.disappeared.length,2);
	assert.match(delta.matching,/Counts only/);
	assert.equal(stateDelta(report(1),report(3)).appeared.length,2);
	assert.equal(stateDelta(report(3),report(3)).appeared.length,0);
	assert.equal(stateDelta(report(0),report(9)).partial,true);
	assert.equal(stateDelta(report(8),report(0)).partial,false);
	assert.equal(stateDelta({...report(1),limited:true},report(1)).partial,true);
	assert.equal(stateDelta(report(1),{findings:[{...item,label:"Open main",container:""}]}).appeared.length,1);
});

test("two equally labelled small controls becoming one remain visible in QA",async t=>{
	const h=await setup({qaSettle:20,qaEdge:420});t.after(()=>h.teardown());
	const c=h.caller("duplicates"), s=h.service;
	h.file("repeat.html",'<style>button{height:15px;width:90px}@media(min-width:600px){button:first-child{height:60px}}</style><button>Open</button><button>Open</button>');
	await s.openPreview(c,{path:"repeat.html"});
	const run=async args=>JSON.parse((await qa(s,c,args)).text.split("\n")[1]);
	const out=await run({action:"viewports",sizes:["400x500","700x500"]});
	assert.deepEqual(out.recurring.find(g=>g.reason==="small target").counts.map(v=>v.count),[2,1]);
	const delta=(await run({action:"compare",run:out.run})).stateChange;
	assert.equal(delta.disappeared.filter(x=>x.includes("small target")).length,1);
});

test("pinned layouts survive rotation, skip mismatched sizes and disclose masked pixels and incompatibilities",async t=>{
	const h=await setup({qaSettle:10,qaKeep:1});t.after(()=>h.teardown());
	const c=h.caller("baseline"),s=h.service;
	const run=async args=>JSON.parse((await qa(s,c,{attach:false,...args})).text.split("\n")[1]);
	const preview=async color=>{
		h.file("baseline.html",'<style>body{margin:0}div{width:50px;height:50px;background:'+color+'}</style><div></div>');
		await s.openPreview(c,{path:"baseline.html"});
	};
	await preview("red");
	const a=await run({action:"audit"});
	assert.equal(a.reports[0].stability.changed,false);
	const {width:w,height:hgt}=a.reports[0];
	await assert.rejects(run({action:"pin",run:a.run,ignore:[0,0,w,hgt]}),/entire frame/);
	await assert.rejects(run({action:"pin",run:a.run,ignore:[0,0,9999,50]}));
	await run({action:"pin",run:a.run});
	const b=await run({action:"audit"});
	assert.equal((await run({action:"regression",run:b.run})).difference.changedPixels,0);
	const width=await run({action:"viewports",sizes:["420x360"]});
	assert.ok((await run({action:"regression",run:width.run})).skipped.includes("width"));
	await preview("blue");
	const current=await run({action:"audit"});
	const diff=await run({action:"regression",run:current.run});
	assert.ok(diff.difference.changedPixels>2000);
	assert.ok(diff.difference.regions.length>0);
	await run({action:"pin",run:a.run,ignore:[0,0,80,80]});
	const masked=await run({action:"regression",run:current.run});
	assert.equal(masked.difference.ignored,6400);
	assert.equal(masked.difference.changedPixels,0);
	assert.equal((await run({action:"baseline"})).baseline.run,a.run);
	await run({action:"unpin"});
	await assert.rejects(run({action:"regression",run:current.run}),/No baseline/);
});

test("only new evidence counts, derived sheets rotate independently and stale preview sources are disclosed",async t=>{
	const {readdir}=await import("node:fs/promises");
	const {dirname}=await import("node:path");
	const h=await setup({qaSettle:10,qaKeep:3});t.after(()=>h.teardown());
	const c=h.caller("pin"),s=h.service;
	const run=async (action,extra={})=>JSON.parse((await qa(s,c,{action,attach:false,...extra})).text.split("\n")[1]);
	h.file("page.html","<button>First</button>");
	await s.openPreview(c,{path:"page.html"});
	const oldest=await run("audit"), base=await run("audit");
	await run("pin",{run:base.run});
	await assert.rejects(run("regression",{run:base.run}),/separate capture/);
	await assert.rejects(run("compare",{run:base.run}),/distinct frames/);
	assert.match((await run("regression",{run:oldest.run})).skipped.join(" "),/follow baseline/);
	const current=await run("audit");
	const args={run:current.run};
	const first=await run("regression",args),again=await run("regression",args);
	assert.equal(first.difference.changedPixels,0);
	assert.match(first.freshness,/Entry HTML matches/);
	assert.equal(again.reused,true);
	assert.equal(again.sheet,first.sheet);
	assert.deepEqual(again.difference,first.difference);
	for(let i=0;i<10;i++) await run("region",{...args,region:[i,0,48,48]});
	const files=await readdir(dirname(first.sheet));
	assert.equal(files.filter(name=>name.endsWith(".jpg")).length,8);
	assert.equal(files.filter(name=>name.endsWith(".json")).length,8);
	assert.ok((await readFile(current.sheet)).length>0);
	h.file("page.html","<button>Changed</button>");
	assert.match((await run("regression",args)).skipped.join(" "),/reload and recapture/);
	const stillOld=await run("audit");
	assert.match((await run("regression",{run:stillOld.run})).skipped.join(" "),/reload and recapture/);
});
