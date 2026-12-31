package server

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yuki9431/catalyzer/internal/autorefresh"
	"github.com/yuki9431/catalyzer/internal/model"
	"github.com/yuki9431/catalyzer/internal/pipeline"
	"golang.org/x/time/rate"
)

func newTestLimiter() *rateLimiter { return newRateLimiter(rate.Every(12*time.Minute), 5) }

func TestCheckPassphrase(t *testing.T) {
	phc, err := autorefresh.HashPassphrase("right-pass")
	if err != nil {
		t.Fatal(err)
	}
	g := autorefresh.Gate{Hash: phc}

	t.Run("空と誤りは 403、正解は 200", func(t *testing.T) {
		l := newTestLimiter()
		if got := checkPassphrase(g, l, "u", "1.1.1.1", ""); got != http.StatusForbidden {
			t.Errorf("空 = %d", got)
		}
		if got := checkPassphrase(g, l, "u", "1.1.1.1", "wrong"); got != http.StatusForbidden {
			t.Errorf("誤り = %d", got)
		}
		if got := checkPassphrase(g, l, "u", "1.1.1.1", "right-pass"); got != http.StatusOK {
			t.Errorf("正解 = %d", got)
		}
	})

	t.Run("長すぎる入力は 400", func(t *testing.T) {
		if got := checkPassphrase(g, newTestLimiter(), "u", "1.1.1.1", strings.Repeat("a", 129)); got != http.StatusBadRequest {
			t.Errorf("= %d", got)
		}
	})

	t.Run("6 回目は正解でも 429、別ユーザー別 IP は影響を受けない", func(t *testing.T) {
		l := newTestLimiter()
		for i := 0; i < 5; i++ {
			checkPassphrase(g, l, "u", "1.1.1.1", "wrong")
		}
		if got := checkPassphrase(g, l, "u", "2.2.2.2", "right-pass"); got != http.StatusTooManyRequests {
			t.Errorf("同じユーザーの 6 回目 = %d", got)
		}
		if got := checkPassphrase(g, l, "other", "3.3.3.3", "right-pass"); got != http.StatusOK {
			t.Errorf("別ユーザーが巻き込まれた = %d", got)
		}
	})

	t.Run("IP キーも効く", func(t *testing.T) {
		l := newTestLimiter()
		for _, u := range []string{"a", "b", "c", "d", "e"} {
			checkPassphrase(g, l, u, "9.9.9.9", "wrong")
		}
		if got := checkPassphrase(g, l, "f", "9.9.9.9", "right-pass"); got != http.StatusTooManyRequests {
			t.Errorf("同じ IP の 6 回目 = %d", got)
		}
	})

	t.Run("開放モードは照合も制限もしない", func(t *testing.T) {
		l := newTestLimiter()
		open := autorefresh.Gate{Open: true}
		for i := 0; i < 10; i++ {
			if got := checkPassphrase(open, l, "u", "1.1.1.1", ""); got != http.StatusOK {
				t.Fatalf("%d 回目 = %d", i+1, got)
			}
		}
	})
}

func TestTickHandler(t *testing.T) {
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	active := model.AutoRefreshState{UserKey: "a", Enabled: true, SessionToken: "t", ActiveUntil: now.Add(time.Minute)}

	run := func(states []model.AutoRefreshState, listErr, launchErr error) (code int, body string, launches int) {
		h := newTickHandler(
			func(context.Context, time.Time) ([]model.AutoRefreshState, error) { return states, listErr },
			func(context.Context) error { launches++; return launchErr },
			clock,
		)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/internal/auto-refresh/tick", nil))
		return rec.Code, strings.TrimSpace(rec.Body.String()), launches
	}

	if code, body, n := run(nil, nil, nil); code != 200 || n != 0 || body != `{"launched":false,"targets":0}` {
		t.Errorf("対象 0: code=%d launches=%d body=%s", code, n, body)
	}
	// lease が取られている・無効のユーザーだけなら起動しない
	leased := active
	leased.LeaseUntil, leased.LeaseOwner = now.Add(time.Minute), "manual:x"
	if code, _, n := run([]model.AutoRefreshState{leased}, nil, nil); code != 200 || n != 0 {
		t.Errorf("lease 中のみ: code=%d launches=%d", code, n)
	}
	if code, body, n := run([]model.AutoRefreshState{active}, nil, nil); code != 200 || n != 1 || body != `{"launched":true,"targets":1}` {
		t.Errorf("対象あり: code=%d launches=%d body=%s", code, n, body)
	}
	if code, _, n := run([]model.AutoRefreshState{active}, nil, errors.New("boom")); code != http.StatusBadGateway || n != 1 {
		t.Errorf("起動失敗: code=%d launches=%d", code, n)
	}
	if code, _, n := run(nil, errors.New("boom"), nil); code != http.StatusInternalServerError || n != 0 {
		t.Errorf("一覧失敗: code=%d launches=%d", code, n)
	}
}

type fakeARStore struct {
	state    *model.AutoRefreshState
	enabled  []string // 有効化した fp
	disabled int
}

func (f *fakeARStore) Get(context.Context, string) (*model.AutoRefreshState, error) {
	return f.state, nil
}

func (f *fakeARStore) Enable(_ context.Context, _, _, fp string, _ time.Time) error {
	f.enabled = append(f.enabled, fp)
	return nil
}

func (f *fakeARStore) Disable(context.Context, string) error {
	f.disabled++
	f.state = nil
	return nil
}

func (f *fakeARStore) Touch(context.Context, string, string, time.Time) (*model.AutoRefreshState, error) {
	return f.state, nil
}

func testAPI(t *testing.T, gate autorefresh.Gate) (*autoRefreshAPI, *fakeARStore) {
	t.Helper()
	st := &fakeARStore{}
	return &autoRefreshAPI{
		cfg:       autorefresh.Config{JobName: "projects/p/locations/l/jobs/j", Gate: gate},
		sessionOn: true,
		limiter:   newTestLimiter(),
		store:     st,
		now:       func() time.Time { return time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC) },
		loadSession: func(token string) (string, []byte, error) {
			if token == "good" {
				return "user1", []byte("jar"), nil
			}
			return "", nil, nil
		},
	}, st
}

func arRequest(method, path, body, cookie string) *http.Request {
	req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
	if cookie != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: cookie})
	}
	return req
}

func TestAutoRefreshEnable(t *testing.T) {
	phc, _ := autorefresh.HashPassphrase("right-pass")
	gate := autorefresh.Gate{Hash: phc}
	tests := []struct {
		name   string
		body   string
		cookie string
		api    func(*autoRefreshAPI)
		want   int
	}{
		{"Cookie が無ければ 409", `{"enabled":true,"passphrase":"right-pass"}`, "", nil, 409},
		{"解決できないセッションは 401", `{"enabled":true,"passphrase":"right-pass"}`, "stale", nil, 401},
		{"セッション読み込みの一時エラーは 503", `{"enabled":true,"passphrase":"right-pass"}`, "good", func(a *autoRefreshAPI) {
			a.loadSession = func(string) (string, []byte, error) { return "", nil, errors.New("unavailable") }
		}, 503},
		{"無効化でも一時エラーは 503", `{"enabled":false}`, "good", func(a *autoRefreshAPI) {
			a.loadSession = func(string) (string, []byte, error) { return "", nil, errors.New("unavailable") }
		}, 503},
		{"誤った合言葉は 403", `{"enabled":true,"passphrase":"nope"}`, "good", nil, 403},
		{"正しい合言葉は 200", `{"enabled":true,"passphrase":"right-pass"}`, "good", nil, 200},
		{"機能が無効なら 503", `{"enabled":true,"passphrase":"right-pass"}`, "good", func(a *autoRefreshAPI) { a.cfg.JobName = "" }, 503},
		{"壊れたボディは 400", `{`, "good", nil, 400},
		{"無効化は合言葉不要", `{"enabled":false}`, "good", nil, 200},
		{"無効化でセッション無しは 401", `{"enabled":false}`, "", nil, 401},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			a, st := testAPI(t, gate)
			if tt.api != nil {
				tt.api(a)
			}
			rec := httptest.NewRecorder()
			a.handleAutoRefresh(rec, arRequest(http.MethodPost, "/auto-refresh", tt.body, tt.cookie))
			if rec.Code != tt.want {
				t.Errorf("status = %d, want %d (%s)", rec.Code, tt.want, rec.Body.String())
			}
			if (tt.want == 200 && strings.Contains(tt.body, `"enabled":true`)) != (len(st.enabled) == 1) {
				t.Errorf("有効化の書き込み回数 = %d", len(st.enabled))
			}
		})
	}
}

func TestAutoRefreshGateChangeRevokes(t *testing.T) {
	phc, _ := autorefresh.HashPassphrase("right-pass")
	gate := autorefresh.Gate{Hash: phc}
	a, st := testAPI(t, gate)
	until := a.now().Add(10 * time.Minute)

	// 同じ合言葉で有効化した状態は維持される
	st.state = &model.AutoRefreshState{Enabled: true, SessionToken: "good", PassphraseFP: gate.Fingerprint(), ActiveUntil: until}
	rec := httptest.NewRecorder()
	a.handleAutoRefresh(rec, arRequest(http.MethodGet, "/auto-refresh", "", "good"))
	if !strings.Contains(rec.Body.String(), `"status":"active"`) || st.disabled != 0 {
		t.Errorf("維持されるはず: %s disabled=%d", rec.Body.String(), st.disabled)
	}

	// 合言葉が変わると GET と touch の両方で無効化される
	st.state = &model.AutoRefreshState{Enabled: true, SessionToken: "good", PassphraseFP: "oldfingerprint00", ActiveUntil: until}
	rec = httptest.NewRecorder()
	a.handleAutoRefresh(rec, arRequest(http.MethodGet, "/auto-refresh", "", "good"))
	if !strings.Contains(rec.Body.String(), `"status":"off"`) || st.disabled != 1 {
		t.Errorf("GET で無効化されるはず: %s disabled=%d", rec.Body.String(), st.disabled)
	}
	st.state = &model.AutoRefreshState{Enabled: true, SessionToken: "good", PassphraseFP: "oldfingerprint00", ActiveUntil: until}
	rec = httptest.NewRecorder()
	a.handleTouch(rec, arRequest(http.MethodPost, "/auto-refresh/touch", "", "good"))
	if !strings.Contains(rec.Body.String(), `"enabled":false`) || st.disabled != 2 {
		t.Errorf("touch で無効化されるはず: %s disabled=%d", rec.Body.String(), st.disabled)
	}
}

func TestAutoRefreshStatusOf(t *testing.T) {
	now := time.Date(2026, 10, 5, 12, 0, 0, 0, time.UTC)
	tests := []struct {
		name       string
		st         *model.AutoRefreshState
		wantStatus string
		wantReason string
	}{
		{"未登録", nil, "off", ""},
		{"無効", &model.AutoRefreshState{}, "off", ""},
		{"期間内", &model.AutoRefreshState{Enabled: true, ActiveUntil: now.Add(time.Minute)}, "active", ""},
		{"期間切れ", &model.AutoRefreshState{Enabled: true, LastResult: "ok"}, "idle", ""},
		{"失効で停止", &model.AutoRefreshState{Enabled: true, LastResult: "session_expired"}, "stopped", "session_expired"},
		{"403 で停止", &model.AutoRefreshState{Enabled: true, LastResult: "access_denied"}, "stopped", "access_denied"},
		{"error 3 回で停止", &model.AutoRefreshState{Enabled: true, LastResult: "error", ConsecutiveFailures: 3}, "stopped", "error"},
		{"error 2 回は待機", &model.AutoRefreshState{Enabled: true, LastResult: "error", ConsecutiveFailures: 2}, "idle", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			s, r := statusOf(tt.st, now)
			if s != tt.wantStatus || r != tt.wantReason {
				t.Errorf("= (%s, %s), want (%s, %s)", s, r, tt.wantStatus, tt.wantReason)
			}
		})
	}
}

func TestAcquireManualLease(t *testing.T) {
	orig := refreshLeases
	t.Cleanup(func() { refreshLeases = orig })
	acquire := func(acquired bool, err error) {
		refreshLeases.acquire = func(context.Context, string, string, time.Time, time.Duration) (bool, error) {
			return acquired, err
		}
	}

	acquire(true, nil)
	if owner, ok := acquireManualLease("u"); !ok || !strings.HasPrefix(owner, "manual:") {
		t.Errorf("取得できるはず: owner=%q ok=%v", owner, ok)
	}
	acquire(false, nil)
	if _, ok := acquireManualLease("u"); ok {
		t.Error("他者が保持中なら取れない")
	}
	acquire(false, errors.New("firestore down"))
	if _, ok := acquireManualLease("u"); !ok {
		t.Error("Firestore 障害では fail-open で続行する")
	}
}

// fakeLease は Firestore の代わりに、本番と同じ LeaseFree で判定する lease
type fakeLease struct {
	mu       sync.Mutex
	st       model.AutoRefreshState
	err      error
	acquires int
}

func useFakeLease(t *testing.T, renewEvery time.Duration) *fakeLease {
	t.Helper()
	f := &fakeLease{}
	orig, origEvery := refreshLeases, manualLeaseRenewEvery
	t.Cleanup(func() { refreshLeases, manualLeaseRenewEvery = orig, origEvery })
	manualLeaseRenewEvery = renewEvery
	refreshLeases.acquire = func(_ context.Context, _, owner string, now time.Time, ttl time.Duration) (bool, error) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.acquires++
		if f.err != nil {
			return false, f.err
		}
		if !f.st.LeaseFree(owner, now) {
			return false, nil
		}
		f.st.LeaseOwner, f.st.LeaseUntil = owner, now.Add(ttl)
		return true, nil
	}
	refreshLeases.release = func(_ context.Context, _, owner string) error {
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.st.LeaseOwner == owner {
			f.st.LeaseOwner, f.st.LeaseUntil = "", time.Time{}
		}
		return nil
	}
	return f
}

func (f *fakeLease) set(fn func(*fakeLease)) { f.mu.Lock(); defer f.mu.Unlock(); fn(f) }

func (f *fakeLease) waitAcquires(t *testing.T, n int) {
	t.Helper()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		f.mu.Lock()
		ok := f.acquires >= n
		f.mu.Unlock()
		if ok {
			return
		}
	}
	t.Fatal("延長されない")
}

func TestKeepManualLeaseRenews(t *testing.T) {
	f := useFakeLease(t, time.Millisecond)
	owner, _ := acquireManualLease("u")
	release := keepManualLease("u", owner, func() { t.Error("失っていないのに onLost を呼んだ") })
	// 期限の直前まで進んだ状態から、延長で期限が延びる
	f.set(func(f *fakeLease) { f.st.LeaseUntil = time.Now().Add(time.Second); f.acquires = 0 })
	f.waitAcquires(t, 2)
	f.set(func(f *fakeLease) {
		if left := time.Until(f.st.LeaseUntil); left < autorefresh.ManualLeaseTTL-time.Minute || left > autorefresh.ManualLeaseTTL {
			t.Errorf("延長後の期限が違う: 残り %s", left)
		}
		if f.st.LeaseFree("job", time.Now()) {
			t.Error("分析中に他が lease を取れる")
		}
		// 一時的な障害では止めず、次の回にまた延長する
		f.err, f.acquires = errors.New("firestore down"), 0
	})
	f.waitAcquires(t, 2)
	f.set(func(f *fakeLease) { f.err, f.acquires, f.st.LeaseUntil = nil, 0, time.Now().Add(time.Second) })
	f.waitAcquires(t, 2)
	f.set(func(f *fakeLease) {
		if time.Until(f.st.LeaseUntil) < autorefresh.ManualLeaseTTL-time.Minute {
			t.Error("障害の後に延長が再開しない")
		}
	})

	release()
	f.set(func(f *fakeLease) { f.acquires = 0 })
	time.Sleep(20 * time.Millisecond)
	f.set(func(f *fakeLease) {
		if f.acquires != 0 || !f.st.LeaseFree("job", time.Now()) {
			t.Errorf("解放の後に取り直した: acquires=%d state=%+v", f.acquires, f.st)
		}
	})
}

func TestKeepManualLeaseLost(t *testing.T) {
	f := useFakeLease(t, time.Millisecond)
	owner, _ := acquireManualLease("u")
	f.set(func(f *fakeLease) { f.st.LeaseOwner = "job:other" })
	lost := make(chan struct{}, 10)
	release := keepManualLease("u", owner, func() { lost <- struct{}{} })
	select {
	case <-lost:
	case <-time.After(5 * time.Second):
		t.Fatal("onLost が呼ばれない")
	}
	time.Sleep(20 * time.Millisecond)
	release()
	if len(lost) != 0 {
		t.Error("onLost を2回以上呼んだ")
	}
	if f.st.LeaseOwner != "job:other" {
		t.Errorf("他の取得の lease を解放した: %+v", f.st)
	}
}

// 延長の書き込み中に分析が終わっても、解放の後に lease が残らない
func TestKeepManualLeaseReleaseWaitsForRenewal(t *testing.T) {
	f := useFakeLease(t, time.Millisecond)
	owner, _ := acquireManualLease("u")
	acquire, entered, pass := refreshLeases.acquire, make(chan struct{}), make(chan struct{})
	var once sync.Once
	refreshLeases.acquire = func(ctx context.Context, u, o string, now time.Time, ttl time.Duration) (bool, error) {
		once.Do(func() { close(entered); <-pass })
		return acquire(ctx, u, o, now, ttl)
	}
	release := keepManualLease("u", owner, func() {})
	<-entered
	released := make(chan struct{})
	go func() { release(); close(released) }()
	select {
	case <-released:
		t.Error("延長が終わる前に解放した")
	case <-time.After(50 * time.Millisecond):
	}
	close(pass)
	<-released
	f.set(func(f *fakeLease) {
		if !f.st.LeaseFree("job", time.Now()) {
			t.Errorf("解放の後に lease が残った: %+v", f.st)
		}
	})
}

// /analyze と /reanalyze の分析は、lease を失うと「取得中」で終わる
func TestLeaseLostAbortsJob(t *testing.T) {
	for name, hold := range map[string]func(j *pipeline.Job) func(){
		"analyze": func(j *pipeline.Job) func() {
			release, msg := analyzeGate(j, "lost-user")
			if msg != "" {
				t.Fatalf("通るはず: %q", msg)
			}
			return release
		},
		"reanalyze": func(j *pipeline.Job) func() {
			owner, _ := acquireManualLease("lost-user")
			return keepJobLease(j, "lost-user", owner)
		},
	} {
		t.Run(name, func(t *testing.T) {
			f := useFakeLease(t, time.Millisecond)
			j := pipeline.NewJob()
			release := hold(j)
			f.set(func(f *fakeLease) { f.st.LeaseOwner, f.acquires = "job:other", 0 })
			f.waitAcquires(t, 1)
			release() // 延長の goroutine が中断し終えるのを待つ
			// 中断されていなくても公式サイトへ通信しないよう、ログイン後の判定で止める
			j.SavedJar, _ = cookiejar.New(nil)
			j.AfterLogin = func(string) (func(), string) { return nil, "中断されていない" }
			pipeline.Run(j, "", "")
			if resp := statusResponse(j.Snapshot()); resp["busy"] != true || resp["status"] != string(model.StatusError) {
				t.Errorf("resp = %v", resp)
			}
		})
	}
}

// 強制終了で解放されなくても、自動更新の Job と同じ5分以内に空く(#871)
func TestManualLeaseExpiresAfterCrash(t *testing.T) {
	f := useFakeLease(t, time.Hour)
	if _, ok := acquireManualLease("u"); !ok {
		t.Fatal("取得できるはず")
	}
	if f.st.LeaseFree("job", time.Now()) || !f.st.LeaseFree("job", time.Now().Add(5*time.Minute)) {
		t.Errorf("lease_until = %s", f.st.LeaseUntil)
	}
}

func TestLazyLauncherRetriesAfterClientFailure(t *testing.T) {
	calls := 0
	newClient := func(context.Context) (*http.Client, error) {
		calls++
		if calls == 1 {
			return nil, errors.New("adc unavailable")
		}
		return &http.Client{}, nil
	}
	launched := 0
	launch := func(context.Context, *http.Client, string) error { launched++; return nil }
	l := newLazyLauncher(newClient, launch, "job")

	if err := l(context.Background()); err == nil {
		t.Fatal("1 回目は失敗するはず")
	}
	if err := l(context.Background()); err != nil {
		t.Fatalf("2 回目は再試行して成功するはず: %v", err)
	}
	if err := l(context.Background()); err != nil {
		t.Fatal(err)
	}
	if calls != 2 || launched != 2 {
		t.Errorf("newClient=%d launch=%d, want 2/2(成功後はキャッシュ)", calls, launched)
	}
}

func TestAnalyzeGate(t *testing.T) {
	orig := refreshLeases
	t.Cleanup(func() { refreshLeases = orig })
	released := 0
	refreshLeases.release = func(context.Context, string, string) error { released++; return nil }
	acquire := func(ok bool) {
		refreshLeases.acquire = func(context.Context, string, string, time.Time, time.Duration) (bool, error) { return ok, nil }
	}

	acquire(true)
	release, msg := analyzeGate(pipeline.NewJob(), "gate-ok")
	if msg != "" || release == nil {
		t.Fatalf("通るはず: msg=%q", msg)
	}
	release()
	if released != 1 {
		t.Errorf("release で lease を解放する: released=%d", released)
	}

	acquire(false)
	if _, msg := analyzeGate(pipeline.NewJob(), "gate-busy"); msg != manualLeaseBusyMessage {
		t.Errorf("自動更新が取得中なら案内を返す: %q", msg)
	}
	// フロントは busy で失敗と区別し、ログイン画面に戻さない(#510)
	if resp := statusResponse(model.JobSnapshot{Status: model.StatusError, Error: manualLeaseBusyMessage}); resp["busy"] != true {
		t.Errorf("取得中のエラーに busy が無い: %v", resp)
	}
	if resp := statusResponse(model.JobSnapshot{Status: model.StatusError, Error: "他の失敗"}); resp["busy"] != nil {
		t.Errorf("他のエラーに busy が付いた: %v", resp)
	}

	forbidden403.Block("gate-blocked")
	t.Cleanup(func() { forbidden403.mu.Lock(); delete(forbidden403.blocked, "gate-blocked"); forbidden403.mu.Unlock() })
	if _, msg := analyzeGate(pipeline.NewJob(), "gate-blocked"); msg != blocked403Message {
		t.Errorf("403 ブロック中なら拒否する: %q", msg)
	}
}

func TestAutoRefreshRefreshing(t *testing.T) {
	phc, _ := autorefresh.HashPassphrase("right-pass")
	gate := autorefresh.Gate{Hash: phc}
	a, st := testAPI(t, gate)
	tests := []struct {
		name    string
		enabled bool
		until   time.Time
		want    string
	}{
		{"lease 保持中は取得中", true, a.now().Add(time.Minute), `"refreshing":true`},
		{"自動更新が無効でも手動分析の lease は取得中", false, a.now().Add(time.Minute), `"refreshing":true`},
		{"lease の期限切れは取得中でない", true, a.now(), `"refreshing":false`},
		{"lease が無ければ取得中でない", true, time.Time{}, `"refreshing":false`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			st.state = &model.AutoRefreshState{Enabled: tt.enabled, SessionToken: "good", PassphraseFP: gate.Fingerprint(), LeaseUntil: tt.until, LeaseOwner: "job"}
			get, touch := httptest.NewRecorder(), httptest.NewRecorder()
			a.handleAutoRefresh(get, arRequest(http.MethodGet, "/auto-refresh", "", "good"))
			a.handleTouch(touch, arRequest(http.MethodPost, "/auto-refresh/touch", "", "good"))
			for _, rec := range []*httptest.ResponseRecorder{get, touch} {
				if !strings.Contains(rec.Body.String(), tt.want) {
					t.Errorf("body = %s, want %s", rec.Body.String(), tt.want)
				}
			}
		})
	}
}
