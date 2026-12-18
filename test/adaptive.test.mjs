import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { setup, refOf } from "./harness.mjs";
import { RuntimeConfig } from "../lib/config.js";
import { parseSnapshot } from "../lib/mcp-parse.js";
import { renderObservation } from "../lib/observe.js";
import { ListSearch, pageKind, progress } from "../lib/adaptive.js";

test("structural layouts and adaptive priorities respect explicit reading order", () => {
	for (const [role, expected] of Object.entries({ article:"article", form:"form", grid:"table", dialog:"dialog", menu:"options", tab:"dashboard", generic:"interactive" })) {
		assert.equal(pageKind(parseSnapshot("- " + role + " [ref=e1]")), expected);
	}
	const snapshot = '- textbox "First" [ref=e1]\n- textbox "Second" [ref=e2]\n- textbox "Third" [ref=e3]';
	const adaptive = { kind: "form", changed: true, invalid: true };
	const before = renderObservation({ snapshot, adaptive });
	adaptive.previous = new Map([...before.nodes].map(([id,n]) => [id,n.signature]));
	const controls = { e2:{ shows:"new" }, e3:{ invalid:true } };
	const auto = renderObservation({ snapshot, controls, adaptive });
	assert.match(auto.text, /e3 textbox[\s\S]*e2 textbox[\s\S]*e1 textbox/);
	assert.match(renderObservation({ snapshot, controls }).text, /e1 textbox[\s\S]*e2 textbox[\s\S]*e3 textbox/);
});

test("loop checks distinguish consecutive, alternating and productive work", () => {
	const config = RuntimeConfig({});
	const tab = { owner:"a", navSeq:1, controlEpoch:0 };
	const check = (key, state) => progress(tab, "scroll", key, state, config);
	for (let i=0;i<12;i++) assert.equal(check("a", i), false);
	assert.deepEqual([1,2,3,4].map(() => check("a", 20)), [false,false,true,false]);
	tab.controlEpoch++;
	assert.deepEqual(["a","b","a","b","a","b"].map(k => check(k,20)), [false,false,false,false,false,true]);
	tab.navSeq++;
	assert.equal(check("a", 20), false);
	assert.equal(progress(tab, "fill", "e2", 0, { detectLoops:false }), null);
});

test("descending, mixed and repeated option windows use bounded seek or scan", () => {
	const search = new ListSearch();
	assert.equal(search.next(["20","19","18"], "12"), 0.5);
	search.position = 0.5;
	assert.equal(search.next(["14","13","12"], "9"), 0.75);
	assert.equal(search.next(["14","13","12"], "9"), 0);
	assert.equal(search.next(["x","y","a"], "z"), null);
	assert.equal(new ListSearch().next(["C","A","B"], "Z"), 0);
});

test("virtualized 10000-row list, repeated reads and privacy controls", { timeout: 45000 }, async t => {
	const h = await setup({ dropdownSteps: 18 });
	const server = createServer((req,res) => {
		res.setHeader("Content-Type","text/html");
		res.end(`<button onclick="show()">Choose item</button>
		<div hidden role="listbox" id="panel" style="height:160px;width:340px;overflow-y:auto" onscroll="draw()">
		<div id="spacer" style="height:320000px;position:relative"></div></div>
		<script>
		function show(){panel.hidden=false;panel.scrollTop=0;draw()}
		function draw(){
			const start=Math.floor(panel.scrollTop/32); spacer.replaceChildren();
			for(let i=start;i<Math.min(10000,start+6);i++){
				const row=document.createElement('div');row.setAttribute('role','option');row.textContent='Item '+i;
				row.style.cssText='position:absolute;width:300px;height:32px;top:'+i*32+'px';
				row.onclick=()=>{document.title='Selected '+i;panel.hidden=true};spacer.append(row);
			}
		}</script>`);
	});
	await new Promise(r=>server.listen(0,"127.0.0.1",r));
	t.after(async()=>{await h.teardown();server.close()});
	const s=h.service, a=h.caller("list-fixture");
	await s.openTab(a,{url:"http://127.0.0.1:"+server.address().port});
	const read=()=>s.observe(a,{});
	const o=await read(); await read();
	assert.match(await read(), /Progress check/);
	const file=join(s.root,"action-history.json");
	assert.equal(existsSync(file),false);
	s.config.persistProgress=true;
	const r=await s.act(a,{action:"select",ref:refOf(o,"button","Choose item"),value:"Item 8732"});
	assert.match(r,/Now: "Selected 8732"/);
	assert.deepEqual(JSON.parse(readFileSync(file)), [{action:"select",failed:false,stuck:false}]);
	// The first midpoint shows Item 5000, 5001, ... before the exact match.
	const again=await read();
	assert.match(await s.act(a,{action:"select",ref:refOf(again,"button","Choose item"),value:"Item 500"}), /Now: "Selected 500"/);
});

test("recovery respects identifiers, ambiguity, strict mode and opt-out", async t => {
	const h = await setup();
	t.after(() => h.teardown());
	const s = h.service, tab = s.newTabRecord("default", "tab", "test");
	const identity = { tag: "input", type: "text", id: "original" };
	let snapshot = '- textbox "Value" [ref=e2]\n- textbox "Value" [ref=e3]';
	s.snapshot = async () => snapshot;
	const controls = { e2: { identity }, e3: { identity: { ...identity, id: "other" } } };
	s.backendFor = async () => ({ request: async method => method === "controls" ? controls : {} });
	const recover = () => s.verifyTarget(tab, "e1", {role:"textbox", name:"Value", scope:parseSnapshot(snapshot).children[0].scope, identity}, undefined, {refind:true});
	s.config.recoveryStrictness = "strict";
	assert.equal((await recover()).ref, "e2");
	controls.e3.identity = identity;
	await assert.rejects(recover(), { code:"STALE_REF" });
	snapshot = '- textbox "Value" [ref=e2]';
	delete identity.id;
	await assert.rejects(recover(), { code:"STALE_REF" });
	s.config.recoveryStrictness = "conservative";
	assert.equal((await recover()).ref, "e2");
	s.config.recoverElements = false;
	await assert.rejects(recover(), { code:"STALE_REF" });
});
