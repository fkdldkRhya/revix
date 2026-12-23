// 변경 전과 후 화면을 견주어, 번호를 붙이지 않은 곳에서 달라진 부분을 찾는다.
// 이미지 부품을 새로 설치하지 않으려고 캡처에 쓰는 브라우저의 캔버스로 비교한다.
import { readFile, rm, writeFile } from 'node:fs/promises';
import { withPage } from './chrome.mjs';

const TOO_MUCH = 0.6; // 화면의 이만큼을 넘게 달라졌으면 다른 화면으로 본다
const MAX_AREAS = 20;

// 페이지 안에서 실행된다. 칸(8픽셀) 단위로 달라진 곳을 모으고, 가까운 칸끼리 한 덩어리로 묶는다.
async function compare(before, after, marks, tooMuch, maxAreas) {
  const load = async (src) => { const img = new Image(); img.src = src; await img.decode(); return img; };
  const [a, b] = await Promise.all([load(before), load(after)]);
  const [w, h] = [b.naturalWidth, b.naturalHeight];
  if (a.naturalWidth !== w || a.naturalHeight !== h) return { comparable: false, reason: `이미지 크기가 다름 (${a.naturalWidth}×${a.naturalHeight}, ${w}×${h})` };
  const read = (img) => {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, w, h).data;
  };
  const [pa, pb] = [read(a), read(b)];
  const CELL = 8;
  const cols = Math.ceil(w / CELL); const rows = Math.ceil(h / CELL);
  const cells = new Uint16Array(cols * rows);
  let changed = 0;
  const gap = (i) => Math.abs(pa[i] - pb[i]) + Math.abs(pa[i + 1] - pb[i + 1]) + Math.abs(pa[i + 2] - pb[i + 2]);
  // 글자 가장자리는 같은 화면을 다시 찍어도 조금씩 흔들린다. 바로 옆 점들의 색 사이에 드는 값이면 흔들린 것으로 보고 넘어간다.
  const within = (p, i, q, x, y) => {
    for (let ch = 0; ch < 3; ch++) {
      let lo = 255; let hi = 0;
      for (let Y = Math.max(0, y - 1); Y <= Math.min(h - 1, y + 1); Y++) for (let X = Math.max(0, x - 1); X <= Math.min(w - 1, x + 1); X++) {
        const v = q[(Y * w + X) * 4 + ch];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (p[i + ch] < lo - 64 || p[i + ch] > hi + 64) return false;
    }
    return true;
  };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    if (gap(i) < 90 || (within(pa, i, pb, x, y) && within(pb, i, pa, x, y))) continue;
    changed++;
    cells[Math.floor(y / CELL) * cols + Math.floor(x / CELL)]++;
  }
  // 옅은 배경색처럼 차이가 작은 변화는 칸이 거의 다 달라졌을 때만 달라진 것으로 본다.
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    if (cells[r * cols + c]) continue;
    let soft = 0; let n = 0;
    for (let y = r * CELL; y < Math.min(h, (r + 1) * CELL); y++) for (let x = c * CELL; x < Math.min(w, (c + 1) * CELL); x++) { n++; if (gap((y * w + x) * 4) > 24) soft++; }
    if (soft >= n * 0.8) { cells[r * cols + c] = n; changed += n; }
  }
  if (changed / (w * h) > tooMuch) return { comparable: false, reason: `화면의 ${Math.round((changed / (w * h)) * 100)}%가 달라 같은 화면으로 보기 어려움` };

  const GAP = 3;
  // 번호를 붙인 자리(와 바로 둘레)만 뺀다. 이어진 덩어리를 통째로 빼면 번호 옆에서 함께 달라진 곳까지 놓친다.
  for (const m of marks) {
    const [l, t] = [Math.floor(((m.x / 100) * w) / CELL) - GAP, Math.floor(((m.y / 100) * h) / CELL) - GAP];
    const [right, bottom] = [Math.ceil((((m.x + m.w) / 100) * w) / CELL) + GAP, Math.ceil((((m.y + m.h) / 100) * h) / CELL) + GAP];
    for (let row = Math.max(0, t); row < Math.min(rows, bottom); row++) cells.fill(0, row * cols + Math.max(0, l), row * cols + Math.max(0, Math.min(cols, right)));
  }
  const seen = new Uint8Array(cells.length);
  let areas = [];
  for (let start = 0; start < cells.length; start++) {
    if (cells[start] < 3 || seen[start]) continue;
    const box = { l: cols, t: rows, r: 0, b: 0, n: 0 };
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const at = stack.pop();
      const c = at % cols; const r = (at - c) / cols;
      box.l = Math.min(box.l, c); box.t = Math.min(box.t, r); box.r = Math.max(box.r, c + 1); box.b = Math.max(box.b, r + 1); box.n += cells[at];
      for (let dr = -GAP; dr <= GAP; dr++) for (let dc = -GAP; dc <= GAP; dc++) {
        const R = r + dr; const C = c + dc; const next = R * cols + C;
        if (R < 0 || C < 0 || R >= rows || C >= cols || seen[next] || cells[next] < 3) continue;
        seen[next] = 1; stack.push(next);
      }
    }
    if (box.n >= 12) areas.push(box);
  }
  const percent = (box) => ({
    x: (box.l * CELL / w) * 100, y: (box.t * CELL / h) * 100,
    w: ((Math.min(w, box.r * CELL) - box.l * CELL) / w) * 100, h: ((Math.min(h, box.b * CELL) - box.t * CELL) / h) * 100,
  });
  areas = areas.map(percent).sort((p, q) => p.y - q.y || p.x - q.x);
  if (!areas.length) return { comparable: true, areas: [] };

  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(b, 0, 0);
  ctx.strokeStyle = '#d9381e'; ctx.lineWidth = Math.max(3, Math.round(w / 480)); ctx.setLineDash([12, 6]);
  for (const p of areas) ctx.strokeRect((p.x / 100) * w - 4, (p.y / 100) * h - 4, (p.w / 100) * w + 8, (p.h / 100) * h + 8);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return { comparable: true, areas: areas.slice(0, maxAreas), more: Math.max(0, areas.length - maxAreas), image: btoa(text) };
}

const typeOf = (data) => (data[0] === 0x89 ? 'png' : data[0] === 0xff ? 'jpeg' : 'webp');
const dataUrl = async (path) => { const data = await readFile(path); return `data:image/${typeOf(data)};base64,${data.toString('base64')}`; };

// pairs: [{ before, after, marks, out }]. 브라우저는 한 번만 열고, 하나가 실패해도 나머지는 계속 비교한다.
export async function diffShots(pairs, { tooMuch = TOO_MUCH } = {}) {
  if (!pairs.length) return [];
  const failed = (error) => ({ comparable: false, reason: `비교하지 못함: ${String(error.message).split('\n')[0]}`, areas: [], image: '' });
  try {
    return await withPage(async (page) => {
      const results = [];
      for (const { before, after, marks = [], out } of pairs) {
        try {
          const result = await page.run(compare, await dataUrl(before), await dataUrl(after), marks, tooMuch, MAX_AREAS);
          const image = result.image ? out : '';
          if (image) await writeFile(out, Buffer.from(result.image, 'base64'));
          else await rm(out, { force: true });
          results.push({ comparable: result.comparable, reason: result.reason ?? '', areas: result.areas ?? [], more: result.more ?? 0, image });
        } catch (error) { results.push(failed(error)); }
      }
      return results;
    });
  } catch (error) {
    return pairs.map(() => failed(error));
  }
}
