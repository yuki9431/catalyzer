#!/usr/bin/env bash
# イメージのタグ(content key)を扱う。タグは git に書かず、ソースと tofu の state から求める
set -euo pipefail
redact="$(cd "$(dirname "$0")" && pwd)/redact-gcp-errors.sh"
cd "$(git rev-parse --show-toplevel)"

fail() { echo "::error::$1" >&2; exit 1; }

# 指定コミットの Dockerfile が COPY するソース + Dockerfile / .dockerignore の git object hash から算出する
key() {
  local rev=$1 dockerfile srcs inputs="" s h
  dockerfile=$(git show "$rev:Dockerfile") || fail "$rev の Dockerfile を読めない"
  srcs=$(grep -E '^COPY ' <<<"$dockerfile" | grep -v -- '--from=' | sed -E 's/^COPY +//; s/[[:space:]]+[^[:space:]]+$//') || fail "Dockerfile に COPY が無い"
  for s in $srcs; do
    h=$(git rev-parse --verify --quiet "$rev:${s%/}") || fail "content key: '$s' が git に存在しない(Dockerfile と不整合)"
    inputs="${inputs}${h}"$'\n'
  done
  inputs="${inputs}$(git rev-parse "$rev:Dockerfile")"$'\n'
  inputs="${inputs}$(git rev-parse --verify --quiet "$rev:.dockerignore" || echo '-')"$'\n'
  printf '%s' "$inputs" | openssl dgst -sha256 -r | cut -c1-16
}

# 稼働中のタグ。infra/app を対象の環境で init 済みであること
deployed() {
  local tag
  tag=$(TF_VAR_env=$1 TF_VAR_image_tag=- tofu -chdir=infra/app show -json 2> >("$redact" >&2) \
    | jq -r '.values.root_module.resources[]? | select(.type == "google_cloud_run_v2_service") | .values.template[0].containers[0].image | sub("^.*:"; "")') \
    || fail "state から稼働中のタグを読めない"
  [[ $tag =~ ^[0-9a-f]{16}$ ]] || fail "稼働中のタグの形式が想定外"
  echo "$tag"
}

# 先端から遡り、イメージがある最初のコミットのタグ(ビルド前・no-deploy の変更は飛ばす)。無ければ稼働中のタグ
resolve() {
  local revs rev tag err checked=" "
  revs=$(git rev-list --first-parent --max-count=20 HEAD) || fail "コミットを辿れない"
  for rev in $revs; do
    tag=$(key "$rev") || exit 1
    [[ $checked == *" $tag "* ]] && continue
    checked="$checked$tag "
    if err=$(gcloud artifacts docker images describe "${TF_VAR_image_uri:?}:$tag" 2>&1 >/dev/null); then
      echo "$tag"
      return
    elif [[ $err != *"Image not found"* ]]; then
      "$redact" <<<"$err" >&2
      fail "イメージの有無を確かめられない"
    fi
    echo "::warning::イメージ $tag は未ビルド。1つ前のソースを見る" >&2
  done
  deployed "$1"
}

case "${1:-}" in
  key) key HEAD ;;
  deployed | resolve) "$1" "${2:?環境(prod か stg)を指定する}" ;;
  *) fail "使い方: image-tag.sh key | deployed <env> | resolve <env>" ;;
esac
