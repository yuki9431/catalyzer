#!/usr/bin/env bash
# マージされた PR に no-deploy ラベルがあるかを出力する。API が失敗したら判定せずに止める(ラベルを黙って無視しない。#583)
set -euo pipefail
repo=$1 sha=$2

fail() { echo "::error::$1 を取得できず、no-deploy ラベルを判定できない(ジョブを再実行する)" >&2; exit 1; }

subject=$(gh api "repos/$repo/commits/$sha" --jq '.commit.message | split("\n")[0]') || fail "コミット"
# マージコミットの2行目以降や PR タイトルには issue 番号が入りうるので、GitHub が付ける位置の番号だけを読む(#535)
if [[ $subject =~ ^Merge\ pull\ request\ \#([0-9]+)\ from\  ]] || [[ $subject =~ \(\#([0-9]+)\)$ ]]; then
  pr=${BASH_REMATCH[1]}
else
  pr=$(gh api "repos/$repo/commits/$sha/pulls" --jq '.[0].number // empty') || fail "コミットの PR"
fi
if [ -z "$pr" ]; then
  echo "no-deploy=false"
  exit 0
fi

labels=$(gh api "repos/$repo/issues/$pr/labels" --jq '.[].name') || fail "PR #$pr のラベル"
if grep -qx 'no-deploy' <<<"$labels"; then
  echo "no-deploy ラベルがある PR #$pr のためビルドしない" >&2
  echo "no-deploy=true"
else
  echo "no-deploy=false"
fi
