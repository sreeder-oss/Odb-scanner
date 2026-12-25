import test from 'node:test';
import assert from 'node:assert/strict';

import { compileFormula, validateFormula } from '../js/formula.js';
import {
  decodeSupportedBitmask,
  inspectObdReply,
  parseDtcResponse,
  parseMode0101,
} from '../js/obd-parser.js';
import {
  analyzeChannelQuality,
  buildCsvContent,
  createPidHealthTracker,
  extractMarkedMomentWindows,
  trimTrailingEmptyRows,
} from '../js/export.js';
import { getAllPidsMap } from '../js/pids.js';
import { renderQrCodeSvg } from '../js/qr.js';

test('formula evaluator handles standard math and 1-arg/2-arg s16()', () => {
  assert.equal(validateFormula('(A*256+B)/4').valid, true);
  assert.equal(compileFormula('(A*256+B)/4').evaluate([0x0b, 0xb8]), 750);
  assert.equal(compileFormula('s16(A, B) / 10').evaluate([0xff, 0x9c]), -10);
  assert.equal(compileFormula('s16(A*256+B)').evaluate([0xff, 0xff]), -1);
  assert.equal(validateFormula('window.alert(1)').valid, false);
});

test('OBD parser decodes bitmasks, DTCs, Mode 0101, and detects Mode 21/22 desyncs', () => {
  const mask = decodeSupportedBitmask([0xbe, 0x1f, 0xa8, 0x13], 0x0100);
  assert.equal(mask.supported.includes('010C'), true);
  assert.equal(mask.supported.includes('010D'), true);
  assert.equal(mask.hasNextBlock, true);

  const dtcs = parseDtcResponse('43 04 20 01 71 00 00', '03');
  assert.deepEqual(dtcs, ['P0420', 'P0171']);

  const m01 = parseMode0101([0x82, 0x07, 0x65, 0x00]);
  assert.equal(m01.milOn, true);
  assert.equal(m01.dtcCount, 2);

  const desync = inspectObdReply('61 05 12 34', '2101');
  assert.equal(desync.status, 'desync');
});

test('export trims trailing empty rows, flags stale/unsupported/sparse channels, and logs Start/End DTCs', () => {
  const pidMap = getAllPidsMap([]);
  const t0 = 1700000000000;
  const records = [];
  for (let i = 0; i < 20; i++) {
    records.push({
      ts: t0 + i * 1000,
      simulated: false,
      values: {
        '0115': 1.275, // pegged/stale >10s
        '0106': -2 + (i % 5), // normal active
        '010C': i < 2 ? 700 + i * 10 : null, // sparse (2/20 = 10%)
      },
      event: i === 10 ? 'shudder' : '',
    });
  }
  // Add 5 trailing empty rows after active cutoff
  for (let i = 20; i < 25; i++) {
    records.push({ ts: t0 + i * 1000, simulated: false, values: {}, event: '' });
  }

  const pids = ['0115', '0106', '010C', '0114'];
  const trim = trimTrailingEmptyRows(records, pids);
  assert.equal(trim.trimmedCount, 5);
  assert.equal(trim.trimmedRecords.length, 20);
  assert.equal(trim.activeCutoffSec, 19);

  const quality = analyzeChannelQuality(trim.trimmedRecords, pids, pidMap);
  const byPid = Object.fromEntries(quality.channels.map((c) => [c.pidHex, c]));
  assert.equal(byPid['0115'].flag, 'STALE / PEGGED');
  assert.equal(byPid['0106'].flag, 'Normal');
  assert.equal(byPid['010C'].flag, 'SPARSE');
  assert.equal(byPid['0114'].flag, 'UNSUPPORTED');

  const tracker = createPidHealthTracker({ staleThreshold: 5 });
  for (let i = 0; i < 7; i++) {
    tracker.record({ pid: '0115', status: 'ok', value: 1.275, elapsedSec: i });
  }
  assert.match(tracker.toCsvHeaderLine(pidMap), /stale x1/);

  const windows = extractMarkedMomentWindows(trim.trimmedRecords, pids, pidMap);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].marker, 'shudder');

  const csv = buildCsvContent({
    records,
    recordedPidIds: pids,
    pidMap,
    vehicleInfo: { milOn: true, dtcCount: 1, dtcs: { stored: ['P0420'], pending: [], permanent: ['P0420'] } },
    sessionStartDtcSnapshot: { milOn: false, dtcCount: 0, dtcs: { stored: [], pending: ['P0420'], permanent: ['P0420'] } },
    profileLabel: 'Infiniti · VQ35DE · CVT',
    pidHealthTracker: tracker,
    sessionPurpose: 'own',
    userNotes: 'Test drive',
    isSimulatedSession: false,
    samplingRateHz: 1.0,
  });

  assert.match(csv, /# === 1\. Session & Vehicle Identity ===/);
  assert.match(csv, /# === 2\. Fault Codes & Readiness Snapshot ===/);
  assert.match(csv, /# Session Start MIL \/ DTCs: MIL OFF/);
  assert.match(csv, /# Session End MIL \/ DTCs: MIL ON/);
  assert.match(csv, /# Active Data Cutoff: Telemetry stopped updating at 19s \(trimmed 5 empty trailing row\(s\)/);
  assert.match(csv, /# Stale \/ Pegged Sensor Alert: O2 B1S2 \(0115\)/);
  assert.match(csv, /# Unpopulated PIDs \(0 samples\): O2 B1S1 \(0114\)/);
  assert.match(csv, /# === 4\. Channel Summary Statistics ===/);
  assert.match(csv, /,data_quality,event$/m);
});

test('local QR generator produces valid SVG markup for pairing links', () => {
  const svg = renderQrCodeSvg('https://sreeder-oss.github.io/Odb-scanner/#pair_ai=p=openrouter&k=sk-or-test123', {
    pixelSize: 220,
  });
  assert.match(svg, /^<svg /);
  assert.match(svg, /<\/svg>$/);
});

test('gauge helpers flag thresholds, identify bipolar fuel trims, and sync drive script units', async () => {
  const { BIPOLAR_PIDS, evaluateGaugeSeverity, formatDriveScriptText } = await import('../js/gauge-helpers.js');
  assert.equal(BIPOLAR_PIDS.has('0106'), true);
  assert.equal(BIPOLAR_PIDS.has('010C'), false);
  assert.deepEqual(evaluateGaugeSeverity('0105', 110), { level: 'crit', label: 'HOT' });
  assert.deepEqual(evaluateGaugeSeverity('0105', 103), { level: 'warn', label: 'WARM' });
  assert.deepEqual(evaluateGaugeSeverity('0106', 22), { level: 'crit', label: 'LEAN' });
  assert.deepEqual(evaluateGaugeSeverity('0106', -14), { level: 'warn', label: 'RICH' });
  assert.deepEqual(evaluateGaugeSeverity('0142', 11.4), { level: 'crit', label: 'LOW V' });
  assert.deepEqual(evaluateGaugeSeverity('0105', 88), { level: '', label: '' });

  assert.match(formatDriveScriptText('Hold 15–25 mph steady', false), /24–40 km\/h \(15–25 mph\)/);
  assert.match(formatDriveScriptText('At coolant 80 °C+', true), /176 °F\+ \(80 °C\+\)/);
});
