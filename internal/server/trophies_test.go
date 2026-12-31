package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/yuki9431/catalyzer/internal/firestore"
	"github.com/yuki9431/catalyzer/internal/model"
	"golang.org/x/time/rate"
)

// fakeTrophiesStore はユーザーごとに持ち、同じ値は1つにまとめる。err を入れると全操作がそれを返す。
type fakeTrophiesStore struct {
	items map[string]map[model.Trophy]bool
	err   error
}

func (f *fakeTrophiesStore) List(_ context.Context, uk string) ([]model.Trophy, error) {
	var out []model.Trophy
	for t := range f.items[uk] {
		out = append(out, t)
	}
	return out, f.err
}

func (f *fakeTrophiesStore) Add(_ context.Context, uk string, t model.Trophy) error {
	if f.err != nil {
		return f.err
	}
	if f.items[uk] == nil {
		f.items[uk] = map[model.Trophy]bool{}
	}
	f.items[uk][t] = true
	return nil
}

func newTestTrophiesAPI(burst int) (*trophiesAPI, *fakeTrophiesStore) {
	store := &fakeTrophiesStore{items: map[string]map[model.Trophy]bool{}}
	return &trophiesAPI{store: store, limiter: newRateLimiter(rate.Every(time.Hour), burst), loadSession: func(token string) (string, []byte, error) {
		return map[string]string{notesTokenA: "userA", notesTokenB: "userB"}[token], nil, nil
	}}, store
}

func serveTrophies(a *trophiesAPI, method, token, body string) *httptest.ResponseRecorder {
	rec := httptest.NewRecorder()
	a.handleTrophies(rec, notesReq(method, "/trophies?user_key=userB", token, body))
	return rec
}

const validTrophyBody = `{"user_key":"userA","title":"与ダメ1200以上を取る","goal_key":"dmg_given","ms":"","since":"2026-10-01 20:00","completed":"2026-10-02 21:30","achieved":8}`

func listTrophies(t *testing.T, a *trophiesAPI, token string) []trophyJSON {
	t.Helper()
	rec := serveTrophies(a, http.MethodGet, token, "")
	var b struct {
		Trophies []trophyJSON `json:"trophies"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &b); err != nil || rec.Code != http.StatusOK || b.Trophies == nil {
		t.Fatalf("一覧の応答が不正: %d %q", rec.Code, rec.Body.String())
	}
	return b.Trophies
}

func TestTrophiesSaveOncePerChallenge(t *testing.T) {
	a, _ := newTestTrophiesAPI(30)
	if got := listTrophies(t, a, notesTokenA); len(got) != 0 {
		t.Fatalf("最初は空のはず: %v", got)
	}
	other := strings.Replace(validTrophyBody, `"ms":""`, `"ms":"ガンダム"`, 1)
	for _, body := range []string{validTrophyBody, validTrophyBody, other} {
		if rec := serveTrophies(a, http.MethodPost, notesTokenA, body); rec.Code != http.StatusOK {
			t.Fatalf("status = %d %s", rec.Code, rec.Body.String())
		}
	}
	got := listTrophies(t, a, notesTokenA)
	if len(got) != 2 {
		t.Fatalf("同じ挑戦は1件、機体違いは別の1件のはず: %v", got)
	}
	want := trophyJSON{Title: "与ダメ1200以上を取る", GoalKey: "dmg_given", Since: "2026-10-01 20:00", Completed: "2026-10-02 21:30", Achieved: 8}
	if got[0] != want && got[1] != want {
		t.Errorf("保存した値が戻らない: %v", got)
	}
	if got := listTrophies(t, a, notesTokenB); len(got) != 0 {
		t.Errorf("他人のトロフィーが見える: %v", got)
	}
}

func TestTrophiesRejectInvalid(t *testing.T) {
	a, store := newTestTrophiesAPI(100)
	replace := func(old, new string) string {
		if !strings.Contains(validTrophyBody, old) {
			t.Fatalf("置き換える部分が無い: %s", old)
		}
		return strings.Replace(validTrophyBody, old, new, 1)
	}
	for name, body := range map[string]string{
		"JSON でない":   "x",
		"題名が空":       replace("与ダメ1200以上を取る", " "),
		"題名が長い":      replace("与ダメ1200以上を取る", strings.Repeat("あ", trophyTitleMax+1)),
		"題名に制御文字":    replace("与ダメ1200以上を取る", `a\u0007`),
		"種類が不正":      replace("dmg_given", "a/b"),
		"知らない種類":     replace("dmg_given", "unknown_goal"),
		"機体名が長い":     replace(`"ms":""`, `"ms":"`+strings.Repeat("あ", noteMSMax+1)+`"`),
		"開始の形式が不正":   replace("2026-10-01 20:00", "2026-13-01 20:00"),
		"完了が開始より前":   replace("2026-10-02 21:30", "2026-09-30 21:30"),
		"段階に届かない達成数": replace(`"achieved":8`, `"achieved":5`),
		"達成が試合数を超える": replace(`"achieved":8`, `"achieved":11`),
		"大きすぎる本文":    replace(`"ms":""`, `"ms":"","x":"`+strings.Repeat("a", trophyBodyMax)+`"`),
	} {
		if rec := serveTrophies(a, http.MethodPost, notesTokenA, body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", name, rec.Code)
		}
	}
	if len(store.items) != 0 {
		t.Errorf("不正な値が保存された: %v", store.items)
	}
}

func TestTrophiesGuards(t *testing.T) {
	a, store := newTestTrophiesAPI(1)
	if rec := serveTrophies(a, http.MethodDelete, notesTokenA, ""); rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("DELETE = %d", rec.Code)
	}
	if rec := serveTrophies(a, http.MethodPost, "", validTrophyBody); rec.Code != http.StatusUnauthorized {
		t.Errorf("セッションなし = %d", rec.Code)
	}
	form := notesReq(http.MethodPost, "/trophies", notesTokenB, validTrophyBody)
	form.Header.Set("Content-Type", "text/plain")
	rec := httptest.NewRecorder()
	if a.handleTrophies(rec, form); rec.Code != http.StatusUnsupportedMediaType {
		t.Errorf("JSON 以外 = %d", rec.Code)
	}
	store.err = firestore.ErrTrophyLimit
	if rec := serveTrophies(a, http.MethodPost, notesTokenA, validTrophyBody); rec.Code != http.StatusConflict {
		t.Errorf("上限 = %d", rec.Code)
	}
	if rec := serveTrophies(a, http.MethodPost, notesTokenA, validTrophyBody); rec.Code != http.StatusTooManyRequests {
		t.Errorf("連続の書き込み = %d", rec.Code)
	}
	store.err = errors.New("down")
	if rec := serveTrophies(a, http.MethodGet, notesTokenA, ""); rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "down") {
		t.Errorf("読み込み失敗 = %d %s", rec.Code, rec.Body.String())
	}
}

func TestTrophiesAcceptMaxLength(t *testing.T) {
	a, _ := newTestTrophiesAPI(30)
	body := strings.Replace(validTrophyBody, "与ダメ1200以上を取る", strings.Repeat("あ", trophyTitleMax), 1)
	body = strings.Replace(body, `"ms":""`, `"ms":"`+strings.Repeat("あ", noteMSMax)+`"`, 1)
	if rec := serveTrophies(a, http.MethodPost, notesTokenA, body); rec.Code != http.StatusOK {
		t.Errorf("上限ちょうど = %d %s", rec.Code, rec.Body.String())
	}
}

// 画面の利用者と Cookie の本人が違えば、どちらにも保存しない
func TestTrophiesRejectOtherUser(t *testing.T) {
	a, store := newTestTrophiesAPI(30)
	for _, body := range []string{validTrophyBody, strings.Replace(validTrophyBody, `"user_key":"userA",`, "", 1)} {
		if rec := serveTrophies(a, http.MethodPost, notesTokenB, body); rec.Code != http.StatusForbidden {
			t.Errorf("status = %d, want 403", rec.Code)
		}
	}
	if len(store.items) != 0 {
		t.Errorf("保存された: %v", store.items)
	}
}
