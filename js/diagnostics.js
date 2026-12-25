// Local Operating-Regime Segmentation & Automatic Anomaly / Correlation Detector
// Pure ES module (zero DOM dependencies) for BayScope OBD-II.

function roundTo(val, decimals = 2) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  const f = 10 ** Math.max(0, decimals);
  return Math.round(val * f) / f;
}

const REGIME_LABELS = {
  cold_start: 'Cold Start (<75°C)',
  warm_idle: 'Warm Idle',
  cruise: 'Cruise',
  high_load: 'High Load / WOT',
  decel: 'Decel',
  other: 'City / Transition',
};

const REGIME_KEYS = ['cold_start', 'warm_idle', 'cruise', 'high_load', 'decel', 'other'];

// Key diagnostic PIDs summarized inside each operating regime
const REGIME_SUMMARY_PIDS = [
  '010C', // RPM
  '010D', // Speed
  '0105', // Coolant
  '0106', // STFT B1
  '0107', // LTFT B1
  '0108', // STFT B2
  '0109', // LTFT B2
  '010E', // Timing Advance
  '0110', // MAF
  '0142', // Control Module Voltage
];

/**
 * Classify a single telemetry row into an operating regime.
 */
export function classifyRowRegime(row, prevSpeed = null) {
  const v = row?.values || {};
  const rpm = Number.isFinite(v['010C']) ? v['010C'] : null;
  const speed = Number.isFinite(v['010D']) ? v['010D'] : null;
  const coolant = Number.isFinite(v['0105']) ? v['0105'] : null;
  const load = Number.isFinite(v['0104']) ? v['0104'] : null;
  const throttle = Number.isFinite(v['0111']) ? v['0111'] : null;

  // Cold start takes precedence whenever coolant is reported below warm-up threshold
  if (coolant !== null && coolant < 75) {
    return 'cold_start';
  }

  // High load / WOT
  if ((load !== null && load >= 70) || (throttle !== null && throttle >= 55)) {
    return 'high_load';
  }

  // Warm idle
  if (speed !== null && speed <= 3 && (rpm === null || rpm >= 400)) {
    return 'warm_idle';
  }

  // Decel (speed dropping noticeably with low throttle)
  if (
    speed !== null &&
    prevSpeed !== null &&
    speed < prevSpeed - 2 &&
    (throttle === null || throttle <= 16)
  ) {
    return 'decel';
  }

  // Steady cruise
  if (speed !== null && speed >= 25 && (throttle === null || (throttle >= 14 && throttle <= 45))) {
    return 'cruise';
  }

  return 'other';
}

/**
 * Segments a drive into operating regimes (Cold Start, Warm Idle, Cruise, High Load, Decel)
 * so idle vacuum leaks or cold-start faults aren't masked by whole-drive averages.
 */
export function segmentOperatingRegimes(records, pidMap = null) {
  if (!Array.isArray(records) || records.length === 0) return {};

  const buckets = {};
  for (const key of REGIME_KEYS) {
    buckets[key] = {
      label: REGIME_LABELS[key],
      samples: 0,
      durationS: 0,
      pidAccum: new Map(),
    };
  }

  let prevSpeed = null;
  let prevTs = records[0].ts;

  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    const regime = classifyRowRegime(row, prevSpeed);
    const bucket = buckets[regime];
    bucket.samples += 1;

    if (i > 0 && Number.isFinite(row.ts) && Number.isFinite(prevTs)) {
      const dt = Math.max(0, Math.min(10, (row.ts - prevTs) / 1000));
      bucket.durationS += dt;
    }

    const values = row?.values || {};
    for (const pid of REGIME_SUMMARY_PIDS) {
      const raw = values[pid];
      if (!Number.isFinite(raw)) continue;
      let acc = bucket.pidAccum.get(pid);
      if (!acc) {
        acc = { count: 0, sum: 0, min: Infinity, max: -Infinity };
        bucket.pidAccum.set(pid, acc);
      }
      acc.count += 1;
      acc.sum += raw;
      if (raw < acc.min) acc.min = raw;
      if (raw > acc.max) acc.max = raw;
    }

    if (Number.isFinite(values['010D'])) prevSpeed = values['010D'];
    prevTs = row.ts;
  }

  const out = {};
  for (const key of REGIME_KEYS) {
    const b = buckets[key];
    if (b.samples === 0) continue;
    const stats = {};
    for (const [pid, acc] of b.pidAccum.entries()) {
      const meta = pidMap?.get?.(pid);
      const dec = meta?.decimals ?? 1;
      stats[pid] = {
        name: meta?.shortName || pid,
        unit: meta?.unit || '',
        avg: roundTo(acc.sum / acc.count, dec),
        min: roundTo(acc.min, dec),
        max: roundTo(acc.max, dec),
      };
    }
    out[key] = {
      label: b.label,
      samples: b.samples,
      durationS: roundTo(b.durationS, 1),
      stats,
    };
  }

  return out;
}

/**
 * Detects notable telemetry anomalies and pairs co-occurring spikes within 2.5s.
 */
export function detectTelemetryAnomalies(
  records,
  pidMap = null,
  { maxAnomalies = 5 } = {}
) {
  if (!Array.isArray(records) || records.length < 3) return [];

  const t0 = records[0].ts;
  const rawEvents = [];
  const cooldownMs = 15000;
  const lastFired = new Map();

  const pushEvent = (kind, severity, ts, summary, pids) => {
    const prev = lastFired.get(kind) ?? -Infinity;
    if (ts - prev < cooldownMs) return;
    lastFired.set(kind, ts);
    rawEvents.push({
      kind,
      severity, // 'crit' | 'warn'
      atSec: roundTo((ts - t0) / 1000, 1),
      ts,
      summary,
      pids,
    });
  };

  let stftHighStreak = 0;
  let ltftHighStreak = 0;
  let prevIdleRpm = null;
  let prevIdleTs = null;
  let coolantReachedWarm = false;
  let maxCoolantSeen = -Infinity;

  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    const v = row?.values || {};
    const ts = row.ts;

    // 1. Sustained fuel trim excursions
    const stft1 = Number.isFinite(v['0106']) ? v['0106'] : null;
    const stft2 = Number.isFinite(v['0108']) ? v['0108'] : null;
    const peakStft = Math.max(
      stft1 !== null ? Math.abs(stft1) : 0,
      stft2 !== null ? Math.abs(stft2) : 0
    );
    if (peakStft >= 15) {
      stftHighStreak += 1;
      if (stftHighStreak >= 2) {
        const val = stft1 !== null && Math.abs(stft1) >= Math.abs(stft2 ?? 0) ? stft1 : stft2;
        const pid = stft1 !== null && Math.abs(stft1) >= Math.abs(stft2 ?? 0) ? '0106' : '0108';
        pushEvent(
          'stft_excursion',
          peakStft >= 22 ? 'crit' : 'warn',
          ts,
          `STFT ${val > 0 ? '+' : ''}${roundTo(val, 1)}% (${val > 0 ? 'lean' : 'rich'})`,
          [pid]
        );
      }
    } else {
      stftHighStreak = 0;
    }

    const ltft1 = Number.isFinite(v['0107']) ? v['0107'] : null;
    const ltft2 = Number.isFinite(v['0109']) ? v['0109'] : null;
    const peakLtft = Math.max(
      ltft1 !== null ? Math.abs(ltft1) : 0,
      ltft2 !== null ? Math.abs(ltft2) : 0
    );
    if (peakLtft >= 12) {
      ltftHighStreak += 1;
      if (ltftHighStreak >= 2) {
        const val = ltft1 !== null && Math.abs(ltft1) >= Math.abs(ltft2 ?? 0) ? ltft1 : ltft2;
        const pid = ltft1 !== null && Math.abs(ltft1) >= Math.abs(ltft2 ?? 0) ? '0107' : '0109';
        pushEvent(
          'ltft_excursion',
          peakLtft >= 20 ? 'crit' : 'warn',
          ts,
          `LTFT ${val > 0 ? '+' : ''}${roundTo(val, 1)}% (${val > 0 ? 'lean' : 'rich'})`,
          [pid]
        );
      }
    } else {
      ltftHighStreak = 0;
    }

    // 2. Charging voltage sag / spike (while engine is running)
    const volt = Number.isFinite(v['0142']) ? v['0142'] : null;
    const rpm = Number.isFinite(v['010C']) ? v['010C'] : null;
    if (volt !== null && (rpm === null || rpm > 400)) {
      if (volt < 12.6) {
        pushEvent(
          'voltage_sag',
          volt < 11.8 ? 'crit' : 'warn',
          ts,
          `Battery/alternator sag ${roundTo(volt, 2)} V while running`,
          ['0142']
        );
      } else if (volt > 15.0) {
        pushEvent(
          'voltage_spike',
          volt > 15.4 ? 'crit' : 'warn',
          ts,
          `Charging voltage high ${roundTo(volt, 2)} V`,
          ['0142']
        );
      }
    }

    // 3. Idle RPM dip / hunting
    const speed = Number.isFinite(v['010D']) ? v['010D'] : null;
    if (rpm !== null && speed !== null && speed <= 3) {
      if (prevIdleRpm !== null && prevIdleTs !== null && ts - prevIdleTs <= 3000) {
        const delta = Math.abs(rpm - prevIdleRpm);
        if (delta >= 180) {
          pushEvent(
            'idle_rpm_hunting',
            delta >= 320 ? 'crit' : 'warn',
            ts,
            `Idle RPM swung ${Math.round(prevIdleRpm)} → ${Math.round(rpm)} RPM (Δ${Math.round(delta)})`,
            ['010C']
          );
        }
      }
      prevIdleRpm = rpm;
      prevIdleTs = ts;
    } else {
      prevIdleRpm = null;
      prevIdleTs = null;
    }

    // 4. Coolant overheating or tracking warm-up
    const coolant = Number.isFinite(v['0105']) ? v['0105'] : null;
    if (coolant !== null) {
      if (coolant > maxCoolantSeen) maxCoolantSeen = coolant;
      if (coolant >= 75) coolantReachedWarm = true;
      if (coolant >= 105) {
        pushEvent(
          'coolant_hot',
          coolant >= 110 ? 'crit' : 'warn',
          ts,
          `Coolant elevated at ${roundTo(coolant, 0)} °C`,
          ['0105']
        );
      }
    }
  }

  // 5. Slow warm-up / stuck-open thermostat check across full drive
  const durationS = (records[records.length - 1].ts - t0) / 1000;
  if (durationS >= 420 && !coolantReachedWarm && Number.isFinite(maxCoolantSeen)) {
    rawEvents.push({
      kind: 'slow_warmup',
      severity: 'warn',
      atSec: roundTo(durationS, 1),
      ts: records[records.length - 1].ts,
      summary: `Coolant never reached 75 °C over ${Math.round(durationS / 60)} min (peak ${roundTo(maxCoolantSeen, 0)} °C — check thermostat)`,
      pids: ['0105'],
    });
  }

  // 6. Pair co-occurring anomalies within 2.5s
  rawEvents.sort((a, b) => a.ts - b.ts);
  const grouped = [];
  for (const ev of rawEvents) {
    const prev = grouped[grouped.length - 1];
    if (prev && ev.ts - prev.ts <= 2500 && prev.kind !== ev.kind) {
      prev.summary = `${prev.summary} + ${ev.summary}`;
      prev.kind = `${prev.kind}+${ev.kind}`;
      prev.severity = prev.severity === 'crit' || ev.severity === 'crit' ? 'crit' : 'warn';
      prev.pids = Array.from(new Set([...prev.pids, ...ev.pids]));
      prev.correlated = true;
    } else {
      grouped.push({ ...ev, correlated: false });
    }
  }

  // Prioritize critical & correlated events, keep order readable by timestamp
  const ranked = grouped
    .sort((a, b) => {
      const score = (x) => (x.severity === 'crit' ? 2 : 0) + (x.correlated ? 1 : 0);
      return score(b) - score(a) || a.ts - b.ts;
    })
    .slice(0, maxAnomalies)
    .sort((a, b) => a.ts - b.ts);

  return ranked.map(({ kind, severity, atSec, summary, pids, correlated }) => ({
    kind,
    severity,
    atSec,
    summary,
    pids: pids.map((id) => pidMap?.get?.(id)?.shortName || id),
    correlated,
  }));
}

export function formatRegimesForText(regimes) {
  const entries = Object.entries(regimes || {});
  if (entries.length === 0) return 'No operating regime data recorded yet.';
  return entries
    .map(([, r]) => {
      const parts = Object.values(r.stats || {})
        .slice(0, 6)
        .map((s) => `${s.name} avg ${s.avg}${s.unit ? ` ${s.unit}` : ''}`);
      return `- ${r.label} (${r.samples} samples, ${r.durationS}s): ${parts.join(', ') || 'no summary PIDs'}`;
    })
    .join('\n');
}

export function formatAnomaliesForText(anomalies) {
  if (!Array.isArray(anomalies) || anomalies.length === 0) {
    return 'No automated anomalies flagged.';
  }
  return anomalies
    .map(
      (a) =>
        `- [${a.severity.toUpperCase()}${a.correlated ? ', CORRELATED' : ''}] @ t+${a.atSec}s: ${a.summary}`
    )
    .join('\n');
}
