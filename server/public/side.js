import { api, attempt, confirmDialog, h, icon, iconButton, logo, menu, segment } from './dom.js';
import { folderDialog, installDialog, newProjectDialog, passwordDialog, usersDialog } from './dialogs.js';
import { go, hooks, isClosed, prefs, route, setClosed, setPref, state } from './state.js';

const el = h('nav', { class: 'side', 'aria-label': '프로젝트' });
export const sidePane = el;

const move = attempt(async (event, folderId) => {
  const [, kind, id] = /^(project|folder):(\d+)$/.exec(event.dataTransfer.getData('text/plain')) ?? [];
  if (!kind || (kind === 'folder' && Number(id) === folderId)) return;
  await (kind === 'project' ? api('PATCH', `/projects/${id}`, { folderId }) : api('PATCH', `/folders/${id}`, { parentId: folderId }));
  await hooks.reload();
});
const dropTarget = (folderId) => ({
  ondragover: (e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.add('drop'); },
  ondragleave: (e) => e.currentTarget.classList.remove('drop'),
  ondrop: (e) => { e.preventDefault(); e.stopPropagation(); e.currentTarget.classList.remove('drop'); move(e, folderId); },
});
const isAdmin = () => state.user?.role === 'admin';
const dragSource = (kind, id) => (kind === 'folder' && !isAdmin() ? {} : { draggable: 'true', ondragstart: (e) => { e.stopPropagation(); e.dataTransfer.setData('text/plain', `${kind}:${id}`); } });

const folderMenu = (folder) => (e) => menu(e.currentTarget, [
  ['plus', '이 폴더에 프로젝트 추가', () => newProjectDialog(folder.id)],
  ['folderPlus', '하위 폴더 만들기', () => folderDialog(null, folder.id)],
  ...(isAdmin() ? [['gear', '폴더 수정', () => folderDialog(folder)],
    ['trash', '폴더 삭제', attempt(async () => {
      if (!await confirmDialog('폴더 삭제', `'${folder.name}' 폴더를 삭제합니다. 폴더 안의 프로젝트와 하위 폴더는 상위 단계로 이동됩니다.`, '삭제')) return;
      await api('DELETE', `/folders/${folder.id}`);
      await hooks.reload();
    })]] : []),
]);

function projectList() {
  const { projectId } = route();
  const word = state.projectFilter.trim().toLowerCase();
  const shown = state.projects.filter((p) => !p.archived && (!prefs.mine || p.memberIds.includes(state.user.id))
    && (!word || `${p.name} ${p.description}`.toLowerCase().includes(word)));

  const row = (p) => h('li', {}, h('a', { href: `#/p/${p.id}`, class: 'row', 'aria-current': p.id === projectId && 'page', title: p.description || p.name, ...dragSource('project', p.id) },
    h('span', { class: 'label' }, p.name), p.changeCount > 0 && h('span', { class: 'count' }, String(p.changeCount))));
  const branch = (key, label, name, children, extra, props = {}) => {
    const open = !!word || !isClosed(key);
    return h('li', {}, h('div', { class: 'branch', ...props },
      h('button', { type: 'button', class: 'row', 'aria-expanded': String(open), onclick: () => { setClosed([key], open); renderList(); } },
        h('span', { class: 'twist' }, icon('chevron')), icon(name), h('span', { class: 'label' }, label)), extra),
    open && h('ul', {}, children));
  };
  const folders = (parentId) => state.folders.filter((f) => f.parentId === parentId).map((f) => {
    const inner = [...folders(f.id), ...shown.filter((p) => p.folderId === f.id).map(row)];
    if (!inner.length && (word || prefs.mine)) return null;
    return branch(`d${f.id}`, f.name, 'folder', inner.length ? inner : h('li', { class: 'hint' }, '여기로 프로젝트를 끌어다 놓으세요'),
      iconButton('more', `${f.name} 폴더 메뉴`, folderMenu(f)), { ...dropTarget(f.id), ...dragSource('folder', f.id) });
  }).filter(Boolean);
  const nodes = prefs.groupBy === 'folder'
    ? [...folders(null), ...shown.filter((p) => !p.folderId).map(row)]
    : [...state.users.map((u) => [u, shown.filter((p) => p.memberIds.includes(u.id))]).filter(([, list]) => list.length)
      .map(([u, list]) => branch(`u${u.id}`, u.name, 'user', list.map(row))),
    ...(shown.some((p) => !p.memberIds.length) ? [branch('u0', '담당자 없음', 'user', shown.filter((p) => !p.memberIds.length).map(row))] : [])];
  if (nodes.length) return h('ul', { class: 'nodes' }, nodes);
  return h('p', { class: 'side-empty' }, state.projects.length ? '조건에 맞는 프로젝트가 없습니다.' : '등록된 프로젝트가 없습니다.');
}

// 검색하는 동안에는 목록만 바꾼다. 입력창까지 다시 그리면 한글 조합이 끊긴다.
function renderList() {
  el.querySelector('.scroll').replaceChildren(projectList());
}

const accountMenu = (e) => menu(e.currentTarget, [
  ['key', '비밀번호 변경', passwordDialog],
  state.user.role === 'admin' && ['user', '사용자 관리', usersDialog],
  state.user.role === 'admin' && ['clock', '활동 기록', () => go('#/activity')],
  state.user.role === 'admin' && ['folder', '백업', () => go('#/backup')],
  state.user.role === 'admin' && ['gear', 'AI 설정', () => go('#/ai')],
  ['download', '개발자 PC 스킬 설치', installDialog],
  ['out', '로그아웃', hooks.signOut],
]);

export function renderSide() {
  const scroll = el.querySelector('.scroll')?.scrollTop ?? 0;
  const { projectId, page } = route();
  el.replaceChildren(
    h('div', { class: 'side-top' }, h('a', { href: '#/', class: 'brand', 'aria-label': 'revix 첫 화면' }, logo()), iconButton('panel', '프로젝트 목록 접기', () => hooks.layout({ sideHidden: true }), { class: 'icon-btn fold' })),
    h('div', { class: 'side-tools' },
      h('div', { class: 'side-nav' }, [
        ['', 'home', '최근 이력'], ['status', 'board', '프로젝트 현황'], ['mismatch', 'diff', '명세 불일치', state.projects.reduce((n, p) => n + (p.archived ? 0 : p.openMismatches), 0)],
        ['stats', 'grid', '작업 통계'], ['reports', 'report', '보고서'], ['search', 'search', '전체 검색'],
      ].map(([to, name, label, count]) => h('a', { href: `#/${to}`, class: `row${to ? '' : ' home'}`, 'aria-current': !projectId && (page ?? '') === to && 'page' }, icon(name), h('span', { class: 'label' }, label), count > 0 && h('span', { class: 'count' }, String(count))))),
      h('label', { class: 'search' }, icon('search'), h('input', { type: 'search', placeholder: '프로젝트 검색', 'aria-label': '프로젝트 검색', value: state.projectFilter,
        oninput: (e) => { state.projectFilter = e.target.value; renderList(); } })),
      h('div', { class: 'split' },
        segment([['folder', '폴더'], ['user', '담당자']], prefs.groupBy, (v) => { setPref('groupBy', v); renderSide(); }),
        h('button', { type: 'button', class: 'chip', 'aria-pressed': String(prefs.mine), onclick: () => { setPref('mine', !prefs.mine); renderSide(); } }, '내 담당만'))),
    h('div', { class: 'side-head' }, h('span', {}, '프로젝트'),
      h('span', {}, iconButton('folderPlus', '폴더 만들기', () => folderDialog(null)), iconButton('plus', '프로젝트 만들기', () => newProjectDialog(null)))),
    h('div', { class: 'scroll', ...(prefs.groupBy === 'folder' ? dropTarget(null) : {}) }, projectList()),
    h('button', { type: 'button', class: 'account', onclick: accountMenu, 'aria-haspopup': 'menu' },
      h('span', { class: 'avatar', 'aria-hidden': 'true' }, state.user.name.slice(0, 1)),
      h('span', { class: 'label' }, state.user.name, h('small', {}, state.user.role === 'admin' ? '관리자' : state.user.loginId)), icon('more')));
  el.querySelector('.scroll').scrollTop = scroll;
}

export const openSideButton = () => prefs.sideHidden && iconButton('panel', '프로젝트 목록 펼치기', () => hooks.layout({ sideHidden: false }), { class: 'icon-btn unfold' });
