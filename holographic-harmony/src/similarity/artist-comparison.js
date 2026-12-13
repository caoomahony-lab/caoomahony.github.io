// Work distributions are compared feature by feature. A performer is never
// inferred from a file. The caller explicitly assigns a work to a slot.
import { validateScoreDistributionSummary } from "./score-comparison.js";

export const ARTISTS = ["Me", "Chopin", "Rachmaninoff", "Bach", "Muse", "Beethoven"];
export const FEATURES = {
  pitchContent: ["Note mix", "Which notes take up the most time, across all octaves?"],
  verticalIntervals: ["Harmony", "Which pairs of notes sound together, counting an interval and its inversion together?"],
  bass: ["Bass", "Which notes spend the most time as the lowest voice?"],
  upperIntervals: ["Top line", "How far does the highest newly played note move between attacks?"],
  attackRhythm: ["Rhythm", "How often does the gap between attacks stretch, shrink or stay the same?"],
  harmonicRhythm: ["Chord timing", "How long do combinations of notes and bass last relative to the usual length?"]
};
export const PACK = "hh-artist-pack-v1";
const PITCHES = ["C","C♯","D","E♭","E","F","F♯","G","A♭","A","B♭","B"];
const INTERVALS = ["m2 / M7","M2 / m7","m3 / M6","M3 / m6","4th / 5th","Tritone"];
export const canShift = key => key === "pitchContent" || key === "bass";

export function binName(key, index) {
  if (canShift(key)) return PITCHES[index];
  if (key === "verticalIntervals") return INTERVALS[index];
  if (key === "upperIntervals") return index === 0 ? "Repeat" : (index > 0 ? "↑ " : "↓ ") + Math.abs(index);
  const ratio = 2 ** (index / 4);
  return (ratio < 0.01 ? "<0.01" : +ratio.toFixed(2)) + "×";
}
function normalize(row) {
  const mass = row.reduce((sum, n) => sum + n, 0);
  return mass > 0 ? row.map(n => n / mass) : null;
}

// Chord sketches and audio have no reliable note attack or top-line data.
// Even a missing bass must remain unavailable instead of defaulting to C.
function fromFrames(frames, includeBass) {
  const pitches = Array(12).fill(0), intervals = Array(6).fill(0), bass = Array(12).fill(0);
  for (const frame of frames) {
    if (!Number.isFinite(frame.span) || frame.span <= 0) continue;
    const pcs = [...new Set(frame.pitchClasses)].filter(pc => Number.isInteger(pc) && pc >= 0 && pc < 12);
    for (const [i, pc] of pcs.entries()) {
      pitches[pc] += frame.span;
      for (const other of pcs.slice(i + 1)) {
        const d = Math.abs(pc - other);
        intervals[Math.min(d, 12 - d) - 1] += frame.span;
      }
    }
    if (includeBass && Number.isInteger(frame.bassPc) && frame.bassPc >= 0 && frame.bassPc < 12) bass[frame.bassPc] += frame.span;
  }
  return { pitchContent: normalize(pitches), verticalIntervals: normalize(intervals), bass: normalize(bass) };
}

export function audioWork(title, analysis, file) {
  const distributions = fromFrames(analysis.frames, true);
  if (!distributions.pitchContent) throw new Error("No clear pitches were detected in the recording.");
  return { title, sourceId: analysis.sourceId, version: analysis.version, kind: "audio",
    distributions, file, durationSeconds: analysis.durationSeconds };
}

export function museSketches() {
  // Equal chord weights are a modeling choice. Voicings below are for
  // audition only. They contribute no bass, attack, melody or timing data.
  const chords = { B:[59,63,66], "C♯m":[61,64,68], "G♯m":[56,59,63], E:[52,56,59],
    C:[60,64,67], G7:[55,59,62,65], Dm:[62,65,69], Am:[57,60,64], B7:[59,63,66,69],
    F:[53,57,60], G:[55,59,62] };
  return [
    ["Starlight · verse", "B C♯m G♯m E", "https://www.hooktheory.com/theorytab/view/muse/starlight"],
    ["Hysteria · chorus opening", "C G7 Dm Am", "https://gtr.institute/songs/muse/hysteria"],
    ["Time Is Running Out · verse", "Am B7 E F G", "https://bach.oktav.com/en/28d175b2.pdf#page=2"]
  ].map(([title, line, url]) => {
    const groups = line.split(" ").map(symbol => chords[symbol]);
    return { title, sourceId: "sketch:" + title, kind: "sketch", url, line,
      distributions: fromFrames(groups.map(group => ({span: 1, pitchClasses: group.map(n => n % 12)})), false),
      notes: groups.flatMap((group, i) => group.map(n => [i * 1.35, 1.24, n])) };
  });
}

export function asScore(title, descriptor, notes) {
  if (!validateScoreDistributionSummary(descriptor)) throw new Error("Incompatible score analysis.");
  const { sourceId, version, counts, distributions, durationSeconds } = descriptor;
  return { title, kind:"score", sourceId, version, counts, distributions, durationSeconds, notes };
}
export function readPack(data) {
  if (data?.format !== PACK || !Array.isArray(data.works) || !data.works.length || data.works.length > 32)
    throw new Error("Choose a Holographic Harmony music pack with 1 to 32 scores.");
  return data.works.map(item => {
    if (item?.kind !== "score" || typeof item.title !== "string" || !item.title.trim() ||
        typeof item.sourceId !== "string" || !/^sha256:[a-f0-9]{64}$/.test(item.sourceId) || !Number.isFinite(item.durationSeconds) || item.durationSeconds <= 0 ||
        !Array.isArray(item.notes) || !item.notes.length || item.notes.length > 50000 ||
        !item.notes.every((row,index) => Array.isArray(row) && (!index || row[0] >= item.notes[index-1][0]) && row.length === 3 && row.every(Number.isFinite) &&
          row[0] >= 0 && row[1] > 0 && row[0] + row[1] <= item.durationSeconds + 1e-5 &&
          Number.isInteger(row[2]) && row[2] >= 0 && row[2] <= 127))
      throw new Error("Invalid music pack or playback data.");
    const work = asScore(item.title.slice(0, 180), item, item.notes);
    for (const key of Object.keys(FEATURES)) {
      const dist = work.distributions[key];
      if (dist && Object.keys(dist).some(k => !/^-?\d+$/.test(k) || Math.abs(+k) > 512))
        throw new Error("Invalid distribution bins.");
    }
    return work;
  });
}

export function compareWorks(a, b, feature, align = true) {
  if (!Object.hasOwn(FEATURES, feature)) throw new Error("Unknown comparison feature.");
  const x = a.distributions[feature], y = b.distributions[feature];
  if (!x || !y || !Object.values(x).some(n => n > 0) || !Object.values(y).some(n => n > 0)) return null;
  const keys = [...new Set([...Object.keys(x), ...Object.keys(y)].map(Number))].sort((i,j) => i-j);
  let best;
  const shifts = align && canShift(feature) ? [0,1,-1,2,-2,3,-3,4,-4,5,-5,6] : [0];
  for (const shift of shifts) {
    const bins = keys.map(i => {
      const left = x[i] || 0, right = y[shift ? (i - shift + 12) % 12 : i] || 0;
      return { i, label:binName(feature, i), left, right, delta: Math.abs(left - right) };
    });
    const distance = Math.min(1, bins.reduce((sum, bin) => sum + bin.delta, 0) / 2);
    if (!best || distance < best.distance - 1e-12) best = { a, b, distance, bins, shift };
  }
  return best;
}

// Cross all selected works, with equal weight per supported pair. No
// averaging of unaligned pitch distributions, no synthetic "average song".
export function compareGroups(left, right, feature, align) {
  const pairs = [];
  for (const a of left) for (const b of right) {
    const result = compareWorks(a, b, feature, align);
    if (result) pairs.push(result);
  }
  if (!pairs.length) return null;
  pairs.sort((a,b) => a.distance - b.distance);
  return { distance: pairs.reduce((sum,p) => sum + p.distance, 0) / pairs.length,
    pairs, total: left.length * right.length };
}

export function compareGrid(groups, feature, align = true) {
  return groups.map((left, i) => groups.map((right, j) => i === j ? null : compareGroups(left, right, feature, align)));
}

export function bestMatches(row) {
  const ranked = row.map((result, index) => result && ({index, distance:result.distance}))
    .filter(Boolean).sort((a,b) => a.distance - b.distance);
  return ranked.filter(entry => entry.distance - ranked[0].distance < 1e-10);
}
