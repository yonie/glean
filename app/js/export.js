"use strict";
/* Kit export/import and bounce.
   - Export kit: a .zip with every loaded sample plus kit.json (BPM, swing, per-track knobs, steps, accents,
     and each sample's original path), so a kit moves to another machine intact.
   - Import kit: loads such a zip back into the drum machine.
   - Bounce: renders N bars of the pattern to a WAV, offline (faster than real time),
     through the same per-track chain the sequencer plays through (ensureNodes in audio.js). */

function saveBlob(blob,name){
  const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function flash(btn,msg){ const old=btn.innerHTML; btn.textContent=msg; setTimeout(()=>btn.innerHTML=old,1400+40*msg.length); }
// run a long operation with a spinner in its button; the button is locked meanwhile
async function busy(btn,label,fn){
  if(btn.disabled) return; const old=btn.innerHTML; btn.disabled=true;
  btn.innerHTML=`<span class="spin"></span>${label}`;
  try{ return await fn(); }
  catch(e){ console.error(e); return "Failed"; }
  finally{ if(btn.disabled){ btn.innerHTML=old; btn.disabled=false; } }
}
const bpmLabel=()=>+bpm().toFixed(1);

/* ---------- zip (store on write; store or deflate on read) ---------- */
const CRC=(()=>{ const t=new Uint32Array(256);
  for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=c&1?0xedb88320^(c>>>1):c>>>1; t[n]=c>>>0; } return t; })();
function crc32(b){ let c=0xffffffff; for(let i=0;i<b.length;i++) c=CRC[(c^b[i])&255]^(c>>>8); return (c^0xffffffff)>>>0; }
function zipBlob(entries){                     // entries: [{name, data: Uint8Array}]
  const enc=new TextEncoder(), parts=[], central=[]; let off=0;
  const d=new Date(), dosT=(d.getHours()<<11)|(d.getMinutes()<<5)|(d.getSeconds()>>1),
        dosD=((d.getFullYear()-1980)<<9)|((d.getMonth()+1)<<5)|d.getDate();
  for(const e of entries){
    const nm=enc.encode(e.name), crc=crc32(e.data), sz=e.data.length;
    const lh=new DataView(new ArrayBuffer(30));
    lh.setUint32(0,0x04034b50,true); lh.setUint16(4,20,true); lh.setUint16(6,0x0800,true);  // UTF-8 names
    lh.setUint16(8,0,true); lh.setUint16(10,dosT,true); lh.setUint16(12,dosD,true);
    lh.setUint32(14,crc,true); lh.setUint32(18,sz,true); lh.setUint32(22,sz,true);
    lh.setUint16(26,nm.length,true); lh.setUint16(28,0,true);
    parts.push(lh,nm,e.data);
    const ch=new DataView(new ArrayBuffer(46));
    ch.setUint32(0,0x02014b50,true); ch.setUint16(4,20,true); ch.setUint16(6,20,true); ch.setUint16(8,0x0800,true);
    ch.setUint16(10,0,true); ch.setUint16(12,dosT,true); ch.setUint16(14,dosD,true);
    ch.setUint32(16,crc,true); ch.setUint32(20,sz,true); ch.setUint32(24,sz,true);
    ch.setUint16(28,nm.length,true); ch.setUint32(42,off,true);
    central.push(ch,nm); off+=30+nm.length+sz;
  }
  const cdSize=central.reduce((s,p)=>s+p.byteLength,0), eo=new DataView(new ArrayBuffer(22));
  eo.setUint32(0,0x06054b50,true); eo.setUint16(8,entries.length,true); eo.setUint16(10,entries.length,true);
  eo.setUint32(12,cdSize,true); eo.setUint32(16,off,true);
  return new Blob([...parts,...central,eo],{type:"application/zip"});
}
async function unzip(buf){                     // -> Map(name -> Uint8Array)
  const v=new DataView(buf), dec=new TextDecoder(), out=new Map();
  let e=buf.byteLength-22; while(e>=0 && v.getUint32(e,true)!==0x06054b50) e--;
  if(e<0) throw new Error("not a zip");
  let p=v.getUint32(e+16,true); const n=v.getUint16(e+10,true);
  for(let i=0;i<n;i++){
    const method=v.getUint16(p+10,true), csz=v.getUint32(p+20,true),
          nl=v.getUint16(p+28,true), xl=v.getUint16(p+30,true), cl=v.getUint16(p+32,true), lo=v.getUint32(p+42,true);
    const name=dec.decode(new Uint8Array(buf,p+46,nl));
    const start=lo+30+v.getUint16(lo+26,true)+v.getUint16(lo+28,true);
    let data=new Uint8Array(buf,start,csz);
    if(method===8) data=new Uint8Array(await new Response(new Blob([data]).stream()
      .pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    else if(method!==0) throw new Error("unsupported zip compression");
    if(!name.endsWith("/")) out.set(name,data);
    p+=46+nl+xl+cl;
  }
  return out;
}

/* ---------- kit export / import ---------- */
const safeName=s=>s.replace(/[\\/:*?"<>|]+/g,"_");
const KIT_FORMAT=2;                            // see AGENTS.md before touching the format
// The beat as plain data, for kit.json and the autosave; the caller fills in the samples.
// steps = the visible pattern, rest = steps kept beyond its end, accents = all of them.
function kitState(){ const str=a=>a.map(on=>on?"x":".").join("");
  return {glean:KIT_FORMAT,bpm:bpm(),steps:NS,swing:swing(),tracks:tracks.map((tr,t)=>({sample:null,fx:{...tr.fx},
    steps:str(pattern[t].slice(0,NS)),rest:str(pattern[t].slice(NS)),accents:str(accents[t])}))}; }
// Stored knobs over the defaults; anything that is not a number in the knob's range is not a setting.
function readFX(fx){ const out=FXDEF(); fx=fx||{};
  for(const p of KP){ const v=fx[p.key]; if(typeof v==="number"&&isFinite(v)) out[p.key]=Math.max(p.min,Math.min(p.max,v)); }
  out.mute=!!fx.mute; return out; }
// Put a kitState on the machine. sampleOf(track,t) gives {name,path,data}. Everything is decoded
// before anything changes. Returns the numbers of the tracks whose sample could not be read.
async function applyKit(kit,sampleOf){
  const got=[], bad=[];
  for(let t=0;t<NT;t++){ const k=kit.tracks[t]||{}; if(!k.sample) continue;
    try{ const s=sampleOf(k,t), it={file:new File([s.data],s.name,{type:"audio/wav"}),name:s.name,path:s.path,segs:[s.name],cat:"KIT"};
      const buffer=await getBuffer(it); analyze(it,buffer); got[t]={item:it,buffer,type:audioType(it)};
    }catch(e){ console.error(e); bad.push(t+1); } }
  const n=Math.max(MINS,Math.min(MAXS,Math.round(+kit.steps)||16));
  for(let t=0;t<NT;t++){ const k=kit.tracks[t]||{}, tr=tracks[t];
    tr.load++; tr.fx=readFX(k.fx); applyFX(t);
    Object.assign(tr,got[t]||{item:null,buffer:null,type:null});
    const st=String(k.steps||"").padEnd(n,".").slice(0,n)+String(k.rest||""), acc=String(k.accents||"");
    for(let s=0;s<MAXS;s++){ pattern[t][s]=st[s]==="x"; accents[t][s]=pattern[t][s]&&acc[s]==="x"; } }
  if(+kit.bpm) $("#bpm").value=Math.max(40,Math.min(240,+kit.bpm));
  $("#swing").value=Math.max(50,Math.min(75,+kit.swing||50));
  setSteps(n);                                 // redraws the grid
  return bad;
}
async function exportKit(){
  if(!tracks.some(tr=>tr.item)) return "No samples loaded";
  const entries=[], kit=kitState(), its=tracks.map(tr=>tr.item);
  for(let t=0;t<NT;t++){ const it=its[t]; if(!it) continue;
    const name=`samples/${t+1}-${safeName(it.name)}`;
    entries.push({name,data:new Uint8Array(await it.file.arrayBuffer())});
    kit.tracks[t].sample=name; kit.tracks[t].path=it.path;
  }
  entries.unshift({name:"kit.json",data:new TextEncoder().encode(JSON.stringify(kit,null,2))});
  saveBlob(zipBlob(entries),`glean-kit-${bpmLabel()}bpm.zip`);
}
let imports=0;
async function importKit(file){
  let files, kit;
  try{ files=await unzip(await file.arrayBuffer()); kit=JSON.parse(new TextDecoder().decode(files.get("kit.json"))); }
  catch(_){ return "Not a Glean kit"; }
  if(!kit||!Array.isArray(kit.tracks)) return "Not a Glean kit";
  if(+kit.glean>KIT_FORMAT) return "Made by a newer Glean";
  // every import gets its own path: kits often share file and sample names, and decoded audio is cached by path
  const id=`kit:${Date.now()}-${++imports}:${file.name}/`;
  const bad=await applyKit(kit,k=>({name:k.sample.split("/").pop().replace(/^\d+-/,""),path:id+k.sample,
    data:files.get(k.sample)||(()=>{ throw new Error("missing in kit: "+k.sample); })()}));
  if(bad.length) return `Loaded, but no readable sample for track ${bad.join(", ")}`;
}
function clearPattern(){ for(let t=0;t<NT;t++){ pattern[t].fill(false); accents[t].fill(false); } buildGrid(); }

/* ---------- bounce ---------- */
// A bar is one pass through the pattern: NS steps, each a 16th note.
const barSecs=()=>NS*(60/bpm())*0.25;
const live=t=>tracks[t].buffer&&!tracks[t].fx.mute&&pattern[t].slice(0,NS).some(Boolean);
// let the last hits ring out: the longest sample that is played, at its pitch (max 4 s)
function bounceTail(){ let tail=0;
  for(let t=0;t<NT;t++) if(live(t)) tail=Math.max(tail,tracks[t].buffer.duration/Math.pow(2,tracks[t].fx.pitch/12));
  return Math.min(tail,4); }
const bounceSecs=bars=>bars*barSecs()+bounceTail();
async function renderPattern(bars){
  const sr=44100, stepDur=(60/bpm())*0.25, nSteps=bars*NS, body=nSteps*stepDur, tail=bounceTail();
  const oc=new OfflineAudioContext(2,Math.ceil((body+tail)*sr),sr);
  const out=oc.createGain(); out.gain.value=master().gain.value; out.connect(oc.destination);
  for(let t=0;t<NT;t++){ if(!live(t)) continue; const tr=tracks[t], f=tr.fx;
    const filter=oc.createBiquadFilter(); filter.type="lowpass"; filter.frequency.value=f.cut; filter.Q.value=f.q;
    const low=oc.createBiquadFilter(); low.type="lowshelf"; low.frequency.value=220; low.gain.value=f.low;
    const high=oc.createBiquadFilter(); high.type="highshelf"; high.frequency.value=4500; high.gain.value=f.high;
    const pan=oc.createStereoPanner(); pan.pan.value=f.pan;
    const gain=oc.createGain(); gain.gain.value=f.vol;
    filter.connect(low); low.connect(high); high.connect(pan); pan.connect(gain); gain.connect(out);
    for(let s=0;s<nSteps;s++){ if(!pattern[t][s%NS]) continue;
      const src=oc.createBufferSource(); src.buffer=tr.buffer;
      src.playbackRate.value=Math.pow(2,f.pitch/12); hit(oc,src,filter,accents[t][s%NS]); src.start(s*stepDur+swingDelay(s,stepDur)); }
  }
  return oc.startRendering();
}
function wavBlob(buf){                         // 16-bit PCM
  const ch=buf.numberOfChannels, n=buf.length, data=n*ch*2, v=new DataView(new ArrayBuffer(44+data));
  const str=(o,s)=>{ for(let i=0;i<s.length;i++) v.setUint8(o+i,s.charCodeAt(i)); };
  str(0,"RIFF"); v.setUint32(4,36+data,true); str(8,"WAVE"); str(12,"fmt ");
  v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,ch,true);
  v.setUint32(24,buf.sampleRate,true); v.setUint32(28,buf.sampleRate*ch*2,true);
  v.setUint16(32,ch*2,true); v.setUint16(34,16,true); str(36,"data"); v.setUint32(40,data,true);
  const chans=[]; for(let c=0;c<ch;c++) chans.push(buf.getChannelData(c));
  let o=44;
  for(let i=0;i<n;i++) for(let c=0;c<ch;c++){
    const x=Math.max(-1,Math.min(1,chans[c][i])); v.setInt16(o,x<0?x*0x8000:x*0x7fff,true); o+=2; }
  return new Blob([v],{type:"audio/wav"});
}
const patternLive=()=>tracks.some((_,t)=>live(t));
// MP3: 320 kbps CBR through LAME (lamejs, vendor/lame.min.js, LGPL), loaded on first use
let lameReady=null;
function loadLame(){
  if(window.lamejs) return Promise.resolve();
  return lameReady||(lameReady=new Promise((ok,bad)=>{ const s=document.createElement("script");
    s.src="vendor/lame.min.js"; s.onload=ok; s.onerror=()=>{ lameReady=null; bad(new Error("lame")); };
    document.head.appendChild(s); }));
}
async function mp3Blob(buf){
  await loadLame();
  const enc=new lamejs.Mp3Encoder(2,buf.sampleRate,320), n=buf.length, out=[];
  const to16=d=>{ const a=new Int16Array(d.length);
    for(let i=0;i<d.length;i++){ const x=Math.max(-1,Math.min(1,d[i])); a[i]=x<0?x*0x8000:x*0x7fff; } return a; };
  const L=to16(buf.getChannelData(0)), R=to16(buf.getChannelData(buf.numberOfChannels>1?1:0));
  const CH=1152*40;
  for(let i=0;i<n;i+=CH){
    const m=enc.encodeBuffer(L.subarray(i,i+CH),R.subarray(i,i+CH)); if(m.length) out.push(m);
    await new Promise(r=>setTimeout(r));      // let the spinner turn between chunks
  }
  const m=enc.flush(); if(m.length) out.push(m);
  return new Blob(out,{type:"audio/mpeg"});
}
async function bounce(){
  if(!patternLive()) return "Pattern is empty";
  const buf=await renderPattern(bounceBars);
  const name=`glean-${bpmLabel()}bpm-${bounceBars}bar${bounceBars>1?"s":""}`;
  if(bounceFmt==="mp3") saveBlob(await mp3Blob(buf),name+".mp3");
  else saveBlob(wavBlob(buf),name+".wav");
}

/* ---------- UI: a Bounce popover and a ⋯ kit menu, right side of the drum machine bar ---------- */
const ICON={
  wave:'<path d="M2 12h2M6 8v8M10 4v16M14 7v10M18 10v4M22 12h-2"/>',
  save:'<path d="M12 3v12M7 10l5 5 5-5M4 19h16"/>',
  more:'<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  pkgOut:'<path d="M21 8l-9-5-9 5v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
  clear:'<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  pkgIn:'<path d="M4 14v5h16v-5"/><path d="M12 3v11M7 9l5 5 5-5"/>',
  steps:'<rect x="2" y="8" width="4" height="8" rx="1"/><rect x="7.3" y="8" width="4" height="8" rx="1"/><rect x="12.6" y="8" width="4" height="8" rx="1"/><rect x="18" y="8" width="4" height="8" rx="1"/>',
};
const icon=(k,fill)=>`<svg class="ico" viewBox="0 0 24 24" ${fill?'fill="currentColor" stroke="none"':'fill="none" stroke="currentColor"'} stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg>`;
const BARS=[1,2,4,8,16];
let bounceBars=4, bounceFmt="wav";
try{ const v=+localStorage.getItem("glean.bounceBars"); if(BARS.includes(v)) bounceBars=v;
  if(localStorage.getItem("glean.bounceFmt")==="mp3") bounceFmt="mp3"; }catch(_){}

$("#fxpanel").insertAdjacentHTML("beforeend",`<span class="outx">
  <span class="pop"><button class="btn ghost" id="bounceBtn" aria-haspopup="true">${icon("wave")}Bounce</button>
    <div class="panel" id="bouncePanel" hidden>
      <div class="ph">Bounce</div>
      <div class="pl">Length (bars)</div>
      <div class="seg" id="barSeg">${BARS.map(n=>`<button data-n="${n}">${n}</button>`).join("")}</div>
      <div class="pd" id="barInfo"></div>
      <div class="pl">Format</div>
      <div class="seg" id="fmtSeg"><button data-f="wav">WAV</button><button data-f="mp3">MP3 320k</button></div>
      <div class="pd" id="fmtInfo"></div>
      <button class="btn" id="bounceGo"></button>
    </div></span>
  <span class="pop"><button class="btn ghost iconly" id="kitBtn" title="More" aria-haspopup="true">${icon("more",1)}</button>
    <div class="panel menu" id="kitMenu" hidden>
      <div class="mi row">${icon("steps")}<span><b>Steps</b><small>Pattern length</small></span>
        <span class="stepper"><button id="stepDn" title="fewer steps">−</button><input id="stepN" type="number" title="${MINS} to ${MAXS} steps" min="${MINS}" max="${MAXS}"><button id="stepUp" title="more steps">+</button></span></div>
      <button class="mi" id="patClear">${icon("clear")}<span><b>Clear pattern</b><small>All steps; samples and knobs stay</small></span></button>
      <div class="sep"></div>
      <button class="mi" id="kitSave">${icon("pkgOut")}<span><b>Export kit</b><small>Samples + pattern as one .zip</small></span></button>
      <button class="mi" id="kitLoad">${icon("pkgIn")}<span><b>Import kit…</b><small>Load a kit .zip</small></span></button>
    </div></span>
  <input type="file" id="kitFile" accept=".zip" hidden></span>`);

function openPanel(id){ for(const p of $$(".outx .panel")) p.hidden=p.id!==id||!p.hidden; if(id==="bouncePanel") showBars(); }
// a panel stays open while something in it is working
function closePanels(){ for(const p of $$(".outx .panel")) if(!p.querySelector(".spin")) p.hidden=true; }
function showBars(){
  for(const b of $$("#barSeg button")) b.classList.toggle("on",+b.dataset.n===bounceBars);
  const secs=bounceBars*barSecs();
  $("#barInfo").textContent=`${bounceBars} bar${bounceBars>1?"s":""} · ${secs.toFixed(1)} s at ${bpmLabel()} BPM`;
  for(const b of $$("#fmtSeg button")) b.classList.toggle("on",b.dataset.f===bounceFmt);
  const total=bounceSecs(bounceBars), bytes=bounceFmt==="mp3"?total*320000/8:total*44100*4+44;
  const size=bytes<1e6?`${Math.max(1,Math.round(bytes/1e3))} KB`:`${(bytes/1e6).toFixed(1)} MB`;
  $("#fmtInfo").textContent=(bounceFmt==="mp3"?"320 kbps CBR, stereo":"16-bit, 44.1 kHz, stereo")+` · ≈ ${size}`;
  if(!$("#bounceGo").disabled) $("#bounceGo").innerHTML=`${icon("save")}Save ${bounceFmt.toUpperCase()}`;
}
$("#fmtSeg").onclick=e=>{ const f=e.target.dataset.f; if(!f) return; bounceFmt=f;
  try{ localStorage.setItem("glean.bounceFmt",f); }catch(_){} showBars(); };
// pattern length; steps beyond it are kept, so shortening and lengthening again loses nothing
function setSteps(n){
  n=Math.max(MINS,Math.min(MAXS,Math.round(+n)||16)); NS=n;
  if(curStep>=NS) curStep=0;
  $("#stepN").value=n; $("#stepDn").disabled=n<=MINS; $("#stepUp").disabled=n>=MAXS;
  buildGrid();
}
$("#stepDn").onclick=()=>setSteps(NS-1);
$("#stepUp").onclick=()=>setSteps(NS+1);
$("#stepN").onchange=e=>setSteps(e.target.value);
$("#stepN").onkeydown=e=>{ if(e.key==="Enter") setSteps(e.target.value); };
setSteps(NS);
$("#bounceBtn").onclick=e=>{ e.stopPropagation(); openPanel("bouncePanel"); };
$("#kitBtn").onclick=e=>{ e.stopPropagation(); openPanel("kitMenu"); };
for(const p of $$(".outx .panel")) p.onclick=e=>e.stopPropagation();
document.addEventListener("click",closePanels);
document.addEventListener("keydown",e=>{ if(e.key==="Escape") closePanels(); });
$("#bpm").addEventListener("input",()=>{ if(!$("#bouncePanel").hidden) showBars(); });
$("#barSeg").onclick=e=>{ const n=+e.target.dataset.n; if(!n) return; bounceBars=n;
  try{ localStorage.setItem("glean.bounceBars",n); }catch(_){} showBars(); };

// fn returns a message string when there is nothing to do; the panel closes when it succeeds
const act=(btn,label,fn)=>async()=>{ const msg=await busy(btn,label,fn);
  if(typeof msg==="string") flash(btn,msg); else closePanels(); };
$("#bounceGo").onclick=act($("#bounceGo"),"Bouncing…",bounce);
$("#kitSave").onclick=act($("#kitSave"),"Zipping…",exportKit);
$("#patClear").onclick=e=>{ const b=e.currentTarget; twice(b,"Click again to clear all steps",()=>{ clearPattern(); closePanels(); }); };
$("#kitLoad").onclick=()=>$("#kitFile").click();
$("#kitFile").onchange=e=>{ const f=e.target.files[0]; e.target.value=""; if(!f) return;
  act($("#kitLoad"),"Loading…",()=>importKit(f))(); };

restoreSession();                              // last script: everything it needs is defined
