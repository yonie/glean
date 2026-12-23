"use strict";
/* What Glean remembers between visits, in this browser only (IndexedDB "glean"):
   - session: the current beat (same data as kit.json) plus the bytes of its samples, so a
     refresh or a closed tab loses nothing.
   - library: the feature vector of every scanned sample per picked folder, so opening a
     known folder only analyzes files that are new or changed.
   If storage does not work, the bar above the grid says so (see noSave). */

let dbOpen=null;
function db(){ return dbOpen||(dbOpen=new Promise((ok,bad)=>{ const r=indexedDB.open("glean",1);
  r.onupgradeneeded=()=>{ r.result.createObjectStore("session"); r.result.createObjectStore("library"); };
  r.onsuccess=()=>ok(r.result); r.onerror=()=>bad(r.error); })); }
async function dbGet(store,key){ const d=await db(); return new Promise((ok,bad)=>{
  const r=d.transaction(store).objectStore(store).get(key); r.onsuccess=()=>ok(r.result); r.onerror=()=>bad(r.error); }); }
async function dbPut(store,puts){ const d=await db(); return new Promise((ok,bad)=>{   // puts: [[key,value]], all or nothing
  const tx=d.transaction(store,"readwrite"), s=tx.objectStore(store); for(const [k,v] of puts) s.put(v,k);
  if(tx.commit) tx.commit();
  tx.oncomplete=()=>ok(); tx.onerror=tx.onabort=()=>bad(tx.error); }); }
function noSave(what,e){ console.error(what,e); const el=$("#saveState"); if(!el) return;
  el.textContent="⚠ "+what; el.title=(e&&e.message)||String(e||""); }

/* ---------- session: autosave + restore ---------- */
let restored=false, saveTimer=0, saving=false, lastSave=-1e9;  // nothing is written until the old session has been read
const savedItem=new Array(NT).fill(null);       // which sample is already stored per track
// A single change is written at once, a stream of them (turning a knob) every 300 ms: a page
// that is closing gives no time to catch up.
function dirty(){ if(!restored||saveTimer) return;
  saveTimer=setTimeout(saveSession,Math.max(0,300-(performance.now()-lastSave))); }
async function saveSession(){
  clearTimeout(saveTimer); saveTimer=0;
  if(saving){ dirty(); return; }
  saving=true; lastSave=performance.now();
  try{
    const now=tracks.map(tr=>tr.item), kit=kitState(), puts=[];
    now.forEach((it,t)=>{ kit.tracks[t].sample=it?"sample"+t:null; });
    const state={kit,master:+$("#master").value,activeTrack,view};
    for(let t=0;t<NT;t++) if(now[t]&&now[t]!==savedItem[t])
      puts.push(["sample"+t,{name:now[t].name,path:now[t].path,data:await now[t].file.arrayBuffer()}]);
    await dbPut("session",[["state",state],...puts]);
    now.forEach((it,t)=>{ savedItem[t]=it; }); $("#saveState").textContent="";
  }catch(e){ noSave("beat is not being saved",e); }
  finally{ saving=false; }
}
async function restoreSession(){
  try{
    const s=await dbGet("session","state");
    if(s){
      const smp=[]; for(let t=0;t<NT;t++) if(s.kit.tracks[t].sample) smp[t]=await dbGet("session","sample"+t);
      activeTrack=s.activeTrack;
      const bad=await applyKit(s.kit,(k,t)=>smp[t]);
      $("#master").value=s.master; master().gain.value=s.master/100;
      tracks.forEach((tr,t)=>{ savedItem[t]=tr.item; });
      if(s.view==="seq") setView("seq");
      if(bad.length) noSave(`could not restore the sample of track ${bad.join(", ")}`);
    }
    restored=true;
  }catch(e){ noSave("beat is not being saved",e); }
}
// leaving the page: write what the timer was still holding back
addEventListener("pagehide",()=>{ if(saveTimer) saveSession(); });
document.addEventListener("visibilitychange",()=>{ if(document.hidden&&saveTimer) saveSession(); });

/* ---------- library: remembered analysis ---------- */
// Raise when featuresFromBuffer (dsp.js) changes, so old vectors are not mixed with new ones.
// The sample rate is part of the key because audio is decoded at the output device's rate.
const LIB_VERSION=1;
const libKey=list=>`${LIB_VERSION}|${ac().sampleRate}|${list[0].path.split("/")[0]}`;
async function loadLibrary(list){               // -> {feats: Map(path -> [size, mtime, vector]), model} or null
  if(!list.length) return null;
  try{ return await dbGet("library",libKey(list))||null; }
  catch(e){ noSave("scan is not remembered",e); return null; } }
async function saveLibrary(){
  if(!items.length) return;
  const feats=new Map(); for(const it of items) if(feat.has(it.path)) feats.set(it.path,[it.file.size,it.file.lastModified,feat.get(it.path)]);
  try{ await dbPut("library",[[libKey(items),{feats,model:pcaModel}]]); }
  catch(e){ noSave("scan is not remembered",e); }
}
