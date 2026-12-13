package firestore

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"time"

	"cloud.google.com/go/firestore"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const passkeyCollection = "passkeys"

// passkeyError は生エラーが doc パス(userKey)を含むので code だけに落とす。
func passkeyError(op string, err error) error {
	return fmt.Errorf("%s passkey: %s", op, status.Code(err))
}

// ErrPasskeyExists は CreatePasskey が既に保存済みで失敗したことを表す。
var ErrPasskeyExists = errors.New("passkey already exists")

func sealedFromDoc(doc *firestore.DocumentSnapshot) ([]byte, error) {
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
	return sealedFromDoc(doc)
}

// CreatePasskey は暗号化済みパスキーを、無いときだけ保存する(あれば ErrPasskeyExists)。TTL は付けない(黙って消えると Bandai 側に孤児が残る)。
func CreatePasskey(ctx context.Context, userKey string, sealed []byte) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}
	ctx, cancel := context.WithTimeout(ctx, defaultTimeout)
	defer cancel()

	_, err := c.Collection(passkeyCollection).Doc(userKey).Create(ctx, map[string]interface{}{
		"cred":       base64.StdEncoding.EncodeToString(sealed),
		"created_at": time.Now(),
	})
	if status.Code(err) == codes.AlreadyExists {
		return ErrPasskeyExists
	}
	if err != nil {
		return passkeyError("create", err)
	}
	return nil
}

// DeletePasskeyIf は保存値が match を満たすときだけ削除する(トランザクション)。無い・満たさないときは何もせず nil。
func DeletePasskeyIf(ctx context.Context, userKey string, match func(sealed []byte) bool) error {
	c := getClient()
	if c == nil {
		return fmt.Errorf("firestore client not initialized")
	}
	ctx, cancel := context.WithTimeout(ctx, defaultTimeout)
	defer cancel()

	ref := c.Collection(passkeyCollection).Doc(userKey)
	err := c.RunTransaction(ctx, func(_ context.Context, tx *firestore.Transaction) error {
		doc, err := tx.Get(ref)
		if status.Code(err) == codes.NotFound {
			return nil
		}
		if err != nil {
			return err
		}
		sealed, err := sealedFromDoc(doc)
		if err != nil || !match(sealed) {
			return nil //nolint:nilerr // 読めない値は呼び出し側の match が判断できないので消さない
		}
		return tx.Delete(ref)
	})
	if err != nil {
		return passkeyError("delete", err)
	}
	return nil
}
