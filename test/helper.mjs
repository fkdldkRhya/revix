// 새 시험들이 함께 쓰는 임시 서버. 계정은 DB에 바로 넣어 비밀번호 계산을 기다리지 않는다.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
