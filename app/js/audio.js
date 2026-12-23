"use strict";
/* Audio engine: sample decode/cache, audition, and the per-track FX chain
   (filter → low/high EQ shelves → pan → gain) used by the sequencer. */

async function getBuffer(it){
  if(bufCache.has(it.path)) return bufCache.get(it.path);
  const ab=await it.file.arrayBuffer();
  const buf=await ac().decodeAudioData(ab.slice(0));
  bufCache.set(it.path,buf); return buf;
}
function analyze(it,buf){ if(feat.has(it.path)) return;
  try{ const v=featuresFromBuffer(buf); feat.set(it.path,v); atype.set(it.path,classifyAudio(v)); }catch(_){} }
let audAsked=0, audPlayed=0;
async function audition(it){
  const n=++audAsked; selected=it;
  $("#selname").innerHTML=`<b>${esc(it.name)}</b> &nbsp;·&nbsp; ${esc(it.segs.slice(0,-1).join(" / "))}`;
  let buf; try{ buf=await getBuffer(it); }catch(_){ return; }
  analyze(it,buf);
  if(n<audPlayed) return;                    // a slow file must not play over a newer choice
  audPlayed=n;
  if(auditionSrc){ try{auditionSrc.stop();}catch(_){} }
  const s=ac().createBufferSource(); s.buffer=buf; s.connect(master()); s.start(); auditionSrc=s;
  drawWave(buf);
}
function drawWave(buf){
  const cv=$("#wave"),dpr=devicePixelRatio||1,W=cv.width=cv.clientWidth*dpr,H=cv.height=cv.clientHeight*dpr;
  const g=cv.getContext("2d"); g.clearRect(0,0,W,H);
  const d=buf.getChannelData(0),step=Math.max(1,Math.floor(d.length/W));
  g.strokeStyle=colorFor(selected?audioType(selected):"OTHER"); g.beginPath();
  for(let x=0;x<W;x++){let mn=1,mx=-1;for(let i=0;i<step;i++){const v=d[x*step+i]||0;if(v<mn)mn=v;if(v>mx)mx=v;}
    g.moveTo(x,(1-(mx*.5+.5))*H);g.lineTo(x,(1-(mn*.5+.5))*H);} g.stroke();
}

// per-track Web Audio chain (built lazily, reused for every hit)
function ensureNodes(t){
  const tr=tracks[t]; if(tr.nodes) return tr.nodes;
  const c=ac();
  const filter=c.createBiquadFilter(); filter.type="lowpass";
  const low=c.createBiquadFilter(); low.type="lowshelf"; low.frequency.value=220;
  const high=c.createBiquadFilter(); high.type="highshelf"; high.frequency.value=4500;
  const pan=c.createStereoPanner(); const gain=c.createGain();
  filter.connect(low); low.connect(high); high.connect(pan); pan.connect(gain); gain.connect(master());
  tr.nodes={filter,low,high,pan,gain}; applyFX(t); return tr.nodes;
}
function applyFX(t){ const tr=tracks[t]; if(!tr.nodes) return; const f=tr.fx, n=tr.nodes;
  n.filter.frequency.value=f.cut; n.filter.Q.value=f.q; n.low.gain.value=f.low;
  n.high.gain.value=f.high; n.pan.pan.value=f.pan; n.gain.gain.value=f.mute?0:f.vol; }
function triggerTrack(t,when,accent){ const tr=tracks[t]; if(!tr.buffer||tr.fx.mute) return;
  const n=ensureNodes(t); const s=ac().createBufferSource(); s.buffer=tr.buffer;
  s.playbackRate.value=Math.pow(2,tr.fx.pitch/12); hit(ac(),s,n.filter,accent); s.start(when||0); }
// connect one hit to its track; an accented one goes through its own gain
function hit(c,src,to,accent){ if(!accent){ src.connect(to); return; }
  const g=c.createGain(); g.gain.value=ACCENT; src.connect(g); g.connect(to); }
async function assignToTrack(t,it){ const n=++tracks[t].load; let buf; try{ buf=await getBuffer(it); }catch(_){ return; }
  if(n!==tracks[t].load) return;             // something newer was put on this track meanwhile
  analyze(it,buf);
  tracks[t].item=it; tracks[t].buffer=buf; tracks[t].type=audioType(it); buildGrid(); }
// back to an empty track: no sample, no steps, knobs at their defaults
function clearTrack(t){ tracks[t].load++; tracks[t].fx=FXDEF(); applyFX(t); tracks[t].item=null; tracks[t].buffer=null; tracks[t].type=null;
  pattern[t].fill(false); accents[t].fill(false); buildGrid(); }
