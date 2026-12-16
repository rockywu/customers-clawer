package control

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestDevelopmentAdmin(t *testing.T) {
	c := fixture(t, true)
	const origin = "http://" + DevAdminAddr
	const admin = v2 + "/admin/"
	request := func(handler http.Handler, path, body, token string, want int) string {
		t.Helper()
		method := http.MethodGet
		if body != "" || strings.HasSuffix(path, "/logout") {
			method = http.MethodPost
		}
		r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:54321"
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: got %d, want %d", path, w.Code, want)
		}
		return w.Body.String()
	}
	request(c.api, admin+"login", "{}", "", 426)
	request(c.api.mux, admin+"login", "{}", "", 404)
	if strings.Contains(request(c.api.mux, "/admin/", "", "", 200), "admin-username") {
		t.Fatal("password login enabled by default")
	}
	pw := secret()
	path := c.path + "/dev-password"
	must(t, os.WriteFile(path, []byte(pw), 0600))
	web, err := c.api.EnableDevAdmin(path)
	must(t, err)
	html := request(web, "/admin/", "", "", 200)
	if strings.Contains(html, pw) || strings.Contains(html, "管理员令牌") || !strings.Contains(html, "admin-password") {
		t.Fatal("incorrect development login page")
	}
	request(web, v2+"/me", "", "", 404)
	request(web, admin+"users", "", c.admin, 403)
	request(web, admin+"users", "", "", 403)
	for _, change := range []func(*http.Request){
		func(r *http.Request) { r.Host = "other.local" },
		func(r *http.Request) { r.Header.Set("Origin", "https://other.local") },
		func(r *http.Request) { r.RemoteAddr = "192.0.2.1:3321" },
	} {
		r := httptest.NewRequest("GET", origin+"/admin/", nil)
		r.RemoteAddr = "127.0.0.1:1234"
		change(r)
		w := httptest.NewRecorder()
		web.ServeHTTP(w, r)
		if w.Code != 403 {
			t.Fatal("accepted a nonlocal request")
		}
	}
	login := func(name, password string, want int) string {
		t.Helper()
		body, err := json.Marshal(fields{"username": name, "password": password})
		must(t, err)
		raw := request(web, admin+"login", string(body), "", want)
		var resp struct{ Token string }
		must(t, json.Unmarshal([]byte(raw), &resp))
		if (resp.Token != "") != (want == 200) || resp.Token == c.admin || resp.Token == pw {
			t.Fatal("unexpected management credential")
		}
		return resp.Token
	}
	login("other", pw, 401)
	for range 4 {
		login("admin", secret(), 401)
	}
	login("admin", pw, 429)
	c.clock = c.clock.Add(time.Minute)
	first := login("admin", pw, 200)
	second := login("admin", pw, 200)
	request(web, admin+"users", "", first, 200)
	request(web, admin+"logout", "", first, 200)
	request(web, admin+"users", "", first, 403)
	request(web, admin+"users", "", second, 200)
	c.clock = c.clock.Add(8 * time.Hour)
	request(web, admin+"users", "", second, 403)
}
