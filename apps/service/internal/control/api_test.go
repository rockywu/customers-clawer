package control

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

type client struct {
	*testing.T
	admin                            string
	path, dir, token, otherToken, id string
	key, other                       *ecdsa.PrivateKey
	public                           ed25519.PublicKey
	api                              *Server
	http                             *httptest.Server
	clock                            time.Time
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func setup(t *testing.T) *client { return fixture(t, false) }
func fixture(t *testing.T, controlled bool) *client {
	c := prepareFixture(t, controlled)
	c.start()
	t.Cleanup(c.close)
	return c
}
func inProcessControlFixture(t *testing.T) *client {
	c := prepareFixture(t, true)
	c.open()
	t.Cleanup(func() { must(t, c.api.Close()) })
	return c
}
func prepareFixture(t *testing.T, controlled bool) *client {
	c := &client{T: t, path: t.TempDir(), token: newID() + newID(), otherToken: newID() + newID(), id: newID(), clock: time.Now()}
	c.dir = filepath.Join(c.path, "scripts")
	must(t, os.CopyFS(c.dir+"/releases/1", os.DirFS("../../scripts/releases/1")))
	must(t, os.WriteFile(c.dir+"/current.json", []byte(`{"version":1,"revoked":[]}`), 0600))
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	must(t, err)
	c.public = pub
	raw, err := x509.MarshalPKCS8PrivateKey(key)
	must(t, err)
	must(t, os.WriteFile(c.path+"/key", pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: raw}), 0600))
	c.key, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(t, err)
	c.other, err = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	must(t, err)
	entry := func(id, token string, k *ecdsa.PrivateKey) registration {
		raw, err := x509.MarshalPKIXPublicKey(&k.PublicKey)
		must(t, err)
		return registration{id, digest([]byte(token)), base64.StdEncoding.EncodeToString(raw)}
	}
	reg, err := json.Marshal([]registration{entry(c.id, c.token, c.key), entry(newID(), c.otherToken, c.other)})
	must(t, err)
	must(t, os.WriteFile(c.path+"/devices", reg, 0600))
	if controlled {
		c.admin = secret()
		data, err := json.Marshal(administrator{"operator", digest([]byte(c.admin))})
		must(t, err)
		must(t, os.WriteFile(c.path+"/admin", data, 0600))
	}
	return c
}
func (c *client) start() {
	c.open()
	if c.admin == "" {
		c.http = httptest.NewServer(c.api)
	} else {
		c.http = httptest.NewTLSServer(c.api)
	}
}
func (c *client) open() {
	var err error
	if c.admin == "" {
		c.api, err = OpenLegacy(c.dir, c.path+"/db", c.path+"/key", c.path+"/devices")
	} else {
		c.api, err = Open(c.dir, c.path+"/db", c.path+"/key", c.path+"/devices", c.path+"/admin")
	}
	must(c.T, err)
	c.api.now = func() time.Time { return c.clock }
}
func (c *client) close() {
	c.http.Close()
	must(c.T, c.api.Close())
}

type result struct {
	Status
	Envelope string `json:"envelope"`
	Error    string `json:"error"`
}

func (c *client) request(token, path string, body any, want int) result {
	c.Helper()
	method := "GET"
	var data []byte
	if body != nil {
		method = "POST"
		var err error
		data, err = json.Marshal(body)
		must(c.T, err)
	}
	req, err := http.NewRequest(method, c.http.URL+root+path, bytes.NewReader(data))
	must(c.T, err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := c.http.Client().Do(req)
	must(c.T, err)
	defer res.Body.Close()
	data, err = io.ReadAll(res.Body)
	must(c.T, err)
	var out result
	must(c.T, json.Unmarshal(data, &out))
	if res.StatusCode != want || res.Header.Get("Cache-Control") != "no-store" || bytes.Contains(data, []byte("account.verify")) {
		c.Fatalf("%s: got %d (%s), expected %d", path, res.StatusCode, out.Error, want)
	}
	return out
}
func (c *client) call(path string, body any, want int) result {
	c.Helper()
	return c.request(c.token, path, body, want)
}
func input() Input {
	return Input{RequestID: newID(), Platform: "douyin", Mode: "keyword", Target: 3, Filter: "local_any"}
}
func (c *client) claim(path, nonce string, want int) result {
	c.Helper()
	return c.call(path+"/claim", map[string]any{"schema": 1, "nonce": nonce}, want)
}
func (c *client) event(path, attempt string, seq, saved int, kind string, want int) result {
	c.Helper()
	return c.call(path+"/events", Event{Attempt: attempt, Seq: seq, Type: kind, Saved: &saved}, want)
}
func (c *client) unseal(out result) Manifest {
	c.Helper()
	signed, err := jose.ParseSignedCompact(out.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
	must(c.T, err)
	raw, err := signed.Verify(c.public)
	must(c.T, err)
	if signed.Signatures[0].Protected.KeyID != digest(c.public) {
		c.Fatal("wrong signing key")
	}
	obj, err := jose.ParseEncryptedCompact(string(raw), []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
	must(c.T, err)
	if _, err = obj.Decrypt(c.other); err == nil {
		c.Fatal("wrong key decrypted bundle")
	}
	b, err := obj.Decrypt(c.key)
	must(c.T, err)
	var m Manifest
	must(c.T, decode(b, &m))
	if m.Schema != 1 || m.ID != out.ID || m.Device != c.id || m.Attempt != out.Attempt || m.Expires != out.Until || m.Saved != out.Saved || m.Version != out.Version || m.Expires-m.Issued != 90 {
		c.Fatal("manifest binding")
	}
	return m
}

func TestRoutesAndEnvelope(t *testing.T) {
	c := setup(t)
	for _, platform := range []string{"douyin", "kuaishou"} {
		for _, mode := range []string{"keyword", "peer", "live"} {
			in := input()
			in.Platform = platform
			in.Mode = mode
			created := c.call("", in, 200)
			if !validID(created.ID) || created.State != "ready" {
				t.Fatal("creation")
			}
			nonce := newID()
			job := c.claim("/"+created.ID, nonce, 200)
			m := c.unseal(job)
			if m.Input != in || m.Nonce != nonce || m.Scripts.Flow.Mode != mode || len(m.Scripts.Selectors) == 0 {
				t.Fatal("mismatched scripts")
			}
			parts := strings.Split(job.Envelope, ".")
			parts[2] = base64.RawURLEncoding.EncodeToString(make([]byte, 64))
			fake, err := jose.ParseSignedCompact(strings.Join(parts, "."), []jose.SignatureAlgorithm{jose.EdDSA})
			must(t, err)
			if _, err = fake.Verify(c.public); err == nil {
				t.Fatal("accepted forged signature")
			}
		}
	}
}
func TestIsolationAndLifecycle(t *testing.T) {
	c := setup(t)
	in := input()
	c.request("", "", in, 401)
	c.call("", map[string]any{"requestId": in.RequestID, "platform": "douyin", "mode": "keyword", "target": 3, "filter": "none", "keywords": []string{"private"}}, 400)
	invalid := in
	invalid.Mode = "private_message"
	c.call("", invalid, 400)
	job := c.call("", in, 200)
	path := "/" + job.ID
	if c.call("", in, 200).ID != job.ID {
		t.Fatal("duplicate creation")
	}
	invalid = in
	invalid.Target = 4
	c.call("", invalid, 409)
	c.request(c.otherToken, path, nil, 404)
	c.request(c.otherToken, path+"/cancel", struct{}{}, 404)
	c.request(c.otherToken, path+"/claim", map[string]any{"schema": 1, "nonce": newID()}, 404)
	n := newID()
	first := c.claim(path, n, 200)
	if c.claim(path, n, 200).Attempt != first.Attempt {
		t.Fatal("duplicate claim")
	}
	c.claim(path, newID(), 409)
	c.event(path, first.Attempt, 1, 1, "progress", 200)
	c.event(path, first.Attempt, 1, 1, "progress", 200)
	c.event(path, first.Attempt, 1, 2, "progress", 409)
	c.event(path, first.Attempt, 2, 0, "progress", 409)
	c.event(path, first.Attempt, 3, 2, "progress", 409)
	c.event(path, first.Attempt, 2, 1, "completed", 409)
	c.event(path, first.Attempt, 2, 1, "interrupted", 200)
	c.claim(path, n, 409)
	second := c.claim(path, newID(), 200)
	if second.Attempt == first.Attempt || c.unseal(second).Saved != 1 {
		t.Fatal("reclaim")
	}
	c.event(path, first.Attempt, 3, 3, "completed", 409)
	c.clock = c.clock.Add(91 * time.Second)
	c.event(path, second.Attempt, 1, 3, "completed", 409)
	third := c.claim(path, newID(), 200)
	if third.Attempt == second.Attempt {
		t.Fatal("expired attempt was reused")
	}
	c.event(path, third.Attempt, 1, 3, "completed", 200)
	if c.event(path, third.Attempt, 1, 3, "completed", 200).State != "completed" {
		t.Fatal("completion")
	}
	c.claim(path, newID(), 409)
}
func TestCurrentRelease(t *testing.T) {
	p, err := policy("../../scripts")
	must(t, err)
	for _, v := range p.Revoked {
		if v == p.Version {
			t.Fatal("active version revoked")
		}
	}
	_, err = loadRelease("../../scripts", p.Version)
	must(t, err)
}

func TestAllowedWait(t *testing.T) {
	r, err := loadRelease("../../scripts", 1)
	must(t, err)
	f := r.Flows["keyword"]
	without := append([]Step{f.Steps[0]}, f.Steps[2:]...)
	if !validSteps(without, operations["keyword"]) {
		t.Fatal("wait should be optional")
	}
	f.Steps[1].Selector = "dmInput"
	if validSteps(f.Steps, operations["keyword"]) {
		t.Fatal("unapproved wait")
	}
	if validSteps(without[1:], operations["keyword"]) {
		t.Fatal("missing account verification")
	}
}

func TestReleaseRestartAndStop(t *testing.T) {
	c := setup(t)
	in := input()
	job := c.call("", in, 200)
	path := "/" + job.ID
	first := c.claim(path, newID(), 200)
	c.event(path, first.Attempt, 1, 1, "interrupted", 200)
	c.close()
	must(t, os.CopyFS(c.dir+"/releases/2", os.DirFS(c.dir+"/releases/1")))
	file := c.dir + "/releases/2/flows/keyword.json"
	data, err := os.ReadFile(file)
	must(t, err)
	must(t, os.WriteFile(file, bytes.ReplaceAll(data, []byte("30000"), []byte("25000")), 0600))
	publish := func(body string) { must(t, os.WriteFile(c.dir+"/current.json", []byte(body), 0600)) }
	publish(`{"version":2,"revoked":[]}`)
	c.start()
	if c.call("/release", nil, 200).Version != 2 || c.call("", input(), 200).Version != 2 {
		t.Fatal("upgrade")
	}
	if c.call("", in, 200).ID != job.ID {
		t.Fatal("request recovery")
	}
	next := c.claim(path, newID(), 200)
	if c.unseal(next).Version != 1 {
		t.Fatal("old task moved")
	}
	must(t, os.WriteFile(file, bytes.ReplaceAll(data, []byte("30000"), []byte("20000")), 0600))
	c.call("", input(), 409)
	must(t, os.WriteFile(file, bytes.ReplaceAll(data, []byte("lead.save"), []byte("reply.submit")), 0600))
	c.call("", input(), 503)
	publish(`{"version":1,"revoked":[]}`)
	if c.call("", input(), 200).Version != 1 {
		t.Fatal("rollback")
	}
	publish(`{"version":2,"revoked":[1]}`)
	stop := c.event(path, next.Attempt, 1, 1, "progress", 200)
	if stop.State != "stopping" || stop.Seq != 0 {
		t.Fatal("revocation")
	}
	c.claim(path, newID(), 409)
	if c.event(path, next.Attempt, 1, 1, "stopped", 200).State != "cancelled" {
		t.Fatal("physical stop")
	}
}
func TestCancelDuringBadRelease(t *testing.T) {
	c := setup(t)
	path := "/" + c.call("", input(), 200).ID
	first := c.claim(path, newID(), 200)
	must(t, os.WriteFile(c.dir+"/current.json", []byte("{"), 0600))
	c.call("", input(), 503)
	if c.call(path+"/cancel", struct{}{}, 200).State != "stopping" {
		t.Fatal("premature stop")
	}
	if c.event(path, first.Attempt, 1, 0, "stopped", 200).State != "cancelled" {
		t.Fatal("stop ack")
	}
}
