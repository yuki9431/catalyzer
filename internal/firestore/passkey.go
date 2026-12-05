package firestore

import (
	"context"
	"encoding/base64"
	"fmt"
	"time"

	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const passkeyCollection = "passkeys"

// passkeyError は生エラーが doc パス(userKey)を含むので code だけに落とす。
func passkeyError(op string, err error) error {
	return fmt.Errorf("%s passkey: %s", op, status.Code(err))
}

// LoadPasskey は userKey の暗号化済みパスキーを返す。無ければ nil, nil。
func LoadPasskey(ctx context.Context, userKey string) ([]byte, error) {
	c := getClient()
	if c == nil {
		return nil, fmt.Errorf("firestore client not initialized")
	}
	ctx, cancel := context.WithTimeout(ctx, defaultTimeout)
	defer cancel()

	doc, err := c.Collection(passkeyCollection).Doc(userKey).Get(ctx)
	if err != nil {
		if status.Code(err) == codes.NotFound {
			return nil, nil
		}
		return nil, passkeyError("get", err)
	}
	s, _ := doc.Data()["cred"].(string)
	if s == "" {
		return nil, nil
	}
	sealed, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return nil, fmt.Errorf("get passkey: 値が不正")
	}
	return sealed, nil
}

// SavePasskey は暗号化済みパスキーを保存する。TTL は付けない(黙って消えると Bandai 側に孤児が残る)。
func SavePasskey(ctx context.Context, userKey string, sealed []byte) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}
	ctx, cancel := context.WithTimeout(ctx, defaultTimeout)
	defer cancel()

	_, err := c.Collection(passkeyCollection).Doc(userKey).Set(ctx, map[string]interface{}{
		"cred":       base64.StdEncoding.EncodeToString(sealed),
		"created_at": time.Now(),
	})
	if err != nil {
		return passkeyError("save", err)
	}
	return nil
}

// DeletePasskey は userKey のパスキーを削除する。無くてもエラーにしない。
func DeletePasskey(ctx context.Context, userKey string) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}
	ctx, cancel := context.WithTimeout(ctx, defaultTimeout)
	defer cancel()

	if _, err := c.Collection(passkeyCollection).Doc(userKey).Delete(ctx); err != nil && status.Code(err) != codes.NotFound {
		return passkeyError("delete", err)
	}
	return nil
}
