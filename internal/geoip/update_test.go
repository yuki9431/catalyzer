package geoip

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
	n4, n6, err := Update(http.DefaultClient, s4, s6, "JP", p4, p6)
	if err != nil || n4 != 1 || n6 != 1 {
		t.Fatalf("Update = %d, %d, %v, want 1, 1, nil", n4, n6, err)
	}
	for p, want := range map[string]string{p4: "1.0.16.0,1.0.17.255,JP\n", p6: "2001:db8::,2001:db8::ff,JP\n"} {
		if got, _ := os.ReadFile(p); string(got) != want {
			t.Errorf("%s = %q, want %q", p, got, want)
		}
	}
	if _, err := Load([]string{p4}, []string{p6}); err != nil {
		t.Errorf("出力を許可リストとして読めない: %v", err)
	}
	if _, _, err := Update(http.DefaultClient, s4, s6, "JP", p4, p6); err != nil {
		t.Errorf("同じ内容での再実行: %v", err)
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(left) != 0 {
		t.Errorf("一時ファイルが残っている: %v", left)
	}
}

// どの失敗でも、既存の2ファイルはどちらも変わらない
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
		{name: "大きく減る(v4)", want: "変化が大きすぎる(-20", edit: func(map[string]string) {}, old4: "1.0.16.0,1.0.18.127,JP\n"},
		{name: "大きく増える(v4)", want: "変化が大きすぎる(+100", edit: func(map[string]string) {}, old4: "1.0.16.0,1.0.16.255,JP\n"},
		{name: "大きく増える(v6)", want: "変化が大きすぎる", edit: func(map[string]string) {}, old6: "2001:db8::,2001:db8::7f,JP\n"},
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
