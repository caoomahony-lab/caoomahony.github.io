import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseMusicXML } from '../src/music/musicxml.js';
import { LiteDOMParser } from '../src/music/xml-lite.js';
import { prepareLocalScoreFile } from '../src/music/score-io.js';
import { computePitchClassActivity } from '../src/theory/activity.js';
import { computeAdmissionHistory, compareAdmissionOrder, formatAdmissions } from '../src/theory/admissions.js';
import { NoteClockMemory, makeClockKey } from '../src/visualization/note-clock-state.js';
import { admissionView } from '../src/app/admission-view.js';
import { buildScoreHIR, parseScoreHIR, serializeScoreHIR } from '../src/model/harmonic-ir.js';

const xml = measures => `<score-partwise version="4.0"><part-list><score-part id="P"><part-name>Test</part-name></score-part></part-list><part id="P">${measures.map((m,i)=>`<measure number="${i+1}">${m}</measure>`).join('')}</part></score-partwise>`;
const note = (step='C',alter=0,staff=1,octave=4) =>
  `<note><pitch><step>${step}</step><alter>${alter}</alter><octave>${octave}</octave></pitch><duration>1</duration><staff>${staff}</staff></note>`;
const parse = (...measures) => parseMusicXML(xml(measures), LiteDOMParser);
const attack = (pitchClass,onset,duration=.3) => ({pitchClass,onset,duration});
const key = makeClockKey(11,'lydian');
const shadow = [0,2,4,7,9];

test('simultaneous admissions stay together in all 12 transpositions', () => {
  for (let n=0;n<12;n++) {
    const shift = p => (p+n)%12;
    const notes = [attack(shift(2),1),attack(shift(9),1)].sort((a,b)=>a.pitchClass-b.pitchClass);
    const h=computeAdmissionHistory(notes,shadow.map(shift),1);
    assert.equal(h.onsetGroups.length,1);
    assert.deepEqual(new Set(h.onsetGroups[0].pcs),new Set([shift(2),shift(9)]));
    assert.match(formatAdmissions(h.ordered),/^\{.+ \+ .+\}$/);
    assert.equal(compareAdmissionOrder(h,h.admittedPcs).complete,false);
  }
  const h=computeAdmissionHistory([attack(4,1),attack(0,2),attack(7,2),attack(9,2.001),attack(2,3)],shadow,3);
  assert.equal(formatAdmissions(h.ordered),'E → {C + G} → A → D');
  assert.equal(compareAdmissionOrder(h,[4,0,7,9,2]).matchedPrefix,1);
});

test('one attack doubled in octaves or tied across a bar is one entrance',()=>{
  const events=[attack(2,0),attack(2,0),{...attack(2,1),tieStop:true},attack(2,2)];
  const clock=new NoteClockMemory(events,key);
  for(const t of [1,2,15]){
    const h=computeAdmissionHistory(events,shadow,t);
    assert.equal(h.ordered[0].count,clock.at(t).notes[2].entrances);
    assert.equal(h.ordered[0].persistent,t===2);
  }
});

test('modulation starts a local history and preserves the declared experiment, including after seeks',()=>{
  const track=JSON.parse(fs.readFileSync(new URL('../public/tracks/tracks.json',import.meta.url)))[0];
  const notes=parseMusicXML(fs.readFileSync(new URL('../public/tracks/demo.musicxml',import.meta.url),'utf8'),LiteDOMParser).notes;
  const clock=new NoteClockMemory(notes,key);
  const view=t=>{const s=clock.at(t);return admissionView(notes,track.analysis,s.key.pcs,t,s.keySince,computePitchClassActivity(notes,t).normalized);};
  const before=view(14);
  clock.setKey(makeClockKey(0,'major'),14);
  const after=view(14);
  assert.equal(after.admissions.uniqueCount,0);
  assert.match(after.order,/D → A → E → C → G.*complete/);
  assert.deepEqual(after.crystallization,before.crystallization);
  assert.deepEqual(view(13).admissions.admittedPcs,[2,9,4,0,7]);
  assert.deepEqual(view(14),after);
  clock.undo();assert.deepEqual(view(14),before);
  const boundary=admissionView([attack(1,2),attack(3,14)],{},makeClockKey(0,'major').pcs,15,14,[]);
  assert.deepEqual(boundary.admissions.admittedPcs,[3]);
});

test('all 35 letter and accidental pairs preserve register, pitch class and written spelling',()=>{
  const letters='CDEFGAB', natural=[60,62,64,65,67,69,71];
  const expected=[];let music='';
  for(let i=0;i<7;i++) for(let d=-2;d<=2;d++){music+=note(letters[i],d);expected.push(natural[i]+d);}
  const score=parse(music);
  assert.deepEqual(score.notes.map(n=>n.midi),expected);
  assert.deepEqual(score.eventsV1.map(n=>n.octave),expected.map(p=>Math.floor(p/12)-1));
  assert.deepEqual(score.eventsV1.map(n=>n.pitchClass),expected.map(p=>p%12));
  assert.equal(score.notes[1].pitch,'Cb4');
  assert.equal(score.notes[33].pitch,'B#4');
});

test('transposition is staff-aware and persists until changed, including octave shifts',async()=>{
  const down='<attributes><divisions>1</divisions><staves>2</staves><transpose number="1"><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose></attributes>';
  const up='<attributes><transpose><chromatic>0</chromatic><octave-change>1</octave-change></transpose></attributes>';
  const original=xml([down+note()+note('C',0,2),note()+up+note(),note('C',0,2)]);
  const prepared=await prepareLocalScoreFile({name:'test.musicxml',text:async()=>original},LiteDOMParser);
  assert.equal(prepared.exportXml,original);
  assert.deepEqual(prepared.parsed.notes.map(n=>n.midi),[58,60,58,72,72]);
  assert.equal(prepared.parsed.notes[0].pitch,'Bb3');
  assert.equal(prepared.parsed.notes[0].written.midi,60);
  assert.deepEqual(parseMusicXML(prepared.normalizedXml,LiteDOMParser).notes.map(n=>n.midi),[58,60,58,72,72]);
});

test('metronome units, dots, tied units and explicit playback tempo produce quarter-note seconds',()=>{
  const mark=(unit,extra='',sound='')=>`<direction><direction-type><metronome><beat-unit>${unit}</beat-unit>${extra}<per-minute>60</per-minute></metronome></direction-type>${sound}</direction>`;
  for(const [unit,dots,expected] of [['quarter',0,1],['eighth',0,2],['half',0,.5],['quarter',1,2/3],['quarter',2,4/7]]){
    assert.equal(parse(mark(unit,'<beat-unit-dot/>'.repeat(dots))+note()).notes[0].duration,expected);
  }
  assert.equal(parse(mark('quarter','<beat-unit-tied><beat-unit>eighth</beat-unit></beat-unit-tied>')+note()).notes[0].duration,2/3);
  assert.equal(parse(mark('half','','<sound tempo="60"/>')+note()).notes[0].duration,1);
  assert.equal(parse('<sound tempo="30"/>'+note()).notes[0].duration,2);
  const score=parse(mark('quarter')+note()+mark('half')+note());
  assert.deepEqual(score.notes.map(n=>[n.onset,n.duration]),[[0,1],[1,.5]]);
});

test('sustained bass remains active behind expired notes then decays after release',()=>{
  const notes=[attack(0,0,20),attack(4,.1),attack(7,14)];
  const weight=t=>computePitchClassActivity(notes,t).raw[0];
  assert.ok(weight(12.001)>2 && weight(19)>2);
  assert.ok(weight(22)<weight(19));
  assert.equal(weight(33),0);
});

test('versioned analysis keeps raw voices, counts distinct attacks and verifies archived derived fields',()=>{
  const parsed=parse(note('D')+'<backup><duration>1</duration></backup>'+note('D',0,1,5));
  const hir=buildScoreHIR(parsed.eventsV1,{sourceId:'two-voices',referenceField:key.pcs});
  const doc=JSON.parse(serializeScoreHIR(hir));
  assert.equal(doc.globalState.measured.onsetCounts[2],2);
  assert.equal(doc.globalState.holographic.admissions[0].count,1);
  doc.analysisVersion=doc.provenance.analysisVersion='hir-analysis-v1';
  for(const state of [doc.globalState,...doc.harmonicWindows.map(w=>w.state)]){
    delete state.holographic.admissionHistory.onsetGroups;
    for(const entry of [...state.holographic.admissions,...state.holographic.admissionHistory.ordered]){
      entry.count=entry.recentCount=2;entry.persistent=true;
    }
  }
  assert.equal(parseScoreHIR(JSON.stringify(doc)).globalState.holographic.admissions[0].count,1);
  doc.globalState.holographic.admissions[0].count=3;
  assert.throws(()=>parseScoreHIR(JSON.stringify(doc)),/derived records/);
});

test('clock selectors follow seeks and undo without overwriting a pending user choice', async () => {
  const { NoteClockControls } = await import('../src/app/note-clock-controls.js');
  const model = new NoteClockMemory([],key);
  const controls = {tonic:{},system:{},pitch:{options:Array.from({length:12},()=>({}))},
    role:{},status:{},current:{},basis:{},colors:{},undo:{}};
  const show = time => NoteClockControls.prototype.update.call(controls,{model},model.at(time));
  show(0);
  assert.deepEqual([controls.tonic.value,controls.system.value],['11','lydian']);
  controls.tonic.value='0';controls.system.value='major';
  show(5);
  assert.deepEqual([controls.tonic.value,controls.system.value],['0','major']);
  model.setKey(makeClockKey(0,'major'),14);
  show(14);show(8);
  assert.deepEqual([controls.tonic.value,controls.system.value],['11','lydian']);
  show(15);
  assert.deepEqual([controls.tonic.value,controls.system.value],['0','major']);
  model.undo();show(15);
  assert.deepEqual([controls.tonic.value,controls.system.value],['11','lydian']);
});
