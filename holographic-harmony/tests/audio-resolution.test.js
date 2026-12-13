import { test } from "node:test";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { analyzePcmChroma } from "../src/music/local-audio.js";
import { inferAudioHarmonySegments } from "../src/inference/audio-harmony.js";
import { compressAnalysis } from "../src/app/harmonic-analysis-card.js";

const sampleRate = 11025;
function synth(pitches, interval) {
  const length = Math.round(sampleRate * interval);
  const pcm = new Float32Array(length * pitches.length);
  pitches.forEach((midi, j) => {
    for (let i=0; i<length; i++) {
      const t = i / sampleRate;
      const phase = 2 * Math.PI * t * 440 * 2 ** ((midi - 69)/12);
      const gain = Math.min(1, i / 90, (length - i) / 120);
      pcm[j*length + i] = .35 * gain * (Math.sin(phase) + .08 * Math.sin(2 * phase));
    }
  });
  return pcm;
}

test("multi-resolution follows quick upper notes and low notes without overshooting the clip", () => {
  for (const octave of [0,-24]) {
    const notes = [76,70,74,71,79,73,77,72].map(n => n + octave);
    const pcm = synth(notes,.28);
    const result = analyzePcmChroma(pcm,sampleRate);
    assert.equal(result.windowSize,4096);
    assert.equal(result.attackWindowSize,1024);
    assert.ok(result.hopSeconds<.1);
    const frames = result.frames;
    for (const [i,n] of notes.entries()) {
      const middle = (i+.5)*pcm.length/notes.length/sampleRate;
      const frame = frames.find(f => f.time<=middle && f.time+f.span>middle);
      assert.ok(frame.pitchClasses.includes(n%12), 'missing MIDI '+n);
    }
    for(const event of [...result.events,...result.registeredNoteEvents]){
      assert.ok(event.onset+event.duration<=result.durationSeconds+1e-8);
    }
    const timeline = inferAudioHarmonySegments(frames, result.hopSeconds);
    assert.ok(Math.abs(timeline.segments.at(-1).end-result.durationSeconds)<1e-8);
  }
});
test("analysis respects bounded frame counts and explicit single-window requests",()=>{
  const samples = synth([48,50,53,55],1);
  const bounded = analyzePcmChroma(samples,sampleRate,{maxFrames:60});
  assert.ok(bounded.frames.length<=60);
  const original = analyzePcmChroma(samples,sampleRate,{windowSize:4096});
  assert.equal(original.hopSamples,3072);
  assert.equal(original.attackWindowSize,4096);
});
test("compressed analysis restores all compact JSON values and Unicode labels",async()=>{
  const obj={source:{id:'test'},events:Array.from({length:4000},(_,i)=>({i,pitch:'F♯',label:'A → {C + G}'})),optional:undefined,version:'v2'};
  const blob=await compressAnalysis(obj);
  const round=gunzipSync(new Uint8Array(await blob.arrayBuffer())).toString('utf8');
  assert.equal(round,JSON.stringify(obj));
});
