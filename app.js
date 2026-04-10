// Dance Beat Level Maker — vanilla JS, File System Access API.
//
// Workflow:
//   1. Click "Open Song Folder" → pick assets/dance/<song>/ in LFE
//   2. Editor loads song.json + chart.json + _mix.mp3
//   3. Tinker
//   4. Save chart.json back to disk
//   5. Restart LFE to test

'use strict';

const LANE_COUNT = 4;
const LANE_COLORS = [
  '#ff8800', // L0 — orange
  '#00ffff', // L1 — cyan
  '#6633ff', // L2 — violet
  '#ff0066', // L3 — pink
];
const LANE_DIM = [
  '#5a3000',
  '#005a5a',
  '#22115a',
  '#5a0022',
];

// Per-stem visual palette — each stem gets its own ghost-onset colour
// for the timeline gutter so you can tell brass from drums at a glance.
const STEM_COLORS = {
  Drum:   '#ff66cc',
  Drums:  '#ff66cc',
  Bass:   '#ff8800',
  Brass:  '#ffff00',
  Synth:  '#aa00ff',
  Guitar: '#00ff66',
  Vocal:  '#00ffff',
  Vocals: '#00ffff',
  FX:     '#ffffff',
  Other:  '#888888',
};

// Default stem → lane mapping. Each stem gets a "musical home" lane so
// the chart reads as a faithful reduction of the song instead of a
// metronomic walk. Drums and Bass anchor the left, Brass and Synth/Lead
// anchor the right. Sparse/sustained stems (Vocals, FX, Pad) get
// converted to HOLDS instead of taps so the player keeps a foot down
// for the duration of the held note.
const STEM_LANE_DEFAULTS = {
  drum:   1,
  drums:  1,
  bass:   0,
  brass:  2,
  synth:  3,
  guitar: 2,
  vocal:  3,
  vocals: 3,
  fx:     0,
  pad:    3,
  lead:   2,
  other:  1,
};
function defaultLaneForStem(name) {
  return STEM_LANE_DEFAULTS[(name || '').toLowerCase()] ?? 1;
}
// Stems whose default behaviour is "convert to holds" rather than taps,
// because they tend to be sustained notes (long vocals, pads, FX swells)
// where every onset represents a sound the player should hold through.
const HOLD_BY_DEFAULT = new Set(['vocal', 'vocals', 'pad', 'fx']);
function stemColor(name) {
  return STEM_COLORS[name] || '#cccccc';
}

// Mirrors the engine. Used by the floor-preview panel.
const FLOOR_COLS  = 14;
const FLOOR_ROWS  = 26;
const JUDGE_ROW = 0;        // termination line — top of wall
const SPAWN_ROW = 16;       // notes appear here and rise upward
const PAD_ROW_FRONT = 20;   // staggered foot pads (visual only)
const PAD_ROW_BACK  = 21;
const LANE_PAD_ROW = [PAD_ROW_BACK, PAD_ROW_FRONT, PAD_ROW_FRONT, PAD_ROW_BACK];
const PLAYER_LANE_COLS = {
  1: [[5, 6, 7, 8]],
  2: [[2, 3, 4, 5], [8, 9, 10, 11]],
  3: [[0, 1, 2, 3], [5, 6, 7, 8], [10, 11, 12, 13]],
};
const PLAYER_HEX = ['#ff8800', '#00ffff', '#6633ff'];
const PLAYER_DIM_HEX = ['#aa5500', '#00aaaa', '#5500aa'];
const BORDER_HEX = '#ff0080';
const HOLD_HEX = '#ff00ff';

const state = {
  // Disk
  dirHandle:    null,
  songJson:     null,
  chartJson:    null,
  mixAudioUrl:  null,

  // Audio
  audio:        null,
  isPlaying:    false,
  rafId:        null,

  // Chart data
  bpm:          120,
  notes:        [], // each: {beat, lane, type}
  duration:     0,  // seconds

  // View
  pxPerBeat:    60,
  snapBeats:    1,  // beats per snap unit (1 = quarter, 0.5 = eighth, etc.)
  scrollY:      0,

  // Interaction
  isDragging:   false,
  dragLastBeat: null,
  dragLastLane: null,
  locked:       false,
  tool:         'tap',  // 'tap' or 'hold'
  pendingHold:  null,    // {beat, lane} of the in-progress hold's head

  // Engine target — used for tile-count math on holds. Mirrors the
  // engine's SCROLL_SPEEDS map (ms per row at each difficulty 1-5).
  msPerRow:     200,
  snapToTile:   true,
  playerCount:  3,

  // Stems: discovered from the song folder. Each:
  //   { name, role, wavName, wavUrl, beatsName, onsets, strengths,
  //     visible, audioActive }
  stems:        [],
  audioSource:  'mix',  // 'mix' or stem name

  // ── Round A authoring features ──
  // Undo / redo history. Each entry is a deep copy of state.notes.
  // Pushed before any mutation; popped on Ctrl+Z.
  history:      [],
  historyHead:  -1,        // index of the current snapshot
  historyMax:   100,

  // Selection: array of indices into state.notes (or empty)
  selection:    new Set(),
  // Box-select drag state
  boxSelect:    null,      // {startX, startY, endX, endY}
  // Dragging existing notes (move)
  moveDrag:     null,      // {originalNotes:[{i,beat,lane}], anchor:{beat,lane}}

  // Region loop markers (beats). When both set, spacebar plays the loop.
  loopIn:       null,
  loopOut:      null,

  // Clipboard for copy/paste — stores notes with relative beats
  clipboard:    null,      // {anchor: 0, notes: [{relBeat, lane, type, lengthBeats?}]}

  dirty: false,
};

// ── Element refs ────────────────────────────────────────────
const els = {
  load:      document.getElementById('btn-load'),
  save:      document.getElementById('btn-save'),
  export_:   document.getElementById('btn-export'),
  import_:   document.getElementById('btn-import'),
  play:      document.getElementById('btn-play'),
  stop:      document.getElementById('btn-stop'),
  seek:      document.getElementById('seek'),
  timeNow:   document.getElementById('time-elapsed'),
  timeTotal: document.getElementById('time-total'),
  metaName:  document.getElementById('meta-name'),
  metaBpm:   document.getElementById('meta-bpm'),
  metaCount: document.getElementById('meta-count'),
  metaSnap:  document.getElementById('meta-snap'),
  metaZoom:  document.getElementById('meta-zoom'),
  metaZoomVal: document.getElementById('meta-zoom-val'),
  metaLock:  document.getElementById('meta-lock'),
  metaSpeed: document.getElementById('meta-speed'),
  metaSnapTile: document.getElementById('meta-snaptile'),
  metaPlayers: document.getElementById('meta-players'),
  stemsToggle: document.getElementById('btn-stems-toggle'),
  stemsPanel: document.getElementById('stems-panel'),
  preview:   document.getElementById('preview-canvas'),
  stemsRows: document.getElementById('stems-rows'),
  wrap:      document.getElementById('timeline-wrap'),
  canvas:    document.getElementById('timeline'),
  status:    document.getElementById('status'),
};

const ctx = els.canvas.getContext('2d');
const pctx = els.preview.getContext('2d');

// ── Status ──────────────────────────────────────────────────
function status(msg, kind = '') {
  els.status.textContent = msg;
  els.status.className = 'status' + (kind ? ' ' + kind : '');
}

// ── Open song folder ────────────────────────────────────────
els.load.addEventListener('click', async () => {
  if (!window.showDirectoryPicker) {
    status('File System Access API not supported. Use Chrome or Edge.', 'error');
    return;
  }
  try {
    const dir = await window.showDirectoryPicker({ mode: 'readwrite' });
    await loadSongFromDirectory(dir);
  } catch (err) {
    if (err.name !== 'AbortError') {
      status('Failed to open folder: ' + err.message, 'error');
    }
  }
});

async function loadSongFromDirectory(dir) {
  state.dirHandle = dir;
  status(`Opening "${dir.name}"...`);

  // song.json (required)
  let songJson;
  try {
    const fh = await dir.getFileHandle('song.json');
    const f = await fh.getFile();
    songJson = JSON.parse(await f.text());
  } catch (err) {
    status('No song.json in folder. Run analyze_stems.py first.', 'error');
    return;
  }
  state.songJson = songJson;

  // chart.json (optional — create empty if missing)
  let chartJson;
  try {
    const fh = await dir.getFileHandle('chart.json');
    const f = await fh.getFile();
    chartJson = JSON.parse(await f.text());
  } catch (err) {
    chartJson = {
      id:         (songJson.name || dir.name).toLowerCase().replace(/\s+/g, '-'),
      name:       songJson.name || dir.name,
      bpm:        songJson.tempo_bpm || 120,
      totalBeats: 0,
      duration:   songJson.duration || 0,
      mixFile:    songJson.mix_file || '_mix.mp3',
      notes:      [],
    };
    status('No chart.json — starting fresh');
  }
  state.chartJson = chartJson;
  state.bpm       = chartJson.bpm || songJson.tempo_bpm || 120;
  state.notes     = (chartJson.notes || []).map(n => ({
    beat: Number(n.beat),
    lane: Number(n.lane),
    type: n.type || 'tap',
    lengthBeats: n.type === 'hold' ? (Number(n.lengthBeats) || 1) : 0,
    source: n.source || null,
  })).sort((a, b) => a.beat - b.beat);

  // Reset undo/redo + selection + loop markers for the new chart
  state.history = [snapshotNotes()];
  state.historyHead = 0;
  state.selection.clear();
  state.loopIn = null;
  state.loopOut = null;

  // mix audio
  const mixName = chartJson.mixFile || songJson.mix_file || '_mix.mp3';
  try {
    const fh = await dir.getFileHandle(mixName);
    const f = await fh.getFile();
    if (state.mixAudioUrl) URL.revokeObjectURL(state.mixAudioUrl);
    state.mixAudioUrl = URL.createObjectURL(f);
    if (state.audio) {
      state.audio.pause();
    }
    state.audio = new Audio(state.mixAudioUrl);
    state.audio.preload = 'auto';
    state.audio.addEventListener('loadedmetadata', () => {
      state.duration = state.audio.duration;
      els.timeTotal.textContent = formatTime(state.duration);
      els.seek.max = Math.round(state.duration * 100);
      els.seek.disabled = false;
      els.play.disabled = false;
      els.stop.disabled = false;
      resizeCanvas();
      resizePreview();
      draw();
    });
    state.audio.addEventListener('ended', () => {
      state.isPlaying = false;
      els.play.textContent = '▶';
    });
  } catch (err) {
    status(`Could not load ${mixName}: ${err.message}`, 'error');
    return;
  }

  // ── Stems: discover and load every per-stem beats sidecar ──
  await loadStems(dir, songJson);

  // Update UI
  els.metaName.textContent  = chartJson.name || songJson.name || dir.name;
  els.metaBpm.value         = state.bpm;
  els.metaCount.textContent = state.notes.length;
  els.save.disabled         = false;
  els.export_.disabled      = false;
  state.dirty               = false;

  renderStemsPanel();
  status(`Loaded "${chartJson.name}" — ${state.notes.length} notes, ${state.stems.length} stems @ ${state.bpm} BPM`, 'ok');
}

// Discover all stems by reading song.json's `stems` array (preferred)
// or falling back to scanning for *.beats.json files in the folder.
// For each stem, load its sidecar JSON and create a blob URL for its
// WAV so the audio source can be swapped at any time.
async function loadStems(dir, songJson) {
  state.stems = [];
  const stemMetas = (songJson.stems || []).slice();
  // Fallback: enumerate the directory for *.beats.json files if no stems block
  if (stemMetas.length === 0) {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'file' && name.endsWith('.beats.json')) {
        stemMetas.push({ name: name.replace('.beats.json', ''), beats: name });
      }
    }
  }
  for (const meta of stemMetas) {
    try {
      const beatsName = meta.beats || `${meta.wav?.replace('.wav', '')}.beats.json`;
      if (!beatsName) continue;
      const fh = await dir.getFileHandle(beatsName);
      const f = await fh.getFile();
      const data = JSON.parse(await f.text());
      // wav file (optional — only needed for soloing)
      let wavUrl = null;
      const wavName = meta.wav || data.file;
      if (wavName) {
        try {
          const wfh = await dir.getFileHandle(wavName);
          const wf = await wfh.getFile();
          wavUrl = URL.createObjectURL(wf);
        } catch (_) { /* missing WAV is fine; can't solo */ }
      }
      const name = meta.name || data.file || beatsName.replace('.beats.json', '');
      const lcName = name.toLowerCase();
      state.stems.push({
        name,
        role:       meta.role || 'secondary',
        wavName,
        wavUrl,
        beatsName,
        onsets:     Array.isArray(data.onsets) ? data.onsets : [],
        strengths:  Array.isArray(data.onset_strengths) ? data.onset_strengths : [],
        beats:      Array.isArray(data.beats) ? data.beats : [],
        tempoBpm:   Number(data.tempo_bpm) || state.bpm,
        visible:    true,
        // Defaults for the auto-fill-all routine; user can override per-stem
        defaultLane:    defaultLaneForStem(name),
        defaultUseHold: HOLD_BY_DEFAULT.has(lcName),
      });
    } catch (err) {
      console.warn('stem load failed:', meta, err);
    }
  }
  // Sort by gameplay_score (primary first)
  state.stems.sort((a, b) => (b.gameplay_score || 0) - (a.gameplay_score || 0));
}

// ── Build chart JSON object (reused by save + export) ──────
function buildChartOutput() {
  const totalBeats = state.notes.length
    ? Math.max(...state.notes.map(n => n.beat)) + 4
    : 0;
  return {
    id:         state.chartJson?.id || 'untitled',
    name:       state.chartJson?.name || 'Untitled',
    bpm:        state.bpm,
    totalBeats: Number(totalBeats.toFixed(2)),
    duration:   state.duration || state.chartJson?.duration || 0,
    mixFile:    state.chartJson?.mixFile || '_mix.mp3',
    notes:      state.notes
      .slice()
      .sort((a, b) => a.beat - b.beat)
      .map(n => {
        const out = {
          beat: Number(n.beat.toFixed(4)),
          lane: n.lane,
          type: n.type,
        };
        if (n.type === 'hold') out.lengthBeats = Number((n.lengthBeats || 1).toFixed(4));
        if (n.source) out.source = n.source;
        return out;
      }),
  };
}

// ── Save chart.json (to the open folder) ────────────────────
els.save.addEventListener('click', async () => {
  if (!state.dirHandle || !state.chartJson) return;
  const out = buildChartOutput();
  try {
    const fh = await state.dirHandle.getFileHandle('chart.json', { create: true });
    const w = await fh.createWritable();
    await w.write(JSON.stringify(out, null, 2));
    await w.close();
    state.dirty = false;
    status(`Saved ${out.notes.length} notes to chart.json`, 'ok');
  } catch (err) {
    status('Save failed: ' + err.message, 'error');
  }
});

// ── Export chart.json (download to disk) ────────────────────
els.export_.addEventListener('click', () => {
  const out = buildChartOutput();
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${out.id || 'chart'}.chart.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  status(`Exported ${out.notes.length} notes as ${a.download}`, 'ok');
});

// ── Import chart.json (load from file picker) ──────────────
els.import_.addEventListener('click', () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json';
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const imported = JSON.parse(text);
      if (!imported.notes || !Array.isArray(imported.notes)) {
        status('Invalid chart file — no notes array found', 'error');
        return;
      }
      pushHistory();
      state.notes = imported.notes.map(n => ({
        beat:        Number(n.beat),
        lane:        Number(n.lane),
        type:        n.type || 'tap',
        lengthBeats: n.type === 'hold' ? (Number(n.lengthBeats) || 1) : 0,
        source:      n.source || null,
      })).sort((a, b) => a.beat - b.beat);
      // Optionally update BPM if the imported chart carries one
      if (imported.bpm && Number.isFinite(imported.bpm)) {
        state.bpm = imported.bpm;
        els.metaBpm.value = state.bpm;
      }
      if (imported.name && state.chartJson) {
        state.chartJson.name = imported.name;
        els.metaName.textContent = imported.name;
      }
      state.selection.clear();
      els.metaCount.textContent = state.notes.length;
      state.dirty = true;
      draw();
      status(`Imported ${state.notes.length} notes from ${file.name}`, 'ok');
    } catch (err) {
      status('Import failed: ' + err.message, 'error');
    }
  });
  input.click();
});

// ── BPM ─────────────────────────────────────────────────────
els.metaBpm.addEventListener('change', () => {
  const v = parseFloat(els.metaBpm.value);
  if (Number.isFinite(v) && v >= 40 && v <= 300) {
    state.bpm = v;
    state.dirty = true;
    draw();
  }
});

// ── Snap selector ───────────────────────────────────────────
els.metaSnap.addEventListener('change', () => {
  // Each option's value is "beats per snap step" — but the duplicate
  // "1" / "0.5" entries are misleading; remap from option index.
  // 0=1/1, 1=1/2, 2=1/4, 3=1/8, 4=1/16, 5=1/32, 6=free
  const map = [4, 2, 1, 0.5, 0.25, 0.125, 0];
  state.snapBeats = map[els.metaSnap.selectedIndex] ?? 1;
  draw();
});

// ── Zoom ────────────────────────────────────────────────────
els.metaZoom.addEventListener('input', () => {
  state.pxPerBeat = parseInt(els.metaZoom.value, 10);
  els.metaZoomVal.textContent = state.pxPerBeat;
  resizeCanvas();
  draw();
});

// ── Tool selector ───────────────────────────────────────────
document.querySelectorAll('.tool-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.tool = btn.dataset.tool;
    document.querySelectorAll('.tool-btn').forEach(b => b.classList.toggle('active', b === btn));
    status(`Tool: ${state.tool === 'hold' ? 'Hold (drag to set length)' : 'Tap'}`);
  });
});

// ── Lock toggle ─────────────────────────────────────────────
els.metaLock.addEventListener('change', () => {
  state.locked = els.metaLock.checked;
  els.wrap.classList.toggle('locked', state.locked);
  status(state.locked ? 'Editor locked — clicks will not modify notes.' : 'Editor unlocked.');
});

// ── Stems panel toggle ──────────────────────────────────────
els.stemsToggle.addEventListener('click', () => {
  els.stemsPanel.classList.toggle('collapsed');
  els.stemsToggle.textContent = els.stemsPanel.classList.contains('collapsed')
    ? 'Stems ▾' : 'Stems ▴';
});

// ── Scroll speed (msPerRow) ─────────────────────────────────
els.metaSpeed.addEventListener('change', () => {
  state.msPerRow = parseInt(els.metaSpeed.value, 10);
  draw();
});

// ── Snap holds to tile boundaries ───────────────────────────
els.metaSnapTile.addEventListener('change', () => {
  state.snapToTile = els.metaSnapTile.checked;
});

// ── Player count (preview only) ─────────────────────────────
els.metaPlayers.addEventListener('change', () => {
  state.playerCount = parseInt(els.metaPlayers.value, 10);
  drawPreview();
});

// Keyboard shortcuts: L = lock, Ctrl+Z/Y = undo/redo, Ctrl+C/V = copy/paste,
// Delete = remove selection, arrows = nudge selection, Esc = clear selection,
// I/O = set loop in/out, Shift+I/O = clear loop
window.addEventListener('keydown', (e) => {
  // Ignore shortcuts while focused in form fields
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA')) {
    return;
  }

  // Lock toggle
  if (e.key === 'l' || e.key === 'L') {
    els.metaLock.checked = !els.metaLock.checked;
    els.metaLock.dispatchEvent(new Event('change'));
    return;
  }

  // Undo / redo
  if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
    e.preventDefault();
    if (e.shiftKey) redo(); else undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || e.key === 'Y')) {
    e.preventDefault();
    redo();
    return;
  }

  // Copy / paste
  if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C')) {
    e.preventDefault();
    copySelection();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'v' || e.key === 'V')) {
    e.preventDefault();
    pasteClipboard();
    return;
  }
  // Select all
  if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
    e.preventDefault();
    state.selection = new Set(state.notes.map((_, i) => i));
    draw();
    status(`Selected ${state.selection.size} notes`);
    return;
  }

  // Delete selection
  if (e.key === 'Delete' || e.key === 'Backspace') {
    if (state.selection.size > 0) {
      e.preventDefault();
      deleteSelection();
    }
    return;
  }

  // X = clear all notes inside the loop I/O region
  if (e.key === 'x' || e.key === 'X') {
    e.preventDefault();
    clearLoopRegion();
    return;
  }

  // Escape clears selection
  if (e.key === 'Escape') {
    clearSelection();
    return;
  }

  // Nudge selection
  if (state.selection.size > 0) {
    const snap = state.snapBeats > 0 ? state.snapBeats : 0.25;
    if (e.key === 'ArrowUp')    { e.preventDefault(); nudgeSelection(-snap, 0); return; }
    if (e.key === 'ArrowDown')  { e.preventDefault(); nudgeSelection( snap, 0); return; }
    if (e.key === 'ArrowLeft')  { e.preventDefault(); nudgeSelection(0, -1);    return; }
    if (e.key === 'ArrowRight') { e.preventDefault(); nudgeSelection(0,  1);    return; }
  }

  // Region loop markers
  if (e.key === 'i' || e.key === 'I') {
    if (e.shiftKey) {
      state.loopIn = null;
      status('Loop in cleared');
    } else if (state.audio) {
      state.loopIn = timeToBeat(state.audio.currentTime);
      status(`Loop IN at beat ${state.loopIn.toFixed(2)}`);
    }
    draw();
    return;
  }
  if (e.key === 'o' || e.key === 'O') {
    if (e.shiftKey) {
      state.loopOut = null;
      status('Loop out cleared');
    } else if (state.audio) {
      state.loopOut = timeToBeat(state.audio.currentTime);
      status(`Loop OUT at beat ${state.loopOut.toFixed(2)}`);
    }
    draw();
    return;
  }
});

// ── Transport ───────────────────────────────────────────────
els.play.addEventListener('click', () => {
  if (!state.audio) return;
  if (state.isPlaying) {
    state.audio.pause();
    state.isPlaying = false;
    els.play.textContent = '▶';
  } else {
    state.audio.play();
    state.isPlaying = true;
    els.play.textContent = '‖';
    rafLoop();
  }
});

els.stop.addEventListener('click', () => {
  if (!state.audio) return;
  state.audio.pause();
  state.audio.currentTime = 0;
  state.isPlaying = false;
  els.play.textContent = '▶';
  draw();
});

els.seek.addEventListener('input', () => {
  if (!state.audio) return;
  state.audio.currentTime = parseInt(els.seek.value, 10) / 100;
  draw();
});

// Spacebar = play/pause
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'SELECT') {
    e.preventDefault();
    els.play.click();
  }
});

function rafLoop() {
  if (!state.isPlaying) return;
  const t = state.audio.currentTime;
  // Region loop: if both loopIn and loopOut are set and the playhead
  // passes loopOut, jump back to loopIn.
  if (state.loopIn != null && state.loopOut != null && state.loopOut > state.loopIn) {
    const inT  = beatToTime(state.loopIn);
    const outT = beatToTime(state.loopOut);
    if (t >= outT) {
      state.audio.currentTime = inT;
    } else if (t < inT) {
      state.audio.currentTime = inT;
    }
  }
  els.timeNow.textContent = formatTime(t);
  els.seek.value = Math.round(t * 100);
  // Auto-scroll the timeline so the playhead stays in view
  const playheadY = beatToY(timeToBeat(t));
  const wrap = els.wrap;
  const targetScroll = playheadY - wrap.clientHeight * 0.6;
  if (targetScroll > wrap.scrollTop || playheadY < wrap.scrollTop + 40) {
    wrap.scrollTop = Math.max(0, targetScroll);
  }
  draw();
  state.rafId = requestAnimationFrame(rafLoop);
}

// ── Time/beat helpers ───────────────────────────────────────
function timeToBeat(t)  { return t * state.bpm / 60; }
function beatToTime(b)  { return b * 60 / state.bpm; }
function beatToY(b)     { return b * state.pxPerBeat; }
function yToBeat(y)     { return y / state.pxPerBeat; }
function snapBeat(b) {
  if (state.snapBeats <= 0) return b;
  return Math.round(b / state.snapBeats) * state.snapBeats;
}

// ── Tile <-> beat conversion (mirrors engine SCROLL_SPEEDS) ─
// One physical tile (LED row) takes msPerRow ms to scroll past, so
// at the current BPM:
//   beatsPerTile = msPerRow / msPerBeat
function beatsPerTile() {
  const msPerBeat = 60000 / state.bpm;
  return state.msPerRow / msPerBeat;
}
function holdLengthInTiles(lengthBeats) {
  if (!lengthBeats) return 0;
  return Math.round(lengthBeats / beatsPerTile());
}
// Snap a fractional beat-length to the nearest whole tile count.
function snapHoldToTiles(lengthBeats) {
  const tiles = Math.max(1, Math.round(lengthBeats / beatsPerTile()));
  return tiles * beatsPerTile();
}
function formatTime(s) {
  if (!Number.isFinite(s)) return '0:00.00';
  const m = Math.floor(s / 60);
  const sec = (s - m * 60).toFixed(2);
  return `${m}:${sec.padStart(5, '0')}`;
}

// ── Undo / redo history ────────────────────────────────────
function snapshotNotes() {
  return state.notes.map(n => Object.assign({}, n));
}
function pushHistory() {
  // Truncate any redo branch
  state.history.length = state.historyHead + 1;
  state.history.push(snapshotNotes());
  if (state.history.length > state.historyMax) {
    state.history.shift();
  } else {
    state.historyHead++;
  }
}
function undo() {
  if (state.historyHead <= 0) {
    status('Nothing to undo');
    return;
  }
  state.historyHead--;
  state.notes = state.history[state.historyHead].map(n => Object.assign({}, n));
  state.selection.clear();
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
  status('Undo');
}
function redo() {
  if (state.historyHead >= state.history.length - 1) {
    status('Nothing to redo');
    return;
  }
  state.historyHead++;
  state.notes = state.history[state.historyHead].map(n => Object.assign({}, n));
  state.selection.clear();
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
  status('Redo');
}

// ── Selection helpers ──────────────────────────────────────
function clearSelection() {
  if (state.selection.size === 0) return;
  state.selection.clear();
  draw();
}
function selectIndices(indices) {
  state.selection = new Set(indices);
  draw();
}
function clearLoopRegion() {
  const range = getLoopBeatRange();
  if (!range) {
    status('Set loop IN (I) and loop OUT (O) first to define the region', 'error');
    return;
  }
  const before = state.notes.length;
  pushHistory();
  state.notes = state.notes.filter(n => n.beat < range[0] || n.beat > range[1]);
  const removed = before - state.notes.length;
  if (removed === 0) {
    status('No notes in the loop region to clear');
    return;
  }
  state.selection.clear();
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
  status(`Cleared ${removed} notes from loop region (beat ${range[0].toFixed(1)}-${range[1].toFixed(1)})`, 'ok');
}

function deleteSelection() {
  if (state.selection.size === 0) return;
  pushHistory();
  state.notes = state.notes.filter((_, i) => !state.selection.has(i));
  state.selection.clear();
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
  status('Deleted selection');
}
function nudgeSelection(dBeat, dLane) {
  if (state.selection.size === 0) return;
  pushHistory();
  for (const i of state.selection) {
    const n = state.notes[i];
    if (!n) continue;
    const newBeat = Math.max(0, n.beat + dBeat);
    const newLane = Math.max(0, Math.min(LANE_COUNT - 1, n.lane + dLane));
    n.beat = newBeat;
    n.lane = newLane;
  }
  state.notes.sort((a, b) => a.beat - b.beat);
  state.dirty = true;
  draw();
}

// ── Clipboard ──────────────────────────────────────────────
function copySelection() {
  if (state.selection.size === 0) {
    status('Nothing to copy');
    return;
  }
  const sel = [...state.selection].map(i => state.notes[i]).filter(Boolean);
  if (sel.length === 0) return;
  const anchor = Math.min(...sel.map(n => n.beat));
  state.clipboard = {
    notes: sel.map(n => ({
      relBeat: n.beat - anchor,
      lane:    n.lane,
      type:    n.type,
      lengthBeats: n.lengthBeats,
      source:  n.source,
    })),
  };
  status(`Copied ${sel.length} notes`);
}
function pasteClipboard() {
  if (!state.clipboard || !state.clipboard.notes.length) {
    status('Nothing to paste');
    return;
  }
  pushHistory();
  // Paste at the playhead time, snapped to grid
  const headBeat = state.audio
    ? snapBeat(timeToBeat(state.audio.currentTime))
    : 0;
  const newIndices = [];
  for (const c of state.clipboard.notes) {
    const newNote = {
      beat: headBeat + c.relBeat,
      lane: c.lane,
      type: c.type,
    };
    if (c.lengthBeats != null) newNote.lengthBeats = c.lengthBeats;
    if (c.source) newNote.source = c.source;
    state.notes.push(newNote);
    newIndices.push(state.notes.length - 1);
  }
  state.notes.sort((a, b) => a.beat - b.beat);
  // Reselect the freshly-pasted notes (their indices changed after sort)
  state.selection.clear();
  for (const c of state.clipboard.notes) {
    const targetBeat = headBeat + c.relBeat;
    for (let i = 0; i < state.notes.length; i++) {
      const n = state.notes[i];
      if (n.lane === c.lane && Math.abs(n.beat - targetBeat) < 0.001 && n.type === c.type) {
        state.selection.add(i);
        break;
      }
    }
  }
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
  status(`Pasted ${state.clipboard.notes.length} notes`);
}

// ── Canvas sizing ───────────────────────────────────────────
function resizeCanvas() {
  if (!state.duration) return;
  const totalBeats = timeToBeat(state.duration) + 8;
  const h = Math.ceil(beatToY(totalBeats));
  const dpr = window.devicePixelRatio || 1;
  els.canvas.style.height = h + 'px';
  els.canvas.height = h * dpr;
  els.canvas.width  = els.wrap.clientWidth * dpr;
  els.canvas.style.width = els.wrap.clientWidth + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener('resize', () => {
  if (state.duration) {
    resizeCanvas();
    resizePreview();
    draw();
  }
});

// ── Draw ────────────────────────────────────────────────────
function draw() {
  if (!els.canvas.width) return;
  const W = els.wrap.clientWidth;
  const H = parseInt(els.canvas.style.height, 10) || 800;
  ctx.clearRect(0, 0, W, H);

  // Reserve a left gutter for stem ghost-onset dots
  const visibleStems = state.stems.filter(s => s.visible);
  const gutterW = visibleStems.length > 0 ? Math.min(120, 14 * visibleStems.length + 6) : 0;
  const laneAreaX = gutterW;
  const laneAreaW = W - gutterW;

  // Push the gutter width to the lane-headers CSS so the four lane
  // labels stay aligned with the four lane columns below.
  const headerEl = document.getElementById('lane-headers');
  if (headerEl) headerEl.style.setProperty('--gutter-w', `${gutterW}px`);

  // Gutter background
  if (gutterW > 0) {
    ctx.fillStyle = '#06061a';
    ctx.fillRect(0, 0, gutterW, H);
    // Vertical column per stem
    for (let i = 0; i < visibleStems.length; i++) {
      const stem = visibleStems[i];
      const cx = 8 + i * 14 + 4;
      const color = stemColor(stem.name);
      ctx.fillStyle = color;
      // Header pip at the very top of the gutter
      ctx.beginPath();
      ctx.arc(cx, 6, 3, 0, Math.PI * 2);
      ctx.fill();
      // Onset dots down the gutter
      for (const t of stem.onsets) {
        const y = beatToY(timeToBeat(t));
        ctx.beginPath();
        ctx.arc(cx, y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    // Gutter divider
    ctx.strokeStyle = 'rgba(255,0,170,0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gutterW + 0.5, 0);
    ctx.lineTo(gutterW + 0.5, H);
    ctx.stroke();
  }

  // Lane background bands (only the lane area, not the gutter)
  const laneW = laneAreaW / LANE_COUNT;
  for (let l = 0; l < LANE_COUNT; l++) {
    const x = laneAreaX + l * laneW;
    ctx.fillStyle = (l % 2 === 0) ? '#0d0d22' : '#101030';
    ctx.fillRect(x, 0, laneW, H);
  }

  // Stash for mouse hit-testing
  state._laneAreaX = laneAreaX;
  state._laneAreaW = laneAreaW;

  // Beat grid lines (only across the lane area)
  if (state.duration) {
    const totalBeats = timeToBeat(state.duration) + 8;
    const minor = state.snapBeats > 0 ? state.snapBeats : 0.25;
    for (let b = 0; b <= totalBeats; b += minor) {
      const y = beatToY(b);
      const isBar = b % 4 < 0.001;
      const isBeat = b % 1 < 0.001;
      ctx.strokeStyle = isBar ? '#3a3a6a' : (isBeat ? '#22224a' : '#181838');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(laneAreaX, y + 0.5);
      ctx.lineTo(W, y + 0.5);
      ctx.stroke();
      if (isBar) {
        ctx.fillStyle = '#5a5a8a';
        ctx.font = '10px "Courier New", monospace';
        ctx.fillText(`bar ${Math.round(b / 4) + 1}`, laneAreaX + 4, y + 12);
      }
    }
  }

  // Lane separators
  ctx.strokeStyle = '#2a2a4a';
  for (let l = 1; l < LANE_COUNT; l++) {
    const x = laneAreaX + l * laneW + 0.5;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }

  // ── Impossible chord detection ────────────────────────────
  // The engine caps each player at 2 simultaneous foot presses, so a
  // beat with 3 or 4 active notes (taps OR hold heads) in the SAME
  // beat slot can never be fully covered. Tag those notes so drawNote
  // outlines them in red.
  const CHORD_TOLERANCE = 0.1; // beats — half-snap-unit fudge
  const beatBuckets = new Map();
  for (const n of state.notes) {
    const key = Math.round(n.beat / CHORD_TOLERANCE);
    if (!beatBuckets.has(key)) beatBuckets.set(key, []);
    beatBuckets.get(key).push(n);
  }
  const impossibleNotes = new Set();
  for (const bucket of beatBuckets.values()) {
    if (bucket.length > 2) {
      for (const n of bucket) impossibleNotes.add(n);
    }
  }
  state._impossibleNotes = impossibleNotes;

  // ── Loop region overlay ──
  if (state.loopIn != null && state.loopOut != null && state.loopOut > state.loopIn) {
    const yIn  = beatToY(state.loopIn);
    const yOut = beatToY(state.loopOut);
    ctx.fillStyle = 'rgba(255, 204, 0, 0.07)';
    ctx.fillRect(laneAreaX, yIn, laneAreaW, yOut - yIn);
    ctx.strokeStyle = '#ffcc00';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(laneAreaX, yIn  + 0.5); ctx.lineTo(W, yIn  + 0.5);
    ctx.moveTo(laneAreaX, yOut + 0.5); ctx.lineTo(W, yOut + 0.5);
    ctx.stroke();
    ctx.fillStyle = '#ffcc00';
    ctx.font = 'bold 11px "Courier New", monospace';
    ctx.fillText('LOOP IN',  laneAreaX + 6, yIn  - 4);
    ctx.fillText('LOOP OUT', laneAreaX + 6, yOut + 14);
  } else if (state.loopIn != null) {
    const y = beatToY(state.loopIn);
    ctx.strokeStyle = '#ffcc00';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(laneAreaX, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
    ctx.fillStyle = '#ffcc00';
    ctx.font = 'bold 11px "Courier New", monospace';
    ctx.fillText('LOOP IN', laneAreaX + 6, y - 4);
  } else if (state.loopOut != null) {
    const y = beatToY(state.loopOut);
    ctx.strokeStyle = '#ffcc00';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(laneAreaX, y + 0.5); ctx.lineTo(W, y + 0.5); ctx.stroke();
    ctx.fillStyle = '#ffcc00';
    ctx.font = 'bold 11px "Courier New", monospace';
    ctx.fillText('LOOP OUT', laneAreaX + 6, y - 4);
  }

  // Notes
  for (let i = 0; i < state.notes.length; i++) {
    drawNote(state.notes[i], laneW, laneAreaX, state.selection.has(i));
  }
  // In-progress hold (drag preview)
  if (state.pendingHold) {
    drawNote({
      beat: state.pendingHold.beat,
      lane: state.pendingHold.lane,
      type: 'hold',
      lengthBeats: state.pendingHold.lengthBeats,
      preview: true,
    }, laneW, laneAreaX, false);
  }

  // Box-select rectangle
  if (state.boxSelect) {
    const bs = state.boxSelect;
    const x = Math.min(bs.startX, bs.endX);
    const y = Math.min(bs.startY, bs.endY);
    const w = Math.abs(bs.endX - bs.startX);
    const h = Math.abs(bs.endY - bs.startY);
    ctx.fillStyle = 'rgba(255, 0, 170, 0.12)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#ff00aa';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeRect(x + 0.5, y + 0.5, w, h);
    ctx.setLineDash([]);
  }

  // Playhead
  if (state.audio) {
    const py = beatToY(timeToBeat(state.audio.currentTime));
    ctx.strokeStyle = '#ff00aa';
    ctx.lineWidth = 2;
    ctx.shadowColor = '#ff00aa';
    ctx.shadowBlur = 8;
    ctx.beginPath();
    ctx.moveTo(0, py);
    ctx.lineTo(W, py);
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  drawPreview();
}

// ── Floor preview panel ───────────────────────────────────
// Renders a 14×26 mini floor matching what the LFE engine would show
// at the current playback time. Mirrors the engine's render order:
// border → lane connectors → pads → scrolling notes → pad overlays.
function resizePreview() {
  const dpr = window.devicePixelRatio || 1;
  const w = els.preview.clientWidth;
  const h = els.preview.clientHeight;
  els.preview.width  = w * dpr;
  els.preview.height = h * dpr;
  pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawPreview() {
  // Resync the canvas pixel buffer to its current rendered size every
  // frame. The preview lives inside a flex container that can reflow
  // during playback (e.g. siblings showing/hiding), and a stale buffer
  // produces black bars or stretched cells.
  const dpr = window.devicePixelRatio || 1;
  const cw = els.preview.clientWidth;
  const ch = els.preview.clientHeight;
  if (!cw || !ch) return;
  if (els.preview.width !== Math.round(cw * dpr) ||
      els.preview.height !== Math.round(ch * dpr)) {
    els.preview.width  = Math.round(cw * dpr);
    els.preview.height = Math.round(ch * dpr);
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const W = cw;
  const H = ch;
  if (!W || !H) return;
  // Cell size — preserve aspect ratio of the floor (14×26).
  const cell = Math.min(W / FLOOR_COLS, H / FLOOR_ROWS);
  const gridW = cell * FLOOR_COLS;
  const gridH = cell * FLOOR_ROWS;
  const ox = Math.floor((W - gridW) / 2);
  const oy = Math.floor((H - gridH) / 2);

  pctx.clearRect(0, 0, W, H);
  // Dark grid background
  pctx.fillStyle = '#0a0a18';
  pctx.fillRect(ox, oy, gridW, gridH);

  const lanes = PLAYER_LANE_COLS[state.playerCount] || PLAYER_LANE_COLS[3];

  // Build a fast lookup for which (col, lane index) belongs to which player
  const colInfo = new Map();
  for (let p = 0; p < lanes.length; p++) {
    for (let li = 0; li < lanes[p].length; li++) {
      colInfo.set(lanes[p][li], { p, li });
    }
  }

  // ── Border columns: solid pink ──
  for (let c = 0; c < FLOOR_COLS; c++) {
    if (colInfo.has(c)) continue;
    pctx.fillStyle = BORDER_HEX;
    for (let r = 0; r < FLOOR_ROWS; r++) {
      drawCell(ox, oy, cell, r, c);
    }
  }

  // ── Lane columns (full player colour) from row 0 → padRow ──
  for (let p = 0; p < lanes.length; p++) {
    pctx.fillStyle = PLAYER_HEX[p];
    for (let li = 0; li < lanes[p].length; li++) {
      const col = lanes[p][li];
      const padRow = LANE_PAD_ROW[li] || PAD_ROW_FRONT;
      for (let r = 0; r < padRow; r++) {
        drawCell(ox, oy, cell, r, col);
      }
    }
  }

  // ── Hit pads (white) ──
  pctx.fillStyle = '#ffffff';
  for (let p = 0; p < lanes.length; p++) {
    for (let li = 0; li < lanes[p].length; li++) {
      const col = lanes[p][li];
      const row = LANE_PAD_ROW[li] || PAD_ROW_FRONT;
      drawCell(ox, oy, cell, row, col);
    }
  }

  // ── Termination line at JUDGE_ROW (white, row 0) ──
  pctx.fillStyle = '#ffffff';
  for (let p = 0; p < lanes.length; p++) {
    for (const col of lanes[p]) {
      drawCell(ox, oy, cell, JUDGE_ROW, col);
    }
  }

  // ── Scrolling notes (UPWARD toward row 0) ──
  // Notes spawn at SPAWN_ROW and rise toward JUDGE_ROW. They stop
  // at row 0 and flash green briefly.
  if (state.audio) {
    const now = state.audio.currentTime * 1000;
    const beatMs = 60000 / state.bpm;
    const leadInMs = SPAWN_ROW * state.msPerRow;

    for (const n of state.notes) {
      const beatTimeMs = n.beat * beatMs + leadInMs;
      const lengthBeats = n.type === 'hold' ? (n.lengthBeats || 1) : 0;
      for (let p = 0; p < lanes.length; p++) {
        const playerLanes = lanes[p];
        const laneIdx = n.lane % playerLanes.length;
        const col = playerLanes[laneIdx];
        const spawnMs = beatTimeMs - SPAWN_ROW * state.msPerRow;
        const elapsedSinceSpawn = now - spawnMs;
        if (elapsedSinceSpawn < 0) continue;
        // Upward: starts at SPAWN_ROW, decreases toward 0
        const headRow = SPAWN_ROW - (elapsedSinceSpawn / state.msPerRow);
        if (headRow > SPAWN_ROW + 2) continue; // not visible yet

        const pastJudge = headRow < JUDGE_ROW;
        const fadeAmount = JUDGE_ROW - headRow;

        if (n.type === 'hold' && lengthBeats > 0) {
          const holdRows = Math.round(lengthBeats * beatMs / state.msPerRow);
          if (pastJudge) {
            if (fadeAmount < 6) {
              pctx.fillStyle = '#00ff66';
              drawCell(ox, oy, cell, JUDGE_ROW, col);
            }
          } else {
            const displayHead = Math.max(JUDGE_ROW, Math.round(headRow));
            const displayTail = Math.min(SPAWN_ROW, displayHead + holdRows);
            pctx.fillStyle = HOLD_HEX;
            for (let rr = displayHead; rr <= displayTail; rr++) {
              if (rr >= 0 && rr < FLOOR_ROWS) drawCell(ox, oy, cell, rr, col);
            }
          }
        } else {
          if (pastJudge) {
            if (fadeAmount < 6) {
              pctx.fillStyle = '#00ff66';
              drawCell(ox, oy, cell, JUDGE_ROW, col);
            }
          } else {
            const r = Math.max(JUDGE_ROW, Math.round(headRow));
            if (r >= 0 && r < FLOOR_ROWS) {
              pctx.fillStyle = '#ffffff';
              drawCell(ox, oy, cell, r, col);
            }
          }
        }
      }
    }
  }

  // ── Grid lines on top (subtle) ──
  pctx.strokeStyle = 'rgba(255,255,255,0.06)';
  pctx.lineWidth = 1;
  for (let c = 0; c <= FLOOR_COLS; c++) {
    const x = Math.round(ox + c * cell) + 0.5;
    pctx.beginPath();
    pctx.moveTo(x, oy);
    pctx.lineTo(x, oy + gridH);
    pctx.stroke();
  }
  for (let r = 0; r <= FLOOR_ROWS; r++) {
    const y = Math.round(oy + r * cell) + 0.5;
    pctx.beginPath();
    pctx.moveTo(ox, y);
    pctx.lineTo(ox + gridW, y);
    pctx.stroke();
  }

  // ── Wall divider line at row 8 ──
  pctx.strokeStyle = 'rgba(255,255,255,0.18)';
  pctx.lineWidth = 1;
  const wallY = Math.round(oy + 8 * cell) + 0.5;
  pctx.beginPath();
  pctx.moveTo(ox, wallY);
  pctx.lineTo(ox + gridW, wallY);
  pctx.stroke();
}

function drawCell(ox, oy, cell, row, col) {
  const x = Math.round(ox + col * cell);
  const y = Math.round(oy + row * cell);
  const s = Math.ceil(cell);
  pctx.fillRect(x, y, s, s);
}

function drawNote(n, laneW, laneAreaX = 0, isSelected = false) {
  const x = laneAreaX + n.lane * laneW + 4;
  const w = laneW - 8;
  const isImpossible = state._impossibleNotes && state._impossibleNotes.has(n);

  if (n.type === 'hold') {
    // Hold notes render as a tall pill in PURPLE (matches engine).
    const len = n.lengthBeats || 1;
    const headY = beatToY(n.beat) - state.pxPerBeat * 0.4;
    const tailY = beatToY(n.beat + len) + state.pxPerBeat * 0.4;
    const h = tailY - headY;
    ctx.fillStyle = '#3a1a55';
    ctx.fillRect(x, headY, w, h);
    ctx.fillStyle = n.preview ? '#aa66ff' : '#cc44ff';
    ctx.fillRect(x + 2, headY + 2, w - 4, h - 4);
    // Bright head cap so the start beat is visible
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x + 2, headY + 2, w - 4, 4);
    // Labels: musical length on top, tile count on bottom
    const tiles = holdLengthInTiles(len);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 11px Inter, sans-serif';
    ctx.fillText(`${len.toFixed(2)}b`, x + 4, headY + 18);
    ctx.fillStyle = '#ffff66';
    ctx.font = 'bold 12px "Courier New", monospace';
    ctx.fillText(`${tiles} tiles`, x + 4, headY + h - 6);
    if (isImpossible) drawImpossibleBorder(x, headY, w, h);
    if (isSelected)   drawSelectionBorder(x, headY, w, h);
    return;
  }

  // Tap note
  const y = beatToY(n.beat) - state.pxPerBeat * 0.4;
  const h = state.pxPerBeat * 0.8;
  ctx.fillStyle = LANE_DIM[n.lane];
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = LANE_COLORS[n.lane];
  ctx.fillRect(x + 2, y + 2, w - 4, h - 4);
  if (n.type === 'bonus') {
    ctx.strokeStyle = '#ffff00';
    ctx.lineWidth = 3;
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
    ctx.fillStyle = '#000';
    ctx.font = 'bold 11px Inter, sans-serif';
    ctx.fillText('★', x + w / 2 - 4, y + h / 2 + 4);
  }
  if (isImpossible) drawImpossibleBorder(x, y, w, h);
  if (isSelected)   drawSelectionBorder(x, y, w, h);
}

// Cyan glowing border on a selected note.
function drawSelectionBorder(x, y, w, h) {
  ctx.save();
  ctx.strokeStyle = '#00ffff';
  ctx.lineWidth = 3;
  ctx.shadowColor = '#00ffff';
  ctx.shadowBlur = 10;
  ctx.strokeRect(x - 2, y - 2, w + 4, h + 4);
  ctx.restore();
}

// Draw a thick red border + warning hatch on a note that is part of
// a 3+ note chord (impossible — engine caps at 2 simultaneous presses).
function drawImpossibleBorder(x, y, w, h) {
  ctx.save();
  ctx.strokeStyle = '#ff0000';
  ctx.lineWidth = 4;
  ctx.shadowColor = '#ff0000';
  ctx.shadowBlur = 8;
  ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
  ctx.shadowBlur = 0;
  // ⚠ marker
  ctx.fillStyle = '#ff0000';
  ctx.font = 'bold 14px Inter, sans-serif';
  ctx.fillText('⚠', x + w - 14, y + 14);
  ctx.restore();
}

// ── Mouse interaction ───────────────────────────────────────
function eventToCell(ev) {
  const rect = els.canvas.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  const laneAreaX = state._laneAreaX || 0;
  const laneAreaW = state._laneAreaW || (els.wrap.clientWidth - laneAreaX);
  const inLaneArea = x >= laneAreaX;
  const lane = Math.max(0, Math.min(LANE_COUNT - 1,
    Math.floor((x - laneAreaX) / (laneAreaW / LANE_COUNT))));
  const beat = snapBeat(yToBeat(y));
  return { lane, beat, x, y, inLaneArea };
}

// How many notes are already at this beat (across all lanes)?
// Used to enforce the engine's max-2-simultaneous-presses cap.
function countNotesAtBeat(beat, ignoreNote = null) {
  const tol = 0.1;
  let n = 0;
  for (const note of state.notes) {
    if (note === ignoreNote) continue;
    if (Math.abs(note.beat - beat) <= tol) n++;
  }
  return n;
}

function findNoteAt(beat, lane) {
  // A note "at" a position if its beat is within half a snap unit (or
  // 0.25 in free mode). Hold notes count along their full body length.
  const tol = (state.snapBeats > 0 ? state.snapBeats : 0.25) * 0.6;
  return state.notes.find(n => {
    if (n.lane !== lane) return false;
    if (n.type === 'hold') {
      const len = n.lengthBeats || 1;
      return beat >= n.beat - tol && beat <= n.beat + len + tol;
    }
    return Math.abs(n.beat - beat) <= tol;
  });
}

// Check if the click is near the TAIL (bottom edge) of a hold note.
// Returns the hold note if so, null otherwise. The "tail zone" is the
// last ~0.5 beats of the hold's visual extent.
function findHoldTailAt(beat, lane) {
  const tol = 0.5;
  return state.notes.find(n => {
    if (n.lane !== lane || n.type !== 'hold') return false;
    const tailBeat = n.beat + (n.lengthBeats || 1);
    return Math.abs(beat - tailBeat) <= tol;
  }) || null;
}

els.canvas.addEventListener('mousedown', (ev) => {
  if (!state.duration) return;
  if (state.locked) return;
  const cell = eventToCell(ev);
  // Click in the stem gutter → seek to that beat instead of editing
  if (!cell.inLaneArea) {
    if (state.audio) {
      state.audio.currentTime = beatToTime(cell.beat);
      els.timeNow.textContent = formatTime(state.audio.currentTime);
      els.seek.value = Math.round(state.audio.currentTime * 100);
      draw();
    }
    return;
  }
  // ── HOLD TAIL RESIZE (works in any tool mode) ──────────
  // If clicking near the bottom edge of a hold, start a resize drag.
  const holdTail = findHoldTailAt(cell.beat, cell.lane);
  if (holdTail) {
    pushHistory();
    state.holdResize = holdTail;
    state.isDragging = true;
    return;
  }

  const existing = findNoteAt(cell.beat, cell.lane);

  // ── HOLD mode ──────────────────────────────────────────
  if (state.tool === 'hold') {
    if (existing) {
      // Click on a hold deletes it (same as tap)
      pushHistory();
      state.notes = state.notes.filter(n => n !== existing);
      els.metaCount.textContent = state.notes.length;
      state.dirty = true;
      draw();
      return;
    }
    // Start a new hold; commit on mouseup at the drag-end beat
    state.pendingHold = {
      beat: cell.beat,
      lane: cell.lane,
      lengthBeats: state.snapBeats > 0 ? state.snapBeats : 0.5,
    };
    state.isDragging = true;
    draw();
    return;
  }

  // ── TAP mode ───────────────────────────────────────────
  // If clicking inside the current selection, start a MOVE drag.
  // Otherwise: shift+click toggles selection; plain click adds/removes.
  if (existing && state.selection.size > 0) {
    const existingIdx = state.notes.indexOf(existing);
    if (state.selection.has(existingIdx)) {
      // Begin move drag — record originals so we can compute deltas
      pushHistory();
      state.moveDrag = {
        anchor: { beat: cell.beat, lane: cell.lane },
        originals: [...state.selection].map(i => ({
          i, beat: state.notes[i].beat, lane: state.notes[i].lane,
        })),
      };
      state.isDragging = true;
      return;
    }
  }
  if (ev.shiftKey && existing) {
    const idx = state.notes.indexOf(existing);
    if (state.selection.has(idx)) state.selection.delete(idx);
    else state.selection.add(idx);
    draw();
    return;
  }
  if (!existing && ev.shiftKey) {
    // Begin a box-select
    const rect = els.canvas.getBoundingClientRect();
    state.boxSelect = {
      startX: ev.clientX - rect.left,
      startY: ev.clientY - rect.top,
      endX:   ev.clientX - rect.left,
      endY:   ev.clientY - rect.top,
    };
    state.isDragging = true;
    return;
  }
  // Plain click → standard add/remove
  if (existing) {
    pushHistory();
    state.notes = state.notes.filter(n => n !== existing);
  } else {
    if (countNotesAtBeat(cell.beat) >= 2) {
      status('Max 2 notes per beat — engine caps simultaneous presses at 2', 'error');
      return;
    }
    pushHistory();
    state.notes.push({ beat: cell.beat, lane: cell.lane, type: 'tap' });
    state.notes.sort((a, b) => a.beat - b.beat);
  }
  state.selection.clear();
  state.isDragging = true;
  state.dragLastBeat = cell.beat;
  state.dragLastLane = cell.lane;
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
});

els.canvas.addEventListener('mousemove', (ev) => {
  if (!state.isDragging) return;
  if (state.locked) return;
  const cell = eventToCell(ev);

  // ── HOLD RESIZE DRAG ──
  if (state.holdResize) {
    const note = state.holdResize;
    const minLen = state.snapBeats > 0 ? state.snapBeats : 0.25;
    let newLen = Math.max(minLen, cell.beat - note.beat);
    if (state.snapToTile) newLen = snapHoldToTiles(newLen);
    else if (state.snapBeats > 0) newLen = Math.round(newLen / state.snapBeats) * state.snapBeats;
    note.lengthBeats = newLen;
    state.dirty = true;
    draw();
    return;
  }

  // ── BOX SELECT (shift+drag in empty space) ──
  if (state.boxSelect) {
    const rect = els.canvas.getBoundingClientRect();
    state.boxSelect.endX = ev.clientX - rect.left;
    state.boxSelect.endY = ev.clientY - rect.top;
    draw();
    return;
  }

  // ── MOVE DRAG (drag selected notes by their delta) ──
  if (state.moveDrag) {
    const dBeat = cell.beat - state.moveDrag.anchor.beat;
    const dLane = cell.lane - state.moveDrag.anchor.lane;
    for (const o of state.moveDrag.originals) {
      const n = state.notes[o.i];
      if (!n) continue;
      n.beat = Math.max(0, o.beat + dBeat);
      n.lane = Math.max(0, Math.min(LANE_COUNT - 1, o.lane + dLane));
    }
    state.dirty = true;
    draw();
    return;
  }

  // ── HOLD mode: extend the pending hold ──
  if (state.tool === 'hold' && state.pendingHold) {
    if (cell.lane !== state.pendingHold.lane) return; // lock to lane
    let len = Math.max(state.snapBeats > 0 ? state.snapBeats : 0.25, cell.beat - state.pendingHold.beat);
    if (state.snapToTile) len = snapHoldToTiles(len);
    state.pendingHold.lengthBeats = len;
    draw();
    return;
  }

  // ── TAP mode: paint stream ──
  if (cell.beat === state.dragLastBeat && cell.lane === state.dragLastLane) return;
  if (!findNoteAt(cell.beat, cell.lane) && countNotesAtBeat(cell.beat) < 2) {
    state.notes.push({ beat: cell.beat, lane: cell.lane, type: 'tap' });
    state.notes.sort((a, b) => a.beat - b.beat);
    els.metaCount.textContent = state.notes.length;
    state.dirty = true;
    draw();
  }
  state.dragLastBeat = cell.beat;
  state.dragLastLane = cell.lane;
});

window.addEventListener('mouseup', () => {
  // Finalize hold resize
  if (state.holdResize) {
    state.holdResize = null;
    draw();
  }
  if (state.pendingHold && state.tool === 'hold') {
    pushHistory();
    let len = state.pendingHold.lengthBeats;
    if (state.snapToTile) len = snapHoldToTiles(len);
    state.notes.push({
      beat: state.pendingHold.beat,
      lane: state.pendingHold.lane,
      type: 'hold',
      lengthBeats: len,
    });
    state.notes.sort((a, b) => a.beat - b.beat);
    els.metaCount.textContent = state.notes.length;
    state.dirty = true;
    state.pendingHold = null;
    draw();
  }
  // Finalize box-select: collect notes inside the rectangle
  if (state.boxSelect) {
    const bs = state.boxSelect;
    const x0 = Math.min(bs.startX, bs.endX);
    const x1 = Math.max(bs.startX, bs.endX);
    const y0 = Math.min(bs.startY, bs.endY);
    const y1 = Math.max(bs.startY, bs.endY);
    const laneAreaX = state._laneAreaX || 0;
    const laneAreaW = state._laneAreaW || 0;
    const laneW = laneAreaW / LANE_COUNT;
    state.selection.clear();
    for (let i = 0; i < state.notes.length; i++) {
      const n = state.notes[i];
      const noteX = laneAreaX + n.lane * laneW + laneW / 2;
      const noteY = beatToY(n.beat);
      if (noteX >= x0 && noteX <= x1 && noteY >= y0 && noteY <= y1) {
        state.selection.add(i);
      }
    }
    state.boxSelect = null;
    draw();
    if (state.selection.size > 0) {
      status(`Selected ${state.selection.size} notes`);
    }
  }
  // Finalize move-drag: re-sort and rebuild selection by reference
  if (state.moveDrag) {
    const movedNotes = state.moveDrag.originals.map(o => state.notes[o.i]).filter(Boolean);
    state.notes.sort((a, b) => a.beat - b.beat);
    state.selection = new Set(movedNotes.map(n => state.notes.indexOf(n)).filter(i => i >= 0));
    state.moveDrag = null;
    draw();
  }
  state.isDragging = false;
});

els.canvas.addEventListener('dblclick', (ev) => {
  if (!state.duration) return;
  if (state.locked) return;
  const cell = eventToCell(ev);
  const existing = findNoteAt(cell.beat, cell.lane);
  if (existing) {
    existing.type = existing.type === 'bonus' ? 'tap' : 'bonus';
    state.dirty = true;
    draw();
  }
});

// Click playhead seek: shift+click to seek audio to that beat
els.canvas.addEventListener('click', (ev) => {
  if (!ev.shiftKey || !state.audio) return;
  const cell = eventToCell(ev);
  state.audio.currentTime = beatToTime(cell.beat);
  els.timeNow.textContent = formatTime(state.audio.currentTime);
  els.seek.value = Math.round(state.audio.currentTime * 100);
  draw();
});

// ── Beforeunload guard ──────────────────────────────────────
window.addEventListener('beforeunload', (ev) => {
  if (state.dirty) {
    ev.preventDefault();
    ev.returnValue = '';
  }
});

// ── Stems panel rendering & interaction ────────────────────
function renderStemsPanel() {
  if (!els.stemsRows) return;
  if (!state.stems.length) {
    els.stemsRows.innerHTML = '<div class="stems-empty">no stems loaded — drop *.beats.json files into the song folder</div>';
    return;
  }
  els.stemsRows.innerHTML = '';

  // ── "Auto-fill ALL stems" master button at the top ──
  const masterRow = document.createElement('div');
  masterRow.className = 'stem-row stem-row-master';
  const masterBtn = document.createElement('button');
  masterBtn.className = 'stem-btn stem-btn-primary';
  masterBtn.textContent = '⤓ Auto-fill ALL stems →';
  masterBtn.title = 'Apply each stem\'s default lane + tap/hold setting in one shot';
  masterBtn.addEventListener('click', autoFillAllStems);
  masterRow.appendChild(masterBtn);
  const clearBtn = document.createElement('button');
  clearBtn.className = 'stem-btn';
  clearBtn.textContent = 'Clear chart';
  clearBtn.title = 'Delete every note from the chart (you\'ll be asked to confirm)';
  clearBtn.addEventListener('click', () => {
    if (state.notes.length === 0) return;
    if (!confirm(`Delete all ${state.notes.length} notes?`)) return;
    state.notes = [];
    els.metaCount.textContent = 0;
    state.dirty = true;
    draw();
    status('Cleared all notes', 'ok');
  });
  masterRow.appendChild(clearBtn);
  els.stemsRows.appendChild(masterRow);

  for (const stem of state.stems) {
    const row = document.createElement('div');
    row.className = 'stem-row';
    if (state.audioSource === stem.name) row.classList.add('audio-active');

    const sw = document.createElement('span');
    sw.className = 'stem-swatch';
    sw.style.background = stemColor(stem.name);
    row.appendChild(sw);

    const nm = document.createElement('span');
    nm.className = 'stem-name';
    nm.textContent = stem.name;
    row.appendChild(nm);

    const cnt = document.createElement('span');
    cnt.className = 'stem-count';
    cnt.textContent = `${stem.onsets.length} onsets`;
    row.appendChild(cnt);

    // Per-stem lane override (used by both single fill and auto-fill-all)
    // "Spread" cycles 0→1→2→3 across consecutive onsets so melodies
    // move the player across lanes instead of tapping one foot.
    const laneSel = document.createElement('select');
    laneSel.className = 'stem-btn';
    laneSel.title = 'Lane assignment for this stem';
    for (let i = 0; i < 4; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = `L${i}`;
      if (stem.defaultLane === i && !stem.spreadLanes) opt.selected = true;
      laneSel.appendChild(opt);
    }
    const spreadOpt = document.createElement('option');
    spreadOpt.value = 'spread';
    spreadOpt.textContent = 'Spread';
    if (stem.spreadLanes) spreadOpt.selected = true;
    laneSel.appendChild(spreadOpt);
    laneSel.addEventListener('change', () => {
      if (laneSel.value === 'spread') {
        stem.spreadLanes = true;
      } else {
        stem.spreadLanes = false;
        stem.defaultLane = parseInt(laneSel.value, 10);
      }
    });
    row.appendChild(laneSel);

    // Tap / Hold mode toggle
    const modeBtn = document.createElement('button');
    modeBtn.className = 'stem-btn';
    modeBtn.textContent = stem.defaultUseHold ? 'HOLD' : 'TAP';
    modeBtn.title = 'Toggle whether auto-fill places tap notes or hold notes for this stem';
    modeBtn.addEventListener('click', () => {
      stem.defaultUseHold = !stem.defaultUseHold;
      renderStemsPanel();
    });
    if (stem.defaultUseHold) modeBtn.classList.add('solo-active');
    row.appendChild(modeBtn);

    // Visibility toggle (ghost dots in timeline)
    const tog = document.createElement('span');
    tog.className = 'stem-toggle' + (stem.visible ? ' on' : '');
    tog.textContent = stem.visible ? '👁' : '⊘';
    tog.title = 'Toggle this stem\'s ghost onsets in the timeline';
    tog.addEventListener('click', () => {
      stem.visible = !stem.visible;
      renderStemsPanel();
      draw();
    });
    row.appendChild(tog);

    // Solo audio button
    if (stem.wavUrl) {
      const solo = document.createElement('button');
      solo.className = 'stem-btn';
      if (state.audioSource === stem.name) solo.classList.add('solo-active');
      solo.textContent = state.audioSource === stem.name ? '▶ solo' : 'solo';
      solo.title = `Play this stem alone instead of the full mix`;
      solo.addEventListener('click', () => {
        switchAudioSource(state.audioSource === stem.name ? 'mix' : stem.name);
      });
      row.appendChild(solo);
    }

    // Single-stem auto-fill (uses the row's lane + mode setting, no prompt)
    const fill = document.createElement('button');
    fill.className = 'stem-btn';
    fill.textContent = '⤓ fill all';
    fill.title = `Auto-fill this stem into L${stem.defaultLane} (full song)`;
    fill.addEventListener('click', () => autoFillOneStem(stem, false));
    row.appendChild(fill);

    // Region-only fill (uses loop I/O markers)
    const fillReg = document.createElement('button');
    fillReg.className = 'stem-btn';
    fillReg.textContent = '⤓ fill I/O';
    fillReg.title = `Auto-fill this stem into L${stem.defaultLane} (loop region only)`;
    fillReg.addEventListener('click', () => autoFillOneStem(stem, true));
    row.appendChild(fillReg);

    els.stemsRows.appendChild(row);
  }
}

function switchAudioSource(source) {
  if (!state.audio) return;
  const wasPlaying = state.isPlaying;
  const wasTime = state.audio.currentTime;
  state.audio.pause();

  let url;
  if (source === 'mix') {
    url = state.mixAudioUrl;
  } else {
    const stem = state.stems.find(s => s.name === source);
    if (!stem || !stem.wavUrl) {
      status(`No WAV available for stem "${source}"`, 'error');
      return;
    }
    url = stem.wavUrl;
  }

  state.audio = new Audio(url);
  state.audio.preload = 'auto';
  state.audio.addEventListener('ended', () => {
    state.isPlaying = false;
    els.play.textContent = '▶';
  });
  state.audio.addEventListener('loadedmetadata', () => {
    state.audio.currentTime = wasTime;
    if (wasPlaying) {
      state.audio.play();
      state.isPlaying = true;
      els.play.textContent = '‖';
      rafLoop();
    }
  });
  state.audioSource = source;
  status(`Audio: ${source === 'mix' ? 'full mix' : `solo ${source}`}`);
  renderStemsPanel();
}

// Single-stem fill: uses the stem's saved lane + tap/hold mode.
// Holds are emitted with length = gap-to-next-onset, capped at 4 beats.
function autoFillOneStem(stem, regionOnly = false) {
  const range = regionOnly ? getLoopBeatRange() : null;
  if (regionOnly && !range) {
    status('Set loop IN (I) and loop OUT (O) first to define the region', 'error');
    return;
  }
  pushHistory();
  const result = fillStemIntoChart(stem, range);
  const label = range ? `region ${range[0].toFixed(1)}-${range[1].toFixed(1)}` : 'full';
  status(`Auto-fill ${stem.name} (${label}): +${result.taps} taps, +${result.holds} holds${result.skipped ? `, ${result.skipped} dupes skipped` : ''}`, 'ok');
  state.notes.sort((a, b) => a.beat - b.beat);
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
}

function getLoopBeatRange() {
  if (state.loopIn != null && state.loopOut != null && state.loopOut > state.loopIn) {
    return [state.loopIn, state.loopOut];
  }
  return null;
}

// Auto-fill ALL stems using each one's saved lane + tap/hold setting.
// This is the "do the boring part for me" button — gives you a complete
// musical-reduction chart in one click that you can then refine by hand.
function autoFillAllStems() {
  if (!state.stems.length) return;
  let totalTaps = 0, totalHolds = 0, totalSkipped = 0;
  const breakdown = [];
  for (const stem of state.stems) {
    if (!stem.onsets || stem.onsets.length === 0) continue;
    const r = fillStemIntoChart(stem);
    totalTaps   += r.taps;
    totalHolds  += r.holds;
    totalSkipped += r.skipped;
    if (r.taps + r.holds > 0) {
      breakdown.push(`${stem.name}→L${stem.defaultLane}:${r.taps + r.holds}${stem.defaultUseHold ? 'h' : ''}`);
    }
  }
  state.notes.sort((a, b) => a.beat - b.beat);
  els.metaCount.textContent = state.notes.length;
  state.dirty = true;
  draw();
  status(`Auto-fill ALL: +${totalTaps} taps, +${totalHolds} holds (${breakdown.join(', ')})`, 'ok');
}

// Internal: fill one stem into the chart using its current settings.
// Returns { taps, holds, skipped } for status reporting. Honours snap
// to beat AND snap to tile when emitting holds.
// Optional beatRange = [minBeat, maxBeat] restricts to that region.
function fillStemIntoChart(stem, beatRange = null) {
  let taps = 0, holds = 0, skipped = 0;
  const spread = !!stem.spreadLanes;
  const fixedLane = stem.defaultLane ?? 1;
  const useHold = !!stem.defaultUseHold;
  const onsets = stem.onsets || [];
  let spreadIdx = 0; // cycles 0→1→2→3 in spread mode

  for (let i = 0; i < onsets.length; i++) {
    const t = onsets[i];
    const beat = timeToBeat(t);
    const snappedBeat = state.snapBeats > 0 ? snapBeat(beat) : beat;

    // Region filter: skip onsets outside the specified range
    if (beatRange && (snappedBeat < beatRange[0] || snappedBeat > beatRange[1])) continue;

    // Engine cap: max 2 simultaneous notes per beat across all lanes.
    if (countNotesAtBeat(snappedBeat) >= 2) { skipped++; continue; }

    // Lane: fixed or cycling spread
    const lane = spread ? (spreadIdx % LANE_COUNT) : fixedLane;

    if (useHold) {
      const tNext = (i + 1 < onsets.length) ? onsets[i + 1] : (t + (60 / state.bpm));
      let lengthBeats = Math.min(4, Math.max(0.5, timeToBeat(tNext) - snappedBeat));
      if (state.snapToTile) lengthBeats = snapHoldToTiles(lengthBeats);
      if (findNoteAt(snappedBeat, lane)) { skipped++; continue; }
      state.notes.push({
        beat: snappedBeat,
        lane,
        type: 'hold',
        lengthBeats,
        source: stem.name,
      });
      holds++;
    } else {
      if (findNoteAt(snappedBeat, lane)) { skipped++; continue; }
      state.notes.push({
        beat: snappedBeat,
        lane,
        type: 'tap',
        source: stem.name,
      });
      taps++;
    }
    spreadIdx++;
  }
  return { taps, holds, skipped };
}

// ── Initial draw ────────────────────────────────────────────
status('Open a song folder containing song.json and _mix.mp3 to begin.');
