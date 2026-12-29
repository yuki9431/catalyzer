package nationalstats

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"math"
	"os"
	"slices"
	"time"

	"github.com/yuki9431/catalyzer/internal/model"
)

// historyDay は履歴ファイル(1行1日の JSONL)の1行。Stats は機体名→[勝率, 使用率]
type historyDay struct {
	Date  string                `json:"date"`
	Stats map[string][2]float64 `json:"stats"`
}

// History は週ごとの全国平均勝率。Weeks は月曜の日付の昇順で、WinRate の各配列と添字が揃う。値の無い週は null
type History struct {
	Weeks   []string              `json:"weeks"`
	WinRate map[string][]*float64 `json:"win_rate"`
}

func loadDays(path string) (_ []historyDay, err error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, f.Close()) }()
	var days []historyDay
	sc := bufio.NewScanner(f)
	sc.Buffer(nil, 1<<20) // 1行に全機体が入るので、既定の64KBでは余裕が無い
	for sc.Scan() {
		if len(bytes.TrimSpace(sc.Bytes())) == 0 {
			continue
		}
		var d historyDay
		if err := json.Unmarshal(sc.Bytes(), &d); err != nil {
			return nil, fmt.Errorf("%s の %d 件目: %w", path, len(days)+1, err)
		}
		days = append(days, d)
	}
	return days, sc.Err()
}

// AppendHistory は date(YYYY-MM-DD)の統計を履歴の末尾に足す。同じ日の行は置き換え、直前と同じ内容なら足さない。
func AppendHistory(path, date string, stats []model.MSNationalStat) error {
	days, err := loadDays(path)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err // 読めない履歴を上書きして消さない
	}
	today := historyDay{Date: date, Stats: map[string][2]float64{}}
	for _, s := range stats {
		today.Stats[s.Name] = [2]float64{s.WinRate, s.UsageRate}
	}
	if n := len(days); n > 0 && days[n-1].Date == date {
		days = days[:n-1]
	}
	if n := len(days); n == 0 || !maps.Equal(days[n-1].Stats, today.Stats) {
		days = append(days, today)
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	for _, d := range days {
		if err := enc.Encode(d); err != nil {
			return err
		}
	}
	return os.WriteFile(path, buf.Bytes(), 0o644)
}

// LoadWeeklyHistory は履歴を読み、日々の値の振れをならすため週ごとの平均勝率にして返す。
func LoadWeeklyHistory(path string) (History, error) {
	days, err := loadDays(path)
	if err != nil {
		return History{}, err
	}
	sums := map[string]map[string][]float64{} // 週→機体名→勝率
	for _, d := range days {
		t, err := time.Parse(time.DateOnly, d.Date)
		if err != nil {
			return History{}, err
		}
		week := t.AddDate(0, 0, -(int(t.Weekday())+6)%7).Format(time.DateOnly)
		if sums[week] == nil {
			sums[week] = map[string][]float64{}
		}
		for name, v := range d.Stats {
			if v[0] > 0 { // 勝率0は抽出失敗
				sums[week][name] = append(sums[week][name], v[0])
			}
		}
	}
	h := History{Weeks: slices.Sorted(maps.Keys(sums)), WinRate: map[string][]*float64{}}
	for i, week := range h.Weeks {
		for name, rates := range sums[week] {
			if h.WinRate[name] == nil {
				h.WinRate[name] = make([]*float64, len(h.Weeks))
			}
			var total float64
			for _, r := range rates {
				total += r
			}
			avg := math.Round(total/float64(len(rates))*10) / 10
			h.WinRate[name][i] = &avg
		}
	}
	return h, nil
}
