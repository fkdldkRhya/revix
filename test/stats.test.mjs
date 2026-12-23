import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { change, feature, startServer } from './helper.mjs';

console.log = () => {};
const R = 'git@example.com:a/web.git';
let s, admin, kim, lee, id, other, hidden;
const sha = (text) => createHash('sha1').update(String(text)).digest('hex');
const pad = (n) => String(n).padStart(2, '0');
const day = (ago) => { const d = new Date(Date.now() - ago * 86400000); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const commit = (key, email, ago, extra = {}) => ({ sha: sha(key), email, author: email.split('@')[0], date: `${day(ago)}T23:30:00+09:00`, subject: `작업 ${key}`, ...extra });
const send = (who, commits, project = id, email = `${who.name === '김개발' ? 'kim' : 'lee'}@example.com`) => s.call(who, 'POST', `/api/projects/${project}/commits`, { remote: R, email, commits });
const stats = async (who, query = '', project = id) => (await s.call(who, 'GET', `/api/stats/projects/${project}${query}`));
const daily = (key, ago, feature = 'F-001', extra = {}) => ({ date: day(ago), feature, text: '저장 버튼을 위로 옮겼습니다.', commits: [sha(key).slice(0, 8)], ...extra });
const summarize = (who, list, backlog = null) => s.call(who, 'POST', `/api/projects/${id}/summaries`, { remote: R, daily: list, backlog });
const pending = async (who) => (await s.call(who, 'GET', `/api/projects/${id}/unsummarized?remote=${encodeURIComponent(R)}`)).body;

before(async () => {
  s = await startServer();
  admin = s.user('admin', '관리자', 'admin');
  kim = s.user('kim', '김개발');
  lee = s.user('lee', '이개발');
  id = (await s.call(kim, 'POST', '/api/projects', { name: '주문', remote: R })).body.id;
  other = (await s.call(kim, 'POST', '/api/projects', { name: '정산' })).body.id;
  hidden = (await s.call(kim, 'POST', '/api/projects', { name: '옛것' })).body.id;
  await s.call(admin, 'PATCH', `/api/projects/${id}`, { memberIds: [kim.id, lee.id] });
  await s.call(kim, 'PUT', `/api/projects/${id}/spec`, { baseRev: 0, note: '처음', upsert: [feature('등록'), feature('조회')] });
});
after(() => s.stop());

test('다시 보내도 늘지 않고, 번호만 바뀐 커밋은 한 번만 세며, 어느 번호로도 찾는다', async () => {
  const list = [commit('a', 'Kim@example.com', 1), commit('b', 'lee@example.com', 1)];
  assert.deepEqual((await send(kim, list)).body, { added: 2, linked: true });
  assert.deepEqual((await send(kim, list)).body, { added: 0, linked: true });
  assert.deepEqual((await send(kim, [{ ...list[0], sha: sha('a-rebased') }])).body, { added: 0, linked: true });
  const long = '가'.repeat(400);
  assert.equal((await send(kim, [commit('long', 'kim@example.com', 2, { subject: long })])).body.added, 1);
  assert.equal((await send(kim, [commit('long2', 'kim@example.com', 2, { subject: long.slice(0, 300) })])).body.added, 0);
  const { commits, backlogDone } = await pending(kim);
  assert.equal(backlogDone, false);
  assert.deepEqual(commits.find((c) => c.subject === '작업 a').shas.sort(), [sha('a'), sha('a-rebased')].sort());
  assert.deepEqual(commits.map((c) => c.mine), [true, true, false]);
});

test('형식이 다르거나 너무 많거나 담당자가 아니면 받지 않는다', async () => {
  assert.equal((await send(kim, Array(1001).fill(commit('a', 'kim@example.com', 1)))).status, 400);
  assert.equal((await send(kim, [{ ...commit('q', 'kim@example.com', 1), date: '어제' }])).status, 422);
  assert.equal((await send(kim, [{ ...commit('q', 'kim@example.com', 1), date: '2026-02-30T10:00:00Z' }])).status, 422);
  assert.equal((await send(lee, [commit('a', 'kim@example.com', 1)], other)).status, 403);
  assert.equal((await stats(kim, '?from=2026-02-30&to=2026-03-01')).status, 400);
  assert.equal((await stats(kim, '?from=2020-01-01&to=2026-03-01')).status, 400);
});

test('날짜는 적힌 시간대로 세고, 기록이 있는 날만 준다', async () => {
  await send(kim, [commit('zone', 'kim@example.com', 0, { date: `${day(5)}T23:59:00-05:00` })]);
  const { body } = await stats(kim);
  assert.equal(body.days[day(5)], 1);
  assert.equal(body.total, 4);
  assert.equal(body.activeDays, Object.keys(body.days).length);
  assert.equal(body.last30, 4);
});

test('요약은 한 날짜, 한 사람, 아는 커밋으로만 만든다', async () => {
  assert.match((await summarize(kim, [daily('a', 1, 'F-001', { commits: [sha('a'), sha('b')] })])).body.errors[0], /여러 사람/);
  assert.match((await summarize(kim, [daily('a', 2)])).body.errors[0], /만들지 않은 커밋/);
  assert.match((await summarize(kim, [daily('a', 1), daily('a-rebased', 1)])).body.errors[0], /이미 있습니다/);
  assert.equal((await summarize(kim, [daily('모름', 1)])).status, 422);
  assert.equal((await summarize(kim, [daily('a', 1, 'F-999')])).status, 422);
  assert.equal((await summarize(kim, [{ ...daily('a', 1), feature: undefined }])).status, 422);
  assert.equal((await summarize(kim, [daily('a', 1, 'F-001', { text: '가'.repeat(501) })])).status, 422);
  assert.equal((await pending(kim)).commits.length, 4);
  assert.equal((await summarize(kim, [daily('a-rebased', 1), daily('a', 1, null, { text: '설정을 정리했습니다.' }), daily('b', 1)])).body.added, 3);
  assert.equal((await summarize(kim, [daily('a', 1)])).status, 409);
  const { entries, commits } = (await stats(kim)).body;
  assert.deepEqual(entries.map((e) => [e.feature?.code ?? null, e.commitCount]), [['F-001', 1], [null, 1], ['F-001', 1]]);
  assert.deepEqual(commits.filter((c) => c.date === day(1)).map((c) => c.summarized), [true, true]);
});

test('지난 커밋 정리를 거절하면 본인만, 마치면 모두에게 묻지 않는다', async () => {
  assert.equal((await summarize(kim, [])).status, 422);
  await summarize(kim, [], 'skipped');
  assert.equal((await pending(kim)).backlogDone, true);
  assert.equal((await pending(lee)).backlogDone, false);
  await summarize(kim, [], 'done');
  assert.equal((await pending(lee)).backlogDone, true);
});

test('먼저 연결된 메일은 옮기지 않고, 관리자가 해제하면 자동으로 다시 연결하지 않는다', async () => {
  assert.equal((await send(lee, [], id, 'kim@example.com')).body.linked, false);
  assert.equal((await s.call(lee, 'PUT', '/api/authors', { email: 'kim@example.com', userId: lee.id })).status, 403);
  assert.equal((await s.call(admin, 'PUT', '/api/authors', { email: 'kim@example.com', userId: null })).status, 200);
  assert.equal((await send(kim, [])).body.linked, false);
  assert.equal((await s.call(kim, 'GET', '/api/stats')).body.mine.total, 0);
  assert.equal((await s.call(admin, 'PUT', '/api/authors', { email: 'KIM@example.com', userId: kim.id })).status, 200);
  assert.equal((await send(kim, [])).body.linked, true);
  assert.equal((await s.call(admin, 'PUT', '/api/authors', { email: 'none@example.com', userId: kim.id })).status, 404);
  const { activity = [], ...rest } = (await s.call(admin, 'GET', '/api/activity')).body;
  assert.match(JSON.stringify([activity, rest]), /커밋 메일 연결 해제/);
});

test('사람별 통계는 본인과 관리자만 보고, 직원 응답에는 남의 이름과 메일이 없다', async () => {
  assert.equal((await stats(kim, `?user=${lee.id}`)).status, 403);
  assert.equal((await stats(kim, `?user=${kim.id}`)).status, 200);
  const mine = (await stats(kim, '?user=me')).body;
  assert.equal(mine.total, 3);
  assert.equal(mine.entries.length, 2);
  for (const path of ['/api/stats', `/api/stats/projects/${id}`, `/api/projects/${id}/unsummarized?remote=${encodeURIComponent(R)}`]) {
    const res = await s.call(kim, 'GET', path);
    assert.equal(res.status, 200);
    assert.doesNotMatch(JSON.stringify(res.body), /lee|이개발/, path);
  }
  assert.equal((await stats(admin)).body.entries.find((e) => e.author === 'lee')?.commitCount, 1);
  const { people } = (await s.call(admin, 'GET', '/api/stats')).body;
  assert.deepEqual(people.map((p) => [p.userId, p.name, p.emails, p.total]), [[kim.id, '김개발', ['kim@example.com'], 3], [null, 'lee', ['lee@example.com'], 1]]);
  assert.equal((await s.call(kim, 'GET', '/api/stats')).body.people, undefined);
});

test('여러 프로젝트에 있는 같은 커밋은 사람별 합계에서 한 번만 세고, 보관한 프로젝트는 뺀다', async () => {
  await send(kim, [commit('a', 'kim@example.com', 1), commit('only', 'kim@example.com', 3)], other);
  await send(kim, [commit('gone', 'kim@example.com', 3)], hidden);
  await s.call(admin, 'PATCH', `/api/projects/${hidden}`, { archived: true });
  const { body } = await s.call(kim, 'GET', '/api/stats');
  assert.equal(body.mine.total, 4);
  assert.deepEqual(body.mine.emails, ['kim@example.com']);
  assert.deepEqual(body.projects.map((p) => [p.id, p.total]), [[id, 4], [other, 2]]);
  assert.equal((await s.call(admin, 'GET', '/api/stats')).body.people.find((p) => p.userId === kim.id).total, 4);
});

test('이력을 등록하면 요약도 저장되고, 등록을 지우면 요약만 사라진다', async () => {
  const doc = (to, extra) => ({ version: 'v', changes: [change('F-001', ['a.js'])], repo: { remote: R, to: sha(to), files: ['a.js'], commits: [commit(to, 'kim@example.com', 400)] }, ...extra });
  const old = await s.call(kim, 'POST', `/api/projects/${id}/submissions`, { ...doc('이전 스킬'), repo: { remote: R, to: 'aaa', files: ['a.js'], commits: [{ sha: 'aaa', subject: 's', author: 'k', date: '2026-01-01T00:00:00Z' }] } });
  assert.equal(old.status, 200);
  const bad = await s.call(kim, 'POST', `/api/projects/${id}/submissions`, doc('old', { daily: [daily('모름', 400)] }));
  assert.equal(bad.status, 422);
  const res = await s.call(kim, 'POST', `/api/projects/${id}/submissions`, doc('old', { version: 'v9', spec: { baseRev: 1, note: '새 기능', upsert: [feature('취소', { tempId: 'n1' })] }, daily: [daily('old', 400, 'n1')] }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const range = `?from=${day(400)}&to=${day(400)}`;
  assert.deepEqual((await stats(kim, range)).body.entries.map((e) => e.feature.name), ['취소']);
  for (const path of [`/api/versions/${res.body.versionId}`, `/api/changes/${res.body.changeIds[0]}`]) assert.doesNotMatch(JSON.stringify((await s.call(kim, 'GET', path)).body), /@x\.kr/);
  await s.call(kim, 'DELETE', `/api/changes/${res.body.changeIds[0]}`);
  const left = (await stats(kim, range)).body;
  assert.equal(left.entries.length, 0);
  assert.deepEqual(left.commits.map((c) => c.summarized), [false]);
});

test('요약은 올린 사람과 관리자만 고치고 지운다', async () => {
  const [entry] = (await stats(lee)).body.entries;
  assert.equal(entry.canEdit, false);
  assert.equal((await s.call(lee, 'PATCH', `/api/summaries/${entry.id}`, { text: '바꿈' })).status, 403);
  assert.equal((await s.call(lee, 'DELETE', `/api/summaries/${entry.id}`)).status, 403);
  assert.equal((await s.call(kim, 'PATCH', `/api/summaries/${entry.id}`, { text: ' ' })).status, 400);
  assert.equal((await s.call(kim, 'PATCH', `/api/summaries/${entry.id}`, { text: '고친 글입니다.' })).status, 200);
  assert.equal((await stats(lee)).body.entries[0].text, '고친 글입니다.');
  assert.equal((await s.call(admin, 'DELETE', `/api/summaries/${entry.id}`)).status, 200);
  assert.equal((await stats(lee)).body.entries.length, 2);
});

test('커밋이 1만 개여도 1초 안에 답한다', async () => {
  for (let i = 0; i < 10; i++) await send(kim, Array.from({ length: 1000 }, (_, n) => commit(`many-${i}-${n}`, n % 2 ? 'kim@example.com' : 'lee@example.com', (i * 1000 + n) % 360)));
  for (const path of ['/api/stats', `/api/stats/projects/${id}?from=${day(365)}&to=${day(0)}`]) {
    const start = performance.now();
    assert.equal((await s.call(admin, 'GET', path)).status, 200);
    assert.ok(performance.now() - start < 1000, path);
  }
});
