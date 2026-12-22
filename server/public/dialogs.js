import { api, attempt, confirmDialog, copy, h, openDialog, toast } from './dom.js';
import { loginId, passwordField } from './auth.js';
import { go, hooks, state } from './state.js';

export const field = (label, control, hint) => h('label', { class: 'field' }, h('span', {}, label), control, hint && h('small', {}, hint));
export const footer = (label, ...extra) => h('footer', {}, extra, h('button', { class: 'primary' }, label));

export function formDialog(title, content, save, options) {
  const dialog = openDialog(title, h('form', { onsubmit: attempt(async (event) => {
    event.preventDefault();
    if (await save() !== false) dialog.close();
  }) }, content), options);
  dialog.querySelector('form input, form textarea')?.focus();
  return dialog;
}

function folderSelect(selected, exclude) {
  const byId = new Map(state.folders.map((f) => [f.id, f]));
  const path = (f) => (f.parentId ? [...path(byId.get(f.parentId)), f] : [f]);
  const options = state.folders.map((f) => ({ id: f.id, chain: path(f) })).filter((o) => !o.chain.some((f) => f.id === exclude))
    .map((o) => ({ id: o.id, label: o.chain.map((f) => f.name).join(' / ') })).sort((a, b) => a.label.localeCompare(b.label, 'ko'));
  const select = h('select', {}, h('option', { value: '' }, '폴더 없음'), options.map((o) => h('option', { value: String(o.id) }, o.label)));
  select.value = selected ? String(selected) : '';
  return { select, value: () => (select.value ? Number(select.value) : null) };
}

export function folderDialog(folder, parentId = folder?.parentId ?? null) {
  const name = h('input', { value: folder?.name ?? '', required: true, maxlength: 60 });
  const parent = folderSelect(parentId, folder?.id);
  formDialog(folder ? '폴더 수정' : '폴더 만들기', [field('이름', name), field('상위 폴더', parent.select), footer('저장')], async () => {
    const body = { name: name.value, parentId: parent.value() };
    await (folder ? api('PATCH', `/folders/${folder.id}`, body) : api('POST', '/folders', body));
    await hooks.reload();
  });
}

export function newProjectDialog(folderId) {
  const name = h('input', { required: true, maxlength: 100 });
  const description = h('textarea', { rows: 2, maxlength: 1000 });
  const folder = folderSelect(folderId);
  const remote = h('input', { class: 'mono', placeholder: 'https://… 또는 git@…', maxlength: 500 });
  formDialog('프로젝트 만들기', [field('이름', name), field('설명', description), field('폴더', folder.select),
    field('Git 저장소 주소', remote, '등록해 두면 개발자가 /revix를 실행할 때 프로젝트가 자동으로 연결됩니다.'), footer('만들기')], async () => {
    const { id } = await api('POST', '/projects', { name: name.value, description: description.value, folderId: folder.value(), remote: remote.value });
    await hooks.reload();
    go(`#/p/${id}`);
  });
}

export function projectDialog(project) {
  const isAdmin = state.user.role === 'admin';
  const name = h('input', { value: project.name, required: true, maxlength: 100 });
  const description = h('textarea', { value: project.description, rows: 2, maxlength: 1000 });
  const folder = folderSelect(project.folderId);
  const remotes = h('textarea', { value: project.remotes.join('\n'), rows: 3, class: 'mono' });
  const members = state.users.filter((u) => u.active || project.memberIds.includes(u.id)).map((u) => {
    const box = h('input', { type: 'checkbox', disabled: !isAdmin });
    box.checked = project.memberIds.includes(u.id);
    return { id: u.id, box, row: h('label', {}, box, u.name) };
  });
  const archived = h('input', { type: 'checkbox' });
  archived.checked = project.archived;
  formDialog('프로젝트 설정', [field('이름', name), field('설명', description), field('폴더', folder.select),
    field('Git 저장소 주소', remotes, '한 줄에 하나씩 입력하세요. 프론트엔드와 백엔드가 분리되어 있으면 모두 입력합니다.'),
    h('fieldset', {}, h('legend', {}, '담당자'), h('div', { class: 'checks' }, members.map((m) => m.row)), !isAdmin && h('small', {}, '담당자는 관리자만 변경할 수 있습니다.')),
    isAdmin && h('label', { class: 'inline' }, archived, '프로젝트 보관 (목록에서 숨김)'), footer('저장')], async () => {
    await api('PATCH', `/projects/${project.id}`, {
      name: name.value, description: description.value, folderId: folder.value(), remotes: remotes.value.split('\n'),
      ...(isAdmin && { memberIds: members.filter((m) => m.box.checked).map((m) => m.id), archived: archived.checked }),
    });
    await hooks.reload();
    toast('프로젝트 설정을 저장했습니다.');
  });
}

export function passwordDialog() {
  const old = passwordField('현재 비밀번호', { autocomplete: 'current-password' });
  const next = passwordField('새 비밀번호', { minlength: 8, autocomplete: 'new-password' });
  const again = passwordField('새 비밀번호 확인', { minlength: 8, autocomplete: 'new-password' });
  formDialog('비밀번호 변경', [old.field, next.field, again.field, h('small', {}, '비밀번호를 변경하면 다른 브라우저와 Claude 스킬에서 다시 로그인해야 합니다.'), footer('변경')], async () => {
    if (next.input.value !== again.input.value) throw new Error('새 비밀번호가 일치하지 않습니다.');
    await api('POST', '/password', { current: old.input.value, next: next.input.value });
    toast('비밀번호를 변경했습니다.');
  }, { size: 'small' });
}

const randomPassword = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('');

// 첫 비밀번호는 관리자가 직접 정하거나 자동으로 채운 값을 쓴다. 본인이 첫 로그인 때 바꾼다.
function firstPassword() {
  const input = h('input', { required: true, minlength: 8, maxlength: 200, autocomplete: 'off', value: randomPassword() });
  return { input, field: field('임시 비밀번호', input, '사용자에게 전달해 주세요. 최초 로그인 시 새 비밀번호로 변경해야 합니다.') };
}
const handOver = (name, id, password) => {
  const text = `revix 주소: ${location.origin}\n아이디: ${id}\n임시 비밀번호: ${password}`;
  openDialog(`${name}님 계정 안내`, h('div', { class: 'body' }, h('pre', { class: 'block' }, text),
    h('footer', {}, h('button', { type: 'button', class: 'primary', onclick: () => copy(text, '복사했습니다.') }, '복사'))), { size: 'small' });
};

const owned = (userId) => state.projects.filter((p) => p.memberIds.includes(userId));

function handoverDialog(from) {
  const to = h('select', { required: true }, h('option', { value: '' }, '담당자 선택'), state.users.filter((u) => u.active && u.id !== from.id).map((u) => h('option', { value: String(u.id) }, u.name)));
  const rows = owned(from.id).map((p) => { const box = h('input', { type: 'checkbox' }); box.checked = true; return { id: p.id, box, row: h('label', {}, box, p.archived ? `${p.name} (보관)` : p.name) }; });
  formDialog(`${from.name}님 프로젝트 인수인계`, [field('새 담당자', to), h('fieldset', {}, h('legend', {}, '인수인계할 프로젝트'), h('div', { class: 'checks' }, rows.map((r) => r.row))),
    h('small', {}, '함께 담당하는 다른 사용자는 유지됩니다. 담당 기간은 프로젝트 화면에 기록됩니다.'), footer('인수인계')], async () => {
    const { count } = await api('POST', '/handover', { fromId: from.id, toId: Number(to.value), projectIds: rows.filter((r) => r.box.checked).map((r) => r.id) });
    await hooks.reload();
    toast(`프로젝트 ${count}건을 인수인계했습니다.`);
  });
}

export function usersDialog() {
  const body = h('tbody');
  const refresh = attempt(async () => {
    const { users } = await api('GET', '/users');
    body.replaceChildren(...users.map((u) => {
      const self = u.id === state.user.id;
      const patch = (change) => attempt(async () => { await api('PATCH', `/users/${u.id}`, change); await refresh(); await hooks.reload(); });
      return h('tr', { class: u.active ? '' : 'off' },
        h('td', {}, h('strong', {}, u.name), h('small', {}, u.loginId)), h('td', {}, u.role === 'admin' ? '관리자' : '직원'),
        h('td', {}, !u.active ? '사용 중지' : !u.hasPassword ? '비밀번호 없음' : u.mustChange ? '최초 로그인 전' : '사용 중'),
        h('td', {}, h('div', { class: 'actions' }, self ? h('small', {}, '본인') : [
          h('button', { type: 'button', onclick: () => {
            const pw = firstPassword();
            formDialog(`${u.name}님 비밀번호 초기화`, [pw.field, footer('초기화')], async () => {
              await api('POST', `/users/${u.id}/password`, { password: pw.input.value });
              await refresh();
              handOver(u.name, u.loginId, pw.input.value);
            }, { size: 'small' });
          } }, '비밀번호 초기화'),
          state.projects.some((p) => p.memberIds.includes(u.id)) && h('button', { type: 'button', onclick: () => handoverDialog(u) }, '인수인계'),
          h('button', { type: 'button', onclick: patch({ role: u.role === 'admin' ? 'member' : 'admin' }) }, u.role === 'admin' ? '관리자 해제' : '관리자 지정'),
          h('button', { type: 'button', onclick: async () => {
            if (u.active && !await confirmDialog('사용 중지', `${u.name}님의 계정이 즉시 로그아웃되며 다시 로그인할 수 없게 됩니다. 기존에 등록한 이력은 그대로 유지됩니다.${owned(u.id).length ? ` 담당 중인 프로젝트 ${owned(u.id).length}건은 먼저 인수인계해 주세요.` : ''}`, '사용 중지')) return;
            await patch({ active: !u.active })();
          } }, u.active ? '사용 중지' : '사용 재개')])));
    }));
  });
  const add = () => {
    const name = h('input', { required: true, maxlength: 40 });
    const id = loginId({ autocomplete: 'off' });
    const pw = firstPassword();
    const admin = h('input', { type: 'checkbox' });
    formDialog('사용자 추가', [field('이름', name), field('아이디', id, '영문, 숫자 및 . _ @ - 사용 가능'), pw.field, h('label', { class: 'inline' }, admin, '관리자 권한 부여'), footer('추가')], async () => {
      const { user } = await api('POST', '/users', { name: name.value, loginId: id.value, password: pw.input.value, role: admin.checked ? 'admin' : 'member' });
      await refresh();
      await hooks.reload();
      handOver(user.name, user.loginId, pw.input.value);
    }, { size: 'small' });
  };
  openDialog('사용자 관리', h('div', { class: 'body' },
    h('div', { class: 'split' }, h('p', { class: 'muted' }, '직원별로 계정을 생성하고 권한을 관리합니다.'), h('button', { type: 'button', class: 'primary', onclick: add }, '사용자 추가')),
    h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['이름', '권한', '상태', ''].map((t) => h('th', {}, t)))), body))), { size: 'wide' });
  refresh();
}

export function installDialog() {
  const command = (label, text) => h('div', { class: 'command' }, h('strong', {}, label), h('code', { class: 'block' }, text),
    h('button', { type: 'button', onclick: () => copy(text, '설치 명령을 복사했습니다.') }, '복사'));
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  openDialog('개발자 PC 스킬 설치', h('div', { class: 'body' },
    h('p', {}, '터미널에 붙여 넣고 실행한 뒤, 본인 아이디와 비밀번호로 로그인하세요. Node.js 22 이상이 필요합니다.'),
    local && h('p', { class: 'notice' }, '현재 이 PC에서만 접속할 수 있는 주소로 열려 있습니다. 다른 PC에 설치하려면 사내망 주소로 접속한 뒤 명령을 복사하세요.'),
    command('macOS / Linux', `curl -fsSL ${location.origin}/install.sh | sh`),
    command('Windows PowerShell', `irm ${location.origin}/install.ps1 | iex`),
    h('p', {}, '설치가 완료되면 프로젝트 폴더에서 Claude Code를 열고 ', h('code', {}, '/revix'), '를 입력하세요.')), { size: 'wide' });
}
