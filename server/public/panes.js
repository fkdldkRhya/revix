import { h } from './dom.js';

// 칸 사이의 경계선. 끌어서 크기를 바꾸고, 방향키로도 움직이며, 두 번 누르면 처음 크기로 돌아간다.
export function splitter({ label, axis = 'x', get, set, limits, step = 24, reset, done }) {
  const pos = (e) => (axis === 'x' ? e.clientX : e.clientY);
  const apply = (value) => {
    const [min, max] = limits();
    const next = Math.min(Math.max(value, min), Math.max(min, max));
    set(next);
    el.setAttribute('aria-valuenow', String(Math.round(((next - min) / (max - min || 1)) * 100)));
  };
  let from = null;
  const stop = () => {
    if (!from) return;
    from = null;
    el.classList.remove('active');
    document.body.classList.remove('resizing-x', 'resizing-y');
    done?.();
  };
  const el = h('div', {
    class: `splitter ${axis}`, role: 'separator', tabindex: '0', 'aria-label': label, title: `${label} (끌어서 크기 조절, 두 번 클릭 시 초기화)`,
    'aria-orientation': axis === 'x' ? 'vertical' : 'horizontal', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '50',
    onpointerdown: (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      from = { at: pos(e), value: get() };
      el.classList.add('active');
      document.body.classList.add(`resizing-${axis}`);
    },
    onpointermove: (e) => { if (from) apply(from.value + pos(e) - from.at); },
    onpointerup: stop,
    onpointercancel: stop,
    ondblclick: () => { reset(); done?.(); },
    onkeydown: (e) => {
      const move = { ArrowLeft: -step, ArrowUp: -step, ArrowRight: step, ArrowDown: step }[e.key];
      if (!move) return;
      e.preventDefault();
      apply(get() + move);
      done?.();
    },
  });
  return el;
}
