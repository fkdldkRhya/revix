// 안내문의 예시와 명령이 실제 검사와 명령에서 그대로 통하는지 본다. 안내문만 바뀌고 코드가 남거나 그 반대가 되는 일을 막는다.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateLinks, validateSpecPatch, validateSubmission } from '../skill/revix/scripts/schema.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const SKILL = read('skill/revix/SKILL.md');
const FORMAT = read('skill/revix/references/submission.md');
const FIRST = read('skill/revix/references/first-spec.md');
const EASY = read('skill/revix/references/easy-spec.md');
const [submission, spec, easy, links] = [...FORMAT.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => JSON.parse(m[1]));

test('양식 예시가 검사를 통과한다', () => {
  const box = { x: 1, y: 1, w: 10, h: 10 };
  const doc = structuredClone(submission);
  // 저장소 정보와 번호 위치는 collect와 shot이 채우는 값이다.
  for (const c of doc.changes) c.items.forEach((item) => { item.before = box; item.after = box; });
  doc.changes[0].files = ['src/pages/order/OrderForm.jsx'];
  doc.repo = { name: 'web', remote: 'example.com/a/web', branch: 'main', from: '', to: 'a'.repeat(40), files: ['src/pages/order/OrderForm.jsx', 'README.md'],
    commits: [{ sha: `a1b2c3d${'0'.repeat(33)}`, author: '김개발', email: 'kim@example.com', date: '2026-12-22T10:00:00+09:00', subject: '저장 버튼 고정' }] };
  assert.deepEqual(validateSubmission(doc).errors, []);
  assert.deepEqual(validateSpecPatch(spec).errors, []);
  assert.deepEqual(validateSpecPatch(easy).errors, []);
  assert.deepEqual(validateLinks(links.links.map((l) => ({ ...l, was: [] }))).errors, []);
});

test('안내문에 나온 명령과 참고 파일이 실제로 있다', () => {
  const help = spawnSync(process.execPath, [join(ROOT, 'skill/revix/scripts/revix.mjs')], { encoding: 'utf8' }).stdout;
  const known = new Set([...help.matchAll(/^ {2}([a-z][a-z-]*)/gm)].map((m) => m[1]).concat([...help.matchAll(/ \/ ([a-z-]+)/g)].map((m) => m[1])));
  for (const [name, text] of [['SKILL.md', SKILL], ['submission.md', FORMAT], ['first-spec.md', FIRST], ['easy-spec.md', EASY], ['README.md', read('README.md')]]) {
    for (const [, command] of text.matchAll(/(?:`revix|^revix|revix\.mjs) ([a-z][a-z-]*)/gm)) assert.ok(known.has(command) || command === 'start', `${name}: ${command} 명령이 없습니다`);
  }
  for (const [, file] of SKILL.matchAll(/`(references\/[\w-]+\.md)`/g)) assert.ok(existsSync(join(ROOT, 'skill/revix', file)), file);
});

test('스킬 안내문이 길어지지 않는다', () => {
  assert.ok(Buffer.byteLength(SKILL) <= 20313, '자세한 양식은 references로 옮기세요');
});
