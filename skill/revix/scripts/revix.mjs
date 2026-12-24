#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { applyDefault, NOTICE, pickProject, sendInBackground, sessionStart, status, SYNC_OFF, toggle, undecided } from './auto.mjs';
import { browserPath, installBrowser } from './browser.mjs';
import { git, GENERATED, HOME, LINK_FILE, localOnly, nearest, numstat, pendingWork, registered, repoInfo, splitZ, Stop, syncCommits, syncRange } from './commits.mjs';
import { commitDay, exampleText, findJargon, isDay, matchDaily, namesText, ruleLines, SOURCES, SPEC_STATUS, KINDS, NO_SCREEN, NO_SHOT, splitRules, validateDaily, validateLinks, validateSpecPatch, validateSubmission } from './schema.mjs';

const CONFIG = join(HOME, 'config.json');
const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..');

const HELP = `사용법: node revix.mjs <명령>

  login <서버주소>            아이디와 비밀번호로 로그인 (개발자가 터미널에서 직접 실행)
  start                       프로젝트 연결 상태, 명세서 유무, 작성 중인 문서를 한 번에 확인
  create-project <이름>       새 프로젝트를 생성하고 현재 저장소와 연결 [--description 설명]
  link <프로젝트번호>         현재 저장소를 기존 프로젝트와 연결
  spec                        최신 기능 명세서 조회
  spec-check [파일]           명세서 양식 검사 및 확인용 요약 출력 (생략 시 specFile 사용)
  spec-push [파일] --confirm <코드>   spec-check 확인 코드로 명세서 등록
  collect                     마지막 등록 이후 변경 사항 수집
      --working               커밋하지 않은 변경 포함
      --from <커밋|root>      수집 시작 지점 지정
      --baseline              변경 이력 없이 현재 커밋을 기준점으로 등록
  prev-shot <기능코드>        서버에 저장된 마지막 '변경 후' 화면 이미지 내려받기 --out 파일
  browser <주소>              로그인이 필요한 화면용 브라우저 실행 (기본은 창 숨김) [--do 동작]...
      --show                  브라우저 창을 띄워 직접 로그인
      --close                 열린 브라우저 종료
  doctor [--install]          화면 캡처 환경 점검 (브라우저가 없으면 --install로 설치)
  capture --out 파일          웹이 아닌 화면의 영역을 마우스로 선택해 캡처
  shot --out 파일             화면 캡처 [--url 주소] [--mark 번호=선택자]... [--do 동작]...
                              [--mask 선택자]... [--clip 선택자] [--full] [--width 1440] [--height 900]
  mark <이미지>               기존 이미지에 번호 위치 표시 --box 번호=x,y,w,h (이미지 대비 %)
  check                       문서 검사 및 확인용 요약 출력
  submit --confirm <코드>     check 확인 코드로 이력 등록
  files-check                 기능별 근거 파일 목록 검사 및 확인용 요약 출력
  files-push --confirm <코드> files-check 확인 코드로 근거 파일 등록 (명세서 판은 바뀌지 않음)
  recap                       아직 정리하지 않은 최근 30일 커밋 모으기 [--from 날짜] [--to 날짜]
      --skip                  최근 30일 커밋을 정리하지 않기로 기록 (다시 묻지 않음)
  recap-check                 지난 커밋 요약 검사 및 확인용 요약 출력
  recap-push --confirm <코드> recap-check 확인 코드로 지난 커밋 요약 등록
  auto                        알림과 자동 수집의 상태 확인
  remind on|off               Claude Code를 열 때 등록하지 않은 커밋 알림 켜기/끄기
  sync on|off                 Claude Code를 열 때 커밋 정보 자동 수집 켜기/끄기
  update                      스킬을 서버의 최신 버전으로 갱신`;

const print = (value) => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));

/* ---------- 서버 ---------- */
let serverUrl = 'http://서버주소:4310';
const LOGIN_HELP = (why) => `${why}. 개발자가 별도 터미널에서 직접 실행해야 합니다:\n  node "${fileURLToPath(import.meta.url)}" login ${serverUrl}`;

async function config() {
  const saved = JSON.parse(await readFile(CONFIG, 'utf8').catch(() => '{}'));
  if (saved.url) serverUrl = saved.url;
  if (!saved.token) throw new Stop(LOGIN_HELP('서버에 로그인되어 있지 않습니다'));
  return saved;
}

async function request(method, path, body, { url } = {}) {
  const target = url ? { url } : await config();
  const raw = Buffer.isBuffer(body);
  let res;
  try {
    res = await fetch(target.url + path, {
      method,
      headers: { ...(target.token && { Authorization: `Bearer ${target.token}` }), ...(body && !raw && { 'Content-Type': 'application/json' }) },
      body: raw ? body : body && JSON.stringify(body),
    });
  } catch {
    throw new Stop(`revix 서버(${target.url})에 연결할 수 없습니다. 사내망 연결과 서버 상태를 확인하세요`);
  }
  if (res.ok) return res;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && target.token) throw new Stop(LOGIN_HELP('로그인이 만료되었거나 비밀번호가 변경되었습니다'));
  const details = data.errors?.map((e) => `\n  - ${e}`).join('') ?? '';
  throw new Stop(`${data.error ?? `서버 오류 (${res.status})`}${details}`);
}
const api = async (...args) => (await request(...args)).json();

function ask(question, { hidden = false } = {}) {
  if (!process.stdin.isTTY) throw new Stop('비밀번호는 터미널에서 직접 입력해야 합니다. 별도 터미널 창에서 실행하세요');
  process.stdout.write(question);
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  return new Promise((ok, fail) => {
    let text = '';
    const finish = (done) => { process.stdin.removeAllListeners('data'); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); done(); };
    process.stdin.on('data', (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return finish(() => ok(hidden ? text : text.trim()));
        if (ch === '\u0003') return finish(() => fail(new Stop('취소했습니다')));
        if (ch === '\u007f' || ch === '\b') {
          if (text && !hidden) process.stdout.write('\b \b');
          text = text.slice(0, -1);
        } else if (ch >= ' ') {
          text += ch;
          if (!hidden) process.stdout.write(ch);
        }
      }
      return undefined;
    });
  });
}

/* ---------- git과 작업 폴더 ---------- */
async function matchProject(repo) {
  const [{ projects }, { user }] = await Promise.all([api('GET', '/api/tree'), api('GET', '/api/me')]);
  const open = projects.filter((p) => !p.archived);
  const brief = (p) => ({ id: p.id, name: p.name, description: p.description, mine: p.memberIds.includes(user.id) || user.role === 'admin', specRev: p.specRev });
  const mine = open.filter((p) => p.memberIds.includes(user.id)).map(brief);

  const pinned = JSON.parse(await readFile(join(repo.root, LINK_FILE), 'utf8').catch(() => '{}')).projectId;
  const found = pickProject(repo, projects, pinned);
  if (found.length === 1) return { status: 'matched', project: brief(found[0]), user: user.name };
  if (found.length > 1) return { status: 'ambiguous', candidates: found.map(brief), user: user.name };

  const plain = (s) => s.toLowerCase().replace(/[\s_-]/g, '');
  const similar = open.filter((p) => plain(p.name).includes(plain(repo.name)) || plain(repo.name).includes(plain(p.name))).map(brief);
  return { status: 'none', similar, mine, user: user.name };
}

async function current() {
  const repo = repoInfo();
  const match = await matchProject(repo);
  if (match.status !== 'matched') throw new Stop('이 저장소와 연결된 프로젝트가 없습니다. 먼저 start를 실행하세요');
  const slug = createHash('sha256').update(repo.remote || repo.root).digest('hex').slice(0, 8);
  const workDir = join(HOME, 'work', `${match.project.id}-${slug}`);
  await mkdir(workDir, { recursive: true });
  // 근거 파일과 지난 커밋 정리는 이력 등록과 따로 진행되므로, 등록할 때 함께 치워지지 않게 작업 폴더 밖에 둔다.
  const aside = (name) => `${workDir}-${name}.json`;
  return { repo, project: match.project, workDir, files: { links: aside('files'), recap: aside('recap-commits'), recapDraft: aside('recap'), collect: join(workDir, 'collect.json'), draft: join(workDir, 'submission.json'), spec: join(workDir, 'spec.json') } };
}

async function readJsonFile(path) {
  let text;
  try { text = await readFile(path, 'utf8'); } catch { throw new Stop(`파일이 없습니다: ${path}`); }
  try { return JSON.parse(text); } catch (error) { throw new Stop(`JSON 형식이 잘못됐습니다 (${path}): ${error.message}`); }
}

// 명세서의 기능 사진. 경로를 작업 폴더 기준으로 풀고, 없는 파일을 알려준다. 읽은 내용은 확인 코드와 올리기에 쓴다.
async function specImages(upsert, workDir, at, errors) {
  const images = {};
  for (const [i, f] of (Array.isArray(upsert) ? upsert : []).entries()) {
    if (!f || typeof f.image !== 'string' || !f.image) continue;
    f.image = isAbsolute(f.image) ? f.image : join(workDir, f.image);
    if (existsSync(f.image)) images[f.image] ??= await readFile(f.image);
    else errors.push(`${at}.upsert[${i}].image: 파일이 없습니다 (${f.image})`);
  }
  return images;
}
async function upload(images) {
  const ids = {};
  for (const [path, data] of Object.entries(images)) ids[path] = (await api('PUT', '/api/images', data)).id;
  return ids;
}

async function linkRepo(repo, id) {
  if (repo.remote) await api('POST', `/api/projects/${id}/repos`, { remote: repo.remote });
  if (!repo.remote || (await matchProject(repo)).status !== 'matched') {
    await writeFile(join(repo.root, LINK_FILE), `${JSON.stringify({ projectId: Number(id) }, null, 2)}\n`);
    return `${LINK_FILE} 파일로 연결했습니다. 이 파일을 커밋하면 동료 PC에서도 바로 연결됩니다`;
  }
  return `저장소 주소(${repo.remote})로 연결했습니다`;
}

/* ---------- 변경 수집 ---------- */
function versionCandidate(root) {
  const tag = git(['tag', '--points-at', 'HEAD', '--sort=-creatordate']).split('\n')[0];
  if (tag) return { version: tag, versionFrom: 'git 태그' };
  const d = new Date();
  const date = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('.');
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version; } catch { /* package.json이 없는 프로젝트 */ }
  // 0.0.0이나 1.0.0은 만들 때 기본값 그대로 둔 경우가 많아 버전으로 보지 않는다.
  return pkg && !['0.0.0', '1.0.0', '0.1.0'].includes(pkg) ? { version: pkg, versionFrom: 'package.json' } : { version: date, versionFrom: '날짜' };
}

// 커밋 정보를 보내고, 그 가운데 아직 요약하지 않은 것을 받는다. 커밋 정보가 안 가도 이력 등록은 할 수 있어야 하므로 여기서 멈추지 않는다.
async function sync({ repo, project }, range) {
  try {
    const { url } = await config();
    const to = { url, projectId: project.id, remote: repo.remote, post: (path, body) => api('POST', path, body) };
    await (range ? syncRange({ ...to, ...range }) : syncCommits(to));
    return '';
  } catch (error) { return `커밋 정보를 서버에 보내지 못했습니다: ${error.message}`; }
}
const unsummarized = ({ repo, project }, from, to) => api('GET', `/api/projects/${project.id}/unsummarized?${new URLSearchParams({ remote: repo.remote, from, to })}`);
const localDay = (ago = 0) => { const d = new Date(Date.now() - ago * 86400000); return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-'); };
const RECAP_DAYS = 30;

// 저장소마다 한 번만 하는 지난 커밋 정리. 이번에 등록할 커밋은 이력과 함께 요약되므로 빼고 센다.
async function backlog(ctx, current = []) {
  if (!ctx.project.specRev || !ctx.project.mine) return {};
  const { backlogDone, commits } = await unsummarized(ctx, localDay(RECAP_DAYS - 1), localDay());
  if (backlogDone) return {};
  const now = new Set(current.map((c) => c.sha));
  const here = localOnly(commits.flatMap((c) => c.shas));
  const count = commits.filter((c) => c.shas.some((sha) => here.has(sha)) && !c.shas.some((sha) => now.has(sha))).length;
  return count ? { backlog: { commits: count, note: `최근 ${RECAP_DAYS}일 커밋 중 아직 정리하지 않은 것이 있습니다. 이번 등록을 마친 뒤 recap을 실행하세요 (저장소마다 한 번)` } } : {};
}

async function collect({ from, working, baseline }) {
  const ctx = await current();
  const { repo, project, workDir, files: paths } = ctx;
  const head = git(['rev-parse', 'HEAD'], { optional: true })?.trim();
  if (!head) throw new Stop('아직 커밋이 없는 저장소입니다. 첫 커밋을 만든 뒤 실행하세요');
  const branch = git(['branch', '--show-current']).trim();
  const syncWarning = project.mine ? await sync(ctx) : '';
  const warn = syncWarning && { syncWarning };

  const links = await api('GET', `/api/projects/${project.id}/feature-files?remote=${encodeURIComponent(repo.remote)}`);
  const basisNeeded = repo.remote && project.specRev && project.mine && !links.filled
    && { basisNeeded: { file: paths.links, note: '명세서는 있지만 이 저장소의 근거 파일이 없습니다. 이번 등록을 마친 뒤 기능별 파일 목록을 만들어 files-check로 확인받으세요' } };

  if (baseline) {
    const res = await api('POST', `/api/projects/${project.id}/submissions`, { repo: { remote: repo.remote, branch, to: head } });
    return { status: 'baseline', message: `${head.slice(0, 7)} 커밋을 기준점으로 등록했습니다. 다음부터는 이후 변경 사항만 수집합니다`, submission: res.id, ...warn, ...basisNeeded, ...await backlog(ctx),
      ...(!project.specRev && { specNeeded: { from: head, note: '기능 명세서가 없습니다. 현재 코드 기준으로 1판을 작성하세요' } }) };
  }

  const recorded = await api('GET', `/api/projects/${project.id}/recorded?remote=${encodeURIComponent(repo.remote)}`);
  const known = registered(recorded);
  let base;
  let exclude = [];
  if (from === 'root') base = git(['hash-object', '-t', 'tree', '--stdin'], { input: '' }).trim();
  else if (from) {
    base = git(['rev-parse', '--verify', '--end-of-options', `${from}^{commit}`]).trim();
    exclude = [base];
  } else if (known.tips.length) {
    exclude = known.exclude;
    base = nearest(known.tips);
    if (!base) throw new Stop('등록된 커밋과 이어지지 않는 브랜치입니다. --from 으로 시작 커밋을 지정하세요');
  } else if (recorded.length) {
    throw new Stop('마지막으로 등록한 커밋이 이 PC에 없습니다. git pull(또는 fetch) 후 다시 실행하세요');
  } else {
    return {
      status: 'first', project: project.name,
      message: '이 저장소는 등록 기록이 없습니다. 어디부터 이력으로 남길지 개발자에게 확인한 뒤 --from <커밋> 또는 --baseline 으로 다시 실행하세요',
      recentCommits: git(['log', '-20', '--format=%h %as %an %s']).trim().split('\n'), ...warn,
    };
  }

  const work = pendingWork({ base, exclude, recorded });
  const { commits } = work;
  let { changed } = work;
  const dirty = [...numstat(git(['diff', '--numstat', '-z', '--no-renames', 'HEAD'])),
    ...splitZ(git(['ls-files', '-o', '--exclude-standard', '-z'])).map((path) => ({ path, added: 0, deleted: 0, untracked: true }))]
    .filter((f) => f.path !== LINK_FILE);
  const blobs = {};
  if (working) {
    for (const file of dirty) {
      blobs[file.path] = existsSync(file.path) ? git(['hash-object', '--', file.path]).trim() : 'deleted';
      changed = [...changed.filter((f) => f.path !== file.path), { ...file, uncommitted: true }];
    }
  }
  if (!commits.length && !changed.length) {
    return { status: 'nothing', message: '마지막 등록 이후 새 커밋이 없습니다', uncommittedFiles: dirty.map((f) => f.path), ...warn, ...basisNeeded, ...await backlog(ctx) };
  }

  const days = commits.map((c) => commitDay(c.date)).filter(Boolean).sort();
  // 요약했다고 서버가 알려준 것만 뺀다. 서버가 모르는 커밋은 아직 요약하지 않은 것이다. 날짜를 읽을 수 없는 커밋은 통계에 넣을 수 없어 함께 뺀다.
  const done = new Set(days.length && !syncWarning ? (await unsummarized(ctx, days[0], days.at(-1))).summarized ?? [] : []);
  const listed = commits.map((c) => ({ ...c, ...((!commitDay(c.date) || done.has(c.sha)) && { summarized: true }) }));

  const generated = changed.filter((f) => GENERATED.test(f.path));
  const related = relatedFeatures(links, changed.filter((f) => !generated.includes(f)).map((f) => f.path));
  const result = {
    status: 'ok', project: project.name, ...versionCandidate(repo.root),
    diffBase: base, commits: listed, files: changed.filter((f) => !generated.includes(f)).map((f) => ({ ...f, ...(related[f.path] && { related: related[f.path].slice(0, MAX_RELATED) }) })),
    autoExcluded: generated.map((f) => f.path),
    uncommittedNotIncluded: working ? [] : dirty.map((f) => f.path),
  };
  await writeFile(paths.collect, JSON.stringify({
    repo: { remote: repo.remote, branch, from: from === 'root' ? '' : base, to: head, commits, files: changed.map((f) => f.path), working: blobs },
    autoExcluded: result.autoExcluded, related, summarized: listed.filter((c) => c.summarized).map((c) => c.sha),
  }, null, 2));
  // 지금 코드로 첫 명세서를 만들면 이번 변경이 이미 들어 있어 비교할 것이 없어진다. 변경 전 코드로 만들게 한다.
  const specNeeded = !project.specRev && (from === 'root'
    ? { from: null, note: '기능 명세서가 없고 첫 커밋부터 등록하므로 이전 상태가 없습니다. 모든 기능을 문서의 spec에 새 기능으로 작성하세요 (baseRev 0)' }
    : { from: base, oldCode: join(workDir, 'old'), note: '기능 명세서가 없습니다. 이번 변경 전 시점의 코드로 1판을 먼저 작성해 등록하세요' });
  return { ...result, ...(specNeeded && { specNeeded }), ...basisNeeded, ...await backlog(ctx, commits), ...warn, workDir, draftFile: paths.draft, specFile: paths.spec };
}

// 바뀐 파일마다 관련 있어 보이는 기능. 근거 파일이 먼저이고, 그다음은 지난 이력에 많이 나온 순서다. 참고 자료일 뿐 판정은 아니다.
const MAX_RELATED = 5;
function relatedFeatures({ basis, history }, files) {
  const rules = basis.map((b) => ({ code: b.code, plain: new Set(b.files), patterns: b.files.filter((f) => f.includes('*')).map(toPattern) }));
  const past = Map.groupBy(history, (row) => row.path);
  const out = {};
  for (const path of files) {
    const codes = new Set(rules.filter((r) => r.plain.has(path) || r.patterns.some((p) => p.test(path))).map((r) => r.code));
    for (const row of [...(past.get(path) ?? [])].sort((a, b) => b.count - a.count)) codes.add(row.code);
    if (codes.size) out[path] = [...codes];
  }
  return out;
}

/* ---------- 문서 검사와 등록 ---------- */
const toPattern = (glob) => new RegExp(`^${glob.split(/(\*\*\/?|\*)/).map((part) => (part === '**/' ? '(?:.*/)?' : part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`);

const missing = (list, tree) => (Array.isArray(list) ? list : []).filter((f) => typeof f === 'string' && !(tree.includes(f) || (f.includes('*') && tree.some((path) => toPattern(f).test(path)))));

// 하루 요약을 모은 커밋과 맞춰 보고, 커밋 번호를 온전한 것으로 바꿔 둔다.
function checkDaily({ value, features, commits, done = [], required, outside }, errors) {
  const daily = value.daily ?? [];
  const { errors: found, unknown, entries } = matchDaily(daily, (short) => {
    const hits = commits.filter((c) => c.sha.startsWith(short));
    return hits.length === 1 ? { id: hits[0].sha, email: hits[0].email, day: commitDay(hits[0].date) } : null;
  });
  errors.push(...found, ...unknown.map((sha) => `daily: ${outside} (${sha})`));
  const codes = new Set([...features.map((f) => f.code), ...(value.spec?.upsert ?? []).flatMap((f) => [f.code, f.tempId])].filter(Boolean));
  daily.forEach((d, i) => { if (d.feature !== null && !codes.has(d.feature)) errors.push(`daily[${i}].feature: 명세서에 ${d.feature} 기능이 없습니다. 어느 기능에도 속하지 않으면 null로 입력하세요`); });
  const covered = new Set([...done, ...entries.flatMap((e) => e.ids)]);
  const left = commits.filter((c) => !covered.has(c.sha));
  if (required && left.length) errors.push(`daily: 하루 요약에 들어가지 않은 커밋이 ${left.length}개 있습니다${left.slice(0, 20).map((c) => `\n    - ${c.sha.slice(0, 7)} ${commitDay(c.date)} ${c.subject}`).join('')}${left.length > 20 ? `\n    … 외 ${left.length - 20}개` : ''}`);
  if (value.daily) value.daily = entries.map(({ date, feature, text, ids }) => ({ date, feature, text, commits: ids }));
  return left;
}

function dailyLines(daily, commits, nameOf) {
  if (!daily?.length) return [];
  const authorOf = new Map(commits.map((c) => [c.sha, c]));
  const many = new Set(daily.map((d) => authorOf.get(d.commits[0])?.email)).size > 1;
  const lines = ['## 하루 요약'];
  for (const [date, list] of [...Map.groupBy(daily, (d) => d.date)].sort((a, b) => (a[0] < b[0] ? 1 : -1))) {
    lines.push(`**${date}**`, ...list.map((d) => `- ${d.feature === null ? '기타 작업' : nameOf(d.feature)}${many ? ` (${authorOf.get(d.commits[0])?.author})` : ''}: ${d.text} [커밋 ${d.commits.length}개]`));
  }
  const jargon = daily.flatMap((d) => { const words = findJargon(d.text); return words.length ? [`- ${d.date} ${d.feature === null ? '기타 작업' : nameOf(d.feature)}: ${words.join(', ')}`] : []; });
  return [...lines, '', ...(jargon.length ? ['## 주의: 하루 요약에 비개발자가 이해하기 어려운 표현이 있습니다', ...jargon, ''] : [])];
}

// 번호를 붙이지 않은 곳에서 달라진 화면. 의미 없는 차이도 섞이므로 알리기만 하고 등록은 막지 않는다.
async function shotNotes({ value, workDir }) {
  const pairs = new Map();
  for (const c of value.changes.filter((x) => x.before.image && x.after.image)) {
    const key = JSON.stringify([c.before.image, c.after.image]);
    if (!pairs.has(key)) {
      const name = basename(c.after.image).replace(/\.\w+$/, '');
      const taken = [...pairs.values()].filter((p) => p.name === name).length;
      pairs.set(key, { before: c.before.image, after: c.after.image, name, out: join(workDir, `${name}${taken ? `-${taken + 1}` : ''}.diff.png`), marks: [], titles: [] });
    }
    const pair = pairs.get(key);
    pair.titles.push(c.title);
    pair.marks.push(...c.items.flatMap((item) => [item.before, item.after]).filter(Boolean));
  }
  if (!pairs.size) return [];
  const list = [...pairs.values()];
  const results = await import('./diff.mjs').then(({ diffShots }) => diffShots(list)).catch((error) => list.map(() => ({ comparable: false, reason: error.message })));
  const lines = results.flatMap((r, i) => {
    const title = list[i].titles.join(', ');
    if (!r.comparable) return [`- ${title}: 자동 비교 불가. ${r.reason}`];
    if (!r.areas.length) return [];
    return [`- ${title}: ${r.areas.length + r.more}곳. 그림: ${r.image}`, ...r.areas.map((a) => `  - 가로 ${Math.round(a.x)}~${Math.round(a.x + a.w)}%, 세로 ${Math.round(a.y)}~${Math.round(a.y + a.h)}%`)];
  });
  return lines.length ? ['## 확인: 번호를 붙이지 않은 화면 변경 (등록은 가능합니다)', ...lines, ''] : [];
}

function relatedNotes({ value, related, features }) {
  const used = new Set(value.changes.map((c) => c.feature));
  const lost = Object.entries(related).filter(([, codes]) => !codes.some((code) => used.has(code)));
  if (!lost.length) return [];
  const nameOf = (code) => `${features.find((f) => f.code === code)?.name ?? code}(${code})`;
  return ['## 확인: 관련 기능이 이번 이력에 없는 파일 (등록은 가능합니다)', ...lost.slice(0, 30).map(([path, codes]) => `- ${path}: ${codes.slice(0, MAX_RELATED).map(nameOf).join(', ')}`), ...(lost.length > 30 ? [`- 외 ${lost.length - 30}개`] : []), ''];
}

async function loadDraft() {
  const ctx = await current();
  const draft = await readJsonFile(ctx.files.draft);
  const collected = await readJsonFile(ctx.files.collect);
  const all = collected.repo.files;
  const expand = (list) => (Array.isArray(list) ? [...new Set(list.flatMap((f) => (typeof f === 'string' && f.includes('*') ? all.filter((path) => toPattern(f).test(path)) : [f])))] : list);

  if (collected.repo.commits.some((c) => c.email === undefined)) throw new Stop('이전 버전의 스킬로 모은 결과입니다. collect를 다시 실행하세요. 작성하던 문서는 그대로 남습니다');

  const problems = [];
  for (const [i, change] of (draft.changes ?? []).entries()) {
    change.files = expand(change.files);
    for (const which of ['before', 'after']) {
      const side = change[which];
      if (!side?.image) continue;
      side.image = isAbsolute(side.image) ? side.image : join(ctx.workDir, side.image);
      if (!existsSync(side.image)) { problems.push(`changes[${i}].${which}.image: 파일이 없습니다 (${side.image})`); continue; }
      const boxes = JSON.parse(await readFile(`${side.image}.json`, 'utf8').catch(() => '{}'));
      (change.items ?? []).forEach((item, n) => { if (item[which] === undefined && boxes[n + 1]) item[which] = boxes[n + 1]; });
    }
  }
  const images = await specImages(draft.spec?.upsert, ctx.workDir, 'spec', problems);
  // 첫 명세서에는 기능마다 근거 파일이 있어야 다음 변경부터 관련 기능을 알려줄 수 있다.
  if (Array.isArray(draft.spec?.upsert) && draft.spec.upsert.some((f) => f?.files || draft.spec.baseRev === 0)) {
    const tree = [...splitZ(git(['ls-tree', '-r', '--name-only', '-z', '--full-tree', 'HEAD'])), ...all];
    draft.spec.upsert.forEach((f, i) => {
      if (draft.spec.baseRev === 0 && !(Array.isArray(f?.files) && f.files.length)) problems.push(`spec.upsert[${i}].files: 이 기능의 근거 파일을 입력하세요`);
      for (const path of missing(f?.files, tree)) problems.push(`spec.upsert[${i}].files: 저장소에 없는 파일입니다 (${path})`);
    });
  }
  const excluded = (draft.excluded ?? []).map((ex) => ({ ...ex, files: expand(ex.files) }));
  if (collected.autoExcluded.length) excluded.push({ files: collected.autoExcluded, reason: '자동 생성 파일' });
  const { errors, value } = validateSubmission({ ...draft, excluded, repo: collected.repo });

  const { features } = await api('GET', `/api/projects/${ctx.project.id}/spec`);
  for (const [i, change] of value.changes.entries()) {
    const patch = value.spec?.upsert.find((f) => change.feature && (f.code === change.feature || f.tempId === change.feature));
    const screen = patch?.screen ?? features.find((f) => f.code === change.feature)?.screen;
    if (screen && screen !== NO_SCREEN && [change.before, change.after].some((s) => s.noShot === 'none')) {
      errors.push(`changes[${i}]: 화면 없는 기능(none)으로 지정했지만 명세서에는 화면 위치가 "${screen}"입니다. 동작만 변경되었다면 same, 캡처할 수 없다면 blocked로 지정하세요`);
    }
  }

  checkDaily({ value, features, commits: collected.repo.commits, done: collected.summarized, required: true, outside: '이번 collect 결과에 없는 커밋입니다' }, errors);

  const head = git(['rev-parse', 'HEAD']).trim();
  if (collected.repo.to !== head) errors.push('수집 이후 새 커밋이 추가되었습니다. collect를 다시 실행해 변경 사항을 반영하세요');
  for (const side of value.changes.flatMap((c) => [c.before, c.after])) {
    if (side.image && existsSync(side.image)) images[side.image] ??= await readFile(side.image);
  }
  const digest = createHash('sha256').update(JSON.stringify(value));
  for (const path of Object.keys(images).sort()) digest.update(images[path]);
  return { ...ctx, value, images, features, related: collected.related ?? {}, commits: collected.repo.commits, errors: [...problems, ...errors], code: digest.digest('hex').slice(0, 8) };
}

// 근거 파일을 보내면 이 저장소의 목록이 통째로 바뀌므로 승인할 때 보여야 한다.
const basisLine = (f) => (f.files ? [`- 근거 파일 (이 목록으로 바뀜): ${f.files.join(', ') || '없음'}`] : []);

// 예시가 틀리면 없는 것보다 더 헷갈린다. 승인할 때 값을 확인하게 한다.
const exampleLines = ({ example: e }) => (!e ? ['- 예시: 없음'] : [`- 예시 (실제 화면에서 이렇게 되는지 확인해 주세요): ${e.input}에 따라 달라지는 ${e.output}`,
  ...(e.choices.length ? [`  - 전체 값: ${e.choices.join(', ')}`] : []), ...e.cases.map((x) => `  - ${x.value} → ${x.result.join(', ') || '없음'}: ${x.note}`)]);
const namesLine = ({ names }) => `- 화면에 적힌 이름: ${namesText(names) || '없음'}`;

// 처음 보는 사람이 막힐 만한 곳. 등록을 막지는 않는다.
const MANY_RULES = 6;
function easyNotes(patch, features) {
  const known = new Map(features.map((f) => [f.code, f]));
  const after = patch.upsert.filter((f) => ['description', 'rules', 'example', 'names'].some((key) => f[key] !== undefined)).map((f) => {
    const was = known.get(f.code);
    return { ...was, ...f, ...(f.rules && splitRules(f.rules, was?.ruleNotes)) };
  });
  const changed = new Set([...patch.upsert.map((f) => f.code), ...patch.remove]);
  const names = [...features.filter((f) => !changed.has(f.code)), ...after].flatMap((f) => (f.names ?? []).map((n) => ({ ...n, feature: f.name })));
  return after.flatMap((f) => {
    const kindOf = (rule) => f.ruleNotes?.find((n) => n.rule === rule)?.kind ?? 'core';
    const core = (f.rules ?? []).filter((rule) => kindOf(rule) === 'core');
    // 「미리보기」처럼 묶어 적은 것은 버튼 이름을 가리키는 말이라 괜찮다.
    const text = [f.description, ...(f.rules ?? [])].join('\n').replace(/「[^」]*」/g, '');
    const labels = new Map(names.filter((n) => n.label !== n.plain && !n.plain.includes(n.label) && text.includes(n.label)).map((n) => [n.label, n.plain]));
    const other = (f.names ?? []).flatMap((n) => { const x = names.find((o) => o.label === n.label && o.plain !== n.plain); return x ? [`- ${f.name}: "${n.label}"을(를) "${n.plain}"(으)로 적었지만 ${x.feature}에서는 "${x.plain}"(으)로 적었습니다. 같은 말로 맞추세요`] : []; });
    return [...(core.length > MANY_RULES ? [`- ${f.name}: 먼저 펼쳐 보이는 규칙이 ${core.length}개입니다. ${MANY_RULES}개 이하만 남기고 나머지는 kind로 묶으세요`] : []),
      ...[...labels].map(([label, plain]) => `- ${f.name}: 화면 이름 "${label}"이(가) 본문에 그대로 있습니다. "${plain}"(으)로 바꾸세요`), ...other];
  });
}

// 명세서는 언제나 같은 모양으로 보여준다. 이미 있는 기능은 바뀌는 칸만 전과 후를 나란히 적는다.
function specLines(patch, features) {
  const known = new Map(features.map((f) => [f.code, f]));
  const lines = [];
  const fresh = patch.upsert.filter((f) => !f.code);
  for (const [group, list] of Map.groupBy(fresh, (f) => f.group)) {
    lines.push(`### ${group}`);
    for (const f of list) lines.push(`**${f.name}** (새 기능)`, `- 기능 설명: ${f.description}`, `- 화면 위치: ${f.screen}`, '- 규칙', ...ruleLines(splitRules(f.rules)).map((rule, i) => `  ${i + 1}. ${rule}`), ...exampleLines(f), namesLine(f), `- 화면 이미지: ${f.image || '없음'}`, ...basisLine(f), '');
  }
  for (const f of patch.upsert.filter((x) => x.code)) {
    const was = known.get(f.code);
    lines.push(`**${f.name ?? was?.name ?? f.code}** (${f.code} 수정)`);
    for (const [key, label] of [['group', '대분류'], ['name', '이름'], ['description', '기능 설명'], ['screen', '화면 위치']]) {
      if (f[key] !== undefined && f[key] !== was?.[key]) lines.push(`- ${label}: ${was?.[key] || '(없음)'} → ${f[key]}`);
    }
    if (f.image) lines.push(`- 화면 이미지: ${f.image}`);
    if (f.rules) {
      const [before, after] = [was ? ruleLines(was) : [], ruleLines(splitRules(f.rules, was?.ruleNotes))];
      lines.push(...before.filter((r) => !after.includes(r)).map((r) => `- 삭제된 규칙: ${r}`), ...after.filter((r) => !before.includes(r)).map((r) => `- 추가된 규칙: ${r}`));
    }
    if (f.example !== undefined && exampleText(f.example) !== exampleText(was?.example)) lines.push(...exampleLines(f));
    if (f.names && namesText(f.names) !== namesText(was?.names)) lines.push(namesLine(f));
    lines.push(...basisLine(f), '');
  }
  for (const code of patch.remove) lines.push(`**${known.get(code)?.name ?? code}** (${code} 삭제)`, '');
  const jargon = patch.upsert.flatMap((f) => { const words = findJargon([f.name, f.description, ...(f.rules ? ruleLines(splitRules(f.rules)) : []), exampleText(f.example)].filter(Boolean).join(' ')); return words.length ? [`- ${f.name ?? f.code}: ${words.join(', ')}`] : []; });
  const hard = easyNotes(patch, features);
  if (hard.length) lines.push('### 확인: 처음 보는 사람이 읽기 어려운 곳 (등록은 가능합니다)', ...hard, '');
  if (jargon.length) lines.push('### 주의: 비개발자가 이해하기 어려운 표현 (쉬운 말로 바꿔 주세요)', ...jargon, '');
  return lines;
}

// 첫 명세서는 비교할 이전 판이 없어 빠진 것이 눈에 띄지 않는다. 기능마다 근거 파일을 적게 하고, 어디에도 안 나온 화면 파일을 찾아 준다.
const SCREEN_FILE = /(^|\/)(pages?|views?|screens?|routes?|templates?)\/.*\.(jsx?|tsx?|vue|svelte|php|jsp|html|cshtml|razor|erb|dart)$/i;
const NOT_SCREEN = /(^|\/)(__tests__|node_modules|dist|build)\/|\.(test|spec|stories|d)\./i;
async function specBasis(ctx, raw, skipped, errors) {
  const collected = JSON.parse(await readFile(ctx.files.collect, 'utf8').catch(() => '{}'));
  const at = collected.repo?.from || 'HEAD';
  const tree = splitZ(git(['ls-tree', '-r', '--name-only', '-z', '--full-tree', at]));
  const used = new Set();
  const match = (list) => (Array.isArray(list) ? list : []).filter((f) => {
    const hit = typeof f === 'string' ? tree.filter((path) => path === f || (f.includes('*') && toPattern(f).test(path))) : [];
    hit.forEach((path) => used.add(path));
    return !hit.length;
  });
  const features = Array.isArray(raw.upsert) ? raw.upsert : [];
  features.forEach((f, i) => {
    if (!Array.isArray(f?.files) || !f.files.length) errors.push(`spec.upsert[${i}].files: 이 기능의 근거 파일을 입력하세요`);
    for (const path of match(f?.files)) errors.push(`spec.upsert[${i}].files: ${at.slice(0, 7)} 시점에 없는 파일입니다 (${path})`);
    if (!['run', 'code'].includes(f?.checked)) errors.push(`spec.upsert[${i}].checked: 화면을 직접 확인했으면 run, 코드만 확인했으면 code로 입력하세요`);
    if (f?.checked === 'run' && f.screen !== NO_SCREEN && !f.image) errors.push(`spec.upsert[${i}].image: 화면을 직접 확인했다면(run) 캡처한 화면 이미지를 image에 입력하세요. 명세서에 함께 표시됩니다`);
  });
  skipped.forEach((s) => match(s.files));
  const missed = tree.filter((path) => SCREEN_FILE.test(path) && !NOT_SCREEN.test(path) && !used.has(path));
  const onlyCode = features.filter((f) => f?.checked === 'code').map((f) => f.name);
  return [
    '### 확인 방식', `- 화면 이미지 등록 기능: ${features.filter((f) => f?.image).length}개 / 전체 ${features.length}개`, `- 화면 직접 확인: ${features.length - onlyCode.length}개`, `- 코드만 확인: ${onlyCode.length}개${onlyCode.length ? ` (${onlyCode.join(', ')})` : ''}`, '',
    ...(missed.length ? [`### 주의: 어느 기능에도 연결되지 않은 화면 파일 ${missed.length}개`, ...missed.slice(0, 40).map((path) => `- ${path}`), ...(missed.length > 40 ? [`- 외 ${missed.length - 40}개`] : []), ''] : []),
  ];
}

async function loadSpec(file) {
  const ctx = await current();
  const path = file ? resolve(file) : ctx.files.spec;
  const raw = await readJsonFile(path);
  const problems = [];
  const images = await specImages(raw.upsert, ctx.workDir, 'spec', problems);
  const { errors, value } = validateSpecPatch(raw);
  errors.unshift(...problems);
  const now = await api('GET', `/api/projects/${ctx.project.id}/spec`);
  if (Number.isInteger(value.baseRev) && value.baseRev !== now.rev) errors.push(`서버의 최신 명세서는 ${now.rev}판이지만 ${value.baseRev}판 기준으로 작성되었습니다. spec을 다시 받아 변경 내용을 대조하세요`);
  for (const code of [...value.upsert.map((f) => f.code).filter(Boolean), ...value.remove]) if (!now.features.some((f) => f.code === code)) errors.push(`명세서에 ${code} 기능이 없습니다`);
  // 화면을 빠뜨렸는지는 도구가 알 수 없다. 넣지 않은 화면을 적게 해서 개발자가 보고 판단하게 한다.
  const skipped = Array.isArray(raw.skipped) ? raw.skipped.filter((s) => s?.screen && s?.reason) : [];
  if (value.baseRev === 0 && !Array.isArray(raw.skipped)) errors.push('skipped: 첫 명세서에는 확인한 화면 중 제외된 항목과 사유가 필요합니다. 없으면 빈 배열([])로 입력하세요');
  const basis = value.baseRev === 0 ? await specBasis(ctx, raw, skipped, errors) : [];
  if (value.baseRev !== 0 && value.upsert.some((f) => f.files?.length)) {
    const tree = splitZ(git(['ls-tree', '-r', '--name-only', '-z', '--full-tree', 'HEAD']));
    value.upsert.forEach((f, i) => { for (const path of missing(f.files, tree)) errors.push(`spec.upsert[${i}].files: 저장소에 없는 파일입니다 (${path})`); });
  }
  if (errors.length) throw new Stop(`수정이 필요한 항목이 ${errors.length}개 있습니다\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  const digest = createHash('sha256').update(JSON.stringify([ctx.project.id, value, skipped, basis]));
  for (const file of Object.keys(images).sort()) digest.update(images[file]);
  return { ...ctx, path, value, skipped, basis, images, features: now.features, code: digest.digest('hex').slice(0, 8) };
}

// 이미 있는 명세서에 기능별 근거 파일을 채우거나 고친다. 고치기 전 목록을 함께 보내, 그사이 동료가 고친 것을 덮어쓰지 않는다.
async function loadFiles() {
  const ctx = await current();
  if (!ctx.repo.remote) throw new Stop('저장소 주소(git remote)가 없어 근거 파일을 저장할 수 없습니다');
  const raw = await readJsonFile(ctx.files.links);
  const [{ features }, { basis }] = await Promise.all([api('GET', `/api/projects/${ctx.project.id}/spec`),
    api('GET', `/api/projects/${ctx.project.id}/feature-files?remote=${encodeURIComponent(ctx.repo.remote)}`)]);
  const saved = new Map(basis.map((b) => [b.code, b.files]));
  const { errors, value } = validateLinks((Array.isArray(raw.links) ? raw.links : [undefined]).map((l) => (l && typeof l === 'object' ? { ...l, was: saved.get(l.code) ?? [] } : l)));
  const tree = splitZ(git(['ls-tree', '-r', '--name-only', '-z', '--full-tree', 'HEAD']));
  const names = new Map(features.map((f) => [f.code, f.name]));
  for (const link of value) {
    if (!names.has(link.code)) errors.push(`명세서에 ${link.code} 기능이 없습니다`);
    for (const path of missing(link.files, tree)) errors.push(`${link.code}: 저장소에 없는 파일입니다 (${path})`);
  }
  if (errors.length) throw new Stop(`수정이 필요한 항목이 ${errors.length}개 있습니다\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  const after = new Map([...saved, ...value.map((l) => [l.code, l.files])]);
  const none = features.filter((f) => !after.get(f.code)?.length);
  const code = createHash('sha256').update(JSON.stringify([ctx.project.id, ctx.repo.remote, value])).digest('hex').slice(0, 8);
  const text = [`# ${ctx.project.name} 기능별 근거 파일`, '', ...value.flatMap((l) => [`**${names.get(l.code)}** (${l.code})`, ...l.files.map((f) => `- ${f}`),
    ...l.was.filter((f) => !l.files.includes(f)).map((f) => `- 삭제: ${f}`), '']),
  ...(none.length ? ['### 이 저장소에 근거 파일이 없는 기능', ...none.map((f) => `- ${f.name} (${f.code})`), ''] : []), `확인 코드: ${code}`].join('\n');
  return { ...ctx, links: value, code, text };
}

async function loadRecap() {
  const ctx = await current();
  const { from, to, asked, commits } = await readJsonFile(ctx.files.recap);
  const { errors, value: daily } = validateDaily((await readJsonFile(ctx.files.recapDraft)).daily);
  if (!daily.length && !errors.length) errors.push('daily: 요약을 1건 이상 작성하세요');
  const { features } = await api('GET', `/api/projects/${ctx.project.id}/spec`);
  const value = { daily };
  const left = checkDaily({ value, features, commits, outside: 'recap 결과에 없는 커밋입니다' }, errors);
  if (errors.length) throw new Stop(`수정이 필요한 항목이 ${errors.length}개 있습니다\n${errors.map((e) => `  - ${e}`).join('\n')}`);
  const code = createHash('sha256').update(JSON.stringify([ctx.project.id, ctx.repo.remote, asked, value])).digest('hex').slice(0, 8);
  const names = new Map(features.map((f) => [f.code, f.name]));
  const text = [`# ${ctx.project.name} 지난 커밋 정리 (${from} ~ ${to})`, '', ...dailyLines(value.daily, commits, (key) => names.get(key) ?? key),
    ...(left.length ? [`요약에 넣지 않은 커밋 ${left.length}개는 통계 화면에 "아직 정리되지 않은 커밋"으로 표시됩니다.`, ''] : []), `확인 코드: ${code}`].join('\n');
  return { ...ctx, value, asked, code, text };
}

function summary({ project, value, code, features = [], commits = [] }, notes = []) {
  const lines = [`# ${project.name} ${value.version}`, ''];
  if (value.spec) {
    lines.push(`## 기능 명세서 ${value.spec.baseRev + 1}판: ${value.spec.note}`, '', ...specLines(value.spec, features));
  }
  for (const c of value.changes) {
    lines.push(`## [${KINDS[c.kind]}] ${c.title} (${c.feature})`);
    for (const [label, side] of [['전', c.before], ['후', c.after]]) if (side.noShot) lines.push(`- 변경 ${label} 화면 없음: ${NO_SHOT[side.noShot]}${side.noShotWhy ? ` (${side.noShotWhy})` : ''}`);
    c.items.forEach((item, i) => {
      lines.push(`**${i + 1}. ${item.title}** · ${SPEC_STATUS[item.specStatus]}${item.specNote ? ` (${item.specNote})` : ''}`,
        `- 변경 사유: ${item.why}`, `- 변경 내용: ${item.what}`, `- 개선 효과: ${item.effect}`, `- 근거: ${SOURCES[item.source]} — ${item.sourceNote}`);
    });
    lines.push('');
  }
  if (value.excluded.length) {
    lines.push('## 이력에서 제외');
    for (const ex of value.excluded) lines.push(`- ${ex.reason}: ${ex.files.slice(0, 5).join(', ')}${ex.files.length > 5 ? ` 외 ${ex.files.length - 5}개` : ''}`);
    lines.push('');
  }
  const names = new Map([...features, ...(value.spec?.upsert ?? [])].flatMap((f) => [f.code, f.tempId].filter(Boolean).map((key) => [key, f.name])).filter(([, name]) => name));
  lines.push(...dailyLines(value.daily, commits, (key) => names.get(key) ?? key), ...notes);
  const jargon = value.changes.flatMap((c) => c.items.flatMap((item, i) => {
    const words = findJargon([item.title, item.why, item.what, item.effect].join(' '));
    return words.length ? [`- ${c.title} ${i + 1}번: ${words.join(', ')}`] : [];
  }));
  if (jargon.length) lines.push('## 주의: 비개발자가 이해하기 어려운 표현 (쉬운 말로 바꾸거나 devNote로 옮겨 주세요)', ...jargon, '');
  lines.push(`확인 코드: ${code}`);
  return lines.join('\n');
}

/* ---------- 명령 ---------- */
const pairs = (list = [], label) => Object.fromEntries(list.map((entry) => {
  const m = /^(\d+)=(.+)$/s.exec(entry);
  if (!m) throw new Stop(`${label}는 번호=값 형식입니다: ${entry}`);
  return [m[1], m[2]];
}));

const commands = {
  async login([url]) {
    if (!url || !/^https?:\/\/[^/]+/.test(url)) throw new Stop('서버 주소가 필요합니다. 예: login http://192.168.0.10:4310');
    const server = new URL(url).origin;
    const loginId = process.env.REVIX_ID ?? await ask('아이디: ');
    const password = process.env.REVIX_PASSWORD ?? await ask('비밀번호 (화면에 보이지 않습니다): ', { hidden: true });
    const { user, token } = await api('POST', '/api/login', { loginId, password, client: 'cli' }, { url: server });
    await mkdir(HOME, { recursive: true, mode: 0o700 });
    await rm(CONFIG, { force: true });
    await writeFile(CONFIG, JSON.stringify({ url: server, token }), { mode: 0o600 });
    print(`${user.name}님 계정으로 로그인했습니다. 프로젝트 폴더에서 Claude Code를 열고 /revix 를 입력하세요.`);
  },

  async start() {
    const repo = repoInfo();
    const match = await matchProject(repo);
    const out = { repo: repo.name, remote: repo.remote, ...match };
    if (match.status === 'matched') {
      const { files, workDir } = await current();
      if (existsSync(files.draft)) out.draft = { file: files.draft, workDir, note: '작성 중인 문서가 있습니다. 이어서 진행하세요' };
      if (!match.project.mine) out.warning = '이 프로젝트의 담당자가 아니어서 등록할 수 없습니다. 관리자에게 담당자 지정을 요청하세요';
    }
    if (!browserPath()) out.tools = '화면 캡처용 브라우저가 없습니다. doctor --install 을 먼저 실행하세요';
    const ask = await undecided();
    if (ask.length) out.auto = { undecided: ask, notice: NOTICE, syncOff: SYNC_OFF, note: 'Claude Code를 열 때 하는 일을 아직 정하지 않았습니다. notice를 보여주고 알림(remind)과 자동 수집(sync)을 켤지 각각 물은 뒤 remind on|off, sync on|off를 실행하세요' };
    if (await outdated()) out.update = '새 버전의 스킬이 있습니다. update를 먼저 실행하세요';
    print(out);
  },

  async 'create-project'([name], { description }) {
    const repo = repoInfo();
    const { id } = await api('POST', '/api/projects', { name, description, remote: repo.remote });
    print({ id, name, linked: await linkRepo(repo, id) });
  },

  async link([id]) {
    if (!/^\d+$/.test(id ?? '')) throw new Stop('프로젝트 번호가 필요합니다');
    print(await linkRepo(repoInfo(), id));
  },

  async spec() {
    const { project, files } = await current();
    const spec = await api('GET', `/api/projects/${project.id}/spec`);
    print({ ...spec, specFile: files.spec, ...(existsSync(files.spec) && { draft: '작성 중인 명세서가 specFile에 있습니다. 이어서 진행하세요' }), ...(!spec.rev && { note: '등록된 기능 명세서가 없습니다. collect를 실행하면 어느 시점의 코드로 1판을 작성할지 안내합니다' }) });
  },

  async 'spec-check'([file]) {
    const s = await loadSpec(file);
    print([`# ${s.project.name} 기능 명세서 ${s.value.baseRev + 1}판: ${s.value.note}`, '', ...specLines(s.value, s.features),
      ...s.basis,
      ...(s.skipped.length ? ['### 명세서에 넣지 않은 화면', ...s.skipped.map((x) => `- ${x.screen}: ${x.reason}`), ''] : []), `확인 코드: ${s.code}`].join('\n'));
  },

  async 'spec-push'([file], { confirm }) {
    const s = await loadSpec(file);
    if (confirm !== s.code) throw new Stop('확인 코드가 맞지 않습니다. spec-check를 실행해 나온 내용을 개발자에게 보여주고 확인받은 뒤, 그 코드로 등록하세요');
    const ids = await upload(s.images);
    for (const f of s.value.upsert) if (f.image) f.image = ids[f.image];
    const result = await api('PUT', `/api/projects/${s.project.id}/spec`, { ...s.value, remote: s.repo.remote });
    if (s.path === s.files.spec) await rm(s.path, { force: true });
    print({ ...result, link: `${(await config()).url}/#/p/${s.project.id}/spec` });
  },

  async collect(_, options) { print(await collect(options)); },

  async 'prev-shot'([code], { out }) {
    if (!code || !out) throw new Stop('사용법: prev-shot F-001 --out before.png');
    const target = resolve(out);
    const { lastShot, feature } = await api('GET', `/api/projects/${(await current()).project.id}/features/${encodeURIComponent(code)}`);
    const image = lastShot?.image ?? feature.image;
    if (!image) return print({ found: false, message: `${feature.name}(${code})의 이전 화면 이미지가 서버에 없습니다. 이전 코드를 실행해 직접 캡처하세요` });
    await writeFile(target, Buffer.from(await (await request('GET', `/api/images/${image}`)).arrayBuffer()));
    return print({ found: true, image: target, ...(lastShot ? { fromChange: lastShot.changeId } : { from: '기능 명세서의 화면 이미지' }) });
  },

  async doctor(_, { install }) {
    let path = browserPath();
    let from;
    if (!path && install) {
      console.error('캡처용 브라우저를 내려받는 중입니다. 약 200MB 용량으로 몇 분 정도 걸릴 수 있습니다.');
      ({ path, from } = await installBrowser((await config()).url));
    }
    if (!path) throw new Stop('화면 캡처용 브라우저가 없습니다. doctor --install 을 실행하세요');
    const dir = await mkdtemp(join(tmpdir(), 'revix-doctor-'));
    try {
      const { takeShot } = await import('./chrome.mjs');
      await mkdir(HOME, { recursive: true, mode: 0o700 });
      const { boxes } = await takeShot({ url: 'data:text/html,<title>revix</title><button>ok</button>', out: join(dir, 'test.png'), marks: { 1: 'button' } });
      if (!boxes[1]) throw new Stop('테스트 화면은 캡처했지만 번호 표시 위치를 찾지 못했습니다');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    print({ ok: true, browser: path, ...(from && { installedFrom: from }), capture: ['darwin', 'win32'].includes(process.platform) ? '웹이 아닌 화면도 capture 명령으로 캡처할 수 있습니다' : '이 운영체제에서는 capture를 지원하지 않습니다. 이미지 파일을 준비한 뒤 mark로 위치를 표시하세요' });
  },

  // 설치형 프로그램처럼 브라우저로 열 수 없는 화면. 개발자가 찍을 부분을 직접 끌어서 고른다.
  async capture(_, o) {
    if (!o.out) throw new Stop('--out 파일 경로가 필요합니다');
    const out = resolve(o.out);
    const temp = `${out}.${process.pid}.png`;
    await mkdir(dirname(out), { recursive: true });
    console.error('캡처할 영역을 마우스로 끌어 선택하세요. Esc를 누르면 취소됩니다.');
    if (process.platform === 'darwin') spawnSync('screencapture', ['-i', '-x', temp], { stdio: 'ignore' });
    else if (process.platform === 'win32') {
      const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing
[System.Windows.Forms.Clipboard]::Clear()
Start-Process 'ms-screenclip:'
for ($i = 0; $i -lt 180; $i++) {
  Start-Sleep -Milliseconds 500
  if ([System.Windows.Forms.Clipboard]::ContainsImage()) {
    [System.Windows.Forms.Clipboard]::GetImage().Save($env:REVIX_OUT, [System.Drawing.Imaging.ImageFormat]::Png)
    exit 0
  }
}`;
      spawnSync('powershell', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore', env: { ...process.env, REVIX_OUT: temp } });
    } else throw new Stop('이 운영체제에서는 지원하지 않습니다. 이미지 파일을 준비한 뒤 mark로 위치를 표시하세요');
    if (!existsSync(temp)) throw new Stop(`화면 캡처가 완료되지 않았습니다. 취소되었거나 권한이 부족합니다${process.platform === 'darwin' ? '. 시스템 설정 > 개인정보 보호 및 보안 > 화면 기록에서 터미널 권한을 허용하세요' : ''}`);
    await rename(temp, out);
    print({ image: out, next: 'mark로 번호 위치를 표시하세요' });
  },

  async browser([url], { show, close, do: steps }) {
    const { openBrowser, closeBrowser } = await import('./chrome.mjs');
    if (close) return print(await closeBrowser() ? '브라우저를 닫았습니다' : '열려 있는 브라우저가 없습니다');
    if (!url) throw new Stop('주소가 필요합니다');
    await mkdir(HOME, { recursive: true, mode: 0o700 });
    const result = await openBrowser(url, { show, steps, out: join(HOME, 'browser.png') });
    if (result.window) return print('전용 브라우저 창을 열었습니다. 로그인을 마친 뒤 browser <주소>를 다시 실행하면 로그인 상태가 유지된 채 창이 닫히고 이후에는 창 없이 캡처합니다.');
    print(result);
    if (result.failure) throw new Stop(`동작을 마치지 못했습니다: ${result.failure}\n${result.image} 를 열어 확인하세요`);
    if (result.needsLogin) throw new Stop(`아직 로그인 화면입니다. ${result.image} 를 열어 확인하세요. 테스트 계정으로 로그인할 수 없으면 --show 옵션으로 창을 띄워 개발자에게 로그인을 요청하세요`);
    return undefined;
  },

  async shot(_, o) {
    if (!o.out) throw new Stop('--out 파일 경로가 필요합니다');
    const { takeShot } = await import('./chrome.mjs');
    const out = resolve(o.out);
    await mkdir(HOME, { recursive: true, mode: 0o700 });
    await mkdir(dirname(out), { recursive: true });
    const result = await takeShot({ url: o.url, out, marks: pairs(o.mark, '--mark'), steps: o.do, masks: o.mask, clip: o.clip, full: o.full, width: Number(o.width ?? 1440), height: Number(o.height ?? 900) });
    print(result);
    if (result.warnings) throw new Stop(`화면을 캡처했지만 정상 화면이 아닐 수 있습니다. ${result.marked} 를 열어 확인하세요\n${result.warnings.map((w) => `  ${w}`).join('\n')}`);
    if (result.missing.length) throw new Stop(`화면을 캡처했지만 위치를 찾지 못한 번호가 있습니다: ${result.missing.join(', ')}`);
  },

  async mark([image], { box, out }) {
    if (!image || !box) throw new Stop('사용법: mark 이미지.png --box 1=10,20,30,8 (왼쪽, 위, 너비, 높이를 이미지 대비 %로)');
    const source = resolve(image);
    if (!existsSync(source)) throw new Stop(`파일이 없습니다: ${source}`);
    const target = out ? resolve(out) : source;
    if (target !== source) await copyFile(source, target);
    const boxes = Object.fromEntries(Object.entries(pairs(box, '--box')).map(([n, text]) => {
      const v = text.split(',').map(Number);
      if (v.length !== 4 || v.some((x) => !Number.isFinite(x) || x < 0 || x > 100)) throw new Stop(`--box 값은 0~100 사이 숫자 4개입니다: ${text}`);
      return [n, { x: v[0], y: v[1], w: v[2], h: v[3] }];
    }));
    const { takeShot } = await import('./chrome.mjs');
    const page = `${target}.html`;
    await writeFile(page, `<!doctype html><style>body{margin:0}img{display:block}</style><img src="${encodeURIComponent(basename(target))}">`);
    try {
      print(await takeShot({ url: pathToFileURL(page).href, out: target, boxes, clip: 'img', pad: 0 }));
    } finally { await rm(page, { force: true }); }
  },

  async check() {
    const draft = await loadDraft();
    if (draft.errors.length) throw new Stop(`수정이 필요한 항목이 ${draft.errors.length}개 있습니다\n${draft.errors.map((e) => `  - ${e}`).join('\n')}`);
    print(summary(draft, [...relatedNotes(draft), ...await shotNotes(draft)]));
  },

  async submit(_, { confirm }) {
    const draft = await loadDraft();
    if (draft.errors.length) throw new Stop(`수정이 필요한 항목이 ${draft.errors.length}개 있습니다\n${draft.errors.map((e) => `  - ${e}`).join('\n')}`);
    if (confirm !== draft.code) throw new Stop('확인 코드가 맞지 않습니다. check를 실행해 나온 내용을 개발자에게 보여주고 확인받은 뒤, 그 코드로 등록하세요');
    const ids = await upload(draft.images);
    for (const side of draft.value.changes.flatMap((c) => [c.before, c.after])) if (side.image) side.image = ids[side.image];
    for (const f of draft.value.spec?.upsert ?? []) if (f.image) f.image = ids[f.image];
    const result = await api('POST', `/api/projects/${draft.project.id}/submissions`, draft.value);
    const sent = `${draft.workDir}-sent`;
    await rm(sent, { recursive: true, force: true });
    await rename(draft.workDir, sent);
    await (await import('./chrome.mjs')).closeBrowser({ onlyHidden: true }).catch(() => {});
    const { url } = await config();
    print({
      message: result.duplicate ? '이미 등록된 문서입니다' : '등록을 완료했습니다',
      links: result.changeIds.length ? result.changeIds.map((id) => `${url}/#/p/${draft.project.id}/c/${id}`) : [`${url}/#/p/${draft.project.id}/v/${result.versionId}`],
    });
  },

  async remind([value]) { print(await toggle('remind', value)); },
  async sync([value]) { print(await toggle('sync', value)); },
  async auto(_, o) { print(o.default ? await applyDefault(o.new) : await status()); },
  async 'session-start'(_, { send }) { await (send ? sendInBackground() : sessionStart()); },

  async 'files-check'() {
    const f = await loadFiles();
    print(f.text);
  },

  async 'files-push'(_, { confirm }) {
    const f = await loadFiles();
    if (confirm !== f.code) throw new Stop('확인 코드가 맞지 않습니다. files-check를 실행해 나온 내용을 개발자에게 보여주고 확인받은 뒤, 그 코드로 등록하세요');
    await api('PUT', `/api/projects/${f.project.id}/feature-files`, { remote: f.repo.remote, links: f.links });
    await rm(f.files.links, { force: true });
    print('기능별 근거 파일을 등록했습니다. 명세서의 판은 바뀌지 않습니다');
  },

  async recap(_, { from, to, skip }) {
    const ctx = await current();
    const { project, repo, files } = ctx;
    if (!project.mine) throw new Stop('이 프로젝트의 담당자가 아니어서 등록할 수 없습니다');
    if (skip) {
      await api('POST', `/api/projects/${project.id}/summaries`, { remote: repo.remote, daily: [], backlog: 'skipped' });
      return print('지난 커밋을 정리하지 않기로 기록했습니다. 필요할 때 recap --from <날짜>로 언제든 할 수 있습니다');
    }
    if (!project.specRev) throw new Stop('기능 명세서가 없어 기능별로 정리할 수 없습니다. 명세서를 먼저 등록하세요');
    const asked = from !== undefined || to !== undefined;
    const until = to ?? localDay();
    const start = from ?? (to ? new Date(Date.parse(`${to}T00:00:00Z`) - (RECAP_DAYS - 1) * 86400000 || 0).toISOString().slice(0, 10) : localDay(RECAP_DAYS - 1));
    if (!isDay(start) || !isDay(until) || start > until) throw new Stop('날짜는 --from 2026-01-01 --to 2026-01-31 형식으로 입력하세요');
    const warning = await sync(ctx, { from: start, to: until });
    if (warning) throw new Stop(warning);
    const { commits } = await unsummarized(ctx, start, until);
    const here = localOnly(commits.flatMap((c) => c.shas));
    const usable = commits.map((c) => c.shas.find((sha) => here.has(sha))).filter(Boolean);
    const list = usable.length ? git(['log', '--no-walk=unsorted', '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%s', '--stdin'], { input: `${usable.join('\n')}\n` }).trim().split('\n')
      .map((line) => { const [sha, author, email, date, subject] = line.split('\x1f'); return { sha, author, email: email.trim().toLowerCase(), date, subject }; }) : [];
    await writeFile(files.recap, JSON.stringify({ from: start, to: until, asked, commits: list }, null, 2));
    return print({ from: start, to: until, commits: list, notOnThisPc: commits.length - usable.length, draftFile: files.recapDraft,
      ...(!list.length && { message: '이 PC에서 정리할 커밋이 없습니다' }) });
  },

  async 'recap-check'() { print((await loadRecap()).text); },

  async 'recap-push'(_, { confirm }) {
    const r = await loadRecap();
    if (confirm !== r.code) throw new Stop('확인 코드가 맞지 않습니다. recap-check를 실행해 나온 내용을 개발자에게 보여주고 확인받은 뒤, 그 코드로 등록하세요');
    const { added } = await api('POST', `/api/projects/${r.project.id}/summaries`, { remote: r.repo.remote, daily: r.value.daily, backlog: r.asked ? null : 'done' });
    for (const file of [r.files.recap, r.files.recapDraft]) await rm(file, { force: true });
    print({ message: `지난 커밋 요약 ${added}건을 등록했습니다`, link: `${(await config()).url}/#/stats/${r.project.id}` });
  },

  // 받은 파일이 서버가 알려준 것과 같은지 모두 확인한 다음에 한꺼번에 바꾼다. 하나라도 어긋나면 아무것도 바꾸지 않는다.
  async update() {
    const diff = await outdated();
    if (!diff) return print('이미 최신 버전입니다');
    const { url } = await config();
    const root = resolve(SKILL) + sep;
    const inside = (path) => {
      const target = resolve(SKILL, path);
      if (!target.startsWith(root) || !/\.(md|mjs)$/.test(path)) throw new Stop(`잘못된 파일 경로입니다: ${path}`);
      return target;
    };
    const ready = [];
    try {
      for (const { path, sha256 } of diff.stale) {
        const target = inside(path);
        const res = await fetch(`${url}/skill/files/${path}`).catch(() => null);
        if (!res?.ok) throw new Stop(`${path} 파일을 내려받지 못했습니다 (${res?.status ?? '연결 실패'}). 변경된 파일은 없습니다. 잠시 후 다시 시도하세요`);
        const data = Buffer.from(await res.arrayBuffer());
        if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Stop(`${path} 파일이 서버가 알려준 내용과 다릅니다. 변경된 파일은 없습니다. 다시 시도해도 같으면 관리자에게 문의하세요`);
        const temp = `${target}.${process.pid}.new`;
        await mkdir(dirname(target), { recursive: true });
        await writeFile(temp, data);
        ready.push([temp, target]);
      }
      for (const [temp, target] of ready) await rename(temp, target);
    } finally {
      for (const [temp] of ready) await rm(temp, { force: true });
    }
    // 서버에서 없어진 파일이 남아 있으면 옛 안내를 따르게 된다.
    for (const path of diff.gone) await rm(inside(path), { force: true });
    return print(`스킬을 갱신했습니다 (${diff.stale.length + diff.gone.length}개 파일). SKILL.md를 다시 읽고 진행하세요`);
  },
};

async function outdated() {
  const { files } = await api('GET', '/skill/manifest.json');
  const stale = [];
  for (const file of files) {
    const local = await readFile(join(SKILL, file.path)).catch(() => null);
    if (!local || createHash('sha256').update(local).digest('hex') !== file.sha256) stale.push(file);
  }
  const mine = (await readdir(SKILL, { recursive: true })).map((f) => f.split(sep).join('/')).filter((f) => /\.(md|mjs)$/.test(f));
  const gone = mine.filter((f) => !files.some((file) => file.path === f));
  return stale.length || gone.length ? { stale, gone } : null;
}

const text = { type: 'string' };
const many = { type: 'string', multiple: true };
const flag = { type: 'boolean' };
try {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Stop(`Node.js 22 이상이 필요합니다 (현재 ${process.version})`);
  const { positionals: [name, ...args], values } = parseArgs({
    // 설정에 적힌 명령은 node -e로 이 파일을 부르므로, 넘길 값을 직접 정해 준다.
    args: process.argv.slice(2),
    allowPositionals: true,
    options: { description: text, from: text, to: text, skip: flag, default: flag, new: flag, send: flag, working: flag, baseline: flag, out: text, url: text, mark: many, do: many, mask: many, box: many, clip: text, full: flag, install: flag, show: flag, close: flag, width: text, height: text, confirm: text },
  });
  if (!name || !Object.hasOwn(commands, name)) print(HELP);
  else await commands[name](args, values);
} catch (error) {
  // 알림이 실패했다고 Claude Code를 여는 화면에 오류가 뜨면 안 된다.
  if (process.argv[2] === 'session-start') process.exit(0);
  if (!(error instanceof Stop) && process.env.REVIX_DEBUG) console.error(error);
  console.error(`오류: ${error.message}`);
  process.exitCode = 1;
}
