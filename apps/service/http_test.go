package service

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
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
