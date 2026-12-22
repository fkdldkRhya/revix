// 서버를 이 PC에 설치하고, PC를 켤 때 자동으로 실행되게 한다. launcher/ 의 스크립트가 이 파일을 부른다.
// Mac은 LaunchAgent, Linux는 systemd 사용자 서비스, Windows는 작업 스케줄러를 쓴다.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, networkInterfaces, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const MAC = process.platform === 'darwin';
const WINDOWS = process.platform === 'win32';
const HERE = realpathSync(join(dirname(fileURLToPath(import.meta.url)), '..'));
// 압축을 푼 폴더는 지우거나 옮기기 쉽고, Mac은 데스크탑과 다운로드 폴더를 자동 실행 프로그램이 읽지 못하게 막는다. 그래서 정해진 곳에 복사해 쓴다.
// 자동 실행으로 켜졌을 때는 지금 실행 중인 폴더가 곧 설치된 폴더다.
const HOME = process.argv[2] === 'run' ? HERE : join(realpathSync(homedir()), 'revix-server');
const ENV_FILE = join(HOME, 'server.env');
const LABEL = 'com.revix.server';
const PLIST = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
const UNIT = join(homedir(), '.config', 'systemd', 'user', 'revix-server.service');
const PROGRAM = ['server', 'skill', 'launcher', 'node_modules', 'package.json', 'package-lock.json', 'README.md', 'LICENSE',
  WINDOWS ? 'revix-windows.cmd' : MAC ? 'revix-mac.command' : 'revix-linux.sh'];

class Stop extends Error {}
const quiet = (program, args) => spawnSync(program, args, { encoding: 'utf8' });
const must = (program, args) => {
  const r = quiet(program, args);
  if (r.error || r.status !== 0) throw new Stop(`${program} ${args.join(' ')}\n${(r.error?.message ?? (r.stderr || r.stdout)).trim()}`);
};
const settings = () => {
  if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
  const host = process.env.HOST ?? '0.0.0.0';
  const dataDir = resolve(HOME, process.env.REVIX_DATA ?? 'data');
  return { port: Number(process.env.PORT ?? 4310), probe: ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host, dataDir, log: join(dataDir, 'server.log') };
};

/* ---- 운영체제별 자동 실행 ---- */
const xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const mac = {
  registered: () => existsSync(PLIST),
  async start() {
    const domain = `gui/${process.getuid()}`;
    // 바로 앞에서 멈췄으면 정리가 끝날 때까지 잠깐 거절된다.
    for (let i = 0; ; i++) {
      const r = quiet('launchctl', ['bootstrap', domain, PLIST]);
      if (r.status === 0 || quiet('launchctl', ['print', `${domain}/${LABEL}`]).status === 0) return;
      if (i === 10) throw new Stop(`자동 실행을 등록하지 못했습니다: ${(r.stderr || r.stdout).trim()}\nMac 화면에 로그인한 상태에서 다시 실행하세요.`);
      await sleep(500);
    }
  },
  stop() { quiet('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]); },
  register() {
    mkdirSync(dirname(PLIST), { recursive: true });
    const args = [process.execPath, '--disable-warning=ExperimentalWarning', join(HOME, 'server/service.mjs'), 'run'];
    writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join('')}</array>
  <key>WorkingDirectory</key><string>${xml(HOME)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict></plist>
`);
  },
  unregister() { mac.stop(); rmSync(PLIST, { force: true }); },
  note: '이 계정으로 로그인하면 자동으로 켜집니다. 정전 뒤에도 혼자 켜지게 하려면 시스템 설정에서 자동 로그인을 켜세요.\n서버가 켜져 있는 동안 Mac이 저절로 잠자기에 들어가지 않습니다(전원 연결 시).',
};

const unitText = (s) => `"${s.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$$$')}"`;
const linux = {
  registered: () => existsSync(UNIT),
  start() { must('systemctl', ['--user', 'start', 'revix-server']); },
  stop() { quiet('systemctl', ['--user', 'stop', 'revix-server']); },
  register() {
    const check = quiet('systemctl', ['--user', 'show-environment']);
    if (check.error || check.status !== 0) {
      throw new Stop('이 PC에서는 systemd 사용자 서비스를 쓸 수 없어 자동 실행을 등록하지 못했습니다.\nsu나 sudo로 바꾼 계정이 아니라, 서버를 돌릴 계정으로 직접 로그인해서 실행하세요.\nsystemd가 없는 PC라면 "직접 실행"으로 켤 수 있습니다.');
    }
    mkdirSync(dirname(UNIT), { recursive: true });
    writeFileSync(UNIT, `[Unit]
Description=revix server

[Service]
WorkingDirectory=${HOME.replaceAll('%', '%%')}
ExecStart=${[process.execPath, '--disable-warning=ExperimentalWarning', join(HOME, 'server/service.mjs'), 'run'].map(unitText).join(' ')}
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`);
    must('systemctl', ['--user', 'daemon-reload']);
    must('systemctl', ['--user', 'enable', 'revix-server']);
    // 로그인하지 않아도 켜지고, 로그아웃해도 꺼지지 않게 한다.
    const user = userInfo().username;
    const lingering = quiet('loginctl', ['show-user', user, '-p', 'Linger']).stdout?.trim() === 'Linger=yes';
    if (!lingering && quiet('loginctl', ['enable-linger', user]).status !== 0) {
      console.log('로그인하지 않아도 켜지게 하려면 관리자 권한이 필요합니다. 이 PC의 비밀번호를 물을 수 있습니다.');
      if (spawnSync('sudo', ['loginctl', 'enable-linger', user], { stdio: 'inherit' }).status !== 0) {
        linux.warning = `아직 로그아웃하면 서버가 꺼집니다. 관리자에게 이 명령을 부탁하세요:\n  sudo loginctl enable-linger ${user}`;
      }
    }
  },
  unregister() {
    quiet('systemctl', ['--user', 'disable', '--now', 'revix-server']);
    rmSync(UNIT, { force: true });
    quiet('systemctl', ['--user', 'daemon-reload']);
  },
  note: 'PC를 켜면 로그인하지 않아도 자동으로 켜집니다.\n다른 PC에서 접속되지 않으면 방화벽에서 포트를 여세요(ufw 또는 firewalld).',
};

const windowsTask = (action) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(HOME, 'launcher', 'windows-task.ps1'),
    '-Action', action, '-Dir', HOME, '-Node', process.execPath, '-Port', String(settings().port)], { stdio: 'inherit' });
  if (r.error || r.status !== 0) throw new Stop('Windows 작업 스케줄러 설정을 바꾸지 못했습니다. 관리자 권한을 묻는 창이 뜨면 "예"를 눌러 주세요.');
};
const windows = {
  registered: () => quiet('schtasks.exe', ['/Query', '/TN', 'revix-server']).status === 0,
  start: () => windowsTask('start'),
  stop: () => { if (windows.registered()) windowsTask('stop'); },
  register: () => windowsTask('register'),
  unregister: () => { if (windows.registered()) windowsTask('unregister'); },
  note: 'PC를 켜면 자동으로 켜집니다.\nWindows 설정의 전원 항목에서 절전 모드를 "안 함"으로 바꿔 주세요. 절전에 들어가면 다른 PC에서 접속할 수 없습니다.',
};
const os = MAC ? mac : WINDOWS ? windows : linux;

/* ---- 명령 ---- */
async function alive() {
  const { port, probe } = settings();
  try {
    const res = await fetch(`http://${probe}:${port}/skill/manifest.json`, { signal: AbortSignal.timeout(2000) });
    return res.ok && typeof (await res.json()).version === 'string';
  } catch {
    return false;
  }
}
const portFree = (port) => new Promise((done) => {
  const s = createServer().once('error', () => done(false)).listen(port, '0.0.0.0', () => s.close(() => done(true)));
});
async function waitFor(check, seconds) {
  for (let i = 0; i < seconds * 2; i++) { if (await check()) return true; await sleep(500); }
  return false;
}
function needInstall() {
  if (!os.registered()) throw new Stop('아직 설치하지 않았습니다. "설치"를 먼저 하세요.');
}
function addresses() {
  const { port } = settings();
  const lan = Object.values(networkInterfaces()).flat().filter((n) => n.family === 'IPv4' && !n.internal).map((n) => `http://${n.address}:${port}`);
  return `  이 PC에서   http://localhost:${port}\n  사내망에서  ${lan.join('\n              ') || '(네트워크 주소를 찾지 못했습니다)'}`;
}
async function waitUntilUp() {
  if (await waitFor(alive, 30)) return;
  throw new Stop(`서버가 30초 안에 켜지지 않았습니다. 기록을 확인하세요:\n  ${settings().log}`);
}

const commands = {
  async install() {
    const updating = os.registered();
    if (updating) { console.log('이미 설치되어 있어 새 버전으로 바꿉니다. 기록은 그대로 둡니다.'); await os.stop(); }
    if (HERE !== HOME) {
      // 설치할 폴더에 설정이 아직 없으면 압축을 푼 폴더에 적어 둔 server.env 를 가져간다.
      mkdirSync(HOME, { recursive: true, mode: 0o700 });
      if (existsSync(join(HERE, 'server.env')) && !existsSync(ENV_FILE)) cpSync(join(HERE, 'server.env'), ENV_FILE);
    }
    const { port, dataDir } = settings();
    if (!(await waitFor(() => portFree(port), 10))) {
      if (updating) await os.start();
      throw new Stop(`${port}번 포트를 다른 프로그램이 쓰고 있습니다. revix를 창에서 직접 켜 두었다면 그 창을 닫고 다시 하세요.\n다른 번호를 쓰려면 ${ENV_FILE} 파일에 PORT=번호 를 적으세요.`);
    }
    if (HERE !== HOME) {
      console.log(`프로그램을 복사합니다: ${HOME}`);
      for (const name of PROGRAM) {
        if (!existsSync(join(HERE, name))) continue;
        rmSync(join(HOME, name), { recursive: true, force: true });
        cpSync(join(HERE, name), join(HOME, name), { recursive: true });
      }
      // 설치 전에 압축을 푼 폴더에서 써 본 기록이 있으면 처음 한 번만 가져온다.
      if (existsSync(join(HERE, 'data', 'revix.db')) && !existsSync(join(dataDir, 'revix.db'))) {
        console.log('이 폴더에서 쓰던 기록을 함께 옮깁니다.');
        cpSync(join(HERE, 'data'), dataDir, { recursive: true });
      }
    }
    mkdirSync(dataDir, { recursive: true });
    if (!WINDOWS) chmodSync(dataDir, 0o700);
    await os.register();
    // Windows는 권한을 한 번만 묻도록 등록하면서 함께 켠다.
    if (!WINDOWS) await os.start();
    await waitUntilUp();
    console.log(`\n설치했습니다. 이 창을 닫아도 서버는 계속 실행됩니다.\n\n${addresses()}\n  설치 위치   ${HOME}\n\n${os.warning ?? os.note}`);
    const url = `http://localhost:${port}`;
    console.log(`\n처음이라면 이 PC에서 ${url} 을 열어 관리자 계정을 만드세요.`);
    if (MAC) quiet('open', [url]);
    else if (WINDOWS) quiet('rundll32.exe', ['url.dll,FileProtocolHandler', url]);
    else console.log(`화면이 없는 서버라면 관리자 PC에서 아래 명령을 실행해 둔 채 ${url} 을 여세요.\n  ssh -L ${port}:localhost:${port} ${userInfo().username}@서버주소`);
  },
  async start() {
    needInstall();
    if (await alive()) { console.log(`이미 켜져 있습니다.\n\n${addresses()}`); return; }
    await os.start();
    await waitUntilUp();
    console.log(`켰습니다.\n\n${addresses()}`);
  },
  async stop() {
    needInstall();
    await os.stop();
    if (!(await waitFor(async () => !(await alive()), 10))) throw new Stop('서버가 아직 켜져 있습니다. 다른 창에서 직접 켠 서버라면 그 창을 닫으세요.');
    console.log('껐습니다. 다시 켜거나 PC를 다시 켜면 실행됩니다.');
  },
  async restart() { await commands.stop(); await commands.start(); },
  async status() {
    const { log } = settings();
    console.log(`자동 실행  ${os.registered() ? '등록됨' : '등록 안 됨'}\n서버       ${(await alive()) ? '켜져 있음' : '꺼져 있음'}\n${addresses()}\n  기록        ${log}`);
  },
  async uninstall() {
    needInstall();
    await os.unregister();
    console.log(`자동 실행을 없애고 서버를 껐습니다. 등록된 이력은 지우지 않았습니다:\n  ${settings().dataDir}\n모두 지우려면 이 폴더를 직접 지우세요: ${HOME}`);
  },
  // 자동 실행이 부르는 명령. 화면이 없으므로 출력은 파일에 남긴다.
  async run() {
    const { log } = settings();
    mkdirSync(dirname(log), { recursive: true });
    if (existsSync(log) && statSync(log).size > 5_000_000) renameSync(log, `${log}.old`);
    const write = (chunk, encoding, done) => {
      appendFileSync(log, chunk);
      (typeof encoding === 'function' ? encoding : done)?.();
      return true;
    };
    process.stdout.write = write;
    process.stderr.write = write;
    process.on('uncaughtExceptionMonitor', (error) => appendFileSync(log, `${error.stack}\n`));
    console.log(`\n[${new Date().toLocaleString('sv-SE')}] 시작`);
    if (MAC) spawn('/usr/bin/caffeinate', ['-is', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}).unref();
    process.argv.splice(2);
    await import('./index.mjs');
  },
};
// 설치한 뒤에는 설치된 폴더의 기록을 다뤄야 한다.
const server = (...args) => {
  const base = os.registered() ? HOME : HERE;
  spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(base, 'server/index.mjs'), ...args], { cwd: base, stdio: 'inherit' });
};
commands.foreground = async () => {
  if (await alive()) throw new Stop('서버가 이미 켜져 있습니다.');
  console.log('이 창을 닫거나 Ctrl+C를 누르면 서버가 꺼집니다.\n');
  server();
};
commands['reset-admin-password'] = () => server('reset-admin-password');
commands['set-ai-key'] = () => server('set-ai-key');
commands['fetch-browser'] = () => server('fetch-browser');

const MENU = [
  ['install', '설치 (PC를 켤 때 자동 실행, 새 버전으로 바꿀 때도)'], ['start', '서버 켜기'], ['stop', '서버 끄기'], ['restart', '서버 다시 켜기'], ['status', '상태와 주소 보기'],
  ['uninstall', '자동 실행 없애기 (이력은 남김)'], ['foreground', '설치하지 않고 직접 실행'],
  ['reset-admin-password', '관리자 비밀번호 초기화'], ['set-ai-key', 'AI 키 저장'],
];
async function menu() {
  console.log(`\nrevix 서버\n\n${MENU.map(([, label], i) => `  ${String(i + 1).padStart(2)}. ${label}`).join('\n')}\n`);
  const ask = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await ask.question('번호를 입력하고 Enter를 누르세요: ');
  ask.close();
  console.log();
  return MENU[Number(answer) - 1]?.[0];
}

const name = process.argv[2] ?? await menu();
if (!Object.hasOwn(commands, name ?? '')) {
  console.error(`쓸 수 있는 명령: ${Object.keys(commands).filter((c) => c !== 'run').join(', ')}`);
  process.exit(1);
}
try {
  await commands[name]();
} catch (error) {
  if (!(error instanceof Stop)) throw error;
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
