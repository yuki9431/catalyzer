package pipeline

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"strings"
	"testing"
	"time"

	"github.com/yuki9431/catalyzer/internal/model"
	"github.com/yuki9431/catalyzer/internal/passkey"
	"github.com/yuki9431/catalyzer/internal/scraper"
)

// TestMergeScores_SameMinuteMatchIDPreserved は#358の核リグレッション。
// 既存に同一分の1試合(MatchIDあり)があり、新規に別MatchIDの同一分試合が来ても、
// 精密一致(GroupKey)でのみdedupするため両方の試合(計8エントリ)が保持されるべき。
func TestMergeScores_SameMinuteMatchIDPreserved(t *testing.T) {
	base := time.Date(2026, 7, 4, 21, 30, 0, 0, time.UTC)

	existingA := matchWithID(base, true, "match-a")
	newB := matchWithID(base, false, "match-b")

	merged := mergeScores(existingA, newB)

	if len(merged) != 8 {
		t.Fatalf("同一分・別MatchIDの2試合は両方保持されるはず(#358核心): want 8 entries, got %d", len(merged))
	}
}

// TestMergeScores_LegacySupersededByRescrape はlegacy(MatchID未設定)の既存データが、
// 同じ分の再スクレイプ結果(MatchIDあり)で正しく置換されることを確認する
// （後方互換のフォールバックdedupが機能することの検証）。
func TestMergeScores_LegacySupersededByRescrape(t *testing.T) {
	base := time.Date(2026, 7, 4, 21, 30, 0, 0, time.UTC)

	legacyExisting := match(base, true) // MatchID未設定のlegacyデータ
	rescraped := matchWithID(base, false, "match-a")

	merged := mergeScores(legacyExisting, rescraped)

	if len(merged) != 4 {
		t.Fatalf("legacy既存はその分の再スクレイプ結果に置換されるはず: want 4 entries, got %d", len(merged))
	}
	for _, s := range merged {
		if s.MatchID != "match-a" {
			t.Errorf("置換後は新側のMatchIDを持つはず: got %q", s.MatchID)
		}
	}
}

func TestShouldDeleteSession(t *testing.T) {
	tests := []struct {
		name         string
		usingSession bool
		token        string
		err          error
		want         bool
	}{
		{"失効(ログイン失敗)", true, "tok", scraper.ErrLoginFailed, true},
		{"失効(ラップ)", true, "tok", fmt.Errorf("x: %w", scraper.ErrLoginFailed), true},
		{"失効(401)", true, "tok", scraper.ErrUnauthorized, true},
		{"403 は残す", true, "tok", scraper.ErrAccessDenied, false},
		{"5xx は残す", true, "tok", scraper.ErrServerError, false},
		{"その他は残す", true, "tok", errors.New("timeout"), false},
		{"セッション未使用", false, "tok", scraper.ErrLoginFailed, false},
		{"token なし", true, "", scraper.ErrLoginFailed, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := shouldDeleteSession(tt.usingSession, tt.token, tt.err); got != tt.want {
				t.Errorf("shouldDeleteSession = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestScrapeErrorMessage(t *testing.T) {
	expired := scrapeErrorMessage(scraper.ErrLoginFailed, true)
	denied := scrapeErrorMessage(fmt.Errorf("x: %w", scraper.ErrAccessDenied), true)
	if denied == expired {
		t.Fatalf("セッション使用中の 403 が失効と同じ文言: %q", denied)
	}
	// app.js は「セッション」を含むエラーでログイン画面に戻す
	if strings.Contains(denied, "セッション") {
		t.Errorf("403 の文言に「セッション」を含む: %q", denied)
	}
	if !strings.Contains(denied, "時間をおいて") {
		t.Errorf("403 の文言が再試行を促していない: %q", denied)
	}
	if got := scrapeErrorMessage(scraper.ErrAccessDenied, false); got != denied {
		t.Errorf("403 の文言がセッション有無で違う: %q / %q", got, denied)
	}
	if !strings.Contains(expired, "セッション") {
		t.Errorf("失効の文言: %q", expired)
	}
	// セッション使用中の 401 も失効なので、ログイン画面に戻る文言にする
	if got := scrapeErrorMessage(fmt.Errorf("x: %w", scraper.ErrUnauthorized), true); got != expired {
		t.Errorf("セッション使用中の 401 = %q, want %q", got, expired)
	}
	if got := scrapeErrorMessage(scraper.ErrLoginFailed, false); strings.Contains(got, "セッション") {
		t.Errorf("パスワードのログイン失敗に「セッション」を含む: %q", got)
	}
}

func TestFailScrapeOn403(t *testing.T) {
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	tests := []struct {
		name         string
		ctx          context.Context
		err          error
		usingSession bool
		wantBlocked  bool
		wantStatus   model.JobStatus
	}{
		{"セッション使用中の 403 はブロック", context.Background(), fmt.Errorf("x: %w", scraper.ErrAccessDenied), true, true, model.StatusError},
		{"パスワードでの 403 はブロック", context.Background(), scraper.ErrAccessDenied, false, true, model.StatusError},
		{"ログイン失敗はブロックしない", context.Background(), scraper.ErrLoginFailed, false, false, model.StatusError},
		{"5xx はブロックしない", context.Background(), scraper.ErrServerError, true, false, model.StatusError},
		{"キャンセル済みの 403 はブロックしない", canceled, scraper.ErrAccessDenied, true, false, model.StatusCancelled},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			j := &Job{ID: "t", UserKey: "user1", ctx: tt.ctx}
			var blocked []string
			failScrape(j, tt.err, tt.usingSession, []On403Func{func(k string) { blocked = append(blocked, k) }})
			if tt.wantBlocked {
				if len(blocked) != 1 || blocked[0] != "user1" {
					t.Errorf("on403 = %v, want [user1]", blocked)
				}
			} else if len(blocked) != 0 {
				t.Errorf("on403 が呼ばれた: %v", blocked)
			}
			if j.Status != tt.wantStatus {
				t.Errorf("Status = %v, want %v", j.Status, tt.wantStatus)
			}
		})
	}
}

func TestRunStopsWhenRejectedAfterLogin(t *testing.T) {
	jar, _ := cookiejar.New(nil)
	j := NewJob()
	j.UserKey = "gate-test"
	j.SavedJar = jar
	j.AfterLogin = func(string) (func(), string) { return nil, "拒否" }

	Run(j, "", "")

	snap := j.Snapshot()
	if snap.Status != model.StatusError || snap.Error != "拒否" {
		t.Fatalf("拒否の文言でエラーになるはず: status=%s error=%q", snap.Status, snap.Error)
	}
	if snap.PreliminaryReport != "" || snap.LoggedIn {
		t.Errorf("拒否したジョブは速報もログイン済みも出さない")
	}
}

func TestRunPasswordPathLogsInBeforeGate(t *testing.T) {
	orig := newCookieJar
	t.Cleanup(func() { newCookieJar = orig })
	var order []string
	gate := func(string) (func(), string) { order = append(order, "gate"); return nil, "拒否" }

	newCookieJar = func(string, string) (http.CookieJar, error) {
		order = append(order, "login")
		return nil, fmt.Errorf("ログインに失敗: %w", scraper.ErrLoginFailed)
	}
	j := NewJob()
	j.AfterLogin = gate
	Run(j, "user@example.com", "wrong")
	if snap := j.Snapshot(); len(order) != 1 || !strings.HasPrefix(snap.Error, "ログインに失敗しました") {
		t.Fatalf("ログイン失敗では判定を呼ばずログイン失敗の文言: order=%v error=%q", order, snap.Error)
	}

	order = nil
	newCookieJar = func(string, string) (http.CookieJar, error) {
		order = append(order, "login")
		return cookiejar.New(nil)
	}
	j = NewJob()
	j.AfterLogin = gate
	Run(j, "user@example.com", "pw")
	if strings.Join(order, ",") != "login,gate" || j.Snapshot().Error != "拒否" {
		t.Errorf("ログイン成功後に判定する: order=%v error=%q", order, j.Snapshot().Error)
	}
}

type fakePasskeys struct {
	regCalls, revokeCalls int
	reloginUser           string
	reloginCtxErr         error
	result                passkey.Result
}

func (f *fakePasskeys) Register(context.Context, string, http.CookieJar) passkey.Result {
	f.regCalls++
	return f.result
}

func (f *fakePasskeys) Relogin(ctx context.Context, userKey string) (http.CookieJar, error) {
	f.reloginUser = userKey
	f.reloginCtxErr = ctx.Err()
	return cookiejar.New(nil)
}

func (f *fakePasskeys) Revoke(context.Context, string, http.CookieJar) (passkey.RevokeResult, error) {
	f.revokeCalls++
	return passkey.RevokeRemoved, nil
}

// フックを差し替える。http.DefaultTransport は触らないが package 変数なので並列にしない
func stubPasskeyRun(t *testing.T, fp *fakePasskeys, scrape func(opt scraper.ScrapingOption) (model.DatedScores, http.CookieJar, error)) {
	t.Helper()
	origP, origS, origC := passkeys, scrapeWithOption, newCookieJar
	t.Cleanup(func() { passkeys, scrapeWithOption, newCookieJar = origP, origS, origC })
	passkeys = fp
	newCookieJar = func(string, string) (http.CookieJar, error) { return cookiejar.New(nil) }
	scrapeWithOption = func(_, _ string, _ time.Time, opt scraper.ScrapingOption) (model.DatedScores, http.CookieJar, error) {
		return scrape(opt)
	}
}

func TestRunRegistersPasskeyOnlyWithConsent(t *testing.T) {
	fp := &fakePasskeys{result: passkey.Registered}
	stubPasskeyRun(t, fp, func(scraper.ScrapingOption) (model.DatedScores, http.CookieJar, error) {
		return nil, nil, errors.New("stop")
	})

	j := NewJob()
	Run(j, "u@example.com", "pw")
	if fp.regCalls != 0 || j.Snapshot().PasskeyResult != "" {
		t.Errorf("同意が無いのに登録: calls=%d", fp.regCalls)
	}

	j = NewJob()
	j.RegisterPasskey = true
	Run(j, "u@example.com", "pw")
	if fp.regCalls != 1 || j.Snapshot().PasskeyResult != "registered" {
		t.Errorf("同意ありで登録されない: calls=%d result=%q", fp.regCalls, j.Snapshot().PasskeyResult)
	}
	if fp.revokeCalls != 0 {
		t.Errorf("エラー終了で解除した: %d", fp.revokeCalls)
	}

	jar, _ := cookiejar.New(nil)
	j = NewJob()
	j.RegisterPasskey = true
	j.SavedJar = jar
	Run(j, "u@example.com", "")
	if fp.regCalls != 1 {
		t.Errorf("SavedJar では登録しない: calls=%d", fp.regCalls)
	}
}

func TestRunRevokesPasskeyWhenCancelledAfterRegister(t *testing.T) {
	fp := &fakePasskeys{result: passkey.Registered}
	j := NewJob()
	j.RegisterPasskey = true
	stubPasskeyRun(t, fp, func(scraper.ScrapingOption) (model.DatedScores, http.CookieJar, error) {
		CancelJob(j.ID)
		return nil, nil, scraper.ErrCanceled
	})
	Run(j, "u@example.com", "pw")
	if j.Snapshot().Status != model.StatusCancelled || fp.revokeCalls != 1 {
		t.Errorf("status=%s revokeCalls=%d", j.Snapshot().Status, fp.revokeCalls)
	}
}

func TestAbortJob(t *testing.T) {
	for _, tt := range []struct {
		name         string
		before       bool // 中断の前に利用者がキャンセル
		after        bool // 中断の後に利用者がキャンセル
		wantStatus   model.JobStatus
		wantErr      string
		wantRevoking int
	}{
		{"エラーで終わり、パスキーは残す", false, false, model.StatusError, "取得中", 0},
		{"利用者のキャンセルが先ならキャンセルのまま", true, false, model.StatusCancelled, "", 1},
		{"利用者のキャンセルが後でもキャンセルにする", false, true, model.StatusCancelled, "", 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			fp := &fakePasskeys{result: passkey.Registered}
			j := NewJob()
			j.RegisterPasskey = true
			stubPasskeyRun(t, fp, func(o scraper.ScrapingOption) (model.DatedScores, http.CookieJar, error) {
				if tt.before {
					CancelJob(j.ID)
				}
				AbortJob(j.ID, "取得中")
				if tt.after {
					CancelJob(j.ID)
				}
				if o.Context.Err() == nil {
					t.Error("取得が止まらない")
				}
				return nil, nil, scraper.ErrCanceled
			})
			Run(j, "u@example.com", "pw")
			if s := j.Snapshot(); s.Status != tt.wantStatus || s.Error != tt.wantErr || fp.revokeCalls != tt.wantRevoking {
				t.Errorf("status=%s error=%q revokeCalls=%d", s.Status, s.Error, fp.revokeCalls)
			}
		})
	}
	AbortJob("存在しない", "取得中")
}

// スクレイピング成功後(Status は done/error のまま)にキャンセルされても解除する
func TestRegisterPasskeyRevokesWhenCancelledAfterScrape(t *testing.T) {
	for _, cancel := range []bool{true, false} {
		fp := &fakePasskeys{result: passkey.Registered}
		orig := passkeys
		passkeys = fp
		j := NewJob()
		done := registerPasskey(j, nil)
		jobsMu.Lock()
		j.Status = model.StatusDone
		jobsMu.Unlock()
		if cancel {
			CancelJob(j.ID)
		}
		done()
		passkeys = orig
		if want := map[bool]int{true: 1, false: 0}[cancel]; fp.revokeCalls != want {
			t.Errorf("cancel=%v revokeCalls=%d want %d", cancel, fp.revokeCalls, want)
		}
	}
}

func TestRunPassesReloginForSavedJar(t *testing.T) {
	fp := &fakePasskeys{}
	var opt scraper.ScrapingOption
	var reloginErr error
	stubPasskeyRun(t, fp, func(o scraper.ScrapingOption) (model.DatedScores, http.CookieJar, error) {
		opt = o
		if o.Relogin == nil {
			return nil, nil, errors.New("stop")
		}
		// 実行中(ctx が生きている間)に呼ぶ
		_, reloginErr = o.Relogin()
		return nil, nil, errors.New("stop")
	})
	jar, _ := cookiejar.New(nil)
	j := NewJob()
	j.SavedJar = jar
	j.UserKey = "uk"
	Run(j, "", "")
	if opt.Relogin == nil {
		t.Fatal("Relogin が渡っていない")
	}
	if reloginErr != nil || fp.reloginUser != "uk" || fp.reloginCtxErr != nil {
		t.Errorf("err=%v user=%q ctxErr=%v", reloginErr, fp.reloginUser, fp.reloginCtxErr)
	}

	opt = scraper.ScrapingOption{}
	j = NewJob()
	Run(j, "u@example.com", "pw")
	if opt.Relogin != nil {
		t.Error("パスワードログインでは Relogin を渡さない")
	}
}

func TestFinishedJobDropsPreliminary(t *testing.T) {
	finishes := map[model.JobStatus]func(*Job){
		model.StatusDone:      func(j *Job) { completeJob(j, "結果", false) },
		model.StatusError:     func(j *Job) { setError(j, "失敗", "detail") },
		model.StatusCancelled: markCancelled,
	}
	for status, finish := range finishes {
		t.Run(string(status), func(t *testing.T) {
			j := NewJob()
			if !setPreliminary(j, "速報") || j.Snapshot().PreliminaryReport != "速報" || j.Snapshot().PreliminaryVersion != 1 {
				t.Fatalf("実行中は速報を差し替える: %+v", j.Snapshot())
			}
			finish(j)
			if snap := j.Snapshot(); snap.Status != status || snap.PreliminaryReport != "" {
				t.Errorf("終わったジョブが速報を持ち続けている: status=%s", snap.Status)
			}
			// 並行して作っていた速報が、終わった後に届く
			if setPreliminary(j, "遅れた速報") || j.Snapshot().PreliminaryReport != "" {
				t.Error("終わった後の速報を書き込んだ")
			}
		})
	}
}

// 403 の途中保存は公式サイトへの追加の通信が無く、Run を完了まで動かせる
func TestRunDropsPreliminaryOnCompletion(t *testing.T) {
	scores := matchWithID(time.Date(2026, 12, 30, 21, 0, 0, 0, time.UTC), true, "m1")
	j := NewJob()
	stubPasskeyRun(t, &fakePasskeys{}, func(opt scraper.ScrapingOption) (model.DatedScores, http.CookieJar, error) {
		opt.OnLoginSuccess()
		opt.OnBatchReady(scores)
		for deadline := time.Now().Add(5 * time.Second); j.Snapshot().PreliminaryReport == ""; time.Sleep(time.Millisecond) {
			if time.Now().After(deadline) {
				t.Error("取得中に速報が出ない")
				break
			}
		}
		return scores, nil, scraper.ErrAccessDenied
	})
	Run(j, "u@example.com", "pw")

	snap := j.Snapshot()
	if snap.Status != model.StatusDone || !snap.LoggedIn || !snap.PartialData {
		t.Fatalf("途中保存で完了する: status=%s loggedIn=%v partial=%v error=%q", snap.Status, snap.LoggedIn, snap.PartialData, snap.Error)
	}
	if !strings.Contains(snap.Report, `"match_id":"m1"`) {
		t.Errorf("取得した試合が結果に無い: %s", snap.Report)
	}
	if snap.PreliminaryReport != "" {
		t.Error("完了したジョブが速報を持ち続けている")
	}
}
