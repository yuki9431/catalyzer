// Package passkey は catalyzer が保持するバンダイナムコID のパスキーの登録・再ログイン・解除を担う。
package passkey

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"time"

	"github.com/yuki9431/catalyzer/internal/firestore"
	"github.com/yuki9431/catalyzer/internal/scraper"
	"github.com/yuki9431/catalyzer/internal/session"
)

// Result は登録の結果
type Result string

const (
	Registered Result = "registered"
	Already    Result = "already"
	Limit      Result = "limit"
	Failed     Result = "failed"
)

// RevokeResult は解除の結果
type RevokeResult string

const (
	RevokeNone      RevokeResult = "none"
	RevokeRemoved   RevokeResult = "removed"
	RevokeLocalOnly RevokeResult = "local_only"
	RevokeFailed    RevokeResult = "failed" // 保存鍵の読み書きに失敗した(鍵が残っている可能性がある)
)

// ErrNoPasskey は保存したパスキーが無いことを表す。再入力が要るので ErrLoginFailed を含む。
var ErrNoPasskey = fmt.Errorf("保存したパスキーが無い: %w", scraper.ErrLoginFailed)

// ErrExists は Store.Create が既に保存済みで失敗したことを表す
var ErrExists = errors.New("保存済みのパスキーがある")

// Store は暗号化済みパスキーの保存先
type Store interface {
	Load(ctx context.Context, userKey string) ([]byte, error)
	// Create は無いときだけ保存する。あれば ErrExists
	Create(ctx context.Context, userKey string, sealed []byte) error
	// DeleteIf は保存値が match を満たすときだけ消す(無い・満たさないときは何もせず nil)
	DeleteIf(ctx context.Context, userKey string, match func(sealed []byte) bool) error
}

// Bandai はバンダイナムコID 側の操作
type Bandai interface {
	Register(jar http.CookieJar) (*scraper.PasskeyCredential, error)
	Login(cred *scraper.PasskeyCredential) (http.CookieJar, error)
	Delete(jar http.CookieJar, credentialID string) error
}

// Manager は登録・再ログイン・解除の判断を持つ
type Manager struct {
	store      Store
	bandai     Bandai
	seal, open func([]byte) ([]byte, error)
}

func New(store Store, bandai Bandai, seal, open func([]byte) ([]byte, error)) *Manager {
	return &Manager{store: store, bandai: bandai, seal: seal, open: open}
}

// Default は Firestore・実サイト・セッション鍵で動く Manager を返す
func Default() *Manager {
	return New(fsStore{}, siteBandai{}, session.Encrypt, session.Decrypt)
}

type fsStore struct{}

func (fsStore) Load(ctx context.Context, k string) ([]byte, error) {
	return firestore.LoadPasskey(ctx, k)
}
func (fsStore) Create(ctx context.Context, k string, b []byte) error {
	if err := firestore.CreatePasskey(ctx, k, b); errors.Is(err, firestore.ErrPasskeyExists) {
		return ErrExists
	} else if err != nil {
		return err
	}
	return nil
}
func (fsStore) DeleteIf(ctx context.Context, k string, match func([]byte) bool) error {
	return firestore.DeletePasskeyIf(ctx, k, match)
}

type siteBandai struct{}

func (siteBandai) Register(jar http.CookieJar) (*scraper.PasskeyCredential, error) {
	return scraper.NewClientWithJar(jar).RegisterPasskey()
}

func (siteBandai) Login(cred *scraper.PasskeyCredential) (http.CookieJar, error) {
	c := scraper.NewClient("", "")
	if err := c.LoginWithPasskey(cred); err != nil {
		return nil, err
	}
	return c.HTTPClient.Jar, nil
}

func (siteBandai) Delete(jar http.CookieJar, id string) error {
	return scraper.NewClientWithJar(jar).DeletePasskey(id)
}

// decode は保存値を復号して鍵に戻す
func (m *Manager) decode(sealed []byte) (*scraper.PasskeyCredential, error) {
	plain, err := m.open(sealed)
	if err != nil {
		return nil, err
	}
	var c scraper.PasskeyCredential
	if err := json.Unmarshal(plain, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

// load は保存鍵を復号して返す。無ければ sealed=nil。復号できない鍵は cred=nil で sealed だけ返す
// (鍵ローテーション後など。呼び出し側が捨てる)
func (m *Manager) load(ctx context.Context, userKey string) (cred *scraper.PasskeyCredential, sealed []byte, err error) {
	sealed, err = m.store.Load(ctx, userKey)
	if err != nil || sealed == nil {
		return nil, nil, err
	}
	cred, _ = m.decode(sealed) // 失敗は cred=nil(壊れた保存鍵)
	return cred, sealed, nil
}

// deleteLoaded は読み込んだ鍵と同じ保存値のときだけ消す。
// 並行して入れ直された新しい鍵(credential ID が違う)を巻き込まない。壊れた鍵は保存値の一致で見る
func (m *Manager) deleteLoaded(ctx context.Context, userKey string, cred *scraper.PasskeyCredential, sealed []byte) error {
	return m.store.DeleteIf(ctx, userKey, func(cur []byte) bool {
		if cred == nil {
			return bytes.Equal(cur, sealed)
		}
		c, err := m.decode(cur)
		return err == nil && c.CredentialID() == cred.CredentialID()
	})
}

// Registered は復号できる保存済みのパスキーがあるかを返す
func (m *Manager) Registered(ctx context.Context, userKey string) (bool, error) {
	cred, _, err := m.load(ctx, userKey)
	return cred != nil, err
}

// Register はログイン済みの jar でパスキーを登録して保存する
func (m *Manager) Register(ctx context.Context, userKey string, jar http.CookieJar) Result {
	cred, sealed, err := m.load(ctx, userKey)
	if err != nil {
		log.Printf("[WARN] passkey: 保存鍵の読み込みに失敗 user=%s: %v", userKey, err)
		return Failed
	}
	if cred != nil {
		return Already
	}
	if sealed != nil {
		// 鍵ローテーション後などで復号できない鍵は捨てて入れ直す
		if err = m.deleteLoaded(ctx, userKey, nil, sealed); err != nil {
			log.Printf("[WARN] passkey: 復号できない鍵の削除に失敗 user=%s: %v", userKey, err)
			return Failed
		}
	}
	cred, err = m.bandai.Register(jar)
	if errors.Is(err, scraper.ErrPasskeyLimit) {
		return Limit
	}
	if err != nil {
		log.Printf("[WARN] passkey: 登録に失敗 user=%s: %v", userKey, err)
		return Failed
	}
	err = m.createCred(ctx, userKey, cred)
	if err == nil {
		return Registered
	}
	// 保存できなかった鍵は Bandai 側に孤児で残さない(同時登録に負けた場合も同じ)
	if derr := m.bandai.Delete(jar, cred.CredentialID()); derr != nil {
		log.Printf("[WARN] passkey: 保存できなかった鍵の削除に失敗 user=%s: %v", userKey, derr)
	}
	if errors.Is(err, ErrExists) {
		return Already
	}
	log.Printf("[WARN] passkey: 保存に失敗 user=%s: %v", userKey, err)
	return Failed
}

func (m *Manager) createCred(ctx context.Context, userKey string, cred *scraper.PasskeyCredential) error {
	plain, err := json.Marshal(cred)
	if err != nil {
		return err
	}
	sealed, err := m.seal(plain)
	if err != nil {
		return err
	}
	return m.store.Create(ctx, userKey, sealed)
}

// Relogin は保存したパスキーでログインし直した jar を返す。
// 鍵が無ければ ErrNoPasskey。サイトが拒否したら保存鍵を消し、通信エラーなら残す
func (m *Manager) Relogin(ctx context.Context, userKey string) (http.CookieJar, error) {
	cred, sealed, err := m.load(ctx, userKey)
	if err != nil {
		return nil, fmt.Errorf("保存したパスキーの読み込み: %w", err)
	}
	if cred == nil {
		if sealed != nil {
			_ = m.deleteLoaded(ctx, userKey, nil, sealed)
		}
		return nil, ErrNoPasskey
	}
	jar, err := m.bandai.Login(cred)
	if err != nil {
		if !isTransient(err) {
			// options 空・rpId 不一致など再試行しても直らない失敗は、拒否と同じく鍵を捨てて再入力に倒す
			if !errors.Is(err, scraper.ErrLoginFailed) {
				err = fmt.Errorf("%w: %w", scraper.ErrLoginFailed, err)
			}
			if derr := m.deleteLoaded(ctx, userKey, cred, sealed); derr != nil {
				log.Printf("[WARN] passkey: 拒否された鍵の削除に失敗 user=%s: %v", userKey, derr)
			}
		}
		return nil, fmt.Errorf("パスキーログイン: %w", err)
	}
	return jar, nil
}

// isTransient は通信系(再試行で直りうる)の失敗かを返す。ErrLoginFailed を含むものは拒否なので対象外
func isTransient(err error) bool {
	if errors.Is(err, scraper.ErrLoginFailed) {
		return false
	}
	var ne net.Error
	return errors.As(err, &ne) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) ||
		errors.Is(err, scraper.ErrHTTPRequestFailed) || errors.Is(err, scraper.ErrServerError) || errors.Is(err, scraper.ErrAccessDenied)
}

// RevokeTimeout は Bandai 側の削除を待つ上限
const RevokeTimeout = 20 * time.Second

// Revoke は保存鍵を消し、Bandai 側のパスキーも削除する。error は保存鍵の読み書きの失敗だけ
func (m *Manager) Revoke(ctx context.Context, userKey string, jar http.CookieJar) (RevokeResult, error) {
	cred, sealed, err := m.load(ctx, userKey)
	if err != nil {
		return RevokeFailed, err
	}
	if sealed == nil {
		return RevokeNone, nil
	}
	// 保存鍵を消せなくても Bandai 側の削除は試す(鍵を持っているのは今だけ)。
	// 読み込み後に入れ直された鍵は消さない(条件付き削除)
	delErr := m.deleteLoaded(ctx, userKey, cred, sealed)
	res := RevokeLocalOnly
	if cred != nil {
		res = m.revokeWithin(ctx, cred, jar)
	}
	if delErr != nil {
		return RevokeFailed, delErr
	}
	return res, nil
}

// revokeWithin は Bandai 側の削除を ctx の期限まで待つ。期限が来たら local_only
func (m *Manager) revokeWithin(ctx context.Context, cred *scraper.PasskeyCredential, jar http.CookieJar) RevokeResult {
	done := make(chan RevokeResult, 1)
	go func() { done <- m.revokeAtBandai(cred, jar) }()
	select {
	case r := <-done:
		return r
	case <-ctx.Done():
		return RevokeLocalOnly
	}
}

func (m *Manager) revokeAtBandai(cred *scraper.PasskeyCredential, jar http.CookieJar) RevokeResult {
	id := cred.CredentialID()
	if jar != nil && m.bandai.Delete(jar, id) == nil {
		return RevokeRemoved
	}
	fresh, err := m.bandai.Login(cred)
	if err != nil {
		return RevokeLocalOnly
	}
	if m.bandai.Delete(fresh, id) != nil {
		return RevokeLocalOnly
	}
	return RevokeRemoved
}
