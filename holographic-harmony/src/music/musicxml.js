import { pitchClassName, pitchClassFromMidi, midiFromPitch, noteName } from "../theory/pitch.js";
import { applyTempoMap, normalizeTempoEvents } from "./tempo-map.js";
import { canonicalizeNoteEvents, NOTE_EVENT_SCHEMA_VERSION } from "../model/events.js";

function childrenByTag(node, tag) {
  return Array.from(node.childNodes || []).filter((child) => child.nodeType === 1 && child.nodeName === tag);
}

function firstChild(node, tag) {
  return childrenByTag(node, tag)[0] || null;
}

function textOf(node, tag, fallback = "") {
  const child = firstChild(node, tag);
  return child?.textContent?.trim() ?? fallback;
}

function numberOf(node, tag, fallback = 0) {
  const value = Number(textOf(node, tag, fallback));
  return Number.isFinite(value) ? value : fallback;
}

// MusicXML sound tempo is always quarter notes/minute. A written mark
// instead counts the specified (possibly dotted or tied) beat unit.
const BEAT_LENGTH = new Map([
  ["maxima", 32], ["long", 16], ["breve", 8], ["whole", 4], ["half", 2],
  ["quarter", 1], ["eighth", .5], ["16th", .25], ["32nd", .125], ["64th", 1/16],
  ["128th", 1/32], ["256th", 1/64], ["512th", 1/128], ["1024th", 1/256]
]);

function beatQuarters(node) {
  const unit = BEAT_LENGTH.get(textOf(node, "beat-unit"));
  const dots = childrenByTag(node, "beat-unit-dot").length;
  return unit * (2 - 2 ** (-dots));
}

function parseWrittenTempo(direction) {
  for (const dt of childrenByTag(direction, "direction-type")) {
    const mark = firstChild(dt, "metronome");
    if (!mark) continue;
    const beats = childrenByTag(mark, "beat-unit-tied").reduce(
      (sum, tied) => sum + beatQuarters(tied), beatQuarters(mark));
    const bpm = Number(textOf(mark, "per-minute")) * beats;
    if (Number.isFinite(bpm) && bpm > 0) return bpm;
  }
  return null;
}

function transposeSetting(node) {
  const chromatic = numberOf(node, "chromatic");
  const octaves = numberOf(node, "octave-change");
  const diatonic = firstChild(node, "diatonic") ? numberOf(node, "diatonic") : null;
  if (!Number.isInteger(chromatic) || !Number.isInteger(octaves) ||
      (diatonic !== null && !Number.isInteger(diatonic))) {
    throw new Error("This score uses a transposition outside the twelve-note system.");
  }
  return { shift: chromatic + 12 * octaves, diatonic };
}

function soundingPitch(step, alter, octave, setting) {
  const writtenMidi = midiFromPitch(step, alter, octave);
  const shift = setting?.shift ?? 0;
  const midi = writtenMidi + shift;
  const pitchClass = pitchClassFromMidi(midi);
  const written = { step, alter, octave, midi: writtenMidi };
  if (shift) {
    const letters = "CDEFGAB";
    const letter = setting.diatonic == null
      ? pitchClassName(pitchClass, shift < 0)[0]
      : letters[((letters.indexOf(step) + setting.diatonic) % 7 + 7) % 7];
    const diff = midi - midiFromPitch(letter, 0, 0);
    octave = Math.round(diff / 12);
    alter = midi - midiFromPitch(letter, 0, octave);
    step = letter;
  }
  return { step, alter, octave, pitchClass, midi, written, transposeSemitones: shift,
    spelling: noteName(step, alter), pitch: noteName(step, alter, octave) };
}

function tieFlags(note) {
  let tieStart = false;
  let tieStop = false;
  for (const tie of childrenByTag(note, "tie")) {
    const type = tie.getAttribute?.("type");
    if (type === "start") tieStart = true;
    if (type === "stop") tieStop = true;
  }
  const notations = firstChild(note, "notations");
  if (notations) {
    for (const tied of childrenByTag(notations, "tied")) {
      const type = tied.getAttribute?.("type");
      if (type === "start") tieStart = true;
      if (type === "stop") tieStop = true;
    }
  }
  return { tieStart, tieStop };
}

export function parseMusicXML(xmlText, DOMParserImpl = globalThis.DOMParser, options = {}) {
  if (!DOMParserImpl) throw new Error("DOMParser is unavailable in this environment");
  const doc = new DOMParserImpl().parseFromString(xmlText, "application/xml");
  const parserError = doc.getElementsByTagName?.("parsererror")?.[0];
  if (parserError) throw new Error(`Invalid MusicXML: ${parserError.textContent}`);

  const partNodes = Array.from(doc.getElementsByTagName("part") || []);
  const rawNotes = [];
  const writtenTempos = [], playbackTempos = [];
  const timeSignatureEvents = [];
  const measureMap = [];
  let globalEndQ = 0;

  partNodes.forEach((part, partIndex) => {
    const partId = part.getAttribute?.("id") || String(partIndex + 1);
    let divisions = 1;
    // Scope instrument changes to the part and optional staff, across bars.
    const staffTranspose = new Map();
    let partTranspose = null;
    let measureStartQ = 0;
    let beats = 4;
    let beatType = 4;
    const measures = childrenByTag(part, "measure");

    measures.forEach((measure, measureIndex) => {
      let cursorQ = 0;
      let maxCursorQ = 0;
      let lastNonChordOnsetQ = 0;
      for (const child of Array.from(measure.childNodes || [])) {
        if (child.nodeType !== 1) continue;
        if (child.nodeName === "attributes") {
          const next = numberOf(child, "divisions", divisions);
          if (next > 0) divisions = next;
          const time = firstChild(child, "time");
          if (time) {
            const nextBeats = Number(textOf(time, "beats", beats));
            const nextBeatType = Number(textOf(time, "beat-type", beatType));
            if (nextBeats > 0 && nextBeatType > 0) {
              beats = nextBeats;
              beatType = nextBeatType;
              timeSignatureEvents.push({ qBeat: measureStartQ + cursorQ, beats, beatType, partIndex });
            }
          }
          for (const change of childrenByTag(child, "transpose")) {
            const number = Number(change.getAttribute?.("number"));
            if (number > 0) staffTranspose.set(number, transposeSetting(change));
            else {
              partTranspose = transposeSetting(change);
              staffTranspose.clear();
            }
          }
          continue;
        }

        if (child.nodeName === "direction" || child.nodeName === "sound") {
          const sound = child.nodeName === "sound" ? child : firstChild(child, "sound");
          const explicit = Number(sound?.getAttribute?.("tempo"));
          const offset = numberOf(child, "offset") / divisions;
          if (Number.isFinite(explicit) && explicit > 0) {
            const audioOffset = numberOf(sound, "offset", offset * divisions) / divisions;
            playbackTempos.push({ qBeat: measureStartQ + cursorQ + audioOffset, bpm: explicit });
          } else {
            const bpm = parseWrittenTempo(child);
            if (bpm) writtenTempos.push({ qBeat: measureStartQ + cursorQ + offset, bpm });
          }
          continue;
        }

        if (child.nodeName === "backup") {
          cursorQ -= numberOf(child, "duration", 0) / divisions;
          cursorQ = Math.max(0, cursorQ);
          continue;
        }

        if (child.nodeName === "forward") {
          cursorQ += numberOf(child, "duration", 0) / divisions;
          maxCursorQ = Math.max(maxCursorQ, cursorQ);
          continue;
        }

        if (child.nodeName !== "note") continue;

        const isChord = Boolean(firstChild(child, "chord"));
        const isRest = Boolean(firstChild(child, "rest"));
        const isGrace = Boolean(firstChild(child, "grace"));
        const durationDiv = isGrace ? 0 : numberOf(child, "duration", 0);
        const onsetQ = isChord ? lastNonChordOnsetQ : cursorQ;
        if (!isChord) lastNonChordOnsetQ = onsetQ;
        const qBeat = measureStartQ + onsetQ;
        const durationQ = durationDiv / divisions;
        const voice = textOf(child, "voice", "1");
        const staff = Number(textOf(child, "staff", "1")) || 1;
        const { tieStart, tieStop } = tieFlags(child);

        if (!isRest) {
          const pitch = firstChild(child, "pitch");
          if (pitch) {
            const step = textOf(pitch, "step", "C");
            const alter = numberOf(pitch, "alter", 0);
            const octave = numberOf(pitch, "octave", 4);
            rawNotes.push({
              sourceOrdinal: rawNotes.length,
              partIndex,
              partId,
              measureIndex: measureIndex + 1,
              measureNumber: measure.getAttribute?.("number") || String(measureIndex + 1),
              voice,
              staff,
              ...soundingPitch(step, alter, octave, staffTranspose.get(staff) ?? partTranspose),
              qBeat,
              durationQ,
              tieStart,
              tieStop,
              isGrace,
              isRest: false
            });
          }
        }

        if (!isChord) {
          cursorQ += durationQ;
          maxCursorQ = Math.max(maxCursorQ, cursorQ);
        }
      }

      const measureLengthQ = maxCursorQ;
      const measureEndQ = measureStartQ + measureLengthQ;
      measureMap.push(Object.freeze({
        partIndex,
        partId,
        measureIndex: measureIndex + 1,
        measureNumber: measure.getAttribute?.("number") || String(measureIndex + 1),
        startQ: measureStartQ,
        endQ: measureEndQ,
        beats,
        beatType
      }));
      measureStartQ = measureEndQ;
      globalEndQ = Math.max(globalEndQ, measureStartQ);
    });
  });

  const tempos = normalizeTempoEvents([...writtenTempos, ...playbackTempos]);
  const notes = applyTempoMap(rawNotes, tempos);
  const durationSeconds = notes.reduce((max, n) => Math.max(max, n.onset + n.duration), 0);
  const trackId = String(options.trackId || "musicxml");
  const eventsV1 = canonicalizeNoteEvents(notes, { trackId, source: "musicxml" });

  return {
    notes,
    eventsV1,
    eventSchemaVersion: NOTE_EVENT_SCHEMA_VERSION,
    tempoEvents: tempos,
    timeSignatureEvents: Object.freeze([...timeSignatureEvents]),
    measureMap: Object.freeze(measureMap),
    durationSeconds,
    durationQuarterBeats: globalEndQ,
    parts: partNodes.length,
    sourceFormat: "musicxml",
    evidenceClass: "measured-from-score"
  };
}
