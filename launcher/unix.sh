#!/bin/sh
# Mac과 Linux에서 서버를 설치하고 켜고 끈다. 알맞은 Node.js가 없으면 공식 배포처에서 받아 이 서버만 쓰게 둔다.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
RUNTIME="$HOME/revix-server/runtime"
DIST=https://nodejs.org/dist/latest-v24.x

ok() { "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' >/dev/null 2>&1; }
get() { if command -v curl >/dev/null; then curl -fL --progress-bar -o "$2" "$1"; else wget -q -O "$2" "$1"; fi; }
sum() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }

NODE=$(command -v node || true)
if [ -z "$NODE" ] || ! ok "$NODE"; then NODE="$RUNTIME/bin/node"; fi
if ! ok "$NODE"; then
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) echo '지원하지 않는 운영체제입니다'; exit 1 ;; esac
  case "$(uname -m)" in arm64|aarch64) cpu=arm64 ;; x86_64|amd64) cpu=x64 ;; *) echo "지원하지 않는 CPU입니다: $(uname -m)"; exit 1 ;; esac
  echo 'Node.js 22.13 이상이 없어 공식 배포처에서 내려받습니다.'
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  if ! get "$DIST/SHASUMS256.txt" "$tmp/sums"; then
    echo '인터넷에 연결할 수 없습니다. https://nodejs.org 에서 Node.js LTS를 직접 설치한 뒤 다시 실행하세요.'; exit 1
  fi
  line=$(grep -E "node-v[0-9.]+-$os-$cpu\.tar\.gz\$" "$tmp/sums")
  file=${line##* }
  get "$DIST/$file" "$tmp/node.tar.gz"
  if [ "$(sum "$tmp/node.tar.gz")" != "${line%% *}" ]; then echo '내려받은 파일의 무결성 확인에 실패했습니다. 설치를 중단합니다.'; exit 1; fi
  mkdir -p "$RUNTIME"
  tar -xzf "$tmp/node.tar.gz" -C "$RUNTIME" --strip-components 1
  rm -rf "$tmp"
  trap - EXIT
  if ! ok "$NODE"; then echo '내려받은 Node.js를 이 PC에서 실행할 수 없습니다. 운영체제에 맞는 Node.js 22.13 이상을 직접 설치하세요.'; exit 1; fi
fi
exec "$NODE" --disable-warning=ExperimentalWarning "$ROOT/server/service.mjs" "$@"
