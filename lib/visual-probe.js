// Serializable, read-only, top document only. Results are leads for a visual
// review. No pixel inference for images, alpha blending or custom backdrops.
export function visualProbe({contrast=true,focus=true,limit=1800}) {
	const rgba=value=>{
		const m=/^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(value);
		return m && [+m[1],+m[2],+m[3],+(m[4]??1)];
	};
	const lum=c=>[.2126,.7152,.0722].reduce((sum,k,i)=>{
		const n=c[i]/255;
		return sum+k*(n<=.04045?n/12.92:((n+.055)/1.055)**2.4);
	},0);
	const list=document.getElementsByTagName("*"), count=Math.min(list.length,limit);
	let lowContrast=0,hiddenFocus=0,brokenImages=0,checkedText=0;
	const examples=[];
	for(let i=0;i<count;i++) {
		const el=list[i];
		if(el.tagName==="IMG" && el.currentSrc && el.complete && !el.naturalWidth) brokenImages++;
		const stop=focus && el.tabIndex>=0 && !el.matches(":disabled") && !el.closest("[inert]");
		const text=contrast && el.firstChild && Array.prototype.some.call(el.childNodes,n=>n.nodeType===3 && /\S/.test(n.data));
		if(!stop && !text) continue;
		const b=el.getBoundingClientRect();
		if(!b.width || !b.height || (!stop && (b.bottom<=0 || b.top>=innerHeight || b.left>=innerWidth || b.right<=0))) continue;
		const s=getComputedStyle(el);
		if(s.visibility!=="visible") continue;
		let opacity=1, bg=null, unknown=false, moving=false;
		for(let n=el,depth=0;n && depth<32;n=n.parentElement,depth++) {
			const style=getComputedStyle(n);
			opacity*=Number(style.opacity);
			if(+style.opacity<1 && n.getAnimations().some(a=>a.playState==="running")) moving=true;
			if(!bg) {
				const color=rgba(style.backgroundColor);
				if(style.backgroundImage!=="none" || !color || (color[3]>0 && color[3]<1)) unknown=true;
				if(color?.[3]===1) bg=color;
			}
			if(style.mixBlendMode!=="normal" || style.filter!=="none") unknown=true;
		}
		const box=[b.x,b.y,b.width,b.height].map(Math.round);
		if(stop && b.bottom>0 && b.top<innerHeight && opacity===0 && !moving) {
			hiddenFocus++;
			if(examples.filter(e=>e.kind==="transparent tab stop").length<2) examples.push({kind:"transparent tab stop",box});
		}
		if(!text || !bg || unknown || opacity<1 || s.textShadow!=="none" ||
			b.bottom<=0 || b.top>=innerHeight || b.left>=innerWidth || b.right<=0) continue;
		const fg=rgba(s.color);
		if(fg?.[3]!==1 || s.webkitTextFillColor!==s.color) continue;
		const x=lum(bg),y=lum(fg),ratio=(Math.max(x,y)+.05)/(Math.min(x,y)+.05);
		const large=parseFloat(s.fontSize)>=(+s.fontWeight>=700?18.66:24);
		checkedText++;
		if(ratio<(large?3:4.5)) {
			lowContrast++;
			if(examples.filter(e=>e.kind==="contrast").length<2) examples.push({kind:"contrast",ratio:+ratio.toFixed(2),box});
		}
	}
	return {overflowPx:Math.max(0,document.documentElement.scrollWidth-innerWidth),lowContrast,hiddenFocus,brokenImages,checkedText,examples,truncated:list.length>count};
}
