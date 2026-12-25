# CLAUDE.md

このファイルは、Claude Code (claude.ai/code) がこのリポジトリで作業する際のガイドです。

## プロジェクト概要

catalyzer は、EXVS2IB（機動戦士ガンダム エクストリームバーサス2 インフィニットブースト）の戦績分析Webアプリ。公式サイトから対戦データをスクレイピングし、Firestoreに保存、フロントエンドのJS分析関数でレポートを生成する。

## 必要なときに読む文書

全文を読まず grep して該当箇所だけ読む。ファイル名で当たらなければ親ディレクトリ名（`internal/pipeline/` など）で引く。

- `docs/code-map.md` — ファイルごとの役割と制約、エンドポイント一覧。**既存ファイルを変更する前に、そのファイルか親ディレクトリの行を必ず読む**
- `docs/ci.md` — `.github/` 配下のワークフロー・デプロイ・Renovate・UI oracle・コンテナイメージの固定
- `docs/tech-notes.md` — スクレイピングの調整値・速報・自動更新・セッション・試合の一意キー
- `infra/README.md` — OpenTofu とシークレットの手順 / `docs/design/` — 設計書

## 検証コマンド（oracle）— 自律ループの生命線

明示宣言が自動検出より常に優先される。変更は必ずこれらで裏を取り、全て成功したことを確認してから完了とする。

- **ビルド**: `make build`（Docker）/ 直接: `go build ./cmd/server`
- **テスト（Go）**: `make test` / 直接: `go test -race ./internal/...`
- **テスト（JS）**: `make test-js` / 直接: `node --test 'static/__tests__/*.test.js' 'tools/ui-check/*.test.js' '.github/scripts/*.test.js'`（`.github/scripts` のテストは bash と jq が要る）
- **未定義参照（JS）**: `make lint-js`
- **画面確認（UI oracle）**: `make ui-check`。UI を変えたら必須だが、**ローカルでは実行せず PR の CI に任せる**。失敗したら CI のログと artifact `ui-check-actual` の画像で直す。**画像の比較はしないので、pass でも色や余白の崩れは artifact の画像を見て確かめる**。画面を足したら `tools/ui-check/screens.js` に定義を足し、test-js を通す
- **lint**: `golangci-lint run`
- **フォーマット**: `gofmt -l .`（差分ゼロが正）/ HCL は `tofu fmt -check -recursive infra`（exit 0 が正）
- **実行/動作確認**: `make restart`（ビルド＆起動。http://localhost:8080 。`PORT=3000` を前置してポート変更。`make run` はビルド済みイメージの起動だけ）/ 直接: `PORT=8080 go run cmd/server/main.go`

完了条件の既定値: 上記が全て成功していること（UI oracle は PR の CI の結果で判定する）。Go の変更は build+test+vet/lint、JS の変更は test-js と lint-js を最低限通す。

その他のコマンド:

```bash
make stop                             # コンテナ停止
make ui-preview                       # サンプルデータで画面を見る（http://127.0.0.1:8090/__preview/）
FIRESTORE_DATABASE=exvs-analyzer make extract-grades  # 未登録グレードURLの抽出（要 ADC）
# OpenTofu（先に `source infra/.envrc`。state と plan は KMS で暗号化しており ADC で復号する）
make tofu-shared-plan                 # shared の plan（refresh 付き）
make tofu-shared-apply                # shared の apply（CI は shared を apply しない）
STACK=prod make tofu-app-plan         # app の plan（STACK=prod|stg は必須）
STACK=stg make tofu-app-apply         # app の apply（通常は deploy.yml。手元は最新を pull してから）
```

## アーキテクチャ

Go HTTPサーバーによる**非同期ジョブパイプライン**（最大同時実行数: 3）:

```
ブラウザ → POST /analyze → ジョブ作成（pending）
  → バンナムIDでログイン → 403ブロック・自動更新の lease を判定（ログイン前にユーザー単位の判定・読み込みをしない）
  → Firestoreから既存matchesを読み取り → 速報マッチデータ生成
  → Collyで新規戦績をスクレイピング（状態: scraping）
  → data/ms_list.jsonからMS名・コストを補完
  → Firestoreにmatches/tag_partners書き込み（タイムラインはmatchesに埋め込み）
  → 全matchesからMatchData JSON生成（状態: done）
クライアントは GET /status/{id} でポーリング後、GET /result/{id} で結果取得
フロントエンドがIndexedDBにmatchesを保存し、JS分析関数で統計を計算・表示
```

- `cmd/` — エントリポイントと運用CLI（main 関数のみ）
- `internal/` — `scraper`（取得・ログイン）/ `pipeline`（分析ジョブ）/ `server`（HTTP）/ `firestore` / `session` / `passkey` / `autorefresh` / `geoip` / `model`（型）ほか
- `static/` — フロントエンド。`app.js`（エントリ）/ `components/`（Preact の画面）/ `analysis/`（集計の純粋関数）/ `lib/`（純粋ロジック・IndexedDB）/ `styles/`
- `tools/ui-check/` — UI oracle / `data/` — 静的データ（生成物を含む）/ `infra/shared`・`infra/app` — OpenTofu

破ると壊れやすい制約（一部だけ。他は `docs/code-map.md`）:

- `components/report/` から `app.js` を import しない。`components/notes.js` が import してよいのは popover/parts/ui/lib/notes/analysis/today だけ
- `static/styles/` の `<link>` の順はカスケード順。入れ替えない。色・文字・余白は `tokens.css` の定義を使い、文字は14px以上・主要タップ領域は44px以上
- `new Chart(` は `chart-canvas.js`、外側クリック・Esc の document リスナーは `popover.js` だけに置く
- クライアントIPは XFF の末尾だけを使う（それより前は詐称できる）
- 戦績は古い順に取得・保存する。保存済みの試合を `MatchID` で照合しない（URL の param が日を跨ぐと変わる）
- 詳細ページの取得は、先頭のバースト区間より後を並列化しない（同時1・待機ありで 403 を避けている。`docs/tech-notes.md`）
- 試合・相方・メモを返す API はセッション本人の分だけを返す。クエリの `user_key` を信用しない（`/result/{id}` はジョブ ID で引く例外）
- `MatchData` のフィールドを追加・変更して全件キャッシュの再構築が要るなら `pipeline.MatchDataSchemaVersion` を +1 する
- サードパーティアクションを追加・変更するときは、リリースページで最新メジャーバージョンを確認する

Go 1.26（標準 `net/http`）、Firestore、Cloud Run、OpenTofu。

## PR運用ルール

- **PRのマージは絶対に勝手に行わない。** 必ずユーザーの明示的な指示を待つ
- 作業ブランチのPRは `develop` 向けに作る。本番リリースは `develop` → `main` のPRで、マージコミットで行う（squash・rebase しない）
- main・develop へは直接 push せず PR で入れる（bot も同じ）。main への緊急修正は、機体データが変わった日の MSリスト更新の PR で develop に戻る。急ぐときは手動で PR を出す
- PRの `no-deploy` ラベルはデフォルトでは付けない（develop マージで stg、main マージで prod に自動デプロイされる）。止めるのは build だけで、イメージが既にあるリリース PR では `infra/app/**` を含むと新しいイメージも出る。`infra/app/**` の変更はラベルに関係なくマージで apply される。新しいイメージが前提の設定変更(Job の command・ポート等)は、イメージの PR と分けて後から入れる(同じマージだと push の deploy が先に古いイメージで当たる)
- CI は軽微な変更でも飛ばせない（`build`・`lint-go`・`test-js`・`check`・`plan` を必須にするため）
- レビューは PR 前の `review-loop`（Claude の reviewer）を主とし、結果を PR コメントに残す。CodeRabbit は、認証・セッション・パスキー・IAM に触る PR か、テストと生成物を除く差分が500行を超える PR でだけ `@coderabbitai review` で呼ぶ。上限に当たったら待たない
- **issueを作成する際は `no-deploy` ラベルを付けない。** PR専用のラベル
- デプロイは `no-deploy` なしでPRをマージ、または `gh workflow run build.yml --ref <main|develop>` で手動実行（main は prod、develop は stg）
- **ファイルの追加・削除・役割の変更をしたら `docs/code-map.md` と README.md のプロジェクト構成を更新する。** CLAUDE.md には毎回要る規則だけを書き、8,000字以内に保つ（CI が検査する）

## Goコーディング規約

- **パッケージの責務を明確に分離する。** 1パッケージ1責務。型定義パッケージにI/Oやビジネスロジックを混ぜない
- **`cmd/`にはmain関数のみ。** ロジックは`internal/`に置く
- **`log.Fatal`はmain関数の初期化時のみ使用可。** リクエスト処理中は`return error`でハンドリングする
- **エラーは`fmt.Errorf("文脈: %w", err)`でラップして返す。** 呼び出し元でハンドリングできるようにする
- **未使用のエクスポート関数は削除する。** テストでしか使われない関数はエクスポートしない
- **循環依存を作らない。** 依存は`model` ← `mslist` / `scraper` / `firestore` / `session` ← `passkey` ← `pipeline` / `autorefresh` ← `server`の一方向
- **構造体のフィールド名はGoの命名規則（PascalCase）に従う。** スネークケースは使わない
- **テストは対象パッケージと同じディレクトリに置く。** `xxx_test.go`で`package xxx`を使う
- **`go vet`（または`golangci-lint run`）と`make build`がパスすることを確認してからコミットする**

## セキュリティルール

- **GCPプロジェクトID、バケット名、サービスアカウント等のインフラ識別子をコードやドキュメント（CLAUDE.md・docs/）にハードコードしない。** 環境変数またはGitHub Secrets/Variablesを使うこと。
- **IAM権限は最小権限の原則を徹底する。** プロジェクトレベルの広範なロール（例: `roles/storage.admin`）ではなく、バケット単位・リソース単位で必要最低限のロール（例: `roles/storage.objectUser`）を付与すること。
- 公開リポジトリのため、コミット履歴にも残ることを意識する。
- PR コメントと CI のジョブログにも識別子を出さない。plan は `.github/scripts/tofu-plan-summary.sh` の要約だけを載せ、GCP に認証するジョブは auth の前に `.github/scripts/mask-gcp-ids.sh` を実行する（隠れるのはプロジェクト ID と番号だけ）
- CSP: `script-src 'self'`（インラインスクリプト禁止）、`style-src 'self' 'unsafe-inline'`
