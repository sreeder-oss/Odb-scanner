// Client-side BYOK AI Assistant module for BayScope OBD-II.
// Supports Anthropic (Claude), Google (Gemini), and OpenRouter (DeepSeek) direct from the browser via SSE streaming.
// Never hardcodes or logs API keys.

import { computeBaselineComparison, extractMarkedMomentWindows } from './export.js';
import { detectTelemetryAnomalies, segmentOperatingRegimes } from './diagnostics.js';
import { AI_ACTION_INSTRUCTIONS } from './ai-actions.js';

export const AI_PROVIDERS = {
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    defaultModel: 'claude-sonnet-4-5',
    models: [
      { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
      { id: 'claude-3-7-sonnet-latest', label: 'Claude 3.7 Sonnet' },
      { id: 'claude-3-5-haiku-latest', label: 'Claude 3.5 Haiku' },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
      { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    ],
  },
  gemini: {
    id: 'gemini',
    label: 'Google (Gemini)',
    defaultModel: 'gemini-2.5-flash',
    models: [
      { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
      { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' },
      { id: 'gemini-4-flash', label: 'Gemini 4 Flash' },
      { id: 'gemini-4-pro', label: 'Gemini 4 Pro' },
    ],
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter (DeepSeek)',
    defaultModel: 'deepseek/deepseek-v4.1-flash-1017',
    models: [
      { id: 'deepseek/deepseek-v4.1-flash-1017', label: 'DeepSeek V4.1 Flash (1017)' },
      { id: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' },
      { id: 'deepseek/deepseek-chat', label: 'DeepSeek Chat (V3)' },
      { id: 'deepseek/deepseek-r1', label: 'DeepSeek R1' },
    ],
  },
};

export const SYSTEM_PROMPT_BASE =
  "You are BayScope's diagnostic assistant. You receive OBD-II session context from a web app talking to an ELM327 adapter. Use only the data provided. Be explicit about uncertainty: OBD data points toward causes but does not prove them, and short drives can miss intermittent faults. Never dismiss CVT judder or shudder symptoms as 'no action needed' merely because zero DTCs are stored — evaluate RPM/speed stability, STFT oscillations, timing stability, and fluid service history (genuine NS-3 spec, temperature-controlled level check, TCM adaptation reset). When a savedVehicleBaseline is present, explicitly compare current metrics against the baseline. When operatingRegimes, detectedAnomalies, freezeFrame, mode06Tests, or recentDriveHistory are present, use them to distinguish idle vs cruise vs cold-start behavior and multi-drive trends. When the user is evaluating a used car, focus on risk, inspection items, seller questions, negotiation points, and walk-away triggers. When the user is troubleshooting their own vehicle, rank likely causes with the data that supports or argues against each, give next diagnostic steps cheapest and most informative first, and say whether it looks safe to keep driving. Be concise and avoid repeating the whole context back. Never invent PID values that were not provided. " +
  AI_ACTION_INSTRUCTIONS;

const KEY_PROVIDER = 'bayscope_ai_provider_v1';
const KEY_MODEL = 'bayscope_ai_model_v1';
const KEY_CUSTOM_MODEL = 'bayscope_ai_custom_model_v1';
const KEY_ANTHROPIC = 'bayscope_ai_key_anthropic_v1';
const KEY_GEMINI = 'bayscope_ai_key_gemini_v1';
const KEY_OPENROUTER = 'bayscope_ai_key_openrouter_v1';
const KEY_PRIVACY_ACK = 'bayscope_ai_privacy_ack_v1';

// Strip accidental "Bearer " prefix, surrounding quotes, zero-width characters, and whitespace when pasting on phone/desktop
export function sanitizeApiKey(rawKey) {
  let s = String(rawKey || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();
  if (/^bearer\s+/i.test(s)) {
    s = s.replace(/^bearer\s+/i, '').trim();
  }
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();
  // API keys never contain internal spaces or newlines
  s = s.replace(/\s+/g, '');
  return s;
}

export function detectProviderFromKey(cleanKey) {
  const k = sanitizeApiKey(cleanKey);
  if (k.startsWith('sk-or-')) return 'openrouter';
  if (k.startsWith('sk-ant-')) return 'anthropic';
  if (/^AIza[0-9A-Za-z_-]{20,}$/.test(k)) return 'gemini';
  return null;
}

function getKeyStorageSlot(provider) {
  if (provider === 'gemini') return KEY_GEMINI;
  if (provider === 'openrouter') return KEY_OPENROUTER;
  return KEY_ANTHROPIC;
}

const IDB_NAME = 'bayscope_ai_store_v1';
const IDB_STORE = 'kv';

function safeLocalSet(key, val) {
  try {
    localStorage.setItem(key, val);
    return localStorage.getItem(key) === val;
  } catch {
    // If partial CSV snapshot filled localStorage quota, evict it and retry once
    try {
      localStorage.removeItem('bayscope_last_partial_csv_v1');
      localStorage.setItem(key, val);
      return localStorage.getItem(key) === val;
    } catch {
      return false;
    }
  }
}

function safeLocalRemove(key) {
  try {
    localStorage.removeItem(key);
  } catch {}
}

function openAiIdb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet(key, value) {
  const db = await openAiIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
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

async function idbDelete(key) {
  const db = await openAiIdb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      try { db.close(); } catch {}
      resolve();
    }
  });
}

async function idbGetAll() {
  const db = await openAiIdb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const out = {};
      const req = store.openCursor();
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor) {
          out[cursor.key] = cursor.value;
          cursor.continue();
        } else {
          db.close();
          resolve(out);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      try { db.close(); } catch {}
      resolve(null);
    }
  });
}

export async function hydrateAiConfigFromIdb() {
  const dump = await idbGetAll();
  if (!dump) return false;
  let restored = false;
  const slots = [
    KEY_PROVIDER,
    KEY_MODEL,
    KEY_CUSTOM_MODEL,
    KEY_ANTHROPIC,
    KEY_GEMINI,
    KEY_OPENROUTER,
    KEY_PRIVACY_ACK,
  ];
  for (const k of slots) {
    const idbVal = dump[k];
    const lsVal = typeof localStorage !== 'undefined' ? localStorage.getItem(k) : null;
    if (idbVal && !lsVal) {
      safeLocalSet(k, String(idbVal));
      restored = true;
    }
  }
  return restored;
}

export function loadAiConfig() {
  const keys = {
    anthropic: sanitizeApiKey(localStorage.getItem(KEY_ANTHROPIC) || ''),
    gemini: sanitizeApiKey(localStorage.getItem(KEY_GEMINI) || ''),
    openrouter: sanitizeApiKey(localStorage.getItem(KEY_OPENROUTER) || ''),
  };

  const providerRaw = localStorage.getItem(KEY_PROVIDER);
  let provider = providerRaw && AI_PROVIDERS[providerRaw] ? providerRaw : null;

  // If no provider was explicitly stored, or the stored provider has no key while another provider DOES have a saved key,
  // auto-select the provider that has a saved key so the user never sees a false "No key saved" state.
  if (!provider || !keys[provider]) {
    const providerWithKey = ['openrouter', 'anthropic', 'gemini'].find((p) => Boolean(keys[p]));
    if (providerWithKey && (!provider || !providerRaw)) {
      provider = providerWithKey;
    }
  }
  if (!provider) provider = 'openrouter';

  const provMeta = AI_PROVIDERS[provider];
  const savedModel = localStorage.getItem(KEY_MODEL);
  const model = provMeta.models.some((m) => m.id === savedModel) ? savedModel : provMeta.defaultModel;
  const customModel = String(localStorage.getItem(KEY_CUSTOM_MODEL) || '').trim();

  return {
    provider,
    model,
    customModel,
    keys,
    privacyAck: localStorage.getItem(KEY_PRIVACY_ACK) === '1',
  };
}

export function saveAiProviderAndModel(provider, model, customModel = undefined) {
  const validProvider = AI_PROVIDERS[provider] ? provider : 'openrouter';
  const provMeta = AI_PROVIDERS[validProvider];
  const validModel = provMeta.models.some((m) => m.id === model) ? model : provMeta.defaultModel;
  safeLocalSet(KEY_PROVIDER, validProvider);
  safeLocalSet(KEY_MODEL, validModel);
  idbSet(KEY_PROVIDER, validProvider);
  idbSet(KEY_MODEL, validModel);
  if (customModel !== undefined) {
    const cleanCustom = String(customModel || '').trim();
    if (cleanCustom) {
      safeLocalSet(KEY_CUSTOM_MODEL, cleanCustom);
      idbSet(KEY_CUSTOM_MODEL, cleanCustom);
    } else {
      safeLocalRemove(KEY_CUSTOM_MODEL);
      idbDelete(KEY_CUSTOM_MODEL);
    }
  }
  return {
    provider: validProvider,
    model: validModel,
    customModel: String(localStorage.getItem(KEY_CUSTOM_MODEL) || '').trim(),
  };
}

export function saveAiKey(provider, keyStr) {
  const cleaned = sanitizeApiKey(keyStr);
  const storageKey = getKeyStorageSlot(provider);
  if (cleaned) {
    const persisted = safeLocalSet(storageKey, cleaned);
    idbSet(storageKey, cleaned);
    return { key: cleaned, persisted };
  }
  return { key: '', persisted: true };
}

// Build a hash-fragment pairing link (#pair_ai=...) so the API key never leaves the browser in HTTP requests
export function buildAiPairingUrl({ baseUrl, provider, model, apiKey }) {
  const cleanKey = sanitizeApiKey(apiKey);
  if (!cleanKey) {
    throw new Error('Save or paste an API key first before generating a phone QR code.');
  }
  const cleanBase = String(baseUrl || '').split('#')[0];
  const params = new URLSearchParams();
  params.set('p', provider);
  if (model) params.set('m', model);
  params.set('k', cleanKey);
  return `${cleanBase}#pair_ai=${params.toString()}`;
}

// Check URL hash on startup for #pair_ai=..., import key & provider into localStorage + IndexedDB, and scrub URL bar immediately
export function consumeAiPairingHash() {
  if (typeof window === 'undefined' || !window.location.hash) return null;
  const rawHash = window.location.hash.replace(/^#/, '');
  if (!rawHash.startsWith('pair_ai=')) return null;

  const queryPart = rawHash.slice('pair_ai='.length);
  const params = new URLSearchParams(queryPart);
  const rawKey = sanitizeApiKey(params.get('k') || '');
  const detected = detectProviderFromKey(rawKey);
  const requestedProv = params.get('p') || detected || 'openrouter';
  const validProv = AI_PROVIDERS[requestedProv] ? requestedProv : (detected || 'openrouter');
  const requestedModel = params.get('m') || AI_PROVIDERS[validProv].defaultModel;

  // Immediately strip the hash from the browser URL bar & history so the key cannot be bookmarked or leaked
  try {
    const cleanUrl = window.location.pathname + window.location.search;
    window.history.replaceState(null, '', cleanUrl);
  } catch {}

  if (!rawKey) return null;

  const isPresetModel = AI_PROVIDERS[validProv].models.some((m) => m.id === requestedModel);
  const saved = saveAiProviderAndModel(
    validProv,
    isPresetModel ? requestedModel : AI_PROVIDERS[validProv].defaultModel,
    isPresetModel ? '' : requestedModel
  );
  saveAiKey(saved.provider, rawKey);
  setPrivacyAck();
  return {
    provider: saved.provider,
    model: saved.customModel || saved.model,
    providerLabel: AI_PROVIDERS[saved.provider].label,
  };
}

export function clearAiKey(provider) {
  const storageKey = getKeyStorageSlot(provider);
  safeLocalRemove(storageKey);
  idbDelete(storageKey);
}

export function setPrivacyAck() {
  safeLocalSet(KEY_PRIVACY_ACK, '1');
  idbSet(KEY_PRIVACY_ACK, '1');
}

export function clearAllAiStorage() {
  const slots = [
    KEY_PROVIDER,
    KEY_MODEL,
    KEY_CUSTOM_MODEL,
    KEY_ANTHROPIC,
    KEY_GEMINI,
    KEY_OPENROUTER,
    KEY_PRIVACY_ACK,
  ];
  for (const k of slots) {
    safeLocalRemove(k);
    idbDelete(k);
  }
}

export function getModelDisplayName(provider, modelId) {
  const p = AI_PROVIDERS[provider] || AI_PROVIDERS.anthropic;
  const m = p.models.find((x) => x.id === modelId);
  return m ? m.label : modelId;
}

export function getProviderDisplayName(provider) {
  if (provider === 'gemini') return 'Google';
  if (provider === 'openrouter') return 'OpenRouter';
  return 'Anthropic';
}

// Build compact diagnostic context object for the system prompt
export function buildSessionContextObject({
  profile,
  mfrName,
  engineName,
  vehicleInfo,
  activeProfile = null,
  adapterInfo = null,
  pidHealthTracker = null,
  recordedPidIds = null,
  baseline = null,
  sessionPurpose,
  userNotes,
  dashboardPids,
  liveValues,
  pidMap,
  records,
  stats,
  recentDriveHistory = [],
  isSimulated,
}) {
  const t0 = records.length > 0 ? records[0].ts : Date.now();
  const durationS = records.length > 1
    ? Number(((records[records.length - 1].ts - records[0].ts) / 1000).toFixed(1))
    : 0;

  const monitorsNotReady = (vehicleInfo.monitors || [])
    .filter((m) => !m.ready)
    .map((m) => m.name);

  const mapDtcs = (codes, descMap) =>
    (codes || []).map((code) => ({
      code,
      description: descMap[code] || 'Standard OBD-II code',
    }));

  const activeDashboard = dashboardPids
    .map((id) => {
      const meta = pidMap.get(id);
      if (!meta) return null;
      const val = liveValues[id];
      return {
        pidHex: id,
        name: meta.name,
        latestValue: val !== null && val !== undefined && Number.isFinite(val) ? Number(val.toFixed(meta.decimals)) : null,
        unit: meta.unit,
      };
    })
    .filter(Boolean);

  const sessionStats = (stats || []).map((s) => ({
    pidHex: s.pidHex,
    name: s.name,
    unit: s.unit,
    start: s.first !== null && s.first !== undefined ? Number(s.first.toFixed(s.decimals)) : null,
    end: s.last !== null && s.last !== undefined ? Number(s.last.toFixed(s.decimals)) : null,
    min: Number(s.min.toFixed(s.decimals)),
    avg: Number(s.avg.toFixed(s.decimals)),
    max: Number(s.max.toFixed(s.decimals)),
    samples: s.count,
  }));

  const pidsForWindows = Array.isArray(recordedPidIds) && recordedPidIds.length > 0
    ? recordedPidIds
    : dashboardPids;
  const markedMomentWindows = extractMarkedMomentWindows(records, pidsForWindows, pidMap, {
    windowBeforeSec: 8,
    windowAfterSec: 8,
    maxRowsPerWindow: 30,
  }).map((w) => ({
    marker: w.marker,
    atSec: w.atSec,
    window: w.window,
    csv: w.csvBlock,
  }));

  const markedMoments = records
    .filter((r) => r.event && r.event.trim())
    .map((r) => ({
      elapsed_s: Number(((r.ts - t0) / 1000).toFixed(1)),
      label: r.event.trim(),
    }));

  const hasAnyDtcs = Boolean(
    (vehicleInfo.dtcs?.stored?.length || 0) +
      (vehicleInfo.dtcs?.pending?.length || 0) +
      (vehicleInfo.dtcs?.permanent?.length || 0)
  );

  const baselineComparisons = baseline
    ? computeBaselineComparison(stats || [], baseline).map((c) => ({
        pidHex: c.pidHex,
        name: c.name,
        unit: c.unit,
        currentAvg: Number(c.currentAvg.toFixed(c.decimals)),
        baselineAvg: Number(c.baselineAvg.toFixed(c.decimals)),
        deltaAvg: Number(c.deltaAvg.toFixed(c.decimals)),
        pctDelta: c.pctDelta !== null ? Number(c.pctDelta.toFixed(1)) : null,
      }))
    : null;

  const operatingRegimes = segmentOperatingRegimes(records, pidMap);
  const detectedAnomalies = detectTelemetryAnomalies(records, pidMap, { maxAnomalies: 5 });

  return {
    simulatedData: Boolean(isSimulated),
    sessionPurpose: sessionPurpose === 'buying' ? 'evaluating a used car' : 'own-vehicle troubleshooting',
    userNotes: userNotes || '',
    diagnosticProfile: activeProfile
      ? {
          id: activeProfile.id,
          name: activeProfile.name,
          category: activeProfile.category || 'custom',
          appliesTo: activeProfile.appliesTo || null,
          symptoms: activeProfile.symptoms || null,
          isCvtProfile: Boolean(activeProfile.isCvtProfile),
          analysisPrompt: activeProfile.analysisPrompt || '',
          driveScript: activeProfile.driveScript || [],
        }
      : null,
    cvtZeroDtcCaution: Boolean(activeProfile?.isCvtProfile && !hasAnyDtcs),
    adapterInfo: adapterInfo || null,
    telemetryHealth: pidHealthTracker?.toSummaryString
      ? pidHealthTracker.toSummaryString(pidMap)
      : 'all active PIDs steady',
    vehicleProfile: {
      manufacturer: mfrName,
      engine: engineName,
      transmission: profile.transId,
    },
    vin: vehicleInfo.vin || null,
    decodedMake: vehicleInfo.make || null,
    decodedYear: vehicleInfo.year || null,
    milOn: vehicleInfo.milOn,
    dtcCount: vehicleInfo.dtcCount,
    monitorsNotReady,
    clearHistory: {
      distanceWithMilKm: vehicleInfo.distanceWithMil,
      distanceSinceClearKm: vehicleInfo.distanceSinceClear,
      warmupsSinceClear: vehicleInfo.warmupsSinceClear,
      timeWithMilMin: vehicleInfo.timeWithMil,
      timeSinceClearMin: vehicleInfo.timeSinceClear,
    },
    dtcs: {
      stored: mapDtcs(vehicleInfo.dtcs?.stored, vehicleInfo.dtcDescriptions || {}),
      pending: mapDtcs(vehicleInfo.dtcs?.pending, vehicleInfo.dtcDescriptions || {}),
      permanent: mapDtcs(vehicleInfo.dtcs?.permanent, vehicleInfo.dtcDescriptions || {}),
    },
    freezeFrame: vehicleInfo.freezeFrame || null,
    mode06Tests: Array.isArray(vehicleInfo.mode06Tests) ? vehicleInfo.mode06Tests : [],
    recording: {
      sampleCount: records.length,
      duration_s: durationS,
    },
    activeDashboardPids: activeDashboard,
    sessionStatsPerPid: sessionStats,
    operatingRegimes,
    detectedAnomalies,
    savedVehicleBaseline: baseline
      ? {
          label: baseline.label || 'Known-good baseline',
          savedAt: baseline.savedAt || null,
          sampleCount: baseline.sampleCount || 0,
          comparisons: baselineComparisons,
        }
      : null,
    recentDriveHistory: Array.isArray(recentDriveHistory) ? recentDriveHistory : [],
    markedMoments,
    markedMomentWindows,
  };
}

export function buildCompactStatsTable(stats) {
  if (!stats || stats.length === 0) {
    return 'Per-PID session summary: No telemetry samples recorded yet.';
  }
  const lines = ['PID | Name | Unit | Start | End | Min | Avg | Max | Samples'];
  for (const s of stats) {
    const startStr = s.first !== null && s.first !== undefined ? s.first.toFixed(s.decimals) : '—';
    const endStr = s.last !== null && s.last !== undefined ? s.last.toFixed(s.decimals) : '—';
    lines.push(
      `${s.pidHex} | ${s.name} | ${s.unit} | ${startStr} | ${endStr} | ${s.min.toFixed(s.decimals)} | ${s.avg.toFixed(s.decimals)} | ${s.max.toFixed(s.decimals)} | ${s.count}`
    );
  }
  return lines.join('\n');
}

function formatHttpError(provider, status, rawBody) {
  const provName = getProviderDisplayName(provider);
  let detail = '';
  try {
    const parsed = JSON.parse(rawBody);
    detail = parsed?.error?.message || parsed?.message || rawBody;
  } catch {
    detail = rawBody;
  }
  const snippet = String(detail || '').trim().slice(0, 260);

  if (status === 401) {
    return `API key rejected by ${provName}${snippet ? ` (${snippet})` : ''}. Check that Provider matches your key (OpenRouter keys start with sk-or-v1-).`;
  }
  if (status === 402) {
    return `${provName} credits/billing error (HTTP 402)${snippet ? `: ${snippet}` : '. Add credits in your OpenRouter account.'}`;
  }
  if (status === 429) {
    return `Rate limited by ${provName}${snippet ? ` (${snippet})` : ''}. Wait a moment and try again.`;
  }
  return `${provName} HTTP ${status}${snippet ? `: ${snippet}` : ''}`;
}

function formatNetworkOrCorsError(provider, err) {
  const msg = err?.message || String(err);
  if (err instanceof TypeError || /failed to fetch|networkerror|load failed|cors/i.test(msg)) {
    if (provider === 'anthropic') {
      return `Request blocked or network error (${msg}). Note: Anthropic requires the anthropic-dangerous-direct-browser-access header (already included) and the provider must allow browser origins.`;
    }
    return `Request blocked by browser CORS policy or network error (${msg}). Verify your internet connection and that the provider allows browser origins.`;
  }
  return msg;
}

// Test connection with a minimal non-streaming request
export async function testAiConnection({ provider, model, apiKey }) {
  const key = sanitizeApiKey(apiKey);
  if (!key) {
    throw new Error('No API key entered for this provider.');
  }

  try {
    if (provider === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model,
          max_tokens: 16,
          system: 'Reply with OK.',
          messages: [{ role: 'user', content: 'ping' }],
        }),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(formatHttpError('anthropic', res.status, text));
      }
      return `Connected to ${getModelDisplayName('anthropic', model)}.`;
    }

    if (provider === 'openrouter') {
      // First verify the OpenRouter key itself against /api/v1/auth/key so we can distinguish
      // a bad/revoked key vs a model/credits issue clearly!
      const authRes = await fetch('https://openrouter.ai/api/v1/auth/key', {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` },
      });
      if (!authRes.ok) {
        const authText = await authRes.text().catch(() => '');
        throw new Error(formatHttpError('openrouter', authRes.status, authText));
      }

      const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://bayscope.app',
          'X-Title': 'BayScope OBD-II',
        },
        body: JSON.stringify({
          model,
          max_tokens: 16,
          messages: [
            { role: 'system', content: 'Reply with OK.' },
            { role: 'user', content: 'ping' },
          ],
        }),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(formatHttpError('openrouter', res.status, text));
      }
      return `Connected to ${getModelDisplayName('openrouter', model)} via OpenRouter.`;
    }

    // Gemini
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: 'Reply with OK.' }] },
        contents: [{ role: 'user', parts: [{ text: 'ping' }] }],
        generationConfig: { maxOutputTokens: 16 },
      }),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(formatHttpError('gemini', res.status, text));
    }
    return `Connected to ${getModelDisplayName('gemini', model)}.`;
  } catch (err) {
    if (
      err.message &&
      (err.message.includes('HTTP ') ||
        err.message.includes('API key rejected') ||
        err.message.includes('credits/billing') ||
        err.message.includes('Rate limited'))
    ) {
      throw err;
    }
    throw new Error(formatNetworkOrCorsError(provider, err));
  }
}

// Stream chat completion from Anthropic, Google Gemini, or OpenRouter via SSE
export async function streamAiChat({
  provider,
  model,
  apiKey,
  systemPrompt,
  messages,
  signal,
  onDelta,
}) {
  const key = sanitizeApiKey(apiKey);
  if (!key) {
    throw new Error(`No API key configured for ${getProviderDisplayName(provider)}.`);
  }

  let res;
  try {
    if (provider === 'anthropic') {
      res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal,
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          system: systemPrompt,
          messages: messages.map((m) => ({
            role: m.role === 'assistant' ? 'assistant' : 'user',
            content: m.content,
          })),
          stream: true,
        }),
      });
    } else if (provider === 'openrouter') {
      res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        signal,
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'https://bayscope.app',
          'X-Title': 'BayScope OBD-II',
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          stream: true,
          messages: [
            { role: 'system', content: systemPrompt },
            ...messages.map((m) => ({
              role: m.role === 'assistant' ? 'assistant' : 'user',
              content: m.content,
            })),
          ],
        }),
      });
    } else {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(key)}`;
      res = await fetch(url, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: messages.map((m) => ({
            role: m.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: m.content }],
          })),
        }),
      });
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      return { aborted: true };
    }
    throw new Error(formatNetworkOrCorsError(provider, err));
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(formatHttpError(provider, res.status, errText));
  }

  if (!res.body) {
    throw new Error('Streaming response body unavailable in this browser.');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const payloadStr = trimmed.slice(5).trim();
        if (!payloadStr || payloadStr === '[DONE]') continue;

        let evt;
        try {
          evt = JSON.parse(payloadStr);
        } catch {
          continue;
        }

        if (provider === 'anthropic') {
          if (evt.type === 'content_block_delta' && evt.delta?.type === 'text_delta' && evt.delta.text) {
            onDelta(evt.delta.text);
          } else if (evt.type === 'error') {
            throw new Error(evt.error?.message || 'Anthropic stream error');
          }
        } else if (provider === 'openrouter') {
          if (evt.error) {
            throw new Error(evt.error.message || 'OpenRouter stream error');
          }
          const deltaText = evt.choices?.[0]?.delta?.content;
          if (typeof deltaText === 'string' && deltaText.length > 0) {
            onDelta(deltaText);
          }
        } else {
          // Gemini SSE payload
          if (evt.error) {
            throw new Error(evt.error.message || 'Gemini stream error');
          }
          const parts = evt.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts)) {
            for (const part of parts) {
              if (part.text) onDelta(part.text);
            }
          }
        }
      }
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      return { aborted: true };
    }
    const streamErr = new Error(err.message || 'Stream interrupted');
    streamErr.interrupted = true;
    throw streamErr;
  }

  return { aborted: false };
}
