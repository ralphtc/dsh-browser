import test from "node:test";
import assert from "node:assert/strict";
import { setup, obsId, refOf } from "./harness.mjs";
import { observationDelta } from "../lib/observation-delta.js";

function fixture() {
	const events = [];
	const session = { id:"fixture", surface:{nodes:[]}, eventAt:n=>events[n], deriveEventMessage:e=>e.message };
	const caller = {session:session.id,exec:{agent:{session},callId:"call1"}};
	function show(text) {
		session.surface.nodes.push(events.length);
		events.push({type:"tool/result",surfaceOp:"append",message:{toolCallId:caller.exec.callId,source:{kind:"tool",callId:caller.exec.callId},content:[{type:"text",text}]}});
	}
	return {caller,session,show};
}

test("only a complete, still-visible observation can back a one-step change list",()=>{
	const {caller,session,show}=fixture();
	const tab={tabId:1,controlEpoch:0};
	const rows=Array.from({length:60},(_,i)=>"- e"+i+" textbox Long label "+i);
	rows[3]+=" INVALID";
	const view=(id,scope=1)=>{
		const prefix="Observation "+id+" of tab 1\n";
		const body=prefix+rows.join("\n");
		return observationDelta(tab,caller,scope,{prefix,end:body.length,rows},body+"\nAlert retained",id);
	};
	const base=view("obs_1");
	show(base);
	rows[1]+=" updated";
	rows.pop();
	const short=view("obs_2");
	assert.match(short,/obs_1.*unchanged rows omitted/);
	assert.match(short,/updated/); assert.match(short,/INVALID/);
	assert.match(short,/No longer listed: e59/);
	assert.match(short,/Alert retained/);
	assert.equal(view("obs_3").includes("omitted"),false);
	session.surface.nodes=[];
	assert.match(view("obs_4"),/Long label 30/);
	show(view("obs_5"));
	tab.controlEpoch++;
	assert.match(view("obs_6"),/Long label 30/);
	show(view("obs_7"));
	assert.match(view("obs_8",2),/Long label 30/);
	show(view("obs_9")+" modified");
	assert.match(view("obs_10"),/Long label 30/);
	show(view("obs_11"));
	caller.exec.parent={};
	assert.match(view("obs_12"),/Long label 30/);
});

test("workspace preview changes keep actionable fresh refs and explicit interactive mode returns all controls",async t=>{
	const h=await setup(); t.after(()=>h.teardown());
	const {caller,show}=fixture();
	const c=h.caller(caller.session,{exec:caller.exec});
	h.file("test.html",'<button onclick="this.textContent=\'Changed\'">Original</button>'+
		Array.from({length:42},(_,i)=>"<button>Useful button label "+i+"</button>").join(""));
	await h.service.openPreview(c,{path:"test.html"});
	const full=await h.service.observe(c,{mode:"auto"});
	show(full);
	c.exec.callId="call2";
	await h.service.act(c,{action:"click",observation:obsId(full),ref:refOf(full,"button","Original")});
	const delta=await h.service.observe(c,{mode:"auto"});
	assert.match(delta,/unchanged rows omitted/);
	assert.ok(refOf(delta,"button","Changed"));
	assert.ok(delta.length<full.length*.8);
	const all=await h.service.observe(c,{mode:"interactive"});
	assert.match(all,/Useful button label 40/);
	assert.doesNotMatch(all,/unchanged rows omitted/);
	t.diagnostic("Full "+full.length+" characters, change report "+delta.length);
});
