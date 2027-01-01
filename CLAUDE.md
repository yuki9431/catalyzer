# CLAUDE.md

EXVS2IB の戦績分析 Web アプリ。Go（標準 `net/http`）のサーバーが公式サイトから戦績を取得して Firestore に保存し、集計はフロントエンドの JS（Preact）が行う。

## 必要なときに読む文書

全文を読まず grep して該当箇所だけ読む。ファイル名で当たらなければ親ディレクトリ名（`internal/pipeline/` など）で引く。

- `docs/code-map.md` — ファイルごとの役割と制約、分析の流れ、エンドポイント一覧。**既存ファイルを変更する前に、そのファイルか親ディレクトリの行を必ず読む**
- `docs/ci.md` — ワークフロー・デプロイ・Renovate・UI oracle・コンテナイメージの固定
- `docs/tech-notes.md` — スクレイピングの調整値・速報・自動更新・セッション・試合の一意キー
- `docs/wording.md` — 画面の言葉の決まり。**画面・通知の文言を足す・変える前に必ず読む**
- `infra/README.md` — OpenTofu とシークレットの手順 / `docs/design/` — 設計書

## 検証コマンド（oracle）

全て成功してから完了とする。Go の変更は build・test・lint、JS の変更は test-js・lint-js を最低限通す。

- **ビルド**: `go build ./cmd/server`（Docker: `make build`）
- **テスト（Go）**: `go test -race ./internal/...`（Docker: `make test`）
- **テスト（JS）**: `make test-js`（bash と jq が要る）
- **未定義参照（JS）**: `make lint-js`
- **lint**: `golangci-lint run`（無ければ `go vet ./...` を通し、lint は CI で確かめる）
- **フォーマット**: `gofmt -l .`（差分ゼロ）/ `tofu fmt -check -recursive infra`
- **振る舞い**: API・画面の振る舞いを変えたら `verify` skill
- **画面確認**: `make ui-check` は**ローカルで実行せず PR の CI に任せる**。画像の比較はしないので、pass でも色や余白は artifact `ui-check-actual` の画像で確かめる。画面を足したら `tools/ui-check/screens.js` に定義を足す

## 破ると壊れやすい制約

一部だけ。他は `docs/code-map.md`。

- `components/report/` から `app.js` を import しない。`components/notes.js` が import してよいのは popover/parts/ui/lib/notes/analysis/today だけ
- `static/styles/` の `<link>` の順はカスケード順。入れ替えない。色・文字・余白は `tokens.css` の定義を使い、文字は14px以上・主要タップ領域は44px以上
- `new Chart(` は `chart-canvas.js`、外側クリック・Esc の document リスナーは `popover.js` だけに置く
- CSP は `script-src 'self'`。インラインスクリプトを書かない
- クライアントIPは XFF の末尾だけを使う（それより前は詐称できる）
- 戦績は古い順に取得・保存する。保存済みの試合を `MatchID` で照合しない（URL の param が日を跨ぐと変わる）
- 詳細ページの取得は、先頭のバースト区間より後を並列化しない（403 を避けるため。`docs/tech-notes.md`）
- `/analyze` はログイン前にユーザー単位の判定・読み込みをしない（パスワード無しで登録の有無が分かってしまう）
- 試合・相方・メモを返す API はセッション本人の分だけを返す。クエリの `user_key` を信用しない（`/result/{id}` はジョブ ID で引く例外）
- `MatchData` のフィールドを追加・変更して全件キャッシュの再構築が要るなら `pipeline.MatchDataSchemaVersion` を +1 する
- Go の依存は `model` ← `mslist` / `scraper` / `firestore` / `session` ← `passkey` ← `pipeline` / `autorefresh` ← `server` の一方向。`cmd/` は main 関数だけ。`log.Fatal` は起動時だけ。`model` に I/O やビジネスロジックを混ぜず、使われないエクスポート関数は消す

## PR とデプロイ

- **PR のマージは勝手に行わない。** 必ずユーザーの明示的な指示を待つ。例外は `auto-merge.yml` が付ける auto-merge だけ
- develop 向けの PR は、作ると必須チェックの成功後に自動でマージされる（認証・インフラ・CI 設定などを触る PR と draft は除く）。色や余白を画像で確かめる PR・CodeRabbit を呼ぶ PR・作成後に修正を push しうる PR は、作成時に `--label hold` を付け、済んだら外す
- 作業ブランチは `develop` から切り、PR も `develop` 向けに作る。main・develop へ直接 push しない。本番リリースは `develop` → `main` の PR をマージコミットで行う（squash・rebase しない）
- マージすると自動でデプロイされる（develop → stg、main → prod）。`no-deploy` ラベルは既定では付けず、issue には使わない。`infra/app/**` の変更はラベルに関係なくマージで apply され、`infra/shared` は手動で apply する
- レビューは PR 前の `review-loop` を主とし、結果を PR コメントに残す。CodeRabbit は、認証・セッション・パスキー・IAM に触る PR か、テストと生成物を除く差分が500行を超える PR でだけ `@coderabbitai review` で呼ぶ
- サードパーティアクションを追加・変更するときは、リリースページで最新メジャーバージョンを確認する
- ファイルの追加・削除・役割の変更をしたら `docs/code-map.md` と README.md のプロジェクト構成を更新する
- この文書には、毎回要り、コードを読んでも分からないことだけを書く（8,000字以内。CI が検査する）

## 公開リポジトリのルール

- GCP プロジェクト ID・バケット名・サービスアカウント等の識別子を、コード・文書・コミット・PR コメント・CI のログに出さない。環境変数か GitHub Secrets/Variables を使う
- GCP に認証するジョブは auth の前に `.github/scripts/mask-gcp-ids.sh` を実行し、plan は `.github/scripts/tofu-plan-summary.sh` の要約だけを載せる
- IAM はリソース単位の最小権限にする（プロジェクト単位の広いロールを付けない）
