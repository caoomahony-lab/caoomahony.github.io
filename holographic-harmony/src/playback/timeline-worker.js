import {inferScoreHarmony} from "../inference/score-harmony.js";
self.onmessage=({data})=>{
  try {
    const result=inferScoreHarmony(data);
    // The player needs the leading function for each region. The full
    // analysis, alternatives and exports stay in the analysis worker.
    const best=result.harmonicAnalysis?.contextualFunction?.hypotheses?.[0];
    const harmonicAnalysis=best?{contextualFunction:{hypotheses:[
      {functions:best.functions.map(f=>({candidates:f.candidates.slice(0,1)}))}
    ]}}:null;
    self.postMessage({harmony:{...result,harmonicAnalysis}});
  } catch(e) { self.postMessage({error:e.message}); }
};
