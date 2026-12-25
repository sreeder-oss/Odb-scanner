// Strict parser and validator for provider-agnostic confirmable BayScope AI actions.
// Actions are emitted inside ```bayscope-action JSON fences and are NEVER auto-executed;
// the UI renders them as safe one-tap confirm chips below the assistant message.

export const ALLOWED_AI_ACTIONS = new Set([
  'toggle_pids',
  'switch_profile',
  'mark_moment',
  'read_dtcs',
  'read_freeze_frame',
  'save_baseline',
]);

export const AI_ACTION_INSTRUCTIONS =
  'When helpful, you may suggest 1–3 safe one-tap app actions by appending fenced JSON blocks using the exact fence language `bayscope-action`. Never assume an action ran; the user must tap the chip to confirm. Allowed actions only: ' +
  '{"action":"toggle_pids","pids":["0106","0107"],"label":"Watch Fuel Trims"}, ' +
  '{"action":"switch_profile","profileId":"fuel","label":"Switch to Fuel Trims profile"}, ' +
  '{"action":"mark_moment","note":"Shudder at 20 mph","label":"Mark moment in log"}, ' +
  '{"action":"read_dtcs","label":"Refresh DTCs"}, ' +
  '{"action":"read_freeze_frame","label":"Read Freeze Frame (Mode 02)"}, ' +
  '{"action":"save_baseline","label":"Save drive as baseline"}.';

const ACTION_FENCE_RE = /```bayscope-action\s*([\s\S]*?)```/gi;

export function validateAiAction(rawObj, { validPidIds = null, validProfileIds = null } = {}) {
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) return null;
  const action = String(rawObj.action || '').trim();
  if (!ALLOWED_AI_ACTIONS.has(action)) return null;

  const fallbackLabels = {
    toggle_pids: 'Update dashboard PIDs',
    switch_profile: 'Switch diagnostic profile',
    mark_moment: 'Mark moment in log',
    read_dtcs: 'Refresh DTCs (03/07/0A)',
    read_freeze_frame: 'Read Freeze Frame (Mode 02)',
    save_baseline: 'Save drive as baseline',
  };
  const label = String(rawObj.label || fallbackLabels[action]).trim().slice(0, 60);

  if (action === 'toggle_pids') {
    if (!Array.isArray(rawObj.pids)) return null;
    const pids = rawObj.pids
      .map((p) => String(p || '').trim().toUpperCase())
      .filter((p) => /^[0-9A-F]{4,6}$|^CALC_[A-Z0-9_]+$/.test(p))
      .filter((p) => !validPidIds || validPidIds.has(p))
      .slice(0, 12);
    if (pids.length === 0) return null;
    return { action, pids, label };
  }

  if (action === 'switch_profile') {
    const profileId = String(rawObj.profileId || '').trim();
    if (!profileId || (validProfileIds && !validProfileIds.has(profileId))) return null;
    return { action, profileId, label };
  }

  if (action === 'mark_moment') {
    const note = String(rawObj.note || '').trim().slice(0, 120) || 'AI-flagged moment';
    return { action, note, label };
  }

  return { action, label };
}

/**
 * Strips ```bayscope-action fenced blocks from assistant markdown text and returns
 * validated action descriptors ready to render as confirmable UI chips.
 */
export function extractAiActions(markdownText, options = {}) {
  const source = String(markdownText || '');
  const actions = [];

  const cleanText = source
    .replace(ACTION_FENCE_RE, (_, body) => {
      try {
        const parsed = JSON.parse(String(body || '').trim());
        const candidates = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of candidates) {
          const valid = validateAiAction(item, options);
          if (valid && actions.length < 4) {
            actions.push(valid);
          }
        }
      } catch {
        // Malformed JSON block is stripped silently so raw JSON never clutters chat
      }
      return '';
    })
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { cleanText, actions };
}
