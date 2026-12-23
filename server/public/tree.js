import { day, h, icon, iconButton, segment, skeleton } from './dom.js';
import { projectDialog } from './dialogs.js';
import { openSideButton } from './side.js';
import { canEdit, isClosed, KINDS, memberNames, prefs, projectOf, route, setClosed, setPref, state } from './state.js';

const el = h('section', { class: 'tree', 'aria-label': '이력' });
export const treePane = el;

export const kindTag = (kind) => h('span', { class: `kind ${kind}` }, KINDS[kind]);
// 처리가 끝난 차이는 눈에 덜 띄게 둔다.
export const mismatchTag = (c) => c.mismatches > 0 && (!c.review || c.review === 'open'
  ? h('span', { class: 'status mismatch' }, '명세 불일치') : h('span', { class: 'status match' }, '처리 완료'));

function historyNodes() {
  const { projectId, kind, value } = route();
  const { features, versions, changes } = state.history;
  const featureOf = new Map(features.map((f) => [f.code, f]));
  const versionOf = new Map(versions.map((v) => [v.id, v]));
  const word = state.treeFilter.trim().toLowerCase();
  const shown = changes.filter((c) => {
    const f = featureOf.get(c.feature);
    return !word || `${c.title} ${f.name} ${f.group} ${f.code} ${versionOf.get(c.versionId).name} ${c.author}`.toLowerCase().includes(word);
  });
  const base = `#/p/${projectId}`;
  const keys = [];

  const leaf = (c, context) => h('li', {}, h('a', { class: 'row leaf', href: `${base}/c/${c.id}`, 'aria-current': kind === 'c' && Number(value) === c.id && 'page' },
    h('span', { class: 'label' }, c.title,
      h('span', { class: 'meta' }, kindTag(c.kind), mismatchTag(c), [...new Set([context, day(c.createdAt), c.author])].map((t) => h('span', {}, t))))));
  const branch = (key, name, label, count, children, href, current) => {
    keys.push(key);
    const open = !!word || !isClosed(key);
    const flip = () => { setClosed([key], open); renderList(); };
    const inside = [name && icon(name), h('span', { class: 'label' }, label), count > 0 && h('span', { class: 'count' }, String(count))];
    return h('li', {}, h('div', { class: 'branch' },
      h('button', { type: 'button', class: 'twist', 'aria-expanded': String(open), 'aria-label': `${label} ${open ? '접기' : '펼치기'}`, onclick: flip }, icon('chevron')),
      href ? h('a', { class: 'row', href, 'aria-current': current && 'page' }, inside) : h('button', { type: 'button', class: 'row group', onclick: flip }, inside)),
    open && children.length > 0 && h('ul', {}, children));
  };

  let nodes;
  if (prefs.mode === 'feature') {
    const listed = features.filter((f) => shown.some((c) => c.feature === f.code)
      || (!f.removed && (!word || `${f.name} ${f.group} ${f.code}`.toLowerCase().includes(word))));
    nodes = [...Map.groupBy(listed, (f) => f.group)].map(([group, list]) => {
      const own = list.map((f) => [f, shown.filter((c) => c.feature === f.code)]);
      return branch(`g${projectId}:${group}`, null, group, own.reduce((n, [, cs]) => n + cs.length, 0), own.map(([f, cs]) => branch(
        `f${projectId}:${f.code}`, null, f.removed ? `${f.name} (삭제됨)` : f.name, cs.length, cs.map((c) => leaf(c, versionOf.get(c.versionId).name)),
        `${base}/f/${f.code}`, kind === 'f' && value === f.code)));
    });
  } else {
    const specs = state.history.specs.filter((s) => !word || `기능 명세서 ${s.rev}판 ${s.note} ${s.author}`.toLowerCase().includes(word));
    const shownRev = kind === 'spec' && (Number(value) || state.history.specRev);
    const specNode = specs.length > 0 && branch(`s${projectId}`, null, '기능 명세서', specs.length, specs.map((s) => h('li', {},
      h('a', { class: 'row leaf', href: `${base}/spec/${s.rev}`, 'aria-current': shownRev === s.rev && 'page' }, h('span', { class: 'label' }, `${s.rev}판`,
        h('span', { class: 'meta' }, [s.note, day(s.createdAt), s.author].filter(Boolean).map((t) => h('span', {}, t))))))));
    nodes = versions.map((v) => [v, shown.filter((c) => c.versionId === v.id)]).filter(([v, cs]) => cs.length || !word || v.name.toLowerCase().includes(word))
      .map(([v, cs]) => branch(`v${v.id}`, null, v.name, cs.length, cs.map((c) => leaf(c, featureOf.get(c.feature).name)), `${base}/v/${v.id}`, kind === 'v' && Number(value) === v.id));
    if (specNode) nodes.unshift(specNode);
  }
  return { keys, content: nodes.length ? h('ul', { class: 'nodes' }, nodes) : h('p', { class: 'empty' }, word ? '검색 결과가 없습니다.' : '등록된 이력이 없습니다.') };
}

function renderList() {
  el.querySelector('.scroll').replaceChildren(historyNodes().content);
}

export function renderTree() {
  const { projectId, kind } = route();
  const project = projectOf(projectId);
  if (!project || !state.history) {
    el.replaceChildren(projectId && !project ? h('p', { class: 'empty' }, '프로젝트를 찾을 수 없습니다.') : skeleton());
    return;
  }
  const scroll = el.querySelector('.scroll')?.scrollTop ?? 0;
  const { keys, content } = historyNodes();
  const allClosed = keys.length > 0 && keys.every(isClosed);
  el.replaceChildren(
    h('header', {},
      h('div', { class: 'split' }, h('div', { class: 'heading' }, openSideButton(), h('a', { class: 'icon-btn back', href: '#/', 'aria-label': '프로젝트 목록' }, icon('prev')), h('h1', {}, h('a', { href: `#/p/${projectId}` }, project.name))),
        canEdit(project) && iconButton('gear', '프로젝트 설정', () => projectDialog(project))),
      h('p', { class: 'muted small' }, memberNames(project) ? `담당자: ${memberNames(project)}` : '담당자 없음'),
      h('a', { class: 'button spec-link', href: `#/p/${projectId}/spec`, 'aria-current': kind === 'spec' && 'page' }, icon('doc'), '기능 명세서',
        h('span', { class: 'muted small' }, state.history.specRev ? `${state.history.specRev}판` : '없음')),
      h('a', { class: 'button spec-link', href: `#/stats/${projectId}` }, icon('grid'), '작업 통계'),
      h('div', { class: 'split' }, segment([['feature', '기능별'], ['version', '버전별']], prefs.mode, (v) => { setPref('mode', v); renderTree(); }),
        keys.length > 0 && iconButton(allClosed ? 'unfold' : 'fold', allClosed ? '모두 펼치기' : '모두 접기', () => { setClosed(keys, !allClosed); renderTree(); })),
      h('label', { class: 'search' }, icon('search'), h('input', { type: 'search', placeholder: '이력 검색', 'aria-label': '이력 검색', value: state.treeFilter,
        oninput: (e) => { state.treeFilter = e.target.value; renderList(); } }))),
    h('div', { class: 'scroll' }, content));
  el.querySelector('.scroll').scrollTop = scroll;
}
