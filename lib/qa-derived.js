// Only derived sheets rotate. Original numbered frames and reports belong
// to the run and remain available until the run itself expires.
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { readFile, stat, readdir, rm, writeFile, rename } from "node:fs/promises";
import { ensurePrivateDir } from "./files.js";

const LIMIT=8;
const legacy=/^qa_[a-f0-9]{24}\.jpg$/;
const sheet=/^[a-f0-9]{64}\.(jpg|json)$/;
async function rotate(dir,active) {
	const names=await readdir(dir);
	for (const name of names) if (/^[0-9a-f-]{36}\.tmp(\.json)?$/.test(name)) {
		const file=join(dir,name);
		const s=await stat(file).catch(()=>null);
		if (s && Date.now()-s.mtimeMs>120000) await rm(file,{force:true});
	}
	const stamps=await Promise.all(names.filter(name=>sheet.test(name) && name.endsWith(".json"))
		.map(async name=>({id:name.slice(0,-5),mtime:(await stat(join(dir,name)).catch(()=>null))?.mtimeMs??0})));
	const keep=new Set([active,...stamps.filter(s=>s.id!==active).sort((a,b)=>b.mtime-a.mtime).slice(0,LIMIT-1).map(s=>s.id)]);
	for (const name of names) if (sheet.test(name) && !keep.has(name.split(".")[0])) await rm(join(dir,name),{force:true});
}
export async function derived(dir,options,backend,signal) {
	const cache=join(dir,"derived");
	await ensurePrivateDir(cache);
	const inputs=await Promise.all(options.files.map(async file=>{
		const s=await stat(file,{bigint:true});
		return [String(s.size),String(s.mtimeNs),String(s.ctimeNs)];
	}));
	const key=createHash("sha256").update(JSON.stringify([1,options,inputs])).digest("hex");
	const output=join(cache,key+".jpg"), info=join(cache,key+".json");
	signal?.throwIfAborted();
	try {
		const result=JSON.parse(await readFile(info,"utf8"));
		if ((await stat(output)).size>0) return {output,result,reused:true};
	} catch (e) { if (e.code!=="ENOENT" && !(e instanceof SyntaxError)) throw e; }
	const pending=join(cache,randomUUID()+".tmp");
	const result=await backend.request("qaEvidence",{...options,output:pending},{signal});
	await rename(pending,output);
	const metadata=pending+".json";
	await writeFile(metadata,JSON.stringify(result),{mode:0o600});
	await rename(metadata,info);
	await rotate(cache,key);
	// Old releases wrote randomly named sheets at the run root.
	for (const name of await readdir(dir)) if (legacy.test(name)) await rm(join(dir,name),{force:true});
	return {output,result,reused:false};
}
