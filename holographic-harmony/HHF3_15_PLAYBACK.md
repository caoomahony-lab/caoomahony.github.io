# Holographic Harmony 3.15 · Playback

Choose a piece in the visualizer or open music from your device. The two demos use their bundled audio. Imported recordings play directly. All 22 bundled piano scores and supported MIDI, MusicXML and MXL imports get a synthesized track. Compare artists keeps short previews. Choose View there to study the full score.

| Action | Control | Shortcut |
| --- | --- | --- |
| Play or pause | Round play button | Space |
| Previous or next attack | Buttons beside Play | Left or right arrow |
| Mark a passage | Set A, then Set B | [ then ] |
| Toggle repeat | Loop | L |
| Change speed | 0.5× to 1.5× | Speed selector |
| Start over and clear marks | Restart | Restart button |

Shortcuts apply outside editable fields and interactive controls. B must be at least a quarter of a second after A. Seeking outside the loop disables it and retains both marks. A new piece clears the marks. Failed imports restore the preceding track paused. The playback rate stays in effect until changed or the page reloads.

## Local use

Run `npm ci`, `npm run check` and `npm run portable` with Node 22 or 24 in this folder. Save the generated standalone HTML from dist and open it in a recent desktop Chrome or Edge. It contains the same application, background workers, demos, piano scores, credits and 500 reference descriptors. It requires no server, API key or subscription. The 500 comparison descriptors contain no playback data.

Use **Back up or restore saved work** to move saved records between the hosted app and a local copy. Browser storage is specific to the site or file location. Keep original music files separately. Local playback does not upload a file. External credit links are optional.

## Scope

- A worker renders a mono 24 kHz PCM track. MIDI velocity is used when available. Adjacent tie continuations in one part, staff and voice sustain without a second attack. Unsupported durations and failed synthesis leave analysis available.
- The renderer follows the imported note timeline. Timbre, pedaling, repeats, grace notes without duration and performance expression may differ from a recording. Rendering supports up to one hour and six summed voice-hours per score. Browser audio and frame timing set the practical loop precision.
- The same media clock drives the notation clock, current pitches, chord timeline and transport. Recording pitches remain estimates. The speed selector requests pitch preservation from the browser.
- For scores over 1,200 events the player prepares the comparison descriptor first. Select **Build full harmonic analysis** in the saved music panel to generate the expanded analysis and exports. The worker calculates the chord timeline separately. The analyzer keeps the existing scores, ranking criteria and tied interpretations.
- Credits and terms for the piano examples and reference index are in public/artists/NOTICE.md and public/catalog/pdmx-v9/NOTICE.md. The ASAP material is for noncommercial use under CC BY-NC-SA 4.0.

## Verification

The playback tests cover rendered pitch, silence, duration, ties, velocity, cancellation, attack navigation, loop boundaries, reference switching, MIDI and MusicXML audio URLs, and descriptor parity. Run the full test suite after editing. For browser acceptance, play a piano score, seek into a chord, slow playback, loop a passage and switch repeatedly between two scores. Try an invalid score and confirm that the previous piece, position and export are still available. Repeat on a small screen and with the standalone HTML disconnected from the network.
