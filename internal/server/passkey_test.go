package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yuki9431/catalyzer/internal/passkey"
	"github.com/yuki9431/catalyzer/internal/pipeline"
)

type fakePasskeyOps struct {
	registered  bool
	revokeCalls int
	result      passkey.RevokeResult
	err         error
	regErr      error
}

func (f *fakePasskeyOps) Registered(context.Context, string) (bool, error) {
	return f.registered, f.regErr
}

func (f *fakePasskeyOps) Revoke(context.Context, string, http.CookieJar) (passkey.RevokeResult, error) {
	f.revokeCalls++
	return f.result, f.err
}

func testPasskeyAPI(ops *fakePasskeyOps, enabled bool) *passkeyAPI {
	return &passkeyAPI{
		ops:     ops,
		enabled: func() bool { return enabled },
		loadSession: func(token string) (string, []byte, error) {
			if token == "good" {
				return "uk", []byte("enc"), nil
			}
			return "", nil, nil
		},
		openJar: func([]byte) (http.CookieJar, error) { return cookiejar.New(nil) },
	}
}

func doReq(h http.HandlerFunc, method, token string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "/passkey", nil)
	if token != "" {
		req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: token})
	}
	rec := httptest.NewRecorder()
	h(rec, req)
	return rec
}

func TestAnalyzePasskeyRequiresRemember(t *testing.T) {
	cases := []struct {
		req            analyzeRequest
		enc            bool
		wantRem, wantP bool
	}{
		{analyzeRequest{Remember: true, Passkey: true}, true, true, true},
		{analyzeRequest{Remember: false, Passkey: true}, true, false, false},
		{analyzeRequest{Remember: true, Passkey: true}, false, false, false},
		{analyzeRequest{Remember: true, Passkey: false}, true, true, false},
	}
	for _, c := range cases {
		rem, p := analyzeFlags(c.req, c.enc)
		if rem != c.wantRem || p != c.wantP {
			t.Errorf("%+v enc=%v: got %v,%v want %v,%v", c.req, c.enc, rem, p, c.wantRem, c.wantP)
		}
	}
}

func TestPasskeyStatus(t *testing.T) {
	get := func(a *passkeyAPI, token string) map[string]bool {
		rec := doReq(a.handle, http.MethodGet, token)
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d", rec.Code)
		}
		var m map[string]bool
		_ = json.Unmarshal(rec.Body.Bytes(), &m)
		return m
	}
	if m := get(testPasskeyAPI(&fakePasskeyOps{registered: true}, false), "good"); m["available"] || m["registered"] {
		t.Errorf("unavailable: %v", m)
	}
	if m := get(testPasskeyAPI(&fakePasskeyOps{registered: true}, true), ""); !m["available"] || m["registered"] {
		t.Errorf("Cookie なし: %v", m)
	}
	if m := get(testPasskeyAPI(&fakePasskeyOps{registered: true}, true), "good"); !m["available"] || !m["registered"] {
		t.Errorf("登録済み: %v", m)
	}
}

func TestPasskeyStatusErrorIsNotUnregistered(t *testing.T) {
	a := testPasskeyAPI(&fakePasskeyOps{regErr: errors.New("store down")}, true)
	rec := doReq(a.handle, http.MethodGet, "good")
	if rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "registered") {
		t.Errorf("code=%d body=%s", rec.Code, rec.Body.String())
	}
}

// セッションの読み込み失敗は未登録・未ログインと区別する
func TestPasskeySessionLoadErrorIsNotUnregistered(t *testing.T) {
	ops := &fakePasskeyOps{registered: true, result: passkey.RevokeRemoved}
	a := testPasskeyAPI(ops, true)
	a.loadSession = func(string) (string, []byte, error) { return "", nil, errors.New("firestore down") }
	if rec := doReq(a.handle, http.MethodGet, "good"); rec.Code != http.StatusInternalServerError || strings.Contains(rec.Body.String(), "registered") {
		t.Errorf("GET: code=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := doReq(a.handle, http.MethodDelete, "good"); rec.Code != http.StatusInternalServerError || ops.revokeCalls != 0 {
		t.Errorf("DELETE: code=%d calls=%d", rec.Code, ops.revokeCalls)
	}
}

func TestRevokeForSessionDistinguishesLoadError(t *testing.T) {
	ops := &fakePasskeyOps{result: passkey.RevokeRemoved}
	a := testPasskeyAPI(ops, true)
	a.loadSession = func(string) (string, []byte, error) { return "", nil, errors.New("firestore down") }
	if got := a.revokeForSession(context.Background(), "good"); got != passkey.RevokeFailed || ops.revokeCalls != 0 {
		t.Errorf("読み込みエラー: got=%s calls=%d", got, ops.revokeCalls)
	}
	if got := testPasskeyAPI(ops, true).revokeForSession(context.Background(), "unknown"); got != passkey.RevokeNone || ops.revokeCalls != 0 {
		t.Errorf("セッション無し: got=%s calls=%d", got, ops.revokeCalls)
	}
}

func TestPasskeyDeleteRequiresSession(t *testing.T) {
	ops := &fakePasskeyOps{result: passkey.RevokeRemoved}
	a := testPasskeyAPI(ops, true)
	if rec := doReq(a.handle, http.MethodDelete, ""); rec.Code != http.StatusUnauthorized || ops.revokeCalls != 0 {
		t.Errorf("Cookie なし: code=%d calls=%d", rec.Code, ops.revokeCalls)
	}
	rec := doReq(a.handle, http.MethodDelete, "good")
	if rec.Code != http.StatusOK || ops.revokeCalls != 1 {
		t.Fatalf("code=%d calls=%d", rec.Code, ops.revokeCalls)
	}
	var m map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	if m["registered"] != false || m["result"] != "removed" {
		t.Errorf("body = %v", m)
	}
	if rec := doReq(testPasskeyAPI(ops, false).handle, http.MethodDelete, "good"); rec.Code != http.StatusNotFound {
		t.Errorf("unavailable: code=%d", rec.Code)
	}
}

func TestSessionDeleteRevokesPasskey(t *testing.T) {
	ops := &fakePasskeyOps{result: passkey.RevokeLocalOnly}
	a := testPasskeyAPI(ops, true)
	req := httptest.NewRequest(http.MethodDelete, "/session", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "good"})
	rec := httptest.NewRecorder()
	handleSessionDelete(rec, req, a)
	var m map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	if ops.revokeCalls != 1 || m["passkey"] != "local_only" || m["ok"] != "true" {
		t.Errorf("calls=%d body=%v", ops.revokeCalls, m)
	}

	ops.result = passkey.RevokeNone
	rec = httptest.NewRecorder()
	handleSessionDelete(rec, req, a)
	m = nil
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	if _, ok := m["passkey"]; ok {
		t.Errorf("none では passkey を返さない: %v", m)
	}
}

func TestRevokeFailureIsReported(t *testing.T) {
	ops := &fakePasskeyOps{result: passkey.RevokeFailed, err: errors.New("store down")}
	a := testPasskeyAPI(ops, true)

	req := httptest.NewRequest(http.MethodDelete, "/session", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "good"})
	rec := httptest.NewRecorder()
	handleSessionDelete(rec, req, a)
	var m map[string]string
	_ = json.Unmarshal(rec.Body.Bytes(), &m)
	if m["passkey"] != "failed" {
		t.Errorf("DELETE /session: %v", m)
	}

	rec = doReq(a.handle, http.MethodDelete, "good")
	var pm map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &pm)
	if rec.Code != http.StatusInternalServerError || pm["result"] != "failed" {
		t.Errorf("DELETE /passkey: code=%d body=%v", rec.Code, pm)
	}
}

// 切断されたリクエストでも保存鍵の削除までは続ける
func TestRevokeIgnoresClientCancel(t *testing.T) {
	var got error
	ops := &ctxOps{onRevoke: func(c context.Context) { got = c.Err() }}
	a := testPasskeyAPI(&fakePasskeyOps{}, true)
	a.ops = ops
	cctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := a.revoke(cctx, "uk", nil); err != nil || got != nil {
		t.Errorf("err=%v ctxErr=%v", err, got)
	}
}

type ctxOps struct{ onRevoke func(context.Context) }

func (*ctxOps) Registered(context.Context, string) (bool, error) { return false, nil }

func (o *ctxOps) Revoke(c context.Context, _ string, _ http.CookieJar) (passkey.RevokeResult, error) {
	o.onRevoke(c)
	return passkey.RevokeNone, nil
}

// レート制限はセッション確認より先に掛かる
func TestPasskeyDeleteRateLimitedBeforeSession(t *testing.T) {
	a := testPasskeyAPI(&fakePasskeyOps{}, true)
	a.rl = newRateLimiter(0, 0)
	if rec := doReq(a.handle, http.MethodDelete, ""); rec.Code != http.StatusTooManyRequests {
		t.Errorf("code = %d", rec.Code)
	}
}

// /analyze の要求が RegisterPasskey に配線される
func TestApplyAnalyzeFlags(t *testing.T) {
	j := &pipeline.Job{}
	applyAnalyzeFlags(j, analyzeRequest{Remember: true, Passkey: true}, "old", true)
	if !j.RegisterPasskey || !j.Remember || j.SessionToken == "" || j.PrevSessionToken != "old" {
		t.Errorf("%+v", j)
	}
	j = &pipeline.Job{}
	applyAnalyzeFlags(j, analyzeRequest{Remember: false, Passkey: true}, "", true)
	if j.RegisterPasskey || j.Remember {
		t.Errorf("remember なしで登録される: %+v", j)
	}
}
