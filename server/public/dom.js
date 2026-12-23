// 문자열은 항상 텍스트 노드로 들어간다. 서버에서 받은 값을 HTML로 해석하는 경로를 만들지 않는다.
function build(el, props, children) {
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value);
    else if (name === 'value') el.value = value;
    else el.setAttribute(name, value === true ? '' : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
export const h = (tag, props = {}, ...children) => build(document.createElement(tag), props, children);

const ICONS = {
  chevron: 'm9 6 6 6-6 6', close: 'M6 6l12 12M18 6 6 18', plus: 'M12 5v14M5 12h14',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  folderPlus: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM12 10.500v5M9.500 13h5',
  more: 'M4.500 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0M11 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0M17.500 12a1 1 0 1 0 2 0 1 1 0 0 0-2 0', panel: 'M4 5h16v14H4ZM9 5v14',
  prev: 'm15 6-6 6 6 6', next: 'm9 6 6 6-6 6',
  link: 'M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.700-5.700l-1.500 1.500M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.700 5.700l1.500-1.500',
  print: 'M7 9V4h10v5M7 17H4v-7h16v7h-3M7 14h10v6H7Z', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM5 20c.5-3.500 3.500-5 7-5s6.500 1.500 7 5',
  key: 'M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM11 12l8-8M16 7l3 3', out: 'M10 4H5v16h5M15 8l4 4-4 4M19 12H9',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500v5M9 14.500v5',
  doc: 'M6 3h8l4 4v14H6ZM14 3v4h4M9 12h6M9 16h6', home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4Z',
  fold: 'M7 4l5 5 5-5M7 20l5-5 5 5', unfold: 'M7 9l5-5 5 5M7 15l5 5 5-5', expand: 'M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7',
  grid: 'M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z',
  board: 'M4 4h16v16H4ZM4 10h16M10 10v10', diff: 'M12 4v8M8 8h8M8 19h8', report: 'M5 20V10M12 20V4M19 20v-7', talk: 'M4 5h16v11H10l-5 4v-4H4Z', clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 8v4l3 2',
  check: 'm5 12 5 5 9-10', swap: 'M4 9h15l-4-4M20 15H5l4 4', eye: 'M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12ZM12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5Z',
};
const svg = (tag, props, ...children) => build(document.createElementNS('http://www.w3.org/2000/svg', tag), props, children);
export const icon = (name) => svg('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));

export const iconButton = (name, label, onclick, props = {}) => h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick, ...props }, icon(name));
export const logo = () => h('span', { class: 'logo' }, h('img', { src: '/favicon.svg?v=3', alt: '', width: 28, height: 28 }), 'revix');

export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'X-Revix': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  }).catch(() => { throw new Error('서버에 연결할 수 없습니다. 서버가 실행 중인지 확인하세요.'); });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error), { status: res.status });
  return data;
}

let toastTimer;
export function toast(message) {
  const el = document.getElementById('toast');
  // 모달이 열려 있으면 그 위에 보여야 하므로 최상위 레이어로 올린다.
  if (el.matches(':popover-open')) el.hidePopover();
  el.textContent = message;
  el.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (el.matches(':popover-open')) el.hidePopover(); }, 3500);
}

export const attempt = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (error) {
    toast(error.message);
    return undefined;
  }
};

export async function copy(text, done) {
  // http 주소에서는 clipboard API가 없어서 예전 방식으로 복사한다.
  if (navigator.clipboard) await navigator.clipboard.writeText(text);
  else {
    const area = h('textarea', { value: text, class: 'offscreen' });
    ([...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body).append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  }
  toast(done);
}

export function openDialog(title, content, { size = '' } = {}) {
  const dialog = h('dialog', { class: size, 'aria-label': title },
    h('header', {}, h('h2', {}, title), iconButton('close', '닫기', () => dialog.close())), content);
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export const confirmDialog = (title, message, action) => new Promise((done) => {
  let answer = false;
  const dialog = openDialog(title, h('div', { class: 'body' }, h('p', {}, message), h('footer', {},
    h('button', { type: 'button', autofocus: true, onclick: () => dialog.close() }, '취소'),
    h('button', { type: 'button', class: 'danger', onclick: () => { answer = true; dialog.close(); } }, action))), { size: 'small' });
  dialog.addEventListener('close', () => done(answer));
});

export function menu(anchor, items) {
  const el = h('div', { class: 'menu', popover: 'auto', role: 'menu' }, items.filter(Boolean).map(([name, label, run]) => h('button', {
    type: 'button', role: 'menuitem', onclick: () => { el.hidePopover(); run(); },
  }, icon(name), label)));
  el.addEventListener('toggle', (e) => { if (e.newState === 'closed') el.remove(); });
  document.body.append(el);
  el.showPopover();
  const at = anchor.getBoundingClientRect();
  const below = at.bottom + 6 + el.offsetHeight < innerHeight;
  el.style.top = `${below ? at.bottom + 6 : Math.max(8, at.top - 6 - el.offsetHeight)}px`;
  el.style.left = `${Math.max(8, Math.min(at.left, innerWidth - el.offsetWidth - 8))}px`;
  el.querySelector('button').focus();
}

export const segment = (options, current, pick) => h('div', { class: 'segment', role: 'group' }, options.map(([value, label]) => h('button', {
  type: 'button', 'aria-pressed': String(value === current), onclick: () => pick(value),
}, label)));

export const skeleton = () => h('div', { class: 'loading', role: 'status', 'aria-label': '불러오는 중' }, Array.from({ length: 6 }, () => h('i')));

export const day = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};
export const clock = (iso) => new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
