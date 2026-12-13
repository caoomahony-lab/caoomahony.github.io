import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { ARTISTS, FEATURES, PACK, compareWorks, compareGroups, compareGrid, asScore,
  audioWork, bestMatches, museSketches, readPack } from "../src/similarity/artist-comparison.js";
import { compareScoreDistributionSummaries as compareOriginal } from "../src/similarity/score-comparison.js";
import { parseMidiFile } from "../src/music/midi.js";
import { playbackNotes, ArtistPreview } from "../src/playback/artist-preview.js";
import { ArtistLab, currentArtistWork } from "../src/app/artist-lab.js";
import { LiteDOMParser } from "../src/music/xml-lite.js";
import { prepareLocalScoreFile } from "../src/music/score-io.js";

const scores = JSON.parse(readFileSync("public/artists/scores.json")).records;
const sketches = museSketches();
const groups = ARTISTS.map(name=>name==="Muse" ? sketches : scores.filter(w=>w.artist===name));
const read = r=>Buffer.from(readFileSync("public/artists/asap/"+r.git+".b64","utf8"),"base64");
const near = (a,b) => assert.ok(Math.abs(a-b)<1e-10, a+" != "+b);

test("22 pinned piano scores, complete distributions and playable matching MIDI",()=>{
  assert.deepEqual(groups.map(g=>g.length),[0,6,4,6,3,6]);
  assert.equal(new Set(scores.map(r=>r.sourceId)).size,22);
  for (const r of scores) {
    const data = read(r);
    assert.equal("sha256:"+createHash("sha256").update(data).digest("hex"),r.sourceId);
    assert.equal(createHash("sha1").update("blob "+data.length+"\0").update(data).digest("hex"),r.git);
    const {eventsV1,durationSeconds} = parseMidiFile(data);
    near(durationSeconds,r.durationSeconds);
    assert.equal(eventsV1.length,r.counts.notes);
    assert.equal(playbackNotes(eventsV1).length,r.counts.soundingNotes);
    assert.equal(asScore(r.title,r).sourceId,r.sourceId);
    for (const feature in FEATURES) near(compareWorks(r,r,feature).distance,0);
  }
});
test("all classical work pairs match the existing six score metrics in both directions",()=>{
  for (const a of scores) for (const b of scores) for (const feature in FEATURES) {
    const direct = compareWorks(a,b,feature);
    near(direct.distance,compareOriginal(a,b,{rankBy:feature}).distance);
    near(direct.distance,compareWorks(b,a,feature).distance);
    assert.ok(direct.distance>=0 && direct.distance<=1);
  }
});
test("one semitone, original versus aligned and inverse shift",()=>{
  const a = scores[0], p = a.distributions.pitchContent;
  const b = {distributions:{pitchContent:[p.at(-1),...p.slice(0,-1)]}};
  near(compareWorks(a,b,"pitchContent").distance,0);
  assert.equal(compareWorks(a,b,"pitchContent").shift,-1);
  assert.equal(compareWorks(b,a,"pitchContent").shift,1);
  assert.ok(compareWorks(a,b,"pitchContent",false).distance > .01);
});
test("sketch missing evidence doesn't contribute to the mean or nearest match",()=>{
  const a = scores[0], b = scores[1];
  for (const s of sketches) {
    assert.ok(compareWorks(a,s,"verticalIntervals"));
    assert.ok(compareWorks(a,s,"pitchContent"));
    for (const k of ["bass","upperIntervals","attackRhythm","harmonicRhythm"]) assert.equal(compareWorks(a,s,k),null);
  }
  const mixed = compareGroups([a],[...sketches,b],"bass");
  assert.equal(mixed.total,4);
  assert.equal(mixed.pairs.length,1);
  near(mixed.distance,compareWorks(a,b,"bass").distance);
  assert.deepEqual(bestMatches([null,null]),[]);
});
test("all works averages distances per supported pair, no length weighting or cherry picking",()=>{
  for (const key in FEATURES) {
    const grid = compareGrid(groups,key);
    assert.ok(grid[0].every(x=>x===null));
    const cell = grid[1][2];
    assert.equal(cell.pairs.length,24);
    near(cell.distance,grid[2][1].distance);
    near(cell.distance,groups[1].flatMap(a=>groups[2].map(b=>compareOriginal(a,b,{rankBy:key}).distance)).reduce((n,v)=>n+v,0)/24);
    assert.ok(cell.pairs[0].distance < cell.distance);
  }
  assert.deepEqual(bestMatches([null,{distance:.1},{distance:.1},{distance:.8}]).map(x=>x.index),[1,2]);
});
test("audio counts octave doubles once per frame, handles incomplete bass and rejects silence",()=>{
  const a=audioWork("local",{frames:[{pitchClasses:[0,4,7,0],span:2},{pitchClasses:[0],span:1}]});
  near(a.distributions.pitchContent[0],3/7);
  assert.equal(a.distributions.bass,null);
  assert.equal(a.distributions.upperIntervals,undefined);
  near(a.distributions.verticalIntervals[2],1/3);
  const b=audioWork("low",{frames:[{pitchClasses:[0],span:1,bassPc:0}]});
  assert.equal(b.distributions.verticalIntervals,null);
  near(b.distributions.bass[0],1);
  assert.throws(()=>audioWork("silence",{frames:[]}));
});
test("private packs preserve score data and drop supplied external resources",()=>{
  const r=scores[0], w=asScore("My piece",r,playbackNotes(parseMidiFile(read(r)).eventsV1));
  const p=readPack({format:PACK,works:[{...w,file:"other",git:"ignored"}]});
  assert.deepEqual(p,[w]);
  for (const changes of [{notes:[[0,-1,60]]},{notes:[[0,1,200]]},{kind:"audio"},{distributions:{}},{version:"old"}])
    assert.throws(()=>readPack({format:PACK,works:[{...w,...changes}]}));
  assert.throws(()=>readPack({format:"unrelated",works:[w]}));
});
test("current visualizer score can be added without assigning audio to matching scores",()=>{
  const r=scores[0],events=parseMidiFile(read(r)).eventsV1;
  const app={scoreExplorer:{current:{scoreDescriptor:r,title:r.title},audioTitle:"audio"},sourceEvidence:{sourceId:r.sourceId,events},visualizer:{currentTrack:{local:true},currentLocalFile:{}}};
  const piece=currentArtistWork(app);
  assert.equal(piece.file,null);
  assert.equal(piece.notes.length,r.counts.soundingNotes);
});
test("artist selections stay independent and imported Muse songs replace sketches in All works",()=>{
  const app=Object.assign(Object.create(ArtistLab.prototype),{personal:ARTISTS.map(()=>[]),works:groups,selected:ARTISTS.map(()=>""),pair:[1,2],refresh(){},renderChoices(){}});
  app.install(4,[scores[0],scores[1],scores[0]]);
  assert.equal(app.group(4).length,2);
  assert.equal(app.group(1).length,1);
  app.selected[4]=sketches[1].sourceId;
  assert.equal(app.group(4)[0],sketches[1]);
  app.install(0,[scores[2]]);
  assert.equal(app.group(0)[0],scores[2]);
});
test("worker imports a score from disk, no network required",async()=>{
  const file=new File([read(scores[10])],"test.mid",{type:"audio/midi"});
  const expected=await prepareLocalScoreFile(file,LiteDOMParser);
  let message;
  const old=globalThis.self;
  try {
    globalThis.self={postMessage:data=>{message=data;}};
    await import("../src/similarity/artist-import-worker.js");
    await self.onmessage({data:file});
    assert.equal(message.error,undefined);
    assert.deepEqual(message.work.distributions,scores[10].distributions);
    assert.equal(message.work.notes.length,expected.parsed.eventsV1.filter(n=>n.durationSec>0).length);
    await self.onmessage({data:new File(["bad"],"empty.mid")});
    assert.ok(message.error);
  } finally { globalThis.self=old; }
});
test("switching away before audio resumes cancels a pending preview",async()=>{
  const previous=globalThis.AudioContext;
  let finish, closed=0;
  globalThis.AudioContext=class {
    resume(){ return new Promise(resolve=>{finish=resolve;}); }
    async close(){closed++;}
  };
  try {
    const player=new ArtistPreview(()=>{});
    const task=player.toggle(sketches[0]);
    player.stop(); finish(); await task;
    assert.equal(closed,1);
    assert.equal(player.playing,null);
  } finally {globalThis.AudioContext=previous;}
});
