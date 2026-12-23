// 브라우저를 여는 시험. 오래 걸려서 다른 명령 시험과 함께 돌도록 나눠 둔다.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { browserPath } from '../skill/revix/scripts/browser.mjs';
import { startCli } from './helper.mjs';

let dir, repo, env, cli, json, CLI, stop;
before(async () => { ({ dir, repo, env, cli, json, CLI, stop } = await startCli()); });
after(() => stop());

test('캡처가 실패하면 그때 떠 있던 오류를 알려준다', { skip: !browserPath() && '브라우저 없음' }, async () => {
  const page = 'data:text/html;charset=utf-8,' + encodeURIComponent('<title>주문</title><p>사용 기간이 끝났습니다</p><script>setTimeout(()=>{throw new Error("license expired")},50)</script>');
  const out = join(dir, 'shot.png');
  await assert.rejects(cli('shot', '--url', page, '--out', out, '--do', 'click:#none'), (e) => /10초 안에/.test(e.stderr) && /license expired/.test(e.stderr) && /주문/.test(e.stderr));
  assert.ok(existsSync(join(dir, 'shot.failed.png')));
  assert.equal((await json('doctor')).ok, true);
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
