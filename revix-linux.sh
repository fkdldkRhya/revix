#!/bin/sh
# Linux: sh revix-linux.sh 로 메뉴를 열거나 sh revix-linux.sh install 처럼 쓴다.
exec sh "$(dirname "$0")/launcher/unix.sh" "$@"
