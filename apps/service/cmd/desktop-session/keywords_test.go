package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestKeywordResponseFitsReadLimit(t *testing.T) {
	type item struct {
		Text     string `json:"text"`
		Platform string `json:"platform"`
	}
	words := make([]item, 5000)
	for index := range words {
		words[index] = item{strings.Repeat("&", 40), "kuaishou"}
	}
	encoded, err := json.Marshal(fields{"search": words, "stop": []item{}, "forbidden": []item{}, "digest": strings.Repeat("a", 64)})
	if err != nil || len(encoded) >= maxHTTPResponse {
		t.Fatalf("keyword response: %d bytes, limit %d: %v", len(encoded), maxHTTPResponse, err)
	}
	t.Logf("maximum-size response: %d bytes (limit %d)", len(encoded), maxHTTPResponse)
	encoded, err = json.Marshal(fields{"search": []item{}, "stop": []item{{"<a>&\u2028B", ""}}, "forbidden": []item{}})
	if err != nil || fmt.Sprintf("%x", sha256.Sum256(encoded)) != "a59f38792a391ecec78eb7a243f226f04bba3443cb30a4bfe587002ac64e9854" {
		t.Fatal("keyword digest fixture differs from Go JSON")
	}
}
