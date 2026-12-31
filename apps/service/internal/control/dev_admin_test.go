package control

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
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

func TestDevelopmentUser(t *testing.T) {
	c := fixture(t, true)
	path := c.path + "/admin-password"
	desktop := c.path + "/desktop-password"
	pw := secret()
	must(t, os.WriteFile(path, []byte(secret()), 0600))
	must(t, os.WriteFile(desktop, []byte(pw), 0600))
	if c.api.EnsureDevUser(desktop) == nil {
		t.Fatal("development user enabled outside development")
	}
	_, err := c.api.EnableDevAdmin(path)
	must(t, err)
	must(t, c.api.EnsureDevUser(desktop))
	must(t, c.api.EnsureDevUser(desktop))
	admin, dev, _ := c.actors()
	state := admin.get("/admin/users", 200)
	if len(state.Users) != 1 || state.Users[0].Name != "user" || state.Users[0].Change || len(state.Audit) != 1 {
		t.Fatal("wrong account scope")
	}
	a, _, _ := dev.login("user", pw, "")
	a.get("/me", 200)
	a.get("/admin/users", 403)
	c.close()
	c.start()
	a.get("/me", 401)
}

func TestDevelopmentUserRename(t *testing.T) {
	c := fixture(t, true)
	path, desktop := c.path+"/admin-password", c.path+"/desktop-password"
	oldPassword, newPassword := secret(), secret()
	must(t, os.WriteFile(path, []byte(secret()), 0600))
	must(t, os.WriteFile(desktop, []byte(newPassword), 0600))
	_, err := c.api.EnableDevAdmin(path)
	must(t, err)
	old := user{account: account{ID: newID(), Name: "User", Enabled: true, Version: 1}, Development: true}
	setPassword(&old, oldPassword)
	_, err = c.api.update(func(b *bolt.Bucket, _ int64) (any, error) {
		if err := b.Put([]byte("name/"+old.Name), []byte(old.ID)); err != nil {
			return nil, err
		}
		return nil, save(b, "user/"+old.ID, old)
	})
	must(t, err)
	admin, device, _ := c.actors()
	before, _, _ := device.login(old.Name, oldPassword, "")
	must(t, c.api.EnsureDevUser(desktop))
	before.get("/me", 401)
	for _, credentials := range [][2]string{{old.Name, newPassword}, {"user", oldPassword}} {
		_, proof := device.proof()
		device.post("/auth/login", fields{"username": credentials[0], "password": credentials[1], "proof": proof}, 401)
	}
	after, auth, _ := device.login("user", newPassword, "")
	must(t, c.api.EnsureDevUser(desktop))
	after.get("/me", 200)
	state := admin.get("/admin/users", 200)
	if auth.User != old.ID || len(state.Users) != 1 || state.Users[0].Name != "user" ||
		state.Users[0].Version != old.Version+1 || len(state.Audit) != 1 || state.Audit[0].Action != "reset" {
		t.Fatal("migration lost the original user or was applied more than once")
	}
}

func TestDevelopmentUserNameCollision(t *testing.T) {
	c := fixture(t, true)
	path, desktop := c.path+"/admin-password", c.path+"/desktop-password"
	must(t, os.WriteFile(path, []byte(secret()), 0600))
	must(t, os.WriteFile(desktop, []byte(secret()), 0600))
	admin, device, _ := c.actors()
	pw := secret()
	id := admin.create("user", pw)
	_, err := c.api.EnableDevAdmin(path)
	must(t, err)
	if c.api.EnsureDevUser(desktop) == nil {
		t.Fatal("ordinary user with the same name should block seeding")
	}
	_, auth, _ := device.login("user", pw, secret())
	if auth.User != id {
		t.Fatal("ordinary account replaced")
	}
}

func TestProductionAdmin(t *testing.T) {
	c := prepareFixture(t, true)
	const host = "radar.wujialei.com:8000"
	pw := secret()
	path := c.path + "/admin-pass"
	must(t, os.WriteFile(path, []byte(pw), 0600))
	open := func() (*Server, error) {
		return OpenProduction(c.dir, c.path+"/db", c.path+"/key", c.path+"/devices", path, host)
	}
	api, err := open()
	must(t, err)
	c.api = api
	if api.development() || api.EnsureDevUser(path) == nil || api.admin.Hash != "" {
		t.Fatal("production enabled development credentials or token access")
	}
	admin, _, _ := c.actors()
	admin.get("/admin/users", 403)
	admin.get("/admin/workflows", 403)
	login := func(target, origin string, want int) {
		data, err := json.Marshal(map[string]string{"username": "admin", "password": pw})
		must(t, err)
		r := httptest.NewRequest("POST", target+v2+"/admin/login", strings.NewReader(string(data)))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		api.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("admin login got %d, want %d", w.Code, want)
		}
	}
	login("http://"+host, "https://"+host, 426)
	login("https://other.invalid", "https://"+host, 403)
	login("https://"+host, "https://other.invalid", 403)
	login("https://"+host, "https://"+host, 200)
	must(t, api.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(adminAccounts)
		if b.Stats().KeyN != 1 || b.Get([]byte("admin")) == nil {
			t.Fatal("wrong administrator bootstrap")
		}
		if b := tx.Bucket(controlled); b != nil {
			users, err := list[user](b, "user/")
			if err != nil || len(users) != 0 {
				t.Fatal("unexpected software users")
			}
		}
		return nil
	}))
	must(t, api.Close())
	must(t, os.WriteFile(path, []byte(secret()), 0600))
	if reopened, err := open(); err == nil {
		reopened.Close()
		t.Fatal("accepted mismatched production password")
	}
}
