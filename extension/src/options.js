import { getSettings, saveSettings } from './rationale.js';
import { validateSettings, permissionOrigin } from './settings-ui.js';
import { loadBlunderEnabled, saveBlunderEnabled } from './blunder.js';
import { loadThreatAlerts, saveThreatAlerts, loadThreatPlanner, saveThreatPlanner } from './threats.js';
import {
  COACHING_MODE_KEY, FEEDBACK_MODE_KEY, normalizeCoachingMode, normalizeFeedbackMode, loadCoachingMode, saveCoachingMode,
} from './feedback.js';
import { fairplayCopy, LIVE_WARNING_KEY, normalizeLiveWarning, loadLiveWarning, saveLiveWarning } from './fairplay.js';
import { EVAL_BAR_KEY, normalizeEvalBar, loadEvalBar, saveEvalBar } from './evalbar.js';
import { HEATMAP_KEY, normalizeHeatmapEnabled, loadHeatmapEnabled, saveHeatmapEnabled } from './heatmap.js';
import { LANG_KEY, DEFAULT_LANG, LANGUAGES, normalizeLang, loadLang, saveLang, t } from './i18n.js';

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
  if (!s) return;
  s.textContent = text;
  s.className = kind || '';
}

function applyOptionsLang(lang) {
  const l = normalizeLang(lang);
  const copy = fairplayCopy(l);
  const setTxt = (id, text) => { const el = $(id); if (el) el.textContent = text; };
  setTxt('fairplayTitle', `${copy.title}: `);
  setTxt('fairplayText', copy.text);
  setTxt('learning', copy.learning);
  setTxt('optionsHeading', t('options.heading', {}, l));
  setTxt('langLabel', t('options.langLabel', {}, l));
  setTxt('introText', t('options.intro', {}, l));
  setTxt('useAiText', t('options.useAi', {}, l));
  setTxt('providerLabel', t('options.provider', {}, l));
  setTxt('endpointLabel', t('options.endpoint', {}, l));
  setTxt('modelLabel', t('options.model', {}, l));
  setTxt('apiKeyLabel', t('options.apiKey', {}, l));
  setTxt('blunderAlertsText', t('options.blunderAlerts', {}, l));
  setTxt('threatAlertsText', t('options.threatAlerts', {}, l));
  setTxt('threatPlannerText', t('options.threatPlanner', {}, l));
  setTxt('evalBarText', t('options.evalBar', {}, l));
  setTxt('boardHeatmapText', t('options.boardHeatmap', {}, l));
  setTxt('coachingModeLabel', t('options.coachingModeLabel', {}, l));
  setTxt('coachingModeDesc', t('options.coachingModeDesc', {}, l));
  setTxt('liveWarningText', t('options.liveWarning', {}, l));
  setTxt('save', t('options.save', {}, l));
  const ep = $('endpoint');
  if (ep && 'placeholder' in ep) ep.placeholder = t('options.endpointPlaceholder', {}, l);
  const prov = $('provider');
  if (prov && prov.options) {
    const keyMap = { openai: 'options.providerOpenai', anthropic: 'options.providerAnthropic', gemini: 'options.providerGemini' };
    for (const opt of Array.from(prov.options)) {
      if (Object.hasOwn(keyMap, opt.value)) opt.textContent = t(keyMap[opt.value], {}, l);
    }
  }
  const cm = $('coachingMode');
  if (cm && cm.options) {
    for (const opt of Array.from(cm.options)) {
      const k = `coaching.${opt.value}.label`;
      const tr = t(k, {}, l);
      if (tr !== k) opt.textContent = tr;
    }
  }
  const langEl = $('lang');
  if (langEl && langEl.value !== l) langEl.value = l;
  return l;
}

async function init() {
  let currentLang = DEFAULT_LANG;
  applyOptionsLang(currentLang);
  const langEl = $('lang');
  const savedLang = await loadLang();
  currentLang = applyOptionsLang(savedLang);
  if (langEl) {
    langEl.value = currentLang;
    langEl.addEventListener('change', async () => {
      const next = await saveLang(langEl.value);
      currentLang = applyOptionsLang(next);
      const name = LANGUAGES[currentLang]?.name || currentLang;
      setStatus(t('options.langChanged', { name }, currentLang), 'ok');
    });
  }
  try {
    globalThis.chrome?.storage?.onChanged?.addListener?.((ch, area) => {
      if (area !== 'local') return;
      if (ch?.[LANG_KEY]) currentLang = applyOptionsLang(normalizeLang(ch[LANG_KEY].newValue));
      if (ch?.[COACHING_MODE_KEY] && $('coachingMode')) {
        $('coachingMode').value = normalizeCoachingMode(ch[COACHING_MODE_KEY].newValue);
      } else if (ch?.[FEEDBACK_MODE_KEY] && $('coachingMode')) {
        $('coachingMode').value = normalizeFeedbackMode(ch[FEEDBACK_MODE_KEY].newValue) ? 'post_game' : 'full';
      }
      if (ch?.[LIVE_WARNING_KEY] && $('liveWarning')) {
        $('liveWarning').checked = normalizeLiveWarning(ch[LIVE_WARNING_KEY].newValue);
      }
      if (ch?.[EVAL_BAR_KEY] && $('evalBar')) {
        $('evalBar').checked = normalizeEvalBar(ch[EVAL_BAR_KEY].newValue);
      }
      if (ch?.[HEATMAP_KEY] && $('boardHeatmap')) {
        $('boardHeatmap').checked = normalizeHeatmapEnabled(ch[HEATMAP_KEY].newValue);
      }
    });
  } catch { /* ignore */ }

  const s = await getSettings();
  for (const f of FIELDS) $(f).value = s[f] || '';
  $('useAi').checked = Boolean(s.useAi);
  $('blunderAlerts').checked = await loadBlunderEnabled();
  $('blunderAlerts').addEventListener('change', () => {
    saveBlunderEnabled($('blunderAlerts').checked);
    setStatus(t($('blunderAlerts').checked ? 'options.blunderOn' : 'options.blunderOff', {}, currentLang), 'ok');
  });
  const threatEl = $('threatAlerts');
  if (threatEl) {
    threatEl.checked = await loadThreatAlerts();
    threatEl.addEventListener('change', () => {
      saveThreatAlerts(threatEl.checked);
      setStatus(t(threatEl.checked ? 'options.threatOn' : 'options.threatOff', {}, currentLang), 'ok');
    });
  }
  const plannerEl = $('threatPlanner');
  if (plannerEl) {
    plannerEl.checked = await loadThreatPlanner();
    plannerEl.addEventListener('change', () => {
      saveThreatPlanner(plannerEl.checked);
      setStatus(t(plannerEl.checked ? 'options.plannerOn' : 'options.plannerOff', {}, currentLang), 'ok');
    });
  }
  const evalBarEl = $('evalBar');
  if (evalBarEl) {
    evalBarEl.checked = await loadEvalBar();
    evalBarEl.addEventListener('change', () => {
      saveEvalBar(evalBarEl.checked);
      setStatus(t(evalBarEl.checked ? 'options.evalBarOn' : 'options.evalBarOff', {}, currentLang), 'ok');
    });
  }
  const heatmapEl = $('boardHeatmap');
  if (heatmapEl) {
    heatmapEl.checked = await loadHeatmapEnabled();
    heatmapEl.addEventListener('change', () => {
      saveHeatmapEnabled(heatmapEl.checked);
      setStatus(t(heatmapEl.checked ? 'options.boardHeatmapOn' : 'options.boardHeatmapOff', {}, currentLang), 'ok');
    });
  }
  const coachingEl = $('coachingMode');
  if (coachingEl) {
    coachingEl.value = await loadCoachingMode();
    coachingEl.addEventListener('change', async () => {
      const next = await saveCoachingMode(coachingEl.value);
      coachingEl.value = next;
      const name = t(`coaching.${next}.label`, {}, currentLang);
      setStatus(t('options.coachingChanged', { name }, currentLang), 'ok');
    });
  }
  const liveWarningEl = $('liveWarning');
  if (liveWarningEl) {
    liveWarningEl.checked = await loadLiveWarning();
    liveWarningEl.addEventListener('change', () => {
      saveLiveWarning(liveWarningEl.checked);
      setStatus(t(liveWarningEl.checked ? 'options.liveWarningOn' : 'options.liveWarningOff', {}, currentLang), 'ok');
    });
  }
  $('save').addEventListener('click', async () => {
    const v = { useAi: $('useAi').checked };
    for (const f of FIELDS) v[f] = $(f).value.trim();
    const r = validateSettings(v, { lang: currentLang });
    for (const f of FIELDS) $(`err-${f}`).textContent = r.errors[f] || '';
    if (!r.ok) { setStatus(t('options.notSaved', {}, currentLang), 'error'); return; }
    const granted = await requestHost(v.endpoint);
    try { await saveSettings(v); } catch { setStatus(t('options.storageError', {}, currentLang), 'error'); return; }
    if (!granted) setStatus(t('options.permDenied', {}, currentLang), 'warn');
    else setStatus([t('options.saved', {}, currentLang), ...r.warnings].join(' '), 'ok');
  });
}
if (typeof document !== 'undefined') init();
