// Minimal full-width sticky header, match switcher, job chip, feedback bundle and auto-saving slide-over Settings drawer.
import { api } from './core/api.js';
import { isActive } from './core/jobs.js';
import { auDate, esc } from './core/util.js';
import { $, confirmSheet, ic, sheet, toast, toastErr } from './ui.js';

const TRANS = [['cut', 'Cut'], ['fade', 'Crossfade'], ['slideleft', 'Swipe'], ['slideup', 'Slide up'], ['zoomin', 'Zoom']];

export const shell = {
  status: null,     // /api/status
  matches: [],      // /api/matches
  match: null,      // active match object or null
  step: null,       // 'setup' | 'edit' | 'export'
  title: '',
  screen: null,     // { context(), key(e), unmount() }
  settingsOpen: false,
  menuOpen: false,
  keysOpen: false,
  onDefaultTrans: null, // optional hook called when Global Transition changes
};

export function topbar() {
  const m = shell.match;
  const label = m ? m.name : (shell.title || 'New match');
  const ver = shell.status ? `v${esc(shell.status.version)}` : '';
  return `<header class="topbar">
    <div class="tb-left">
      <a class="appname" href="#home" aria-label="Cricket Reel"><span class="cr-mark">CR</span><span>Cricket Reel</span><span class="ver">${ver}</span></a>
      <div class="match-pick" id="matchPick">
        <button class="match-pick-btn" id="matchMenuBtn" type="button" aria-expanded="${shell.menuOpen}">
          <span class="truncate" id="activeMatchName">${esc(label)}</span>
          ${ic('down', 'sm')}
        </button>
        <div class="match-menu ${shell.menuOpen ? '' : 'hidden'}" id="matchMenu"></div>
      </div>
    </div>
    <div class="tb-right">
      <span class="saved" id="saved" aria-live="polite">${ic('check', 'sm')}<span>Saved</span></span>
      <span id="jobchip"></span>
      <button class="btn icon sm subtle mono" id="keysBtn" type="button" title="Keyboard shortcuts (?)" aria-expanded="${shell.keysOpen}">?</button>
      <button class="btn sm ghost" data-shell="feedback" type="button" title="Save a feedback bundle">${ic('message', 'sm')}<span class="hide-sm">Feedback</span></button>
      <button class="btn sm ghost" id="openSettingsBtn" type="button">${ic('gear', 'sm')}<span>Settings</span></button>
    </div>
  </header>
  ${keysPopoverHtml()}
  ${settingsDrawerHtml()}`;
}

function keysPopoverHtml() {
  return `<div class="keys-pop ${shell.keysOpen ? '' : 'hidden'}" id="keysPop" role="dialog" aria-label="Keyboard shortcuts">
    <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:6px;border-bottom:1px solid var(--border);font-weight:700">
      <span>Keyboard Shortcuts</span>
      <button class="btn icon sm ghost" id="closeKeysBtn" type="button" style="height:24px;width:24px">${ic('x', 'sm')}</button>
    </div>
    <div class="kr"><span>Play / Pause</span><kbd>Space</kbd></div>
    <div class="kr"><span>Prev / Next clip</span><kbd>← / →</kbd></div>
    <div class="kr"><span>Playhead ±1 frame</span><kbd>[ / ]</kbd></div>
    <div class="kr"><span>Playhead ±1 second</span><kbd>Shift + [ / ]</kbd></div>
    <div class="kr"><span>Set contact at playhead</span><kbd>P</kbd></div>
    <div class="kr"><span>Add 3.5s clip at playhead</span><kbd>A</kbd></div>
    <div class="kr"><span>In Highlight Reel / Hook / Export Clip</span><kbd>K / H / S</kbd></div>
    <div class="kr"><span>Confirm sync check</span><kbd>Enter</kbd></div>
    <div class="kr"><span>Undo</span><kbd>Ctrl+Z</kbd></div>
  </div>`;
}

export function renderMatchMenu() {
  const menu = $('#matchMenu');
  if (!menu) return;
  const curId = shell.match && shell.match.id;
  const rows = (shell.matches || []).map(m => {
    const on = m.id === curId;
    const date = (m.name.match(/^\d{4}-\d{2}-\d{2}/) || [m.created ? m.created.slice(0, 10) : ''])[0];
    const title = m.name.replace(/^\d{4}-\d{2}-\d{2}\s*/, '') || m.name;
    return `<div class="match-opt ${on ? 'on' : ''}" data-open-match="${esc(m.id)}" role="button" tabindex="0">
      <div style="min-width:0;flex:1">
        <div class="truncate">${esc(title)}</div>
        <div class="cap mono" style="font-size:10.5px;opacity:.7">${esc(auDate(date) || m.step)}</div>
      </div>
      <button class="del-m" data-del-match="${esc(m.id)}" type="button" title="Delete match" aria-label="Delete ${esc(m.name)}">✕</button>
    </div>`;
  }).join('') || '<div class="cap muted" style="padding:8px 10px">No matches yet.</div>';
  menu.innerHTML = `<div class="match-menu-list">${rows}</div>
    <div class="match-menu-foot"><button class="btn sm primary" id="newMatchMenuBtn" type="button" style="width:100%">+ New match</button></div>`;
}

export async function refreshMatches() {
  try {
    shell.matches = await api('GET', '/api/matches');
    renderMatchMenu();
    const lbl = $('#activeMatchName');
    if (lbl) lbl.textContent = shell.match ? shell.match.name : (shell.title || 'New match');
  } catch (e) { /* keep existing list */ }
}

export function saving(state) {
  const el = $('#saved');
  if (!el) return;
  el.lastElementChild.textContent = state === 'saving' ? 'Saving…' : state === 'error' ? 'Not saved' : 'Saved';
  el.style.color = state === 'error' ? 'var(--danger)' : '';
}

// ---------- Slide-Over Auto-Saving Settings Drawer ----------
function settingsDrawerHtml() {
  const st = shell.status || { settings: {}, models: {} };
  const s = st.settings || {};
  const names = s.other_names || [];
  const trans = s.default_trans || 'cut';
  return `<div class="drawer-back ${shell.settingsOpen ? '' : 'hidden'}" id="settingsBackdrop"></div>
  <aside class="drawer ${shell.settingsOpen ? 'open' : ''}" id="settingsDrawer" aria-label="Settings">
    <div class="drawer-head">
      <div style="display:flex;align-items:center;gap:8px">
        <strong style="font-size:14px">Settings</strong>
        <span class="cap mono" style="color:var(--primary-soft-text)">Auto-saved</span>
      </div>
      <button class="btn icon sm subtle" id="closeSettingsBtn" type="button" aria-label="Close Settings">${ic('x', 'sm')}</button>
    </div>
    <div class="drawer-body" id="settingsBody">
      <div class="drawer-sec">
        <label class="field" style="margin:0"><span>Primary name on score sheets</span>
          <input class="inp" id="stBatter" type="text" value="${esc(s.batter_name || '')}" placeholder="e.g. Alex Carter">
        </label>
        <div class="cap muted" style="margin-top:2px">Other name spellings on sheets</div>
        <div class="name-chips" id="stNames">${names.map(n => `<span class="name-chip">${esc(n)}<button type="button" data-rm-name="${esc(n)}" aria-label="Remove ${esc(n)}">✕</button></span>`).join('')}</div>
        <div style="display:flex;gap:6px">
          <input class="inp" id="stNewName" type="text" placeholder="Add alias (Enter)…" style="height:32px;font-size:12px">
          <button class="btn sm" id="stAddNameBtn" type="button">Add</button>
        </div>
      </div>

      <div class="drawer-sec" style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <label class="field" style="margin:0"><span>Global transition</span>
          <select class="inp" id="stTrans">${TRANS.map(([k, l]) => `<option value="${k}" ${trans === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
        </label>
        <label class="field" style="margin:0"><span>Encoder</span>
          <select class="inp" id="stEncoder">
            <option value="auto" ${s.encoder !== 'x264' ? 'selected' : ''}>Auto (QSV / x264)</option>
            <option value="x264" ${s.encoder === 'x264' ? 'selected' : ''}>Software (x264)</option>
          </select>
        </label>
      </div>

      <div class="drawer-sec" style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
        <label class="field" style="margin:0"><span>Default before (s)</span>
          <input class="inp mono" id="stBefore" type="number" step="0.2" min="0.2" max="10" value="${Number(s.clip_before ?? 1.0)}">
        </label>
        <label class="field" style="margin:0"><span>Default after (s)</span>
          <input class="inp mono" id="stAfter" type="number" step="0.2" min="0.2" max="10" value="${Number(s.clip_after ?? 2.0)}">
        </label>
      </div>

      <div class="drawer-sec">
        <label class="field" style="margin:0"><span>Standings URL (Spawtz)</span>
          <input class="inp mono" id="stStandings" type="url" value="${esc(s.standings_url || '')}" placeholder="https://…" style="font-size:11.5px">
        </label>
        <label class="field" style="margin:0"><span>Venue (for captions)</span>
          <input class="inp" id="stVenue" type="text" value="${esc(s.venue || '')}" placeholder="e.g. Box Hill Indoor Sports">
        </label>
        <label class="field" style="margin:0"><span>Claude API key <span class="mono" style="font-weight:400">(${st.api_key ? `saved via ${esc(st.api_key_source || 'settings')}` : 'not set'})</span></span>
          <div style="display:flex;gap:6px">
            <input class="inp mono" id="stApiKey" type="password" placeholder="${st.api_key ? 'sk-ant-•••••••• (paste to replace)' : 'sk-ant-…'}" style="font-size:12px">
            <button class="btn sm" id="stSaveKeyBtn" type="button">Save</button>
            ${st.api_key ? '<button class="btn sm ghost" id="stTestKeyBtn" type="button">Test</button>' : ''}
          </div>
        </label>
      </div>

      <div class="drawer-sec">
        <label class="field" style="margin:0"><span>Matches folder</span>
          <input class="inp mono" id="stMatchesDir" type="text" value="${esc(s.matches_dir || '')}" placeholder="${esc(st.matches_dir || '')}" style="font-size:11.5px">
        </label>
      </div>
    </div>
  </aside>`;
}

export function openSettings(force) {
  shell.settingsOpen = force ?? !shell.settingsOpen;
  const back = $('#settingsBackdrop');
  const drawer = $('#settingsDrawer');
  if (back) back.classList.toggle('hidden', !shell.settingsOpen);
  if (drawer) drawer.classList.toggle('open', shell.settingsOpen);
  if (shell.settingsOpen) {
    const b = $('#stBatter');
    if (b) setTimeout(() => b.focus(), 40);
  }
}

async function saveSettingPatch(patch, toastMsg = 'Setting saved') {
  try {
    const updated = await api('PUT', '/api/settings', patch);
    if (shell.status) shell.status.settings = updated;
    if (patch.default_trans && shell.onDefaultTrans) shell.onDefaultTrans(patch.default_trans);
    toast(toastMsg);
    return updated;
  } catch (e) { toastErr(e); return null; }
}

function redrawNameChips() {
  const box = $('#stNames');
  if (!box || !shell.status) return;
  const names = shell.status.settings.other_names || [];
  box.innerHTML = names.map(n => `<span class="name-chip">${esc(n)}<button type="button" data-rm-name="${esc(n)}" aria-label="Remove ${esc(n)}">✕</button></span>`).join('');
}

// ---------- Running job chip & cost ----------
let jobs = [], jobT = 0;
export async function refreshCost() { /* Kept exported for compatibility */ }

async function pollJobs() {
  clearTimeout(jobT);
  try { jobs = (await api('GET', '/api/jobs')).filter(isActive); } catch (e) { jobs = []; }
  renderJobChip();
  jobT = setTimeout(pollJobs, jobs.length ? 2000 : 6000);
}

export function renderJobChip() {
  const el = $('#jobchip');
  if (!el) return;
  const j = jobs[0];
  const word = { sync: 'Syncing', render: 'Rendering', export: 'Exporting', describe: 'Writing' }[j && j.kind] || 'Working';
  el.innerHTML = j ? `<a class="jobchip" href="#match/${esc(j.match_id)}" title="Open running job"><span class="spin"></span>${word} ${Math.floor((j.progress || 0) * 100)}%</a>` : '';
}

// ---------- Feedback bundle ----------
function feedbackSheet() {
  const ctx = (shell.screen && shell.screen.context && shell.screen.context()) || '';
  const env = shell.status ? `v${shell.status.version}${shell.status.desktop ? ', desktop' : ', browser'}${shell.status.ffprobe ? ', FFmpeg found' : ''}` : '';
  const s = sheet(`<div class="eyebrow"><span class="dot"></span>Provide feedback</div><h2 style="margin-top:6px">Save a feedback bundle</h2>
    <p class="small muted" style="margin:6px 0 12px">Saved locally on this laptop so a later Claude session can inspect it.</p>
    <label class="field"><span>What happened, or what would you change?</span><textarea id="fbtext" maxlength="5000" placeholder="Describe the issue…"></textarea></label>
    <div class="check-list">
      <label class="switch"><span class="t">This screen<small>${esc(shell.step || 'workspace')}${ctx ? ' · ' + esc(ctx) : ''}</small></span><input type="checkbox" data-inc="screen" checked></label>
      <label class="switch"><span class="t">Recent logs<small>Last log lines</small></span><input type="checkbox" data-inc="logs" checked></label>
      <label class="switch"><span class="t">App and environment<small>${esc(env)}</small></span><input type="checkbox" data-inc="env" checked></label>
      ${shell.match ? '<label class="switch"><span class="t">This match\'s data<small>match.json, sync.json, scorecard (no video)</small></span><input type="checkbox" data-inc="match" checked></label>' : ''}
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button class="btn ghost" data-close>Cancel</button><button class="btn primary" data-save>${ic('download', 'sm')}Save bundle</button></div>`,
  { label: 'Provide feedback' });
  s.el.querySelector('[data-save]').onclick = async e => {
    e.currentTarget.disabled = true;
    const include = {};
    s.el.querySelectorAll('[data-inc]').forEach(c => { include[c.dataset.inc] = c.checked; });
    try {
      const r = await api('POST', '/api/feedback', {
        message: s.el.querySelector('#fbtext').value,
        screen: include.screen ? { route: shell.step || 'workspace', hash: location.hash, context: ctx } : { route: shell.step || 'workspace' },
        match_id: shell.match ? shell.match.id : null, include,
      });
      s.close();
      toast(`Feedback saved: ${r.name}`);
    } catch (err) { e.currentTarget.disabled = false; toastErr(err); }
  };
}

export function bindShell() {
  document.addEventListener('click', async e => {
    const t = e.target;
    if (t.closest('#matchMenuBtn')) {
      e.stopPropagation();
      shell.menuOpen = !shell.menuOpen;
      const m = $('#matchMenu');
      if (m) m.classList.toggle('hidden', !shell.menuOpen);
      if (shell.menuOpen) renderMatchMenu();
      return;
    }
    const delBtn = t.closest('[data-del-match]');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.dataset.delMatch;
      const m = shell.matches.find(x => x.id === id);
      shell.menuOpen = false;
      $('#matchMenu')?.classList.add('hidden');
      if (await confirmSheet('Delete this match?', `“${esc((m && m.name) || id)}” and its match folder will be removed. Original video files elsewhere on disk are untouched.`, 'Delete match', { danger: true })) {
        try {
          await api('DELETE', `/api/matches/${encodeURIComponent(id)}`);
          toast('Match deleted');
          await refreshMatches();
          if (shell.match && shell.match.id === id) {
            const next = shell.matches[0];
            location.hash = next ? `#match/${encodeURIComponent(next.id)}` : '#new';
          }
        } catch (err) { toastErr(err); }
      }
      return;
    }
    const openMatch = t.closest('[data-open-match]');
    if (openMatch) {
      shell.menuOpen = false;
      $('#matchMenu')?.classList.add('hidden');
      location.hash = `#match/${encodeURIComponent(openMatch.dataset.openMatch)}`;
      return;
    }
    if (t.closest('#newMatchMenuBtn')) {
      shell.menuOpen = false;
      $('#matchMenu')?.classList.add('hidden');
      location.hash = '#new';
      return;
    }
    if (t.closest('#keysBtn')) {
      e.stopPropagation();
      shell.keysOpen = !shell.keysOpen;
      $('#keysPop')?.classList.toggle('hidden', !shell.keysOpen);
      return;
    }
    if (t.closest('#closeKeysBtn')) { shell.keysOpen = false; $('#keysPop')?.classList.add('hidden'); return; }
    if (t.closest('#openSettingsBtn')) { openSettings(true); return; }
    if (t.closest('#closeSettingsBtn') || t.closest('#settingsBackdrop')) { openSettings(false); return; }
    if (t.closest('[data-shell="feedback"]')) { e.preventDefault(); feedbackSheet(); return; }

    // Settings drawer actions
    const rmName = t.closest('[data-rm-name]');
    if (rmName && shell.status) {
      const target = rmName.dataset.rmName;
      const next = (shell.status.settings.other_names || []).filter(x => x !== target);
      await saveSettingPatch({ other_names: next }, `Removed "${target}"`);
      redrawNameChips();
      return;
    }
    if (t.closest('#stAddNameBtn')) {
      const inp = $('#stNewName');
      const val = (inp && inp.value || '').trim();
      if (!val || !shell.status) return;
      const cur = shell.status.settings.other_names || [];
      if (cur.includes(val)) { inp.value = ''; return; }
      const ok = await saveSettingPatch({ other_names: [...cur, val] }, `Added "${val}"`);
      if (ok) { inp.value = ''; redrawNameChips(); }
      return;
    }
    if (t.closest('#stSaveKeyBtn')) {
      const key = ($('#stApiKey')?.value || '').trim();
      if (!key) return;
      try {
        const res = await api('PUT', '/api/settings/api-key', { key });
        if (shell.status) { shell.status.api_key = res.api_key; shell.status.api_key_source = res.api_key_source; }
        $('#stApiKey').value = '';
        toast('API key saved');
      } catch (err) { toastErr(err); }
      return;
    }
    if (t.closest('#stTestKeyBtn')) {
      try { await api('POST', '/api/test-key'); toast('Claude API key works'); } catch (err) { toastErr(err); }
      return;
    }

    if (shell.menuOpen && !t.closest('#matchPick')) {
      shell.menuOpen = false;
      $('#matchMenu')?.classList.add('hidden');
    }
    if (shell.keysOpen && !t.closest('#keysPop')) {
      shell.keysOpen = false;
      $('#keysPop')?.classList.add('hidden');
    }
  });

  document.addEventListener('change', async e => {
    const t = e.target;
    if (!t.closest('#settingsDrawer')) return;
    if (t.id === 'stBatter') await saveSettingPatch({ batter_name: t.value.trim() }, 'Primary name saved');
    else if (t.id === 'stTrans') await saveSettingPatch({ default_trans: t.value }, 'Global transition saved');
    else if (t.id === 'stEncoder') await saveSettingPatch({ encoder: t.value }, 'Encoder saved');
    else if (t.id === 'stBefore') await saveSettingPatch({ clip_before: Math.max(0.2, Math.min(10, parseFloat(t.value) || 1.0)) }, 'Default before saved');
    else if (t.id === 'stAfter') await saveSettingPatch({ clip_after: Math.max(0.2, Math.min(10, parseFloat(t.value) || 2.0)) }, 'Default after saved');
    else if (t.id === 'stStandings') await saveSettingPatch({ standings_url: t.value.trim() }, 'Standings link saved');
    else if (t.id === 'stVenue') await saveSettingPatch({ venue: t.value.trim() }, 'Venue saved');
    else if (t.id === 'stMatchesDir') await saveSettingPatch({ matches_dir: t.value.trim() }, 'Matches folder saved');
  });

  document.addEventListener('keydown', e => {
    if (e.target && e.target.id === 'stNewName' && e.key === 'Enter') {
      e.preventDefault();
      $('#stAddNameBtn')?.click();
    }
    if (e.key === 'Escape') {
      if (shell.settingsOpen) openSettings(false);
      if (shell.menuOpen) { shell.menuOpen = false; $('#matchMenu')?.classList.add('hidden'); }
      if (shell.keysOpen) { shell.keysOpen = false; $('#keysPop')?.classList.add('hidden'); }
    }
  });

  pollJobs();
}

export const kickJobs = () => pollJobs();
export const reached = () => {};
export const openFeedback = () => feedbackSheet();
