import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { keyPath } from './ai.mjs';
import { createApp } from './app.mjs';
import { createBackup } from './backup.mjs';
import { PLATFORMS, downloadOfficial } from '../skill/revix/scripts/browser.mjs';
import { needsSetup, openDb, resetAdminPassword } from './db.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// 자동 실행에서는 환경변수를 줄 수 없으므로 server.env 파일로도 설정을 받는다. 이미 있는 환경변수가 우선한다.
if (existsSync(join(root, 'server.env'))) process.loadEnvFile(join(root, 'server.env'));
const dataDir = resolve(root, process.env.REVIX_DATA ?? 'data');
const port = Number(process.env.PORT ?? 4310);
const host = process.env.HOST ?? '0.0.0.0';

// 키는 화면이나 명령 기록에 남지 않도록 입력을 보여주지 않고 받아, 이 PC의 파일에만 둔다. 백업에도 들어가지 않는다.
if (process.argv[2] === 'set-ai-key') {
  process.stdout.write('Anthropic API 키를 붙여 넣고 Enter를 누르세요. 화면에는 보이지 않습니다. 빈 채로 누르면 저장된 키를 지웁니다.\n> ');
  const input = createInterface({ input: process.stdin, output: new Writable({ write: (chunk, encoding, done) => done() }), terminal: process.stdin.isTTY });
  const key = await new Promise((done) => { input.once('line', done); input.once('close', () => done(null)); });
  input.close();
  if (key === null) console.log('\n바꾸지 않았습니다.');
  else if (!key.trim()) { rmSync(keyPath(dataDir), { force: true }); console.log('\n저장된 키를 지웠습니다.'); }
  else if (/\s/.test(key.trim())) { console.log('\n키에 빈칸이 섞여 있어 저장하지 않았습니다.'); process.exit(1); }
  else {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(keyPath(dataDir), key.trim(), { mode: 0o600 });
    chmodSync(keyPath(dataDir), 0o600);
    console.log('\n저장했습니다. 서버를 다시 켜지 않아도 됩니다. 관리자 화면의 AI 설정에서 연결을 확인하고 켜세요.');
  }
  process.exit(0);
}

// 인터넷이 막힌 개발자 PC도 캡처 도구를 받을 수 있게 서버에 미리 받아 둔다.
if (process.argv[2] === 'fetch-browser') {
  const names = process.argv.length > 3 ? process.argv.slice(3) : ['win64', 'mac-arm64', 'mac-x64'];
  const wrong = names.filter((n) => !Object.hasOwn(PLATFORMS, n));
  if (wrong.length) { console.error(`모르는 종류입니다: ${wrong.join(', ')} (${Object.keys(PLATFORMS).join(', ')})`); process.exit(1); }
  mkdirSync(join(dataDir, 'browsers'), { recursive: true });
  for (const name of names) {
    console.log(`${name} 받는 중...`);
    console.log(`  ${await downloadOfficial(name, join(dataDir, 'browsers', `${name}.zip`))} 저장했습니다`);
  }
  process.exit(0);
}

const db = openDb(dataDir);

if (process.argv[2] === 'reset-admin-password') {
  const reset = await resetAdminPassword(db);
  console.log(reset
    ? `임시 비밀번호로 로그인하면 새 비밀번호를 정하는 화면이 나옵니다.\n\n  아이디         ${reset.loginId}\n  임시 비밀번호  ${reset.password}\n`
    : '아직 관리자 계정이 없습니다. 서버를 실행하고 웹 화면에서 만드세요.');
  db.close();
  process.exit(0);
}

const backup = createBackup({ db, dataDir, dir: process.env.REVIX_BACKUP ? resolve(root, process.env.REVIX_BACKUP) : undefined });
const server = createApp({ db, dataDir, publicUrl: process.env.REVIX_URL, backup });

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `포트 ${port}번을 이미 쓰고 있습니다. PORT=다른번호 로 실행하세요.` : error);
  process.exit(1);
});

server.listen(port, host, () => {
  const lan = Object.values(networkInterfaces()).flat()
    .filter((net) => net.family === 'IPv4' && !net.internal)
    .map((net) => `http://${net.address}:${port}`);
  console.log(`revix 수집 서버를 시작했습니다.
  이 PC에서   http://localhost:${port}
  사내망에서  ${lan.join('\n              ') || '(네트워크 주소를 찾지 못했습니다)'}
  데이터      ${dataDir}`);
  // 백업을 먼저 뜬 다음에 지워서, 지운 이미지도 그날 백업에는 남는다.
  const hourly = () => backup.daily().then((done) => (done ? server.sweepImages() : console.error('[이미지 정리 건너뜀] 오늘 백업이 없습니다'))).catch((error) => console.error('[이미지 정리 실패]', error.message));
  hourly();
  setInterval(hourly, 3600000).unref();
  if (needsSetup(db)) console.log(`\n처음 실행하셨습니다. 이 PC의 브라우저에서 http://localhost:${port} 을 열어 관리자 계정을 만드세요.`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => {
      db.close();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}
