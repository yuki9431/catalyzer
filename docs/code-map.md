# コード構成

ファイルごとの役割と制約。全文は長いので grep して該当行だけ読む。
ディレクトリ単位の行が多い。ファイル名で当たらなければ親ディレクトリ名（`internal/pipeline/` など）で引く。`.github/` は docs/ci.md にある。
構成や役割を変えたら、この文書を更新する（CLAUDE.md には足さない）。

## 分析の流れ

最大同時実行数3の非同期ジョブ。クライアントは `GET /status/{id}` をポーリングし、`GET /result/{id}` で結果を取る。

```
POST /analyze → ジョブ作成（pending）
  → バンナムIDでログイン → 403ブロック・自動更新の lease を判定（ログイン前にユーザー単位の判定・読み込みをしない）
  → Firestoreから既存matchesを読み取り → 速報マッチデータ生成
  → Collyで新規戦績をスクレイピング（scraping）→ data/ms_list.json からMS名・コストを補完
  → Firestoreにmatches/tag_partnersを書き込み（タイムラインはmatchesに埋め込み）
  → 全matchesからMatchData JSON生成（done）
フロントエンドがIndexedDBに保存し、JSの分析関数で集計・表示
```

## エンドポイント

**主要エンドポイント:** `POST /analyze`, `GET /status/{id}`, `GET /result/{id}`, `POST /cancel/{id}`（実行中スクレイピングの中断。ログアウト時に使用）, `GET /matches`（セッション本人の試合のみ。セッションが無ければ 401、読み込みの一時エラーは 503。`/tag-partners`・`/notes`・`/trophies`・`/auto-refresh`・`/reanalyze` も同じ。ただし `POST /auto-refresh` の有効化は、Cookie が無ければ 409（Cookie があって失効なら 401）。クライアントは 401 だけを失効とみなす）, `GET /schema-version`（MatchDataの現行スキーマバージョン。Firestore未アクセス。フロントのIndexedDBキャッシュ再構築判定に使用）, `GET /tag-partners`（セッション本人のみ。分析直後は `/result` にも含む）, `GET /ms-list`（機体名→画像URL）, `GET /national-ms-stats`（機体ごとの全国勝率・使用率。深夜バッチが取得した静的データを起動時に読み込んで配信）, `GET /session`, `DELETE /session`（保存パスキーがあれば解除し、結果を `passkey` で返す）, `GET|DELETE /passkey`（パスキーの有無・解除。セッション暗号化が有効なときだけ `available:true`）, `POST /reanalyze`, `GET /health`, `GET /`（静的UI）, 自動更新: `GET|POST /auto-refresh`（状態取得・有効化/無効化。有効化は合言葉が要る）, `POST /auto-refresh/touch`（最終アクセス更新）, `POST /internal/auto-refresh/tick`（Scheduler 専用。OIDC 検証、対象がいれば Job を起動）, メモ: `GET|POST /notes`（一覧・作成。セッション本人のみ・クエリの `user_key` は無視）, `PUT|DELETE /notes/{id}`（編集・削除。書き込みはユーザー単位のレート制限、POST・PUT は JSON のみ）

## ファイル

- `cmd/server/main.go` — エントリポイント。セッション鍵が不正なら起動を止め（`session.CheckKey`）、`internal/server.StartServer()` に委譲
- `cmd/update-mslist/main.go` — 機体使用率ランキングを1回巡回し `data/ms_list.json` と `data/national_ms_stats.json` を更新するCLI
- `cmd/delete-recent-matches/` — 指定ユーザーの最新N日間の戦績を削除するCLI（ドライラン対応）
- `cmd/auto-refresh/` — 自動更新の Cloud Run Job のエントリ（`autorefresh.RunJob`）。Dockerfile で `/app/auto-refresh` に入る
- `cmd/hash-passphrase/` — 自動更新の合言葉の argon2id ハッシュを出力するCLI
- `cmd/extract-grades/` — Firestoreから全ユーザーの未登録グレードURLを抽出するCLI
- `cmd/update-geoip-apnic/` — APNIC の JP 割当から海外判定を除いた補完リスト `data/jp_apnic_ipv{4,6}.csv` を生成するCLI（`make update-geoip-apnic`）
- `internal/model/` — 型定義 + `UserKey`（`PlayerScore`, `Note`, `DatedScore`, `MSInfo`, `MatchEvent`, `MatchTimeline`, `TagPartner`, `JobStatus`, `JobSnapshot`, `ClassRecord`/`WinRecord`/`CountStat`）
- `internal/mslist/` — MSリストの読み書き・マージ（`LoadMSList`, `SaveMSList`, `MergeMSList`, `BuildMSNameMap`, `FillMsNames`, `CheckUnknownMS`）
- `internal/gradelist/` — グレードリストの読み込み・未知URL検出・階級の通し番号（Pilot 10=1 … Extreme 1=40、∞=41。段位は10が下で1が上。試合データ（`/result`・`/matches`）の `grade` 系フィールドに使う）（`LoadGradeList`, `BuildGradeMap`, `BuildRankMap`, `RankOf`, `CheckUnknownGrades`）
- `internal/scraper/` — Collyベースのスクレイパー（`scraper.go`。`ScrapingOption.Relogin` は保存 jar の失効時に1回だけ呼ぶ）+ バンダイナムコID認証（`login.go`）+ パスキーの登録・ログイン・削除（`passkey.go`。ソフトウェアの ES256 鍵。`ErrPasskeyLimit`）+ 戦績ページのクラスマッチ通算戦績取得（`classrecord.go`。分析時に1回取得し `/result` の `class_record` で返す。永続化しない）。日別一覧のクラスバッジの人型アイコン数で対戦形式（1=シャッフル/2=固定。`DatedScore.MatchMode`→`MatchData.mode`。判別できなければ空=不明。機能追加前の試合は相方のタッグ登録から推定して DB に補完済みで `match_mode_inferred: true` が付く）を判別。勝ちの行の「N WINS」から連勝数（表示が無ければ1、読めなければ0=不明でフロントが推定）を読み `DatedScore.WinStreak`→`MatchData.win_streak` に流す
- `internal/geoip/` — 国別アクセス判定（`geoip.go`。許可リストCSV(複数可)を和集合で読み込み二分探索。`Load`, `Contains`）+ APNIC 補完リストの生成（`delegated.go`・`update.go`。`BuildFromDelegated`, `UpdateAPNIC`）
- `internal/passkey/` — パスキーの Manager（`Register`・`Relogin`・`Revoke`）。鍵は `session.Encrypt` で暗号化し Firestore の `passkeys/{userKey}`（TTL なし）に1ユーザー1件。ログイン状態の保持（Cookie）とセットのときだけ登録する。依存は `scraper`/`firestore`/`session` ← `passkey` ← `pipeline`/`autorefresh`/`server`
- `internal/session/` — セッション暗号化（AES-256-GCM）とCookieJarシリアライズ（`crypto.go`, `jar.go`）
- `internal/firestore/` — Firestoreクライアント初期化（`client.go`）+ matches/tag_partnersの読み書き（タイムラインはmatches内に埋め込み）+ セッション保存（`session.go`）+ パスキー保存（`passkey.go`。`passkeys/{userKey}`）+ メモ（`notes.go`。`notes/{userKey}/items/{id}` に1件1ドキュメントで持つ。件数・ピン上限は書き込みと同じトランザクション内の count 集計で判定）+ ミッションのトロフィー（`trophies.go`。`trophies/{userKey}/items/{id}`。id は挑戦ごとに決まる値で、送り直しても増えない）
- `internal/autorefresh/` — 自動更新（10:00〜翌1:00 JST の間、最終アクセスから10分間、5分おきに差分取り込み）。合言葉の照合（`passphrase.go`）・Job 起動（`launcher.go`）・ユーザーごとの lease 付き更新（`autorefresh.go`）
- `internal/pipeline/` — 分析パイプライン（`Job`型、ジョブストア、`Run`関数、JSON生成、試合データ配信（`ActionJSON`型でタイムラインイベント展開）、セッション永続化）
- `internal/nationalstats/` — 全国統計（勝率・使用率）の読み書き（`Load`, `Save`）。全プレイヤー共通のデータなので `cmd/update-mslist` が取得し `data/national_ms_stats.json` で持ち回る
- `internal/server/` — HTTPハンドラ（`server.go`）+ IPベースレート制限（`ratelimit.go`。`clientIP` は Cloud Run（domain mapping）の XFF 末尾=実クライアントIPを採る。末尾より前は詐称可能なので使わない）+ 国別アクセス制限（`geoblock.go`。`GEO_RESTRICT=true` で `/analyze`・`/reanalyze` を日本のみ許可。許可リストは geo-whois の `data/jp_ipv*.csv` と APNIC 割当の `data/jp_apnic_ipv*.csv`(`make update-geoip-apnic` で更新)の和集合。読込失敗・IP解釈不能時はフェイルオープン）+ Basic認証（`basicauth.go`）+ 403一時ブロック（`block403.go`）+ セッション管理エンドポイント + 自動更新 API（`autorefresh.go`）+ メモ API（`notes.go`。入力検証・上限・書き込みのレート制限）+ Scheduler の OIDC 検証（`oidc.go`） + ミッションのトロフィー（`trophies.go`。`GET/POST /trophies`。POST は同じ挑戦なら何度送っても1件）
- `static/index.html` — SPA の HTML 骨格（CSS は `static/styles/` を `<link>` で読む）
- `static/styles/` — CSS（ダーク既定・ライトは選択可(端末に合わせる/ダーク/ライト)、レスポンシブ対応、カスタムドロップダウン）。`tokens.css` に色・文字・余白の定義を集約（ライトは同ファイル末尾の `:root[data-theme="light"]` で上書き。文字は rem で最小14px）し、他は画面・部品ごと。全16ファイル。`parts.css` は共通部品（接頭辞 `ui-`）。`notes.css` はメモ（接頭辞 `note-`）。`<link>` の順がカスケード順なので入れ替えない
- `static/theme-init.js` — テーマの初期適用と切替（`window.catalyzerTheme`。`<head>` の同期クラシックスクリプト。`catalyzer_theme` を読み `<html data-theme>` と theme-color meta を付け、端末に合わせる中は OS 変更を購読）。import を持たない
- `static/app.js` — フロントエンドのエントリ（CSP対応で外部化）。定数・分析ジョブの開始/中断/再分析・ログアウト・キャッシュ再構築・フォーム配線・セッション復元・再読み込みでの再分析（`shouldReanalyzeOnReload`。ホーム画面アプリ判定 `STANDALONE`）・自動更新の差分取り込み（`pullAutoRefresh`。表示中は3分おきに touch なしで取る）・通知（`showNotice`。`#error` に Notice を描く）・分析中の進捗表示と速報の自動描画（`showProgress`/`takePrelim`）のみ。Preact コンポーネントは定義しない（`REPORT_ACTIONS` を props で Report に注入し、report/ から app.js を import しない）
- `static/components/report/` — レポート画面（9ファイル）。`report.js`（Report・Skeleton・タブ定義・状態管理）/ `controls.js`（TimeSelector/PeriodSelector/MsSelector(シート先頭で対戦形式も選ぶ)/LensToggle）/ `summary.js`（ReportSummary・タブごとの要約）/ `action-plan.js`（ActionPlanPanel）/ `overview.js`（総合: BasicLensSection/OverviewPane）/ `playstyle.js`（立ち回り）/ `burst.js`（覚醒）/ `matchup.js`（相性: 敵機・相手の階級・僚機・固定相方 FixedPartnerPanel・編成。メモが使えるときは得意・苦手な敵機の行に印を付け、タップで行内にメモ `EnemyNotes` を開く）/ `time.js`（時間帯: 時間帯・曜日・日別・シーズン）（各タブの Pane）。720px より広い画面では絞り込み行の右端(試合一覧・総合戦歴は上部バーの右端 `.topbar-trailing`)に再分析ボタン。総合戦歴は先頭に戻るボタン `classrecord-back`(その他へ)。standalone の引っ張り再分析はホーム・レポート・試合一覧・総合戦歴で有効(メモ・その他では無効)
- `static/components/shell.js` — 外枠 AppShell（トップバー・本文・下部タブバー TabBar）、その他画面 MoreView（パスキーの設定 `PasskeySettings`(`passkey` props で app.js から注入。使えない・読み込み中は何も描かない)・総合戦歴・トロフィーへの行(`onClassRecord`・`onTrophies`)・共有・レポート出力(期間・機体を選んでコピー・ダウンロード。`report` を report.js から注入)・設定・データ・アカウント）、画面状態 `useView`（`catalyzer_view` の読み書き）、下部タブの更新の点 `useTabBadges`（`catalyzer_tab_seen`）。下部タブはホーム・レポート・試合一覧・メモ・その他の5種で、総合戦歴(view `classrecord`)はその他の下の画面(`tabOf`・`tabDot` で選択中を親タブに寄せる。更新の点は付けない)。他に、下スクロールで絞り込み行を隠す `useCollapsingBar`、ホーム画面アプリだけの引っ張り再分析 `PullToRefresh`、その他画面のロゴと「再分析」行、設定のテーマ選択（`ThemeSettings`・`THEME_OPTIONS`）と自動更新セクション（`AutoRefreshSettings`。操作は `autoRefresh` props で app.js から注入）。トップバー定義はここだけ（絞り込みもタブも無い画面は高さ0）
- `static/components/home.js` — ホーム画面（HomeView）。前回との比較と勝率アップミッション（ActionPlanPanel）。期間では絞らず、対戦形式はレポートと共有して効かせる。起動時は常にこの画面で開く（app.js が `catalyzer_view` を home にする）。最上部のピン留めしたメモ（`PinnedNotes`）は notes.js が持ち report.js が HomeView の前に描く。ホーム・メモタブ・相性タブの「書く」は鉛筆アイコン
- `static/components/popover.js` — 共通ポップオーバー（`usePopover`/`useDismiss`/`Popover`/`popoverStyle`）。外側クリック・Esc の document リスナーはここだけ。ドロップダウン5種が載る。全画面の層 `Layer`（絞り込み・試合詳細・メモを書くシートの共通部品）もここ。重なると `createLayerStack` で最上位の1枚だけが Esc で閉じる。履歴に1件積み、戻る操作でも最上位から閉じる。Esc と違い、層の中のポップアップが開いていても層ごと閉じる（`static/lib/layer-history.js`）
- `static/lib/layer-history.js` — 全画面の層の枚数とブラウザの履歴（state の `layerDepth`）を揃える。`popstate` を聞くのは popover.js が作るこの1つだけ。層を閉じたら積んだ分を `history.go` で戻し、その間の `popstate` では層を閉じない
- `static/components/notes.js` — メモ（日付・敵機0〜5機・自機・僚機・ピン。どれも任意。敵機・自機・僚機のうち指定したものが全部合う試合に出す。敵機はどれか1機がいれば合う。試合詳細では当たった相手の組(1機ずつ・2機とも)に1回だけ出す。メモタブはピンのタブを持たず「すべて」の先頭にピン留めを並べ、線画の印を付ける。メモタブとホームのピン留めの行は左スワイプ(`SwipeNote`)でピン留めの切替と削除(1回のタップで消す。編集シートの削除も確認なし)）。`useNotes`（Report が持つ。メモリだけに置き IndexedDB・localStorage には保存しない。ログイン状態を保持していない端末・401 は 'off' で、メモタブだけ案内が出て他の画面は今と同じ）・`NoteSheet`（書くシート。どの入口から開いても同じ部品。敵機・自機・日付の既定は試合詳細=相手2機・その試合の自機・プレイ日・他=敵機なし(相性タブはその敵機)・最後に遊んだ自機(相性タブは選択中の機体を優先)・今日のプレイ日。僚機は常に指定しない）・`MatchNotesPanel`（試合詳細のメモ欄。既定は閉じ、見出しに件数）・`MatchNotes`・`EnemyNotes`・`NoteItem`・`NoteMark`・`NotesView`（メモタブ。書く・検索欄(本文・機体名の部分一致。ひらがなでカタカナの機体名に当たる)・一覧 `NoteList`(内部)。off/loading/error は案内のみ）・`PinnedNotes`（ホームのピン留め。「書く」は `homeDraft`）。import してよいのは popover/parts/ui/lib/notes/analysis/today だけ（search.js・charts.js・report/ から import されるため）
- `static/components/chart-canvas.js` — `ChartCanvas`（`new Chart(` の唯一の生成箇所。テーマ切替で描き直す）・`useThemeName`（`data-theme` を購読。`themeReader` で色を解決する描画が呼ぶ）と軸・凡例・色ヘルパ（`winRateComboConfig` 等）
- `static/components/parts.js` — 段階B向けの共通部品5種（Chip/ToggleGroup/Summary(主指標付き)/RowList(バー・更新の点 `dot` 付き)/Notice）。Chip は `onRemove` で×ボタン付きになる。スタイルは `static/styles/parts.css`。Notice は `action={label,onClick}` で二次ボタン（`.ui-action`）を添えられる。RowList はその他画面（MoreView）が使う（部品一覧は ui-check の `parts`・`parts-sheet` 画面）
- `static/analysis/stats.js` — 統計分析関数。時間帯/曜日/日別（朝5時区切り）/シーズン/基本データ/勝敗パターン/敵相性/相手の階級別勝率（相手2人の平均の7段×相方の階級。`computeOpponentGrade`）/相方/コスト編成/MS編成/ダメージ貢献/被撃墜と勝率（自分×相方の2軸・回数ベース）/覚醒回数/先落ち後落ち/順落ち（自機・僚機が順不同で15秒以内に続けて撃墜。試合継続/そのまま負け/なしに分類）/自機と僚機の被撃墜の間隔別の勝率（`computeFallGap`。試合を終わらせた撃墜は除く）/スコア順位別の試合数と勝率（`computeScoreRank`）/覚醒タイミング（発動時の被撃墜数で1機目/2機目/3機目に分類）/覚醒タイプ別傾向（F/S/E）/クロスバーストと勝率（自機・僚機の両方が覚醒した試合を、覚醒の時間が重なったかで分類。接するだけは含めない。`computeBurstCross`）/覚醒が切れた直後の被撃墜と勝率（10秒以内/覚醒中/どちらもなしの3分類。`computeBurstEndDeath`）/OLスタンバイの順番と勝率（自分と相手の両方がスタンバイになった試合を前後で分類）/試合時間と勝率（30秒刻み＋タイムアップ）/固定相方（シャッフルと分かった試合は除く）/対戦形式での絞り込み `filterByMode`（形式不明は全形式のときだけ含む）/SNS共有データ/MS別サマリー
- `static/analysis/patterns.js` — 試合の展開（負け筋）の定義一覧 `PATTERNS`（14件）と判定の純粋関数（`testPattern`/`goalPattern`/`patternHits` 等）。ミッション判定・試合一覧・詳細の強調が同じ定義を使う。新しい展開は定義1件+テスト1本。stats.js のみ import
- `static/analysis/coach.js` — 勝率アップミッションの純粋関数（判定は patterns.js から導き、各ミッションを達成できなかった（負け筋に当てはまった）試合数 `unachieved`・二分した母数 `total`・両側の勝率 `bad_win_rate`/`good_win_rate` を持つ。レポート出力が使う）。試合を負け筋の状態（先落ち/後落ち・1機目覚醒・覚醒中の被撃墜・覚醒回数・順落ち・OL を覚醒と重ねず使用・最後のコストで覚醒なし・被ダメ/与ダメ/EXダメ）とそれ以外に二分し、勝率差×頻度で影響度と見込み勝率を算出（`computeActionPlan`）。選択したミッションの試合ごとの達成判定（`evaluateGoal`）、苦手機体・3連敗直後の勝率（参考情報）、直近20戦の悪化指標も算出。ホーム画面の ActionPlanPanel が全期間（機体・対戦形式で絞り込み可。挑戦中の枠は全形式で数える）の試合で表示
- `static/lib/play-day.js` — プレイ日（朝5時区切り・JST）の計算 `playDay`・`currentPlayDay`。ホームの「今日」と期間の「直近N日」（`filterByPlayDays`）・3連敗直後の勝率・日別の集計（`computeDailyTrend`。日付指定の期間だけは実際の日付）が同じ定義を使う。import を持たない
- `static/analysis/today.js` — 今日（試合が無ければ最後に遊んだ日）を前回プレイした日と比べる純粋関数（`compareToday`。日付は `lib/play-day.js` の朝5時区切り）。勝率・与ダメ・被ダメ・与被ダメ比・EXダメ・被撃墜
- `static/analysis/report-export.js` — AI エージェントに渡すレポートの Markdown `buildReportMarkdown(matches, tagPartners, now, scope)`（`scope` の期間（試合のあった日で数える）・機体で絞り、0試合は null。集計と用語の説明。自分・相手の名前と店舗名は出さず、固定相方は画面と同じ「名前 【チーム名】」で出す。表ごとに行数の上限があり3000試合でも32KB未満）と選択肢 `EXPORT_PERIODS`・`exportMsOptions`・ファイル名 `reportFileName`。その他画面の「レポート出力」（`MoreView` の `report`。期間・機体を選ぶ）からコピー・ダウンロードする。設計は `docs/design/2026-11-19-report-export.md`
- `static/analysis/search.js` — 試合一覧の純粋関数（機体名一覧の集計・条件絞り込み・並べ替え・適用中の条件と並べ替えの表示文言 `appliedFilterLabels`/`sortLabel`）。試合の展開（複数選択・すべて/どれかに当てはまる）・負け筋（ホームのミッションから渡る条件）・挑戦中の範囲による絞り込み（`activeConditions`/`removableFilterLabels`）も持つ。対戦形式の条件・メモがある試合の条件（`noteEnemies`。`filterMatches` の第3引数にメモの一覧）も持つ。熟練度（自機・僚機。`proficiencyLabel`）・自分/相方/相手の階級・自分/相方のスコア順位の複数選択条件も持つ。IndexedDBの全試合をフロントエンドでフィルタ
- `static/components/ui.js` — 汎用UIコンポーネント（Panel/Tips(事実の箇条書き)/SortableTable/Table/SubSection/Dropdown/MultiSelect/Autocomplete/RangeCalendar）。日付の文字列を `new Date()` に渡さない（UTC の0時になり、西の端末で前日になる。`calendarMonth`）
- `static/analysis/classrecord.js` — 通算戦績の整形純粋関数（通算K/D）
- `static/components/trophies.js` — ミッションのトロフィー。`useTrophies`（Report が持つ。突き合わせは `lib/trophies.js` の `createTrophyStore`。端末の `catalyzer_trophies` に必ず残し、ログイン状態を保持していれば `GET/POST /trophies` で合わせ、送れなかった分は次の機会に送り直す。送る `user_key` が Cookie の本人と違えばサーバーは 403 を返す）・一覧 `TrophiesView`（その他の下の画面）。獲得はホームの挑戦中カード（`action-plan.js`）が10戦を終えたときに `award` を呼ぶ（機体を選んだ挑戦は、ホームでその機体を選んで表示したとき）
- `static/components/classrecord.js` — モバイル総合戦歴ビュー（ClassRecordView）。通算/チーム/ソロ/日週月の戦績と通算記録（敵撃破数等）。その他の「総合戦歴」の行から開く
- `static/components/search.js` — 試合一覧ビュー（SearchView。シートの期間・日付・対戦形式はレポートと共有する値（`scope`/`onScope`）。試合の展開欄・×で外せるタグ・理由ラベル・詳細の✕とOL発動の強調と一文）。絞り込みの全画面シート（`FilterSheet`。層は popover.js の `Layer`）＋適用中タグ＋結果一覧（`ResultItem`。対戦形式と連勝数の表示・機体サムネイル `MsThumb`・左端の勝敗の色帯・日付順のとき日付区切り・メモがある試合に印 `NoteMark`。絞り込みシートにメモのチップ。並べ替えシート・ページ送り）＋全画面の試合詳細（`MatchDetail`。結果の直後にメモ（`notes` props。メモが使えるときだけ。上部バー右端の鉛筆 `MatchWriteButton` からメモ欄を開かずに書ける）・4人の比較・スコア・試合経過）
- `static/components/charts.js` — Chart.jsグラフ＋レポートセクション（WinRateRowList（onSelect と entry の mark/expand/key を受ける）/EnemyMatchupSection/PartnerSection/時間帯・曜日・日別・シーズンChart等）
- `static/lib/db.js` — IndexedDBキャッシュ（試合データの保存・読み込み・差分取得・ログアウト時の全消去 `clearAllMatches`。保存は書き込み直前に `cancelled` を見て、ログアウト後の書き戻しを止める）
- `static/lib/format.js` — 書式ヘルパー（数値フォーマット・色分け・SVGアイコン・共有テキスト生成）
- `static/lib/autorefresh.js` — 自動更新の純粋ロジック（`diffAfterParam`・`shouldPull`・表示中だけ touch なしで差分を取る定期取得の開始停止 `createPeriodicPull`・状態表示の文言 `describeStatus`・`errorMessage`）。通信と描画は持たない
- `static/lib/theme.js` — canvas/Chart.js 用に CSS 定義を読む `themeReader`（1描画1回 getComputedStyle を呼び読み取り関数を返す）
- `static/lib/gantt.js` — 試合経過ガントの目盛りの純粋ロジック（`ganttTicks`。終了ラベルと重なる目盛りを画面幅別に間引く）。import を持たない
- `static/lib/topbar.js` — 上部バーの純粋ロジック（引っ張り再分析 `pullStep`・絞り込み行の隠す/出す `nextBar`）。import を持たない
- `static/lib/scope.js` — 期間・対戦形式を全画面で共有するための変換（レポートの状態⇔試合一覧の条件 `searchScope`/`applyScope`、片側だけの日付指定 `inCustomRange`）。import を持たない
- `static/lib/runlock.js` — 分析の多重起動ロック `createRunLock`（release で実行中でも切り離せる）
- `static/lib/progress.js` — 分析の進み具合を3段階（読み込み/取得/集計）の表示用に整える純粋関数 `progressView`。import を持たない
- `static/lib/tabseen.js` — 下部タブの更新の点の純粋ロジック（`tabBadges`・`markSeen`。タブごとに最後に見たときの試合数等と比べる）。import を持たない
- `static/lib/launch.js` — 起動経路の判定（`navigationType`・`isStandalone`・再読み込みでの再分析の抑止 `shouldReanalyzeOnReload`）。DOM・storage を持たない
- `static/lib/userkey.js` — サーバーの `model.UserKey` と同じユーザーキーの導出（`userKeyOf`。ログイン時に前ユーザーのキャッシュを出さない判定に使う）
- `static/lib/passkey.js` — パスキーの純粋ロジック（登録・解除結果の通知文言 `registerNotice`/`revokeNotice`・設定行 `passkeyRow`）。import を持たない。ログイン画面の同意欄（`#passkeyGroup`。remember を外すと無効）は index.html と app.js、設定の `PasskeySettings` は shell.js
- `static/lib/trophies.js` — トロフィーの純粋ロジック（10戦中6・8・10戦達成でブロンズ・シルバー・ゴールド。`rankOf`・`trophyFrom`・`mergeTrophies`）と端末への保存。段階は保存せず達成数から決める
- `static/lib/notes.js` — メモの純粋ロジック（取得応答の検証 `sanitizeNotes`・敵機/試合ごとの抽出 `notesForEnemy`/`notesForMatch`/`matchEnemies`・メモタブの機体別まとめ `groupByMs`/`MS_TABS`・既定の自機 `lastPlayedMs`・ピン留め `pinnedNotes`/`canPinMore`・書くシートの下書き `defaultDraft`/`draftToRequest`/`validateDraft`・敵機の欄 `canAddEnemy`/`enemyOptions`・機体の選択肢 `msChoices`・メモタブの検索 `searchNotes`（照合は `foldSearch`））。上限（敵機の上限は `limits.enemies_max`）はサーバーの `GET /notes` の `limits` を使い定数を持たない。import は `lib/text.js` だけ
- `static/lib/text.js` — 文字列検索の照合用の正規化 `foldSearch`（NFKC・小文字化・ひらがな→カタカナで全角半角・大小文字・ひらがなカタカナを区別しない。試合一覧のプレイヤー名・敵タッグ名、プルダウン・候補入力の絞り込み、メモタブの検索が使う）。import を持たない
- `static/lib/match.js` — 試合データの判定ヘルパー（タイムアップ判定・対戦形式の表示名 `MODE_LABELS`/`modeLabel`・連勝数 `winStreaks`(公式の `win_streak` が無い取得前の試合は相方・形式・10分以内の間隔で推定。10連勝で打ち止め)/`streakLabel`）。import を持たず analysis 層からも使う
- `.claude/skills/verify/` — 変更を起動して確かめる手順（Claude Code の skill。API は Firestore 無しのサーバー、画面はサンプルデータのプレビューを使う）
- `tools/ui-check/` — UI oracle（依存ゼロ・要Chrome）。`server.js`（`/auto-refresh` 系・`/passkey`（Cookie `preview_passkey`=`available`/`registered` で状態を出し分け。無ければ `available:false`。DELETE は `local_only`）・`/__preview/passkey-login`（Cookie を立てて `/` へ 302）・`/notes`（Cookie があれば fixture のサンプル、無ければ空。どちらも 200。本文に `保存エラー` を含む保存は 500）を含む API をモックし static/ を無加工配信。状態は `prelim-error@` のポーリング回数だけを持ち、`/analyze` の username（`prelim@`/`partial@`/`error@`/`busy@example.com` など）でジョブ id を、Cookie `preview_session=valid` で `/session` を、Cookie `preview_reanalyze`=`partial`/`error`/`busy`/`scraping` で `/reanalyze` の結果を選ぶ（無ければ 401）、`/__preview/` でサンプル投入（`preview/seed.js`。`?today=N` で最後の N 試合を今日に、`?seen=N` でタブの点を再現、`?pins=N` でメモのピン留め件数（Cookie `preview_pins`。モックの GET /notes が `notes(pins)` を返す）、`?passkey=registered` でパスキー登録済み、`?reanalyze=partial|error|busy|scraping` で再分析の結果、`?empty=1` で試合のキャッシュ無し、`?focus=N` で後ろから N 戦を挑戦中のミッションの対象に、`?legacy=1` で全試合を対戦形式・連勝数・階級不明に、`?timeup=1` で最新の試合を制限時間切れに））/ `fixture.js`（架空データ60件・メモ6件 `notes()`）/ `cdp.js`（CDP pipe クライアント）/ `check.js`+`screens.js`（125画面×ダーク/ライトの250枚の撮影・必須要素・console エラー・14px 未満検出・タップ領域44px検査・`inview`/`outview`/`absent` 検査・固定高さ(`fixedMax`)と帯の検査・1段に収まるか(`oneRow`。はみ出し px を出す)。操作は click/type/scroll/wait/reload/scrollBy/pull（CDP のタッチ）/swipe（要素の中央から横に指を滑らせる）/touchTap（指で1回タップする。合成の click を通さない）/waitGone（要素が消えるまで待つ）/colorScheme（端末の配色を切り替える）/key（キー入力）/resume（時計を進めて前面へ戻し、モックに新しい試合を返させる。Cookie `preview_imported`）/back（ブラウザの戻る操作）/layerDepth（層の履歴の件数を待つ）。画面の `standalone` でホーム画面アプリとして開く。画面の `clock` で Date を指定日時から進む時計に固定（カレンダー初期月など日時依存の UI 用）。テーマは `Emulation.setEmulatedMedia` で明示）。操作・必須要素は `data-ui` と ARIA 属性で探す（コンポーネントの目印。クラス名は使わない）。`preview/parts.html` は部品一覧ページ
- `tools/lint/` — JS の未定義参照（import 漏れ・打ち間違い）の検査。ESLint の `no-undef` だけを使い、版は lock で固定。新しいブラウザ API を使ったら `eslint.config.js` のグローバルに足す
- `static/__tests__/` — フロントエンドJSテスト（Node.js組み込みテストランナー、依存ゼロ。stats/coach/patterns/today/report-export（見出し・名前の不在・32KB 未満）/notes/tabseen/format/search/classrecord/theme/theme-init（初期適用・FOUC 構造）/topbar/runlock/launch/userkey/progress/gantt/streak/scope/textの純粋関数テスト、contrast.test（tokens.css を解析しダーク・ライトの文字色×背景色が4.5:1以上か判定）/typography.test（font-size が14px以上か静的検査）テスト、db（IndexedDBキャッシュ）テスト、passkey（通知文言・設定行）テスト、shell（タブ定義と画面状態の読み出し・MoreView の描画結果。DOM のまねは `helpers/fake-dom.js`）、autorefresh（自動更新の純粋ロジック）テスト、user-state（ログアウトとセッション失効で消す画面状態のキーが揃っているかを app.js の静的検査で確認）、app-wiring（再構築が分析のロックを通るか・定期取得が touch を送らないかを app.js の静的検査で確認）、popover/chart-canvas/skeleton-actions のコンポーネント周辺テスト。`tools/ui-check/screens.test.js` は画面定義の規約テスト）
- `static/htm-preact-standalone.js` — htm + Preact ライブラリ（スタンドアロン版）
- `static/chart.umd.min.js` — Chart.js ライブラリ（グラフ描画用）
- `data/ms_list.json` — MS画像URL→名前・コストのマッピング（コスト: 3000/2500/2000/1500）
- `data/national_ms_stats.json` — 機体ごとの全国平均勝率・使用率（`cmd/update-mslist` が毎日更新）
- `data/grade_list.json` — 階級画像URL→階級名・グレードのマッピング（Pilot/Valiant/Ace/Extreme、グレード0=∞）
- `data/jp_ipv4.csv` / `data/jp_ipv6.csv` — 日本のIP許可リスト（`start,end,country`。CC0のgeo-whois-asn-countryからJP行のみ抽出。国別アクセス制限用）
- `infra/shared/` — OpenTofu の共有リソース（`main.tf`（backend・state 暗号化・API）/`iam.tf`（SA・WIF・IAM）/`resources.tf`（Artifact Registry・GCS・DNS・Firestore・Secret。Secret の値の版は gcloud で手作業で足し tofu に入れない））。手元から `make tofu-shared-apply` で反映する
- `infra/app/` — 環境別リソース（Cloud Run, ドメインマッピング, CNAME。自動更新の Cloud Run Job と Scheduler は prod のみ）。OpenTofu(`main.tf`（環境差は `locals.envs`）/`run.tf`/`{prod,stg}.tfvars`。`make tofu-app-plan STACK=prod|stg`)で管理し、イメージのタグは git に書かず deploy.yml が `.github/scripts/image-tag.sh` で求めて apply する
