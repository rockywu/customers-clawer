package control

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"

	jose "github.com/go-jose/go-jose/v4"
)

func addPlatformLoginFixture(c *client) {
	c.Helper()
	data, err := os.ReadFile("../../scripts/account-login.json")
	must(c.T, err)
	must(c.T, os.WriteFile(c.dir+"/account-login.json", data, 0600))
}

func TestPlatformLoginScriptAndRequestHistory(t *testing.T) {
	c := fixture(t, true)
	addPlatformLoginFixture(c)
	admin, dev, other := c.actors()
	initial := secret()
	admin.create("operator-test", initial)
	password := secret()
	a, _, key := dev.login("operator-test", initial, password)
	_, _, wrongKey := other.login("operator-test", password, "")
	in := platformLoginRequest{"douyin", "add", newID(), 2}
	const route = "/platform-accounts/claim"
	dev.post(route, in, 401)
	a.post(route, fields{"platform": "douyin", "operation": "add", "nonce": in.Nonce, "schema": 2, "cookie": "test-local-cookie"}, 400)
	got := a.post(route, in, 200)
	signed, err := jose.ParseSignedCompact(got.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
	must(t, err)
	jwe, err := signed.Verify(c.public)
	must(t, err)
	packet, err := jose.ParseEncryptedCompact(string(jwe), []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
	must(t, err)
	if _, err := packet.Decrypt(wrongKey); err == nil {
		t.Fatal("another session can decrypt account script")
	}
	raw, err := packet.Decrypt(key)
	must(t, err)
	var manifest PlatformLoginManifest
	must(t, decode(raw, &manifest))
	if manifest.Version != 1 || manifest.Kind != "platform_account_login" || manifest.Operation != "add" ||
		manifest.Nonce != in.Nonce || !manifest.Script.Valid() {
		t.Fatal("unexpected platform login manifest")
	}
	created := a.post("/acquisitions", input(), 200)
	claim := a.claim(created.ID, 0, 200)
	a.get("/admin/users", 403)
	status, history, err := admin.send("GET", "/admin/users", nil)
	must(t, err)
	if status != 200 {
		t.Fatal(status)
	}
	var dashboard struct{ Requests []clientRequest }
	must(t, json.Unmarshal(history, &dashboard))
	if len(dashboard.Requests) != 4 {
		t.Fatalf("got %d stored requests", len(dashboard.Requests))
	}
	acquisition, added := dashboard.Requests[0], dashboard.Requests[2]
	if acquisition.Envelope == nil || acquisition.Script == nil || acquisition.Envelope.SHA256 != digest([]byte(claim.Envelope)) {
		t.Fatal("missing acquisition signature summary")
	}
	if added.Status != 200 || added.Path != platformLoginPath || added.Script == nil || added.Envelope == nil ||
		added.Envelope.SHA256 != digest([]byte(got.Envelope)) || added.Envelope.Encryption["alg"] != "ECDH-ES" ||
		added.Envelope.Signature["alg"] != "EdDSA" || added.KeyThumbprint != manifest.Thumb {
		t.Fatal("request summary does not match the actual envelope")
	}
	if rejection := dashboard.Requests[3]; rejection.Status != 401 || rejection.Envelope != nil || rejection.Script != nil {
		t.Fatal("denied request recorded as issued")
	}
	for _, s := range []string{a.token, dev.device, "test-local-cookie", got.Envelope, claim.Envelope, claim.StopToken} {
		if s != "" && bytes.Contains(history, []byte(s)) {
			t.Fatal("secret or complete encrypted package leaked to history")
		}
	}
}
