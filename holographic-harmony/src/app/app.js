import { synthesize } from "../playback/score-sound.js";
import { addPianoScores, openPianoScore } from "../playback/score-library.js";
import { PracticeControls } from "../playback/practice.js";
import { parseMusicXML } from "../music/musicxml.js";
import { analyzeLocalAudioFile, classifyLocalMusicFile } from "../music/local-audio.js";
import { prepareLocalScoreFile } from "../music/score-io.js";
import { complementField, fieldLabel, validatePartition } from "../theory/fields.js";
import { computePitchClassActivity } from "../theory/activity.js";
import { formatAdmissions } from "../theory/admissions.js";
import { admissionView } from "./admission-view.js";
import { inferScaleCandidates } from "../theory/inference.js";
import { pitchClassName } from "../theory/pitch.js";
import { PitchCircle } from "../visualization/pitch-circle.js";
import { HolographicTimeline } from "../visualization/timeline.js";
import { NoteClockMemory, initialClockKey } from "../visualization/note-clock-state.js";
import { NoteClockControls } from "./note-clock-controls.js";

const LOCAL_TRACK_ID = "__local_music__";
const LOCAL_FILE_ACCEPT = "audio/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,.webm,.musicxml,.xml,.mxl,.mid,.midi";

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const s = Math.max(0, seconds);
  const m = Math.floor(s / 60);
  return `${m}:${Math.floor(s % 60).toString().padStart(2, "0")}`;
}

function create(tag, className, text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export class HolographicHarmonyApp {
  constructor(root, tracks) {
    this.root = root;
    this.tracks = tracks;
    this.generation = 0;
    this.abortController = null;
    this.raf = null;
    this.notes = [];
    this.currentTrack = null;
    this.activeField = [];
    this.shadowField = [];
    this.duration = 0;
    this.lastRenderTime = -1;
    this.localFile = null;
    this.localObjectUrl = null;
    this.scoreExport = null;
    this.pianoScores=new Map();
    this.buildUI();
    this.bindEvents();
  }

  buildUI() {
    this.root.innerHTML = "";
    this.root.classList.add("hhv-app");

    const header = create("header", "hhv-header");
    const heading = create("div", "hhv-heading");
    heading.append(create("h1", "", "Holographic Harmony"));
    this.status = create("div", "status-pill", "READY");
    header.append(heading, this.status);

    const controls = create("section", "controls-panel");
    const selectorWrap = create("label", "track-selector");
    selectorWrap.append(create("span", "control-label", "Piece"));
    this.trackSelect = create("select", "");
    for (const track of this.tracks) {
      const option = document.createElement("option");
      option.value = track.id;
      option.textContent = track.title;
      this.trackSelect.appendChild(option);
    }
    selectorWrap.appendChild(this.trackSelect);

    const sourceActions = create("div", "source-actions");
    this.openFileButton = create("button", "open-file-button", "Open music");
    this.openFileButton.type = "button";
    this.openFileButton.setAttribute("aria-label", "Open music from this device");
    this.fileInput = document.createElement("input");
    this.fileInput.type = "file";
    this.fileInput.accept = LOCAL_FILE_ACCEPT;
    this.fileInput.className = "local-file-input";
    this.fileInput.setAttribute("aria-label", "Choose a local music file");
    this.modeBadge = create("div", "mode-badge", "PAPER MODE");
    sourceActions.append(this.openFileButton, this.fileInput, this.modeBadge);
    controls.append(selectorWrap, sourceActions);

    this.sourceNote = create("div", "local-source-note", "Open local audio, MusicXML/XML, compressed MXL, or MIDI. Processing stays in this browser and is not uploaded by Harmonic Savant.");

    this.converterPanel = create("section", "score-converter");
    this.converterTitle = create("div", "score-converter-title", "BUILT-IN MUSICXML CONVERTER");
    this.exportMusicXmlButton = create("button", "open-file-button score-export-button", "Export MusicXML");
    this.exportMusicXmlButton.type = "button";
    this.exportMusicXmlButton.disabled = true;
    this.exportMusicXmlButton.setAttribute("aria-label", "Export or extract MusicXML from the loaded score file");
    this.converterStatus = create("div", "score-converter-status", "Open .mxl, .mid/.midi, .musicxml, or .xml to enable local MusicXML export. Audio → MusicXML is intentionally unavailable until registered-note transcription is reliable.");
    this.converterPanel.append(this.converterTitle, this.exportMusicXmlButton, this.converterStatus);

    const visualGrid = create("section", "visual-grid");
    const circleCard = create("div", "circle-card");
    const circleHost = create("div", "circle-host");
    circleCard.appendChild(circleHost);
    this.pitchCircle = new PitchCircle(circleHost);
    const legend = create("div", "clock-legend");
    for (const [kind, text] of [["key", "Key notes"], ["color", "Song color"], ["transient", "One-off flash"], ["sounding", "Sounding now"]]) {
      const item = create("span", `clock-legend-item clock-legend-${kind}`);
      item.append(create("i", ""), document.createTextNode(text)); legend.append(item);
    }
    this.clockLegend = legend;
    circleCard.append(legend);

    const side = create("aside", "diagnostics");
    side.innerHTML = `
      <div class="diag-block"><div class="diag-label">CURRENT FIELD</div><div class="diag-value" data-field>—</div></div>
      <div class="diag-block"><div class="diag-label">ACTIVE F</div><div class="diag-notes" data-active>—</div></div>
      <div class="diag-block"><div class="diag-label">SHADOW S</div><div class="diag-notes shadow" data-shadow>—</div></div>
      <div class="diag-block"><div class="diag-label">ADMISSIONS</div><div class="diag-notes" data-admissions>—</div><div class="diag-sub" data-order></div><div class="diag-sub">+ means together. An arrow means later. • marks repeated entrances in the last 8 seconds.</div></div>
      <div class="diag-block"><div class="diag-label">CENTER CANDIDATES</div><div data-candidates></div></div>
      <div class="diag-block"><div class="diag-label">CRYSTALLIZATION</div><div class="diag-value" data-crystallization>—</div><div class="diag-sub">Interpretive candidate, not a measured fact.</div></div>
    `;
    this.fieldEl = side.querySelector("[data-field]");
    this.activeEl = side.querySelector("[data-active]");
    this.shadowEl = side.querySelector("[data-shadow]");
    this.admissionsEl = side.querySelector("[data-admissions]");
    this.orderEl = side.querySelector("[data-order]");
    this.candidatesEl = side.querySelector("[data-candidates]");
    this.crystallizationEl = side.querySelector("[data-crystallization]");
    this.noteClockControls = new NoteClockControls({getSession: () => {
      if (!this.currentTrack) return null;
      this.noteClockAt(Math.max(0, this.lastRenderTime)); return this.noteClockSession;
    }, onChange: () => this.renderAt(Math.max(0, this.lastRenderTime), true)});
    this.pitchCircle.onSelect = pc => this.noteClockControls.selectNote(pc);
    side.prepend(this.noteClockControls.root);
    visualGrid.append(circleCard, side);

    const transport = create("section", "transport");
    this.playButton = create("button", "play-button", "▶");
    this.playButton.type = "button";
    this.playButton.setAttribute("aria-label", "Play");
    this.timeEl = create("div", "time-readout", "0:00 / 0:00");
    this.seek = document.createElement("input");
    this.seek.type = "range";
    this.seek.setAttribute("aria-label", "Playback position");
    this.seek.min = "0";
    this.seek.max = "1000";
    this.seek.value = "0";
    this.seek.className = "seek";
    transport.append(this.playButton, this.seek, this.timeEl);

    const timelineCard = create("section", "timeline-card");
    const timelineTitle = create("div", "timeline-title", "FIELD TIMELINE · shadow admissions marked above line");
    this.timelineCanvas = create("canvas", "timeline-canvas");
    timelineCard.append(timelineTitle, this.timelineCanvas);

    this.audio = document.createElement("audio");
    this.audio.preload = "metadata";
    this.practice=new PracticeControls(this,transport);
    this.status.setAttribute("role","status");
    this.trackSelect.setAttribute("aria-label","Piece");
    this.playButton.title="Play or pause (Space)";
    const help=create("details","player-help");
    help.append(create("summary","","Playback guide"),create("p","","Choose a piano score or open your own MIDI, MusicXML, MXL or audio file. Scores use synthesized sound. The clock follows the score or the estimated pitches of a recording. Files stay on your device."),
      create("p","","Space plays or pauses. The arrows step through note attacks. Set A and B to repeat a passage. The [ and ] keys mark the same points. L toggles the loop. Seeking outside the loop turns it off."),
      create("p","","Piano scores from the ASAP dataset by Foscarin, McLeod, Rigaux, Jacquemard and Sakai. CC BY-NC-SA 4.0. See Compare artists for credits."));
    header.append(help);

    const footer = create("footer", "hhv-footer");
    footer.textContent = "Measured score facts, inferred audio features, exact set relations, and tonal interpretation are labeled separately.";

    this.root.append(header, controls, transport, this.sourceNote, visualGrid, timelineCard, this.converterPanel, this.audio, footer);
    this.timeline = new HolographicTimeline(this.timelineCanvas, (seconds) => this.seekTo(seconds));
  }

  bindEvents() {
    this.trackSelect.addEventListener("change", () => {
      if(this.pianoScores.has(this.trackSelect.value)) {
        openPianoScore(this,this.trackSelect.value);
      } else if (this.trackSelect.value === LOCAL_TRACK_ID && this.localFile) {
        this.loadLocalFile(this.localFile);
      } else {
        this.loadTrack(this.trackSelect.value);
      }
    });
    this.openFileButton.addEventListener("click", () => this.fileInput.click());
    this.exportMusicXmlButton.addEventListener("click", () => this.downloadScoreExport());
    this.fileInput.addEventListener("change", async () => {
      const file = this.fileInput.files?.[0] || null;
      this.fileInput.value = "";
      if (!file) return;
      await this.loadLocalFile(file);
    });
    this.playButton.addEventListener("click", async () => {
      if (!this.currentTrack || this.playButton.disabled) return;
      if (this.audio.paused) {
        const generation = this.generation;
        const loop=this.practice.loop;
        if(loop.active && !loop.contains(this.scoreTime())) this.seekTo(loop.a);
        try { await this.audio.play(); }
        catch (error) {
          if (generation !== this.generation || error.name==="AbortError") return;
          this.status.textContent = "PLAYBACK UNAVAILABLE";
          this.sourceNote.textContent = `Playback could not start: ${error.message}. You can still explore the chord timeline.`;
        }
      } else {
        this.audio.pause();
      }
    });
    this.seek.addEventListener("input", () => {
      const ratio = Number(this.seek.value) / 1000;
      this.seekTo(ratio * this.duration);
    });
    this.audio.addEventListener("play", () => {
      if(!this.currentTrack || this.audio.paused) return;
      if(this.status.textContent==="PLAYBACK UNAVAILABLE") this.status.textContent="READY";
      this.onPlaybackStart?.();
      this.playButton.textContent = "❚❚";
      this.playButton.setAttribute("aria-label", "Pause");
      this.startAnimation();
    });
    this.audio.addEventListener("pause", () => {
      if(!this.audio.paused) return;
      this.playButton.textContent = "▶";
      this.playButton.setAttribute("aria-label", "Play");
      this.stopAnimation();
      if(this.currentTrack && this.audio.readyState && !this.audio.seeking && !this.audio.ended)
        this.renderAt(this.scoreTime(), true);
    });
    this.audio.addEventListener("error",()=>{
      if(!this.currentTrack?.audio || !this.audio.error) return;
      this.status.textContent="PLAYBACK UNAVAILABLE";
      this.playButton.disabled=true;
      this.sourceNote.textContent="The browser could not decode this audio. The clock and score timeline still work.";
    });
    this.audio.addEventListener("ended", () => {
      if(!this.currentTrack || !this.audio.ended) return;
      if(this.practice.loop.active) {
        this.seekTo(this.practice.loop.a);
        this.playButton.click();
        return;
      }
      this.playButton.textContent = "▶";
      this.playButton.setAttribute("aria-label", "Play");
      this.stopAnimation();
      this.renderAt(this.duration, true);
    });
  }

  async initialize() {
    const opening=this.trackSelect.value || this.tracks[0].id;
    addPianoScores(this).catch(()=>{this.trackSelect.title="Piano library unavailable. Demos and local files are still supported.";});
    await this.loadTrack(opening);
  }

  ensureLocalOption(fileName) {
    let option = Array.from(this.trackSelect.options).find((item) => item.value === LOCAL_TRACK_ID);
    if (!option) {
      option = document.createElement("option");
      option.value = LOCAL_TRACK_ID;
      this.trackSelect.appendChild(option);
    }
    option.textContent = `Local · ${fileName}`;
    this.trackSelect.value = LOCAL_TRACK_ID;
  }

  releaseLocalObjectUrl() {
    if (!this.localObjectUrl) return;
    if (this.localObjectUrl !== this.loadSession?.state.localObjectUrl) URL.revokeObjectURL(this.localObjectUrl);
    this.localObjectUrl = null;
  }

  captureLoadSession() {
    if (!this.currentTrack || !this.notes?.length) return null;
    const keys = ["currentTrack", "notes", "activeField", "shadowField", "duration", "localObjectUrl", "scoreExport", "scoreSourceId",
      "audioSourceId", "currentCollection", "audioHarmony", "scoreHarmony", "harmonicIR", "currentHarmonicState", "audioReferenceScore", "audioScoreComparison", "currentLocalFile", "noteClockSession"];
    return { state: Object.fromEntries(keys.map(key => [key, this[key]])), time: Math.max(0, this.lastRenderTime ?? this.audio.currentTime ?? 0),
      loop:{...this.practice?.loop}, localFile:this.localFile, exportLabel:this.exportMusicXmlButton?.textContent,
      audioSrc: this.currentTrack.audio || "", playDisabled: this.playButton.disabled,
      sourceText: this.sourceNote.textContent, modeText: this.modeBadge.textContent, converterText: this.converterStatus?.textContent };
  }

  commitLoadSession(file = null) {
    const previousUrl = this.loadSession?.state.localObjectUrl;
    if (previousUrl && previousUrl !== this.localObjectUrl) URL.revokeObjectURL(previousUrl);
    this.loadSession = null; this.currentLocalFile = file;
    if(file && this.currentTrack?.id===LOCAL_TRACK_ID) this.localFile=file;
    this.practice?.load(this.notes);
    this.onLoadCommitted?.();
  }

  recoverLoadFailure(error, generation) {
    if (generation !== this.generation || !this.loadSession) return false;
    const saved = this.loadSession; this.loadSession = null;
    if (this.localObjectUrl && this.localObjectUrl !== saved.state.localObjectUrl) URL.revokeObjectURL(this.localObjectUrl);
    Object.assign(this, saved.state);
    this.localFile = saved.localFile;
    this.audio.pause();
    if (saved.audioSrc) this.audio.src = saved.audioSrc; else this.audio.removeAttribute?.("src");
    this.audio.load();
    const restoreTime = () => { if (generation === this.generation && this.currentTrack === saved.state.currentTrack && saved.audioSrc) this.audio.currentTime = saved.time + Number(this.currentTrack.audioOffset || 0); };
    this.audio.addEventListener?.("loadedmetadata", restoreTime, { once: true });
    try { restoreTime(); } catch { /* Metadata handler restores the time once the recording is ready. */ }
    this.playButton.disabled = saved.playDisabled;
    if(this.localFile) this.ensureLocalOption?.(this.localFile.name);
    else this.trackSelect.querySelector?.(`option[value="${LOCAL_TRACK_ID}"]`)?.remove();
    this.trackSelect.value = this.currentTrack.id;
    this.practice?.load(this.notes,saved.loop);
    if(saved.exportLabel) this.exportMusicXmlButton.textContent=saved.exportLabel;
    this.modeBadge.textContent = saved.modeText;
    this.lastRenderTime = saved.time;
    this.exportMusicXmlButton.disabled = !this.scoreExport?.xml;
    if (this.converterStatus) this.converterStatus.textContent = saved.converterText || "";
    this.status.textContent = "READY · PREVIOUS SONG";
    this.sourceNote.textContent = `Import failed: ${error.message}. The previous song is restored and paused. ${saved.sourceText}`;
    this.root.dispatchEvent(new CustomEvent("harmonic-savant:source-restored", { bubbles: true }));
    if(!this.scoreHarmony && this.currentTrack.scoreSourceFormat) this.prepareScoreTimeline?.();
    else this.renderHarmonicTimeline?.();
    this.renderAt(saved.time, true);
    return true;
  }

  clearScoreExport(message = "Open .mxl, .mid/.midi, .musicxml, or .xml to enable local MusicXML export. Audio → MusicXML is intentionally unavailable until registered-note transcription is reliable.") {
    this.scoreExport = null;
    if (this.exportMusicXmlButton) {
      this.exportMusicXmlButton.disabled = true;
      this.exportMusicXmlButton.textContent = "Export MusicXML";
    }
    if (this.converterStatus) this.converterStatus.textContent = message;
  }

  setScoreExport(prepared) {
    this.scoreExport = Object.freeze({
      xml: prepared.exportXml,
      filename: prepared.exportFilename,
      semantics: prepared.exportSemantics
    });
    this.exportMusicXmlButton.disabled = false;
    this.exportMusicXmlButton.textContent = prepared.exportLabel || "Export MusicXML";
    this.converterStatus.textContent = `${prepared.note} Export: ${prepared.exportSemantics}.`;
  }

  downloadScoreExport() {
    if (!this.scoreExport?.xml) return;
    const blob = new Blob([this.scoreExport.xml], { type: "application/vnd.recordare.musicxml+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = this.scoreExport.filename || "harmonic-savant.musicxml";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  beginLoad(status = "LOADING") {
    this.loadSession = this.captureLoadSession() || this.loadSession;
    const generation = ++this.generation;
    this.stopAnimation();
    this.audio.pause();
    this.abortController?.abort();
    this.abortController = new AbortController();
    this.status.textContent = status;
    this.currentTrack = null;
    if(this.sourceNote) this.sourceNote.title="";
    this.practice?.reset();
    this.playButton.textContent="▶";
    this.playButton.setAttribute?.("aria-label","Play");
    this.scoreSourceId = null;
    this.audioSourceId = null;
    this.notes = [];
    this.noteClockSession = null;
    this.noteClockControls?.clear();
    this.activeField = [];
    this.shadowField = [];
    this.duration = 0;
    this.lastRenderTime = -1;
    this.playButton.disabled = true;
    this.clearScoreExport();
    this.resetDiagnostics();
    this.root.dispatchEvent(new CustomEvent("harmonic-savant:source-loading", { bubbles: true }));
    return generation;
  }

  async loadTrack(trackId) {
    const track = this.tracks.find((t) => t.id === trackId);
    if (!track) throw new Error(`Unknown track: ${trackId}`);

    const generation = this.beginLoad("LOADING");
    this.releaseLocalObjectUrl();
    this.sourceNote.title="";
    this.sourceNote.textContent = "Choose a demo or one of 22 piano scores. Open your own audio, MIDI, MusicXML or MXL to play it locally.";

    try {
      const scoreResponse = await fetch(track.score, { signal: this.abortController.signal });
      if (!scoreResponse.ok) throw new Error(`Score load failed (${scoreResponse.status})`);
      const xml = await scoreResponse.text();
      if (generation !== this.generation) return;
      const parsed = parseMusicXML(xml);
      if (generation !== this.generation) return;

      this.notes = parsed.notes;
      const paperField = track.analysis?.field?.pcs;
      if (paperField?.length) this.activeField = [...paperField];
      else {
        const initialActivity = computePitchClassActivity(this.notes, Math.min(6, parsed.durationSeconds));
        this.activeField = inferScaleCandidates(initialActivity.raw, 1)[0]?.pcs || [0, 2, 4, 5, 7, 9, 11];
      }
      this.shadowField = complementField(this.activeField);
      const partition = validatePartition(this.activeField, this.shadowField);
      if (!partition.valid) throw new Error("Active/shadow partition failed Z12 invariant");

      this.currentTrack = track;
      this.modeBadge.textContent = track.analysis?.mode === "adaptive" ? "ADAPTIVE MODE" : "PAPER MODE";
      this.audio.src = track.audio;
      this.audio.currentTime = 0;
      this.audio.load();
      this.duration = Math.max(parsed.durationSeconds, Number(track.durationHint || 0));
      this.playButton.disabled = false;
      this.status.textContent = "READY";
      this.renderAt(0, true);
      this.publishScoreFingerprint(parsed.eventsV1, { title: track.title, sourceId: `demo:${track.id}`, sourceFormat: "musicxml" });
      this.commitLoadSession();
    } catch (error) {
      if (generation !== this.generation || error?.name === "AbortError") return;
      if (this.recoverLoadFailure(error, generation)) return;
      console.error(error);
      this.status.textContent = "ERROR";
      this.fieldEl.textContent = error.message;
    }
  }

  async loadLocalFile(file) {
    const kind = classifyLocalMusicFile(file);
    if (kind === "audio") return this.loadLocalAudio(file);
    if (kind === "musicxml" || kind === "mxl" || kind === "midi") return this.loadLocalScore(file);
    const error = new Error("Unsupported local file. Choose browser-decodable audio, .musicxml/.xml, .mxl, .mid, or .midi.");
    this.sourceNote.textContent = `${error.message}${this.currentTrack ? " The current piece remains loaded." : ""}`;
    return null;
  }

  async loadLocalAudio(file) {
    const generation = this.beginLoad("ANALYZING");
    this.releaseLocalObjectUrl();
    this.ensureLocalOption(file.name || "local audio");
    this.modeBadge.textContent = "LOCAL AUDIO · INFERRED";
    this.sourceNote.textContent = `Analyzing ${file.name} locally. Audio-derived pitch classes are inferred evidence, not score transcription.`;

    try {
      const analysis = await analyzeLocalAudioFile(file, { signal: this.abortController?.signal });
      if (generation !== this.generation) return;
      const overallCandidate = inferScaleCandidates(analysis.overallChroma, 1)[0];
      this.notes = [...analysis.events];
      this.audioSourceId = analysis.sourceId;
      this.activeField = overallCandidate?.pcs ? [...overallCandidate.pcs] : [0, 2, 4, 5, 7, 9, 11];
      this.shadowField = complementField(this.activeField);
      const partition = validatePartition(this.activeField, this.shadowField);
      if (!partition.valid) throw new Error("Active/shadow partition failed Z12 invariant");

      this.localObjectUrl = URL.createObjectURL(file);
      this.currentTrack = Object.freeze({
        id: LOCAL_TRACK_ID,
        title: file.name,
        audio: this.localObjectUrl,
        audioOffset: 0,
        durationHint: analysis.durationSeconds,
        local: true,
        evidenceClass: analysis.evidenceClass,
        analysis: Object.freeze({ mode: "adaptive" })
      });
      this.audio.src = this.localObjectUrl;
      this.audio.currentTime = 0;
      this.audio.load();
      this.duration = analysis.durationSeconds;
      this.playButton.disabled = false;
      this.status.textContent = "READY";
      this.clearScoreExport(
        `Registered-note beta: ${analysis.registeredNoteEvents.length} inferred note events with octave/register across ${Math.round(analysis.registeredFrameShare * 100)}% of analysis frames. Audio → MusicXML remains disabled until rhythm/voice quantization is reliable.`
      );
      this.sourceNote.textContent = `${file.name} · analyzed locally · ${analysis.frameCount} frames · ${analysis.registeredNoteEvents.length} inferred registered-note events · inferred-from-audio evidence. Nothing was uploaded by Harmonic Savant.`;
      this.renderAt(0, true);
      this.commitLoadSession(file);
    } catch (error) {
      if (generation !== this.generation) return;
      if (this.recoverLoadFailure(error, generation)) return;
      console.error(error);
      this.status.textContent = "ERROR";
      this.fieldEl.textContent = error.message;
      this.sourceNote.textContent = `${error.message} Some protected/DRM library tracks cannot be opened by a web browser.`;
    }
  }

  async loadLocalMusicXML(file) {
    return this.loadLocalScore(file);
  }

  async loadLocalScore(file,libraryId=null) {
    const generation = this.beginLoad("CONVERTING SCORE");
    this.releaseLocalObjectUrl();
    if(libraryId) this.trackSelect.value=libraryId;
    else this.ensureLocalOption(file.name || "local score");
    this.sourceNote.textContent = `Reading ${file.name} locally.`;

    try {
      const prepared = await prepareLocalScoreFile(file, globalThis.DOMParser, {
        trackId: `local:${file.name}`
      });
      if (generation !== this.generation) return;
      const digest = await globalThis.crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      if (generation !== this.generation) return;
      const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
      const parsed = prepared.parsed;
      let sound=null, soundError="";
      this.status.textContent="PREPARING SOUND";
      this.sourceNote.textContent="Synthesizing "+file.name+" locally…";
      try {
        sound=await synthesize(parsed.notes,parsed.durationSeconds,this.abortController?.signal);
      } catch(error) { soundError=error.message; }
      if(generation!==this.generation) return;
      this.notes=[...parsed.notes];
      if(sound) this.localObjectUrl=URL.createObjectURL(sound);
      const initialActivity = computePitchClassActivity(this.notes, Math.min(8, parsed.durationSeconds));
      this.activeField = inferScaleCandidates(initialActivity.raw, 1)[0]?.pcs || [0, 2, 4, 5, 7, 9, 11];
      this.shadowField = complementField(this.activeField);
      const partition = validatePartition(this.activeField, this.shadowField);
      if (!partition.valid) throw new Error("Active/shadow partition failed Z12 invariant");

      this.currentTrack = Object.freeze({
        id: libraryId || LOCAL_TRACK_ID,
        library: !!libraryId,
        title: file.name,
        audio: this.localObjectUrl || null,
        audioOffset: 0,
        durationHint: parsed.durationSeconds,
        local: true,
        evidenceClass: prepared.evidenceClass,
        scoreSourceFormat: prepared.sourceFormat,
        exportSemantics: prepared.exportSemantics,
        analysis: Object.freeze({ mode: "adaptive" })
      });
      this.setScoreExport(prepared);
      this.modeBadge.textContent = prepared.sourceFormat === "midi"
        ? "LOCAL MIDI · ENCODED"
        : prepared.sourceFormat === "mxl"
          ? "LOCAL MXL · EXTRACTED"
          : "LOCAL SCORE · MEASURED";
      if(sound) this.audio.src=this.localObjectUrl;
      else this.audio.removeAttribute("src");
      this.audio.load();
      this.duration = parsed.durationSeconds;
      this.playButton.disabled = !sound;
      this.status.textContent = !sound && typeof Worker==="function" ? "ANALYSIS ONLY" : "READY";
      if(libraryId) this.modeBadge.textContent="PIANO SCORE";
      const evidenceText = prepared.sourceFormat === "midi"
        ? "MIDI pitch/timing/velocity are encoded event data; notation and tonal context are generated/interpreted."
        : "Score note content is measured from MusicXML; tonal context remains interpretive.";
      this.sourceNote.textContent = `${parsed.notes.length.toLocaleString()} notes · ${sound?"Synthesized playback":"Playback unavailable. "+soundError} · ${libraryId?"ASAP · CC BY-NC-SA 4.0":"Local file"} · Chords are inferred.`;
      this.sourceNote.title=evidenceText;
      this.renderAt(0, true);
      this.publishScoreFingerprint(parsed.eventsV1, { title: file.name, sourceId: `sha256:${hash}`, sourceFormat: prepared.sourceFormat });
      this.commitLoadSession(file);
      return true;
    } catch (error) {
      if (generation !== this.generation) return;
      if (this.recoverLoadFailure(error, generation)) return;
      console.error(error);
      this.clearScoreExport(error.message);
      this.status.textContent = "ERROR";
      this.fieldEl.textContent = error.message;
      this.sourceNote.textContent = error.message;
    }
  }

  resetDiagnostics() {
    this.fieldEl.textContent = "—";
    this.activeEl.textContent = "—";
    this.shadowEl.textContent = "—";
    this.admissionsEl.textContent = "—";
    this.orderEl.textContent = "";
    this.candidatesEl.innerHTML = "";
    this.crystallizationEl.textContent = "—";
    this.seek.value = "0";
    this.timeEl.textContent = "0:00 / 0:00";
    this.timeline?.update({ duration: 1, time: 0, admissions: [] });
  }

  publishScoreFingerprint(events, { title, sourceId, sourceFormat }) {
    this.scoreSourceId = sourceId;
    if (this.noteClockSession) {
      this.noteClockControls?.attach(this.noteClockSession, sourceId);
      this.renderAt(Math.max(0, this.lastRenderTime), true);
    }
    this.root.dispatchEvent(new CustomEvent("harmonic-savant:score-ready", {
      bubbles: true, detail: { events, title, sourceId, sourceFormat,
        analysisOptions: { referenceCenterPc: this.currentTrack?.analysis?.field?.center ?? null,
          referenceField: this.currentTrack?.analysis?.field?.pcs ?? null } }
    }));
  }

  seekTo(seconds) {
    if (!this.currentTrack) return;
    const bounded = Math.max(0, Math.min(this.duration || 0, seconds || 0));
    this.practice?.onSeek(bounded);
    const offset = Number(this.currentTrack.audioOffset || 0);
    if(this.currentTrack.audio && !Number.isFinite(this.audio.duration)) {
      this.audio.currentTime=bounded+offset;
    } else if (Number.isFinite(this.audio.duration)) {
      this.audio.currentTime = Math.max(0, Math.min(this.audio.duration, bounded + offset));
    }
    this.renderAt(bounded, true);
  }

  scoreTime() {
    const offset = Number(this.currentTrack?.audioOffset || 0);
    return Math.max(0, (this.audio.currentTime || 0) - offset);
  }

  startAnimation() {
    this.stopAnimation();
    const generation = this.generation;
    const tick = () => {
      if (generation !== this.generation || this.audio.paused) return;
      if(!this.practice?.wrap()) this.renderAt(this.scoreTime());
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stopAnimation() {
    if (this.raf != null) cancelAnimationFrame(this.raf);
    this.raf = null;
  }

  noteClockAt(timeSeconds) {
    if (this.noteClockSession?.notes !== this.notes) {
      this.noteClockSession = { notes: this.notes, model: new NoteClockMemory(this.notes,
        initialClockKey(this.notes, this.currentTrack?.analysis?.field)), sourceId: null, time: timeSeconds };
    }
    const session = this.noteClockSession;
    session.time = timeSeconds;
    const sourceId = this.currentTrack?.local ? this.audioSourceId || this.scoreSourceId : `demo:${this.currentTrack?.id}`;
    this.noteClockControls?.attach(session, sourceId);
    const snapshot = session.model.at(timeSeconds);
    this.noteClockControls?.update(session, snapshot);
    return snapshot;
  }

  renderAt(timeSeconds, force = false) {
    if (!this.currentTrack) return;
    if (!force && Math.abs(timeSeconds - this.lastRenderTime) < 1 / 45) return;
    this.lastRenderTime = timeSeconds;

    const activity = computePitchClassActivity(this.notes, timeSeconds, this.currentTrack.analysis?.activity);
    let activeField = this.currentTrack.analysis?.field?.pcs || this.activeField;
    let currentFieldLabel = this.currentTrack.analysis?.field?.name || "Defined field";
    const candidates = inferScaleCandidates(activity.raw, 4);

    if (this.currentTrack.analysis?.mode === "adaptive" && candidates.length) {
      activeField = candidates[0].pcs;
      this.activeField = activeField;
      this.shadowField = complementField(activeField);
      currentFieldLabel = candidates[0].label;
    }
    const clock = this.noteClockAt(timeSeconds);
    const memoryView = this.noteClockControls.view.value !== "legacy";
    if (memoryView) {
      activeField = clock.key.pcs;
      currentFieldLabel = `${clock.key.label} · ${clock.key.basis}`;
      this.activeField = [...activeField]; this.shadowField = complementField(activeField);
    }
    const shadowField = complementField(activeField);
    const view = admissionView(this.notes, this.currentTrack.analysis, activeField, timeSeconds,
      memoryView ? clock.keySince : 0, activity.normalized);
    let { admissions, crystallization } = view;
    const latentCenter = this.currentTrack.analysis?.latentCenter;

    this.pitchCircle.update({
      activeField,
      activity,
      events: this.notes,
      timeSeconds,
      fieldLabel: currentFieldLabel,
      crystallization,
      clock: memoryView ? clock : null
    });

    this.fieldEl.textContent = currentFieldLabel;
    this.activeEl.textContent = fieldLabel(activeField);
    this.shadowEl.textContent = fieldLabel(shadowField);
    this.admissionsEl.textContent = formatAdmissions(admissions.ordered);
    this.orderEl.textContent = view.order;
    if (this.clockLegend) this.clockLegend.hidden = !memoryView;

    this.candidatesEl.innerHTML = "";
    for (const candidate of candidates.slice(0, 3)) {
      const row = create("div", "candidate-row");
      const label = create("span", "candidate-label", candidate.label);
      const bar = create("span", "candidate-bar");
      const fill = create("span", "candidate-fill");
      fill.style.width = `${Math.max(2, candidate.confidence * 100)}%`;
      bar.appendChild(fill);
      const pct = create("span", "candidate-pct", `${Math.round(candidate.confidence * 100)}%`);
      row.append(label, bar, pct);
      this.candidatesEl.appendChild(row);
    }

    if (crystallization) {
      this.crystallizationEl.textContent = `${view.separate ? "Original field · " : ""}${pitchClassName(latentCenter)} candidate · ${Math.round(crystallization.score * 100)}% support`;
    } else {
      this.crystallizationEl.textContent = "No latent center specified";
    }

    this.duration = Math.max(this.duration, Number.isFinite(this.audio.duration) ? this.audio.duration - Number(this.currentTrack.audioOffset || 0) : 0);
    this.timeEl.textContent = `${formatTime(timeSeconds)} / ${formatTime(this.duration)}`;
    this.seek.value = String(1000 * Math.min(1, this.duration ? timeSeconds / this.duration : 0));
    this.practice?.show(clock,timeSeconds);
    this.timeline.update({ duration: this.duration || 1, time: timeSeconds, admissions: admissions.ordered });
  }
}
