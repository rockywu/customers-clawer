package service

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAPIAnalysisSource(t *testing.T) {
	in := LeadInput{ReplyLimit: 2, Comments: []Comment{
		{ID: "long-id-001", Candidate: 1}, {ID: "002", Candidate: 1}, {ID: "003", Candidate: 2},
	}}
	a := rankedComment{Index: 1, Score: 2, Reason: "咨询"}
	b := rankedComment{Index: 3, Score: 3, Reason: "询价"}
	result, err := in.analysis([]rankedComment{a, b})
	if err != nil || result.Plan.Selections[0].CommentID != "003" || result.IntentScores.ByCommentID["long-id-001"] != 2 {
		t.Fatal("source mapping or score order", err)
	}
	for _, rows := range [][]rankedComment{
		nil, {a, {Index: 2, Score: 1, Reason: "同一人"}}, {{Index: 4, Score: 1, Reason: "未知"}},
		{{Index: 1, Score: 4, Reason: "越界"}}, {a, b, a},
	} {
		if _, err := in.analysis(rows); err == nil {
			t.Fatal("accepted invalid selection")
		}
	}
}

func TestAPIReplyContent(t *testing.T) {
	in := ReplyInput{Channel: "private_message", Comment: Comment{ID: "c1"}}
	for _, v := range []string{"请问面积多大？", `{"text":"请问面积多大？"}`, "\x60\x60\x60json\n{\"text\":\"请问面积多大？\"}\n\x60\x60\x60"} {
		out, err := in.draft(v)
		if err != nil || out.Text != "请问面积多大？" || out.CommentID != "c1" || out.Channel != in.Channel {
			t.Fatal("invalid draft", err)
		}
	}
	for _, v := range []string{"", `{"text":""}`, `{"text":"hi","id":"2"}`, strings.Repeat("长", 501)} {
		if _, err := in.draft(v); err == nil {
			t.Fatal("accepted invalid draft")
		}
	}
}

func TestAPIRejectBeforeProvider(t *testing.T) {
	token := strings.Repeat("a", 32)
	handler := NewHandler(nil, token)
	for _, tc := range []struct {
		path, body, auth string
		status           int
	}{
		{"/api/analyze", `{}`, "", 401},
		{"/api/reply", `{}`, "wrong", 401},
		{"/api/analyze", `{"requestId":"a","persona":{"business":"家装"},"comments":[{"id":"1","text":"a","candidate":1},{"id":"1","text":"b","candidate":2}]}`, token, 400},
		{"/api/reply", `{"requestId":"r","persona":{"business":"家装"},"comment":{"id":"1","text":"?"},"channel":"other"}`, token, 400},
		{"/api/reply", `{"requestId":"r","extra":1}`, token, 400},
		{"/api/analyze", strings.Repeat("x", 129<<10), token, 413},
	} {
		req := httptest.NewRequest(http.MethodPost, tc.path, strings.NewReader(tc.body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+tc.auth)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != tc.status {
			t.Errorf("got %d, want %d", w.Code, tc.status)
		}
	}
}

func TestAPIReplayAndConflict(t *testing.T) {
	// Seed a completed receipt. A cache miss would invoke the unconfigured provider.
	payload := struct {
		ReplyInput
		Model string `json:"model"`
	}{ReplyInput{RequestID: "same", Channel: "comment_reply", Persona: map[string]any{"business": "家装"}, Comment: Comment{ID: "c1", Text: "询价"}}, MiniMaxM4}
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatal(err)
	}
	row := &receipt{status: 200, digest: sha256.Sum256(body), expires: time.Now().Add(time.Minute), response: []byte(`{"text":"报价"}`)}
	api := server{token: "test", receipts: map[string]*receipt{"/api/reply/same": row}}
	post := func(data []byte) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/reply", bytes.NewReader(data))
		r.Header.Set("Authorization", "Bearer test")
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		api.handle(w, r)
		return w
	}
	if w := post(body); w.Code != 200 || w.Header().Get("X-Idempotent-Replay") != "true" || !bytes.Equal(w.Body.Bytes(), row.response) {
		t.Fatal("lost completed response")
	}
	if w := post(bytes.ReplaceAll(body, []byte("询价"), []byte("地址"))); w.Code != 409 || !strings.Contains(w.Body.String(), "request_id_conflict") {
		t.Fatal("same ID reused with changed input")
	}
	row.status = 0
	if w := post(body); w.Code != 409 || !strings.Contains(w.Body.String(), "in_progress") {
		t.Fatal("duplicate in-flight request")
	}
}

func TestAIReceiptIsReadOnly(t *testing.T) {
	const digest = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	row := &receipt{expires: time.Now().Add(time.Minute), response: []byte(`{"term":"课程"}`)}
	for i := range row.wireDigest {
		row.wireDigest[i] = 0xaa
	}
	s := server{token: "test", receipts: map[string]*receipt{"/api/search/test": row}}
	probe := func(auth, op, hash string, status int, expected string) {
		t.Helper()
		body, _ := json.Marshal(map[string]string{"requestId": "test", "op": op, "digest": hash})
		r := httptest.NewRequest("POST", "/api/receipt", bytes.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+auth)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		s.handle(w, r)
		if w.Code != status || !strings.Contains(w.Body.String(), expected) || s.active != 0 || len(s.receipts) != 1 {
			t.Fatalf("probe %d %s", w.Code, w.Body.String())
		}
	}
	probe("bad", "search", digest, 401, "unauthorized")
	probe("test", "analyze", digest, 404, "receipt_missing")
	probe("test", "search", strings.Repeat("b", 64), 409, "request_id_conflict")
	probe("test", "search", digest, 409, "in_progress")
	row.status = 200
	probe("test", "search", digest, 200, "课程")
	row.status = 502
	row.response = []byte(`{"error":"invalid_model_output"}`)
	probe("test", "search", digest, 502, "invalid_model_output")
	row.expires = time.Now().Add(-time.Second)
	probe("test", "search", digest, 404, "receipt_missing")
}

type providerFunc func(*http.Request) (*http.Response, error)

func (f providerFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestAIReceiptAfterDispatch(t *testing.T) {
	const body = `{"requestId":"test","target":"学员","instruction":"简短"}`
	sum := sha256.Sum256([]byte(body))
	probe := `{"op":"search","requestId":"test","digest":"` + hex.EncodeToString(sum[:]) + `"}`
	for _, tc := range []struct {
		status   int
		response string
		expected int
		reason   string
		cached   bool
	}{
		{200, `{"choices":[{"finish_reason":"stop","message":{"content":"课程"}}]}`, 200, "课程", true},
		{200, `{"choices":[]}`, 502, "invalid_model_output", true},
		{200, `{"base_resp":{"status_code":1008}}`, 502, "minimax_quota", true},
		{200, `{"base_resp":{"status_code":1002}}`, 429, "minimax_rate_limited", false},
		{401, "", 502, "minimax_auth_failed", false},
		{503, "", 504, "minimax_result_unknown", true},
	} {
		count := 0
		model := NewMiniMax("test")
		model.client.Transport = providerFunc(func(r *http.Request) (*http.Response, error) {
			count++
			return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.response))}, nil
		})
		handler := NewHandler(model, "test")
		call := func(path, body string) *httptest.ResponseRecorder {
			r := httptest.NewRequest("POST", path, strings.NewReader(body))
			r.Header.Set("Authorization", "Bearer test")
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			return w
		}
		if call("/api/receipt", probe).Code != 404 || count != 0 {
			t.Fatal("lookup invoked provider")
		}
		got := call("/api/search", body)
		if got.Code != tc.expected || !strings.Contains(got.Body.String(), tc.reason) {
			t.Fatal("wrong classification", tc.reason)
		}
		replay := call("/api/receipt", probe)
		if count != 1 || (tc.cached && (replay.Code != got.Code || replay.Body.String() != got.Body.String())) || (!tc.cached && replay.Code != 404) {
			t.Fatal("unsafe replay", tc.reason)
		}
	}
}
