// Compact VIN-keyed drive history stored in a dedicated IndexedDB database.
// Uses bayscope_history_v1 so it never collides with or crowds bayscope_ai_store_v1 API key storage.

const HISTORY_DB_NAME = 'bayscope_history_v1';
const HISTORY_STORE = 'drives';
const MAX_DRIVES_PER_VEHICLE = 30;

function openHistoryDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(HISTORY_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(HISTORY_STORE)) {
          const store = db.createObjectStore(HISTORY_STORE, { keyPath: 'id' });
          store.createIndex('byVehicleKey', 'vehicleKey', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export function buildCompactDriveSummary({
  vehicleKey,
  vin = null,
  profileLabel = '',
  durationS = 0,
  sampleCount = 0,
  dtcs = null,
  stats = [],
  anomalies = [],
  isSimulated = false,
}) {
  const pidAvgs = {};
  for (const s of (stats || []).slice(0, 12)) {
    pidAvgs[s.pidHex] = {
      name: s.shortName || s.name,
      unit: s.unit,
      avg: Number(s.avg.toFixed(s.decimals ?? 1)),
      min: Number(s.min.toFixed(s.decimals ?? 1)),
      max: Number(s.max.toFixed(s.decimals ?? 1)),
    };
  }
  return {
    id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    vehicleKey: String(vehicleKey || 'default'),
    vin: vin || null,
    profileLabel: String(profileLabel || ''),
    savedAt: new Date().toISOString(),
    durationS: Number(durationS) || 0,
    sampleCount: Number(sampleCount) || 0,
    isSimulated: Boolean(isSimulated),
    dtcs: {
      stored: [...(dtcs?.stored || [])],
      pending: [...(dtcs?.pending || [])],
      permanent: [...(dtcs?.permanent || [])],
    },
    pidAvgs,
    anomalies: (anomalies || []).slice(0, 5).map((a) => ({
      severity: a.severity,
      atSec: a.atSec,
      summary: a.summary,
    })),
  };
}

export async function saveDriveSummary(summary) {
  if (!summary || !summary.vehicleKey) return false;
  const db = await openHistoryDb();
  if (!db) return false;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HISTORY_STORE, 'readwrite');
      const store = tx.objectStore(HISTORY_STORE);
      store.put(summary);

      // Prune oldest drives past MAX_DRIVES_PER_VEHICLE
      const idx = store.index('byVehicleKey');
      const getReq = idx.getAll(summary.vehicleKey);
      getReq.onsuccess = () => {
        const list = (getReq.result || []).sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''));
        if (list.length > MAX_DRIVES_PER_VEHICLE) {
          for (const old of list.slice(MAX_DRIVES_PER_VEHICLE)) {
            store.delete(old.id);
          }
        }
      };

      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      try { db.close(); } catch {}
      resolve(false);
    }
  });
}

export async function getDriveHistoryForVehicle(vehicleKey, limit = 5) {
  if (!vehicleKey) return [];
  const db = await openHistoryDb();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HISTORY_STORE, 'readonly');
      const idx = tx.objectStore(HISTORY_STORE).index('byVehicleKey');
      const req = idx.getAll(String(vehicleKey));
      req.onsuccess = () => {
        const list = (req.result || [])
          .sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || ''))
          .slice(0, limit);
        db.close();
        resolve(list);
      };
      req.onerror = () => {
        db.close();
        resolve([]);
      };
    } catch {
      try { db.close(); } catch {}
      resolve([]);
    }
  });
}

export async function clearDriveHistory() {
  const db = await openHistoryDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(HISTORY_STORE, 'readwrite');
      tx.objectStore(HISTORY_STORE).clear();
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
    } catch {
      try { db.close(); } catch {}
      resolve(false);
    }
  });
}
