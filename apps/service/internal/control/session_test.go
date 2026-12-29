package control

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"sync"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

type fields map[string]any
type actor struct {
	*client
	device, token, grant string
}
type response struct {
	loginResult
	Status
	Challenge, StopToken, Envelope, Error string
	Users                                 []account
	Sessions                              []sessionInfo
	Tasks                                 []taskInfo
	Audit                                 []audit
}

func (a actor) send(method, path string, body any) (int, []byte, error) {
	var raw []byte
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
	}
	baseURL := "https://control.test"
	if a.http != nil {
		baseURL = a.http.URL
	}
	req, err := http.NewRequest(method, baseURL+v2+path, bytes.NewReader(raw))
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if a.token != "" {
		req.Header.Set("Authorization", "Bearer "+a.token)
	}
	if a.device != "" {
		req.Header.Set("X-Device-Token", a.device)
	}
	if a.grant != "" {
		req.Header.Set("X-Grant-Id", a.grant)
	}
	if a.http == nil {
		req.TLS = &tls.ConnectionState{}
		recorder := httptest.NewRecorder()
		a.api.ServeHTTP(recorder, req)
		return recorder.Code, recorder.Body.Bytes(), nil
	}
	res, err := a.http.Client().Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer res.Body.Close()
	data, err := io.ReadAll(res.Body)
	return res.StatusCode, data, err
}
func (a actor) do(method, path string, body any, want int) response {
	a.Helper()
	code, data, err := a.send(method, path, body)
	must(a.T, err)
	var out response
	must(a.T, json.Unmarshal(data, &out))
	if code != want {
		a.Fatalf("%s %s: got %d (%s), want %d", method, path, code, out.Error, want)
	}
	blocked := []string{a.admin, a.device, "RefreshHash", "TokenHash", "PublicKey", "Salt"}
	if path != "/admin/users" || method != "GET" || a.token != a.admin {
		blocked = append(blocked, "account.verify")
	}
	for _, secret := range blocked {
		if secret != "" && bytes.Contains(data, []byte(secret)) {
			a.Fatal("sensitive data in response")
		}
	}
	return out
}
func (a actor) post(path string, body any, code int) response {
	a.Helper()
	return a.do("POST", path, body, code)
}
func (a actor) get(path string, code int) response { a.Helper(); return a.do("GET", path, nil, code) }
func (a actor) proof() (*ecdsa.PrivateKey, string) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(a.T, err)
	raw, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	must(a.T, err)
	out := a.post("/auth/challenge", fields{"publicKeySpki": base64.StdEncoding.EncodeToString(raw)}, 200)
	jwe, err := jose.ParseEncryptedCompact(out.Challenge, []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
	must(a.T, err)
	deviceKey := a.key
	if a.device == a.otherToken {
		deviceKey = a.other
	}
	if _, err := jwe.Decrypt(key); err == nil {
		a.Fatal("missing device proof")
	}
	inner, err := jwe.Decrypt(deviceKey)
	must(a.T, err)
	jwe, err = jose.ParseEncryptedCompact(string(inner), []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
	must(a.T, err)
	plain, err := jwe.Decrypt(key)
	must(a.T, err)
	return key, string(plain)
}
func (a actor) login(name, pw, next string) (actor, response, *ecdsa.PrivateKey) {
	key, proof := a.proof()
	out := a.post("/auth/login", fields{"username": name, "password": pw, "newPassword": next, "proof": proof}, 200)
	a.token, a.grant = out.Token, out.Grant
	if a.token == "" || a.grant == "" || out.Refresh == "" {
		a.Fatal("missing credentials")
	}
	return a, out, key
}
func (c *client) actors() (actor, actor, actor) {
	return actor{client: c, token: c.admin}, actor{client: c, device: c.token}, actor{client: c, device: c.otherToken}
}
func (a actor) create(name, pw string) string {
	return a.post("/admin/users", fields{"username": name, "password": pw}, 200).User
}
func (a actor) access(id string, on bool) {
	a.do("PUT", "/admin/users/"+id+"/acquisition-access", fields{"enabled": on, "reason": "权限复核"}, 200)
}
func (a actor) claim(id string, saved, code int) response {
	return a.post("/acquisitions/"+id+"/claim", fields{"schema": 2, "saved": saved, "nonce": newID()}, code)
}
func (a actor) event(rec response, seq, saved, code int) response {
	return a.post("/acquisitions/"+rec.ID+"/events", fields{"type": "progress", "saved": saved, "attemptId": rec.Attempt, "seq": seq}, code)
}
func (a actor) ack(rec response, code int) {
	a.post("/acquisitions/"+rec.ID+"/stop-ack", fields{"type": "stopped", "attemptId": rec.Attempt, "stopToken": rec.StopToken}, code)
}
func TestV2TwoDevices(t *testing.T) {
	c := fixture(t, true)
	admin, da, db := c.actors()
	tmp, pw := secret(), secret()
	user := admin.create("甲", tmp)
	if !validID(user) {
		t.Fatal("no user id")
	}
	da.get("/admin/users", 403)
	da.post("/acquisitions", input(), 401)
	da.post("/auth/login", fields{"username": "甲", "password": tmp}, 403)
	a, first, key := da.login("甲", tmp, pw)
	b, second, other := db.login("甲", pw, "")
	a.get("/admin/users", 403)
	if first.Device == second.Device || first.Grant == second.Grant || first.User != user {
		t.Fatal("wrong bindings")
	}
	in := input()
	id := a.post("/acquisitions", in, 200).ID
	path := "/acquisitions/" + id
	if a.post("/acquisitions", in, 200).ID != id || b.post("/acquisitions", in, 200).ID == id {
		t.Fatal("wrong deduplication")
	}
	b.get(path, 404)
	stolen := a
	stolen.device = b.device
	stolen.get(path, 401)
	one := a.claim(id, 0, 200)
	signed, err := jose.ParseSignedCompact(one.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
	must(t, err)
	cipher, err := signed.Verify(c.public)
	must(t, err)
	enc, err := jose.ParseEncryptedCompact(string(cipher), []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
	must(t, err)
	if _, err = enc.Decrypt(other); err == nil {
		t.Fatal("other device decrypted package")
	}
	raw, err := enc.Decrypt(key)
	must(t, err)
	var m Manifest
	must(t, json.Unmarshal(raw, &m))
	if m.Schema != 2 || m.Binding == nil || *m.Binding != first.Binding || m.GrantUntil != first.GrantUntil || m.Device != first.Device || m.Expires != one.Status.Until {
		t.Fatal("manifest bindings")
	}
	a.event(one, 1, 2, 200)
	admin.access(user, false)
	admin.access(user, false)
	snap := admin.get("/admin/users", 200)
	if len(snap.Tasks) != 1 || snap.Tasks[0].State != "stopping" || len(snap.Audit) != 2 || len(snap.Audit[0].Affected) != 1 || snap.Audit[0].Before != 1 || snap.Audit[0].After != 2 {
		t.Fatal("invalid disable audit or tasks")
	}
	da.post("/auth/login", fields{"username": "甲", "password": pw}, 403)
	admin.access(user, true)
	a.get("/me", 401)
	b.get("/me", 401)
	a.post("/acquisitions", in, 401)
	a.event(one, 2, 3, 401)
	a.post("/auth/refresh", fields{"requestId": newID(), "refreshToken": first.Refresh}, 401)
	fresh, _, _ := da.login("甲", pw, "")
	fresh.claim(id, 2, 409)
	db.ack(one, 401)
	da.ack(one, 200)
	da.ack(one, 200)
	fresh.claim(id, 0, 400)
	two := fresh.claim(id, 2, 200)
	if two.Attempt == one.Attempt || two.Saved != 2 {
		t.Fatal("lost progress")
	}
	da.ack(one, 401)
	fresh.event(one, 2, 3, 409)
	fresh.post(path+"/cancel", fields{}, 200)
	da.ack(two, 200)
	if fresh.get(path, 200).State != "cancelled" {
		t.Fatal("cancelled job resumed")
	}
	fresh.claim(id, 2, 409)
	admin.create("乙", tmp)
	another, _, _ := da.login("乙", tmp, secret())
	another.get(path, 404)
	if another.post("/acquisitions", in, 200).ID == id {
		t.Fatal("cross user job")
	}
}
func TestV2RenewAndExpiry(t *testing.T) {
	c := fixture(t, true)
	admin, da, _ := c.actors()
	tmp := secret()
	admin.create("甲", tmp)
	a, ss, _ := da.login("甲", tmp, secret())
	start := c.clock
	c.clock = start.Add(20 * time.Minute)
	req := fields{"requestId": newID(), "refreshToken": ss.Refresh}
	renewed := a.post("/auth/refresh", req, 200)
	c.clock = c.clock.Add(time.Minute)
	retry := a.post("/auth/refresh", req, 200)
	if renewed.Refresh == ss.Refresh || renewed.Refresh != retry.Refresh || retry.sessionInfo.Until != start.Unix()+3000 {
		t.Fatal("refresh replay changed expiry")
	}
	a.post("/auth/refresh", fields{"requestId": newID(), "refreshToken": ss.Refresh}, 401)
	c.clock = start.Add(50*time.Minute - 20*time.Second)
	rec := a.claim(a.post("/acquisitions", input(), 200).ID, 0, 200)
	if rec.Status.Until != start.Unix()+3000 {
		t.Fatal("overlong lease")
	}
	c.clock = c.clock.Add(10 * time.Second)
	if a.event(rec, 1, 2, 200).Status.Until != rec.Status.Until {
		t.Fatal("heartbeat extended login")
	}
	c.clock = c.clock.Add(10 * time.Second)
	a.post("/auth/refresh", fields{"requestId": newID(), "refreshToken": retry.Refresh}, 401)
	a.get("/me", 401)
	if admin.get("/admin/users", 200).Tasks[0].State != "stopping" {
		t.Fatal("unconfirmed stop lost")
	}
	da.ack(rec, 200)
}
func TestV2RekeyLogoutReset(t *testing.T) {
	c := fixture(t, true)
	admin, da, db := c.actors()
	tmp, pw := secret(), secret()
	id := admin.create("test", tmp)
	_, proof := da.proof()
	da.post("/auth/login", fields{"username": "test", "password": tmp, "newPassword": pw, "proof": secret()}, 401)
	a1 := da.post("/auth/login", fields{"username": "test", "password": tmp, "newPassword": pw, "proof": proof}, 200)
	a := da
	a.token, a.grant = a1.Token, a1.Grant
	a.post("/acquisition-grants", fields{"proof": proof}, 401)
	b, _, _ := db.login("test", pw, "")
	job := a.claim(a.post("/acquisitions", input(), 200).ID, 0, 200)
	_, proof = da.proof()
	key := a.post("/acquisition-grants", fields{"proof": proof}, 200)
	a.event(job, 1, 1, 403)
	a.grant = key.Grant
	a.event(job, 1, 1, 409)
	da.ack(job, 200)
	a.post("/auth/logout", fields{}, 200)
	a.get("/me", 401)
	b.get("/me", 200)
	b.post("/admin/users/"+id+"/reset-password", fields{"password": secret(), "reason": "test"}, 403)
	reset := secret()
	admin.post("/admin/users/"+id+"/reset-password", fields{"password": reset, "reason": "test"}, 200)
	b.get("/me", 401)
	db.post("/auth/login", fields{"username": "test", "password": pw}, 401)
	db.login("test", reset, secret())
}
func TestV2RevokeConcurrent(t *testing.T) {
	c := fixture(t, true)
	admin, da, db := c.actors()
	tmp, pw := secret(), secret()
	admin.create("test", tmp)
	a, ss, _ := da.login("test", tmp, pw)
	b, _, _ := db.login("test", pw, "")
	id := a.post("/acquisitions", input(), 200).ID
	var wg sync.WaitGroup
	for path, body := range map[string]fields{
		"/auth/refresh":                  {"requestId": newID(), "refreshToken": ss.Refresh},
		"/acquisitions/" + id + "/claim": {"nonce": newID(), "saved": 0, "schema": 2},
	} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, _, err := a.send("POST", path, body)
			if err != nil || code != 200 && code != 401 {
				t.Error("concurrent request failed")
			}
		}()
	}
	for range 2 {
		admin.post("/admin/sessions/"+ss.Session+"/revoke", fields{"reason": "设备更换"}, 200)
	}
	wg.Wait()
	c.close()
	c.start()
	a.get("/me", 401)
	a.claim(id, 0, 401)
	b.get("/me", 200)
	snap := admin.get("/admin/users", 200)
	if len(snap.Audit) != 2 || len(snap.Tasks) > 0 && snap.Tasks[0].State != "stopping" {
		t.Fatal("revocation not atomic")
	}
	data, err := os.ReadFile(c.path + "/db")
	must(t, err)
	for _, v := range []string{tmp, pw, a.token, ss.Refresh, c.token, c.admin} {
		if bytes.Contains(data, []byte(v)) {
			t.Fatal("raw credential persisted")
		}
	}
}

func TestV2AbsoluteLimit(t *testing.T) {
	c := fixture(t, true)
	admin, da, _ := c.actors()
	tmp := secret()
	admin.create("test", tmp)
	a, ss, _ := da.login("test", tmp, secret())
	deadline := c.clock.Add(7 * 24 * time.Hour)
	for c.clock.Add(29 * time.Minute).Before(deadline) {
		c.clock = c.clock.Add(29 * time.Minute)
		ss = a.post("/auth/refresh", fields{"requestId": newID(), "refreshToken": ss.Refresh}, 200)
	}
	if ss.sessionInfo.Until != deadline.Unix() || ss.GrantUntil != deadline.Unix() {
		t.Fatal("did not cap grant and login at 7 days")
	}
	c.clock = deadline
	a.post("/auth/refresh", fields{"requestId": newID(), "refreshToken": ss.Refresh}, 401)
}
func TestV2AccessBoundary(t *testing.T) {
	c := fixture(t, true)
	admin, da, _ := c.actors()
	req, err := http.NewRequest("GET", c.http.URL+root+"/release", nil)
	must(t, err)
	req.Header.Set("Authorization", "Bearer "+c.token)
	res, err := c.http.Client().Do(req)
	must(t, err)
	res.Body.Close()
	if res.StatusCode != 404 {
		t.Fatal("legacy routes reachable")
	}
	tmp := secret()
	admin.create("test", tmp)
	for range 5 {
		da.post("/auth/login", fields{"username": "test", "password": secret()}, 401)
	}
	c.close()
	c.start()
	da.post("/auth/login", fields{"username": "test", "password": tmp}, 429)
	c.clock = c.clock.Add(time.Minute)
	_, proof := da.proof()
	c.clock = c.clock.Add(2 * time.Minute)
	da.post("/auth/login", fields{"username": "test", "password": tmp, "newPassword": secret(), "proof": proof}, 401)
	a, _, _ := da.login("test", tmp, secret())
	a.post("/acquisitions", fields{"keyword": "forbidden"}, 400)
	job := a.claim(a.post("/acquisitions", input(), 200).ID, 0, 200)
	path := "/acquisitions/" + job.ID
	a.post(path+"/events", fields{"type": "progress", "saved": 1, "attemptId": job.Attempt, "seq": 1, "platformVerified": true}, 200)
	if !admin.get("/admin/users", 200).Tasks[0].Verified {
		t.Fatal("verification status missing")
	}
	must(t, os.WriteFile(c.dir+"/current.json", []byte(`{"version":1,"revoked":[1]}`), 0600))
	if a.event(job, 2, 2, 200).State != "stopping" {
		t.Fatal("revoked job extended")
	}
	da.ack(job, 200)
	if a.get(path, 200).State != "cancelled" {
		t.Fatal("revoked version resumable")
	}
}
func TestV2StopRecovery(t *testing.T) {
	c := fixture(t, true)
	admin, da, _ := c.actors()
	tmp, pw := secret(), secret()
	admin.create("test", tmp)
	a, _, _ := da.login("test", tmp, pw)
	job := a.claim(a.post("/acquisitions", input(), 200).ID, 0, 200)
	path := "/acquisitions/" + job.ID
	da.ack(job, 409)
	c.clock = c.clock.Add(90 * time.Second)
	a.claim(job.ID, 0, 409)
	if a.get(path, 200).State != "stopping" {
		t.Fatal("lease timeout allowed reclaim")
	}
	da.post(path+"/stop-ack", fields{"attemptId": job.Attempt, "stopToken": job.StopToken, "type": "progress"}, 400)
	c.clock = c.clock.Add(7 * 24 * time.Hour)
	da.ack(job, 401)
	fresh, _, _ := da.login("test", pw, "")
	fresh.claim(job.ID, 0, 409)
	fresh.post(path+"/stop-ack", fields{"attemptId": job.Attempt, "type": "stopped"}, 200)
	fresh.claim(job.ID, 0, 200)
}

// A task uses the release selected at creation, including after the server publishes a new one.
func TestV2SignedScriptReleaseSwitch(t *testing.T) {
	c := fixture(t, true)
	admin, client, _ := c.actors()
	initial := secret()
	admin.create("test", initial)
	a, _, key := client.login("test", initial, secret())
	first := a.post("/acquisitions", input(), 200)
	must(t, os.CopyFS(c.dir+"/releases/2", os.DirFS(c.dir+"/releases/1")))
	rulesPath := c.dir + "/releases/2/platforms/douyin.json"
	var rules Rules
	must(t, readJSON(rulesPath, &rules))
	const changed = "input[data-test-search]"
	rules.Keyword["search"] = changed
	raw, err := json.Marshal(rules)
	must(t, err)
	must(t, os.WriteFile(rulesPath, raw, 0600))
	must(t, os.WriteFile(c.dir+"/current.json", []byte(`{"version":2,"revoked":[]}`), 0600))
	second := a.post("/acquisitions", input(), 200)
	for _, test := range []struct {
		job      response
		version  int
		selector string
	}{
		{first, 1, `input[data-e2e="searchbar-input"]`},
		{second, 2, changed},
	} {
		claimed := a.claim(test.job.ID, 0, 200)
		signed, err := jose.ParseSignedCompact(claimed.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
		must(t, err)
		jwe, err := signed.Verify(c.public)
		must(t, err)
		packet, err := jose.ParseEncryptedCompact(string(jwe), []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
		must(t, err)
		plaintext, err := packet.Decrypt(key)
		must(t, err)
		var manifest Manifest
		must(t, decode(plaintext, &manifest))
		if manifest.Version != test.version || !manifest.Scripts.ValidFor("keyword") ||
			manifest.Scripts.Selectors["search"] != test.selector {
			t.Fatal("wrong pinned release")
		}
	}
}
