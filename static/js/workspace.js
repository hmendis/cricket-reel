// Unified single-page Turf Studio workspace: Setup & Sync, Edit & Arrange (with sticky video preview), and Export & Post.
import { api, upload } from './core/api.js';
import { follow, isActive, remaining } from './core/jobs.js';
import { exportOn, fitBox, reelKinds, sectionOf } from './core/reel.js';
import { createAutosave, createHistory } from './core/state.js';
import { clamp, debounce, esc, mmss } from './core/util.js';
import { $, $$, confirmSheet, gb, ic, toast, toastErr } from './ui.js';
import { kickJobs, openSettings, refreshMatches, renderMatchMenu, saving, shell } from './shell.js';

const enc = encodeURIComponent;
const FRAME = 0.04;
const URL_RE = /^https?:\/\/([a-z0-9-]+)\.spawtz\.com\/\S*scoresheet\S*[?&]fixtureid=(\d+)/i;
const desktopPicker = () => window.pywebview && window.pywebview.api && window.pywebview.api.pick_videos;
const uid = () => Math.random().toString(16).slice(2, 10);

function parseTimeInput(s) {
  const txt = String(s || '').trim();
  if (!txt) return null;
  if (/^\d+(\.\d+)?$/.test(txt)) return Math.max(0, parseFloat(txt));
  const parts = txt.split(':').map(Number);
  if (parts.some(n => !isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function defaultOver1Str(m, ov, hl) {
  const s = ov && ov.sync;
  if (hl === 'bowlfield') {
    const t = m && m.fielding && m.fielding.flags && m.fielding.flags['1'];
    return t != null ? mmss(t, 0) : '';
  }
  const t = (m && m.sync_anchors && m.sync_anchors.first) ?? (s && s.batting_start);
  return t != null ? mmss(t, 0) : '';
}

let W = null;

function defaultStage(m, hashStep) {
  if (hashStep === 'export' || hashStep === 'describe') return 3;
  if (!m) return 1;
  if (['exported', 'described'].includes(m.step)) return 3;
  if (['synced', 'review', 'arrange', 'look'].includes(m.step)) return 2;
  return 1;
}

export async function prepare([id], routeName = 'home') {
  shell.matches = await api('GET', '/api/matches').catch(() => []);
  let targetId = id;
  if (!targetId && routeName !== 'new' && shell.matches.length) targetId = shell.matches[0].id;

  let full = null;
  if (targetId) {
    full = await api('GET', `/api/matches/${enc(targetId)}`);
    shell.match = full.match;
    shell.title = full.match.name;
  } else {
    shell.match = null;
    shell.title = 'New match';
  }
  const stage = defaultStage(full && full.match, routeName);
  shell.step = stage === 3 ? 'export' : stage === 2 ? 'edit' : 'setup';
  return { full, routeName, stage };
}

async function fetchStudioData(id) {
  const [ov, rev, arr, exp, desc, wave] = await Promise.all([
    api('GET', `/api/matches/${enc(id)}/sync`).catch(() => null),
    api('GET', `/api/matches/${enc(id)}/review`).catch(() => null),
    api('GET', `/api/matches/${enc(id)}/arrange`).catch(() => null),
    api('GET', `/api/matches/${enc(id)}/export`).catch(() => null),
    api('GET', `/api/matches/${enc(id)}/describe`).catch(() => null),
    fetchWaveform(id),
  ]);
  return { ov, rev, arr, exp, desc, wave };
}

async function fetchWaveform(id) {
  try {
    const r = await fetch(`/api/matches/${enc(id)}/waveform`);
    if (!r.ok) return null;
    const step = parseFloat(r.headers.get('X-Step') || '0.05') || 0.05;
    const peaks = new Uint8Array(await r.arrayBuffer());
    return { step, peaks };
  } catch (e) { return null; }
}

export async function mount(main, { full, routeName, stage }) {
  const m = full && full.match;
  const st = (shell.status && shell.status.settings) || {};
  const synced = m && ['synced', 'review', 'arrange', 'look', 'exported', 'described'].includes(m.step);
  const studio = (m && synced) ? await fetchStudioData(m.id) : { ov: null, rev: null, arr: null, exp: null, desc: null, wave: null };

  const reel = studio.arr && studio.arr.reel ? studio.arr.reel : null;
  if (reel && reel.texts == null && studio.arr && studio.arr.texts) reel.texts = studio.arr.texts;
  const clips = (studio.rev && studio.rev.clips) || (m && m.clips) || [];
  const sortedClips = clips.slice().sort((a, b) => a.t - b.t || a.index - b.index);
  const firstClip = sortedClips[0] || clips[0] || null;
  const hl = m && m.highlights === 'bowlfield' ? 'bowlfield' : 'batting';

  W = {
    main,
    id: m ? m.id : null,
    match: m,
    scorecard: full && full.scorecard,
    validation: full && full.validation,
    ov: studio.ov,
    clips,
    reel,
    exp: studio.exp,
    desc: studio.desc,
    wave: studio.wave,
    plan: null,
    stage,
    setupCollapsed: stage >= 2 && !(routeName === 'import' || routeName === 'sheet'),
    studioCollapsed: false,
    exportCollapsed: false,
    sheetOpen: routeName === 'sheet',
    scMapOpen: false,
    mapMode: hl === 'bowlfield' ? 'bowlfield' : 'batting',
    celebOpen: false,
    celebBusy: false,
    celebs: [],
    advOpen: false,
    zones: true,
    zoomMode: 'full',
    stripOrder: 'seq',
    flagOver: 1,
    over1Str: defaultOver1Str(m, studio.ov, hl),
    filter: 'all',
    selIndex: firstClip ? firstClip.index : null,
    playheadT: firstClip ? firstClip.t : 0,
    bulk: new Set(),
    playing: false,
    muted: false,
    plat: 'meta',
    capFile: null,
    capPrompts: {},
    url: (m && m.sheet && m.sheet.url) || '',
    highlights: hl,
    uploads: [],
    syncJob: studio.ov && studio.ov.job && isActive(studio.ov.job) ? studio.ov.job : null,
    expJob: studio.exp && studio.exp.job && isActive(studio.exp.job) ? studio.exp.job : null,
    descBusy: false,
    expReelOn: true,
    expSoloOn: true,
    stops: {},
    raf: 0,
  };

  W.hist = createHistory(
    () => ({ clips: W.clips, reel: W.reel, selIndex: W.selIndex }),
    snap => {
      W.clips = snap.clips;
      W.reel = snap.reel;
      W.selIndex = snap.selIndex;
      W.saveClips.queue();
      if (W.reel) W.saveReel.queue();
      renderStage2();
      renderStage3();
    },
  );
  W.saveClips = createAutosave({
    key: 'clips',
    url: () => `/api/matches/${enc(W.id)}/clips`,
    body: () => ({ clips: W.clips }),
    send: b => api('PUT', `/api/matches/${enc(W.id)}/clips`, b),
    onState: (s, e) => { saving(s); if (e) toastErr(e); },
  });
  W.saveReel = createAutosave({
    key: 'reel',
    url: () => `/api/matches/${enc(W.id)}/reel`,
    body: () => ({ reel: W.reel }),
    send: b => api('PUT', `/api/matches/${enc(W.id)}/reel`, b),
    onState: (s, e) => { saving(s); if (e) toastErr(e); },
  });
  W.replanExport = debounce(loadExportPlan, 150);

  shell.onDefaultTrans = trans => {
    if (!W || !W.reel) return;
    W.reel.trans = trans;
    W.saveReel.queue();
  };

  renderAll();
  bind();
  renderMatchMenu();

  if (W.exp) await loadExportPlan();
  if (W.syncJob) watchSyncJob(W.syncJob);
  if (W.expJob) watchExportJob(W.expJob);
  if (routeName === 'settings') openSettings(true);
  else if (routeName === 'export' || routeName === 'describe') {
    setTimeout(() => $('#sec-export')?.scrollIntoView({ behavior: 'smooth' }), 60);
  }

  return {
    context: () => `${W.match ? W.match.name : 'new match'} · ${W.clips.length} clips`,
    key: onKey,
    unmount: () => {
      W.saveClips.flush();
      W.saveReel.flush();
      Object.values(W.stops).forEach(fn => fn && fn());
      cancelAnimationFrame(W.raf);
      shell.onDefaultTrans = null;
      const v = $('#pv');
      if (v) { v.pause(); v.removeAttribute('src'); v.load(); }
    },
  };
}

// ---------- Computed Helpers ----------
const dur = () => (W.ov && W.ov.duration) || (W.ov && W.ov.sync && W.ov.sync.duration) ||
  (W.match && (W.match.videos || []).reduce((s, v) => s + ((v.probe && v.probe.duration) || 0), 0)) || 60;
const clipBy = idx => W.clips.find(c => c.index === idx) || null;
const curClip = () => clipBy(W.selIndex) || W.clips[0] || null;
const clipDur = c => +(Number(c.before) + Number(c.after)).toFixed(1);
const needsCheck = c => c && c.source !== 'manual' && c.conf === 'low' && !c.confirmed;
const kinds = () => reelKinds(W.match || { highlights: W.highlights });

function reelNumbers() {
  const map = new Map();
  if (!W.reel) return map;
  let n = 1;
  W.reel.entries.forEach(e => {
    const c = clipBy(e.index);
    if (c && c.keep && !map.has(c.index)) map.set(c.index, n++);
  });
  return map;
}

function orderedClips() {
  if (W.stripOrder === 'seq') {
    return W.clips.slice().sort((a, b) => a.t - b.t || a.index - b.index);
  }
  const nums = reelNumbers();
  const inReel = (W.reel ? W.reel.entries : []).map(e => clipBy(e.index)).filter(c => c && c.keep);
  const rest = W.clips.filter(c => !nums.has(c.index)).sort((a, b) => a.t - b.t || a.index - b.index);
  return [...inReel, ...rest];
}

function roleTag(c, num) {
  if (!num) return 'OFF';
  if (num === 1) return '#1 HOOK';
  if (c.source === 'celebration' || (c.source === 'manual' && /CELEB/i.test(c.label || ''))) return `#${num} CELEB`;
  if (c.source === 'manual') return `#${num} CLIP`;
  if (exportOn(c)) return `#${num} ★`;
  return `#${num}`;
}

function clipShort(c) {
  if (!c) return '';
  if (c.source === 'celebration' || c.source === 'manual') return c.label || 'CLIP';
  if (c.wid) return (c.label.split('·').pop() || 'WICKET').trim();
  return (c.label || '').replace('BIG SHOT · ', '') || c.code || 'BALL';
}

function clipSub(c) {
  if (!c) return '';
  if (c.source === 'celebration') return `${mmss(c.t, 1)} · ${c.label || 'Celebration'}`;
  if (c.source === 'manual') return `${mmss(c.t, 1)} · ${c.label || 'Custom clip'}`;
  const who = c.wid ? 'Fielding' : 'Batting';
  return `${c.over}.${c.ball} · ${clipShort(c)} · ${who}`;
}

function clipTextItems(c) {
  if (!W.reel || !c) return [];
  W.reel.texts = W.reel.texts || {};
  return W.reel.texts[String(c.index)] || [];
}

function pushUndo(label) {
  W.hist.push();
  W._lastUndoLabel = label;
}

function undoWithToast() {
  if (!W.hist.canUndo) return;
  W.hist.undo();
  toast('Undone');
}

function showUndoToast(msg) {
  toast(msg, { undo: undoWithToast });
}

// ---------- Top-Level Render ----------
function renderAll() {
  W.main.innerHTML = `<div class="page-full">
    <section class="stage" id="sec-setup"></section>
    <section class="stage ${W.stage < 2 ? 'stage-muted' : ''}" id="sec-studio"></section>
    <section class="stage ${W.stage < 3 ? 'stage-muted' : ''}" id="sec-export"></section>
  </div>`;
  renderStage1();
  renderStage2();
  renderStage3();
}

// ---------- STAGE 1: SETUP & SYNC ----------
function renderStage1() {
  const sec = $('#sec-setup');
  if (!sec) return;
  const m = W.match;
  const vids = (m && m.videos) || [];
  const totalDur = vids.reduce((s, v) => s + ((v.probe && v.probe.duration) || 0), 0);
  const sc = W.scorecard, v = W.validation;
  const um = URL_RE.exec(W.url.trim());
  const readySync = !W.syncJob && vids.length > 0 && (!!sc || !!um);

  const summaryParts = [];
  if (vids.length) summaryParts.push(`${vids.length} video${vids.length === 1 ? '' : 's'}${totalDur ? ` (${mmss(totalDur, 0)})` : ''}`);
  if (sc && sc.match) summaryParts.push([sc.match.team_us, sc.match.team_them].filter(Boolean).join(' v ') || m.name);
  if (v && v.batter) summaryParts.push(`${v.batter.calc_runs} off ${v.batter.calc_balls}`);
  summaryParts.push(W.highlights === 'bowlfield' ? 'Bowling + Fielding' : 'Batting');

  sec.innerHTML = `
    <div class="stage-bar">
      <div class="stage-bar-l">
        <span class="stage-badge ${W.stage > 1 ? 'done' : 'active'}">${W.stage > 1 ? '✓' : '1'}</span>
        <h2 class="stage-title">Setup &amp; Sync</h2>
        <span class="cap mono muted truncate">${esc(summaryParts.join(' · ') || 'Add match video and Spawtz link')}</span>
      </div>
      <div class="stage-bar-r">
        ${sc ? `<button class="btn sm subtle" id="toggleSheetBtn" type="button">Sheet ${W.sheetOpen ? '▴' : '▾'}</button>` : ''}
        <button class="btn sm ghost" id="toggleSetupBtn" type="button">${W.setupCollapsed ? 'Expand ▾' : 'Collapse ▴'}</button>
      </div>
    </div>
    ${W.setupCollapsed ? '' : `<div class="setup-body">
      <div class="setup-grid">
        <div class="setup-row">
          <span class="setup-lbl">Video</span>
          ${vids.map(x => `<span class="vchip" data-file="${esc(x.file)}"><span class="nm">${esc(x.name)}</span>${x.probe && x.probe.duration ? `<span class="dur">${mmss(x.probe.duration, 0)}</span>` : ''}<button type="button" data-act="vdel" aria-label="Remove ${esc(x.name)}">✕</button></span>`).join('')}
          ${W.uploads.map((u, i) => `<span class="vchip" data-up="${i}"><span class="nm">${esc(u.name)}</span><span class="dur">${u.err ? 'Err' : Math.round(u.prog * 100) + '%'}</span></span>`).join('')}
          <button class="btn sm ghost" id="pickVideoBtn" type="button" style="border-style:dashed">+ Add video</button>
          <input type="file" id="vfile" accept=".mp4,.mov,.insv,video/mp4,video/quicktime" multiple hidden>
        </div>

        <div class="setup-row">
          <span class="setup-lbl">Sheet</span>
          <div class="url-wrap">
            <input class="inp" id="spawtzUrl" type="url" value="${esc(W.url)}" placeholder="Paste Spawtz scoresheet link…" autocomplete="off" spellcheck="false">
            ${(um || sc) ? `<span class="tick" title="Link recognised">✓</span>` : ''}
          </div>
          ${(shell.status && shell.status.settings && shell.status.settings.standings_url) ? `<a class="btn sm ghost" href="${esc(shell.status.settings.standings_url)}" target="_blank" rel="noopener noreferrer" title="Open league standings to find the Scoresheet link">${ic('ext', 'sm')}Standings</a>` : ''}
        </div>

        <div class="setup-row" style="justify-content:flex-end">
          <div class="seg" role="group" aria-label="Reel focus">
            <button type="button" data-focus="batting" aria-pressed="${W.highlights === 'batting'}">Batting</button>
            <button type="button" data-focus="bowlfield" aria-pressed="${W.highlights === 'bowlfield'}">Bowling + Fielding</button>
          </div>
          <input class="inp mono" id="over1Inp" type="text" value="${esc(W.over1Str)}" placeholder="Over 1 (e.g. 2:30)" title="Optional: manual start time of Over 1 before syncing" style="width:140px;height:34px;font-size:12px">
          <button class="btn primary" id="syncBtn" type="button" ${readySync ? '' : 'disabled'}>${W.syncJob ? '<span class="spin"></span>Syncing…' : 'Sync Match →'}</button>
        </div>
      </div>
      ${syncProgressHtml()}
    </div>`}
    ${W.sheetOpen && sc ? inlineSheetHtml(sc) : ''}`;
}

function syncProgressHtml() {
  const j = W.syncJob;
  if (!j) return '';
  return `<div class="inline-prog">
    <span class="spin"></span>
    <span><b>${esc((j.steps && j.steps[j.step]) || 'Syncing…')}</b> <span class="muted">${esc(j.detail || '')}</span></span>
    <div class="prog-bar"><i style="width:${Math.round((j.progress || 0) * 100)}%"></i></div>
    <span class="cap mono muted">${Math.round((j.progress || 0) * 100)}%${remaining(j) ? ' · ' + remaining(j) : ''}</span>
    <button class="btn sm ghost" id="cancelSyncBtn" type="button">Cancel</button>
  </div>`;
}

function inlineSheetHtml(sc) {
  const maxB = Math.max(1, ...sc.overs.map(o => o.balls.length));
  const isW = code => /^(r|b|c|s|w|st|lb|ro|ct)\b/i.test(String(code)) || (/w$/i.test(String(code)) && !/^\d/.test(String(code)));
  return `<div class="sheet-drawer">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px">
      <span class="cap muted">Score Sheet · Click any ball cell to edit inline (<kbd style="font-family:var(--mono)">Enter</kbd> saves, <kbd style="font-family:var(--mono)">Esc</kbd> cancels)</span>
      <button class="btn sm ghost" id="closeSheetBtn" type="button">Close ▴</button>
    </div>
    <div class="sheet-wrap"><table class="sheetgrid"><thead><tr><th>Over</th><th>Bowler</th>${Array.from({ length: maxB }, (_, i) => `<th class="c">${i + 1}</th>`).join('')}<th>Total</th></tr></thead><tbody>
      ${sc.overs.map((o, oi) => `<tr><td style="font-weight:700">${o.number}</td><td class="bowler">${esc(o.bowler || '')}</td>${Array.from({ length: maxB }, (_, bi) => {
        const b = o.balls[bi];
        if (!b) return '<td></td>';
        const me = b.facer === 'me';
        return `<td><button type="button" class="sc-cell ${me ? 'me' : ''} ${me && isW(b.code) ? 'w' : ''}" data-sc-o="${oi}" data-sc-b="${bi}" title="${esc(me ? sc.batter.name : sc.partner.name)}">${esc(b.code)}</button></td>`;
      }).join('')}<td class="tot">${o.total_sheet ?? ''}</td></tr>`).join('')}
    </tbody></table></div>
  </div>`;
}

// ---------- STAGE 2: EDIT & ARRANGE + STICKY FULL-HEIGHT VIDEO ----------
function renderStage2() {
  const sec = $('#sec-studio');
  if (!sec) return;
  const prevV = $('#pv');
  if (prevV) { prevV.pause(); prevV.removeAttribute('src'); prevV.load(); }
  W.playing = false;
  sec.classList.toggle('stage-muted', W.stage < 2);

  if (!W.clips.length) {
    sec.innerHTML = `<div class="stage-bar">
      <div class="stage-bar-l">
        <span class="stage-badge">2</span>
        <h2 class="stage-title">Edit &amp; Arrange</h2>
        <span class="cap muted">Run Sync Match above to detect clips and open the editor.</span>
      </div>
    </div>`;
    return;
  }

  const nums = reelNumbers();
  const kept = W.clips.filter(c => c.keep);
  const totalSec = kept.reduce((s, c) => s + clipDur(c), 0);
  const checkCount = W.clips.filter(needsCheck).length;

  if (W.studioCollapsed) {
    sec.innerHTML = `<div class="stage-bar">
      <div class="stage-bar-l">
        <span class="stage-badge ${W.stage > 2 ? 'done' : 'active'}">${W.stage > 2 ? '✓' : '2'}</span>
        <h2 class="stage-title">Edit &amp; Arrange</h2>
        <span class="chip-tag">${kept.length} in highlight reel · ${totalSec.toFixed(1)}s</span>
      </div>
      <div class="stage-bar-r">
        <button class="btn sm" id="expandStudioBtn" type="button">Expand ▾</button>
      </div>
    </div>`;
    return;
  }

  const c = curClip();
  const cNum = c ? nums.get(c.index) : null;
  const tag = c ? roleTag(c, cNum) : '';
  const hasProxy = !!(W.ov && W.ov.has_proxy);

  sec.innerHTML = `<div class="studio-split">
    <div class="studio-left">
      <div class="stage-bar" style="border-bottom:1px solid var(--border)">
        <div class="stage-bar-l">
          <span class="stage-badge ${W.stage > 2 ? 'done' : 'active'}">${W.stage > 2 ? '✓' : '2'}</span>
          <h2 class="stage-title">Edit &amp; Arrange</h2>
          <span class="chip-tag" id="reelSumChip">${kept.length} in highlight reel · ${totalSec.toFixed(1)}s</span>
          <div style="display:flex;gap:4px">
            <button class="pill-btn ${W.filter === 'all' ? 'on' : ''}" data-filter="all" type="button">All <span class="mono">${W.clips.length}</span></button>
            <button class="pill-btn ${W.filter === 'kept' ? 'on' : ''}" data-filter="kept" type="button">In Highlight Reel <span class="mono">${kept.length}</span></button>
            <button class="pill-btn ${W.filter === 'check' ? 'on' : checkCount ? 'warn' : ''}" data-filter="check" type="button">Check <span class="mono">${checkCount}</span></button>
          </div>
        </div>
        <div class="stage-bar-r">
          <div class="seg" role="group" aria-label="Clip order">
            <button type="button" data-strip-order="seq" aria-pressed="${W.stripOrder === 'seq'}">Sequential</button>
            <button type="button" data-strip-order="reel" aria-pressed="${W.stripOrder === 'reel'}">Highlight Reel Order</button>
          </div>
          <button class="btn sm" id="findCelebBtn" type="button">${ic('star', 'sm')}<span>Find Celebrations</span></button>
          <button class="btn sm ghost" id="collapseStudioBtn" type="button">Collapse ▴</button>
          <div style="position:relative">
            <button class="btn icon sm subtle" id="studioMoreBtn" type="button" title="More actions">⋯</button>
            <div class="match-menu hidden" id="studioMoreMenu" style="left:auto;right:0;width:230px">
              <button class="match-opt" id="seqResetBtn" type="button">Reset highlight reel to 1..N match order</button>
              <button class="match-opt" id="resyncAllBtn" type="button">Re-sync match audio</button>
              <button class="match-opt" id="resyncFixesBtn" type="button">Re-sync with my fixes</button>
              <button class="match-opt" id="toggleBulkBtn" type="button">Toggle bulk select</button>
            </div>
          </div>
        </div>
      </div>

      ${W.celebOpen ? celebTrayHtml() : ''}

      <div class="tl-section">
        <div class="tl-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="muted" style="font-weight:600">Timeline</span>
            <div class="seg" role="group" aria-label="Timeline zoom">
              <button type="button" data-zoom="full" aria-pressed="${W.zoomMode === 'full'}">Whole match</button>
              <button type="button" data-zoom="ball" aria-pressed="${W.zoomMode === 'ball'}">Around ball</button>
            </div>
            <span class="mono muted" id="tlRangeLbl"></span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
            ${W.highlights !== 'bowlfield' ? `<button class="btn sm subtle" id="setOver1Btn" type="button" title="Set your first shot / Over 1 at the playhead and re-sync forward">Set Over 1 at Playhead</button>` : ''}
            ${(W.ov && W.ov.sync && W.ov.sync.fielding) || W.highlights === 'bowlfield' ? `<div style="display:inline-flex;align-items:center;gap:4px">
              <select class="inp mono" id="flagOverSel" style="width:78px;height:30px;font-size:11.5px;padding:0 6px">${Array.from({ length: 16 }, (_, i) => `<option value="${i + 1}" ${W.flagOver === i + 1 ? 'selected' : ''}>Ov ${i + 1}</option>`).join('')}</select>
              <button class="btn sm subtle" id="flagOverBtn" type="button" title="Flag this over start at the playhead and re-spread overs">Flag Over at Playhead</button>
            </div>` : ''}
            <button class="btn sm subtle" id="toggleScMapBtn" type="button">Scorecard Map · ${W.mapMode === 'bowlfield' ? 'Bowling + Fielding' : 'Batting'} ${W.scMapOpen ? '▴' : '▾'}</button>
          </div>
        </div>
        <div class="tl-box" id="tlBox">
          <canvas id="wfCanvas"></canvas>
          <div class="tl-markers" id="tlMarkers"></div>
          <div class="tl-ticks" id="tlTicks"></div>
        </div>
        ${W.scMapOpen ? scorecardMapHtml() : ''}
      </div>

      <div class="clips-section">
        <div class="bulk-bar ${W.bulk.size ? '' : 'hidden'}" id="bulkBar">
          <span class="mono"><span id="bulkCount">${W.bulk.size}</span> selected</span>
          <div style="display:flex;gap:6px">
            <button class="btn sm" id="bulkKeepBtn" type="button" style="background:#052E16;color:#fff;border-color:#052E16;height:26px">Include in Highlight Reel</button>
            <button class="btn sm" id="bulkDropBtn" type="button" style="background:rgba(0,0,0,.18);color:#052E16;border-color:transparent;height:26px">Exclude</button>
            <button class="btn sm" id="bulkHlBtn" type="button" style="background:rgba(0,0,0,.18);color:#052E16;border-color:transparent;height:26px">★ Export as Clips</button>
            <button class="btn sm" id="bulkEscBtn" type="button" style="background:transparent;color:#052E16;border-color:transparent;height:26px">Esc</button>
          </div>
        </div>
        <div class="clip-strip thin-scroll" id="clipStrip"></div>
      </div>

      <div class="insp-section" id="inspBox"></div>
    </div>

    <aside class="video-aside" aria-label="Video preview">
      <div class="va-top">
        <span class="mono truncate" id="pvTopLbl" style="font-weight:700">${c ? `${esc(tag)} · ${esc(clipShort(c))}` : 'Preview'}</span>
        <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--muted);flex:none">
          <input type="checkbox" id="safeZoneChk" ${W.zones ? 'checked' : ''} style="accent-color:var(--primary)">
          Safe zones
        </label>
      </div>
      <div class="va-stage">
        <div class="vframe" id="vframe">
          ${hasProxy ? `<video id="pv" src="/api/matches/${enc(W.id)}/proxy" preload="auto" playsinline ${W.muted ? 'muted' : ''}></video>` : `<div class="v-empty">Preview video appears after syncing media.</div>`}
          <div id="pvStage"></div>
          <div class="v-stamp" id="pvStamp">${c ? `${esc(clipShort(c))} · ${clipDur(c).toFixed(1)}s` : ''}</div>
        </div>
      </div>
      <div class="va-controls">
        <button class="btn icon sm subtle" id="prevClipBtn" type="button" title="Previous clip (←)">${ic('prev', 'sm')}</button>
        <button class="btn sm primary" id="playBtn" type="button" style="width:40px" title="Play / Pause (Space)">${ic(W.playing ? 'pause' : 'play', 'sm')}</button>
        <button class="btn icon sm subtle" id="nextClipBtn" type="button" title="Next clip (→)">${ic('next', 'sm')}</button>
        <div class="va-scrub" id="vaScrub"><i id="vaScrubFill" style="width:0%"></i></div>
        <span class="mono cap muted" id="pvTime">${mmss(W.playheadT, 1)}</span>
        <button class="btn icon sm subtle" id="muteBtn" type="button" title="${W.muted ? 'Unmute video' : 'Mute video'}">${ic(W.muted ? 'mute' : 'vol', 'sm')}</button>
      </div>
    </aside>
  </div>`;

  drawTimeline();
  drawClipStrip();
  drawInspector();
  refreshVideoStage();
  bindVideoEvents();
}

function celebTrayHtml() {
  return `<div class="celeb-tray">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
      <div style="display:flex;align-items:center;gap:8px;font-size:12px">
        <strong style="color:var(--primary-soft-text)">✦ Celebrations Found</strong>
        <span class="muted">2–3s team clips · insert between points</span>
      </div>
      <div style="display:flex;gap:6px">
        ${W.celebs.length ? `<button class="btn sm primary" id="insertAllCelebsBtn" type="button">Insert All Between Clips</button>` : ''}
        <button class="btn sm ghost" id="closeCelebBtn" type="button">Done</button>
      </div>
    </div>
    ${W.celebBusy ? '<div class="cap muted"><span class="spin"></span> Scanning match audio for team celebrations…</div>'
      : W.celebs.length ? `<div class="celeb-grid">${W.celebs.map((ce, i) => `<div class="celeb-card">
          <div style="min-width:0"><div class="truncate" style="font-weight:600">${esc(ce.label)}</div><div class="mono muted" style="font-size:11px">${mmss(ce.t, 1)} · ${ce.dur.toFixed(1)}s</div></div>
          <button class="btn sm ${ce.added ? 'subtle' : ''}" data-add-celeb="${i}" ${ce.added ? 'disabled' : ''} type="button">${ce.added ? 'Added ✓' : '+ Insert'}</button>
        </div>`).join('')}</div>`
      : '<div class="cap muted">No strong celebration spikes found automatically. You can still scrub anywhere and click <b>+ Add 3.5s Clip at Playhead</b>.</div>'}
  </div>`;
}

function scorecardMapHtml() {
  const sc = W.scorecard;
  const syncRes = (W.ov && W.ov.sync) || {};
  const dels = syncRes.deliveries || [];
  let cards = '';
  if (W.mapMode === 'batting' && sc) {
    cards = sc.overs.map(ov => {
      const ovDels = dels.filter(d => d.over === ov.number && d.t != null);
      const t0 = ovDels.length ? Math.min(...ovDels.map(d => d.t)) : null;
      const t1 = ovDels.length ? Math.max(...ovDels.map(d => d.t)) : null;
      const win = t0 != null ? `${mmss(t0, 0)}–${mmss(t1, 0)}` : 'unmapped';
      return `<div class="scmap-over">
        <div class="scmap-over-h"><span class="truncate">Over ${ov.number} · ${esc(ov.bowler || '')}</span>${t0 != null ? `<button type="button" class="btn sm ghost" data-jump-t="${t0}" style="height:20px;padding:0 5px;font:600 10.5px var(--mono)">${win}</button>` : `<span class="mono muted">${win}</span>`}</div>
        ${ov.balls.map((b, bi) => {
          const ballNo = bi + 1;
          const del = dels.find(d => d.over === ov.number && d.ball === ballNo);
          const c = del ? (clipBy(del.index) || W.clips.find(x => x.source === 'sheet' && !x.wid && x.over === ov.number && x.ball === ballNo))
            : W.clips.find(x => x.source === 'sheet' && !x.wid && x.over === ov.number && x.ball === ballNo);
          const bt = c ? c.t : (del && del.t != null ? del.t : null);
          if (b.facer !== 'me') {
            return bt != null
              ? `<button type="button" class="scmap-ball" data-jump-t="${bt}" style="background:transparent;color:var(--muted)"><span class="truncate"><span class="mono">${ov.number}.${ballNo}</span> · Partner · ${esc(b.code)}</span><span class="mono">${mmss(bt, 1)}</span></button>`
              : `<div class="scmap-partner"><span><span class="mono">${ov.number}.${ballNo}</span> · Partner</span><span class="mono">${esc(b.code)}</span></div>`;
          }
          const sel = c && c.index === W.selIndex;
          const warn = c && needsCheck(c);
          return `<button type="button" class="scmap-ball ${sel ? 'sel' : warn ? 'warn' : ''}" ${c ? `data-jump-clip="${c.index}"` : bt != null ? `data-jump-t="${bt}"` : ''}>
            <span class="truncate"><span class="mono">${ov.number}.${ballNo}</span> · ${esc(b.code)}${warn ? ' !' : ''}</span>
            <span class="mono">${bt != null ? mmss(bt, 1) : '–'}</span>
          </button>`;
        }).join('')}
      </div>`;
    }).join('');
  } else {
    const f = syncRes.fielding;
    const fOvers = (f && f.overs) || [];
    const fWkts = (f && f.wickets) || [];
    if (fOvers.length) {
      cards = fOvers.map(o => {
        const ow = fWkts.filter(w => w.over === o.n);
        const win = `${mmss(o.s, 0)}–${mmss(o.s + o.len, 0)}`;
        return `<div class="scmap-over">
          <div class="scmap-over-h"><span class="truncate">Over ${o.n}${o.set ? ' (flagged)' : ''}</span><button type="button" class="btn sm ghost" data-jump-t="${o.s}" style="height:20px;padding:0 5px;font:600 10.5px var(--mono)">${win}</button></div>
          ${ow.length ? ow.map(w => {
            const c = W.clips.find(x => x.wid === w.id);
            const sel = c && c.index === W.selIndex;
            const warn = c ? needsCheck(c) : w.conf !== 'confirmed';
            return `<button type="button" class="scmap-ball ${sel ? 'sel' : warn ? 'warn' : ''}" ${c ? `data-jump-clip="${c.index}"` : `data-jump-t="${w.t}"`}>
              <span class="truncate"><span class="mono">${esc(w.id)}</span> · ${esc(w.how || w.code)}${warn ? ' !' : ''}</span>
              <span class="mono">${mmss(c ? c.t : w.t, 1)}</span>
            </button>`;
          }).join('') : `<div class="scmap-partner"><span>No wickets</span><span class="mono">${mmss(o.s, 0)}</span></div>`}
        </div>`;
      }).join('');
    } else {
      const fClips = W.clips.filter(c => c.phase === 'fielding' || c.role === 'bowling' || c.role === 'fielding');
      cards = fClips.map(c => {
        const sel = c.index === W.selIndex;
        const warn = needsCheck(c);
        return `<button type="button" class="scmap-ball ${sel ? 'sel' : warn ? 'warn' : ''}" data-jump-clip="${c.index}">
          <span class="truncate"><span class="mono">${c.over ? `${c.over}.${c.ball}` : 'CLIP'}</span> · ${esc(clipShort(c))}${warn ? ' !' : ''}</span>
          <span class="mono">${mmss(c.t, 1)}</span>
        </button>`;
      }).join('') || `<div class="cap muted">No bowling or fielding overs mapped for this match.</div>`;
    }
  }
  return `<div class="scmap">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
      <div style="display:flex;align-items:center;gap:8px">
        <span class="cap muted" style="font-weight:600">Where Sync Looked</span>
        <div class="seg"><button type="button" data-mapmode="batting" aria-pressed="${W.mapMode === 'batting'}">Batting</button><button type="button" data-mapmode="bowlfield" aria-pressed="${W.mapMode === 'bowlfield'}">Bowling + Fielding</button></div>
      </div>
      <span class="cap mono muted">Click any ball to jump</span>
    </div>
    <div class="scmap-grid">${cards}</div>
  </div>`;
}

function tlBounds() {
  const total = dur();
  if (W.zoomMode === 'ball') {
    const a = clamp(W.playheadT - 20, 0, Math.max(0, total - 40));
    return [a, Math.min(total, a + 40)];
  }
  return [0, total];
}

function drawTimeline() {
  const box = $('#tlBox'), cv = $('#wfCanvas'), mk = $('#tlMarkers'), tk = $('#tlTicks');
  if (!box || !cv || !mk || !tk) return;
  const [minT, maxT] = tlBounds();
  const span = Math.max(1, maxT - minT);
  const lbl = $('#tlRangeLbl');
  if (lbl) lbl.textContent = `${mmss(minT, 1)} – ${mmss(maxT, 1)}`;
  tk.innerHTML = [0, 0.25, 0.5, 0.75, 1].map(p => `<span>${mmss(minT + span * p, 0)}</span>`).join('');

  // Draw waveform onto canvas
  const w = Math.max(300, box.clientWidth || 600), h = 60;
  cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#2C3342';
  const wf = W.wave;
  if (wf && wf.peaks.length) {
    const step = wf.step;
    const bars = Math.floor(w / 4);
    for (let i = 0; i < bars; i++) {
      const t = minT + (i / bars) * span;
      const idx = clamp(Math.floor(t / step), 0, wf.peaks.length - 1);
      const val = wf.peaks[idx] / 255;
      const bh = Math.max(3, Math.round(val * (h - 14)));
      ctx.fillRect(i * 4, h - bh, 2, bh);
    }
  } else {
    for (let i = 0; i < Math.floor(w / 4); i++) {
      const bh = 8 + Math.round(Math.abs(Math.sin(i * 0.4)) * 22);
      ctx.fillRect(i * 4, h - bh, 2, bh);
    }
  }

  const c = curClip();
  const syncRes = (W.ov && W.ov.sync) || {};
  const slots = syncRes.slots || [];
  const dels = syncRes.deliveries || [];
  const fld = syncRes.fielding || null;
  const xp = t => ((t - minT) / span) * 100;
  const inR = t => t != null && t >= minT && t <= maxT;

  // Batting over bands + labels
  const bandsHtml = slots.map((s, i) => {
    const a = Math.max(minT, s.start), b = Math.min(maxT, s.end);
    if (b <= a) return '';
    return `<div class="tl-band ${i % 2 ? 'alt' : ''}" style="left:${xp(a)}%;width:${xp(b) - xp(a)}%"></div>${inR(s.start) ? `<span class="tl-ovlbl" style="left:${xp(s.start)}%">Over ${s.over}</span>` : ''}`;
  }).join('');

  // Partner / fielding ball ticks across overs
  const partnerTicks = dels.filter(d => d.facer !== 'me' && inR(d.t)).map(d =>
    `<span class="tl-balltick" style="left:${xp(d.t)}%" title="Over ${d.over}.${d.ball} · Partner · ${mmss(d.t, 1)}"></span>`
  ).join('');

  let fieldHtml = '';
  if (fld) {
    const inn = W.scorecard && (W.scorecard.innings || []).find(i => i.side === 'fielding');
    fieldHtml += (fld.overs || []).filter(o => inR(o.s)).map(o =>
      `<button type="button" class="tl-ovflag ${o.set ? 'set' : ''}" data-tl-ov="${o.s}" data-tl-ovn="${o.n}" style="left:${xp(o.s)}%" title="Over ${o.n} (${o.set ? 'flagged' : 'estimated'}) · ${mmss(o.s, 0)}"><span>O${o.n}</span><i></i></button>`
    ).join('');
    fieldHtml += (fld.overs || []).flatMap(o => {
      const io = inn && inn.overs && inn.overs.find(x => x.number === o.n);
      const nb = io ? io.balls.length : 6;
      return Array.from({ length: nb }, (_, k) => {
        const bt = o.s + (k + 0.65) * o.len / Math.max(1, nb);
        const isW = (fld.wickets || []).some(w => w.over === o.n && w.ball === k + 1);
        return inR(bt) ? `<span class="tl-balltick ${isW ? 'w' : ''}" style="left:${xp(bt)}%" title="Fielding ${o.n}.${k + 1} · ${mmss(bt, 0)}"></span>` : '';
      });
    }).join('');
  }

  const markersHtml = W.clips.map(clip => {
    if (!inR(clip.t)) return '';
    const pct = xp(clip.t);
    const isSel = clip.index === W.selIndex;
    const warn = needsCheck(clip);
    const special = clip.source === 'manual' || clip.source === 'celebration';
    const sym = clip.source === 'celebration' ? '✦' : clip.source === 'manual' ? '+' : `${clip.over}.${clip.ball}`;
    return `<button type="button" class="tl-mk ${isSel ? 'sel' : warn ? 'warn' : special ? 'special' : ''}" data-tl-clip="${clip.index}" style="left:${pct}%"><span class="tag">${esc(sym)}${warn ? '!' : ''}</span><span class="stem"></span></button>`;
  }).join('');

  let phHtml = '';
  if (inR(W.playheadT)) {
    const pct = xp(W.playheadT);
    const moved = c && Math.abs(W.playheadT - c.t) > 0.03;
    phHtml = `<div class="tl-ph ${moved ? 'moved' : ''}" style="left:${pct}%"><i></i><b></b></div>`;
  }
  mk.innerHTML = bandsHtml + partnerTicks + fieldHtml + markersHtml + phHtml;
}

function drawClipStrip() {
  const strip = $('#clipStrip');
  if (!strip) return;
  const nums = reelNumbers();
  const list = orderedClips().filter(c => {
    if (W.filter === 'kept') return c.keep;
    if (W.filter === 'check') return needsCheck(c);
    return true;
  });
  if (!list.length) {
    strip.innerHTML = '<div class="cap muted" style="padding:14px 4px">No clips match this filter.</div>';
    return;
  }
  strip.innerHTML = list.map(c => {
    const num = nums.get(c.index);
    const sel = c.index === W.selIndex;
    const warn = needsCheck(c);
    const checked = W.bulk.has(c.index);
    const isCeleb = c.source === 'celebration' || (c.source === 'manual' && /CELEB/i.test(c.label || ''));
    const isManual = c.source === 'manual';
    const ballTxt = isCeleb ? '✦ CELEB' : isManual ? '+ CLIP' : `${c.over}.${c.ball}`;
    return `<div class="clip-card ${sel ? 'is-selected' : ''} ${warn ? 'is-warn' : ''} ${c.keep ? '' : 'is-off'} ${checked ? 'is-checked' : ''}" data-cid="${c.index}">
      <div class="cc-top">
        ${c.keep ? `<input type="number" min="1" class="cc-seq ${num === 1 ? 'hook' : ''}" data-seq-clip="${c.index}" value="${num || ''}" placeholder="–" title="Highlight reel position (1 = Hook)">` : `<span class="cc-num off">OFF</span>`}
        ${warn ? '<span class="cc-chk">CHECK</span>' : `<span class="mono" style="font-size:10px;color:${isCeleb ? 'var(--primary-soft-text)' : 'var(--faint)'}">${ballTxt}</span>`}
      </div>
      <div class="cc-thumb">
        <img src="/api/matches/${enc(W.id)}/thumb/${Math.max(0, Math.floor(c.t))}" alt="" loading="lazy" onerror="this.style.display='none'">
        <div class="hover-actions">
          <div class="ha-row"><span></span><button type="button" class="ha-btn ${checked ? 'on' : ''}" data-cact="bulk" title="Select">${checked ? '✓' : ''}</button></div>
          <div class="ha-row">
            <button type="button" class="ha-btn" data-cact="left" title="Move earlier">←</button>
            <button type="button" class="ha-btn ${c.keep ? 'on' : ''}" data-cact="keep" title="Toggle in highlight reel">${c.keep ? '✓' : '+'}</button>
            <button type="button" class="ha-btn" data-cact="right" title="Move later">→</button>
          </div>
        </div>
      </div>
      <div class="cc-foot"><b>${esc(clipShort(c))}</b><span>${clipDur(c).toFixed(1)}s</span></div>
    </div>`;
  }).join('');
}

function drawInspector() {
  const box = $('#inspBox');
  if (!box) return;
  const c = curClip();
  if (!c) { box.innerHTML = '<div class="cap muted">No clip selected.</div>'; return; }
  const nums = reelNumbers();
  const num = nums.get(c.index);
  const tag = roleTag(c, num);
  const isHook = num === 1;
  const isHl = exportOn(c);
  const warn = needsCheck(c);
  const moved = Math.abs(W.playheadT - c.t) > 0.03;
  const ts = clipTextItems(c);
  const tItem = ts[0] || null;

  box.innerHTML = `
    <div class="insp-head">
      <div class="insp-id">
        <span class="cc-num ${isHook ? 'hook' : !num ? 'off' : ''}" style="font-size:11.5px;padding:3px 8px">${esc(tag)}</span>
        ${c.keep ? `<input type="number" min="1" class="seq-inp" id="inspSeqInp" value="${num || ''}" placeholder="#" title="Type highlight reel position 1, 2, 3, 4…">` : ''}
        <strong class="truncate" style="font-size:13.5px">${esc(clipSub(c))}</strong>
        <span class="cap mono muted" style="flex:none">Contact ${mmss(c.t, 1)}</span>
      </div>
      <div class="insp-acts">
        <button type="button" class="pill-btn ${c.keep ? 'on' : ''}" id="keepBtn">${c.keep ? '✓ In Highlight Reel' : 'Skipped'}</button>
        <button type="button" class="pill-btn ${isHook ? 'on' : ''}" id="hookBtn">${isHook ? '★ Hook' : '☆ Hook'}</button>
        <button type="button" class="pill-btn ${isHl ? 'on' : ''}" id="soloBtn">${isHl ? '✓ Export Clip' : 'Export Clip'}</button>
        <button type="button" class="btn icon sm subtle mono" id="mvEarlierBtn" title="Move earlier">←</button>
        <button type="button" class="btn icon sm subtle mono" id="mvLaterBtn" title="Move later">→</button>
      </div>
    </div>

    ${warn ? `<div class="warn-banner">
      <span><b>Sync check needed</b> — scrub to bat contact and click Set Contact at Playhead.</span>
      <button type="button" class="btn sm warn" id="confirmSyncBtn">✓ Confirm (Enter)</button>
    </div>` : ''}

    <div style="display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <div style="display:flex;align-items:center;gap:8px">
          <span class="cap muted" style="font-weight:600">Contact Point</span>
          <span class="pill-btn ${moved ? 'warn' : ''}" style="height:24px;font-size:11px;font-family:var(--mono)">Playhead ${mmss(W.playheadT, 1)}${moved ? ' · unsaved' : ''}</span>
        </div>
        <button type="button" class="btn sm" id="addClipBtn">+ Add 3.5s Clip at Playhead</button>
      </div>
      <div class="contact-row">
        <button type="button" class="btn primary" id="setContactBtn">Set Contact at Playhead</button>
        ${c.source === 'sheet' && !c.wid ? `<button type="button" class="btn" id="pinOverBtn" title="Pin this ball at the playhead and re-sync the rest of Over ${c.over}">Pin &amp; Re-sync Over ${c.over}</button>` : ''}
        <div class="nudge-grid">
          ${[-10, -5, -1, -FRAME, FRAME, 1, 5, 10].map(d => `<button type="button" class="btn ${Math.abs(d) < 0.1 ? '' : 'subtle'}" data-nudge="${d}">${d === -FRAME ? '−1f' : d === FRAME ? '+1f' : (d > 0 ? '+' + d : '−' + Math.abs(d)) + 's'}</button>`).join('')}
        </div>
      </div>
    </div>

    <div class="trim-text-grid">
      <div style="display:flex;flex-direction:column;gap:6px">
        <div style="display:flex;justify-content:space-between;font-size:12px"><span class="muted" style="font-weight:600">Clip Window</span><span class="mono muted">${clipDur(c).toFixed(1)}s</span></div>
        <div class="stepper-pair">
          <div class="step-box"><span class="muted">Before</span><span class="ctrls"><button type="button" data-trim="before" data-d="-0.2">−</button><span>${Number(c.before).toFixed(1)}s</span><button type="button" data-trim="before" data-d="0.2">+</button></span></div>
          <div class="step-box"><span class="muted">After</span><span class="ctrls"><button type="button" data-trim="after" data-d="-0.2">−</button><span>${Number(c.after).toFixed(1)}s</span><button type="button" data-trim="after" data-d="0.2">+</button></span></div>
        </div>
      </div>

      <div style="display:flex;flex-direction:column;gap:6px">
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px">
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--muted);font-weight:600">
            <input type="checkbox" id="showTextChk" ${tItem ? 'checked' : ''} style="accent-color:var(--primary)">
            On-Screen Text
          </label>
          <button type="button" class="btn sm ghost" id="toggleAdvBtn" style="height:24px;padding:0 8px">Advanced ${W.advOpen ? '▴' : '▾'}</button>
        </div>
        <input class="inp" id="clipTextInp" type="text" value="${esc(tItem ? tItem.text : '')}" ${tItem ? '' : 'disabled'} placeholder="${tItem ? 'Text overlay for this clip…' : 'Enable checkbox to add text'}" style="${tItem ? '' : 'opacity:.45'}">
      </div>
    </div>

    ${W.advOpen && tItem ? `<div class="adv-drawer">
      <div>
        <div class="cap muted" style="margin-bottom:5px">Background</div>
        <div class="seg" style="width:100%">
          ${[['none', 'None'], ['box', 'Box'], ['pill', 'Pill']].map(([k, l]) => `<button type="button" style="flex:1" data-tbg="${k}" aria-pressed="${tItem.bg === k}">${l}</button>`).join('')}
        </div>
      </div>
      <div>
        <div class="cap muted" style="margin-bottom:5px">Position</div>
        <div class="seg" style="width:100%">
          ${[['24', 'Top'], ['50', 'Mid'], ['72', 'Low']].map(([y, l]) => `<button type="button" style="flex:1" data-ty="${y}" aria-pressed="${Math.abs(tItem.y - Number(y)) < 10}">${l}</button>`).join('')}
        </div>
      </div>
      <div style="display:flex;align-items:flex-end">
        <button type="button" class="btn sm ghost" id="applyTextAllBtn" style="width:100%">Apply style to all</button>
      </div>
    </div>` : ''}

    <div class="insp-foot">
      <span class="kbd-hint"><kbd>Space</kbd> play · <kbd>←/→</kbd> clips · <kbd>[/]</kbd> frame · <kbd>P</kbd> set contact · <kbd>A</kbd> add clip</span>
      <button type="button" class="btn primary" id="nextExportBtn">Next: Export &amp; Post →</button>
    </div>`;
}

// ---------- Video Preview & Live Overlay ----------
function refreshVideoStage() {
  const st = $('#pvStage'), c = curClip();
  if (!st) return;
  const zonesHtml = W.zones ? '<div class="zone top"></div><div class="zone right"></div><div class="zone bottom"></div>' : '';
  const ts = c ? clipTextItems(c) : [];
  const txtHtml = ts.map(t => `<div class="otext bg-${t.bg} ${t.shadow ? 'shadow' : ''}" data-tid="${esc(t.id)}" style="left:${t.x}%;top:${t.y}%;font-family:'${esc(t.font)}',var(--font);font-size:${t.size}cqw;text-transform:${t.caps ? 'uppercase' : 'none'};color:${esc(t.color)}">${esc(t.text)}</div>`).join('');
  st.innerHTML = zonesHtml + txtHtml;
  requestAnimationFrame(() => {
    const fr = $('#vframe');
    if (!fr) return;
    const R = fr.getBoundingClientRect();
    if (!R.width || !R.height) return;
    ts.forEach(t => {
      const el = $(`.otext[data-tid="${t.id}"]`, fr);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const f = fitBox(t.x, t.y, r.width / R.width * 100, r.height / R.height * 100);
      t.x = f.x; t.y = f.y; el.style.left = t.x + '%'; el.style.top = t.y + '%';
    });
  });
}

function bindVideoEvents() {
  const v = $('#pv');
  cancelAnimationFrame(W.raf);
  if (!v) return;
  v.muted = !!W.muted;
  const syncBtn = () => {
    W.playing = !v.paused && !v.ended;
    const pb = $('#playBtn');
    if (pb) pb.innerHTML = ic(W.playing ? 'pause' : 'play', 'sm');
  };
  v.addEventListener('play', syncBtn);
  v.addEventListener('pause', syncBtn);
  const seekToPlayhead = () => {
    if (isFinite(v.duration)) v.currentTime = clamp(W.playheadT, 0, v.duration);
  };
  if (v.readyState >= 1) seekToPlayhead();
  else v.addEventListener('loadedmetadata', seekToPlayhead, { once: true });

  const tick = () => {
    const c = curClip();
    if (W.playing && c && !v.paused) {
      const end = c.t + c.after;
      if (v.currentTime >= end) v.currentTime = Math.max(0, c.t - c.before);
      W.playheadT = v.currentTime;
      const pt = $('#pvTime');
      if (pt) pt.textContent = mmss(W.playheadT, 1);
      const fill = $('#vaScrubFill');
      if (fill && c) {
        const len = Math.max(0.1, c.before + c.after);
        fill.style.width = `${clamp((v.currentTime - (c.t - c.before)) / len, 0, 1) * 100}%`;
      }
    }
    W.raf = requestAnimationFrame(tick);
  };
  W.raf = requestAnimationFrame(tick);
}

function syncVideoSeek(t) {
  const v = $('#pv');
  if (v && v.readyState >= 1) v.currentTime = clamp(t, 0, v.duration || t);
  const pt = $('#pvTime');
  if (pt) pt.textContent = mmss(t, 1);
  const c = curClip();
  const fill = $('#vaScrubFill');
  if (fill && c) {
    const len = Math.max(0.1, c.before + c.after);
    fill.style.width = `${clamp((t - (c.t - c.before)) / len, 0, 1) * 100}%`;
  }
}

// ---------- STAGE 3: EXPORT & POST (NO YOUTUBE SHORTS) ----------
function capFileLabel(f) {
  if (!f) return '';
  if (f.kind === 'reel') {
    const label = f.rtype === 'bowlfield' ? 'Bowling + Fielding' : 'Batting';
    return `Highlight Reel · ${label}`;
  }
  const c = f.index != null ? clipBy(f.index) : null;
  if (c) return `Clip · ${c.over ? `${c.over}.${c.ball} ${clipShort(c)}` : clipShort(c)}`;
  return `Clip · ${f.name.replace(/\.mp4$/i, '')}`;
}

function renderStage3() {
  const sec = $('#sec-export');
  if (!sec) return;
  sec.classList.toggle('stage-muted', W.stage < 3);

  const kept = W.clips.filter(c => c.keep);
  const soloClips = kept.filter(exportOn);
  const totalSec = kept.reduce((s, c) => s + clipDur(c), 0);
  const nFiles = W.plan ? W.plan.files.length : ((W.expReelOn && W.reel ? 1 : 0) + (W.expSoloOn ? soloClips.length : 0));
  const ej = W.expJob, expRunning = isActive(ej), expDone = ej && ej.status === 'done';
  const files = (W.desc && W.desc.files) || [];
  if (!files.some(f => f.name === W.capFile)) W.capFile = files[0] ? files[0].name : null;
  const curFile = files.find(f => f.name === W.capFile) || files[0] || null;
  const savedCap = curFile && curFile.saved ? curFile.saved.text : null;
  const promptVal = curFile ? (W.capPrompts[curFile.name] ?? (curFile.saved && curFile.saved.prompt) ?? curFile.draft ?? '') : '';
  const anySaved = files.filter(f => f.saved && f.saved.text);
  const planFiles = (W.plan && W.plan.files) || [];
  const links = ((shell.status && shell.status.settings && shell.status.settings.quick_links) || [])
    .filter(q => !/youtube|youtu\.be/i.test(`${q.name} ${q.url}`));

  sec.innerHTML = `
    <div class="stage-bar">
      <div class="stage-bar-l">
        <span class="stage-badge ${W.stage >= 3 ? 'active' : ''}">3</span>
        <h2 class="stage-title">Export &amp; Post</h2>
      </div>
      <div class="stage-bar-r">
        <button class="btn sm ghost" id="toggleExportBtn" type="button">${W.exportCollapsed ? 'Expand ▾' : 'Collapse ▴'}</button>
      </div>
    </div>
    ${W.exportCollapsed ? '' : `<div class="export-body">
      <div class="export-col">
        <div class="cap muted" style="font-weight:600">Files to Export</div>
        <div class="exp-picks">
          <label class="exp-pick ${W.expReelOn ? 'on' : ''}">
            <span style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="expReelChk" ${W.expReelOn ? 'checked' : ''}><b>Highlight Reel</b></span>
            <span class="cap mono muted">${W.reel ? W.reel.entries.length : kept.length} clips · ${totalSec.toFixed(1)}s</span>
          </label>
          <label class="exp-pick ${W.expSoloOn ? 'on' : ''}">
            <span style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="expSoloChk" ${W.expSoloOn ? 'checked' : ''}><b>Clips</b></span>
            <span class="cap mono muted">${soloClips.length} flagged</span>
          </label>
        </div>
        ${planFiles.length ? `<div class="exp-file-list thin-scroll">${planFiles.map(pf => `<div class="exp-file-item"><span class="truncate mono">${esc(pf.name)}</span><span class="mono" style="flex:none">${Number(pf.duration || 0).toFixed(1)}s</span></div>`).join('')}</div>` : ''}
        ${expRunning ? `<div class="inline-prog" style="margin-top:0">
          <span class="spin"></span>
          <span class="cap">${esc(ej.detail || 'Exporting…')}</span>
          <div class="prog-bar"><i style="width:${Math.round((ej.progress || 0) * 100)}%"></i></div>
          <button class="btn sm ghost" id="cancelExpBtn" type="button">Cancel</button>
        </div>` : ''}
        <div style="display:flex;gap:8px;margin-top:auto">
          <button class="btn primary" id="exportBtn" type="button" style="flex:1" ${!W.id || expRunning || !nFiles ? 'disabled' : ''}>${expDone ? 'Export Again' : `Export ${nFiles} File${nFiles === 1 ? '' : 's'}`}</button>
          ${expDone || files.length ? `<button class="btn" id="openFolderBtn" type="button">${ic('folder', 'sm')}Open Folder</button>` : ''}
        </div>
      </div>

      <div class="export-col div">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <span class="cap muted" style="font-weight:600">Captions · Highlight Reels &amp; Clips</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${files.length > 1 ? `<button class="btn sm primary" id="genCapAllBtn" type="button" ${W.descBusy || !(shell.status && shell.status.api_key) ? 'disabled' : ''}>${W.descBusy ? '<span class="spin"></span>Writing…' : `Generate All (${files.length})`}</button>` : ''}
            <button class="btn sm" id="genCapBtn" type="button" ${!curFile || W.descBusy || !(shell.status && shell.status.api_key) ? 'disabled' : ''}>${W.descBusy ? '<span class="spin"></span>Writing…' : (files.length > 1 ? 'Write This File' : 'Generate')}</button>
            ${links.map(q => `<a class="btn sm ghost" href="${esc(q.url)}" target="_blank" rel="noopener noreferrer">${esc(q.name)} ↗</a>`).join('')}
          </div>
        </div>
        ${files.length ? `<div class="cap-files">${files.map(f => {
          const on = curFile && curFile.name === f.name;
          const done = !!(f.saved && f.saved.text);
          return `<button type="button" class="cap-file-pill ${on ? 'on' : ''}" data-cap-file="${esc(f.name)}" title="${esc(f.name)}"><span class="kind-tag">${f.kind === 'reel' ? 'REEL' : 'CLIP'}</span><span class="truncate">${esc(capFileLabel(f).replace(/^(Highlight Reel|Clip) · /, ''))}</span>${done ? '<span>✓</span>' : ''}</button>`;
        }).join('')}</div>` : ''}
        <input class="inp" id="capPromptInp" type="text" value="${esc(promptVal)}" placeholder="${curFile ? `What happened in this ${curFile.kind === 'reel' ? 'highlight reel' : 'clip'}…` : 'Export first, then write captions here'}" ${curFile ? '' : 'disabled'}>
        <div class="cap-box">
          <div class="cap-tabs">
            <div class="seg" style="border:0;background:transparent">
              <button type="button" data-plat="meta" aria-pressed="${W.plat === 'meta'}">Meta</button>
              <button type="button" data-plat="tiktok" aria-pressed="${W.plat === 'tiktok'}">TikTok</button>
            </div>
            <div style="display:flex;gap:6px">
              <button class="btn sm" id="copyOneBtn" type="button" ${savedCap ? '' : 'disabled'}>Copy</button>
              <button class="btn sm ghost" id="copyBothBtn" type="button" ${savedCap ? '' : 'disabled'}>Copy Both</button>
              ${anySaved.length > 1 ? `<button class="btn sm ghost" id="copyAllCapBtn" type="button">Copy All (${anySaved.length})</button>` : ''}
            </div>
          </div>
          <p class="cap-txt">${savedCap ? esc(savedCap[W.plat] || '') : (curFile ? 'Click Generate to write Meta and TikTok captions for your highlight reels and clips.' : 'Export your highlight reel or clips first to generate Meta and TikTok captions.')}</p>
        </div>
      </div>
    </div>`}`;
}

// ---------- Actions & Backend Mutations ----------
async function ensureMatch() {
  if (W.id) return W.id;
  const st = (shell.status && shell.status.settings) || {};
  const batter = (st.batter_name || '').trim();
  if (!batter) {
    openSettings(true);
    throw new Error('Add your primary name on score sheets in Settings first.');
  }
  const m = await api('POST', '/api/matches', { name: '', batter, remember: true });
  const patched = await api('PATCH', `/api/matches/${enc(m.id)}`, { highlights: W.highlights });
  W.id = patched.match.id;
  W.match = patched.match;
  shell.match = patched.match;
  history.replaceState(null, '', '#match/' + enc(W.id));
  await refreshMatches();
  return W.id;
}

async function importSpawtzUrl(url) {
  if (!URL_RE.test(url)) return;
  try {
    await ensureMatch();
    const full = await api('POST', `/api/matches/${enc(W.id)}/import-url`, { url });
    W.match = full.match;
    W.id = full.match.id;
    W.scorecard = full.scorecard;
    W.validation = full.validation;
    shell.match = full.match;
    history.replaceState(null, '', '#match/' + enc(W.id));
    await refreshMatches();
    renderStage1();
    toast('Score sheet imported');
  } catch (e) { toastErr(e); }
}

async function addVideos(files) {
  if (!files.length) return;
  try { await ensureMatch(); } catch (e) { return toastErr(e); }
  for (const f of files) {
    const u = { name: f.name, prog: 0, err: null };
    W.uploads.push(u);
    renderStage1();
    try {
      const m = await upload(`/api/matches/${enc(W.id)}/videos/raw`, f, p => { u.prog = p; const chip = $(`[data-up="${W.uploads.indexOf(u)}"] .dur`); if (chip) chip.textContent = Math.round(p * 100) + '%'; }, true);
      W.match = m; shell.match = m;
      W.uploads.splice(W.uploads.indexOf(u), 1);
    } catch (e) { u.err = e.message; toastErr(e); }
    renderStage1();
  }
}

async function runSync(extra = {}) {
  try {
    await ensureMatch();
    if (!W.scorecard && URL_RE.test(W.url.trim())) await importSpawtzUrl(W.url.trim());
    if (W.scorecard) await api('PUT', `/api/matches/${enc(W.id)}/scorecard`, { scorecard: W.scorecard, confirm: true });
    const over1 = parseTimeInput(W.over1Str);
    const body = { ...extra };
    if (W.highlights === 'bowlfield') {
      if (over1 != null && body.fielding_over1 == null) body.fielding_over1 = over1;
    } else if (over1 != null && body.batting_start == null) {
      body.batting_start = over1;
    }
    const j = await api('POST', `/api/matches/${enc(W.id)}/sync`, body);
    kickJobs();
    watchSyncJob(j);
  } catch (e) { toastErr(e); }
}

function resetSequentialEntries() {
  if (!W.reel) return;
  const kept = W.clips.filter(c => c.keep).sort((a, b) => a.t - b.t || a.index - b.index);
  W.reel.entries = kept.map(c => ({ uid: uid(), index: c.index }));
}

function watchSyncJob(j) {
  W.syncJob = j;
  renderStage1();
  if (W.stops.sync) W.stops.sync();
  W.stops.sync = follow(j.id, async x => {
    W.syncJob = isActive(x) ? x : null;
    renderStage1();
    if (isActive(x)) return;
    W.stops.sync = null;
    kickJobs();
    if (x.status === 'done') {
      const [full, studio] = await Promise.all([api('GET', `/api/matches/${enc(W.id)}`), fetchStudioData(W.id)]);
      W.match = full.match; shell.match = full.match;
      W.ov = studio.ov; W.clips = (studio.rev && studio.rev.clips) || [];
      W.reel = studio.arr && studio.arr.reel;
      if (W.reel && W.reel.texts == null && studio.arr && studio.arr.texts) W.reel.texts = studio.arr.texts;
      if (W.reel) {
        resetSequentialEntries();
        W.saveReel.queue();
      }
      W.exp = studio.exp; W.desc = studio.desc; W.wave = studio.wave;
      W.over1Str = defaultOver1Str(W.match, W.ov, W.highlights);
      const first = orderedClips()[0] || W.clips[0];
      W.selIndex = first ? first.index : null;
      W.playheadT = first ? first.t : 0;
      W.stage = 2;
      W.setupCollapsed = true;
      renderAll();
      await loadExportPlan();
      $('#sec-studio')?.scrollIntoView({ behavior: 'smooth' });
      toast(`Synced · ${W.clips.length} clips ready in sequence`);
    } else if (x.status === 'failed') {
      toastErr(new Error(x.error || 'Sync failed'));
    }
  });
}

async function addManualAt(t, before, after, label, afterIndex) {
  if (!W.id) return null;
  try {
    const role = W.highlights === 'bowlfield' ? 'fielding' : 'batting';
    const prevIds = new Set(W.clips.map(c => c.index));
    W.ov = await api('POST', `/api/matches/${enc(W.id)}/manual-clips`, { t, role, label, before, after });
    const rev = await api('GET', `/api/matches/${enc(W.id)}/review`);
    W.clips = rev.clips;
    const added = W.clips.find(c => !prevIds.has(c.index));
    if (added && W.reel) {
      const pos = afterIndex != null ? W.reel.entries.findIndex(e => e.index === afterIndex) : -1;
      const entry = { uid: uid(), index: added.index };
      if (pos >= 0) W.reel.entries.splice(pos + 1, 0, entry);
      else W.reel.entries.push(entry);
      W.saveReel.queue();
    }
    return added;
  } catch (e) { toastErr(e); return null; }
}

async function setContactAtPlayhead() {
  const c = curClip();
  if (!c) return;
  pushUndo('Set contact point');
  c.t = +W.playheadT.toFixed(2);
  c.edited = true;
  c.confirmed = true;
  if (c.source === 'manual') {
    const mid = `m${c.index - 2000}`;
    api('PUT', `/api/matches/${enc(W.id)}/manual-clips/${enc(mid)}`, { t: c.t }).catch(() => {});
  } else if (c.wid) {
    try {
      W.ov = await api('PUT', `/api/matches/${enc(W.id)}/fielding/wicket`, { id: c.wid, t: c.t });
      const rev = await api('GET', `/api/matches/${enc(W.id)}/review`);
      W.clips = rev.clips;
    } catch (e) { /* keep local clip edit */ }
  }
  W.saveClips.queue();
  renderStage2();
  showUndoToast(`Contact set to ${mmss(c.t, 1)}`);
}

async function pinAndRealignOver() {
  const c = curClip();
  if (!c || c.source !== 'sheet' || c.wid || !W.id) return;
  const t = +W.playheadT.toFixed(2);
  try {
    await W.saveClips.flush();
    W.ov = await api('POST', `/api/matches/${enc(W.id)}/sync/pin`, { index: c.index, t });
    const rev = await api('GET', `/api/matches/${enc(W.id)}/review`);
    W.clips = rev.clips;
    const updated = clipBy(c.index);
    if (updated) { updated.edited = true; updated.confirmed = true; W.playheadT = updated.t; W.saveClips.queue(); }
    renderStage2();
    toast(`Pinned ${c.over}.${c.ball} and re-aligned Over ${c.over}`);
  } catch (e) { toastErr(e); }
}

async function setOver1AndResync() {
  if (!W.id) return;
  const t = +W.playheadT.toFixed(2);
  try {
    await api('PUT', `/api/matches/${enc(W.id)}/sync/anchors`, { first: t });
    W.over1Str = mmss(t, 0);
    await runSync({ batting_start: Math.max(0, t - 5) });
  } catch (e) { toastErr(e); }
}

async function flagFieldingOver(overNo) {
  if (!W.id) return;
  const t = +W.playheadT.toFixed(2);
  try {
    W.ov = await api('PUT', `/api/matches/${enc(W.id)}/fielding/flag`, { over: overNo, t });
    const rev = await api('GET', `/api/matches/${enc(W.id)}/review`);
    W.clips = rev.clips;
    renderStage2();
    toast(`Flagged Over ${overNo} at ${mmss(t, 1)} and re-spread overs`);
  } catch (e) { toastErr(e); }
}

function setClipSequence(index, pos1) {
  const c = clipBy(index);
  if (!c || !W.reel) return;
  const n = Math.max(1, Math.round(Number(pos1)));
  if (!isFinite(n)) return;
  pushUndo('Set clip number');
  c.keep = true;
  const entry = W.reel.entries.find(e => e.index === index) || { uid: uid(), index };
  const rest = W.reel.entries.filter(e => e.index !== index);
  const slot = clamp(n - 1, 0, rest.length);
  rest.splice(slot, 0, entry);
  W.reel.entries = rest;
  W.saveClips.queue();
  W.saveReel.queue();
  renderStage2();
  renderStage3();
  showUndoToast(`#${slot + 1} · ${clipShort(c)}`);
}

function jumpToTime(t) {
  if (t == null || !isFinite(t)) return;
  W.playheadT = clamp(+Number(t).toFixed(2), 0, dur());
  drawTimeline();
  drawInspector();
  syncVideoSeek(W.playheadT);
}

function selectClip(index) {
  W.selIndex = index;
  const c = curClip();
  if (c) W.playheadT = c.t;
  drawTimeline();
  drawClipStrip();
  drawInspector();
  refreshVideoStage();
  syncVideoSeek(W.playheadT);
  const top = $('#pvTopLbl'), st = $('#pvStamp');
  if (top && c) top.textContent = `${roleTag(c, reelNumbers().get(c.index))} · ${clipShort(c)}`;
  if (st && c) st.textContent = `${clipShort(c)} · ${clipDur(c).toFixed(1)}s`;
}

function toggleKeepClip(c) {
  if (!c) return;
  pushUndo('Toggle keep');
  c.keep = !c.keep;
  if (W.reel) {
    const has = W.reel.entries.some(e => e.index === c.index);
    if (c.keep && !has) W.reel.entries.push({ uid: uid(), index: c.index });
    if (!c.keep && has) W.reel.entries = W.reel.entries.filter(e => e.index !== c.index);
    W.saveReel.queue();
  }
  W.saveClips.queue();
  renderStage2();
  W.replanExport();
  showUndoToast(c.keep ? 'Added to highlight reel' : 'Removed from highlight reel');
}

function makeHookClip(c) {
  if (!c || !W.reel) return;
  pushUndo('Set hook');
  c.keep = true;
  const existing = W.reel.entries.find(e => e.index === c.index) || { uid: uid(), index: c.index };
  W.reel.entries = [existing, ...W.reel.entries.filter(e => e.index !== c.index)];
  W.saveClips.queue();
  W.saveReel.queue();
  renderStage2();
  W.replanExport();
  showUndoToast('Set as #1 Hook');
}

function toggleSoloClip(c) {
  if (!c) return;
  pushUndo('Toggle export clip');
  const next = !exportOn(c);
  c.export_clip = next;
  c.star = next;
  W.saveClips.queue();
  renderStage2();
  renderStage3();
  W.replanExport();
  showUndoToast(next ? 'Flagged to export as clip' : 'Clip export cleared');
}

function moveClipOrder(index, dir) {
  if (!W.reel) return;
  const i = W.reel.entries.findIndex(e => e.index === index);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= W.reel.entries.length) return;
  pushUndo('Reorder clip');
  [W.reel.entries[i], W.reel.entries[j]] = [W.reel.entries[j], W.reel.entries[i]];
  W.saveReel.queue();
  renderStage2();
  showUndoToast(dir < 0 ? 'Moved clip earlier' : 'Moved clip later');
}

async function loadExportPlan() {
  if (!W.id || !W.reel) return;
  const solo = W.expSoloOn ? W.clips.filter(c => c.keep && exportOn(c)).map(c => c.index) : [];
  const reels = W.expReelOn && W.reel ? [W.reel.rtype] : [];
  try {
    W.plan = await api('POST', `/api/matches/${enc(W.id)}/export/plan`, { reels, clips: solo });
    renderStage3();
  } catch (e) { /* ignore before clips exist */ }
}

function watchExportJob(j) {
  W.expJob = j;
  renderStage3();
  if (W.stops.exp) W.stops.exp();
  W.stops.exp = follow(j.id, async x => {
    W.expJob = x;
    renderStage3();
    if (isActive(x)) return;
    W.stops.exp = null;
    kickJobs();
    if (x.status === 'done') {
      W.desc = await api('GET', `/api/matches/${enc(W.id)}/describe`).catch(() => W.desc);
      renderStage3();
      toast('Export finished');
    } else if (x.status === 'failed') {
      toastErr(new Error(x.error || 'Export failed'));
    }
  });
}

// ---------- Event Binding ----------
function bind() {
  const main = W.main;

  main.addEventListener('change', async e => {
    const t = e.target;
    if (t.id === 'vfile') { addVideos([...t.files]); t.value = ''; }
    else if (t.id === 'flagOverSel') { W.flagOver = +t.value || 1; }
    else if (t.dataset && t.dataset.seqClip != null) { setClipSequence(+t.dataset.seqClip, t.value); }
    else if (t.id === 'inspSeqInp') { setClipSequence(W.selIndex, t.value); }
    else if (t.id === 'safeZoneChk') { W.zones = t.checked; refreshVideoStage(); }
    else if (t.id === 'showTextChk') {
      const c = curClip(); if (!c || !W.reel) return;
      pushUndo('Toggle text');
      W.reel.texts = W.reel.texts || {};
      if (t.checked) {
        W.reel.texts[String(c.index)] = [{ id: uid(), text: clipShort(c), x: 50, y: 24, font: 'Barlow Condensed', size: 7, bold: true, caps: true, shadow: true, outline: false, bg: 'box', bo: 0.55, color: '#FFFFFF', show: 'clip' }];
      } else {
        W.reel.texts[String(c.index)] = [];
      }
      W.saveReel.queue();
      drawInspector();
      refreshVideoStage();
    } else if (t.id === 'expReelChk') { W.expReelOn = t.checked; W.replanExport(); }
    else if (t.id === 'expSoloChk') { W.expSoloOn = t.checked; W.replanExport(); }
  });

  main.addEventListener('input', e => {
    const t = e.target;
    if (t.id === 'spawtzUrl') {
      W.url = t.value;
      const um = URL_RE.exec(W.url.trim());
      const wrap = t.parentElement;
      if (um && !$('.tick', wrap)) wrap.insertAdjacentHTML('beforeend', '<span class="tick">✓</span>');
      if (!um) $('.tick', wrap)?.remove();
      const sb = $('#syncBtn');
      if (sb) sb.disabled = !((W.match && W.match.videos.length) && (W.scorecard || um));
    } else if (t.id === 'over1Inp') {
      W.over1Str = t.value;
    } else if (t.id === 'capPromptInp') {
      if (W.capFile) W.capPrompts[W.capFile] = t.value;
    } else if (t.id === 'clipTextInp') {
      const c = curClip(); if (!c) return;
      const ts = clipTextItems(c);
      if (ts[0]) { ts[0].text = t.value; W.saveReel.queue(); refreshVideoStage(); }
    }
  });

  main.addEventListener('keydown', e => {
    if (e.target.id === 'spawtzUrl' && e.key === 'Enter') {
      e.preventDefault();
      importSpawtzUrl(e.target.value.trim());
    } else if ((e.target.id === 'inspSeqInp' || (e.target.dataset && e.target.dataset.seqClip != null)) && e.key === 'Enter') {
      e.preventDefault();
      e.target.blur();
    }
  });

  main.addEventListener('click', async e => {
    const t = e.target;

    // Stage 1 controls
    if (t.closest('#toggleSetupBtn')) { W.setupCollapsed = !W.setupCollapsed; renderStage1(); return; }
    if (t.closest('#toggleSheetBtn') || t.closest('#closeSheetBtn')) { W.sheetOpen = !W.sheetOpen; renderStage1(); return; }
    if (t.closest('#pickVideoBtn')) {
      if (desktopPicker()) {
        const paths = await window.pywebview.api.pick_videos();
        if (paths && paths.length) {
          await ensureMatch();
          W.match = await api('POST', `/api/matches/${enc(W.id)}/videos/link`, { paths });
          shell.match = W.match;
          renderStage1();
        }
      } else $('#vfile')?.click();
      return;
    }
    const vdel = t.closest('[data-act="vdel"]');
    if (vdel) {
      const file = vdel.closest('[data-file]')?.dataset.file;
      if (file && W.id) {
        W.match = await api('DELETE', `/api/matches/${enc(W.id)}/videos?file=${encodeURIComponent(file)}`);
        shell.match = W.match;
        renderStage1();
      }
      return;
    }
    const focusBtn = t.closest('[data-focus]');
    if (focusBtn) {
      W.highlights = focusBtn.dataset.focus;
      W.mapMode = W.highlights;
      W.over1Str = defaultOver1Str(W.match, W.ov, W.highlights);
      if (W.id) {
        const full = await api('PATCH', `/api/matches/${enc(W.id)}`, { highlights: W.highlights }).catch(() => null);
        if (full) { W.match = full.match; shell.match = full.match; }
      }
      renderStage1();
      return;
    }
    if (t.closest('#syncBtn')) { await runSync(); return; }
    if (t.closest('#cancelSyncBtn') && W.syncJob) { await api('POST', `/api/jobs/${W.syncJob.id}/cancel`).catch(() => {}); return; }

    // Inline scorecard ball cell edit
    const scCell = t.closest('.sc-cell');
    if (scCell) {
      if (scCell.querySelector('input')) return;
      const oi = +scCell.dataset.scO, bi = +scCell.dataset.scB;
      const orig = W.scorecard.overs[oi].balls[bi].code;
      const inp = document.createElement('input');
      inp.className = 'sc-cell-inp';
      inp.value = orig;
      scCell.replaceWith(inp);
      inp.focus(); inp.select();
      const finish = async save => {
        const val = save ? (inp.value.trim() || orig) : orig;
        if (save && val !== orig) {
          W.scorecard.overs[oi].balls[bi].code = val;
          try {
            const r = await api('PUT', `/api/matches/${enc(W.id)}/scorecard`, { scorecard: W.scorecard, confirm: true });
            W.scorecard = r.scorecard; W.validation = r.validation;
            toast(`Saved ball as ${val}`);
          } catch (err) { W.scorecard.overs[oi].balls[bi].code = orig; toastErr(err); }
        }
        renderStage1();
      };
      inp.addEventListener('keydown', ev => {
        if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
        if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
      });
      inp.addEventListener('blur', () => finish(true));
      return;
    }

    // Stage 2 controls
    if (t.closest('#collapseStudioBtn') || t.closest('#expandStudioBtn')) { W.studioCollapsed = !W.studioCollapsed; renderStage2(); return; }
    if (t.closest('#studioMoreBtn')) { e.stopPropagation(); $('#studioMoreMenu')?.classList.toggle('hidden'); return; }
    if (!t.closest('#studioMoreMenu')) $('#studioMoreMenu')?.classList.add('hidden');
    if (t.closest('#seqResetBtn')) {
      $('#studioMoreMenu')?.classList.add('hidden');
      if (W.reel) { pushUndo('Reset sequential order'); resetSequentialEntries(); W.saveReel.queue(); renderStage2(); renderStage3(); showUndoToast('Reset to 1..N match order'); }
      return;
    }
    const stripOrderBtn = t.closest('[data-strip-order]');
    if (stripOrderBtn) { W.stripOrder = stripOrderBtn.dataset.stripOrder; renderStage2(); return; }
    if (t.closest('#setOver1Btn')) { await setOver1AndResync(); return; }
    if (t.closest('#flagOverBtn')) { await flagFieldingOver(W.flagOver || 1); return; }
    if (t.closest('#pinOverBtn')) { await pinAndRealignOver(); return; }
    if (t.closest('#resyncAllBtn')) { $('#studioMoreMenu')?.classList.add('hidden'); await runSync(); return; }
    if (t.closest('#resyncFixesBtn')) {
      $('#studioMoreMenu')?.classList.add('hidden');
      const r = await api('POST', `/api/matches/${enc(W.id)}/resync-fixes`).catch(toastErr);
      if (r && r.job) { kickJobs(); watchSyncJob(r.job); }
      return;
    }
    if (t.closest('#toggleBulkBtn')) {
      $('#studioMoreMenu')?.classList.add('hidden');
      if (W.bulk.size) W.bulk.clear();
      else W.clips.slice(0, 3).forEach(c => W.bulk.add(c.index));
      drawClipStrip();
      $('#bulkBar')?.classList.toggle('hidden', !W.bulk.size);
      const bc = $('#bulkCount'); if (bc) bc.textContent = W.bulk.size;
      return;
    }

    if (t.closest('#findCelebBtn')) {
      W.celebOpen = !W.celebOpen;
      if (W.celebOpen && !W.celebs.length && W.id) {
        W.celebBusy = true; renderStage2();
        try {
          const res = await api('GET', `/api/matches/${enc(W.id)}/celebrations`);
          W.celebs = res.celebrations || [];
        } catch (err) { toastErr(err); }
        W.celebBusy = false;
      }
      renderStage2();
      return;
    }
    if (t.closest('#closeCelebBtn')) { W.celebOpen = false; renderStage2(); return; }
    const addCeleb = t.closest('[data-add-celeb]');
    if (addCeleb) {
      const ce = W.celebs[+addCeleb.dataset.addCeleb];
      if (!ce || ce.added) return;
      ce.added = true;
      const before = +(ce.dur * 0.4).toFixed(1), after = +(ce.dur * 0.6).toFixed(1);
      const added = await addManualAt(ce.t, before, after, 'CELEBRATION', W.selIndex);
      if (added) { W.selIndex = added.index; W.playheadT = added.t; renderStage2(); renderStage3(); toast(`Inserted ${ce.label}`); }
      return;
    }
    if (t.closest('#insertAllCelebsBtn')) {
      const pending = W.celebs.filter(c => !c.added);
      for (const ce of pending) {
        ce.added = true;
        await addManualAt(ce.t, +(ce.dur * 0.4).toFixed(1), +(ce.dur * 0.6).toFixed(1), 'CELEBRATION', null);
      }
      W.celebOpen = false;
      renderStage2(); renderStage3();
      toast(`Inserted ${pending.length} celebration clip${pending.length === 1 ? '' : 's'}`);
      return;
    }

    const filterBtn = t.closest('[data-filter]');
    if (filterBtn) { W.filter = filterBtn.dataset.filter; renderStage2(); return; }
    const zoomBtn = t.closest('[data-zoom]');
    if (zoomBtn) { W.zoomMode = zoomBtn.dataset.zoom; drawTimeline(); $$('[data-zoom]').forEach(b => b.setAttribute('aria-pressed', b.dataset.zoom === W.zoomMode)); return; }
    if (t.closest('#toggleScMapBtn')) { W.scMapOpen = !W.scMapOpen; renderStage2(); return; }
    const mapModeBtn = t.closest('[data-mapmode]');
    if (mapModeBtn) { W.mapMode = mapModeBtn.dataset.mapmode; renderStage2(); return; }
    const jumpBall = t.closest('[data-jump-clip]');
    if (jumpBall) { selectClip(+jumpBall.dataset.jumpClip); return; }
    const jumpTBtn = t.closest('[data-jump-t]');
    if (jumpTBtn) { jumpToTime(parseFloat(jumpTBtn.dataset.jumpT)); return; }

    const tlMk = t.closest('[data-tl-clip]');
    if (tlMk) { selectClip(+tlMk.dataset.tlClip); return; }
    const tlOvBtn = t.closest('[data-tl-ov]');
    if (tlOvBtn) { jumpToTime(parseFloat(tlOvBtn.dataset.tlOv)); return; }
    const tlBox = t.closest('#tlBox');
    if (tlBox) {
      const rect = tlBox.getBoundingClientRect();
      const [minT, maxT] = tlBounds();
      const pct = clamp((e.clientX - rect.left) / rect.width, 0, 1);
      W.playheadT = +(minT + pct * (maxT - minT)).toFixed(2);
      drawTimeline();
      drawInspector();
      syncVideoSeek(W.playheadT);
      return;
    }

    // Clip card actions
    const cact = t.closest('[data-cact]');
    if (cact) {
      e.stopPropagation();
      const id = +cact.closest('[data-cid]').dataset.cid;
      const act = cact.dataset.cact;
      if (act === 'bulk') {
        if (W.bulk.has(id)) W.bulk.delete(id); else W.bulk.add(id);
        drawClipStrip();
        $('#bulkBar')?.classList.toggle('hidden', !W.bulk.size);
        const bc = $('#bulkCount'); if (bc) bc.textContent = W.bulk.size;
      } else if (act === 'keep') toggleKeepClip(clipBy(id));
      else if (act === 'left') moveClipOrder(id, -1);
      else if (act === 'right') moveClipOrder(id, 1);
      return;
    }
    const card = t.closest('.clip-card');
    if (card) {
      if (t.closest('.cc-seq')) return;
      const id = +card.dataset.cid;
      if (e.shiftKey) {
        if (W.bulk.has(id)) W.bulk.delete(id); else W.bulk.add(id);
        drawClipStrip();
        $('#bulkBar')?.classList.toggle('hidden', !W.bulk.size);
        const bc = $('#bulkCount'); if (bc) bc.textContent = W.bulk.size;
      } else selectClip(id);
      return;
    }

    // Bulk bar
    if (t.closest('#bulkKeepBtn')) {
      pushUndo('Bulk include');
      W.bulk.forEach(idx => {
        const c = clipBy(idx); if (c) c.keep = true;
        if (W.reel && !W.reel.entries.some(x => x.index === idx)) W.reel.entries.push({ uid: uid(), index: idx });
      });
      W.bulk.clear(); W.saveClips.queue(); W.saveReel.queue(); renderStage2(); W.replanExport(); showUndoToast('Included selected in highlight reel'); return;
    }
    if (t.closest('#bulkDropBtn')) {
      pushUndo('Bulk exclude');
      W.bulk.forEach(idx => { const c = clipBy(idx); if (c) c.keep = false; });
      if (W.reel) W.reel.entries = W.reel.entries.filter(x => !W.bulk.has(x.index));
      W.bulk.clear(); W.saveClips.queue(); W.saveReel.queue(); renderStage2(); W.replanExport(); showUndoToast('Excluded selected from highlight reel'); return;
    }
    if (t.closest('#bulkHlBtn')) {
      pushUndo('Bulk export clip');
      W.bulk.forEach(idx => { const c = clipBy(idx); if (c) { c.export_clip = true; c.star = true; } });
      W.bulk.clear(); W.saveClips.queue(); renderStage2(); renderStage3(); W.replanExport(); showUndoToast('Flagged selected to export as clips'); return;
    }
    if (t.closest('#bulkEscBtn')) { W.bulk.clear(); renderStage2(); return; }

    // Inspector actions
    if (t.closest('#keepBtn')) { toggleKeepClip(curClip()); return; }
    if (t.closest('#hookBtn')) { makeHookClip(curClip()); return; }
    if (t.closest('#soloBtn')) { toggleSoloClip(curClip()); return; }
    if (t.closest('#mvEarlierBtn')) { moveClipOrder(W.selIndex, -1); return; }
    if (t.closest('#mvLaterBtn')) { moveClipOrder(W.selIndex, 1); return; }
    if (t.closest('#setContactBtn') || t.closest('#confirmSyncBtn')) { await setContactAtPlayhead(); return; }
    if (t.closest('#addClipBtn')) {
      const added = await addManualAt(W.playheadT, 1.2, 2.3, 'CLIP', W.selIndex);
      if (added) { W.selIndex = added.index; W.playheadT = added.t; renderStage2(); renderStage3(); toast('Added 3.5s clip at playhead'); }
      return;
    }
    const nudgeBtn = t.closest('[data-nudge]');
    if (nudgeBtn) {
      W.playheadT = clamp(+(W.playheadT + parseFloat(nudgeBtn.dataset.nudge)).toFixed(2), 0, dur());
      drawTimeline(); drawInspector(); syncVideoSeek(W.playheadT);
      return;
    }
    const trimBtn = t.closest('[data-trim]');
    if (trimBtn) {
      const c = curClip(); if (!c) return;
      pushUndo('Adjust trim');
      const k = trimBtn.dataset.trim, d = parseFloat(trimBtn.dataset.d);
      c[k] = clamp(+(Number(c[k]) + d).toFixed(1), 0.2, 10);
      W.saveClips.queue(); renderStage2(); renderStage3();
      return;
    }
    if (t.closest('#toggleAdvBtn')) { W.advOpen = !W.advOpen; drawInspector(); return; }
    const tbg = t.closest('[data-tbg]');
    if (tbg) {
      const ts = clipTextItems(curClip()); if (ts[0]) { pushUndo('Text style'); ts[0].bg = tbg.dataset.tbg; W.saveReel.queue(); drawInspector(); refreshVideoStage(); }
      return;
    }
    const ty = t.closest('[data-ty]');
    if (ty) {
      const ts = clipTextItems(curClip()); if (ts[0]) { pushUndo('Text position'); ts[0].y = Number(ty.dataset.ty); W.saveReel.queue(); drawInspector(); refreshVideoStage(); }
      return;
    }
    if (t.closest('#applyTextAllBtn')) {
      const src = clipTextItems(curClip())[0]; if (!src || !W.reel) return;
      pushUndo('Apply style to all');
      W.reel.entries.forEach(e => {
        const arr = W.reel.texts[String(e.index)] || [];
        if (arr[0]) { arr[0].bg = src.bg; arr[0].y = src.y; }
      });
      W.saveReel.queue(); showUndoToast('Applied text style to all clips');
      return;
    }
    if (t.closest('#nextExportBtn')) {
      W.stage = 3;
      W.exportCollapsed = false;
      renderStage2();
      await loadExportPlan();
      renderStage3();
      $('#sec-export')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }

    // Video preview controls
    if (t.closest('#playBtn')) {
      const v = $('#pv');
      if (!v) return;
      if (v.paused) {
        const c = curClip();
        if (c) {
          const start = Math.max(0, c.t - c.before), end = c.t + c.after;
          if (v.currentTime < start || v.currentTime >= end) v.currentTime = start;
        }
        v.muted = !!W.muted;
        v.play().catch(() => {});
        W.playing = true;
      } else {
        v.pause();
        W.playing = false;
      }
      const pb = $('#playBtn');
      if (pb) pb.innerHTML = ic(W.playing ? 'pause' : 'play', 'sm');
      return;
    }
    if (t.closest('#muteBtn')) {
      W.muted = !W.muted;
      const v = $('#pv');
      if (v) v.muted = W.muted;
      const mb = $('#muteBtn');
      if (mb) { mb.innerHTML = ic(W.muted ? 'mute' : 'vol', 'sm'); mb.title = W.muted ? 'Unmute video' : 'Mute video'; }
      return;
    }
    if (t.closest('#prevClipBtn')) { stepClip(-1); return; }
    if (t.closest('#nextClipBtn')) { stepClip(1); return; }
    const scrub = t.closest('#vaScrub');
    if (scrub) {
      const c = curClip(); if (!c) return;
      const r = scrub.getBoundingClientRect();
      const pct = clamp((e.clientX - r.left) / r.width, 0, 1);
      W.playheadT = +((c.t - c.before) + pct * (c.before + c.after)).toFixed(2);
      drawTimeline(); drawInspector(); syncVideoSeek(W.playheadT);
      return;
    }

    // Stage 3 controls
    if (t.closest('#toggleExportBtn')) { W.exportCollapsed = !W.exportCollapsed; renderStage3(); return; }
    if (t.closest('#exportBtn')) {
      const solo = W.expSoloOn ? W.clips.filter(c => c.keep && exportOn(c)).map(c => c.index) : [];
      const reels = W.expReelOn && W.reel ? [W.reel.rtype] : [];
      try {
        const j = await api('POST', `/api/matches/${enc(W.id)}/export`, { reels, clips: solo });
        kickJobs(); watchExportJob(j);
      } catch (err) { toastErr(err); }
      return;
    }
    if (t.closest('#cancelExpBtn') && W.expJob) { await api('POST', `/api/jobs/${W.expJob.id}/cancel`).catch(() => {}); return; }
    if (t.closest('#openFolderBtn')) {
      try {
        const r = await api('POST', `/api/matches/${enc(W.id)}/open-folder`);
        if (!(shell.status && shell.status.desktop)) toast('Exports folder: ' + r.path, { ms: 7000 });
      } catch (err) { toastErr(err); }
      return;
    }
    const platBtn = t.closest('[data-plat]');
    if (platBtn) { W.plat = platBtn.dataset.plat; renderStage3(); return; }
    const capFileBtn = t.closest('[data-cap-file]');
    if (capFileBtn) { W.capFile = capFileBtn.dataset.capFile; renderStage3(); return; }
    if (t.closest('#genCapAllBtn') || t.closest('#genCapBtn')) {
      const files = (W.desc && W.desc.files) || [];
      if (!files.length) return;
      const curPrompt = ($('#capPromptInp')?.value || '').trim();
      if (W.capFile) W.capPrompts[W.capFile] = curPrompt;
      const targetFiles = t.closest('#genCapAllBtn') ? files : files.filter(f => f.name === (W.capFile || files[0].name));
      if (!targetFiles.length) return;
      W.descBusy = true; renderStage3();
      try {
        const j = await api('POST', `/api/matches/${enc(W.id)}/describe`, {
          files: targetFiles.map(f => ({
            name: f.name,
            kind: f.kind,
            index: f.index,
            rtype: f.rtype || null,
            prompt: (W.capPrompts[f.name] ?? (f.saved && f.saved.prompt) ?? f.draft ?? '').trim(),
          })),
        });
        kickJobs();
        if (W.stops.desc) W.stops.desc();
        W.stops.desc = follow(j.id, async x => {
          if (isActive(x)) return;
          W.stops.desc = null; W.descBusy = false; kickJobs();
          W.desc = await api('GET', `/api/matches/${enc(W.id)}/describe`).catch(() => W.desc);
          renderStage3();
          if (x.status === 'done') toast(`Captions written for ${targetFiles.length} file${targetFiles.length === 1 ? '' : 's'}`);
          else if (x.status === 'failed') toastErr(new Error(x.error || 'Caption generation failed'));
        });
      } catch (err) { W.descBusy = false; renderStage3(); toastErr(err); }
      return;
    }
    if (t.closest('#copyOneBtn') || t.closest('#copyBothBtn') || t.closest('#copyAllCapBtn')) {
      const files = (W.desc && W.desc.files) || [];
      const curFile = files.find(f => f.name === W.capFile) || files[0];
      let text = '';
      if (t.closest('#copyAllCapBtn')) {
        text = files.filter(f => f.saved && f.saved.text).map(f => {
          const s = f.saved.text;
          return `=== ${capFileLabel(f)} (${f.name}) ===\nMeta\n${s.meta || ''}\n\nTikTok\n${s.tiktok || ''}`;
        }).join('\n\n');
      } else {
        const s = curFile && curFile.saved && curFile.saved.text;
        if (!s) return;
        text = t.closest('#copyBothBtn') ? `Meta\n${s.meta || ''}\n\nTikTok\n${s.tiktok || ''}` : (s[W.plat] || '');
      }
      if (!text) return;
      try { await navigator.clipboard.writeText(text); toast('Copied'); } catch (err) { toastErr(new Error('Clipboard copy blocked')); }
    }
  });
}

function stepClip(dir) {
  const list = orderedClips();
  if (!list.length) return;
  const i = list.findIndex(c => c.index === W.selIndex);
  const next = list[(Math.max(0, i) + dir + list.length) % list.length];
  selectClip(next.index);
}

function onKey(e) {
  if (e.key === 'Escape') {
    if (W.bulk.size) { W.bulk.clear(); renderStage2(); }
    if (W.celebOpen) { W.celebOpen = false; renderStage2(); }
    if (W.sheetOpen) { W.sheetOpen = false; renderStage1(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undoWithToast(); return; }
  if (!W.clips.length) return;
  const k = e.key.toLowerCase();
  if (e.code === 'Space') { e.preventDefault(); $('#playBtn')?.click(); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); stepClip(-1); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stepClip(1); }
  else if (e.key === '[') { W.playheadT = clamp(+(W.playheadT - (e.shiftKey ? 1 : FRAME)).toFixed(2), 0, dur()); drawTimeline(); drawInspector(); syncVideoSeek(W.playheadT); }
  else if (e.key === ']') { W.playheadT = clamp(+(W.playheadT + (e.shiftKey ? 1 : FRAME)).toFixed(2), 0, dur()); drawTimeline(); drawInspector(); syncVideoSeek(W.playheadT); }
  else if (k === 'p') { setContactAtPlayhead(); }
  else if (k === 'a') { $('#addClipBtn')?.click(); }
  else if (k === 'k') { toggleKeepClip(curClip()); }
  else if (k === 'h') { makeHookClip(curClip()); }
  else if (k === 's') { toggleSoloClip(curClip()); }
  else if (e.key === 'Enter' && needsCheck(curClip())) { setContactAtPlayhead(); }
}
