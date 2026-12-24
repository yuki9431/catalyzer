#!/usr/bin/env bash
# PR が指定のパスを変えたかを出力する。必須チェックを paths で絞ると、対象外の PR が待ち続けるため
set -euo pipefail
status=0
# PR の checkout はマージコミットで、1つ目の親がマージ先(fetch-depth: 2 が要る)
git diff --quiet HEAD^1 HEAD -- "$@" || status=$?
case $status in
  0) echo "value=false" ;;
  1) echo "value=true" ;;
  *) exit "$status" ;;
esac
