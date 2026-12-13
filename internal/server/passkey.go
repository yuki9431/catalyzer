package server

import (
	"context"
	"log"
	"net/http"

	"github.com/yuki9431/catalyzer/internal/firestore"
	"github.com/yuki9431/catalyzer/internal/passkey"
	"github.com/yuki9431/catalyzer/internal/session"
)

const passkeyRevokeTimeout = passkey.RevokeTimeout

type passkeyOps interface {
	Registered(ctx context.Context, userKey string) (bool, error)
	Revoke(ctx context.Context, userKey string, jar http.CookieJar) (passkey.RevokeResult, error)
}

// passkeyAPI は GET/DELETE /passkey と、ログアウト時の解除を担う
type passkeyAPI struct {
	ops         passkeyOps
	enabled     func() bool
	loadSession func(token string) (string, []byte, error)
	openJar     func(sealed []byte) (http.CookieJar, error)
	rl          *rateLimiter
}

func newPasskeyAPI(rl *rateLimiter) *passkeyAPI {
	return &passkeyAPI{
		ops:         passkey.Default(),
		enabled:     session.Enabled,
		loadSession: firestore.LoadSession,
		openJar:     session.OpenJar,
		rl:          rl,
	}
}

// userKey は Cookie のセッションから本人を引く。無ければ空、読み込みの失敗は err
func (a *passkeyAPI) userKey(r *http.Request) (userKey string, sealed []byte, err error) {
	token := getSessionToken(r)
	if token == "" {
		return "", nil, nil
	}
	uk, enc, err := a.loadSession(token)
	if err != nil {
		log.Printf("[WARN] Failed to load session for passkey: %v", err)
		return "", nil, err
	}
	return uk, enc, nil
}

func (a *passkeyAPI) handle(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		a.status(w, r)
	case http.MethodDelete:
		a.remove(w, r)
	default:
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
	}
}

func (a *passkeyAPI) status(w http.ResponseWriter, r *http.Request) {
	if !a.enabled() {
		sendJSON(w, http.StatusOK, map[string]bool{"available": false, "registered": false})
		return
	}
	uk, _, err := a.userKey(r)
	if err != nil {
		sendJSON(w, http.StatusInternalServerError, map[string]string{"error": "パスキーの状態を取得できませんでした"})
		return
	}
	registered := false
	if uk != "" {
		if registered, err = a.ops.Registered(r.Context(), uk); err != nil {
			// 未登録と確定させない(フロントは 200 以外で状態を出さない)
			log.Printf("[WARN] passkey status: %v", err)
			sendJSON(w, http.StatusInternalServerError, map[string]string{"error": "パスキーの状態を取得できませんでした"})
			return
		}
	}
	sendJSON(w, http.StatusOK, map[string]bool{"available": true, "registered": registered})
}

func (a *passkeyAPI) remove(w http.ResponseWriter, r *http.Request) {
	if !a.enabled() {
		http.NotFound(w, r)
		return
	}
	if a.rl != nil && !a.rl.getLimiter(rateLimitKey(r)).Allow() {
		sendJSON(w, http.StatusTooManyRequests, map[string]string{"error": "リクエスト回数の上限に達しました。しばらく時間をおいてから再度お試しください"})
		return
	}
	uk, enc, err := a.userKey(r)
	if err != nil {
		sendJSON(w, http.StatusInternalServerError, map[string]string{"error": "パスキーの解除に失敗しました", "result": string(passkey.RevokeFailed)})
		return
	}
	if uk == "" {
		sendJSON(w, http.StatusUnauthorized, map[string]string{"error": "ログイン状態が保持されていません"})
		return
	}
	res, err := a.revoke(r.Context(), uk, enc)
	if err != nil {
		log.Printf("[WARN] passkey revoke: %v", err)
		sendJSON(w, http.StatusInternalServerError, map[string]string{"error": "パスキーの解除に失敗しました", "result": string(passkey.RevokeFailed)})
		return
	}
	sendJSON(w, http.StatusOK, map[string]any{"registered": false, "result": res})
}

func (a *passkeyAPI) revoke(ctx context.Context, userKey string, sealedJar []byte) (passkey.RevokeResult, error) {
	var jar http.CookieJar
	if sealedJar != nil {
		var err error
		if jar, err = a.openJar(sealedJar); err != nil {
			jar = nil
		}
	}
	// 切断されても保存鍵の削除まで済ませる
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), passkeyRevokeTimeout)
	defer cancel()
	return a.ops.Revoke(ctx, userKey, jar)
}

// revokeForSession はログアウトするセッションのパスキーを解除する。失敗しても none を返し、ログアウトは続ける
func (a *passkeyAPI) revokeForSession(ctx context.Context, token string) passkey.RevokeResult {
	if a == nil || !a.enabled() {
		return passkey.RevokeNone
	}
	uk, enc, err := a.loadSession(token)
	if err != nil {
		// 鍵が残っている可能性があるので none にしない
		log.Printf("[WARN] passkey revoke on logout: load session: %v", err)
		return passkey.RevokeFailed
	}
	if uk == "" {
		return passkey.RevokeNone
	}
	res, err := a.revoke(ctx, uk, enc)
	if err != nil {
		log.Printf("[WARN] passkey revoke on logout: %v", err)
		return passkey.RevokeFailed
	}
	return res
}
