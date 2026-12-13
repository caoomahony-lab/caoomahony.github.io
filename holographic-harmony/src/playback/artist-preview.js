import { parseMidiFile } from "../music/midi.js";

export async function readReference(work) {
  if (!/^[0-9a-f]{40}$/.test(work.git)) throw new Error("Missing score reference.");
  const response = await fetch("./public/artists/asap/" + work.git + ".b64");
  if (!response.ok) throw new Error("Could not load the score.");
  const bytes = Uint8Array.from(atob((await response.text()).trim()), char => char.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const id = "sha256:" + Array.from(digest, n => n.toString(16).padStart(2,"0")).join("");
  if (id !== work.sourceId) throw new Error("Score checksum mismatch.");
  return bytes;
}

export const playbackNotes = events => events.filter(e => e.durationSec > 0)
  .map(e => [e.onsetSec,e.durationSec,e.midi]).sort((a,b) => a[0]-b[0]);

// One short preview at a time. Discard asynchronous loads after a switch.
export class ArtistPreview {
  constructor(onChange) {
    this.onChange = onChange;
    this.seq = 0;
  }
  stop() {
    this.seq++;
    clearTimeout(this.timer);
    if (this.audio) {
      this.audio.onended = this.audio.onerror = null;
      this.audio.pause();
      URL.revokeObjectURL(this.audio.src);
      this.audio = null;
    }
    this.context?.close().catch(() => {});
    this.context = null;
    this.playing = null;
    this.onChange();
  }
  async toggle(work) {
    const active = this.playing === work;
    this.stop();
    if (active) return;
    const seq = this.seq;
    this.playing = work;
    this.onChange();
    try {
      if (work.kind === "audio") {
        const audio = this.audio = new Audio(URL.createObjectURL(work.file));
        audio.onended = () => this.stop();
        audio.onerror = () => { if (seq === this.seq) { this.stop(); this.onChange("Recording could not be played."); } };
        await audio.play();
        if (seq === this.seq) this.timer = setTimeout(() => this.stop(), 18000);
        return;
      }
      const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!Context) throw new Error("Audio synthesis unavailable.");
      const ctx = this.context = new Context();
      await ctx.resume();
      if (seq !== this.seq) return;
      const notes = work.notes || playbackNotes(parseMidiFile(await readReference(work)).eventsV1);
      if (seq !== this.seq) return;
      const first = notes[0][0], start = ctx.currentTime + 0.06;
      const wave = ctx.createPeriodicWave(new Float32Array(6), Float32Array.from([0,1,.38,.18,.06,.025]));
      const limiter = ctx.createDynamicsCompressor();
      limiter.connect(ctx.destination);
      let last = 0, count = 0;
      for (const [onset, duration, midi] of notes) {
        const t = onset - first;
        if (t >= 18 || count >= 700) break;
        const end = Math.min(18, t + Math.max(0.04, duration));
        if (t < 0 || end-t < 0.02) continue;
        const osc = ctx.createOscillator(), envelope = ctx.createGain();
        osc.setPeriodicWave(wave);
        osc.frequency.value = 440 * 2 ** ((midi-69)/12);
        const gain = envelope.gain;
        gain.setValueAtTime(0, start+t);
        gain.linearRampToValueAtTime(.085, start+t+.008);
        gain.exponentialRampToValueAtTime(Math.max(.002,.054 * Math.exp(-1.4*(end-t))), start+end);
        gain.exponentialRampToValueAtTime(.0001, start+end+.13);
        osc.connect(envelope);
        envelope.connect(limiter);
        osc.start(start+t);
        osc.stop(start+end+.14);
        last = Math.max(last,end);
        count++;
      }
      this.timer = setTimeout(() => this.stop(), (last+.25)*1000);
    } catch (error) {
      if (seq === this.seq) { this.stop(); this.onChange(error.message); }
    }
  }
}
