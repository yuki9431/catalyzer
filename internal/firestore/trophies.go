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

const (
	trophiesCollection = "trophies"
	kindsCollection    = "kinds"
)

// ErrTrophyLimit は1種類で持てる件数の上限に達したことを示す。
var ErrTrophyLimit = errors.New("trophy limit reached")

// trophyKindDoc は trophies/{userKey}/kinds/{goal_key} の1ドキュメント。周回で件数が増えるので、種類ごとにまとめて読み書きを減らす。
type trophyKindDoc struct {
	Items []trophyItem `firestore:"items"`
}

type trophyItem struct {
	Title     string `firestore:"title"`
	MS        string `firestore:"ms"`
	Since     string `firestore:"since"`
	Completed string `firestore:"completed"`
	Achieved  int    `firestore:"achieved"`
}

func trophyKinds(userKey string) (*firestore.CollectionRef, *firestore.Client, error) {
	c := getClient()
	if c == nil {
		return nil, nil, fmt.Errorf("firestore client not initialized")
	}
	return c.Collection(trophiesCollection).Doc(userKey).Collection(kindsCollection), c, nil
}

// ListTrophies はユーザーのトロフィーを返す。並びは決めない。
func ListTrophies(ctx context.Context, userKey string) ([]model.Trophy, error) {
	kinds, _, err := trophyKinds(userKey)
	if err != nil {
		return nil, err
	}
	snaps, err := kinds.Documents(ctx).GetAll()
	if err != nil {
		return nil, fmt.Errorf("get trophies: %w", err)
	}
	out := []model.Trophy{}
	for _, s := range snaps {
		var d trophyKindDoc
		if err := s.DataTo(&d); err != nil {
			return nil, fmt.Errorf("parse trophies %s/%s: %w", userKey, s.Ref.ID, err)
		}
		for _, it := range d.Items {
			out = append(out, model.Trophy{Title: it.Title, GoalKey: s.Ref.ID, MS: it.MS, Since: it.Since, Completed: it.Completed, Achieved: it.Achieved})
		}
	}
	return out, nil
}

// withTrophy は items に t を足したものを返す。同じ挑戦の同じ周が既にあれば足さず changed は false(端末からの送り直しで増やさない)。
func withTrophy(items []trophyItem, t model.Trophy, maxCount int) (next []trophyItem, changed bool, err error) {
	for _, it := range items {
		if it.Since == t.Since && it.MS == t.MS && it.Title == t.Title {
			return items, false, nil
		}
	}
	if len(items) >= maxCount {
		return items, false, ErrTrophyLimit
	}
	return append(items, trophyItem{Title: t.Title, MS: t.MS, Since: t.Since, Completed: t.Completed, Achieved: t.Achieved}), true, nil
}

// AddTrophy はトロフィーを足す。同じ周のものが既にあれば何もしない。
func AddTrophy(ctx context.Context, userKey string, t model.Trophy, maxPerKind int) error {
	kinds, c, err := trophyKinds(userKey)
	if err != nil {
		return err
	}
	ref := kinds.Doc(t.GoalKey)
	return c.RunTransaction(ctx, func(ctx context.Context, tx *firestore.Transaction) error {
		var d trophyKindDoc
		snap, err := tx.Get(ref)
		if err != nil && status.Code(err) != codes.NotFound {
			return fmt.Errorf("get trophies: %w", err)
		}
		if err == nil {
			if err := snap.DataTo(&d); err != nil {
				return fmt.Errorf("parse trophies: %w", err)
			}
		}
		items, changed, err := withTrophy(d.Items, t, maxPerKind)
		if err != nil || !changed {
			return err
		}
		return tx.Set(ref, trophyKindDoc{Items: items})
	})
}
