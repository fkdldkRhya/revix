// 커밋 자료와 하루 요약, 작업 통계. 커밋 메일은 여기서만 다루고, 직원에게 보내는 응답에는 남의 이름과 메일을 넣지 않는다.
import { commitDay, cutSubject, isDay, matchDaily, normalizeRemote, plainEmail, validateDaily } from '../skill/revix/scripts/schema.mjs';
import { now } from './db.mjs';
import { HttpError } from './error.mjs';

const MAX_BATCH = 1000;
const MAX_DAYS = 366;
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const localDay = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

// 잔디 한 판의 기간. 한 줄이 한 주이므로 1년 전 일요일부터 시작한다.
function year() {
  const to = localDay();
  return { from: addDays(to, -364 - new Date(`${to}T00:00:00Z`).getUTCDay()), to, recent: addDays(to, -29) };
}

// 커밋 시각은 적힌 시간대의 날짜로 센다. 밤늦게 한 일이 서버 시간대 때문에 다른 날로 넘어가지 않게 한다.
function readCommit(raw) {
  if (!raw || !SHA.test(raw.sha) || typeof raw.email !== 'string' || !commitDay(raw.date)) return null;
  return { sha: raw.sha, email: plainEmail(raw.email), author: String(raw.author ?? '').trim().slice(0, 100), at: Math.floor(Date.parse(raw.date) / 1000), day: commitDay(raw.date), subject: cutSubject(raw.subject) };
}

export function createStats(db, { project, writableProject, log, mark }) {
  const period = (from, to) => {
    if (!isDay(from) || !isDay(to)) throw new HttpError(400, '날짜가 올바르지 않습니다');
    if (from > to) throw new HttpError(400, '시작일이 종료일보다 늦습니다');
    return [from, to];
  };

  // 트랜잭션 안에서만 부른다. 이미 있는 커밋이면 새 번호만 더하고 개수는 늘리지 않는다.
  function saveCommits(projectId, remote, list) {
    let added = 0;
    for (const raw of list) {
      const c = readCommit(raw);
      if (!c) continue;
      let id = db.get('SELECT commit_id AS id FROM commit_shas WHERE project_id = ? AND sha = ? LIMIT 1', projectId, c.sha)?.id
        ?? db.get('SELECT id FROM commits WHERE project_id = ? AND email = ? AND at = ? AND subject = ?', projectId, c.email, c.at, c.subject)?.id;
      if (!id) {
        id = Number(db.run('INSERT INTO commits (project_id, email, author, at, day, subject) VALUES (?, ?, ?, ?, ?, ?)', projectId, c.email, c.author, c.at, c.day, c.subject).lastInsertRowid);
        added += 1;
      }
      db.run('INSERT OR IGNORE INTO commit_shas (project_id, sha, remote, commit_id) VALUES (?, ?, ?, ?)', projectId, c.sha, remote, id);
    }
    return added;
  }

  // 짧은 번호로도 찾는다. 짧은 번호에 맞는 커밋이 둘이면 어느 것인지 알 수 없으므로 없는 것으로 본다.
  function findCommit(projectId, sha) {
    const ids = db.all('SELECT DISTINCT commit_id AS id FROM commit_shas WHERE project_id = ? AND sha >= ? AND sha < ? LIMIT 2', projectId, sha, `${sha}g`);
    return ids.length === 1 ? db.get('SELECT id, email, day FROM commits WHERE id = ?', ids[0].id) : null;
  }

  // 트랜잭션 안에서만 부른다.
  function saveDaily(user, projectId, daily, submissionId = null) {
    if (!daily.length) return 0;
    const { errors, unknown, entries } = matchDaily(daily, (sha) => findCommit(projectId, sha));
    if (unknown.length) throw new HttpError(422, '서버에 없는 커밋이 요약에 포함되어 있습니다', { errors: unknown.slice(0, 20).map((sha) => `커밋 ${sha.slice(0, 12)}`) });
    if (errors.length) throw new HttpError(422, '하루 요약에 수정이 필요한 항목이 있습니다', { errors });
    if (submissionId === null && entries.some((e) => e.ids.some((id) => db.get('SELECT 1 FROM summary_commits WHERE commit_id = ?', id)))) {
      throw new HttpError(409, '이미 정리된 커밋이 포함되어 있습니다. recap을 다시 실행하세요');
    }
    const at = now();
    for (const entry of entries) {
      const feature = entry.feature === null ? null : db.get('SELECT id FROM features WHERE project_id = ? AND code = ?', projectId, entry.feature);
      if (feature === undefined) throw new HttpError(422, `명세서에 ${entry.feature} 기능이 없습니다`);
      const id = db.run('INSERT INTO summaries (project_id, submission_id, feature_id, day, email, text, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        projectId, submissionId, feature?.id ?? null, entry.date, entry.email, entry.text, user.id, at).lastInsertRowid;
      for (const commitId of entry.ids) db.run('INSERT INTO summary_commits (summary_id, commit_id) VALUES (?, ?)', id, commitId);
    }
    return entries.length;
  }

  const owners = () => new Map(db.all(`SELECT a.email, u.id, u.name FROM author_emails a JOIN users u ON u.id = a.user_id`).map((row) => [row.email, row]));
  const emailsOf = (userId) => db.all('SELECT email FROM author_emails WHERE user_id = ? ORDER BY email', userId).map((row) => row.email);

  // 하루별 개수를 한 해 합계와 최근 30일로 정리한다.
  function tally(counts, { recent }) {
    const days = Object.fromEntries([...counts].sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    let total = 0;
    let last30 = 0;
    for (const [day, n] of Object.entries(days)) { total += n; if (day >= recent) last30 += n; }
    return { days, total, last30 };
  }

  // 사람별로 센다. 같은 저장소를 여러 프로젝트에 연결했으면 같은 번호의 커밋은 한 번만 센다.
  function countByPerson(rows, keyOf) {
    const groups = new Map();
    for (const commit of Map.groupBy(rows, (row) => row.id).values()) {
      const key = keyOf(commit[0].email);
      if (key === null) continue;
      if (!groups.has(key)) groups.set(key, { counts: new Map(), shas: new Set(), author: '', email: commit[0].email });
      const group = groups.get(key);
      const dup = commit.some((row) => group.shas.has(row.sha));
      for (const row of commit) group.shas.add(row.sha);
      if (dup) continue;
      group.counts.set(commit[0].day, (group.counts.get(commit[0].day) ?? 0) + 1);
      group.author = commit[0].author || group.author;
    }
    return groups;
  }

  const yearRows = ({ from, to }, where = '', ...args) => db.all(`SELECT c.id, c.email, c.author, c.day, s.sha FROM commits c JOIN commit_shas s ON s.commit_id = c.id
    JOIN projects p ON p.id = c.project_id WHERE p.archived = 0 AND c.day BETWEEN ? AND ? ${where} ORDER BY c.id`, from, to, ...args);

  function editable(user, id) {
    const row = db.get('SELECT s.*, f.name AS feature FROM summaries s LEFT JOIN features f ON f.id = s.feature_id WHERE s.id = ?', id);
    if (!row) throw new HttpError(404, '요약을 찾을 수 없습니다');
    if (user.role !== 'admin' && row.user_id !== user.id) throw new HttpError(403, '요약을 등록한 사람과 관리자만 수정할 수 있습니다');
    return row;
  }

  return {
    saveCommits,
    saveDaily,

    // 개발자 PC가 보내는 커밋. 그 PC의 git 메일은 로그인한 계정에 연결한다. 먼저 연결된 사람이 있으면 옮기지 않는다.
    collect(user, id, body) {
      writableProject(user, id);
      if (!Array.isArray(body.commits)) throw new HttpError(400, '커밋 목록이 필요합니다');
      if (body.commits.length > MAX_BATCH) throw new HttpError(400, `커밋은 한 번에 ${MAX_BATCH.toLocaleString('ko-KR')}개까지 보낼 수 있습니다`);
      if (body.commits.some((c) => !readCommit(c))) throw new HttpError(422, '커밋 정보의 형식이 올바르지 않습니다');
      const email = plainEmail(body.email);
      return db.transaction(() => {
        const added = saveCommits(id, normalizeRemote(body.remote), body.commits);
        if (email && db.run('INSERT OR IGNORE INTO author_emails (email, user_id) VALUES (?, ?)', email, user.id).changes) log(user, '커밋 메일 연결', email);
        return { added, linked: !!email && db.get('SELECT user_id AS id FROM author_emails WHERE email = ?', email).id === user.id };
      });
    },

    unsummarized(user, id, { remote: raw, from = '0001-01-01', to = '9999-12-31' }) {
      project(id);
      period(from, to);
      const remote = normalizeRemote(raw);
      const mine = new Set(emailsOf(user.id));
      const rows = db.all(`SELECT c.id, c.day AS date, c.subject, c.email, a.sha FROM commits c JOIN commit_shas a ON a.commit_id = c.id
        WHERE c.project_id = ? AND c.day BETWEEN ? AND ? AND EXISTS (SELECT 1 FROM commit_shas r WHERE r.commit_id = c.id AND r.remote = ?)
          AND NOT EXISTS (SELECT 1 FROM summary_commits s WHERE s.commit_id = c.id) ORDER BY c.at, c.id`, id, from, to, remote);
      return {
        backlogDone: !!db.get("SELECT 1 FROM repo_marks WHERE project_id = ? AND remote = ? AND kind = 'backlog' AND user_id IN (0, ?)", id, remote, user.id),
        // 스킬이 "이미 요약함"과 "서버에 아직 없음"을 구분할 수 있게 요약된 번호도 알려준다.
        summarized: db.all(`SELECT DISTINCT a.sha FROM commits c JOIN commit_shas a ON a.commit_id = c.id JOIN summary_commits s ON s.commit_id = c.id
          WHERE c.project_id = ? AND c.day BETWEEN ? AND ?`, id, from, to).map((row) => row.sha),
        commits: [...Map.groupBy(rows, (row) => row.id).values()].map((list) => ({
          shas: [...new Set(list.map((row) => row.sha))], date: list[0].date, subject: list[0].subject, mine: mine.has(list[0].email),
        })),
      };
    },

    // 지난 커밋의 요약. 마치면 모두에게, 하지 않기로 하면 그 사람에게만 다시 묻지 않는다.
    addSummaries(user, id, body) {
      writableProject(user, id);
      const { errors, value } = validateDaily(body.daily);
      if (errors.length) throw new HttpError(422, '하루 요약에 수정이 필요한 항목이 있습니다', { errors });
      const backlog = body.backlog ?? null;
      if (![null, 'done', 'skipped'].includes(backlog)) throw new HttpError(400, '지난 커밋 정리 상태가 올바르지 않습니다');
      if (!value.length && !backlog) throw new HttpError(422, '등록할 요약이 없습니다');
      return db.transaction(() => {
        const added = saveDaily(user, id, value);
        if (backlog) mark(id, normalizeRemote(body.remote), 'backlog', backlog === 'done' ? 0 : user.id);
        if (added) log(user, '지난 커밋 요약 등록', `${added}건`, id);
        return { added };
      });
    },

    overview(user) {
      const range = year();
      const perProject = Map.groupBy(db.all(`SELECT project_id AS id, day, COUNT(*) AS n FROM commits WHERE day BETWEEN ? AND ? GROUP BY project_id, day`, range.from, range.to), (row) => row.id);
      const projects = db.all('SELECT id FROM projects WHERE archived = 0').map(({ id }) => ({ id, ...tally(new Map((perProject.get(id) ?? []).map((row) => [row.day, row.n])), range) }));
      const emails = emailsOf(user.id);
      const own = countByPerson(yearRows(range, `AND c.email IN (SELECT email FROM author_emails WHERE user_id = ?)
        AND c.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?)`, user.id, user.id), () => 'me').get('me');
      const { last30, ...mine } = tally(own?.counts ?? new Map(), range);
      const out = { from: range.from, to: range.to, mine: { ...mine, emails }, projects };
      if (user.role !== 'admin') return out;
      const owner = owners();
      const groups = countByPerson(yearRows(range), (email) => owner.get(email)?.id ?? `email:${email}`);
      // 올해 커밋이 없어도 연결된 메일은 보여야 관리자가 바로잡을 수 있다.
      for (const { id } of owner.values()) if (!groups.has(id)) groups.set(id, { counts: new Map() });
      const linked = Map.groupBy(owner.values(), (row) => row.id);
      out.people = [...groups].map(([key, group]) => {
        const list = linked.get(key);
        return { userId: list ? key : null, name: list ? list[0].name : group.author || group.email, emails: list ? list.map((row) => row.email) : [group.email], ...tally(group.counts, range) };
      }).sort((a, b) => b.last30 - a.last30 || b.total - a.total || a.name.localeCompare(b.name, 'ko'));
      return out;
    },

    project(user, id, { from, to, user: who }) {
      project(id);
      const range = year();
      [from, to] = period(from ?? addDays(range.to, -6), to ?? range.to);
      if (addDays(from, MAX_DAYS - 1) < to) throw new HttpError(400, `기간은 최대 ${MAX_DAYS}일까지 조회할 수 있습니다`);
      const admin = user.role === 'admin';
      let person = null;
      if (who !== undefined && who !== '') {
        person = who === 'me' ? user.id : Number(who);
        if (!Number.isInteger(person)) throw new HttpError(400, '사용자 번호가 올바르지 않습니다');
        if (person !== user.id && !admin) throw new HttpError(403, '다른 사람의 통계는 관리자만 볼 수 있습니다');
      }
      const only = (table) => (person === null ? '' : `AND ${table}.email IN (SELECT email FROM author_emails WHERE user_id = ${person})`);
      const { days, total, last30 } = tally(new Map(db.all(`SELECT c.day, COUNT(*) AS n FROM commits c WHERE c.project_id = ? AND c.day BETWEEN ? AND ? ${only('c')} GROUP BY c.day`, id, range.from, range.to).map((row) => [row.day, row.n])), range);
      const owner = owners();
      const author = (row) => (admin || owner.get(row.email)?.id === user.id ? { author: owner.get(row.email)?.name ?? (row.author || row.email) } : {});
      const entries = db.all(`SELECT s.id, s.day AS date, s.email, s.text, s.user_id, f.code, f.grp, f.name,
          (SELECT COUNT(*) FROM summary_commits n WHERE n.summary_id = s.id) AS commitCount,
          (SELECT c.author FROM summary_commits n JOIN commits c ON c.id = n.commit_id WHERE n.summary_id = s.id LIMIT 1) AS author
        FROM summaries s LEFT JOIN features f ON f.id = s.feature_id WHERE s.project_id = ? AND s.day BETWEEN ? AND ? ${only('s')} ORDER BY s.day DESC, s.id`, id, from, to)
        .map((row) => ({ id: row.id, date: row.date, feature: row.code ? { code: row.code, group: row.grp, name: row.name } : null, text: row.text, commitCount: row.commitCount, canEdit: admin || row.user_id === user.id, ...author(row) }));
      const commits = db.all(`SELECT c.day AS date, c.subject, c.email, c.author, (SELECT MAX(sha) FROM commit_shas a WHERE a.commit_id = c.id) AS sha,
          EXISTS (SELECT 1 FROM summary_commits n WHERE n.commit_id = c.id) AS summarized
        FROM commits c WHERE c.project_id = ? AND c.day BETWEEN ? AND ? ${only('c')} ORDER BY c.at DESC, c.id DESC`, id, from, to)
        .map((row) => ({ sha: row.sha, date: row.date, subject: row.subject, summarized: !!row.summarized, ...author(row) }));
      return { from: range.from, to: range.to, days, total, activeDays: Object.keys(days).length, last30, entries, commits };
    },

    editSummary(user, id, body) {
      const row = editable(user, id);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 500) throw new HttpError(400, '요약은 1자 이상 500자 이하로 입력하세요');
      if (text !== row.text) {
        db.run('UPDATE summaries SET text = ? WHERE id = ?', text, id);
        log(user, '하루 요약 수정', `${row.day} ${row.feature ?? '기타 작업'}`, row.project_id);
      }
      return { ok: true };
    },

    deleteSummary(user, id) {
      const row = editable(user, id);
      db.run('DELETE FROM summaries WHERE id = ?', id);
      log(user, '하루 요약 삭제', `${row.day} ${row.feature ?? '기타 작업'}`, row.project_id);
      return { ok: true };
    },

    linkAuthor(user, body) {
      const email = plainEmail(body.email);
      const known = email && (db.get('SELECT 1 FROM author_emails WHERE email = ?', email) || db.get('SELECT 1 FROM commits WHERE email = ? LIMIT 1', email));
      if (!known) throw new HttpError(404, '커밋에 없는 메일입니다');
      const to = body.userId === null ? null : Number.isInteger(body.userId) && db.get('SELECT id, name FROM users WHERE id = ?', body.userId);
      if (to !== null && !to) throw new HttpError(400, '존재하지 않는 사용자입니다');
      db.run('INSERT INTO author_emails (email, user_id) VALUES (?, ?) ON CONFLICT DO UPDATE SET user_id = excluded.user_id', email, to?.id ?? null);
      log(user, to ? '커밋 메일 연결' : '커밋 메일 연결 해제', to ? `${email} → ${to.name}` : email);
      return { ok: true };
    },
  };
}
