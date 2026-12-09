/**
 * Quick Drum — Pad Schema & Built-In Presets
 *
 * Grid visual layout (MPC bottom-to-top numbering):
 *   Row 0 (top):    Pad 7 [idx 0] | Pad 8 [idx 1] | Pad 9 [idx 2]
 *   Row 1 (middle): Pad 4 [idx 3] | Pad 5 [idx 4] | Pad 6 [idx 5]
 *   Row 2 (bottom): Pad 1 [idx 6] | Pad 2 [idx 7] | Pad 3 [idx 8]
 */

import { BUILTIN_SOUNDS } from '../audio/synth-drums.js';

export const PAD_DISPLAY_NUMBERS = [7, 8, 9, 4, 5, 6, 1, 2, 3];

export function createDefaultSoundLibrary() {
  return BUILTIN_SOUNDS.map((s) => ({
    id: `builtin:${s.id}`,
    name: s.label,
    shortLabel: s.shortLabel,
    sourceType: 'builtin',
    visibility: 'public',
    origin: 'builtin',
    builtinId: s.id,
    sampleId: null,
    file: null,
    color: s.color || 'amber',
    choke: s.choke || '',
  }));
}

export const PAD_COLORS = [
  { id: 'amber', cssVar: '--led-amber' },
  { id: 'sand', cssVar: '--led-sand' },
  { id: 'sage', cssVar: '--led-sage' },
  { id: 'steel', cssVar: '--led-steel' },
  { id: 'crimson', cssVar: '--led-crimson' },
  { id: 'ivory', cssVar: '--led-ivory' },
];

export function createDefaultPad(index, overrides = {}) {
  return {
    index,
    name: '',
    sourceType: 'empty', // 'empty' | 'builtin' | 'custom' | 'public'
    visibility: 'public', // 'public' | 'private'
    builtinId: null,
    sampleId: null,
    publicFile: null,
    color: 'amber',
    trimStart: 0,
    trimEnd: 1,
    attack: 0,      // seconds: 0 .. 0.5
    hold: 0,        // seconds: 0 .. 0.6
    decay: 1,       // normalized: 0 .. 1 (1 = full natural length)
    gain: 0,        // dB: -24 .. +6
    pan: 0,         // -1 .. +1
    tune: 0,        // semitones: -24 .. +24
    filter: 0,      // -1 (LP) .. 0 (off) .. +1 (HP)
    resonance: 0,   // 0 .. 1
    drive: 0,       // 0 .. 1
    crush: 0,       // 0 .. 1
    reverb: 0,      // 0 .. 1
    echo: 0,        // 0 .. 1 (tempo-synced dub delay send)
    reverse: false,
    gate: false,
    choke: '',      // '' | 'A' | 'B'
    ...overrides,
  };
}

export function createEmptyPads() {
  return Array.from({ length: 9 }, (_, i) => createDefaultPad(i));
}

function createBasicDrumsPads() {
  const pads = createEmptyPads();

  // Top row: Crash (07), Empty (08), Ride (09)
  pads[0] = createDefaultPad(0, {
    name: 'CRASH',
    sourceType: 'builtin',
    builtinId: 'crash',
    color: 'ivory',
    gain: -2,
    pan: -0.25,
    reverb: 0.14,
  });

  pads[2] = createDefaultPad(2, {
    name: 'RIDE',
    sourceType: 'builtin',
    builtinId: 'ride',
    color: 'sage',
    gain: -2,
    pan: 0.28,
    reverb: 0.1,
  });

  // Middle row: Empty (04), Empty (05), Open HH (06)
  pads[5] = createDefaultPad(5, {
    name: 'OPEN HH',
    sourceType: 'builtin',
    builtinId: 'open-hh',
    color: 'steel',
    gain: -2,
    pan: 0.16,
    choke: 'A',
    reverb: 0.06,
  });

  // Bottom row: Kick (01), Snare (02), Closed HH (03)
  pads[6] = createDefaultPad(6, {
    name: 'KICK',
    sourceType: 'builtin',
    builtinId: 'kick',
    color: 'amber',
    gain: 1,
    pan: 0,
  });

  pads[7] = createDefaultPad(7, {
    name: 'SNARE',
    sourceType: 'builtin',
    builtinId: 'snare',
    color: 'sand',
    gain: 0,
    pan: 0,
    reverb: 0.12,
  });

  pads[8] = createDefaultPad(8, {
    name: 'CLSD HH',
    sourceType: 'builtin',
    builtinId: 'closed-hh',
    color: 'steel',
    gain: -2.5,
    pan: 0.16,
    choke: 'A',
  });

  return pads;
}

export function getBuiltinPresets() {
  return [
    {
      id: 'init',
      name: 'Init',
      builtin: true,
      bpm: 116,
      pads: createEmptyPads(),
    },
    {
      id: 'basic-drums',
      name: 'Basic Drums',
      builtin: true,
      bpm: 116,
      pads: createBasicDrumsPads(),
    },
  ];
}

export function clonePads(pads) {
  return pads.map((pad, index) => createDefaultPad(index, { ...pad, index }));
}
