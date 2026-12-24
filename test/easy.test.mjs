// 명세서를 쉽게 읽게 하는 칸(규칙 묶음, 예시, 화면 이름)이 저장되고 이어지는지 본다.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openDb } from '../server/db.mjs';
import { validateSpecPatch } from '../skill/revix/scripts/schema.mjs';
import { codeIn, feature, startCli, startServer } from './helper.mjs';

const example = { input: '제품 종류', output: '전압', choices: ['110V', '220V'], cases: [
  { value: '냉장고', result: ['220V'], note: '220V만 고를 수 있다.' }, { value: '선풍기', result: ['110V', '220V'], note: '둘 다 고를 수 있다.' }] };
const names = [{ plain: '먼저 고른 값', label: '상위 구분' }];
const rules = ['정해 둔 값만 고를 수 있다', { text: '모든 규칙에서 되는 값만 남는다', example: '220V만 남는다' }, { text: '권한이 있어야 고칠 수 있다', kind: 'access' }];

async function withProject(work) {
  const s = await startServer();
  try {
    const me = s.user('admin', '관리자', 'admin');
    const { body: { id } } = await s.call(me, 'POST', '/api/projects', { name: '예제' });
    const push = (baseRev, ...upsert) => s.call(me, 'PUT', `/api/projects/${id}/spec`, { baseRev, note: '고침', upsert, remove: [] });
    const get = async (path) => (await s.call(me, 'GET', path)).body;
    await work({ ...s, me, id, push, get, one: async () => (await get(`/api/projects/${id}/features/F-001`)).feature });
  } finally { s.stop(); }
}

test('규칙은 글자로 돌려주고, 글자로만 다시 보내도 묶음과 예시가 남는다', () => withProject(async ({ push, one }) => {
  assert.equal((await push(0, feature('연결 규칙', { rules, example, names }))).status, 200);
  const saved = await one();
  assert.deepEqual(saved.rules, ['정해 둔 값만 고를 수 있다', '모든 규칙에서 되는 값만 남는다', '권한이 있어야 고칠 수 있다']);
  assert.deepEqual(saved.ruleNotes, [{ rule: '모든 규칙에서 되는 값만 남는다', kind: 'core', example: '220V만 남는다' }, { rule: '권한이 있어야 고칠 수 있다', kind: 'access' }]);
  assert.deepEqual([saved.example, saved.names], [example, names]);

  // 이전 스킬은 글자만 보낸다. 고친 규칙의 것만 사라진다.
  await push(1, { code: 'F-001', rules: ['정해 둔 값만 고를 수 있다', '모든 규칙에서 되는 값만 남는다', '권한이 있어야 지울 수 있다'] });
  assert.deepEqual((await one()).ruleNotes.map((n) => n.rule), ['모든 규칙에서 되는 값만 남는다']);
  assert.deepEqual((await one()).example, example);
  // 이름만 고치면 나머지는 그대로다. 객체로 보내면 떼고, null과 []은 지운다.
  await push(2, { code: 'F-001', name: '값 연결' });
  assert.equal((await one()).ruleNotes.length, 1);
  await push(3, { code: 'F-001', rules: [{ text: '모든 규칙에서 되는 값만 남는다' }], example: null, names: [] });
  const bare = await one();
  assert.deepEqual([bare.ruleNotes, bare.example, bare.names], [[], null, []]);
}));

test('판 비교와 검색에 묶음, 예시, 화면 이름이 나온다', () => withProject(async ({ push, get, id }) => {
  await push(0, feature('연결 규칙', { rules: ['권한이 있어야 고칠 수 있다'] }));
  await push(1, { code: 'F-001', rules: [{ text: '권한이 있어야 고칠 수 있다', kind: 'access' }], example, names });
  await push(2, feature('다른 기능', { example }));
  const { changed: [f] } = await get(`/api/projects/${id}/diff/1-2`);
  assert.deepEqual([f.rulesRemoved, f.rulesAdded], [['권한이 있어야 고칠 수 있다'], ['[권한과 변경 이력] 권한이 있어야 고칠 수 있다']]);
  assert.deepEqual(f.fields.map((x) => x.label), ['예시', '화면에 적힌 이름']);
  assert.match((await get(`/api/projects/${id}/diff/2-3`)).added[0].rules.join('\n'), /예시: 제품 종류/);
  assert.deepEqual((await get(`/api/search?q=${encodeURIComponent('상위 구분')}`)).features.map((x) => x.code), ['F-001']);
  assert.deepEqual((await get('/api/search?q=choices')).features, []);
}));

test('잘못 쓴 예시와 묶음은 받지 않는다', () => {
  const errors = (extra) => validateSpecPatch({ baseRev: 0, note: '처음', upsert: [feature('기능', extra)] }).errors.join('\n');
  assert.equal(errors({ example, names, rules }), '');
  assert.match(errors({ example: { ...example, cases: example.cases.slice(0, 1) } }), /2개 이상/);
  assert.match(errors({ example: { ...example, choices: ['110V'] } }), /choices에 없는 값/);
  assert.match(errors({ rules: [{ text: '고칠 수 있다', kind: 'constructor' }] }), /core \| block/);
  assert.match(errors({ rules: ['고칠 수 있다', { text: '고칠 수 있다', kind: 'use' }] }), /중복된 규칙/);
  assert.match(errors({ rules: [{ kind: 'use' }] }), /필수 입력/);
});

test('0.7.0 DB의 명세서를 그대로 읽고 고친다', () => withProject(async ({ push, one, dir, db, id, get }) => {
  await push(0, feature('연결 규칙'));
  db.run("UPDATE spec_revisions SET features = json_remove(features, '$[0].ruleNotes', '$[0].example', '$[0].names')");
  const old = join(dir, 'data', 'revix.db');
  const raw = new DatabaseSync(old);
  raw.exec('ALTER TABLE features DROP COLUMN guide');
  raw.close();
  openDb(join(dir, 'data')).close();
  assert.deepEqual((await one()).ruleNotes, []);
  assert.equal((await push(1, { code: 'F-001', rules, names })).status, 200);
  assert.equal((await get(`/api/projects/${id}/diff/1-2`)).changed.length, 1);
}));

test('승인 화면에 모두 나오고, 읽기 어려운 곳은 알리기만 한다', async () => {
  const s = await startCli();
  try {
    s.commit('a.txt', '1', '처음');
    const { specFile } = await s.json('spec');
    const many = Array.from({ length: 7 }, (_, i) => `상위 구분 ${i}번을 고를 수 있다`);
    const write = (spec) => writeFileSync(specFile, JSON.stringify(spec));
    write({ baseRev: 0, note: '처음', skipped: [], upsert: [{ ...feature('연결 규칙', { rules: [...many, ...rules.slice(1)], example, names }), files: ['a.txt'], checked: 'code' }] });
    const shown = await s.cli('spec-check');
    assert.match(shown, /\[권한과 변경 이력\] 권한이 있어야[\s\S]*냉장고 → 220V[\s\S]*먼저 고른 값 = 상위 구분/);
    assert.match(shown, /규칙이 8개입니다[\s\S]*"상위 구분"이\(가\) 본문에/);
    await s.cli('spec-push', '--confirm', codeIn(shown));

    // 버튼 이름으로 묶은 말은 괜찮고, 같은 화면 이름을 다르게 부르면 알린다.
    write({ baseRev: 1, note: '다음', upsert: [{ ...feature('다른 기능', { rules: ['「상위 구분」를 누를 수 있다'], names: [{ plain: '앞의 값', label: '상위 구분' }] }) }, { code: 'F-001', rules: [{ text: '권한이 있어야 고칠 수 있다', kind: 'block' }] }] });
    const next = await s.cli('spec-check');
    assert.match(next, /연결 규칙에서는 "먼저 고른 값"/);
    assert.doesNotMatch(next, /본문에 그대로/);
    assert.match(next, /삭제된 규칙: \[권한과[\s\S]*추가된 규칙: \[저장이 막히거나/);
    await s.cli('spec-push', '--confirm', codeIn(next));
    assert.equal((await s.json('spec')).features.find((f) => f.code === 'F-001').ruleNotes[0].kind, 'block');
  } finally { s.stop(); }
});
