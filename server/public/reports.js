import { api, attempt, confirmDialog, day, h, iconButton, toast } from './dom.js';
import { draftSummary } from './ai.js';
import { field, footer, formDialog } from './dialogs.js';
import { screenshot, sheet, table } from './parts.js';
import { kindTag } from './tree.js';
import { canEdit, go, KINDS, state, STATUS } from './state.js';

const AUDIENCE = { customer: '고객용', internal: '내부용' };
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dots = (text) => text.replaceAll('-', '.');

function newReportDialog() {
  const d = new Date();
  const projects = state.projects.filter((p) => !p.archived && canEdit(p));
  if (!projects.length) { toast('담당 프로젝트가 있어야 보고서를 만들 수 있습니다.'); return; }
  const title = h('input', { required: true, maxlength: 120, value: `${d.getFullYear()}년 ${d.getMonth() + 1}월 변경 보고서` });
  const from = h('input', { type: 'date', required: true, value: isoDay(new Date(d.getFullYear(), d.getMonth(), 1)) });
  const to = h('input', { type: 'date', required: true, value: isoDay(d) });
  const audience = h('select', {}, h('option', { value: 'customer' }, '고객용 (작성자·명세 불일치 제외)'), h('option', { value: 'internal' }, '내부용'));
  const rows = projects.map((p) => { const box = h('input', { type: 'checkbox' }); return { p, box, row: h('label', {}, box, p.name) }; });
  // 고객사가 폴더로 묶여 있으므로 폴더를 고르면 안의 프로젝트가 한 번에 선택된다.
  const inside = (folderId) => { const ids = new Set([folderId]); for (let grew = true; grew;) { grew = false; for (const f of state.folders) if (ids.has(f.parentId) && !ids.has(f.id)) { ids.add(f.id); grew = true; } } return ids; };
  const folder = h('select', { 'aria-label': '폴더로 선택', onchange: () => { const ids = folder.value && inside(Number(folder.value)); rows.forEach((r) => { r.box.checked = !!ids && ids.has(r.p.folderId); }); } },
    h('option', { value: '' }, '폴더로 일괄 선택'), state.folders.map((f) => h('option', { value: String(f.id) }, f.name)));
  formDialog('보고서 만들기', [field('제목', title), h('div', { class: 'pair' }, field('시작일', from), field('종료일', to)), field('보고 대상', audience),
    h('fieldset', {}, h('legend', {}, '프로젝트'), folder, h('div', { class: 'checks' }, rows.map((r) => r.row))), footer('초안 만들기')], async () => {
    const { id } = await api('POST', '/reports', { title: title.value, from: from.value, to: to.value, audience: audience.value, projectIds: rows.filter((r) => r.box.checked).map((r) => r.p.id) });
    go(`#/reports/${id}`);
  });
}

export async function reportsPage() {
  const { reports } = await api('GET', '/reports');
  return sheet('보고서', { size: 'mid', actions: h('button', { type: 'button', class: 'primary', onclick: newReportDialog }, '보고서 만들기') },
    reports.length ? table(['제목', '기간', '보고 대상', '작성자', '상태'], reports.map((r) => h('tr', {}, h('td', { class: 'wrap' }, h('a', { href: `#/reports/${r.id}` }, r.title), h('small', {}, r.projects.map((p) => p.name).join(', '))),
      h('td', {}, `${dots(r.from)} ~ ${dots(r.to)}`), h('td', {}, AUDIENCE[r.audience]), h('td', {}, r.author), h('td', {}, r.final ? '확정' : '초안'))))
      : h('p', { class: 'none' }, '기간과 프로젝트를 선택해 변경 이력 보고서를 작성하세요. 보고서를 확정하면 PDF와 엑셀 파일로 내보낼 수 있습니다.'));
}

export async function reportPage(id) {
  let r = await api('GET', `/reports/${Number(id)}`);
  const box = h('div', { class: 'live' });
  const draw = () => {
    const editing = r.canEdit && !r.final;
    const title = h('input', { value: r.title, maxlength: 120, 'aria-label': '제목' });
    const summary = h('textarea', { rows: 6, maxlength: 5000, value: r.summary, 'aria-label': '요약', placeholder: '해당 기간의 주요 변경 사항을 2~3문장으로 요약하세요. 비워 두면 요약 없이 보고서가 생성됩니다.' });
    const included = r.changes.filter((c) => !r.excluded.includes(c.id));
    const save = async (change, message) => {
      const typed = editing ? { title: title.value, summary: summary.value } : {};
      await api('PATCH', `/reports/${r.id}`, { ...typed, ...change });
      r = await api('GET', `/reports/${r.id}`);
      draw();
      if (message) toast(message);
    };
    const remove = attempt(async () => { if (!await confirmDialog('보고서 삭제', '이 보고서를 삭제합니다. 기존 변경 이력은 삭제되지 않습니다.', '삭제')) return; await api('DELETE', `/reports/${r.id}`); go('#/reports'); });
    const block = (c) => {
      const out = r.excluded.includes(c.id);
      const side = (which, label) => (c[which].image || c[which].note) && h('figure', {}, h('figcaption', {}, label), c[which].image ? screenshot(c, which, { onMark: () => {} }) : h('p', { class: 'report-note' }, c[which].note));
      return h('section', { class: `report-change${out ? ' out' : ''}` },
        h('div', { class: 'split' }, h('h4', {}, c.title), editing && h('button', { type: 'button', class: 'no-print', onclick: attempt(() => save({ excluded: out ? r.excluded.filter((x) => x !== c.id) : [...r.excluded, c.id] })) }, out ? '다시 포함' : '보고서에서 제외')),
        h('div', { class: 'facts' }, kindTag(c.kind), h('span', {}, c.group), h('span', {}, c.feature), h('span', {}, `버전 ${c.version}`), h('span', {}, day(c.createdAt)), c.author && h('span', {}, c.author)),
        !out && [h('div', { class: 'report-pair' }, side('before', '변경 전'), side('after', '변경 후')),
          h('ol', { class: 'report-items' }, c.items.map((i, n) => h('li', {}, h('span', { class: 'num' }, String(n + 1)), h('div', {}, h('strong', {}, i.title), h('p', {}, i.why), h('p', {}, `${i.what} ${i.effect}`),
            i.specNote && h('p', { class: 'muted small' }, `${STATUS[i.specStatus]}: ${i.specNote}`)))))]);
    };
    const shown = editing ? r.changes : included;
    const counts = Object.entries(KINDS).map(([kind, label]) => [label, included.filter((c) => c.kind === kind).length]).filter(([, n]) => n);
    box.replaceChildren(sheet(r.title, { facts: [`${dots(r.from)} ~ ${dots(r.to)}`, `총 ${included.length}건 (${counts.map(([label, n]) => `${label} ${n}`).join(', ')})`,
      ...[AUDIENCE[r.audience], r.author, r.final ? '확정' : '초안'].map((t) => h('span', { class: 'no-print' }, t))], actions: [
      r.final && h('a', { class: 'button', href: `/api/reports/${r.id}/xlsx`, download: '' }, '엑셀 저장'), r.final && h('button', { type: 'button', onclick: () => window.print() }, 'PDF 저장'),
      editing && h('button', { type: 'button', onclick: attempt(() => save({}, '저장했습니다.')) }, '저장'), editing && h('button', { type: 'button', class: 'primary', onclick: attempt(() => save({ final: true }, '보고서를 확정했습니다. 이제 PDF나 엑셀로 내보낼 수 있습니다.')) }, '확정'),
      r.canEdit && r.final && h('button', { type: 'button', onclick: attempt(() => save({ final: false })) }, '확정 취소'), r.canEdit && iconButton('trash', '보고서 삭제', remove)] },
    editing ? h('div', { class: 'report-edit no-print' }, field('제목', title), field('요약', summary), draftSummary(r, summary)) : r.summary && h('p', { class: 'report-summary' }, r.summary),
    [...Map.groupBy(shown, (c) => c.project)].map(([name, list]) => h('section', { class: 'report-project' }, h('h3', {}, name), list.map(block)))));
  };
  draw();
  return box;
}
