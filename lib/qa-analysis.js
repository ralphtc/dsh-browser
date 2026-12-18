// Pure analysis. Candidates for review, never a frame-drop or aesthetic verdict.
const round = n => Math.round(n * 100) / 100;
function percentile(values, p) {
	if (!values.length) return null;
	const sorted = [...values].sort((a,b) => a-b);
	return sorted[Math.ceil(p*sorted.length)-1];
}
export function motionMetrics(trace, pictures = [], multiple = 3) {
	const {rows, hidden = [], tasks = [], shifts = []} = trace;
	const intervals = [], steps = [];
	let previous;
	for (let i=2; i<rows.length; i++) { // sample zero is synchronous
		const a = rows[i-1], b = rows[i], dt = b[0]-a[0];
		if (dt<=0 || hidden[i] || hidden[i-1] || a[8]===false || b[8]===false) { previous = null; continue; }
		const step = { at:b[0], dt };
		intervals.push(dt);
		if (b.length>4 && a.length>4) {
			const vx=(b[1]-a[1])/dt, vy=(b[2]-a[2])/dt;
			const size=Math.max(1,Math.hypot(a[3],a[4]));
			step.leavingViewport=b[11] && !a[11];
			step.speed=Math.hypot(vx,vy);
			step.travel=step.speed*dt/size;
			step.resize=Math.hypot(b[3]-a[3],b[4]-a[4])/size;
			step.fade=Math.abs(Number(b[5])-Number(a[5]));
			if (previous) step.acceleration=2*Math.hypot(vx-previous.vx,vy-previous.vy)/(dt+previous.dt);
			previous={vx,vy,dt};
		}
		steps.push(step);
	}
	const median=percentile(intervals,.5);
	const speeds=steps.filter(s=>s.speed!=null).map(s=>s.speed);
	const typical=percentile(speeds,.5);
	const gaps=steps.filter(s=>intervals.length>=5 && s.dt>multiple*median);
	const candidates=[];
	for(const s of steps) {
		const flags=[];
		if (intervals.length>=5 && s.dt>multiple*median) flags.push("long interval");
		if (s.travel>.35 && s.speed>multiple*typical) flags.push("position jump");
		if (s.resize>.35) flags.push("size change");
		if(s.leavingViewport) flags.push("crossed viewport edge");
		if (s.fade>.5) flags.push("opacity change");
		if (!flags.length) continue;
		const nearby=([t,d])=>t<=s.at && t+d>=s.at-s.dt;
		const before=pictures.findLastIndex(t=>t<=s.at-s.dt), after=pictures.findIndex(t=>t>=s.at);
		candidates.push({ms:s.at, intervalMs:s.dt, flags, longTask:tasks.some(nearby),
			layoutShift:shifts.some(([t])=>t>=s.at-s.dt && t<=s.at),
			frames:[before,after].map(i=>i<0?null:{index:i,offsetMs:pictures[i]-s.at})});
	}
	return {coverage:intervals.length<5?"insufficient samples":"measured",medianMs:median,p95Ms:percentile(intervals,.95),usable:intervals.length,excluded:Math.max(0,rows.length-2-intervals.length),
		gapFraction:intervals.length<5?null:round(gaps.length/intervals.length),multiple,
		...(speeds.length?{peakPxPerSecond:round(Math.max(...speeds)*1000),peakPxPerSecondSquared:round(Math.max(...steps.map(s=>s.acceleration||0))*1e6)}:{}),
		candidates:candidates.sort((a,b)=>b.flags.length-a.flags.length || b.intervalMs-a.intervalMs).slice(0,8),total:candidates.length};
}

// Labels describe a class of findings. Neither scan order nor coordinates
// identify a particular node across layout changes.
function issueCounts(report) {
	const counts=new Map();
	for (const f of report.findings) {
		const key=JSON.stringify([f.reason,f.element,f.label,f.container]);
		if (!counts.has(key)) counts.set(key,{finding:f,count:0});
		counts.get(key).count++;
	}
	return counts;
}

export function groupIssues(reports) {
	const groups=new Map();
	for(const r of reports) for(const [key,{finding:f,count}] of issueCounts(r)) {
		if(!groups.has(key)) groups.set(key,{reason:f.reason,element:f.element,label:f.label,container:f.container,views:new Set(),instances:0,counts:[]});
		const g=groups.get(key), view=r.width+"x"+r.height;
		g.views.add(view);
		g.counts.push({view,count});
		g.instances+=count;
	}
	return [...groups.values()].filter(g=>g.views.size>1).sort((a,b)=>b.views.size-a.views.size)
		.slice(0,8).map(g=>({...g,views:[...g.views]}));
}

export function stateDelta(a,b) {
	if (!a || !b) return;
	const diff=(to,from)=>{
		const changes=[];
		for(const [key,{finding:f,count}] of to) {
			const text=[f.reason,f.element,f.label,f.container].filter(Boolean).join(" ");
			for(let i=from.get(key)?.count??0;i<count;i++) changes.push(text);
		}
		return changes;
	};
	const old=issueCounts(a), current=issueCounts(b);
	const appeared=diff(current,old), disappeared=diff(old,current);
	const repeated=[...old.values(),...current.values()].some(g=>g.count>1);
	return {panels:[a.panels,b.panels],focus:[a.focus,b.focus],overflowPx:[a.overflowPx,b.overflowPx],reachable:[a.reachable,b.reachable],
		appeared:appeared.slice(0,8),disappeared:disappeared.slice(0,8),
		...(repeated?{matching:"Counts only for repeated findings. Individual elements may differ."}:{}),
		partial:!!(a.limited||b.limited||appeared.length>8||disappeared.length>8)};
}
