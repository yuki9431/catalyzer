#!/usr/bin/env bash
# 標準入力から GCP のエラー ID とそれを含む URL を伏せる。中身はエンコードされたリソースパスで、add-mask では隠れない(#614)
set -euo pipefail
sed -u -E \
  -e 's#https?://[^[:space:]"\\]*(errorId|/troubleshooter)[^[:cntrl:][:space:]"\\]*#[URL は伏せた]#g' \
  -e 's#((error_info_id|errorId)[\\"'\'']*[[:space:]]*[:=][[:space:]]*[\\"'\'']*)[A-Za-z0-9_+/=%.-]+#\1[伏せた]#g'
