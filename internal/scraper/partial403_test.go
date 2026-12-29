package scraper

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yuki9431/catalyzer/internal/model"
)

const fakeBase = "https://web.vsmobile.jp/exvs2ib/results/classmatch/fight"

// fakeSite は公式サイトの戦績ページを模す(日別一覧・日内の試合とも新しい順)。
// http.DefaultTransport を差し替えて使うので、このファイルのテストは t.Parallel にしない。
type fakeSite struct {
	dates        []string // 新しい順。各日に hours の試合がある
	hours        []string // 新しい順
	perPage      int
	deny403After int    // 詳細ページをこの件数まで返し、以降は 403(0 なら返し続ける)
	denyPages    string // この param の日別試合一覧で 403 を返す("*" は全日)
	rankpage     int    // 戦績トップの応答: 0 は通常、403 は拒否、302 はログイン画面へのリダイレクト
	slowDetail   string // この pi の詳細ページだけ遅らせて返す
	needCookie   string // 空でなければ、この名前の Cookie が無い戦績トップをログイン画面へ 302 する

	mu       sync.Mutex
	detailed int
	detailAt []time.Time // 詳細ページのリクエストを受けた時刻
}

func (f *fakeSite) RoundTrip(r *http.Request) (*http.Response, error) {
	rec := httptest.NewRecorder()
	f.serve(rec, r)
	resp := rec.Result()
	resp.Request = r
	return resp, nil
}

func (f *fakeSite) lacksCookie(r *http.Request) bool {
	if f.needCookie == "" {
		return false
	}
	_, err := r.Cookie(f.needCookie)
	return err != nil
}

// fakePicons は試合 i の人型アイコン数(偶数=シャッフル1、奇数=固定2)
func fakePicons(i int) int { return 1 + i%2 }

// fakeStreak は試合 i の公式の連勝数(1連勝は公式が表示しない)
func fakeStreak(i int) int { return 1 + i%3 }

func fakeStreakLabel(i int) string {
	if fakeStreak(i) < 2 {
		return ""
	}
	return fmt.Sprintf(`<p class="col-light fz-m fw-b">%d<span class="fz-xs fw-n">WINS</span></p>`, fakeStreak(i))
}

func detailURL(param string, i int) string {
	return fmt.Sprintf("%s/match_detail?pi=%s-m%02d", fakeBase, param, i)
}

func (f *fakeSite) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	var b strings.Builder
	switch {
	case r.URL.Path == "/exvs2ib/login":
		b.WriteString(`<ul><li class="item">news</li></ul>`)
	case r.URL.Path == "/exvs2ib/results/classmatch/fight" && (f.rankpage == http.StatusFound || f.lacksCookie(r)):
		w.Header().Set("Location", "https://web.vsmobile.jp/exvs2ib/login")
		w.WriteHeader(http.StatusFound)
		return
	case r.URL.Path == "/exvs2ib/results/classmatch/fight" && f.rankpage == http.StatusForbidden:
		w.WriteHeader(http.StatusForbidden)
		return
	case r.URL.Path == "/exvs2ib/results/classmatch/fight":
		b.WriteString("<ul>")
		for d, date := range f.dates {
			fmt.Fprintf(&b, `<li class="item"><a href="%s/daily_detail?param=d%d" class="right-arrow"><p class="datetime fz-ss">%s(土)</p></a><div class="ta-r"><span class="ds-ib tl-l col-stand fz-ss">店</span></div></li>`, fakeBase, d, date)
		}
		b.WriteString("</ul>")
	case strings.HasSuffix(r.URL.Path, "/daily_detail"):
		param := r.URL.Query().Get("param")
		if f.denyPages == "*" || f.denyPages == param {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		page := 1
		_, _ = fmt.Sscanf(r.URL.Query().Get("page"), "%d", &page)
		b.WriteString("<ul>")
		for i := (page - 1) * f.perPage; i < page*f.perPage && i < len(f.hours); i++ {
			fmt.Fprintf(&b, `<li class="item"><a href="%s" class="right-arrow vs-detail win"><p class="datetime fz-ss">%s</p><div class="line-badge rank fz-ss">クラス<span class="picon-wrap">%s</span></div><div class="result-wrap"><div class="result-img win"></div>%s<div class="result-img lose"></div></div></a></li>`,
				detailURL(param, i), f.hours[i], strings.Repeat(`<span class="picon"></span>`, fakePicons(i)), fakeStreakLabel(i))
		}
		b.WriteString("</ul>")
		next := "javascript:void(0);"
		if page*f.perPage < len(f.hours) {
			next = fmt.Sprintf("%s/daily_detail?page=%d&param=%s", fakeBase, page+1, param)
		}
		fmt.Fprintf(&b, `<div class="block control"><div class="page-send"><ul class="clearfix"><li><a href="javascript:void(0);">&lt;</a></li><li><a href="%s">&gt;</a></li><li><a href="javascript:void(0);">&gt;&gt;</a></li></ul></div></div>`, next)
	case strings.HasSuffix(r.URL.Path, "/match_detail"):
		f.mu.Lock()
		f.detailed++
		f.detailAt = append(f.detailAt, time.Now())
		denied := f.deny403After > 0 && f.detailed > f.deny403After
		f.mu.Unlock()
		if f.slowDetail != "" && r.URL.Query().Get("pi") == f.slowDetail {
			time.Sleep(150 * time.Millisecond)
		}
		if denied {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		b.WriteString(`<div class="panel_area">`)
		for p := 1; p <= 4; p++ {
			fmt.Fprintf(&b, `<div class="w80 ta-r"><p class="col-stand">街%d</p></div><p class="mb-ss fz-m"><span class="name">P%d</span></p>`, p, p)
			b.WriteString(`<div class="w45 pr-ss"><dl><dd>100</dd><dd>1</dd><dd>1</dd></dl></div><div class="w55"><dl><dd>500</dd><dd>400</dd><dd>0</dd></dl></div>`)
		}
		b.WriteString(`</div>`)
	default:
		w.WriteHeader(http.StatusNotFound)
		return
	}
	_, _ = fmt.Fprint(w, b.String())
}

// oldestFirstIDs は全試合の MatchID を古い順に返す
func (f *fakeSite) oldestFirstIDs() []string {
	var ids []string
	for d := len(f.dates) - 1; d >= 0; d-- {
		for i := len(f.hours) - 1; i >= 0; i-- {
			ids = append(ids, model.MatchIDFromURL(detailURL(fmt.Sprintf("d%d", d), i)))
		}
	}
	return ids
}

// resumeUntilComplete は本番と同じく「保存済みの最新日時より後」を取る分析を繰り返し、
// 各回の保存分が古い側から途切れていないことを確かめる。afterFirst で2回目以降の 403 を止める
func resumeUntilComplete(t *testing.T, site *fakeSite, afterFirst func()) (firstSaved int) {
	t.Helper()
	orig := http.DefaultTransport
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })
	jar, _ := cookiejar.New(nil)

	want := site.oldestFirstIDs()
	saved := map[string]bool{}
	var latest time.Time
	for run := 1; run <= 5 && len(saved) < len(want); run++ {
		site.detailed = 0
		got, _, err := ScrapingWithOption("", "", latest, ScrapingOption{SavedJar: jar})
		if err != nil && !errors.Is(err, ErrAccessDenied) {
			t.Fatalf("%d回目: 予期しないエラー: %v", run, err)
		}
		for _, sc := range got {
			saved[sc.MatchID] = true
			if sc.Datetime.After(latest) {
				latest = sc.Datetime
			}
		}
		for i, id := range want {
			if saved[id] {
				continue
			}
			for _, later := range want[i:] {
				if saved[later] {
					t.Fatalf("%d回目: 古い側に抜けがある状態で新しい試合が保存された(古い順で%d番目が欠落)", run, i+1)
				}
			}
			break
		}
		if run == 1 {
			firstSaved = len(saved)
			afterFirst()
		}
		t.Logf("%d回目: 取得 %d 試合、累計 %d/%d 試合", run, len(got)/4, len(saved), len(want))
	}
	if len(saved) != len(want) {
		t.Errorf("全%d試合を期待したが %d 試合しかそろわなかった", len(want), len(saved))
	}
	return firstSaved
}

func newSite(dates []string, n, perPage, minuteStep int) *fakeSite {
	site := &fakeSite{dates: dates, perPage: perPage}
	for i := 0; i < n; i++ {
		site.hours = append(site.hours, fmt.Sprintf("17:%02d", 50-i*minuteStep))
	}
	return site
}

// 保存済みの最新日時を since に渡すと、その分の試合の詳細を取り直さない(取り直すと別 MatchID で重複する。#522)
func TestScraping_SinceSkipsSaved(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	orig := http.DefaultTransport
	site := newSite([]string{"2026/10/03"}, 4, 4, 4)
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })
	jar, _ := cookiejar.New(nil)

	all, _, err := ScrapingWithOption("", "", time.Time{}, ScrapingOption{SavedJar: jar})
	if err != nil || len(all) == 0 {
		t.Fatalf("初回取得: %d 件 err=%v", len(all), err)
	}
	var latest time.Time
	for _, sc := range all {
		if sc.Datetime.After(latest) {
			latest = sc.Datetime
		}
	}
	site.detailed = 0
	got, _, err := ScrapingWithOption("", "", latest, ScrapingOption{SavedJar: jar})
	if err != nil {
		t.Fatalf("予期しないエラー: %v", err)
	}
	if site.detailed != 0 || len(got) != 0 {
		t.Errorf("保存済みを取り直した: 詳細取得 %d 回、返り値 %d 件", site.detailed, len(got))
	}
}

// 詳細取得の途中で 403 になっても、再分析で全試合がそろう(#456)
func TestScraping_403PartialThenResume(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	site := newSite([]string{"2026/10/03"}, 12, 4, 4)
	site.deny403After = 6
	if first := resumeUntilComplete(t, site, func() { site.deny403After = 0 }); first == 0 {
		t.Errorf("1回目は古い側の試合が保存されるはず")
	}
}

// 一覧段階の 403 は何も保存せず、再分析で全試合がそろう
func TestScraping_403OnListThenResume(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	site := newSite([]string{"2026/10/03"}, 12, 4, 4)
	site.denyPages = "*"
	if first := resumeUntilComplete(t, site, func() { site.denyPages = "" }); first != 0 {
		t.Errorf("1回目は0試合のはずが %d 試合", first)
	}
}

// 3日分で毎回途中に 403 が出ても、再分析を繰り返せば全試合がそろう(#456)
func TestScraping_403AcrossDaysResumes(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	site := newSite([]string{"2026/10/03", "2026/09/27", "2026/09/26"}, 5, 2, 5)
	site.deny403After = 7
	resumeUntilComplete(t, site, func() {})
}

// 同じ分の2試合の間で 403 になっても、2試合目が抜けない(#456 レビュー S1)
func TestScraping_403BetweenSameMinute(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	t.Setenv("SCRAPER_BURST_PARALLELISM", "1") // 直列にして切れ目の位置を固定する
	site := &fakeSite{dates: []string{"2026/10/03"}, perPage: 3, hours: []string{"17:50", "17:46", "17:46", "17:42", "17:38", "17:34"}}
	site.deny403After = 4 // 古い順に 17:34, 17:38, 17:42, 17:46(1試合目) まで取り、17:46(2試合目) で 403
	resumeUntilComplete(t, site, func() { site.deny403After = 0 })
}

// 新しい日の一覧で 403 になっても、古い日の試合は1回目で保存される(#456 レビュー S2)
func TestScraping_403OnNewestDayListKeepsOlderDays(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	t.Setenv("SCRAPER_BURST_PARALLELISM", "1") // 日別一覧を古い日から1つずつ読む
	site := newSite([]string{"2026/10/03", "2026/09/27", "2026/09/26"}, 3, 2, 4)
	site.denyPages = "d0"
	if first := resumeUntilComplete(t, site, func() { site.denyPages = "" }); first != 6 {
		t.Errorf("1回目は古い2日分の6試合が保存されるはずが %d 試合", first)
	}
}

// 保存済み Cookie が失効して戦績トップがログイン画面に飛ばされたら、空振りでなく ErrLoginFailed になる
func TestScraping_ExpiredCookieDetected(t *testing.T) {
	orig := http.DefaultTransport
	site := newSite([]string{"2026/10/03"}, 4, 4, 4)
	site.rankpage = http.StatusFound
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })
	jar, _ := cookiejar.New(nil)

	_, _, err := ScrapingWithOption("", "", time.Time{}, ScrapingOption{SavedJar: jar})
	if !errors.Is(err, ErrLoginFailed) || !IsSessionExpired(err) {
		t.Fatalf("ErrLoginFailed を期待したが got: %v", err)
	}
}

// 戦績トップの 403 は ErrAccessDenied(セッション失効ではない)
func TestScraping_RankpageForbidden(t *testing.T) {
	orig := http.DefaultTransport
	site := newSite([]string{"2026/10/03"}, 4, 4, 4)
	site.rankpage = http.StatusForbidden
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })
	jar, _ := cookiejar.New(nil)

	_, _, err := ScrapingWithOption("", "", time.Time{}, ScrapingOption{SavedJar: jar})
	if !errors.Is(err, ErrAccessDenied) || IsSessionExpired(err) {
		t.Fatalf("ErrAccessDenied(失効でない)を期待したが got: %v", err)
	}
}

// 一覧で判別した対戦形式と連勝数が、詳細ページから作る4人全員に入る
func TestScraping_ListInfoReachesAllPlayers(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	orig := http.DefaultTransport
	site := newSite([]string{"2026/10/03"}, 4, 4, 4)
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })
	jar, _ := cookiejar.New(nil)

	want := map[string]string{}
	wantStreak := map[string]int{}
	for i := range site.hours {
		mode := model.MatchModeShuffle
		if fakePicons(i) == 2 {
			mode = model.MatchModeFixed
		}
		want[model.MatchIDFromURL(detailURL("d0", i))] = mode
		wantStreak[model.MatchIDFromURL(detailURL("d0", i))] = fakeStreak(i)
	}
	got, _, err := ScrapingWithOption("", "", time.Time{}, ScrapingOption{SavedJar: jar})
	if err != nil || len(got) != len(site.hours)*4 {
		t.Fatalf("取得: %d 件 err=%v", len(got), err)
	}
	for _, sc := range got {
		if sc.MatchMode != want[sc.MatchID] {
			t.Errorf("MatchID=%s PlayerNo=%d: MatchMode=%q, want %q", sc.MatchID, sc.PlayerNo, sc.MatchMode, want[sc.MatchID])
		}
		if sc.WinStreak != wantStreak[sc.MatchID] {
			t.Errorf("MatchID=%s PlayerNo=%d: WinStreak=%d, want %d", sc.MatchID, sc.PlayerNo, sc.WinStreak, wantStreak[sc.MatchID])
		}
	}
}

func jarWithCookie(name string) http.CookieJar {
	jar, _ := cookiejar.New(nil)
	u, _ := url.Parse("https://web.vsmobile.jp/")
	if name != "" {
		jar.SetCookies(u, []*http.Cookie{{Name: name, Value: "v", Path: "/"}})
	}
	return jar
}

// 有効な jar では Relogin を呼ばず、失効なら1回だけ呼んで新しい jar でやり直し、戻り値もその jar
func TestReloginOnlyWhenSavedJarExpired(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	orig := http.DefaultTransport
	site := newSite([]string{"2026/10/03"}, 2, 2, 4)
	site.needCookie = "sid"
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })

	calls := 0
	fresh := jarWithCookie("sid")
	opt := ScrapingOption{Relogin: func() (http.CookieJar, error) { calls++; return fresh, nil }}

	opt.SavedJar = jarWithCookie("sid")
	if _, _, err := ScrapingWithOption("", "", time.Time{}, opt); err != nil || calls != 0 {
		t.Fatalf("有効な jar: err=%v calls=%d", err, calls)
	}
	opt.SavedJar = jarWithCookie("")
	got, jar, err := ScrapingWithOption("", "", time.Time{}, opt)
	if err != nil || calls != 1 || len(got) == 0 {
		t.Fatalf("失効: err=%v calls=%d n=%d", err, calls, len(got))
	}
	if jar != fresh {
		t.Error("戻り値が新しい jar ではない")
	}
}

// Relogin が ErrLoginFailed なら失効扱い、通信エラーなら失効ではない
func TestReloginFailureClassification(t *testing.T) {
	orig := http.DefaultTransport
	site := newSite([]string{"2026/10/03"}, 1, 1, 4)
	site.needCookie = "sid"
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })

	run := func(rerr error) error {
		_, _, err := ScrapingWithOption("", "", time.Time{}, ScrapingOption{
			SavedJar: jarWithCookie(""),
			Relogin:  func() (http.CookieJar, error) { return nil, rerr },
		})
		return err
	}
	if err := run(fmt.Errorf("拒否: %w", ErrLoginFailed)); !IsSessionExpired(err) {
		t.Errorf("ErrLoginFailed なのに失効扱いでない: %v", err)
	}
	if err := run(errors.New("通信エラー")); err == nil || IsSessionExpired(err) {
		t.Errorf("通信エラーが失効扱い: %v", err)
	}
}

// SCRAPER_BURST_COUNT=0 はバースト無効で、先頭から直列・待機ありで取る(#797)
func TestScraping_BurstZeroThrottlesAll(t *testing.T) {
	const delay = 30 * time.Millisecond
	t.Setenv("SCRAPER_BURST_COUNT", "0")
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "30")
	orig := http.DefaultTransport
	site := newSite([]string{"2026/10/03"}, 6, 6, 4)
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })
	jar, _ := cookiejar.New(nil)

	if _, _, err := ScrapingWithOption("", "", time.Time{}, ScrapingOption{SavedJar: jar}); err != nil {
		t.Fatalf("予期しないエラー: %v", err)
	}
	if len(site.detailAt) != 6 {
		t.Fatalf("詳細取得 %d 回、want 6", len(site.detailAt))
	}
	for i := 1; i < len(site.detailAt); i++ {
		if gap := site.detailAt[i].Sub(site.detailAt[i-1]); gap < delay {
			t.Errorf("%d件目と%d件目の間隔が %v(待機 %v 未満)", i, i+1, gap, delay)
		}
	}
}

// 詳細ページは並列に取るので、古い試合の応答が遅れることがある。速報に、途中の試合が抜けた並びを渡さない(#408)
func TestScraping_BatchHasNoGap(t *testing.T) {
	t.Run("並列", testBatchHasNoGap)
	t.Run("直列", func(t *testing.T) {
		t.Setenv("SCRAPER_BURST_COUNT", "0") // 1件ずつ増えるので、同じ分の片方だけの状態を必ず通る
		testBatchHasNoGap(t)
	})
}

func testBatchHasNoGap(t *testing.T) {
	t.Setenv("SCRAPER_THROTTLE_DELAY_MS", "0")
	orig := http.DefaultTransport
	site := &fakeSite{dates: []string{"2026/10/03"}, perPage: 12}
	for i := 0; i < 12; i++ {
		site.hours = append(site.hours, fmt.Sprintf("17:%02d", 50-i/2*4)) // 2試合ずつ同じ分
	}
	site.slowDetail = "d0-m07" // 古い順で5番目
	http.DefaultTransport = site
	t.Cleanup(func() { http.DefaultTransport = orig })
	jar, _ := cookiejar.New(nil)

	var mu sync.Mutex
	var batches []model.DatedScores
	_, _, err := ScrapingWithOption("", "", time.Time{}, ScrapingOption{SavedJar: jar, BatchSize: 1, OnBatchReady: func(s model.DatedScores) {
		mu.Lock()
		defer mu.Unlock()
		batches = append(batches, s)
	}})
	if err != nil || len(batches) == 0 {
		t.Fatalf("速報 %d 回 err=%v", len(batches), err)
	}
	want := site.oldestFirstIDs()
	for _, b := range batches {
		if len(b)/4%2 != 0 {
			t.Errorf("速報(%d 試合)が、同じ分の片方だけを含む", len(b)/4)
		}
		for i := 0; i < len(b)/4; i++ {
			if b[i*4].MatchID != want[i] {
				t.Fatalf("速報(%d 試合)の古い順で %d 番目が抜けている", len(b)/4, i+1)
			}
		}
	}
}
