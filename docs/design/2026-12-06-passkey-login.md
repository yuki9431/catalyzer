# 設計: バンダイナムコID パスキーで再ログイン(opt-in)

- ステータス: implemented
- 日付: 2026-12-06
- 関連 issue: なし

- 作業場所(worktree): `/Users/macbook_pro/ghq/github.com/yuki9431/catalyzer--passkey-login`(ブランチ `feat-passkey-login`)
- 前提資料: `/Users/macbook_pro/.claude/pipeline/yuki9431/catalyzer/passkey-login/prior-verification.md`・`explore.md`、ナレッジ `bnid-passkey-api.md`・`bnid-auth-chain.md`・`firestore-ttl-config.md`・`session-key-secret-version-pinned.md`

## 0. エスカレーション事項
**該当なし。** 実アカウントや本番には触らない(テストは RoundTripper とフェイクで済ませる)。push・PR は project の allow の範囲。未検証の Bandai 挙動は、すべてフォールバックを用意したうえで残課題に書いた。
下の2点は既定値として決めた(要求の文言と矛盾しないことは確認済み)。
- remember=false では登録しない(理由は 1-(b))
- 鍵はユーザー単位に1件。ログアウトするとその端末だけでなく全端末で解除される(1-(a))

## 1. 方針

### (a) 鍵の保存先: `passkeys/{userKey}` の別コレクションに置き、TTL は付けない
| 案 | 利点 | 欠点 |
|---|---|---|
| sessions/{token} の中 | 寿命がセッションと揃い、ログアウトで自然に消える | TTL(30日)で黙って消えると Bandai 側に孤児が残る。端末ごとに登録するので上限5件をすぐ使い切る |
| **passkeys/{userKey}(採用)** | 1ユーザー1件にできて重複登録を抑止できる。全端末・自動更新 Job から使える | 放置ユーザーの鍵が残る(残課題に書く) |

- フィールドは `cred`(PasskeyCredential の JSON を `session.Encrypt` で暗号化して base64 にしたもの)と `created_at`
- TTL を付けないので infra/shared の変更は要らない。既存の SA には `roles/datastore.user` が付いていて新しいコレクションも読める。識別子のハードコードも無い
- 鍵を使えるのは、有効な `catalyzer_session` Cookie を持ち、その user_key が一致するリクエストだけ

### (b) remember=false で同意した場合: 登録しない
userKey は SHA256(email)[:8] なので、メールアドレスさえ分かれば導ける。Cookie(所持していることの証明)なしでパスキーログインを許すと、メールアドレスを知っている他人が本人として入れてしまう。そのためパスキーはログイン状態の保持(Cookie)とセットにする。
- UI: パスキーのチェックボックスは remember を外すと無効になり、チェックも外れる
- サーバー: `passkey && remember && session.Enabled()` を満たすときだけ登録する

### (c) 重複登録の抑止
- 保存済みの鍵が復号できれば、登録せずに `already` を返す
- 復号できない鍵(鍵ローテーション後)は消してから新しく登録する。旧い鍵は Bandai 側に孤児として残りうる(残課題)
- `create_init` の `max_count` が真(公開 JS の passkey.html は `if (datas['max_count'])` で判定する真偽フラグ。0・空・false は偽)なら `scraper.ErrPasskeyLimit` を返し、結果は `limit` にする
- 同じユーザーの同時登録は、既存の manual lease(`analyzeGate`。登録は AfterLogin の後に行う)で直列になる
- 登録できたのに Firestore への保存に失敗した場合は、同じ jar で Bandai 側を即座に削除して `failed` にする

### (d) 再ログインの挿入点と再試行
`scraper.ScrapingOption` に `Relogin func() (http.CookieJar, error)` を足す。`ScrapingWithOption` の中では、`SavedJar` を使っていて `collectDailyLinks`(認証付きの最初のリクエスト)が `IsSessionExpired` になったときだけ、`Relogin` を1回呼ぶ。そのあと新しい jar で `collectDailyLinks` をやり直し、以降の処理と戻り値の jar もこの新しい jar にする。
- 優先順は「有効な Cookie → パスキー → 再入力」になる。Cookie が有効なら Relogin は呼ばれない
- `Relogin` のエラーは `fmt.Errorf("保存セッション失効後の再ログイン: %w", rerr)` で返す
  - `ErrLoginFailed` を含む場合(鍵が無い・拒否された): `IsSessionExpired` が真になる。既存の経路でセッションが消え、「セッションの有効期限が切れました」の文言でログイン画面に戻る
  - 通信系(net.Error・タイムアウト・`ErrHTTPRequestFailed`・`ErrServerError`・`ErrAccessDenied`): 失効とは扱わないので、セッションも鍵も残す。次回の再分析でまたパスキーを試す
  - 認証 API が JSON でない応答(HTML の 503 など)を返したときは status で分類する(5xx=`ErrServerError`、403/429=`ErrAccessDenied`、その他=`ErrHTTPRequestFailed`)。本文の読み取り失敗(`io.ErrUnexpectedEOF` 等)も `ErrHTTPRequestFailed`。2xx で JSON が読めない場合も、拒否と断定できないので保守側(鍵・セッションを残す一時扱い)に倒す。JSON として読めた応答の `result` 判定は従来どおり(`ErrLoginFailed`)
  - それ以外(options 空・rpId 不一致・鍵解読失敗など再試行で直らないもの): `ErrLoginFailed` でラップして鍵を削除し、上の拒否と同じ経路でログイン画面に戻す
- 経路ごとの対応
  - pipeline.Run: `usingSession` のとき Relogin を渡す。/reanalyze もセッション復元後の再分析もここを通る
  - autorefresh.process: Relogin を渡す。戻った newJar は既存の `saveJar` で保存される
  - GET /session: Bandai に問い合わせないので変更しない
- 代わりに考えた案は「スクレイピングの前に jar を検証する」。毎回リクエストが1本増えるので採らない
- 分析の途中(戦績トップの取得より後)で失効した場合は再試行しない。並列で取得しているストリームを組み直すことになり、過剰だから。残課題に書く

### (e) ログアウト時に Bandai 側を削除する手順
`Manager.Revoke(ctx, userKey, jar)` を次の順で実行する。
1. Firestore から鍵を読む。無ければ `none`
2. Firestore の鍵を消す(要求どおり、Bandai 側の結果を待たずに先に消す)。読み込んだ鍵と credential ID が同じときだけ消す(条件付き削除)。入れ直された新しい鍵は消さずに成功扱い。Relogin の拒否・破損鍵の削除も同じ
3. 保存 jar で `DeletePasskey` を呼ぶ
4. 3 が失敗したら `LoginWithPasskey` で入り直してから `DeletePasskey` を呼ぶ
5. どれも失敗したら `local_only` にする。Firestore の鍵削除(2)に失敗しても、手元に鍵があるうちに Bandai 側の削除(3〜4)は試す。結果は `failed`(鍵が残るため)
6. 保存鍵の読み書き(1・2)に失敗したら `failed` にする(鍵が残っている可能性がある)。ログアウトは続ける

- 解除は `context.WithoutCancel(r.Context())` に `passkeyRevokeTimeout`(20s)を掛けて行い、クライアントが切断しても保存鍵の削除まで進める。Bandai 側の手順(3〜4)は goroutine で動かし、期限が来たら `local_only` を返す。ログアウトが30秒×n で止まるのを防ぐため
- パスキーログインで得たセッションで delete が通るかは未検証。通らない場合は `local_only` にフォールバックして本人に案内する(残課題)
- 削除の成否は応答の redirect 先で判定する。`passkeyEnd` を含めば成功で、`result: OK` だけでは成功とみなさない(ナレッジ bnid-passkey-api)

### (f) 結果の通知と設定画面の API
- 登録結果: `Job.PasskeyResult`(`registered|already|limit|failed`)を `/result` の `passkey` フィールドで返す。フロントは `limit|failed` のときだけ warn の通知を出す。`partial` の通知が出る場合はそちらを優先する
- `GET /passkey`: Cookie が無くても 200 で `{available, registered}` を返す。available は `session.Enabled()`。available=false のとき、フロントは同意欄も設定欄も描かない。保存鍵の読み込みに失敗したら 500(未登録と確定させない。フロントは 200 以外では状態を出さない)。設定画面はセッション確立(初回分析の完了)で取り直す(`PASSKEY_ACTIONS.epoch`)
- `DELETE /passkey`: Cookie で本人を特定し、`Revoke` を呼ぶ。200 で `{registered:false, result}` を返す。保存鍵の読み書きに失敗したら 500 で `{error, result:"failed"}`。フロントは result があればその通知(failed は warn)を出す
- `DELETE /session`: 従来の応答に、`Revoke` の結果が none 以外なら `"passkey": "removed"|"local_only"|"failed"` を足す。フロントは local_only と failed のとき warn で案内する。通信エラー・2xx 以外・本文の解析失敗で結果が取れないときも warn(`REVOKE_UNKNOWN_MESSAGE`。成否を断定しない)。セッションの読み込み自体が失敗したら `failed`、セッションが無いだけなら none。解除待ちの間はログアウトの二重実行を無視し、「ログアウトしています...」を出す
- 登録したあとジョブがキャンセルされた場合(初回分析中のログアウト。まだ Cookie が無いので DELETE /session では何も起きない): Run が同じ jar で Revoke する。判定は `Status == cancelled` か `ctx.Err() != nil`(スクレイピング成功後のキャンセルも拾う)
- 登録の保存は Create(既にあれば失敗)。同時登録に負けた側は Bandai に作った鍵を DeletePasskey で消し、結果は `already`。複数インスタンス間でも効く
- 登録の保存直後に「このジョブのセッションがまだあるか」は確かめない。初回ログインの token は Cookie 発行(`/result` の done)とセッション保存(スクレイピング後)より前なので存在確認が常に偽になり、確かめる意味が無い

### (g) 鍵・Cookie・認証情報をログやエラーに出さない
- `PasskeyCredential`、暗号化した値、jar、cookie JSON は `%v` でもログでも出さない。ログに出すのは userKey(ハッシュ)、結果の分類、scraper のエラーだけ。scraper のエラーは既に URL クエリを外していて、サイトのメッセージは sanitize 済み
- Firestore のエラーは doc パスを含むので、`status.Code` だけに落とす(`sessionUpdateError` と同じやり方)
- 登録・ログインの credential はフォームの本文で送り、URL には載せない(現行の実装どおり)

### 却下した代替案
- パスキー用に別の暗号鍵(`PASSKEY_ENCRYPTION_KEY`)を設ける案: 要求が既存の鍵の再利用を指定しているので採らない。ローテーションしたときの影響は残課題に書く
- 設定画面から後で登録できるようにする案: 要求に無いので入れない

## 2. 変更ファイルと変更内容
| ファイル | 変更 |
|---|---|
| `internal/scraper/passkey.go` | 検証用コードを削除する(`ListPasskeyIDs`・`describeResponse`・`lastShape`・`passkeyListURL`・`sort` の import・`fmt.Println`)。`ErrPasskeyLimit` を足す。`RegisterPasskey` の戻り値を `(cred, err)` にして attestation を返さない。`DeletePasskey` は redirect が `passkeyEnd` を含まなければ error を返す |
| `internal/scraper/login.go` | `lastShape` を削除する。`NewClientWithJar` を足し、`NewClient` はこれを使って作る。`getAPI`/`postAPI` に追加フィールド用の `getAPIInto`/`postAPIInto` を足し、パスキー API はこれに寄せて解析・クッキー反映の重複を持たない |
| `internal/scraper/scraper.go` | `ScrapingOption.Relogin` と、(d) の再試行を足す |
| `internal/scraper/passkey_test.go`, `partial403_test.go` | テストを足す(4章)。fakeSite には「指定した Cookie が無ければ戦績トップを login へ 302 する」フィールドを足す |
| `internal/session/jar.go` | `OpenJar(sealed) (http.CookieJar, error)`(Decrypt と DeserializeJar をまとめたもの)を足す |
| `internal/firestore/passkey.go`(新規) | `passkeys/{userKey}` の Load・Save・Delete |
| `internal/passkey/`(新規。`passkey.go`・`passkey_test.go`) | `Manager`(登録・再ログイン・解除の判断を持つ) |
| `internal/model/types.go` | `JobSnapshot.PasskeyResult` を足す |
| `internal/pipeline/pipeline.go`(+test) | Job のフィールド、フック `passkeys`・`scrapeWithOption`、登録、Relogin の受け渡し、キャンセル時の Revoke |
| `internal/autorefresh/autorefresh.go`(+test) | `deps.relogin` を足し、ScrapingOption に Relogin を渡す。`openJar` は `session.OpenJar` に委ねる |
| `internal/server/server.go` | `analyzeRequest.Passkey`、`analyzeFlags`、/result の `passkey`、`handleSessionDelete` での解除、`/passkey` の登録 |
| `internal/server/passkey.go`(新規。+test) | `passkeyAPI`(GET・DELETE /passkey、`revokeForSession`) |
| `static/index.html` | remember-group の直後に同意欄を足す(`remember-label` などの既存クラスを使い回し、CSS は足さない。初期状態は `style="display:none"`) |
| `static/app.js` | 起動時に GET /passkey を呼んで同意欄を出し分ける。remember との連動、POST /analyze に `passkey` を載せる、完了時とログアウト時の通知、`PASSKEY_ACTIONS` を REPORT_ACTIONS に入れる |
| `static/lib/passkey.js`(新規。import なし)+ `static/__tests__/passkey.test.js` | 通知文言と設定行の純粋関数 |
| `static/components/shell.js` | `PasskeySettings` を足し、MoreView の設定 Panel で AutoRefreshSettings の後に置く。unavailable や読み込み中は何も描かない(既存の基準画像を変えないため) |
| `static/components/report/report.js` | MoreView に `passkey=${actions.passkey}` を渡す(呼び出し箇所を grep で数えること。ナレッジ props-injection) |
| `tools/ui-check/server.js`・`check.js`・`preview/seed.js`・`screens.js` | モック、START_URL、画面3つ(4章) |
| `cmd/passkey-probe/` | ディレクトリごと削除する(未追跡。要求5) |
| `CLAUDE.md`・`README.md` | コード構成、依存の向き、エンドポイント一覧、ui-check の画面数と枚数 |
| `infra/README.md` | セッション鍵の版を足す手順に1行追記する: 「切り替えると保存したパスキーも復号できなくなる」 |

## 3. インターフェース
```go
// scraper
var ErrPasskeyLimit = errors.New("パスキーの登録数が上限")
func NewClientWithJar(jar http.CookieJar) *Client
func (c *Client) RegisterPasskey() (*PasskeyCredential, error)
func (c *Client) DeletePasskey(credentialID string) error // redirect に passkeyEnd が無ければ error
// ScrapingOption に追加。SavedJar 失効時に1回だけ呼ぶ。ErrLoginFailed を含むエラーは再入力が要ることを示す
Relogin func() (http.CookieJar, error)

// session
func OpenJar(sealed []byte) (http.CookieJar, error)

// firestore(NotFound は Load なら nil,nil、Delete なら nil。エラーは status.Code だけ)
func LoadPasskey(ctx context.Context, userKey string) ([]byte, error)
func CreatePasskey(ctx context.Context, userKey string, sealed []byte) error // 既にあれば ErrPasskeyExists(Firestore の Create)
func DeletePasskeyIf(ctx context.Context, userKey string, match func(sealed []byte) bool) error // トランザクション。満たさなければ何もしない

// passkey
type Result string // Registered="registered" Already="already" Limit="limit" Failed="failed"
type RevokeResult string // RevokeNone="none" RevokeRemoved="removed" RevokeLocalOnly="local_only" RevokeFailed="failed"
var ErrNoPasskey = fmt.Errorf("保存したパスキーが無い: %w", scraper.ErrLoginFailed)
type Store interface {
	Load(ctx context.Context, userKey string) ([]byte, error)
	Create(ctx context.Context, userKey string, sealed []byte) error // 既にあれば ErrExists
	DeleteIf(ctx context.Context, userKey string, match func(sealed []byte) bool) error // 読み込んだ鍵と credential ID が同じときだけ消す
}
type Bandai interface {
	Register(jar http.CookieJar) (*scraper.PasskeyCredential, error)
	Login(cred *scraper.PasskeyCredential) (http.CookieJar, error)
	Delete(jar http.CookieJar, credentialID string) error
}
func New(store Store, bandai Bandai, seal, open func([]byte) ([]byte, error)) *Manager
func Default() *Manager // firestore + scraper(NewClient("","")/NewClientWithJar) + session.Encrypt/Decrypt
func (m *Manager) Registered(ctx context.Context, userKey string) (bool, error) // 復号できる鍵だけ true
func (m *Manager) Register(ctx context.Context, userKey string, jar http.CookieJar) Result
// Relogin: 鍵が無ければ ErrNoPasskey。Bandai が ErrLoginFailed で拒否したら保存鍵を消し、そのエラーを返す。通信系のエラー(net.Error・タイムアウト・5xx 等)なら鍵を残し、それ以外は ErrLoginFailed でラップして鍵を消す
func (m *Manager) Relogin(ctx context.Context, userKey string) (http.CookieJar, error)
func (m *Manager) Revoke(ctx context.Context, userKey string, jar http.CookieJar) (RevokeResult, error) // error は保存鍵の読み書きの失敗だけ

// pipeline
type Job struct { /* 追加 */ RegisterPasskey bool `json:"-"`; PasskeyResult string `json:"-"` }
type passkeyOps interface { Register(...) passkey.Result; Relogin(...) (http.CookieJar, error); Revoke(...) (passkey.RevokeResult, error) }
var passkeys passkeyOps = passkey.Default()
var scrapeWithOption = scraper.ScrapingWithOption

// server
type analyzeRequest struct { /* 追加 */ Passkey bool `json:"passkey"` }
func analyzeFlags(req analyzeRequest, encryption bool) (remember, registerPasskey bool) // passkey は remember と encryption が両方真のときだけ真
type passkeyAPI struct { rl *rateLimiter; ops interface{ Registered(...); Revoke(...) }; enabled func() bool; loadSession func(string) (string, []byte, error); openJar func([]byte) (http.CookieJar, error) }
func (a *passkeyAPI) handle(w http.ResponseWriter, r *http.Request)                // GET/DELETE /passkey
func (a *passkeyAPI) revokeForSession(ctx context.Context, token string) passkey.RevokeResult
const passkeyRevokeTimeout = 20 * time.Second
func handleSessionDelete(w http.ResponseWriter, r *http.Request, pk *passkeyAPI)
```
- /result の `matchesResponse` に `Passkey string json:"passkey,omitempty"` を足す
- DELETE /passkey の応答コード: available=false なら 404、セッションが無ければ 401(「ログイン状態が保持されていません」)、保存鍵の読み書きに失敗したら 500。`passkeyAPI.rl` が設定されていればレート制限をセッション確認より先に掛ける(/reanalyze と同じ)

Run への挿入位置: AfterLogin の直後、`j.RegisterPasskey && !usingSession` のときに `Register` を同期で呼び、`PasskeyResult` を lock の内側でセットする。結果が `Registered` なら defer を登録し、終了時の Status が Cancelled のとき `Revoke(context.WithTimeout(Background, 20s), userKey, jar)` を呼ぶ。`usingSession` のときは `scrapingOpt.Relogin = func() { return passkeys.Relogin(ctx, j.UserKey) }` を渡す。

フロントで固定する文言(テストと ui-check で照合する):
- 同意欄のラベル: `パスキーを登録して次回から入力を省く`
- 説明(`details[data-ui="passkey-info"]`)に入れる文: `catalyzer がバンダイナムコID にパスキーを1件登録します` / `バンダイナムコID のパスキー設定からいつでも取り消せます` / `「その他」のパスキーを解除・ログアウトでも削除します` / `ログイン状態を保持するときだけ登録できます`
- `registerNotice('limit')`(warn): `バンダイナムコID のパスキーが上限の5件に達しているため、パスキーを登録しませんでした。不要なパスキーをバンダイナムコID のパスキー設定で削除すると、次回のログインで登録できます。`
- `registerNotice('failed')`(warn): `パスキーを登録できませんでした。次回もパスワードでログインしてください。`
- それ以外の結果は null
- `revokeNotice('local_only')`(warn): `catalyzer に保存したパスキーは削除しました。バンダイナムコID 側のパスキーの削除は確認できませんでした。バンダイナムコID のパスキー設定を確認し、残っていれば削除してください。`(タイムアウトでも返り、後から成功している可能性があるので断定しない)
- `revokeNotice('failed')`(warn): `保存したパスキーを削除できませんでした。バンダイナムコID のパスキー設定から削除してください。`
- `revokeNotice('removed')`(info): `パスキーを解除しました。`(設定画面だけで出す。ログアウトでは warn のときだけ出す)
- 設定の行: main は `パスキー`。sub は registered なら `登録済み。バンダイナムコID のログインが切れても、パスキーで自動で入り直します`、未登録なら `ログイン時に「パスキーを登録」を選ぶと登録できます`。registered のときは `パスキーを解除` ボタン(`more-btn-sub`)を出す。ラッパーは `data-ui="passkey-settings"`

## 4. テスト計画
Bandai 側は RoundTripper(scraper)とフェイクの `Bandai`・`Store`(passkey)で差し替え、実アカウントには触らない。`http.DefaultTransport` を差し替えるテストは並列にしない。passkey パッケージでは `TestMain` で `SESSION_ENCRYPTION_KEY` を先に設定しておく(`session` は sync.Once で鍵を読むため)。

| パッケージ | テスト名 | 検証内容 |
|---|---|---|
| passkey | TestRegisterSealsAndReloginOpens | 鍵の暗号化保存の往復。保存した値に秘密鍵の生バイトが含まれず、Relogin が同じ cred で Login を呼ぶ |
| passkey | TestRegisterSkipsWhenStored | 保存済みなら Bandai.Register を呼ばず `already` |
| passkey | TestRegisterLimitSavesNothing | ErrPasskeyLimit なら `limit` で、Save を呼ばない |
| passkey | TestRegisterSaveFailureUndoesAtBandai | Save が失敗したら Bandai.Delete を呼び `failed` |
| passkey | TestReloginRejectedDeletesStored | パスキーログイン失敗で保存鍵を削除し、エラーが ErrLoginFailed を含む |
| passkey | TestReloginTransientKeepsStored | 通信系(url.Error 等)なら Delete を呼ばず、エラーが ErrLoginFailed を含まない |
| passkey | TestReloginNonTransientDeletesStored | options 空などの失敗は鍵を消し、エラーが ErrLoginFailed を含む |
| passkey | TestReloginServerErrorKeepsStored | `ErrServerError`(HTML の 503 等)は一時扱いで、鍵を消さず ErrLoginFailed にもならない |
| passkey | TestRevokeStoreDeleteFailureStillTriesBandai | 保存鍵の削除が失敗しても Bandai.Delete を試し `failed` |
| scraper | TestPasskeyAPIClassifiesNonJSON | JSON でない応答を status で分類し、ErrLoginFailed・失効扱いにしない |
| scraper | TestPasskeyAPIBodyReadFailureIsTransient | 本文の読み取り失敗は ErrHTTPRequestFailed |
| passkey | TestRegisteredOnlyWhenDecryptable | 復号できない鍵は登録済みにしない |
| passkey | TestRevokeStoreFailureReportsFailed | 保存鍵の読み込み失敗は `failed` と error |
| passkey | TestReloginWithoutKey | 鍵が無ければ ErrNoPasskey で、Login を呼ばない |
| passkey | TestRevokeDeletesBandaiAndStored | 解除で Bandai.Delete(正しい credID)と Store.Delete の両方が呼ばれ `removed` |
| passkey | TestRevokeFallsBackToPasskeyLogin | jar での削除に失敗したら、Login してから Delete して `removed` |
| passkey | TestRevokeBandaiFailureStillDeletesStored | Bandai 側が全部失敗しても Store.Delete は呼ばれ `local_only` |
| passkey | TestRevokeTimeout | Bandai.Delete が止まっても ctx の期限で `local_only` を返す |
| scraper | TestReloginOnlyWhenSavedJarExpired | 再ログインの優先順。有効な jar なら Relogin を呼ばない。失効なら1回呼び、新しい jar でやり直して、戻り値もその jar |
| server | TestRevokeFailureIsReported | 解除失敗が DELETE /session の `passkey:failed`、DELETE /passkey の 500+`result:failed` に載る |
| server | TestRevokeIgnoresClientCancel | 切断済みの ctx でも解除は打ち切られない |
| server | TestPasskeyDeleteRateLimitedBeforeSession | レート制限がセッション確認より先 |
| server | TestApplyAnalyzeFlags | /analyze の要求が Job.RegisterPasskey に配線される |
| scraper | TestReloginFailureClassification | Relogin が ErrLoginFailed なら IsSessionExpired が真、通信エラーなら偽 |
| scraper | TestRegisterPasskeyLimit | create_init が max_count を返したら ErrPasskeyLimit で、create を POST しない |
| scraper | TestDeletePasskeyRequiresEndRedirect | redirect が passkeyEnd なら nil、login なら error |
| pipeline | TestRunRegistersPasskeyOnlyWithConsent | 同意が無ければ登録しない。同意ありなら1回呼んで Snapshot に結果が入る。SavedJar のときは呼ばない |
| pipeline | TestRunRevokesPasskeyWhenCancelledAfterRegister | 登録した後にキャンセルされたら Revoke が呼ばれる(scrape のフェイクが ErrCanceled を返す) |
| pipeline | TestRunPassesReloginForSavedJar | SavedJar のとき opt.Relogin が渡り、呼ぶと passkeys.Relogin(userKey) が呼ばれる |
| autorefresh | TestProcessPassesRelogin | ScrapingOption.Relogin が渡り、d.relogin(userKey) が呼ばれる |
| server | TestAnalyzePasskeyRequiresRemember | analyzeFlags は remember=false か encryption=false なら passkey を偽にする |
| server | TestPasskeyStatus | GET: unavailable、available で未登録、セッションありで登録済み |
| server | TestPasskeyDeleteRequiresSession | DELETE: Cookie なしは 401、ありは Revoke を呼んで 200 |
| server | TestSessionDeleteRevokesPasskey | DELETE /session は DeleteSession の前に revoke を呼び、結果を `passkey` で返す |

JS: `static/__tests__/passkey.test.js` で、registerNotice(limit/failed/registered/already/undefined)、revokeNotice(local_only/failed/removed/none)、設定行の出し分けを検証する(4件以上)。

ui-check はローカルで回さない。画面を3つ足し、`tools/ui-check/screens.test.js` が手元で通ることだけ確かめる。
- モック: GET /passkey は Cookie `preview_passkey`(`available`/`registered`)で出し分け、無ければ `{available:false, registered:false}`。DELETE /passkey は `{registered:false, result:'local_only'}` を返す。server.js に `/__preview/passkey-login`(Set-Cookie で `preview_passkey=available` を立てて `/` へ 302)を足す。seed.js は `?passkey=registered` で Cookie を立てる
- START_URL に `login-passkey` と `report-passkey`(`/__preview/?session=valid&passkey=registered`)を足す
- 画面: `login-passkey`(remember を押してから説明を開く。上の固定文言を required にする)、`mobile-more-passkey`(`パスキーを解除` ボタン)、`mobile-more-passkey-revoked`(解除を押した後に local_only の案内が出る)
- 既存の `login`・`more` は、モックが既定で unavailable を返すので画面が変わらない
- PR には `ui-baseline` ラベルを付け、CI で新しい画面の基準を撮る

## 5. 完了条件(すべて worktree で実行する)
| 条件 | 検証コマンド | 期待値 |
|---|---|---|
| ビルドできる | `go build ./cmd/server` | exit 0 |
| Go のテストが全部通る | `go test -race -count=1 ./internal/...` | exit 0(FAIL 0件) |
| 新しく足した Go テスト34本が通る | `go test -race -count=1 -v ./internal/passkey/ ./internal/scraper/ ./internal/pipeline/ ./internal/autorefresh/ ./internal/server/ 2>&1 \| grep -cE -- '--- PASS: (TestRegisterSealsAndReloginOpens\|TestRegisterSkipsWhenStored\|TestRegisterLimitSavesNothing\|TestRegisterSaveFailureUndoesAtBandai\|TestReloginRejectedDeletesStored\|TestReloginTransientKeepsStored\|TestReloginWithoutKey\|TestRevokeDeletesBandaiAndStored\|TestRevokeFallsBackToPasskeyLogin\|TestRevokeBandaiFailureStillDeletesStored\|TestRevokeTimeout\|TestReloginOnlyWhenSavedJarExpired\|TestReloginFailureClassification\|TestRegisterPasskeyLimit\|TestDeletePasskeyRequiresEndRedirect\|TestRunRegistersPasskeyOnlyWithConsent\|TestRunRevokesPasskeyWhenCancelledAfterRegister\|TestRunPassesReloginForSavedJar\|TestProcessPassesRelogin\|TestAnalyzePasskeyRequiresRemember\|TestPasskeyStatus\|TestPasskeyDeleteRequiresSession\|TestSessionDeleteRevokesPasskey|TestReloginNonTransientDeletesStored|TestRegisteredOnlyWhenDecryptable|TestRevokeStoreFailureReportsFailed|TestRevokeFailureIsReported|TestRevokeIgnoresClientCancel|TestPasskeyDeleteRateLimitedBeforeSession|TestApplyAnalyzeFlags|TestReloginServerErrorKeepsStored|TestRevokeStoreDeleteFailureStillTriesBandai|TestPasskeyAPIClassifiesNonJSON|TestPasskeyAPIBodyReadFailureIsTransient) '` | `34` |
| lint の指摘が無い | `golangci-lint run` | 指摘 0件・exit 0 |
| フォーマットの差分が無い | `gofmt -l .` | 出力なし |
| JS のテストが全部通る | `node --test 'static/__tests__/*.test.js' 'tools/ui-check/*.test.js'` | `# fail 0`・exit 0 |
| パスキーの JS テストが通る | `node --test static/__tests__/passkey.test.js` | `# fail 0` かつ `# pass` が4以上 |
| 検証用コードが残っていない(scraper) | `grep -rnE 'ListPasskeyIDs\|describeResponse\|lastShape\|passkeyListURL\|fmt\.Println' internal/scraper/` | 出力なし(exit 1) |
| 検証用 CLI を削除した | `test -e cmd/passkey-probe; echo $?` | `1` |
| ui-check の画面を3つ足した | `node -e "import('./tools/ui-check/screens.js').then(m=>console.log(m.SCREENS.length))"` | 着手前の値 +3(着手前に同じコマンドで測って記録する。着手前は 103。完了時は 106) |
| CLAUDE.md の画面数・枚数が実数と合っている | `grep -c "<N>画面×ダーク/ライトの<2N>枚" CLAUDE.md`(N は上の行の値) | `1` |
| CLAUDE.md のコード構成を更新した | `grep -c 'internal/passkey/' CLAUDE.md` | 1以上 |
| README の構成表を更新した | `grep -c 'internal/passkey/' README.md` | 1以上 |
| ローテーションの注意を追記した | `grep -c 'パスキー' infra/README.md` | 1以上 |

**レビューの観点(完了条件には入れない):** 同意の説明が分かりやすいか。ログ・エラー・`%v` に鍵・jar・cookie が出ていないか。DELETE /session の待ち時間(最大20秒)が許容できるか。ScrapingWithOption の再試行で OnLoginSuccess の扱いが既存と変わっていないか。依存の向き(`scraper`/`firestore`/`session` ← `passkey` ← `pipeline`/`autorefresh`/`server`)。

## 6. 実装の手順(手順ごとに `go build ./cmd/server && go test -race ./internal/<対象>/` で確かめる)
1. scraper: 検証用コードの削除、`NewClientWithJar`、`ErrPasskeyLimit`、`RegisterPasskey` の戻り値、`DeletePasskey` の redirect 判定、`Relogin` と再試行。テスト4本。`cmd/passkey-probe` を削除する
2. `session.OpenJar` と `firestore/passkey.go`。autorefresh の `openJar` を `OpenJar` に委ねる
3. `internal/passkey` の Manager。テスト11本
4. model と pipeline(フィールド、フック、登録、Relogin、キャンセル時の Revoke)。テスト3本
5. autorefresh の relogin。テスト1本
6. server(`analyzeFlags`、/result、`passkey.go`、DELETE /session)。テスト4本
7. フロント(index.html、app.js、lib/passkey.js とテスト、shell.js、report.js)。test-js
8. ui-check(モック、START_URL、画面3つ)。screens.test.js
9. CLAUDE.md、README.md、infra/README.md。5章の表を最後に全部回す

## 7. 残課題(設計書に残す)
- パスキーログインで得たセッションで `passkey/delete` が通るかは未検証。通らなければ常に `local_only` の案内になる。stg の実機で確認する
- Bandai 側で削除された鍵でログインしたときの応答の形は未検証。`ErrLoginFailed` 系なら一律に保存鍵を消す。仕様変更などで誤って拒否された場合は、Bandai 側に孤児が残りうる
- `SESSION_ENCRYPTION_KEY` をローテーションすると、保存した鍵が全部復号できなくなる。消して再登録になるが、旧い鍵は Bandai 側に孤児として残る(一覧 API が reauth を要求するので掃除できない)
- Cookie のセッション(30日)が切れた後はパスキーを使えない(所持の証明が無いため)
  - 延長されるのはページの読み込み(`GET /session`)と再分析の成功時。切れるのは30日以上どちらも無かったときだけで、開きっぱなしで復帰するだけなら延びない
  - 延長に絶対的な上限は設けない。盗まれた Cookie でできるのは catalyzer 上の操作(戦績の取得・再分析・メモの編集・パスキーの解除など)で、Bandai の jar と鍵はサーバーの外に出ない。上限を設けると、2027年2月以降は上限に達するたびに OTP での再ログイン(未対応)が要る
  - 2027年2月にパスワードログインが終わると、新規登録も期限切れ後の再ログインもメール認証コード(OTP)が要る。OTP はスコープ外
- 分析の途中(戦績トップより後)で失効した場合は再ログインしない
- 放置ユーザーの鍵は TTL が無いので残り続ける
- 登録したあと分析が失敗すると、登録結果は通知されない(設定画面では確認できる)

- create 成功時の応答(redirect 先)は公開 JS(passkey.html)が redirect / redirect_no-cache があれば遷移するだけで、`passkeyEnd` 等の固定先は読み取れない。現状は `result: OK` を成功とする。stg 実機で要確認(create 応答の redirect の形)
- `max_count` の位置(トップレベルか data 内か)も stg で確認する。現状はトップレベルを読む(公開 JS の `datas['max_count']` は応答のトップレベル。確証はこれ以上取れていない)
- レビュー2周目の nit2-3 は見送り
- `max_count` は公開 JS では真偽判定(`if (datas['max_count'])`)。値が上限値(数)なのか真偽なのかの実形は未確認だが、真偽判定で足りる。stg 実機で応答の実形を確認する
- レビュー1周目の nit-3/7/8 は見送り。正常終了時に Revoke が呼ばれない否定テストは、正常終了パスが実サイトへの HTTP(タグ相方取得)を伴うため書いていない(エラー終了では呼ばれないことを TestRunRegistersPasskeyOnlyWithConsent で確認)

## 8. ナレッジ候補・起票候補
ナレッジ候補(knowledge-add):
- 「パスキーは catalyzer の Cookie セッションに束ねて使う」: userKey はメールアドレスから導けるので、メールアドレスだけでパスキーログインさせると他人が入れる。remember=false では登録しない
- 「保存鍵はユーザー単位で TTL なし」: TTL で黙って消すと Bandai 側に孤児が残り、上限5件を食う。一覧が取れないので後から掃除できない
- 「`SESSION_ENCRYPTION_KEY` のローテーションは保存パスキーを無効にする」(既存の session-key-secret-version-pinned.md への追記でもよい)

起票候補(issue-create):
- 2027年2月のパスワードログイン終了に向けて、メール認証コード(OTP)ログインに対応する
- 分析途中のセッション失効でもパスキーで再ログインして続きから取る
- Bandai 側に残った孤児パスキーの扱い(一覧が取れない前提で、案内の UI か手順書を用意する)
- 認証 API が 4xx/2xx の非 JSON を返し続ける(仕様変更・エンドポイント廃止)と、再ログインは一時エラー扱いのままで利用者はログアウトしないとログイン画面に戻れない。保守側(鍵を消さない)に倒した判断(review-3 S3-1)。stg 実機で応答の形を確認後に 4xx を恒久扱いへ寄せるか再検討する
- 認証 API の 403/429 で forbidden403 のブロックが掛かり文言が vsmobile 向けになる(review-3 nit3-1)。Firestore 削除失敗かつ Bandai 削除成功でも結果は failed(nit3-2)
