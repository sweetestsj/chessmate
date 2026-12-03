import { getSettings, saveSettings } from './rationale.js';
import { validateSettings, permissionOrigin } from './settings-ui.js';
import { loadBlunderEnabled, saveBlunderEnabled } from './blunder.js';
import { loadThreatAlerts, saveThreatAlerts, loadThreatPlanner, saveThreatPlanner } from './threats.js';
import { loadFeedbackMode, saveFeedbackMode } from './feedback.js';
import { FAIRPLAY_TITLE, FAIRPLAY_TEXT, LEARNING_TEXT } from './fairplay.js';

const FIELDS = ['provider', 'endpoint', 'model', 'apiKey'];
const $ = (id) => document.getElementById(id);

/** Ask for the single custom-endpoint origin. Returns true if granted/not needed. */
async function requestHost(endpoint) {
  const origin = permissionOrigin(endpoint);
  if (!origin) return true;
  try { return !!(await chrome.permissions.request({ origins: [origin] })); } catch { return false; }
}

function setStatus(text, kind) {
  const s = $('status');
  s.textContent = text;
  s.className = kind || '';
}

async function init() {
  $('fairplayTitle').textContent = `${FAIRPLAY_TITLE}: `;
  $('fairplayText').textContent = FAIRPLAY_TEXT;
  $('learning').textContent = LEARNING_TEXT;
  const s = await getSettings();
  for (const f of FIELDS) $(f).value = s[f] || '';
  $('useAi').checked = Boolean(s.useAi);
  $('blunderAlerts').checked = await loadBlunderEnabled();
  $('blunderAlerts').addEventListener('change', () => { saveBlunderEnabled($('blunderAlerts').checked); setStatus(`Blunder alerts ${$('blunderAlerts').checked ? 'on' : 'off'}.`, 'ok'); });
  const threatEl = $('threatAlerts');
  if (threatEl) {
    threatEl.checked = await loadThreatAlerts();
    threatEl.addEventListener('change', () => { saveThreatAlerts(threatEl.checked); setStatus(`Opponent threat alerts ${threatEl.checked ? 'on' : 'off'}.`, 'ok'); });
  }
  const plannerEl = $('threatPlanner');
  if (plannerEl) {
    plannerEl.checked = await loadThreatPlanner();
    plannerEl.addEventListener('change', () => { saveThreatPlanner(plannerEl.checked); setStatus(`Threat planner ${plannerEl.checked ? 'on' : 'off'}.`, 'ok'); });
  }
  const feedbackEl = $('feedbackMode');
  if (feedbackEl) {
    feedbackEl.checked = await loadFeedbackMode();
    feedbackEl.addEventListener('change', () => { saveFeedbackMode(feedbackEl.checked); setStatus(`Self-play feedback mode ${feedbackEl.checked ? 'on' : 'off'}.`, 'ok'); });
  }
  $('save').addEventListener('click', async () => {
    const v = { useAi: $('useAi').checked };
    for (const f of FIELDS) v[f] = $(f).value.trim();
    const r = validateSettings(v);
    for (const f of FIELDS) $(`err-${f}`).textContent = r.errors[f] || '';
    if (!r.ok) { setStatus('Not saved: fix the highlighted fields.', 'error'); return; }
    const granted = await requestHost(v.endpoint);
    try { await saveSettings(v); } catch { setStatus('Could not save settings (storage unavailable).', 'error'); return; }
    if (!granted) setStatus('Saved, but permission for the custom endpoint was denied, so AI calls to it will fail. Save again to re-request.', 'warn');
    else setStatus(['Saved.', ...r.warnings].join(' '), 'ok');
  });
}
if (typeof document !== 'undefined') init();
