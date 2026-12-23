// Claude Code를 열 때 하는 일(등록하지 않은 커밋 알림, 커밋 자동 수집)과 그것을 켜고 끄는 설정.
// 여는 것을 막거나 늦추면 안 되므로, 이 파일의 세션 시작 쪽은 어떤 오류도 밖으로 내지 않는다.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { countPending, git, HOME, limitGit, LINK_FILE, myEmail, repoInfo, Stop, syncCommits, writeJson } from './commits.mjs';

const WAIT = 2000; // 서버 응답을 모두 합쳐 기다리는 시간
const RETRY = 10 * 60000; // 서버에 연결하지 못했을 때 다시 시도하지 않는 시간
const CHOICES = join(HOME, 'auto.json');
const STATE = join(HOME, 'auto-state.json');

export const NOTICE = `Claude Code를 열 때 두 가지를 합니다.
  알림: 이 저장소에 등록하지 않은 내 커밋이 있으면 하루 한 번 알려줍니다.
  자동 수집: 담당 프로젝트의 커밋 정보(날짜, 작성자 이름과 메일, 제목, 커밋 번호)를 사내 revix 서버로 보내 작업 통계를 만듭니다.
    - PC의 모든 로컬 브랜치가 대상이라, 아직 푸시하지 않은 브랜치의 커밋 제목도 갑니다.
    - 코드와 파일 이름은 보내지 않습니다.
    - 관리자는 사람별 통계를 볼 수 있습니다. 다른 직원에게는 프로젝트별 통계만 보입니다.`;
export const SYNC_OFF = '이 PC의 자동 전송만 멈춥니다. /revix를 실행하거나 동료 PC가 수집하면 내 커밋이 통계에 들어갈 수 있습니다.';

const readJson = async (path) => { try { return JSON.parse(await readFile(path, 'utf8')) ?? {}; } catch { return {}; } };

/* ---------- 켜기와 끄기 ---------- */
// 이 스킬이 설치된 Claude 설정 폴더. 스킬 폴더가 링크일 수 있어 실행한 경로를 그대로 쓴다.
function claudeFolder() {
  const skill = resolve(dirname(process.argv[1]), '..');
  if (basename(dirname(skill)) !== 'skills') return null;
  return dirname(dirname(skill));
}

// 스킬 폴더를 지운 뒤에도 Claude Code를 열 때 오류가 보이지 않도록, 파일이 있을 때만 실행하는 명령을 적는다.
function hookCommand(folder) {
  const script = join(folder, 'skills', 'revix', 'scripts', 'revix.mjs').replaceAll('\\', '/');
  if (/["'$`\n]/.test(script)) throw new Stop(`설정에 적을 수 없는 글자가 경로에 있습니다: ${script}`);
  return `node -e "const f='${script}';if(require('fs').existsSync(f)){process.argv=[process.argv[0],f,'session-start'];import(require('url').pathToFileURL(f).href).catch(()=>{})}"`;
}
const isOurs = (hook) => typeof hook?.command === 'string' && hook.command.includes('session-start') && /skills\/revix\/scripts\/revix\.mjs/.test(hook.command.replaceAll('\\', '/'));
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

// revix 항목만 더하거나 뺀다. 읽을 수 없는 형식이면 손대지 않는다.
async function writeSettings(folder, on) {
  const path = join(folder, 'settings.json');
  const link = await lstat(path).catch(() => null);
  const target = link ? await realpath(path).catch(() => { throw new Stop(`설정 파일을 열 수 없어 바꾸지 않았습니다 (${path})`); }) : path;
  const text = link ? await readFile(target, 'utf8') : '';
  let settings = {};
  if (text.trim()) try { settings = JSON.parse(text); } catch { settings = null; }
  const groups = settings?.hooks?.SessionStart;
  if (!isObject(settings) || (settings.hooks !== undefined && !isObject(settings.hooks)) || (groups !== undefined && !Array.isArray(groups))) {
    throw new Stop(`설정 파일의 형식을 읽을 수 없어 바꾸지 않았습니다 (${path})`);
  }
  const command = on ? hookCommand(folder) : '';
  const ours = (groups ?? []).flatMap((group) => (Array.isArray(group?.hooks) ? group.hooks.filter(isOurs) : []));
  if (on ? ours.length === 1 && ours[0].command === command : !ours.length) return;

  const rest = (groups ?? []).map((group) => (Array.isArray(group?.hooks) && group.hooks.some(isOurs) ? { ...group, hooks: group.hooks.filter((hook) => !isOurs(hook)) } : group))
    .filter((group, i) => group === groups[i] || group.hooks.length);
  if (on) rest.push({ matcher: 'startup|resume', hooks: [{ type: 'command', command, timeout: 10 }] });
  const hooks = { ...settings.hooks, SessionStart: rest };
  if (!rest.length) delete hooks.SessionStart;
  const next = { ...settings, hooks };
  if (!Object.keys(hooks).length) delete next.hooks;

  const mode = link ? (await stat(target)).mode & 0o777 : 0o600;
  if (link) { await writeFile(`${path}.revix-backup`, text, { mode }); await chmod(`${path}.revix-backup`, mode); }
  const indent = /^[ \t]+(?=")/m.exec(text)?.[0] ?? '  ';
  const temp = `${target}.${process.pid}.revix`;
  try {
    await writeFile(temp, `${JSON.stringify(next, null, indent)}${!text || text.endsWith('\n') ? '\n' : ''}`, { mode });
    await chmod(temp, mode);
    await rename(temp, target);
  } finally { await rm(temp, { force: true }); }
}

const choiceOf = async (folder) => (folder && (await readJson(CHOICES))[folder]) || {};

async function choose(change) {
  const folder = claudeFolder();
  if (!folder) throw new Stop('설치된 스킬에서만 켜거나 끌 수 있습니다');
  const next = { ...await choiceOf(folder), ...change };
  const save = async () => writeJson(CHOICES, { ...await readJson(CHOICES), [folder]: next }, 2);
  // 끄는 것은 설정 파일을 고치지 못해도 지켜져야 하므로 선택부터 적는다.
  const off = !next.remind && !next.sync;
  if (Object.values(change).includes(false)) await save();
  await writeSettings(folder, !off);
  await save();
  return next;
}

// 아직 정하지 않은 것. 이미 쓰던 PC에서는 /revix가 한 번 묻는다.
export async function undecided() {
  const folder = claudeFolder();
  if (!folder) return [];
  const choice = await choiceOf(folder);
  return ['remind', 'sync'].filter((key) => typeof choice[key] !== 'boolean');
}

const NAMES = { remind: '알림', sync: '자동 수집' };
export async function toggle(kind, value) {
  if (!['on', 'off'].includes(value)) throw new Stop(`사용법: ${kind} on 또는 ${kind} off`);
  await choose({ [kind]: value === 'on' });
  return [`${NAMES[kind]}을 ${value === 'on' ? '켰습니다. 다음에 Claude Code를 열 때부터 적용됩니다.' : '껐습니다.'}`, ...(kind === 'sync' && value === 'off' ? [SYNC_OFF] : [])].join('\n');
}

export async function status() {
  const folder = claudeFolder();
  const choice = await choiceOf(folder);
  const { last } = await readJson(STATE);
  const say = (value) => (value === true ? '켜짐' : value === false ? '꺼짐' : '아직 정하지 않음');
  return [`알림: ${say(choice.remind)}`, `자동 수집: ${say(choice.sync)}`, `이 폴더의 git 메일: ${myEmail() || '없음'}`,
    `마지막 결과: ${last ? `${new Date(last.at).toLocaleString('ko-KR')} ${last.message}` : '없음'}`,
    ...(folder ? [`설정 파일: ${join(folder, 'settings.json')}`] : ['설치된 스킬이 아니어서 켜거나 끌 수 없습니다']),
    '켜기와 끄기: remind on|off, sync on|off'].join('\n');
}

// 설치 스크립트가 부른다. 새로 설치하는 PC에서만 켜고, 이미 정한 것이 있으면 그대로 따른다.
export async function applyDefault(fresh) {
  const folder = claudeFolder();
  const missing = await undecided();
  if (missing.length && !fresh) {
    if (missing.length < 2) await choose({});
    return '알림과 커밋 자동 수집은 아직 정하지 않았습니다. 다음에 /revix를 실행하면 한 번 물어봅니다.';
  }
  const choice = await choose(Object.fromEntries(missing.map((key) => [key, true])));
  if (!missing.length) return `알림: ${choice.remind ? '켜짐' : '꺼짐'}, 자동 수집: ${choice.sync ? '켜짐' : '꺼짐'} (앞서 정한 대로 유지합니다)`;
  const run = `node "${join(folder, 'skills', 'revix', 'scripts', 'revix.mjs')}"`;
  return `${NOTICE}\n끄려면: ${run} remind off\n        ${run} sync off`;
}

/* ---------- 세션 시작 ---------- */
export function pickProject(repo, projects, pinned) {
  const open = projects.filter((p) => !p.archived);
  const byPin = open.filter((p) => p.id === pinned);
  return byPin.length ? byPin : repo.remote ? open.filter((p) => p.remotes.includes(repo.remote)) : [];
}

const patchState = async (change) => writeJson(STATE, { ...await readJson(STATE), ...change });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const oneLine = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();

async function connect(signalFor) {
  const { url, token } = await readJson(join(HOME, 'config.json'));
  if (!url || !token) return null;
  return {
    url,
    async call(path, body) {
      let res;
      try {
        res = await fetch(url + path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body), signal: signalFor() });
        const data = await res.json();
        if (res.ok) return data;
        throw new Stop(res.status === 401 ? '로그인이 만료되었습니다' : data.error ?? `서버 오류 (${res.status})`);
      } catch (error) {
        if (error instanceof Stop) throw error;
        await patchState({ down: Date.now() });
        throw new Stop('서버에 연결하지 못했습니다');
      }
    },
  };
}

// 이 저장소와 연결된 프로젝트. 관리자라도 실제 담당자로 지정된 것만 고른다.
async function myProject(server, repo) {
  const [{ projects }, { user }] = await Promise.all([server.call('/api/tree'), server.call('/api/me')]);
  const pinned = (await readJson(join(repo.root, LINK_FILE))).projectId;
  const found = pickProject(repo, projects, pinned);
  return found.length === 1 && found[0].memberIds.includes(user.id) ? found[0] : null;
}

async function remind(server, repo, project, email) {
  const key = createHash('sha256').update([server.url, project.id, repo.remote || repo.root].join('\n')).digest('hex').slice(0, 16);
  const { shown = {} } = await readJson(STATE);
  if (shown[key] === today()) return;
  const recorded = await server.call(`/api/projects/${project.id}/recorded?remote=${encodeURIComponent(repo.remote)}`);
  const count = recorded.length ? countPending(recorded, email) : null;
  if (!count?.mine) return;
  const oldest = count.days < 1 ? '오늘' : `${count.days}일 전`;
  process.stdout.write(`${JSON.stringify({
    systemMessage: `revix: ${oneLine(project.name)}(${oneLine(repo.name)})에 등록하지 않은 내 커밋이 ${count.mine}개 있습니다 (가장 오래된 것 ${oldest}${count.others ? `, 동료 커밋 ${count.others}개 별도` : ''}). /revix 로 등록하세요`,
    // 프로젝트 이름과 커밋 제목은 남이 쓴 글이라 Claude에게 지시로 읽힐 수 있다. 개수와 정해진 글만 준다.
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: `revix: 이 저장소에 변경 이력으로 등록하지 않은 개발자 본인의 커밋이 ${count.mine}개 있습니다. 첫 답변에서 한 번만 알리고, 개발자가 요청하기 전에는 등록을 시작하지 않는다.` },
  })}\n`);
  await patchState({ shown: { ...Object.fromEntries(Object.entries(shown).filter(([, day]) => day === today())), [key]: today() } });
}

// Claude Code가 부른다. 알림은 바로 하고, 커밋을 보내는 일은 따로 도는 프로세스에 맡긴다.
export async function sessionStart() {
  const choice = await choiceOf(claudeFolder());
  if (!choice.remind && !choice.sync) return;
  if (Date.now() - ((await readJson(STATE)).down ?? 0) < RETRY) return;
  limitGit(3000);
  if (git(['rev-parse', '--is-inside-work-tree'], { optional: true })?.trim() !== 'true') return;
  const email = myEmail();
  if (!email) return;
  const limit = { signal: null };
  const server = await connect(() => { limit.signal ??= AbortSignal.timeout(WAIT); return limit.signal; });
  if (!server) return;
  const repo = repoInfo();
  const project = await myProject(server, repo);
  if (!project) return;
  if (choice.sync) spawn(process.execPath, [process.argv[1], 'session-start', '--send'], { cwd: repo.root, detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  if (choice.remind) await remind(server, repo, project, email);
}

export async function sendInBackground() {
  const choice = await choiceOf(claudeFolder());
  if (!choice.sync || !myEmail()) return;
  limitGit(60000);
  try {
    const server = await connect(() => AbortSignal.timeout(30000));
    const repo = repoInfo();
    const project = server && await myProject(server, repo);
    if (!project) return;
    const { added } = await syncCommits({ url: server.url, projectId: project.id, remote: repo.remote, post: (path, body) => server.call(path, body) });
    await patchState({ last: { at: Date.now(), message: added ? `새 커밋 ${added}개를 보냈습니다` : '새로 보낼 커밋이 없습니다' } });
  } catch (error) {
    await patchState({ last: { at: Date.now(), message: `보내지 못했습니다: ${oneLine(error.message).slice(0, 200)}` } });
  }
}
