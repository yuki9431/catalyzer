package geoip

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	testV4 = "1.0.0.0,1.0.0.255,AU\n1.0.16.0,1.0.16.255,JP\n1.0.17.0,1.0.17.255,JP\n1.0.18.0,1.0.18.255,KR\n"
	testV6 = "2001:db8::,2001:db8::ff,JP\n2001:db9::,2001:db9::ff,US\n"
)

func checksum(body string) string {
	h := sha256.Sum256([]byte(body))
	return hex.EncodeToString(h[:]) + "  file.csv\n"
}

func testSources(t *testing.T, bodies map[string]string) (v4, v6 Source) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, ok := bodies[r.URL.Path]
		if !ok {
			http.NotFound(w, r)
			return
		}
		if m, ok := bodies["modified"]; ok {
			w.Header().Set("Last-Modified", m)
		} else {
			w.Header().Set("Last-Modified", time.Now().UTC().Format(http.TimeFormat))
		}
		_, _ = w.Write([]byte(b))
	}))
	t.Cleanup(srv.Close)
	return Source{srv.URL + "/v4", srv.URL + "/v4.sha"}, Source{srv.URL + "/v6", srv.URL + "/v6.sha"}
}

func okBodies() map[string]string {
	return map[string]string{"/v4": testV4, "/v4.sha": checksum(testV4), "/v6": testV6, "/v6.sha": checksum(testV6)}
}

func TestUpdate(t *testing.T) {
	s4, s6 := testSources(t, okBodies())
	dir := t.TempDir()
	p4, p6 := filepath.Join(dir, "v4.csv"), filepath.Join(dir, "v6.csv")
	c4, c6, err := Update(http.DefaultClient, s4, s6, "JP", p4, p6)
	if err != nil || c4.Ranges != 1 || c6.Ranges != 1 {
		t.Fatalf("Update = %v, %v, %v, want 1件ずつ", c4, c6, err)
	}
	for p, want := range map[string]string{p4: "1.0.16.0,1.0.17.255,JP\n", p6: "2001:db8::,2001:db8::ff,JP\n"} {
		if got, _ := os.ReadFile(p); string(got) != want {
			t.Errorf("%s = %q, want %q", p, got, want)
		}
	}
	if _, err := Load([]string{p4}, []string{p6}); err != nil {
		t.Errorf("出力を許可リストとして読めない: %v", err)
	}
	if c4, c6, err := Update(http.DefaultClient, s4, s6, "JP", p4, p6); err != nil || c4 != (Change{Ranges: 1}) || c6 != (Change{Ranges: 1}) {
		t.Errorf("同じ内容での再実行は変化なし: %v, %v, %v", c4, c6, err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(left) != 0 {
		t.Errorf("一時ファイルが残っている: %v", left)
	}
}

// 取得・検証のどの失敗でも、既存の2ファイルはどちらも変わらない
func TestUpdate_ErrorsKeepFiles(t *testing.T) {
	tests := []struct {
		name, want string
		edit       func(b map[string]string)
		old4, old6 string
	}{
		{name: "IPv6 だけ取得できない", want: "/v6", edit: func(b map[string]string) { delete(b, "/v6") }},
		{name: "チェックサム不一致", want: "一致しない", edit: func(b map[string]string) { b["/v6"] += "\n" }},
		{name: "チェックサムが空", want: "空", edit: func(b map[string]string) { b["/v4.sha"] = "\n" }},
		{name: "不正行", want: "解釈できない", edit: func(b map[string]string) { b["/v4"] += "x,y,US\n"; b["/v4.sha"] = checksum(b["/v4"]) }},
		{name: "JP が0件", want: "0件", edit: func(b map[string]string) {
			b["/v6"] = "2001:db9::,2001:db9::ff,US\n"
			b["/v6.sha"] = checksum(b["/v6"])
		}},
		{name: "ファミリの混在", want: "解釈できない", edit: func(b map[string]string) {
			b["/v4"] += "2001:db8::,2001:db8::1,US\n"
			b["/v4.sha"] = checksum(b["/v4"])
		}},
		{name: "範囲の逆転", want: "解釈できない", edit: func(b map[string]string) { b["/v4"] += "1.0.30.9,1.0.30.1,US\n"; b["/v4.sha"] = checksum(b["/v4"]) }},
		{name: "配布が古い", want: "止まっている", edit: func(b map[string]string) {
			b["modified"] = time.Now().Add(-maxAge - time.Hour).UTC().Format(http.TimeFormat)
		}},
		{name: "更新日時が無い", want: "更新日時を読めない", edit: func(b map[string]string) { b["modified"] = "" }},
		{name: "大きく減る(v4)", want: "IPv4: 変化が大きすぎる", edit: func(map[string]string) {}, old4: "1.0.16.0,1.0.18.127,JP\n"},
		{name: "大きく増える(v4)", want: "追加 100.00%", edit: func(map[string]string) {}, old4: "1.0.16.0,1.0.16.255,JP\n"},
		{name: "大きく減る(v6)", want: "IPv6: 変化が大きすぎる", edit: func(map[string]string) {}, old6: "2001:db8::,2001:db8::1ff,JP\n"},
		{name: "大きく増える(v6)", want: "IPv6: 変化が大きすぎる", edit: func(map[string]string) {}, old6: "2001:db8::,2001:db8::7f,JP\n"},
		{name: "合計は同じで中身が別", want: "追加 100.00%・削除 100.00%", edit: func(map[string]string) {}, old4: "9.0.0.0,9.0.1.255,JP\n"},
		{name: "小さいレンジが丸ごと消える", want: "消えたレンジ 50.00%", edit: func(map[string]string) {}, old6: "2001:db8::,2001:db8::ff,JP\n2001:dba::,2001:dba::,JP\n"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			bodies := okBodies()
			tt.edit(bodies)
			s4, s6 := testSources(t, bodies)
			old4, old6 := tt.old4, tt.old6
			if old4 == "" {
				old4 = "1.0.16.0,1.0.17.250,JP\n"
			}
			if old6 == "" {
				old6 = "2001:db8::,2001:db8::f8,JP\n"
			}
			dir := t.TempDir()
			p4, p6 := filepath.Join(dir, "v4.csv"), filepath.Join(dir, "v6.csv")
			for p, body := range map[string]string{p4: old4, p6: old6} {
				if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			_, _, err := Update(http.DefaultClient, s4, s6, "JP", p4, p6)
			if err == nil || !strings.Contains(err.Error(), tt.want) {
				t.Errorf("err = %v, want %q を含む", err, tt.want)
			}
			for p, body := range map[string]string{p4: old4, p6: old6} {
				if got, _ := os.ReadFile(p); string(got) != body {
					t.Errorf("%s が変わった: %q", p, got)
				}
			}
		})
	}
}

func TestUpdate_SamePath(t *testing.T) {
	s4, s6 := testSources(t, okBodies())
	p := filepath.Join(t.TempDir(), "v.csv")
	if _, _, err := Update(http.DefaultClient, s4, s6, "JP", p, p); err == nil {
		t.Error("出力先が同じならエラーにする")
	}
}

func TestCompare(t *testing.T) {
	rs := func(pairs ...string) []ipRange {
		var out []ipRange
		for i := 0; i < len(pairs); i += 2 {
			out = append(out, ipRange{netip.MustParseAddr("10.0.0." + pairs[i]), netip.MustParseAddr("10.0.0." + pairs[i+1])})
		}
		return out
	}
	tests := []struct {
		name          string
		before, after []ipRange
		want          Change
	}{
		{"1つが2つに分かれる", rs("0", "9"), rs("0", "3", "6", "9"), Change{Ranges: 2, Removed: 0.2}},
		{"2つが1つにまとまる", rs("0", "3", "6", "9"), rs("0", "9"), Change{Ranges: 1, Added: 0.25}},
		{"途中の1つだけ消える", rs("0", "3", "10", "11", "20", "23"), rs("0", "3", "20", "23"), Change{Ranges: 2, Removed: 0.2, RangesGone: 1.0 / 3}},
		{"途中に1つ増える", rs("0", "3", "20", "23"), rs("0", "3", "10", "11", "20", "23"), Change{Ranges: 3, Added: 0.25, RangesNew: 1.0 / 3}},
		{"端が重なってずれる", rs("0", "9", "20", "29"), rs("5", "14", "25", "34"), Change{Ranges: 2, Added: 0.5, Removed: 0.5}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := compare(tt.before, tt.after); got != tt.want {
				t.Errorf("compare = %+v, want %+v", got, tt.want)
			}
		})
	}
}
