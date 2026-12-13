import { mod12, pitchClassName } from "./pitch.js";

// Shared with the note clock. Ten microseconds absorbs floating point drift
// while keeping score attacks and ordinary human timing differences distinct.
export const ONSET_EPSILON = 1e-5;

export function indexEventsByPitchClass(events) {
  const byPc = Array.from({ length: 12 }, () => []);
  for (const event of events || []) {
    if (event.isRest) continue;
    byPc[mod12(event.pitchClass)].push(event);
  }
  return byPc;
}

export function computeAdmissionHistory(events, shadowField, timeSeconds, options = {}) {
  const persistenceWindow = options.persistenceWindow ?? 8;
  const persistentCount = options.persistentCount ?? 2;
  const shadow = new Set(shadowField.map(mod12));
  const seen = new Map();
  const counts = new Map();
  const lastAttack = new Map();
  const start = options.since ?? -Infinity;
  const recentCounts = new Map();

  for (const event of events || []) {
    if (event.onset > timeSeconds) break;
    if (event.onset < start || event.isRest || event.tieStop) continue;
    const pc = mod12(event.pitchClass);
    if (!shadow.has(pc)) continue;
    // Reproduce previous counts only when verifying archived v1 analyses.
    if (!options.legacyVoiceCounts && lastAttack.has(pc) &&
        event.onset - lastAttack.get(pc) <= ONSET_EPSILON) continue;
    lastAttack.set(pc, event.onset);
    if (!seen.has(pc)) seen.set(pc, event.onset);
    counts.set(pc, (counts.get(pc) || 0) + 1);
    if (event.onset >= timeSeconds - persistenceWindow) {
      recentCounts.set(pc, (recentCounts.get(pc) || 0) + 1);
    }
  }

  const ordered = [...seen.entries()]
    .sort((a, b) => a[1] - b[1])
    .map(([pc, firstOnset]) => ({
      pc,
      name: pitchClassName(pc),
      firstOnset,
      count: counts.get(pc) || 0,
      recentCount: recentCounts.get(pc) || 0,
      persistent: (recentCounts.get(pc) || 0) >= persistentCount
    }));

  return {
    ordered,
    ...(options.legacyVoiceCounts ? {} : {
      onsetGroups: groupAdmissions(ordered).map(group => ({
        firstOnset: group[0].firstOnset, pcs: group.map(note => note.pc)
      }))
    }),
    admittedPcs: ordered.map((x) => x.pc),
    uniqueCount: ordered.length,
    shadowSize: shadow.size,
    completion: shadow.size ? ordered.length / shadow.size : 0
  };
}

// Keep one record per pitch for membership and existing consumers. Use these
// buckets whenever a temporal order is shown or compared.
export function groupAdmissions(ordered) {
  const groups = [];
  for (const entry of ordered) {
    const group = groups.at(-1);
    if (group && entry.firstOnset - group[0].firstOnset <= ONSET_EPSILON) group.push(entry);
    else groups.push([entry]);
  }
  return groups;
}

export function formatAdmissions(ordered, showPersistence = true) {
  return groupAdmissions(ordered).map(group => {
    const names = group.map(x => x.name + (showPersistence && x.persistent ? "•" : ""));
    return names.length === 1 ? names[0] : "{" + names.join(" + ") + "}";
  }).join(" → ") || "—";
}

export function compareAdmissionOrder(actualPcs, expectedPcs) {
  const expected = expectedPcs.map(mod12);
  // A chord cannot prove a strict sequence, irrespective of its internal sort.
  const groups = Array.isArray(actualPcs) ? actualPcs.map(pc => [{ pc }]) : groupAdmissions(actualPcs.ordered);
  const actual = groups.map(group => group.length === 1 ? mod12(group[0].pc) : null);
  let matchedPrefix = 0;
  while (
    matchedPrefix < actual.length &&
    matchedPrefix < expected.length &&
    actual[matchedPrefix] === expected[matchedPrefix]
  ) {
    matchedPrefix += 1;
  }
  return {
    matchedPrefix,
    exactSoFar: actual.length <= expected.length && matchedPrefix === actual.length,
    complete: actual.length === expected.length && matchedPrefix === expected.length
  };
}
