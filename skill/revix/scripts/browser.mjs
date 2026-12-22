// 화면 캡처에 쓸 브라우저를 찾고, 없으면 받아서 ~/.revix/browser 에 풀어 둔다. 관리자 권한이 필요 없고 평소 쓰는 브라우저도 건드리지 않는다.
// 서버도 이 파일을 함께 쓴다 (사내에 나눠 줄 설치 파일을 미리 받아 둘 때).
import { execFileSync } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const LIST = 'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json';
const DIR = join(homedir(), '.revix', 'browser');
export const PLATFORMS = {
  'mac-arm64': 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  'mac-x64': 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  win64: 'chrome.exe',
  linux64: 'chrome',
};
const platform = () => ({ darwin: process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64', win32: 'win64', linux: process.arch === 'x64' ? 'linux64' : null }[process.platform] ?? null);
const installed = () => (platform() ? join(DIR, `chrome-${platform()}`, PLATFORMS[platform()]) : null);

export function browserPath() {
  const env = process.env;
  const system = {
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    win32: [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter(Boolean)
      .flatMap((d) => [join(d, 'Google/Chrome/Application/chrome.exe'), join(d, 'Microsoft/Edge/Application/msedge.exe')]),
    linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge'],
  }[process.platform] ?? [];
  // REVIX_CHROME을 정했으면 그것만 본다. 다른 브라우저로 조용히 바꾸지 않는다.
  const candidates = env.REVIX_CHROME ? [env.REVIX_CHROME] : [...system, installed()];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

async function save(res, target) {
  const partial = `${target}.${process.pid}.part`;
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(partial));
    await rename(partial, target);
  } finally {
    await rm(partial, { force: true });
  }
}

export async function downloadOfficial(name, target) {
  const list = await (await fetch(LIST, { signal: AbortSignal.timeout(20000) })).json();
  const { version, downloads } = list.channels.Stable;
  const url = downloads.chrome.find((d) => d.platform === name)?.url;
  if (!url?.startsWith('https://storage.googleapis.com/chrome-for-testing-public/')) throw new Error(`${name}용 브라우저 내려받기 주소를 찾지 못했습니다`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`브라우저를 내려받지 못했습니다 (${res.status})`);
  await save(res, target);
  return version;
}

// 사내 서버에 받아 둔 것이 있으면 그것을 쓰고, 없으면 Chrome 공식 배포처에서 받는다.
export async function installBrowser(server) {
  const name = platform();
  if (!name) throw new Error('이 PC 환경을 지원하는 캡처용 브라우저가 없습니다. Chrome 또는 Edge를 직접 설치하세요');
  await mkdir(DIR, { recursive: true, mode: 0o700 });
  const zip = join(DIR, `${name}.zip`);
  let from = '사내 서버';
  try {
    const res = server ? await fetch(`${server}/skill/browser/${name}.zip`).catch(() => null) : null;
    if (res?.ok) await save(res, zip);
    else { await res?.body?.cancel(); from = 'Chrome 공식 배포처'; await downloadOfficial(name, zip); }
    await rm(join(DIR, `chrome-${name}`), { recursive: true, force: true });
    if (process.platform === 'darwin') execFileSync('ditto', ['-xk', zip, DIR]);
    else if (process.platform === 'win32') execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', DIR]);
    else execFileSync('unzip', ['-q', '-o', zip, '-d', DIR]);
  } catch (error) {
    throw new Error(`캡처용 브라우저를 설치하지 못했습니다 (${error.message}). 인터넷이 제한된 환경이라면 서버 PC에서 npm run fetch-browser를 실행해 두면 사내 서버에서 내려받을 수 있습니다. Chrome 또는 Edge를 직접 설치해도 됩니다`);
  } finally {
    await rm(zip, { force: true });
  }
  if (!existsSync(installed())) throw new Error('압축을 풀었지만 브라우저 실행 파일을 찾을 수 없습니다');
  return { path: installed(), from };
}
