import test from "node:test";
import assert from "node:assert/strict";
import { observationReader, failureKind } from "../lib/read-recovery.js";
import { setup } from "./harness.mjs";

test("only temporary, same-context, read-only failures retry once",async()=>{
	for(const mode of ["ok","off","navigation","control","owner","cancel","permanent","delay","twice"]) {
		const controller=new AbortController();
		const tab={tabId:"t",profile:"a",navSeq:1,owner:"a",controlEpoch:0};
		const service={config:{retryReads:mode!=="off"},tabs:new Map([["t",tab]]),profiles:new Map()};
		let calls=0;
		const backend={state:"running",async request(){
			if (++calls===2 && mode!=="twice")return "ok";
			if(mode==="navigation")tab.navSeq++;
			if(mode==="control")tab.controlEpoch++;
			if(mode==="owner")tab.owner="b";
			if(mode==="cancel")setTimeout(()=>controller.abort(),5);
			throw Object.assign(Error("read"),{code:mode==="permanent"?"DENIED":"TIMEOUT",retryAfterMs:mode==="delay"?5000:0});
		}};
		service.profiles.set("a",{backend});
		const read=observationReader(service,tab,backend,controller.signal);
		await assert.rejects(read("navigate",{},1000));
		if (mode==="ok") {
			assert.equal(await read("pageState",{},1000),"ok");
			await assert.rejects(read("controls",{},1000));
			assert.equal(calls,3);
		} else {
			await assert.rejects(read("previewDiagnostics",{},1000));
			assert.equal(calls,mode==="twice"?2:1,mode);
		}
	}
	assert.equal(failureKind({code:"STALE_REF"}),"invalid");
	assert.equal(failureKind({code:"OUTCOME_UNCERTAIN"}),"unknown");
});
test("browser observe recovers one transient worker read",async t=>{
	const h=await setup();t.after(()=>h.teardown());
	const c=h.caller("read"),s=h.service;
	h.file("local.html","<button>Test</button>");
	await s.openPreview(c,{path:"local.html"});
	const backend=await s.backendFor(s.ownTab(c));
	const request=backend.request.bind(backend);
	let count=0;
	backend.request=async(op,...args)=>{
		if(op==="pageState" && !count++)throw Object.assign(Error("temporary"),{code:"EAGAIN"});
		return request(op,...args);
	};
	assert.match(await s.observe(c,{}),/Test/);
	assert.equal(count,2);
	let snapshots=0;
	backend.request=async(op,params,opts)=>{
		if(op==="mcp" && params.tool==="browser_snapshot" && !snapshots++)throw Object.assign(Error("temporary"),{code:"ETIMEDOUT"});
		return request(op,params,opts);
	};
	assert.match(await s.observe(c,{}),/Test/);
	assert.equal(snapshots,2);
});

test("late first responses never issue fresh references after navigation or human input",async t=>{
	const h=await setup();t.after(()=>h.teardown());
	const c=h.caller("late"), s=h.service;
	h.file("page.html","<input aria-label='test'>");
	await s.openPreview(c,{path:"page.html"});
	const tab=s.ownTab(c),backend=await s.backendFor(tab),request=backend.request.bind(backend);
	const before=s.observations.size;
	for(const op of ["pageState","controls","textItems"]){
		backend.request=async (method,...args)=>{
			const result=await request(method,...args);
			if(method===op)s.noteHumanActivity(tab);
			return result;
		};
		await assert.rejects(s.observe(c,{mode:"interactive"}),{code:"STALE_OBSERVATION"});
		assert.equal(s.observations.size,before);
	}
	await assert.rejects(s.markedObservation(c,tab),{code:"STALE_OBSERVATION"});
	assert.equal(s.observations.size,before);
	backend.request=async(method,...args)=>{
		const result=await request(method,...args);
		if (method==="controls") tab.navSeq++;
		return result;
	};
	await assert.rejects(s.observe(c,{}),{code:"STALE_OBSERVATION"});
	assert.equal(s.observations.size,before);
});

test("snapshot first attempt reserves a second IPC allowance and respects the total deadline",async()=>{
	const tab={tabId:"t",profile:"p"},backend={state:"running"},timeouts=[];
	const service={config:{retryReads:true},tabs:new Map([["t",tab]]),profiles:new Map([["p",{backend}]]),
		snapshot:async(t,signal,timeout)=>{
			timeouts.push(timeout);
			if(timeouts.length===1)throw Object.assign(Error("timeout"),{code:"TIMEOUT"});
			return "fresh";
		}};
	const read=observationReader(service,tab,backend);
	assert.equal(await read("snapshot",{},25000),"fresh");
	assert.equal(timeouts.length,2);
	assert.ok(25000-(timeouts[0]+5000)-90>5100);
	assert.ok(timeouts[1]+5000<=25000);
});

test("native browser tool failures retain the structured code and readable message",async()=>{
	const {registerTools}=await import("../lib/tools.js");
	const {HarnessError}=await import("@deepseek-ai/dsh-llm");
	const map={};
	registerTools({tools:{register(def){map[def.name]=def}}},{async observe(){throw Object.assign(Error("sample"),{code:"STALE_REF"})}},{onCall:async()=>({})});
	await assert.rejects(map.browser_observe.execute({},{}),e=>e instanceof HarnessError && e.code==="STALE_REF" && e.message==="[STALE_REF] sample");
});
