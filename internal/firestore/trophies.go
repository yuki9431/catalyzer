package firestore

import (
	"context"
	"errors"
	"fmt"

	"cloud.google.com/go/firestore"
	"github.com/yuki9431/catalyzer/internal/model"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const trophiesCollection = "trophies"

// ErrTrophyLimit は1人が持てる件数の上限に達したことを示す。
var ErrTrophyLimit = errors.New("trophy limit reached")

// trophyDoc は trophies/{userKey}/items/{id} の1ドキュメント。
type trophyDoc struct {
	Title     string `firestore:"title"`
	GoalKey   string `firestore:"goal_key"`
	MS        string `firestore:"ms"`
	Since     string `firestore:"since"`
	Completed string `firestore:"completed"`
	Achieved  int    `firestore:"achieved"`
}

func trophyItems(userKey string) (*firestore.CollectionRef, *firestore.Client, error) {
	c := getClient()
	if c == nil {
		return nil, nil, fmt.Errorf("firestore client not initialized")
	}
	return c.Collection(trophiesCollection).Doc(userKey).Collection(itemsCollection), c, nil
}

// ListTrophies はユーザーのトロフィーを返す。並びは決めない。
func ListTrophies(ctx context.Context, userKey string) ([]model.Trophy, error) {
	items, _, err := trophyItems(userKey)
	if err != nil {
		return nil, err
	}
	snaps, err := items.Documents(ctx).GetAll()
	if err != nil {
		return nil, fmt.Errorf("get trophies: %w", err)
	}
	out := make([]model.Trophy, 0, len(snaps))
	for _, s := range snaps {
		var d trophyDoc
		if err := s.DataTo(&d); err != nil {
			return nil, fmt.Errorf("parse trophy %s/%s: %w", userKey, s.Ref.ID, err)
		}
		out = append(out, model.Trophy(d))
	}
	return out, nil
}

// AddTrophy は id のトロフィーを足す。同じ id が既にあれば何もしない(端末からの送り直しで増やさない)。
func AddTrophy(ctx context.Context, userKey, id string, t model.Trophy, maxCount int) error {
	items, c, err := trophyItems(userKey)
	if err != nil {
		return err
	}
	ref := items.Doc(id)
	return c.RunTransaction(ctx, func(ctx context.Context, tx *firestore.Transaction) error {
		if _, err := tx.Get(ref); err == nil {
			return nil
		} else if status.Code(err) != codes.NotFound {
			return fmt.Errorf("get trophy: %w", err)
		}
		count, err := countIn(ctx, tx, items.Query)
		if err != nil {
			return err
		}
		if count >= maxCount {
			return ErrTrophyLimit
		}
		return tx.Create(ref, trophyDoc(t))
	})
}
