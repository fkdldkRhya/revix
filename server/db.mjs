import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { hashPassword, temporaryPassword } from './auth.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  login_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT,
  must_change INTEGER NOT NULL DEFAULT 0,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY,
  parent_id INTEGER REFERENCES folders(id),
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  folder_id INTEGER REFERENCES folders(id),
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_members (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, user_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS project_repos (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  remote TEXT NOT NULL,
  PRIMARY KEY (project_id, remote)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS features (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  grp TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  screen TEXT NOT NULL DEFAULT '',
  rules TEXT NOT NULL DEFAULT '[]',
  image TEXT NOT NULL DEFAULT '',
  guide TEXT NOT NULL DEFAULT '{}',
  removed INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, code)
);
CREATE TABLE IF NOT EXISTS spec_revisions (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rev INTEGER NOT NULL,
  note TEXT NOT NULL,
  author_id INTEGER NOT NULL REFERENCES users(id),
  features TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, rev)
);
CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, name)
);
CREATE TABLE IF NOT EXISTS submissions (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id),
  author_id INTEGER NOT NULL REFERENCES users(id),
  hash TEXT NOT NULL,
  remote TEXT NOT NULL,
  branch TEXT NOT NULL,
  from_sha TEXT NOT NULL,
  to_sha TEXT NOT NULL,
  commits TEXT NOT NULL,
  working TEXT NOT NULL,
  excluded TEXT NOT NULL,
  spec_rev INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (project_id, hash)
);
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES versions(id),
  feature_id INTEGER NOT NULL REFERENCES features(id),
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  before_image TEXT NOT NULL,
  before_note TEXT NOT NULL,
  after_image TEXT NOT NULL,
  after_note TEXT NOT NULL,
  no_shot TEXT NOT NULL DEFAULT '{}',
  items TEXT NOT NULL,
  mismatches INTEGER NOT NULL,
  files TEXT NOT NULL,
  commits TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS changes_by_project ON changes(project_id, id);
CREATE INDEX IF NOT EXISTS changes_by_feature ON changes(feature_id, id);
CREATE INDEX IF NOT EXISTS submissions_by_project ON submissions(project_id, id);
CREATE TABLE IF NOT EXISTS images (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  seen_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  project_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS member_log (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  started_at TEXT,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS member_log_by_project ON member_log(project_id, user_id);
CREATE TABLE IF NOT EXISTS mismatch_reviews (
  change_id INTEGER PRIMARY KEY REFERENCES changes(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  note TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  change_id INTEGER NOT NULL REFERENCES changes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_by_change ON comments(change_id, id);
CREATE TABLE IF NOT EXISTS change_checks (
  change_id INTEGER NOT NULL REFERENCES changes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (change_id, user_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  audience TEXT NOT NULL,
  projects TEXT NOT NULL,
  changes TEXT NOT NULL,
  excluded TEXT NOT NULL DEFAULT '[]',
  summary TEXT NOT NULL DEFAULT '',
  final INTEGER NOT NULL DEFAULT 0,
  author_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_excluded (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  input INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cost REAL NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ai_usage_by_time ON ai_usage(created_at);
CREATE TABLE IF NOT EXISTS ai_diffs (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  from_rev INTEGER NOT NULL,
  to_rev INTEGER NOT NULL,
  sentences TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (project_id, from_rev, to_rev)
) WITHOUT ROWID;
-- 기능별 근거 파일. 같은 경로가 여러 저장소에 있을 수 있어 저장소별로 나눈다.
CREATE TABLE IF NOT EXISTS feature_files (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  remote TEXT NOT NULL,
  feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE,
  files TEXT NOT NULL,
  PRIMARY KEY (project_id, remote, feature_id)
) WITHOUT ROWID;
-- 저장소마다 한 번만 묻는 일을 마쳤는지. user_id가 0이면 모두에게, 아니면 그 사람에게만 해당한다.
CREATE TABLE IF NOT EXISTS repo_marks (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  remote TEXT NOT NULL,
  kind TEXT NOT NULL,
  user_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, remote, kind, user_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS commits (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  author TEXT NOT NULL,
  at INTEGER NOT NULL,
  day TEXT NOT NULL,
  subject TEXT NOT NULL,
  UNIQUE (project_id, email, at, subject)
);
CREATE INDEX IF NOT EXISTS commits_by_day ON commits(project_id, day);
-- 리베이스하면 같은 커밋의 번호가 바뀐다. 알게 된 번호를 모두 남긴다.
CREATE TABLE IF NOT EXISTS commit_shas (
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sha TEXT NOT NULL,
  remote TEXT NOT NULL,
  commit_id INTEGER NOT NULL REFERENCES commits(id) ON DELETE CASCADE,
  PRIMARY KEY (project_id, sha, remote)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS commit_shas_by_commit ON commit_shas(commit_id);
-- user_id가 비어 있으면 관리자가 연결을 해제한 메일이라 자동으로 다시 연결하지 않는다.
CREATE TABLE IF NOT EXISTS author_emails (
  email TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS summaries (
  id INTEGER PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  submission_id INTEGER REFERENCES submissions(id) ON DELETE CASCADE,
  feature_id INTEGER REFERENCES features(id),
  day TEXT NOT NULL,
  email TEXT NOT NULL,
  text TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS summaries_by_day ON summaries(project_id, day);
CREATE INDEX IF NOT EXISTS summaries_by_submission ON summaries(submission_id);
CREATE TABLE IF NOT EXISTS summary_commits (
  summary_id INTEGER NOT NULL REFERENCES summaries(id) ON DELETE CASCADE,
  commit_id INTEGER NOT NULL REFERENCES commits(id) ON DELETE CASCADE,
  PRIMARY KEY (summary_id, commit_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS summary_commits_by_commit ON summary_commits(commit_id);
`;

export const now = () => new Date().toISOString();

// 접속 키로 로그인하던 첫 버전의 DB를 아이디/비밀번호 방식으로 옮긴다. 사용자 번호는 그대로라 이력과의 연결이 유지된다.
function migrateFromKeys(db) {
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'key_hash'").get()) return;
  db.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN;
    CREATE TABLE users_new (
      id INTEGER PRIMARY KEY, login_id TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT,
      must_change INTEGER NOT NULL DEFAULT 0, role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
      active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
    );
    INSERT INTO users_new (id, login_id, name, role, active, created_at)
      SELECT id, 'user' || id, name, role, active, created_at FROM users;
    DROP TABLE sessions;
    DROP TABLE users;
    ALTER TABLE users_new RENAME TO users;
    COMMIT;
  `);
}

export function openDb(dataDir) {
  mkdirSync(join(dataDir, 'images'), { recursive: true });
  const db = new DatabaseSync(join(dataDir, 'revix.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  migrateFromKeys(db);
  if (db.prepare("SELECT 1 FROM pragma_table_info('changes')").get() && !db.prepare("SELECT 1 FROM pragma_table_info('changes') WHERE name = 'no_shot'").get()) {
    db.exec("ALTER TABLE changes ADD COLUMN no_shot TEXT NOT NULL DEFAULT '{}'");
  }
  // 명세서에 화면 사진 칸이 생기기 전의 데이터에는, 그 기능에 마지막으로 등록된 '변경 후' 화면을 넣어 둔다.
  if (db.prepare("SELECT 1 FROM pragma_table_info('features')").get() && !db.prepare("SELECT 1 FROM pragma_table_info('features') WHERE name = 'image'").get()) {
    db.exec(`ALTER TABLE features ADD COLUMN image TEXT NOT NULL DEFAULT '';
      UPDATE features SET image = COALESCE((SELECT c.after_image FROM changes c
        WHERE c.feature_id = features.id AND c.after_image != '' AND c.kind != 'remove' ORDER BY c.id DESC LIMIT 1), '')`);
  }
  // 규칙의 묶음, 예시, 화면 이름처럼 명세서를 쉽게 읽게 하는 것들. 이전 명세서에는 없다.
  if (db.prepare("SELECT 1 FROM pragma_table_info('features')").get() && !db.prepare("SELECT 1 FROM pragma_table_info('features') WHERE name = 'guide'").get()) {
    db.exec("ALTER TABLE features ADD COLUMN guide TEXT NOT NULL DEFAULT '{}'");
  }
  if (db.prepare("SELECT 1 FROM pragma_table_info('images')").get() && !db.prepare("SELECT 1 FROM pragma_table_info('images') WHERE name = 'seen_at'").get()) {
    db.exec("ALTER TABLE images ADD COLUMN seen_at TEXT NOT NULL DEFAULT ''");
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // 담당 기록이 생기기 전부터 담당이던 사람은 시작일을 모르므로 비워 둔다.
  db.exec(`INSERT INTO member_log (project_id, user_id) SELECT project_id, user_id FROM project_members m
    WHERE NOT EXISTS (SELECT 1 FROM member_log l WHERE l.project_id = m.project_id AND l.user_id = m.user_id AND l.ended_at IS NULL)`);

  const cache = new Map();
  const prepare = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db.prepare(sql));
    return cache.get(sql);
  };
  return {
    get: (sql, ...args) => prepare(sql).get(...args),
    all: (sql, ...args) => prepare(sql).all(...args),
    run: (sql, ...args) => prepare(sql).run(...args),
    // 본문은 동기 함수여야 한다. 중간에 예외가 나면 전부 되돌린다.
    transaction(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close(),
  };
}

// 비밀번호가 있는 관리자가 아직 없으면 첫 접속에서 관리자 계정을 만들어야 한다.
export const needsSetup = (db) => !db.get("SELECT 1 FROM users WHERE role = 'admin' AND active = 1 AND password_hash IS NOT NULL LIMIT 1");

export async function resetAdminPassword(db) {
  const admin = db.get("SELECT id, login_id AS loginId FROM users WHERE role = 'admin' AND password_hash IS NOT NULL ORDER BY id LIMIT 1");
  if (!admin) return null;
  const password = temporaryPassword();
  db.run('UPDATE users SET password_hash = ?, must_change = 1, active = 1 WHERE id = ?', await hashPassword(password), admin.id);
  db.run('DELETE FROM sessions WHERE user_id = ?', admin.id);
  return { loginId: admin.loginId, password };
}
