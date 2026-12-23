import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// 이 PC의 실제 ~/.revix를 쓰지 않도록 불러오기 전에 바꾼다.
const dir = mkdtempSync(join(tmpdir(), 'revix-diff-'));
process.env.HOME = process.env.USERPROFILE = dir;
const { browserPath } = await import('../skill/revix/scripts/browser.mjs');
const { withPage } = await import('../skill/revix/scripts/chrome.mjs');
const { diffShots } = await import('../skill/revix/scripts/diff.mjs');
const skip = !browserPath() && '브라우저 없음';
const at = (name) => join(dir, `${name}.png`);

// 글자와 상자가 있는 800×600 화면을 그린다.
const draw = async (page, name, body) => {
  await page.send('Page.enable');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 800, height: name.startsWith('tall') ? 700 : 600, deviceScaleFactor: 1, mobile: false });
  await page.run((html) => { document.body.innerHTML = html; }, `<style>body{margin:0;font:16px sans-serif;background:#fff}div{position:absolute}</style><div style="left:20px;top:20px">주문 등록 화면입니다</div>${body}`);
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(at(name), Buffer.from(data, 'base64'));
};
const box = (x, y, color = '#246') => `<div style="left:${x}px;top:${y}px;width:80px;height:30px;background:${color}"></div>`;

before(async () => {
  if (skip) return;
  await withPage(async (page) => {
    await draw(page, 'base', box(400, 300));
    await draw(page, 'moved', box(400, 300) + box(80, 480));
    await draw(page, 'both', box(400, 300, '#a33') + box(80, 480));
    await draw(page, 'soft', `${box(400, 300)}<div style="left:600px;top:60px;width:160px;height:90px;background:#f0f0f4"></div>`);
    await draw(page, 'shifted', `<style>div{transform:translateX(.2px)}</style>${box(400, 300)}`);
    await draw(page, 'other', '<div style="inset:0;background:#123"></div>');
    await draw(page, 'long', `${box(400, 300)}<div style="left:80px;top:120px;width:80px;height:380px;background:#246"></div>`);
    await draw(page, 'tall', box(400, 300));
  });
});
after(() => rmSync(dir, { recursive: true, force: true }));
const run = async (b, marks = [], a = 'base') => (await diffShots([{ before: at(a), after: at(b), marks, out: at(`${b}.diff`) }]))[0];

test('번호 밖에서 달라진 곳을 위치와 함께 알려주고 그림을 남긴다', { skip }, async () => {
  const result = await run('both', [{ x: 50, y: 50, w: 10, h: 5 }]);
  assert.equal(result.comparable, true);
  assert.equal(result.areas.length, 1);
  const [area] = result.areas;
  assert.ok(Math.abs(area.x - 10) < 1.5 && Math.abs(area.y - 80) < 1.5 && Math.abs(area.w - 10) < 2.5, JSON.stringify(area));
  assert.ok(existsSync(result.image));
  assert.equal((await run('both')).areas.length, 2);
});

test('같은 그림과 번호 안의 변화, 글자 가장자리의 흔들림은 알리지 않는다', { skip }, async () => {
  assert.deepEqual((await run('base')).areas, []);
  assert.deepEqual((await run('moved', [{ x: 9, y: 79, w: 12, h: 7 }])).areas, []);
  assert.deepEqual((await run('shifted')).areas, []);
  assert.equal((await run('soft')).areas.length, 1);
});

test('번호를 붙인 곳에 바로 이어진 변화도 번호 밖이면 알린다', { skip }, async () => {
  const { areas } = await run('long', [{ x: 10, y: 20, w: 10, h: 5 }]);
  assert.equal(areas.length, 1);
  assert.ok(areas[0].y > 25 && areas[0].y + areas[0].h > 80, JSON.stringify(areas));
});

test('크기가 다르거나 대부분 달라졌거나 파일이 깨졌으면 까닭을 알려준다', { skip }, async () => {
  assert.match((await run('tall')).reason, /크기가 다름/);
  assert.match((await run('other')).reason, /같은 화면으로 보기 어려움/);
  writeFileSync(at('broken'), 'x');
  const [bad, good] = await diffShots([{ before: at('base'), after: at('broken'), out: at('x') }, { before: at('base'), after: at('base'), out: at('y') }]);
  assert.match(bad.reason, /비교하지 못함/);
  assert.equal(good.comparable, true);
});

test('브라우저를 열 수 없으면 멈추지 않고 까닭을 돌려준다', () => {
  const code = `import { diffShots } from ${JSON.stringify(new URL('../skill/revix/scripts/diff.mjs', import.meta.url).href)};
    console.log(JSON.stringify(await diffShots([{ before: 'a', after: 'b', out: 'c' }])));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', cwd: fileURLToPath(new URL('.', import.meta.url)), env: { ...process.env, REVIX_CHROME: join(dir, 'none') } });
  assert.equal(JSON.parse(out)[0].comparable, false);
});
