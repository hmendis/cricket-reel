// Cricket Reel: single-page router delegating every workflow hash to workspace.js.
import { api } from './core/api.js';
import { esc } from './core/util.js';
import { $, ic } from './ui.js';
import { bindShell, renderJobChip, renderMatchMenu, shell, topbar } from './shell.js';
import * as workspace from './workspace.js';

const ALIAS = { 'sync-progress': 'sync', look: 'export' };
let seq = 0;

export function redrawShell() {
  const tb = $('.topbar');
  if (tb) tb.outerHTML = topbar();
  renderMatchMenu();
  renderJobChip();
}

async function route() {
  const my = ++seq;
  const [rawName, ...rest] = (location.hash.slice(1) || 'home').split('/');
  const routeName = ALIAS[rawName] || rawName || 'home';
  if (shell.screen && shell.screen.unmount) { try { shell.screen.unmount(); } catch (e) { /* */ } }
  shell.screen = null;
  shell.menuOpen = false;
  shell.keysOpen = false;
  try {
    const [status] = await Promise.all([api('GET', '/api/status')]);
    if (my !== seq) return;
    shell.status = status;
    shell.match = null;
    shell.step = null;
    shell.title = '';
    const ctx = await workspace.prepare(rest.map(decodeURIComponent), routeName);
    if (my !== seq || ctx === false) return;
    $('#app').innerHTML = topbar() + '<main id="main"></main>';
    document.title = shell.match ? `${shell.match.name} · Cricket Reel` : 'Cricket Reel';
    renderMatchMenu();
    renderJobChip();
    shell.screen = (await workspace.mount($('#main'), ctx)) || {};
  } catch (e) {
    if (my !== seq) return;
    $('#app').innerHTML = topbar() + `<main id="main"><div class="note bad">${ic('alert', 'sm')}<div><b>Something went wrong.</b> ${esc(e.message)} <a class="btn sm" href="#home" style="margin-left:8px">Reload</a></div></div></main>`;
  }
}

document.addEventListener('keydown', e => {
  const t = e.target instanceof Element ? e.target : document.body;
  const typing = (t.tagName === 'INPUT' && !['checkbox', 'range', 'radio'].includes(t.type)) ||
    t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
  if (typing || document.querySelector('.scrim') || shell.settingsOpen) return;
  if ((e.key === 'Enter' || e.key === ' ') && t.matches('[role="button"]')) { e.preventDefault(); t.click(); return; }
  if ((e.key === 'Enter' || e.key === ' ') && ['BUTTON', 'A', 'SUMMARY'].includes(t.tagName)) return;
  if (shell.screen && shell.screen.key) shell.screen.key(e);
});

window.addEventListener('hashchange', route);
bindShell();
route();
