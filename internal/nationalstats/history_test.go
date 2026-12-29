package nationalstats

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yuki9431/catalyzer/internal/model"
)

func appendDay(t *testing.T, path, date string, stats ...model.MSNationalStat) {
	t.Helper()
	if err := AppendHistory(path, date, stats); err != nil {
		t.Fatalf("AppendHistory(%s): %v", date, err)
	}
}

func dates(t *testing.T, path string) string {
	t.Helper()
	days, err := loadDays(path)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, d := range days {
		out = append(out, d.Date)
	}
	return strings.Join(out, " ")
}

func TestAppendHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "h.jsonl")
	zaku := func(w float64) model.MSNationalStat {
		return model.MSNationalStat{Name: "ザク&改", WinRate: w, UsageRate: 1.5}
	}
	appendDay(t, path, "2026-10-01", zaku(50))
	appendDay(t, path, "2026-10-02", zaku(50)) // 直前と同じ内容は足さない
	if got := dates(t, path); got != "2026-10-01" {
		t.Errorf("同じ内容: %q", got)
	}
	appendDay(t, path, "2026-10-03", zaku(51))
	appendDay(t, path, "2026-10-03", zaku(52)) // 同じ日は置き換える
	if got := dates(t, path); got != "2026-10-01 2026-10-03" {
		t.Errorf("同じ日: %q", got)
	}
	raw, _ := os.ReadFile(path)
	if want := `{"date":"2026-10-03","stats":{"ザク&改":[52,1.5]}}` + "\n"; !strings.HasSuffix(string(raw), want) {
		t.Errorf("最後の行 = %q", raw)
	}
}

func TestAppendHistory_KeepsBrokenFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "h.jsonl")
	if err := os.WriteFile(path, []byte("{broken\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := AppendHistory(path, "2026-10-01", nil); err == nil {
		t.Error("読めない履歴はエラーにするはず")
	}
	if raw, _ := os.ReadFile(path); string(raw) != "{broken\n" {
		t.Errorf("読めない履歴を書き換えた: %q", raw)
	}
}

func TestLoadWeeklyHistory(t *testing.T) {
	path := filepath.Join(t.TempDir(), "h.jsonl")
	day := func(date string, a, b float64) {
		appendDay(t, path, date, model.MSNationalStat{Name: "A", WinRate: a}, model.MSNationalStat{Name: "B", WinRate: b})
	}
	day("2026-10-04", 40, 60)
	day("2026-10-05", 41, 61)                                                       // 月曜の早朝。前の週の最終値
	appendDay(t, path, "2026-10-06", model.MSNationalStat{Name: "A", WinRate: 100}) // 週の始めで機体が揃わない
	day("2026-10-07", 45, 65)
	day("2026-10-11", 48, 0)                                                        // 勝率0は値なし
	appendDay(t, path, "2026-10-12", model.MSNationalStat{Name: "A", WinRate: 100}) // リセット後に取れた月曜。前の週の値にしない
	h, err := LoadWeeklyHistory(path)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.Marshal(h)
	want := `{"weeks":["2026-09-28","2026-10-05"],"win_rate":{"A":[41,48],"B":[61,null]}}`
	if string(got) != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
}

func TestLoadWeeklyHistory_RealFile(t *testing.T) {
	path := "../../data/national_ms_history.jsonl"
	days, err := loadDays(path)
	if err != nil {
		t.Fatal(err)
	}
	for i := 1; i < len(days); i++ {
		if days[i-1].Date >= days[i].Date {
			t.Errorf("日付が昇順でない: %s の次が %s", days[i-1].Date, days[i].Date)
		}
	}
	h, err := LoadWeeklyHistory(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(h.Weeks) < 10 || len(h.WinRate) < 100 {
		t.Errorf("weeks=%d 機体=%d", len(h.Weeks), len(h.WinRate))
	}
	// 1機体の外れ値で日々の自動更新を止めないよう、割合で見る
	for i, week := range h.Weeks {
		outliers := 0
		for _, rates := range h.WinRate {
			if r := rates[i]; r != nil && (*r < 30 || *r > 70) {
				outliers++
			}
		}
		if outliers*20 > len(h.WinRate) {
			t.Errorf("%s の週は %d 機体の勝率が30〜70の外。試合の少ない日の値が混ざっている", week, outliers)
		}
	}
}
