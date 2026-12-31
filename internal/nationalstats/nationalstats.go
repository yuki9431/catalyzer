// Package nationalstats は機体ごとの全国統計（勝率・使用率）の読み書きを扱う。
// 全プレイヤー共通のデータなので、深夜バッチが取得したものをJSONで持ち回る。
package nationalstats

import (
	"encoding/json"
	"os"
	"sort"
	"time"

	"github.com/yuki9431/catalyzer/internal/model"
)

var jst = time.FixedZone("JST", 9*60*60)

// IsWeekComplete は、公式の値に1週間分がたまっている時刻かを返す。
// 公式の値は月曜の午後にリセットされる週の累計とみられ、直後は大きく振れるため、月曜の正午までだけ true(#866)。
func IsWeekComplete(now time.Time) bool {
	t := now.In(jst)
	return t.Weekday() == time.Monday && t.Hour() < 12
}

// Load は全国統計JSONを読み込む。
func Load(path string) (_ []model.MSNationalStat, err error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() {
		if cerr := f.Close(); cerr != nil && err == nil {
			err = cerr
		}
	}()

	var stats []model.MSNationalStat
	if err := json.NewDecoder(f).Decode(&stats); err != nil {
		return nil, err
	}
	return stats, nil
}

// Save は全国統計JSONを書き出す。
// コスト降順・機体名昇順に固定し、更新の差分が値だけに収まるようにする。
func Save(stats []model.MSNationalStat, path string) (err error) {
	sort.Slice(stats, func(i, j int) bool {
		if stats[i].Cost != stats[j].Cost {
			return stats[i].Cost > stats[j].Cost
		}
		return stats[i].Name < stats[j].Name
	})

	f, err := os.Create(path)
	if err != nil {
		return err
	}
	defer func() {
		if cerr := f.Close(); cerr != nil && err == nil {
			err = cerr
		}
	}()

	enc := json.NewEncoder(f)
	enc.SetIndent("", "  ")
	return enc.Encode(stats)
}
