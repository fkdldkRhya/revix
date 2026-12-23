// git에서 등록하지 않은 커밋과 아직 보내지 않은 커밋을 찾는다. /revix와 세션 시작 알림이 같은 규칙으로 세도록 여기 한곳에 둔다.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { commitDay, cutSubject, normalizeRemote, plainEmail } from './schema.mjs';

export class Stop extends Error {}
export const HOME = join(homedir(), '.revix');
export const LINK_FILE = '.revix.json';
export const GENERATED = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|composer\.lock|Gemfile\.lock|poetry\.lock|Cargo\.lock|gradle\.lockfile)$|\.min\.(js|css)$|\.(js|css)\.map$/;
const FIRST_DAYS = 365;
const BATCH = 1000;
const FULL_EVERY = 7 * 86400000;

// git을 여러 번 부르더라도 모두 합쳐 이 시간을 넘기지 않는다. Claude Code를 여는 것을 붙잡지 않기 위해서다.
let deadline;
export const limitGit = (ms) => { deadline = Date.now() + ms; };
export function git(args, { optional = false, input } = {}) {
  const timeout = deadline && deadline - Date.now();
  if (timeout <= 0) throw new Stop('git 응답이 늦어 중단했습니다');
  try {
    // 서명 확인을 켜 둔 PC에서는 커밋 목록 사이에 서명 글이 끼어들므로 끈다.
    return execFileSync('git', ['-c', 'log.showSignature=false', ...args], { encoding: 'utf8', input, timeout, windowsHide: true, maxBuffer: 256 * 1024 * 1024, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  } catch (error) {
    if (optional) return null;
    throw new Stop(`git ${args[0]} 실패: ${String(error.stderr || error.message).trim()}`);
  }
}

export function repoInfo() {
  const root = git(['rev-parse', '--show-toplevel'], { optional: true })?.trim();
  if (!root) throw new Stop('git 저장소가 아닙니다. 프로젝트 폴더에서 실행하세요');
  process.chdir(root);
  const first = git(['remote']).split('\n')[0];
  const remote = normalizeRemote(git(['remote', 'get-url', 'origin'], { optional: true }) ?? (first ? git(['remote', 'get-url', first]) : ''));
  return { root, name: basename(root), remote };
}

export const myEmail = () => plainEmail(git(['config', 'user.email'], { optional: true }));

export const splitZ = (text) => text.split('\0').filter(Boolean);
export const numstat = (text) => splitZ(text).map((row) => {
  const [added, deleted, ...path] = row.split('\t');
  return { path: path.join('\t'), added: Number(added) || 0, deleted: Number(deleted) || 0, binary: added === '-' };
});

// 이 PC에 있는 커밋 번호만 남긴다. 번호가 많아도 git은 한 번만 부른다.
export function localOnly(shas) {
  if (!shas.length) return new Set();
  const lines = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: `${shas.join('\n')}\n` }).split('\n');
  return new Set(shas.filter((sha, i) => / commit$/.test(lines[i] ?? '')));
}

const FORMAT = '%H%x1f%an%x1f%ae%x1f%aI%x1f%s';
const readLine = (line) => {
  const [sha, author, email, date, ...subject] = line.split('\x1f');
  return { sha, author: author.trim().slice(0, 100), email: plainEmail(email), date, subject: cutSubject(subject.join(' ')) };
};
const readLog = (args, input) => git(['log', '--no-merges', '--reverse', `--format=${FORMAT}`, ...args], { input }).split('\n').filter(Boolean).map(readLine);

/* ---------- 등록하지 않은 변경 ---------- */
// 서버에 등록된 커밋 가운데 이 PC에 있는 것. 등록할 때의 마지막 커밋이 이 PC에 없으면(리베이스 등) 그때의 커밋 목록으로 찾는다.
export function registered(recorded) {
  const ends = localOnly(recorded.map((r) => r.sha));
  const rest = recorded.filter((r) => !ends.has(r.sha)).map((r) => r.commits ?? []);
  const inside = localOnly(rest.flat());
  // 기준점은 목록마다 마지막 커밋 하나로 찾고, 빼는 것은 모두 뺀다.
  const lasts = rest.map((shas) => shas.findLast((sha) => inside.has(sha))).filter(Boolean);
  return { exclude: [...ends, ...inside], tips: [...ends, ...lasts] };
}

export function nearest(tips) {
  // 등록이 수백 번 쌓여도 git은 한 번만 부른다. HEAD에서 볼 때 등록된 커밋들과 갈라진 자리를 모두 찾아 준다.
  const reach = tips.length ? (git(['merge-base', '--all', 'HEAD', ...tips], { optional: true }) ?? '').split('\n').filter(Boolean) : [];
  if (reach.length < 2) return reach[0] ?? null;
  return reach.map((sha) => [sha, Number(git(['rev-list', '--count', `${sha}..HEAD`]))]).sort((a, b) => a[1] - b[1])[0][0];
}

// base 이후 HEAD까지의 커밋과, 이력에 남길 파일. 커밋마다 건드린 파일도 함께 돌려준다.
export function pendingWork({ base, exclude, recorded }) {
  const input = ['HEAD', ...exclude.map((sha) => `^${sha}`)].join('\n');
  const commits = readLog(['--stdin'], input);
  const touches = new Map();
  let sha;
  for (const part of splitZ(git(['log', '--no-merges', '--no-renames', '--format=%x1e%H', '--name-only', '-z', '--stdin'], { input }))) {
    const text = part.replace(/^\n+/, '');
    if (text.startsWith('\x1e')) { sha = text.slice(1).trim(); touches.set(sha, new Set()); } else if (text) touches.get(sha)?.add(text);
  }
  const touched = new Set([...touches.values()].flatMap((files) => [...files]));
  // 앞서 '커밋 전 상태'로 이미 등록한 파일이 그대로 커밋됐다면 다시 묻지 않는다.
  const kept = recorded.map((r) => r.working).filter((w) => Object.keys(w).some((path) => touched.has(path)));
  const now = new Map(kept.length ? splitZ(git(['ls-tree', '-r', '-z', '--full-tree', 'HEAD'])).map((row) => { const at = row.indexOf('\t'); return [row.slice(at + 1), row.slice(0, at).split(' ')[2]]; }) : []);
  const already = (path) => kept.some((w) => Object.hasOwn(w, path) && w[path] === (now.get(path) ?? 'deleted'));
  const changed = numstat(git(['diff', '--numstat', '-z', '--no-renames', base, 'HEAD'])).filter((f) => f.path !== LINK_FILE && touched.has(f.path) && !already(f.path));
  return { commits, changed, touches };
}

// 알림에 셀 커밋. /revix가 보여줄 파일을 하나라도 건드린 것만 센다.
export function countPending(recorded, email) {
  const { exclude, tips } = registered(recorded);
  const base = nearest(tips);
  if (!base) return null;
  const { commits, changed, touches } = pendingWork({ base, exclude, recorded });
  const visible = new Set(changed.map((f) => f.path).filter((path) => !GENERATED.test(path)));
  const real = commits.filter((c) => [...(touches.get(c.sha) ?? [])].some((path) => visible.has(path)));
  const mine = real.filter((c) => c.email === email);
  const oldest = Math.min(...mine.map((c) => Date.parse(c.date)).filter(Number.isFinite), Date.now());
  return { mine: mine.length, others: real.length - mine.length, days: Math.floor((Date.now() - oldest) / 86400000) };
}

/* ---------- 커밋 보내기 ---------- */
const stateFile = (url, projectId, remote) => {
  const folder = resolve(git(['rev-parse', '--git-common-dir']).trim());
  return join(HOME, 'sync', `${createHash('sha256').update([url, projectId, remote, folder].join('\n')).digest('hex').slice(0, 16)}.json`);
};

export async function writeJson(path, value, indent) {
  await mkdir(join(path, '..'), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, JSON.stringify(value, null, indent), { mode: 0o600 });
  await rename(temp, path);
}

const branchTips = () => [...new Set([git(['rev-parse', '--verify', '-q', 'HEAD^{commit}'], { optional: true })?.trim(), ...git(['for-each-ref', '--format=%(objectname)', 'refs/heads']).split('\n')].filter(Boolean))];

// 개발자가 말한 기간의 커밋을 보낸다. 1년보다 오래된 커밋도 정리할 수 있어야 하므로 어디까지 보냈는지는 보지 않는다. 다시 보내도 늘지 않는다.
export async function syncRange({ projectId, remote, from, to, post }) {
  const tips = branchTips();
  if (!tips.length) return;
  const since = new Date(Date.parse(`${from}T00:00:00Z`) - 2 * 86400000).toISOString().slice(0, 10);
  const commits = readLog([`--since=${since}`, '--stdin'], tips.join('\n')).filter((c) => { const day = commitDay(c.date); return day && day >= from && day <= to; });
  for (let i = 0; i < commits.length; i += BATCH) await post(`/api/projects/${projectId}/commits`, { remote, email: myEmail(), commits: commits.slice(i, i + BATCH) });
}

// 모든 로컬 브랜치의 커밋 정보를 보낸다. 어디까지 보냈는지는 날짜가 아니라 커밋 번호로 기억한다. 나중에 받은 커밋의 날짜가 더 이를 수 있다.
export async function syncCommits({ url, projectId, remote, post }) {
  const file = stateFile(url, projectId, remote);
  const saved = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  const tips = branchTips();
  if (!tips.length) return { sent: 0, added: 0 };
  // 서버를 백업으로 되돌렸거나 일부만 받아 둔 저장소를 마저 받았으면, 기억한 것과 달리 서버에 없는 커밋이 생긴다. 가끔 처음부터 다시 보내 메운다.
  const shallow = await readFile(git(['rev-parse', '--git-path', 'shallow']).trim(), 'utf8').catch(() => '');
  const cut = shallow && createHash('sha256').update(shallow).digest('hex').slice(0, 16);
  const trust = saved.cut === cut && Date.now() - (saved.fullAt ?? 0) < FULL_EVERY;
  const known = trust ? [...localOnly(saved.tips ?? [])] : [];
  const fullAt = known.length ? saved.fullAt : Date.now();
  const input = [...tips, ...known.map((sha) => `^${sha}`)].join('\n');
  const since = Date.now() - FIRST_DAYS * 86400000;
  const sentBefore = new Set(saved.sent ?? []);
  const commits = readLog([...(known.length ? [] : [`--since=${FIRST_DAYS + 1} days ago`]), '--stdin'], input)
    .filter((c) => commitDay(c.date) && !sentBefore.has(c.sha) && (known.length || Date.parse(c.date) >= since));
  const email = myEmail();
  let added = 0;
  if (commits.length || saved.email !== email) {
    for (let i = 0; i === 0 || i < commits.length; i += BATCH) {
      const part = commits.slice(i, i + BATCH);
      added += (await post(`/api/projects/${projectId}/commits`, { remote, email, commits: part })).added;
      part.forEach((c) => sentBefore.add(c.sha));
      // 중간에 끊겨도 다음에는 여기서부터 이어 보낸다.
      if (i + BATCH < commits.length) await writeJson(file, { tips: known, sent: [...sentBefore], email, cut, fullAt: saved.fullAt });
    }
  }
  await writeJson(file, { tips, sent: [], email, cut, fullAt });
  return { sent: commits.length, added };
}
