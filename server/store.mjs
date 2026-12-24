import { createHash } from 'node:crypto';
import { normalizeRemote, splitRules, validateLinks, validateSpecPatch, validateSubmission } from '../skill/revix/scripts/schema.mjs';
import { hashPassword } from './auth.mjs';
import { needsSetup, now } from './db.mjs';
import { HttpError } from './error.mjs';
import { createStats } from './stats.mjs';

export { HttpError };

export const requireText = (value, label, max) => {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${label}을(를) 입력하세요`);
  if (value.trim().length > max) throw new HttpError(400, `${label}은(는) 최대 ${max}자까지 입력할 수 있습니다`);
  return value.trim();
};

export const optionalText = (value, label, max) => (value === undefined || value === '' ? '' : requireText(value, label, max));

const unique = (label, fn) => {
  try {
    return fn();
  } catch (error) {
    if (/UNIQUE constraint failed/.test(error.message)) throw new HttpError(409, `같은 ${label}이(가) 이미 있습니다`);
    throw error;
  }
};

const readLoginId = (value) => {
  const id = requireText(value, '아이디', 64).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._@-]+$/.test(id)) throw new HttpError(400, '아이디는 영문, 숫자, . _ @ - 만 사용하여 2자 이상 입력하세요');
  return id;
};

export const checkPassword = (value, loginId) => {
  if (typeof value !== 'string' || value.length < 8) throw new HttpError(400, '비밀번호는 8자 이상이어야 합니다');
  if (value.length > 200) throw new HttpError(400, '비밀번호는 200자 이하로 입력하세요');
  if (value.toLowerCase() === loginId) throw new HttpError(400, '비밀번호는 아이디와 다르게 설정하세요');
  return value;
};

const publicUser = (row) => ({ id: row.id, loginId: row.login_id, name: row.name, role: row.role, active: !!row.active, mustChange: !!row.must_change, hasPassword: !!row.password_hash });

export function createStore(db) {
  const isMember = (user, projectId) => user.role === 'admin'
    || !!db.get('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?', projectId, user.id);

  function project(id) {
    const row = db.get('SELECT id, name, description, folder_id AS folderId, archived FROM projects WHERE id = ?', id);
    if (!row) throw new HttpError(404, '프로젝트를 찾을 수 없습니다');
    return row;
  }

  function writableProject(user, id) {
    const row = project(id);
    if (!isMember(user, id)) {
      throw new HttpError(403, `${row.name} 프로젝트의 담당자가 아닙니다. 관리자에게 담당자 지정을 요청하세요`);
    }
    return row;
  }

  const log = (user, action, detail, projectId = null) => db.run(
    'INSERT INTO activity (user_id, action, detail, project_id, created_at) VALUES (?, ?, ?, ?, ?)', user.id, action, detail, projectId, now());

  // 트랜잭션 안에서만 부른다. 누가 언제까지 담당했는지 남도록 담당자는 항상 여기를 거쳐 바꾼다.
  function setMembers(actor, projectId, ids, action = '담당자 변경') {
    const next = new Set(ids);
    const names = new Map();
    for (const id of next) {
      const row = Number.isInteger(id) && db.get('SELECT name FROM users WHERE id = ?', id);
      if (!row) throw new HttpError(400, '존재하지 않는 사용자입니다');
      names.set(id, row.name);
    }
    const current = db.all('SELECT m.user_id AS id, u.name FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = ?', projectId);
    const added = [...next].filter((id) => !current.some((m) => m.id === id));
    const removed = current.filter((m) => !next.has(m.id));
    if (!added.length && !removed.length) return;
    const at = now();
    for (const { id } of removed) {
      db.run('DELETE FROM project_members WHERE project_id = ? AND user_id = ?', projectId, id);
      db.run('UPDATE member_log SET ended_at = ? WHERE project_id = ? AND user_id = ? AND ended_at IS NULL', at, projectId, id);
    }
    for (const id of added) {
      db.run('INSERT INTO project_members (project_id, user_id) VALUES (?, ?)', projectId, id);
      db.run('INSERT INTO member_log (project_id, user_id, started_at) VALUES (?, ?, ?)', projectId, id, at);
    }
    log(actor, action, [added.length && `추가 ${added.map((id) => names.get(id)).join(', ')}`, removed.length && `해제 ${removed.map((m) => m.name).join(', ')}`].filter(Boolean).join(' / '), projectId);
  }

  function checkFolder(id) {
    if (id === null || id === undefined) return null;
    if (!Number.isInteger(id) || !db.get('SELECT 1 FROM folders WHERE id = ?', id)) throw new HttpError(400, '존재하지 않는 폴더입니다');
    return id;
  }

  const readFeature = (row) => ({
    code: row.code, group: row.grp, name: row.name, description: row.description,
    screen: row.screen, rules: JSON.parse(row.rules), image: row.image, removed: !!row.removed,
    ruleNotes: [], example: null, names: [], ...JSON.parse(row.guide),
  });

  // 규칙의 글은 rules에, 나머지는 guide에 나눠 담는다.
  const plainRules = ({ rules, example, names }, was) => {
    const split = splitRules(rules, was?.ruleNotes);
    return [JSON.stringify(split.rules), JSON.stringify({ ruleNotes: split.ruleNotes, example: example ?? null, names: names ?? [] })];
  };

  function knownImage(id) {
    if (id && !db.get('SELECT 1 FROM images WHERE id = ?', id)) throw new HttpError(422, '서버에 업로드되지 않은 이미지가 있습니다');
    return id;
  }

  const activeFeatures = (projectId) => db
    .all('SELECT * FROM features WHERE project_id = ? AND removed = 0 ORDER BY grp, code', projectId)
    .map(readFeature);

  const currentRev = (projectId) => db
    .get('SELECT COALESCE(MAX(rev), 0) AS rev FROM spec_revisions WHERE project_id = ?', projectId).rev;

  const mark = (projectId, remote, kind, userId = 0) => db.run('INSERT OR IGNORE INTO repo_marks (project_id, remote, kind, user_id) VALUES (?, ?, ?, ?)', projectId, remote, kind, userId);

  // 이 저장소에서 그 기능의 근거 파일을 통째로 바꾼다. 저장소 주소가 없으면 어느 저장소의 파일인지 알 수 없어 저장하지 않는다.
  function saveFiles(projectId, remote, code, files) {
    if (!remote || files === undefined) return;
    db.run(`INSERT INTO feature_files (project_id, remote, feature_id, files) SELECT ?, ?, id, ? FROM features WHERE project_id = ? AND code = ?
      ON CONFLICT DO UPDATE SET files = excluded.files`, projectId, remote, JSON.stringify(files), projectId, code);
  }

  const basisOf = (projectId, remote) => db.all(`SELECT f.code, b.files FROM feature_files b JOIN features f ON f.id = b.feature_id
    WHERE b.project_id = ? AND b.remote = ? AND f.removed = 0 ORDER BY f.code`, projectId, remote).map((row) => ({ code: row.code, files: JSON.parse(row.files) })).filter((row) => row.files.length);

  const stats = createStats(db, { project, writableProject, log, mark });

  // 트랜잭션 안에서만 부른다. 새 기능의 임시 이름(tempId)과 실제 코드의 대응표를 돌려준다.
  function applySpec(user, projectId, patch, remote) {
    const rev = currentRev(projectId);
    if (patch.baseRev !== rev) {
      throw new HttpError(409, `다른 사용자가 명세서를 수정했습니다 (기준 ${patch.baseRev}판, 최신 ${rev}판). 최신 명세서를 다시 받아 대조하세요`, { rev });
    }
    const codes = {};
    let next = db.all('SELECT code FROM features WHERE project_id = ?', projectId)
      .reduce((max, { code }) => Math.max(max, Number(code.slice(2))), 0) + 1;

    for (const feature of patch.upsert) {
      if (!feature.code) {
        const code = `F-${String(next++).padStart(3, '0')}`;
        db.run('INSERT INTO features (project_id, code, grp, name, description, screen, rules, guide, image) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          projectId, code, feature.group, feature.name, feature.description, feature.screen, ...plainRules(feature), knownImage(feature.image ?? ''));
        if (feature.tempId) codes[feature.tempId] = code;
        saveFiles(projectId, remote, code, feature.files);
        continue;
      }
      const row = db.get('SELECT * FROM features WHERE project_id = ? AND code = ?', projectId, feature.code);
      if (!row) throw new HttpError(422, `명세서에 ${feature.code} 기능이 없습니다`);
      const was = readFeature(row);
      const merged = { ...was, ...feature };
      db.run('UPDATE features SET grp = ?, name = ?, description = ?, screen = ?, rules = ?, guide = ?, image = ?, removed = 0 WHERE id = ?',
        merged.group, merged.name, merged.description, merged.screen, ...plainRules(merged, was), knownImage(merged.image), row.id);
      saveFiles(projectId, remote, feature.code, feature.files);
    }
    for (const code of patch.remove) {
      const { changes } = db.run('UPDATE features SET removed = 1 WHERE project_id = ? AND code = ?', projectId, code);
      if (!changes) throw new HttpError(422, `명세서에 ${code} 기능이 없습니다`);
    }
    const twice = db.get('SELECT grp, name FROM features WHERE project_id = ? AND removed = 0 GROUP BY grp, name HAVING COUNT(*) > 1', projectId);
    if (twice) throw new HttpError(422, `명세서에 같은 기능이 이미 있습니다: ${twice.grp} > ${twice.name}. 새로 추가하지 말고 기존 기능 코드를 수정하세요`);
    db.run('INSERT INTO spec_revisions (project_id, rev, note, author_id, features, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      projectId, rev + 1, patch.note, user.id, JSON.stringify(activeFeatures(projectId)), now());
    log(user, '명세서 등록', `${rev + 1}판 ${patch.note}`.trim(), projectId);
    return codes;
  }

  return {
    helpers: { project, writableProject, isMember, log, setMembers },
    stats,

    tree() {
      const members = db.all('SELECT project_id AS projectId, user_id AS userId FROM project_members');
      const repos = db.all('SELECT project_id AS projectId, remote FROM project_repos');
      const projects = db.all(`
        SELECT p.id, p.name, p.description, p.folder_id AS folderId, p.archived,
          (SELECT COUNT(*) FROM changes c WHERE c.project_id = p.id) AS changeCount,
          (SELECT MAX(created_at) FROM changes c WHERE c.project_id = p.id) AS lastChangeAt,
          (SELECT COUNT(*) FROM changes c WHERE c.project_id = p.id AND c.created_at >= ?) AS recentCount,
          (SELECT COUNT(*) FROM changes c LEFT JOIN mismatch_reviews r ON r.change_id = c.id
            WHERE c.project_id = p.id AND c.mismatches > 0 AND COALESCE(r.status, 'open') = 'open') AS openMismatches,
          (SELECT COALESCE(MAX(rev), 0) FROM spec_revisions r WHERE r.project_id = p.id) AS specRev
        FROM projects p ORDER BY p.name`, new Date(Date.now() - 30 * 86400000).toISOString());
      return {
        folders: db.all('SELECT id, parent_id AS parentId, name FROM folders ORDER BY name'),
        users: db.all('SELECT id, name, active FROM users ORDER BY name').map((u) => ({ ...u, active: !!u.active })),
        projects: projects.map((p) => ({
          ...p,
          archived: !!p.archived,
          memberIds: members.filter((m) => m.projectId === p.id).map((m) => m.userId),
          remotes: repos.filter((r) => r.projectId === p.id).map((r) => r.remote),
        })),
      };
    },

    createFolder(body) {
      const name = requireText(body.name, '폴더 이름', 60);
      const { lastInsertRowid } = db.run('INSERT INTO folders (parent_id, name) VALUES (?, ?)', checkFolder(body.parentId), name);
      return { id: Number(lastInsertRowid) };
    },

    updateFolder(id, body) {
      checkFolder(id);
      if (body.name !== undefined) db.run('UPDATE folders SET name = ? WHERE id = ?', requireText(body.name, '폴더 이름', 60), id);
      if (body.parentId !== undefined) {
        const parentId = checkFolder(body.parentId);
        // 자기 자신이나 하위 폴더 안으로 옮기면 트리에서 통째로 사라진다.
        for (let at = parentId; at !== null; at = db.get('SELECT parent_id FROM folders WHERE id = ?', at).parent_id) {
          if (at === id) throw new HttpError(400, '폴더는 자기 자신이나 하위 폴더로 이동할 수 없습니다');
        }
        db.run('UPDATE folders SET parent_id = ? WHERE id = ?', parentId, id);
      }
      return { ok: true };
    },

    // 폴더만 지운다. 안에 있던 폴더와 프로젝트는 한 단계 위로 올라간다.
    deleteFolder(user, id) {
      checkFolder(id);
      return db.transaction(() => {
        const { parent_id: parent, name } = db.get('SELECT parent_id, name FROM folders WHERE id = ?', id);
        db.run('UPDATE folders SET parent_id = ? WHERE parent_id = ?', parent, id);
        db.run('UPDATE projects SET folder_id = ? WHERE folder_id = ?', parent, id);
        db.run('DELETE FROM folders WHERE id = ?', id);
        log(user, '폴더 삭제', name);
        return { ok: true };
      });
    },

    // 프로젝트를 처음 만든 사람은 바로 등록할 수 있도록 담당자가 된다.
    createProject(user, body) {
      const name = requireText(body.name, '프로젝트 이름', 100);
      const description = optionalText(body.description, '설명', 1000);
      const folderId = checkFolder(body.folderId);
      const remote = normalizeRemote(body.remote);
      return db.transaction(() => {
        const { lastInsertRowid } = unique('이름의 프로젝트', () => db.run(
          'INSERT INTO projects (name, description, folder_id, created_at) VALUES (?, ?, ?, ?)', name, description, folderId, now()));
        const id = Number(lastInsertRowid);
        log(user, '프로젝트 생성', name, id);
        setMembers(user, id, [user.id]);
        if (remote) db.run('INSERT INTO project_repos (project_id, remote) VALUES (?, ?)', id, remote);
        return { id, name };
      });
    },

    updateProject(user, id, body) {
      const was = writableProject(user, id);
      if ((body.memberIds !== undefined || body.archived !== undefined) && user.role !== 'admin') {
        throw new HttpError(403, '담당자 지정 및 보관 설정은 관리자만 변경할 수 있습니다');
      }
      return db.transaction(() => {
        if (body.name !== undefined) {
          const name = requireText(body.name, '프로젝트 이름', 100);
          unique('이름의 프로젝트', () => db.run('UPDATE projects SET name = ? WHERE id = ?', name, id));
        }
        if (body.description !== undefined) db.run('UPDATE projects SET description = ? WHERE id = ?', optionalText(body.description, '설명', 1000), id);
        if (body.folderId !== undefined) db.run('UPDATE projects SET folder_id = ? WHERE id = ?', checkFolder(body.folderId), id);
        if (body.archived !== undefined) db.run('UPDATE projects SET archived = ? WHERE id = ?', body.archived ? 1 : 0, id);
        if (body.remotes !== undefined) {
          if (!Array.isArray(body.remotes) || body.remotes.length > 50) throw new HttpError(400, '저장소 목록이 올바르지 않습니다');
          db.run('DELETE FROM project_repos WHERE project_id = ?', id);
          for (const remote of new Set(body.remotes.map(normalizeRemote).filter(Boolean))) {
            db.run('INSERT INTO project_repos (project_id, remote) VALUES (?, ?)', id, remote);
          }
        }
        if (body.memberIds !== undefined) {
          if (!Array.isArray(body.memberIds) || body.memberIds.length > 500) throw new HttpError(400, '담당자 목록이 올바르지 않습니다');
          setMembers(user, id, body.memberIds);
        }
        const is = project(id);
        const notes = [is.name !== was.name && `이름 ${was.name} → ${is.name}`, is.description !== was.description && '설명', is.folderId !== was.folderId && '폴더',
          is.archived !== was.archived && (is.archived ? '보관' : '보관 해제')].filter(Boolean);
        if (notes.length) log(user, '프로젝트 설정 변경', notes.join(', '), id);
        return { ok: true };
      });
    },

    linkRepo(user, id, body) {
      writableProject(user, id);
      const remote = normalizeRemote(requireText(body.remote, '저장소 주소', 500));
      db.run('INSERT OR IGNORE INTO project_repos (project_id, remote) VALUES (?, ?)', id, remote);
      return { ok: true, remote };
    },

    spec(id) {
      const { name } = project(id);
      const latest = db.get(`SELECT r.rev, r.note, r.created_at AS createdAt, u.name AS author
        FROM spec_revisions r JOIN users u ON u.id = r.author_id WHERE r.project_id = ? ORDER BY r.rev DESC LIMIT 1`, id);
      return { project: { id, name }, rev: 0, note: '', author: '', createdAt: null, ...latest, features: activeFeatures(id) };
    },

    // 지난 판을 등록된 그대로 보여준다.
    specAt(id, rev) {
      const { name } = project(id);
      const row = db.get(`SELECT r.rev, r.note, r.created_at AS createdAt, u.name AS author, r.features
        FROM spec_revisions r JOIN users u ON u.id = r.author_id WHERE r.project_id = ? AND r.rev = ?`, id, rev);
      if (!row) throw new HttpError(404, '해당 명세서 판을 찾을 수 없습니다');
      return { project: { id, name }, ...row, features: JSON.parse(row.features) };
    },

    pushSpec(user, id, body) {
      writableProject(user, id);
      const { errors, value } = validateSpecPatch(body);
      if (errors.length) throw new HttpError(422, '명세서 형식이 올바르지 않습니다', { errors });
      return db.transaction(() => {
        const codes = applySpec(user, id, value, normalizeRemote(body.remote));
        return { rev: value.baseRev + 1, codes };
      });
    },

    // 파일이 어느 기능의 것인지 짐작할 근거. 지난 이력은 저장해 두지 않고 읽을 때 세므로, 이력을 지우면 함께 사라진다.
    featureFiles(id, rawRemote) {
      project(id);
      const remote = normalizeRemote(rawRemote);
      const basis = basisOf(id, remote);
      const counts = new Map();
      for (const row of db.all(`SELECT f.code, c.files FROM changes c JOIN submissions s ON s.id = c.submission_id JOIN features f ON f.id = c.feature_id
        WHERE c.project_id = ? AND s.remote = ? AND f.removed = 0`, id, remote)) {
        for (const path of new Set(JSON.parse(row.files))) {
          const key = `${row.code}\n${path}`;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
      }
      return {
        filled: basis.length > 0 || !!db.get("SELECT 1 FROM repo_marks WHERE project_id = ? AND remote = ? AND kind = 'files'", id, remote),
        basis,
        history: [...counts].map(([key, count]) => { const [code, ...path] = key.split('\n'); return { code, path: path.join('\n'), count }; }),
      };
    },

    // 명세서의 판은 만들지 않고 근거 파일만 바꾼다. 받아 간 뒤에 동료가 고쳤으면 하나도 저장하지 않는다.
    pushFiles(user, id, body) {
      writableProject(user, id);
      const remote = normalizeRemote(body.remote);
      if (!remote) throw new HttpError(400, '저장소 주소가 없어 근거 파일을 저장할 수 없습니다');
      const { errors, value } = validateLinks(body.links);
      if (errors.length) throw new HttpError(422, '근거 파일 목록에 수정이 필요한 항목이 있습니다', { errors });
      return db.transaction(() => {
        const saved = new Map(basisOf(id, remote).map((row) => [row.code, row.files]));
        const plain = (files) => JSON.stringify([...files].sort());
        for (const link of value) {
          if (!db.get('SELECT 1 FROM features WHERE project_id = ? AND code = ? AND removed = 0', id, link.code)) throw new HttpError(422, `명세서에 ${link.code} 기능이 없습니다`);
          if (plain(saved.get(link.code) ?? []) !== plain(link.was)) throw new HttpError(409, `${link.code}의 근거 파일을 다른 사용자가 먼저 수정했습니다. files-check를 다시 실행하세요`);
        }
        for (const link of value) saveFiles(id, remote, link.code, link.files);
        mark(id, remote, 'files');
        log(user, '근거 파일 등록', `기능 ${value.length}개`, id);
        return { ok: true };
      });
    },

    feature(id, code) {
      project(id);
      const row = db.get('SELECT * FROM features WHERE project_id = ? AND code = ?', id, code);
      if (!row) throw new HttpError(404, '기능을 찾을 수 없습니다');
      const lastShot = db.get(`SELECT id AS changeId, after_image AS image FROM changes
        WHERE feature_id = ? AND after_image != '' ORDER BY id DESC LIMIT 1`, row.id);
      return { feature: readFeature(row), lastShot: lastShot ?? null };
    },

    history(id) {
      project(id);
      return {
        specRev: currentRev(id),
        specs: db.all(`SELECT r.rev, r.note, r.created_at AS createdAt, u.name AS author
          FROM spec_revisions r JOIN users u ON u.id = r.author_id WHERE r.project_id = ? ORDER BY r.rev DESC`, id),
        features: db.all('SELECT code, grp AS "group", name, removed FROM features WHERE project_id = ? ORDER BY grp, code', id)
          .map((f) => ({ ...f, removed: !!f.removed })),
        versions: db.all('SELECT id, name, created_at AS createdAt FROM versions WHERE project_id = ? ORDER BY id DESC', id),
        changes: db.all(`SELECT c.id, c.title, c.kind, c.version_id AS versionId, c.mismatches, (SELECT status FROM mismatch_reviews r WHERE r.change_id = c.id) AS review, (SELECT COUNT(*) FROM comments m WHERE m.change_id = c.id) AS commentCount, c.created_at AS createdAt,
            f.code AS feature, u.name AS author
          FROM changes c JOIN features f ON f.id = c.feature_id JOIN submissions s ON s.id = c.submission_id
          JOIN users u ON u.id = s.author_id
          WHERE c.project_id = ? ORDER BY c.id DESC`, id),
      };
    },

    // 첫 화면에 보여줄 최근 이력. 프로젝트가 많아도 오늘 무엇이 바뀌었는지 한곳에서 본다.
    recent: () => ({
      changes: db.all(`SELECT c.id, c.title, c.kind, c.mismatches, (SELECT status FROM mismatch_reviews r WHERE r.change_id = c.id) AS review, (SELECT COUNT(*) FROM comments m WHERE m.change_id = c.id) AS commentCount, c.created_at AS createdAt, c.project_id AS projectId,
          p.name AS project, f.name AS feature, u.name AS author
        FROM changes c JOIN projects p ON p.id = c.project_id JOIN features f ON f.id = c.feature_id
        JOIN submissions s ON s.id = c.submission_id JOIN users u ON u.id = s.author_id
        WHERE p.archived = 0 ORDER BY c.id DESC LIMIT 100`),
    }),

    recorded(id, remote) {
      project(id);
      return db.all(`SELECT to_sha AS sha, commits, working, created_at AS createdAt FROM submissions
        WHERE project_id = ? AND remote = ? AND to_sha != '' ORDER BY id DESC LIMIT 200`, id, normalizeRemote(remote))
        .map((row) => ({ ...row, commits: JSON.parse(row.commits).map((c) => c.sha), working: JSON.parse(row.working) }));
    },

    submit(user, id, body) {
      writableProject(user, id);
      const { errors, value } = validateSubmission(body);
      if (errors.length) throw new HttpError(422, '문서에 수정이 필요한 항목이 있습니다', { errors });
      for (const image of value.changes.flatMap((c) => [c.before.image, c.after.image]).filter(Boolean)) {
        if (!db.get('SELECT 1 FROM images WHERE id = ?', image)) throw new HttpError(422, '서버에 업로드되지 않은 이미지가 있습니다');
      }

      // 응답을 못 받아 다시 보낸 경우 같은 문서가 두 번 쌓이지 않게 한다.
      const hash = createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const same = db.get('SELECT id, version_id AS versionId FROM submissions WHERE project_id = ? AND hash = ?', id, hash);
      if (same) {
        return { ...same, duplicate: true, changeIds: db.all('SELECT id FROM changes WHERE submission_id = ? ORDER BY id', same.id).map((c) => c.id) };
      }

      return db.transaction(() => {
        const patched = !!value.spec && (value.spec.upsert.length > 0 || value.spec.remove.length > 0);
        const codes = patched ? applySpec(user, id, value.spec, normalizeRemote(value.repo.remote)) : {};
        // 명세서에 사진을 직접 정한 기능은 그 사진을 그대로 둔다.
        const pinned = new Set((value.spec?.upsert ?? []).filter((f) => f.image).map((f) => f.code || codes[f.tempId]));
        const at = now();
        let versionId = null;
        if (value.version) {
          db.run('INSERT OR IGNORE INTO versions (project_id, name, created_at) VALUES (?, ?, ?)', id, value.version, at);
          versionId = db.get('SELECT id FROM versions WHERE project_id = ? AND name = ?', id, value.version).id;
        }
        const { repo } = value;
        const submissionId = Number(db.run(`INSERT INTO submissions
          (project_id, version_id, author_id, hash, remote, branch, from_sha, to_sha, commits, working, excluded, spec_rev, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, versionId, user.id, hash, normalizeRemote(repo.remote), repo.branch, repo.from, repo.to,
        // 메일은 통계에만 쓴다. 여기 남기면 버전과 이력 화면의 응답에 섞여 나간다.
        JSON.stringify(repo.commits.map(({ email, ...commit }) => commit)), JSON.stringify(repo.working), JSON.stringify(value.excluded), currentRev(id), at).lastInsertRowid);

        const changeIds = value.changes.map((change) => {
          const code = Object.hasOwn(codes, change.feature) ? codes[change.feature] : change.feature;
          const feature = db.get('SELECT id, removed FROM features WHERE project_id = ? AND code = ?', id, code);
          if (!feature) throw new HttpError(422, `명세서에 ${code} 기능이 없습니다`);
          if (feature.removed && change.kind !== 'remove') throw new HttpError(422, `${code}은(는) 명세서에서 삭제된 기능입니다`);
          // 명세서의 화면 사진은 가장 최근에 등록된 '변경 후' 화면을 따라간다.
          if (change.after.image && change.kind !== 'remove' && !pinned.has(code)) db.run('UPDATE features SET image = ? WHERE id = ?', change.after.image, feature.id);
          return Number(db.run(`INSERT INTO changes
            (project_id, submission_id, version_id, feature_id, title, kind, before_image, before_note, after_image, after_note,
             no_shot, items, mismatches, files, commits, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, submissionId, versionId, feature.id, change.title, change.kind,
          change.before.image, change.before.note, change.after.image, change.after.note,
          JSON.stringify(Object.fromEntries(['before', 'after'].filter((k) => change[k].noShot).map((k) => [k, { noShot: change[k].noShot, noShotWhy: change[k].noShotWhy }]))),
          JSON.stringify(change.items), change.items.filter((i) => i.specStatus === 'mismatch').length,
          JSON.stringify(change.files), JSON.stringify(change.commits), at).lastInsertRowid);
        });
        stats.saveCommits(id, normalizeRemote(repo.remote), repo.commits.filter((c) => c.email !== undefined));
        stats.saveDaily(user, id, (value.daily ?? []).map((d) => ({ ...d, feature: Object.hasOwn(codes, d.feature ?? '') ? codes[d.feature] : d.feature })), submissionId);
        // 이번 등록으로 새 판이 생겼으면 그 판에도 방금 바뀐 사진이 남게 한다.
        if (patched) db.run('UPDATE spec_revisions SET features = ? WHERE project_id = ? AND rev = ?', JSON.stringify(activeFeatures(id)), id, currentRev(id));
        log(user, '이력 등록', value.changes.length ? value.changes.map((c) => c.title).join(', ') : '변경 없음으로 기록', id);
        return { id: submissionId, versionId, changeIds, codes, specRev: currentRev(id) };
      });
    },

    version(id) {
      const version = db.get('SELECT id, name, project_id AS projectId, created_at AS createdAt FROM versions WHERE id = ?', id);
      if (!version) throw new HttpError(404, '버전을 찾을 수 없습니다');
      return {
        ...version,
        submissions: db.all(`SELECT s.id, s.branch, s.from_sha AS fromSha, s.to_sha AS toSha, s.commits, s.excluded, s.working,
            s.created_at AS createdAt, u.name AS author
          FROM submissions s JOIN users u ON u.id = s.author_id WHERE s.version_id = ? ORDER BY s.id DESC`, id)
          .map((s) => ({ ...s, commits: JSON.parse(s.commits), excluded: JSON.parse(s.excluded), working: Object.keys(JSON.parse(s.working)) })),
      };
    },

    change(user, id) {
      const row = db.get(`SELECT c.*, v.name AS version, f.code, f.grp, f.name AS feature_name,
          s.author_id, s.commits AS all_commits, s.spec_rev, u.name AS author
        FROM changes c JOIN versions v ON v.id = c.version_id JOIN features f ON f.id = c.feature_id
        JOIN submissions s ON s.id = c.submission_id JOIN users u ON u.id = s.author_id WHERE c.id = ?`, id);
      if (!row) throw new HttpError(404, '이력을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다');
      const shas = JSON.parse(row.commits);
      const noShot = JSON.parse(row.no_shot);
      return {
        id: row.id, projectId: row.project_id, title: row.title, kind: row.kind, createdAt: row.created_at,
        author: row.author, version: { id: row.version_id, name: row.version }, specRev: row.spec_rev,
        feature: { code: row.code, group: row.grp, name: row.feature_name },
        before: { image: row.before_image, note: row.before_note, ...noShot.before },
        after: { image: row.after_image, note: row.after_note, ...noShot.after },
        items: JSON.parse(row.items), files: JSON.parse(row.files),
        commits: JSON.parse(row.all_commits).filter((c) => shas.some((sha) => c.sha.startsWith(sha))),
        canDelete: user.role === 'admin' || row.author_id === user.id,
      };
    },

    // 한 번에 등록한 이력을 모두 지우면 등록 기록도 지워서, 그 커밋을 다시 수집할 수 있게 한다.
    deleteChange(user, id) {
      const row = db.get(`SELECT c.submission_id, c.version_id, c.title, c.project_id, s.author_id FROM changes c
        JOIN submissions s ON s.id = c.submission_id WHERE c.id = ?`, id);
      if (!row) throw new HttpError(404, '이력을 찾을 수 없습니다');
      if (user.role !== 'admin' && row.author_id !== user.id) throw new HttpError(403, '작성자와 관리자만 삭제할 수 있습니다');
      return db.transaction(() => {
        db.run('DELETE FROM changes WHERE id = ?', id);
        log(user, '이력 삭제', row.title, row.project_id);
        const left = db.get('SELECT 1 FROM changes WHERE submission_id = ? LIMIT 1', row.submission_id);
        if (!left) db.run('DELETE FROM submissions WHERE id = ?', row.submission_id);
        if (!db.get('SELECT 1 FROM submissions WHERE version_id = ? LIMIT 1', row.version_id)) {
          db.run('DELETE FROM versions WHERE id = ?', row.version_id);
        }
        return { ok: true, reopened: !left };
      });
    },

    async setup(body) {
      const loginId = readLoginId(body.loginId);
      const name = requireText(body.name, '이름', 40);
      const hash = await hashPassword(checkPassword(body.password, loginId));
      // 비밀번호를 계산하는 사이 다른 요청이 먼저 끝났을 수 있어 여기서 다시 확인한다.
      if (!needsSetup(db)) throw new HttpError(409, '관리자 계정이 이미 존재합니다');
      return unique('아이디', () => {
        const old = db.get("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");
        if (old) db.run('UPDATE users SET login_id = ?, name = ?, password_hash = ?, must_change = 0, active = 1 WHERE id = ?', loginId, name, hash, old.id);
        else db.run("INSERT INTO users (login_id, name, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)", loginId, name, hash, now());
        return publicUser(db.get('SELECT * FROM users WHERE login_id = ?', loginId));
      });
    },

    users: () => ({ users: db.all('SELECT * FROM users ORDER BY active DESC, name').map(publicUser) }),

    // 관리자가 정한 첫 비밀번호는 본인이 처음 로그인할 때 반드시 바꾼다.
    async createUser(actor, body) {
      const loginId = readLoginId(body.loginId);
      const name = requireText(body.name, '이름', 40);
      const role = body.role === 'admin' ? 'admin' : 'member';
      const hash = await hashPassword(checkPassword(body.password, loginId));
      const { lastInsertRowid } = unique('아이디', () => db.run(
        'INSERT INTO users (login_id, name, password_hash, must_change, role, created_at) VALUES (?, ?, ?, 1, ?, ?)', loginId, name, hash, role, now()));
      log(actor, '사용자 추가', `${name} (${role === 'admin' ? '관리자' : '직원'})`);
      return publicUser(db.get('SELECT * FROM users WHERE id = ?', lastInsertRowid));
    },

    updateUser(actor, id, body) {
      const row = db.get('SELECT * FROM users WHERE id = ?', id);
      if (!row) throw new HttpError(404, '사용자를 찾을 수 없습니다');
      const next = {
        loginId: body.loginId === undefined ? row.login_id : readLoginId(body.loginId),
        name: body.name === undefined ? row.name : requireText(body.name, '이름', 40),
        role: body.role === undefined ? row.role : body.role === 'admin' ? 'admin' : 'member',
        active: body.active === undefined ? !!row.active : body.active === true,
      };
      if (actor.id === id && (next.role !== 'admin' || !next.active)) {
        throw new HttpError(400, '본인의 관리자 권한은 해제할 수 없습니다');
      }
      unique('아이디', () => db.run('UPDATE users SET login_id = ?, name = ?, role = ?, active = ? WHERE id = ?', next.loginId, next.name, next.role, next.active ? 1 : 0, id));
      const notes = [next.name !== row.name && `이름 ${row.name} → ${next.name}`, next.loginId !== row.login_id && '아이디',
        next.role !== row.role && (next.role === 'admin' ? '관리자 권한 부여' : '관리자 권한 해제'), next.active !== !!row.active && (next.active ? '사용 재개' : '사용 중지')].filter(Boolean);
      if (notes.length) log(actor, '사용자 변경', `${next.name}: ${notes.join(', ')}`);
      if (!next.active) db.run('DELETE FROM sessions WHERE user_id = ?', id);
      return publicUser(db.get('SELECT * FROM users WHERE id = ?', id));
    },

    async resetPassword(actor, id, body) {
      const row = db.get('SELECT * FROM users WHERE id = ?', id);
      if (!row) throw new HttpError(404, '사용자를 찾을 수 없습니다');
      if (actor.id === id) throw new HttpError(400, '본인 비밀번호는 비밀번호 변경 메뉴에서 변경하세요');
      const hash = await hashPassword(checkPassword(body.password, row.login_id));
      db.run('UPDATE users SET password_hash = ?, must_change = 1 WHERE id = ?', hash, id);
      db.run('DELETE FROM sessions WHERE user_id = ?', id);
      log(actor, '비밀번호 초기화', row.name);
      return publicUser(row);
    },
  };
}
