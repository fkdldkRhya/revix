import { api, attempt, confirmDialog, h, toast } from './dom.js';
import { field } from './dialogs.js';
import { sheet, table } from './parts.js';
import { hooks, state } from './state.js';

const NOTE = 'AI가 등록된 이력과 명세서만 보고 쓴 글입니다. 문장 아래의 근거를 열어 맞는지 확인하세요.';
const link = (s) => h('a', { href: s.changeId ? `#/p/${s.projectId}/c/${s.changeId}` : `#/p/${s.projectId}/f/${s.feature}` }, s.title);
const answer = (sentences) => h('div', { class: 'ai-answer' }, h('ol', {}, sentences.map((s) => h('li', {}, h('p', {}, s.text), h('small', { class: 'meta' }, '근거', s.sources.map(link))))), h('p', { class: 'muted small' }, NOTE));

// 답이 오기까지 몇 초에서 길면 1분 넘게 걸린다. 그동안 다시 누르지 못하게 하고 진행 중임을 보여준다.
const working = async (button, label, run) => {
  const before = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try { return await run(); } finally { button.disabled = false; button.textContent = before; }
};

/* ---------- 질문으로 찾기 ---------- */
export function askPanel() {
  const question = h('textarea', { rows: 2, maxlength: 300, required: true, placeholder: '예: 단가를 왜 못 고치게 했나요?', 'aria-label': '질문' });
  const button = h('button', { class: 'primary' }, '답 찾기');
  const result = h('div', { 'aria-live': 'polite' }, h('p', { class: 'muted' }, '등록된 이력과 기능 명세서에서 근거를 찾아 답합니다. 기록이 없으면 없다고 답합니다.'));
  return h('div', { class: 'live' }, h('form', { class: 'comment-form', onsubmit: attempt(async (e) => {
    e.preventDefault();
    if (button.disabled) return;
    await working(button, '찾는 중', async () => {
      const { sentences } = await api('POST', '/ask', { question: question.value });
      result.replaceChildren(sentences.length ? answer(sentences) : h('p', { class: 'none' }, '이 질문에 답할 기록이 없습니다. 다른 말로 물어보거나 단어로 찾아 보세요.'));
    });
  }) }, question, button), result);
}

/* ---------- 보고서 요약 초안 ---------- */
export function draftSummary(report, summary) {
  if (!state.ai.on || report.projects.every((p) => state.ai.excluded.includes(p.id))) return null;
  const sources = h('div', { 'aria-live': 'polite' });
  const button = h('button', { type: 'button', onclick: attempt(async () => {
    if (summary.value.trim() && !await confirmDialog('AI로 요약 쓰기', '지금 적힌 요약을 AI가 쓴 초안으로 바꿉니다.', '바꾸기')) return;
    await working(button, '쓰는 중', async () => {
      const { sentences, skipped } = await api('POST', `/reports/${report.id}/summary`);
      summary.value = sentences.map((s) => s.text).join(' ');
      sources.replaceChildren(answer(sentences), skipped.length ? h('p', { class: 'notice' }, `AI를 쓰지 않는 프로젝트라 요약에서 빠졌습니다: ${skipped.join(', ')}`) : '');
      toast('초안을 넣었습니다. 확인하고 고친 뒤 저장하세요');
    });
  }) }, 'AI로 초안 쓰기');
  return h('div', { class: 'live' }, h('div', {}, button), sources);
}

/* ---------- 명세서 비교 요약 ---------- */
export function diffSummary(projectId, d) {
  const box = h('div');
  const show = (sentences) => box.replaceChildren(answer(sentences));
  if (d.summary) show(d.summary);
  else if (state.ai.on && !state.ai.excluded.includes(projectId)) {
    const button = h('button', { type: 'button', onclick: attempt(() => working(button, '요약하는 중', async () => show((await api('POST', `/projects/${projectId}/diff/${d.from}-${d.to}/summary`)).sentences))) }, 'AI로 요약하기');
    box.append(button);
  } else return null;
  return box;
}

/* ---------- 관리자: AI 설정 ---------- */
export async function aiPage() {
  const info = await api('GET', '/ai');
  const on = h('input', { type: 'checkbox' });
  on.checked = info.on;
  const limit = h('input', { type: 'number', min: 1, max: 1000, step: 1, required: true, value: String(info.limit) });
  const boxes = state.projects.map((p) => { const box = h('input', { type: 'checkbox' }); box.checked = !info.excluded.includes(p.id); return { id: p.id, box, row: h('label', {}, box, p.archived ? `${p.name} (보관)` : p.name) }; });
  const money = (n) => `$${n.toFixed(2)}`;
  const check = h('button', { type: 'button', onclick: attempt(() => working(check, '확인하는 중', async () => { await api('POST', '/ai/check'); toast('AI 서비스에 연결됩니다'); })) }, '연결 확인');
  return sheet('AI 설정', { actions: check },
    h('p', { class: 'lead' }, info.on ? `켜져 있습니다. 이번 달에 한도 ${money(info.limit)} 가운데 약 ${money(info.spent)}를 썼습니다.` : '꺼져 있습니다. 켜기 전까지 어떤 내용도 외부로 나가지 않습니다.'),
    !info.keySaved && h('p', { class: 'notice' }, '저장된 접속 키가 없습니다. 서버 PC의 revix 폴더에서 ', h('code', {}, 'npm run set-ai-key'), '를 실행해 넣으세요. 키는 이 화면에서 받지 않습니다.'),
    h('section', {}, h('h3', { class: 'big' }, '외부로 보내는 내용'),
      h('p', {}, '직원이 AI 버튼을 누를 때만, 그때 필요한 이력과 명세서의 글을 Anthropic(미국)의 AI 서비스로 보냅니다.'),
      h('ul', { class: 'rules' }, h('li', {}, '보냄: 프로젝트 이름, 기능 이름과 설명, 변경 전후 설명, 바꾼 이유, 질문'), h('li', {}, '보내지 않음: 화면 이미지, 개발 메모, 작성자, 커밋과 파일 이름, 댓글'),
        h('li', {}, '글 안에 적힌 직원 이름은 지우고 보냅니다. 고객사나 고객 이름은 지우지 못합니다.'))),
    h('form', { class: 'report-edit', onsubmit: attempt(async (e) => {
      e.preventDefault();
      await api('PUT', '/ai', { on: on.checked, limit: Number(limit.value), excluded: boxes.filter((b) => !b.box.checked).map((b) => b.id) });
      await hooks.reload();
      toast('AI 설정을 저장했습니다');
      await hooks.redraw();
    }) }, h('label', { class: 'inline' }, on, 'AI 기능 사용'), field('월 한도 (달러)', limit, '한도에 닿으면 다음 달까지 AI 버튼만 멈춥니다. 계산은 추정치이고, 실제 청구액은 Anthropic 콘솔에서 확인하세요.'),
    h('fieldset', {}, h('legend', {}, 'AI를 쓸 프로젝트'), boxes.length ? h('div', { class: 'checks' }, boxes.map((b) => b.row)) : h('p', { class: 'muted' }, '아직 프로젝트가 없습니다.'), h('small', {}, '새 프로젝트는 자동으로 포함됩니다. 계약상 외부로 보낼 수 없는 프로젝트는 체크를 푸세요.')),
    h('div', {}, h('button', { class: 'primary' }, '저장'))),
    h('section', {}, h('h3', { class: 'big' }, '이번 달 사용'), info.usage.length ? table(['누가', '기능', '횟수', '비용(추정)'], info.usage.map((u) => h('tr', {}, h('td', {}, u.user), h('td', {}, u.purpose), h('td', {}, `${u.count}번`), h('td', {}, money(u.cost)))))
      : h('p', { class: 'none' }, '아직 사용 기록이 없습니다.')));
}
