import { renderScoreWav } from "./score-sound.js";
self.onmessage=({data})=>{
  try {
    const wav=renderScoreWav(data.notes,data.duration);
    self.postMessage({wav},[wav]);
  } catch(e) { self.postMessage({error:e.message}); }
};
