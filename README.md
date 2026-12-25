# BayScope OBD-II

A phone-first ELM327 OBD-II diagnostic PWA for live engine telemetry, trouble codes, pre-purchase used-car test drives, and AI-ready diagnostic exports.

**Live app:** https://sreeder-oss.github.io/Odb-scanner/

## Features

- **Live Dashboard & Diagnostic Instruments** — up to 10 gauges (up to 20 on fast STN/OBDLink adapters; auto-capped at 6 on ELM327 v1.3a clones to keep sample rate high), center-zero bipolar fuel-trim bars, live warning/critical threshold indicators, and a 4-channel live Chart.js trace.
- **Dark Garage & Daylight Cabin Themes** — 1-tap high-contrast light theme for bright windshields and sunlit driveways.
- **Scan Targets & Drive Scripts** — symptom, maintenance, and trouble-code profiles (including Jatco CVT judder, Catalyst/emissions with Bank 1 + Bank 2 V6 support, Fuel-trim hunt, Misfire, Warm-up/thermostat, and Pre-purchase test drive) with unit-synced drive scripts and one-tap symptom marking.
- **Trouble Codes & Readiness (Modes 03 / 07 / 0A / 04)** — reads Stored (03), Pending (07), and Permanent (0A) codes, emissions readiness monitors, and distance/warm-ups since clear (`<80 km` / `<5 warm-ups` recent-clear alert). Includes an explicit, confirmation-gated **Clear codes (Mode 04)** action.
- **Reorganized Diagnostic CSV & AI Exports** — `#`-commented 4-section specification header (Session & Vehicle Identity, Start/End MIL & DTC Snapshot, Telemetry Health & Data Quality Flags, Auto-Computed Channel Summary Statistics), automatic trailing empty-row trimming with active data cutoff reporting, `data_quality` column, ±8s marked-moment context windows, and 1–2 Hz AI-sized downsampling.
- **BYOK AI Assistant + Offline QR Phone Pairing** — direct browser-to-provider streaming chat (OpenRouter / DeepSeek, Anthropic Claude, Google Gemini, plus custom model ID override) with local `#hash`-fragment QR pairing to transfer keys from desktop to phone without touching any server.
- **Custom PIDs & Safe Formula Evaluator** — define Mode 21/22 manufacturer PIDs with a CAN header and safe recursive-descent formula parser (`A`–`H`, `s8()`, `s16()`, `min()`, `max()`, `abs()`, no `eval`).
- **In-App Field Guide** — 11 searchable plain-English chapters linked contextually from every screen.
- **Vehicle Simulator** — test every screen and scenario offline with no car required (simulated rows are always clearly flagged).

## Before Using in a Car

- **Adapters & Browsers**: Requires **HTTPS** and **Chrome or Edge** (desktop or Android).
  - *Connect: BLE adapter* — Bluetooth Low Energy adapters via Web Bluetooth.
  - *Connect: Classic / USB* — Bluetooth Classic ELM327 clones and USB cables via Web Serial. Pair Bluetooth Classic in your OS Bluetooth settings first (PIN is usually `1234` or `0000`).
  - **WiFi adapters are unsupported** — browsers cannot open raw TCP sockets to `192.168.0.10`.
- **Safety**: Test parked first. Never operate the screen while driving; have a passenger watch the gauges or mark moments.

## Running Locally & Running Tests

No build step or npm install is required. Serve the repository over localhost (treated as a secure context by Chrome/Edge):

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000` in Chrome or Edge.

Run the automated unit test suite (Node.js 20+ built-in test runner):

```bash
node --test tests/*.test.mjs
```

## Project Structure

- `index.html`, `styles.css`, `app.js` — PWA shell, Dark/Daylight themes, views, and live polling loop
- `js/dom.js` — shared DOM, modal/focus-trap, toast, status, and clipboard utilities
- `js/gauge-helpers.js` — bipolar fuel-trim flags, threshold severity rules, and unit-synced drive scripts
- `js/elm327.js`, `js/obd-parser.js`, `js/formula.js` — ELM327 transport, response parsing, and safe formula evaluator
- `js/pids.js`, `js/profiles.js`, `js/simulator.js` — standard/calculated PIDs, diagnostic profiles, and offline simulator
- `js/export.js`, `js/ai.js`, `js/qr.js`, `js/guide.js` — reorganized CSV/AI exports, BYOK AI chat, local QR pairing, and Field Guide
- `tests/bayscope.test.mjs` — Node.js built-in unit tests (run automatically via `.github/workflows/ci.yml`)
- `sw.js`, `manifest.webmanifest`, `404.html`, `icons/` — offline Service Worker shell and app assets

## Stack

Plain ES-module HTML, CSS, and JavaScript. Chart.js via CDN. Offline Service Worker shell. Zero build step.
