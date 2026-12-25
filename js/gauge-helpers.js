// Pure gauge display helpers: bipolar fuel-trim detection, threshold severity alerts, and unit-synced drive scripts.

export const BIPOLAR_PIDS = new Set([
  '0106',
  '0107',
  '0108',
  '0109',
  'CALC_TOTAL_FT_B1',
  'CALC_TOTAL_FT_B2',
]);

export function evaluateGaugeSeverity(pidHex, rawVal) {
  if (rawVal === null || rawVal === undefined || !Number.isFinite(rawVal)) {
    return { level: '', label: '' };
  }
  if (pidHex === '0105') {
    if (rawVal >= 108) return { level: 'crit', label: 'HOT' };
    if (rawVal >= 102) return { level: 'warn', label: 'WARM' };
  } else if (pidHex === '0142') {
    if (rawVal < 11.8 || rawVal > 15.2) return { level: 'crit', label: rawVal < 11.8 ? 'LOW V' : 'HIGH V' };
    if (rawVal < 12.6 || rawVal > 14.8) return { level: 'warn', label: rawVal < 12.6 ? 'LOW V' : 'HIGH V' };
  } else if (pidHex === '0106' || pidHex === '0107' || pidHex === '0108' || pidHex === '0109') {
    if (Math.abs(rawVal) >= 20) return { level: 'crit', label: rawVal > 0 ? 'LEAN' : 'RICH' };
    if (Math.abs(rawVal) >= 12) return { level: 'warn', label: rawVal > 0 ? 'LEAN' : 'RICH' };
  } else if (pidHex === 'CALC_TOTAL_FT_B1' || pidHex === 'CALC_TOTAL_FT_B2') {
    if (Math.abs(rawVal) >= 25) return { level: 'crit', label: rawVal > 0 ? 'LEAN' : 'RICH' };
    if (Math.abs(rawVal) >= 15) return { level: 'warn', label: rawVal > 0 ? 'LEAN' : 'RICH' };
  } else if (pidHex === '013C' || pidHex === '013D') {
    if (rawVal >= 880) return { level: 'crit', label: 'HOT' };
    if (rawVal >= 820) return { level: 'warn', label: 'HIGH' };
  } else if (pidHex === '010C') {
    if (rawVal >= 6200) return { level: 'crit', label: 'REDLINE' };
    if (rawVal >= 5500) return { level: 'warn', label: 'HIGH' };
  }
  return { level: '', label: '' };
}

export function formatDriveScriptText(text, useImperial) {
  let out = String(text || '');
  if (!useImperial) {
    // Annotate mph ranges with km/h when user is viewing Metric gauges
    out = out.replace(/(\d+)\s*[–-]\s*(\d+)\s*mph/gi, (_, a, b) => {
      const ka = Math.round(Number(a) * 1.60934);
      const kb = Math.round(Number(b) * 1.60934);
      return `${ka}–${kb} km/h (${a}–${b} mph)`;
    });
    out = out.replace(/(?<!\()\b(\d+)\s*mph\b(?!\))/gi, (_, a) => {
      const ka = Math.round(Number(a) * 1.60934);
      return `${ka} km/h (${a} mph)`;
    });
  } else {
    // Annotate °C values with °F when user is viewing Imperial gauges
    out = out.replace(/(\d+)\s*[–-]\s*(\d+)\s*°C/g, (_, a, b) => {
      const fa = Math.round(Number(a) * 9 / 5 + 32);
      const fb = Math.round(Number(b) * 9 / 5 + 32);
      return `${fa}–${fb} °F (${a}–${b} °C)`;
    });
    out = out.replace(/(?<!\()\b(\d+)\s*°C(\+?)/g, (_, a, plus) => {
      const fa = Math.round(Number(a) * 9 / 5 + 32);
      return `${fa} °F${plus} (${a} °C${plus})`;
    });
  }
  return out;
}
