import { api, attempt, h, toast } from './dom.js';
import { showLogin, showNewPassword, showSetup } from './auth.js';
import { splitter } from './panes.js';
import { renderSide, sidePane } from './side.js';
import { renderTree, treePane } from './tree.js';
import { docPane, renderDoc } from './doc.js';
import { defaultOf, hooks, prefs, projectOf, route, setPref, state } from './state.js';

const app = document.getElementById('app');
const DOC_MIN = 420;

/* ---------- 칸 크기 ---------- */
const setWidth = (name) => (px) => { prefs[name] = px; app.style.setProperty(`--${name}`, `${px}px`); };
const column = (name, label, limits) => splitter({
  label, limits, get: () => prefs[name], set: setWidth(name), reset: () => setWidth(name)(defaultOf(name)), done: () => setPref(name, prefs[name]),
});
const sideSplit = column('side', '프로젝트 목록 너비', () => [200, 420]);
const treeSplit = column('tree', '이력 목록 너비', () => [240, Math.min(720, innerWidth - DOC_MIN - (prefs.sideHidden ? 0 : prefs.side))]);

function applyView() {
  const { projectId, page, kind } = route();
  app.dataset.view = kind ? 'doc' : projectId ? 'tree' : page ? 'page' : 'home';
  app.toggleAttribute('data-side-hidden', prefs.sideHidden);
}

/* ---------- 데이터 ---------- */
let historyFor = null;
async function loadHistory() {
  const { projectId } = route();
  historyFor = projectId;
  const history = projectOf(projectId) ? await api('GET', `/projects/${projectId}/history`) : null;
  if (historyFor === projectId) state.history = history;
}

async function reload() {
  const [tree, recent] = await Promise.all([api('GET', '/tree'), api('GET', '/recent')]);
  Object.assign(state, tree, { recent: recent.changes });
  await loadHistory();
  renderSide();
  renderTree();
  // 보고 있던 문서는 그대로 두고, 목록을 보여주는 화면만 새로 그린다.
  if (!route().kind && !route().page) await renderDoc();
}

async function onRoute() {
  if (!state.user) return;
  applyView();
  if (route().projectId !== historyFor) {
    state.treeFilter = '';
    state.history = null;
    renderTree();
    await attempt(loadHistory)();
  }
  renderSide();
  renderTree();
  await renderDoc();
}

async function start() {
  state.user = null;
  let session;
  try {
    session = await api('GET', '/session');
  } catch (error) {
    app.className = '';
    app.replaceChildren(h('p', { class: 'empty' }, error.message));
    return;
  }
  if (session.setup) { showSetup(app, session.canSetup, start); return; }
  if (!session.user) { showLogin(app, start); return; }
  if (session.user.mustChange) { showNewPassword(app, start); return; }
  state.user = session.user;
  app.className = 'shell';
  app.replaceChildren(sidePane, sideSplit, treePane, treeSplit, docPane);
  setWidth('side')(prefs.side);
  setWidth('tree')(prefs.tree);
  historyFor = null;
  applyView();
  await attempt(async () => { await reload(); await onRoute(); })();
}

Object.assign(hooks, {
  start, reload, redraw: renderDoc,
  layout(change) {
    for (const [name, value] of Object.entries(change)) setPref(name, value);
    applyView();
    renderSide();
    renderTree();
    if (!route().projectId && !route().page) renderDoc();
  },
  signOut: attempt(async () => { await api('POST', '/logout'); await start(); }),
});

window.addEventListener('hashchange', onRoute);
// 다른 사람이 등록한 이력이 보이도록, 화면으로 돌아올 때 목록을 새로 받는다.
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.user || document.querySelector('dialog[open]')) return;
  reload().catch((error) => { if (error.status === 401) start(); else toast(error.message); });
});
start();
