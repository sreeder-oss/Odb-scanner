// Shared DOM, modal/focus-trap, toast, status, and clipboard utilities for BayScope.

export const $ = (id) => document.getElementById(id);

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getScrollBehavior() {
  try {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'auto';
  } catch {}
  return 'smooth';
}

export function showToast(msg, variant = 'ok') {
  const container = $('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast toast-${variant}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

export function setStatus(text, level = 'info', meta = '') {
  const bar = $('status-bar');
  if (!bar) return;
  bar.className = `status-bar status-${level}`;
  const statusText = $('status-text');
  if (statusText) statusText.textContent = text;
  const statusMeta = $('status-meta');
  if (statusMeta) statusMeta.textContent = meta;
  const termState = $('term-state');
  if (termState) termState.textContent = text;
}

export function getFocusableElements(container) {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => !el.classList.contains('hidden') && el.offsetParent !== null);
}

export function trapFocusKeydown(e, container) {
  if (e.key !== 'Tab') return;
  const focusables = getFocusableElements(container);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

export function isModalOpen() {
  const el = $('modal-backdrop');
  return Boolean(el && !el.classList.contains('hidden'));
}

export function isDrawerOpen() {
  const el = $('nav-drawer');
  return Boolean(el && el.classList.contains('open'));
}

let lastFocusedEl = null;

export function setLastFocusedEl(el) {
  lastFocusedEl = el;
}

export function restoreLastFocusedEl() {
  const prev = lastFocusedEl;
  lastFocusedEl = null;
  if (prev && typeof prev.focus === 'function' && prev.isConnected) {
    prev.focus();
  }
}

export function openModal(title, htmlContent) {
  lastFocusedEl = document.activeElement;
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = htmlContent;
  const backdrop = $('modal-backdrop');
  backdrop.classList.remove('hidden');
  requestAnimationFrame(() => {
    const closeBtn = $('modal-close-btn');
    if (closeBtn) closeBtn.focus();
  });
}

export function closeModal() {
  const backdrop = $('modal-backdrop');
  if (!backdrop || backdrop.classList.contains('hidden')) return;
  backdrop.classList.add('hidden');
  restoreLastFocusedEl();
}

export function openConfirmModal({ title, message, confirmLabel = 'Confirm', confirmClass = 'btn-danger', onConfirm }) {
  openModal(
    title,
    `<p>${escapeHtml(message)}</p>
     <div class="inline-actions" style="margin-top:8px;">
       <button id="confirm-action-btn" class="btn ${confirmClass}" type="button">${escapeHtml(confirmLabel)}</button>
       <button id="cancel-action-btn" class="btn btn-subtle" type="button">Cancel</button>
     </div>`
  );
  $('confirm-action-btn')?.addEventListener('click', () => {
    closeModal();
    onConfirm?.();
  });
  $('cancel-action-btn')?.addEventListener('click', closeModal);
}

export async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg, 'ok');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast(successMsg, 'ok');
  }
}
