import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { browserPath } from '../skill/revix/scripts/browser.mjs';
import { createApp } from '../server/app.mjs';
import { openDb } from '../server/db.mjs';
import { createStore } from '../server/store.mjs';

const CLI = fileURLToPath(new URL('../skill/revix/scripts/revix.mjs', import.meta.url));
let dir, repo, db, server, env;

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
const cli = async (...args) => (await promisify(execFile)(process.execPath, [CLI, ...args], { cwd: repo, env })).stdout;
const json = async (...args) => JSON.parse(await cli(...args));
const commit = (file, text, message) => {
  writeFileSync(join(repo, file), text);
  git('add', '-A');
  git('commit', '-qm', message);
};
const readdirSyncAll = (root) => execFileSync('find', [root, '-type', 'f'], { encoding: 'utf8' }).split('\n');
const paths = (result) => result.files.map((f) => f.path).sort();
const register = async (collected) => {
  writeFileSync(collected.draftFile, JSON.stringify({ version: 'v', changes: [], excluded: [{ files: ['**'], reason: '시험용 제외' }] }));
  const code = /확인 코드: (\w+)/.exec(await cli('check'))[1];
  return json('submit', '--confirm', code);
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'revix-cli-'));
  repo = execFileSync('mktemp', ['-d', join(dir, 'repo-XXXX')], { encoding: 'utf8' }).trim();
  db = openDb(join(dir, 'data'));
  await createStore(db).setup({ loginId: 'admin', name: '관리자', password: 'admin-pass-1' });
  server = createApp({ db, dataDir: join(dir, 'data') });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  env = { ...process.env, HOME: dir, USERPROFILE: dir, REVIX_ID: 'admin', REVIX_PASSWORD: 'admin-pass-1' };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 't'); git('config', 'user.email', 't@example.com');
  git('remote', 'add', 'origin', 'git@example.com:a/b.git');
  commit('a.txt', '1', '처음');
  await cli('login', `http://127.0.0.1:${server.address().port}`);
  await cli('create-project', 'p');
  await cli('collect', '--baseline');
});
after(() => { server.close(); server.closeAllConnections(); db.close(); rmSync(dir, { recursive: true }); });

test('등록하지 않은 커밋의 파일만 모은다', async () => {
  commit('한글 이름.txt', '1', '추가');
  commit('package-lock.json', '{}', '잠금');
  const result = await json('collect');
  assert.deepEqual(paths(result), ['한글 이름.txt']);
  assert.deepEqual(result.autoExcluded, ['package-lock.json']);
  await register(result);
  assert.equal((await json('collect')).status, 'nothing');
});

test('다른 브랜치에서 이미 등록한 커밋은 합친 뒤 다시 나오지 않는다', async () => {
  git('checkout', '-qb', 'other');
  commit('other.txt', '1', '동료 작업');
  await register(await json('collect'));
  git('checkout', '-q', 'main');
  commit('mine.txt', '1', '내 작업');
  git('merge', '-q', '--no-edit', 'other');
  assert.deepEqual(paths(await json('collect')), ['mine.txt']);
  await register(await json('collect'));
});

test('커밋 전에 등록한 파일은 그대로 커밋하면 빠지고, 더 고치면 나온다', async () => {
  writeFileSync(join(repo, 'same.txt'), '1');
  writeFileSync(join(repo, 'more.txt'), '1');
  assert.deepEqual((await json('collect')).uncommittedFiles, ['more.txt', 'same.txt']);
  await register(await json('collect', '--working'));
  commit('more.txt', '2', '커밋');
  assert.deepEqual(paths(await json('collect')), ['more.txt']);
});

test('확인한 뒤 새 커밋이 생기면 등록하지 않는다', async () => {
  const result = await json('collect');
  writeFileSync(result.draftFile, JSON.stringify({ version: 'v', excluded: [{ files: ['**'], reason: '시험용' }] }));
  const code = /확인 코드: (\w+)/.exec(await cli('check'))[1];
  commit('late.txt', '1', '늦은 커밋');
  await assert.rejects(cli('submit', '--confirm', code), /새 커밋/);
});

test('명세서가 없으면 변경 전 코드로 1판을 만들고, 이번 변경은 2판이 된다', async () => {
  git('remote', 'set-url', 'origin', 'git@example.com:a/fresh.git');
  await cli('create-project', 'fresh');
  mkdirSync(join(repo, 'src/pages'), { recursive: true });
  commit('src/pages/Lost.jsx', '1', '화면');
  const before = git('rev-parse', 'HEAD');
  commit('order.txt', '수량 2 이상', '수량 제한 변경');
  assert.equal((await json('collect')).specNeeded, undefined);
  const got = await json('collect', '--from', before);
  assert.equal(got.specNeeded.from, before);

  const feature = { group: '주문', name: '등록', description: '새 주문을 만든다', screen: '주문 > 등록', rules: ['수량은 1 이상이어야 한다'], files: ['a.txt'], checked: 'code' };
  const write = (spec) => writeFileSync(got.specFile, JSON.stringify(spec));
  write({ baseRev: 0, note: '처음', upsert: [feature] });
  await assert.rejects(cli('spec-check'), /skipped/);
  write({ baseRev: 0, note: '처음', upsert: [feature], skipped: [{ screen: '시험 화면', reason: '메뉴에 없음' }] });
  write({ baseRev: 0, note: '처음', upsert: [{ ...feature, files: ['order.txt'] }], skipped: [] });
  await assert.rejects(cli('spec-check'), /시점에 없는 파일/);
  write({ baseRev: 0, note: '처음', upsert: [feature], skipped: [{ screen: '시험 화면', reason: '메뉴에 없음' }] });
  const shown = await cli('spec-check');
  assert.match(shown, /코드만 확인: 1개 \(등록\)[\s\S]*연결되지 않은 화면 파일 1개[\s\S]*src\/pages\/Lost\.jsx/);
  assert.match(shown, /1판[\s\S]*기능 설명: 새 주문[\s\S]*시험 화면: 메뉴에 없음/);
  await assert.rejects(cli('spec-push'), /확인 코드/);
  const code = /확인 코드: (\w+)/.exec(shown)[1];
  write({ baseRev: 0, note: '처음', upsert: [{ ...feature, name: '몰래 바꿈' }], skipped: [] });
  await assert.rejects(cli('spec-push', '--confirm', code), /확인 코드/);
  write({ baseRev: 0, note: '처음', upsert: [feature], skipped: [{ screen: '시험 화면', reason: '메뉴에 없음' }] });
  await cli('spec-push', '--confirm', code);
  assert.equal((await json('spec')).rev, 1);
  assert.equal((await json('collect', '--from', before)).specNeeded, undefined);

  writeFileSync(got.draftFile, JSON.stringify({ version: 'v2', excluded: [{ files: ['**'], reason: '시험용 제외' }],
    spec: { baseRev: 1, note: '수량 제한 변경', upsert: [{ code: 'F-001', rules: ['수량은 2 이상이어야 한다'] }] } }));
  const check = await cli('check');
  assert.match(check, /2판[\s\S]*삭제된 규칙: 수량은 1[\s\S]*추가된 규칙: 수량은 2/);
  await cli('submit', '--confirm', /확인 코드: (\w+)/.exec(check)[1]);
  const spec = await json('spec');
  assert.equal(spec.rev, 2);
  assert.deepEqual(spec.features[0].rules, ['수량은 2 이상이어야 한다']);
});

test('화면 이미지가 없으면 까닭을 적어야 하고, 명세서와 맞지 않는 까닭은 막는다', async () => {
  commit('order.txt', '수량 3 이상', '또 변경');
  const got = await json('collect');
  const side = (extra) => ({ note: '그때의 동작입니다', ...extra });
  const item = { title: '수량', why: '수량을 잘못 넣어 반품이 잦았습니다', what: '3개부터 주문합니다', effect: '반품이 줄어듭니다', source: 'developer', sourceNote: '답변', specStatus: 'match' };
  const attempt = (before, after) => { writeFileSync(got.draftFile, JSON.stringify({ version: 'v3', changes: [{ feature: 'F-001', title: '수량', kind: 'change', before, after, items: [item], files: ['**'] }] })); return cli('check'); };
  await assert.rejects(attempt(side(), side()), /화면 이미지가 없는 사유/);
  await assert.rejects(attempt(side({ noShot: 'none' }), side({ noShot: 'none' })), /주문 > 등록/);
  await assert.rejects(attempt(side({ noShot: 'blocked' }), side({ noShot: 'same' })), /화면 캡처가 불가능한 구체적인 사유/);
  const why = '표 부품의 사용 기간이 끝나 열리지 않음';
  const shown = await attempt(side({ noShot: 'blocked', noShotWhy: why }), side({ noShot: 'blocked', noShotWhy: why }));
  assert.match(shown, /변경 후 화면 없음: 화면 캡처 불가 \(표 부품/);
  await cli('submit', '--confirm', /확인 코드: (\w+)/.exec(shown)[1]);
  const { id } = db.get('SELECT MAX(id) AS id FROM changes');
  assert.equal(JSON.parse(db.get('SELECT no_shot FROM changes WHERE id = ?', id).no_shot).after.noShotWhy, why);
});

test('캡처가 실패하면 그때 떠 있던 오류를 알려준다', { skip: !browserPath() && '브라우저 없음' }, async () => {
  const page = 'data:text/html;charset=utf-8,' + encodeURIComponent('<title>주문</title><p>사용 기간이 끝났습니다</p><script>setTimeout(()=>{throw new Error("license expired")},50)</script>');
  const out = join(dir, 'shot.png');
  await assert.rejects(cli('shot', '--url', page, '--out', out, '--do', 'click:#none'), (e) => /10초 안에/.test(e.stderr) && /license expired/.test(e.stderr) && /주문/.test(e.stderr));
  assert.ok(existsSync(join(dir, 'shot.failed.png')));
  assert.equal((await json('doctor')).ok, true);
});

test('받아 둔 브라우저만 나눠 주고, 다른 파일은 내주지 않는다', async () => {
  const get = (name) => fetch(`http://127.0.0.1:${server.address().port}/skill/browser/${name}.zip`);
  mkdirSync(join(dir, 'data/browsers'), { recursive: true });
  writeFileSync(join(dir, 'data/browsers/win64.zip'), 'zip');
  writeFileSync(join(dir, 'data/browsers/secret.zip'), 'x');
  const res = await get('win64');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'zip');
  assert.equal((await get('mac-x64')).status, 404);
  assert.equal((await get('secret')).status, 404);
});

test('예전 데이터에도 화면 없음 칸이 생기고 기록은 그대로다', () => {
  const old = join(dir, 'old');
  openDb(old).close();
  const raw = new DatabaseSync(join(old, 'revix.db'));
  raw.exec('ALTER TABLE changes DROP COLUMN no_shot');
  raw.close();
  const again = openDb(old);
  assert.ok(again.get("SELECT 1 FROM pragma_table_info('changes') WHERE name = 'no_shot'"));
  again.close();
});

test('창 없이 로그인하고, 그 상태로 화면을 찍는다', { skip: !browserPath() && '브라우저 없음' }, async () => {
  const site = createServer((req, res) => {
    const signedIn = /sid=ok/.test(req.headers.cookie ?? '');
    if (req.url === '/in') { res.writeHead(302, { 'Set-Cookie': 'sid=ok; HttpOnly', Location: '/' }).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(signedIn ? '<title>주문</title><h1 id="done">주문 목록</h1>'
      : `<title>로그인</title><input id="pw" type="password"><button onclick="if (pw.value === 'secret-1') location = '/in'">로그인</button>`);
  });
  await new Promise((done) => site.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${site.address().port}/`;
  const login = (pw) => promisify(execFile)(process.execPath, [CLI, 'browser', url, '--do', 'fill:#pw => env:PW', '--do', 'click:text=로그인'], { cwd: repo, env: { ...env, PW: pw } });
  try {
    await assert.rejects(cli('browser', url), (e) => /아직 로그인 화면/.test(e.stderr));
    await assert.rejects(login(''), (e) => /환경변수 PW/.test(e.stderr));
    const { stdout } = await login('secret-1');
    assert.equal(JSON.parse(stdout).page.title, '주문');
    assert.ok(!stdout.includes('secret-1'));
    assert.equal((await json('shot', '--url', url, '--out', join(dir, 'in.png'), '--do', 'wait:#done')).page.title, '주문');
    assert.match(await cli('browser', '--close'), /닫았습니다/);
    assert.match(await cli('browser', '--close'), /없습니다/);
  } finally {
    await cli('browser', '--close');
    site.close(); site.closeAllConnections();
  }
});

test('첫 명세서에서 열어 본 기능은 찍은 화면이 함께 올라가고, 이전 화면으로 받아 쓸 수 있다', async () => {
  git('remote', 'set-url', 'origin', 'git@example.com:a/photo.git');
  await cli('create-project', 'photo');
  const before = git('rev-parse', 'HEAD');
  commit('photo.txt', '1', '사진');
  const got = await json('collect', '--from', before);
  const feature = { group: '주문', name: '등록', description: '새 주문을 만든다', screen: '주문 > 등록', rules: ['수량은 1 이상이어야 한다'], files: ['a.txt'], checked: 'run' };
  const write = (extra) => writeFileSync(got.specFile, JSON.stringify({ baseRev: 0, note: '처음', upsert: [{ ...feature, ...extra }], skipped: [] }));
  write({});
  await assert.rejects(cli('spec-check'), (e) => /캡처한 화면 이미지/.test(e.stderr));
  write({ image: 'spec/order.png' });
  await assert.rejects(cli('spec-check'), (e) => /파일이 없습니다/.test(e.stderr));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  mkdirSync(join(got.workDir, 'spec'), { recursive: true });
  writeFileSync(join(got.workDir, 'spec/order.png'), png);
  const shown = await cli('spec-check');
  assert.match(shown, /화면 이미지: .*order\.png[\s\S]*화면 이미지 등록 기능: 1개 \/ 전체 1개/);
  const code = /확인 코드: (\w+)/.exec(shown)[1];
  writeFileSync(join(got.workDir, 'spec/order.png'), Buffer.concat([png, Buffer.from('바뀜')]));
  await assert.rejects(cli('spec-push', '--confirm', code), (e) => /확인 코드/.test(e.stderr));
  writeFileSync(join(got.workDir, 'spec/order.png'), png);
  await cli('spec-push', '--confirm', code);
  assert.match((await json('spec')).features[0].image, /^[0-9a-f]{64}$/);
  const prev = await json('prev-shot', 'F-001', '--out', join(dir, 'prev.png'));
  assert.equal(prev.found, true);
  assert.deepEqual(readFileSync(join(dir, 'prev.png')), png);
});

test('스킬 갱신은 받은 파일을 확인하고, 하나라도 어긋나면 아무것도 바꾸지 않는다', async () => {
  const copy = join(dir, 'skill-copy');
  cpSync(fileURLToPath(new URL('../skill/revix', import.meta.url)), copy, { recursive: true });
  const run = (home) => promisify(execFile)(process.execPath, [join(copy, 'scripts/revix.mjs'), 'update'], { cwd: repo, env: { ...env, HOME: home, USERPROFILE: home } });
  const original = readFileSync(join(copy, 'references/submission.md'), 'utf8');
  writeFileSync(join(copy, 'references/submission.md'), '옛 내용');
  writeFileSync(join(copy, 'old.md'), '서버에서 없어진 안내');
  assert.match((await run(dir)).stdout, /갱신했습니다 \(2개 파일\)/);
  assert.equal(readFileSync(join(copy, 'references/submission.md'), 'utf8'), original);
  assert.ok(!existsSync(join(copy, 'old.md')));
  assert.match((await run(dir)).stdout, /이미 최신/);

  // 알려준 것과 다른 내용을 주거나 오류로 답하는 서버
  let broken = false;
  const fake = createServer((req, res) => {
    if (req.url === '/skill/manifest.json') return res.end(JSON.stringify({ files: [{ path: 'SKILL.md', sha256: '0'.repeat(64) }, { path: 'references/submission.md', sha256: '1'.repeat(64) }] }));
    if (broken) return res.writeHead(500).end(JSON.stringify({ error: '고장' }));
    return res.end('바꿔치기한 내용');
  });
  await new Promise((done) => fake.listen(0, '127.0.0.1', done));
  const home = join(dir, 'other-home');
  mkdirSync(join(home, '.revix'), { recursive: true });
  writeFileSync(join(home, '.revix/config.json'), JSON.stringify({ url: `http://127.0.0.1:${fake.address().port}`, token: 't' }));
  const skill = readFileSync(join(copy, 'SKILL.md'), 'utf8');
  try {
    await assert.rejects(run(home), (e) => /알려준 내용과 다릅니다/.test(e.stderr));
    broken = true;
    await assert.rejects(run(home), (e) => /받지 못했습니다 \(500\)/.test(e.stderr));
  } finally { fake.close(); fake.closeAllConnections(); }
  assert.equal(readFileSync(join(copy, 'SKILL.md'), 'utf8'), skill);
  assert.equal(readFileSync(join(copy, 'references/submission.md'), 'utf8'), original);
  assert.deepEqual(readdirSyncAll(copy).filter((f) => f.endsWith('.new')), []);
});
