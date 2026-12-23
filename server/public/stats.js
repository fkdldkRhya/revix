import { api, attempt, confirmDialog, h, iconButton, segment, toast } from './dom.js';
import { field, footer, formDialog } from './dialogs.js';
import { live, mineOnly, mineSwitch } from './manage.js';
import { meta, sheet } from './parts.js';
import { go, projectOf, state } from './state.js';

/* ---------- 날짜 ---------- */
// 서버와 주고받는 날짜는 '2026-12-23' 꼴의 글자다. 시간대에 밀리지 않도록 UTC로만 계산한다.
const at = (date) => new Date(`${date}T00:00:00Z`);
const plus = (date, n) => new Date(at(date).getTime() + n * 86400000).toISOString().slice(0, 10);
const weekday = (date) => at(date).getUTCDay();
const dotted = (date) => date.replaceAll('-', '.');
const withDay = (date) => `${dotted(date)} (${'일월화수목금토'[weekday(date)]})`;
const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text ?? '') && !Number.isNaN(at(text).getTime()) && at(text).toISOString().startsWith(text);
const num = (n) => n.toLocaleString('ko-KR');

/* ---------- 잔디 ---------- */
const STEPS = [1, 3, 6, 10]; // 이 개수부터 한 단계씩 짙어진다
const levelOf = (n) => STEPS.filter((step) => n >= step).length;
const svg = (tag, props, ...children) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(props)) if (value !== undefined && value !== false) el.setAttribute(name, value);
  el.append(...children.flat().filter(Boolean));
  return el;
};

// 한 칸이 하루, 한 줄이 한 주다. 칸마다 읽을 수 있는 이름이 있고, 방향키로 옮겨 다니다 Enter로 고른다.
function grass({ from, to, days }, { label, pick, range, big = false }) {
  const CELL = big ? 13 : 11;
  const STEP = CELL + 3;
  const LEFT = 24;
  const TOP = 20;
  const x = (i) => LEFT + Math.floor(i / 7) * STEP;
  const y = (i) => TOP + (i % 7) * STEP;
  const dates = [];
  for (let date = from; date <= to; date = plus(date, 1)) dates.push(date);
  const cells = dates.map((date, i) => {
    const text = `${dotted(date)} 커밋 ${num(days[date] ?? 0)}개`;
    return svg('rect', { x: x(i), y: y(i), width: CELL, height: CELL, class: `g${levelOf(days[date] ?? 0)}`, role: 'gridcell', tabindex: '-1', 'aria-label': text, 'data-i': i, 'aria-selected': range ? String(date >= range[0] && date <= range[1]) : undefined },
      svg('title', {}, text));
  });
  const months = dates.flatMap((date, i) => (date.endsWith('-01') && x(i) < x(dates.length - 1) - STEP ? [svg('text', { x: x(i), y: 12 }, `${Number(date.slice(5, 7))}월`)] : []));
  const picked = range ? dates.flatMap((date, i) => (date >= range[0] && date <= range[1] ? [svg('rect', { x: x(i) - 1.5, y: y(i) - 1.5, width: CELL + 3, height: CELL + 3, class: 'picked' })] : [])) : [];
  const last = cells.length - 1;
  const start = range ? Math.max(0, Math.min(last, dates.indexOf(range[1]))) : last;
  cells[start].setAttribute('tabindex', '0');
  const width = x(last) + CELL + 3;
  const height = TOP + 7 * STEP;
  const board = svg('svg', { class: 'grass', width, height, viewBox: `0 0 ${width} ${height}`, role: 'grid', 'aria-label': label },
    svg('g', { 'aria-hidden': 'true' }, ['월', '수', '금'].map((t, i) => svg('text', { x: 0, y: TOP + (i * 2 + 1) * STEP + CELL - 2 }, t)), months, picked), svg('g', { role: 'row' }, cells));
  board.addEventListener('click', (e) => { const i = e.target.dataset?.i; if (i !== undefined) pick(dates[i]); });
  board.addEventListener('keydown', (e) => {
    const i = Number(e.target.dataset?.i);
    if (!Number.isInteger(i)) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(dates[i], true); return; }
    const move = { ArrowLeft: i - 7, ArrowRight: i + 7, ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: last }[e.key];
    if (move === undefined) return;
    e.preventDefault();
    if (move < 0 || move > last) return;
    e.target.setAttribute('tabindex', '-1');
    cells[move].setAttribute('tabindex', '0');
    cells[move].focus();
  });
  const box = h('div', { class: 'grass-box' }, board);
  // 좁은 화면에서는 이 칸 안에서만 가로로 움직인다. 처음에는 최근 날짜가 보이게 한다.
  const watch = new ResizeObserver(() => { if (!box.clientWidth) return; watch.disconnect(); box.scrollLeft = box.scrollWidth; });
  watch.observe(box);
  return box;
}
const legend = () => h('p', { class: 'grass-legend' }, '하루 커밋 수', ['0', '1~2', '3~5', '6~9', '10 이상'].map((text, i) => h('span', {}, svg('svg', { width: 11, height: 11, 'aria-hidden': 'true' }, svg('rect', { width: 11, height: 11, class: `g${i}` })), text)));

/* ---------- 첫 화면 ---------- */
const byRecent = (a, b) => b.last30 - a.last30 || b.total - a.total;
const counts = (s) => meta(`최근 30일 ${num(s.last30)}개`, `최근 1년 ${num(s.total)}개`);

function linkDialog(person, email, done) {
  const pick = h('select', {}, h('option', { value: '' }, person.userId ? '연결 해제' : '직원을 선택하세요'), state.users.filter((u) => u.active || u.id === person.userId).map((u) => h('option', { value: String(u.id) }, u.name)));
  pick.value = person.userId ? String(person.userId) : '';
  formDialog('커밋 메일 연결', [h('p', {}, `${email || '(메일 없음)'}로 만든 커밋이 누구의 작업인지 정합니다.`), field('직원', pick, person.userId ? '연결을 해제하면 이 직원의 PC에서 커밋을 보내도 자동으로 다시 연결되지 않습니다.' : ''), footer('저장')], async () => {
    if (!pick.value && !person.userId) { toast('직원을 선택하세요.'); return false; }
    await api('PUT', '/authors', { email, userId: pick.value ? Number(pick.value) : null });
    await done();
    toast('커밋 메일 연결을 저장했습니다.');
    return true;
  }, { size: 'small' });
}

let view = 'project';
async function overview() {
  let data = await api('GET', '/stats');
  const isAdmin = state.user.role === 'admin';
  const span = () => ({ from: data.from, to: data.to });
  return live((redraw) => {
    const refresh = async () => { data = await api('GET', '/stats'); redraw(); };
    const people = isAdmin && view === 'person';
    const known = data.projects.filter((s) => projectOf(s.id));
    const list = mineOnly(known, (s) => s.id).sort((a, b) => byRecent(a, b) || projectOf(a.id).name.localeCompare(projectOf(b.id).name, 'ko'));
    const projectRow = (s) => {
      const { name } = projectOf(s.id);
      return h('li', { class: 'stat-row' }, h('div', { class: 'split' }, h('h4', {}, h('a', { href: `#/stats/${s.id}` }, name)), counts(s)),
        s.total ? grass({ ...span(), days: s.days }, { label: `${name} 커밋 잔디`, pick: (date) => go(`#/stats/${s.id}/day/${date}`) }) : h('p', { class: 'muted small' }, '최근 1년 동안 모인 커밋이 없습니다.'));
    };
    const personRow = (p) => h('li', { class: 'stat-row' }, h('div', { class: 'split' }, h('h4', {}, p.name, !p.userId && h('span', { class: 'status' }, '연결 안 됨')), counts(p)),
      h('div', { class: 'mails' }, p.emails.map((email) => h('span', { class: 'mail' }, h('span', { class: 'mono' }, email || '(메일 없음)'),
        email && h('button', { type: 'button', 'aria-label': `${email} ${p.userId ? '연결 변경' : '직원 연결'}`, onclick: () => linkDialog(p, email, refresh) }, p.userId ? '연결 변경' : '직원 연결')))),
      p.total ? grass({ ...span(), days: p.days }, { label: `${p.name} 커밋 잔디`, pick: () => {} }) : h('p', { class: 'muted small' }, '최근 1년 동안 모인 커밋이 없습니다.'));
    return sheet('작업 통계', { actions: [isAdmin && segment([['project', '프로젝트별'], ['person', '사람별']], view, (v) => { view = v; redraw(); }), !people && mineSwitch(redraw)] },
      people ? h('section', {}, h('p', { class: 'muted' }, '사람별 통계는 관리자에게만 보입니다. 여러 프로젝트에 있는 같은 커밋은 한 번만 셉니다.'), legend(),
        data.people.length ? h('ul', { class: 'stat-list' }, data.people.map(personRow)) : h('p', { class: 'none' }, '모인 커밋이 없습니다.'))
        : [h('section', {}, h('div', { class: 'split' }, h('h3', { class: 'big' }, '내 커밋'), meta(`최근 1년 ${num(data.mine.total)}개`)),
          grass({ ...span(), days: data.mine.days }, { label: '내 커밋 잔디', pick: () => {} }),
          h('p', { class: 'muted small' }, data.mine.emails.length ? `담당 프로젝트에서 ${data.mine.emails.join(', ')} 메일로 만든 커밋입니다.` : '연결된 커밋 메일이 없습니다. 담당 프로젝트 폴더의 Claude Code에서 /revix를 실행하면 연결됩니다.'), legend()),
        h('section', {}, h('h3', { class: 'big' }, '프로젝트별'), list.length ? h('ul', { class: 'stat-list' }, list.map(projectRow)) : h('p', { class: 'none' }, '표시할 프로젝트가 없습니다.'))],
      h('p', { class: 'muted small' }, '개발자 PC에서 모은 커밋을 집계합니다. 변경 이력으로 등록했는지와는 관계없습니다.'));
  });
}

/* ---------- 프로젝트 화면 ---------- */
const MODES = [['recent', '최근 7일'], ['day', '하루'], ['week', '주'], ['month', '월']];
function rangeOf(mode, date) {
  if (mode === 'day') return [date, date];
  if (mode === 'week') { const from = plus(date, -weekday(date)); return [from, plus(from, 6)]; }
  if (mode === 'month') { const from = `${date.slice(0, 8)}01`; return [from, plus(`${plus(from, 31).slice(0, 8)}01`, -1)]; }
  return [plus(date, -6), date];
}

function editDialog(entry, done) {
  const text = h('textarea', { rows: 4, maxlength: 500, required: true, value: entry.text });
  formDialog('하루 요약 수정', [field('무엇을 했는지', text), footer('저장')], async () => {
    await api('PATCH', `/summaries/${entry.id}`, { text: text.value });
    await done();
    toast('요약을 저장했습니다.');
  }, { size: 'small' });
}

const commitList = (list) => h('ul', {}, list.map((c) => h('li', {}, h('time', { datetime: c.date }, dotted(c.date)), h('span', {}, c.subject || '(제목 없음)', c.author && h('small', {}, c.author)))));

async function projectStats(id) {
  const project = projectOf(id);
  if (!project) return h('p', { class: 'empty' }, '프로젝트를 찾을 수 없습니다.');
  const [, , , rawMode, rawDate, rawUser] = location.hash.split('/');
  const isAdmin = state.user.role === 'admin';
  let mode = MODES.some(([key]) => key === rawMode) ? rawMode : 'recent';
  let who = rawUser === 'me' || (isAdmin && /^\d+$/.test(rawUser ?? '')) ? rawUser : '';
  let date = isDate(rawDate) ? rawDate : '';
  let data;
  const fetchData = async () => {
    const query = new URLSearchParams();
    if (date) { const [from, to] = rangeOf(mode, date); query.set('from', from); query.set('to', to); }
    if (who) query.set('user', who);
    data = await api('GET', `/stats/projects/${id}?${query}`);
  };
  await fetchData();
  if (!date) { date = data.to; if (mode !== 'recent') await fetchData(); }

  return live((redraw) => {
    const [from, to] = rangeOf(mode, date);
    let turn = 0;
    const load = attempt(async () => {
      const mine = ++turn;
      await fetchData();
      if (mine !== turn) return;
      if (location.hash.startsWith(`#/stats/${id}`)) history.replaceState(null, '', `#/stats/${id}/${mode}/${date}${who ? `/${who}` : ''}`);
      redraw();
    });
    const show = async (next, keepFocus) => {
      if (next.date > data.to) next.date = data.to;
      ({ mode = mode, date = date, who = who } = next);
      await load();
      if (keepFocus) document.querySelector('.grass [tabindex="0"]')?.focus();
    };
    const step = (n) => show({ date: mode === 'month' ? (n < 0 ? plus(from, -1) : plus(to, 1)) : plus(date, n * (mode === 'day' ? 1 : 7)) });

    const person = isAdmin ? h('select', { 'aria-label': '사람 선택', onchange: () => show({ who: person.value }) }, h('option', { value: '' }, '모든 사람'),
      state.users.filter((u) => u.active || String(u.id) === who).map((u) => h('option', { value: String(u.id), selected: String(u.id) === who || (who === 'me' && u.id === state.user.id) }, u.name)))
      : segment([['', '전체'], ['me', '내 것만']], who, (v) => show({ who: v }));

    const remove = (entry) => attempt(async () => {
      if (!await confirmDialog('하루 요약 삭제', '이 요약을 삭제합니다. 커밋은 남아 "아직 정리되지 않은 커밋"으로 표시됩니다.', '삭제')) return;
      await api('DELETE', `/summaries/${entry.id}`);
      await load();
      toast('요약을 삭제했습니다.');
    });
    const line = (entry) => h('div', { class: 'recap' }, h('p', {}, entry.text), meta(entry.author, `커밋 ${entry.commitCount}개`),
      entry.canEdit && h('span', { class: 'actions no-print' }, iconButton('gear', '요약 수정', () => editDialog(entry, load)), iconButton('trash', '요약 삭제', remove(entry))));
    const groups = [...Map.groupBy(data.entries, (e) => e.feature?.code ?? '')].sort((a, b) => !a[0] - !b[0]);
    const block = ([code, list]) => h('section', { class: 'recap-group' },
      h('h3', {}, code ? [h('small', {}, list[0].feature.group), h('a', { href: `#/p/${id}/f/${code}` }, list[0].feature.name)] : '기타 작업'),
      h('ul', {}, [...Map.groupBy(list, (e) => e.date)].map(([d, entries]) => h('li', {}, h('time', { datetime: d }, withDay(d)), h('div', {}, entries.map(line))))));
    const open = data.commits.filter((c) => !c.summarized);

    return sheet(project.name, { actions: [person], facts: ['작업 통계', h('a', { href: `#/p/${id}` }, '변경 이력 보기')] },
      h('dl', { class: 'figures' }, [['최근 1년 커밋', `${num(data.total)}개`], ['작업한 날', `${num(data.activeDays)}일`], ['최근 30일 커밋', `${num(data.last30)}개`]].map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
      h('section', {}, grass({ from: data.from, to: data.to, days: data.days }, { label: `${project.name} 커밋 잔디`, big: true, range: [from, to], pick: (d, key) => show({ mode: 'day', date: d }, key) }), legend()),
      h('div', { class: 'split period' }, h('div', { class: 'inline' }, iconButton('prev', '이전 기간', () => step(-1)), h('h3', { class: 'big', 'aria-live': 'polite' }, from === to ? withDay(from) : `${dotted(from)} ~ ${dotted(to)}`),
        iconButton('next', '다음 기간', () => step(1), { disabled: to >= data.to })), segment(MODES, mode, (v) => show({ mode: v }))),
      groups.map(block),
      open.length > 0 && h('details', { class: 'loose' }, h('summary', {}, `아직 정리되지 않은 커밋 ${num(open.length)}개`), commitList(open)),
      !data.commits.length && !data.entries.length && h('p', { class: 'none' }, '이 기간에는 모인 커밋이 없습니다.'),
      data.commits.length > open.length && h('details', { class: 'loose' }, h('summary', {}, `모든 커밋 제목 ${num(data.commits.length)}개`), commitList(data.commits)));
  });
}

export const statsPage = (value) => (/^\d+$/.test(value ?? '') ? projectStats(Number(value)) : overview());
