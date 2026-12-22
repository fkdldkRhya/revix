import { api, h, icon, logo } from './dom.js';

function passwordField(label, props = {}) {
  const input = h('input', { type: 'password', required: true, maxlength: 200, ...props });
  const eye = h('button', { type: 'button', class: 'peek', 'aria-label': `${label} 보기`, 'aria-pressed': 'false', onclick: () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    eye.setAttribute('aria-pressed', String(show));
  } }, icon('eye'));
  return { input, field: h('label', { class: 'field' }, h('span', {}, label), h('span', { class: 'with-peek' }, input, eye)) };
}

function screen(app, title, lead, fields, action, submit) {
  const error = h('p', { class: 'error', role: 'alert' });
  const button = h('button', { class: 'primary large' }, action);
  app.className = 'auth';
  app.replaceChildren(
    h('div', { class: 'auth-side' }, logo(), h('div', {}, h('p', { class: 'auth-line' }, '무엇이, 왜 바뀌었는지', h('br'), '한 장으로 남깁니다.'), h('img', { src: '/login-art.svg?v=4', alt: '' }))),
    h('form', { onsubmit: async (event) => {
      event.preventDefault();
      error.textContent = '';
      button.disabled = true;
      try { await submit(); } catch (e) { error.textContent = e.message; } finally { button.disabled = false; }
    } }, h('div', {}, h('h1', {}, title), lead && h('p', { class: 'muted' }, lead)), fields, error, action && button));
  app.querySelector('input')?.focus();
}

export const loginId = (props = {}) => h('input', { required: true, maxlength: 64, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', ...props });

export function showLogin(app, done) {
  const id = loginId();
  const pw = passwordField('비밀번호', { autocomplete: 'current-password' });
  screen(app, '로그인', '', [h('label', { class: 'field' }, h('span', {}, '아이디'), id), pw.field,
    h('p', { class: 'muted small' }, '계정이 없거나 비밀번호를 잊으셨다면 관리자에게 문의하세요.')], '로그인', async () => {
    const { user } = await api('POST', '/login', { loginId: id.value, password: pw.input.value });
    if (user.mustChange) showNewPassword(app, done, pw.input.value); else done();
  });
}

const same = (a, b) => { if (a.value !== b.value) throw new Error('비밀번호가 일치하지 않습니다.'); };

export function showSetup(app, canSetup, done) {
  if (!canSetup) {
    screen(app, '초기 설정이 필요합니다', '아직 관리자 계정이 생성되지 않았습니다. 서버가 설치된 PC의 브라우저에서 아래 주소로 접속해 관리자 계정을 먼저 만들어 주세요.',
      [h('code', { class: 'block' }, `http://localhost:${location.port || 80}`)], '', () => {});
    return;
  }
  const name = h('input', { required: true, maxlength: 40, autocomplete: 'name' });
  const id = loginId();
  const pw = passwordField('비밀번호', { minlength: 8, autocomplete: 'new-password' });
  const again = passwordField('비밀번호 확인', { minlength: 8, autocomplete: 'new-password' });
  screen(app, '관리자 계정 생성', '최초 1회만 설정하면 됩니다. 이 계정으로 사용자를 추가하고 프로젝트 담당자를 지정할 수 있습니다.', [
    h('label', { class: 'field' }, h('span', {}, '이름'), name),
    h('label', { class: 'field' }, h('span', {}, '아이디'), id, h('small', {}, '영문, 숫자 및 . _ @ - 사용 가능')),
    pw.field, again.field, h('p', { class: 'muted small' }, '비밀번호는 8자 이상이어야 합니다.'),
  ], '계정 생성 후 시작', async () => {
    same(pw.input, again.input);
    await api('POST', '/setup', { name: name.value, loginId: id.value, password: pw.input.value });
    done();
  });
}

export function showNewPassword(app, done, current) {
  const old = passwordField('임시 비밀번호', { autocomplete: 'current-password' });
  const pw = passwordField('새 비밀번호', { minlength: 8, autocomplete: 'new-password' });
  const again = passwordField('새 비밀번호 확인', { minlength: 8, autocomplete: 'new-password' });
  screen(app, '비밀번호 변경', '임시 비밀번호는 최초 로그인 시 새 비밀번호로 변경해야 합니다.',
    [!current && old.field, pw.field, again.field, h('p', { class: 'muted small' }, '비밀번호는 8자 이상이어야 합니다.')], '변경 후 시작', async () => {
      same(pw.input, again.input);
      await api('POST', '/password', { current: current ?? old.input.value, next: pw.input.value });
      done();
    });
}

export { passwordField };
