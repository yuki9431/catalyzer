# CI/CD と画面確認

ワークフロー・デプロイ・依存更新・UI oracle を触るときに読む。

## GitHub Actions

- **ブランチ運用**（既定ブランチは `develop`）: 作業ブランチ → `develop`（マージで stg に自動デプロイ）→ `main`（マージで prod に自動デプロイ）。develop→main はマージコミットで行う（squash・rebase しない）。緊急修正は main 向けPRも可（main の変更は、機体データが変わった日の MSリスト更新の develop 向け PR で一緒に戻る。急ぐとき・ワークフローを変えたときは手動で PR を出す）。main・develop へは bot も直接 push しない
- CI: `ci.yml`（main/develop 向けPRのみ。Docker build, golangci-lint, go test -race + coverage, JS test, JS の未定義参照の検査（`tools/lint/`。`make lint-js`）, CLAUDE.md の文字数検査 `claude-md-size`, MSリストの検証）
- Build: `build.yml`（develop/mainへのpush時。develop→stg、main→prod。イメージビルド&プッシュ（content key が同じなら stg で検証済みイメージを再利用）→ deploy.yml 呼び出し。ラベル `no-deploy` でスキップ（判定は `.github/scripts/no-deploy-label.sh`。GitHub API が失敗したら黙ってビルドせず、ジョブを失敗させる）。手動実行は main なら prod、develop は stg。environment `stg` は main・develop だけなので作業ブランチからは実行できない）
- Deploy: `deploy.yml`（`infra/app/**` の変更の push（develop→stg、main→prod）or build.yml からの `workflow_dispatch` → `tofu apply`。イメージのタグは git に書かず `.github/scripts/image-tag.sh` が求める: ブランチ先端から遡り、イメージがある最初のコミットのタグを使う（ビルド前・`no-deploy` の変更は飛ばす）。20コミット以内に無ければ state にある稼働中のタグ。手元の `make tofu-app-*` は常に稼働中のタグを使い、イメージを変えない。そのため `no-deploy` で入れた変更も、イメージが既にあれば次の deploy で出る。refresh 付きで実物を読み直してから適用する（手元の plan・apply も同じ）。prod の手動実行は main から、stg は main・develop からのみ）
- 新しいイメージが前提の設定変更（Job の command・ポート等）は、イメージの PR と分けて後から入れる（同じマージだと、`infra/app/**` の push の deploy が先に古いイメージで当たる）
- CI は軽微な変更でも飛ばせない（`build`・`lint-go`・`test-js`・`check`・`plan` を必須にするため）
- 自動マージ: `auto-merge.yml`（yuki9431 の develop 向け PR に GitHub 標準の auto-merge を付ける。必須チェックが全部成功すると GitHub がマージコミットで入れる。付けないのは draft、`hold`・`needs-decision` ラベル、手動マージに限るパス（`.github/scripts/auto-merge-judge.js` の `PROTECTED`）を触る PR。push・ラベル・マージ先の変更のたびに判定し直し、条件を外れたら外す（人が押した分は、push かマージ先の変更があったときだけ外すので、見直して押し直す）。1件だけ止めるときは `hold` を付ける（Disable auto-merge を押しても次の判定で付き直す）。理由は job summary に出る。判定に失敗した PR を止めるため `auto-merge` ジョブも必須チェックにする。失敗したらそのジョブを再実行する（ラベルやタイトルの変更で動かし直すと、push で起きた判定だと分からず、人が押した分が外れない）。PR のコードは checkout も実行もしない。止めるときは先に ruleset `require-pr-and-ci` から `auto-merge` を外し、`gh workflow disable auto-merge.yml` を実行する（逆だと全 PR が待ち続ける））
- UI Check: `ui-check.yml`（main/develop 向けの全PRで動き、`static/`・`tools/ui-check/`・`ui-check.yml` の変更が無ければすぐ成功で終わる（必須チェックを `paths` で絞ると対象外の PR が待ち続けるため、`.github/scripts/changed.sh` でジョブの中で判定する）。ubuntu-26.04 の3台で全画面を分担して撮影・検査し（`screens` ジョブ。台数は matrix の `shard` で変える。減らすときは時間切れ `UI_CHECK_TIMEOUT_MS`（既定5分）も見る）、必須チェックの `check` が全台の成功を確かめる。撮った画像は成功時も1つの artifact `ui-check-actual` にまとめる）
- AIレビュー: PR 前の `review-loop`（Claude の reviewer）を主とする。CodeRabbit は、認証・セッション・パスキー・IAM に触る PR か、テストと生成物を除く差分が500行を超える PR でだけ `@coderabbitai review` とコメントして呼び、上限に当たったら待たない。画像・`data/` の生成データ・同梱ライブラリ・`go.sum`・`infra/app/*.tfvars` は読まない）
- Infra CI: `infra-ci.yml`（全PRで動き、infra/配下・`.github/scripts/`・自身の変更が無ければすぐ成功で終わる。変更時に `tofu fmt -check` と shared + app(prod/stg)の `tofu plan`（PR 用の身元は全リソースを読めないので `-refresh=false`、state に書けないので `-lock=false`）。PR コメントは `.github/scripts/tofu-plan-summary.sh` が出す変更件数とリソースのアドレスだけ（公開 repo に識別子を出さない）。infra-ci・build・deploy のジョブログは `.github/scripts/mask-gcp-ids.sh` でプロジェクト ID・番号をマスク。infra-ci・deploy の `tofu` の出力と `image-tag.sh` の gcloud のエラーは `.github/scripts/redact-gcp-errors.sh` に通し、GCP のエラー ID（エンコードされたリソースパス）とその URL を伏せる。`.github/scripts/` のシェルのテストは `scripts.test.js`）
- MSリスト更新: `update-mslist.yml`（毎日03:00 JST の指定だが、起動は数時間遅れることが多い。月曜以外はランダムスリープ。全国平均を書き換えるのは月曜の正午までに動いたときだけ。公式サイトは日本以外の IP を拒否するため、取得は東京の Cloud Build（実行 SA `mslist-build`、ログイン情報は Secret Manager）で行い、結果をバケット経由で受け取る。変更時に main 向けと develop 向けの PR を自動作成・マージし、prod と stg に反映。develop 向けが衝突したらジョブが失敗するので手動で解消する）
- 依存更新: Renovate（`renovate.json5`）。`renovate.yml` が毎時、自前の GitHub App のトークンで実行する（秘密鍵は environment `renovate`。develop のみ。設定手順は infra/README.md）。公開から7日経った版だけ develop 向けに PR を作る（セキュリティ修正も7日待つ。App の鍵・トークンを受け取る `actions/create-github-app-token`・`renovatebot/github-action` は30日待つ。公開日時が取れない `golang`・`renovate/renovate` のイメージと OpenTofu の provider は待たない）。同じ版の digest だけの更新は PR を作らない。minor/patch は CI 緑で Renovate 自身が develop に自動マージし、major と OpenTofu の provider・Renovate 本体のイメージは手動マージ（prod へは develop→main の PR で人が出す）。待ち中・保留中の更新は Dependency Dashboard の issue に並ぶ
- **サードパーティアクションを追加・変更する際は、GitHubリポジトリのリリースページで最新メジャーバージョンを確認すること。** 古いバージョンを指定するとNode.js非推奨警告やエラーが発生する（過去に複数回発生）。

## UI oracle

- **画面確認（UI oracle）**: `make ui-check`（全画面をライトで、代表の画面（`screens.js` の `DARK_SCREENS`。ダークの見た目を変えた画面が無ければ足す）はダークでも、実Chromeで開いて撮影し、console エラーと14px 未満の文字・主要タップ領域の44px 未満・画面内に見えない要素(`inview`)・画面内に見えるべきでない要素(`outview`)・在ってはいけない要素(`absent`)・スクロール中の固定高さ(`fixedMax`)・行が1段に収まるか(`oneRow`)を検出。UI を変えたら必須。画像の比較はしないので、色や余白の崩れは CI が artifact `ui-check-actual` に上げる画像で見る。**ローカルでは実行しない**。画面確認は PR の CI に任せ、失敗したら CI のログと artifact の画像で直す（画面定義を足したら `tools/ui-check/screens.test.js` は test-js で手元でも通す）。Chrome が既定パス(macOS の Google Chrome)に無い場合は `CHROME_PATH` で指定する）

## コンテナイメージ

- マルチステージDockerfile: `golang:<Go のパッチ版>-alpine<Alpine の版>` でビルド、`alpine:<パッチ版>` で実行(版は Dockerfile が正。Renovate が更新する)
- コンテナイメージは `<タグ>@sha256:<digest>` で固定する。digest は Renovate が付け（`docker:pinDigests`）、版の更新と一緒に書き換える。同じタグの digest だけの更新は取り込まないので、タグはパッチ版まで書く（修正は版の更新で入る。Alpine のマイナーは接尾辞が変わるため手で上げる）。タグの無い `gcr.io/cloud-builders/docker` は更新が届かないので手で上げる。Makefile・workflow に新しいイメージを足したら `renovate.json5` の regex manager に名前を足す
