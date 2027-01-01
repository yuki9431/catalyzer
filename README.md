<p align="center">
  <img src="static/logo.svg" alt="catalyzer" width="400">
</p>

<p align="center">
  機動戦士ガンダム EXTREME VS.2 INFINITE BOOST の戦績を多角的に分析するWebアプリケーション。
</p>

## 分析機能

### 総合
- 勝率・与被ダメ比・K/D比・EXダメなどをタブごとの要約と行リストで見られるレポート
- 勝利時/敗北時の傾向比較（レーダーチャート）
- 機体別の勝率比較（全国平均と比較）
- 各分析の要点（時間帯・曜日・シーズン・覚醒・先落ち/後落ちなどの数値比較）

### 立ち回り
- 被撃墜と勝率の関係（自分×相方の2軸）
- 先落ち/後落ち分析・順落ち分析（自機・僚機が順不同で15秒以内に続けて撃墜された試合を、順落ち（試合継続）/順落ち（そのまま負け）/順落ちなしに分けた勝率）
- ダメージ貢献率
- 試合時間と勝率（30秒刻み＋タイムアップ。勝ち/負けの平均試合時間）

### 覚醒
- 覚醒回数・覚醒タイプ別傾向・覚醒タイミング
- クロスバーストと勝率（自機と僚機の両方が覚醒した試合を、覚醒の時間が重なったかで分けた勝率）
- 覚醒が切れた直後の被撃墜と勝率（覚醒が切れてから10秒以内に被撃墜/覚醒中に被撃墜/どちらもなしで分けた勝率）
- OLスタンバイの順番と勝率（自分と相手の両方がOLスタンバイになった試合を、相手より先/後に分けた勝率）

### 相性
- 敵機との相性・僚機との相性
- 相手の階級別勝率（相手2人の階級の平均で7段に分け、相方の階級で絞り込み）
- 相手の地域別勝率（都市部と地方の比較。開くと地域ごとの試合数・プレイヤー数・勝率）
- 固定相方（タッグ相方ごとの詳細分析。レーダーチャート比較、使用機体内訳）
- 編成別勝率・コスト編成別勝率

### 時間帯
- 時間帯別・曜日別（平日vs土日）・日別の勝率推移（チャート＋テーブル）
- シーズン別分析（前半/後半の推移チャート付き）

### その他
- 期間指定（プリセット＋カスタム日時指定）
- 使い方ガイド（おすすめの使い方と、分析ごとの見方・使う場面。画面を初めて開いたときに、見る場所を照らす案内も出す）

## プロジェクト構成

```
.
├── cmd/
│   ├── server/
│   │   └── main.go                # エントリポイント（サーバー起動のみ）
│   ├── update-mslist/
│   │   └── main.go                # MSリスト更新CLI
│   ├── delete-recent-matches/
│   │   └── main.go                # 指定ユーザーの最新N日間の戦績削除CLI
│   ├── extract-grades/
│   │   └── main.go                # Firestoreから未登録グレードURL抽出CLI
│   ├── update-geoip-apnic/
│   │   └── main.go                # 国別制限の補完リスト(data/jp_apnic_ipv*.csv)更新CLI
│   ├── auto-refresh/
│   │   └── main.go                # 自動更新の Cloud Run Job
│   └── hash-passphrase/
│       └── main.go                # 自動更新の合言葉ハッシュ生成CLI
├── internal/
│   ├── model/
│   │   └── types.go               # 型定義のみ（PlayerScore, MSInfo等）
│   ├── mslist/
│   │   └── mslist.go              # MSリストの読み書き・マージ
│   ├── gradelist/
│   │   └── gradelist.go           # グレードリストの読み込み・未知URL検出
│   ├── scraper/
│   │   ├── scraper.go             # スクレイピング処理
│   │   ├── classrecord.go         # 戦績ページのクラスマッチ通算戦績取得
│   │   └── login.go               # ログイン処理
│   ├── firestore/
│   │   ├── client.go              # Firestoreクライアント初期化
│   │   ├── notes.go               # メモの読み書き
│   │   ├── trophies.go            # ミッションのトロフィーの読み書き
│   │   ├── scores.go              # 戦績（matches）の読み書き
│   │   ├── tag_partners.go        # 固定相方データの読み書き
│   │   └── users.go               # ユーザーデータの読み書き
│   ├── autorefresh/               # 自動更新（合言葉・Job起動・差分取り込み）
│   ├── pipeline/
│   │   └── pipeline.go            # 分析パイプライン（Job管理・実行・JSON生成）
│   ├── geoip/                     # 国別アクセス判定（CC0許可リストの二分探索）
│   └── server/
│       ├── server.go              # HTTPサーバー・API
│       ├── ratelimit.go           # IPベースレート制限・クライアントIP解決
│       ├── geoblock.go            # 国別アクセス制限（日本のみ許可）
│       ├── basicauth.go           # Basic認証ミドルウェア
│       ├── block403.go            # 403時の一時ブロック管理
│       ├── notes.go               # メモAPI
│       └── trophies.go            # ミッションのトロフィーAPI
├── static/
│   ├── index.html                 # フロントエンドHTML骨格
│   ├── styles/                    # CSS（tokens.css に色・文字・余白の定義とライト配色、parts.css に共通部品、他は画面ごと。全16ファイル）
│   ├── theme-init.js              # テーマの初期適用と切替（<head> で同期実行）
│   ├── app.js                     # フロントエンドのエントリ（ジョブ制御・フォーム配線・セッション復元）
│   ├── analysis/
│   │   ├── stats.js               # 統計分析関数（時間帯/曜日/敵相性等）
│   │   ├── patterns.js            # 試合の展開（負け筋）の定義一覧（ミッション判定・試合一覧が共用）
│   │   ├── coach.js               # 勝率アップミッションの診断
│   │   ├── today.js               # 今日(無ければ最後に遊んだ日)と前回プレイした日の比較
│   │   ├── report-export.js       # AIエージェントに渡すレポート（期間・機体で絞った集計の Markdown。固定相方以外の名前は出さない）
│   │   └── classrecord.js         # 通算戦績の整形（通算K/D）
│   ├── components/
│   │   ├── ui.js                  # 汎用UIコンポーネント（Tips/Table等）
│   │   ├── classrecord.js         # モバイル総合戦歴ビュー（その他から開く）
│   │   ├── home.js                # ホーム画面（前回との比較・勝率アップミッション）
│   │   ├── charts.js              # Chart.jsグラフ・レポートセクション・勝率の行リスト（WinRateRowList）
│   │   ├── chart-canvas.js        # ChartCanvas・軸/凡例/色ヘルパ
│   │   ├── popover.js             # 共通ポップオーバー（開閉・外側クリック・Esc）と全画面の層 Layer
│   │   ├── notes.js               # メモ（取得・書くシート・試合詳細・相性タブの一覧・メモタブ・ホームのピン留め）
│   │   ├── guide.js               # 使い方ガイド（画面ごとの案内と説明）
│   │   ├── trophies.js            # ミッションのトロフィー（獲得の知らせ・集める棚・棚からの挑戦）
│   │   ├── shell.js               # AppShell（絞り込み行を隠す上部バー・本文・下部タブバー・ホーム画面アプリの引っ張り再分析）と下部タブ5種（ホーム・レポート・試合一覧・メモ・その他）、その他画面（再分析・自動更新とパスキーの設定・総合戦歴への入口を含む）
│   │   ├── parts.js               # 共通部品（Chip/ToggleGroup/Summary/RowList/Notice/BackButton。Notice は操作ボタン付き）
│   │   └── report/                # レポート画面（report.js・controls.js・各タブ Pane）
│   ├── lib/
│   │   ├── db.js                  # IndexedDBキャッシュ
│   │   ├── autorefresh.js         # 自動更新の純粋ロジック（差分の起点・取り込み可否・定期取得の開始停止・状態の文言）
│   │   ├── format.js              # 書式・色分け
│   │   ├── topbar.js              # 上部バーの純粋ロジック（引っ張り再分析・絞り込み行の隠す/出す）
│   │   ├── runlock.js             # 分析の多重起動ロック
│   │   ├── play-day.js            # プレイ日（朝5時区切り・JST）の計算
│   │   ├── scope.js               # 期間・対戦形式を全画面で共有するための変換
│   │   ├── tabseen.js             # 下部タブの更新の点（最後に見たときの値との比較）
│   │   ├── layer-history.js       # 全画面の層とブラウザの履歴を揃える（戻る操作で層を閉じる）
│   │   ├── launch.js              # 起動経路の判定（再読み込み・ホーム画面アプリ・再分析の抑止）
│   │   ├── request.js             # 分析の API 呼び出しと失敗の文言
│   │   ├── progress.js            # 分析の進み具合の段階判定（読み込み/取得/集計）
│   │   ├── userkey.js             # ユーザーキーの導出（サーバーの model.UserKey と同じ）
│   │   ├── notes.js               # メモの純粋ロジック（抽出・下書き・検証・ピン留め・機体の選択肢）
│   │   ├── guide.js               # 画面ごとの案内を見たかの記録
│   │   ├── guide-text.js          # 使い方ガイドの文章
│   │   ├── trophies.js            # トロフィーの純粋ロジック（段階・種類ごとの棚・端末への保存）
│   │   ├── passkey.js             # パスキーの純粋ロジック（登録・解除結果の通知文言・設定行）
│   │   ├── text.js                # 文字列検索の照合用の正規化（全角半角・大小文字・ひらがなカタカナを区別しない）
│   │   └── theme.js               # canvas/Chart.js 用に CSS 定義を読む themeReader
│   ├── __tests__/                 # JSユニットテスト（Node.js組み込みテストランナー。contrast.test はダーク・ライトのコントラスト、typography.test は14px 下限を検査）
│   │   ├── stats.test.js          # stats.js テスト
│   │   ├── coach.test.js          # coach.js テスト
│   │   ├── patterns.test.js       # patterns.js テスト
│   │   ├── streak.test.js         # 連勝数（match.js の winStreaks）テスト
│   │   ├── today.test.js          # today.js テスト
│   │   ├── tabseen.test.js        # tabseen.js テスト
│   │   ├── format.test.js         # format.js テスト
│   │   ├── db.test.js             # db.js テスト
│   │   ├── search.test.js         # search.js テスト
│   │   ├── classrecord.test.js    # classrecord.js テスト
│   │   ├── popover.test.js        # popover.js テスト
│   │   ├── chart-canvas.test.js   # chart-canvas.js テスト
│   │   ├── skeleton-actions.test.js # Skeleton/AppShell/MoreView への props 渡し忘れ検査
│   │   ├── helpers/fake-dom.js    # 描画結果を調べるテスト用の DOM のまね
│   │   ├── shell.test.js          # タブ定義と画面状態の読み出し・MoreView の描画結果
│   │   ├── autorefresh.test.js    # autorefresh.js テスト
│   │   ├── topbar.test.js         # topbar.js テスト
│   │   ├── runlock.test.js        # runlock.js テスト
│   │   ├── app-wiring.test.js     # app.js の配線（再構築のロック・定期取得の touch なし）の静的検査
│   │   ├── calendar.test.js       # ui.js のカレンダーが開く月（タイムゾーン違い）のテスト
│   │   ├── scope.test.js          # scope.js テスト
│   │   ├── layer-history.test.js  # layer-history.js テスト
│   │   ├── launch.test.js         # launch.js テスト
│   │   ├── request.test.js        # request.js テスト
│   │   ├── progress.test.js       # progress.js テスト
│   │   ├── userkey.test.js        # userkey.js テスト
│   │   ├── notes.test.js          # lib/notes.js テスト
│   │   ├── guide.test.js          # 使い方ガイドのテスト
│   │   ├── wording.test.js        # 画面の言葉が docs/wording.md の決まりに沿うかの静的検査
│   │   ├── trophies.test.js       # lib/trophies.js テスト
│   │   ├── passkey.test.js        # lib/passkey.js テスト
│   │   ├── text.test.js           # lib/text.js テスト
│   │   ├── report-export.test.js  # レポート出力（report-export.js）の見出し・名前の不在・サイズのテスト
│   │   ├── summary.test.js        # レポート要約（summary.js）の指標・目安テスト
│   │   ├── surface.test.js        # .panel/.kpi/.card に影・角丸が無いこと・scroll リスナが shell.js だけにあることの静的検査
│   │   ├── theme-init.test.js     # theme-init.js・FOUC 構造テスト
│   │   └── theme.test.js          # theme.js・トークン参照テスト
│   ├── logo.svg                   # ロゴ
│   ├── favicon.svg                # ファビコン（SVG）
│   ├── htm-preact-standalone.js   # htm + Preactライブラリ
│   └── chart.umd.min.js          # Chart.jsライブラリ
├── tools/ui-check/                # UIプレビュー（サンプルデータ）と画面確認スクリプト（全画面をライト、代表の画面をダークでも撮影。依存ゼロ・要Chrome）
├── tools/lint/                    # JSの未定義参照の検査（ESLint の no-undef だけ。CI と手元だけで使う）
├── data/
│   ├── ms_list.json               # 機体名・コストマッピング
│   └── grade_list.json            # 階級画像URL→階級名・グレードマッピング
├── infra/
│   ├── .opentofu-version          # OpenTofu の版
│   ├── shared/                    # 共有リソース（手動 apply）
│   │   ├── main.tf                # backend・state 暗号化・API
│   │   ├── iam.tf                 # サービスアカウント・Workload Identity・IAM
│   │   └── resources.tf           # Artifact Registry・GCS・DNS・Firestore・Secret Manager（版は手作業）
│   └── app/                       # 環境別リソース（prod/stg。deploy.yml が apply）
│       ├── main.tf                # 環境差（locals.envs）・自動更新の設定
│       ├── run.tf                 # Cloud Run・ドメインマッピング・自動更新の Job と Scheduler
│       └── prod.tfvars, stg.tfvars # env
├── docs/
│   ├── code-map.md                # ファイルごとの役割と制約・分析の流れ・エンドポイント一覧
│   ├── ci.md                      # CI/CD・UI oracle・コンテナイメージ
│   ├── wording.md                 # 画面の言葉の決まり
│   ├── tech-notes.md              # スクレイピング・自動更新・セッションの詳細
│   └── design/                    # 設計書
├── .claude/skills/verify/         # 変更を起動して確かめる手順（Claude Code の skill）
├── .github/
│   ├── scripts/
│   │   ├── tofu-plan-summary.sh   # tofu planの要約（PRコメント用。識別子を出さない）
│   │   ├── mask-gcp-ids.sh        # ジョブログのプロジェクトID・番号をマスク
│   │   ├── redact-gcp-errors.sh   # GCPのエラーIDとそのURLを出力から伏せる
│   │   ├── image-tag.sh           # イメージのタグをソースとstateから求める
│   │   ├── changed.sh             # PRが指定パスを変えたかの判定（必須チェック用）
│   │   ├── no-deploy-label.sh     # マージされたPRの no-deploy ラベルの判定
│   │   ├── scripts.test.js        # 上記スクリプトのテスト
│   │   ├── auto-merge-judge.js    # PRに auto-merge を付けるかの判定（テストは auto-merge-judge.test.js）
│   │   └── claude-md-size.test.js # CLAUDE.md の文字数の上限を検査
│   └── workflows/
│       ├── ci.yml                 # CI（Docker build, golangci-lint, Go test -race, JS test）
│       ├── build.yml              # ビルド&デプロイ（developマージ→stg、mainマージ→prod）
│       ├── deploy.yml             # デプロイ（tofu apply）
│       ├── infra-ci.yml           # インフラCI（tofu fmt・tofu plan）
│       ├── ui-check.yml           # 画面確認（全画面の撮影と検査）
│       ├── auto-merge.yml         # develop向けPRに auto-merge を自動で付け外し
│       ├── renovate.yml           # Renovate（毎時。自前の GitHub App で実行）
│       └── update-mslist.yml      # MSリスト自動更新
├── renovate.json5                 # Renovate設定（依存更新。公開7日後にPR、minor/patchは自動マージ）
├── .golangci.yml                  # golangci-lint設定
├── .coderabbit.yaml               # CodeRabbit設定（手動で呼ぶAIレビュー。規約はCLAUDE.mdを読む）
├── Makefile                       # ビルド・起動・インフラコマンド
├── Dockerfile                     # マルチステージビルド
├── go.mod
├── go.sum
├── LICENSE
└── README.md
```

### ディレクトリの役割

| ディレクトリ | 説明 |
|-------------|------|
| `cmd/` | エントリポイント。main関数のみ |
| `internal/` | プライベートパッケージ。外部から参照不可 |
| `internal/model/` | データ型の定義・UserKey生成 |
| `internal/mslist/` | MSリストの読み書き・マージ |
| `internal/gradelist/` | グレードリストの読み込み・未知URL検出・階級の通し番号 |
| `internal/scraper/` | スクレイピング・ログイン処理（パスキーの登録・ログイン・削除を含む） |
| `internal/passkey/` | パスキーの保存・再ログイン・解除（Manager） |
| `internal/geoip/` | 国別アクセス判定（CC0のIP許可リストを二分探索） |
| `internal/session/` | セッション暗号化（AES-256-GCM）・CookieJarシリアライズ |
| `internal/firestore/` | Firestoreクライアント・データの読み書き・セッション保存 |
| `internal/pipeline/` | 分析パイプライン（ジョブ管理・実行・JSON生成・セッション永続化） |
| `internal/nationalstats/` | 機体ごとの全国統計（勝率・使用率）JSONの読み書き |
| `internal/server/` | HTTPハンドラ・レート制限・国別アクセス制限・Basic認証・403ブロック・セッション管理・パスキー API |
| `static/` | フロントエンドHTML/JS/CSS |
| `static/styles/` | CSS（`tokens.css` に色・文字・余白の定義、他は画面・部品ごと） |
| `static/analysis/` | 統計分析・集計関数（ESモジュール） |
| `static/components/` | UIコンポーネント（`report/` にレポート画面、`shell.js`・`popover.js`・`chart-canvas.js`・`parts.js` に共通部品、`notes.js` にメモ） |
| `static/lib/` | IndexedDBキャッシュ・書式ヘルパー・試合判定ヘルパー・メモ・パスキーの純粋ロジック |
| `data/` | 静的データファイル（MSリスト等） |
| `infra/` | OpenTofu IaC（GCPリソース管理） |

## 使い方

```bash
# ビルド＆起動（初回・コード変更時）
make restart

# ビルドのみ
make build

# 起動のみ（ビルド済みの場合）
make run

# コンテナ停止
make stop

# Goテスト
make test

# フロントエンド（JS）テスト
make test-js

# UIプレビュー（サンプルデータ。http://127.0.0.1:8090/__preview/）
make ui-preview
# 画面確認(make ui-check)はローカルで回さず PR の CI で行う(撮った画像は artifact の ui-check-actual)
# Chrome が既定パス(macOS の Google Chrome)に無い場合は CHROME_PATH で指定する

# Firestoreから未登録グレードURLを抽出
FIRESTORE_DATABASE=exvs-analyzer make extract-grades
```

http://localhost:8080 にアクセスしてログインすると分析レポートが表示されます。

ポートを変更したい場合は `PORT=3000 make run` のように指定できます。

### スクレイパーのペーシング設定

詳細ページの取得は二段ペーシングで行います。先頭の**バースト区間**を並列・無遅延で高速取得して速報レポートを早く表示し、以降の**スロットル区間**は直列＋待機でレート制限(403)を回避します。各区間は環境変数で調整できます（未設定時は既定値）。

| 環境変数 | 説明 | 既定値 |
| --- | --- | --- |
| `SCRAPER_BURST_COUNT` | バースト区間で高速取得する先頭リクエスト数（0でバースト無効） | 100 |
| `SCRAPER_BURST_PARALLELISM` | バースト区間の最大同時リクエスト数 | 3 |
| `SCRAPER_THROTTLE_DELAY_MS` | スロットル区間の各リクエスト完了後の待機（ミリ秒） | 900 |
| `SCRAPER_MAX_DETAIL` | 詳細取得件数の上限（古い順の先頭N件。0または未設定で無制限） | 0 |

スロットル区間は同時リクエスト数1で直列実行されます（403回避のため固定）。例（バーストを無効化し全件を低レート取得）: `SCRAPER_BURST_COUNT=0 SCRAPER_THROTTLE_DELAY_MS=1200`

## 技術スタック

- **バックエンド**: Go 1.26（標準 `net/http`）
- **インフラ**: Cloud Run (GCP)、OpenTofu (HCL) でIaC管理
- **ストレージ**: Cloud Storage (GCP)
- **CI/CD**: GitHub Actions（ラベルでCI/CDを制御）
- **コンテナ**: Docker（マルチステージビルド）
- **フロントエンド**: htm/Preact（ダーク/ライト(端末に合わせる・選択可)、レスポンシブ対応）

## Author

Dillen Hiroyuki ([@yuki9431](https://github.com/yuki9431))

## License

[Apache License 2.0](LICENSE)
