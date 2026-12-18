import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {setup,refOf,obsId} from "./harness.mjs";
import {qa} from "../lib/qa.js";

test("preview checks distinguish hidden keyboard targets from visible text and scroll evidence",async t=>{
	const h=await setup({viewportWidth:400,viewportHeight:600,qaSettle:80,qaEdge:640});
	t.after(()=>h.teardown());
	const c=h.caller("qa",{vision:true}),s=h.service;
	const run=async args=>JSON.parse((await qa(s,c,args)).text.split("\n")[1]);
	h.file("index.html",`<style>body{margin:0;color:white;background:#101010}
	nav{opacity:0}section{margin-top:800px;height:500px;color:#161616}
	</style><button>Open</button><nav><a href="#a">Link</a></nav>
	<div inert style="opacity:0"><button>Disabled</button></div>
	<div style="display:none"><button>Gone</button></div>
	<input type=password><section>Almost invisible</section>`);
	const open=await s.openPreview(c,{path:"index.html"});
	assert.match(open,/1 transparent tab stops/);
	const obs=await s.observe(c,{});
	assert.doesNotMatch(obs,/Saved logins/);
	assert.ok(!existsSync(join(h.workspace,".dsh-browser","credentials.md")));
	const trace=await run({action:"trace",keys:["Tab","Tab","Tab","Shift+Tab","Escape"],observation:obsId(obs),duration_ms:1800,samples:0});
	assert.equal(trace.timing.keyEvents.length,5);
	assert.ok(trace.timing.focusPath.some(([,state])=>state.transparent));
	const r=await run({action:"page",samples:3});
	assert.equal(r.frames.length,3);
	assert.equal(r.reports[0].visual.lowContrast,0);
	assert.ok(r.reports.at(-1).visual.lowContrast>0);
	assert.ok(r.reports.at(-1).scrollY>0);
	assert.equal((await run({action:"page",samples:2})).reports[0].scrollY,0);
	await assert.rejects(run({action:"media",times:[-1]}));
	await assert.rejects(run({action:"media",times:[0]}),/video/i);
	await assert.rejects(run({action:"viewports",sizes:["3841x400"]}));
	assert.equal((await run({action:"viewports",sizes:["3440x500"]})).reports[0].width,3440);
	assert.equal((await run({action:"audit"})).reports[0].width,400);
});

test("the saved frame is clean and preview downloads return only bounded requested evidence",async t=>{
	const h=await setup({downloadMaxBytes:1024,screenshotRetention:1,screenshotMaxEdge:1280});
	t.after(()=>h.teardown());
	const c=h.caller("download",{vision:true}),s=h.service;
	h.file("index.html",`<button onclick="save('hello')">Export</button>
	<button onclick="save('a'.repeat(8192))">Huge</button>
	<script>function save(text){let a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'text/plain'}));a.download='hello.txt';a.click()}</script>`);
	assert.match(await s.openPreview(c,{path:"index.html"}),/temporary/);
	let attached;
	s.attachImage=async b=>{attached=b;return {bytes:b.length}};
	const marked=await s.screenshot(c,{});
	assert.match(marked.text,/Saved original is clean/);
	const saved=readFileSync([...s.screenshots.values()].at(-1).path);
	assert.ok(!saved.equals(attached));
	await s.screenshot(c,{marks:false});
	assert.ok(saved.equals(attached));
	const download=async(name,inspect)=>{
		const text=await s.observe(c,{});
		await s.act(c,{action:"click",ref:refOf(text,"button",name),observation:obsId(text)});
		return s.wait(c,{for:"download",timeout_s:5,inspect});
	};
	const first=await download("Export",false);
	assert.ok(first.includes(createHash("sha256").update("hello").digest("hex")),first);
	assert.doesNotMatch(first,/Untrusted text/);
	assert.match(await download("Export",true),/Untrusted text "hello"/);
	assert.match(await download("Huge",true),/not verified/);
	assert.ok(!existsSync(join(h.workspace,"hello.txt")));
	assert.ok(!existsSync(join(h.root,"user-downloads","hello.txt")));
	assert.equal(s.viewerDownloads.length,0);
});

test("preview checks and downloads can be disabled independently of explicit audit",async t=>{
	const h=await setup({qaAuto:false,previewDownloads:false,qaFocus:false,qaContrast:false});
	t.after(()=>h.teardown());
	const c=h.caller("off"),s=h.service;
	h.file("index.html",'<body style="color:white;background:white">Invisible<button style="opacity:0">Test</button>');
	const opened=await s.openPreview(c,{path:"index.html"});
	assert.match(opened,/downloads are disabled/);
	assert.doesNotMatch(opened,/review candidates/);
	assert.match(await s.wait(c,{for:"download"}),/disabled/);
	const visual=JSON.parse((await qa(s,c,{action:"audit",attach:false})).text.split("\n")[1]).reports[0].visual;
	assert.equal(visual.lowContrast+visual.hiddenFocus,0);
});

test("media samples decoded frames and restores position after success or invalid timestamps",async t=>{
	const h=await setup({qaSettle:60,qaEdge:320});
	t.after(()=>h.teardown());
	// Two seconds of solid green VP8, generated locally at 32x18 and 4 fps.
	const bytes="GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKiEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHWTbuMU6uEElTDZ1OsggEjTbuMU6uEHFO7a1OsggKM7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsCrXsYMPQkBNgIxMYXZmNjIuMy4xMDBXQYxMYXZmNjIuMy4xMDBEiYhAn0AAAAAAABZUrmvIrgEAAAAAAAA/14EBc8WIrOKN1k6H2qCcgQAitZyDdW5kiIEAhoVWX1ZQOIOBASPjg4QO5rKA4JCwgSC6gRKagQJVsIRVuYEBElTDZ/tzc59jwIBnyJlFo4dFTkNPREVSRIeMTGF2ZjYyLjMuMTAwc3PWY8CLY8WIrOKN1k6H2qBnyKFFo4dFTkNPREVSRIeUTGF2YzYyLjExLjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAyLjAwMDAwMDAwMAAfQ7Z1QOPngQCjvYEAAIAQAwCdASogABIAAEcIhYWIhYSIAgICdaoD+AP6AghZDL0A/v1u8//itYdZxf+K3//TZPFXjP/piwCjlYEA+gCxAQAFEKwAGAAYWC/0AAhwAKOVgQH0ALEBAAUQrAAYABhYL/QACHAAo5WBAu4AsQEABRCsABgAGFgv9AAIcACjlYED6ACxAQAFEKwAGAAYWC/0AAhwAKOVgQTiALEBAAUQrAAYABhYL/QACHAAo5WBBdwAsQEABRCsABgAGFgv9AAIcACjlYEG1gCxAQAFEBAUYABhYL/QACHAABxTu2uRu4+zgQC3iveBAfGCAaPwgQM=";
	h.file("video.html", `<span id="status"></span>
		<video style="width:120px;height:240px;object-fit:cover" muted preload="auto"
			onloadeddata="document.getElementById('status').textContent='First frame ready'"
			src="data:video/webm;base64,${bytes}"></video>`);
	const s=h.service,c=h.caller("media");
	await s.openPreview(c,{path:"video.html"});
	assert.match(await s.wait(c, { for: "text", value: "First frame ready", timeout_s: 5 }), /Text appeared/);
	const run=async times=>JSON.parse((await qa(s,c,{action:"media",times})).text.split("\n")[1]);
	const first=await run([.25,1.5]);
	assert.equal(first.frames.length,2);
	assert.equal(first.media.wasPlaying,false);
	assert.ok(first.media.samples[0].croppedFraction>.65);
	assert.deepEqual(first.media.samples.map(sample=>sample.time),[.25,1.5]);
	await assert.rejects(run([10]),/outside/);
	const next=await run([.5]);
	assert.equal(next.media.originalTime,first.media.originalTime);
	assert.equal(next.media.wasPlaying,false);
});
