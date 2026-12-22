import { clock, day, h, icon, iconButton } from './dom.js';
import { openSideButton } from './side.js';
import { kindTag, mismatchTag } from './tree.js';
import { route } from './state.js';

/* ---------- 여러 화면에서 함께 쓰는 조각 ---------- */
function place(node, box) {
  node.style.left = `${box.x}%`;
  node.style.top = `${box.y}%`;
  node.style.width = `${box.w}%`;
  node.style.height = `${box.h}%`;
  return node;
}

export const screenshot = (c, which, { onMark, onOpen } = {}) => h('div', { class: 'shot' },
  h('img', { src: `/api/images/${c[which].image}`, alt: which === 'before' ? '변경 전 화면' : '변경 후 화면', class: onOpen && 'zoomable', onclick: onOpen }),
  onMark && c.items.map((item, i) => item[which] && place(h('button', {
    type: 'button', class: item[which].x < 4 ? 'mark edge' : 'mark', 'data-n': String(i + 1), 'aria-label': `${i + 1}번: ${item.title}`, onclick: () => onMark(i + 1),
  }, h('span', { class: 'num' }, String(i + 1))), item[which])));

// 이어지는 보조 정보. 빈 값은 건너뛴다.
export const meta = (...items) => h('span', { class: 'meta' }, items.flat().filter(Boolean).map((t) => h('span', {}, t)));
// 제목, 보조 정보, 오른쪽 위 버튼이 있는 한 장짜리 화면
export const sheet = (title, { facts = [], actions, size = 'narrow' }, ...content) => h('article', { class: `sheet ${size}` },
  h('header', { class: 'doc-head' },
    h('div', { class: 'split' }, h('div', { class: 'heading' }, !route().projectId && openSideButton(), h('h2', {}, title)), actions && h('div', { class: 'actions no-print' }, actions)),
    facts.some(Boolean) && h('div', { class: 'facts' }, facts.filter(Boolean).map((f) => h('span', {}, f)))), content);
export const page = (title, facts, ...content) => sheet(title, { facts, actions: iconButton('print', '인쇄', () => window.print()) }, ...content);

export const changeRow = (c, extra, more) => h('li', {}, h('a', { class: 'change-row', href: `#/p/${c.projectId}/c/${c.id}` }, h('time', { datetime: c.createdAt }, clock(c.createdAt)), kindTag(c.kind),
  h('span', {}, h('strong', {}, c.title), meta(extra), more),
  h('span', { class: 'tail' }, c.commentCount > 0 && h('span', { class: 'talk', title: `댓글 ${c.commentCount}개` }, icon('talk'), String(c.commentCount)), mismatchTag(c))));
// 날짜로 묶어서 보여준다. extra(c)는 각 줄의 보조 설명, more(c)는 그 아래 한 줄이다.
export const changeList = (changes, extra, more = () => null) => (changes.length
  ? [...Map.groupBy(changes, (c) => day(c.createdAt))].map(([date, list]) => h('section', { class: 'day' }, h('h3', {}, date), h('ul', {}, list.map((c) => changeRow(c, extra(c), more(c))))))
  : h('p', { class: 'none' }, '등록된 이력이 없습니다.'));
// 좁은 칸에서는 줄마다 세로로 쌓이므로, 칸마다 머리글을 함께 적어 둔다.
export const table = (heads, rows, name = '') => h('div', { class: `table-wrap ${name}` }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((t) => h('th', {}, t)))), h('tbody', {}, rows.map((row) => { [...row.cells].forEach((cell, i) => { cell.dataset.label = heads[i]; }); return row; }))));
