package passkey

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yuki9431/catalyzer/internal/scraper"
	"github.com/yuki9431/catalyzer/internal/session"
)

func TestMain(m *testing.M) {
	_ = os.Setenv("SESSION_ENCRYPTION_KEY", strings.Repeat("ab", 32))
	os.Exit(m.Run())
}

type memStore struct {
	mu        sync.Mutex
	data      map[string][]byte
	saveErr   error
	delErr    error
	deleted   int
	saveCall  int
	afterLoad func(s *memStore) // Load の直後(別リクエストが割り込む想定)に呼ぶ
}

func (s *memStore) Load(_ context.Context, k string) ([]byte, error) {
	s.mu.Lock()
	v := s.data[k]
	hook := s.afterLoad
	s.mu.Unlock()
	if hook != nil {
		hook(s)
	}
	return v, nil
}

func (s *memStore) Create(_ context.Context, k string, b []byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.saveCall++
	if s.saveErr != nil {
		return s.saveErr
	}
	if s.data[k] != nil {
		return ErrExists
	}
	if s.data == nil {
		s.data = map[string][]byte{}
	}
	s.data[k] = b
	return nil
}

func (s *memStore) DeleteIf(_ context.Context, k string, match func([]byte) bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deleted++
	if s.delErr != nil {
		return s.delErr
	}
	if v := s.data[k]; v != nil && match(v) {
		delete(s.data, k)
	}
	return nil
}

type fakeBandai struct {
	regCred    *scraper.PasskeyCredential
	regErr     error
	loginErr   error
	loginCred  *scraper.PasskeyCredential
	loginCalls int
	delErrs    []error // Delete 呼び出しごとの結果(尽きたら nil)
	delIDs     []string
	delBlock   chan struct{}
	regCalls   int
	onRegister func() // Register 成功の直後に呼ぶ
}

func (f *fakeBandai) Register(http.CookieJar) (*scraper.PasskeyCredential, error) {
	f.regCalls++
	if f.onRegister != nil {
		f.onRegister()
	}
	return f.regCred, f.regErr
}

func (f *fakeBandai) Login(c *scraper.PasskeyCredential) (http.CookieJar, error) {
	f.loginCalls++
	f.loginCred = c
	if f.loginErr != nil {
		return nil, f.loginErr
	}
	jar, _ := cookiejar.New(nil)
	return jar, nil
}

func (f *fakeBandai) Delete(_ http.CookieJar, id string) error {
	if f.delBlock != nil {
		<-f.delBlock
	}
	f.delIDs = append(f.delIDs, id)
	if n := len(f.delIDs) - 1; n < len(f.delErrs) {
		return f.delErrs[n]
	}
	return nil
}

func testCred() *scraper.PasskeyCredential {
	return &scraper.PasskeyCredential{ID: []byte("cred-id"), PrivateKey: []byte("SECRET-KEY-BYTES"), UserHandle: []byte("uh"), RPID: "rp"}
}

func newMgr(s *memStore, b *fakeBandai) *Manager {
	return New(s, b, session.Encrypt, session.Decrypt)
}

var ctx = context.Background()

func TestRegisterSealsAndReloginOpens(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	if r := m.Register(ctx, "u", nil); r != Registered {
		t.Fatalf("result = %s", r)
	}
	if bytes.Contains(s.data["u"], []byte("SECRET-KEY-BYTES")) {
		t.Error("保存値に秘密鍵が平文で含まれる")
	}
	if _, err := m.Relogin(ctx, "u"); err != nil {
		t.Fatal(err)
	}
	if b.loginCred == nil || !bytes.Equal(b.loginCred.PrivateKey, []byte("SECRET-KEY-BYTES")) || !bytes.Equal(b.loginCred.ID, []byte("cred-id")) {
		t.Errorf("Login に渡った cred が違う: %+v", b.loginCred)
	}
}

func TestRegisterSkipsWhenStored(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	m.Register(ctx, "u", nil)
	if r := m.Register(ctx, "u", nil); r != Already || b.regCalls != 1 {
		t.Errorf("result=%s regCalls=%d", r, b.regCalls)
	}
}

func TestRegisterLimitSavesNothing(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regErr: scraper.ErrPasskeyLimit}
	if r := newMgr(s, b).Register(ctx, "u", nil); r != Limit || s.saveCall != 0 {
		t.Errorf("result=%s saveCall=%d", r, s.saveCall)
	}
}

func TestRegisterSaveFailureUndoesAtBandai(t *testing.T) {
	s, b := &memStore{saveErr: errors.New("boom")}, &fakeBandai{regCred: testCred()}
	if r := newMgr(s, b).Register(ctx, "u", nil); r != Failed {
		t.Fatalf("result = %s", r)
	}
	if len(b.delIDs) != 1 || b.delIDs[0] != testCred().CredentialID() {
		t.Errorf("delIDs = %v", b.delIDs)
	}
}

func TestReloginRejectedDeletesStored(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	m.Register(ctx, "u", nil)
	b.loginErr = scraper.ErrLoginFailed
	_, err := m.Relogin(ctx, "u")
	if !errors.Is(err, scraper.ErrLoginFailed) || s.data["u"] != nil {
		t.Errorf("err=%v stored=%v", err, s.data["u"] != nil)
	}
}

func TestReloginTransientKeepsStored(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	m.Register(ctx, "u", nil)
	b.loginErr = &url.Error{Op: "Get", URL: "https://x", Err: context.DeadlineExceeded}
	_, err := m.Relogin(ctx, "u")
	if err == nil || errors.Is(err, scraper.ErrLoginFailed) || s.deleted != 0 || s.data["u"] == nil {
		t.Errorf("err=%v deleted=%d", err, s.deleted)
	}
}

// 通信系以外の失敗(options 空など)は鍵を捨てて ErrLoginFailed にする
func TestReloginNonTransientDeletesStored(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	m.Register(ctx, "u", nil)
	b.loginErr = errors.New("request options: options が空")
	_, err := m.Relogin(ctx, "u")
	if !errors.Is(err, scraper.ErrLoginFailed) || s.data["u"] != nil {
		t.Errorf("err=%v stored=%v", err, s.data["u"] != nil)
	}
}

func TestRegisteredOnlyWhenDecryptable(t *testing.T) {
	s, b := &memStore{data: map[string][]byte{"bad": []byte("not-sealed")}}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	if ok, _ := m.Registered(ctx, "bad"); ok {
		t.Error("復号できない鍵を登録済みとした")
	}
	m.Register(ctx, "u", nil)
	if ok, _ := m.Registered(ctx, "u"); !ok {
		t.Error("登録済みなのに false")
	}
}

type failStore struct{ memStore }

func (*failStore) Load(context.Context, string) ([]byte, error) { return nil, errors.New("down") }

func TestRevokeStoreFailureReportsFailed(t *testing.T) {
	m := New(&failStore{}, &fakeBandai{}, session.Encrypt, session.Decrypt)
	r, err := m.Revoke(ctx, "u", nil)
	if r != RevokeFailed || err == nil {
		t.Errorf("r=%s err=%v", r, err)
	}
}

func TestReloginWithoutKey(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{}
	_, err := newMgr(s, b).Relogin(ctx, "u")
	if !errors.Is(err, ErrNoPasskey) || !errors.Is(err, scraper.ErrLoginFailed) || b.loginCalls != 0 {
		t.Errorf("err=%v loginCalls=%d", err, b.loginCalls)
	}
}

func registered(t *testing.T, b *fakeBandai) (*Manager, *memStore) {
	t.Helper()
	s := &memStore{}
	m := newMgr(s, b)
	if r := m.Register(ctx, "u", nil); r != Registered {
		t.Fatalf("register = %s", r)
	}
	return m, s
}

func TestRevokeDeletesBandaiAndStored(t *testing.T) {
	b := &fakeBandai{regCred: testCred()}
	m, s := registered(t, b)
	jar, _ := cookiejar.New(nil)
	r, err := m.Revoke(ctx, "u", jar)
	if err != nil || r != RevokeRemoved || s.data["u"] != nil {
		t.Fatalf("r=%s err=%v", r, err)
	}
	if len(b.delIDs) != 1 || b.delIDs[0] != testCred().CredentialID() {
		t.Errorf("delIDs = %v", b.delIDs)
	}
}

func TestRevokeFallsBackToPasskeyLogin(t *testing.T) {
	b := &fakeBandai{regCred: testCred()}
	m, _ := registered(t, b)
	b.delErrs = []error{errors.New("reauth"), nil}
	jar, _ := cookiejar.New(nil)
	r, _ := m.Revoke(ctx, "u", jar)
	if r != RevokeRemoved || b.loginCalls != 1 || len(b.delIDs) != 2 {
		t.Errorf("r=%s loginCalls=%d delIDs=%v", r, b.loginCalls, b.delIDs)
	}
}

func TestRevokeBandaiFailureStillDeletesStored(t *testing.T) {
	b := &fakeBandai{regCred: testCred()}
	m, s := registered(t, b)
	b.delErrs = []error{errors.New("x"), errors.New("y")}
	b.loginErr = errors.New("z")
	jar, _ := cookiejar.New(nil)
	r, err := m.Revoke(ctx, "u", jar)
	if err != nil || r != RevokeLocalOnly || s.data["u"] != nil {
		t.Errorf("r=%s err=%v stored=%v", r, err, s.data["u"] != nil)
	}
}

func TestRevokeTimeout(t *testing.T) {
	b := &fakeBandai{regCred: testCred()}
	m, s := registered(t, b)
	b.delBlock = make(chan struct{})
	defer close(b.delBlock)
	tctx, cancel := context.WithTimeout(ctx, 50*time.Millisecond)
	defer cancel()
	jar, _ := cookiejar.New(nil)
	r, _ := m.Revoke(tctx, "u", jar)
	if r != RevokeLocalOnly || s.data["u"] != nil {
		t.Errorf("r=%s", r)
	}
}

// HTML の 503 など(ErrServerError)は一時扱いで鍵を残し、再入力の経路(ErrLoginFailed)に乗せない
func TestReloginServerErrorKeepsStored(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	m.Register(ctx, "u", nil)
	b.loginErr = fmt.Errorf("login/init: %w", scraper.ErrServerError)
	_, err := m.Relogin(ctx, "u")
	if err == nil || errors.Is(err, scraper.ErrLoginFailed) || s.deleted != 0 || s.data["u"] == nil {
		t.Errorf("err=%v deleted=%d", err, s.deleted)
	}
}

// 保存鍵を消せなくても Bandai 側の削除は試し、結果は failed
func TestRevokeStoreDeleteFailureStillTriesBandai(t *testing.T) {
	b := &fakeBandai{regCred: testCred()}
	m, s := registered(t, b)
	s.delErr = errors.New("down")
	jar, _ := cookiejar.New(nil)
	r, err := m.Revoke(ctx, "u", jar)
	if r != RevokeFailed || err == nil || len(b.delIDs) != 1 {
		t.Errorf("r=%s err=%v delIDs=%v", r, err, b.delIDs)
	}
}

// 同時登録に負けた側は Bandai に作った鍵を消し、Already を返す。勝った側の保存値は変わらない
func TestRegisterLosingRaceRemovesOrphanAtBandai(t *testing.T) {
	s, b := &memStore{}, &fakeBandai{regCred: testCred()}
	m := newMgr(s, b)
	winner := &scraper.PasskeyCredential{ID: []byte("winner"), PrivateKey: []byte("k"), UserHandle: []byte("uh"), RPID: "rp"}
	// Register の保存の直前に、別のインスタンスが先に保存する
	b.onRegister = func() {
		if err := m.createCred(ctx, "u", winner); err != nil {
			t.Fatal(err)
		}
	}
	if r := m.Register(ctx, "u", nil); r != Already {
		t.Fatalf("result = %s", r)
	}
	if len(b.delIDs) != 1 || b.delIDs[0] != testCred().CredentialID() {
		t.Errorf("負けた鍵を消していない: delIDs=%v", b.delIDs)
	}
	cred, _, _ := m.load(ctx, "u")
	if cred == nil || cred.CredentialID() != winner.CredentialID() {
		t.Errorf("勝った側の鍵が変わった: %+v", cred)
	}
}

// 読み込み後に入れ直された鍵(credential ID が違う)は、解除でも拒否時の削除でも消さない
func TestRevokeAndReloginKeepReplacedKey(t *testing.T) {
	replacement := &scraper.PasskeyCredential{ID: []byte("new"), PrivateKey: []byte("k"), UserHandle: []byte("uh"), RPID: "rp"}
	swap := func(m *Manager) func(*memStore) {
		return func(s *memStore) {
			s.afterLoad = nil
			plain, _ := json.Marshal(replacement)
			sealed, _ := m.seal(plain)
			s.mu.Lock()
			s.data["u"] = sealed
			s.mu.Unlock()
		}
	}
	t.Run("revoke", func(t *testing.T) {
		b := &fakeBandai{regCred: testCred()}
		m, s := registered(t, b)
		s.afterLoad = swap(m)
		jar, _ := cookiejar.New(nil)
		r, err := m.Revoke(ctx, "u", jar)
		if err != nil || r != RevokeRemoved {
			t.Errorf("r=%s err=%v", r, err)
		}
		if c, _, _ := m.load(ctx, "u"); c == nil || c.CredentialID() != replacement.CredentialID() {
			t.Error("入れ直された鍵を消した")
		}
	})
	t.Run("relogin rejected", func(t *testing.T) {
		b := &fakeBandai{regCred: testCred()}
		m, s := registered(t, b)
		s.afterLoad = swap(m)
		b.loginErr = scraper.ErrLoginFailed
		if _, err := m.Relogin(ctx, "u"); !errors.Is(err, scraper.ErrLoginFailed) {
			t.Errorf("err=%v", err)
		}
		if c, _, _ := m.load(ctx, "u"); c == nil || c.CredentialID() != replacement.CredentialID() {
			t.Error("入れ直された鍵を消した")
		}
	})
}
