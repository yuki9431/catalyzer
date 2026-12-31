package firestore

import (
	"errors"
	"testing"

	"github.com/yuki9431/catalyzer/internal/model"
)

func TestWithTrophy(t *testing.T) {
	lap := func(since, ms string) model.Trophy {
		return model.Trophy{Title: "1機目で覚醒する", GoalKey: "burst", MS: ms, Since: since, Completed: "2026-10-09 20:00", Achieved: 8}
	}
	var items []trophyItem
	for _, c := range []struct {
		name    string
		in      model.Trophy
		changed bool
		count   int
	}{
		{"最初の周", lap("2026-10-01 20:00", ""), true, 1},
		{"同じ周の送り直し", lap("2026-10-01 20:00", ""), false, 1},
		{"次の周", lap("2026-10-02 20:00", ""), true, 2},
		{"別の機体の挑戦", lap("2026-10-01 20:00", "ザク"), true, 3},
	} {
		next, changed, err := withTrophy(items, c.in, 3)
		if err != nil || changed != c.changed || len(next) != c.count {
			t.Fatalf("%s: changed=%v 件数=%d err=%v", c.name, changed, len(next), err)
		}
		items = next
	}
	if _, _, err := withTrophy(items, lap("2026-10-03 20:00", ""), 3); !errors.Is(err, ErrTrophyLimit) {
		t.Errorf("上限を超えた err = %v", err)
	}
	if _, changed, err := withTrophy(items, lap("2026-10-02 20:00", ""), 3); err != nil || changed {
		t.Errorf("上限でも送り直しは成功のはず: changed=%v err=%v", changed, err)
	}
}
