package control

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	jose "github.com/go-jose/go-jose/v4"
)

func TestWorkflowPublicationClaimResumeAndReplacement(t *testing.T) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	must(t, err)
	original := publisherPEM
	t.Cleanup(func() { publisherPEM = original })
	encoded, err := x509.MarshalPKIXPublicKey(pub)
	must(t, err)
	publisherPEM = pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: encoded})

	raw, err := os.ReadFile("../../../../docs/workflow/examples/douyin.keyword.json")
	must(t, err)
	signed := func(revision string) Workflow {
		source := strings.Replace(string(raw), `"version": "1.0.0"`, `"version": "`+revision+`"`, 1)
		w := Workflow{WorkflowInfo: WorkflowInfo{workflowEntry, revision, WorkflowEngine, len(source), digest([]byte(source))}, Source: source}
		w.Signature = base64.StdEncoding.EncodeToString(ed25519.Sign(key, []byte(w.message())))
		return w
	}
	c := fixture(t, true)
	admin, dev, other := c.actors()
	tmp, pw := secret(), secret()
	admin.create("workflow-test", tmp)
	a, _, private := dev.login("workflow-test", tmp, pw)
	foreign, _, _ := other.login("workflow-test", pw, "")
	old, next := signed("1.0.0"), signed("1.1.0")
	input := Input{Schema: 3, Workflow: true, RequestID: newID(), Platform: "douyin", Mode: "keyword", Filter: "semantic", Target: 3}

	// Creation does not bind the JSON version, even within a single HTTP client.
	created := a.post("/acquisitions", input, 200)
	if created.WorkflowSHA != "" {
		t.Fatal("queued job bound workflow early")
	}
	foreign.get("/admin/workflows", 403)
	badSignature := old
	badSignature.Source += " "
	admin.post("/admin/workflows", badSignature, 400)
	admin.post("/admin/workflows", old, 200)
	admin.post("/admin/workflows/activate", fields{"sha256": old.SHA256, "previous": ""}, 200)

	claim := func(id string, saved int, previous, expected string, code int) (response, string) {
		nonce := newID()
		body := fields{"schema": 3, "nonce": nonce, "saved": saved}
		if previous != "" {
			body["previousAttempt"], body["expectedWorkflow"] = previous, expected
		}
		return a.post("/acquisitions/"+id+"/claim", body, code), nonce
	}
	check := func(out response, want Workflow, nonce string) {
		outer, err := jose.ParseSignedCompact(out.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
		must(t, err)
		inner, err := outer.Verify(c.public)
		must(t, err)
		box, err := jose.ParseEncryptedCompact(string(inner), []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
		must(t, err)
		plain, err := box.Decrypt(private)
		must(t, err)
		var m Manifest
		must(t, json.Unmarshal(plain, &m))
		if m.Program != nil || m.Workflow == nil || *m.Workflow != want || m.Nonce != nonce ||
			m.Attempt != out.Attempt || out.WorkflowSHA != want.SHA256 || !m.Workflow.Valid(workflowEntry) {
			t.Fatal("workflow grant binding mismatch")
		}
	}
	first, nonce := claim(created.ID, 0, "", "", 200)
	check(first, old, nonce)
	admin.post("/admin/workflows", next, 200)
	admin.post("/admin/workflows/activate", fields{"sha256": next.SHA256, "previous": ""}, 409)
	admin.post("/admin/workflows/activate", fields{"sha256": next.SHA256, "previous": old.SHA256}, 200)
	replay := a.post("/acquisitions/"+created.ID+"/claim", fields{"schema": 3, "nonce": nonce, "saved": 0}, 200)
	check(replay, old, nonce)
	if replay.Attempt != first.Attempt {
		t.Fatal("lost response replay opened a second attempt")
	}

	path := "/acquisitions/" + created.ID
	interruption := func(out response, saved int) {
		a.post(path+"/events", fields{"type": "interrupted", "attemptId": out.Attempt, "saved": saved, "seq": 1}, 200)
	}
	interruption(first, 1)
	claim(created.ID, 1, first.Attempt, old.SHA256, 409)
	admin.post("/admin/workflows/activate", fields{"sha256": old.SHA256, "previous": next.SHA256}, 200)
	resumed, nonce := claim(created.ID, 1, first.Attempt, old.SHA256, 200)
	check(resumed, old, nonce)
	if resumed.Attempt == first.Attempt || resumed.ID != created.ID {
		t.Fatal("same-workflow resume identity mismatch")
	}

	interruption(resumed, 1)
	admin.post("/admin/workflows/activate", fields{"sha256": next.SHA256, "previous": old.SHA256}, 200)
	newInput := input
	newInput.RequestID, newInput.Replaces, newInput.ExpectedWorkflow, newInput.Target = newID(), created.ID, next.SHA256, 2
	newInput.PreviousAttempt, newInput.PreviousSaved = resumed.Attempt, 1
	replacement := a.post("/acquisitions", newInput, 200)
	fresh, nonce := claim(replacement.ID, 0, "", "", 200)
	check(fresh, next, nonce)
	if !a.get(path, 200).Deleted {
		t.Fatal("the original job could still be resumed")
	}
	claim(created.ID, 1, resumed.Attempt, old.SHA256, 409)

	v := Lead{Subject: "customer", Name: "测试", Profile: "https://www.douyin.com/user/customer",
		Source: "https://www.douyin.com/video/123", CommentID: "comment", Comment: "想报名"}
	a.post(path+"/leads", LeadBatch{first.Attempt, "课程", []Lead{v}}, 200)
	a.get(path+"/leads/"+digest([]byte(v.Subject)), 200)

	admin.post("/admin/workflows/revoke", fields{"sha256": next.SHA256, "previous": next.SHA256}, 200)
	state := a.event(fresh, 1, 0, 200)
	if state.State != "stopping" || state.Seq != 0 {
		t.Fatal("revocation renewed an active workflow")
	}
	a.ack(fresh, 200)

	if os.Getenv("CONTROL_BROWSER_TEST") == "1" {
		ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "node", "testdata/workflow-admin.mjs")
		data, err := json.Marshal(fields{"url": c.http.URL, "token": c.admin, "candidate": old})
		must(t, err)
		cmd.Stdin = bytes.NewReader(data)
		cmd.Stderr = os.Stderr
		must(t, cmd.Run())
	}
}

// Verify the exact locally prepared packages without uploading or activating them.
func TestPreparedScenarioPackages(t *testing.T) {
	dir := os.Getenv("CLAWER_WORKFLOW_DIR")
	if dir == "" {
		t.Skip("run pnpm workflows:prepare and set CLAWER_WORKFLOW_DIR")
	}
	for _, entry := range workflowEntries {
		t.Run(entry, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(dir, entry+".signed.json"))
			must(t, err)
			var item Workflow
			must(t, json.Unmarshal(raw, &item))
			if item.Engine != KeywordWorkflowEngine || !item.Valid(entry) {
				t.Fatal("signed scenario does not match its route")
			}
			for _, other := range workflowEntries {
				if other != entry && item.Valid(other) {
					t.Fatal("accepted a package for a different route")
				}
			}
			item.Source += " "
			if item.Valid(entry) {
				t.Fatal("accepted altered source")
			}
		})
	}
}

func TestScenarioInputRoutes(t *testing.T) {
	for _, entry := range workflowEntries {
		platform, mode, _ := strings.Cut(entry, ".")
		input := Input{Schema: 3, Platform: platform, Mode: mode, RequestID: newID(),
			Target: 1, Filter: "semantic", Workflow: true, KeywordWorkflow: true}
		if !input.valid() {
			t.Errorf("rejected V2 entry %s", entry)
		}
		input.KeywordWorkflow = false
		if input.valid() != (entry == workflowEntry) {
			t.Errorf("wrong V1 availability for %s", entry)
		}
		input.KeywordWorkflow = true
		input.Workflow = false
		if input.valid() {
			t.Errorf("V2 flag accepted without workflow for %s", entry)
		}
		input.Workflow = true
		input.Mode = "verify"
		if input.valid() {
			t.Errorf("accepted non-collection entry for %s", entry)
		}
	}
}

func TestXhsScope(t *testing.T) {
	if !platformLink("https://www.xiaohongshu.com/explore/123", "xhs") ||
		platformLink("https://www.xhs.com/explore/123", "xhs") ||
		platformLink("https://www.xiaohongshu.com/explore/123?xsec_source=test", "xhs") ||
		platformLink("https://www.xiaohongshu.com/explore/123", "douyin") {
		t.Fatal("wrong platform archive scope")
	}
	in := Input{Schema: 3, Platform: "xhs", Mode: "peer", RequestID: newID(), Target: 1, Filter: "semantic"}
	if !in.valid() {
		t.Fatal("signed peer acquisition should be supported")
	}
	for _, mode := range []string{"keyword", "live", "verify"} {
		in.Mode = mode
		if in.valid() {
			t.Fatalf("unexpected xhs mode %q", mode)
		}
	}
	in.Mode, in.Filter = "peer", "none"
	if in.valid() {
		t.Fatal("unfiltered xhs acquisition")
	}
	login := platformLoginRequest{Platform: "xhs", Operation: "verify", Nonce: newID(), Schema: 3}
	if !login.valid() {
		t.Fatal("signed login rejected")
	}
	login.Schema = 2
	if login.valid() {
		t.Fatal("legacy login accepted")
	}
}
