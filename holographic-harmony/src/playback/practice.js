import { ONSET_EPSILON } from "../theory/admissions.js";

export function attackTimes(notes) {
  const result=[];
  for(const {onset,isRest,tieStop,duration} of notes) {
    if(isRest || tieStop || !(duration>0) || !Number.isFinite(onset) || onset<0) continue;
    if(!result.length || onset-result.at(-1)>ONSET_EPSILON) result.push(onset);
  }
  return result;
}

export function stepTime(times,t,direction,end) {
  // Stay on the original score grid even when the media clock rounds to a sample.
  let lo=0,hi=times.length;
  const cut=t+(direction>0 ? .0001 : -.0001);
  while(lo<hi) {
    const mid=(lo+hi)>>>1;
    if(times[mid]<=cut) lo=mid+1;
    else hi=mid;
  }
  return direction>0 ? times[lo]??end : times[lo-1]??0;
}
export const timeLabel=seconds=>{
  const cs=Math.max(0,Math.round(seconds*100));
  return Math.floor(cs/6000)+":"+String(Math.floor(cs/100)%60).padStart(2,"0")+"."+String(cs%100).padStart(2,"0");
};

export class Passage {
  constructor() { this.clear(); }
  clear() { this.a=null; this.b=null; this.active=false; }
  start(t) { this.a=t; this.b=null; this.active=false; }
  finish(t) {
    if(t-(this.a??0)<.25) return false;
    this.a??=0; this.b=t; this.active=true;
    return true;
  }
  contains(t) { return this.a!=null && this.b!=null && t>=this.a && t<this.b; }
}

function make(tag,cls,label) {
  const node=document.createElement(tag);
  node.className=cls;
  if(label) node.textContent=label;
  return node;
}

export class PracticeControls {
  constructor(app,transport) {
    this.app=app;
    this.loop=new Passage();
    this.times=[];
    const button=(label,title,fn,cls="")=>{
      const b=make("button",cls,label);
      b.type="button"; b.title=title;
      b.setAttribute("aria-label",title);
      b.onclick=fn;
      return b;
    };
    const row=make("div","player-main");
    this.speed=make("select","player-speed");
    this.speed.setAttribute("aria-label","Playback speed");
    for(const rate of [.5,.65,.75,.85,1,1.15,1.25,1.5]) {
      const o=make("option","",rate+"×"); o.value=String(rate); this.speed.append(o);
    }
    this.speed.value="1";
    this.speed.onchange=()=>this.applySpeed();
    this.restart=button("↺","Restart piece",()=>{
      this.loop.clear(); this.sync(); app.seekTo(0);
    },"player-restart");
    this.previous=button("│◀","Previous attack",()=>this.step(-1),"player-step");
    this.next=button("▶│","Next attack",()=>this.step(1),"player-step");
    app.seek.step="any";
    row.append(this.restart,this.previous,app.playButton,this.next,app.seek,app.timeEl,this.speed);
    const bar=make("div","player-tools");
    this.now=make("div","player-now");
    this.pitches=make("strong","player-pitches","—");
    this.kind=make("span","player-kind","Sounding");
    this.now.append(this.kind,this.pitches);
    const marks=make("div","loop-tools");
    this.a=button("Set A","Set loop start here",()=>{
      this.loop.start(this.position());this.sync();
    });
    this.b=button("Set B","Set loop end here",()=>{
      if(!this.loop.finish(this.position())) return this.sync("Set B at least 0.25 s after A.");
      this.sync();app.seekTo(this.loop.a);
    });
    this.toggle=button("Loop","Toggle passage loop",()=>{
      this.loop.active=!this.loop.active;
      if(this.loop.active && !this.loop.contains(this.position())) app.seekTo(this.loop.a);
      this.sync();
    },"player-loop");
    this.clear=button("Clear","Clear loop points",()=>{this.loop.clear();this.sync();});
    this.message=make("span","loop-message");
    this.message.setAttribute("role","status");
    marks.append(this.a,this.b,this.toggle,this.clear);
    bar.append(this.now,this.message,marks);
    transport.setAttribute("aria-label","Playback and passage study");
    transport.replaceChildren(row,bar);
    this.reset();
    app.audio.addEventListener("loadedmetadata",()=>this.applySpeed());
    app.audio.addEventListener("timeupdate",()=>this.wrap());
    this.keys=e=>{
      if(e.altKey||e.ctrlKey||e.metaKey||e.defaultPrevented||!app.currentTrack||
          !app.root.getClientRects().length||e.target?.closest?.('input,textarea,select,button,a,summary,[contenteditable],[role=button]')) return;
      const action={Space:app.playButton,ArrowLeft:this.previous,ArrowRight:this.next,
        BracketLeft:this.a,BracketRight:this.b,KeyL:this.toggle}[e.code];
      if(!action || action.disabled) return;
      e.preventDefault();
      if(!e.repeat || e.code.startsWith("Arrow")) action.click();
    };
    document.addEventListener("keydown",this.keys);
  }
  applySpeed() {
    this.app.audio.preservesPitch=true;
    this.app.audio.defaultPlaybackRate=this.app.audio.playbackRate=Number(this.speed.value);
  }
  position() { return this.app.audio.paused?Math.max(0,this.app.lastRenderTime):this.app.scoreTime(); }
  reset() {
    this.loop.clear();this.times=[];
    this.pitches.textContent="—";
    this.sync();
  }
  load(notes,loop) {
    this.times=attackTimes(notes);
    this.loop=Object.assign(new Passage(),loop);
    this.kind.textContent=this.app.audioHarmony?"Estimated":"Sounding";
    this.applySpeed();this.sync();
  }
  sync(text="") {
    const {a,b,active}=this.loop;
    this.previous.disabled=this.next.disabled=!this.times.length;
    this.a.disabled=this.b.disabled=this.restart.disabled=!this.app.currentTrack;
    this.toggle.disabled=b===null;
    this.clear.disabled=a===null;
    this.toggle.setAttribute("aria-pressed",String(active));
    this.message.textContent=text || (a===null?"":timeLabel(a)+" – "+(b===null?"…":timeLabel(b)));
  }
  step(direction) {
    const target=stepTime(this.times,this.position(),direction,this.app.duration);
    this.app.audio.pause();
    this.app.seekTo(target);
  }
  onSeek(t) {
    if(this.loop.active&&!this.loop.contains(t)){this.loop.active=false;this.sync();}
  }
  wrap() {
    const {app,loop}=this;
    if(!app.currentTrack||!loop.active||app.audio.paused||app.audio.seeking||app.scoreTime()<loop.b) return false;
    app.seekTo(loop.a);
    return true;
  }
  show(clock,t) {
    const notes=clock.notes.filter(n=>n.sounding).map(n=>n.label);
    const text=notes.join("  ·  ")||"—";
    if(this.pitches.textContent!==text) this.pitches.textContent=text;
    this.app.timeEl.textContent=timeLabel(t)+" / "+timeLabel(Math.round(this.app.duration)).slice(0,-3);
    this.app.seek.setAttribute("aria-valuetext",timeLabel(t));
  }
}
