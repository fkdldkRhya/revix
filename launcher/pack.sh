#!/bin/sh
# 다른 PC에 옮길 서버 설치 파일을 만든다. 이 PC의 계정, 이력, 설정은 넣지 않는다.
set -eu
cd "$(dirname "$0")/.."
npm ci --omit=dev --ignore-scripts >/dev/null
out="$(pwd)/revix-server.zip"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/revix"
cp -R server skill launcher node_modules package.json package-lock.json README.md LICENSE revix-windows.cmd revix-mac.command revix-linux.sh "$tmp/revix/"
chmod +x "$tmp/revix/revix-mac.command" "$tmp/revix/revix-linux.sh"
rm -f "$out"
(cd "$tmp" && zip -qrX "$out" revix -x '*.DS_Store')
echo "$out"
