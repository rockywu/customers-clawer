package control

import (
	"bytes"
	"encoding/json"
	"os"
	"strconv"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

func TestCompletePrograms(t *testing.T) {
	c := inProcessControlFixture(t)
	current, err := policy("../../scripts")
	must(t, err)
	folder := "/releases/" + strconv.Itoa(current.Version)
	must(t, os.CopyFS(c.dir+folder, os.DirFS("../../scripts"+folder)))
	rawPolicy, err := json.Marshal(current)
	must(t, err)
	must(t, os.WriteFile(c.dir+"/current.json", rawPolicy, 0600))
	admin, dev, other := c.actors()
	tmp, pw := secret(), secret()
	admin.create("program-test", tmp)
	a, _, key := dev.login("program-test", tmp, pw)
	second, _, _ := other.login("program-test", pw, "")
	decrypt := func(out response, dest any) {
		signed, err := jose.ParseSignedCompact(out.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
		must(t, err)
		raw, err := signed.Verify(c.public)
		must(t, err)
		encrypted, err := jose.ParseEncryptedCompact(string(raw), []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
		must(t, err)
		plain, err := encrypted.Decrypt(key)
		must(t, err)
		must(t, decode(plain, dest))
	}
	var last *Program
	for _, platform := range []string{"douyin", "kuaishou"} {
		for _, op := range []string{"add", "verify", "keyword", "peer", "live"} {
			var program *Program
			if op == "add" || op == "verify" {
				var m PlatformLoginManifest
				out := a.post("/platform-accounts/claim", platformLoginRequest{platform, op, newID(), 3}, 200)
				decrypt(out, &m)
				program = m.Program
				if m.Schema != 3 || program == nil {
					t.Fatal("missing login package")
				}
				renewal := fields{"ticket": m.Ticket, "sha256": program.SHA256}
				second.post("/platform-accounts/renew", renewal, 401)
				a.post("/platform-accounts/renew", renewal, 200)
				if platform == "douyin" && op == "verify" {
					a.post("/inbox/renew", fields{"ticket": m.Ticket}, 401)
				}
				if op == "verify" && platform == "kuaishou" {
					c.clock = c.clock.Add(91 * time.Second)
					a.post("/platform-accounts/renew", renewal, 401)
				}
			} else {
				in := input()
				in.Schema, in.Mode, in.Platform = 3, op, platform
				if op == "keyword" {
					in.Filter = "semantic"
				}
				id := a.post("/acquisitions", in, 200).ID
				a.claim(id, 0, 400)
				out := a.post("/acquisitions/"+id+"/claim", fields{"schema": 3, "saved": 0, "nonce": newID()}, 200)
				var m Manifest
				decrypt(out, &m)
				program = m.Program
				if m.Schema != 3 || m.Input != in {
					t.Fatal("wrong acquisition binding")
				}
			}
			if !program.Valid(current.Version, platform+"."+op) || program.Valid(1, program.Entry) {
				t.Fatal("bad package", platform, op)
			}
			if !bytes.Contains([]byte(program.Code), []byte("async function login(")) {
				t.Fatal("missing login implementation")
			}
			url := "/admin/programs/" + program.SHA256
			a.get(url, 403)
			status, raw, err := admin.send("GET", url, nil)
			must(t, err)
			var historical Program
			must(t, json.Unmarshal(raw, &historical))
			if status != 200 || program.Code != historical.Code {
				t.Fatal("history differs from decrypted bytes")
			}
			last = program
		}
	}
	status, raw, err := admin.send("GET", "/admin/users", nil)
	must(t, err)
	if status != 200 || bytes.Contains(raw, []byte("async function login(")) {
		t.Fatal("code leaked to list")
	}
	var dash struct {
		Programs []ProgramInfo
		Requests []clientRequest
	}
	must(t, json.Unmarshal(raw, &dash))
	if len(dash.Programs) != 10 || dash.Requests[0].Program.SHA256 != last.SHA256 {
		t.Fatal("wrong program catalog or trace")
	}
	last.Code += " "
	if last.Valid(current.Version, last.Entry) {
		t.Fatal("tampered package accepted")
	}
	must(t, os.WriteFile(c.dir+folder+"/programs/douyin.add.js", []byte("invalid"), 0600))
	a.post("/platform-accounts/claim", platformLoginRequest{"douyin", "add", newID(), 3}, 503)
}
