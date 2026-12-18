import test from "node:test";
import assert from "node:assert/strict";
import { VIEWER_HTML } from "../lib/viewer.js";
import { encodeMessage } from "../lib/stream.js";

const parser=Function("textDecoder","return "+VIEWER_HTML.slice(VIEWER_HTML.indexOf("function liveParser"),VIEWER_HTML.indexOf("async function openLive")))(new TextDecoder());
test("live viewer preserves fragmented, coalesced and empty frames without borrowing expired data",()=>{
	const frames=[[{type:"title",title:"中 📦"},null],[{type:"frame",seq:0},Buffer.alloc(65537,42)],[{type:"video",seq:1},Buffer.from([2,3])],[{type:"ping"},null]];
	const all=Buffer.concat(frames.map(([header,image])=>encodeMessage(header,image)));
	for(const size of [1,3,8,19,4096,65535,all.length]){
		const seen=[];
		const push=parser((h,b)=>seen.push([h,b&&Buffer.from(b)]));
		for(let i=0;i<all.length;i+=size) push(all.subarray(i,i+size));
		assert.deepEqual(seen,frames);
	}
	const push=parser(()=>assert.fail("incomplete"));
	push(Uint8Array.from([255,255,255,255,1]));
});
