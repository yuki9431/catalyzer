# 技術情報の詳細

スクレイピング・自動更新・セッション・試合キーを触るときに読む。

- **OpenTofu (HCL)** でインフラ管理（`infra/README.md`）
- ストレージはFirestore（環境変数 `FIRESTORE_DATABASE` で指定）、ユーザーキーは SHA256(email)[:8] の16進数
- Cloud Runデプロイ、`PORT` 環境変数（デフォルト 8080）
- 戦績は**古い順**に取得する（日別一覧・日内の試合とも）。403 で途中終了したときは古い側から途切れず取れた分だけを保存し、次回はその続きから取る（#456）
- 詳細ページ取得は**二段ペーシング**。先頭のバースト区間を並列・無遅延で取得し速報を早く表示、以降のスロットル区間は同時リクエスト数1で直列＋待機しレート制限(403)を回避する。環境変数で調整可能（未設定時は既定値）:
  - `SCRAPER_BURST_COUNT`: バースト区間の件数。0でバースト無効（既定 100）
  - `SCRAPER_BURST_PARALLELISM`: バースト区間の最大同時リクエスト数（既定 3）
  - `SCRAPER_THROTTLE_DELAY_MS`: スロットル区間の各リクエスト完了後の待機ms（既定 900）
  - `SCRAPER_MAX_DETAIL`: 詳細取得件数の上限（古い順の先頭N件）。0または未設定で無制限（既定 0）
  - 例（バースト無効・全件低レート）: `SCRAPER_BURST_COUNT=0 SCRAPER_THROTTLE_DELAY_MS=1200`
- 速報レポートは初回 `prelimFirstBatchSize`(5)試合、以降 `prelimBatchSize`(20)試合ごとに段階更新される（`onBatchReady`→`PreliminaryVersion++`、フロントがポーリングで再描画）
- 自動更新(#288): prod のみ有効。サービスの env `AUTO_REFRESH_JOB`/`AUTO_REFRESH_AUDIENCE`/`AUTO_REFRESH_INVOKER`/`AUTO_REFRESH_PASSPHRASE_HASH`/`AUTO_REFRESH_OPEN` は infra/app が設定（未設定の環境は有効化 POST が503・tick が404・状態取得 GET が200で available:false・touch が200で status:"off"）。合言葉は `go run ./cmd/hash-passphrase` でハッシュを作り `infra/app/main.tf` の `local.auto_refresh.passphrase_hash` に書く PR を出す（平文で置く判断。一般ユーザーを除けるだけでよい）。設計は `docs/design/2026-10-05-auto-refresh.md`
- セッション保持機能: `SESSION_ENCRYPTION_KEY`（64文字hex、AES-256-GCM鍵）設定時に有効化。設定されているのに不正なら起動を失敗させる（未設定は機能無効で起動）。鍵は Secret Manager（prod/stg で別の Secret。`infra/shared/resources.tf`）に置き、infra/app の `local.session_key.version`（`main.tf`）で版を固定して参照する（ローテーションは版を追加（手順は infra/README.md）→その版を変える PR→デプロイ後に旧版を destroy）。バンナムCookieJarを暗号化してFirestoreに保存し、次回アクセス時にパスワード不要で再分析。catalyzer_session Cookie（HttpOnly/Secure/SameSite=Strict、30日有効。`GET /session` のたびに Cookie と `expire_at` を30日延ばすので、30日以内に開けば失効しない）でセッション識別。試合データはIndexedDBにキャッシュし即時表示。Firestoreのセッションドキュメントは `expire_at`（最後に延ばした時点+30日）フィールドのTTLポリシー（`infra/shared/resources.tf`）で自動削除され、Cookie失効後に浮いたセッションが残らない
- 試合の一意キーは詳細ページURL由来の `MatchID`（`model.DatedScore.GroupKey()` に一元化）。MatchID未設定のlegacyデータは分精度日時にフォールバックする（#358。実データでは同じ分に試合は1つで、同一分の区別は保険）。詳細URLの param は日を跨ぐと変わるため、保存済みの試合を MatchID で照合しない（差分取得の since は保存済みの最新日時ちょうど。#522）
