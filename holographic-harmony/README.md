# Holographic Harmony Visualizer

A browser visualizer for a time-varying twelve-pitch harmonic field. The application is modeled on the August 2026 *Holographic Harmony: Harmonic Geometry, Complementary Pitch Fields, and Transformative Tonality* framework.

## Core model

The registered score is retained internally, while the main display collapses octave-equivalent notes into `Z12` pitch classes. A defined local active field `F` and its exact chromatic complement `S = Z12 \\ F` are displayed simultaneously.

Visual semantics:

- **red** — member of the active field; brightness follows recent structural/activity weight
- **blue** — member of the exact shadow field; blue does not mean "wrong"
- **white flash** — a recent entry of a shadow pitch into sounding material
- **crystallization candidate** — contextual support for a configured latent center; explicitly interpretive

The application preserves the distinction between exact set arithmetic and tonal interpretation.

## Included paper regression fixture

The built-in demo starts from the B-Lydian/F# pitch-class collection:

`B C# D# E# F# G# A#`

Its exact five-note complement is:

`C D E G A`

The demo first admits those shadow classes in the paper sequence:

`D → A → E → C → G`

This is used as a regression fixture, not as a claim that every composition follows that sequence.

## Run locally

```bash
npm install
npm test
npm run dev
```

Production verification:

```bash
npm run check
```

## Architecture

- `src/music` — MusicXML and tempo-map parsing
- `src/theory` — pitch classes, active/shadow fields, activity, admissions, candidate inference
- `src/visualization` — fixed-size pitch circle and timeline
- `src/app` — lifecycle, atomic track changes, playback-linked rendering
- `public/tracks` — demo track and manifest
- `observable` — deployment adapter and handoff instructions
- `tests` — deterministic regression tests

Observable is intentionally not a dependency of the analysis engine.

## Song switching

Each load increments a generation token, aborts the previous fetch, pauses playback, clears state, and rejects stale asynchronous results. One HTML audio element supplies the authoritative playback clock.

## Current limitations

This release does not perform audio-only polyphonic transcription. MusicXML is authoritative for pitches and score timing. Candidate center/scale inference is deliberately lightweight and should be treated as analytical assistance rather than ground truth.


## Note clock · HHF-3.12

The default clock separates the song's key, sounding pitches and remembered chromatic use. Key notes remain red, the tonic has an extra red ring, and sounding notes have a separate pale outline. Outside notes flash white on their first entrance. After two separate entrances they retain an amber song-color marker, even through long rests; this is evidence of repeated use, not a claim of harmonic function or a mistake detector. Simultaneous octave/voice doubling and tied continuations do not inflate recurrence. Backward seeking reconstructs the history only through that position.

Select a note on the clock or open “Key & note roles.” “Song color” retains an intentional single-use note after its first use; “Transient / mistake” excludes that pitch class from automatic memory. This classification is a user interpretation for the pitch class across the composition, not an automatic deletion or correction of a particular performance event. Original score/audio evidence and canonical admissions stay unchanged.

The key starts from a declared reference when available, otherwise the existing opening-window estimator, explicitly labeled editable. Passing tones, borrowed chords and local hypotheses do not automatically change it. “Set song key” chooses the reference for the whole composition. “Confirm modulation here” records a new reference from the selected playback time, preserving earlier sections. This release does not claim automatic validated modulation detection. Undo and reset are available. The original adaptive field remains under the Clock view selector.

Clock choices are saved per source ID in `harmonic-savant:note-clock-choices:v1` and included by the existing workspace backup. Invalid/unknown stored records and failed writes are reported rather than silently overwritten. No music is uploaded by the clock. These view choices do not rewrite frozen fingerprint/HIR exports or tune comparison results.

## HHF-3.13 · score timing and audio analysis

Notes inside braces start together. For example, E → {C + G} → A means E first, C and G together, then A. The dot marks at least two distinct entrances in the last eight seconds. Octave doublings and ties do not count as new attacks. Song colors still describe the whole piece.

Confirming a modulation begins a fresh count for the current section. The paper demo keeps its original reference and its own order check, including when you change the key. The legacy view uses the original field display. A sustained note contributes to activity through its release.

The MusicXML reader retains the written pitch and applies part and staff transposition for sounding analysis. Written tempo marks use beat units and dots. Explicit playback tempo takes precedence. The original MusicXML download stays unchanged. Reopen the original score to apply corrected pitch and timing rules to old imports. Version 1 analysis files are checked under their original counting rules before rebuilding the admission history from the stored events. Old exports cannot recover notation missing from their stored events.

Audio analysis combines short windows for upper pitches with longer windows for low pitches. It remains an estimate. Long recordings use a bounded number of frames, so closely spaced changes may still be missed. Explicit windowSize or multiResolution set to false keeps single-window analysis available to callers.

Browsers supporting gzip compression offer a smaller .json.gz download next to the standard harmonic analysis export. Unzip it to obtain the same JSON values.

## Full-score playback · HHF-3.15

[Playback controls, local use and verification](HHF3_15_PLAYBACK.md)
