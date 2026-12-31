package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/yuki9431/catalyzer/internal/model"
	"github.com/yuki9431/catalyzer/internal/pipeline"
)

func TestHandleResult_ClassRecord(t *testing.T) {
	tests := []struct {
		name string
		rec  *model.ClassRecord // nil なら class_record キーを省略
	}{
		{"取得成功", &model.ClassRecord{Total: model.WinRecord{Label: "クラスマッチG", Matches: 1234, Wins: 700, WinRate: 56.7}}},
		{"取得失敗", nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			j := pipeline.NewJob()
			j.Status = model.StatusDone
			j.Report = "[]"
			j.ClassRecord = tt.rec

			rec := httptest.NewRecorder()
			handleResult(rec, httptest.NewRequest(http.MethodGet, "/result/"+j.ID, nil), j.ID)
			if rec.Code != http.StatusOK {
				t.Fatalf("expected 200, got %d", rec.Code)
			}

			var body map[string]json.RawMessage
			if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
				t.Fatalf("failed to decode response body: %v", err)
			}
			raw, ok := body["class_record"]
			if tt.rec == nil {
				if ok {
					t.Errorf("class_record should be omitted, got %s", raw)
				}
				return
			}
			var got model.ClassRecord
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatalf("failed to decode class_record: %v", err)
			}
			if got.Total.Matches != tt.rec.Total.Matches {
				t.Errorf("class_record.total.matches = %d, want %d", got.Total.Matches, tt.rec.Total.Matches)
			}
		})
	}
}

func TestPreliminaryRequiresLogin(t *testing.T) {
	for _, loggedIn := range []bool{false, true} {
		j := pipeline.NewJob()
		j.Status = model.StatusScraping
		j.PreliminaryReport = "[]"
		j.PreliminaryVersion = 1
		j.LoggedIn = loggedIn

		rec := httptest.NewRecorder()
		handleResult(rec, httptest.NewRequest(http.MethodGet, "/result/"+j.ID, nil), j.ID)
		wantCode := http.StatusAccepted
		if loggedIn {
			wantCode = http.StatusOK
		}
		if rec.Code != wantCode {
			t.Errorf("loggedIn=%v: /result code = %d, want %d", loggedIn, rec.Code, wantCode)
		}

		_, has := statusResponse(j.Snapshot())["has_preliminary_report"]
		if has != loggedIn {
			t.Errorf("loggedIn=%v: /status has_preliminary_report = %v", loggedIn, has)
		}
	}
}

func TestHandleStatus_DropsPrevSessionCookie(t *testing.T) {
	tests := []struct {
		name     string
		loggedIn bool
		status   model.JobStatus
		prev     string // 分析を始めたときの Cookie
		cookie   string // 今の Cookie
		want     bool
	}{
		{"ログインできたら前の人の Cookie を消す", true, model.StatusScraping, "old", "old", true},
		{"ログイン後に失敗しても消す", true, model.StatusError, "old", "old", true},
		{"ログイン前は消さない", false, model.StatusPending, "old", "old", false},
		{"ログインに失敗したら消さない", false, model.StatusError, "old", "old", false},
		{"別のタブが付けた新しい Cookie は消さない", true, model.StatusScraping, "old", "new", false},
		{"セッションでの再分析は消さない", true, model.StatusScraping, "", "own", false},
		{"Cookie が無ければ何もしない", true, model.StatusDone, "", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			j := pipeline.NewJob()
			j.Status, j.LoggedIn, j.PrevSessionToken = tt.status, tt.loggedIn, tt.prev
			req := httptest.NewRequest(http.MethodGet, "/status/"+j.ID, nil)
			if tt.cookie != "" {
				req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: tt.cookie})
			}
			rec := httptest.NewRecorder()
			handleStatus(rec, req, j.ID)
			got := rec.Result().Cookies()
			if dropped := len(got) == 1 && got[0].Name == sessionCookieName && got[0].MaxAge < 0; dropped != tt.want || len(got) > 1 {
				t.Errorf("Set-Cookie = %v, want dropped=%v", got, tt.want)
			}
		})
	}
}

func TestHandleResult_IssuesSessionCookie(t *testing.T) {
	j := pipeline.NewJob()
	j.Status, j.Report, j.Remember, j.SessionToken = model.StatusDone, "[]", true, "new"
	rec := httptest.NewRecorder()
	handleResult(rec, httptest.NewRequest(http.MethodGet, "/result/"+j.ID, nil), j.ID)
	if got := rec.Result().Cookies(); len(got) != 1 || got[0].Value != "new" || got[0].MaxAge != sessionMaxAge {
		t.Errorf("Set-Cookie = %v", got)
	}
}

// サーバーの再起動でジョブが消えたとき、日本語で知らせ、失効(フロントは「セッション」で判定)と取り違えない(#875)
func TestLostJobMessage(t *testing.T) {
	for name, handle := range map[string]func(http.ResponseWriter, *http.Request, string){"status": handleStatus, "result": handleResult} {
		rec := httptest.NewRecorder()
		handle(rec, httptest.NewRequest(http.MethodGet, "/"+name+"/lost", nil), "lost")
		var body map[string]string
		if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if rec.Code != http.StatusNotFound || !strings.Contains(body["error"], "分析が中断しました") || strings.Contains(body["error"], "セッション") {
			t.Errorf("%s: code=%d error=%q", name, rec.Code, body["error"])
		}
		if len(rec.Result().Cookies()) != 0 {
			t.Errorf("%s: Cookie を変えた: %v", name, rec.Result().Cookies())
		}
	}
}
