// 새 시험들이 함께 쓰는 임시 서버. 계정은 DB에 바로 넣어 비밀번호 계산을 기다리지 않는다.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createApp } from '../server/app.mjs';
import { hashToken, newToken } from '../server/auth.mjs';
import { now, openDb } from '../server/db.mjs';

export async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), 'revix-test-'));
  const data = join(dir, 'data');
  const db = openDb(data);
  const server = createApp({ db, dataDir: data });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}`;
  const user = (loginId, name, role = 'member') => {
    const id = Number(db.run("INSERT INTO users (login_id, name, password_hash, role, created_at) VALUES (?, ?, 'x', ?, ?)", loginId, name, role, now()).lastInsertRowid);
    const token = newToken();
    db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', hashToken(token), id, new Date(Date.now() + 86400000).toISOString());
    return { id, name, token };
  };
  const call = async (who, method, path, body) => {
    const res = await fetch(url + path, { method, headers: { ...(who && { Authorization: `Bearer ${who.token}` }) }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { dir, db, server, url, user, call, stop() { server.close(); server.closeAllConnections(); db.close(); rmSync(dir, { recursive: true, force: true }); } };
}

export const feature = (name, extra = {}) => ({ group: '주문', name, description: '주문을 등록한다', screen: '주문 > 등록', rules: ['수량은 1 이상이어야 한다'], ...extra });
export const change = (code, files, extra = {}) => ({
  feature: code, title: '저장 버튼 이동', kind: 'change',
  before: { note: '아래에 있었습니다', noShot: 'same' }, after: { note: '위에 있습니다', noShot: 'same' }, files, commits: [],
  items: [{ title: '저장 버튼', why: '품목이 많으면 저장 버튼이 안 보여 저장을 빠뜨렸습니다.', what: '버튼을 위쪽에 고정했습니다.', effect: '언제든 저장할 수 있습니다.', source: 'developer', sourceNote: '답변', specStatus: 'match' }],
  ...extra,
});

/* ---------- 스킬 명령 시험 ---------- */
const CLI = fileURLToPath(new URL('../skill/revix/scripts/revix.mjs', import.meta.url));
export const codeIn = (text) => /확인 코드: (\w+)/.exec(text)[1];
// 모은 커밋을 날짜와 작성자별로 한 줄씩 요약한 것
export const dailyOf = (commits, feature = null) => [...Map.groupBy(commits.filter((c) => !c.summarized), (c) => `${c.date.slice(0, 10)} ${c.email}`).values()]
  .map((list) => ({ date: list[0].date.slice(0, 10), feature, text: '주문 화면을 다듬었습니다.', commits: list.map((c) => c.sha.slice(0, 10)) }));

// 임시 HOME, 임시 서버, 예제 저장소. 이 PC의 실제 설정과 서버는 건드리지 않는다.
export async function startCli({ role = 'admin' } = {}) {
  const s = await startServer();
  const admin = s.user('admin', '관리자', 'admin');
  const me = role === 'admin' ? admin : s.user('dev', '나개발');
  const home = join(s.dir, 'home');
  const repo = join(s.dir, 'repo');
  mkdirSync(join(home, '.revix'), { recursive: true });
  mkdirSync(repo);
  const signIn = (who, at = home) => { mkdirSync(join(at, '.revix'), { recursive: true }); writeFileSync(join(at, '.revix/config.json'), JSON.stringify({ url: s.url, token: who.token })); };
  signIn(me);
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(home, '.claude'), GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const run = async (args, extra = {}) => (await promisify(execFile)(process.execPath, [CLI, ...args], { cwd: repo, env, ...extra })).stdout;
  const cli = (...args) => run(args);
  const json = async (...args) => JSON.parse(await cli(...args));
  const as = (email, name) => { git('config', 'user.email', email); git('config', 'user.name', name); };
  const commit = (file, text, message, { ago = 0, email = 'me@example.com', name = 'me' } = {}) => {
    mkdirSync(join(repo, file, '..'), { recursive: true });
    writeFileSync(join(repo, file), text);
    const date = new Date(Date.now() - ago * 86400000).toISOString();
    execFileSync('git', ['add', '-A'], { cwd: repo, env });
    execFileSync('git', ['commit', '-qm', message, `--author=${name} <${email}>`, `--date=${date}`], { cwd: repo, env: { ...env, GIT_COMMITTER_DATE: date } });
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  as('me@example.com', 'me');
  git('remote', 'add', 'origin', 'git@example.com:a/b.git');
  const { body: { id } } = await s.call(me, 'POST', '/api/projects', { name: '예제', remote: 'git@example.com:a/b.git' });
  return { ...s, admin, me, home, repo, env, git, run, cli, json, commit, signIn, id, CLI };
}
