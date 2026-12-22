#!/bin/sh
# Mac: 더블클릭하면 메뉴가 나온다. 터미널에서는 sh revix-mac.command install 처럼 쓴다.
exec sh "$(dirname "$0")/launcher/unix.sh" "$@"
