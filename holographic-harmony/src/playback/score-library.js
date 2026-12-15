import { readReference } from "./artist-preview.js";

export async function addPianoScores(app) {
  const response=await fetch("./public/artists/scores.json");
  if(!response.ok) throw new Error("Piano scores unavailable.");
  const {records}=await response.json(), groups=new Map();
  for(const r of records) {
    const id="piano-"+r.git;
    app.pianoScores.set(id,r);
    if(!groups.has(r.artist)) {
      const group=document.createElement("optgroup");
      group.label=r.artist;
      groups.set(r.artist,group);
      app.trackSelect.append(group);
    }
    const o=document.createElement("option");
    o.value=id;
    o.textContent=r.artist+" · "+r.title;
    groups.get(r.artist).append(o);
  }
}

export async function openPianoScore(app,id) {
  const entry=app.pianoScores.get(id);
  const generation=app.beginLoad("OPENING SCORE");
  try {
    const bytes=await readReference(entry);
    if(generation!==app.generation) return;
    const file=new File([bytes],entry.artist+" · "+entry.title+".mid",{type:"audio/midi"});
    await app.loadLocalScore(file,id);
  } catch(error) {
    if(generation!==app.generation||app.recoverLoadFailure(error,generation))return;
    app.status.textContent="SCORE UNAVAILABLE";
    app.sourceNote.textContent=error.message;
  }
}
