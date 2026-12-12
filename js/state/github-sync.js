/**
 * Quick Drum — GitHub-Backed Shared Public Sound Library Sync
 *
 * Reads public sounds from `sounds/manifest.json` (served via GitHub Pages for all users,
 * or directly via GitHub Contents API when connected for instant cross-device updates).
 * Publishes & unpublishes `.wav` drum samples + updates `sounds/manifest.json` directly
 * via the GitHub REST API using a user-supplied scoped Personal Access Token stored locally.
 */

import { cloneMasterFx } from '../audio/master-fx.js';
import {
  clonePads,
  MAX_PRESET_NAME_LEN,
  MAX_SOUND_NAME_LEN,
  normalizePresetCategory,
  normalizeSoundCategory,
} from './presets.js';
import { cloneSequencerState, serializeSequencerState } from './sequencer.js';

const SYNC_CONFIG_KEY = 'quick-drum-github-sync';
const MAX_PUBLIC_BYTES = 5 * 1024 * 1024; // 5 MB safety limit per drum one-shot

export const DEFAULT_SYNC_CONFIG = {
  repo: 'Zankae/quick-drum',
  branch: 'main',
  token: '',
};

export function loadSyncConfig() {
  try {
    const raw = localStorage.getItem(SYNC_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_SYNC_CONFIG };
    const parsed = JSON.parse(raw);
    return {
      repo: (parsed.repo || DEFAULT_SYNC_CONFIG.repo).trim(),
      branch: (parsed.branch || DEFAULT_SYNC_CONFIG.branch).trim() || 'main',
      token: (parsed.token || '').trim(),
    };
  } catch (_) {
    return { ...DEFAULT_SYNC_CONFIG };
  }
}

export function saveSyncConfig(config) {
  const clean = {
    repo: (config.repo || DEFAULT_SYNC_CONFIG.repo).trim(),
    branch: (config.branch || DEFAULT_SYNC_CONFIG.branch).trim() || 'main',
    token: (config.token || '').trim(),
  };
  localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(clean));
  return clean;
}

export function clearSyncToken() {
  const cur = loadSyncConfig();
  return saveSyncConfig({ ...cur, token: '' });
}

export function isSyncConnected(config = loadSyncConfig()) {
  return Boolean(config.repo && config.token);
}

function parseRepo(repo) {
  const parts = String(repo || '').trim().split('/').filter(Boolean);
  if (parts.length !== 2) {
    throw new Error('Repo must be in owner/name format');
  }
  return { owner: parts[0], name: parts[1] };
}

function apiHeaders(token, extra = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

// Chunked binary -> base64 encoder (safe for multi-MB ArrayBuffers without stack overflow)
function arrayBufferToBase64(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(''));
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  return arrayBufferToBase64(bytes.buffer);
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function slugify(name) {
  return (
    String(name || 'sound')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'sound'
  );
}

const DEFAULT_PAD_PARAMS = {
  trimStart: 0,
  trimEnd: 1,
  attack: 0,
  hold: 0,
  decay: 1,
  gain: 0,
  pan: 0,
  tune: 0,
  filter: 0,
  resonance: 0,
  drive: 0,
  crush: 0,
  reverb: 0,
  echo: 0,
  reverse: false,
};

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256FallbackHex(bytes) {
  const bitLenHi = Math.floor((bytes.length * 8) / 0x100000000);
  const bitLenLo = (bytes.length * 8) >>> 0;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('');
}

/**
 * Computes a lowercase 64-char hex SHA-256 digest of an ArrayBuffer or Uint8Array.
 * Uses native Web Crypto when available, with a pure-JS fallback for non-secure contexts.
 */
export async function computeAudioHash(data) {
  if (!data) return null;
  const bytes =
    data instanceof Uint8Array
      ? data
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
  if (bytes.byteLength === 0) return null;

  if (globalThis.crypto?.subtle?.digest) {
    try {
      const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      const out = new Uint8Array(digest);
      let hex = '';
      for (let i = 0; i < out.length; i++) {
        hex += out[i].toString(16).padStart(2, '0');
      }
      return hex;
    } catch (_) {
      // Fall back to pure-JS implementation below
    }
  }
  return sha256FallbackHex(bytes);
}

/**
 * Canonical non-default pad parameter signature so raw sounds (`params: null`)
 * match pad entries saved with all default knob values, while tweaked variations stay distinct.
 */
export function normalizeParamsSignature(params) {
  if (!params || typeof params !== 'object') return '';
  const diff = {};
  const keys = Object.keys(params).sort();
  for (const key of keys) {
    if (!(key in DEFAULT_PAD_PARAMS)) continue;
    const val = params[key];
    if (val === undefined || val === null) continue;
    const def = DEFAULT_PAD_PARAMS[key];
    if (typeof val === 'number' && typeof def === 'number') {
      if (Math.abs(val - def) < 1e-4) continue;
      diff[key] = Math.round(val * 10000) / 10000;
    } else if (typeof val === 'boolean' && typeof def === 'boolean') {
      if (val === def) continue;
      diff[key] = val;
    } else if (val !== def) {
      diff[key] = val;
    }
  }
  const diffKeys = Object.keys(diff);
  return diffKeys.length ? JSON.stringify(diff) : '';
}

function findMatchingManifestSound(sounds, audioHash, targetParamSig, reuseByAudioOnly = false) {
  if (!Array.isArray(sounds) || !audioHash) return null;
  const byHash = sounds.filter((s) => s && s.sha256 === audioHash);
  if (!byHash.length) return null;

  if (reuseByAudioOnly) {
    const rawMatch = byHash.find((s) => normalizeParamsSignature(s.params) === '');
    return rawMatch || byHash[0];
  }

  return byHash.find((s) => normalizeParamsSignature(s.params) === targetParamSig) || null;
}

/**
 * Verifies repository access and write permissions for the provided GitHub token.
 */
export async function verifyGitHubConnection(config) {
  const { owner, name } = parseRepo(config.repo);
  if (!config.token) {
    throw new Error('Token required');
  }

  const res = await fetch(`https://api.github.com/repos/${owner}/${name}`, {
    headers: apiHeaders(config.token),
    cache: 'no-store',
  });

  if (res.status === 401) throw new Error('Invalid token');
  if (res.status === 404) throw new Error('Repo not found or token lacks access');
  if (!res.ok) throw new Error(`GitHub error (${res.status})`);

  const data = await res.json();
  if (data.permissions && data.permissions.push === false) {
    throw new Error('Token needs Contents read & write permission');
  }

  return {
    fullName: data.full_name || `${owner}/${name}`,
    defaultBranch: data.default_branch || config.branch || 'main',
  };
}

async function fetchManifestViaGitHubApi(config) {
  const { owner, name } = parseRepo(config.repo);
  const branch = encodeURIComponent(config.branch || 'main');
  const url = `https://api.github.com/repos/${owner}/${name}/contents/sounds/manifest.json?ref=${branch}`;

  const res = await fetch(url, {
    headers: apiHeaders(config.token),
    cache: 'no-store',
  });

  if (res.status === 404) {
    return { sha: null, manifest: { version: 1, sounds: [] } };
  }
  if (!res.ok) {
    throw new Error(`Manifest read failed (${res.status})`);
  }

  const payload = await res.json();
  const decoded = base64ToUtf8(payload.content);
  const manifest = JSON.parse(decoded);
  if (!Array.isArray(manifest.sounds)) manifest.sounds = [];
  return { sha: payload.sha, manifest };
}

/**
 * Fetches the live public shared sound library manifest.
 * Uses GitHub API directly when a token is configured (instant sync across iPad & phone),
 * otherwise fetches static `./sounds/manifest.json` from GitHub Pages.
 */
export async function fetchPublicSoundList(config = loadSyncConfig()) {
  if (isSyncConnected(config)) {
    try {
      const { manifest } = await fetchManifestViaGitHubApi(config);
      return normalizePublicEntries(manifest.sounds);
    } catch (_) {
      // Fall back to static Pages manifest if API fails or rate-limited
    }
  }

  const res = await fetch('./sounds/manifest.json', {
    cache: 'no-store',
  });
  if (!res.ok) {
    return null;
  }
  const manifest = await res.json();
  return normalizePublicEntries(manifest?.sounds || []);
}

function isSafeSoundFilePath(filePath) {
  if (typeof filePath !== 'string' || !filePath) return false;
  if (/[\\\0?#]/.test(filePath)) return false;
  if (!filePath.startsWith('sounds/')) return false;
  const segments = filePath.split('/');
  if (segments.length < 2) return false;
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return false;
    try {
      const decoded = decodeURIComponent(seg);
      if (
        !decoded ||
        decoded === '.' ||
        decoded === '..' ||
        decoded.includes('/') ||
        decoded.includes('\\')
      ) {
        return false;
      }
    } catch (_) {
      return false;
    }
  }
  return true;
}

function normalizePublicEntries(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && item.id && item.file)
    .map((item) => ({
      id: item.id,
      name: String(item.name || 'Sound').slice(0, MAX_SOUND_NAME_LEN),
      shortLabel: String(item.name || item.shortLabel || 'SOUND')
        .slice(0, MAX_SOUND_NAME_LEN)
        .toUpperCase(),
      category: normalizeSoundCategory(item.category, item.name),
      sourceType: 'public',
      visibility: 'public',
      origin: 'github',
      sampleId: item.id,
      file: item.file,
      sha256: typeof item.sha256 === 'string' && item.sha256 ? item.sha256 : null,
      color: item.color || 'amber',
      choke: item.choke || '',
      params: item.params || null,
      publishedAt: item.publishedAt || 0,
    }));
}

/**
 * Fetches the raw `.wav` ArrayBuffer for a GitHub-hosted public sound.
 * Tries static GitHub Pages first, then falls back to GitHub Contents API raw stream
 * (so sounds published seconds ago play immediately on other devices before Pages finishes rebuilding).
 */
export async function fetchPublicSoundBytes(entry, config = loadSyncConfig()) {
  if (!entry || !entry.file) {
    throw new Error('Missing sound file path');
  }
  if (!isSafeSoundFilePath(entry.file)) {
    throw new Error('Invalid sound file path');
  }

  // 1. Try static GitHub Pages asset
  try {
    const pageRes = await fetch(`./${entry.file}`, { cache: 'default' });
    if (pageRes.ok) {
      return await pageRes.arrayBuffer();
    }
  } catch (_) {
    // Fall through to GitHub API fallback
  }

  // 2. Fallback to GitHub API raw content (instant availability right after publishing!)
  const { owner, name } = parseRepo(config.repo || DEFAULT_SYNC_CONFIG.repo);
  const branch = encodeURIComponent(config.branch || 'main');
  const encodedPath = entry.file
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const apiUrl = `https://api.github.com/repos/${owner}/${name}/contents/${encodedPath}?ref=${branch}`;

  const apiRes = await fetch(apiUrl, {
    headers: apiHeaders(config.token, { Accept: 'application/vnd.github.raw+json' }),
    cache: 'no-store',
  });

  if (!apiRes.ok) {
    throw new Error(`Unable to fetch sound (${apiRes.status})`);
  }
  return await apiRes.arrayBuffer();
}

async function putGitHubFile({ config, path, base64Content, message, sha = null }) {
  const { owner, name } = parseRepo(config.repo);
  const encodedPath = path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  const url = `https://api.github.com/repos/${owner}/${name}/contents/${encodedPath}`;

  const body = {
    message,
    content: base64Content,
    branch: config.branch || 'main',
  };
  if (sha) body.sha = sha;

  const res = await fetch(url, {
    method: 'PUT',
    headers: apiHeaders(config.token, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    let detail = `GitHub write failed (${res.status})`;
    try {
      const err = await res.json();
      if (err && err.message) detail = err.message;
    } catch (_) {}
    const e = new Error(detail);
    e.status = res.status;
    throw e;
  }
  return await res.json();
}

/**
 * Publishes a drum sample (.wav ArrayBuffer + metadata) into the shared GitHub repository.
 * Deduplicates by SHA-256 content hash against live `sounds/manifest.json` before uploading
 * so identical sounds are never duplicated across pads, presets, or devices.
 */
export async function publishSoundToGitHub({
  config,
  name,
  category = null,
  color = 'amber',
  choke = '',
  params = null,
  sha256 = null,
  reuseByAudioOnly = false,
  arrayBuffer,
}) {
  if (!isSyncConnected(config)) {
    throw new Error('GitHub sync not connected');
  }
  if (!arrayBuffer || arrayBuffer.byteLength === 0) {
    throw new Error('Empty audio sample');
  }
  if (arrayBuffer.byteLength > MAX_PUBLIC_BYTES) {
    throw new Error('Sample exceeds 5 MB public limit');
  }

  const audioHash = sha256 || (await computeAudioHash(arrayBuffer));
  const targetParamSig = normalizeParamsSignature(params);

  // 0. Check live manifest before uploading any .wav bytes so identical sounds reuse existing entries
  const initial = await fetchManifestViaGitHubApi(config);
  const existing = findMatchingManifestSound(
    initial.manifest.sounds,
    audioHash,
    targetParamSig,
    reuseByAudioOnly
  );
  if (existing) {
    return normalizePublicEntries([existing])[0];
  }

  const cleanName = String(name || 'SOUND').trim().slice(0, MAX_SOUND_NAME_LEN) || 'SOUND';
  const cleanCat = normalizeSoundCategory(category, cleanName);
  const id = `pub_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const filePath = `sounds/${id}-${slugify(cleanName)}.wav`;

  // 1. Commit the .wav file
  await putGitHubFile({
    config,
    path: filePath,
    base64Content: arrayBufferToBase64(arrayBuffer),
    message: `Add shared drum sound: ${cleanName}`,
  });

  const manifestEntry = {
    id,
    name: cleanName,
    shortLabel: cleanName.slice(0, MAX_SOUND_NAME_LEN).toUpperCase(),
    category: cleanCat,
    file: filePath,
    ...(audioHash ? { sha256: audioHash } : {}),
    color: color || 'amber',
    choke: choke || '',
    ...(targetParamSig ? { params } : {}),
    publishedAt: Date.now(),
  };

  // 2. Update sounds/manifest.json with automatic single-retry on SHA conflict (409)
  let currentSha = initial.sha;
  let currentManifest = initial.manifest;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      const fresh = await fetchManifestViaGitHubApi(config);
      currentSha = fresh.sha;
      currentManifest = fresh.manifest;
      const raceMatch = findMatchingManifestSound(
        currentManifest.sounds,
        audioHash,
        targetParamSig,
        reuseByAudioOnly
      );
      if (raceMatch) {
        return normalizePublicEntries([raceMatch])[0];
      }
    }

    const updatedManifest = {
      version: 1,
      sounds: [...currentManifest.sounds.filter((s) => s.id !== id), manifestEntry],
    };
    try {
      await putGitHubFile({
        config,
        path: 'sounds/manifest.json',
        base64Content: utf8ToBase64(`${JSON.stringify(updatedManifest, null, 2)}\n`),
        message: `Publish ${cleanName} to shared library`,
        sha: currentSha,
      });
      break;
    } catch (err) {
      if (err.status === 409 && attempt === 0) continue;
      throw err;
    }
  }

  return normalizePublicEntries([manifestEntry])[0];
}

/**
 * Unpublishes and removes a GitHub-hosted shared sound from `sounds/manifest.json` and deletes its `.wav`.
 */
export async function deletePublicSoundFromGitHub({ config, entry }) {
  if (!isSyncConnected(config)) {
    throw new Error('GitHub sync not connected');
  }
  if (!entry || !entry.id) return;

  // 1. Remove from sounds/manifest.json first so clients stop referencing it immediately
  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha, manifest } = await fetchManifestViaGitHubApi(config);
    if (!sha) break;
    const nextSounds = manifest.sounds.filter((s) => s.id !== entry.id);
    if (nextSounds.length === manifest.sounds.length) break;

    const updatedManifest = { version: 1, sounds: nextSounds };
    try {
      await putGitHubFile({
        config,
        path: 'sounds/manifest.json',
        base64Content: utf8ToBase64(`${JSON.stringify(updatedManifest, null, 2)}\n`),
        message: `Remove ${entry.name || entry.id} from shared library`,
        sha,
      });
      break;
    } catch (err) {
      if (err.status === 409 && attempt === 0) continue;
      throw err;
    }
  }

  // 2. Delete the .wav file from repo
  if (entry.file && isSafeSoundFilePath(entry.file)) {
    try {
      const { owner, name } = parseRepo(config.repo);
      const branch = encodeURIComponent(config.branch || 'main');
      const encodedPath = entry.file
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const getUrl = `https://api.github.com/repos/${owner}/${name}/contents/${encodedPath}?ref=${branch}`;
      const infoRes = await fetch(getUrl, {
        headers: apiHeaders(config.token),
        cache: 'no-store',
      });
      if (infoRes.ok) {
        const info = await infoRes.json();
        if (info && info.sha) {
          await fetch(`https://api.github.com/repos/${owner}/${name}/contents/${encodedPath}`, {
            method: 'DELETE',
            headers: apiHeaders(config.token, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              message: `Delete shared drum file: ${entry.name || entry.id}`,
              sha: info.sha,
              branch: config.branch || 'main',
            }),
          });
        }
      }
    } catch (_) {
      // Manifest already cleaned up; ignore non-critical file deletion error
    }
  }
}

// =========================================================================
// Shared GitHub Public Presets (`presets/manifest.json`)
// =========================================================================

async function fetchPresetsManifestViaGitHubApi(config) {
  const { owner, name } = parseRepo(config.repo);
  const branch = encodeURIComponent(config.branch || 'main');
  const url = `https://api.github.com/repos/${owner}/${name}/contents/presets/manifest.json?ref=${branch}`;

  const res = await fetch(url, {
    headers: apiHeaders(config.token),
    cache: 'no-store',
  });

  if (res.status === 404) {
    return { sha: null, manifest: { version: 1, presets: [] } };
  }
  if (!res.ok) {
    throw new Error(`Presets manifest read failed (${res.status})`);
  }

  const payload = await res.json();
  const decoded = base64ToUtf8(payload.content);
  const manifest = JSON.parse(decoded);
  if (!Array.isArray(manifest.presets)) manifest.presets = [];
  return { sha: payload.sha, manifest };
}

function normalizePublicPresets(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && item.id && Array.isArray(item.pads) && item.pads.length === 9)
    .map((item) => ({
      id: item.id,
      name: String(item.name || 'Preset').slice(0, MAX_PRESET_NAME_LEN),
      category: normalizePresetCategory(item.category),
      visibility: 'public',
      origin: 'github',
      builtin: false,
      bpm: Number(item.bpm) || 116,
      pads: clonePads(item.pads),
      masterFx: cloneMasterFx(item.masterFx),
      sequencer: cloneSequencerState(item.sequencer),
      publishedAt: item.publishedAt || 0,
      updatedAt: item.updatedAt || item.publishedAt || 0,
    }));
}

/**
 * Fetches the live shared public presets manifest from GitHub API (when connected)
 * or static GitHub Pages (`./presets/manifest.json`).
 */
export async function fetchPublicPresetList(config = loadSyncConfig()) {
  if (isSyncConnected(config)) {
    try {
      const { manifest } = await fetchPresetsManifestViaGitHubApi(config);
      return normalizePublicPresets(manifest.presets);
    } catch (_) {
      // Fall back to static Pages manifest
    }
  }

  const res = await fetch('./presets/manifest.json', {
    cache: 'no-store',
  });
  if (!res.ok) {
    return null;
  }
  const manifest = await res.json();
  return normalizePublicPresets(manifest?.presets || []);
}

/**
 * Publishes a new public preset or updates an existing public preset (when `id` is supplied)
 * inside `presets/manifest.json` on GitHub.
 */
export async function publishPresetToGitHub({
  config,
  id = null,
  name,
  category = 'Essential',
  bpm = 116,
  pads,
  masterFx = null,
  sequencer = null,
}) {
  if (!isSyncConnected(config)) {
    throw new Error('GitHub sync not connected');
  }
  if (!Array.isArray(pads) || pads.length !== 9) {
    throw new Error('Invalid preset pad data');
  }

  const cleanName = String(name || 'Preset').trim().slice(0, MAX_PRESET_NAME_LEN) || 'Preset';
  const cleanCat = normalizePresetCategory(category);
  const presetId = id || `pub_kit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const now = Date.now();

  const entry = {
    id: presetId,
    name: cleanName,
    category: cleanCat,
    bpm: Number(bpm) || 116,
    pads: clonePads(pads),
    masterFx: cloneMasterFx(masterFx),
    sequencer: serializeSequencerState(sequencer),
    publishedAt: now,
    updatedAt: now,
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha, manifest } = await fetchPresetsManifestViaGitHubApi(config);
    const existing = manifest.presets.find((p) => p.id === presetId);
    if (existing && existing.publishedAt) {
      entry.publishedAt = existing.publishedAt;
    }

    const nextPresets = existing
      ? manifest.presets.map((p) => (p.id === presetId ? entry : p))
      : [...manifest.presets, entry];

    const updatedManifest = { version: 1, presets: nextPresets };
    const actionLabel = existing ? 'Update' : 'Publish';

    try {
      await putGitHubFile({
        config,
        path: 'presets/manifest.json',
        base64Content: utf8ToBase64(`${JSON.stringify(updatedManifest, null, 2)}\n`),
        message: `${actionLabel} shared preset: ${cleanName}`,
        sha,
      });
      break;
    } catch (err) {
      if (err.status === 409 && attempt === 0) continue;
      throw err;
    }
  }

  return normalizePublicPresets([entry])[0];
}

/**
 * Deletes a shared public preset from `presets/manifest.json` on GitHub.
 */
export async function deletePublicPresetFromGitHub({ config, presetId, name = '' }) {
  if (!isSyncConnected(config)) {
    throw new Error('GitHub sync not connected');
  }
  if (!presetId) return;

  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha, manifest } = await fetchPresetsManifestViaGitHubApi(config);
    if (!sha) break;
    const nextPresets = manifest.presets.filter((p) => p.id !== presetId);
    if (nextPresets.length === manifest.presets.length) break;

    const updatedManifest = { version: 1, presets: nextPresets };
    try {
      await putGitHubFile({
        config,
        path: 'presets/manifest.json',
        base64Content: utf8ToBase64(`${JSON.stringify(updatedManifest, null, 2)}\n`),
        message: `Remove shared preset: ${name || presetId}`,
        sha,
      });
      break;
    } catch (err) {
      if (err.status === 409 && attempt === 0) continue;
      throw err;
    }
  }
}
