import { visualProbe } from "./visual-probe.js";
// Fixed, read-only page probes. Only the existing browser_act path sends input.
import { createHash } from "node:crypto";
import { motionMetrics, groupIssues } from "./qa-analysis.js";
import jpegjs from "jpeg-js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

function geometry({ threshold, target, detailed }) {
	const round = Math.round;
	const box = r => [r.x, r.y, r.width, r.height].map(round);
	const findings = [];
	let reachable=0;
	const label = el => (el?.getAttribute("aria-label") || el?.getAttribute("title") ||
		(el?.matches("button,a,label,[role=button]") && el.textContent.trim()) || el?.localName || "").slice(0,60);
	const modal=document.querySelector("dialog[open],[role=dialog][aria-modal=true]");
	const focus=document.activeElement;
	const controls = 'a[href],button,input:not([type=hidden]),textarea,select,[tabindex],[role=button],[role=link],[aria-expanded]';
	const nodes = target ? [target] : document.querySelectorAll(controls + ',h1,h2,h3,p,label,img,[role=dialog]');
	const boxes=[];
	const rects = [];
	const scroll = [];
	for (const el of Array.from(document.querySelectorAll("main,section,aside,dialog,div,[role=region]")).slice(0,600)) {
		const css=getComputedStyle(el);
		if (el.clientHeight && el.scrollHeight>el.clientHeight+2 && /auto|scroll/.test(css.overflowY)) {
			const r=el.getBoundingClientRect();
			if (scroll.length<16 && r.bottom>0 && r.top<innerHeight) scroll.push({box:box(r), range:el.scrollHeight-el.clientHeight,
				nested:scroll.some(s=>s.box[1]<=r.top && s.box[1]+s.box[3]>=r.bottom), keyboard:el.tabIndex>=0 || !!el.querySelector(controls)});
		}
	}
	for (let i = 0; i < Math.min(nodes.length, 600); i++) {
		const el = nodes[i], r = el.getBoundingClientRect(), css = getComputedStyle(el);
		const issue = (reason, extra={}) => {
			if (findings.length < 40) findings.push({ reason, element: el.localName, index: i, box: box(r), ...(detailed ? {label:label(el),container:label(el.closest("form,section,dialog,main,nav")), ...extra}: {}) });
		};
		const control = el.matches(controls);
		if (el.localName === "img" && el.complete && !el.naturalWidth) issue("image unavailable");
		if (!r.width || !r.height || css.visibility !== "visible") continue;
		if (css.opacity === "0" && control && el.tabIndex >= 0) issue("transparent focus target");
		if (detailed && (el.closest("[inert]") || (modal?.getClientRects().length && !modal.contains(el)))) continue;
		if (r.bottom <= 0 || r.top >= innerHeight) continue;
		if(detailed && boxes.length<80) boxes.push([i,...box(r)]);
		if (r.left < -1 || r.right > innerWidth + 1) issue("crosses viewport edge");
		if ((el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(css.overflowX)) ||
			(el.scrollHeight > el.clientHeight + 1 && /hidden|clip/.test(css.overflowY))) issue(detailed && css.textOverflow==="ellipsis" ? "ellipsis (check intent)" : "content clipped or truncated");
		if (!control || el.disabled) continue;
		if (r.width < threshold || r.height < threshold) issue("small target");
		if (el.tabIndex < 0 && el.matches("button,a[href],input,select")) issue("outside tab order");
		if (el.matches(":focus-visible") && css.outlineStyle === "none" && css.boxShadow === "none") issue("check focus indicator");
		const controlled = document.getElementById(el.getAttribute("aria-controls") || "");
		if (controlled && el.hasAttribute("aria-expanded") && (el.getAttribute("aria-expanded") === "true") !==
			(!!controlled.getClientRects().length && getComputedStyle(controlled).visibility === "visible")) issue("disclosure state disagrees with visibility");
		let hits = 0, tested = 0, blocker;
		for (const [x,y] of [[.5,.5],[.2,.2],[.8,.2],[.2,.8],[.8,.8]]) {
			const top = document.elementFromPoint(r.left + r.width*x, r.top + r.height*y);
			if (top) { tested++; if (el.contains(top)) hits++; else blocker = top; }
		}
		if(hits) reachable++;
		if (tested && hits < tested) issue("hit test " + hits + "/" + tested,{blockedFraction:1-hits/tested,cover:label(blocker),coverBox:box(blocker.getBoundingClientRect())});
		if (rects.some(([other, b]) => !other.contains(el) && Math.min(r.right,b.right)-Math.max(r.left,b.left)>2 &&
			Math.min(r.bottom,b.bottom)-Math.max(r.top,b.top)>2)) issue("overlaps another control");
		rects.push([el, r]);
	}
	if(detailed) findings.sort((a,b)=>(b.blockedFraction??0)-(a.blockedFraction??0) ||
		Number(a.reason.startsWith("ellipsis"))-Number(b.reason.startsWith("ellipsis")));
	const panels=detailed ? [...document.querySelectorAll("dialog[open],[role=dialog],[role=menu],[role=listbox],[aria-expanded=true]")]
		.filter(el=>el.getClientRects().length && getComputedStyle(el).visibility==="visible").slice(0,10).map(label) : [];
	return { ...(detailed ? {boxes,panels,focus:label(focus),reachable,
		capture:{pixelRatio:devicePixelRatio,theme:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light",
			motion:matchMedia("(prefers-reduced-motion: reduce)").matches,scrollX,scrollY,scale:window.visualViewport?.scale??1,
			fontsReady:document.fonts.status==="loaded"},focusOutsideModal:!!(modal?.getClientRects().length && !modal.contains(focus))}:{}),
		width: innerWidth, height: innerHeight, overflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
		scroll, scanned: Math.min(nodes.length,600), limited: nodes.length > 600 || findings.length >= 40, findings,
		...(target ? { target: box(target.getBoundingClientRect()), focused: target === document.activeElement } : {}) };
}

// Measure in the inspected document. Screenshots run independently at a lower cadence.
function timeline({ target, duration }) {
	return { done:new Promise(resolve => {
		const start = performance.now(), rows = [], hidden = [], shifts = [], tasks = [], observers = [];
		const observe = (type, list) => {
			if (!PerformanceObserver.supportedEntryTypes.includes(type)) return;
			const o = new PerformanceObserver(batch => {
				for (const e of batch.getEntries()) if (list.length < 24) list.push([Math.round(e.startTime-start),e.value ?? Math.round(e.duration)]);
			});
			o.observe({type}); observers.push(o);
		};
		if (typeof PerformanceObserver !== "undefined") { observe("layout-shift", shifts); observe("longtask", tasks); }
		const events=[];
		const initial=document.activeElement;
		const nodeId=node=>{
			const path=[];
			for(let n=node;n && path.length<12;n=n.parentElement){
				let index=0;
				for(let p=n.previousElementSibling;p && index<500;p=p.previousElementSibling) index++;
				path.push([n.localName,index]);
			}
			return path;
		};
		const state=()=>{
			const el=document.activeElement, rect=el?.getBoundingClientRect();
			const modal=document.querySelector("dialog:modal,[role=dialog][aria-modal=true]:not([hidden])");
			let transparent=false;
			for(let node=el,depth=0;node && depth<32;node=node.parentElement,depth++) {
				if(+getComputedStyle(node).opacity===0) {transparent=true;break;}
			}
			return {transparent,focus:el?.localName, path:nodeId(el), scroll:[scrollX,scrollY],
				viewport:[innerWidth,innerHeight,devicePixelRatio], dark:matchMedia("(prefers-color-scheme: dark)").matches,
				reduced:matchMedia("(prefers-reduced-motion: reduce)").matches,
				inViewport:rect && el!==document.body ? rect.bottom>0 && rect.right>0 && rect.top<innerHeight && rect.left<innerWidth : null,
				insideFirstModal:modal?.getClientRects().length ? modal.contains(el) : null};
		};
		const before=state(), focusPath=[], keyEvents=[];
		const keyboard=e=>{
			if(e.isTrusted && ["Tab","Escape"].includes(e.key) && keyEvents.length<12)
				keyEvents.push([Math.round(performance.now()-start),e.shiftKey?"Shift+"+e.key:e.key]);
		};
		const focused=()=>{if(focusPath.length<12) focusPath.push([Math.round(performance.now()-start),state()]);};
		document.addEventListener("keydown",keyboard,true);
		document.addEventListener("focusin",focused,true);
		const names=["animationstart","animationend","animationcancel","transitionstart","transitionend","transitioncancel","focusin","focusout"];
		const record=e=>{
			if (events.length<40 && (!target || e.target===target || target.contains(e.target))) {
				events.push([Math.round(performance.now()-start), e.type, (e.propertyName || e.animationName || e.target.localName || "").slice(0,64), e.elapsedTime]);
			}
		};
		for (const name of names) document.addEventListener(name, record, true);
		let id, ended = false;
		const finish = () => {
			if (ended) return;
			ended = true;
			cancelAnimationFrame(id); observers.forEach(o=>o.disconnect());
			for (const name of names) document.removeEventListener(name, record, true);
			document.removeEventListener("keydown",keyboard,true);
			document.removeEventListener("focusin",focused,true);
			resolve({ rows, hidden, shifts, tasks, events,
				before,after:state(),sameFocusNode:initial===document.activeElement,focusPath,keyEvents,
				cancelEvents:events.filter(e=>e[1].endsWith("cancel")).length,eventLimit:events.length===40, reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
				focus: document.activeElement?.localName, running: document.getAnimations().filter(a=>a.playState==="running").length });
		};
		const timer = setTimeout(finish,duration+150);
		const sample = () => {
			if (ended) return;
			const ms = Math.round(performance.now()-start);
			const r = target?.getBoundingClientRect(), css = target && getComputedStyle(target);
			hidden.push(document.hidden);
			rows.push(r ? [ms, ...[r.x,r.y,r.width,r.height].map(x=>Math.round(x*10)/10), css.opacity, css.visibility, css.pointerEvents, target.isConnected, target===document.activeElement, css.transform, r.left<0 || r.top<0 || r.right>innerWidth || r.bottom>innerHeight] : [ms]);
			if (ms>=duration || rows.length>=1200) { clearTimeout(timer); finish(); }
			else id=requestAnimationFrame(sample);
		};
		sample();
	}) };
}

export function summarize(trace, gap) {
	const { rows, hidden, ...rest } = trace;
	const dt=rows.slice(1).map((r,i)=>r[0]-rows[i][0]);
	const motion=rows.filter(r=>r.length>1);
	const reversals=[];
	const sign=[0,0];
	for(let i=1;i<motion.length;i++) for (let axis=0;axis<2;axis++) {
		const delta=motion[i][axis+1]-motion[i-1][axis+1];
		if (Math.abs(delta)<.5) continue;
		if (sign[axis] && Math.sign(delta)!==sign[axis] && reversals.length<16) reversals.push([motion[i][0],axis?"y":"x"]);
		sign[axis]=Math.sign(delta);
	}
	return { ...rest, reversals, samples: rows.length, elapsedMs: rows.at(-1)?.[0], largestGapMs: Math.max(0,...dt),
		gapsOverThreshold: dt.filter(v=>v>gap).length, thresholdMs:gap, first:rows[0], last:rows.at(-1),
		detached:rows.some(r=>r[8]===false), focusChanges:rows.filter((r,i)=>i && r[9]!==rows[i-1][9]).length };
}

function decode(bytes) {
	return jpegjs.decode(bytes,{useTArray:true,formatAsRGBA:true,maxMemoryUsageInMB:256,maxResolutionInMP:16});
}

export function compare(a,b,masks,threshold=24) {
	if (a.width!==b.width || a.height!==b.height) return { dimensionsChanged:true };
	const {width:w,height:h}=a;
	let ignored=0;
	const tiles=new Map();
	let count=0, x0=w,y0=h,x1=-1,y1=-1;
	for (let i=0;i<w*h;i++) {
		const x=i%w,y=Math.floor(i/w);
		if (masks?.length && masks.some(([left,top,width,height])=>x>=left && y>=top && x<left+width && y<top+height)) {ignored++;continue;}
		const j=4*i;
		if (Math.max(Math.abs(a.data[j]-b.data[j]),Math.abs(a.data[j+1]-b.data[j+1]),Math.abs(a.data[j+2]-b.data[j+2])) < threshold) continue;
		if (masks) {
			const left=Math.floor(x/96)*96,top=Math.floor(y/96)*96,key=top*w+left;
			if (!tiles.has(key)) tiles.set(key,{box:[left,top,Math.min(w-left,96),Math.min(h-top,96)],pixels:0});
			tiles.get(key).pixels++;
		}
		count++; x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
	}
	if (ignored===w*h) throw Error("Ignored regions cover the entire frame.");
	return { ...(masks?{ignored,threshold,regions:[...tiles.values()].sort((a,b)=>b.pixels-a.pixels).slice(0,8),totalRegions:tiles.size}:{}),
		changedPixels:count, fraction:count/(w*h-ignored), region:count?[x0,y0,x1-x0+1,y1-y0+1]:null };
}

// Compose outside the document. Page scripts never see the captured pixels or file names.
export async function sheet(files, edge, region) {
	const cols = Math.ceil(Math.sqrt(files.length)), rows = Math.ceil(files.length/cols);
	const cell=Math.floor(edge/cols);
	const width=cell*cols, height=cell*rows;
	const data=Buffer.alloc(width*height*4,32);
	for (let i=0;i<files.length;i++) {
		const src=decode(await readFile(files[i]));
		const [x,y,w,h]=region ?? [0,0,src.width,src.height];
		if (x+w>src.width || y+h>src.height) throw Error("Crop exceeds the recorded frame.");
		const scale=Math.min(cell/w,cell/h,1);
		if (files.length===1 && scale===1 && !region) return readFile(files[0]);
		const tw=Math.max(1,Math.floor(w*scale)), th=Math.max(1,Math.floor(h*scale));
		const left=files.length===1?0:(i%cols)*cell+Math.floor((cell-tw)/2);
		const top=files.length===1?0:Math.floor(i/cols)*cell+Math.floor((cell-th)/2);
		const stride=files.length===1?tw:width;
		for(let v=0;v<th;v++) for(let u=0;u<tw;u++) {
			const j=((y+Math.floor(v/scale))*src.width+x+Math.floor(u/scale))*4;
			const k=((top+v)*stride+left+u)*4;
			data[k]=src.data[j];data[k+1]=src.data[j+1];data[k+2]=src.data[j+2];data[k+3]=255;
		}
		if(files.length===1) return jpegjs.encode({data:data.subarray(0,tw*th*4),width:tw,height:th},94).data;
	}
	return jpegjs.encode({data,width,height},88).data;
}


// Seek actual decoded video frames. A seek is an explicit preview interaction
// and may trigger page listeners. Never resume playback after a takeover.
async function sampleVideo(page,options,control,check,capture,target) {
	const handle=await page.evaluateHandle(({target,exact})=>{
		const videos=exact ? (target?.matches("video") ? [target] : target?.querySelectorAll("video") ?? []) : document.querySelectorAll("video");
		for(const v of videos) {
			const b=v.getBoundingClientRect(), s=getComputedStyle(v);
			if(b.width && b.height && b.x<innerWidth && b.y<innerHeight && b.right>0 && b.bottom>0 &&
				s.visibility==="visible" && +s.opacity>0 && v.readyState>=1 && Number.isFinite(v.duration) && v.duration>0)
				return v;
		}
	},{target,exact:!!options.ref});
	let saved;
	const samples=[];
	try {
		check();
		saved=await handle.evaluate(v=>{
			if(!v) throw Error("No visible video with loaded, finite duration. Wait for metadata or scroll into view.");
			const state={time:v.currentTime,paused:v.paused,duration:v.duration};
			v.pause();
			return state;
		});
		const times=options.times??Array.from({length:options.samples},(_,i)=>saved.duration*(i+.5)/options.samples);
		if(times.some(t=>t>=saved.duration)) throw Error("A timestamp is outside the video. Duration "+saved.duration+" s.");
		for(const time of times) {
			check();
			await handle.evaluate((v,t)=>{v.currentTime=t;},time);
			const ready=await page.waitForFunction(v=>v && !v.seeking && v.readyState>=2,handle,{timeout:2200,polling:40});
			await ready.dispose();
			await delay(Math.min(250,options.settle));
			check();
			const info=await handle.evaluate(v=>{
				const b=v.getBoundingClientRect(),fit=getComputedStyle(v).objectFit;
				const ratio=(v.videoWidth/v.videoHeight)/(b.width/b.height);
				return {time:v.currentTime,fit,source:[v.videoWidth,v.videoHeight],box:[b.x,b.y,b.width,b.height].map(Math.round),
					croppedFraction:fit==="cover" && ratio>0 ? +(1-Math.min(ratio,1/ratio)).toFixed(3) : undefined};
			});
			if(Math.abs(info.time-time)>.25) throw Error("The page changed the video position during capture.");
			await capture();
			samples.push({requested:time,...info});
		}
		return {duration:saved.duration,originalTime:saved.time,wasPlaying:!saved.paused,samples};
	} finally {
		if(saved && !control?.takeover && !page.isClosed()) {
			await handle.evaluate((v,s)=>{
				v.currentTime=s.time;
				if(!s.paused) v.play().catch(()=>{});
				else v.pause();
			},saved).catch(()=>{});
		}
		await handle.dispose().catch(()=>{});
	}
}

export async function auditPage(page, options, helpers) {
	const { dir, widths, threshold, duration, frameCount, gap, action, ref, traceId }=options;
	const frames=[], reports=[];
	const locator=ref && await helpers.locator(ref);
	const target=locator ? await locator.elementHandle({timeout:1500}) : null;
	const check=()=>{if (helpers.control?.cancelled) throw Error("Preview QA interrupted.");};
	let started=Date.now(), restoreMotion=false;
	const capture=async () => {
		check();
		const stamp=Date.now()-started;
		const buffer=await page.screenshot({type:"jpeg",quality:90,scale:"css",caret:"initial",timeout:4000,style:helpers.hideCursor});
		await writeFile(join(dir,frames.length+".jpg"),buffer,{mode:0o600});
		frames.push(stamp);
	};
	try {
		if (action==="trace") {
			check();
			if(options.reduced!==undefined) {
				restoreMotion=true;
				await page.emulateMedia({reducedMotion:options.reduced?"reduce":"no-preference"});
				await delay(options.settle);
				check();
			}
			const route=()=>createHash("sha256").update(page.url().replace(options.origin,"")).digest("hex");
			const startRoute=route();
			const handle=await page.evaluateHandle(timeline,{target,duration});
			started=Date.now();
			const timing=handle.evaluate(state=>state.done).finally(()=>handle.dispose().catch(()=>{}));
			if(!helpers.control?.cancelled) helpers.ready();
			const pictures=(async()=>{
				for(let i=0;i<frameCount;i++) {
					await delay(Math.max(0,started+duration*i/Math.max(1,frameCount-1)-Date.now()));
					if(i>0 && Date.now()-started>duration+200) break;
					await capture();
				}
			})();
			const [a,b]=await Promise.allSettled([timing,pictures]);
			if(a.status==="rejected")throw a.reason;
			if(b.status==="rejected")throw b.reason;
			await writeFile(join(dir,"timeline.json"), JSON.stringify(a.value),{mode:0o600});
			const timingSummary=summarize(a.value,gap);
			if(options.detailed) timingSummary.analysis=motionMetrics(a.value,frames,options.multiple);
			return { frames, traceId, startRoute, routeChanged:route()!==startRoute, timing:timingSummary, recording:frameCount>0 };
		}
		if(action==="media") {
			const media=await sampleVideo(page,options,helpers.control,check,capture,target);
			return {frames,media};
		}
		const orig=await page.evaluate(()=>({width:innerWidth,height:innerHeight,x:scrollX,y:scrollY,max:Math.max(0,document.scrollingElement.scrollHeight-innerHeight)}));
		try {
			const sweep=action==="page" && orig.max>0 ? Array.from({length:options.samples},(_,i)=>[null,null,Math.round(i*orig.max/(options.samples-1))]) : undefined;
			const sizes=sweep ?? options.sizes ?? (widths.length ? widths.map(width=>[width,options.height || orig.height]) : [[null,null]]);
			for (const [width,height,top] of sizes) {
				check();
				if(top!==undefined) {
					await page.evaluate(y=>window.scrollTo({top:y,behavior:"instant"}),top);
					await delay(options.settle);
				}
				if (width) {
					await helpers.resize({width,height});
					await delay(options.settle);
				}
				const inspect=()=>{check();return page.evaluate(geometry,{threshold,target,detailed:options.detailed});};
				let report=await inspect();
				if (options.detailed) {
					const signature=r=>JSON.stringify([r.boxes,r.panels,r.overflowPx,r.findings,r.target,r.focus,r.reachable,r.scanned,r.scroll]);
					const initial=report;
					let settled=false;
					for(let i=0;i<4;i++) {
						await delay(50);
						const next=await inspect();
						settled=signature(report)===signature(next);
						report=next;
						if(settled) break;
					}
					const changes=report.boxes.flatMap((box,i)=>initial.boxes[i]?.[0]===box[0] &&
						String(box)!==String(initial.boxes[i]) ? [{index:box[0],from:initial.boxes[i].slice(1),to:box.slice(1)}] : []);
					report.stability={settled,changedBoxes:changes.slice(0,4),initialFindings:initial.findings.length,changed:signature(report)!==signature(initial)};
					delete report.boxes;
					const url=new URL(page.url());
					report.route=createHash("sha256").update(JSON.stringify([url.origin===options.origin?"":url.origin,url.pathname,url.search,url.hash])).digest("hex");
				}
				if (width && (report.width!==width || report.height!==height)) throw Error("Viewport override unavailable in this window. Use the headless preview.");
				report.visual=await page.evaluate(visualProbe,{contrast:options.contrast,focus:options.focus});
				if(action==="page") report.scrollY=await page.evaluate(()=>scrollY);
				reports.push(report);
				await capture();
			}
		} finally {
			if ((widths.length || options.sizes || action==="page") && !helpers.control?.takeover && !page.isClosed()) {
				if(action!=="page") await helpers.resize({width:orig.width,height:orig.height});
				await page.evaluate(({x,y})=>window.scrollTo({left:x,top:y,behavior:"instant"}),orig).catch(()=>{});
			}
		}
		return { frames,reports,...(options.detailed && reports.length>1 ? {recurring:groupIssues(reports)}:{}) };
	} finally {
		await target?.dispose().catch(()=>{});
		if(restoreMotion && !page.isClosed()) await page.emulateMedia({reducedMotion:null});
	}
}

// Downsample for descriptive luminance, colour spread and edge measurements.
export function pictureStats(image) {
	const {width,height,data}=image;
	const stride=Math.max(1,Math.ceil(Math.max(width,height)/256));
	let sum=0,squares=0,edges=0,count=0,chroma=0;
	for(let y=0;y<height;y+=stride) {
		let last;
		for(let x=0;x<width;x+=stride){
			const j=(y*width+x)*4;
			const r=data[j],g=data[j+1],b=data[j+2], l=.2126*r+.7152*g+.0722*b;
			sum+=l; squares+=l*l; chroma+=Math.max(r,g,b)-Math.min(r,g,b);
			if(last!==undefined && Math.abs(l-last)>30) edges++;
			last=l; count++;
		}
	}
	return {meanLuma:Math.round(sum/count),lumaSD:Math.round(Math.sqrt(Math.max(0,squares/count-(sum/count)**2))),
		meanChroma:Math.round(chroma/count),horizontalEdgeFraction:+(edges/count).toFixed(3)};
}

export async function evidence({files, region, edge, output, difference, analyze, trace, masks, threshold}) {
	const diff=difference ? compare(decode(await readFile(files[0])),decode(await readFile(files[1])),masks,threshold) : undefined;
	await writeFile(output,await sheet(files,edge,region),{mode:0o600});
	const visual=[];
	const changes=[];
	let previous;
	if(analyze) for(const file of files) {
		const image=decode(await readFile(file));
		if(trace && previous) changes.push(compare(previous,image));
		visual.push(pictureStats(image));
		previous=image;
	}
	return {diff,visual:analyze ? visual : undefined,changes:changes.length ? changes : undefined};
}
