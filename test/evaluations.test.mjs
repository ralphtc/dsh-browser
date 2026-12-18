import test from "node:test";
import assert from "node:assert/strict";
import { setup,obsId } from "./harness.mjs";
import { qa,compareTrace } from "../lib/qa.js";

test("preview task: reproduce focus travel, cancellation and scroll without sending text", async t=>{
	const h=await setup({qaKeep:1}); t.after(()=>h.teardown());
	const c=h.caller("a"), s=h.service;
	h.file("index.html",'<style>body{height:300vh}div{transition:transform 2s}button:focus+div{transform:translateX(60px)}</style><button autofocus>Start</button><button>Other</button><div>Panel</div><script>document.onkeydown=e=>{if(e.key==="Escape")window.scrollBy(0,120)}</script>');
	await s.openPreview(c,{path:"index.html"});
	const run=async opts=>JSON.parse((await qa(s,c,{action:"trace",duration_ms:1700,samples:0,attach:false,...opts})).text.split("\n")[1]);
	const observation=obsId(await s.observe(c,{}));
	for(const keys of [[],["Enter"],["Tab","A"],Array(13).fill("Tab")]) await assert.rejects(run({keys,observation}),/Keyboard/);
	await assert.rejects(run({keys:["Tab","Escape"],duration_ms:200,interval_ms:400}),/duration_ms/);
	s.config.qaKeys=false;
	await assert.rejects(run({keys:["Tab"]}),/Keyboard/);
	s.config.qaKeys=true;
	const opts={keys:["Tab","Shift+Tab"],interval_ms:240};
	const a=await run(opts);
	assert.equal(a.timing.sameFocusNode,true);
	assert.deepEqual(a.timing.keyEvents.map(e=>e[1]),opts.keys);
	assert.ok(a.timing.focusPath.length>=2);
	assert.ok(a.timing.cancelEvents>=1);
	assert.equal(typeof a.timing.before.reduced,"boolean");
	const b=await run({...opts,other:a.run});
	assert.equal(b.traceComparison.current.sameFocusNode,true);
	const changed=await run({keys:["Escape"],other:b.run});
	assert.ok(changed.traceComparison.unavailable);
	assert.equal(changed.timing.after.scroll[1],120);
	const initial=a.timing.before.reduced;
	const forced=await run({duration_ms:300,reduced_motion:!initial});
	assert.equal(forced.timing.reducedMotion,!initial);
	const restored=await run({duration_ms:300,other:forced.run});
	assert.equal(restored.timing.reducedMotion,initial);
	assert.ok(restored.traceComparison.unavailable);
	const old=s.actLocked.bind(s);
	let count=0;
	s.actLocked=async (caller,tab,args)=>{ count++; const res=await old(caller,tab,args); tab.controlEpoch++; return res; };
	await assert.rejects(run(opts),/Control changed/);
	assert.equal(count,1);
});
test("withhold comparison on mismatched route, conditions or unobserved input",()=>{
	const r={plan:{keys:["Tab"]},timing:{before:{reduced:true},keyEvents:[[30,"Tab"]]},startRoute:"a"};
	for(const change of [{startRoute:"b"},{routeChanged:true},{timing:{...r.timing,before:{reduced:false}}},{timing:{...r.timing,keyEvents:[]}}])
		assert.ok(compareTrace(r,{...r,...change}).unavailable);
});
