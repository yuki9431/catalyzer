package server

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yuki9431/catalyzer/internal/firestore"
)

type fakeSessions struct {
	userKey   string
	loadErr   error
	extendErr error
	decErr    error
	extended  int
	deleted   int
}

func (f *fakeSessions) deps() sessionDeps {
	return sessionDeps{
		load:    func(string) (string, []byte, error) { return f.userKey, []byte("enc"), f.loadErr },
		delete:  func(string) error { f.deleted++; return nil },
		extend:  func(string) error { f.extended++; return f.extendErr },
		decrypt: func([]byte) ([]byte, error) { return []byte("jar"), f.decErr },
	}
}

func checkSession(f *fakeSessions) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, "/session", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "tok"})
	rec := httptest.NewRecorder()
	handleSessionCheck(rec, req, f.deps())
	return rec
}

func sessionCookie(rec *httptest.ResponseRecorder) *http.Cookie {
	for _, c := range rec.Result().Cookies() {
		if c.Name == sessionCookieName {
			return c
		}
	}
	return nil
}

func TestSessionCheckExtendsValidSession(t *testing.T) {
	f := &fakeSessions{userKey: "uk"}
	rec := checkSession(f)
	c := sessionCookie(rec)
	if f.extended != 1 || c == nil || c.Value != "tok" || c.MaxAge != sessionMaxAge {
		t.Fatalf("extended=%d cookie=%+v", f.extended, c)
	}
	if body := rec.Body.String(); !strings.Contains(body, `"valid":true`) || !strings.Contains(body, `"user_key":"uk"`) {
		t.Errorf("body = %s", body)
	}
}

func TestSessionCheckKeepsValidWhenExtendFails(t *testing.T) {
	f := &fakeSessions{userKey: "uk", extendErr: errors.New("down")}
	rec := checkSession(f)
	if sessionCookie(rec) != nil {
		t.Error("延長に失敗したのに Cookie を延ばした")
	}
	if body := rec.Body.String(); !strings.Contains(body, `"valid":true`) {
		t.Errorf("body = %s", body)
	}
}

func TestSessionCheckInvalidReturnsFalseWithoutCookie(t *testing.T) {
	for name, f := range map[string]*fakeSessions{
		"無いセッション":     {userKey: ""},
		"読み込み失敗":      {userKey: "uk", loadErr: errors.New("down")},
		"復号できない":      {userKey: "uk", decErr: errors.New("bad")},
		"延長前にログアウト済み": {userKey: "uk", extendErr: firestore.ErrSessionNotFound},
	} {
		rec := checkSession(f)
		wantExtend := 0
		if f.extendErr != nil {
			wantExtend = 1
		}
		if f.extended != wantExtend || sessionCookie(rec) != nil || !strings.Contains(rec.Body.String(), `"valid":false`) {
			t.Errorf("%s: extended=%d body=%s", name, f.extended, rec.Body.String())
		}
		if wantDel := f.decErr != nil; (f.deleted == 1) != wantDel {
			t.Errorf("%s: deleted=%d", name, f.deleted)
		}
	}
}
