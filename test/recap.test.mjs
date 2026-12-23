import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { codeIn, dailyOf, feature, startCli } from './helper.mjs';

let s, first;
const write = (path, value) => writeFileSync(path, JSON.stringify(value));
const fails = (promise, pattern) => assert.rejects(promise, (e) => pattern.test(e.stderr) || assert.fail(e.stderr));
const stats = async (from = '2000-01-01') => (await s.call(s.me, 'GET', `/api/stats/projects/${s.id}?from=${from}&to=${from}`)).body;
const excluded = [{ files: ['**'], reason: '시험용 제외' }];

before(async () => {
  s = await startCli({ role: 'member' });
  s.commit('readme.md', '1', '아주 오래된 커밋', { ago: 500 });
  s.commit('src/order/list.js', '1', '지난 작업', { ago: 10 });
  first = s.commit('src/order/form.js', '1', '동료의 지난 작업', { ago: 9, email: 'mate@example.com', name: 'mate' });
  await s.call(s.me, 'PUT', `/api/projects/${s.id}/spec`, { baseRev: 0, note: '처음', upsert: [feature('등록'), feature('조회')] });
});
after(() => s.stop());

test('기준점만 등록해도 커밋이 모이고, 지난 30일 정리와 근거 파일 채우기를 안내한다', async () => {
  const got = await s.json('collect', '--baseline');
  assert.equal(got.backlog.commits, 2);
  assert.ok(got.basisNeeded.file);
  const none = await s.json('collect');
  assert.equal(none.status, 'nothing');
  assert.ok(none.basisNeeded.file);
  const { projects } = (await s.call(s.me, 'GET', '/api/stats')).body;
  assert.equal(projects[0].total, 2, '1년보다 오래된 커밋은 처음에 보내지 않는다');
});

test('근거 파일을 확인받아 채우고, 그사이 동료가 고치면 코드가 달라진다', async () => {
  const { basisNeeded: { file } } = await s.json('collect');
  write(file, { links: [{ code: 'F-001', files: ['src/none/**'] }] });
  await fails(s.cli('files-check'), /저장소에 없는 파일입니다 \(src\/none/);
  write(file, { links: [{ code: 'F-001', files: ['src/order/**'] }] });
  const shown = await s.cli('files-check');
  assert.match(shown, /등록\*\* \(F-001\)[\s\S]*src\/order\/\*\*[\s\S]*근거 파일이 없는 기능[\s\S]*조회/);
  await s.call(s.me, 'PUT', `/api/projects/${s.id}/feature-files`, { remote: 'git@example.com:a/b.git', links: [{ code: 'F-001', was: [], files: ['readme.md'] }] });
  await fails(s.cli('files-push', '--confirm', codeIn(shown)), /확인 코드/);
  const again = await s.cli('files-check');
  assert.match(again, /삭제: readme\.md/);
  await s.cli('files-push', '--confirm', codeIn(again));
  assert.ok(!existsSync(file));
  assert.equal((await s.json('collect')).basisNeeded, undefined);
  assert.equal((await s.json('spec')).rev, 1);
});

test('바뀐 파일마다 관련 기능을 알려주고, 빠진 기능과 요약 없는 커밋을 확인한다', async () => {
  s.commit('src/order/deep/a.js', '1', '주문 화면 수정', { ago: 1 });
  s.commit('other.js', '1', '다른 작업');
  s.git('checkout', '-q', '-b', 'side');
  s.commit('side.js', '1', '다른 브랜치 작업');
  s.git('checkout', '-q', 'main');
  const got = await s.json('collect');
  assert.deepEqual(got.files.map((f) => [f.path, f.related]), [['other.js', undefined], ['src/order/deep/a.js', ['F-001']]]);
  assert.equal(got.commits.length, 2);
  const daily = dailyOf(got.commits, 'F-001');
  write(got.draftFile, { version: 'v1', excluded, daily: daily.slice(0, 1) });
  await fails(s.cli('check'), /들어가지 않은 커밋이 1개[\s\S]*다른 작업/);
  write(got.draftFile, { version: 'v1', excluded, daily: [{ ...daily[0], commits: got.commits.map((c) => c.sha.slice(0, 8)) }] });
  await fails(s.cli('check'), /만들지 않은 커밋/);
  write(got.draftFile, { version: 'v1', excluded, daily: daily.map((d) => ({ ...d, feature: 'F-009' })) });
  await fails(s.cli('check'), /F-009 기능이 없습니다/);
  write(got.draftFile, { version: 'v1', excluded, daily });
  const shown = await s.cli('check');
  assert.match(shown, /## 하루 요약[\s\S]*등록: 주문 화면을 다듬었습니다[\s\S]*관련 기능이 이번 이력에 없는 파일[\s\S]*deep\/a\.js: 등록\(F-001\)/);
  write(got.draftFile, { version: 'v1', excluded, daily: daily.map((d) => ({ ...d, text: '몰래 바꾼 글입니다.' })) });
  await fails(s.cli('submit', '--confirm', codeIn(shown)), /확인 코드/);
  assert.equal((await stats(daily[0].date)).entries.length, 0, '승인 전에는 요약이 올라가지 않는다');
  write(got.draftFile, { version: 'v1', excluded, daily });
  await s.cli('submit', '--confirm', codeIn(shown));
  assert.equal((await stats(daily[0].date)).entries[0].feature.code, 'F-001');
  assert.equal((await stats(daily[0].date)).commits[0].summarized, true);
});

test('지난 커밋은 확인받아 정리하고, 이 PC에 없는 커밋은 건너뛴다', async () => {
  await s.call(s.me, 'POST', `/api/projects/${s.id}/commits`, { remote: 'git@example.com:a/b.git', email: '', commits: [{ sha: 'f'.repeat(40), email: 'mate@example.com', author: 'mate', date: new Date().toISOString().replace(/\.\d+/, ''), subject: '여기 없는 커밋' }] });
  const got = await s.json('recap');
  assert.equal(got.notOnThisPc, 1);
  assert.deepEqual(got.commits.map((c) => c.subject).sort(), ['다른 브랜치 작업', '동료의 지난 작업', '지난 작업']);
  write(got.draftFile, { daily: [{ ...dailyOf(got.commits)[0], commits: got.commits.map((c) => c.sha.slice(0, 9)) }] });
  await fails(s.cli('recap-check'), /여러 사람의 커밋/);
  const daily = dailyOf(got.commits).filter((d) => !got.commits.find((c) => c.sha.startsWith(d.commits[0])).subject.includes('브랜치'));
  write(got.draftFile, { daily });
  const shown = await s.cli('recap-check');
  assert.match(shown, /기타 작업 \(mate\)[\s\S]*넣지 않은 커밋 1개/);
  await fails(s.cli('recap-push', '--confirm', 'x'), /확인 코드/);
  await s.cli('recap-push', '--confirm', codeIn(shown));
  assert.equal((await s.json('collect')).backlog, undefined);
  assert.deepEqual((await s.json('recap')).commits.map((c) => c.subject), ['다른 브랜치 작업']);
  assert.equal((await s.json('recap', '--from', '2020-01-01', '--to', '2020-02-01')).commits.length, 0);
  await fails(s.cli('recap', '--from', '2026-02-30'), /날짜는/);
});

test('등록할 때의 마지막 커밋이 사라져도 함께 등록한 커밋은 다시 나오지 않는다', async () => {
  s.commit('one.js', '1', '하나');
  s.commit('two.js', '1', '둘');
  const got = await s.json('collect');
  write(got.draftFile, { version: 'v2', excluded, daily: dailyOf(got.commits) });
  await s.cli('submit', '--confirm', codeIn(await s.cli('check')));
  s.db.run('UPDATE submissions SET to_sha = ? WHERE id = (SELECT MAX(id) FROM submissions)', 'e'.repeat(40));
  s.commit('three.js', '1', '셋');
  const next = await s.json('collect');
  assert.deepEqual(next.commits.map((c) => c.subject), ['셋']);
  assert.deepEqual(next.files.map((f) => f.path), ['three.js']);
  assert.ok(first);
});

test('번호를 붙일 화면을 비교하지 못해도 등록할 수 있다', async () => {
  const got = await s.json('collect');
  const png = (n) => Buffer.from(['iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='][0], 'base64').subarray(0, n);
  writeFileSync(join(got.workDir, 'before.png'), png());
  writeFileSync(join(got.workDir, 'after.png'), Buffer.concat([png(), Buffer.from('x')]));
  const box = { x: 1, y: 1, w: 5, h: 5 };
  const item = { title: '수량', why: '수량을 잘못 넣어 반품이 잦았습니다', what: '3개부터 주문합니다', effect: '반품이 줄어듭니다', source: 'developer', sourceNote: '답변', specStatus: 'match', before: box, after: box };
  write(got.draftFile, { version: 'v3', daily: dailyOf(got.commits), changes: [{ feature: 'F-001', title: '수량 제한', kind: 'change', before: { image: 'before.png' }, after: { image: 'after.png' }, files: ['**'], items: [item] }] });
  const old = s.env.REVIX_CHROME;
  s.env.REVIX_CHROME = join(s.dir, 'none');
  const shown = await s.cli('check');
  if (old) s.env.REVIX_CHROME = old; else delete s.env.REVIX_CHROME;
  assert.match(shown, /수량 제한: 자동 비교 불가/);
  await s.cli('submit', '--confirm', codeIn(shown));
  assert.equal(JSON.parse(readFileSync(join(`${got.workDir}-sent`, 'collect.json'))).repo.commits.length, 1);
});

test('정리를 거절하면 다시 묻지 않는다', async () => {
  s.db.run("DELETE FROM repo_marks WHERE kind = 'backlog'");
  assert.equal((await s.json('collect')).backlog.commits, 1);
  await s.cli('recap', '--skip');
  assert.equal((await s.json('collect')).backlog, undefined);
});

test('요약했다고 확인된 커밋만 빼고, 서버가 모르는 오래된 커밋은 요약을 요구한다', async () => {
  const got = await s.json('collect', '--from', 'root');
  const old = got.commits.find((c) => c.subject === '아주 오래된 커밋');
  assert.equal(old.summarized, undefined);
  assert.equal(got.commits.find((c) => c.subject === '셋').summarized, true);
  write(got.draftFile, { version: 'v4', excluded, daily: [] });
  await fails(s.cli('check'), /아주 오래된 커밋/);
  // 이전 스킬이 모은 결과에는 메일이 없어 요약을 저장할 수 없다.
  const file = join(got.workDir, 'collect.json');
  const saved = JSON.parse(readFileSync(file));
  saved.repo.commits.forEach((c) => { delete c.email; });
  write(file, saved);
  await fails(s.cli('check'), /collect를 다시 실행하세요/);
});

test('기간을 말하면 1년이 넘은 커밋도 정리한다', async () => {
  const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  const got = await s.json('recap', '--from', day(502), '--to', day(498));
  assert.deepEqual(got.commits.map((c) => c.subject), ['아주 오래된 커밋']);
});

test('서버를 백업으로 되돌리거나 나머지 기록을 받으면 빠진 커밋을 다시 보낸다', async () => {
  const count = () => s.db.get('SELECT COUNT(*) AS n FROM commits').n;
  s.db.run('DELETE FROM summaries');
  s.db.run('DELETE FROM commits');
  await s.json('collect');
  assert.equal(count(), 0, '평소에는 새 커밋만 보낸다');
  const folder = join(s.home, '.revix/sync');
  const file = join(folder, readdirSync(folder)[0]);
  const saved = JSON.parse(readFileSync(file));
  write(file, { ...saved, fullAt: Date.now() - 8 * 86400000 });
  await s.json('collect');
  assert.ok(count() > 5, String(count()));
  s.db.run('DELETE FROM commits');
  write(file, { ...saved, cut: '얕은 복제였을 때' });
  await s.json('collect');
  assert.ok(count() > 5);
});

test('git 서명 표시를 켠 PC에서도 커밋을 읽는다', async () => {
  s.git('config', 'log.showSignature', 'true');
  s.commit('sign.js', '1', '서명 설정');
  const got = await s.json('collect');
  assert.equal(got.syncWarning, undefined);
  assert.ok(got.commits.some((c) => c.subject === '서명 설정'));
});

test('새 판에서 근거 파일이 바뀌면 승인 전에 보여주고, 없는 파일은 거절한다', async () => {
  const { rev, specFile } = await s.json('spec');
  write(specFile, { baseRev: rev, note: '설명 수정', upsert: [{ code: 'F-001', description: '새 주문을 등록한다', files: ['없는파일.js'] }] });
  await fails(s.cli('spec-check'), /저장소에 없는 파일입니다/);
  write(specFile, { baseRev: rev, note: '설명 수정', upsert: [{ code: 'F-001', description: '새 주문을 등록한다', files: ['one.js'] }] });
  assert.match(await s.cli('spec-check'), /근거 파일 \(이 목록으로 바뀜\): one\.js/);
});
