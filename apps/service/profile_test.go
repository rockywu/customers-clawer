package service

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestProfileAPI(t *testing.T) {
	model := NewMiniMax("test")
	calls := 0
	reply := `{"industry":"装修","description":"找装修设计服务，排除买钟","missing":["action","scope","exclude"],"advice":"是否提供设计？"}`
	model.client.Transport = providerFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		payload, _ := io.ReadAll(r.Body)
		if calls == 2 && (!strings.Contains(string(payload), "排除买钟") || !strings.Contains(string(payload), "object")) {
			t.Fatal("profile not sent")
		}
		content, _ := json.Marshal(reply)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"choices":[{"finish_reason":"stop","message":{"content":` + string(content) + `}}]}`))}, nil
	})
	h := NewHandler(model, "test")
	post := func(op, body, token string, status int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/"+op, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s: %d %s", op, w.Code, w.Body.String())
		}
		return w
	}
	const body = `{"requestId":"one","target":"想找有装修意愿的人"}`
	post("profile", body, "bad", 401)
	res := post("profile", body, "test", 200)
	if !strings.Contains(res.Body.String(), `"clarity":40`) || post("profile", body, "test", 200).Header().Get("X-Idempotent-Replay") != "true" || calls != 1 {
		t.Fatal("preview or replay")
	}
	post("profile", strings.Replace(body, "装修", "学车", 1), "test", 409)
	var p struct{ Profile json.RawMessage }
	if err := json.Unmarshal(res.Body.Bytes(), &p); err != nil {
		t.Fatal(err)
	}
	req := `{"requestId":"two","version":4,"instruction":"按目标判断","persona":{"target":"装修"},"comments":[{"id":"1","candidate":1,"text":"装下来多少钱"}],"profile":` + string(p.Profile) + `}`
	post("analyze", strings.Replace(req, `"version":4`, `"version":3`, 1), "test", 400)
	post("analyze", strings.Replace(req, `"minimum":60`, `"minimum":101`, 1), "test", 400)
	reply = exampleAssessment
	if !strings.Contains(post("analyze", req, "test", 200).Body.String(), `"total":60`) || calls != 2 {
		t.Fatal("missing score")
	}
	reply = `{"industry":"装修","description":"设计","missing":["action","action"],"advice":"补充"}`
	post("profile", strings.Replace(body, "one", "three", 1), "test", 502)
	reply = `{"industry":"摄影培训","description":"找报名学员","missing":[],"advice":""}`
	ready := post("profile", strings.Replace(body, "one", "four", 1), "test", 200)
	if !strings.Contains(ready.Body.String(), `"clarity":100`) || !strings.Contains(ready.Body.String(), "五项条件") {
		t.Fatal("complete profile")
	}
	reply = strings.Replace(reply, "[]", `["scope"]`, 1)
	post("profile", strings.Replace(body, "one", "five", 1), "test", 502)
}

const exampleAssessment = `{"decisions":[{"index":1,"object":"direct","project":0,"action":30,"scenario":0,"demand":"询价","reason":"问工程费用","evidence":"多少钱"}]}`

func TestProfileThreshold(t *testing.T) {
	in := LeadInput{Profile: &Profile{Version: 1, Minimum: 60}, Comments: []Comment{{Text: "装下来多少钱"}}}
	for _, tc := range []struct{ key, value, want string }{
		{"30", "30", "yes"}, {`"action":30`, `"action":15`, "unsure"}, {"direct", "excluded", "no"}, {"direct", "invalid", ""}, {"direct", "related", "unsure"},
		{`"object":"direct","project":0`, `"object":"unrelated","project":30`, "no"},
		{"多少钱", "钟", ""}, {`"action":30,`, "", ""}, {"30", "25", ""}, {`"index":1`, `"index":2`, ""},
	} {
		out, err := in.assess(strings.Replace(exampleAssessment, tc.key, tc.value, 1))
		if tc.want == "" {
			if err == nil {
				t.Fatal(tc)
			}
			continue
		}
		if err != nil || out.Decisions[0].Match != tc.want {
			t.Fatal(tc, err)
		}
		raw, _ := json.Marshal(out.Decisions[0])
		if strings.Contains(string(raw), `"fit"`) != (tc.want == "yes") {
			t.Fatal("unexpected fit")
		}
	}
	in.Comments = append(in.Comments, in.Comments[0])
	if _, err := in.assess(exampleAssessment); err == nil {
		t.Fatal("missing row")
	}
	row := strings.TrimSuffix(strings.TrimPrefix(exampleAssessment, `{"decisions":[`), `]}`)
	if _, err := in.assess(`{"decisions":[` + row + "," + row + `]}`); err == nil {
		t.Fatal("duplicate index")
	}
}

func TestNormalizeSearchTerms(t *testing.T) {
	terms, err := normalizeSearchTerms([]string{" 杭州旧房翻新 ", "宁波旧房翻新", "杭州旧房翻新"})
	if err != nil || strings.Join(terms, "|") != "杭州旧房翻新|宁波旧房翻新" {
		t.Fatal(terms, err)
	}
	for _, invalid := range [][]string{nil, {""}, {"杭州、宁波"}, {"杭州\n装修"}, {"[已隐去]"}, {strings.Repeat("装", 33)}, {"家装", "餐饮", "教育", "衣服", "美妆", "摄影"}} {
		if _, err := normalizeSearchTerms(invalid); err == nil {
			t.Fatal("invalid search terms accepted")
		}
	}
}
