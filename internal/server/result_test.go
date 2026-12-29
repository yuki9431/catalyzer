package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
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

func TestHandleResult_SessionCookie(t *testing.T) {
	tests := []struct {
		name       string
		remember   bool
		status     model.JobStatus
		cookie     string // 前の人が残したセッション
		wantValue  string
		wantMaxAge int // 0 なら Set-Cookie なし
	}{
		{"保持しないログインは前の人の Cookie を消す", false, model.StatusDone, "old", "", -1},
		{"Cookie が無ければ何も付けない", false, model.StatusDone, "", "", 0},
		{"保持するログインは新しい Cookie に替える", true, model.StatusDone, "old", "new", sessionMaxAge},
		{"完了前は触らない", false, model.StatusScraping, "old", "", 0},
		{"失敗したジョブでは触らない", false, model.StatusError, "old", "", 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			j := pipeline.NewJob()
			j.Status = tt.status
			j.Report = "[]"
			j.Remember = tt.remember
			if tt.remember {
				j.SessionToken = "new"
			}
			req := httptest.NewRequest(http.MethodGet, "/result/"+j.ID, nil)
			if tt.cookie != "" {
				req.AddCookie(&http.Cookie{Name: sessionCookieName, Value: tt.cookie})
			}
			rec := httptest.NewRecorder()
			handleResult(rec, req, j.ID)

			got := rec.Result().Cookies()
			if tt.wantMaxAge == 0 {
				if len(got) != 0 {
					t.Fatalf("Set-Cookie = %v, want none", got)
				}
				return
			}
			if len(got) != 1 || got[0].Name != sessionCookieName || got[0].Value != tt.wantValue || got[0].MaxAge != tt.wantMaxAge {
				t.Errorf("Set-Cookie = %v, want value=%q maxAge=%d", got, tt.wantValue, tt.wantMaxAge)
			}
		})
	}
}
