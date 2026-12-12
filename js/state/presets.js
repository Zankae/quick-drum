/**
 * Quick Drum — Pad Schema & Init Preset
 *
 * Grid visual layout (MPC bottom-to-top numbering):
 *   Row 0 (top):    Pad 7 [idx 0] | Pad 8 [idx 1] | Pad 9 [idx 2]
 *   Row 1 (middle): Pad 4 [idx 3] | Pad 5 [idx 4] | Pad 6 [idx 5]
 *   Row 2 (bottom): Pad 1 [idx 6] | Pad 2 [idx 7] | Pad 3 [idx 8]
 */

import { createDefaultMasterFx } from '../audio/master-fx.js';
import { createDefaultSequencerState } from './sequencer.js';

export const PAD_DISPLAY_NUMBERS = [7, 8, 9, 4, 5, 6, 1, 2, 3];
export const MAX_SOUND_NAME_LEN = 64;
export const MAX_PRESET_NAME_LEN = 64;

export const SOUND_CATEGORIES = [
  'Kicks',
  'Snares',
  'Hi-Hats',
  'Cymbals',
  'Claps',
  'Toms',
  'Perc',
  '808 / Bass',
  'FX',
  'Other',
];

export const PRESET_CATEGORIES = [
  'Essential',
  'Hip-Hop',
  'Trap',
  'House',
  'Techno',
  'Lo-Fi',
  'DnB',
  'Pop',
  'Rock',
  'Acoustic',
  'Electronic',
  'Experimental',
];

export function inferSoundCategory(name = '') {
  const s = String(name || '').toLowerCase();
  if (/\b(808|sub|bass)\b/.test(s)) return '808 / Bass';
  if (/\b(kick|bd|kck)\b|kick/.test(s)) return 'Kicks';
  if (/\b(snare|snr|sd)\b|snare/.test(s)) return 'Snares';
  if (/(hi[\s-]?hat|\bhh\b|hat)/.test(s)) return 'Hi-Hats';
  if (/(crash|ride|cym|splash|china)/.test(s)) return 'Cymbals';
  if (/(clap|\bcp\b|snap)/.test(s)) return 'Claps';
  if (/\btom\b|tom/.test(s)) return 'Toms';
  if (/(rim|shaker|perc|tamb|cowbell|conga|bongo|clave|wood|bell|maraca)/.test(s)) return 'Perc';
  if (/(fx|riser|zap|laser|noise|sweep|impact|vox|vocal)/.test(s)) return 'FX';
  return 'Other';
}

export function normalizeSoundCategory(category, name = '') {
  if (category && SOUND_CATEGORIES.includes(category)) return category;
  return inferSoundCategory(name);
}

export function normalizePresetCategory(category) {
  if (category && PRESET_CATEGORIES.includes(category)) return category;
  return 'Essential';
}

export function createDefaultSoundLibrary() {
  return [];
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
  const pad = {
    index,
    name: '',
    sourceType: 'empty', // 'empty' | 'custom' | 'public'
    visibility: 'public', // 'public' | 'private'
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
    choke: '',      // '' | 'A' | 'B'
  };

  if (overrides && typeof overrides === 'object') {
    for (const key of Object.keys(pad)) {
      if (key in overrides && overrides[key] !== undefined) {
        pad[key] = overrides[key];
      }
    }
  }
  pad.index = index;

  // Gracefully clear any legacy built-in pad slots from older saved kits
  if (pad.sourceType !== 'custom' && pad.sourceType !== 'public') {
    pad.sourceType = 'empty';
    pad.name = '';
    pad.sampleId = null;
    pad.publicFile = null;
  } else if (pad.sourceType === 'public') {
    pad.visibility = 'public';
  } else if (!overrides || overrides.visibility === undefined) {
    pad.visibility = 'private';
  }

  return pad;
}

export function isPadPublic(pad) {
  return Boolean(
    pad &&
      pad.sourceType !== 'empty' &&
      (pad.sourceType === 'public' || pad.visibility === 'public')
  );
}

export function createEmptyPads() {
  return Array.from({ length: 9 }, (_, i) => createDefaultPad(i));
}

export function getBuiltinPresets() {
  return [
    {
      id: 'init',
      name: 'Init',
      category: 'Essential',
      visibility: 'public',
      origin: 'builtin',
      builtin: true,
      bpm: 116,
      pads: createEmptyPads(),
      masterFx: createDefaultMasterFx(),
      sequencer: createDefaultSequencerState(),
    },
  ];
}

export function clonePads(pads) {
  return pads.map((pad, index) => createDefaultPad(index, { ...pad, index }));
}
