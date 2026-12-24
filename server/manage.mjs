import { exampleText, KINDS, namesText, ruleLines, SPEC_STATUS, specTexts } from '../skill/revix/scripts/schema.mjs';
import { now } from './db.mjs';
import { HttpError, optionalText, requireText } from './store.mjs';
import { buildXlsx } from './xlsx.mjs';

export const REVIEWS = { open: '확인 필요', spec: '명세서 수정', code: '코드 수정', accept: '현재 상태 유지' };
const FIELDS = { group: '대분류', name: '이름', description: '기능 설명', screen: '화면 위치' };

const like = (word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

function readDay(value, label) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') ? new Date(`${value}T00:00:00`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.getDate() !== Number(value.slice(8))) throw new HttpError(400, `${label} 날짜가 올바르지 않습니다`);
  return date;
}
const localDay = (iso) => { const d = new Date(iso); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };

// 관리 기능: 명세 차이 처리, 인수인계, 검색, 명세서 비교, 확인과 댓글, 보고서, 활동 기록
export function createManage(db, { project, writableProject, isMember, log, setMembers }) {
  function changeRow(id) {
    const row = db.get('SELECT id, project_id AS projectId, title, mismatches FROM changes WHERE id = ?', id);
    if (!row) throw new HttpError(404, '이력을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다');
    return row;
  }

  function reportRow(id) {
    const row = db.get('SELECT r.*, u.name AS author FROM reports r JOIN users u ON u.id = r.author_id WHERE r.id = ?', id);
    if (!row) throw new HttpError(404, '보고서를 찾을 수 없습니다');
    return row;
  }
  const canEditReport = (user, row) => user.role === 'admin' || row.author_id === user.id;
  function editableReport(user, id) {
    const row = reportRow(id);
    if (!canEditReport(user, row)) throw new HttpError(403, '작성자와 관리자만 수정할 수 있습니다');
    return row;
  }
  const publicReport = (user, row) => ({
    id: row.id, title: row.title, from: row.from_day, to: row.to_day, audience: row.audience, summary: row.summary, final: !!row.final,
    author: row.author, createdAt: row.created_at, updatedAt: row.updated_at, projects: JSON.parse(row.projects),
    excluded: JSON.parse(row.excluded), changes: JSON.parse(row.changes), canEdit: canEditReport(user, row),
  });

  function collectChanges(projectIds, from, until, audience) {
    const inside = audience === 'internal';
    return projectIds.flatMap((id) => db.all(`SELECT c.*, p.name AS project, v.name AS version, f.grp, f.name AS feature, u.name AS author
        FROM changes c JOIN projects p ON p.id = c.project_id JOIN versions v ON v.id = c.version_id JOIN features f ON f.id = c.feature_id
        JOIN submissions s ON s.id = c.submission_id JOIN users u ON u.id = s.author_id
        WHERE c.project_id = ? AND c.created_at >= ? AND c.created_at < ? ORDER BY c.id`, id, from, until))
      .map((c) => ({
        id: c.id, projectId: c.project_id, project: c.project, version: c.version, group: c.grp, feature: c.feature, title: c.title, kind: c.kind, createdAt: c.created_at,
        before: { image: c.before_image, note: c.before_note }, after: { image: c.after_image, note: c.after_note },
        // 고객에게 나가는 보고서에는 개발 메모, 작성자, 명세서와 다른 점을 처음부터 담지 않는다.
        ...(inside && { author: c.author }),
        items: JSON.parse(c.items).map(({ title, why, what, effect, before, after, specStatus, specNote }) => ({
          title, why, what, effect, before, after, ...(inside && { specStatus, specNote }) })),
      }));
  }

  return {
    /* ---------- 명세와 다름 처리 ---------- */
    mismatches: () => ({
      changes: db.all(`SELECT c.id, c.title, c.kind, c.mismatches, c.items, c.created_at AS createdAt, c.project_id AS projectId, p.name AS project,
          f.name AS feature, u.name AS author, COALESCE(r.status, 'open') AS review, r.note, r.updated_at AS reviewedAt, ru.name AS reviewer
        FROM changes c JOIN projects p ON p.id = c.project_id JOIN features f ON f.id = c.feature_id
        JOIN submissions s ON s.id = c.submission_id JOIN users u ON u.id = s.author_id
        LEFT JOIN mismatch_reviews r ON r.change_id = c.id LEFT JOIN users ru ON ru.id = r.user_id
        WHERE c.mismatches > 0 AND p.archived = 0 ORDER BY c.id DESC LIMIT 1000`)
        .map(({ items, ...c }) => ({ ...c, differences: JSON.parse(items).filter((i) => i.specStatus === 'mismatch').map((i) => i.specNote) })),
    }),

    review(user, id, body) {
      const change = changeRow(id);
      writableProject(user, change.projectId);
      if (!change.mismatches) throw new HttpError(400, '명세 불일치 항목이 없는 이력입니다');
      if (!Object.hasOwn(REVIEWS, body.status)) throw new HttpError(400, '처리 방법을 선택하세요');
      const note = body.status === 'accept' ? requireText(body.note, '현재 상태 유지 사유', 500) : optionalText(body.note, '메모', 500);
      return db.transaction(() => {
        db.run(`INSERT INTO mismatch_reviews (change_id, status, note, user_id, updated_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (change_id) DO UPDATE SET status = excluded.status, note = excluded.note, user_id = excluded.user_id, updated_at = excluded.updated_at`,
        id, body.status, note, user.id, now());
        log(user, '명세 불일치 처리', `${change.title}: ${REVIEWS[body.status]}${note && ` (${note})`}`, change.projectId);
        return { ok: true };
      });
    },

    /* ---------- 확인과 댓글 ---------- */
    feedback(user, id) {
      const change = changeRow(id);
      const review = db.get(`SELECT r.status, r.note, r.updated_at AS updatedAt, u.name AS reviewer FROM mismatch_reviews r JOIN users u ON u.id = r.user_id WHERE r.change_id = ?`, id);
      return {
        mismatches: change.mismatches, review: review ?? { status: 'open', note: '' }, canReview: isMember(user, change.projectId),
        checks: db.all('SELECT u.id, u.name, k.created_at AS createdAt FROM change_checks k JOIN users u ON u.id = k.user_id WHERE k.change_id = ? ORDER BY k.created_at', id),
        comments: db.all('SELECT m.id, m.body, m.created_at AS createdAt, m.user_id AS userId, u.name AS author FROM comments m JOIN users u ON u.id = m.user_id WHERE m.change_id = ? ORDER BY m.id', id)
          .map(({ userId, ...m }) => ({ ...m, canDelete: user.role === 'admin' || userId === user.id })),
      };
    },
    check(user, id, on) {
      changeRow(id);
      if (on) db.run('INSERT OR IGNORE INTO change_checks (change_id, user_id, created_at) VALUES (?, ?, ?)', id, user.id, now());
      else db.run('DELETE FROM change_checks WHERE change_id = ? AND user_id = ?', id, user.id);
      return { ok: true };
    },
    comment(user, id, body) {
      changeRow(id);
      const text = requireText(body.body, '댓글', 2000);
      return { id: Number(db.run('INSERT INTO comments (change_id, user_id, body, created_at) VALUES (?, ?, ?, ?)', id, user.id, text, now()).lastInsertRowid) };
    },
    deleteComment(user, id) {
      const row = db.get('SELECT m.user_id, c.title, c.project_id FROM comments m JOIN changes c ON c.id = m.change_id WHERE m.id = ?', id);
      if (!row) throw new HttpError(404, '댓글을 찾을 수 없습니다');
      if (user.role !== 'admin' && row.user_id !== user.id) throw new HttpError(403, '본인이 작성한 댓글만 삭제할 수 있습니다');
      return db.transaction(() => {
        db.run('DELETE FROM comments WHERE id = ?', id);
        log(user, '댓글 삭제', row.title, row.project_id);
        return { ok: true };
      });
    },

    /* ---------- 담당자 ---------- */
    memberLog(id) {
      project(id);
      return { members: db.all(`SELECT u.name, m.started_at AS startedAt, m.ended_at AS endedAt FROM member_log m JOIN users u ON u.id = m.user_id
        WHERE m.project_id = ? ORDER BY m.ended_at IS NOT NULL, m.id DESC`, id) };
    },
    handover(user, body) {
      const person = (id) => {
        const row = Number.isInteger(id) && db.get('SELECT id, name, active FROM users WHERE id = ?', id);
        if (!row) throw new HttpError(400, '사용자를 선택하세요');
        return row;
      };
      const from = person(body.fromId);
      const to = person(body.toId);
      if (from.id === to.id) throw new HttpError(400, '현재 담당자가 아닌 다른 사용자를 선택하세요');
      if (!to.active) throw new HttpError(400, `${to.name}님은 사용이 중지된 계정입니다`);
      if (!Array.isArray(body.projectIds) || !body.projectIds.length || body.projectIds.length > 5000) throw new HttpError(400, '인수인계할 프로젝트를 선택하세요');
      return db.transaction(() => {
        const ids = [...new Set(body.projectIds)];
        for (const id of ids) {
          if (!Number.isInteger(id)) throw new HttpError(400, '프로젝트 목록이 올바르지 않습니다');
          project(id);
          const now0 = db.all('SELECT user_id AS id FROM project_members WHERE project_id = ?', id).map((m) => m.id);
          if (!now0.includes(from.id)) throw new HttpError(409, `${from.name}님이 담당하지 않는 프로젝트가 있습니다. 새로고침 후 다시 시도하세요`);
          setMembers(user, id, [...now0.filter((m) => m !== from.id), to.id], '인수인계');
        }
        return { count: ids.length };
      });
    },

    /* ---------- 전체 검색 ---------- */
    search(text) {
      const words = [...new Set(text.trim().toLowerCase().split(/[\s"\\]+/).filter(Boolean))].slice(0, 8);
      if (!words.length || text.length > 200) return { changes: [], features: [], more: false };
      const all = (hay) => { const lower = hay.toLowerCase(); return words.every((w) => lower.includes(w)); };
      const rows = db.all(`SELECT c.id, c.title, c.kind, c.mismatches, c.items, c.before_note, c.after_note, c.created_at AS createdAt, c.project_id AS projectId,
          (SELECT status FROM mismatch_reviews r WHERE r.change_id = c.id) AS review,
          p.name AS project, p.archived, f.name AS feature, f.grp, v.name AS version, u.name AS author
        FROM changes c JOIN projects p ON p.id = c.project_id JOIN features f ON f.id = c.feature_id JOIN versions v ON v.id = c.version_id
        JOIN submissions s ON s.id = c.submission_id JOIN users u ON u.id = s.author_id
        WHERE ${words.map(() => `(c.title || ' ' || c.items || ' ' || c.before_note || ' ' || c.after_note || ' ' || p.name || ' ' || f.grp || ' ' || f.name || ' ' || v.name || ' ' || u.name) LIKE ? ESCAPE '\\'`).join(' AND ')}
        ORDER BY c.id DESC`, ...words.map((w) => like(w)));
      const changes = [];
      for (const { items, before_note: beforeNote, after_note: afterNote, grp, archived, ...c } of rows) {
        // items는 JSON이라 칸 이름까지 걸린다. 실제 글에 있는지 다시 본다.
        const texts = [...JSON.parse(items).flatMap((i) => [i.why, i.what, i.effect, i.title, i.specNote, i.devNote]), beforeNote, afterNote].filter(Boolean);
        if (!all([c.title, c.project, grp, c.feature, c.version, c.author, ...texts].join(' '))) continue;
        const excerpt = texts.find((t) => words.some((w) => t.toLowerCase().includes(w))) ?? texts[0] ?? '';
        changes.push({ ...c, archived: !!archived, excerpt: excerpt.slice(0, 200) });
        if (changes.length > 100) break;
      }
      const features = db.all(`SELECT f.code, f.grp AS "group", f.name, f.description, f.rules, f.guide, f.screen, f.project_id AS projectId, p.name AS project
        FROM features f JOIN projects p ON p.id = f.project_id WHERE f.removed = 0 ORDER BY p.name, f.code`)
        .filter((f) => all([f.group, f.name, f.description, f.screen, f.project, ...specTexts({ rules: JSON.parse(f.rules), ...JSON.parse(f.guide) })].join(' '))).slice(0, 50)
        .map(({ rules, guide, ...f }) => f);
      return { changes: changes.slice(0, 100), more: changes.length > 100, features };
    },

    /* ---------- 명세서 판 비교 ---------- */
    revisions(id) {
      project(id);
      return { revisions: db.all(`SELECT r.rev, r.note, r.created_at AS createdAt, u.name AS author FROM spec_revisions r JOIN users u ON u.id = r.author_id
        WHERE r.project_id = ? ORDER BY r.rev DESC`, id) };
    },
    specDiff(id, from, to) {
      const read = (rev) => {
        const row = db.get('SELECT features FROM spec_revisions WHERE project_id = ? AND rev = ?', id, rev);
        if (!row) throw new HttpError(404, '해당 명세서 판을 찾을 수 없습니다');
        return new Map(JSON.parse(row.features).map((f) => [f.code, f]));
      };
      project(id);
      const [old, next] = [read(from), read(to)];
      const changed = [];
      for (const [code, f] of next) {
        const was = old.get(code);
        if (!was) continue;
        const fields = Object.entries(FIELDS).filter(([key]) => was[key] !== f[key]).map(([key, label]) => ({ label, before: was[key], after: f[key] }));
        for (const [label, text] of [['예시', (x) => exampleText(x.example)], ['화면에 적힌 이름', (x) => namesText(x.names)]]) {
          if (text(was) !== text(f)) fields.push({ label, before: text(was), after: text(f) });
        }
        const [before, after] = [ruleLines(was), ruleLines(f)];
        const rulesAdded = after.filter((r) => !before.includes(r));
        const rulesRemoved = before.filter((r) => !after.includes(r));
        if (fields.length || rulesAdded.length || rulesRemoved.length) changed.push({ code, name: f.name, group: f.group, fields, rulesAdded, rulesRemoved });
      }
      const whole = (f) => ({ ...f, rules: specTexts(f) });
      return { from, to, added: [...next.values()].filter((f) => !old.has(f.code)).map(whole), removed: [...old.values()].filter((f) => !next.has(f.code)).map(whole), changed };
    },

    /* ---------- 보고서 ---------- */
    reports: () => ({ reports: db.all(`SELECT r.id, r.title, r.from_day AS "from", r.to_day AS "to", r.audience, r.final, r.projects, r.updated_at AS updatedAt, u.name AS author
      FROM reports r JOIN users u ON u.id = r.author_id ORDER BY r.id DESC LIMIT 500`).map((r) => ({ ...r, final: !!r.final, projects: JSON.parse(r.projects) })) }),
    report: (user, id) => publicReport(user, reportRow(id)),
    createReport(user, body) {
      const title = requireText(body.title, '제목', 120);
      const audience = body.audience === 'internal' ? 'internal' : 'customer';
      const from = readDay(body.from, '시작');
      const until = readDay(body.to, '종료');
      if (until < from) throw new HttpError(400, '종료일이 시작일보다 빠릅니다');
      until.setDate(until.getDate() + 1);
      if (!Array.isArray(body.projectIds) || !body.projectIds.length || body.projectIds.length > 200) throw new HttpError(400, '프로젝트를 1개 이상 선택하세요');
      const projects = [...new Set(body.projectIds)].map((id) => {
        if (!Number.isInteger(id)) throw new HttpError(400, '프로젝트 목록이 올바르지 않습니다');
        return { id, name: writableProject(user, id).name };
      });
      const changes = collectChanges(projects.map((p) => p.id), from.toISOString(), until.toISOString(), audience);
      if (!changes.length) throw new HttpError(400, '선택한 기간에 등록된 이력이 없습니다');
      return db.transaction(() => {
        const at = now();
        const id = Number(db.run(`INSERT INTO reports (title, from_day, to_day, audience, projects, changes, author_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          title, body.from, body.to, audience, JSON.stringify(projects), JSON.stringify(changes), user.id, at, at).lastInsertRowid);
        log(user, '보고서 생성', title);
        return { id };
      });
    },
    updateReport(user, id, body) {
      const row = editableReport(user, id);
      return db.transaction(() => {
        if (body.final === false && row.final) {
          db.run('UPDATE reports SET final = 0, updated_at = ? WHERE id = ?', now(), id);
          log(user, '보고서 확정 취소', row.title);
          return { ok: true };
        }
        if (row.final) throw new HttpError(409, '확정된 보고서입니다. 확정을 취소한 후 수정하세요');
        const title = body.title === undefined ? row.title : requireText(body.title, '제목', 120);
        const summary = body.summary === undefined ? row.summary : optionalText(body.summary, '요약', 5000);
        const ids = new Set(JSON.parse(row.changes).map((c) => c.id));
        if (body.excluded !== undefined && !(Array.isArray(body.excluded) && body.excluded.every((x) => ids.has(x)))) throw new HttpError(400, '제외할 이력 정보가 올바르지 않습니다');
        const excluded = [...new Set(body.excluded ?? JSON.parse(row.excluded))];
        if (body.final === true && excluded.length === ids.size) throw new HttpError(400, '보고서에 포함할 이력을 1건 이상 선택하세요');
        db.run('UPDATE reports SET title = ?, summary = ?, excluded = ?, final = ?, updated_at = ? WHERE id = ?', title, summary, JSON.stringify(excluded), body.final === true ? 1 : 0, now(), id);
        if (body.final === true) log(user, '보고서 확정', title);
        return { ok: true };
      });
    },
    deleteReport(user, id) {
      const row = editableReport(user, id);
      return db.transaction(() => {
        db.run('DELETE FROM reports WHERE id = ?', id);
        log(user, '보고서 삭제', row.title);
        return { ok: true };
      });
    },
    reportFile(user, id) {
      const r = publicReport(user, reportRow(id));
      if (!r.final) throw new HttpError(409, '확정된 보고서만 내보낼 수 있습니다');
      const changes = r.changes.filter((c) => !r.excluded.includes(c.id));
      const inside = r.audience === 'internal';
      const count = (kind) => changes.filter((c) => c.kind === kind).length;
      return {
        name: `${r.title}.xlsx`,
        data: buildXlsx([
          { name: '요약', widths: [16, 80], rows: [['제목', r.title], ['기간', `${r.from} ~ ${r.to}`], ['프로젝트', r.projects.map((p) => p.name).join(', ')],
            ['전체', changes.length], ...Object.entries(KINDS).map(([kind, label]) => [label, count(kind)]), ['요약', r.summary]] },
          { name: '변경 내역', header: true, widths: [18, 12, 12, 8, 14, 18, 32, 6, 24, 48, 40, 40, ...(inside ? [14, 32, 12] : [])], rows: [
            ['프로젝트', '버전', '등록일', '유형', '대분류', '기능', '제목', '번호', '항목', '변경 사유', '변경 내용', '개선 효과', ...(inside ? ['명세 대조', '명세 비교 내용', '작성자'] : [])],
            ...changes.flatMap((c) => c.items.map((i, n) => [c.project, c.version, localDay(c.createdAt), KINDS[c.kind], c.group, c.feature, c.title, n + 1, i.title, i.why, i.what, i.effect,
              ...(inside ? [SPEC_STATUS[i.specStatus], i.specNote, c.author] : [])]))] },
        ]),
      };
    },

    /* ---------- 활동 기록 ---------- */
    activity: (before) => ({
      entries: db.all(`SELECT a.id, a.action, a.detail, a.created_at AS createdAt, u.name AS user, a.project_id AS projectId, p.name AS project
        FROM activity a JOIN users u ON u.id = a.user_id LEFT JOIN projects p ON p.id = a.project_id
        WHERE a.id < ? ORDER BY a.id DESC LIMIT 100`, before),
    }),
  };
}
