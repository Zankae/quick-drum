/**
 * Quick Drum — IndexedDB Persistence Layer
 * Stores imported iPad audio samples (raw ArrayBuffers) and custom user presets
 * so imported drums survive PWA restarts and offline usage.
 */

const DB_NAME = 'quick-drum-db';
const DB_VERSION = 1;
const STORE_SAMPLES = 'samples';
const STORE_PRESETS = 'presets';
const STORE_META = 'meta';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (!('indexedDB' in window)) {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_SAMPLES)) {
          db.createObjectStore(STORE_SAMPLES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_PRESETS)) {
          db.createObjectStore(STORE_PRESETS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
  return dbPromise;
}

function runTx(storeName, mode, operation) {
  return openDb().then((db) => {
    if (!db) return null;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = operation(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  });
}

export async function saveSampleBlob(id, name, arrayBuffer, mimeType = 'audio/wav', sha256 = null) {
  try {
    // Store an independent copy so detachment never corrupts IndexedDB write
    const copy = arrayBuffer.slice(0);
    const record = { id, name, mimeType, arrayBuffer: copy, updatedAt: Date.now() };
    if (typeof sha256 === 'string' && sha256) {
      record.sha256 = sha256;
    }
    await runTx(STORE_SAMPLES, 'readwrite', (s) => s.put(record));
    return true;
  } catch (_) {
    return false;
  }
}

export async function loadSampleBlob(id) {
  try {
    return await runTx(STORE_SAMPLES, 'readonly', (s) => s.get(id));
  } catch (_) {
    return null;
  }
}

export async function deleteSampleBlob(id) {
  try {
    await runTx(STORE_SAMPLES, 'readwrite', (s) => s.delete(id));
    return true;
  } catch (_) {
    return false;
  }
}

export async function listSampleKeys() {
  try {
    const keys = await runTx(STORE_SAMPLES, 'readonly', (s) => s.getAllKeys());
    return Array.isArray(keys) ? keys : [];
  } catch (_) {
    return [];
  }
}

export async function listUserPresets() {
  try {
    const all = await runTx(STORE_PRESETS, 'readonly', (s) => s.getAll());
    if (!Array.isArray(all)) return [];
    return all.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  } catch (_) {
    return [];
  }
}

export async function saveUserPreset(preset) {
  try {
    await runTx(STORE_PRESETS, 'readwrite', (s) => s.put(preset));
    return true;
  } catch (_) {
    return false;
  }
}

export async function deleteUserPreset(id) {
  try {
    await runTx(STORE_PRESETS, 'readwrite', (s) => s.delete(id));
    return true;
  } catch (_) {
    return false;
  }
}

export async function saveMeta(key, value) {
  try {
    await runTx(STORE_META, 'readwrite', (s) => s.put({ key, value }));
    return true;
  } catch (_) {
    return false;
  }
}

export async function loadMeta(key) {
  try {
    const rec = await runTx(STORE_META, 'readonly', (s) => s.get(key));
    return rec ? rec.value : null;
  } catch (_) {
    return null;
  }
}
