import { api, attempt, confirmDialog, h, toast } from './dom.js';
import { field } from './dialogs.js';
import { sheet, table } from './parts.js';
import { hooks, state } from './state.js';

const NOTE = '등록된 이력과 기능 명세서를 바탕으로 AI가 작성한 내용입니다. 각 문장 아래의 근거를 확인해 주세요.';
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
  const question = h('textarea', { rows: 2, maxlength: 300, required: true, placeholder: '예: 단가를 수정하지 못하게 변경한 이유가 무엇인가요?', 'aria-label': '질문' });
  const button = h('button', { class: 'primary' }, '질문하기');
  const result = h('div', { 'aria-live': 'polite' }, h('p', { class: 'muted' }, '등록된 변경 이력과 기능 명세서에서 근거를 찾아 답변합니다. 관련 기록이 없으면 답변하지 않습니다.'));
  return h('div', { class: 'live' }, h('form', { class: 'comment-form', onsubmit: attempt(async (e) => {
    e.preventDefault();
    if (button.disabled) return;
    await working(button, '검색 중...', async () => {
      const { sentences } = await api('POST', '/ask', { question: question.value });
      result.replaceChildren(sentences.length ? answer(sentences) : h('p', { class: 'none' }, '질문에 답할 만한 기록이 없습니다. 다른 표현으로 질문하거나 단어 검색을 이용해 보세요.'));
    });
  }) }, question, button), result);
}

/* ---------- 보고서 요약 초안 ---------- */
export function draftSummary(report, summary) {
  if (!state.ai.on || report.projects.every((p) => state.ai.excluded.includes(p.id))) return null;
  const sources = h('div', { 'aria-live': 'polite' });
  const button = h('button', { type: 'button', onclick: attempt(async () => {
    if (summary.value.trim() && !await confirmDialog('AI 초안 작성', '현재 작성된 요약 내용을 AI가 생성한 초안으로 덮어씁니다.', '덮어쓰기')) return;
    await working(button, '작성 중...', async () => {
      const { sentences, skipped } = await api('POST', `/reports/${report.id}/summary`);
      summary.value = sentences.map((s) => s.text).join(' ');
      sources.replaceChildren(answer(sentences), skipped.length ? h('p', { class: 'notice' }, `AI 사용이 제외된 프로젝트는 요약에 포함되지 않았습니다: ${skipped.join(', ')}`) : '');
      toast('요약 초안을 입력했습니다. 내용을 확인하고 수정한 뒤 저장하세요.');
    });
  }) }, 'AI 초안 작성');
  return h('div', { class: 'live' }, h('div', {}, button), sources);
}

/* ---------- 명세서 비교 요약 ---------- */
export function diffSummary(projectId, d) {
  const box = h('div');
  const show = (sentences) => box.replaceChildren(answer(sentences));
  if (d.summary) show(d.summary);
  else if (state.ai.on && !state.ai.excluded.includes(projectId)) {
    const button = h('button', { type: 'button', onclick: attempt(() => working(button, '요약 중...', async () => show((await api('POST', `/projects/${projectId}/diff/${d.from}-${d.to}/summary`)).sentences))) }, 'AI 요약 생성');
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
  const check = h('button', { type: 'button', onclick: attempt(() => working(check, '확인 중...', async () => { await api('POST', '/ai/check'); toast('AI 서비스 연결을 확인했습니다.'); })) }, '연결 확인');
  return sheet('AI 설정', { actions: check },
    h('p', { class: 'lead' }, info.on ? `AI 기능이 활성화되어 있습니다. 이번 달 한도 ${money(info.limit)} 중 약 ${money(info.spent)}를 사용했습니다.` : 'AI 기능이 꺼져 있습니다. 활성화하기 전까지 어떤 데이터도 외부로 전송되지 않습니다.'),
    !info.keySaved && h('p', { class: 'notice' }, '저장된 API 키가 없습니다. 서버 PC의 revix 폴더에서 ', h('code', {}, 'npm run set-ai-key'), '를 실행해 등록하세요. 보안을 위해 이 화면에서는 키를 입력받지 않습니다.'),
    h('section', {}, h('h3', { class: 'big' }, '외부 전송 범위'),
      h('p', {}, '사용자가 AI 기능을 실행할 때만 해당 작업에 필요한 이력과 명세서 텍스트를 Anthropic(미국) AI 서비스로 전송합니다.'),
      h('ul', { class: 'rules' }, h('li', {}, '전송 항목: 프로젝트명, 기능명 및 설명, 변경 전후 설명, 변경 사유, 질문 내용'), h('li', {}, '제외 항목: 화면 이미지, 개발 메모, 작성자, 커밋 및 파일명, 댓글'),
        h('li', {}, '본문에 포함된 직원 이름은 자동으로 가려 전송합니다. 단, 고객사나 고객 이름은 자동으로 제거되지 않습니다.'))),
    h('form', { class: 'report-edit', onsubmit: attempt(async (e) => {
      e.preventDefault();
      await api('PUT', '/ai', { on: on.checked, limit: Number(limit.value), excluded: boxes.filter((b) => !b.box.checked).map((b) => b.id) });
      await hooks.reload();
      toast('AI 설정을 저장했습니다.');
      await hooks.redraw();
    }) }, h('label', { class: 'inline' }, on, 'AI 기능 사용'), field('월 사용 한도 (달러)', limit, '한도에 도달하면 다음 달까지 AI 기능만 중단됩니다. 표시 금액은 추정치이며 실제 청구액은 Anthropic 콘솔에서 확인하세요.'),
    h('fieldset', {}, h('legend', {}, 'AI 사용 프로젝트'), boxes.length ? h('div', { class: 'checks' }, boxes.map((b) => b.row)) : h('p', { class: 'muted' }, '등록된 프로젝트가 없습니다.'), h('small', {}, '새로 만든 프로젝트는 자동으로 포함됩니다. 보안상 외부 전송이 불가한 프로젝트는 선택을 해제하세요.')),
    h('div', {}, h('button', { class: 'primary' }, '저장'))),
    h('section', {}, h('h3', { class: 'big' }, '이번 달 사용 현황'), info.usage.length ? table(['사용자', '기능', '사용 횟수', '예상 비용'], info.usage.map((u) => h('tr', {}, h('td', {}, u.user), h('td', {}, u.purpose), h('td', {}, `${u.count}회`), h('td', {}, money(u.cost)))))
      : h('p', { class: 'none' }, '이번 달 사용 기록이 없습니다.')));
}
