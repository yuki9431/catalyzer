package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/yuki9431/catalyzer/internal/firestore"
	"github.com/yuki9431/catalyzer/internal/model"
	"golang.org/x/time/rate"
)

const (
	trophyKindMax    = 4000 // 1種類で持てる件数。実在する機体名とミッション名なら1件約220バイトで、1ドキュメントの上限(1MiB)に収まる
	trophyTitleMax   = 100
	trophyMatchesMax = 10 // 1周の試合数(static/lib/trophies.js の TROPHY_MATCHES と同じ)
	trophyMinimum    = 6  // これより少ない達成数ではもらえない(同ファイルの RANKS の最小と同じ)
	trophyBodyMax    = 2 << 10
	trophyTimeLayout = "2006-01-02 15:04"
)

// トロフィーになるミッションの種類(static/analysis/patterns.js の goal の key)。種類ごとに1ドキュメント作るので、決まった値だけを受ける。
// fall_order と deaths はやめたミッション。古い画面や端末に残った未送信分が届くので受け続ける(棚には出さない)
var trophyGoalKeys = map[string]bool{
	"burst": true, "fall_order": true, "consecutive_fall": true, "burst_death": true, "ov_solo": true, "last_cost_burst": true,
	"burst_count": true, "ex_dmg": true, "dmg_taken": true, "dmg_given": true, "deaths": true,
}

// トロフィーの書き込みはユーザーごとにバースト30・2秒に1回回復。未送信分をまとめて送れるようにする
var trophiesWriteLimiter = newRateLimiter(rate.Every(2*time.Second), 30)

// trophiesStore はハンドラが使うトロフィーの永続化操作。
type trophiesStore interface {
	List(ctx context.Context, userKey string) ([]model.Trophy, error)
	Add(ctx context.Context, userKey string, t model.Trophy) error
}

type firestoreTrophiesStore struct{}

func (firestoreTrophiesStore) List(ctx context.Context, userKey string) ([]model.Trophy, error) {
	return firestore.ListTrophies(ctx, userKey)
}

func (firestoreTrophiesStore) Add(ctx context.Context, userKey string, t model.Trophy) error {
	return firestore.AddTrophy(ctx, userKey, t, trophyKindMax)
}

// trophiesAPI は /trophies ハンドラの依存をまとめる。
type trophiesAPI struct {
	store       trophiesStore
	loadSession loadSessionFunc
	limiter     *rateLimiter
}

type trophyJSON struct {
	Title     string `json:"title"`
	GoalKey   string `json:"goal_key"`
	MS        string `json:"ms"`
	Since     string `json:"since"`
	Completed string `json:"completed"`
	Achieved  int    `json:"achieved"`
}

func validTrophyTime(s string) bool {
	d, err := time.Parse(trophyTimeLayout, s)
	return err == nil && d.Format(trophyTimeLayout) == s
}

// validTrophy は受け取った値が保存してよい形かを返す。
func validTrophy(t trophyJSON) bool {
	return strings.TrimSpace(t.Title) != "" && utf8.RuneCountInString(t.Title) <= trophyTitleMax && !hasBadControl(t.Title) &&
		trophyGoalKeys[t.GoalKey] &&
		utf8.RuneCountInString(t.MS) <= noteMSMax && !hasBadControl(t.MS) &&
		validTrophyTime(t.Since) && validTrophyTime(t.Completed) && t.Since < t.Completed &&
		t.Achieved >= trophyMinimum && t.Achieved <= trophyMatchesMax
}

// handleTrophies は GET(一覧)と POST(追加)を扱う。
func (a *trophiesAPI) handleTrophies(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	_, userKey, ok := requireSession(w, r, a.loadSession)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), storeTimeout)
	defer cancel()

	if r.Method == http.MethodGet {
		list, err := a.store.List(ctx, userKey)
		if err != nil {
			log.Printf("[ERROR] trophies: list: %v", err)
			sendJSON(w, http.StatusInternalServerError, map[string]string{"error": "トロフィーを読み込めませんでした"})
			return
		}
		items := make([]trophyJSON, len(list))
		for i, t := range list {
			items[i] = trophyJSON(t)
		}
		sendJSON(w, http.StatusOK, map[string]interface{}{"user_key": userKey, "trophies": items})
		return
	}

	if !a.limiter.getLimiter("trophies:" + userKey).Allow() {
		sendJSON(w, http.StatusTooManyRequests, map[string]string{"error": "保存の回数が多すぎます。しばらく待ってからお試しください"})
		return
	}
	if !requireJSON(w, r) {
		return
	}
	var req struct {
		trophyJSON
		UserKey string `json:"user_key"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, trophyBodyMax)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !validTrophy(req.trophyJSON) {
		sendJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid request body"})
		return
	}
	// 別のタブで別の人がログインすると、画面の利用者と Cookie の本人がずれる。保存先は Cookie の本人だけで決め、ずれていたら断る
	if req.UserKey != userKey {
		sendJSON(w, http.StatusForbidden, map[string]string{"error": "ログイン中の利用者が替わりました"})
		return
	}
	switch err := a.store.Add(ctx, userKey, model.Trophy(req.trophyJSON)); {
	case errors.Is(err, firestore.ErrTrophyLimit):
		sendJSON(w, http.StatusConflict, map[string]string{"error": "トロフィーの保存件数が上限に達しています"})
	case err != nil:
		log.Printf("[ERROR] trophies: add: %v", err)
		sendJSON(w, http.StatusInternalServerError, map[string]string{"error": "トロフィーを保存できませんでした"})
	default:
		sendJSON(w, http.StatusOK, map[string]bool{"ok": true})
	}
}

// registerTrophies はトロフィーのエンドポイントを mux に登録する。
func registerTrophies(mux *http.ServeMux) {
	a := &trophiesAPI{store: firestoreTrophiesStore{}, loadSession: firestore.LoadSession, limiter: trophiesWriteLimiter}
	mux.HandleFunc("/trophies", a.handleTrophies)
}
