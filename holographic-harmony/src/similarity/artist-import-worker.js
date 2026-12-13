import { prepareLocalScoreFile } from "../music/score-io.js";
import { LiteDOMParser } from "../music/xml-lite.js";
import { deriveScoreComparison } from "./score-comparison.js";
import { asScore } from "./artist-comparison.js";
import { playbackNotes } from "../playback/artist-preview.js";

self.onmessage = async ({ data:file }) => {
  try {
    const { parsed, sourceFormat } = await prepareLocalScoreFile(file, LiteDOMParser);
    const events = parsed.eventsV1;
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    const sourceId = "sha256:" + Array.from(hash, v => v.toString(16).padStart(2,"0")).join("");
    const descriptor = deriveScoreComparison(events, { sourceId, sourceFormat });
    self.postMessage({work: asScore(file.name, descriptor, playbackNotes(events))});
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
