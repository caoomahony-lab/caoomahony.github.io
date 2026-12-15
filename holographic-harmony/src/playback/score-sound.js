// The media element owns the clock. Create a local seekable PCM track once per
// score, so seeking into a sustained chord never replays the attack.
export function playableNotes(notes) {
  const ties = new Map(), out = [];
  for (const n of [...notes].sort((a,b) => a.onset-b.onset)) {
    if (n.isRest || !(n.duration>0) || !Number.isFinite(n.onset+n.duration) || n.onset<0 ||
        !Number.isInteger(n.midi) || n.midi<0 || n.midi>127) continue;
    const key = JSON.stringify([n.partId ?? n.partIndex,n.staff,n.voice,n.midi]);
    const prior = ties.get(key);
    let tone;
    if (n.tieStop && prior && Math.abs(prior.end-n.onset)<=1e-5) {
      tone = prior;
      tone.end = n.onset+n.duration;
    } else {
      tone = {onset:n.onset, end:n.onset+n.duration, midi:n.midi,
        velocity:Number.isFinite(n.velocity) ? Math.max(1,Math.min(n.velocity,127)) : 78};
      out.push(tone);
    }
    if (n.tieStart) ties.set(key,tone);
    else ties.delete(key);
  }
  return out;
}

const RATE=24000, SIZE=4096, MASK=SIZE-1;
const sine=Float32Array.from({length:SIZE},(_,i)=>Math.sin(i*2*Math.PI/SIZE));
function header(view,length) {
  const write=(i,s)=>Array.from(s,(c,k)=>view.setUint8(i+k,c.charCodeAt(0)));
  const word=(i,v)=>view.setUint16(i,v,true), dword=(i,v)=>view.setUint32(i,v,true);
  write(0,"RIFF"); dword(4,36+length*2); write(8,"WAVEfmt "); dword(16,16);
  word(20,1); word(22,1); dword(24,RATE); dword(28,RATE*2); word(32,2); word(34,16);
  write(36,"data"); dword(40,length*2);
}

// A short hammer attack, independently fading partials and a soft release.
// Render bounded blocks instead of allocating a second full floating-point mix.
export function renderScoreWav(notes, duration) {
  if (!Number.isFinite(duration) || duration<=0 || duration>3600)
    throw new RangeError("Synthesized playback supports scores up to one hour.");
  const voices=playableNotes(notes);
  if (!voices.length) throw new Error("No timed pitches to synthesize.");
  if (voices.reduce((s,n)=>s+n.end-n.onset,0)>21600) throw new RangeError("Score exceeds the synthesis limit.");
  const length=Math.ceil(duration*RATE);
  const bytes=new ArrayBuffer(44+length*2), view=new DataView(bytes);
  header(view,length);
  const mix=new Float32Array(RATE*4);
  let cursor=0;
  for(let base=0;base<length;base+=mix.length) {
    const end=Math.min(length,base+mix.length);
    mix.fill(0);
    while(cursor<voices.length && voices[cursor].end*RATE+RATE*.09<base) cursor++;
    for (let k=cursor;k<voices.length;k++) {
      const n=voices[k], start=Math.round(n.onset*RATE);
      if (start>=end) break;
      const off=Math.round(n.end*RATE), stop=Math.min(off+Math.round(RATE*.09),length);
      const from=Math.max(start,base), until=Math.min(stop,end);
      if (from>=until) continue;
      const hz=440*2**((n.midi-69)/12), step=hz*SIZE/RATE;
      const level=.162*(n.velocity/90)**.8 * Math.min(1.2,(440/hz)**.14);
      const decay=(.57+hz/1200)/RATE, fall=Math.exp(-decay), brightFall=Math.exp(-3.1/RATE);
      let sustain=Math.exp(-(from-start)*decay), bright=Math.exp(-(from-start)*3.1/RATE);
      const attack=RATE*.005;
      for(let i=from;i<until;i++) {
        const age=i-start, pos=step*age;
        const release=i<off?1:(stop-i)/(stop-off);
        const wave=sine[pos&MASK]+(hz<5400?(.21+.2*bright)*sine[(pos*2.0006)&MASK]:0)
          +(hz<3600?(.08+.19*bright)*sine[(pos*3.002)&MASK]:0)
          +(hz<2150 ? .10*bright*sine[(pos*5.01)&MASK]:0);
        mix[i-base]+=level*Math.min(1,age/attack)*release*release*(.09+.91*sustain)*wave;
        sustain*=fall; bright*=brightFall;
      }
    }
    for(let i=base;i<end;i++) {
      const v=mix[i-base]*Math.min(1,(length-i)/(RATE*.008));
      view.setInt16(44+i*2,Math.round(31128*v/Math.sqrt(1+v*v)),true);
    }
  }
  return bytes;
}

export function synthesize(notes, duration, signal, makeWorker=()=>new Worker(
  new URL("./score-sound-worker.js",import.meta.url),{type:"module"})) {
  return new Promise((resolve,reject)=>{
    if(signal?.aborted) return reject(signal.reason);
    const worker=makeWorker();
    const finish=(error,bytes)=>{
      clearTimeout(timer);
      signal?.removeEventListener("abort",cancel);
      worker.terminate();
      if(error) reject(error);
      else resolve(new Blob([bytes],{type:"audio/wav"}));
    };
    const timer=setTimeout(()=>finish(new Error("Audio rendering timed out.")),90000);
    const cancel=()=>finish(signal.reason);
    signal?.addEventListener("abort",cancel,{once:true});
    worker.onerror=e=>finish(new Error(e.message || "Could not start audio rendering."));
    worker.onmessage=({data})=>finish(data.error?new Error(data.error):null,data.wav);
    try { worker.postMessage({notes,duration}); } catch(e) { finish(e); }
  });
}
