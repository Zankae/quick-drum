/**
 * Quick Drum — GitHub-Backed Shared Public Sound Library Sync
 *
 * Reads public sounds from `sounds/manifest.json` (served via GitHub Pages for all users,
 * or directly via GitHub Contents API when connected for instant cross-device updates).
 * Publishes & unpublishes `.wav` drum samples + updates `sounds/manifest.json` directly
 * via the GitHub REST API using a user-supplied scoped Personal Access Token stored locally.
 */

import { clonePads, normalizePresetCategory, normalizeSoundCategory } from './presets.js';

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
      .slice(0, 28) || 'sound'
  );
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
      name: item.name || 'Sound',
      shortLabel: (item.shortLabel || item.name || 'SOUND').slice(0, 14).toUpperCase(),
      category: normalizeSoundCategory(item.category, item.name),
      sourceType: 'public',
      visibility: 'public',
      origin: 'github',
      builtinId: null,
      sampleId: item.id,
      file: item.file,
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
 */
export async function publishSoundToGitHub({
  config,
  name,
  category = null,
  color = 'amber',
  choke = '',
  params = null,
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

  const cleanName = String(name || 'SOUND').trim().slice(0, 18) || 'SOUND';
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
    shortLabel: cleanName.slice(0, 14).toUpperCase(),
    category: cleanCat,
    file: filePath,
    color: color || 'amber',
    choke: choke || '',
    ...(params ? { params } : {}),
    publishedAt: Date.now(),
  };

  // 2. Update sounds/manifest.json with automatic single-retry on SHA conflict (409)
  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha, manifest } = await fetchManifestViaGitHubApi(config);
    const updatedManifest = {
      version: 1,
      sounds: [...manifest.sounds.filter((s) => s.id !== id), manifestEntry],
    };
    try {
      await putGitHubFile({
        config,
        path: 'sounds/manifest.json',
        base64Content: utf8ToBase64(`${JSON.stringify(updatedManifest, null, 2)}\n`),
        message: `Publish ${cleanName} to shared library`,
        sha,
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
      name: String(item.name || 'Preset').slice(0, 22),
      category: normalizePresetCategory(item.category),
      visibility: 'public',
      origin: 'github',
      builtin: false,
      bpm: Number(item.bpm) || 116,
      pads: clonePads(item.pads),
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
}) {
  if (!isSyncConnected(config)) {
    throw new Error('GitHub sync not connected');
  }
  if (!Array.isArray(pads) || pads.length !== 9) {
    throw new Error('Invalid preset pad data');
  }

  const cleanName = String(name || 'Preset').trim().slice(0, 22) || 'Preset';
  const cleanCat = normalizePresetCategory(category);
  const presetId = id || `pub_kit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const now = Date.now();

  const entry = {
    id: presetId,
    name: cleanName,
    category: cleanCat,
    bpm: Number(bpm) || 116,
    pads: clonePads(pads),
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
