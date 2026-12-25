package firestore

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"log"
	"time"

	"cloud.google.com/go/firestore"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

// sessionTTL は expire_at(TTL ポリシーの削除時刻。ServerTimestamp は使えない)に書く寿命。Cookie の MaxAge と揃える
const sessionTTL = 30 * 24 * time.Hour

// ErrSessionNotFound は対象セッションが存在しない(ログアウト済み)ことを表す。
var ErrSessionNotFound = errors.New("session not found")

// SaveSession は暗号化されたCookieJarをFirestoreに保存する。
// token はセッション識別子（ランダムUUID）、userKey はユーザー識別子。
func SaveSession(token, userKey string, encryptedJar []byte) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}

	ctx, cancel := context.WithTimeout(context.Background(), defaultTimeout)
	defer cancel()

	ref := c.Collection("sessions").Doc(token)
	_, err := ref.Set(ctx, map[string]interface{}{
		"user_key":   userKey,
		"jar":        base64.StdEncoding.EncodeToString(encryptedJar),
		"updated_at": firestore.ServerTimestamp,
		"expire_at":  time.Now().Add(sessionTTL),
	})
	if err != nil {
		return fmt.Errorf("save session: %w", err)
	}

	log.Printf("[INFO] Firestore: saved session for user %s", userKey)
	return nil
}

// LoadSession はFirestoreからセッション情報を読み取る。
// 存在しない場合はuserKey=""、jar=nilを返す。
// sessionExpired は expire_at を過ぎたかを返す。expire_at の無い古いセッションは期限なし扱い
func sessionExpired(expireAt, now time.Time) bool {
	return !expireAt.IsZero() && now.After(expireAt)
}

func LoadSession(token string) (userKey string, encryptedJar []byte, err error) {
	c := getClient()
	if c == nil {
		return "", nil, fmt.Errorf("firestore client not initialized")
	}

	ctx, cancel := context.WithTimeout(context.Background(), defaultTimeout)
	defer cancel()

	ref := c.Collection("sessions").Doc(token)
	doc, err := ref.Get(ctx)
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return "", nil, nil
		}
		return "", nil, fmt.Errorf("get session: %w", err)
	}

	data := doc.Data()
	uk, _ := data["user_key"].(string)
	jarStr, _ := data["jar"].(string)
	if uk == "" || jarStr == "" {
		return "", nil, nil
	}
	// TTL の物理削除は遅れるため、期限切れはここで無効として扱う
	if exp, ok := data["expire_at"].(time.Time); ok && sessionExpired(exp, time.Now()) {
		return "", nil, nil
	}

	jarBytes, err := base64.StdEncoding.DecodeString(jarStr)
	if err != nil {
		// 待っても直らないので、一時エラー(503)でなくセッション無しとして再ログインさせる
		log.Printf("[WARN] session jar is not valid base64, treating as no session: %v", err)
		return "", nil, nil
	}

	return uk, jarBytes, nil
}

// DeleteSession はFirestoreからセッション情報を削除する。
func DeleteSession(token string) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}

	ctx, cancel := context.WithTimeout(context.Background(), defaultTimeout)
	defer cancel()

	ref := c.Collection("sessions").Doc(token)
	_, err := ref.Delete(ctx)
	if err != nil {
		return fmt.Errorf("delete session: %w", err)
	}

	log.Printf("[INFO] Firestore: deleted session (token: %s...)", token[:8])
	return nil
}

// UpdateSessionJar は jar と updated_at だけを更新する。expire_at は延ばさず、
// ドキュメントが無ければ NotFound で失敗する(ログアウト済みのセッションを復活させない)。
func UpdateSessionJar(ctx context.Context, token string, encryptedJar []byte) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}
	_, err := c.Collection("sessions").Doc(token).Update(ctx, []firestore.Update{
		{Path: "jar", Value: base64.StdEncoding.EncodeToString(encryptedJar)},
		{Path: "updated_at", Value: firestore.ServerTimestamp},
	})
	if err != nil {
		return sessionUpdateError(err)
	}
	return nil
}

// RefreshSession は既存セッションの jar と期限を更新する。ドキュメントが無ければ ErrSessionNotFound を返し作り直さない。
func RefreshSession(token string, encryptedJar []byte) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}
	ctx, cancel := context.WithTimeout(context.Background(), defaultTimeout)
	defer cancel()

	_, err := c.Collection("sessions").Doc(token).Update(ctx, []firestore.Update{
		{Path: "jar", Value: base64.StdEncoding.EncodeToString(encryptedJar)},
		{Path: "updated_at", Value: firestore.ServerTimestamp},
		{Path: "expire_at", Value: time.Now().Add(sessionTTL)},
	})
	if err != nil {
		return sessionUpdateError(err)
	}
	return nil
}

// ExtendSession は期限だけを now+sessionTTL に延ばす。ドキュメントが無ければ ErrSessionNotFound を返し作り直さない。
func ExtendSession(token string) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}
	ctx, cancel := context.WithTimeout(context.Background(), defaultTimeout)
	defer cancel()

	_, err := c.Collection("sessions").Doc(token).Update(ctx, []firestore.Update{
		{Path: "expire_at", Value: time.Now().Add(sessionTTL)},
	})
	if err != nil {
		return sessionUpdateError(err)
	}
	return nil
}

// sessionUpdateError は生エラーが doc パス(token)を含むので、sentinel か code だけに落とす。
func sessionUpdateError(err error) error {
	if status.Code(err) == codes.NotFound {
		return ErrSessionNotFound
	}
	return fmt.Errorf("update session: %s", status.Code(err))
}
