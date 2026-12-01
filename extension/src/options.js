import { getSettings, saveSettings } from './rationale.js';

const FIELDS = ['provider', 'endpoint', 'model', 'apiKey'];
const $ = (id) => document.getElementById(id);

async function requestHost(endpoint) {
  try {
    const origin = new URL(endpoint).origin + '/*';
    await chrome.permissions?.request({ origins: [origin] });
  } catch { /* invalid URL or permission denied: save anyway */ }
}

async function init() {
  const s = await getSettings();
  for (const f of FIELDS) $(f).value = s[f] || '';
  $('save').addEventListener('click', async () => {
    const v = {};
    for (const f of FIELDS) v[f] = $(f).value.trim();
    if (v.endpoint) await requestHost(v.endpoint);
    await saveSettings(v);
    $('status').textContent = 'Saved.';
  });
}
if (typeof document !== 'undefined') init();
