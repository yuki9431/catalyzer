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
	appendDay(t, path, "2026-10-04", model.MSNationalStat{Name: "A", WinRate: 40}) // 日曜。前の週
	appendDay(t, path, "2026-10-05", model.MSNationalStat{Name: "A", WinRate: 50}, model.MSNationalStat{Name: "B", WinRate: 60})
	appendDay(t, path, "2026-10-11", model.MSNationalStat{Name: "A", WinRate: 53.5}, model.MSNationalStat{Name: "B"}) // 勝率0は数えない
	h, err := LoadWeeklyHistory(path)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.Marshal(h)
	want := `{"weeks":["2026-09-28","2026-10-05"],"win_rate":{"A":[40,51.8],"B":[null,60]}}`
	if string(got) != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
}

func TestLoadWeeklyHistory_RealFile(t *testing.T) {
	h, err := LoadWeeklyHistory("../../data/national_ms_history.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	if len(h.Weeks) < 10 || len(h.WinRate) < 100 {
		t.Errorf("weeks=%d 機体=%d", len(h.Weeks), len(h.WinRate))
	}
}
