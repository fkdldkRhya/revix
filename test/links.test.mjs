import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { change, feature, startServer } from './helper.mjs';

console.log = () => {};
const R1 = 'git@example.com:a/web.git';
const R2 = 'https://example.com/a/api.git';
let s, admin, kim, lee, id;
const files = async (remote) => (await s.call(kim, 'GET', `/api/projects/${id}/feature-files?remote=${encodeURIComponent(remote)}`)).body;
const push = (who, links, remote = R1) => s.call(who, 'PUT', `/api/projects/${id}/feature-files`, { remote, links });
const submit = (to, changes, extra = {}) => s.call(kim, 'POST', `/api/projects/${id}/submissions`, { version: 'v1', changes, repo: { remote: R1, to, files: changes.flatMap((c) => c.files), commits: [{ sha: to, subject: 's' }] }, ...extra });

before(async () => {
  s = await startServer();
  admin = s.user('admin', '관리자', 'admin');
  kim = s.user('kim', '김개발');
  lee = s.user('lee', '이개발');
  id = (await s.call(kim, 'POST', '/api/projects', { name: '주문', remote: R1 })).body.id;
  const res = await s.call(kim, 'PUT', `/api/projects/${id}/spec`, { baseRev: 0, note: '처음', remote: R1, upsert: [feature('등록', { files: ['src/order/**', 'src/a.js'] }), feature('조회')] });
  assert.equal(res.status, 200);
});
after(() => s.stop());

test('근거 파일은 저장소별로 나뉘고, 보내지 않은 기능은 그대로다', async () => {
  assert.deepEqual(await files(R1), { filled: true, basis: [{ code: 'F-001', files: ['src/order/**', 'src/a.js'] }], history: [] });
  assert.deepEqual(await files(R2), { filled: false, basis: [], history: [] });
  assert.equal((await s.call(kim, 'PUT', `/api/projects/${id}/spec`, { baseRev: 1, note: '이름', remote: R1, upsert: [{ code: 'F-001', name: '주문 등록' }] })).status, 200);
  assert.equal((await files(R1)).basis[0].files.length, 2);
  assert.ok(!JSON.stringify((await s.call(kim, 'GET', `/api/projects/${id}/spec`)).body).includes('src/order'));
});

test('근거 파일만 바꾸는 명세는 거절하고, 담당자가 아니면 바꿀 수 없다', async () => {
  const res = await s.call(kim, 'PUT', `/api/projects/${id}/spec`, { baseRev: 2, note: '파일만', remote: R1, upsert: [{ code: 'F-001', files: ['x'] }] });
  assert.equal(res.status, 422);
  assert.match(res.body.errors[0], /files-push/);
  assert.equal((await push(lee, [{ code: 'F-002', was: [], files: ['b.js'] }])).status, 403);
  assert.equal((await push(kim, [{ code: 'F-002', was: [], files: ['b.js'] }], '')).status, 400);
  assert.equal((await push(kim, [{ code: 'F-999', was: [], files: ['b.js'] }])).status, 422);
  assert.equal((await push(kim, [{ code: 'F-002', files: ['b.js'] }])).status, 422);
});

test('동료가 먼저 고쳤으면 하나도 저장하지 않고 알린다', async () => {
  const stale = await push(kim, [{ code: 'F-002', was: [], files: ['b.js'] }, { code: 'F-001', was: ['src/a.js'], files: [] }]);
  assert.equal(stale.status, 409);
  assert.equal((await files(R1)).basis.length, 1);
  assert.equal((await push(kim, [{ code: 'F-002', was: [], files: ['b.js'] }, { code: 'F-001', was: ['src/a.js', 'src/order/**'], files: ['c.js'] }])).status, 200);
  assert.deepEqual((await files(R1)).basis, [{ code: 'F-001', files: ['c.js'] }, { code: 'F-002', files: ['b.js'] }]);
  assert.equal((await s.call(kim, 'GET', `/api/projects/${id}/spec`)).body.rev, 2);
});

test('해당하는 기능이 없는 저장소는 빈 목록으로 마칠 수 있다', async () => {
  assert.equal((await push(kim, [], R2)).status, 200);
  assert.deepEqual(await files(R2), { filled: true, basis: [], history: [] });
});

test('지난 이력에서 연결을 세고, 이력을 지우거나 기능을 지우면 사라진다', async () => {
  const first = await submit('a1', [change('F-001', ['x.js', 'y.js'])]);
  assert.equal(first.status, 200);
  const second = await submit('a2', [change('F-001', ['x.js']), change('F-002', ['x.js'])], { version: 'v2', spec: { baseRev: 2, note: '규칙', upsert: [{ code: 'F-002', name: '주문 조회', files: ['z.js'] }] } });
  assert.equal(second.status, 200);
  assert.deepEqual((await files(R1)).history, [{ code: 'F-001', path: 'x.js', count: 2 }, { code: 'F-001', path: 'y.js', count: 1 }, { code: 'F-002', path: 'x.js', count: 1 }]);
  assert.deepEqual((await files(R1)).basis[1].files, ['z.js']);
  assert.deepEqual((await files(R2)).history, []);
  await s.call(kim, 'DELETE', `/api/changes/${first.body.changeIds[0]}`);
  assert.deepEqual((await files(R1)).history.map((h) => [h.code, h.count]), [['F-001', 1], ['F-002', 1]]);
  await s.call(kim, 'PUT', `/api/projects/${id}/spec`, { baseRev: 3, note: '삭제', remove: ['F-002'] });
  assert.deepEqual((await files(R1)).history.map((h) => h.code), ['F-001']);
  assert.deepEqual((await files(R1)).basis.map((b) => b.code), ['F-001']);
});

test('등록 기록에는 등록한 커밋 번호가 모두 있다', async () => {
  const { body } = await s.call(kim, 'GET', `/api/projects/${id}/recorded?remote=${encodeURIComponent(R1)}`);
  assert.deepEqual(body[0].commits, ['a2']);
});
