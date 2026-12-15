import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {renderScoreWav,playableNotes,synthesize} from "../src/playback/score-sound.js";
import {PracticeControls, Passage, attackTimes,stepTime,timeLabel} from "../src/playback/practice.js";
import {HolographicHarmonyApp} from "../src/app/app.js";
import {LiteDOMParser} from "../src/music/xml-lite.js";
import {ScoreComparisonPanel} from "../src/app/score-comparison-panel.js";
import {processScoreComparisonRequest} from "../src/similarity/score-comparison-service.js";
import {parseMidiFile} from "../src/music/midi.js";
import {rankChordCandidates} from "../src/theory/chords.js";
import {openPianoScore} from "../src/playback/score-library.js";

const note=(onset,duration,midi=69,extra={})=>({onset,duration,midi,...extra});
const pcm=wav=>new Int16Array(wav,44);
const scores=JSON.parse(readFileSync("public/artists/scores.json")).records;
const bytes=r=>Buffer.from(readFileSync("public/artists/asap/"+r.git+".b64","utf8"),"base64");

test("synthesis preserves score time, silence, pitch, duration and sample bounds",()=>{
  const wav=renderScoreWav([note(.25,.5)],1);
  const samples=pcm(wav);
  assert.equal(samples.length,24000);
  assert.equal(new DataView(wav).getUint32(24,true),24000);
  assert.equal(new DataView(wav).getUint32(40,true),48000);
  assert.equal(Buffer.from(wav).subarray(0,4).toString(),"RIFF");
  assert.ok(samples.slice(0,6000).every(v=>v===0));
  assert.ok(samples.slice(20600).every(v=>v===0));
  const volume=hz=>{
    let re=0,im=0;
    for(let i=7200;i<16800;i++){
      const phase=i*hz*Math.PI*2/24000;
      re+=samples[i]*Math.cos(phase); im+=samples[i]*Math.sin(phase);
    }
    return Math.hypot(re,im);
  };
  assert.ok(volume(440)>volume(441)*1.15 && volume(440)>volume(439)*1.15);
  assert.ok(volume(440)>volume(880)*1.5);
  const chord=pcm(renderScoreWav(Array.from({length:32},()=>note(0,.1)),.1));
  assert.ok(chord.every(x=>Math.abs(x)<=31128));
  assert.throws(()=>renderScoreWav([],0));
  assert.throws(()=>renderScoreWav([note(0,3601)],3601));
});

test("sustains continue without a new attack across ties and render blocks",()=>{
  const chain=[note(0,4,60,{tieStart:true}),note(4,1,60,{tieStop:true})];
  assert.deepEqual(renderScoreWav(chain,5),renderScoreWav([note(0,5,60)],5));
  assert.equal(playableNotes([...chain.slice(0,1),{...chain[1],voice:"2"}]).length,2);
  assert.equal(playableNotes([...chain.slice(0,1),{...chain[1],onset:4.1}]).length,2);
  assert.equal(playableNotes([note(1,0),{...note(1,2),isRest:true}]).length,0);
});

test("MIDI velocity changes level and steps skip ties, grace notes and octave doublings",()=>{
  const peak=velocity=>Math.max(...pcm(renderScoreWav([note(0,.3,60,{velocity})],.3)));
  assert.ok(peak(100)>peak(40));
  const grid=attackTimes([note(.2,.1),note(.2,.1,81),note(.3,0),note(.4,.1,69,{tieStop:true}),note(1.6,.5)]);
  assert.deepEqual(grid,[.2,1.6]);
  assert.equal(stepTime(grid,.2,1,3),1.6);
  assert.equal(stepTime(grid,1.60001,-1,3),.2);
  assert.equal(stepTime(grid,.2,-1,3),0);
  assert.equal(stepTime(grid,1.6,1,3),3);
  assert.equal(timeLabel(59.999),"1:00.00");
});

test("A/B marks follow the media clock and manual seeking outside pauses looping",()=>{
  const loop=new Passage();
  loop.start(1.4);
  assert.equal(loop.finish(.5),false);
  assert.equal(loop.finish(1.6),false);
  assert.equal(loop.finish(3),true);
  const app={currentTrack:{},audio:{paused:false},scoreTime:()=>3.05,seekTo:t=>{app.at=t;}};
  const player={app,loop,sync(){}};
  assert.equal(PracticeControls.prototype.wrap.call(player),true);
  assert.equal(app.at,1.4);
  PracticeControls.prototype.onSeek.call(player,2);assert.equal(loop.active,true);
  PracticeControls.prototype.onSeek.call(player,4);assert.equal(loop.active,false);
  assert.equal(PracticeControls.prototype.wrap.call(player),false);
  loop.clear();assert.equal(loop.finish(2),true);assert.equal(loop.a,0);
});

test("a new load aborts the previous synthesizer and ignores stale data",async()=>{
  let closed=0;
  const mock={postMessage(){},terminate(){closed++;}};
  const controller=new AbortController();
  const promise=synthesize([note(0,1)],1,controller.signal,()=>mock);
  controller.abort(); await assert.rejects(promise,{name:"AbortError"});assert.equal(closed,1);
  const current=await synthesize([note(0,1)],1,null,()=>({
    postMessage({notes,duration}){this.onmessage({data:{wav:renderScoreWav(notes,duration)}});},
    terminate(){closed++;}
  }));
  assert.equal(current.type,"audio/wav");assert.equal(current.size,48044);assert.equal(closed,2);
});

test("MusicXML and MIDI enable full-length native playback from a local URL",async()=>{
  const oldWorker=globalThis.Worker,oldDOM=globalThis.DOMParser;
  globalThis.DOMParser=LiteDOMParser;
  globalThis.Worker=class {
    postMessage({notes,duration}) { this.onmessage({data:{wav:renderScoreWav(notes,duration)}}); }
    terminate(){}
  };
  try{
    for(const f of [new File([readFileSync("public/tracks/demo.musicxml")],"demo.musicxml"),
        new File([bytes(scores[10])],"Bach.mid")]){
      const app={generation:0,root:{dispatchEvent(){}},beginLoad(){return ++this.generation;},
        releaseLocalObjectUrl(){},ensureLocalOption(){},setScoreExport(){},renderAt(){},commitLoadSession(){},
        publishScoreFingerprint(){},audio:{load(){}},status:{},sourceNote:{},modeBadge:{},playButton:{}};
      assert.equal(await HolographicHarmonyApp.prototype.loadLocalScore.call(app,f),true);
      assert.equal(app.playButton.disabled,false);
      assert.equal(app.audio.src,app.currentTrack.audio);
      const stream=await fetch(app.audio.src);
      assert.equal((await stream.arrayBuffer()).byteLength,44+Math.ceil(app.duration*24000)*2);
      URL.revokeObjectURL(app.audio.src);
    }
  } finally {globalThis.Worker=oldWorker;globalThis.DOMParser=oldDOM;}
});

test("built-in selection cannot override a newer pick while score bytes arrive",async()=>{
  const prior=globalThis.fetch, r=scores[0];
  let finish;
  globalThis.fetch=()=>new Promise(resolve=>{finish=resolve;});
  try {
    const app={pianoScores:new Map([["test",r]]),generation:0,beginLoad(){return ++this.generation;},
      loadLocalScore(){assert.fail("stale selection played");}};
    const pending=openPianoScore(app,"test"); app.generation++;
    finish(new Response(bytes(r).toString("base64"))); await pending;
  } finally {globalThis.fetch=prior;}
});

test("a longer score retains comparison data and can expand without changing its source",async()=>{
  const work=scores[6], {eventsV1}=parseMidiFile(bytes(work));
  const panel={root:{},sourceGeneration:1,status:{},renderCurrent(){},renderComparisons(){},
    request:(type,input)=>processScoreComparisonRequest({type,...input})};
  await ScoreComparisonPanel.prototype.accept.call(panel,{title:work.title,events:eventsV1,sourceId:work.sourceId,sourceFormat:"midi"});
  assert.ok(panel.analysis.deferred);
  const descriptor=panel.current.scoreDescriptor;
  await ScoreComparisonPanel.prototype.accept.call(panel,{...panel.analysis.deferred,full:true});
  assert.equal(panel.analysis.hir.source.id,work.sourceId);
  assert.deepEqual(panel.current.scoreDescriptor,descriptor);
});

test("pruned chord candidates include the entire first-place cohort",()=>{
  for(let mask=1;mask<4096;mask+=37) {
    const pcs=Array.from({length:12},(_,i)=>i).filter(i=>(1<<i)&mask);
    const full=rankChordCandidates(pcs,{bassPc:pcs[0],limit:252});
    assert.deepEqual(rankChordCandidates(pcs,{bassPc:pcs[0],limit:1,keepBestTies:true}),
      full.filter(x=>Math.abs(x.support-full[0].support)<=1e-12));
  }
});
