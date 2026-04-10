# Dance Beat Level Maker

Standalone web editor for Dance Beat charts. Loads a song folder from
LavaFloorEngine's `assets/dance/`, lets you tinker with notes against
the backing track, and saves `chart.json` back to disk.

## Setup

1. **Use Chrome or Edge** — the editor relies on the File System Access
   API, which Firefox and Safari don't support.
2. Open `index.html` directly in the browser, or serve the folder with
   any static HTTP server (e.g. `python -m http.server`).
3. Click **Open Song Folder** and pick a song folder under
   `c:\repos\LavaFloorEngine\assets\dance\<Song Name>\`.
4. The folder must contain at minimum `song.json` and a mix audio
   file (default `_mix.mp3`). If `chart.json` already exists it will
   be loaded for editing; otherwise the editor starts with an empty
   chart.

## Generating song.json

In LavaFloorEngine, run the analysis pipeline once per song:

```
scripts/dance-stems/.venv/Scripts/python.exe scripts/dance-stems/analyze_stems.py "assets/dance/<Song Name>"
```

That writes `_mix.mp3`, `song.json`, and per-stem `*.beats.json`. Then
optionally `build_chart.py` to seed `chart.json`, or just open the
folder in the level maker and start placing notes from scratch.

## Editor controls

| Action | Result |
|---|---|
| **Click empty cell** | Add a tap note |
| **Click existing note** | Delete the note |
| **Click + drag** | Paint a stream of tap notes |
| **Double-click a note** | Toggle bonus tag (yellow border, worth 250pt instead of 100pt) |
| **Shift + click** | Seek the audio playhead to that beat |
| **Spacebar** | Play / pause |
| **Snap dropdown** | Force notes to land on the nearest 1/N beat boundary |
| **Zoom slider** | Vertical zoom in pixels per beat |
| **BPM field** | Override the song's BPM (does not change the audio, only the beat ↔ time conversion) |

The view auto-scrolls to follow the playhead during playback.

## Lanes

| Index | Visual colour | Engine target |
|---|---|---|
| L0 | Orange | Outer-left foot tile (back row, row 21) |
| L1 | Cyan   | Inner-left foot tile (front row, row 20) |
| L2 | Violet | Inner-right foot tile (front row, row 20) |
| L3 | Pink   | Outer-right foot tile (back row, row 21) |

The same chart is replayed for every player — each player's lane 0
maps to their own outer-left tile, etc. So a 3-player session has all
three players walking the same dance simultaneously.

## Save → test loop

1. Save chart.json (button or just close after editing — the browser
   will warn you if there are unsaved changes).
2. Restart LavaFloorEngine (`npm start` from the engine repo).
3. Pick the Dance Beat pack and start a session.

LFE auto-discovers every `assets/dance/*/chart.json` at startup, so a
new chart shows up next launch.

## File format

`chart.json` is consumed by
`src/main/game-types/dance-beat.js#loadDiskSongs`:

```json
{
  "id": "funky-wunky",
  "name": "Funky Wunky",
  "bpm": 117,
  "totalBeats": 393.49,
  "duration": 202.87,
  "mixFile": "_mix.mp3",
  "notes": [
    { "beat": 0.32, "lane": 0, "type": "tap" },
    { "beat": 0.82, "lane": 1, "type": "tap" },
    { "beat": 1.31, "lane": 2, "type": "bonus" }
  ]
}
```

`beat` is the beat number (float, supports any sub-division), `lane`
is 0-3, `type` is `"tap"` or `"bonus"`.

## Roadmap

Next features in priority order:

- Drag notes to move (currently delete + re-add)
- Hold notes (sustained, requires foot down for N beats)
- Visual waveform underneath the lanes (peak data from the WAV)
- Auto-suggest mode: load `Drums.beats.json` and pre-place candidate notes
- Undo / redo
- Copy / paste regions
- BPM tap-to-set
- Multiple difficulty charts per song
