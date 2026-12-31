package server

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func noSession(string) (string, []byte, error) { return "", nil, nil }

// dataAPIs はセッションを要する API を load の結果だけで判定が決まる形で返す
func dataAPIs(load loadSessionFunc) map[string]http.HandlerFunc {
	ar, notes := &autoRefreshAPI{loadSession: load, now: time.Now}, &notesAPI{loadSession: load}
	return map[string]http.HandlerFunc{
		"/matches":            func(w http.ResponseWriter, r *http.Request) { handleMatches(w, r, load) },
		"/tag-partners":       func(w http.ResponseWriter, r *http.Request) { handleTagPartners(w, r, load) },
		"/notes":              notes.handleNotes,
		"/trophies":           (&trophiesAPI{loadSession: load}).handleTrophies,
		"/auto-refresh":       ar.handleAutoRefresh,
		"/auto-refresh/touch": func(w http.ResponseWriter, r *http.Request) { r.Method = http.MethodPost; ar.handleTouch(w, r) },
	}
}

// 試合データ系 API はクエリの user_key を受け付けず、本人のセッションが無ければ 401 を返す(#461)
func TestDataAPIsRequireSession(t *testing.T) {
	for path, h := range dataAPIs(noSession) {
		for _, tc := range []struct {
			name   string
			cookie bool
		}{
			{"Cookie なし・user_key 指定", false},
			{"解決できないセッション", true},
		} {
			t.Run(path+"/"+tc.name, func(t *testing.T) {
				req := httptest.NewRequest(http.MethodGet, path+"?user_key=0123456789abcdef", nil)
				if tc.cookie {
					req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "unknown-token"})
				}
				rec := httptest.NewRecorder()
				h(rec, req)
				if rec.Code != http.StatusUnauthorized {
					t.Errorf("status = %d, want 401", rec.Code)
				}
			})
		}
	}
}

// 読み込みの一時エラーは 503 にし、401(失効)と区別する。Cookie も消さない(#663)
func TestSessionLoadErrorIsNot401(t *testing.T) {
	down := func(string) (string, []byte, error) { return "", nil, errors.New("unavailable") }
	handlers := dataAPIs(down)
	handlers["/session"] = func(w http.ResponseWriter, r *http.Request) { handleSessionCheck(w, r, sessionDeps{load: down}) }
	handlers["/reanalyze"] = func(w http.ResponseWriter, r *http.Request) { handleReanalyze(w, r, nil, nil, down) }
	for path, h := range handlers {
		t.Run(path, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "tok"})
			rec := httptest.NewRecorder()
			h(rec, req)
			if rec.Code != http.StatusServiceUnavailable {
				t.Errorf("status = %d, want 503 (%s)", rec.Code, rec.Body.String())
			}
			if sessionCookie(rec) != nil {
				t.Error("一時エラーなのに Cookie を書き換えた")
			}
		})
	}
}
