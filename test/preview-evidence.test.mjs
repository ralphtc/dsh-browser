import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {setup,refOf,obsId} from "./harness.mjs";

test("preview checks tell hidden keyboard targets from visible text",async t=>{
	const h=await setup({viewportWidth:400,viewportHeight:600});
	t.after(()=>h.teardown());
	const c=h.caller("checks",{vision:true}),s=h.service;
	h.file("index.html",`<style>body{margin:0;color:white;background:#101010}
	nav{opacity:0}section{margin-top:800px;height:500px;color:#161616}
	</style><button>Open</button><nav><a href="#a">Link</a></nav>
	<div inert style="opacity:0"><button>Disabled</button></div>
	<div style="display:none"><button>Gone</button></div>
	<input type=password><section>Almost invisible</section>`);
	const open=await s.openPreview(c,{path:"index.html"});
	assert.match(open,/1 transparent tab stops/);
	assert.doesNotMatch(open,/contrast|overflow/);
	const obs=await s.observe(c,{});
	assert.doesNotMatch(obs,/Saved logins/);
	assert.ok(!existsSync(join(h.workspace,".dsh-browser","credentials.md")));
	h.file("index.html",'<style>body{margin:0;background:#101010;color:#161616}</style>Almost invisible');
	assert.match(await s.navigate(c,{direction:"reload"}),/1 possible low contrast/);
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

test("preview checks and downloads can be turned off",async t=>{
	const h=await setup({qaAuto:false,previewDownloads:false});
	t.after(()=>h.teardown());
	const c=h.caller("off"),s=h.service;
	h.file("index.html",'<body style="color:white;background:white">Invisible<button style="opacity:0">Test</button>');
	const opened=await s.openPreview(c,{path:"index.html"});
	assert.match(opened,/downloads are disabled/);
	assert.doesNotMatch(opened,/review candidates/);
	assert.match(await s.wait(c,{for:"download"}),/disabled/);
});
