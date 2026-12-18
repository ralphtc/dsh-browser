import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {setImmediate} from "node:timers/promises";

test("settings status sleeps when hidden, rejects late replies and resumes exactly once",async () => {
	const source = readFileSync(new URL("../lib/client.js", import.meta.url),"utf8");
	const snippet = source.slice(source.indexOf("function useStatus()"),source.indexOf("function Group(",source.indexOf("function useStatus()")));
	const document = new EventTarget(), timers = new Map(), calls = [], updates = [];
	let unmount, next = 0;
	const React = {
		useState: initial => [initial, value => updates.push(value)],
		useEffect: effect => { unmount = effect(); }
	};
	function show(state) {
		document.visibilityState = state;
		document.dispatchEvent(new Event("visibilitychange"));
	}
	function advance(ms) {
		const due = [...timers].filter(([,t]) => t.ms === ms);
		assert.equal(due.length,1);
		for (const [id,t] of due) { timers.delete(id); t.fn(); }
	}
	show("hidden");
	vm.runInNewContext(snippet + "\nuseStatus()", {
		React,document,AbortController,api: path => path,
		setTimeout(fn,ms){ timers.set(++next,{fn,ms});return next; },
		clearTimeout(id){ timers.delete(id); },
		fetch(path,{signal}){
			return new Promise((resolve,reject) => {
				calls.push({signal,finish:() => resolve({ok:true,json:async()=>({ok:true,path})})});
				if (calls.length === 3) signal.addEventListener("abort",() => reject(new Error("deadline")));
			});
		}
	});
	assert.equal(calls.length,0);
	show("visible");show("visible");
	assert.equal(calls.length,1);
	show("hidden");
	assert.ok(calls[0].signal.aborted);
	assert.equal(timers.size,0);
	show("visible");
	calls[1].finish();calls[0].finish();
	await setImmediate();
	assert.equal(updates.length,1);
	assert.equal(timers.size,1);
	advance(4000);
	assert.equal(calls.length,3);
	advance(15000);
	assert.ok(calls[2].signal.aborted);
	await setImmediate();
	assert.equal(updates.length,2);
	advance(4000);
	assert.equal(calls.length,4);
	unmount();
	assert.ok(calls[3].signal.aborted);
	calls[3].finish();show("visible");
	await setImmediate();
	assert.equal(updates.length,2);
	assert.equal(timers.size,0);
	assert.equal(calls.length,4);
});
