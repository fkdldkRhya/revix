// 설치된 Chrome/Edge를 개발자 도구 프로토콜(CDP)로 움직여 화면을 찍고, 표시할 요소의 위치를 잰다.
// 평소 쓰는 브라우저와 섞이지 않도록 전용 프로필(~/.revix/chrome)만 쓴다.
import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { browserPath } from './browser.mjs';

const HOME = join(homedir(), '.revix');
const PROFILE = join(HOME, 'chrome');
const OPENED = join(HOME, 'browser.json');

async function launch({ headless, keep = false, url = 'about:blank' }) {
  const program = browserPath();
  if (!program) throw new Error('캡처에 사용할 Chrome 또는 Edge가 없습니다. doctor --install 을 실행해 캡처용 브라우저를 설치하세요');
  const profile = keep ? PROFILE : `${PROFILE}-headless-${process.pid}`;
  await mkdir(profile, { recursive: true });
  await chmod(profile, 0o700);
  const portFile = join(profile, 'DevToolsActivePort');
  await rm(portFile, { force: true });
  const child = spawn(program, [
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    // 캡처에만 쓰는 프로필이라 OS 암호 저장소가 필요 없다. 두면 접근 허용을 기다리다 멈출 수 있고, 창을 숨길 때 로그인을 이어 쓰지 못한다.
    '--use-mock-keychain', '--password-store=basic', ...(headless ? ['--headless=new', '--hide-scrollbars'] : []), url,
  ], { detached: keep, stdio: 'ignore' });
  let failure;
  child.on('error', (error) => { failure = error; });
  if (keep) child.unref();
  for (let i = 0; i < 100; i++) {
    if (failure) throw failure;
    const [port] = (await readFile(portFile, 'utf8').catch(() => '')).split('\n');
    if (port) return { child, port: Number(port), profile };
    await sleep(100);
  }
  child.kill();
  throw new Error('브라우저를 시작하지 못했습니다. 전용 브라우저 창이 이미 열려 있다면 닫고 다시 시도하세요');
}

async function connect(port) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
  if (!page) throw new Error('열려 있는 탭이 없습니다');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.addEventListener('open', ok, { once: true });
    ws.addEventListener('error', () => fail(new Error('브라우저에 연결하지 못했습니다')), { once: true });
  });
  let seq = 0;
  const waiting = new Map();
  const listeners = new Map();
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      if (!waiting.has(message.id)) return;
      const { ok, fail } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) fail(new Error(message.error.message)); else ok(message.result);
    } else listeners.get(message.method)?.(message.params);
  });
  ws.addEventListener('close', () => { for (const { fail } of waiting.values()) fail(new Error('브라우저 연결이 끊겼습니다')); });
  const send = (method, params = {}) => new Promise((ok, fail) => {
    const id = ++seq;
    const timer = setTimeout(() => { waiting.delete(id); fail(new Error(`브라우저가 30초 동안 응답하지 않습니다 (${method})`)); }, 30000);
    const settle = (done) => (value) => { clearTimeout(timer); done(value); };
    waiting.set(id, { ok: settle(ok), fail: settle(fail) });
    ws.send(JSON.stringify({ id, method, params }));
  });
  return {
    send,
    on: (event, fn) => listeners.set(event, fn),
    once: (event) => new Promise((ok) => { listeners.set(event, ok); }),
    async run(fn, ...args) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
      });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description?.split('\n')[0] ?? exceptionDetails.text);
      return result.value;
    },
    close: () => ws.close(),
  };
}

async function quit(browser) {
  if (browser.child.exitCode === null) {
    await Promise.race([new Promise((ok) => { browser.child.once('exit', ok); }), sleep(3000, undefined, { ref: false })]);
    browser.child.kill();
  }
  await rm(browser.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

// 빈 탭 하나를 열어 일을 시키고 닫는다. 로그인 상태를 이어 쓰는 브라우저와는 따로 돈다.
export async function withPage(work) {
  const browser = await launch({ headless: true });
  let page;
  try {
    page = await connect(browser.port);
    return await work(page);
  } finally {
    if (page) await page.send('Browser.close').catch(() => {});
    page?.close();
    await quit(browser);
  }
}

async function opened() {
  try {
    const saved = JSON.parse(await readFile(OPENED, 'utf8'));
    await fetch(`http://127.0.0.1:${saved.port}/json/version`, { signal: AbortSignal.timeout(1000) });
    return saved;
  } catch {
    return null;
  }
}

async function visit(page, url) {
  const loaded = page.once('Page.loadEventFired');
  const { errorText } = await page.send('Page.navigate', { url });
  if (errorText) throw new Error(`${url} 페이지를 열지 못했습니다 (${errorText}). 개발 서버가 실행 중인지 확인하세요`);
  // 먼저 열렸는데도 남은 시간만큼 명령이 끝나지 않는 일이 없게 한다(ref: false).
  await Promise.race([loaded, sleep(20000, undefined, { ref: false })]);
  await sleep(1000);
}

export async function closeBrowser({ onlyHidden = false } = {}) {
  const running = await opened();
  if (!running || (onlyHidden && !running.headless)) return false;
  const page = await connect(running.port);
  await page.send('Browser.close').catch(() => {});
  page.close();
  for (let i = 0; i < 50 && await opened(); i++) await sleep(100);
  await rm(OPENED, { force: true });
  return true;
}

// 로그인한 상태를 이어 쓰는 브라우저. 평소에는 창 없이 돌고, 사람이 직접 로그인해야 할 때만 show로 창을 띄운다.
// 창과 창 없음을 오갈 때 로그인이 풀리지 않도록 쿠키를 옮긴다.
export async function openBrowser(url, { show = false, steps = [], out }) {
  let running = await opened();
  let cookies = [];
  if (running && !!running.headless === show) {
    const page = await connect(running.port);
    ({ cookies } = await page.send('Storage.getCookies'));
    page.close();
    await closeBrowser();
    running = null;
  }
  if (!running) {
    const { port } = await launch({ headless: !show, keep: true });
    running = { port, headless: !show };
    await writeFile(OPENED, JSON.stringify(running));
  }
  const page = await connect(running.port);
  try {
    if (cookies.length) await page.send('Storage.setCookies', { cookies });
    await page.send('Page.enable');
    await visit(page, url);
    if (show) return { window: true };
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    let failure;
    try {
      for (const step of steps) await runStep(page, step);
      // 로그인 버튼을 누른 뒤 화면이 넘어갈 때까지 기다린다.
      for (let i = 0; steps.length && i < 50 && await page.run(asksPassword).catch(() => true); i++) await sleep(200);
      await sleep(500);
    } catch (error) { failure = error.message; }
    const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
    await writeFile(out, Buffer.from(data, 'base64'));
    return { image: out, needsLogin: await page.run(asksPassword), page: await page.run(() => ({ title: document.title, url: location.href })), ...(failure && { failure }) };
  } finally {
    page.close();
  }
}

/* ---- 아래 함수들은 페이지 안에서 실행된다 ---- */
function installFinder() {
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  window.__revixFind = (selector) => {
    if (!selector.startsWith('text=')) return [...document.querySelectorAll(selector)].find(visible) ?? null;
    const want = selector.slice(5).trim();
    const texts = (el) => [el.innerText, el.value, el.placeholder, el.getAttribute('aria-label')]
      .filter((t) => typeof t === 'string').map((t) => t.replace(/\s+/g, ' ').trim());
    const all = [...document.body.querySelectorAll('*')].filter(visible);
    // 같은 글자를 감싼 바깥 요소가 여럿이므로 가장 안쪽 것을 고른다.
    const inner = (list) => list.find((el) => !list.some((other) => other !== el && el.contains(other)));
    return inner(all.filter((el) => texts(el).includes(want))) ?? inner(all.filter((el) => texts(el).some((t) => t.includes(want)))) ?? null;
  };
}
const exists = (selector) => !!window.__revixFind(selector);
const asksPassword = () => [...document.querySelectorAll('input[type=password]')].some((el) => el.getClientRects().length > 0);
function act(kind, selector, value) {
  const el = window.__revixFind(selector);
  if (!el) throw new Error(`요소를 찾지 못했습니다: ${selector}`);
  el.scrollIntoView({ block: 'center' });
  if (kind === 'click') { el.click(); return; }
  if (el.tagName === 'SELECT') el.value = value;
  else {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}
function mask(selectors) {
  for (const s of selectors) for (const el of document.querySelectorAll(s)) el.style.setProperty('filter', 'blur(7px)', 'important');
}
function measure(marks, clip, full, pad) {
  const page = document.documentElement;
  let area = { x: scrollX, y: scrollY, w: innerWidth, h: innerHeight };
  if (full) area = { x: 0, y: 0, w: innerWidth, h: Math.min(Math.max(page.scrollHeight, innerHeight), 6000) };
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x + scrollX, y: r.y + scrollY, w: r.width, h: r.height }; };
  if (clip) {
    const el = window.__revixFind(clip);
    if (!el) throw new Error(`캡처 영역을 찾지 못했습니다: ${clip}`);
    const r = rect(el);
    const x = Math.max(0, r.x - pad); const y = Math.max(0, r.y - pad);
    area = { x, y, w: r.x + r.w + pad - x, h: r.y + r.h + pad - y };
  }
  const boxes = {};
  const missing = [];
  for (const [n, selector] of Object.entries(marks)) {
    const el = window.__revixFind(selector);
    const r = el && rect(el);
    const left = r && Math.max(r.x, area.x); const top = r && Math.max(r.y, area.y);
    const right = r && Math.min(r.x + r.w, area.x + area.w); const bottom = r && Math.min(r.y + r.h, area.y + area.h);
    if (!r || right <= left || bottom <= top) { missing.push(`${n}번 ${selector}${r ? ' (캡처 영역 밖)' : ''}`); continue; }
    boxes[n] = { x: ((left - area.x) / area.w) * 100, y: ((top - area.y) / area.h) * 100, w: ((right - left) / area.w) * 100, h: ((bottom - top) / area.h) * 100 };
  }
  return { area, boxes, missing };
}
function overlay(area, boxes) {
  const layer = document.createElement('div');
  layer.id = '__revix';
  Object.assign(layer.style, { position: 'absolute', left: `${area.x}px`, top: `${area.y}px`, width: `${area.w}px`, height: `${area.h}px`, zIndex: 2147483647, pointerEvents: 'none' });
  for (const [n, b] of Object.entries(boxes)) {
    const box = document.createElement('div');
    Object.assign(box.style, { position: 'absolute', left: `${b.x}%`, top: `${b.y}%`, width: `${b.w}%`, height: `${b.h}%`, outline: '3px solid #d9381e' });
    const num = document.createElement('b');
    num.textContent = n;
    Object.assign(num.style, { position: 'absolute', left: '-14px', top: '-14px', width: '26px', height: '26px', borderRadius: '50%', background: '#d9381e', color: '#fff', font: '700 14px/26px sans-serif', textAlign: 'center' });
    box.append(num);
    layer.append(box);
  }
  document.documentElement.append(layer);
}

// 원하는 화면이 안 나왔을 때 무엇이 떠 있는지. 개발 서버의 오류 창은 iframe이나 shadow DOM 안에 있어서 따로 읽는다.
function inspect() {
  const clean = (t, max) => (t ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const frame = document.querySelector('iframe#webpack-dev-server-client-overlay, iframe[src="about:blank"]');
  let overlay = '';
  try { overlay = frame?.contentDocument?.body?.innerText ?? ''; } catch { /* 다른 주소의 iframe */ }
  for (const tag of ['vite-error-overlay', 'nextjs-portal']) overlay ||= [...(document.querySelector(tag)?.shadowRoot?.querySelectorAll('pre, [role=dialog], .message') ?? [])].map((e) => e.innerText).join(' ');
  return { url: location.origin + location.pathname, title: document.title, status: performance.getEntriesByType('navigation')[0]?.responseStatus ?? 0, overlay: clean(overlay, 500), text: clean(document.body?.innerText, 200) };
}
async function troubles(page, errors) {
  const seen = await page.run(inspect);
  return { seen, list: [
    ...(seen.status >= 400 ? [`서버에서 ${seen.status} 오류가 발생했습니다`] : []),
    ...(seen.overlay ? [`화면에 표시된 오류: ${seen.overlay}`] : []),
    ...(!seen.text && !seen.overlay ? ['화면에 표시된 내용이 없습니다'] : []),
    ...[...new Set(errors)].slice(0, 3).map((e) => `실행 중 오류: ${e}`),
  ] };
}

async function runStep(page, step) {
  const [, kind, rest] = /^(click|fill|wait):(.+)$/s.exec(step) ?? [];
  if (!kind) throw new Error(`알 수 없는 동작입니다: ${step} (click:선택자 | fill:선택자 => 값 | wait:밀리초 또는 선택자)`);
  if (kind === 'wait' && /^\d+$/.test(rest)) return sleep(Math.min(Number(rest), 30000));
  let [selector, value] = kind === 'fill' ? rest.split(/ => (.*)/s) : [rest];
  if (kind === 'fill' && value === undefined) throw new Error(`fill은 "fill:선택자 => 값" 형식입니다: ${step}`);
  // 비밀번호가 명령과 대화 기록에 남지 않도록 환경변수에서 읽을 수 있다.
  const [, name] = /^env:([A-Za-z_]\w*)$/.exec(value ?? '') ?? [];
  if (name) {
    value = process.env[name];
    if (!value) throw new Error(`환경변수 ${name} 값이 비어 있습니다`);
  }
  // 화면이 넘어가는 중이면 앞서 심은 함수가 사라지므로 매번 다시 심는다.
  const ready = async () => { await page.run(installFinder); return page.run(exists, selector); };
  for (let i = 0; !(await ready().catch(() => false)); i++) {
    if (i >= 50) throw new Error(`10초 안에 요소가 나타나지 않았습니다: ${selector}`);
    await sleep(200);
  }
  if (kind !== 'wait') {
    await page.run(act, kind, selector, value);
    await sleep(400);
    await page.run(installFinder).catch(() => {});
  }
  return undefined;
}

async function capture(page, area) {
  const { data } = await page.send('Page.captureScreenshot', {
    format: 'png', captureBeyondViewport: true, clip: { x: area.x, y: area.y, width: area.w, height: area.h, scale: 1 },
  });
  return Buffer.from(data, 'base64');
}

// out 이미지 옆에 번호 위치(out.json)와, 확인용으로 번호를 그려 넣은 이미지(out.marked.png)를 함께 남긴다.
export async function takeShot({ url, out, marks = {}, boxes: given, steps = [], masks = [], clip, full, pad = 16, width = 1440, height = 900 }) {
  const port = given ? null : (await opened())?.port;
  if (!url && !port) throw new Error('--url 옵션이 필요합니다. 로그인된 브라우저의 현재 화면을 캡처하려면 먼저 browser 명령을 실행하세요');
  const browser = port ? null : await launch({ headless: true });
  let page;
  const errors = [];
  const base = out.replace(/\.\w+$/, '');
  try {
    page = await connect(port ?? browser.port);
    await page.send('Page.enable');
    page.on('Runtime.exceptionThrown', ({ exceptionDetails: d }) => errors.push((d.exception?.description ?? d.text).split('\n')[0].slice(0, 300)));
    await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: given ? 1 : 2, mobile: false });
    if (url) {
      await visit(page, url);
    }
    await page.run(installFinder);
    for (const step of steps) await runStep(page, step);
    const { list: warnings } = given ? { list: [] } : await troubles(page, errors);
    if (masks.length) await page.run(mask, masks);
    const { area, boxes, missing } = await page.run(measure, marks, clip ?? null, !!full, pad);
    Object.assign(boxes, given);
    if (!given) await writeFile(out, await capture(page, area));
    await writeFile(`${out}.json`, JSON.stringify(boxes, null, 2));
    await page.run(overlay, area, boxes);
    await writeFile(`${base}.marked.png`, await capture(page, area));
    await page.run(() => document.getElementById('__revix').remove());
    return { image: out, marked: `${base}.marked.png`, boxes, missing, ...(warnings.length && { warnings }), page: await page.run(() => ({ title: document.title, url: location.href })) };
  } catch (error) {
    const found = page && await troubles(page, errors).catch(() => null);
    if (!found) throw error;
    const failed = `${base}.failed.png`;
    const shot = await page.send('Page.captureScreenshot', { format: 'png' }).then(({ data }) => writeFile(failed, Buffer.from(data, 'base64'))).then(() => true, () => false);
    throw new Error([error.message, `  당시 열린 화면: ${found.seen.title || '(제목 없음)'} ${found.seen.url}`, ...found.list.map((t) => `  ${t}`),
      ...(!found.list.length && found.seen.text ? [`  화면에 표시된 내용: ${found.seen.text}`] : []), ...(shot ? [`  실패 시점 화면: ${failed}`] : [])].join('\n'), { cause: error });
  } finally {
    if (page && port) await page.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
    if (browser && page) await page.send('Browser.close').catch(() => {});
    page?.close();
    if (browser) await quit(browser);
  }
}
