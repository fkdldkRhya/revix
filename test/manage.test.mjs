import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../server/app.mjs';
import { createBackup } from '../server/backup.mjs';
import { hashPassword, hashToken } from '../server/auth.mjs';
import { now, openDb } from '../server/db.mjs';

console.log = console.warn = () => {};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let dir, db, server, base, backup, projectId, matched, differs;
const ids = { admin: 1, kim: 2, lee: 3 };

const call = async (who, method, path, body) => {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(base + path, { method, headers: { Authorization: `Bearer ${who}` }, body: raw ? body : body && JSON.stringify(body) });
  return { status: res.status, headers: res.headers, body: res.headers.get('content-type').includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
};
const item = (extra) => ({ title: '저장 버튼', why: '저장 버튼이 안 보여 저장을 빠뜨렸습니다.', what: '버튼을 위쪽에 고정했습니다.', effect: '언제든 저장할 수 있습니다.',
  source: 'developer', sourceNote: '김개발 답변', specStatus: 'match', devNote: '내부함수Foo 이동', ...extra });
const submit = (to, title, extra) => call('kim', 'POST', `/api/projects/${projectId}/submissions`, {
  version: '1.0', repo: { remote: 'git@git.co:a/b.git', branch: 'main', from: '', to, files: ['a.js'], commits: [{ sha: to, subject: 's' }], working: {} }, excluded: [],
  changes: [{ feature: 'F-001', title, kind: 'change', before: { note: '전에는 아래에 있었습니다.', noShot: 'same' }, after: { note: '=1+1 위쪽에 있습니다.', noShot: 'same' }, items: [item(extra)], files: ['a.js'], commits: [to] }] });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'revix-m-'));
  db = openDb(dir);
  const hash = await hashPassword('test-pass-1');
  for (const [name, id] of Object.entries(ids)) {
    db.run('INSERT INTO users (id, login_id, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, name, { admin: '관리자', kim: '김개발', lee: '이개발' }[name], hash, name === 'admin' ? 'admin' : 'member', now());
    db.run("INSERT INTO sessions VALUES (?, ?, '9999')", hashToken(name), id);
  }
  backup = createBackup({ db, dataDir: dir, keep: 2 });
  server = createApp({ db, dataDir: dir, backup });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
  projectId = (await call('kim', 'POST', '/api/projects', { name: '주문 100%' })).body.id;
  await call('kim', 'PUT', `/api/projects/${projectId}/spec`, { baseRev: 0, note: '처음', upsert: [{ group: '주문', name: '등록', description: '주문을 등록한다', screen: '주문 > 등록', rules: ['수량은 1 이상이어야 한다'] }] });
  matched = (await submit('aaa', '저장 버튼 이동')).body.changeIds[0];
  differs = (await submit('bbb', '조회 기간 제한', { specStatus: 'mismatch', specNote: '명세서에 기간 제한이 없습니다.' })).body.changeIds[0];
});
after(() => { server.close(); server.closeAllConnections(); db.close(); rmSync(dir, { recursive: true }); });
const project = async () => (await call('lee', 'GET', '/api/tree')).body.projects.find((p) => p.id === projectId);

test('명세 차이는 담당자가 처리하고, 그대로 둘 때는 이유가 필요하다', async () => {
  assert.equal((await project()).openMismatches, 1);
  const url = `/api/changes/${differs}/review`;
  assert.equal((await call('lee', 'PUT', url, { status: 'spec' })).status, 403);
  assert.equal((await call('kim', 'PUT', url, { status: 'accept' })).status, 400);
  assert.equal((await call('kim', 'PUT', url, { status: 'toString' })).status, 400);
  assert.equal((await call('kim', 'PUT', `/api/changes/${matched}/review`, { status: 'spec' })).status, 400);
  assert.equal((await call('kim', 'PUT', url, { status: 'accept', note: '고객사와 합의했습니다' })).status, 200);
  assert.equal((await project()).openMismatches, 0);
  const row = (await call('lee', 'GET', '/api/mismatches')).body.changes[0];
  assert.deepEqual([row.review, row.reviewer, row.differences], ['accept', '김개발', ['명세서에 기간 제한이 없습니다.']]);
  await call('kim', 'PUT', url, { status: 'open' });
  assert.equal((await project()).openMismatches, 1);
});

test('확인과 댓글은 누구나 남기고, 댓글은 본인과 관리자만 지운다', async () => {
  const url = `/api/changes/${matched}`;
  await call('lee', 'PUT', `${url}/check`);
  await call('lee', 'PUT', `${url}/check`);
  assert.equal((await call('lee', 'POST', `${url}/comments`, { body: '  ' })).status, 400);
  const { id } = (await call('lee', 'POST', `${url}/comments`, { body: '<b>언제 반영되나요?</b>' })).body;
  const seen = (await call('kim', 'GET', `${url}/feedback`)).body;
  assert.deepEqual([seen.checks.map((c) => c.name), seen.comments[0].body, seen.comments[0].canDelete], [['이개발'], '<b>언제 반영되나요?</b>', false]);
  assert.equal((await call('kim', 'GET', '/api/recent')).body.changes.find((c) => c.id === matched).commentCount, 1);
  assert.equal((await call('kim', 'DELETE', `/api/comments/${id}`)).status, 403);
  assert.equal((await call('lee', 'DELETE', `/api/comments/${id}`)).status, 200);
  await call('lee', 'DELETE', `${url}/check`);
  assert.equal((await call('kim', 'GET', `${url}/feedback`)).body.checks.length, 0);
});

test('검색은 이유와 명세서까지 찾고, 특수 문자와 칸 이름에는 걸리지 않는다', async () => {
  const find = async (q) => (await call('lee', 'GET', `/api/search?q=${encodeURIComponent(q)}`)).body;
  assert.deepEqual((await find('빠뜨렸 조회')).changes.map((c) => c.id), [differs]);
  assert.equal((await find('specStatus')).changes.length, 0);
  assert.equal((await find('100%')).changes.length, 2);
  assert.equal((await find('1%0')).changes.length, 0);
  assert.equal((await find("'); DROP TABLE changes;--")).changes.length, 0);
  assert.equal((await find('수량')).features[0].code, 'F-001');
  assert.equal((await find('   ')).changes.length, 0);
});

test('명세서 두 판의 차이를 보여준다', async () => {
  await call('kim', 'PUT', `/api/projects/${projectId}/spec`, { baseRev: 1, note: '고침', upsert: [
    { code: 'F-001', group: '주문', name: '등록', description: '새 주문을 등록한다', rules: ['수량은 2 이상이어야 한다'] }, { group: '주문', name: '취소', description: '주문을 취소한다', screen: '화면 없음', rules: ['출고한 주문은 취소할 수 없다'] }] });
  const { body } = await call('lee', 'GET', `/api/projects/${projectId}/diff/1-2`);
  assert.deepEqual(body.added.map((f) => f.name), ['취소']);
  assert.deepEqual([body.changed[0].fields[0].before, body.changed[0].rulesAdded, body.changed[0].rulesRemoved], ['주문을 등록한다', ['수량은 2 이상이어야 한다'], ['수량은 1 이상이어야 한다']]);
  assert.equal((await call('lee', 'GET', `/api/projects/${projectId}/diff/1-9`)).status, 404);
  assert.equal((await call('lee', 'GET', `/api/projects/${projectId}/revisions`)).body.revisions.length, 2);
});

test('고객용 보고서에는 내부 내용이 없고, 확정해야 엑셀로 내보낸다', async () => {
  const d = new Date();
  const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const body = { title: '월간 "보고"', projectIds: [projectId], from: today, to: today, audience: 'customer' };
  assert.equal((await call('lee', 'POST', '/api/reports', body)).status, 403);
  assert.equal((await call('kim', 'POST', '/api/reports', { ...body, from: '2026-02-31' })).status, 400);
  assert.equal((await call('kim', 'POST', '/api/reports', { ...body, from: '2001-01-01', to: '2001-01-02' })).status, 400);
  const { id } = (await call('kim', 'POST', '/api/reports', body)).body;
  const url = `/api/reports/${id}`;
  const seen = (await call('lee', 'GET', url)).body;
  assert.equal(seen.changes.length, 2);
  assert.doesNotMatch(JSON.stringify(seen.changes), /내부함수Foo|김개발|기간 제한이 없습니다|devNote/);
  assert.equal((await call('kim', 'GET', `${url}/xlsx`)).status, 409);
  assert.equal((await call('lee', 'PATCH', url, { summary: 'x' })).status, 403);
  assert.equal((await call('kim', 'PATCH', url, { excluded: [matched, differs], final: true })).status, 400);
  assert.equal((await call('kim', 'PATCH', url, { summary: '요약입니다', excluded: [differs], final: true })).status, 200);
  assert.equal((await call('kim', 'PATCH', url, { summary: '다시' })).status, 409);
  const file = await call('lee', 'GET', `${url}/xlsx`);
  assert.equal(file.status, 200);
  const path = join(dir, 'r.xlsx');
  writeFileSync(path, file.body);
  if (process.platform !== 'win32') {
    execFileSync('unzip', ['-tq', path]);
    const sheet = execFileSync('unzip', ['-p', path, 'xl/worksheets/sheet2.xml'], { encoding: 'utf8' });
    assert.match(sheet, /저장 버튼 이동/);
    assert.doesNotMatch(sheet, /조회 기간 제한/);
  }
  const inside = (await call('kim', 'POST', '/api/reports', { ...body, audience: 'internal' })).body.id;
  assert.match(JSON.stringify((await call('kim', 'GET', `/api/reports/${inside}`)).body.changes), /기간 제한이 없습니다/);
});

test('인수인계는 관리자만 하고 담당 기간이 남는다', async () => {
  const body = { fromId: ids.kim, toId: ids.lee, projectIds: [projectId] };
  assert.equal((await call('kim', 'POST', '/api/handover', body)).status, 403);
  assert.equal((await call('admin', 'POST', '/api/handover', body)).body.count, 1);
  assert.deepEqual((await project()).memberIds, [ids.lee]);
  const { members } = (await call('lee', 'GET', `/api/projects/${projectId}/members`)).body;
  assert.deepEqual(members.map((m) => [m.name, !!m.endedAt]), [['이개발', false], ['김개발', true]]);
  assert.equal((await call('admin', 'POST', '/api/handover', body)).status, 409);
  assert.equal((await submit('ccc', '넘긴 뒤')).status, 403);
});

test('활동 기록은 관리자만 보고 삭제한 이력도 남는다', async () => {
  await call('admin', 'DELETE', `/api/changes/${differs}`);
  assert.equal((await call('kim', 'GET', '/api/activity')).status, 403);
  const { entries } = (await call('admin', 'GET', '/api/activity')).body;
  assert.deepEqual([entries[0].action, entries[0].detail, entries[0].user], ['이력 삭제', '조회 기간 제한', '관리자']);
  assert.ok(entries.some((e) => e.action === '인수인계'));
  assert.ok((await call('admin', 'GET', `/api/activity?before=${entries[0].id}`)).body.entries.every((e) => e.id < entries[0].id));
});

test('백업은 DB와 이미지를 모두 담고 오래된 것을 지운다', async () => {
  const image = (await call('lee', 'PUT', '/api/images', PNG)).body.id;
  const store = join(dir, 'backups');
  assert.equal((await call('kim', 'POST', '/api/backup')).status, 403);
  assert.equal((await call('admin', 'POST', '/api/backup')).body.backups.length, 1);
  for (const day of ['2020-01-01', '2020-01-02']) writeFileSync(join(store, `revix-${day}.db`), '');
  await Promise.all([backup.run(), backup.run()]);
  const files = readdirSync(store).filter((f) => f.endsWith('.db')).sort();
  assert.deepEqual([files.length, files[0]], [2, 'revix-2020-01-02.db']);
  assert.ok(existsSync(join(store, 'images', image)));
  const copy = new DatabaseSync(join(store, files[1]), { readOnly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM changes').get().n, 1);
  assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  copy.close();
});
