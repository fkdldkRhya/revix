import { constants, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, chmodSync } from 'node:fs';
import { copyFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const NAME = /^revix-(\d{4}-\d{2}-\d{2})\.db$/;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// DB는 날짜별로 한 벌씩 남기고, 내용이 바뀌지 않는 이미지는 새로 생긴 것만 한곳에 모은다.
export function createBackup({ db, dataDir, dir = join(dataDir, 'backups'), keep = 14 }) {
  const images = join(dir, 'images');
  let running = null;
  let lastError = null;

  const list = () => (existsSync(dir) ? readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse()
    .map((file) => { const { size, mtime } = statSync(join(dir, file)); return { day: NAME.exec(file)[1], size, createdAt: mtime.toISOString() }; }) : []);

  async function work() {
    mkdirSync(images, { recursive: true, mode: 0o700 });
    const target = join(dir, `revix-${today()}.db`);
    const temp = `${target}.tmp`;
    rmSync(temp, { force: true });
    db.run('VACUUM INTO ?', temp);
    chmodSync(temp, 0o600);
    // DB를 먼저 떠 두면, 거기 적힌 이미지는 모두 이미 파일로 있다.
    const have = new Set(await readdir(images));
    for (const file of await readdir(join(dataDir, 'images'))) {
      if (!/^[0-9a-f]{64}$/.test(file) || have.has(file)) continue;
      const part = join(images, `${file}.tmp`);
      await copyFile(join(dataDir, 'images', file), part, constants.COPYFILE_FICLONE);
      renameSync(part, join(images, file));
    }
    renameSync(temp, target);
    for (const old of list().slice(keep)) rmSync(join(dir, `revix-${old.day}.db`));
  }

  // 겹쳐 부르면 진행 중인 백업을 함께 기다린다.
  const run = () => {
    running ??= work().then(() => { lastError = null; }, (error) => { lastError = error.message; throw error; }).finally(() => { running = null; });
    return running;
  };
  const daily = () => {
    // 오늘 백업이 있는지를 돌려준다. 백업이 없는 날에는 지우는 일을 하지 않도록 부르는 쪽이 이 값을 본다.
    if (list()[0]?.day === today()) return Promise.resolve(true);
    return run().then(() => true, (error) => { console.error('[자동 백업 실패]', error.message); return false; });
  };
  return { run, daily, status: () => ({ dir, keep, lastError, backups: list() }) };
}
