import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..', 'skill', 'revix');
const MIN_NODE = 22;

// 개발자 PC에 내려보낼 스킬 파일. 요청 때마다 읽으므로 서버를 재시작하지 않아도 수정이 반영된다.
export async function readSkill() {
  const entries = await readdir(SKILL, { recursive: true, withFileTypes: true });
  const files = await Promise.all(entries
    .filter((entry) => entry.isFile() && /\.(md|mjs)$/.test(entry.name))
    .map(async (entry) => {
      const full = join(entry.parentPath, entry.name);
      const content = await readFile(full);
      return {
        path: relative(SKILL, full).split(sep).join('/'),
        content,
        sha256: createHash('sha256').update(content).digest('hex'),
      };
    }));
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  const version = createHash('sha256').update(files.map((f) => f.path + f.sha256).join('\n')).digest('hex').slice(0, 12);
  return { version, files };
}

const dirsOf = (paths) => [...new Set(paths.map((p) => dirname(p)).filter((d) => d !== '.'))];

export function installSh(origin, paths) {
  return `#!/bin/sh
# revix 스킬 설치 (macOS / Linux)
set -eu
SERVER='${origin}'

if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'Number(process.versions.node.split(".")[0])')" -lt ${MIN_NODE} ]; then
  echo "Node.js ${MIN_NODE} 이상이 필요합니다. https://nodejs.org 에서 설치한 뒤 다시 실행하세요." >&2
  exit 1
fi

DIR="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/revix"
# 처음 설치하는 PC인지는 파일을 덮어쓰기 전에만 알 수 있다.
NEW=''; [ -f "$DIR/scripts/revix.mjs" ] || NEW='--new'
mkdir -p "$DIR"${dirsOf(paths).map((d) => ` "$DIR/${d}"`).join('')}
${paths.map((p) => `curl -fsSL "$SERVER/skill/files/${p}" -o "$DIR/${p}"`).join('\n')}
echo "스킬을 설치했습니다: $DIR"
node "$DIR/scripts/revix.mjs" auto --default $NEW || true

# 이 스크립트는 파이프로 실행되므로 비밀번호는 터미널에서 직접 받는다.
node "$DIR/scripts/revix.mjs" login "$SERVER" </dev/tty
# 화면 캡처 도구를 확인하고, 쓸 브라우저가 없으면 받아 둔다.
node "$DIR/scripts/revix.mjs" doctor --install || true
`;
}

export function installPs1(origin, paths) {
  const win = (p) => p.replaceAll('/', '\\');
  return `# revix 스킬 설치 (Windows PowerShell)
$ErrorActionPreference = 'Stop'
$Server = '${origin}'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node -or [int](node -p 'process.versions.node.split(String.fromCharCode(46))[0]') -lt ${MIN_NODE}) {
  Write-Host 'Node.js ${MIN_NODE} 이상이 필요합니다. https://nodejs.org 에서 설치한 뒤 다시 실행하세요.' -ForegroundColor Red
  return
}

$Base = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$Dir = Join-Path $Base 'skills\\revix'
$New = -not (Test-Path (Join-Path $Dir 'scripts\\revix.mjs'))
New-Item -ItemType Directory -Force -Path $Dir${dirsOf(paths).map((d) => `, (Join-Path $Dir '${win(d)}')`).join('')} | Out-Null
${paths.map((p) => `Invoke-WebRequest -UseBasicParsing "$Server/skill/files/${p}" -OutFile (Join-Path $Dir '${win(p)}')`).join('\n')}
Write-Host "스킬을 설치했습니다: $Dir"
# 처음 설치하는 PC에서만 켠다. 이미 쓰던 PC는 /revix가 한 번 묻는다.
if ($New) { node (Join-Path $Dir 'scripts\\revix.mjs') auto --default --new } else { node (Join-Path $Dir 'scripts\\revix.mjs') auto --default }

node (Join-Path $Dir 'scripts\\revix.mjs') login $Server
if ($LASTEXITCODE -eq 0) { node (Join-Path $Dir 'scripts\\revix.mjs') doctor --install }
`;
}
