import { mod12 } from "../theory/pitch.js";
import {
  AUDIO_PITCH_EVIDENCE_VERSION,
  AUDIO_BASS_EVIDENCE_VERSION,
  AUDIO_REGISTERED_NOTE_VERSION,
  harmonicPitchClassSalience,
  inferRegisteredFrameNotes,
  buildAudioPitchEvidence
} from "./audio-pitch-evidence.js";

export const LOCAL_AUDIO_ANALYSIS_VERSION = "audio-pitch-v4";

const AUDIO_EXTENSIONS = new Set(["mp3", "m4a", "aac", "wav", "flac", "ogg", "oga", "opus", "webm"]);
const SCORE_EXTENSIONS = new Set(["musicxml", "xml"]);
const MXL_EXTENSIONS = new Set(["mxl"]);
const MIDI_EXTENSIONS = new Set(["mid", "midi"]);

export function classifyLocalMusicFile(file) {
  if (!file) return "unknown";
  const name = String(file.name || "").toLowerCase();
  const extension = name.includes(".") ? name.split(".").pop() : "";
  const type = String(file.type || "").toLowerCase();
  if (MIDI_EXTENSIONS.has(extension) || /audio\/midi|audio\/x-midi|application\/x-midi/.test(type)) return "midi";
  if (MXL_EXTENSIONS.has(extension) || type === "application/vnd.recordare.musicxml") return "mxl";
  if (type.startsWith("audio/") || AUDIO_EXTENSIONS.has(extension)) return "audio";
  if (type.includes("xml") || SCORE_EXTENSIONS.has(extension)) return "musicxml";
  return "unknown";
}

function highestPowerOfTwoAtMost(value) {
  let result = 1;
  while (result * 2 <= value) result *= 2;
  return result;
}

function resampleLinear(input, sourceRate, targetRate) {
  if (!(input instanceof Float32Array) && !ArrayBuffer.isView(input) && !Array.isArray(input)) {
    throw new TypeError("samples must be array-like");
  }
  const src = Number(sourceRate);
  const target = Number(targetRate);
  if (!Number.isFinite(src) || src <= 0 || !Number.isFinite(target) || target <= 0) {
    throw new TypeError("sample rates must be positive finite numbers");
  }
  if (src <= target * 1.03) return Float32Array.from(input);
  const ratio = src / target;
  const length = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const sourceIndex = i * ratio;
    const left = Math.floor(sourceIndex);
    const right = Math.min(input.length - 1, left + 1);
    const frac = sourceIndex - left;
    output[i] = Number(input[left] || 0) * (1 - frac) + Number(input[right] || 0) * frac;
  }
  return output;
}

function fftMagnitudes(frame) {
  const n = frame.length;
  const re = Float64Array.from(frame);
  const im = new Float64Array(n);

  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tmp = re[i]; re[i] = re[j]; re[j] = tmp;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const angle = -2 * Math.PI / len;
    const wLenRe = Math.cos(angle);
    const wLenIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < len / 2; j += 1) {
        const even = i + j;
        const odd = even + len / 2;
        const oddRe = re[odd] * wRe - im[odd] * wIm;
        const oddIm = re[odd] * wIm + im[odd] * wRe;
        const evenRe = re[even];
        const evenIm = im[even];
        re[even] = evenRe + oddRe;
        im[even] = evenIm + oddIm;
        re[odd] = evenRe - oddRe;
        im[odd] = evenIm - oddIm;
        const nextWRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextWRe;
      }
    }
  }

  const magnitudes = new Float64Array(n / 2 + 1);
  for (let i = 0; i < magnitudes.length; i += 1) {
    magnitudes[i] = Math.hypot(re[i], im[i]);
  }
  return magnitudes;
}

function spectralMap(windowSize, sampleRate, minHz, maxHz) {
  const bins = [];
  const nyquist = sampleRate / 2;
  const upper = Math.min(maxHz, nyquist - sampleRate / windowSize);
  for (let bin = 1; bin <= windowSize / 2; bin += 1) {
    const frequency = bin * sampleRate / windowSize;
    if (frequency < minHz || frequency > upper) continue;
    const midi = 69 + 12 * Math.log2(frequency / 440);
    const nearest = Math.round(midi);
    const cents = Math.abs(midi - nearest);
    if (cents > 0.45) continue;
    const pitchClass = mod12(nearest);
    const octaveWeight = 1 / Math.sqrt(Math.max(0.35, frequency / 220));
    const tuningWeight = Math.max(0.15, 1 - cents / 0.5);
    bins.push({ bin, pitchClass, weight: octaveWeight * tuningWeight });
  }
  return bins;
}

function frameChromaFromMagnitudes(magnitudes, map) {
  const chroma = Array(12).fill(0);
  for (const item of map) {
    const amplitude = magnitudes[item.bin];
    if (!(amplitude > 0)) continue;
    chroma[item.pitchClass] += Math.sqrt(amplitude) * item.weight;
  }
  const max = Math.max(...chroma, 1e-12);
  return chroma.map((value) => value / max);
}

function mergeRegisteredNoteFrames(frames, hopSeconds, options = {}) {
  const minFrames = Math.max(1, Math.round(Number(options.registeredMinFrames ?? 2)));
  const gapToleranceFrames = Math.max(0, Math.round(Number(options.registeredGapToleranceFrames ?? 1)));
  const open = new Map();
  const events = [];

  const close = (midi) => {
    const state = open.get(midi);
    if (!state) return;
    open.delete(midi);
    if (state.observedFrames < minFrames) return;
    const end = state.lastSeenTime + (state.lastSpan ?? hopSeconds);
    events.push(Object.freeze({
      onset: state.onset,
      duration: end - state.onset,
      midi,
      pitchClass: ((midi % 12) + 12) % 12,
      octave: Math.floor(midi / 12) - 1,
      confidence: state.confidenceSum / Math.max(1, state.observedFrames),
      observedFrames: state.observedFrames,
      evidenceClass: "inferred-registered-audio",
      isRest: false,
      tieStart: false,
      tieStop: false,
      source: "audio-registered-note"
    }));
  };

  frames.forEach((frame, frameIndex) => {
    const active = new Map((frame.registeredNotes || []).map((note) => [note.midi, note]));
    for (const [midi, state] of [...open.entries()]) {
      if (active.has(midi)) continue;
      state.missedFrames += 1;
      if (state.missedFrames > gapToleranceFrames) close(midi);
    }

    for (const [midi, note] of active) {
      const state = open.get(midi);
      if (!state) {
        open.set(midi, {
          onset: frame.time,
          lastSeenTime: frame.time,
          lastSpan: frame.span,
          confidenceSum: Number(note.confidence || 0),
          observedFrames: 1,
          missedFrames: 0,
          firstFrame: frameIndex
        });
      } else {
        state.lastSeenTime = frame.time;
        state.lastSpan = frame.span;
        state.confidenceSum += Number(note.confidence || 0);
        state.observedFrames += 1;
        state.missedFrames = 0;
      }
    }
  });

  for (const midi of [...open.keys()]) close(midi);
  events.sort((a, b) => a.onset - b.onset || a.midi - b.midi);
  return Object.freeze(events);
}

function mergeActivityFrames(frames, hopSeconds, threshold, maxPitchClasses) {
  const open = Array(12).fill(null);
  const events = [];

  const close = (pc) => {
    const event = open[pc];
    if (!event) return;
    events.push(Object.freeze({
      onset: event.onset,
      duration: event.end - event.onset,
      pitchClass: pc,
      midi: 60 + pc,
      isRest: false,
      tieStart: false,
      tieStop: false,
      source: "audio-chroma",
      confidence: event.strengthSum / Math.max(1, event.frames)
    }));
    open[pc] = null;
  };

  for (const frame of frames) {
    const ordered = frame.chroma
      .map((strength, pc) => ({ pc, strength }))
      .sort((a, b) => b.strength - a.strength || a.pc - b.pc);
    const explicit = Array.isArray(frame.pitchClasses) ? frame.pitchClasses : null;
    const active = explicit?.length
      ? new Set(explicit)
      : new Set(ordered
        .filter((item, index) => index < maxPitchClasses && item.strength >= threshold)
        .map((item) => item.pc));

    for (let pc = 0; pc < 12; pc += 1) {
      if (!active.has(pc)) {
        close(pc);
        continue;
      }
      const strength = frame.chroma[pc];
      if (!open[pc]) {
        open[pc] = { onset: frame.time, end: frame.time + (frame.span ?? hopSeconds), strengthSum: strength, frames: 1 };
      } else {
        open[pc].end = frame.time + (frame.span ?? hopSeconds);
        open[pc].strengthSum += strength;
        open[pc].frames += 1;
      }
    }
  }
  for (let pc = 0; pc < 12; pc += 1) close(pc);
  events.sort((a, b) => a.onset - b.onset || a.pitchClass - b.pitchClass);
  return Object.freeze(events);
}

// Interpolate around each spectral peak. A low note can straddle several
// FFT bins, so counting each bin as a note invents nearby pitch classes.
function peakChroma(spectrum, hzPerBin, minHz, maxHz) {
  const notes = Array(12).fill(0);
  let peak = 0;
  for (const v of spectrum) peak = Math.max(peak, v);
  for (let k = 1; k < spectrum.length - 1; k++) {
    const left = spectrum[k-1], mid = spectrum[k], right = spectrum[k+1];
    if (mid <= left || mid < right || mid < 0.01 * peak) continue;
    const a = Math.log(Math.max(1e-15, left));
    const b = Math.log(Math.max(1e-15, mid));
    const c = Math.log(Math.max(1e-15, right));
    const delta = (a-c) / (2 * (a - 2*b + c) || 1);
    const hz = (k + delta) * hzPerBin;
    if (hz < minHz || hz > maxHz) continue;
    const pc = mod12(Math.round(69 + 12 * Math.log2(hz / 440)));
    notes[pc] += Math.sqrt(mid / Math.max(.35, hz / 220));
  }
  const max = Math.max(...notes, 1e-12);
  return notes.map(v => v / max);
}

// Both Hann windows are centered on the same instant. Zero padding the
// shorter one lets both spectra share frequency bins and a smooth crossover.
function spectrumSampler(samples, fftSize, span) {
  const frame = new Float64Array(fftSize);
  const offset = (fftSize - span) / 2;
  const weights = Float64Array.from({length: span}, (_, i) =>
    (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (span - 1))) * fftSize / span);
  return center => {
    const start = center - span / 2;
    for (let i = 0; i < span; i++) frame[i + offset] = (samples[start + i] ?? 0) * weights[i];
    return fftMagnitudes(frame);
  };
}

export function analyzePcmChroma(samplesRaw, sampleRateRaw, options = {}) {
  const sourceRate = Number(sampleRateRaw);
  if (!Number.isFinite(sourceRate) || sourceRate <= 0) throw new TypeError("sampleRate must be a positive finite number");
  if (!samplesRaw?.length) throw new TypeError("samples must not be empty");

  const targetRate = Math.min(sourceRate, Number(options.targetSampleRate || 11025));
  const samples = resampleLinear(samplesRaw, sourceRate, targetRate);
  const requestedWindow = Number(options.windowSize || 4096);
  const windowSize = highestPowerOfTwoAtMost(Math.max(512, Math.min(requestedWindow, samples.length)));
  if (windowSize < 512) throw new Error("audio is too short for chroma analysis");
  const maxFrames = Math.max(60, Number(options.maxFrames || 1200));
  // An explicit analysis window retains the original single-window behavior.
  const dual = (options.multiResolution ?? options.windowSize == null) && windowSize >= 4096;
  const minimumHop = dual ? 512 : Math.max(256, Math.floor(windowSize * 0.75));
  const requiredHop = Math.ceil(Math.max(1, samples.length - windowSize) / Math.max(1, maxFrames - 1));
  const hop = dual ? Math.max(minimumHop, Math.ceil(samples.length / maxFrames))
    : Math.max(minimumHop, requiredHop);
  const hopSeconds = hop / targetRate;
  const minHz = Number(options.minHz || 55);
  const maxHz = Number(options.maxHz || 3520);
  const map = spectralMap(windowSize, targetRate, minHz, maxHz);
  const bassMap = spectralMap(
    windowSize,
    targetRate,
    Number(options.bassMinHz || 55),
    Number(options.bassMaxHz || 330)
  );
  const frames = [];
  const overall = Array(12).fill(0);
  const sampleLong = spectrumSampler(samples, windowSize, windowSize);
  const sampleShort = dual ? spectrumSampler(samples, windowSize, 1024) : null;
  const limit = dual ? samples.length : samples.length - windowSize + 1;

  for (let start = 0; start < limit; start += hop) {
    const center = start + (dual ? Math.floor(Math.min(hop, samples.length - start) / 2) : windowSize / 2);
    const magnitudes = sampleLong(center);
    if (dual) {
      const fast = sampleShort(center);
      for (let bin = 0; bin < magnitudes.length; bin++) {
        const hz = bin * targetRate / windowSize;
        const mix = Math.max(0, Math.min(1, (hz - 260) / 160));
        magnitudes[bin] += mix * (fast[bin] - magnitudes[bin]);
      }
    }
    const baseChroma = dual ? peakChroma(magnitudes, targetRate / windowSize, minHz, maxHz)
      : frameChromaFromMagnitudes(magnitudes, map);
    const harmonicChroma = harmonicPitchClassSalience(magnitudes, targetRate, windowSize, options);
    const bassChroma = frameChromaFromMagnitudes(magnitudes, bassMap);
    const evidence = buildAudioPitchEvidence({ baseChroma, harmonicChroma, bassChroma, options });
    const registeredNotes = inferRegisteredFrameNotes(
      magnitudes,
      targetRate,
      windowSize,
      {
        pitchClasses: evidence.pitchClasses,
        bassPc: evidence.bassPc,
        options
      }
    );
    const chroma = evidence.chroma;
    for (let pc = 0; pc < 12; pc += 1) overall[pc] += chroma[pc];
    frames.push(Object.freeze({
      time: start / targetRate,
      multiResolution: dual,
      span: Math.min(hop, samples.length - start) / targetRate,
      chroma,
      pitchClasses: evidence.pitchClasses,
      bassPc: evidence.bassPc,
      bassCandidatePc: evidence.bassCandidatePc,
      bassConfidence: evidence.bassConfidence,
      bassEvidenceClass: evidence.bassEvidenceClass,
      registeredNotes
    }));
  }

  if (!frames.length) throw new Error("audio is too short for chroma analysis");
  const total = overall.reduce((sum, value) => sum + value, 0) || 1;
  const overallChroma = Object.freeze(overall.map((value) => value / total));
  const events = mergeActivityFrames(
    frames,
    hopSeconds,
    Number(options.eventThreshold || 0.60),
    Math.max(1, Number(options.maxPitchClassesPerFrame || 4))
  );
  const registeredNoteEvents = mergeRegisteredNoteFrames(frames, hopSeconds, options);
  const registeredFrameShare = frames.length
    ? frames.filter((frame) => frame.registeredNotes?.length).length / frames.length
    : 0;

  return Object.freeze({
    version: LOCAL_AUDIO_ANALYSIS_VERSION,
    pitchEvidenceVersion: AUDIO_PITCH_EVIDENCE_VERSION,
    bassEvidenceVersion: AUDIO_BASS_EVIDENCE_VERSION,
    registeredNoteVersion: AUDIO_REGISTERED_NOTE_VERSION,
    evidenceClass: "inferred-from-audio",
    sampleRate: targetRate,
    sourceSampleRate: sourceRate,
    windowSize,
    attackWindowSize: dual ? 1024 : windowSize,
    hopSamples: hop,
    hopSeconds,
    frameCount: frames.length,
    durationSeconds: samples.length / targetRate,
    overallChroma,
    frames: Object.freeze(frames),
    events,
    registeredNoteEvents,
    registeredFrameShare,
    note: "Pitch classes use blended spectral and harmonic-salience evidence. Registered MIDI notes are conservative inferred candidates with octave/register; this is not a score transcription or authored notation. Bass is emitted only when low-frequency evidence clears its ambiguity gate."
  });
}

function downmixAudioBuffer(audioBuffer) {
  const channels = Math.max(1, audioBuffer.numberOfChannels || 1);
  const length = audioBuffer.length;
  const mono = new Float32Array(length);
  for (let channel = 0; channel < channels; channel += 1) {
    const data = audioBuffer.getChannelData(channel);
    for (let i = 0; i < length; i += 1) mono[i] += data[i] / channels;
  }
  return mono;
}

export async function analyzeLocalAudioFile(file, options = {}) {
  if (classifyLocalMusicFile(file) !== "audio") throw new TypeError("file is not recognized as audio");
  if (Number(file.size) > 64 * 1024 * 1024) throw new RangeError("Audio file exceeds the64MiB local input limit");
  const { signal } = options;
  const checkCancelled = () => {
    if (!signal?.aborted) return;
    const error = new Error("Local audio analysis was cancelled");
    error.name = "AbortError";
    throw error;
  };
  checkCancelled();
  const AudioContextImpl = options.AudioContextImpl || globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContextImpl) throw new Error("Web Audio decoding is unavailable in this browser");
  const context = new AudioContextImpl();
  let closing;
  const closeContext = () => {
    if (typeof context.close === "function" && !closing) closing = Promise.resolve().then(() => context.close()).catch(() => {});
    return closing;
  };
  signal?.addEventListener("abort", closeContext, { once: true });
  try {
    const bytes = await file.arrayBuffer();
    if(bytes.byteLength > 64 * 1024 * 1024) throw new RangeError("Audio file exceeds the64MiB local input limit");
    checkCancelled();
    const sourceDigest = await crypto.subtle.digest("SHA-256", bytes);
    checkCancelled();
    const sourceId = `sha256:${Array.from(new Uint8Array(sourceDigest), byte => byte.toString(16).padStart(2, "0")).join("")}`;
    const decoded = await context.decodeAudioData(bytes.slice(0));
    checkCancelled();
    if(!Number.isFinite(decoded.length)||decoded.length<=0||decoded.length>32000000||decoded.length*Math.max(1,decoded.numberOfChannels)>64000000)throw new RangeError("Decoded audio exceeds the bounded32-million-frame/64-million-channel-sample budget");
    const mono = downmixAudioBuffer(decoded);
    const {analyzePcmOffThread}=await import("./audio-worker-client.js");
    const analysis=await analyzePcmOffThread(mono,decoded.sampleRate,options);
    checkCancelled();
    return Object.freeze({ ...analysis, sourceId });
  } catch (error) {
    checkCancelled();
    if (error?.name === "AbortError") throw error;
    throw new Error(`Could not decode this audio file locally: ${error?.message || error}`);
  } finally {
    signal?.removeEventListener("abort", closeContext);
    await closeContext();
  }
}
