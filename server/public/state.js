export const KINDS = { new: '신규', change: '변경', fix: '수정', remove: '삭제' };
export const STATUS = { match: '명세 일치', updated: '명세 반영', mismatch: '명세 불일치' };
// 명세서의 규칙을 묶는 이름. 스킬의 schema.mjs와 같다.
export const RULE_KINDS = { core: '이렇게 동작한다', block: '저장이 막히거나 경고가 나올 때', use: '화면에서 할 수 있는 일', access: '권한과 변경 이력' };
// 명세서와 다른 점을 어떻게 처리했는지
export const REVIEWS = { open: '확인 필요', spec: '명세서 수정', code: '코드 수정', accept: '현재 상태 유지' };
export const SOURCES = { developer: '개발자 답변', commit: '커밋 메시지', spec: '기능 명세서', request: '요청 문서' };

export const state = { user: null, folders: [], projects: [], users: [], recent: [], ai: { on: false, excluded: [] }, history: null, projectFilter: '', treeFilter: '' };

const DEFAULTS = { mode: 'feature', groupBy: 'folder', mine: false, closed: [], side: 256, tree: 340, sideHidden: false, cut: 0.5, shotHeight: null };
const saved = (() => { try { return JSON.parse(localStorage.getItem('revix')) ?? {}; } catch { return {}; } })();
export const prefs = { ...DEFAULTS, ...saved };
export function setPref(name, value) {
  prefs[name] = value;
  try { localStorage.setItem('revix', JSON.stringify(prefs)); } catch { /* 저장이 막힌 브라우저에서는 이번 화면에서만 유지된다 */ }
}
export const defaultOf = (name) => DEFAULTS[name];

export const isClosed = (key) => prefs.closed.includes(key);
export const setClosed = (keys, closed) => {
  const rest = prefs.closed.filter((k) => !keys.includes(k));
  setPref('closed', closed ? [...rest, ...keys] : rest);
};

// 화면 조각끼리 서로를 직접 부르지 않도록 app.js가 채워 넣는다: reload(목록 새로 받기), layout(칸 다시 배치), redraw(문서만 다시 그리기), signOut
export const hooks = {};

export const go = (hash) => { location.hash = hash; };
const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
export function route() {
  const [, p, id, kind, value] = location.hash.split('/');
  if (p === 'p' && Number(id)) return { projectId: Number(id), kind, value: value && decode(value) };
  return p ? { page: p, value: id && decode(id) } : {};
}
export const projectOf = (id) => state.projects.find((p) => p.id === id);
export const canEdit = (project) => state.user.role === 'admin' || project.memberIds.includes(state.user.id);
export const memberNames = (project) => state.users.filter((u) => project.memberIds.includes(u.id)).map((u) => u.name).join(', ');
