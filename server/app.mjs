import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { PLATFORMS } from '../skill/revix/scripts/browser.mjs';
import { createLimiter, hashPassword, hashToken, newToken, verifyPassword } from './auth.mjs';
import { needsSetup, now } from './db.mjs';
import { checkPassword, createStore, HttpError } from './store.mjs';
import { createManage } from './manage.mjs';
import { createAi } from './ai.mjs';
import { installPs1, installSh, readSkill } from './install.mjs';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  ...Object.fromEntries(['ai', 'app', 'auth', 'dialogs', 'doc', 'dom', 'manage', 'panes', 'parts', 'reports', 'side', 'state', 'stats', 'tree']
    .map((name) => [`/${name}.js`, [`${name}.js`, 'text/javascript; charset=utf-8']])),
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  ...Object.fromEntries(['close', 'chevron', 'down', 'calendar', 'check', 'compare'].map((n) => [`/icons/${n}.svg`, [`icons/${n}.svg`, 'image/svg+xml']])),
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
  '/login-art.svg': ['login-art.svg', 'image/svg+xml'],
  '/fonts/PretendardVariable.woff2': ['fonts/PretendardVariable.woff2', 'font/woff2'],
};
const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
};
const MAX_JSON = 4 * 1024 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024;
const SESSION_DAYS = { web: 30, cli: 365 };
// 한 번 등록에 이력 100건의 전/후 화면까지 들어가므로 그보다 넉넉하게 잡는다.
const IMAGES_PER_DAY = 600;
const DAY = 86400000;

// 확장자나 Content-Type은 보낸 쪽이 정하는 값이라 믿지 않고, 파일 앞부분으로 판별한다.
function imageType(buf) {
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, `요청 크기는 ${Math.round(limit / 1024 / 1024)}MB를 초과할 수 없습니다`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(req) {
  const body = await readBody(req, MAX_JSON);
  if (!body.length) return {};
  try {
    const value = JSON.parse(body.toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* 아래에서 같은 안내로 처리한다 */ }
  throw new HttpError(400, '요청 본문이 올바른 JSON 객체가 아닙니다');
}

export function createApp({ db, dataDir, publicUrl, backup, aiOptions }) {
  const store = createStore(db);
  const { stats } = store;
  const manage = createManage(db, store.helpers);
  const ai = createAi({ db, dataDir, manage, helpers: store.helpers, options: aiOptions });
  const images = join(dataDir, 'images');
  const secureCookie = publicUrl?.startsWith('https://') ? '; Secure' : '';

  const limiter = createLimiter();
  const uploading = new Map();

  const sessionToken = (req) => {
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '');
    if (bearer) return bearer[1];
    const cookie = /(?:^|;\s*)revix=([\w-]+)/.exec(req.headers.cookie ?? '');
    // 다른 사이트가 로그인된 브라우저를 빌려 요청하는 것을 막는다. 이 헤더는 같은 출처에서만 붙일 수 있다.
    return cookie && (req.method === 'GET' || req.headers['x-revix'] === '1') ? cookie[1] : null;
  };

  function authenticate(req) {
    const token = sessionToken(req);
    if (!token) return undefined;
    const row = db.get(
      `SELECT u.id, u.login_id AS loginId, u.name, u.role, u.must_change AS mustChange FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1`, hashToken(token), now());
    return row && { ...row, mustChange: !!row.mustChange };
  }

  function openSession(res, userId, kind) {
    const token = newToken();
    const maxAge = SESSION_DAYS[kind] * 86400;
    db.run('DELETE FROM sessions WHERE expires_at <= ?', now());
    db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      hashToken(token), userId, new Date(Date.now() + maxAge * 1000).toISOString());
    if (kind === 'web') res.setHeader('Set-Cookie', `revix=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secureCookie}`);
    return token;
  }

  // 관리자 계정을 만드는 첫 화면은 서버 PC에서만 열린다. 사내망의 다른 사람이 먼저 관리자가 되는 일을 막는다.
  function fromServerPc(req) {
    const plain = (address = '') => address.replace(/^::ffff:/, '');
    const remote = plain(req.socket.remoteAddress);
    const local = plain(req.socket.localAddress);
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    return !req.headers['x-forwarded-for'] && !req.headers.forwarded
      && (remote === '127.0.0.1' || remote === '::1' || remote === local)
      && ['localhost', '127.0.0.1', '[::1]', local].includes(host);
  }

  function origin(req) {
    if (publicUrl) return publicUrl.replace(/\/$/, '');
    const host = req.headers.host ?? '';
    // 설치 스크립트 안에 그대로 들어가는 값이라 주소에 쓰이는 글자만 허용한다.
    if (!/^[A-Za-z0-9.\-]+(:\d{1,5})?$/.test(host)) throw new HttpError(400, '접속 주소를 확인할 수 없습니다');
    return `http://${host}`;
  }

  const routes = [
    ['GET', /^\/api\/session$/, 'public', ({ req }) => {
      const setup = needsSetup(db);
      return { user: authenticate(req) ?? null, setup, canSetup: setup && fromServerPc(req) };
    }],
    ['POST', /^\/api\/setup$/, 'public', async ({ req, res }) => {
      if (!needsSetup(db)) throw new HttpError(409, '관리자 계정이 이미 존재합니다');
      if (!fromServerPc(req) || req.headers['x-revix'] !== '1') throw new HttpError(403, '관리자 계정은 서버 PC의 브라우저에서만 생성할 수 있습니다');
      const user = await store.setup(await readJson(req));
      console.log(`[관리자 계정 생성] ${user.name} (${user.loginId})`);
      openSession(res, user.id, 'web');
      return { user };
    }],
    ['POST', /^\/api\/login$/, 'public', async ({ req, res }) => {
      const { loginId, password, client } = await readJson(req);
      if (typeof loginId !== 'string' || typeof password !== 'string' || password.length > 200 || loginId.length > 64) {
        throw new HttpError(400, '아이디와 비밀번호를 입력하세요');
      }
      const id = loginId.trim().toLowerCase();
      const ip = req.socket.remoteAddress;
      const rules = [[`pair:${ip}:${id}`, 8], [`ip:${ip}`, 40], [`id:${id}`, 50]];
      if (!limiter.take(rules)) throw new HttpError(429, '로그인에 여러 번 실패해 잠시 제한되었습니다. 5분 후 다시 시도하세요');
      const row = db.get('SELECT * FROM users WHERE login_id = ? AND active = 1', id);
      if (!(await verifyPassword(password, row?.password_hash))) {
        console.warn(`[로그인 실패] ${ip}`);
        throw new HttpError(401, '아이디 또는 비밀번호가 일치하지 않습니다');
      }
      limiter.undo(rules);
      limiter.clear(rules[0][0]);
      const user = { id: row.id, loginId: row.login_id, name: row.name, role: row.role, mustChange: !!row.must_change };
      if (client !== 'cli') {
        openSession(res, row.id, 'web');
        return { user };
      }
      if (user.mustChange) throw new HttpError(403, '임시 비밀번호를 아직 변경하지 않았습니다. 웹에서 로그인해 새 비밀번호를 설정한 뒤 다시 시도하세요');
      return { user, token: openSession(res, row.id, 'cli') };
    }],
    ['POST', /^\/api\/logout$/, 'self', ({ req, res }) => {
      db.run('DELETE FROM sessions WHERE token_hash = ?', hashToken(sessionToken(req)));
      res.setHeader('Set-Cookie', 'revix=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      return { ok: true };
    }],
    // 비밀번호를 바꾸면 지금 쓰는 곳을 뺀 모든 로그인을 끊는다.
    ['POST', /^\/api\/password$/, 'self', async ({ req, user }) => {
      const { current, next } = await readJson(req);
      const rules = [[`password:${user.id}`, 8]];
      if (!limiter.take(rules)) throw new HttpError(429, '입력이 여러 번 틀려 잠시 제한되었습니다. 5분 후 다시 시도하세요');
      const row = db.get('SELECT password_hash FROM users WHERE id = ?', user.id);
      if (typeof current !== 'string' || current.length > 200 || !(await verifyPassword(current, row.password_hash))) {
        throw new HttpError(400, '현재 비밀번호가 일치하지 않습니다');
      }
      limiter.undo(rules);
      if (checkPassword(next, user.loginId) === current) throw new HttpError(400, '현재 비밀번호와 다른 비밀번호를 입력하세요');
      db.run('UPDATE users SET password_hash = ?, must_change = 0 WHERE id = ?', await hashPassword(next), user.id);
      db.run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', user.id, hashToken(sessionToken(req)));
      return { ok: true };
    }],
    ['GET', /^\/api\/me$/, 'user', ({ user }) => ({ user })],
    ['GET', /^\/api\/recent$/, 'user', () => store.recent()],
    ['GET', /^\/api\/tree$/, 'user', () => ({ ...store.tree(), ai: ai.info() })],

    ['POST', /^\/api\/folders$/, 'user', async ({ req }) => store.createFolder(await readJson(req))],
    // 폴더는 모두가 함께 쓰는 분류라, 만드는 것은 누구나 하고 고치거나 지우는 것은 관리자만 한다.
    ['PATCH', /^\/api\/folders\/(\d+)$/, 'admin', async ({ req, params }) => store.updateFolder(Number(params[0]), await readJson(req))],
    ['DELETE', /^\/api\/folders\/(\d+)$/, 'admin', ({ user, params }) => store.deleteFolder(user, Number(params[0]))],

    ['POST', /^\/api\/projects$/, 'user', async ({ req, user }) => store.createProject(user, await readJson(req))],
    ['PATCH', /^\/api\/projects\/(\d+)$/, 'user', async ({ req, user, params }) => store.updateProject(user, Number(params[0]), await readJson(req))],
    ['POST', /^\/api\/projects\/(\d+)\/repos$/, 'user', async ({ req, user, params }) => store.linkRepo(user, Number(params[0]), await readJson(req))],
    ['GET', /^\/api\/projects\/(\d+)\/history$/, 'user', ({ params }) => store.history(Number(params[0]))],
    ['GET', /^\/api\/projects\/(\d+)\/spec$/, 'user', ({ params }) => store.spec(Number(params[0]))],
    ['GET', /^\/api\/projects\/(\d+)\/spec\/(\d+)$/, 'user', ({ params }) => store.specAt(Number(params[0]), Number(params[1]))],
    ['PUT', /^\/api\/projects\/(\d+)\/spec$/, 'user', async ({ req, user, params }) => store.pushSpec(user, Number(params[0]), await readJson(req))],
    ['GET', /^\/api\/projects\/(\d+)\/features\/([\w-]+)$/, 'user', ({ params }) => store.feature(Number(params[0]), params[1])],
    ['GET', /^\/api\/projects\/(\d+)\/recorded$/, 'user', ({ params, query }) => store.recorded(Number(params[0]), query.get('remote') ?? '')],
    ['GET', /^\/api\/projects\/(\d+)\/feature-files$/, 'user', ({ params, query }) => store.featureFiles(Number(params[0]), query.get('remote') ?? '')],
    ['PUT', /^\/api\/projects\/(\d+)\/feature-files$/, 'user', async ({ req, user, params }) => store.pushFiles(user, Number(params[0]), await readJson(req))],
    ['POST', /^\/api\/projects\/(\d+)\/commits$/, 'user', async ({ req, user, params }) => stats.collect(user, Number(params[0]), await readJson(req))],
    ['GET', /^\/api\/projects\/(\d+)\/unsummarized$/, 'user', ({ user, params, query }) => stats.unsummarized(user, Number(params[0]), Object.fromEntries(query))],
    ['POST', /^\/api\/projects\/(\d+)\/summaries$/, 'user', async ({ req, user, params }) => stats.addSummaries(user, Number(params[0]), await readJson(req))],
    ['GET', /^\/api\/stats$/, 'user', ({ user }) => stats.overview(user)],
    ['GET', /^\/api\/stats\/projects\/(\d+)$/, 'user', ({ user, params, query }) => stats.project(user, Number(params[0]), Object.fromEntries(query))],
    ['PATCH', /^\/api\/summaries\/(\d+)$/, 'user', async ({ req, user, params }) => stats.editSummary(user, Number(params[0]), await readJson(req))],
    ['DELETE', /^\/api\/summaries\/(\d+)$/, 'user', ({ user, params }) => stats.deleteSummary(user, Number(params[0]))],
    ['PUT', /^\/api\/authors$/, 'admin', async ({ req, user }) => stats.linkAuthor(user, await readJson(req))],
    ['POST', /^\/api\/projects\/(\d+)\/submissions$/, 'user', async ({ req, user, params }) => store.submit(user, Number(params[0]), await readJson(req))],
    ['GET', /^\/api\/versions\/(\d+)$/, 'user', ({ params }) => store.version(Number(params[0]))],
    ['GET', /^\/api\/changes\/(\d+)$/, 'user', ({ params, user }) => store.change(user, Number(params[0]))],
    ['DELETE', /^\/api\/changes\/(\d+)$/, 'user', ({ params, user }) => {
      const result = store.deleteChange(user, Number(params[0]));
      console.log(`[이력 삭제] ${user.name}: ${params[0]}번`);
      return result;
    }],

    ['PUT', /^\/api\/images$/, 'user', async ({ req, user }) => {
      const body = await readBody(req, MAX_IMAGE);
      const type = imageType(body);
      if (!type) throw new HttpError(415, 'PNG, JPEG, WebP 형식의 이미지만 업로드할 수 있습니다');
      const id = createHash('sha256').update(body).digest('hex');
      // 이미 있는 이미지를 다시 올리면 본 날짜를 새로 적어, 곧 등록될 이미지가 정리에 걸리지 않게 한다.
      // 올린 날짜는 그대로 둔다. 남이 다시 올렸다고 처음 올린 사람의 하루 한도가 줄면 안 된다.
      if (db.run('UPDATE images SET seen_at = ? WHERE id = ?', now(), id).changes) return { id };
      const { n } = db.get('SELECT COUNT(*) AS n FROM images WHERE uploaded_by = ? AND created_at > ?', user.id, new Date(Date.now() - DAY).toISOString());
      // 파일을 쓰는 동안 들어온 요청도 세도록, 쓰기 전에 먼저 자리를 잡는다.
      const pending = uploading.get(user.id) ?? 0;
      if (n + pending >= IMAGES_PER_DAY) throw new HttpError(429, `일일 이미지 업로드 한도(${IMAGES_PER_DAY}장)를 초과했습니다. 내일 다시 시도하거나 관리자에게 문의하세요`);
      uploading.set(user.id, pending + 1);
      try {
        const temp = join(images, `${id}.${randomBytes(4).toString('hex')}.tmp`);
        await writeFile(temp, body);
        await rename(temp, join(images, id));
        db.run('INSERT OR IGNORE INTO images (id, type, uploaded_by, created_at) VALUES (?, ?, ?, ?)', id, type, user.id, now());
      } finally {
        if (uploading.get(user.id) > 1) uploading.set(user.id, uploading.get(user.id) - 1); else uploading.delete(user.id);
      }
      return { id };
    }],
    ['GET', /^\/api\/images\/([0-9a-f]{64})$/, 'user', ({ res, params }) => {
      const image = db.get('SELECT id, type FROM images WHERE id = ?', params[0]);
      if (!image) throw new HttpError(404, '이미지를 찾을 수 없습니다');
      res.writeHead(200, { 'Content-Type': image.type, 'Cache-Control': 'private, max-age=31536000, immutable' });
      createReadStream(join(images, image.id)).on('error', () => res.destroy()).pipe(res);
      return undefined;
    }],

    ['GET', /^\/api\/changes\/(\d+)\/feedback$/, 'user', ({ params, user }) => manage.feedback(user, Number(params[0]))],
    ['PUT', /^\/api\/changes\/(\d+)\/review$/, 'user', async ({ req, params, user }) => manage.review(user, Number(params[0]), await readJson(req))],
    ['PUT', /^\/api\/changes\/(\d+)\/check$/, 'user', ({ params, user }) => manage.check(user, Number(params[0]), true)],
    ['DELETE', /^\/api\/changes\/(\d+)\/check$/, 'user', ({ params, user }) => manage.check(user, Number(params[0]), false)],
    ['POST', /^\/api\/changes\/(\d+)\/comments$/, 'user', async ({ req, params, user }) => manage.comment(user, Number(params[0]), await readJson(req))],
    ['DELETE', /^\/api\/comments\/(\d+)$/, 'user', ({ params, user }) => manage.deleteComment(user, Number(params[0]))],
    ['GET', /^\/api\/mismatches$/, 'user', () => manage.mismatches()],
    ['GET', /^\/api\/search$/, 'user', ({ query }) => manage.search(query.get('q') ?? '')],
    ['GET', /^\/api\/projects\/(\d+)\/members$/, 'user', ({ params }) => manage.memberLog(Number(params[0]))],
    ['GET', /^\/api\/projects\/(\d+)\/revisions$/, 'user', ({ params }) => manage.revisions(Number(params[0]))],
    ['GET', /^\/api\/projects\/(\d+)\/diff\/(\d+)-(\d+)$/, 'user', ({ params }) => { const ids = params.map(Number); return { ...manage.specDiff(...ids), summary: ai.savedDiff(...ids) }; }],
    ['POST', /^\/api\/projects\/(\d+)\/diff\/(\d+)-(\d+)\/summary$/, 'user', ({ params, user }) => ai.diffSummary(user, ...params.map(Number))],
    ['POST', /^\/api\/reports\/(\d+)\/summary$/, 'user', ({ params, user }) => ai.reportSummary(user, Number(params[0]))],
    ['POST', /^\/api\/ask$/, 'user', async ({ req, user }) => ai.ask(user, await readJson(req))],
    ['GET', /^\/api\/reports$/, 'user', () => manage.reports()],
    ['POST', /^\/api\/reports$/, 'user', async ({ req, user }) => manage.createReport(user, await readJson(req))],
    ['GET', /^\/api\/reports\/(\d+)$/, 'user', ({ params, user }) => manage.report(user, Number(params[0]))],
    ['PATCH', /^\/api\/reports\/(\d+)$/, 'user', async ({ req, params, user }) => manage.updateReport(user, Number(params[0]), await readJson(req))],
    ['DELETE', /^\/api\/reports\/(\d+)$/, 'user', ({ params, user }) => manage.deleteReport(user, Number(params[0]))],
    ['GET', /^\/api\/reports\/(\d+)\/xlsx$/, 'user', ({ res, params, user }) => {
      const { name, data } = manage.reportFile(user, Number(params[0]));
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="report.xlsx"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}` }).end(data);
      return undefined;
    }],

    ['POST', /^\/api\/handover$/, 'admin', async ({ req, user }) => manage.handover(user, await readJson(req))],
    ['GET', /^\/api\/activity$/, 'admin', ({ query }) => manage.activity(Number(query.get('before')) || Number.MAX_SAFE_INTEGER)],
    ['GET', /^\/api\/ai$/, 'admin', () => ai.status()],
    ['PUT', /^\/api\/ai$/, 'admin', async ({ req, user }) => ai.update(user, await readJson(req))],
    ['POST', /^\/api\/ai\/check$/, 'admin', () => ai.check()],
    ['GET', /^\/api\/backup$/, 'admin', () => backup.status()],
    ['POST', /^\/api\/backup$/, 'admin', async ({ user }) => {
      await backup.run();
      store.helpers.log(user, '수동 백업', '');
      return backup.status();
    }],

    ['GET', /^\/api\/users$/, 'admin', () => store.users()],
    ['POST', /^\/api\/users$/, 'admin', async ({ req, user }) => {
      const created = await store.createUser(user, await readJson(req));
      console.log(`[사용자 추가] ${user.name}: ${created.name} (${created.role})`);
      return { user: created };
    }],
    ['PATCH', /^\/api\/users\/(\d+)$/, 'admin', async ({ req, user, params }) => {
      const updated = store.updateUser(user, Number(params[0]), await readJson(req));
      console.log(`[사용자 변경] ${user.name}: ${updated.name} (${updated.role}, ${updated.active ? '사용' : '중지'})`);
      return { user: updated };
    }],
    ['POST', /^\/api\/users\/(\d+)\/password$/, 'admin', async ({ req, user, params }) => {
      const target = await store.resetPassword(user, Number(params[0]), await readJson(req));
      console.log(`[비밀번호 초기화] ${user.name}: ${target.name}`);
      return { user: target };
    }],

    // 설치 파일에는 비밀 값이 없어서 로그인 없이 받을 수 있다.
    ['GET', /^\/skill\/manifest\.json$/, 'public', async () => {
      const { version, files } = await readSkill();
      return { version, files: files.map(({ path, sha256 }) => ({ path, sha256 })) };
    }],
    // Chrome이 없는 개발자 PC에 나눠 줄 캡처용 브라우저. 서버 PC에서 npm run fetch-browser 로 받아 둔 것만 있다.
    ['GET', /^\/skill\/browser\/([\w-]+)\.zip$/, 'public', async ({ res, params }) => {
      const file = join(dataDir, 'browsers', `${params[0]}.zip`);
      const size = Object.hasOwn(PLATFORMS, params[0]) && (await stat(file).catch(() => null))?.size;
      if (!size) throw new HttpError(404, '서버에 준비된 캡처용 브라우저가 없습니다');
      res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': size });
      await pipeline(createReadStream(file), res).catch(() => {});
    }],
    ['GET', /^\/skill\/files\/(.+)$/, 'public', async ({ res, params }) => {
      const file = (await readSkill()).files.find((f) => f.path === params[0]);
      if (!file) throw new HttpError(404, '파일을 찾을 수 없습니다');
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(file.content);
    }],
    ['GET', /^\/install\.(sh|ps1)$/, 'public', async ({ req, res, params }) => {
      const paths = (await readSkill()).files.map((f) => f.path);
      const script = (params[0] === 'sh' ? installSh : installPs1)(origin(req), paths);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(script);
    }],
  ];

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);

    if (req.method === 'GET' && Object.hasOwn(STATIC, url.pathname)) {
      const [file, type] = STATIC[url.pathname];
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' }).end(await readFile(join(PUBLIC, file)));
      return;
    }
    for (const [method, pattern, access, handler] of routes) {
      const match = method === req.method && pattern.exec(url.pathname);
      if (!match) continue;
      const user = access === 'public' ? undefined : authenticate(req);
      if (access !== 'public' && !user) throw new HttpError(401, '로그인이 필요합니다');
      if (user?.mustChange && access !== 'self') throw new HttpError(403, '새 비밀번호를 먼저 설정하세요');
      if (access === 'admin' && user.role !== 'admin') throw new HttpError(403, '관리자 권한이 필요합니다');
      const result = await handler({ req, res, user, params: match.slice(1), query: url.searchParams });
      if (result !== undefined) sendJson(res, 200, result);
      return;
    }
    throw new HttpError(404, '요청한 경로를 찾을 수 없습니다');
  }

  function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  // 등록하다 만 것이나 지운 이력의 이미지처럼 어디에도 쓰이지 않는 파일을 지운다.
  // 올린 직후에는 아직 문서가 등록되지 않았을 수 있어 하루가 지난 것만 본다.
  async function sweepImages() {
    const used = new Set();
    const collect = (text) => { for (const id of String(text ?? '').match(/[0-9a-f]{64}/g) ?? []) used.add(id); };
    for (const row of db.all('SELECT before_image AS a, after_image AS b FROM changes')) { collect(row.a); collect(row.b); }
    for (const row of db.all("SELECT image AS a FROM features WHERE image != ''")) collect(row.a);
    for (const row of db.all('SELECT features AS a FROM spec_revisions')) collect(row.a);
    for (const row of db.all('SELECT changes AS a FROM reports')) collect(row.a);
    const old = db.all('SELECT id FROM images WHERE MAX(created_at, seen_at) < ?', new Date(Date.now() - DAY).toISOString()).filter(({ id }) => !used.has(id));
    // 쓰이는지 살핀 것과 같은 순간에 기록을 지운다. 그 뒤에 같은 이미지가 다시 올라왔으면 파일은 건드리지 않는다.
    for (const { id } of old) db.run('DELETE FROM images WHERE id = ?', id);
    for (const { id } of old) {
      if (!db.get('SELECT 1 FROM images WHERE id = ?', id)) await rm(join(images, id), { force: true });
      // 지우는 사이에 다시 올라왔다면 방금 지운 파일을 쓰게 되므로, 기록을 없애 다시 올리게 한다.
      if (db.get('SELECT 1 FROM images WHERE id = ?', id) && !(await stat(join(images, id)).catch(() => null))) db.run('DELETE FROM images WHERE id = ?', id);
    }
    if (old.length) console.log(`[이미지 정리] 쓰이지 않는 이미지 ${old.length}개를 지웠습니다`);
    return old.length;
  }

  return Object.assign(createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (!(error instanceof HttpError)) console.error(`[오류] ${req.method} ${req.url}`, error);
      if (res.headersSent) return res.destroy();
      // 본문을 다 읽지 않고 거절한 경우 연결을 이어 쓰면 남은 본문이 다음 요청으로 해석된다.
      if (!req.complete) res.setHeader('Connection', 'close');
      return error instanceof HttpError
        ? sendJson(res, error.status, { error: error.message, ...error.extra })
        : sendJson(res, 500, { error: '서버 처리 중 오류가 발생했습니다. 서버 로그를 확인하세요' });
    });
  }), { sweepImages });
}
