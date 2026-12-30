// The remote browser: a self-contained page served behind DSH authentication
// and laid out like a browser (tab strip,
// back/forward/reload, address bar) to watch and use the DSH Browser from
// another device. Clicks, scrolling and typing go straight to the page; as in
// the desktop window, agents only wait for the user when they asked for help. It shows only the automation browser's tabs, never the host
// desktop. All page-derived strings are inserted with textContent.

export const VIEWER_HEADERS = {
	"content-type": "text/html; charset=utf-8", "cache-control": "no-store",
	"content-security-policy": "default-src 'none'; img-src 'self' blob: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
	"referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
};

export const VIEWER_HTML = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark"><title>DSH Browser</title><link id="favicon" rel="icon" href="data:,">
<style>
:root{--bg:#fff;--chrome:#dee1e6;--tab:#fff;--tabh:#eef0f3;--fg:#1f1f1f;--muted:#5f6368;--line:rgba(0,0,0,.14);--omni:#f1f3f4;--accent:#1a73e8;--warn:#fef7e0;--warnfg:#7a4f01;--info:#e8f0fe;--infofg:#174ea6;--ok:#e6f4ea;--okfg:#137333;font:13px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
@media(prefers-color-scheme:dark){:root{--bg:#202124;--chrome:#35363a;--tab:#202124;--tabh:#2a2b2e;--fg:#e8eaed;--muted:#9aa0a6;--line:rgba(255,255,255,.14);--omni:#282a2d;--accent:#8ab4f8;--warn:#3c3014;--warnfg:#fdd663;--info:#1e2a3d;--infofg:#a8c7fa;--ok:#1e3326;--okfg:#81c995}}
*{box-sizing:border-box}html,body{height:100%;margin:0}
html,body{overscroll-behavior:none}
body{display:flex;flex-direction:column;height:100dvh;background:var(--bg);color:var(--fg);overflow:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}
button,input{font:inherit;color:inherit}
#strip{display:flex;align-items:flex-end;gap:2px;padding:6px 6px 0;background:var(--chrome);overflow-x:auto;scrollbar-width:none;flex:none}
#strip::-webkit-scrollbar{display:none}
.tab{display:flex;align-items:center;gap:6px;min-width:120px;max-width:220px;flex:0 1 220px;height:32px;padding:0 6px 0 12px;border-radius:8px 8px 0 0;background:transparent;cursor:pointer;user-select:none;position:relative}
.tab:hover{background:var(--tabh)}.tab.sel{background:var(--tab)}
.tab:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.tab .t{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.tab .ic{flex:none;position:relative;width:16px;height:16px;display:flex;align-items:center;justify-content:center;color:var(--muted)}
.tab .ic img{width:16px;height:16px;object-fit:contain}
.tab .ic .spin{width:14px;height:14px;border-radius:50%;border:2px solid var(--line);border-top-color:var(--accent);animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.tab .b{position:absolute;right:-3px;bottom:-3px;width:8px;height:8px;border-radius:50%}
.tab .b:not(.ask):not(.you):not(.agent):not(.idle){display:none}
.tab .b.ask{background:#f9ab00}.tab .b.you{background:#1e8e3e}.tab .b.agent{background:var(--accent)}.tab .b.idle{background:transparent;box-shadow:inset 0 0 0 1.5px var(--muted)}
.tab .x{flex:none;border:0;background:none;width:20px;height:20px;border-radius:50%;line-height:18px;padding:0;cursor:pointer;color:var(--muted)}
.tab .x:hover{background:var(--line)}
#newtab{flex:none;border:0;background:none;width:28px;height:28px;margin:0 0 2px 2px;border-radius:50%;font-size:18px;line-height:26px;padding:0;cursor:pointer;color:var(--muted)}
#newtab:hover{background:var(--tabh)}
#bar{position:relative;z-index:4;display:flex;align-items:center;gap:4px;padding:6px 8px;background:var(--tab);border-bottom:1px solid var(--line);flex:none}
.nav{border:0;background:none;width:32px;height:32px;border-radius:50%;font-size:16px;line-height:30px;padding:0;cursor:pointer;color:var(--muted);flex:none}
.nav:hover:not(:disabled){background:var(--tabh)}.nav:disabled{opacity:.35;cursor:default}
.nav svg{vertical-align:middle}
#viewbtn[aria-expanded=true]{background:var(--tabh)}
#view-options{position:absolute;right:8px;top:calc(100% + 4px);min-width:196px;padding:6px;background:var(--tab);border:1px solid var(--line);border-radius:10px;box-shadow:0 4px 24px rgba(0,0,0,.25)}
#view-options button{background:none;border:0;border-radius:6px;padding:7px 10px;text-align:left;cursor:pointer}
#view-options button:hover:not(:disabled){background:var(--tabh)}
#view-options button:disabled{opacity:.45;cursor:default}
#view-options button[aria-pressed=true]{background:var(--info);color:var(--infofg)}
#zoom-row,#pagezoom-row{display:flex;align-items:center;justify-content:space-between;gap:4px}
#zoom-row span,#pagezoom-row span{flex:1;padding:0 6px;color:var(--muted);font-size:12px}
#fillbtn[aria-pressed=true]{color:var(--accent)}
#zoomreset,#pzreset{font-variant-numeric:tabular-nums;text-align:center}
#fitbtn,#panbtn{display:block;width:100%}
#omniwrap{flex:1;min-width:0;position:relative;display:flex;align-items:center;height:34px;border-radius:17px;background:var(--omni)}
#omniwrap:focus-within{box-shadow:0 0 0 2px var(--accent);background:var(--tab)}
#lock{flex:none;display:flex;align-items:center;gap:4px;margin-left:12px;color:var(--muted);font-size:12px;white-space:nowrap}
#lock.insecure{color:#c5221f}
@media(prefers-color-scheme:dark){#lock.insecure{color:#f28b82}}
#omnifield{flex:1;min-width:0;position:relative;height:100%}
#omni{width:100%;height:100%;border:0;background:transparent;padding:0 14px 0 10px;outline:none}
#omni.fmt:not(:focus){color:transparent}
#omnifmt{position:absolute;inset:0;display:flex;align-items:center;padding:0 14px 0 10px;pointer-events:none;white-space:nowrap;overflow:hidden}
#omnifmt .r{color:var(--muted);overflow:hidden;text-overflow:ellipsis}
#omni:focus + #omnifmt{display:none}
#suggest{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:6;padding:4px;background:var(--tab);border:1px solid var(--line);border-radius:10px;box-shadow:0 4px 24px rgba(0,0,0,.25);max-height:min(60vh,calc(100dvh - var(--covered,0px) - 110px));overflow:auto}
#suggest .s{display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:6px;cursor:pointer;white-space:nowrap;overflow:hidden}
#suggest .s[aria-selected=true]{background:var(--tabh)}
#suggest .s svg{flex:none;color:var(--muted)}
#suggest .s .st{flex:none;max-width:55%;overflow:hidden;text-overflow:ellipsis}
#suggest .s .su{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;color:var(--accent)}
#suggest .s .k{flex:none;color:var(--muted);font-size:11px}
#progress{position:absolute;left:0;right:0;bottom:-1px;height:2px;pointer-events:none;opacity:0;transition:opacity .3s}
#progress.on{opacity:1}
#progress div{height:100%;width:0;background:var(--accent);transition:width .35s ease}
#dlbtn{position:relative}
#dlbtn.new::after{content:"";position:absolute;top:5px;right:5px;width:7px;height:7px;border-radius:50%;background:var(--accent)}
#dlbtn[aria-expanded=true]{background:var(--tabh)}
#downloads{position:absolute;right:8px;top:calc(100% + 4px);z-index:5;width:min(340px,calc(100vw - 16px));max-height:60vh;overflow:auto;padding:6px;background:var(--tab);border:1px solid var(--line);border-radius:10px;box-shadow:0 4px 24px rgba(0,0,0,.25)}
#downloads .d{display:flex;flex-direction:column;gap:2px;padding:8px 10px;border-radius:6px}
#downloads .d+.d{border-top:1px solid var(--line)}
#downloads .n{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#downloads .m{color:var(--muted);font-size:12px}
#downloads a{align-self:flex-start;margin-top:2px;color:var(--accent);font-size:12.5px;text-decoration:none}
#downloads a:hover{text-decoration:underline}
#findbar{display:flex;align-items:center;gap:4px;padding:4px 8px;background:var(--tab);border-bottom:1px solid var(--line);flex:none}
#findq{flex:0 1 320px;min-width:0;height:28px;border:1px solid var(--line);border-radius:6px;background:var(--omni);padding:0 8px;outline:none}
#findq:focus{border-color:var(--accent)}
#findbar.none #findq{background:#fce8e6}
@media(prefers-color-scheme:dark){#findbar.none #findq{background:#3c2323}}
#findcount{min-width:52px;padding:0 4px;color:var(--muted);font-size:12px;text-align:right;font-variant-numeric:tabular-nums}
#chooserbar{display:flex;align-items:center;gap:8px;padding:6px 12px;background:var(--info);color:var(--infofg);border-bottom:1px solid var(--line);flex:none;font-size:12.5px}
#chooserbar span{flex:1;min-width:0}
#chooserbar button{border:1px solid currentColor;background:none;border-radius:14px;padding:3px 12px;cursor:pointer;color:inherit}
#chooserbar button.primary{background:var(--accent);color:#fff;border-color:transparent}
@media(prefers-color-scheme:dark){#chooserbar button.primary{color:#202124}}
#ctxmenu{position:fixed;z-index:7;min-width:210px;max-width:calc(100vw - 16px);padding:4px;background:var(--tab);border:1px solid var(--line);border-radius:8px;box-shadow:0 4px 24px rgba(0,0,0,.3)}
#ctxmenu button{display:block;width:100%;text-align:left;background:none;border:0;padding:6px 14px;border-radius:4px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#ctxmenu button:disabled{opacity:.4;cursor:default}
#ctxmenu button:hover,#ctxmenu button:focus{background:var(--tabh);outline:none}
#ctxmenu hr{border:0;border-top:1px solid var(--line);margin:4px 0}
#picklist{position:absolute;z-index:6;overflow:auto;padding:4px 0;background:var(--tab);color:var(--fg);border:1px solid var(--line);border-radius:6px;box-shadow:0 4px 24px rgba(0,0,0,.3);outline:none}
#picklist .o{padding:4px 12px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#picklist .o.in{padding-left:24px}
#picklist .o.hl{background:var(--tabh)}
#picklist .o[aria-selected=true]{font-weight:600}
#picklist .o[aria-disabled=true]{opacity:.45;cursor:default}
#picklist .g{padding:4px 12px;font-weight:600;color:var(--muted);font-size:12px}
#pickinput{position:absolute;z-index:6;opacity:0;pointer-events:none;border:0;padding:0;margin:0}
#pickinput.shown{opacity:1;pointer-events:auto;border:2px solid var(--accent);border-radius:4px;background:var(--tab);color:var(--fg);font-size:16px}
@media(pointer:coarse){#ctxmenu button{padding:10px 16px}#suggest .s{padding:10px}#picklist .o{padding:10px 14px}}
#ret{flex:none;height:32px;border:0;border-radius:16px;padding:0 14px;background:var(--accent);color:#fff;cursor:pointer;font-weight:500}
@media(prefers-color-scheme:dark){#ret{color:#202124}}
#info{flex:none;display:none;align-items:center;gap:8px;padding:7px 12px;font-size:12.5px;border-bottom:1px solid var(--line)}
#info.on{display:flex}#info.warn{background:var(--warn);color:var(--warnfg)}#info.info{background:var(--info);color:var(--infofg)}#info.ok{background:var(--ok);color:var(--okfg)}
#info span{flex:1;min-width:0;overflow-wrap:anywhere}
#page{flex:1;min-height:0;position:relative;touch-action:none;display:flex;align-items:center;justify-content:center;overflow:hidden;background:var(--bg);outline:none}
/* hidden always hides, whatever display an element has below */
[hidden]{display:none!important}
#frame{display:block;max-width:100%;max-height:100%;user-select:none;-webkit-user-select:none;-webkit-user-drag:none;touch-action:none;cursor:var(--page-cursor,default);transform-origin:0 0}
#vframe{position:absolute;z-index:1;pointer-events:none;transform-origin:0 0;max-width:100%;max-height:100%}
#frame.under-video{opacity:0}
#around{position:absolute;z-index:1;overflow:hidden;pointer-events:none;transform-origin:0 0;--k:1}
#around[hidden]{display:none}
/* Each piece is a layer of its own, so a phone only moves them and draws nothing anew. */
#within,#whole{position:absolute;inset:0;overflow:hidden}
#within{background:#fff}
#paper{position:absolute;inset:0;will-change:transform}
#around :is(img,canvas){position:absolute;display:block;max-width:none;will-change:transform}
#around .still{transition:top .15s ease-out}
#picture-row{display:flex;align-items:center;gap:4px}
#picture-row span{flex:1;padding:0 6px;color:var(--muted);font-size:12px}
#picture-row button{padding:5px 8px}
#view-options button[hidden]{display:none}
#linkhint{position:absolute;z-index:3;bottom:0;left:0;max-width:min(60%,520px);padding:3px 8px;background:var(--tab);color:var(--muted);border:1px solid var(--line);border-left:0;border-bottom:0;border-top-right-radius:6px;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}
#linkhint.right{left:auto;right:0;border-left:1px solid var(--line);border-right:0;border-top-right-radius:0;border-top-left-radius:6px}
#kbbtn.hint{color:var(--accent);background:var(--info)}
#zoomchip{flex:none;margin-right:6px;border:0;border-radius:11px;padding:1px 8px;background:var(--tabh);color:var(--muted);font-size:11.5px;cursor:pointer}
#zoomchip:hover{color:var(--fg)}
#dropzone{position:absolute;inset:8px;z-index:4;display:flex;align-items:center;justify-content:center;border:2px dashed var(--accent);border-radius:12px;background:color-mix(in srgb,var(--accent) 10%,transparent);color:var(--accent);font-weight:500;pointer-events:none}
#gesture{position:absolute;z-index:5;width:38px;height:38px;border-radius:50%;background:var(--tab);color:var(--muted);box-shadow:0 2px 10px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;font-size:19px;pointer-events:none}
#gesture.ready{color:#fff;background:var(--accent)}
@media(prefers-color-scheme:dark){#gesture.ready{color:#202124}}
#frame.pan-view{cursor:grab}#frame.pan-view:active{cursor:grabbing}
.ripple{position:absolute;width:36px;height:36px;margin:-18px 0 0 -18px;border-radius:50%;background:var(--accent);pointer-events:none;animation:rip .45s ease-out forwards;z-index:2}
@media(prefers-reduced-motion:reduce){
 #page.glide :is(#frame,#vframe){transition:none}
 .tab .ic .spin,.ripple{animation:none}
 .ripple{display:none}
 #progress,#progress div{transition:none}
}
@keyframes rip{from{transform:scale(.3);opacity:.45}to{transform:scale(1.4);opacity:0}}
#empty{margin:auto;padding:32px 16px;text-align:center;color:var(--muted);max-width:420px}
#frozen{position:absolute;z-index:2;top:12px;max-width:calc(100% - 24px);padding:6px 12px;border-radius:8px;background:var(--info);color:var(--infofg);font-size:12.5px;pointer-events:none}
#stream-status{position:absolute;z-index:2;bottom:12px;max-width:calc(100% - 24px);padding:6px 12px;border-radius:8px;background:var(--warn);color:var(--warnfg);pointer-events:none}
#frame[data-stale]{cursor:wait}
.kb{position:absolute;left:0;top:0;width:2px;height:1.2em;opacity:0;border:0;padding:0;resize:none;font-size:16px;background:transparent;color:transparent;caret-color:transparent;pointer-events:none}
#dialog{position:absolute;top:16px;left:50%;transform:translateX(-50%);width:min(420px,calc(100% - 32px));background:var(--tab);color:var(--fg);border-radius:10px;box-shadow:0 4px 24px rgba(0,0,0,.35);padding:16px;display:none;z-index:3}
#dialog p{margin:0 0 12px;white-space:pre-wrap;overflow-wrap:anywhere}
#dialog input{width:100%;margin:0 0 12px;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--omni)}
#dialog .row{display:flex;justify-content:flex-end;gap:8px}
#dialog button{border:1px solid var(--line);background:var(--tab);border-radius:16px;padding:5px 16px;cursor:pointer}
#dialog button.primary{background:var(--accent);color:#fff;border-color:transparent}
#kbbtn{display:none}
#page.glide :is(#frame,#vframe,#around){transition:transform .18s ease-out}
@media(max-width:560px){#lock span{display:none}#lock{margin-left:10px}#bar{gap:2px;padding:6px 4px}.nav{width:30px}#ret{padding:0 10px}#info{padding:5px 10px;cursor:pointer}#info span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#info.open span{white-space:normal}}
/* Fingers need bigger targets, and phones zoom the whole page to a field with smaller text. */
@media(pointer:coarse){
 #kbbtn{display:block}
 .nav{width:40px;height:40px;line-height:38px}
 #omniwrap{height:40px;border-radius:20px}
 #omnifmt{font-size:15px}
 :is(#omni,#findq,#dprompt){font-size:16px}
 #findq{height:36px}
 .tab{min-width:112px;height:40px}.tab .x{width:32px;height:32px;line-height:30px}
 #newtab{width:40px;height:40px;line-height:38px;margin:0}
 #ret{height:40px;border-radius:20px}
 #view-options button{padding:11px 12px}
 #chooserbar button,#dialog button{padding:9px 18px;border-radius:20px}
}
@media(pointer:coarse) and (max-width:560px){
 .nav{width:40px}
 #fillbtn,#fwd:disabled{display:none}
 /* The address gets the whole row while it is edited; an agent's request gets a row of its own for its answers. */
 #bar:has(#omni:focus) .nav{display:none}
 #bar.asks{flex-wrap:wrap}
 #bar.asks::after{content:"";order:1;flex-basis:100%}
 #bar.asks :is(#ret,#cancelhelp){order:2;flex:1;height:40px}
 #bar.asks #cancelhelp{border-radius:20px;background:var(--omni)}
}
#view-options{max-width:calc(100vw - 16px);overflow:auto;overscroll-behavior:contain}
#view-options button{overflow-wrap:anywhere}
:is(#bar,#view-options,#findbar,.tab) button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
@media(prefers-reduced-motion:no-preference){
 #view-options:not([hidden]){animation:options-in 135ms ease-out}
 .nav,.tab .x,#view-options button{transition:background-color 125ms ease-out,color 125ms ease-out}
}
@keyframes options-in{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
</style></head><body>
<div id="strip" role="tablist" aria-label="Tabs"><button id="newtab" title="New tab" aria-label="New tab">+</button></div>
<div id="bar">
 <button class="nav" id="back" title="Back" aria-label="Back">&#8592;</button>
 <button class="nav" id="fwd" title="Forward" aria-label="Forward">&#8594;</button>
 <button class="nav" id="reload" title="Reload" aria-label="Reload">&#8635;</button>
 <div id="omniwrap">
  <span id="lock" hidden></span>
  <div id="omnifield"><input id="omni" type="text" inputmode="search" enterkeyhint="go" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Search Google or type a URL" aria-label="Address bar" aria-controls="suggest"><div id="omnifmt" aria-hidden="true"></div></div>
  <button id="zoomchip" type="button" hidden title="Page zoom for this site: click to reset"></button>
  <div id="suggest" role="listbox" aria-label="Suggestions" hidden></div>
 </div>
 <button class="nav" id="fillbtn" aria-pressed="true" title="Fill the window with the page" aria-label="Fill the window with the page"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/></svg></button>
 <button class="nav" id="viewbtn" title="View options" aria-label="View options" aria-controls="view-options" aria-expanded="false"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><circle cx="7" cy="7" r="4.25"/><path d="m10.2 10.2 3 3M5 7h4M7 5v4"/></svg></button>
 <div id="view-options" role="group" aria-label="Browser view" hidden>
  <div id="pagezoom-row" title="Page zoom. Automatic makes wide pages fit">
   <span>Page</span>
   <button id="pzout" type="button" aria-label="Decrease page zoom">−</button>
   <button id="pzreset" type="button" aria-label="Automatic page zoom">Auto</button>
   <button id="pzin" type="button" aria-label="Increase page zoom">+</button>
  </div>
  <div id="zoom-row" title="Magnify without changing the page">
   <span>Magnify</span>
   <button id="zoomout" type="button" aria-label="Zoom out">−</button>
   <button id="zoomreset" type="button" title="Reset zoom" aria-label="Reset zoom">100%</button>
   <button id="zoomin" type="button" aria-label="Zoom in">+</button>
  </div>
  <button id="fitbtn" type="button" aria-pressed="false">Fill the window with the page</button>
  <button id="panbtn" type="button" aria-pressed="false">Drag to pan</button>
  <button id="findbtn" type="button">Find in page…</button>
  <div id="picture-row" title="Auto suits most connections. Save data uses less. Sharp looks best."><span>Picture</span><button type="button" data-picture="auto">Auto</button><button type="button" data-picture="lite">Save data</button><button type="button" data-picture="full">Sharp</button></div>
  <button id="detail-once" hidden type="button">Load sharp frame</button>
  <button id="copybtn" type="button">Copy selected text</button>
 </div>
 <button class="nav" id="dlbtn" title="Downloads" aria-label="Downloads" aria-controls="downloads" aria-expanded="false" hidden><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M8 2.5v7.5M4.75 6.75 8 10l3.25-3.25M3 12.5h10"/></svg></button>
 <div id="downloads" role="group" aria-label="Downloads" hidden></div>
 <button id="returntodock" class="nav" aria-label="Return to DSH side panel" title="Return to DSH side panel" hidden><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M10 3v10M4 8h4m-2-2 2 2-2 2"/></svg></button>
 <button class="nav" id="kbbtn" title="Keyboard" aria-label="Show keyboard" aria-pressed="false"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><rect x="2" y="5" width="16" height="10.5" rx="2"/><path d="M5 8h.01M8.3 8h.01M11.7 8h.01M15 8h.01M5 10.4h.01M8.3 10.4h.01M11.7 10.4h.01M15 10.4h.01M7 13h6"/></svg></button>
 <button id="ret" hidden>Done</button>
 <button id="cancelhelp" class="nav" hidden title="Cancel" aria-label="Cancel the request" style="width:auto;padding:0 10px;font-size:13px">Cancel</button>
 <div id="progress" aria-hidden="true"><div></div></div>
</div>
<div id="findbar" role="search" aria-label="Find in page" hidden>
 <input id="findq" type="text" enterkeyhint="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Find in page" aria-label="Find in page">
 <span id="findcount" role="status"></span>
 <button class="nav" id="findprev" title="Previous match (Shift+Enter)" aria-label="Previous match">&#8963;</button>
 <button class="nav" id="findnext" title="Next match (Enter)" aria-label="Next match">&#8964;</button>
 <button class="nav" id="findclose" title="Close (Esc)" aria-label="Close find bar">&#10005;</button>
</div>
<div id="chooserbar" hidden><span id="choosertext"></span><button id="choosebtn" class="primary" type="button">Choose file…</button><button id="choosecancel" type="button">Cancel</button><input id="chooserfile" type="file" hidden></div>
<div id="info" role="status"><span id="infotext"></span></div>
<div id="ctxmenu" role="menu" aria-label="Page menu" hidden></div>
<div id="page" tabindex="-1">
 <img id="frame" alt="" draggable="false" hidden>
 <canvas id="vframe" aria-hidden="true" hidden></canvas>
 <div id="around" aria-hidden="true" hidden><div id="within"><div id="whole"><div id="paper"><canvas id="shown"></canvas></div><canvas id="cuts"></canvas></div></div></div>
 <div id="empty">Loading…</div>
 <textarea class="kb" id="kbback" aria-label="Previous field of the page" hidden></textarea>
 <textarea class="kb" id="kb" aria-label="Keyboard input for the page" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
 <textarea class="kb" id="kbnext" aria-label="Next field of the page" hidden></textarea>
 <div id="stream-status" role="status" hidden></div>
 <div id="frozen" role="status" hidden>Page size is frozen while the agent uses it</div>
 <div id="linkhint" role="status" hidden></div>
 <div id="dropzone" hidden>Drop to give the file to the page</div>
 <div id="gesture" aria-hidden="true" hidden></div>
 <div id="picklist" role="listbox" aria-label="Options" tabindex="-1" hidden></div>
 <input id="pickinput" aria-label="Choose a value" hidden>
 <div id="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dmsg"><p id="dmsg"></p><input id="dprompt" type="text" aria-label="Answer" autocomplete="off" hidden><div class="row"><button id="ddismiss">Cancel</button><button id="daccept" class="primary">OK</button></div></div>
</div>
<script>
(() => {
 const $ = (id) => document.getElementById(id);
 const api = (p) => new URL("api/" + p, location.href);
 const params = new URLSearchParams(location.search);
 const surface = params.get("surface");
 const docked = surface === "dock" && window.parent !== window;
 let hiddenByPanel = false;
 let outsidePanel = docked && typeof IntersectionObserver === "function";
 const notShown = () => document.hidden || hiddenByPanel || outsidePanel;
 const poppedOut = surface === "popup" && window.opener;
 const initialTab = params.get("tab");
 const pinned = docked ? initialTab : null;
 const session = params.get("session");
 const channel = params.get("channel");
 $("omni").disabled = !!pinned;
 const sendToParent = (type, tab, extra = {}) => window.parent.postMessage({ type, tab, ...extra }, location.origin);
 $("strip").hidden = docked || !!pinned;
 $("returntodock").hidden = !poppedOut;
 $("returntodock").onclick = () => {
  if (window.opener?.closed) { info("The DSH window behind this one is closed.", "warn"); return; }
  window.opener?.postMessage({ type: "dsh-browser:return-to-dock", tab: sel?.tabId, session, channel }, location.origin);
 };
 let status = null, sel = null, lastBlob = "", lastInput = 0, omniEditing = false, title = "", etag = "", etagTab = "", reportedTab = "";
 // Fill: the page takes the size of this window (on by default; the choice is remembered on this device).
 let fitOn = (() => { try { const v = localStorage.getItem("dshBrowserFill"); if (v !== null) return v === "1"; return localStorage.getItem("dshBrowserFit") !== "0"; } catch {} return true; })();
 const PAGE_ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5];
 // Page zoom is remembered per site on this device, as Chrome does. Other sites are automatic: 100%, or as much
 // less as a page needs to fit (null here; the browser measures it).
 const siteZooms = (() => { try { return JSON.parse(localStorage.getItem("dshBrowserSiteZoom") || "{}") || {}; } catch { return {}; } })();
 const siteOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.host : ""; } catch { return ""; } };
 let pageZoom = null, zoomSite = null, fitted = false; // fitted: the page has the size this panel asked for
 /** The zoom the page shows at now, for the buttons and the menu. */
 const zoomNow = () => pageZoom ?? (fitted && frameViewport?.width && lastSize ? Math.min(1, lastSize.w / frameViewport.width) : 1);
 const coarse = matchMedia("(pointer:coarse)").matches;
 const touches = new Map(); let pinch = null, zoom = { s: 1, x: 0, y: 0 };
 const titles = new Map(), known = new Set(); let order = [];
 // Which open remote page this is: of several showing one tab, the one you last used sets its size.
 const viewerId = Math.random().toString(36).slice(2, 12);
 // A tab this page just opened stays selected until the browser lists it: a tab list asked
 // for before it existed can arrive after it (a slow link), and would otherwise select another tab.
 let opened = null;
 const blank = (t) => !t.url || t.url === "about:blank" || t.url.startsWith("chrome://");
 async function withDeadline(ms, run) {
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(new DOMException("That took too long. Try again.", "TimeoutError")), ms);
  try { return await run(request.signal); }
  finally { clearTimeout(timer); }
 }
 const post = async (body, signal) => {
  const r = await fetch(api("action"), { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-dsh-browser": "1" }, body: JSON.stringify(body), signal });
  const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
  if (signal?.aborted) throw signal.reason ?? new Error("That took too long. Try again.");
  if (!j.ok) throw Object.assign(new Error(j.error || "failed"), { code: j.code });
  return j;
 };
 const info = (text, cls) => { const el = $("info"); el.className = text ? "on " + (cls || "info") : ""; $("infotext").textContent = text || ""; };
 let flash = 0;
 const fail = (e) => { info(e.message || String(e), "warn"); flash = Date.now(); };
 function tabsList() { const out = []; for (const p of status?.profiles ?? []) for (const t of p.tabs) out.push({ profile: p.name, preview: p.preview, ...t }); return out; }
 const label = (t) => { if (sel && t.tabId === sel.tabId && title) return title; if (t.title) return t.title; if (titles.has(t.tabId + t.url)) return titles.get(t.tabId + t.url); if (t.preview) return "Workspace preview"; if (blank(t)) return "New tab"; try { const u = new URL(t.url); return u.host + (u.pathname === "/" ? "" : u.pathname); } catch { return t.url && t.url !== "about:blank" ? t.url : "New tab"; } };
 const tabElements = new Map();
 function renderTabs(list) {
  const strip = $("strip");
  const visible = new Set(list.map(t => t.tabId));
  for (const [id, el] of tabElements) {
   if (!visible.has(id)) { el.remove(); tabElements.delete(id); }
  }
  let next = strip.firstElementChild;
  for (const t of list) {
   let el = tabElements.get(t.tabId);
   if (!el) {
    el = document.createElement("div");
    el.setAttribute("role", "tab");
    const dot = document.createElement("span"); dot.className = "ic";
    const text = document.createElement("span"); text.className = "t";
    const close = document.createElement("button"); close.className = "x"; close.textContent = "×"; close.title = "Close tab"; close.setAttribute("aria-label", "Close tab");
    close.onclick = async ev => { ev.stopPropagation(); try { await post({ action: "close-tab", profile: t.profile, tab: t.tabId }); await refreshStatus(); } catch (e) { fail(e); } };
    el.onclick = () => {
     if (sel?.tabId === t.tabId) return;
     sel = tabsList().find(page => page.tabId === t.tabId) ?? t;
     title = ""; saveSelection(t.tabId); render(); wakeFrame();
    };
    el.append(dot, text, close);
    // As in Chrome: the middle button closes a tab; a right-click offers its own menu.
    el.addEventListener("mousedown", (ev) => { if (ev.button === 1) ev.preventDefault(); });
    el.addEventListener("auxclick", (ev) => { if (ev.button === 1) { ev.preventDefault(); close.onclick(ev); } });
    el.addEventListener("contextmenu", (ev) => {
     ev.preventDefault();
     const tab = tabsList().find((x) => x.tabId === t.tabId) ?? t;
     openMenu({ x: ev.clientX, y: ev.clientY }, [
      ["Reload", () => post({ action: "input", profile: tab.profile, tab: tab.tabId, inputs: [{ type: "reload" }], viewer: viewerId }).then(() => refreshStatus(), fail)],
      ["Duplicate", () => openNewTab(tab.url, tab, false), blank(tab)],
      ["Reopen closed tab", () => reopenClosed(), !status?.closedTabs?.length],
      null,
      ["Close tab", () => close.onclick(ev)],
     ]);
    });
    el.onkeydown = event => {
     if (event.target !== el) return;
     if (event.key === "Enter" || event.key === " ") { event.preventDefault(); el.click(); return; }
     if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
     event.preventDefault();
     const index = order.indexOf(t.tabId), last = order.length - 1;
     const next = event.key === "Home" ? 0 : event.key === "End" ? last :
      event.key === "ArrowLeft" ? (index + last) % order.length : (index + 1) % order.length;
     const adjacent = tabElements.get(order[next]);
     adjacent?.click(); adjacent?.focus();
    };
    tabElements.set(t.tabId, el);
   }
   el.className = "tab" + (sel && sel.tabId === t.tabId ? " sel" : "");
   el.setAttribute("aria-selected", String(!!(sel && sel.tabId === t.tabId)));
   el.tabIndex = sel?.tabId === t.tabId ? 0 : -1;
   el.title = (t.url || "about:blank") + (t.owner === "you" ? "" : " — " + t.owner + (t.active ? ", working" : ", idle"));
   // The site's icon (a spinner while loading); its badge: blue while an agent works in it, amber when the agent
   // waits for you, green while you have control, a grey ring for an agent's tab it is not using at the moment.
   const ic = el.firstElementChild, look = t.loading ? "spin" : t.icon ? "icon:" + t.icon : "globe";
   if (ic.dataset.look !== look) {
    ic.dataset.look = look;
    let face;
    if (look === "spin") { face = document.createElement("span"); face.className = "spin"; }
    else if (t.icon) { face = document.createElement("img"); face.alt = ""; face.src = api("icon") + "?k=" + encodeURIComponent(t.icon); face.onerror = () => { ic.dataset.look = "globe"; face.replaceWith(globe()); }; }
    else face = globe();
    const badge = document.createElement("span");
    ic.replaceChildren(face, badge);
   }
   ic.lastElementChild.className = "b " + ((t.waiting || t.takeoverRequest) && !t.human ? "ask" : t.human ? "you" : t.owner !== "you" ? (t.active ? "agent" : "idle") : "");
   const text = el.children[1], name = label(t);
   if (text.textContent !== name) text.textContent = name;
   if (el !== next) strip.insertBefore(el, next);
   next = el.nextElementSibling;
  }
 }
 const SVG_NS = "http://www.w3.org/2000/svg";
 const svgIcon = (paths, size = 14) => {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "stroke-width": "1.25", "aria-hidden": "true" })) svg.setAttribute(k, v);
  for (const d of paths) { const p = document.createElementNS(SVG_NS, "path"); p.setAttribute("d", d); svg.appendChild(p); }
  return svg;
 };
 const ICONS = {
  globe: ["M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2Z", "M2 8h12", "M8 2c2 2 2 10 0 12", "M8 2c-2 2-2 10 0 12"],
  search: ["M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z", "m10 10 3.5 3.5"],
  tab: ["M2.5 4.5h11v8h-11z", "M2.5 7h11"],
  lock: ["M4.5 7.5h7v5.5h-7z", "M6 7.5V5.5a2 2 0 0 1 4 0v2"],
  warn: ["M8 2.5 14 13H2z", "M8 6.5v3", "M8 11.2v.1"],
 };
 const globe = () => svgIcon(ICONS.globe);
 // The address bar's left end: a lock for a secure connection, "Not secure" for plain HTTP (not this computer's own).
 function renderLock() {
  const lock = $("lock");
  let kind = "";
  try { const u = new URL(sel?.url || ""); kind = u.protocol === "https:" ? "secure" : u.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname) && !u.hostname.endsWith(".localhost") ? "insecure" : ""; } catch {}
  lock.hidden = !kind;
  if (lock.dataset.kind === kind) return;
  lock.dataset.kind = kind; lock.className = kind;
  if (kind === "secure") { lock.replaceChildren(svgIcon(ICONS.lock)); lock.title = "Connection is secure"; }
  else if (kind === "insecure") { const t = document.createElement("span"); t.textContent = "Not secure"; lock.replaceChildren(svgIcon(ICONS.warn), t); lock.title = "Your connection to this site is not secure"; }
  else { lock.replaceChildren(); lock.title = ""; }
 }
 // The address as a browser shows it while you are not editing it: the site in full, the rest of the address quieter.
 function renderOmniFmt() {
  const fmt = $("omnifmt"), url = !omniEditing && sel?.url && sel.url !== "about:blank" ? sel.url : "";
  let host = "", rest = url;
  try { const u = new URL(url); if (/^https?:$/.test(u.protocol)) { host = u.host; rest = u.pathname === "/" && !u.search && !u.hash ? "" : u.pathname + u.search + u.hash; } } catch {}
  $("omni").classList.toggle("fmt", !!url);
  if (fmt.dataset.url === url) return;
  fmt.dataset.url = url;
  const h = document.createElement("span"); h.textContent = host;
  const r = document.createElement("span"); r.className = "r"; r.textContent = rest;
  fmt.replaceChildren(...(url ? [h, r] : []));
 }
 // Loading: the reload button stops it, and a thin bar shows how far it has got.
 let progressTimer = 0, progressShown = 0;
 // The bar only moves forward: a load that begins while the last one's bar is still closing, or another tab's
 // that is less far, starts again from the left instead of sliding back.
 function setProgress(fill, percent) {
  if (percent < progressShown) { fill.style.transition = "none"; fill.style.width = "0"; void fill.offsetWidth; fill.style.transition = ""; }
  progressShown = percent; fill.style.width = percent + "%";
 }
 function renderLoading() {
  const loading = !!sel?.loading && !blank(sel), bar = $("progress"), fill = bar.firstElementChild;
  const reload = $("reload");
  if (reload.dataset.mode !== (loading ? "stop" : "reload")) {
   reload.dataset.mode = loading ? "stop" : "reload";
   reload.textContent = loading ? "\u2715" : "\u21bb";
   reload.title = loading ? "Stop loading (Esc)" : "Reload (Ctrl+R)";
   reload.setAttribute("aria-label", loading ? "Stop loading" : "Reload");
  }
  clearTimeout(progressTimer);
  if (loading) { bar.classList.add("on"); setProgress(fill, Math.max(8, Math.min(95, (sel.progress || 0.1) * 100))); }
  else if (bar.classList.contains("on")) { setProgress(fill, 100); progressTimer = setTimeout(() => { bar.classList.remove("on"); progressTimer = setTimeout(() => setProgress(fill, 0), 300); }, 250); }
 }
 // The strip's order: a tab opened from a page goes next to it, after the tabs it opened before, as in Chrome.
 let displayOrder = [];
 function arrange(list) {
  const ids = new Set(list.map((t) => t.tabId)), byId = new Map(list.map((t) => [t.tabId, t]));
  displayOrder = displayOrder.filter((id) => ids.has(id));
  for (const t of list) {
   if (displayOrder.includes(t.tabId)) continue;
   const opener = t.openerTabId ?? localOpeners.get(t.tabId);
   const at = opener ? displayOrder.indexOf(opener) : -1;
   if (at < 0) { displayOrder.push(t.tabId); continue; }
   let i = at + 1;
   while (i < displayOrder.length && (byId.get(displayOrder[i])?.openerTabId ?? localOpeners.get(displayOrder[i])) === opener) i++;
   displayOrder.splice(i, 0, t.tabId);
  }
  return displayOrder.map((id) => byId.get(id));
 }
 const GLOBE_ICON = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" stroke="#5f6368" stroke-width="1.25"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/></svg>');
 function render() {
  const list = docked && !pinned ? [] : arrange(tabsList().filter(t => !poppedOut || !session ||
   t.session === session || t.viewerSession === session || t.tabId === initialTab));
  let want = pinned || sel?.tabId || new URLSearchParams(location.search).get("tab") || "";
  // Opened for a conversation (?session=…, from its "+" menu): that conversation's current tab.
  if (!want && params.get("session")) { const s = params.get("session"); const m = list.find((t) => t.session === s && t.current) || list.find((t) => t.session === s); if (m) want = m.tabId; }
  // Like a browser: a tab that the page you are using just opened comes to the front.
  const fresh = list.filter((t) => !known.has(t.tabId));
  if (!pinned && known.size && sel) {
   const popup = fresh.find((t) => t.openerTabId === sel.tabId && !t.background && (poppedOut || Date.now() - lastInput < 8000));
   if (popup) { want = popup.tabId; title = ""; }
  }
  for (const t of list) known.add(t.tabId);
  const prevIndex = sel ? order.indexOf(sel.tabId) : -1;
  if (opened && (list.some((t) => t.tabId === opened.tabId) || Date.now() > opened.until)) opened = null;
  if (opened && want === opened.tabId) list.push({ profile: opened.profile, tabId: opened.tabId, url: "", owner: "you" });
  sel = list.find((t) => t.tabId === want) || (pinned ? null : (prevIndex >= 0 ? list[Math.min(prevIndex, list.length - 1)] : null) || list.find((t) => t.takeoverRequest && !t.human) || list[0] || null);
  syncFrameTarget();
  order = list.map((t) => t.tabId);
  if (poppedOut && sel?.tabId && sel.tabId !== reportedTab) {
   reportedTab = sel.tabId;
   announcePopOut();
  }
  if (!docked && !pinned) renderTabs(list);
  const agentTab = sel && sel.owner !== "you";
  $("ret").hidden = $("cancelhelp").hidden = !(agentTab && (sel.human || sel.takeoverRequest));
  $("bar").classList.toggle("asks", !$("ret").hidden);
  for (const id of ["back", "fwd", "reload"]) $(id).disabled = !sel;
  // As a browser does: back and forward only where there is somewhere to go.
  if (sel) { $("back").disabled = sel.canBack === false; $("fwd").disabled = sel.canForward === false; }
  // This window's own icon: the site shown in it.
  const favicon = sel?.icon ? api("icon") + "?k=" + encodeURIComponent(sel.icon) : GLOBE_ICON;
  if ($("favicon").getAttribute("href") !== String(favicon)) $("favicon").setAttribute("href", favicon);
  $("omni").disabled = !!pinned && !sel;
  const agentWorking = agentTab && sel.active && !sel.human;
  const fillNote = agentWorking ? "While the agent works, the page keeps its width and fills the height; it fills completely when the agent is done." : "";
  for (const id of ["fitbtn", "fillbtn"]) { $(id).setAttribute("aria-pressed", String(fitOn)); $(id).title = fillNote || "Fill the window with the page"; }
  const site = siteOf(sel?.url || "");
  if (site !== zoomSite) {
   zoomSite = site;
   const z = PAGE_ZOOMS.includes(siteZooms[site]) ? siteZooms[site] : null;
   if (z !== pageZoom) { pageZoom = z; sendResize(); }
  }
  const shownZoom = zoomNow(), percent = Math.round(shownZoom * 100) + "%";
  $("zoomchip").hidden = pageZoom === null || !site;
  $("zoomchip").textContent = percent;
  $("pzreset").textContent = pageZoom === null && shownZoom > 0.98 ? "Auto" : percent;
  $("pzreset").title = pageZoom === null ? "Automatic: a page that does not fit is shown smaller" : "Back to automatic";
  $("pzout").disabled = shownZoom <= PAGE_ZOOMS[0]; $("pzin").disabled = shownZoom >= PAGE_ZOOMS.at(-1);
  for (const id of ["pzout", "pzreset", "pzin"]) $(id).disabled ||= !!agentWorking;
  $("findbtn").disabled = !sel || blank(sel) || !!agentWorking;
  if (!omniEditing) $("omni").value = sel?.url && sel.url !== "about:blank" ? sel.url : "";
  renderLock(); renderOmniFmt(); renderLoading(); renderChooser(); renderDownloads();
  document.title = (sel ? label(sel) + " — " : "") + "DSH Browser";
  if (!sel) {
   $("frame").hidden = true; $("empty").hidden = false;
   $("empty").textContent = pinned ? "This tab is closed." : "Search or enter an address";
   showDialog(null); if (Date.now() - flash > 4000) info(""); return;
  }
  if (Date.now() - flash > 4000) {
   if (!agentTab) info("");
   else if (sel.takeoverRequest || sel.human) info("The agent needs you: " + (sel.takeoverRequest?.reason || "continue on this page").replace(/[.\s]+$/, "") + ". Press Done when you're finished.", "warn");
   else if (!sel.active) info("");
   else info("An agent (" + sel.owner + ") is using this tab. You can use it too.", "info");
  }
  showDialog(sel.dialog);
  if (blank(sel)) { $("frame").hidden = true; $("empty").hidden = false; $("empty").textContent = "Search or enter an address"; }
  else if ($("frame").hidden) { $("empty").hidden = false; $("empty").textContent = "Loading…"; }
 }
 let shownDialog = null, answeredDialog = null, dialogBusy = false, focusBeforeDialog = null;
 function showDialog(d) {
  const key = d && sel ? sel.tabId + ":" + (d.id ?? d.type + ":" + d.message) : null;
  if (key && (key === shownDialog?.key || key === answeredDialog)) return;
  if (!key && !shownDialog) return;
  const panel = $("dialog"), prompt = $("dprompt");
  prompt.value = "";
  dialogBusy = false;
  $("daccept").disabled = $("ddismiss").disabled = false;
  if (!key) {
   const restore = panel.contains(document.activeElement);
   shownDialog = null; panel.style.display = "none";
   if (restore && focusBeforeDialog?.isConnected) focusBeforeDialog.focus({ preventScroll: true });
   focusBeforeDialog = null;
   return;
  }
  if (!shownDialog) focusBeforeDialog = document.activeElement;
  shownDialog = { key, target: sel, id: d.id, type: d.type };
  $("dmsg").textContent = d.message || d.type;
  prompt.hidden = d.type !== "prompt"; $("ddismiss").hidden = d.type === "alert";
  prompt.value = prompt.hidden ? "" : d.defaultValue ?? "";
  panel.style.display = "block";
  (prompt.hidden ? $("daccept") : prompt).focus({ preventScroll: true });
 }
 let statusSeq = 0, statusShown = 0;
 let statusReads = 0;
 function announcePopOut() {
  if (poppedOut && !window.opener.closed) window.opener.postMessage({ type: "dsh-browser:popout-selection", tab: sel?.tabId, session, channel }, location.origin);
 }
 async function refreshStatus() {
  // Answers can arrive out of order on a slow link: one older than the list shown is dropped.
  const seq = ++statusSeq;
  statusReads++;
  try {
   const j = await withDeadline(6000, async signal => {
    const r = await fetch(api("status"), { credentials: "same-origin", cache: "no-store", signal });
    return r.json();
   });
   if (!j.ok) throw new Error(j.error); if (seq < statusShown) return;
   const previous = sel;
   statusShown = seq; status = j; render();
   announcePopOut();
   if (previous?.tabId !== sel?.tabId || previous?.url !== sel?.url) wakeFrame();
  }
  catch (e) { if (seq === statusSeq) info("Can't reach DSH. Trying again…", "warn"); }
  finally { statusReads--; }
 }

 // Keep one frame in flight. Set the next deadline from when the request began,
 // so capture and network time count towards the interval. Charge only image bytes.
 // How the page reaches this device, remembered on it and never told to the agent. Auto is video away from this
 // computer's own network (a fraction of the bytes) and sharp pictures on it, or Save data where this browser asks for
 // that: smaller pictures, ten a second at most, as video where it can be. Sharp is always full pictures.
 // With any of them, the stream follows what the connection takes.
 const connection = navigator.connection;
 const savedPicture = () => { try { const p = localStorage.getItem("dshBrowserDataMode"); return ["lite", "full"].includes(p) ? p : "auto"; } catch { return "auto"; } };
 let picture = savedPicture(), lite = false;
 function applyPicture(next = picture) {
  const saves = next === "lite" || (next === "auto" && (!!connection?.saveData || /2g$/.test(connection?.effectiveType ?? "")));
  $("detail-once").hidden = !saves;
  for (const b of document.querySelectorAll("#picture-row button")) b.setAttribute("aria-pressed", String(b.dataset.picture === next));
  if (picture === next && lite === saves) return;
  picture = next; lite = saves;
  cancelFrame(); wakeFrame(false);
 }
 const FRAME_INTERVAL = 1000 / 24;
 const BYTES_PER_MS = 375; // target about 3 Mbit/s per visible viewer
 const webp = document.createElement("canvas").toDataURL("image/webp").startsWith("data:image/webp");
 let frameTimer = 0, frameDue = Infinity, frameRequest = null, frameStarted = -Infinity;
 let targetTab = null, targetUrl = null, targetNav;
 let displayedNav = null, staleTimer = 0, delayed = false;
 let bytesDue = 0, urgent = false, unchanged = 0, encoding = "", frameViewport = null;
 const recentInput = () => Date.now() - lastInput < 600 || !!down?.drag || !!down?.mouse;
 function cancelFrame() { stopLive(); cancelStill(); }
 function cancelStill() {
  frameRequest?.abort();
  frameRequest = null;
  clearTimeout(frameTimer); frameTimer = 0; frameDue = Infinity;
 }
 function syncFrameTarget() {
  const id = sel?.tabId ?? null, url = sel?.url ?? null, nav = sel?.navSeq;
  if (id === targetTab && url === targetUrl && nav === targetNav) return;
  if (id === targetTab) cancelStill(); else cancelFrame(); // (a tab's live pictures go on over its pages)
  clearTimeout(staleTimer);
  cancelGesture();
  if (id !== targetTab || nav !== targetNav) keyboardFor("");
  if (id !== targetTab || displayedNav !== nav) {
   displayedNav = null;
   if (findOpen) { $("findcount").textContent = ""; $("findbar").classList.remove("none"); }
   scrolling.frame = null; scrolling.target = null; scrolling.pageScrolls = true; scrolling.max = null;
   if (id !== targetTab || around.nav !== nav) forgetAround(); else placeAround();
   // (while it visibly loads, the spinner and the stop button already say so)
   if (id === targetTab && sel && !blank(sel) && !sel.loading) setStreamWarning("Loading…");
  }
  if (id !== targetTab) {
   hideVideo(); sizeHeld = frozen = false; sentSize = ""; lastSize = null; showFrozen();
   setStreamWarning("");
   showDialog(null);
   hideMenu(); closeFind(false); hidePicker(); clearHover();
   const img = $("frame");
   img.hidden = true; img.removeAttribute("src");
   if (lastBlob) URL.revokeObjectURL(lastBlob);
   lastBlob = ""; frameViewport = null; title = "";
  }
  if (id === targetTab && url !== targetUrl) title = "";
  targetTab = id; targetUrl = url; targetNav = nav;
  etag = ""; encoding = ""; bytesDue = 0; frameStarted = -Infinity;
  if (id) { claimSize = true; setTimeout(() => sendResize(true), 0); }
  wakeFrame();
 }
 function setStreamWarning(text) {
  const warning = $("stream-status");
  warning.textContent = text; warning.hidden = !text;
  $("frame").toggleAttribute("data-stale", !!text);
 }
 function frameFailed(message) {
  if (displayedNav !== null) cancelGesture();
  displayedNav = null; delayed = false;
  etag = ""; encoding = ""; unchanged = 5;
  setStreamWarning(message);
 }
 function frameReady(revision) {
  displayedNav = revision; delayed = false;
  setStreamWarning("");
  clearTimeout(staleTimer);
  staleTimer = setTimeout(pictureDelayed, 3000);
 }
 // Nothing came for a while (a lift, a dead spot). Scrolling goes on and reaches the page when the connection is
 // back: it says how far, not where. A click or a key waits for a picture that shows what it would hit.
 const whileDelayed = (input) => ["wheel", "halt", "up"].includes(input.type) || !pageInput(input);
 function pictureDelayed() {
  if (down && !(down.touch && !down.armed)) cancelGesture();
  clearTimeout(longTimer);
  delayed = true;
  const queue = inputQueues.get(sel?.tabId);
  if (queue) queue.inputs = queue.inputs.filter(whileDelayed);
  setStreamWarning("Slow connection…");
 }
 function wakeFrame(immediate = true) {
  if (!sel || blank(sel) || notShown()) return;
  if (canStream && !pollOnly.has(sel.tabId)) { ensureLive(); return; }
  if (immediate) { unchanged = 0; urgent = true; }
  if (frameRequest) return;
  const period = urgent || recentInput() || unchanged < 2 ? FRAME_INTERVAL : unchanged < 5 ? 240 : 850;
  const now = performance.now();
  const due = Math.max(now, frameStarted + Math.max(period, lite ? 100 : 0), urgent ? 0 : bytesDue);
  if (frameTimer && frameDue <= due) return;
  clearTimeout(frameTimer);
  frameDue = due;
  frameTimer = setTimeout(refreshFrame, due - now);
 }
 function frameWidth() {
  if (!frameViewport) return;
  queueMicrotask(placeVideo);
  showFrozen();
  const pg = $("page");
  const { width, height } = frameViewport;
  $("frame").style.width = (fitOn ? Math.min(pg.clientWidth, pg.clientHeight * width / height) : Math.min(width, pg.clientWidth, pg.clientHeight * width / height)) + "px";
 }
 async function refreshFrame(forceSharp = false) {
  frameTimer = 0; frameDue = Infinity;
  if (!sel || blank(sel) || frameRequest || notShown()) return;
  const { tabId: want, url: address, profile } = sel;
  const request = new AbortController();
  const isCurrent = () => frameRequest === request && sel?.tabId === want && sel.url === address && !notShown();
  const timeout = setTimeout(() => request.abort(), 8000);
  let nextBlob = "";
  frameRequest = request; urgent = false; frameStarted = performance.now();
  try {
   const pg = $("page");
   const sharp = forceSharp || (!lite && !recentInput() && unchanged >= 2);
   const params = new URLSearchParams({ profile, tab: want, v: viewerId, format: webp ? "webp" : "jpeg", q: sharp ? "86" : lite ? "52" : "74" });
   // Add pixels to still frames only when the viewer can show them.
   const needsDetail = frameViewport && Math.min(1, pg.clientWidth / frameViewport.width, pg.clientHeight / frameViewport.height) * devicePixelRatio * zoom.s >= 1.25;
   if (sharp && webp && needsDetail) params.set("scale", "1.5");
   const representation = want + ":" + params.get("q") + ":" + params.get("scale") + ":" + params.get("fit");
   const sameEncoding = representation === encoding;
   const r = await fetch(api("frame") + "?" + params, { credentials: "same-origin", cache: "no-store",
    headers: etag && etagTab === want && sameEncoding ? { "if-none-match": etag } : {},
    signal: request.signal });
   if (!isCurrent()) return;
   const navHeader = r.headers.get("x-browser-nav");
   const revision = navHeader === null ? null : Number(navHeader);
   if (r.status === 304 && sameEncoding && displayedNav !== null && revision === displayedNav) {
    unchanged++;
    frameReady(revision);
    return;
   }
   if (r.headers.get("content-type")?.startsWith("image/")) {
    const data = await r.blob(); if (!isCurrent()) return;
    if (live?.ok && liveShownAt > frameStarted) return; // a live picture newer than this one is showing
    if (!Number.isSafeInteger(revision) || revision < (sel.navSeq ?? 0)) throw new Error("Loading…");
    nextBlob = URL.createObjectURL(data);
    const decoded = new Image(); decoded.src = nextBlob;
    await decoded.decode();
    if (!isCurrent() || request.signal.aborted) return;
    const t = decodeURIComponent(r.headers.get("x-title") || ""); if (t) titles.set(want + address, t); if (t && t !== title) { title = t; render(); }
    if (!isCurrent()) return;
    bytesDue = Math.max(bytesDue, frameStarted) + data.size / BYTES_PER_MS;
    if (sameEncoding) unchanged = 0;
    encoding = representation;
    etag = r.headers.get("etag") || ""; etagTab = want;
    const [width, height] = (r.headers.get("x-viewport") || "").split("x").map(Number);
    frameViewport = width > 0 && height > 0 ? { width, height } : null;
    frameWidth();
    if (lastBlob) URL.revokeObjectURL(lastBlob);
    lastBlob = nextBlob; nextBlob = "";
    hideVideo();
    still = decoded; $("frame").src = lastBlob; $("frame").hidden = false; $("empty").hidden = true;
    frameReady(revision);
   } else {
    const j = await r.json().catch(() => ({}));
    if (!isCurrent()) return;
    if (j.ok && j.dialog) { clearTimeout(staleTimer); showDialog(j.dialog); unchanged = 5; }
    else frameFailed(j.error || "Can't show the page. Trying again…");
   }
  } catch { if (isCurrent()) frameFailed("Can't show the page. Trying again…"); }
  finally {
   if (nextBlob) URL.revokeObjectURL(nextBlob);
   clearTimeout(timeout);
   if (frameRequest === request) { frameRequest = null; wakeFrame(false); }
  }
 }
 // ---- the size the tab is drawn at: this window's (Fill), at the page zoom; its own message, so the stream
 // keeps running while it changes. Sent a moment after the window stops changing size, and renewed every few
 // seconds (the server lets a size nobody renews go). On a phone the browser's own toolbars come and go while
 // scrolling: a height change alone of less than that keeps the size.
 let resizeTimer = 0, sentSize = "", lastSize = null;
 // The page follows the window while it is being resized (at most every 120 ms), and once more when it stops.
 let resizeLead = 0, resizeSerial = 0;
 function scheduleResize() {
  clearTimeout(resizeTimer);
  const now = Date.now();
  if (now - resizeLead >= 120) { resizeLead = now; sendResize(); }
  resizeTimer = setTimeout(() => { resizeLead = Date.now(); sendResize(); }, 120);
 }
 async function sendResize(renew = false, repair = false) {
  clearTimeout(resizeTimer); resizeTimer = 0;
  if (!sel || blank(sel) || notShown()) return;
  const pg = $("page");
  const w = Math.round(pg.clientWidth);
  let h = Math.round(pg.clientHeight);
  if (w < 100 || h < 100) return;
  if (coarse && lastSize && lastSize.tab === sel.tabId && lastSize.w === w && Math.abs(lastSize.h - h) < 140) h = lastSize.h;
  const key = [sel.profile, sel.tabId, w, h, pageZoom, fitOn].join(":");
  if (key === sentSize && !renew && !claimSize && !repair) return;
  // A window the person just opened, focused, resized or used takes the size over at once; renewals only keep it.
  const claim = claimSize; claimSize = false;
  sentSize = key; lastSize = { tab: sel.tabId, w, h };
  const serial = ++resizeSerial;
  try {
   const reply = await post({ action: "resize", profile: sel.profile, tab: sel.tabId, viewer: viewerId, width: w, height: h, zoom: pageZoom ?? 1, auto: pageZoom === null, fill: fitOn, claim: claim || repair, repair });
   if (serial !== resizeSerial || key !== sentSize) return;
   sizeHeld = reply.sizedBy !== "another page"; fitted = sizeHeld && reply.mode === "fit"; frozen = sizeHeld && reply.mode === "frozen"; showFrozen();
   // A static page need not emit another frame. Check it on renewal as well as on decode.
   if (renew && sizeHeld && live && reply.viewport && frameViewport && wrongShape(reply.viewport, frameViewport.width, frameViewport.height)) waitForSize(live);
  } catch { if (serial === resizeSerial) { sentSize = ""; claimSize ||= claim; } }
 }
 let claimSize = true, sizeHeld = false;
 const claimResize = () => { if (sizeHeld) return; claimSize = true; scheduleResize(); };
 addEventListener("focus", claimResize);
 addEventListener("pointerdown", claimResize, { capture: true, passive: true });
 addEventListener("keydown", claimResize, { capture: true, passive: true });
 // Self-repair: a page that fills this panel has the shape this panel asked for. If the picture keeps another shape
 // while this page holds the size (the page lost its size override, say while the tab was in the background, and a
 // streamed picture never passes the service's own check), ask for the size to be applied afresh.
 let misshapen = 0;
 // How far the picture's shape is from the size this page last asked for (a phone keeps its height while the keyboard shows).
 const offShape = () => fitOn && sizeHeld && frameViewport && sel && !blank(sel) && !notShown() && lastSize?.tab === sel.tabId
  ? Math.abs(Math.log((frameViewport.width / frameViewport.height) / (lastSize.w / lastSize.h))) : 0;
 // The agent needs the page as it is for a moment (service.js, clickableSize): said only where the panel has another shape.
 let frozen = false;
 function showFrozen() { $("frozen").hidden = !(frozen && offShape() > 0.03); }
 setInterval(() => {
  misshapen = !frozen && offShape() > 0.12 ? misshapen + 1 : 0;
  sendResize(true, misshapen >= 2);
  if (misshapen >= 2) misshapen = 0;
 }, 3000);

 // ---- live pictures: one long-lived response per tab (stream.js); else one request per picture ----
 // The server pushes a picture whenever the page is drawn and sends more only as this page confirms the ones it
 // has shown, so the rate follows the connection with no request per picture. Servers without it (an older
 // version, a browser in a desktop window) say so: this tab then asks for pictures one at a time. Any other error
 // may pass, and it tries again.
 const canStream = typeof ReadableStream === "function" && typeof Response === "function" && "body" in Response.prototype;
 const pollOnly = new Set();
 let live = null, liveFailures = 0, liveDebounce = 0, detailTimer = 0, liveShownAt = -Infinity;
 const textDecoder = new TextDecoder();
 function liveParams() {
  const pg = $("page");
  const p = new URLSearchParams({ profile: sel.profile, tab: sel.tabId, v: viewerId, q: lite ? "52" : "72" });
  if (lite) p.set("lite", "1");
  if (coarse || !localHost) p.set("around", "1"); // have the page beyond the screen here before a scroll gets there
  // Pictures no larger than this screen can show (the page itself has the window's size): resizing the window
  // never restarts the stream. Magnifying asks for more detail, in steps, but only of a page drawn larger than
  // that: any other already comes whole, and starting over costs a slow link a second or more.
  const most = (scale) => [[pg.clientWidth, screen.availWidth], [pg.clientHeight, screen.availHeight]].map(([own, all]) => Math.ceil(Math.max(own, all || 0) * scale / 160) * 160);
  const ratio = devicePixelRatio || 1;
  let [w, h] = most(ratio);
  if (zoom.s > 1 && (!frameViewport || frameViewport.width > w || frameViewport.height > h)) [w, h] = most(ratio * Math.min(2, Math.ceil(zoom.s * 2) / 2));
  const cap = lite ? 960 : 4096;
  if (w >= 160 && h >= 160) { p.set("mw", String(Math.min(cap, w))); p.set("mh", String(Math.min(cap, h))); }
  if (wantVideo()) p.set("codec", "h264");
  return p;
 }
 // H.264 video instead of pictures, decoded here with WebCodecs. Pictures again if this browser cannot decode it.
 let videoBroken = false;
 const localHost = /^(localhost|127(\.\d+){3}|\[::1\]|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|[^.]+\.local)$/i.test(location.hostname);
 const wantVideo = () => typeof VideoDecoder === "function" && !videoBroken && (lite || (picture === "auto" && !localHost));
 const vcanvas = $("vframe");
 let showingVideo = false, still = null; // still: the decoded picture in #frame, which has nothing to draw while it changes
 const pictureShown = () => showingVideo ? vcanvas : still ?? $("frame");
 // The canvas lies exactly over the picture's box (which still takes the pointer and keyboard).
 function placeVideo() {
  if (!showingVideo) return;
  const im = $("frame");
  Object.assign(vcanvas.style, { left: im.offsetLeft + "px", top: im.offsetTop + "px", width: im.offsetWidth + "px", height: im.offsetHeight + "px", transform: im.style.transform });
 }
 new ResizeObserver(() => placeVideo()).observe($("frame"));
 function hideVideo() { if (!showingVideo) return; showingVideo = false; vcanvas.hidden = true; $("frame").classList.remove("under-video"); $("frame").style.aspectRatio = ""; }
 // A screencast can deliver a cropped surface even while the page retains its full
 // viewport. Scaling that crop would also map clicks to the wrong place. Fetch full
 // pictures for this tab for a while, then try the live stream again.
 function wrongShape(view, w, h) {
  return view?.width > 0 && view.height > 0 && w > 0 && h > 0 &&
   Math.abs(w * view.height - h * view.width) > 3 * (view.width + view.height);
 }
 // Chrome may already have queued one picture at the previous size. Discard
 // it but acknowledge it so the next picture can arrive on the same stream.
 function waitForSize(me) {
  if (me.repair) return;
  frameFailed("Loading…");
  // As long as the next one can take on this connection: giving up the stream too early costs far more.
  me.repair = setTimeout(() => recoverPicture(me), Math.min(2500, 400 + 4 * roundTrip));
 }
 function validPicture(me, viewport, w, h) {
  if (wrongShape(viewport, w, h)) { waitForSize(me); return false; }
  clearTimeout(me.repair); me.repair = 0;
  return true;
 }
 // How long this connection takes to answer (ms), from the confirmations of live pictures.
 let roundTrip = 0;
 function confirmPicture(me, seq) {
  if (!me.id) return;
  const sent = performance.now();
  fetch(api("stream-ack"), { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-dsh-browser": "1" }, body: JSON.stringify({ stream: me.id, seq }) })
   .then(() => { const took = performance.now() - sent; roundTrip = roundTrip ? roundTrip * 0.7 + took * 0.3 : took; }, () => {});
 }
 function recoverPicture(me) {
  if (live !== me) return;
  stopLive(); hideVideo(); pollOnly.add(me.tab);
  wakeFrame();
  setTimeout(() => {
   pollOnly.delete(me.tab);
   if (sel?.tabId === me.tab) wakeFrame();
  }, 15000);
 }
 // The video is made of JPEG pictures and has their colours. Said here, as a decoder may take them for a film's: too dark.
 const VIDEO_COLORS = { fullRange: true, matrix: "smpte170m", primaries: "bt709", transfer: "iec61966-2-1" };
 function videoChunk(me, header, data) {
  if (!me.decoder) {
   if (!header.key) return; // a decoder starts at a key picture
   me.vmeta = new Map(); me.vts = 0;
   me.decoder = new VideoDecoder({ output: (frame) => videoOut(me, frame), error: () => videoFailed(me) });
  }
  // Every key picture with its parameters starts afresh (a new picture size comes from a new encoder).
  if (header.key && header.codec) {
   me.vcodec = header.codec;
   try { me.decoder.configure({ codec: header.codec, optimizeForLatency: true, colorSpace: VIDEO_COLORS }); } catch { videoFailed(me); return; }
  }
  if (me.decoder.state !== "configured") return;
  const ts = ++me.vts;
  me.vmeta.set(ts, header);
  try { me.decoder.decode(new EncodedVideoChunk({ type: header.key ? "key" : "delta", timestamp: ts, data })); } catch { videoFailed(me); }
 }
 function videoOut(me, frame) {
  const header = me.vmeta.get(frame.timestamp); me.vmeta.delete(frame.timestamp);
  try {
   if (!header || header.repeat || live !== me || sel?.tabId !== me.tab || !Number.isSafeInteger(header.navSeq) || header.navSeq < (sel.navSeq ?? 0)) return;
   const t = header.title; if (t) titles.set(me.tab + sel.url, t); if (t && t !== title) { title = t; render(); }
   if (!validPicture(me, header.viewport, frame.displayWidth, frame.displayHeight)) return;
   frameViewport = header.viewport?.width > 0 ? header.viewport : frameViewport;
   if (vcanvas.width !== frame.displayWidth || vcanvas.height !== frame.displayHeight) { vcanvas.width = frame.displayWidth; vcanvas.height = frame.displayHeight; }
   vcanvas.getContext("2d").drawImage(frame, 0, 0, vcanvas.width, vcanvas.height);
   const im = $("frame");
   if (!im.getAttribute("src")) im.src = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
   if (frameViewport) im.style.aspectRatio = frameViewport.width + " / " + frameViewport.height;
   im.classList.add("under-video"); im.hidden = false; $("empty").hidden = true;
   showingVideo = true; vcanvas.hidden = false;
   frameWidth(); placeVideo();
   takeParts(me, header.seq); scrollSettled(scrollIn(me, header), vcanvas);
   etag = ""; encoding = ""; unchanged = 0; liveShownAt = performance.now();
   frameReady(header.navSeq);
  } finally {
   frame.close();
   if (header && !header.repeat) { confirmPicture(me, header.seq); detailSoon(me); }
  }
 }
 function videoFailed(me) {
  videoBroken = true; // this browser cannot show it: pictures, from a new stream
  try { me.decoder?.close(); } catch {}
  me.decoder = null;
  if (live === me) { me.abort.abort(); live = null; hideVideo(); wakeFrame(false); }
 }
 function stopLive() { clearTimeout(liveDebounce); liveDebounce = 0; clearTimeout(detailTimer); if (live) { clearTimeout(live.repair); live.abort.abort(); try { live.decoder?.close(); } catch {} live = null; } }
 function ensureLive() {
  const params = liveParams(), key = params.toString();
  if (live && live.tab === sel.tabId) {
   if (live.key === key || liveDebounce) return;
   liveDebounce = setTimeout(() => { liveDebounce = 0; if (live && live.tab === sel?.tabId && live.key !== liveParams().toString()) { stopLive(); wakeFrame(false); } }, 300);
   return;
  }
  stopLive();
  openLive(params, key);
 }
 // Incoming chunks can contain many messages or just part of a length.
 // Keep individual segments until their field is complete. Allocate only
 // for received bytes, never solely on the length supplied by the stream.
 function liveParser(emit) {
  let phase = 0, need = 4, header, pieces = [], used = 0;
  return chunk => {
   let pos = 0;
   while (pos < chunk.length || need === 0) {
    const count = Math.min(need - used, chunk.length - pos);
    let field = chunk.subarray(pos, pos + count);
    pos += count;
    if (used + count < need) {
     pieces.push(field); used += count;
     return;
    }
    if (used) {
     const joined = new Uint8Array(need);
     let at = 0;
     for (const part of pieces) { joined.set(part, at); at += part.length; }
     joined.set(field, at); field = joined;
     pieces = []; used = 0;
    }
    if (phase === 0 || phase === 2) need = new DataView(field.buffer,field.byteOffset,4).getUint32(0);
    else {
     if (phase === 1) header = JSON.parse(textDecoder.decode(field));
     else { emit(header, need ? field : null); header = null; }
     need = 4;
    }
    phase = (phase + 1) % 4;
   }
  };
 }
 async function openLive(params, key) {
  const abort = new AbortController();
  const me = live = { key, tab: sel.tabId, abort, id: "", ok: false, showing: false, pending: null, seen: -1, parts: [] };
  const current = () => live === me && sel?.tabId === me.tab && !notShown();
  try {
   const r = await fetch(api("stream") + "?" + params, { credentials: "same-origin", cache: "no-store", signal: abort.signal });
   if (!current()) return;
   if (!r.ok || !r.body || !(r.headers.get("content-type") || "").startsWith("video/x-dsh-browser-frames")) {
    const { code } = r.ok ? {} : await r.json().catch(() => ({})) ?? {};
    // Any other error may pass (the tab was just on its way to another page): try again.
    throw Object.assign(new Error("no live pictures"), { noStream: !code || ["UNSUPPORTED", "UNKNOWN_TAB", "UNKNOWN_PROFILE"].includes(code) });
   }
   me.ok = true; liveFailures = 0;
   const reader = r.body.getReader();
   const parse = liveParser((header,image) => onLive(me,header,image));
   for (;;) {
    const { value, done } = await reader.read();
    if (done || !current()) break;
    parse(value);
   }
  } catch (e) {
   if (abort.signal.aborted) return;
   if (e?.noStream) pollOnly.add(me.tab);
  }
  try { me.decoder?.close(); } catch {}
  if (live !== me) return;
  live = null;
  // Ended or broke: connect again (a restarted DSH, a phone that slept); after repeated failures, poll.
  if (!pollOnly.has(me.tab) && ++liveFailures > 3) pollOnly.add(me.tab);
  if (sel?.tabId === me.tab) setTimeout(() => wakeFrame(false), pollOnly.has(me.tab) ? 0 : 800);
 }
 function onLive(me, header, image) {
  if (header.type === "hello") { me.id = header.stream; me.codec = header.codec ?? "jpeg"; }
  else if (header.type === "video" && image) { partsWith(me, header); videoChunk(me, header, image); }
  else if (header.type === "codec") me.codec = header.codec;
  else if (header.type === "tile" && image) tileCame(me, header, image);
  else if (header.type === "parts") partsCame(me, header);
  else if (header.type === "frame" && image) { partsWith(me, header); me.pending = { header, image }; if (!me.showing) showLive(me); }
  else if (header.type === "dialog") { if (header.dialog) { clearTimeout(staleTimer); showDialog(header.dialog); } else if (shownDialog) showDialog(null); }
  else if (header.type === "loading" && sel?.tabId === me.tab) { sel.loading = header.loading; sel.progress = header.progress; renderLoading(); renderTabs(tabsList().map((t) => t.tabId === sel.tabId ? { ...t, loading: header.loading } : t).filter((t) => tabElements.has(t.tabId))); }
  else if (header.type === "opened" && sel?.tabId === me.tab) openedFromPage(header.tab, header.background);
  else if (header.type === "chooser" && sel?.tabId === me.tab) { sel.chooser = header.chooser; renderChooser(); }
  else if (header.type === "title" && sel?.tabId === me.tab) { const t = header.title; if (t) titles.set(me.tab + sel.url, t); if (t && t !== title) { title = t; render(); } }
  else if (header.type === "nav" || header.type === "closed") refreshStatus();
  else if (header.type === "ping" && displayedNav !== null && header.navSeq === displayedNav && !shownDialog) frameReady(displayedNav);
 }
 // A page that has gone still gets one sharper picture: after video, and where the screen can show the detail.
 function detailSoon(me) {
  clearTimeout(detailTimer);
  if (lite || !me) return;
  detailTimer = setTimeout(() => {
   const pg = $("page");
   const needsDetail = webp && frameViewport && Math.min(1, pg.clientWidth / frameViewport.width, pg.clientHeight / frameViewport.height) * devicePixelRatio * zoom.s >= 1.25;
   if (live === me && !recentInput() && (showingVideo || needsDetail) && !frameRequest) refreshFrame(true);
  }, 900);
 }
 async function showLive(me) {
  me.showing = true;
  while (me.pending && live === me) {
   const { header, image } = me.pending; me.pending = null;
   const url = URL.createObjectURL(new Blob([image], { type: "image/jpeg" }));
   let shown = false;
   try {
    const decoded = new Image(); decoded.src = url; await decoded.decode();
    if (live === me && sel?.tabId === me.tab && Number.isSafeInteger(header.navSeq) && header.navSeq >= (sel.navSeq ?? 0) &&
        validPicture(me, header.viewport, decoded.naturalWidth, decoded.naturalHeight)) {
     const t = header.title; if (t) titles.set(me.tab + sel.url, t); if (t && t !== title) { title = t; render(); }
     frameViewport = header.viewport?.width > 0 && header.viewport?.height > 0 ? header.viewport : frameViewport;
     takeParts(me, header.seq); scrollSettled(scrollIn(me, header), decoded);
     frameWidth();
     if (lastBlob) URL.revokeObjectURL(lastBlob);
     lastBlob = url; shown = true;
     hideVideo();
     still = decoded; $("frame").src = url; $("frame").hidden = false; $("empty").hidden = true;
     etag = ""; encoding = ""; unchanged = 0; liveShownAt = performance.now();
     frameReady(header.navSeq);
    }
   } catch {}
   if (!shown) URL.revokeObjectURL(url);
   confirmPicture(me, header.seq);
   detailSoon(me);
  }
  me.showing = false;
 }
 for (const b of document.querySelectorAll("#picture-row button")) b.onclick = () => {
  try { localStorage.setItem("dshBrowserDataMode", b.dataset.picture); } catch {}
  videoBroken = false; applyPicture(b.dataset.picture);
 };
 applyPicture();
 connection?.addEventListener?.("change", () => applyPicture());
 window.addEventListener("storage", e => { if (e.key === "dshBrowserDataMode" || e.key === null) applyPicture(savedPicture()); });
 $("detail-once").onclick = () => { setViewOpen(false); frameRequest?.abort(); frameRequest = null; refreshFrame(true); }; // instead of one on its way
 let nextStatus = 0;
 setInterval(() => {
  if (!notShown() && !statusReads && performance.now() >= nextStatus) {
   nextStatus = performance.now() + (lite ? 2500 : 0);
   refreshStatus();
  }
 }, 1500);
 if (!notShown()) refreshStatus();

 // ---- input: everything goes straight to the page, in order ----
 // One ordered request per tab. A slow request for one page cannot redirect or
 // delay input in the next page the viewer selects.
 const inputQueues = new Map();
 const WHEEL_MAX = 3000; // the furthest one wheel step scrolls (worker.js)
 const hoverOnly = input => input.type === "move" && !input.held;
 const pageInput = input => !["back", "forward", "reload", "stop", "dialog"].includes(input.type);
 const pump = async (queue) => {
  // In order, one request at a time; only scrolls need not wait for each other (they say how far).
  const scrolls = queue.inputs.every(input => input.type === "wheel");
  if (!queue.inputs.length || (queue.sending && !(scrolls && !queue.alone && queue.sending < 3))) return;
  const { tabId, profile } = queue.target;
  if (sel?.tabId === tabId) {
   queue.inputs = queue.inputs.filter(input => !pageInput(input) || input.navSeq === displayedNav ||
    (displayedNav === null && input.type === "up" && input.navSeq === targetNav));
  }
  const isHover = hoverOnly(queue.inputs[0] ?? {});
  const batch = queue.inputs.splice(0, isHover ? 1 : 60);
  if (!batch.length) { if (!queue.sending) inputQueues.delete(tabId); return; }
  queue.sending++;
  const typed = covered && ["key", "text", "compose"].includes(batch.at(-1).type);
  queue.scrolls = scrolls || batch.some(input => input.type === "wheel"); queue.alone = !scrolls;
  if (typed) batch[batch.length - 1] = { ...batch.at(-1), focus: true };
  try {
   const res = await withDeadline(isHover ? 1500 : 12000, signal => post({ action: "input", profile, tab: tabId, inputs: batch, viewer: viewerId }, signal));
   if (res?.picker && sel?.tabId === tabId) showPicker(res.picker, queue.target);
   if (down?.pulls && batch.some(input => input.touch === down.pulls)) { down.pulls = 0; if (res?.above === false) pullPage(); }
   if (typeof res?.page === "boolean" && sel?.tabId === tabId) {
    scrolling.pageScrolls = res.page; scrolling.max = res.max ?? null;
    if (!res.page && scrolling.target) { if (ahead) { cancelAnimationFrame(fling); fling = 0; ahead = 0; } scrolling.target = null; applyView(); } // a box inside the page scrolled: nothing to move
    // At the top here, but not there (something has come in above): the rest of the way, too.
    else if (res.y > 0 && scrolling.target?.y === 0 && !fling && !wheelTimer && !queue.inputs.some(input => input.type === "wheel") && scrolling.rest-- > 0) {
     scrolling.at = Date.now();
     send({ type: "wheel", deltaX: 0, deltaY: -Math.min(WHEEL_MAX, Math.ceil(res.y)), ...(wheelAt ?? {}) });
    }
   }
   if (res?.hover && sel?.tabId === tabId && !down) showHover(res.hover);
   if (res?.picker && sel?.tabId === tabId) keyboardFor("");
   else if (typeof res?.editable === "string" && sel?.tabId === tabId) {
    // After a tap the keyboard follows the field; while typing it stays, and only what is written is kept in sight.
    if (!typed) keyboardFor(res.editable, res.field);
    else if (covered && res.field) { if (res.editable) keyboardFor(res.editable, res.field); else { typingAt = res.field.at; reveal(); } }
   }
  } catch (e) {
   if (!isHover) {
    const revision = batch.find(pageInput)?.navSeq;
    if (e.code === "STALE_FRAME") {
     queue.inputs = queue.inputs.filter(input => !pageInput(input) || input.navSeq !== revision);
    } else queue.inputs.length = 0;
    if (sel?.tabId === tabId) {
     if (e.code === "STALE_FRAME") {
      if (displayedNav === revision) frameFailed(e.message);
     }
     else fail(e.name === "TimeoutError" ? new Error("The page didn't respond. Check it before you try again.") : e);
    }
   }
  }
  finally {
   queue.sending--;
   if (queue.scrolls && !queue.sending) { queue.scrolls = false; if (sel?.tabId === tabId) scrolling.at = Date.now(); }
   if (sel?.tabId === tabId) wakeFrame(batch.some(input => input.type === "click" || input.type === "up" || input.type === "dialog"));
   if (queue.inputs.length) pump(queue);
   else if (!queue.sending) inputQueues.delete(tabId);
  }
 };
 const send = (inp, target = sel, nav = displayedNav) => {
  if (!target) return;
  if (pageInput(inp)) {
   if (nav === null || (shownDialog && inp.type !== "up") || (delayed && !whileDelayed(inp))) return;
   inp.navSeq = nav;
  }
  if (target.tabId === sel?.tabId) lastInput = Date.now();
  let queue = inputQueues.get(target.tabId);
  if (!queue) {
   queue = { target, inputs: [], sending: 0 };
   inputQueues.set(target.tabId, queue);
  }
  if (inp.type !== "move" && pendingMove?.target.tabId === target.tabId) {
   if (pendingMove.input.held) queue.inputs.push({ ...pendingMove.input, navSeq: pendingMove.nav });
   pendingMove = null; clearTimeout(moveTimer); moveTimer = 0;
  }
  const inputs = queue.inputs;
  let last = inputs.at(-1);
  if (inp.type !== "move" && last?.type === "move" && !last.held) { inputs.pop(); last = inputs.at(-1); }
  if (last?.type === "wheel" && inp.touch) last.touch = inp.touch;
  if (last?.type === "move" && inp.type === "move" && !!last.held === !!inp.held) inputs[inputs.length - 1] = inp;
  else if (last?.type === "compose" && inp.type === "compose") inputs[inputs.length - 1] = inp;
  else if (last?.type === "wheel" && inp.type === "wheel" && !last.glide && !inp.glide && Math.abs(last.deltaY + inp.deltaY) <= WHEEL_MAX && Math.abs((last.deltaX || 0) + (inp.deltaX || 0)) <= WHEEL_MAX) { last.deltaY += inp.deltaY; last.deltaX = (last.deltaX || 0) + (inp.deltaX || 0); if (inp.x !== undefined) { last.x = inp.x; last.y = inp.y; } }
  else inputs.push(inp);
  pump(queue);
 };
 // Instant scrolling: a scroll moves the picture at once by as much as the page will move (it is drawn there a
 // moment later); each picture says where the page was scrolled to in it, so the move left is what the next one
 // has not drawn yet. Only for the page's own scrolling (a scroll's answer says whether it moved the page).
 const scrolling = { frame: null, target: null, pageScrolls: true, max: null, at: 0, rest: 0 }; // rest: how often it may still go on to the top by itself
 const shiftPx = () => {
  if (sliding() || scrolling.frame?.box) return { x: 0, y: 0 }; // the picture stays; the page slides over it
  if (!scrolling.target || !scrolling.frame || zoom.s < 1 || !frameViewport) return { x: 0, y: 0 };
  const k = (img.getBoundingClientRect().height || 1) / frameViewport.height; // screen px per page px
  const lim = (v, size) => Math.max(-size * 0.9, Math.min(size * 0.9, v));
  return { x: lim((scrolling.target.x - scrolling.frame.x) * k, img.clientWidth), y: lim((scrolling.target.y - scrolling.frame.y) * k, img.clientHeight) };
 };
 function predictScroll(dy, dx) {
  if (!scrolling.frame || !pageMoves() || zoom.s < 1) return;
  const t = scrolling.target ?? { ...scrolling.frame };
  const clamp = (v, max) => Math.max(0, max == null ? v : Math.min(max, v));
  scrolling.target = { x: clamp(t.x + dx, scrolling.max?.x), y: clamp(t.y + dy, scrolling.max?.y) };
  scrolling.at = Date.now(); scrolling.rest = 3;
  settleLater();
  if (!scrolling.bg) samplePageColor();
  applyView();
 }
 // A page at rest sends no further picture, and it may have ended elsewhere: what loads above moves it, too.
 function settleLater() {
  clearTimeout(scrolling.timer);
  if (scrolling.target) scrolling.timer = setTimeout(() => { if (delayed) settleLater(); else scrollSettled(scrolling.frame); }, 1600);
 }
 function scrollSettled(at, picture) { // a picture: the page as scrolled in it
  if (!at) return;
  // Something else scrolls in the page's place now: heights are counted anew.
  if (scrolling.frame && scrolling.frame.box?.id !== at.box?.id) { cancelAnimationFrame(fling); fling = ahead = owed = 0; scrolling.target = null; scrolling.bg = ""; if (at.box) scrolling.pageScrolls = true; }
  scrolling.frame = at;
  if (picture && sliding()) drawShown(picture);
  // Drawn where the scroll went (or the scroll went nowhere for a while after the page had it): nothing left to show ahead.
  const queue = inputQueues.get(sel?.tabId), onItsWay = wheelTimer || queue?.scrolls || queue?.inputs.some((input) => input.type === "wheel");
  if (scrolling.target && ((Math.abs(scrolling.target.x - at.x) < 1 && Math.abs(scrolling.target.y - at.y) < 1) || (!onItsWay && Date.now() - scrolling.at > 1500))) { scrolling.target = null; scrolling.bg = ""; }
  settleLater();
  applyView();
 }
 // ---- the page around the picture (around.js), on a phone. While scrolling is ahead of the picture, the page itself
 // slides over it: tiles of it from beyond the screen, the pictures since it began where they belong on them (the newest
 // on top: the page may be far ahead of what shows here), and over it all, still, what the page keeps in place (a header, a bar at the bottom). The picture shows again as soon as it has caught up.
 const around = { nav: null, tiles: new Map(), parts: null, looks: new Map(), drawn: null, picture: null, places: "", top: null, pictures: [], holes: new Set(), doubt: [] }; // drawn: the scroll of the picture drawShown had last; places: where cuts shows what; top: where on the page shown begins, once it has a picture; pictures: those in it; holes, doubt: see drawShown
 const paper = $("paper"), shown = $("shown"), cuts = $("cuts");
 // What scrolls may be a box that takes the page's place (frame.box, on the screen: x, y, width, height, id): then only what is in it slides.
 const canSlide = () => !!(scrolling.frame && zoom.s >= 1 && frameViewport && around.parts && around.tiles.size && around.nav === displayedNav && around.view === (scrolling.frame.box?.id ?? frameViewport.width));
 const sliding = () => !!scrolling.target && canSlide();
 const pageMoves = () => scrolling.pageScrolls && (!scrolling.frame?.box || canSlide()); // whether a scroll shows here before the next picture
 const windowIn = () => scrolling.frame.box ?? { x: 0, y: 0, width: frameViewport.width, height: frameViewport.height };
 function forgetAround() {
  for (const { el } of around.tiles.values()) { URL.revokeObjectURL(el.src); el.remove(); }
  for (const el of around.looks.values()) el.remove();
  around.tiles.clear(); around.looks.clear(); around.parts = null; around.nav = null; around.picture = null; around.top = null;
  $("around").hidden = true;
 }
 const aroundFor = (nav) => { if (nav === around.nav) return true; if (!Number.isSafeInteger(nav) || nav < (around.nav ?? 0) || nav < (sel?.navSeq ?? 0)) return false; forgetAround(); around.nav = nav; return true; };
 async function tileCame(me, header, image) {
  const el = new Image(); el.src = URL.createObjectURL(new Blob([image], { type: "image/jpeg" })); el.alt = "";
  const there = await el.decode().then(() => true, () => false);
  if (live === me && me.id) fetch(api("stream-ack"), { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "x-dsh-browser": "1" }, body: JSON.stringify({ stream: me.id, tile: header.tile }) }).catch(() => {});
  if (!there || live !== me || sel?.tabId !== me.tab || !aroundFor(header.navSeq) || around.tiles.get(header.y)?.tile > header.tile) { URL.revokeObjectURL(el.src); return; }
  Object.assign(el.style, { left: "0", width: "calc(var(--k)*" + header.width + "px)", top: "calc(var(--k)*" + header.y + "px)", height: "calc(var(--k)*" + (header.height + 0.5) + "px)" }); // (no seam between two)
  paper.insertBefore(el, shown);
  if (around.width !== header.width || around.view !== header.view) { around.width = header.width; around.view = header.view; for (const y of [...around.tiles.keys()]) dropTile(y); } // laid out anew
  dropTile(header.y); around.tiles.set(header.y, { el, tile: header.tile, height: header.height, blanks: header.blanks ?? [] });
  wipeShown(header.y, header.height, header.after ?? Infinity);
  const here = (scrolling.target ?? scrolling.frame)?.y ?? 0;
  for (const y of [...around.tiles.keys()]) if (Math.abs(y - here) > 6000) dropTile(y);
 }
 function dropTile(y) { const old = around.tiles.get(y); if (!old) return; around.tiles.delete(y); URL.revokeObjectURL(old.el.src); old.el.remove(); }
 // What stays in place belongs to a picture (its number), and changes on the screen with it, however late that shows.
 function partsWith(me, { navSeq, seq, parts }) { if (parts) me.parts.push({ navSeq, seq, parts }); }
 function takeParts(me, seq) {
  me.seen = Math.max(me.seen, seq);
  while (me.parts.length && me.parts[0].seq <= me.seen) { const { navSeq, parts } = me.parts.shift(); if (aroundFor(navSeq)) { around.parts = parts; around.drawn = null; } }
 }
 function partsCame(me, header) {
  if (live !== me || !aroundFor(header.navSeq)) return;
  scrolling.max = header.max;
  for (const [key, image] of Object.entries(header.images)) {
   let el = around.looks.get(key);
   if (!el) { el = new Image(); el.alt = ""; el.decoding = "sync"; el.hidden = true; around.looks.set(key, el); $("whole").append(el); }
   el.src = "data:image/png;base64," + image;
  }
  for (const [key, el] of around.looks) { if (around.looks.size <= 64) break; el.remove(); around.looks.delete(key); }
  partsWith(me, header); takeParts(me, me.seen);
  if (header.scroll) { me.scroll = header; if (me.seen === header.seq) scrollSettled(header.scroll); }
  applyView();
 }
 /** Where the page was scrolled to in a picture: what came about it since is newer. */
 const scrollIn = (me, header) => me.scroll?.seq === header.seq && me.scroll.navSeq === header.navSeq ? me.scroll.scroll : header.scroll;
 // The height of such a part with the page scrolled to y. A sticky one goes with the page before and after
 // the stretch it stays for.
 const partTop = (p, y) => p.at === undefined ? p.y : p.at + (y < p.from ? p.from - y : y > p.to ? p.to - y : 0);
 const SCREENS = 4, clean = document.createElement("canvas"); // how much of the page shown holds
 const CELLS = 10, ROW = CELLS + 1, AROUND = 24, probe = document.createElement("canvas"); // see patches; page px
 // The newest picture in its place on the page, without what stays in place: that shows on top, on its own. In the holes
 // is what the pictures before had there, else the tiles; where these are missing or blank, a patch in the colours around
 // it. That goes as soon as there is better, and so does a part that nobody knew as one when its picture came (doubt).
 function drawShown(picture) {
  const w = picture.naturalWidth || picture.width, h = picture.naturalHeight || picture.height, s = w / frameViewport.width, { x, y } = scrolling.frame, high = frameViewport.height, seq = live?.seen ?? 0;
  if (w < 2) return;
  Object.assign(around, { drawn: scrolling.frame, picture, places: "" });
  for (const c of [clean, cuts]) { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } }
  const page = shown.getContext("2d"), one = clean.getContext("2d"), { top } = around, begin = () => Math.round((y - high * (SCREENS - 1) / 2) * s) / s;
  if (top === null || shown.width !== w || shown.height !== h * SCREENS || Math.abs(y - top) > SCREENS * high) {
   Object.assign(around, { top: begin(), pictures: [], holes: new Set(), doubt: [] });
   shown.width = w; shown.height = h * SCREENS; // (empties it)
  } else if (y < top || y > top + high * (SCREENS - 1)) {
   around.top = begin();
   page.globalCompositeOperation = "copy"; page.drawImage(shown, 0, Math.round((top - around.top) * s));
  }
  const last = around.pictures.at(-1), again = last?.seq === seq && last.y === y, holes = [], unsure = [], at = Math.round((y - around.top) * s);
  if (last?.y === y) last.seq = seq; else around.pictures = [...around.pictures.slice(-200), { seq, y }];
  one.globalCompositeOperation = "copy"; one.drawImage(picture, 0, 0);
  if (scrolling.frame.box) { // what is around the box is not the page
   const { x: l, y: t, width, height } = scrolling.frame.box, r = Math.floor((l + width) * s), b = Math.floor((t + height) * s);
   for (const side of [[0, 0, w, Math.ceil(t * s)], [0, b, w, h - b], [0, 0, Math.ceil(l * s), h], [r, 0, w - r, h]]) if (side[2] > 0 && side[3] > 0) one.clearRect(...side);
  }
  for (const p of around.parts) {
   const [left, down, width, height] = p.core ?? [0, 0, p.width, p.height], m = p.loose ? height : 0; // a loose one may have moved as far as that
   const l = Math.floor((p.x + left) * s) - 6, a = Math.floor((p.y + down - m) * s) - 6, wide = Math.ceil(width * s) + 12, deep = Math.ceil((height + 2 * m) * s) + 12; // with the traces a JPEG or video leaves around it
   const hole = { id: p.id, x: l / s, y: around.top + (at + a) / s, width: wide / s, height: deep / s };
   if (p.new && !p.loose) { unsure.push({ ...hole, unsure: true }); continue; } // most likely a piece of the page
   one.clearRect(l, a, wide, deep);
   holes.push(hole);
  }
  // The same picture again, with other parts: what it had there is not from the pictures before.
  const key = (hole) => JSON.stringify(hole);
  if (again) holes.filter((hole) => !around.holes.has(key(hole))).forEach(clearShown);
  around.holes = new Set(holes.map(key));
  dropDoubt((r) => r.unsure ? holes.some((hole) => hole.id === r.id) : r.y + r.height > y && r.y < y + high);
  page.globalCompositeOperation = "source-over"; page.drawImage(clean, 0, at);
  page.globalCompositeOperation = "destination-over";
  // (a bar needs none: without it the picture just ends there)
  const bars = holes.filter((hole) => hole.width >= 0.6 * frameViewport.width), gaps = holes.filter((hole) => hole.width < 0.6 * frameViewport.width && hole.y < y + high && hole.y + hole.height > y && !bars.some((bar) => hole.y >= bar.y && hole.y + hole.height <= bar.y + bar.height));
  for (const [i, patch] of patches(picture, gaps, holes).entries()) if (patch) {
   const { x: l, y: a, width: wide, height: deep } = patch.box;
   page.save(); page.beginPath(); page.rect(Math.round(gaps[i].x * s), Math.round((gaps[i].y - around.top) * s), Math.round(gaps[i].width * s), Math.round(gaps[i].height * s)); page.clip();
   page.drawImage(probe, 0, i * ROW, CELLS, CELLS, l * s, (a - around.top) * s, wide * s, deep * s); page.restore();
   around.doubt.push(gaps[i]);
  }
  around.doubt.push(...unsure.filter((r) => !around.doubt.some((d) => d.id === r.id && d.y === r.y)));
  for (const [c, screens] of [[shown, SCREENS], [cuts, 1]]) Object.assign(c.style, { width: "calc(var(--k)*" + frameViewport.width + "px)", height: "calc(var(--k)*" + high * screens + "px)" });
  Object.assign(shown.style, { left: "calc(var(--k)*" + x + "px)", top: "calc(var(--k)*" + around.top + "px)" });
 }
 function clearShown({ x, y, width, height }) { const s = shown.width / frameViewport.width, l = Math.round(x * s), a = Math.round((y - around.top) * s); shown.getContext("2d").clearRect(l, a, Math.round((x + width) * s) - l, Math.round((y + height - around.top) * s) - a); }
 function dropDoubt(test) { around.doubt = around.doubt.filter((r) => { if (test(r)) clearShown(r); else return true; }); }
 /** Whether there are tiles for all of the page between two heights. */
 function tilesHave(from, to) {
  for (const [y, { height }] of [...around.tiles].sort((a, b) => a[0] - b[0])) if (y <= from && y + height > from) from = y + height;
  return from >= to;
 }
 const meets = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
 /** The images that had not loaded yet when the tiles there are were made. */
 const blanksNow = () => [...around.tiles.values()].flatMap((tile) => tile.blanks.map(([x, y, width, height]) => ({ x: x - scrolling.frame.x, y, width, height })));
 /** Whether the tiles have the page in a box, with its images. */
 const tiled = (box, blanks) => tilesHave(Math.max(0, box.y), box.y + box.height) && !blanks.some((b) => meets(b, box));
 /**
  * For each gap a patch (its box on the page; the picture of it is in its row of probe), or null where the tiles have the
  * page. Where there is no tile yet, or it was made before an image there had loaded (blanks), a cell of the patch takes
  * the colours nearest to it beside the gap: of that image as the picture has it.
  */
 function patches(picture, gaps, holes) {
  const { y } = scrolling.frame, { width, height } = frameViewport, s = (picture.naturalWidth || picture.width) / width, blanks = blanksNow();
  const out = gaps.map((gap) => {
   const l = Math.max(0, gap.x - AROUND), a = Math.max(y, gap.y - AROUND), box = { x: l, y: a, width: Math.min(width, gap.x + gap.width + AROUND) - l, height: Math.min(y + height, gap.y + gap.height + AROUND) - a };
   return tiled(gap, blanks) ? null : { box };
  });
  if (!out.some(Boolean)) return out;
  const g = probe.getContext("2d", { willReadFrequently: true });
  probe.width = CELLS; probe.height = ROW * gaps.length; // (empties it; a line between two patches keeps their colours apart)
  for (const [i, patch] of out.entries()) if (patch) g.drawImage(picture, patch.box.x * s, (patch.box.y - y) * s, patch.box.width * s, patch.box.height * s, 0, i * ROW, CELLS, CELLS);
  const seen = g.getImageData(0, 0, probe.width, probe.height), { data } = seen;
  for (const [i, patch] of out.entries()) if (patch) {
   const { box } = patch, cells = [];
   for (let row = 0; row < CELLS; row++) for (let col = 0; col < CELLS; col++) {
    const cell = { row, col, at: ((i * ROW + row) * CELLS + col) * 4, x: box.x + col * box.width / CELLS, y: box.y + row * box.height / CELLS, width: box.width / CELLS, height: box.height / CELLS }, x = cell.x + cell.width / 2, y = cell.y + cell.height / 2;
    cell.image = blanks.findIndex((b) => x > b.x && x < b.x + b.width && y > b.y && y < b.y + b.height);
    cell.hole = holes.some((h) => meets(h, cell)); cell.bare = !tilesHave(y, y + 1);
    cells.push(cell);
   }
   for (const c of cells.filter((c) => c.hole)) {
    const sum = [0, 0, 0, 0];
    if (c.bare || c.image >= 0) for (const o of cells) if (!o.hole && (c.bare || o.image === c.image)) { const n = 1 / ((o.row - c.row) ** 2 + (o.col - c.col) ** 2) ** 2; for (let k = 0; k < 3; k++) sum[k] += data[o.at + k] * n; sum[3] += n; }
    c.colour = sum[3] ? [...sum.slice(0, 3).map((v) => v / sum[3]), 255] : [0, 0, 0, 0];
   }
   for (const c of cells) if (c.hole) data.set(c.colour, c.at);
  }
  g.putImageData(seen, 0, 0);
  return out;
 }
 /** A tile has come: it is newer than the pictures of its place up to the one after which it was made. */
 function wipeShown(y, height, after) {
  if (around.top === null) return;
  let old = [[y, y + height]];
  const { y: from, height: high } = windowIn();
  for (const p of around.pictures) if (p.seq > after || p === around.pictures.at(-1)) old = old.flatMap(([a, b]) => [[a, Math.min(b, p.y + from)], [Math.max(a, p.y + from + high), b]]).filter(([a, b]) => b > a);
  for (const [a, b] of old) clearShown({ x: 0, y: a, width: frameViewport.width, height: b - a });
  const blanks = blanksNow();
  dropDoubt((r) => !r.unsure && tiled(r, blanks));
 }
 /** What stays in place, as it is with the page scrolled to y: its own picture, or cut out of the newest one, if it is in
  there just as it is and nothing shows through it, or only blurred (then in its shape). */
 function placeParts(y) {
  const cut = [], own = new Set();
  for (const [i, p] of around.parts.entries()) {
   const top = partTop(p, y), el = around.looks.get(p.look);
   if (p.new || p.gone || y < p.since || (!p.loose && (top >= frameViewport.height || top + p.height <= 0))) continue;
   if (!el || ((p.solid || (p.glass && el.complete)) && !p.loose && top === p.y)) { cut.push([p, top]); cuts.style.zIndex = i + 1; continue; } // (over the parts it lies over)
   own.add(el); el.hidden = false; el.classList.toggle("still", p.at === undefined);
   Object.assign(el.style, { left: "calc(var(--k)*" + p.x + "px)", top: "calc(var(--k)*" + top + "px)", width: "calc(var(--k)*" + p.width + "px)", height: "calc(var(--k)*" + p.height + "px)", opacity: p.opacity, zIndex: i + 1, maskImage: p.fade ?? "", webkitMaskImage: p.fade ?? "" });
  }
  for (const el of around.looks.values()) if (!own.has(el)) el.hidden = true;
  const places = JSON.stringify(cut.map(([p, top]) => [p.id, top, p.glass]));
  if (places === around.places || !around.picture) return;
  around.places = places;
  const g = cuts.getContext("2d"), s = cuts.width / frameViewport.width;
  g.clearRect(0, 0, cuts.width, cuts.height);
  for (const [p, top] of cut) {
   const x = Math.max(0, p.x), y = Math.max(0, p.y), box = [x, y, Math.min(frameViewport.width, p.x + p.width) - x, Math.min(frameViewport.height, p.y + p.height) - y].map((v) => Math.round(v * s));
   if (!(box[2] > 0 && box[3] > 0)) continue;
   const shape = p.glass && around.looks.get(p.look);
   if (shape) { for (let i = 0; i < 3; i++) g.drawImage(shape, p.x * s, p.y * s, p.width * s, p.height * s); g.globalCompositeOperation = "source-atop"; } // (its tint, until that covers)
   g.drawImage(around.picture, ...box, box[0], box[1] + Math.round((top - p.y) * s), box[2], box[3]);
   g.globalCompositeOperation = "source-over";
  }
 }
 function placeAround() {
  const box = $("around"), on = sliding();
  if (box.hidden === on) box.hidden = !on;
  if (!on) { around.top = null; return; }
  if (around.drawn !== scrolling.frame) drawShown(pictureShown());
  const k = img.offsetHeight / frameViewport.height;
  Object.assign(box.style, { left: img.offsetLeft + "px", top: img.offsetTop + "px", width: img.offsetWidth + "px", height: img.offsetHeight + "px", transform: img.style.transform });
  box.style.setProperty("--k", k);
  const { x, y, width, height } = windowIn();
  Object.assign($("within").style, { left: x * k + "px", top: y * k + "px", width: width * k + "px", height: height * k + "px", background: /^rgb/.test(scrolling.bg) ? scrolling.bg : "" });
  Object.assign($("whole").style, { left: -x * k + "px", top: -y * k + "px", width: box.style.width, height: box.style.height });
  paper.style.transform = "translate(" + -scrolling.target.x * k + "px," + -scrolling.target.y * k + "px)";
  placeParts(scrolling.target.y);
 }
 // The band the move reveals takes the page's own colour (its edge in the picture), not this page's.
 function samplePageColor() {
  try {
   const c = document.createElement("canvas"); c.width = c.height = 1;
   const g = c.getContext("2d"), from = pictureShown(), { x, y, height } = windowIn(), s = (from.naturalWidth || from.width) / frameViewport.width; g.drawImage(from, (x + 2) * s, (y + height - 2) * s, 1, 1, 0, 0, 1, 1);
   const [r, gg, b] = g.getImageData(0, 0, 1, 1).data;
   scrolling.bg = "rgb(" + r + "," + gg + "," + b + ")"; $("page").style.background = scrolling.bg;
  } catch { scrolling.bg = "x"; }
 }
 // A point on the page: through the picture's box, less the move shown ahead of it (the page is already there).
 const point = (ev) => { const r = $("frame").getBoundingClientRect(), sh = shiftPx(); return { x: Math.min(1, Math.max(0, (ev.clientX - r.left - sh.x) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top - sh.y) / r.height)) }; };
 const kb = $("kb");
 // On a computer it is where the click was, for an input method's own window. A phone moves its whole screen to a field
 // its keyboard would cover: there it stays at the top, and the picture moves instead.
 const focusKb = (ev) => { const pr = $("page").getBoundingClientRect(); if (ev && !coarse) { kb.style.left = Math.max(0, ev.clientX - pr.left) + "px"; kb.style.top = Math.max(0, ev.clientY - pr.top) + "px"; } kb.focus({ preventScroll: true }); };
 let down = null, lastClick = { t: 0, x: 0, y: 0 }, wheel = 0, wheelX = 0, wheelAt = null, wheelTimer = 0, longTimer = 0;
 // Pointer moves are coalesced: one per 24 ms while a button is held (drags),
 // per 120 ms otherwise (hover), and the latest position wins.
 let moveTimer = 0, pendingMove = null;
 const sendMove = (p, held) => { if (!sel || displayedNav === null || delayed || shownDialog) return; pendingMove = { input: { type: "move", ...p, held }, target: sel, nav: displayedNav }; if (!moveTimer) moveTimer = setTimeout(flushMove, held ? 24 : 120); };
 function flushMove() { clearTimeout(moveTimer); moveTimer = 0; const m = pendingMove; pendingMove = null; if (m) send(m.input, m.target, m.nav); }
 const mods = (ev) => ["Shift", "Control", "Alt", "Meta"].filter((_, i) => [ev.shiftKey, ev.ctrlKey, ev.altKey, ev.metaKey][i]);
 const BUTTON = ["left", "middle", "right"];
 const clickCount = (p) => { const now = Date.now(); const near = now - lastClick.t < 400 && Math.abs(p.x - lastClick.x) < 0.02 && Math.abs(p.y - lastClick.y) < 0.02; lastClick = { t: now, x: p.x, y: p.y, n: near ? Math.min(3, (lastClick.n || 1) + 1) : 1 }; return lastClick.n; };
 // A wheel or swipe scrolls what is under the pointer or finger: it carries its own position (a hover move
 // before it may still be waiting), and both directions (trackpads, Shift+wheel, sideways swipes).
 const flushWheel = (glide = 0) => { clearTimeout(wheelTimer); wheelTimer = 0; if (wheel || wheelX) { send({ type: "wheel", deltaY: Math.round(wheel), deltaX: Math.round(wheelX), ...(wheelAt ?? {}), ...(coarse ? { finger: true } : {}), ...(down?.pulls ? { touch: down.pulls } : {}), ...(glide ? { glide } : {}) }); wheel = 0; wheelX = 0; } };
 const addWheel = (dy, dx = 0, at = null) => {
  if (picking) hidePicker();
  predictScroll(dy, dx);
  if (at) wheelAt = at;
  if (owed) {
   const all = owed + dy;
   if (dy * owed < 0 && all * owed > 0) { owed = all; return; } // the page is there already
   owed = 0; dy = all;
  }
  wheel += dy; wheelX += dx;
  // A box inside the page shows only in the live picture: it moves on until the next of these gets there.
  if (!wheelTimer) wheelTimer = setTimeout(() => flushWheel(pageMoves() || roundTrip < 60 ? 0 : Math.min(200, roundTrip / 2)), 32);
 };
 function cancelGesture() {
  const previous = down; down = null; touches.clear(); pinch = null;
  cancelAnimationFrame(fling); fling = ahead = owed = 0;
  clearTimeout(longTimer); clearTimeout(moveTimer); clearTimeout(wheelTimer);
  moveTimer = 0; pendingMove = null; wheelTimer = 0; wheel = 0; wheelX = 0; wheelAt = null;
  if (previous?.pressed || previous?.drag) {
   send({ type: "up", ...(previous.lastPoint ?? previous.start), button: previous.button ?? "left", count: previous.count ?? 1 }, previous.target, previous.nav);
  }
  settleZoom();
 }
 const img = $("frame");
 const GESTURE_GO = 90;
 function showGesture(kind, distance) {
  const g = $("gesture"), d = Math.max(0, Math.min(130, distance));
  g.hidden = false; g.textContent = kind === "back" ? "\u2190" : kind === "forward" ? "\u2192" : "\u21bb";
  g.classList.toggle("ready", d >= GESTURE_GO);
  const travel = -38 + d * 0.75;
  if (kind !== "pull") Object.assign(g.style, { top: "calc(50% - 19px)", left: kind === "back" ? travel + "px" : "auto", right: kind === "back" ? "auto" : travel + "px", transform: "" });
  else Object.assign(g.style, { left: "calc(50% - 19px)", right: "auto", top: travel + "px", transform: "rotate(" + d * 2.5 + "deg)" });
 }
 function hideGesture() { $("gesture").hidden = true; }
 let pulls = 0; // counts the touches that began downwards
 function pullPage() {
  down.gesture = "pull"; clearTimeout(wheelTimer); wheelTimer = 0; wheel = wheelX = 0; applyView();
  showGesture("pull", gestureTravel(down, down.lastX, down.lastY));
 }
 const gestureTravel = (d, x, y) => d.gesture === "back" ? x - d.x : d.gesture === "forward" ? d.x - x : y - d.y;
 // A finger's move: the magnified or lifted picture first, past its edge the page. A magnified one moves freely; the
 // page scrolls along one axis (mostly sideways: carousels, wide tables; otherwise up and down).
 function dragPicture(dx, dy, sideways, start) {
  if (zoom.s <= 1) { if (sideways) dy = 0; else dx = 0; }
  if (zoom.s > 1 || covered) [dx, dy] = movePicture(dx, dy);
  if (dx || dy) addWheel(-dy * pageScale(), -dx * pageScale(), start);
 }
 // A flick goes on and slows down, as on any phone, until it ends, the page does, or a finger touches the picture.
 // How far it goes is known when the finger lifts. The page goes there at once, ahead of what shows here: what it loads
 // on the way is then here, or nearly, by the time the screen gets there. (ahead: how much further than here the page is;
 // owed: what it has to come back when a finger stops the flick.) A box inside the page shows only in the live picture:
 // the page lets that run out by itself.
 let fling = 0, ahead = 0, owed = 0, boxRuns = 0;
 const SLOWER = 0.998, SLOWEST = 0.03, AHEAD_MS = 60; // speed kept per ms; px per ms at which it ends; how fast the page goes ahead
 const repay = () => { if (owed) { wheel += owed; owed = 0; } flushWheel(); };
 function startFling(vx, vy, sideways, start) { // px per ms
  let last = performance.now();
  if (!sideways && zoom.s === 1 && !covered) {
   const far = -Math.sign(vy) * (Math.abs(vy) - SLOWEST) / -Math.log(SLOWER) * pageScale();
   if (!pageMoves()) { wheel += far; flushWheel(-1 / Math.log(SLOWER)); boxRuns = last + Math.log(SLOWEST / Math.abs(vy)) / Math.log(SLOWER); return; }
   if (sliding()) {
    const { target, max } = scrolling;
    ahead = Math.round(Math.max(0, Math.min(max?.y ?? Infinity, target.y + far)) - target.y);
    wheel += ahead + owed; owed = 0; flushWheel(AHEAD_MS);
    if (!ahead) return;
   }
  }
  const step = (now) => {
   const ms = Math.min(64, Math.max(0, now - last)); last = now;
   const slower = SLOWER ** ms, led = !!ahead;
   if (led) { const by = Math.hypot(vx, vy) * slower < SLOWEST ? ahead : Math.sign(ahead) * Math.min(Math.abs(ahead), Math.abs(vy) * ms * pageScale()); ahead -= by; predictScroll(by, 0); }
   else dragPicture(vx * ms, vy * ms, sideways, start);
   vx *= slower; vy *= slower;
   const { target, max } = scrolling, there = zoom.s === 1 && !sideways && target && (vy < 0 ? max?.y != null && target.y >= max.y : target.y <= 0);
   fling = (led ? !ahead : there) || !sel || displayedNav === null || shownDialog || Math.hypot(vx, vy) < SLOWEST ? 0 : requestAnimationFrame(step);
   if (!fling && led && scrolling.target?.y === 0) addWheel(-1); // (does the page say so, too?)
   if (!fling) { ahead = 0; repay(); }
  };
  fling = requestAnimationFrame(step);
 }
 // What the pointer is over (from the page, answering each hover): its cursor, a link's address in the corner as
 // Chrome shows it, and the element's tooltip.
 const linkhint = $("linkhint");
 function showHover(h) {
  img.style.setProperty("--page-cursor", h.cursor || "default");
  if (img.title !== (h.title || "")) img.title = h.title || "";
  linkhint.hidden = !h.link;
  if (h.link) linkhint.textContent = h.link.replace(/^https?:\/\//, "");
 }
 function clearHover() { img.style.removeProperty("--page-cursor"); img.title = ""; linkhint.hidden = true; }
 img.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") clearHover(); });
 // ---- a phone's keyboard ----
 // It comes up for a tap that lands in a field and goes down for a tap anywhere else. It covers the lower part of the
 // screen without changing this page's size: the picture moves up (lift) so that what is typed stays in sight.
 const vk = navigator.virtualKeyboard;
 if (coarse) { if (vk) kb.setAttribute("virtualkeyboardpolicy", "manual"); else kb.inputMode = "none"; }
 // The page that fills the screen: DSH's own when this is its side panel.
 const screenPage = (() => { try { return window.top.document && window.top.visualViewport ? window.top : window; } catch { return window; } })();
 let covered = 0, lift = 0; // how much of the picture's area the keyboard hides, and how far the picture is moved up
 let typingAt = null; // what to keep in sight, as fractions of the page: { x, y, w, h }
 let readable = 0; // the zoom given to a page shown small, to read what is typed; undone with the keyboard
 let kbCheck = 0, glideTimer = 0;
 const freeHeight = () => $("page").clientHeight - covered;
 function coveredNow() {
  const seen = screenPage.visualViewport;
  if (!coarse || !seen || !document.activeElement?.matches("input,textarea")) return 0;
  let bottom = $("page").getBoundingClientRect().bottom;
  for (let w = window; w !== screenPage; w = w.parent) bottom += w.frameElement.getBoundingClientRect().top;
  const hidden = Math.round(bottom - seen.offsetTop - seen.height);
  return hidden >= 80 ? hidden : 0; // less is a browser's own toolbar
 }
 /** Leave the address bar or the find bar, as a browser does for a finger on the page. */
 function leaveBar() { if (document.activeElement !== kb && document.activeElement?.matches("input,textarea")) document.activeElement.blur(); }
 function keyboardMoved() {
  // The keyboard was put away: an iPhone can keep the field in use without one, and then takes no taps around it.
  if (covered && coveredNow() === 0) { leaveBar(); if (screenPage.scrollY) screenPage.scrollTo(0, 0); }
  const now = coveredNow(), up = now > 0 && document.activeElement === kb;
  $("kbbtn").setAttribute("aria-pressed", String(up)); $("kbbtn").setAttribute("aria-label", up ? "Hide keyboard" : "Show keyboard"); if (up) $("kbbtn").classList.remove("hint");
  if (now === covered) return;
  covered = now;
  document.documentElement.style.setProperty("--covered", covered + "px");
  if (up) { reveal(); return; }
  lift = 0;
  if (readable && zoom.s === readable) { zoom = { s: 1, x: 0, y: 0 }; wakeFrame(); }
  readable = 0;
  glide(); clampZoom(); applyView();
 }
 function glide() { $("page").classList.add("glide"); clearTimeout(glideTimer); glideTimer = setTimeout(() => $("page").classList.remove("glide"), 220); }
 // Move the picture: a magnified one within its edges, then up as far as the keyboard covers it. Returns what is left.
 function movePicture(dx, dy) {
  if (zoom.s > 1) {
   const { x, y } = zoom;
   zoom.x += dx; zoom.y += dy; clampZoom();
   dx -= zoom.x - x; dy -= zoom.y - y;
  }
  const was = lift;
  lift = Math.min(covered ? Math.max(0, img.offsetTop + img.offsetHeight - freeHeight()) : 0, Math.max(0, lift - dy));
  dy -= was - lift;
  applyView();
  return [dx, dy];
 }
 function reveal() {
  if (!covered || !typingAt) return;
  const at = typingAt, gap = 14, width = $("page").clientWidth, free = freeHeight();
  glide();
  // A page shown small to fit is magnified while you type in it, as phones do.
  if (!readable && zoom.s === 1 && frameViewport) {
   const small = img.offsetWidth / frameViewport.width;
   if (small < 0.8) { readable = Math.min(2.5, 1 / small); const box = img.getBoundingClientRect(); setZoom(readable, box.left + at.x * box.width, box.top + at.y * box.height); }
  }
  const w = img.offsetWidth * zoom.s, h = img.offsetHeight * zoom.s;
  const left = img.offsetLeft + zoom.x + at.x * w, right = left + at.w * w;
  const top = img.offsetTop + zoom.y - lift + at.y * h, bottom = top + Math.min(at.h * h, free - 2 * gap);
  movePicture(left < gap || right - left > width - 2 * gap ? gap - left : right > width - gap ? width - gap - right : 0,
   top < gap ? gap - top : bottom > free - gap ? free - gap - bottom : 0);
 }
 /** The keyboard for a field of the page (its mode, and where it is), or none (""). */
 function keyboardFor(mode, field) {
  if (!coarse) return;
  kb.dataset.mode = mode;
  clearTimeout(kbCheck);
  $("kbbtn").classList.remove("hint");
  if (!mode) {
   typingAt = null;
   if (vk) vk.hide();
   else { kb.inputMode = "none"; kbCheck = setTimeout(() => { if (covered && !kb.dataset.mode) kb.blur(); }, 400); }
   return;
  }
  if (field?.at) typingAt = field.at;
  if (kb.enterKeyHint !== (field?.enter ?? "")) kb.enterKeyHint = field?.enter ?? "";
  if (kb.inputMode !== mode) kb.inputMode = mode;
  if (covered) { reveal(); return; }
  vk?.show();
  // Nothing came up: a keyboard is attached, or this browser only shows it for its button.
  kbCheck = setTimeout(() => { if (kb.dataset.mode && !covered) $("kbbtn").classList.add("hint"); }, 700);
 }
 // A tap: the focus has to move while the finger lifts, or a phone shows no keyboard. Which one comes with the page's
 // answer, or is known already from where the finger touched.
 function focusTap(ev, at, known = "") {
  clearTimeout(kbCheck);
  typingAt = { ...at, w: 0, h: 0 };
  if (coarse && !vk && !covered) { kb.blur(); kb.inputMode = known || "none"; }
  focusKb(ev);
 }
 function toggleKeyboard() {
  clearTimeout(kbCheck);
  if (covered && document.activeElement === kb) { if (vk) vk.hide(); else kb.inputMode = "none"; kb.blur(); return; }
  kb.inputMode = kb.dataset.mode || "text"; kb.blur(); focusKb(null); vk?.show();
  $("kbbtn").classList.remove("hint");
 }
 $("kbbtn").onclick = toggleKeyboard;
 // An iPhone has arrows of its own above the keyboard, to the fields before and after this one: they go to the page's.
 for (const [id, key] of [["kbback", "Shift+Tab"], ["kbnext", "Tab"]]) {
  $(id).hidden = !coarse || !!vk;
  $(id).onfocus = (ev) => { const typing = ev.relatedTarget === kb; focusKb(null); if (typing) send({ type: "key", key }); };
 }
 // This button leaves the focus, and so the keyboard, where it is.
 $("kbbtn").addEventListener("mousedown", (ev) => ev.preventDefault());
 if (coarse && screenPage.visualViewport) {
  const seen = screenPage.visualViewport;
  for (const type of ["resize", "scroll"]) seen.addEventListener(type, keyboardMoved);
  addEventListener("pagehide", () => { for (const type of ["resize", "scroll"]) seen.removeEventListener(type, keyboardMoved); });
  for (const type of ["focusin", "focusout"]) document.addEventListener(type, () => setTimeout(keyboardMoved));
 }
 // Zoom and pan the local image; point() maps input through its actual screen box.
 let panMode = false;
 const zoomSteps = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, 4];
 const applyView = () => {
  const sh = shiftPx();
  img.style.transform = zoom.s === 1 && !lift && !sh.x && !sh.y ? "" : "translate(" + (zoom.x - sh.x) + "px," + (zoom.y - lift - sh.y) + "px) scale(" + zoom.s + ")";
  if (!scrolling.target && $("page").style.background) $("page").style.background = "";
  placeVideo(); placeAround();
  $("zoomreset").textContent = Math.round(zoom.s * 100) + "%";
  $("zoomout").disabled = zoom.s <= zoomSteps[0];
  $("zoomin").disabled = zoom.s >= zoomSteps.at(-1);
  $("panbtn").disabled = zoom.s <= 1;
  $("panbtn").setAttribute("aria-pressed", String(panMode && zoom.s > 1));
  img.classList.toggle("pan-view", panMode && zoom.s > 1);
 };
 const clampZoom = () => {
  const x = img.offsetWidth * (1 - zoom.s), y = img.offsetHeight * (1 - zoom.s);
  zoom.x = x >= 0 ? x / 2 : Math.min(0, Math.max(x, zoom.x));
  zoom.y = y >= 0 ? y / 2 : Math.min(0, Math.max(y, zoom.y));
 };
 const setZoom = (scale, clientX, clientY) => {
  const box = img.getBoundingClientRect();
  const viewport = $("page").getBoundingClientRect();
  const ratio = scale / zoom.s;
  zoom = {
   s: scale,
   x: zoom.x + ((clientX ?? viewport.left + viewport.width / 2) - box.left) * (1 - ratio),
   y: zoom.y + ((clientY ?? viewport.top + viewport.height / 2) - box.top) * (1 - ratio),
  };
  clampZoom(); applyView(); wakeFrame(); detailSoon(live);
 };
 const stepZoom = (direction, x, y) => {
  const next = direction > 0 ? zoomSteps.find(scale => scale > zoom.s + 0.001) : zoomSteps.findLast(scale => scale < zoom.s - 0.001);
  if (next) setZoom(next, x, y);
 };
 $("zoomreset").onclick = () => { panMode = false; setZoom(1); };
 $("zoomin").onclick = () => stepZoom(1);
 $("zoomout").onclick = () => stepZoom(-1);
 $("panbtn").onclick = () => { panMode = !panMode; applyView(); };
 const swiping = () => !!(down && down.touch && down.moved);
 const pageScale = () => (frameViewport?.height || img.naturalHeight || 1) / (img.getBoundingClientRect().height || 1);
 const ripple = (ev) => { if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return; const pr = $("page").getBoundingClientRect(); const d = document.createElement("span"); d.className = "ripple"; d.style.left = ev.clientX - pr.left + "px"; d.style.top = ev.clientY - pr.top + "px"; $("page").appendChild(d); setTimeout(() => d.remove(), 500); };
 const setFit = (on) => { fitOn = on; try { localStorage.setItem("dshBrowserFill", on ? "1" : "0"); } catch {} zoom = { s: 1, x: 0, y: 0 }; applyView(); etag = ""; render(); frameWidth(); claimSize = true; sendResize(); wakeFrame(); };
 $("fitbtn").onclick = () => setFit(!fitOn);
 $("fillbtn").onclick = () => setFit(!fitOn);
 const setPageZoom = (z) => {
  pageZoom = z;
  if (zoomSite) { if (z === null) delete siteZooms[zoomSite]; else siteZooms[zoomSite] = z; try { localStorage.setItem("dshBrowserSiteZoom", JSON.stringify(siteZooms)); } catch {} }
  render(); sendResize();
 };
 $("zoomchip").onclick = () => setPageZoom(null);
 $("pzin").onclick = () => { const z = PAGE_ZOOMS.find((v) => v > zoomNow() + 0.001); if (z) setPageZoom(z); };
 $("pzout").onclick = () => { const z = PAGE_ZOOMS.findLast((v) => v < zoomNow() - 0.001); if (z) setPageZoom(z); };
 $("pzreset").onclick = () => setPageZoom(null);
 const fitOptions = () => {
  $("view-options").style.maxHeight = "max(32px, calc(100dvh - " + Math.ceil($("bar").getBoundingClientRect().bottom+12) + "px))";
 };
 window.addEventListener("resize",()=>{ if (!$("view-options").hidden) fitOptions(); });
 const setViewOpen = (open) => {
  const panel = $("view-options");
  panel.hidden = !open;
  if (open) {
   panel.scrollTop = 0;
   fitOptions();
  } $("viewbtn").setAttribute("aria-expanded", String(open)); };
 $("viewbtn").onclick = () => setViewOpen($("view-options").hidden);
 document.addEventListener("pointerdown", event => {
  if (!$("view-options").hidden && !$("view-options").contains(event.target) && !$("viewbtn").contains(event.target)) setViewOpen(false);
 });
 document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("view-options").hidden && !event.isComposing && !shownDialog) {
   event.preventDefault(); event.stopImmediatePropagation(); setViewOpen(false); $("viewbtn").focus();
  }
 }, true);
 applyView();
 new ResizeObserver(() => { frameWidth(); clampZoom(); applyView(); claimSize = true; scheduleResize(); wakeFrame(); }).observe($("page"));
 $("info").addEventListener("click", () => $("info").classList.toggle("open"));

 // Send an ordinary click in one request. A drag or hold still sends a real press
 // before release so selection, sliders and press-and-hold controls work.
 const pressMouse = () => {
  if (!down?.mouse || down.pressed) return;
  clearTimeout(longTimer);
  down.pressed = true;
  send({ type: "down", ...down.start, button: down.button, count: down.count, modifiers: down.modifiers }, down.target, down.nav);
 };
 // Touch: a tap clicks (a tap just beside a small control lands on it), a swipe scrolls (the
 // picture follows the finger at once), two fingers zoom and pan the picture, and a long press
 // (hold still ~0.45 s) starts a mouse drag from that point, or, lifted without moving, right-clicks.
 // A phone's browser would also take a swipe from its screen's edge as its own back or forward.
 img.addEventListener("touchstart", (ev) => { if (ev.cancelable) ev.preventDefault(); }, { passive: false });
 // While the picture is ahead of the page, part of its place is empty: a finger that lands there still scrolls.
 // What it would tap is not to be seen yet, so it taps nothing.
 const pageArea = $("page");
 function onEmptyPart(at) {
  const r = img.getBoundingClientRect(), sh = shiftPx(), x = at.clientX - sh.x, y = at.clientY - sh.y;
  return !img.hidden && (sh.x || sh.y) && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
 }
 pageArea.addEventListener("touchstart", (ev) => { if (ev.target === pageArea && ev.cancelable && onEmptyPart(ev.changedTouches[0])) ev.preventDefault(); }, { passive: false });
 for (const [type, run] of [["pointerdown", fingerDown], ["pointermove", fingerMove], ["pointerup", fingerUp], ["pointercancel", cancelGesture]]) {
  img.addEventListener(type, run);
  // A finger stays with the element it landed on, also once the picture is under it again.
  pageArea.addEventListener(type, (ev) => { if (ev.target === pageArea && ev.pointerType !== "mouse" && (type === "pointerdown" ? onEmptyPart(ev) : touches.has(ev.pointerId))) run(ev); });
 }
 function fingerDown(ev) {
  if (!sel || displayedNav === null || shownDialog) return;
  if (delayed && ev.pointerType === "mouse") return;
  if (kb.dataset.composing) kb.blur(); // a word still being written goes to the page before the click
  if (ev.pointerType !== "mouse") leaveBar(); // (a cancelled touch moves no focus)
  const p = point(ev);
  if (ev.pointerType === "mouse") {
   ev.preventDefault(); img.setPointerCapture?.(ev.pointerId);
   if (panMode && zoom.s > 1 && ev.button === 0) {
    down = { pan: true, x: ev.clientX, y: ev.clientY };
    return;
   }
   down = { mouse: true, target: sel, nav: displayedNav, start: p, x: ev.clientX, y: ev.clientY,
    button: BUTTON[ev.button] || "left", count: clickCount(p), modifiers: mods(ev) };
   if (down.button !== "right") longTimer = setTimeout(pressMouse, 150); // a right button only clicks (a page menu)
   return;
  }
  // No compatibility mouse events after a touch: their mousedown would take the focus (and the keyboard) away.
  ev.preventDefault();
  touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (touches.size === 2) { // a second finger: zoom, never a tap or a drag
   repay();
   clearTimeout(longTimer); if (down?.drag) send({ type: "up", ...p, button: "left", count: 1 }); down = null;
   const [a, b] = [...touches.values()]; const base = $("page").getBoundingClientRect();
   pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, s0: zoom.s, x0: zoom.x, y0: zoom.y, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, bx: base.left + img.offsetLeft, by: base.top + img.offsetTop - lift, on: false };
   return;
  }
  if (touches.size > 2 || pinch) return;
  const runs = performance.now() < boxRuns, caught = !!fling || (runs && performance.now() - liveShownAt < 250) || ev.target !== img; // this touch stops a flick, or is on nothing that shows: it clicks nothing
  if (runs) { boxRuns = 0; send({ type: "halt" }); }
  if (fling) { cancelAnimationFrame(fling); fling = 0; owed = -ahead; ahead = 0; flushWheel(); }
  const touched = down = { x: ev.clientX, y: ev.clientY, lastX: ev.clientX, lastY: ev.clientY, moved: false, touch: true, caught, trail: [], start: p, target: sel, nav: displayedNav };
  clearTimeout(longTimer);
  if (delayed || ev.target !== img) return; // it can only scroll
  // Without control over the keyboard, it is surest when the field is known before the finger lifts.
  if (coarse && !vk && !caught) post({ action: "input", profile: sel.profile, tab: sel.tabId, inputs: [{ type: "field", ...p, navSeq: displayedNav }], viewer: viewerId }).then((r) => { touched.field = r?.editable; }, () => {});
  longTimer = setTimeout(() => { if (down && down.touch && !down.moved) { down.armed = true; navigator.vibrate?.(15); info("Drag, or lift for the menu", "info"); } }, 450);
 }
 function fingerMove(ev) {
  const p = point(ev);
  if (ev.pointerType !== "mouse" && touches.has(ev.pointerId)) touches.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pinch && touches.size >= 2) {
   const [a, b] = [...touches.values()]; const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
   const apart = Math.hypot(a.x - b.x, a.y - b.y) || 1;
   // Two fingers that hardly change their distance move the picture and do not zoom it. From there on it follows
   // them without a jump, and never gets smaller than its place (only the zoom buttons do that).
   if (!pinch.on && Math.abs(apart - pinch.d0) >= 16) { pinch.on = true; pinch.d0 = apart; readable = 0; } // the zoom is the person's own now
   const s2 = pinch.on ? Math.min(4, Math.max(Math.min(1, pinch.s0), pinch.s0 * apart / pinch.d0)) : pinch.s0;
   const cx = (pinch.mx - pinch.bx - pinch.x0) / pinch.s0, cy = (pinch.my - pinch.by - pinch.y0) / pinch.s0; // the picture point under the fingers
   zoom = { s: s2, x: mx - pinch.bx - cx * s2, y: my - pinch.by - cy * s2 }; clampZoom(); applyView();
   return;
  }
  if (!down) {
   if (ev.pointerType === "mouse" && sel) {
    sendMove(p, false);
    if (!linkhint.hidden) { const pr = $("page").getBoundingClientRect(); linkhint.classList.toggle("right", ev.clientX - pr.left < Math.min(560, pr.width * 0.62) && pr.bottom - ev.clientY < 48); }
   }
   return;
  } // hover
  if (down.pan) {
   zoom.x += ev.clientX - down.x; zoom.y += ev.clientY - down.y; down.x = ev.clientX; down.y = ev.clientY;
   clampZoom(); applyView(); return;
  }
  if (down.mouse) {
   if (down.button === "right") return;
   down.lastPoint = p;
   if (!down.pressed && Math.hypot(ev.clientX - down.x, ev.clientY - down.y) >= 3) pressMouse();
   if (down.pressed) sendMove(p, true);
   return;
  }
  if (down.armed) {
   if (!down.drag) { down.drag = true; send({ type: "down", ...down.start, button: "left", count: 1 }); }
   down.lastPoint = p; sendMove(p, true); return;
  }
  if (Math.abs(ev.clientY - down.y) > 8 || Math.abs(ev.clientX - down.x) > 8) { down.moved = true; clearTimeout(longTimer); }
  if (!down.moved) return;
  // A phone's gestures, as its browser has them: a swipe in from the left edge goes back; pulling down reloads the
  // page. Either shows a sign that turns blue once letting go will do it. Pulling down scrolls up first, though: only
  // the page knows whether there is anything to scroll under the finger, and says so in its answer (pump).
  if (down.gesture === undefined) {
   const pr = $("page").getBoundingClientRect(), tx = ev.clientX - down.x, ty = ev.clientY - down.y;
   const across = Math.abs(tx) > 1.5 * Math.abs(ty);
   down.gesture = zoom.s > 1 ? "" : across && tx > 0 && down.x - pr.left < 24 && sel?.canBack !== false ? "back"
    : across && tx < 0 && pr.right - down.x < 24 && sel?.canForward !== false ? "forward"
    : "";
   if (!down.gesture && !lift && zoom.s === 1 && ty > 1.5 * Math.abs(tx)) down.pulls = ++pulls;
  }
  if (down.gesture) { showGesture(down.gesture, gestureTravel(down, ev.clientX, ev.clientY)); return; }
  typingAt = null; // looking elsewhere: typing brings it back
  down.trail.push({ t: ev.timeStamp, x: ev.clientX, y: ev.clientY });
  const dx = ev.clientX - down.lastX, dy = ev.clientY - down.lastY; down.lastX = ev.clientX; down.lastY = ev.clientY;
  const sideways = Math.abs(ev.clientX - down.x) > 1.5 * Math.abs(ev.clientY - down.y);
  dragPicture(dx, dy, sideways, down.start);
 }
 /** Fingers leave a picture that is nearly whole as whole. */
 function settleZoom() { if (zoom.s > 1 && zoom.s < 1.15 && !readable) { glide(); zoom = { s: 1, x: 0, y: 0 }; applyView(); } }
 /** The end of a two-finger gesture. The finger that stays goes on moving the page. */
 function pinchEnded() {
  if (pinch.on) { settleZoom(); wakeFrame(); detailSoon(live); }
  pinch = null;
  const [at] = touches.values();
  if (at) down = { x: at.x, y: at.y, lastX: at.x, lastY: at.y, moved: true, touch: true, caught: true, gesture: "", trail: [], start: point({ clientX: at.x, clientY: at.y }), target: sel, nav: displayedNav };
 }
 function fingerUp(ev) {
  if (ev.pointerType !== "mouse") touches.delete(ev.pointerId);
  if (pinch) { if (touches.size < 2) pinchEnded(); return; }
  if (!down) return; const d = down; down = null; clearTimeout(longTimer);
  if (d.pan) return;
  const p = point(ev);
  if (d.mouse) {
   if (d.button === "right") { rightClick(d.start, { x: ev.clientX, y: ev.clientY }, d.target, d.nav, d.modifiers); focusKb(ev); return; }
   send({ type: d.pressed ? "up" : "click", ...(d.pressed ? p : d.start), button: d.button, count: d.count, modifiers: d.modifiers }, d.target, d.nav);
   if (d.button === "left") focusKb(ev);
   return;
  }
  if (d.drag) { flushMove(); send({ type: "up", ...p, button: "left", count: 1 }); return; }
  if (d.armed) { ripple(ev); rightClick(d.start, { x: d.x, y: d.y }, d.target, d.nav); return; } // where the finger was held
  if (d.gesture) {
   const far = gestureTravel(d, ev.clientX, ev.clientY) >= GESTURE_GO;
   hideGesture();
   if (far) send({ type: d.gesture === "pull" ? "reload" : d.gesture });
   return;
  }
  if (d.moved) {
   // The speed over the last moments; a finger that stopped before it lifted scrolls no further.
   const from = d.trail.find((at) => ev.timeStamp - at.t < 90), ms = from ? ev.timeStamp - from.t : 0;
   const speed = (v) => Math.max(-4, Math.min(4, v / ms));
   const vx = ms > 8 ? speed(ev.clientX - from.x) : 0, vy = ms > 8 ? speed(ev.clientY - from.y) : 0;
   const sideways = Math.abs(ev.clientX - d.x) > 1.5 * Math.abs(ev.clientY - d.y);
   if (Math.abs(zoom.s > 1 ? Math.hypot(vx, vy) : sideways ? vx : vy) > 0.25) startFling(vx, vy, sideways, d.start); else repay();
   return;
  }
  if (d.caught) { repay(); return; }
  if (delayed) return; // the line over the picture says why
  ripple(ev);
  send({ type: "click", ...p, count: clickCount(p), assist: Math.round(14 * (frameViewport?.width || img.naturalWidth || 1) / (img.getBoundingClientRect().width || 1)) });
  focusTap(ev, p, d.field);
 }
 img.addEventListener("lostpointercapture", () => { if (down?.mouse) cancelGesture(); });
 img.addEventListener("contextmenu", (ev) => ev.preventDefault());
 $("page").addEventListener("wheel", (ev) => {
  if (!sel) return;
  ev.preventDefault();
  if (ev.ctrlKey || ev.metaKey) { if (ev.deltaY) stepZoom(ev.deltaY < 0 ? 1 : -1, ev.clientX, ev.clientY); return; }
  const unit = ev.deltaMode === 1 ? 40 : ev.deltaMode === 2 ? 400 : 1;
  // Shift+wheel scrolls sideways, as it does in Chrome itself.
  const dx = ev.deltaX || (ev.shiftKey ? ev.deltaY : 0), dy = ev.deltaX || !ev.shiftKey ? ev.deltaY : 0;
  addWheel(dy * unit, dx * unit, point(ev));
 }, { passive: false });
 // ---- a browser's own parts: its shortcuts, right-click menu, find bar ----
 // One input whose answer matters (did the page take this right-click or shortcut?): after the queued ones.
 async function sendReport(inp, target = sel, nav = displayedNav) {
  if (!target || nav === null || delayed) return null;
  const done = Date.now() + 4000;
  while ((inputQueues.get(target.tabId)?.inputs.length || inputQueues.get(target.tabId)?.sending) && Date.now() < done) await new Promise(r => setTimeout(r, 30));
  if (target.tabId === sel?.tabId) lastInput = Date.now();
  try { return await withDeadline(12000, signal => post({ action: "input", profile: target.profile, tab: target.tabId, inputs: [{ ...inp, navSeq: nav, report: true }], viewer: viewerId }, signal)); }
  catch (e) { if (e.code === "STALE_FRAME") { if (sel?.tabId === target.tabId && displayedNav === nav) frameFailed(e.message); } else fail(e); return null; }
  finally { if (sel?.tabId === target.tabId) wakeFrame(true); }
 }
 // A right-click (or a long press) goes to the page; a page with no menu of its own gets a browser's.
 async function rightClick(p, at, target = sel, nav = displayedNav, modifiers) {
  const r = (await sendReport({ type: "click", ...p, button: "right", count: 1, modifiers }, target, nav))?.report;
  if (r && !r.prevented && sel?.tabId === target?.tabId) showMenu(at, r, target);
 }
 const menu = $("ctxmenu");
 let menuFocus = null;
 function hideMenu() { if (menu.hidden) return; menu.hidden = true; menu.replaceChildren(); if (menuFocus?.isConnected) menuFocus.focus({ preventScroll: true }); menuFocus = null; }
 function showMenu(at, r, target) {
  const items = [];
  const short = (t) => t.length > 28 ? t.slice(0, 27) + "…" : t;
  if (r.link) items.push(["Open link in new tab", () => openNewTab(r.link, target)], ["Copy link address", () => copyText(r.link)], null);
  if (r.image) items.push(["Open image in new tab", () => openNewTab(r.image, target)], ["Copy image address", () => copyText(r.image)], null);
  if (r.editable) {
   if (r.selection && !r.password) items.push(["Cut", () => copyFromPage(true)], ["Copy", () => copyFromPage(false)]);
   items.push(["Paste", pasteFromDevice], ["Select all", () => send({ type: "key", key: "Control+a" })], null);
  } else if (r.selection) {
   items.push(["Copy", () => copyFromPage(false)], ["Search Google for the selection", async () => { const text = await selectionText(); if (text) openNewTab("https://www.google.com/search?q=" + encodeURIComponent(text.slice(0, 300)), target); }], null);
  }
  const here = tabsList().find((t) => t.tabId === target?.tabId) ?? target;
  items.push(["Back", () => send({ type: "back" }), here?.canBack === false], ["Forward", () => send({ type: "forward" }), here?.canForward === false], ["Reload", () => send({ type: "reload" })]);
  if (docked && status?.closedTabs?.length) items.push(null, ["Reopen closed tab", () => reopenClosed()]);
  openMenu(at, items);
 }
 // A menu at a point on the screen: [label, action, disabled] items, null for a separator.
 function openMenu(at, items) {
  hidePicker();
  menuFocus = document.activeElement;
  menu.replaceChildren(...items.map((item) => {
   if (!item) { const hr = document.createElement("hr"); hr.setAttribute("role", "separator"); return hr; }
   const b = document.createElement("button"); b.type = "button"; b.setAttribute("role", "menuitem"); b.textContent = item[0];
   b.disabled = !!item[2];
   b.onclick = () => { hideMenu(); item[1](); };
   return b;
  }));
  while (menu.lastElementChild?.tagName === "HR") menu.lastElementChild.remove();
  menu.hidden = false;
  const w = menu.offsetWidth, h = menu.offsetHeight;
  menu.style.left = Math.max(4, Math.min(at.x, innerWidth - w - 4)) + "px";
  menu.style.top = Math.max(4, Math.min(at.y, innerHeight - covered - h - 4)) + "px";
  menu.querySelector("button:not(:disabled)")?.focus({ preventScroll: true });
 }
 menu.addEventListener("keydown", (ev) => {
  const buttons = [...menu.querySelectorAll("button:not(:disabled)")], i = buttons.indexOf(document.activeElement);
  if (ev.key === "Escape") { ev.preventDefault(); hideMenu(); }
  else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") { ev.preventDefault(); buttons[(i + (ev.key === "ArrowDown" ? 1 : buttons.length - 1)) % buttons.length]?.focus(); }
  else if (ev.key === "Tab") { ev.preventDefault(); hideMenu(); }
  ev.stopPropagation();
 });
 document.addEventListener("pointerdown", (ev) => { if (!menu.hidden && !menu.contains(ev.target)) hideMenu(); }, true);
 addEventListener("blur", hideMenu);
 const localOpeners = new Map(); // tabs this page opened next to another (a link opened in a new tab)
 // The conversation a new tab belongs to, which decides its profile. A standalone window opened from a
 // conversation can also show other tabs: a new tab next to one of those stays in that tab's profile.
 function chatFor(target) {
  if (!session || docked || poppedOut) return session || undefined;
  const from = target?.tabId && tabsList().find((t) => t.tabId === target.tabId);
  return !from || from.session === session || from.viewerSession === session ? session : undefined;
 }
 async function openNewTab(url, target = sel, background = true) {
  const profile = target?.preview ? status?.defaultProfile : target?.profile || status?.defaultProfile;
  try {
   const j = await post({ action: "new-tab", profile, url, session: chatFor(target) });
   if (target?.tabId) localOpeners.set(j.tabId, target.tabId);
   if (docked) sendToParent("dsh-browser:opened-page", j.tabId, { background });
   else if (!background) openedTab(j.profile || profile, j.tabId);
   await refreshStatus();
  }
  catch (e) { fail(e); }
 }
 // A tab a page opened (a link to a new tab, a pop-up, a middle click): shown at once, in front unless the
 // person opened it in the background.
 function openedFromPage(tabId, background) {
  if (docked) { sendToParent("dsh-browser:opened-page", tabId, { background }); return; }
  if (!background && !pinned && (poppedOut || Date.now() - lastInput < 8000)) openedTab(sel?.profile ?? status?.defaultProfile, tabId);
  refreshStatus();
 }
 async function writeClipboard(text) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
   const area = document.createElement("textarea"); area.value = text; area.setAttribute("readonly", ""); area.style.cssText = "position:fixed;left:-9999px;top:0";
   document.body.appendChild(area); area.select();
   let ok = false; try { ok = document.execCommand("copy"); } catch {}
   area.remove(); kb.focus({ preventScroll: true });
   return ok;
  }
 }
 async function copyText(text) {
  if (await writeClipboard(text)) info("Copied " + (text.length > 60 ? text.slice(0, 57) + "…" : text), "info");
  else info("Your browser blocked copying.", "warn");
  flash = Date.now();
 }
 async function pasteFromDevice() {
  let text = "";
  try { text = await navigator.clipboard.readText(); } catch {}
  if (text) send({ type: "text", text: text.slice(0, 4000) });
  else { info(coarse ? "Allow pasting when asked, then try again." : "Press Ctrl+V (Cmd+V) to paste.", "info"); flash = Date.now(); }
  focusKb(null);
 }
 async function selectionText() {
  const target = sel; if (!target) return "";
  try { return (await withDeadline(6000, signal => post({ action: "input", profile: target.profile, tab: target.tabId, inputs: [{ type: "copy" }], viewer: viewerId }, signal)))?.text || ""; }
  catch (e) { fail(e); return ""; }
 }
 // Dropdown, date, time and colour fields: Chrome draws their pop-ups outside the page, where its pictures never
 // show them. A click on one opens the remote page's own list, or this device's own picker; the page gets the choice.
 const picklist = $("picklist"), pickinput = $("pickinput");
 let picking = null;
 function hidePicker() { if (!picking) return; picking = null; picklist.hidden = true; picklist.replaceChildren(); pickinput.hidden = true; pickinput.classList.remove("shown"); }
 function pickerBox(rect) {
  const b = img.getBoundingClientRect(), pg = $("page").getBoundingClientRect();
  const k = b.width / (frameViewport?.width || img.naturalWidth || b.width);
  return { left: b.left - pg.left + rect.x * k, top: b.top - pg.top + rect.y * k, width: rect.width * k, height: rect.height * k, page: pg };
 }
 async function pick(choice) {
  const p = picking; hidePicker(); kb.focus({ preventScroll: true });
  if (!p) return;
  try { await post({ action: "pick", profile: p.target.profile, tab: p.target.tabId, id: p.id, ...choice }); } catch (e) { fail(e); }
  wakeFrame(true);
 }
 function showPicker(p, target) {
  hidePicker(); hideMenu();
  picking = { ...p, target };
  const box = pickerBox(p.rect);
  if (p.kind !== "select") {
   // This device's own date, time or colour picker; where it cannot open without a tap of its own, the field to tap.
   pickinput.type = p.kind; pickinput.value = p.value || "";
   for (const k of ["min", "max", "step"]) { if (p[k]) pickinput.setAttribute(k, p[k]); else pickinput.removeAttribute(k); }
   Object.assign(pickinput.style, { left: box.left + "px", top: box.top + "px", width: Math.max(box.width, 44) + "px", height: Math.max(box.height, 28) + "px" });
   pickinput.hidden = false;
   try { pickinput.showPicker(); } catch { pickinput.classList.add("shown"); pickinput.focus({ preventScroll: true }); }
   return;
  }
  let hl = p.index >= 0 ? p.index : p.options.findIndex((o) => !o.disabled);
  const mark = (i) => {
   picklist.querySelector(".hl")?.classList.remove("hl");
   const el = $("pick" + i); if (!el) return;
   el.classList.add("hl"); el.scrollIntoView({ block: "nearest" }); picklist.setAttribute("aria-activedescendant", el.id); hl = i;
  };
  let group = "";
  const rows = [];
  p.options.forEach((o, i) => {
   if (o.group && o.group !== group) { const g = document.createElement("div"); g.className = "g"; g.textContent = o.group; rows.push(g); }
   group = o.group;
   const row = document.createElement("div"); row.className = "o" + (o.group ? " in" : ""); row.id = "pick" + i;
   row.setAttribute("role", "option"); row.setAttribute("aria-selected", String(i === p.index)); row.textContent = o.label || "\u00a0";
   if (o.disabled) row.setAttribute("aria-disabled", "true");
   else { row.addEventListener("click", () => pick({ index: i })); row.addEventListener("mouseenter", () => mark(i)); }
   rows.push(row);
  });
  picklist.replaceChildren(...rows);
  picklist.hidden = false;
  // Under the field (over it when there is more room above), at least as wide as it.
  const maxH = Math.round(box.page.height * 0.6);
  picklist.style.maxHeight = maxH + "px";
  picklist.style.minWidth = Math.max(120, box.width) + "px";
  const h = Math.min(picklist.scrollHeight, maxH), below = box.top + box.height + 2;
  picklist.style.top = (box.page.height - below >= h || box.page.height - below >= box.top ? below : Math.max(4, box.top - h - 2)) + "px";
  picklist.style.left = Math.max(4, Math.min(box.left, box.page.width - picklist.offsetWidth - 4)) + "px";
  mark(hl);
  picklist.onkeydown = (ev) => {
   const n = p.options.length;
   const next = (d) => { for (let i = hl + d; i >= 0 && i < n; i += d) if (!p.options[i].disabled) return i; return hl; }; // stops at the ends, as a dropdown does
   if (ev.key === "ArrowDown") mark(next(1));
   else if (ev.key === "ArrowUp") mark(next(-1));
   else if (ev.key === "Enter" || ev.key === " ") { if (hl >= 0 && !p.options[hl]?.disabled) pick({ index: hl }); }
   else if (ev.key === "Escape" || ev.key === "Tab") { hidePicker(); kb.focus({ preventScroll: true }); }
   else if (ev.key.length === 1) {
    const k = ev.key.toLowerCase(), starts = (o) => !o.disabled && o.label.toLowerCase().startsWith(k);
    const i = p.options.findIndex((o, j) => j > hl && starts(o)), j = i >= 0 ? i : p.options.findIndex(starts);
    if (j >= 0) mark(j);
   } else return;
   ev.preventDefault(); ev.stopPropagation();
  };
  picklist.focus({ preventScroll: true });
 }
 pickinput.addEventListener("change", () => { if (picking) pick({ value: pickinput.value }); });
 document.addEventListener("pointerdown", (ev) => { if (picking && !picklist.contains(ev.target) && ev.target !== pickinput) hidePicker(); }, true);
 // Find in page: marks every match and scrolls to the current one, as a browser's find bar does.
 let findOpen = false, findSeq = 0, findTimer = 0;
 const findq = $("findq");
 function openFind() {
  if (!sel || blank(sel)) return;
  hideMenu(); setViewOpen(false);
  findOpen = true; $("findbar").hidden = false;
  findq.focus(); findq.select();
  if (findq.value) runFind(0);
 }
 function closeFind(refocus = true) {
  if (!findOpen) return;
  findOpen = false; findSeq++; $("findbar").hidden = true; $("findcount").textContent = ""; $("findbar").classList.remove("none");
  const target = findTarget; findTarget = null;
  if (target) post({ action: "find", profile: target.profile, tab: target.tabId, query: "" }).then(() => wakeFrame(true), () => {});
  if (refocus) kb.focus({ preventScroll: true });
 }
 let findTarget = null;
 async function runFind(step) {
  const target = sel; if (!target || !findOpen) return;
  const q = findq.value, seq = ++findSeq;
  findTarget = target;
  try {
   const r = await post({ action: "find", profile: target.profile, tab: target.tabId, query: q, step });
   if (seq !== findSeq) return;
   $("findcount").textContent = !q ? "" : r.count ? (r.index + 1) + "/" + r.count + (r.count >= 1000 ? "+" : "") : "0/0";
   $("findbar").classList.toggle("none", !!q && !r.count);
   wakeFrame(true);
  } catch (e) { if (seq === findSeq) { $("findcount").textContent = ""; fail(e); } }
 }
 findq.addEventListener("input", () => { clearTimeout(findTimer); findTimer = setTimeout(() => runFind(0), 150); });
 findq.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") { ev.preventDefault(); clearTimeout(findTimer); runFind(ev.shiftKey ? -1 : 1); }
  else if (ev.key === "Escape") { ev.preventDefault(); closeFind(); }
 });
 $("findnext").onclick = () => runFind(1);
 $("findprev").onclick = () => runFind(-1);
 $("findclose").onclick = () => closeFind();
 $("findbtn").onclick = () => openFind();
 // A browser's shortcuts, which the remote Chrome (with no window of its own) would ignore: reload, back and
 // forward, the address bar, find, page zoom. Ctrl+F goes to the page first: a site with its own find keeps it.
 const typing = (el) => !!el && el !== kb && !!el.matches?.("input, textarea, select, [contenteditable]");
 document.addEventListener("keydown", (ev) => {
  if (ev.defaultPrevented || ev.isComposing || shownDialog) return;
  const altGr = ev.getModifierState?.("AltGraph");
  const ctrl = (ev.ctrlKey || ev.metaKey) && !altGr, alt = ev.altKey && !altGr;
  const key = /^Key[A-Z]$/.test(ev.code) ? ev.code.slice(3).toLowerCase() : ev.key;
  const inField = typing(ev.target);
  let act = null;
  if (ev.key === "F5" || (ctrl && !alt && key === "r")) act = () => send({ type: "reload" });
  else if (ev.key === "Escape" && !inField && sel?.loading && menu.hidden) act = () => send({ type: "stop" });
  else if (!inField && ((alt && !ctrl && ev.key === "ArrowLeft") || (ctrl && !alt && ev.key === "["))) act = () => send({ type: "back" });
  else if (!inField && ((alt && !ctrl && ev.key === "ArrowRight") || (ctrl && !alt && ev.key === "]"))) act = () => send({ type: "forward" });
  else if ((ctrl && !alt && key === "l") || (alt && !ctrl && key === "d") || ev.key === "F6") act = () => { if (!$("omni").disabled) { $("omni").focus(); $("omni").select(); } };
  else if (ctrl && !alt && key === "f") act = () => {
   if (inField || findOpen || !sel || displayedNav === null || delayed) { openFind(); return; }
   sendReport({ type: "key", key: "Control+f" }).then((r) => { if (!r?.report?.prevented) openFind(); });
  };
  else if (ev.key === "F3" || (ctrl && !alt && key === "g")) act = () => { if (findOpen && findq.value) runFind(ev.shiftKey ? -1 : 1); else openFind(); };
  else if (ctrl && !alt && (ev.key === "=" || ev.key === "+")) act = () => { if (!$("pzin").disabled) $("pzin").click(); };
  else if (ctrl && !alt && ev.key === "-") act = () => { if (!$("pzout").disabled) $("pzout").click(); };
  else if (ctrl && !alt && ev.key === "0") act = () => { if (!$("pzreset").disabled) $("pzreset").click(); };
  if (!act) return;
  ev.preventDefault(); ev.stopImmediatePropagation();
  act();
 }, true);
 const NAMED = new Set(["Enter", "Tab", "Backspace", "Delete", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Insert", "ContextMenu", "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12"]);
 // The key a shortcut names: the letter or digit on the key (Shift+Ctrl+Z, Alt+A on a Mac, which types "å").
 const baseKey = (ev) => /^Key[A-Z]$/.test(ev.code) ? ev.code.slice(3).toLowerCase() : /^Digit\d$/.test(ev.code) ? ev.code.slice(5) : ev.key.length === 1 ? ev.key.toLowerCase() : ev.key;
 kb.addEventListener("keydown", (ev) => {
  if (ev.isComposing || ev.keyCode === 229 || ev.key === "Unidentified" || ev.key === "Dead") return; // a phone keyboard or IME: text arrives through beforeinput
  const altGr = ev.getModifierState?.("AltGraph");
  const ctrl = (ev.ctrlKey || ev.metaKey) && !altGr; // Cmd on a Mac is Control in the remote Chrome
  const alt = ev.altKey && !altGr;
  const key = baseKey(ev);
  if (ctrl && !alt && (key === "c" || key === "x")) { ev.preventDefault(); copyFromPage(key === "x"); return; }
  if (ctrl && !alt && key === "v") return; // paste arrives as a paste event, with this device's clipboard
  if (["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"].includes(ev.key)) return;
  const printable = ev.key.length === 1;
  if (!ctrl && !alt && printable) { ev.preventDefault(); send({ type: "key", key: ev.key }); return; } // a real key press: sites' shortcuts and key handlers see it
  if (!printable && !NAMED.has(ev.key)) return;
  ev.preventDefault();
  const mods = [ctrl && "Control", alt && "Alt", ev.shiftKey && (ctrl || alt || !printable) && "Shift"].filter(Boolean);
  send({ type: "key", key: [...mods, printable ? key : ev.key].join("+") });
 });
 // Copy (and cut) out of the page: its selection, or what the page last copied, onto this device's clipboard.
 async function copyFromPage(cut = false) {
  const target = sel;
  if (!target) return;
  const done = Date.now() + 4000;
  while (inputQueues.get(target.tabId)?.inputs.length || inputQueues.get(target.tabId)?.sending) { if (Date.now() > done) break; await new Promise(r => setTimeout(r, 40)); }
  let text = "";
  try { text = (await withDeadline(6000, signal => post({ action: "input", profile: target.profile, tab: target.tabId, inputs: [{ type: "copy" }], viewer: viewerId }, signal)))?.text || ""; }
  catch (e) { fail(e); return; }
  if (!text) { info("Nothing selected", "info"); return; }
  const copied = await writeClipboard(text);
  if (!copied) { info("Your browser blocked copying. Use Copy in View options.", "warn"); return; }
  info("Copied " + (text.length > 40 ? text.length + " characters" : "“" + text + "”") + ".", "info");
  if (cut) send({ type: "key", key: "Delete" });
 }
 $("copybtn").onclick = () => { setViewOpen(false); copyFromPage(false); };
 // On a phone the field always holds two blanks: with nothing before the caret, its keyboard would send no deletions.
 const BLANK = coarse ? "  " : "";
 function restKb() {
  if (kb.dataset.composing) return;
  if (kb.value !== BLANK) kb.value = BLANK;
  if (BLANK) kb.setSelectionRange(BLANK.length, BLANK.length);
 }
 const DELETES = { deleteContentBackward: ["Backspace"], deleteContentForward: ["Delete"], deleteWordBackward: ["Control+Backspace"], deleteWordForward: ["Control+Delete"],
  deleteSoftLineBackward: ["Shift+Home", "Backspace"], deleteHardLineBackward: ["Shift+Home", "Backspace"] };
 kb.addEventListener("beforeinput", (ev) => {
  const t = ev.inputType;
  if (ev.isComposing || /composition/i.test(t)) return; // below
  if (t === "insertLineBreak" || t === "insertParagraph") { ev.preventDefault(); send({ type: "key", key: "Enter" }); return; }
  if (DELETES[t]) { ev.preventDefault(); for (const key of DELETES[t]) send({ type: "key", key }); return; }
  // Typed, a suggestion taken, dictated.
  const text = t.startsWith("insert") && t !== "insertFromPaste" ? ev.data ?? ev.dataTransfer?.getData("text/plain") : "";
  if (text) { ev.preventDefault(); send({ type: "text", text }); }
 });
 // Input methods and some phone keyboards write a word first and hand it over when it is done: the page shows it as it
 // is written.
 kb.addEventListener("compositionstart", () => { kb.dataset.composing = "1"; });
 kb.addEventListener("compositionupdate", (ev) => send({ type: "compose", text: ev.data || "" }));
 kb.addEventListener("compositionend", (ev) => { delete kb.dataset.composing; if (ev.data) send({ type: "text", text: ev.data }); else send({ type: "compose", text: "" }); restKb(); });
 kb.addEventListener("input", restKb);
 kb.addEventListener("focus", restKb);
 kb.addEventListener("paste", (ev) => { const t = ev.clipboardData?.getData("text/plain"); if (t) { ev.preventDefault(); send({ type: "text", text: t.slice(0, 4000) }); } });

 // ---- toolbar ----
 $("back").onclick = () => send({ type: "back" });
 $("fwd").onclick = () => send({ type: "forward" });
 $("reload").onclick = () => send({ type: sel?.loading ? "stop" : "reload" });
 window.addEventListener("message", (event) => {
  if (docked && event.origin === location.origin && event.source === window.parent && event.data?.type === "dsh-browser:reload") send({ type: "reload" });
 });
 const omni = $("omni");
 omni.addEventListener("focus", () => { omniEditing = true; omni.select(); renderOmniFmt(); });
 omni.addEventListener("blur", () => { omniEditing = false; closeSuggest(); render(); });
 // In use already but without a keyboard, a tap would bring none up: enter it anew.
 omni.addEventListener("touchend", () => { if (document.activeElement === omni && !vk && innerWidth < 768 && screenPage.visualViewport && !coveredNow()) { omni.blur(); omni.focus(); } });
 // What the address bar does with what is typed: an address, or a Google search.
 const toUrl = (raw) => /^https?:\/\//i.test(raw) ? { url: raw } : /^[^\s]+\.[^\s]{2,}(\/.*)?$/.test(raw) && !/\s/.test(raw) ? { url: "https://" + raw } : { url: "https://www.google.com/search?q=" + encodeURIComponent(raw), search: true };
 async function goTo(url) {
  if (pinned && !sel) return;
  omni.blur(); lastInput = Date.now();
  try {
   if (sel) { sel.url = url; sel.loading = true; sel.progress = 0.1; render(); await post({ action: "navigate", profile: sel.profile, tab: sel.tabId, url }); }
   else { const profile = status?.defaultProfile; const j = await post({ action: "new-tab", profile, url, session: chatFor(null) }); openedTab(j.profile || profile, j.tabId); }
   await refreshStatus(); wakeFrame();
  } catch (e) { fail(e); }
 }
 // Suggestions as you type: open tabs, then pages this browser visited (api/suggest), under "go to"/"search".
 const sugg = { items: [], index: -1, seq: 0, timer: 0 };
 const suggestBox = $("suggest");
 function closeSuggest() { sugg.seq++; clearTimeout(sugg.timer); sugg.items = []; sugg.index = -1; suggestBox.hidden = true; suggestBox.replaceChildren(); }
 async function fetchSuggest() {
  const q = omni.value.trim(), seq = ++sugg.seq;
  if (!q || document.activeElement !== omni) { closeSuggest(); return; }
  let items = [];
  try {
   const r = await fetch(api("suggest") + "?" + new URLSearchParams({ profile: sel?.profile || status?.defaultProfile || "", q }), { credentials: "same-origin", cache: "no-store" });
   const j = await r.json(); if (j.ok) items = j.items ?? [];
  } catch {}
  if (seq !== sugg.seq || document.activeElement !== omni) return;
  const go = toUrl(q);
  sugg.items = [{ kind: go.search ? "search" : "go", url: go.url, title: q }, ...items.filter((i) => i.url !== go.url)].slice(0, 8);
  sugg.index = 0;
  renderSuggest();
 }
 function renderSuggest() {
  suggestBox.replaceChildren(...sugg.items.map((item, i) => {
   const row = document.createElement("div"); row.className = "s"; row.setAttribute("role", "option"); row.id = "sugg" + i;
   row.setAttribute("aria-selected", String(i === sugg.index));
   const t = document.createElement("span"); t.className = "st";
   const u = document.createElement("span"); u.className = "su";
   if (item.kind === "search") { t.textContent = item.title; u.textContent = "Google search"; u.style.color = "var(--muted)"; }
   else { t.textContent = item.title || item.url.replace(/^https?:\/\//, ""); u.textContent = item.title ? item.url.replace(/^https?:\/\//, "") : ""; }
   const k = document.createElement("span"); k.className = "k"; k.textContent = item.kind === "tab" ? "Switch to this tab" : "";
   row.append(svgIcon(item.kind === "search" ? ICONS.search : item.kind === "tab" ? ICONS.tab : ICONS.globe), t, u, k);
   row.addEventListener("pointerdown", (ev) => { ev.preventDefault(); chooseSuggestion(i); });
   return row;
  }));
  suggestBox.hidden = !sugg.items.length;
  omni.setAttribute("aria-activedescendant", sugg.index >= 0 && sugg.items.length ? "sugg" + sugg.index : "");
 }
 function chooseSuggestion(i) {
  const item = sugg.items[i]; closeSuggest();
  if (!item) return;
  const open = item.kind === "tab" && tabsList().find((t) => t.tabId === item.tabId);
  if (open && !docked && order.includes(open.tabId)) { omni.blur(); tabElements.get(open.tabId)?.click(); return; }
  goTo(item.url);
 }
 omni.addEventListener("input", () => { clearTimeout(sugg.timer); sugg.timer = setTimeout(fetchSuggest, 90); });
 omni.addEventListener("keydown", async (ev) => {
  if (ev.key === "Escape") { if (!suggestBox.hidden) closeSuggest(); else omni.blur(); return; }
  if ((ev.key === "ArrowDown" || ev.key === "ArrowUp") && sugg.items.length) {
   ev.preventDefault();
   sugg.index = (sugg.index + (ev.key === "ArrowDown" ? 1 : sugg.items.length - 1)) % sugg.items.length;
   renderSuggest(); return;
  }
  if (ev.key !== "Enter") return;
  ev.preventDefault();
  const raw = omni.value.trim(); if (!raw) return;
  if (!suggestBox.hidden && sugg.index > 0) { chooseSuggestion(sugg.index); return; }
  closeSuggest();
  goTo(toUrl(raw).url);
 });
 $("strip").addEventListener("dblclick", (ev) => { if (ev.target === $("strip")) $("newtab").click(); });
 $("newtab").onclick = async () => {
  const profile = sel?.preview ? status?.defaultProfile : sel?.profile || status?.defaultProfile;
  try { const j = await post({ action: "new-tab", profile, url: "", session: chatFor(sel) }); openedTab(j.profile || profile, j.tabId); await refreshStatus(); omni.focus(); } catch (e) { fail(e); }
 };
 function openedTab(profile, tabId) {
  if (docked) { sendToParent("dsh-browser:open-page", tabId); return; }
  opened = { profile, tabId, until: Date.now() + 15000 };
  sel = { profile, tabId, url: "", owner: "you" }; title = ""; etag = "";
  saveSelection(tabId);
  render();
 }
 function saveSelection(tabId) {
  const url = new URL(location.href);
  url.searchParams.set("tab", tabId);
  history.replaceState(null, "", url);
 }
 // A page asking for a file (a person clicked its upload button): this device's own file picker, sent to the page.
 let uploading = false;
 function renderChooser() {
  const c = sel?.chooser, bar = $("chooserbar");
  bar.hidden = !c || uploading;
  if (!c) return;
  $("choosertext").textContent = c.multiple ? "Choose files for this page" : "Choose a file for this page";
  $("choosebtn").textContent = c.multiple ? "Choose files…" : "Choose file…";
  $("chooserfile").multiple = !!c.multiple;
  $("chooserfile").accept = c.accept || "";
 }
 // Files from this device to the computer the browser runs on, one request each; tokens for the page.
 async function sendFiles(target, files, forDrop = false) {
  const tokens = [];
  for (const f of files) {
   const r = await fetch(api("upload") + "?" + new URLSearchParams({ profile: target.profile, tab: target.tabId, name: f.name, ...(forDrop ? { for: "drop" } : {}) }), {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/octet-stream", "x-dsh-browser": "1" }, body: f });
   const j = await r.json().catch(() => ({ ok: false, error: "HTTP " + r.status }));
   if (!j.ok) throw new Error(j.error || "Couldn't send the file.");
   tokens.push(j.file);
  }
  return tokens;
 }
 // Files dragged from this device onto the page are dropped there, as onto a page in Chrome (an upload area).
 let dropDepth = 0;
 const hasFiles = (ev) => [...(ev.dataTransfer?.types ?? [])].includes("Files");
 $("page").addEventListener("dragenter", (ev) => { if (!hasFiles(ev) || !sel || blank(sel)) return; ev.preventDefault(); dropDepth++; $("dropzone").hidden = false; });
 $("page").addEventListener("dragover", (ev) => { if (!hasFiles(ev) || !sel || blank(sel)) return; ev.preventDefault(); ev.dataTransfer.dropEffect = "copy"; });
 $("page").addEventListener("dragleave", (ev) => { if (!hasFiles(ev)) return; if (--dropDepth <= 0) { dropDepth = 0; $("dropzone").hidden = true; } });
 $("page").addEventListener("drop", async (ev) => {
  if (!hasFiles(ev)) return;
  ev.preventDefault(); dropDepth = 0; $("dropzone").hidden = true;
  const files = [...ev.dataTransfer.files], target = sel, nav = displayedNav;
  if (!files.length || !target || nav === null || delayed) return;
  const p = point(ev), what = files.length === 1 ? files[0].name : files.length + " files";
  info("Sending " + what + "…", "info"); flash = Date.now();
  try {
   const tokens = await sendFiles(target, files, true);
   await post({ action: "drop-files", profile: target.profile, tab: target.tabId, x: p.x, y: p.y, navSeq: nav, files: tokens });
   info("Sent " + what, "ok"); flash = Date.now();
  } catch (e) { fail(e); }
  wakeFrame(true);
 });
 // Reopen the page closed last (or one named), in front.
 async function reopenClosed(id) {
  try {
   const j = await post({ action: "reopen-tab", id, session: docked || poppedOut ? session : undefined });
   if (docked) sendToParent("dsh-browser:opened-page", j.tabId, { background: false });
   else openedTab(j.profile, j.tabId);
   await refreshStatus();
  } catch (e) { fail(e); }
 }
 $("choosebtn").onclick = () => $("chooserfile").click();
 $("chooserfile").onchange = async () => {
  const input = $("chooserfile"), files = [...input.files]; input.value = "";
  const target = sel, c = target?.chooser;
  if (!files.length || !c) return;
  const what = files.length === 1 ? files[0].name : files.length + " files";
  uploading = true; renderChooser();
  info("Sending " + what + "…", "info"); flash = Date.now();
  try {
   const tokens = await sendFiles(target, files);
   await post({ action: "choose-files", profile: target.profile, tab: target.tabId, chooser: c.id, files: tokens });
   info("Sent " + what, "ok"); flash = Date.now();
  } catch (e) { fail(e); }
  finally { uploading = false; if (sel?.tabId === target.tabId) sel.chooser = null; renderChooser(); await refreshStatus(); wakeFrame(true); }
 };
 $("choosecancel").onclick = async () => {
  const target = sel, c = target?.chooser; if (!c) return;
  try { await post({ action: "choose-files", profile: target.profile, tab: target.tabId, chooser: c.id, files: [] }); } catch (e) { fail(e); }
  if (sel?.tabId === target.tabId) sel.chooser = null;
  renderChooser(); await refreshStatus();
 };
 // Downloads: the browser saves them on the computer it runs on; from here they can be saved on this device too.
 const knownDownloads = new Set(); let downloadsRead = false, seenDownload = "";
 const fmtSize = (n) => !(n >= 0) ? "" : n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(n < 10240 ? 1 : 0) + " KB" : (n / 1048576).toFixed(1) + " MB";
 function renderDownloads() {
  const list = status?.downloads ?? [];
  const fresh = list.filter((d) => !knownDownloads.has(d.id));
  for (const d of list) knownDownloads.add(d.id);
  // A download you just started opens the list, as a browser shows it.
  if (downloadsRead && fresh.length && Date.now() - lastInput < 15000 && $("downloads").hidden) setDownloadsOpen(true);
  downloadsRead = true;
  const btn = $("dlbtn");
  btn.hidden = !list.length;
  const newest = list[0] ? list[0].id + ":" + list[0].state : "";
  btn.classList.toggle("new", !!newest && newest !== seenDownload && $("downloads").hidden);
  btn.title = list.some((d) => d.state === "started") ? "Downloads (downloading…)" : "Downloads";
  if (!$("downloads").hidden) fillDownloads(list);
 }
 function fillDownloads(list) {
  const box = $("downloads");
  if (!list.length) { const e = document.createElement("div"); e.className = "d"; e.textContent = "No downloads yet."; box.replaceChildren(e); return; }
  box.replaceChildren(...list.map((d) => {
   const row = document.createElement("div"); row.className = "d";
   const n = document.createElement("div"); n.className = "n"; n.textContent = d.fileName; n.title = d.fileName;
   const m = document.createElement("div"); m.className = "m";
   m.textContent = d.state === "started" ? "Downloading…" : d.state === "saved" ? [fmtSize(d.size), "saved on the computer DSH runs on"].filter(Boolean).join(" · ") : (d.state === "rejected" ? "Not saved: " : "Failed: ") + (d.reason || "unknown error");
   row.append(n, m);
   if (d.state === "saved") {
    const a = document.createElement("a"); a.href = api("download") + "?id=" + encodeURIComponent(d.id); a.download = d.fileName; a.textContent = "Save to this device";
    row.append(a);
   }
   return row;
  }));
 }
 function setDownloadsOpen(open) {
  $("downloads").hidden = !open; $("dlbtn").setAttribute("aria-expanded", String(open));
  if (open) { const list = status?.downloads ?? []; seenDownload = list[0] ? list[0].id + ":" + list[0].state : ""; $("dlbtn").classList.remove("new"); fillDownloads(list); }
 }
 $("dlbtn").onclick = () => setDownloadsOpen($("downloads").hidden);
 document.addEventListener("pointerdown", (ev) => { if (!$("downloads").hidden && !$("downloads").contains(ev.target) && !$("dlbtn").contains(ev.target)) setDownloadsOpen(false); });
 document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("downloads").hidden) { setDownloadsOpen(false); $("dlbtn").focus(); } });
 $("ret").onclick = async () => { if (!sel) return; try { await post({ action: "return", profile: sel.profile, tab: sel.tabId }); await refreshStatus(); } catch (e) { fail(e); } };
 $("cancelhelp").onclick = async () => { if (!sel) return; try { await post({ action: "cancel-takeover", profile: sel.profile, tab: sel.tabId }); await refreshStatus(); } catch (e) { fail(e); } };
 async function answerDialog(accept) {
  const dialog = shownDialog;
  if (!dialog || dialogBusy) return;
  dialogBusy = true;
  $("daccept").disabled = $("ddismiss").disabled = true;
  const { profile, tabId } = dialog.target;
  const input = { type: "dialog", dialogId: dialog.id, accept, promptText: accept && dialog.type === "prompt" ? $("dprompt").value : undefined };
  try {
   await withDeadline(12000, signal => post({ action: "input", profile, tab: tabId, inputs: [input], viewer: viewerId }, signal));
   answeredDialog = dialog.key;
   if (shownDialog === dialog) showDialog(null);
   await refreshStatus(); wakeFrame();
  } catch (e) {
   if (shownDialog === dialog) {
    dialogBusy = false;
    $("daccept").disabled = $("ddismiss").disabled = false;
    if (e.code !== "STALE_DIALOG") fail(e);
   }
   await refreshStatus(); wakeFrame();
  }
 }
 $("daccept").onclick = () => answerDialog(true);
 $("ddismiss").onclick = () => answerDialog(false);
 document.addEventListener("keydown", event => {
  if (!shownDialog || event.isComposing) return;
  if (event.key === "Escape") {
   event.preventDefault(); event.stopImmediatePropagation();
   answerDialog(shownDialog.type === "alert"); return;
  }
  if (event.key === "Enter" && event.target === $("dprompt")) {
   event.preventDefault(); event.stopImmediatePropagation();
   answerDialog(true); return;
  }
  if (event.key === "Tab") {
   const controls = [$("dprompt"), $("ddismiss"), $("daccept")].filter(el => !el.hidden && !el.disabled);
   const index = controls.indexOf(document.activeElement);
   if (index === -1 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
    event.preventDefault(); (event.shiftKey ? controls.at(-1) : controls[0])?.focus();
   }
  }
 }, true);
 document.addEventListener("visibilitychange", shownChanged);
 if (outsidePanel) {
  // A dock can be collapsed or clipped without hiding the parent document.
  new IntersectionObserver(entries => {
   const last = entries.at(-1);
   const hidden = !last.isIntersecting || !last.intersectionRect.width || !last.intersectionRect.height;
   if (outsidePanel !== hidden) { outsidePanel = hidden; shownChanged(); }
  }).observe(document.documentElement);
 }
 // The side panel keeps the pages of its other tabs loaded but hidden, so switching back is instant: hidden,
 // a page asks for nothing (no pictures, no status) until it is shown again.
 function shownChanged() {
  if (notShown()) { cancelGesture(); cancelFrame(); clearTimeout(staleTimer); displayedNav = null; etag = ""; encoding = ""; }
  else { refreshStatus(); wakeFrame(); claimSize = true; scheduleResize(); }
 }
 window.addEventListener("message", (event) => {
  if (!docked || event.origin !== location.origin || event.source !== window.parent || event.data?.type !== "dsh-browser:shown") return;
  const hidden = !event.data.shown;
  if (hidden === hiddenByPanel) return;
  hiddenByPanel = hidden; shownChanged();
 });
})();
</script></body></html>`;
