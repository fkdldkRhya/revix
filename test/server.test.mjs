import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.mjs';
import { DatabaseSync } from 'node:sqlite';
import { needsSetup, openDb } from '../server/db.mjs';
import { createStore } from '../server/store.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
// 서버 로그가 표준 출력으로 나가면 테스트 실행기의 내부 통신과 섞인다.
console.log = console.warn = () => {};

let dir, db, server, base, admin, kim, lee, kimId, projectId, image;

const call = async (key, method, path, body) => {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(base + path, {
    method,
    headers: { ...(key && { Authorization: `Bearer ${key}` }), ...(body && !raw && { 'Content-Type': 'application/json' }) },
    body: raw ? body : body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const login = (loginId, password, client = 'cli') => call(null, 'POST', '/api/login', { loginId, password, client });

// fetch는 Host를 바꿀 수 없어서 직접 보낸다.
const setup = (headers = {}) => new Promise((done, fail) => {
  const req = request(`${base}/api/setup`, { method: 'POST', headers: { 'x-revix': '1', ...headers } }, (res) => { res.resume(); done({ status: res.statusCode }); });
  req.on('error', fail);
  req.end(JSON.stringify({ loginId: 'Admin', name: '관리자', password: 'admin-pass-1' }));
});

// 관리자가 계정을 만들고, 본인이 첫 비밀번호를 바꾼 뒤, 도구로 로그인한다.
async function join1(loginId, name) {
  assert.equal((await call(admin, 'POST', '/api/users', { loginId, name, password: 'first-pass-1' })).status, 200);
  assert.equal((await login(loginId, 'first-pass-1')).status, 403);
  const web = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ loginId, password: 'first-pass-1' }) });
  const headers = { cookie: web.headers.get('set-cookie').split(';')[0], 'x-revix': '1' };
  assert.equal((await fetch(`${base}/api/tree`, { headers })).status, 403);
  const changed = await fetch(`${base}/api/password`, { method: 'POST', headers, body: JSON.stringify({ current: 'first-pass-1', next: 'my-own-pass' }) });
  assert.equal(changed.status, 200);
  return (await login(loginId, 'my-own-pass')).body.token;
}

const item = (extra = {}) => ({
  title: '저장 버튼 위치', why: '품목이 많으면 저장 버튼이 안 보여 저장을 빠뜨렸습니다.', what: '버튼을 위쪽에 고정했습니다.',
  effect: '언제든 저장할 수 있습니다.', source: 'developer', sourceNote: '김개발 답변', specStatus: 'match',
  before: { x: 1, y: 2, w: 3, h: 4 }, after: { x: 1, y: 2, w: 3, h: 4 }, ...extra,
});
const doc = (extra = {}, change = {}) => ({
  version: '1.0.0',
  repo: { remote: 'git@git.co:a/b.git', branch: 'main', from: '', to: 'aaa', files: ['a.js', 'lock'], commits: [{ sha: 'aaa', subject: 's' }], working: {} },
  changes: [{ feature: 'F-001', title: '저장 버튼 이동', kind: 'change', before: { image }, after: { image }, items: [item()], files: ['a.js'], commits: ['aaa'], ...change }],
  excluded: [{ files: ['lock'], reason: '자동 생성 파일' }],
  ...extra,
});

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'revix-'));
  db = openDb(dir);
  server = createApp({ db, dataDir: dir });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await setup({ 'x-forwarded-for': '10.0.0.9' })).status, 403);
  assert.equal((await setup({ host: 'evil.example' })).status, 403);
  assert.equal((await setup()).status, 200);
  assert.equal((await setup()).status, 409);
  admin = (await login('admin', 'admin-pass-1')).body.token;
  kim = await join1('kim', '김개발');
  lee = await join1('lee', '이개발');
  kimId = (await call(kim, 'GET', '/api/me')).body.user.id;
  projectId = (await call(kim, 'POST', '/api/projects', { name: '주문', remote: 'https://u:t@git.co/A/b.git' })).body.id;
  image = (await call(kim, 'PUT', '/api/images', PNG)).body.id;
  await call(kim, 'PUT', `/api/projects/${projectId}/spec`, { baseRev: 0, note: '처음', upsert: [{ group: '주문', name: '등록', description: '주문을 등록한다', screen: '주문 > 등록', rules: ['수량은 1 이상이어야 한다'] }] });
});
after(() => { server.close(); server.closeAllConnections(); db.close(); rmSync(dir, { recursive: true }); });

test('로그인하지 않으면 조회할 수 없고 저장소 주소의 계정 정보는 남지 않는다', async () => {
  assert.equal((await call(null, 'GET', '/api/tree')).status, 401);
  assert.equal((await call(null, 'GET', `/api/images/${image}`)).status, 401);
  const { projects } = (await call(lee, 'GET', '/api/tree')).body;
  assert.deepEqual(projects[0].remotes, ['git.co/a/b']);
});

test('담당자가 아니면 등록할 수 없고, 담당자 지정은 관리자만 한다', async () => {
  assert.equal((await call(lee, 'POST', `/api/projects/${projectId}/submissions`, doc())).status, 403);
  assert.equal((await call(lee, 'PATCH', `/api/projects/${projectId}`, { name: 'x' })).status, 403);
  assert.equal((await call(kim, 'PATCH', `/api/projects/${projectId}`, { memberIds: [kimId] })).status, 403);
  assert.equal((await call(kim, 'GET', '/api/users')).status, 403);
});

test('이유가 비었거나 빈말이면 막는다', async () => {
  for (const bad of [{ why: '' }, { effect: '' }, { why: '고객 요청으로 수정했습니다' }, { sourceNote: '' }, { source: 'guess' }]) {
    const res = await call(kim, 'POST', `/api/projects/${projectId}/submissions`, doc({}, { items: [item(bad)] }));
    assert.equal(res.status, 422, JSON.stringify(bad));
  }
});

test('대조하지 않은 파일, 설명 없는 명세 불일치, 근거 없는 명세 개정을 막는다', async () => {
  const missing = await call(kim, 'POST', `/api/projects/${projectId}/submissions`, doc({ excluded: [] }));
  assert.match(missing.body.errors.join(), /lock/);
  for (const specStatus of ['mismatch', 'updated']) {
    assert.equal((await call(kim, 'POST', `/api/projects/${projectId}/submissions`, doc({}, { items: [item({ specStatus })] }))).status, 422);
  }
});

test('명세서는 정해진 양식을 채워야 받는다', async () => {
  const good = { group: '주문', name: '조회', description: '주문을 찾아본다', screen: '주문 > 조회', rules: ['기간은 1년까지 고를 수 있다'] };
  const push = (feature, extra) => call(kim, 'PUT', `/api/projects/${projectId}/spec`, { baseRev: 1, note: '조회 추가', upsert: [feature], ...extra });
  for (const [bad, field] of [[{ screen: '' }, 'screen'], [{ rules: [] }, 'rules'], [{ rules: undefined }, 'rules'], [{ rules: ['수량 1 이상'] }, 'rules'], [{ description: '주문 조회' }, 'description'], [{ description: '주문을 편리하게 조회한다' }, 'description']]) {
    const res = await push({ ...good, ...bad });
    assert.equal(res.status, 422, field);
    assert.match(res.body.errors.join(), new RegExp(field));
  }
  assert.equal((await push(good, { note: '' })).status, 422);
  assert.equal((await push({ ...good, name: '등록' })).status, 422);
  assert.equal((await call(kim, 'GET', `/api/projects/${projectId}/spec`)).body.rev, 1);
});

test('실패한 등록은 명세서를 바꾸지 않는다', async () => {
  const spec = { baseRev: 1, note: '취소 추가', upsert: [{ tempId: 'n', group: '주문', name: '취소', description: '주문을 취소한다', screen: '화면 없음', rules: ['출고한 주문은 취소할 수 없다'] }] };
  const res = await call(kim, 'POST', `/api/projects/${projectId}/submissions`, doc({ spec }, { feature: 'F-999' }));
  assert.equal(res.status, 422);
  assert.equal((await call(kim, 'GET', `/api/projects/${projectId}/spec`)).body.rev, 1);
});

test('등록, 중복 전송, 명세 충돌, 삭제 후 재수집', async () => {
  const path = `/api/projects/${projectId}/submissions`;
  const spec = { baseRev: 1, note: '취소 추가', upsert: [{ tempId: 'n', group: '주문', name: '취소', description: '주문을 취소한다', screen: '화면 없음', rules: ['출고한 주문은 취소할 수 없다'] }] };
  const body = doc({ spec }, { feature: 'n', items: [item({ specStatus: 'updated' })] });
  const first = await call(kim, 'POST', path, body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.codes.n, 'F-002');
  const again = await call(kim, 'POST', path, body);
  assert.equal(again.body.duplicate, true);
  assert.deepEqual(again.body.changeIds, first.body.changeIds);
  assert.equal((await call(kim, 'PUT', `/api/projects/${projectId}/spec`, { baseRev: 1, note: '삭제', remove: ['F-001'] })).status, 409);

  const recorded = `/api/projects/${projectId}/recorded?remote=git.co/a/b`;
  assert.equal((await call(kim, 'GET', recorded)).body[0].sha, 'aaa');
  const change = `/api/changes/${first.body.changeIds[0]}`;
  assert.equal((await call(lee, 'GET', change)).body.canDelete, false);
  assert.equal((await call(lee, 'DELETE', change)).status, 403);
  assert.equal((await call(kim, 'DELETE', change)).body.reopened, true);
  assert.equal((await call(kim, 'GET', recorded)).body.length, 0);
});

test('이미지가 아닌 파일은 거절한다', async () => {
  assert.equal((await call(kim, 'PUT', '/api/images', Buffer.from('<svg onload=alert(1)>'))).status, 415);
});

test('쿠키 로그인은 전용 헤더 없이 변경 요청을 할 수 없다', async () => {
  const web = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ loginId: 'kim', password: 'my-own-pass' }) });
  const cookie = web.headers.get('set-cookie').split(';')[0];
  const send = (headers) => fetch(`${base}/api/folders`, { method: 'POST', headers: { cookie, ...headers }, body: '{"name":"고객사"}' });
  assert.equal((await send({})).status, 401);
  assert.equal((await send({ 'x-revix': '1' })).status, 200);
});

test('폴더는 누구나 만들지만 관리자만 고치고 지우며, 자기 안으로 옮길 수 없고, 지우면 내용이 위로 올라간다', async () => {
  const a = (await call(kim, 'POST', '/api/folders', { name: 'A' })).body.id;
  const b = (await call(kim, 'POST', '/api/folders', { name: 'B', parentId: a })).body.id;
  assert.equal((await call(kim, 'PATCH', `/api/folders/${a}`, { name: '바꿈' })).status, 403);
  assert.equal((await call(kim, 'DELETE', `/api/folders/${b}`)).status, 403);
  assert.equal((await call(admin, 'PATCH', `/api/folders/${a}`, { parentId: b })).status, 400);
  await call(kim, 'PATCH', `/api/projects/${projectId}`, { folderId: b });
  assert.equal((await call(admin, 'DELETE', `/api/folders/${b}`)).status, 200);
  assert.equal((await call(kim, 'GET', '/api/tree')).body.projects[0].folderId, a);
});

test('비밀번호를 초기화하거나 사용을 중지하면 기존 로그인이 바로 끊긴다', async () => {
  const token = await join1('gone', '퇴사자');
  const id = (await call(token, 'GET', '/api/me')).body.user.id;
  assert.equal((await call(token, 'POST', `/api/users/${id}/password`, { password: 'x'.repeat(9) })).status, 403);
  await call(admin, 'POST', `/api/users/${id}/password`, { password: 'reset-pass-1' });
  assert.equal((await call(token, 'GET', '/api/me')).status, 401);
  await call(admin, 'PATCH', `/api/users/${id}`, { active: false });
  assert.equal((await login('gone', 'reset-pass-1', 'web')).status, 401);
});

test('짧은 비밀번호와 중복 아이디를 막고, 비밀번호 값은 응답에 없다', async () => {
  assert.equal((await call(admin, 'POST', '/api/users', { loginId: 'new', name: 'n', password: 'short' })).status, 400);
  assert.equal((await call(admin, 'POST', '/api/users', { loginId: 'KIM', name: 'n', password: 'long-enough' })).status, 409);
  assert.doesNotMatch(JSON.stringify((await call(admin, 'GET', '/api/users')).body), /scrypt/);
});

test('로그인을 계속 틀리면 맞는 비밀번호도 잠시 막힌다', async () => {
  for (let i = 0; i < 8; i++) assert.equal((await login('lee', `wrong-${i}`)).status, 401);
  assert.equal((await login('lee', 'my-own-pass')).status, 429);
  assert.equal((await login('kim', 'my-own-pass')).status, 200);
});

test('한꺼번에 몰아서 틀려도 정해진 횟수까지만 비밀번호를 확인한다', async () => {
  const tried = await Promise.all(Array.from({ length: 30 }, (_, i) => login('ghost', `wrong-${i}`)));
  assert.equal(tried.filter((r) => r.status === 401).length, 8);
  assert.equal(tried.filter((r) => r.status === 429).length, 22);
  // 맞게 로그인한 것은 실패로 세지 않는다.
  for (let i = 0; i < 12; i++) assert.equal((await login('kim', 'my-own-pass')).status, 200);
});

test('접속 키를 쓰던 첫 버전의 데이터를 그대로 이어 쓴다', async () => {
  const old = mkdtempSync(join(tmpdir(), 'revix-old-'));
  const raw = new DatabaseSync(join(old, 'revix.db'));
  raw.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, role TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '', folder_id INTEGER, archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE project_members (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY (project_id, user_id)) WITHOUT ROWID;
    INSERT INTO users VALUES (1, '관리자', 'admin', 'k', 1, 't'); INSERT INTO projects (id, name, created_at) VALUES (1, 'p', 't'); INSERT INTO project_members VALUES (1, 1);`);
  raw.close();
  const upgraded = openDb(old);
  assert.equal(needsSetup(upgraded), true);
  const user = await createStore(upgraded).setup({ loginId: 'boss', name: '대표', password: 'long-enough' });
  assert.equal(user.id, 1);
  assert.equal(upgraded.get('SELECT COUNT(*) AS n FROM project_members').n, 1);
  assert.equal(upgraded.all('PRAGMA foreign_key_check').length, 0);
  upgraded.close();
  rmSync(old, { recursive: true });
});

test('설치 스크립트는 이상한 Host 값을 받아들이지 않는다', async () => {
  const status = await new Promise((done) => {
    request(`${base}/install.sh`, { headers: { host: "a';rm -rf ~;'" } }, (res) => { res.resume(); done(res.statusCode); }).end();
  });
  assert.equal(status, 400);
});

test('명세서의 지난 판을 등록된 그대로 볼 수 있다', async () => {
  const { id } = await call(admin, 'POST', '/api/projects', { name: '판 보기', folderId: null }).then((r) => r.body);
  const feature = { group: '주문', name: '등록', description: '새 주문을 만든다', screen: '주문 > 등록', rules: ['수량은 1 이상이어야 한다'] };
  await call(admin, 'PUT', `/api/projects/${id}/spec`, { baseRev: 0, note: '최초 작성', upsert: [feature] });
  await call(admin, 'PUT', `/api/projects/${id}/spec`, { baseRev: 1, note: '수량 변경', upsert: [{ code: 'F-001', rules: ['수량은 2 이상이어야 한다'] }] });
  assert.deepEqual((await call(admin, 'GET', `/api/projects/${id}/spec/1`)).body.features[0].rules, ['수량은 1 이상이어야 한다']);
  assert.deepEqual((await call(admin, 'GET', `/api/projects/${id}/spec/2`)).body.features[0].rules, ['수량은 2 이상이어야 한다']);
  assert.equal((await call(admin, 'GET', `/api/projects/${id}/spec/3`)).status, 404);
  assert.deepEqual((await call(admin, 'GET', `/api/projects/${id}/history`)).body.specs.map((s) => s.rev), [2, 1]);
});

test('명세서에 화면 사진을 싣고, 이력을 등록하면 변경 후 화면으로 바뀐다', async () => {
  const { id } = await call(admin, 'POST', '/api/projects', { name: '사진' }).then((r) => r.body);
  const feature = { group: '주문', name: '등록', description: '새 주문을 만든다', screen: '주문 > 등록', rules: ['수량은 1 이상이어야 한다'] };
  const put = (body) => call(admin, 'PUT', `/api/projects/${id}/spec`, body);
  assert.equal((await put({ baseRev: 0, note: '처음', upsert: [{ ...feature, image: 'a'.repeat(64) }] })).status, 422);
  assert.equal((await put({ baseRev: 0, note: '처음', upsert: [{ ...feature, image }, { ...feature, name: '조회', description: '주문을 찾아본다' }] })).status, 200);
  const spec = () => call(admin, 'GET', `/api/projects/${id}/spec`).then((r) => r.body.features.map((f) => f.image));
  assert.deepEqual(await spec(), [image, '']);

  const after = (await call(admin, 'PUT', '/api/images', Buffer.concat([PNG, Buffer.from('after')]))).body.id;
  const sent = await call(admin, 'POST', `/api/projects/${id}/submissions`, doc({ spec: { baseRev: 1, note: '수량', upsert: [{ code: 'F-002', rules: ['수량은 2 이상이어야 한다'] }] } },
    { feature: 'F-002', after: { image: after }, items: [item({ specStatus: 'updated' })] }));
  assert.equal(sent.status, 200);
  assert.deepEqual(await spec(), [image, after]);
  assert.deepEqual((await call(admin, 'GET', `/api/projects/${id}/spec/2`)).body.features.map((f) => f.image), [image, after]);
  assert.equal((await call(admin, 'GET', `/api/projects/${id}/spec/1`)).body.features[1].image, '');
});

test('하루에 올릴 수 있는 이미지 수를 넘으면 막고, 쓰이지 않는 오래된 이미지는 지운다', async () => {
  const orphan = (await call(lee, 'PUT', '/api/images', Buffer.concat([PNG, Buffer.from('orphan')]))).body.id;
  const leeId = (await call(lee, 'GET', '/api/me')).body.user.id;
  for (let i = 0; i < 600; i++) db.run('INSERT INTO images (id, type, uploaded_by, created_at) VALUES (?, ?, ?, ?)', i.toString(16).padStart(64, '0'), 'image/png', leeId, new Date().toISOString());
  assert.equal((await call(lee, 'PUT', '/api/images', Buffer.concat([PNG, Buffer.from('more')]))).status, 429);
  assert.equal((await call(lee, 'PUT', '/api/images', Buffer.concat([PNG, Buffer.from('orphan')]))).status, 200);

  assert.equal(await server.sweepImages(), 0);
  db.run("UPDATE images SET created_at = '2020-01-01T00:00:00.000Z', seen_at = ''");
  // 오래된 이미지도 다시 올리면 곧 쓰일 것으로 보고 남긴다.
  const kept = (await call(admin, 'PUT', '/api/images', Buffer.concat([PNG, Buffer.from('kept')]))).body.id;
  db.run("UPDATE images SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", kept);
  await call(lee, 'PUT', '/api/images', Buffer.concat([PNG, Buffer.from('kept')]));
  // 남이 다시 올려도 처음 올린 사람의 하루 한도에는 세지 않는다.
  assert.equal(db.get("SELECT COUNT(*) AS n FROM images WHERE created_at > '2021'").n, 0);
  assert.equal(await server.sweepImages(), 601);
  assert.equal((await fetch(`${base}/api/images/${kept}`, { headers: { Authorization: `Bearer ${admin}` } })).status, 200);
  assert.equal((await call(lee, 'GET', `/api/images/${orphan}`)).status, 404);
  assert.equal((await fetch(`${base}/api/images/${image}`, { headers: { Authorization: `Bearer ${kim}` } })).status, 200);
});
