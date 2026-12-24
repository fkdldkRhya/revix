import { api, attempt, confirmDialog, copy, day, h, icon, iconButton, openDialog, segment, skeleton, toast } from './dom.js';
import { aiPage } from './ai.js';
import { installDialog, newProjectDialog, usersDialog } from './dialogs.js';
import { activityPage, backupPage, feedback, memberSection, mismatchPage, searchPage, specDiff, statusPage } from './manage.js';
import { splitter } from './panes.js';
import { changeList, meta, page, screenshot, sheet } from './parts.js';
import { reportPage, reportsPage } from './reports.js';
import { openSideButton } from './side.js';
import { statsPage } from './stats.js';
import { kindTag } from './tree.js';
import { defaultOf, go, hooks, KINDS, memberNames, prefs, projectOf, route, RULE_KINDS, setPref, SOURCES, state, STATUS } from './state.js';

const el = h('main', { class: 'doc', tabindex: '-1' });
export const docPane = el;

/* ---------- 변경 문서 ---------- */
// 크게 보기. 두 화면이 다 있으면 나란히 놓거나, 겹쳐 놓고 손잡이를 밀어 비교한다.
function openViewer(c, start) {
  const both = c.before.image && c.after.image;
  const body = h('div', { class: 'viewer' });
  const overlay = () => {
    const box = h('div', { class: 'overlay' }, h('img', { src: `/api/images/${c.after.image}`, alt: '변경 후 화면' }),
      h('div', { class: 'overlay-top' }, h('img', { src: `/api/images/${c.before.image}`, alt: '변경 전 화면' })), h('div', { class: 'overlay-line' }));
    const range = h('input', { type: 'range', min: 0, max: 100, step: 0.5, value: 50, 'aria-label': '전후 비교 위치', oninput: () => box.style.setProperty('--at', `${range.value}%`) });
    box.append(range);
    return [h('div', { class: 'split small muted' }, h('span', {}, '왼쪽: 변경 전'), h('span', {}, '경계선을 좌우로 움직여 비교하세요'), h('span', {}, '오른쪽: 변경 후')), box];
  };
  const show = (mode) => body.replaceChildren(
    both ? segment([['side', '나란히 보기'], ['overlay', '겹쳐서 비교'], ['before', '변경 전'], ['after', '변경 후']], mode, show) : '',
    ...(mode === 'overlay' ? overlay() : [h('div', { class: mode === 'side' ? 'viewer-pair' : '' },
      (mode === 'side' ? ['before', 'after'] : [mode]).map((which) => h('figure', {}, h('figcaption', {}, which === 'before' ? '변경 전' : '변경 후'), h('div', { class: 'desk' }, screenshot(c, which, { onMark: () => {} })))))]));
  show(both ? 'side' : start);
  openDialog(c.title, body, { size: 'full' });
}

const NO_SHOT = { none: '화면 없는 기능', same: '화면 동일 (동작만 변경)', absent: '해당 시점에 화면 없음', blocked: '화면 캡처 불가' };
function compare(c, select) {
  const frame = (which, label, absent) => {
    const side = c[which];
    return h('section', { class: `frame ${which}` },
      h('header', {}, h('h3', {}, label), side.image && iconButton('expand', `${label} 크게 보기`, () => openViewer(c, which))),
      side.image && h('div', { class: 'desk shot-view' }, screenshot(c, which, { onMark: select, onOpen: () => openViewer(c, which) })),
      side.noShot && h('p', { class: 'no-shot' }, h('strong', {}, NO_SHOT[side.noShot]), side.noShotWhy && `: ${side.noShotWhy}`),
      side.note && h('p', { class: 'note' }, side.note),
      !side.image && !side.note && h('p', { class: 'absent' }, absent));
  };
  const box = h('div', { class: 'compare' });
  const setCut = (value) => { prefs.cut = value; box.style.setProperty('--cut', value); };
  const setHeight = (value) => {
    prefs.shotHeight = value;
    if (value) box.style.setProperty('--shot-height', `${value}px`); else box.style.removeProperty('--shot-height');
  };
  setCut(prefs.cut);
  setHeight(prefs.shotHeight);
  const width = () => box.clientWidth || 1;
  box.append(
    frame('before', '변경 전', '신규 기능으로 변경 전 화면이 없습니다.'),
    splitter({ label: '전후 화면 너비', get: () => prefs.cut * width(), set: (px) => setCut(px / width()), limits: () => [width() * 0.2, width() * 0.8],
      reset: () => setCut(defaultOf('cut')), done: () => setPref('cut', prefs.cut) }),
    frame('after', '변경 후', '삭제된 기능으로 변경 후 화면이 없습니다.'));
  const views = [...box.querySelectorAll('.shot-view')];
  // 긴 화면은 한쪽을 내리면 다른 쪽도 같은 비율로 따라 내린다.
  let leader = null;
  for (const view of views) {
    view.addEventListener('scroll', () => {
      if (leader && leader !== view) return;
      leader = view;
      for (const other of views) if (other !== view) other.scrollTop = (view.scrollTop / (view.scrollHeight - view.clientHeight || 1)) * (other.scrollHeight - other.clientHeight);
      clearTimeout(view.release);
      view.release = setTimeout(() => { leader = null; }, 80);
    });
  }
  if (!views.length) return [box];
  return [box, splitter({ label: '화면 영역 높이', axis: 'y', get: () => Math.max(...views.map((v) => v.clientHeight)), set: setHeight, limits: () => [140, 2400],
    reset: () => setHeight(null), done: () => setPref('shotHeight', prefs.shotHeight) })];
}

function changeDoc(c) {
  const root = h('article', { class: 'sheet' });
  const select = (n, from) => {
    root.querySelectorAll('[data-n]').forEach((node) => node.classList.toggle('on', node.dataset.n === String(n)));
    if (from === 'reason') {
      for (const mark of root.querySelectorAll(`.mark[data-n="${n}"]`)) {
        const view = mark.closest('.shot-view');
        view.scrollTo({ top: mark.offsetTop - view.clientHeight / 3, behavior: 'smooth' });
      }
    } else root.querySelector(`li[data-n="${n}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const order = state.history.changes.map((x) => x.id);
  const at = order.indexOf(c.id);
  const step = (id, name, label) => iconButton(name, label, () => go(`#/p/${c.projectId}/c/${id}`), { disabled: !id });
  const line = (label, text) => [h('dt', {}, label), h('dd', {}, text)];
  const remove = attempt(async () => {
    if (!await confirmDialog('이력 삭제', '이 이력을 삭제합니다. 삭제한 이력은 복구할 수 없습니다.', '삭제')) return;
    const { reopened } = await api('DELETE', `/changes/${c.id}`);
    toast(reopened ? '이력을 삭제했습니다. 해당 커밋은 /revix에서 다시 등록할 수 있습니다.' : '이력을 삭제했습니다.');
    await hooks.reload();
    go(`#/p/${c.projectId}`);
  });

  root.append(
    h('header', { class: 'doc-head' },
      h('div', { class: 'split' },
        h('p', { class: 'crumb' }, c.feature.group, icon('chevron'), h('a', { href: `#/p/${c.projectId}/f/${c.feature.code}` }, c.feature.name), h('code', {}, c.feature.code)),
        h('div', { class: 'actions no-print' }, step(order[at + 1], 'prev', '이전 이력'), step(order[at - 1], 'next', '다음 이력'),
          iconButton('link', '링크 복사', () => copy(location.href, '링크를 복사했습니다.')), iconButton('print', '인쇄', () => window.print()),
          c.canDelete && iconButton('trash', '이력 삭제', remove))),
      h('h2', {}, c.title),
      h('div', { class: 'facts' }, kindTag(c.kind), h('span', {}, '버전 ', h('a', { href: `#/p/${c.projectId}/v/${c.version.id}` }, c.version.name)),
        h('span', {}, `${day(c.createdAt)} 등록`), h('span', {}, c.author), h('span', {}, c.specRev ? h('a', { href: `#/p/${c.projectId}/spec/${c.specRev}` }, `명세서 ${c.specRev}판`) : '명세서 없음', c.specRev > 0 && ' 기준'))),
    ...compare(c, select),
    h('section', { class: 'reasons' }, h('h3', {}, '변경 상세'), h('ol', {}, c.items.map((item, i) => h('li', { 'data-n': String(i + 1), onclick: () => select(i + 1, 'reason') },
      h('span', { class: 'num' }, String(i + 1)),
      h('div', {},
        h('div', { class: 'item-head' }, h('h4', {}, item.title), h('span', { class: `status ${item.specStatus}` }, STATUS[item.specStatus])),
        h('p', { class: 'why' }, item.why),
        h('dl', {}, line('변경 내용', item.what), line('개선 효과', item.effect), item.specNote && line('명세 비교 내용', item.specNote),
          line('근거', `${SOURCES[item.source]}, ${item.sourceNote}`)),
        item.devNote && h('details', { onclick: (e) => e.stopPropagation() }, h('summary', {}, '개발 메모'), h('p', {}, item.devNote))))))),
    feedback(c),
    h('details', { class: 'trace' }, h('summary', {}, `관련 커밋 ${c.commits.length}개, 파일 ${c.files.length}개`),
      h('ul', {}, c.commits.map((k) => h('li', {}, h('code', {}, k.sha.slice(0, 7)), ` ${k.subject} (${k.author})`))),
      h('ul', { class: 'mono' }, c.files.map((f) => h('li', {}, f)))));
  return root;
}

/* ---------- 명세서, 기능, 버전, 프로젝트 ---------- */
const ofProject = (projectId, filter = () => true) => state.history.changes.filter(filter).map((c) => ({ ...c, projectId }));
const featureName = (code) => state.history.features.find((f) => f.code === code)?.name ?? code;

// 명세서는 어느 프로젝트든 같은 칸으로 보여준다.
// 예시, 규칙 묶음, 화면 이름이 없는 명세서는 예전 모양 그대로 보여준다.
const featureBody = (f) => (f.example || f.names?.length || f.ruleNotes?.length ? guideBody(f) : plainBody(f));
const specShot = (f) => h('a', { class: 'spec-shot', href: `/api/images/${f.image}`, target: '_blank', rel: 'noopener', title: '새 창에서 크게 보기' },
  h('img', { src: `/api/images/${f.image}`, alt: `${f.name} 화면`, loading: 'lazy' }));
const plainBody = (f) => h('dl', { class: 'spec-form' }, h('dt', {}, '기능 설명'), h('dd', {}, f.description), h('dt', {}, '화면 위치'), h('dd', {}, f.screen || '미입력'),
  h('dt', {}, '규칙'), h('dd', {}, f.rules.length ? h('ol', {}, f.rules.map((r) => h('li', {}, r))) : '미입력'),
  // 사진이 없는 기능은 자리를 남기지 않는다.
  f.image && [h('dt', {}, '화면 이미지'), h('dd', {}, specShot(f))]);

// 처음 보는 사람이 위에서부터 읽어 내려가게 짠다: 무엇인지, 예시, 핵심 규칙, 화면. 나머지는 접어 둔다.
function guideBody(f) {
  const noteOf = (rule) => f.ruleNotes.find((n) => n.rule === rule);
  const rulesOf = (kind) => f.rules.filter((rule) => (noteOf(rule)?.kind ?? 'core') === kind);
  const list = (rules) => h('ul', { class: 'rules' }, rules.map((rule) => h('li', {}, rule, noteOf(rule)?.example && h('small', {}, `예: ${noteOf(rule).example}`))));
  const fold = (title, body) => h('details', {}, h('summary', {}, title), body);
  const core = rulesOf('core');
  return h('div', { class: 'guide-spec' }, h('p', { class: 'muted' }, f.screen), h('p', { class: 'lead' }, f.description),
    f.example && exampleBox(f.example),
    core.length > 0 && h('div', {}, h('h5', {}, RULE_KINDS.core), list(core)),
    f.image && specShot(f),
    h('div', { class: 'folds' }, Object.keys(RULE_KINDS).filter((kind) => kind !== 'core' && rulesOf(kind).length).map((kind) => fold(RULE_KINDS[kind], list(rulesOf(kind)))),
      f.names.length > 0 && fold('화면에 적힌 이름 찾기', h('table', {}, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, '이 글에서 쓰는 말'), h('th', { scope: 'col' }, '화면에 적힌 이름'))),
        h('tbody', {}, f.names.map((n) => h('tr', {}, h('td', {}, n.plain), h('td', {}, n.label))))))));
}

// 앞의 값을 누르면 결과가 어떻게 달라지는지 보여준다.
function exampleBox(e) {
  const result = h('div', { class: 'example-values' });
  const note = h('p', {});
  const buttons = e.cases.map((one) => h('button', { type: 'button', onclick: () => pick(one) }, one.value));
  function pick(one) {
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(e.cases[i] === one)));
    const all = e.choices.length ? e.choices : one.result;
    result.replaceChildren(...(all.length ? all.map((v) => (one.result.includes(v) ? h('span', {}, v) : h('s', {}, v))) : [h('span', { class: 'muted' }, '없음')]));
    note.textContent = one.note;
  }
  pick(e.cases[0]);
  return h('div', { class: 'example' }, h('h5', {}, '예시로 보기'), h('p', { class: 'muted no-print' }, `${e.input}에서 값을 눌러 보세요.`),
    h('div', { class: 'example-cols' }, h('div', { role: 'group', 'aria-label': e.input }, h('strong', {}, e.input), h('div', { class: 'example-values' }, buttons)),
      h('div', { 'aria-live': 'polite' }, h('strong', {}, e.output), result)), h('div', { 'aria-live': 'polite' }, note));
}
// 접어 둔 규칙도 종이에는 나와야 한다.
let unfolded = [];
addEventListener('beforeprint', () => { unfolded = [...document.querySelectorAll('.guide-spec details:not([open])')]; unfolded.forEach((d) => { d.open = true; }); });
addEventListener('afterprint', () => { unfolded.forEach((d) => { d.open = false; }); unfolded = []; });

function specDoc(spec) {
  if (!spec.rev) return h('div', { class: 'empty' }, h('h2', {}, '등록된 기능 명세서가 없습니다'), h('p', {}, '프로젝트 폴더의 Claude Code에서 /revix를 실행하면 기능 명세서 초안을 생성해 등록합니다.'));
  const { specs } = state.history;
  const base = `#/p/${spec.project.id}/spec`;
  const latest = specs[0]?.rev ?? spec.rev;
  const pick = specs.length > 1 && h('select', { 'aria-label': '명세서 판 선택', onchange: () => go(`${base}/${pick.value}`) },
    specs.map((s) => h('option', { value: String(s.rev), selected: s.rev === spec.rev }, `${s.rev}판 (${day(s.createdAt)})${s.rev === latest ? ' 최신' : ''}`)));
  return sheet(`${spec.project.name} 기능 명세서`, { facts: [`${spec.rev}판`, day(spec.createdAt), spec.author, spec.note], actions: [pick,
    spec.rev > 1 && h('a', { class: 'button', href: `#/p/${spec.project.id}/diff/${spec.rev - 1}-${spec.rev}` }, '이전 판과 비교'), iconButton('print', '인쇄', () => window.print())] },
    spec.rev < latest && h('p', { class: 'old-spec' }, `이전 판입니다. 현재 최신 명세서는 ${latest}판입니다. `, h('a', { href: base }, '최신 명세서 보기')),
    [...Map.groupBy(spec.features, (f) => f.group)].map(([group, list]) => h('section', { class: 'spec-group' }, h('h3', {}, group),
      list.map((f) => h('div', { class: 'spec-item' }, h('h4', {}, h('a', { href: `#/p/${spec.project.id}/f/${f.code}` }, f.name), h('code', {}, f.code)), featureBody(f))))));
}

// 기능을 누르는 사람은 무엇이 바뀌었는지를 보러 온다. 이력을 위에 두되, 많으면 명세가 밀려나지 않게 최근 것만 펼친다.
const RECENT = 5;
function featureDoc(projectId, { feature: f }) {
  const changes = ofProject(projectId, (c) => c.feature === f.code);
  const list = h('div', {});
  const draw = (all) => list.replaceChildren(...[changeList(all ? changes : changes.slice(0, RECENT), (c) => c.author)].flat(),
    ...(!all && changes.length > RECENT ? [h('button', { type: 'button', class: 'more', onclick: () => draw(true) }, `이전 이력 ${changes.length - RECENT}건 더 보기`)] : []));
  draw(false);
  return page(f.name, [f.group, f.code, f.removed && '삭제된 기능'],
    h('section', {}, h('h3', { class: 'big' }, `변경 이력 ${changes.length}건`), list),
    h('section', {}, h('h3', { class: 'big' }, '기능 명세'), featureBody(f)));
}

const versionDoc = (v) => page(`버전 ${v.name}`, [`${day(v.createdAt)} 최초 등록`],
  h('section', {}, changeList(ofProject(v.projectId, (c) => c.versionId === v.id), (c) => [featureName(c.feature), c.author])),
  v.submissions.map((s) => h('section', {}, h('h3', { class: 'big' }, `${s.author} 등록 기록`),
    meta(s.branch || '브랜치 정보 없음', `커밋 ${s.commits.length}개`, s.working.length > 0 && `커밋 전 파일 ${s.working.length}개 포함`),
    h('ul', {}, s.commits.map((k) => h('li', {}, h('code', {}, k.sha.slice(0, 7)), ` ${k.subject}`))),
    s.excluded.length > 0 && h('details', {}, h('summary', {}, `이력 제외 파일 ${s.excluded.reduce((n, e) => n + e.files.length, 0)}개`),
      s.excluded.map((e) => h('div', {}, h('p', {}, e.reason), h('ul', { class: 'mono' }, e.files.map((f) => h('li', {}, f)))))))));

// 저장소 주소는 'github.com/팀/이름' 꼴로 저장된다. 내 컴퓨터의 폴더처럼 웹 주소가 아닌 것은 글자로만 보여준다.
const repoLink = (remote) => (/^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S+$/.test(remote)
  ? h('a', { href: `https://${remote}`, target: '_blank', rel: 'noopener noreferrer', title: '새 창에서 열기' }, remote) : remote);

const projectDoc = (p) => page(p.name, [memberNames(p) ? `담당자: ${memberNames(p)}` : '담당자 없음', p.specRev ? `명세서 ${p.specRev}판` : '명세서 없음', `이력 ${p.changeCount}건`],
  p.description && h('p', {}, p.description),
  memberSection(p),
  p.remotes.length > 0 && h('ul', { class: 'mono muted remotes', 'aria-label': 'Git 저장소' }, p.remotes.map((r) => h('li', {}, repoLink(r)))),
  p.changeCount ? h('section', {}, changeList(ofProject(p.id).slice(0, 50), (c) => [featureName(c.feature), c.author]))
    : h('div', { class: 'guide' }, h('p', {}, '이 프로젝트 폴더의 Claude Code에서 ', h('code', {}, '/revix'), '를 실행하면 변경 이력이 이곳에 등록됩니다.'), h('button', { type: 'button', onclick: installDialog }, '설치 방법 보기')));

/* ---------- 첫 화면 ---------- */
function homeDoc() {
  const isAdmin = state.user.role === 'admin';
  const top = (title, extra) => h('header', { class: 'doc-head' }, h('div', { class: 'split' }, h('div', { class: 'heading' }, openSideButton(), h('h2', {}, title)), extra));
  if (!state.projects.length) {
    const steps = [
      isAdmin && ['직원 계정 생성', '이름, 아이디, 임시 비밀번호를 설정해 직원에게 전달합니다.', '사용자 관리', usersDialog],
      ['개발자 PC에 스킬 설치', '설치 명령을 실행하고 본인 계정으로 로그인합니다.', '설치 방법 보기', installDialog],
      ['첫 이력 등록', '프로젝트 폴더의 Claude Code에서 /revix를 실행하세요. 이 화면에서 프로젝트를 먼저 생성해 둘 수도 있습니다.', '프로젝트 만들기', () => newProjectDialog(null)],
    ].filter(Boolean);
    return h('article', { class: 'sheet narrow' }, top(`${state.user.name}님, 시작해 볼까요?`),
      h('ol', { class: 'steps' }, steps.map(([title, text, action, run]) => h('li', {}, h('div', {}, h('h4', {}, title), h('p', { class: 'muted' }, text)), h('button', { type: 'button', onclick: run }, action)))));
  }
  const mine = new Set(state.projects.filter((p) => p.memberIds.includes(state.user.id)).map((p) => p.id));
  const shown = state.recent.filter((c) => !prefs.mine || mine.has(c.projectId));
  return h('article', { class: 'sheet narrow' }, top('최근 이력', segment([[false, '전체'], [true, '내 담당']], prefs.mine, (v) => { setPref('mine', v); hooks.layout({}); })),
    changeList(shown, (c) => [c.project, c.feature, c.author]));
}

const PAGES = { status: statusPage, stats: statsPage, mismatch: mismatchPage, search: searchPage, activity: activityPage, backup: backupPage, ai: aiPage, reports: (id) => (id ? reportPage(id) : reportsPage()) };
let ticket = 0;
export async function renderDoc() {
  const { projectId, page: name, kind, value } = route();
  const mine = ++ticket;
  let content;
  // 금방 오는 답에는 깜빡이지 않도록, 조금 늦어질 때만 자리 표시를 보여준다.
  const wait = setTimeout(() => { if (mine === ticket) el.replaceChildren(skeleton()); }, 250);
  try {
    const project = projectOf(projectId);
    if (name) content = await (PAGES[name] ?? homeDoc)(value);
    else if (!projectId) content = homeDoc();
    else if (!project || !state.history) content = h('p', { class: 'empty' }, '프로젝트를 찾을 수 없습니다.');
    else if (kind === 'c') content = changeDoc(await api('GET', `/changes/${Number(value)}`));
    else if (kind === 'f') content = featureDoc(projectId, await api('GET', `/projects/${projectId}/features/${encodeURIComponent(value)}`));
    else if (kind === 'v') content = versionDoc(await api('GET', `/versions/${Number(value)}`));
    else if (kind === 'diff') content = await specDiff(project, value);
    else if (kind === 'spec') content = specDoc(await api('GET', `/projects/${projectId}/spec${value ? `/${Number(value)}` : ''}`));
    else content = projectDoc(project);
  } catch (error) {
    if (error.status === 401) { hooks.start(); return; }
    content = h('div', { class: 'empty' }, h('p', {}, error.message), h('button', { type: 'button', onclick: renderDoc }, '다시 불러오기'));
  } finally {
    clearTimeout(wait);
  }
  // 빠르게 여러 개를 누르면 먼저 보낸 요청이 늦게 올 수 있다. 마지막 선택만 그린다.
  if (mine !== ticket) return;
  const [href, label] = name === 'stats' && value ? ['#/stats', '작업 통계'] : kind === 'diff' ? [`#/p/${projectId}/spec`, '기능 명세서'] : kind ? [`#/p/${projectId}`, '이력 목록'] : ['#/', '프로젝트 목록'];
  el.replaceChildren(projectId || name ? h('a', { class: kind || href === '#/stats' ? 'back text' : 'back text narrow-only', href }, icon('prev'), label) : '', content);
  el.scrollTop = 0;
}
