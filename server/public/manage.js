import { api, attempt, clock, confirmDialog, day, h, icon, iconButton, segment, toast } from './dom.js';
import { askPanel, diffSummary } from './ai.js';
import { field, footer, formDialog } from './dialogs.js';
import { changeList, meta, sheet, table } from './parts.js';
import { go, hooks, memberNames, prefs, REVIEWS, setPref, state } from './state.js';

const STALE_DAYS = 30;
const daysAgo = (iso) => Math.floor((Date.now() - new Date(iso)) / 86400000);
const mineOnly = (list, idOf) => { const mine = new Set(state.projects.filter((p) => p.memberIds.includes(state.user.id)).map((p) => p.id)); return prefs.mine ? list.filter((x) => mine.has(idOf(x))) : list; };
const mineSwitch = (redraw) => segment([[false, '전체'], [true, '내 담당']], prefs.mine, (v) => { setPref('mine', v); redraw(); });
// 선택을 바꾸면 화면 전체를 새로 받지 않고 이 조각만 다시 그린다.
function live(draw) {
  const box = h('div', { class: 'live' });
  const redraw = () => box.replaceChildren(...[draw(redraw)].flat());
  redraw();
  return box;
}

/* ---------- 현황판 ---------- */
// 챙길 일을 급한 순서로 적는다. 표의 순서와 고르는 칸의 순서가 모두 이것을 따른다.
const CONCERNS = [['none', '담당자 없음'], ['mismatch', '명세 차이'], ['spec', '명세서 없음'], ['stale', `${STALE_DAYS}일 넘게 등록 없음`]];
const ago = (days) => (days <= 0 ? '오늘' : days === 1 ? '어제' : `${days}일 전`);

export function statusPage(initial) {
  const activeUsers = new Set(state.users.filter((u) => u.active).map((u) => u.id));
  const concernsOf = (p) => [
    !p.memberIds.some((id) => activeUsers.has(id)) && 'none', p.openMismatches > 0 && 'mismatch', !p.specRev && 'spec',
    (!p.lastChangeAt || daysAgo(p.lastChangeAt) >= STALE_DAYS) && 'stale',
  ].filter(Boolean);
  const flag = (p, key) => (key === 'mismatch' ? h('a', { class: 'status mismatch', href: '#/mismatch' }, `명세 차이 ${p.openMismatches}건`)
    : h('span', { class: `status${key === 'none' ? ' alert' : ''}` }, key === 'none' ? '담당자 없음' : key === 'spec' ? '명세서 없음' : p.lastChangeAt ? '오래 등록 없음' : '등록 없음'));
  const urgency = (r) => r.keys.reduce((n, key) => n + 2 ** (CONCERNS.length - CONCERNS.findIndex(([k]) => k === key)), 0);
  let filter = CONCERNS.some(([k]) => k === initial) ? initial : 'all';
  return live((redraw) => {
    const all = mineOnly(state.projects.filter((p) => !p.archived), (p) => p.id).map((p) => ({ p, keys: concernsOf(p) }));
    const has = (key) => all.filter((r) => r.keys.includes(key));
    const rows = (filter === 'all' ? all : has(filter)).sort((a, b) => urgency(b) - urgency(a) || (a.p.lastChangeAt ?? '').localeCompare(b.p.lastChangeAt ?? '') || a.p.name.localeCompare(b.p.name, 'ko'));
    const cell = (key, label, count) => h('button', { type: 'button', 'aria-pressed': String(filter === key), onclick: () => {
      filter = key; history.replaceState(null, '', key === 'all' ? '#/status' : `#/status/${key}`); redraw();
    } }, label, h('strong', {}, String(count)));
    const busy = all.filter((r) => r.keys.length).length;
    return sheet('현황판', { actions: mineSwitch(redraw), size: 'mid' },
      h('p', { class: 'lead' }, !all.length ? '보여줄 프로젝트가 없습니다.' : busy ? `프로젝트 ${all.length}개 가운데 ${busy}개에 챙길 일이 있습니다.` : `프로젝트 ${all.length}개 모두 챙길 일이 없습니다.`),
      h('div', {}, h('div', { class: 'filters', role: 'group', 'aria-label': '챙길 일로 좁혀 보기' }, cell('all', '전체', all.length), CONCERNS.map(([key, label]) => cell(key, label, has(key).length)))),
      rows.length ? table(['프로젝트', '챙길 일', '마지막 등록', '최근 30일', '담당자', '명세서'], rows.map(({ p, keys }) => h('tr', { class: keys.length ? '' : 'calm' },
        h('td', { class: 'wrap' }, h('a', { href: `#/p/${p.id}` }, p.name)),
        h('td', { class: 'wrap' }, keys.length ? h('div', { class: 'flags' }, keys.map((key) => flag(p, key))) : h('span', { class: 'muted' }, '없음')),
        h('td', {}, p.lastChangeAt ? [h('strong', {}, ago(daysAgo(p.lastChangeAt))), h('small', {}, day(p.lastChangeAt))] : h('span', { class: 'muted' }, '아직 없음')),
        h('td', {}, `${p.recentCount}건`), h('td', { class: 'wrap' }, memberNames(p) || h('span', { class: 'muted' }, '없음')), h('td', {}, p.specRev ? `${p.specRev}판` : h('span', { class: 'muted' }, '없음')))), 'board')
        : h('p', { class: 'none' }, '해당하는 프로젝트가 없습니다.'),
      h('p', { class: 'muted small' }, '서버에 등록된 이력만 셉니다. 커밋은 했지만 /revix로 올리지 않은 변경은 여기에 나타나지 않습니다.'));
  });
}

/* ---------- 명세와 다름 ---------- */
function reviewDialog(change, current, done) {
  const status = h('select', {}, Object.entries(REVIEWS).map(([value, label]) => h('option', { value }, label)));
  status.value = current.status;
  const note = h('textarea', { rows: 3, maxlength: 500, value: current.note ?? '' });
  formDialog('명세 차이 처리', [h('p', {}, change.title), field('처리 방법', status), field('메모', note, '그대로 두기를 고르면 이유를 꼭 적어야 합니다.'), footer('저장')], async () => {
    await api('PUT', `/changes/${change.id}/review`, { status: status.value, note: note.value });
    await hooks.reload();
    await done();
    toast('처리 내용을 저장했습니다');
  }, { size: 'small' });
}

export async function mismatchPage(initial) {
  let { changes } = await api('GET', '/mismatches');
  let mode = initial === 'done' ? 'done' : 'open';
  return live((redraw) => {
    const refresh = async () => { ({ changes } = await api('GET', '/mismatches')); redraw(); };
    const mine = mineOnly(changes, (c) => c.projectId);
    const list = mine.filter((c) => (c.review === 'open') === (mode === 'open'));
    const canReview = (c) => state.user.role === 'admin' || state.projects.find((p) => p.id === c.projectId)?.memberIds.includes(state.user.id);
    return sheet('명세와 다름', { actions: mineSwitch(redraw), size: 'mid' },
      h('p', { class: 'muted' }, '기능 명세서와 다르게 등록된 변경입니다. 명세서나 코드를 고쳤는지, 그대로 두는지 남겨 두세요.'),
      h('div', {}, segment([['open', `확인 필요 ${mine.filter((c) => c.review === 'open').length}`], ['done', `처리됨 ${mine.filter((c) => c.review !== 'open').length}`]], mode, (v) => { mode = v; history.replaceState(null, '', v === 'done' ? '#/mismatch/done' : '#/mismatch'); redraw(); })),
      list.length ? h('ul', { class: 'cards' }, list.map((c) => h('li', {},
        h('div', { class: 'split' }, h('div', { class: 'label' }, h('a', { class: 'strong', href: `#/p/${c.projectId}/c/${c.id}` }, c.title), meta(c.project, c.feature, c.author, day(c.createdAt))),
          canReview(c) && h('button', { type: 'button', onclick: () => reviewDialog(c, { status: c.review, note: c.note }, refresh) }, mode === 'open' ? '처리하기' : '바꾸기')),
        c.differences.map((d) => h('p', {}, d)),
        c.review !== 'open' && h('p', { class: 'resolution' }, h('strong', {}, REVIEWS[c.review]), c.note && `: ${c.note}`, meta(c.reviewer, day(c.reviewedAt))))))
        : h('p', { class: 'none' }, mode === 'open' ? '확인할 차이가 없습니다.' : '아직 처리한 차이가 없습니다.'));
  });
}

/* ---------- 이력 아래: 명세 차이, 확인, 댓글 ---------- */
export function feedback(c) {
  const box = h('section', { class: 'feedback no-print' });
  const load = async () => {
    const f = await api('GET', `/changes/${c.id}/feedback`);
    const checked = f.checks.some((k) => k.id === state.user.id);
    const text = h('textarea', { rows: 2, maxlength: 2000, required: true, placeholder: '궁금한 점이나 의견을 남기세요', 'aria-label': '댓글' });
    // 목록의 댓글 수와 남은 차이 건수도 함께 맞춘다.
    const act = (fn) => attempt(async () => { await fn(); await load(); await hooks.reload(); });
    box.replaceChildren(...[
      f.mismatches > 0 && h('div', { class: `notice split${f.review.status === 'open' ? '' : ' done'}` },
        h('span', {}, h('strong', {}, `명세 차이: ${REVIEWS[f.review.status]}`), f.review.reviewer && meta(f.review.reviewer, day(f.review.updatedAt)), f.review.note && h('span', { class: 'note-line' }, f.review.note)),
        f.canReview && h('button', { type: 'button', onclick: () => reviewDialog(c, f.review, load) }, f.review.status === 'open' ? '처리하기' : '바꾸기')),
      h('div', { class: 'split' }, h('h3', { class: 'big' }, `확인과 댓글${f.comments.length ? ` ${f.comments.length}` : ''}`),
        h('button', { type: 'button', 'aria-pressed': String(checked), class: checked ? 'primary' : '', onclick: act(() => api(checked ? 'DELETE' : 'PUT', `/changes/${c.id}/check`)) }, icon('check'), checked ? '확인했음' : '확인하기')),
      f.checks.length > 0 && h('p', { class: 'muted small' }, `확인한 사람: ${f.checks.map((k) => k.name).join(', ')}`),
      f.comments.length > 0 && h('ul', { class: 'comments' }, f.comments.map((m) => h('li', {},
        h('div', { class: 'split' }, h('span', {}, h('strong', {}, m.author), h('small', {}, ` ${day(m.createdAt)} ${clock(m.createdAt)}`)),
          m.canDelete && iconButton('trash', '댓글 삭제', async () => { if (await confirmDialog('댓글 삭제', '이 댓글을 지웁니다.', '삭제')) await act(() => api('DELETE', `/comments/${m.id}`))(); })),
        h('p', {}, m.body)))),
      h('form', { class: 'comment-form', onsubmit: (e) => { e.preventDefault(); act(() => api('POST', `/changes/${c.id}/comments`, { body: text.value }))(); } }, text, h('button', {}, '남기기')),
    ].filter(Boolean));
  };
  load().catch((error) => box.replaceChildren(h('p', { class: 'muted' }, error.message)));
  return box;
}

/* ---------- 프로젝트 담당 기록 ---------- */
export function memberSection(p) {
  const list = h('ul');
  return h('details', { ontoggle: attempt(async (e) => {
    if (!e.target.open) return;
    const { members } = await api('GET', `/projects/${p.id}/members`);
    list.replaceChildren(...members.map((m) => h('li', {}, `${m.name}: ${m.startedAt ? day(m.startedAt) : '기록 전부터'} ~ ${m.endedAt ? day(m.endedAt) : '지금'}`)));
  }) }, h('summary', {}, '담당 기록'), list);
}

/* ---------- 전체 검색 ---------- */
export function searchPage(initial = '') {
  const input = h('input', { type: 'search', value: initial, maxlength: 200, placeholder: '예: 단가, 저장 버튼', 'aria-label': '전체 검색', autofocus: true });
  const results = h('div', { class: 'live' });
  let ticket = 0;
  let timer;
  const find = attempt(async () => {
    const mine = ++ticket;
    const q = input.value.trim();
    history.replaceState(null, '', `#/search${q ? `/${encodeURIComponent(q)}` : ''}`);
    if (!q) { results.replaceChildren(h('p', { class: 'muted' }, '모든 프로젝트의 이력, 이유, 기능 명세서에서 찾습니다. 여러 단어를 쓰면 모두 들어 있는 것만 나옵니다.')); return; }
    const r = await api('GET', `/search?q=${encodeURIComponent(q)}`);
    if (mine !== ticket) return;
    results.replaceChildren(...[
      h('section', {}, h('h3', { class: 'big' }, `이력 ${r.changes.length}${r.more ? '건 이상' : '건'}`), r.changes.length > 0 && changeList(r.changes, (c) => [`${c.project}${c.archived ? ' (보관)' : ''}`, c.feature, c.version, c.author], (c) => h('span', { class: 'excerpt' }, c.excerpt)),
        r.more && h('p', { class: 'muted small' }, '최근 100건만 보여줍니다. 단어를 더 넣어 좁혀 보세요.')),
      r.features.length > 0 && h('section', {}, h('h3', { class: 'big' }, `기능 명세서 ${r.features.length}건`), h('ul', { class: 'cards' }, r.features.map((f) => h('li', {}, h('a', { class: 'strong', href: `#/p/${f.projectId}/f/${f.code}` }, f.name), meta(f.project, f.group), h('p', {}, f.description))))),
    ].filter(Boolean));
  });
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(find, 250); });
  find();
  const byWord = [h('label', { class: 'search big-search' }, icon('search'), input), results];
  if (!state.ai.on) return sheet('전체 검색', {}, byWord);
  const body = h('div', { class: 'live' });
  const byQuestion = askPanel();
  const modes = h('div');
  const show = (mode) => { modes.replaceChildren(segment([['word', '단어로 찾기'], ['ask', '질문으로 찾기']], mode, show)); body.replaceChildren(...(mode === 'ask' ? [byQuestion] : byWord)); };
  show('word');
  return sheet('전체 검색', {}, modes, body);
}

/* ---------- 명세서 판 비교 ---------- */
export async function specDiff(project, value) {
  const { revisions } = await api('GET', `/projects/${project.id}/revisions`);
  const [from, to] = (value ?? '').split('-').map(Number);
  const d = await api('GET', `/projects/${project.id}/diff/${Number(from) || 0}-${Number(to) || 0}`);
  const pick = (current, change) => { const s = h('select', { 'aria-label': '명세서 판', onchange: () => change(Number(s.value)) }, revisions.map((r) => h('option', { value: String(r.rev) }, `${r.rev}판 (${day(r.createdAt)}${r.note ? `, ${r.note}` : ''})`))); s.value = String(current); return s; };
  const open = (a, b) => go(`#/p/${project.id}/diff/${a}-${b}`);
  const del = (text) => h('del', {}, text || '(없음)');
  const ins = (text) => h('ins', {}, text || '(없음)');
  const whole = (title, list, mark) => list.length > 0 && h('section', {}, h('h3', { class: 'big' }, `${title} ${list.length}개`), h('ul', { class: 'cards' }, list.map((f) => h('li', {}, h('strong', {}, f.name), meta(f.group, f.code), h('p', {}, mark(f.description)), f.rules.map((r) => h('p', {}, mark(r)))))));
  return sheet('명세서에서 달라진 점', { actions: h('a', { class: 'button', href: `#/p/${project.id}/spec` }, '최신 명세서') },
    h('div', { class: 'diff-pick' }, pick(from, (v) => open(v, to)), h('span', {}, '에서'), pick(to, (v) => open(from, v))),
    (d.added.length > 0 || d.removed.length > 0 || d.changed.length > 0) && diffSummary(project.id, d),
    !d.added.length && !d.removed.length && !d.changed.length && h('p', { class: 'muted' }, '두 판의 내용이 같습니다.'),
    whole('추가된 기능', d.added, ins),
    d.changed.length > 0 && h('section', {}, h('h3', { class: 'big' }, `바뀐 기능 ${d.changed.length}개`), h('ul', { class: 'cards' }, d.changed.map((f) => h('li', {}, h('strong', {}, f.name), meta(f.group, f.code),
      f.fields.map((x) => h('div', { class: 'diff-field' }, h('small', {}, x.label), h('p', {}, del(x.before)), h('p', {}, ins(x.after)))),
      (f.rulesAdded.length > 0 || f.rulesRemoved.length > 0) && h('div', { class: 'diff-field' }, h('small', {}, '규칙'), f.rulesRemoved.map((r) => h('p', {}, del(r))), f.rulesAdded.map((r) => h('p', {}, ins(r)))))))),
    whole('삭제된 기능', d.removed, del));
}

/* ---------- 활동 기록, 백업 ---------- */
export async function activityPage() {
  const body = [];
  let { entries } = await api('GET', '/activity');
  return live((redraw) => {
    body.push(...entries);
    const more = entries.length === 100;
    return sheet('활동 기록', { size: 'mid' }, h('p', { class: 'muted' }, '등록, 삭제, 담당자와 권한 변경을 남깁니다. 지울 수 없습니다.'),
      table(['시각', '누가', '한 일', '프로젝트', '내용'], body.map((a) => h('tr', {}, h('td', {}, `${day(a.createdAt)} ${clock(a.createdAt)}`), h('td', {}, a.user), h('td', {}, a.action),
        h('td', { class: 'wrap' }, a.project ? h('a', { href: `#/p/${a.projectId}` }, a.project) : '-'), h('td', { class: 'wrap' }, a.detail || '-')))),
      more && h('div', {}, h('button', { type: 'button', onclick: attempt(async () => { ({ entries } = await api('GET', `/activity?before=${body.at(-1).id}`)); redraw(); }) }, '더 보기')));
  });
}

export async function backupPage() {
  let info = await api('GET', '/backup');
  const size = (n) => (n < 1048576 ? `${Math.ceil(n / 1024)}KB` : `${(n / 1048576).toFixed(1)}MB`);
  return live((redraw) => {
    const button = h('button', { type: 'button', class: 'primary', onclick: attempt(async () => { button.disabled = true; try { info = await api('POST', '/backup'); toast('백업했습니다'); } finally { redraw(); } }) }, '지금 백업');
    return sheet('백업', { actions: button },
      h('p', {}, `서버가 켜져 있으면 매일 한 번 자동으로 백업하고, 최근 ${info.keep}일치를 남깁니다.`),
      info.lastError && h('p', { class: 'error' }, `마지막 백업이 실패했습니다: ${info.lastError}`),
      h('p', {}, '저장 위치 ', h('code', {}, info.dir)),
      h('p', { class: 'notice' }, '서버와 같은 디스크에 있으면 디스크가 고장 날 때 함께 사라집니다. 서버를 켤 때 REVIX_BACKUP에 외장 디스크나 공유 폴더 경로를 지정하는 것이 안전합니다.'),
      info.backups.length ? table(['날짜', '백업한 시각', '크기'], info.backups.map((b) => h('tr', {}, h('td', {}, b.day.replaceAll('-', '.')), h('td', {}, clock(b.createdAt)), h('td', {}, size(b.size))))) : h('p', { class: 'none' }, '아직 백업이 없습니다.'));
  });
}
