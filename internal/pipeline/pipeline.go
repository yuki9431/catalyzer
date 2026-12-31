// Package pipeline implements the analysis pipeline with job management.
package pipeline

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"
	fs "github.com/yuki9431/catalyzer/internal/firestore"
	"github.com/yuki9431/catalyzer/internal/gradelist"
	"github.com/yuki9431/catalyzer/internal/model"
	"github.com/yuki9431/catalyzer/internal/mslist"
	"github.com/yuki9431/catalyzer/internal/passkey"
	"github.com/yuki9431/catalyzer/internal/scraper"
	"github.com/yuki9431/catalyzer/internal/session"
)

// DefaultMSListPath はデフォルトのMSリストパス
const DefaultMSListPath = "data/ms_list.json"

// DefaultNationalStatsPath はデフォルトの全国統計パス
const DefaultNationalStatsPath = "data/national_ms_stats.json"

// DefaultGradeListPath はデフォルトのグレードリストパス
const DefaultGradeListPath = "data/grade_list.json"

// prelimBatchSize はスクレイピング中に速報レポートを更新する間隔（試合数）
const prelimBatchSize = 20

// prelimFirstBatchSize は初回速報レポートを発火する試合数。
// 初回だけ早く画面を表示し、以降はprelimBatchSize間隔で更新する（分析の頻発を避ける）
const prelimFirstBatchSize = 5

// Job はバックグラウンドジョブの情報
type Job struct {
	ID                 string          `json:"id"`
	Status             model.JobStatus `json:"status"`
	Message            string          `json:"message,omitempty"`
	Progress           int             `json:"progress,omitempty"`
	ProgressTotal      int             `json:"progress_total,omitempty"`
	Report             string          `json:"report,omitempty"`
	PreliminaryReport  string          `json:"preliminary_report,omitempty"` // 終わったジョブは1時間以上残るので、どの終わり方でも空にする(#874)
	PreliminaryVersion int             `json:"preliminary_version,omitempty"`
	Error              string          `json:"error,omitempty"`
	PartialData        bool            `json:"partial_data,omitempty"`
	LoggedIn           bool            `json:"logged_in,omitempty"`
	UserKey            string          `json:"-"`
	Remember           bool            `json:"-"`
	SessionToken       string          `json:"-"`
	PrevSessionToken   string          `json:"-"` // パスワードでの分析を始めたとき、ブラウザに残っていたセッション
	SavedJar           http.CookieJar  `json:"-"`
	RegisterPasskey    bool            `json:"-"` // パスキー登録に同意した(パスワードログイン時だけ登録する)
	PasskeyResult      string          `json:"-"` // passkey.Result。登録を試みなければ空
	// AfterLogin はログイン成功後にユーザー単位の可否を判定する。拒否なら clientErr を返す(ログイン前に登録の有無を漏らさない)
	AfterLogin  func(userKey string) (release func(), clientErr string) `json:"-"`
	completedAt time.Time
	ctx         context.Context    // スクレイピングのキャンセル用Context（NewJobで生成）
	cancel      context.CancelFunc // ctxのキャンセル関数。CancelJobから呼ばれる
	abortErr    string             // AbortJob が残す文言。空なら中断は利用者のキャンセル

	ClassRecord *model.ClassRecord `json:"-"` // 公式サイトのクラスマッチ通算戦績（取得失敗時nil）
}

// ジョブストア（インメモリ）
var (
	jobs   = make(map[string]*Job)
	jobsMu sync.RWMutex
)

// NewJob はジョブを作成してストアに登録する
func NewJob() *Job {
	ctx, cancel := context.WithCancel(context.Background())
	j := &Job{
		ID:     uuid.New().String(),
		Status: model.StatusPending,
		ctx:    ctx,
		cancel: cancel,
	}
	jobsMu.Lock()
	jobs[j.ID] = j
	jobsMu.Unlock()
	return j
}

// CancelJob は実行中のジョブのスクレイピング処理を中断する。
// 存在しない、または既に完了したジョブに対しては安全な no-op。
func CancelJob(id string) {
	jobsMu.Lock()
	defer jobsMu.Unlock()
	if j, ok := jobs[id]; ok && j.cancel != nil {
		j.abortErr = "" // 中断の後でも、利用者のキャンセルを優先する
		j.cancel()
	}
}

// AbortJob は CancelJob と同じく中断するが、ジョブを clientErr のエラーで終える。
func AbortJob(id, clientErr string) {
	jobsMu.Lock()
	defer jobsMu.Unlock()
	// 利用者が先にキャンセルしていたら、そちらを優先する
	if j, ok := jobs[id]; ok && j.ctx.Err() == nil {
		j.abortErr = clientErr
		j.cancel()
	}
}

// GetJob はIDからジョブを取得する
func GetJob(id string) (*Job, bool) {
	jobsMu.RLock()
	j, ok := jobs[id]
	jobsMu.RUnlock()
	return j, ok
}

// Snapshot はジョブ状態のスナップショットを返す
func (j *Job) Snapshot() model.JobSnapshot {
	jobsMu.RLock()
	defer jobsMu.RUnlock()
	return model.JobSnapshot{
		ID:                 j.ID,
		Status:             j.Status,
		Message:            j.Message,
		Progress:           j.Progress,
		ProgressTotal:      j.ProgressTotal,
		Report:             j.Report,
		PreliminaryReport:  j.PreliminaryReport,
		PreliminaryVersion: j.PreliminaryVersion,
		Error:              j.Error,
		PartialData:        j.PartialData,
		LoggedIn:           j.LoggedIn,
		UserKey:            j.UserKey,
		ClassRecord:        j.ClassRecord,
		PasskeyResult:      j.PasskeyResult,
	}
}

// newCookieJar はパスワードでログインする(テストで差し替える)
var newCookieJar = scraper.NewCookieJar

// passkeyOps はパスキーの登録・再ログイン・解除(テストで差し替える)
type passkeyOps interface {
	Register(ctx context.Context, userKey string, jar http.CookieJar) passkey.Result
	Relogin(ctx context.Context, userKey string) (http.CookieJar, error)
	Revoke(ctx context.Context, userKey string, jar http.CookieJar) (passkey.RevokeResult, error)
}

var passkeys passkeyOps = passkey.Default()

// scrapeWithOption はスクレイピング本体(テストで差し替える)
var scrapeWithOption = scraper.ScrapingWithOption

// On403Func は403検出時に呼び出されるコールバック型
type On403Func func(userHash string)

// Run はスクレイピング→分析を実行し、レポートをジョブに保存する
func Run(j *Job, username, password string, on403 ...On403Func) {
	// ジョブ完了時にContextを解放する（CancelJobがこの後呼ばれても no-op）
	if j.cancel != nil {
		defer j.cancel()
	}
	// 開始前に既にキャンセル済み（ログアウト直後など）なら何もせず中断状態にする
	if j.ctx != nil && j.ctx.Err() != nil {
		finishCanceled(j)
		return
	}

	jobsMu.Lock()
	if j.UserKey == "" {
		j.UserKey = model.UserKey(username)
	}
	jobsMu.Unlock()
	updateStatus(j, model.StatusScraping)

	// パスワードのログインを先に済ませ、ユーザーに依存する判定・読み込みはその後に行う
	usingSession := j.SavedJar != nil
	jar := j.SavedJar
	if !usingSession {
		var loginErr error
		jar, loginErr = newCookieJar(username, password)
		if loginErr != nil || (j.ctx != nil && j.ctx.Err() != nil) {
			// ログイン段階では本人と確定していないので、userKey に 403 ブロックを付けない
			failScrape(j, loginErr, usingSession, nil)
			return
		}
	}
	if j.AfterLogin != nil {
		release, clientErr := j.AfterLogin(j.UserKey)
		if clientErr != "" {
			setError(j, clientErr, "rejected after login")
			return
		}
		if release != nil {
			defer release()
		}
	}

	if j.RegisterPasskey && !usingSession {
		defer registerPasskey(j, jar)()
	}

	lists := loadStaticLists()

	// Firestoreから既存scoresを読み取り
	var since time.Time
	existingScores, err := fs.LoadScores(j.UserKey)
	if err != nil {
		log.Printf("[WARN] Failed to load scores from Firestore: %v", err)
	}
	exists := len(existingScores) > 0

	if exists {
		since, err = fs.GetLatestDatetime(j.UserKey)
		if err != nil {
			log.Printf("[WARN] Failed to read latest datetime from Firestore: %v", err)
		}
		if !since.IsZero() {
			log.Printf("[INFO] Fetching scores after %s", since.Format("2006-01-02 15:04"))
		}
	}

	// スクレイピング
	log.Printf("[INFO] Scraping for user (hash: %s)", j.UserKey)
	onProgress := func(current, total int) {
		jobsMu.Lock()
		j.Message = "戦歴データを取得中"
		j.Progress = current
		if total > j.ProgressTotal {
			j.ProgressTotal = total
		}
		jobsMu.Unlock()
	}

	// 20試合ごとに速報マッチデータを段階的に更新するコールバック
	var batchAnalysisMu sync.Mutex
	var batchWg sync.WaitGroup
	defer batchWg.Wait()
	onBatchReady := func(batchScores model.DatedScores) {
		if !batchAnalysisMu.TryLock() {
			return
		}
		batchWg.Add(1)
		go func() {
			defer batchAnalysisMu.Unlock()
			defer batchWg.Done()

			mslist.FillMsNames(batchScores, lists.msNames)
			merged := mergeScores(existingScores, batchScores)

			matches := buildMatchesJSON(merged, lists.msCosts, lists.gradeRanks)
			if matches != "" && setPreliminary(j, matches) {
				log.Printf("[INFO] Job %s: incremental preliminary matches ready (%d scores)", j.ID, len(merged))
			}
		}()
	}

	scrapingOpt := scraper.ScrapingOption{
		OnProgress:     onProgress,
		OnBatchReady:   onBatchReady,
		BatchSize:      prelimBatchSize,
		FirstBatchSize: prelimFirstBatchSize,
		// 既存データの速報はログイン成功後に出す。メールアドレスだけで他人の戦績を返さない
		OnLoginSuccess: func() {
			prelimMatches := ""
			if exists {
				prelimMatches = buildMatchesJSON(existingScores, lists.msCosts, lists.gradeRanks)
			}
			jobsMu.Lock()
			j.LoggedIn = true
			jobsMu.Unlock()
			if prelimMatches != "" {
				setPreliminary(j, prelimMatches)
			}
			log.Printf("[INFO] Job %s: login succeeded", j.ID)
		},
		SavedJar: jar,
		Context:  j.ctx,
	}
	if usingSession {
		scrapingOpt.Relogin = func() (http.CookieJar, error) { return passkeys.Relogin(jobContext(j), j.UserKey) }
	}

	datedScores, jar, err := scrapeWithOption(username, password, since, scrapingOpt)
	// 403の場合でも途中データがあれば保存・分析を続行する
	is403WithPartialData := errors.Is(err, scraper.ErrAccessDenied) && len(datedScores) > 0
	if (err != nil && !is403WithPartialData) || (j.ctx != nil && j.ctx.Err() != nil) {
		failScrape(j, err, usingSession, on403)
		return
	}
	if is403WithPartialData {
		log.Printf("[WARN] Job %s: 403 occurred but %d partial scores available, saving partial data", j.ID, len(datedScores))
		if len(on403) > 0 && on403[0] != nil {
			on403[0](j.UserKey)
		}
	}

	// remember=true でログイン成功時、CookieJarを暗号化してFirestoreに保存
	if j.Remember && jar != nil && session.Enabled() && j.SessionToken != "" {
		go func() {
			jarData, sessErr := session.SerializeJar(jar)
			if sessErr != nil {
				log.Printf("[WARN] Failed to serialize CookieJar: %v", sessErr)
				return
			}
			encData, sessErr := session.Encrypt(jarData)
			if sessErr != nil {
				log.Printf("[WARN] Failed to encrypt CookieJar: %v", sessErr)
				return
			}
			// 再分析は既存セッションの更新に限る。実行中にログアウトされたセッションを作り直さない
			if usingSession {
				sessErr = fs.RefreshSession(j.SessionToken, encData)
			} else {
				sessErr = fs.SaveSession(j.SessionToken, j.UserKey, encData)
			}
			if errors.Is(sessErr, fs.ErrSessionNotFound) {
				log.Printf("[INFO] Job %s: session was deleted during the job, not saving", j.ID)
			} else if sessErr != nil {
				log.Printf("[WARN] Failed to save session: %v", sessErr)
			}
		}()
	}
	if len(datedScores) == 0 && !exists {
		setError(j, "戦績データが見つかりませんでした", "no scores found")
		return
	}

	// 通算戦績は付加情報なので失敗しても分析は続行する（403途中保存時は追加リクエストを控える）
	if !is403WithPartialData {
		fetchClassRecord(j, jar)
	}

	// 新規データがない場合はタッグ情報を保存して完了
	if prelim := j.Snapshot().PreliminaryReport; len(datedScores) == 0 && prelim != "" {
		tagPartners := scraper.ScrapeTagPartners(jar)
		if len(tagPartners) > 0 {
			log.Printf("[INFO] Found %d tag partners (no new data path)", len(tagPartners))
			fs.SaveTagPartners(j.UserKey, tagPartners)
		}
		// 速報は保存済みの全試合から作ってあり、新しい試合が無ければ完了用と同じ内容になる
		completeJob(j, prelim, false)
		log.Printf("[INFO] Job %s completed (no new data)", j.ID)
		return
	}

	mslist.FillMsNames(datedScores, lists.msNames)
	mslist.CheckUnknownMS(datedScores)

	// グレードリストから未知のグレード画像URLを検出
	if lists.grades != nil {
		gradelist.CheckUnknownGrades(datedScores, lists.grades)
	}

	// Firestoreにscoresを書き込み
	fs.SaveScores(j.UserKey, datedScores)

	// 既存 + 新規をメモリ上でマージ（Firestoreの再読み取りを省略）
	allScores := mergeScores(existingScores, datedScores)

	// タッグ相方名を取得（403途中保存時はスキップ）
	if !is403WithPartialData {
		tagPartners := scraper.ScrapeTagPartners(jar)
		if len(tagPartners) > 0 {
			log.Printf("[INFO] Found %d tag partners", len(tagPartners))
			fs.SaveTagPartners(j.UserKey, tagPartners)
		}
	}

	// マッチデータJSON生成
	matchesJSON := buildMatchesJSON(allScores, lists.msCosts, lists.gradeRanks)
	if matchesJSON == "" {
		setError(j, "分析処理に失敗しました", "failed to build matches JSON")
		return
	}

	completeJob(j, matchesJSON, is403WithPartialData)
	if is403WithPartialData {
		log.Printf("[INFO] Job %s completed with partial data (403 during scraping)", j.ID)
	} else {
		log.Printf("[INFO] Job %s completed", j.ID)
	}
}

func jobContext(j *Job) context.Context {
	if j.ctx != nil {
		return j.ctx
	}
	return context.Background()
}

// registerPasskey は同意に基づきパスキーを登録し、結果をジョブに残す。
// 返す関数はジョブ終了時に呼ぶ。登録後にキャンセルされたら(Cookie が無く DELETE /session が効かない)解除する
func registerPasskey(j *Job, jar http.CookieJar) func() {
	res := passkeys.Register(context.WithoutCancel(jobContext(j)), j.UserKey, jar)
	jobsMu.Lock()
	j.PasskeyResult = string(res)
	jobsMu.Unlock()
	if res != passkey.Registered {
		return func() {}
	}
	return func() {
		jobsMu.RLock()
		cancelled := j.abortErr == "" && (j.Status == model.StatusCancelled || (j.ctx != nil && j.ctx.Err() != nil))
		jobsMu.RUnlock()
		// Run 冒頭の defer cancel より先に走るので、ctx が切れていれば利用者のキャンセル
		if !cancelled {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), passkey.RevokeTimeout)
		defer cancel()
		if _, err := passkeys.Revoke(ctx, j.UserKey, jar); err != nil {
			log.Printf("[WARN] Job %s: passkey revoke failed: %v", j.ID, err)
		}
	}
}

// shouldDeleteSession は失敗した分析で保存済みセッションを削除すべきかを返す。
func shouldDeleteSession(usingSession bool, token string, err error) bool {
	return usingSession && token != "" && scraper.IsSessionExpired(err)
}

// buildMatchesJSON はDatedScoresをフロントエンド向けのMatchData JSONに変換する。
// 失敗時は空文字を返す。
func buildMatchesJSON(scores model.DatedScores, costsMap, gradeRanks map[string]int) string {
	matches := BuildMatchData(scores, costsMap, gradeRanks, time.Time{})
	data, err := json.Marshal(matches)
	if err != nil {
		log.Printf("[WARN] Failed to marshal matches: %v", err)
		return ""
	}
	return string(data)
}

// setPreliminary は速報を差し替える。終わったジョブには書かず false を返す(速報の作成は完了と並行して走る)
func setPreliminary(j *Job, matches string) bool {
	jobsMu.Lock()
	defer jobsMu.Unlock()
	if !j.completedAt.IsZero() {
		return false
	}
	j.PreliminaryReport = matches
	j.PreliminaryVersion++
	return true
}

// completeJob はジョブを完了にする
func completeJob(j *Job, report string, partial bool) {
	jobsMu.Lock()
	defer jobsMu.Unlock()
	j.Status = model.StatusDone
	j.Report = report
	j.PreliminaryReport = ""
	j.PartialData = partial
	j.completedAt = time.Now()
}

func updateStatus(j *Job, s model.JobStatus) {
	jobsMu.Lock()
	j.Status = s
	jobsMu.Unlock()
}

// markCancelled はジョブをキャンセル状態にする（ログアウト等でスクレイピングを中断したとき）
func markCancelled(j *Job) {
	jobsMu.Lock()
	j.Status = model.StatusCancelled
	j.PreliminaryReport = ""
	j.completedAt = time.Now()
	jobsMu.Unlock()
	log.Printf("[INFO] Job %s cancelled by user", j.ID)
}

// finishCanceled は中断されたジョブを終える。AbortJob によるものはエラー、それ以外はキャンセルにする
func finishCanceled(j *Job) {
	jobsMu.RLock()
	abortErr := j.abortErr
	jobsMu.RUnlock()
	if abortErr != "" {
		setError(j, abortErr, "aborted")
		return
	}
	markCancelled(j)
}

// failScrape はログイン・スクレイピングの失敗をジョブのエラー(またはキャンセル)にする
func failScrape(j *Job, err error, usingSession bool, on403 []On403Func) {
	// ログアウト等でキャンセルされた場合は、途中データやセッションを一切保存せず中断する。
	// スクレイピングが成功して返った直後や、ログイン/日別ページ収集の早期エラーが
	// ログアウトと競合した場合でも、ctxがキャンセル済みなら error/403 と誤判定せず中断する
	// （セッション再保存や403ブロックの誤発動を防ぐ）
	if errors.Is(err, scraper.ErrCanceled) || (j.ctx != nil && j.ctx.Err() != nil) {
		finishCanceled(j)
		return
	}
	// 保存済みセッションの失効が確定したときだけセッションを削除する(一時障害では残す)
	if shouldDeleteSession(usingSession, j.SessionToken, err) {
		if delErr := fs.DeleteSession(j.SessionToken); delErr != nil {
			log.Printf("[WARN] Failed to delete expired session: %v", delErr)
		}
	}
	if errors.Is(err, scraper.ErrAccessDenied) && len(on403) > 0 && on403[0] != nil {
		on403[0](j.UserKey)
	}
	setError(j, scrapeErrorMessage(err, usingSession), err.Error())
}

// AccessDeniedMessage は公式サイトに 403 で拒否されたときの文言。server の 403 ブロック中の応答も同じ文言を使う。
// レート制限が原因なので、ログインし直しではなく時間をおいた再試行を促す(#483)。
// app.js は「セッション」を含むエラーでログイン画面に戻すため、この語を含めない
const AccessDeniedMessage = "ガンダムモバイルへのアクセスが一時的に拒否されました。しばらく時間をおいてから再度お試しください。解決しない場合は、ブラウザからガンダムモバイル(https://web.vsmobile.jp)にログインし、対戦履歴が閲覧できるか確認してください。"

// scrapeErrorMessage はログイン・スクレイピングの失敗をユーザー向けの文言にする
func scrapeErrorMessage(err error, usingSession bool) string {
	// 保存済みセッションの失効(ログイン画面への遷移・401)は同じ文言にする。
	// app.js は「セッション」を含むエラーでログイン画面に戻す(セッションは shouldDeleteSession で消える)
	if usingSession && scraper.IsSessionExpired(err) {
		return "セッションの有効期限が切れました。再度ログインしてください。"
	}
	switch {
	case errors.Is(err, scraper.ErrLoginFailed):
		return "ログインに失敗しました。メールアドレスとパスワードを確認してください。"
	case errors.Is(err, scraper.ErrAccessDenied):
		// 保存済みセッションでも 403 は失効ではない(失効はログイン画面への遷移で ErrLoginFailed になる)
		return AccessDeniedMessage
	case errors.Is(err, scraper.ErrUnauthorized):
		return "認証の有効期限が切れました。再度ログインしてお試しください。"
	case errors.Is(err, scraper.ErrNotFound):
		return "対戦履歴ページが見つかりませんでした。サイトの仕様が変更された可能性があります。"
	case errors.Is(err, scraper.ErrServerError):
		return "ガンダムモバイルのサーバーでエラーが発生しています。しばらく時間をおいてから再度お試しください。"
	default:
		return "データの取得に失敗しました。時間をおいて再度お試しいただき、解決しない場合は開発者までお問い合わせください。"
	}
}

func setError(j *Job, clientMsg, detail string) {
	jobsMu.Lock()
	j.Status = model.StatusError
	j.PreliminaryReport = ""
	j.Error = clientMsg
	j.completedAt = time.Now()
	jobsMu.Unlock()
	log.Printf("[ERROR] Job %s failed: %s", j.ID, detail)
}

// fetchClassRecord は公式サイトのクラスマッチ通算戦績を取得してジョブに載せる。
func fetchClassRecord(j *Job, jar http.CookieJar) {
	if jar == nil || (j.ctx != nil && j.ctx.Err() != nil) {
		return
	}
	rec, err := scraper.ScrapeClassRecord(jar)
	if err != nil {
		log.Printf("[WARN] Job %s: failed to scrape class record: %v", j.ID, err)
		return
	}
	jobsMu.Lock()
	j.ClassRecord = rec
	jobsMu.Unlock()
}

// CleanupJobs は完了済みジョブを定期的に削除する
func CleanupJobs(ttl time.Duration) {
	ticker := time.NewTicker(ttl)
	defer ticker.Stop()
	for range ticker.C {
		jobsMu.Lock()
		before := len(jobs)
		for id, j := range jobs {
			if !j.completedAt.IsZero() && time.Since(j.completedAt) > ttl {
				delete(jobs, id)
			}
		}
		after := len(jobs)
		jobsMu.Unlock()
		if before != after {
			log.Printf("[INFO] Job cleanup: %d -> %d jobs", before, after)
		}
	}
}

// mergeScores は既存のscoresに新規scoresをマージする。
// バックフィル時に同じ試合のレコードがある場合は新規側で上書きする。
// #358: 分精度dedupは同一分の別試合まで巻き添えで破棄してしまうため、MatchID対応にしている。
// 既存にMatchIDがあれば精密一致（GroupKey）でのみ破棄し、同一分の兄弟試合は保持する。
// 既存がlegacy（MatchID未設定）なら、その分が新規側で再スクレイプされた場合にのみ置換する。
func mergeScores(existing, newScores model.DatedScores) model.DatedScores {
	newGroupKeys := make(map[string]bool)
	newMinutes := make(map[string]bool)
	for _, s := range newScores {
		newGroupKeys[s.GroupKey()] = true
		newMinutes[s.Datetime.Format(model.MatchKeyFormat)] = true
	}

	merged := make(model.DatedScores, 0, len(existing)+len(newScores))
	for _, s := range existing {
		if s.MatchID != "" {
			if newGroupKeys[s.GroupKey()] {
				continue
			}
		} else if newMinutes[s.Datetime.Format(model.MatchKeyFormat)] {
			continue
		}
		merged = append(merged, s)
	}
	merged = append(merged, newScores...)

	sort.Slice(merged, func(i, j int) bool {
		return merged[i].Datetime.Before(merged[j].Datetime)
	})
	return merged
}
