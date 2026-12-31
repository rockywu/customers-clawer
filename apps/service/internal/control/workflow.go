package control

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

const WorkflowEngine = 1
const KeywordWorkflowEngine = 2
const workflowEntry = "douyin.keyword" // default for pre-routing desktops
var workflowEntries = [...]string{"douyin.keyword", "douyin.peer", "douyin.live", "kuaishou.keyword", "kuaishou.peer", "kuaishou.live", "xhs.peer"}

func validWorkflowEntry(entry string) bool {
	for _, key := range workflowEntries {
		if key == entry {
			return true
		}
	}
	return false
}

const maxWorkflowBytes = 512 * 1024

type WorkflowInfo struct {
	Entry    string `json:"entry"`
	Revision string `json:"revision"`
	Engine   int    `json:"engine"`
	Bytes    int    `json:"bytes"`
	SHA256   string `json:"sha256"`
}
type Workflow struct {
	WorkflowInfo
	Signature string `json:"signature"`
	Source    string `json:"source"`
}
type workflowRelease struct {
	Workflow
	Revoked bool `json:"revoked"`
}

var workflowRevision = regexp.MustCompile(`^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$`)

func (w Workflow) message() string {
	return fmt.Sprintf("clawer-workflow-v1\n%s\n%s\n%d\n%d\n%s", w.Entry, w.Revision, w.Engine, w.Bytes, w.SHA256)
}

func (w *Workflow) Valid(entry string) bool {
	if w == nil || !validWorkflowEntry(entry) || w.Entry != entry || (w.Engine != KeywordWorkflowEngine && (entry != workflowEntry || w.Engine != WorkflowEngine)) ||
		!workflowRevision.MatchString(w.Revision) || w.Bytes < 1 || w.Bytes > maxWorkflowBytes ||
		len(w.Source) != w.Bytes || !utf8.ValidString(w.Source) || digest([]byte(w.Source)) != w.SHA256 {
		return false
	}
	block, _ := pem.Decode(publisherPEM)
	if block == nil {
		return false
	}
	pub, err := x509.ParsePKIXPublicKey(block.Bytes)
	key, ok := pub.(ed25519.PublicKey)
	sig, sigErr := base64.StdEncoding.DecodeString(w.Signature)
	if err != nil || !ok || sigErr != nil || !ed25519.Verify(key, []byte(w.message()), sig) {
		return false
	}
	var file struct {
		SchemaVersion     int
		ID, Name, Version string
		MinEngineVersion  string
		Nodes, Edges      []json.RawMessage
		Inputs, Settings  json.RawMessage
		Handlers, Layout  json.RawMessage
	}
	// Publisher and desktop enforce node contracts with the same parser. Go
	// independently checks the signed bytes, wire limits, and metadata.
	return oneWorkflowJSON(w.Source) && decode([]byte(w.Source), &file) == nil &&
		file.SchemaVersion == 1 && file.ID == entry && file.Version == w.Revision &&
		file.MinEngineVersion == fmt.Sprintf("%d.0.0", w.Engine) && file.Name != "" && len(file.Nodes) >= 2 &&
		len(file.Nodes) <= 128 && len(file.Edges) <= 384 && len(file.Edges) != 0
}

func oneWorkflowJSON(source string) bool {
	d := json.NewDecoder(bytes.NewBufferString(source))
	var read func(int) error
	invalid := errors.New("invalid workflow JSON")
	read = func(depth int) error {
		if depth > 48 {
			return invalid
		}
		token, err := d.Token()
		if err != nil {
			return err
		}
		delim, ok := token.(json.Delim)
		if !ok {
			return nil
		}
		if delim != '{' && delim != '[' {
			return invalid
		}
		keys := map[string]bool{}
		for d.More() {
			if delim == '{' {
				key, err := d.Token()
				k, ok := key.(string)
				if err != nil || !ok || keys[k] || k == "__proto__" || k == "prototype" || k == "constructor" {
					return invalid
				}
				keys[k] = true
			}
			if err := read(depth + 1); err != nil {
				return err
			}
		}
		_, err = d.Token()
		return err
	}
	if read(0) != nil {
		return false
	}
	_, err := d.Token()
	return err == io.EOF
}

func activeWorkflow(b *bolt.Bucket, entry string) string {
	return string(b.Get([]byte("workflow-active/" + entry)))
}

func fetchWorkflow(b *bolt.Bucket, sha string) (*workflowRelease, error) {
	var item workflowRelease
	if err := load(b, "workflow/"+sha, &item); err != nil {
		return nil, err
	}
	if item.SHA256 != sha || item.Revoked || !item.Valid(item.Entry) {
		return nil, unavailable
	}
	return &item, nil
}

func (s *Server) adminWorkflow(w http.ResponseWriter, r *http.Request) {
	actor := s.admin.Name
	if s.adminSession(r, false) {
		actor = "admin"
	} else if s.admin.Hash == "" || r.TLS == nil || bearer(r) == "" || !same(s.admin.Hash, digest([]byte(bearer(r)))) {
		respond(w, nil, problem{403, "admin_required"})
		return
	}
	var upload Workflow
	var request struct{ SHA256, Previous string }
	switch r.Pattern {
	case "POST " + v2 + "/admin/workflows":
		if !readLimited(w, r, &upload, 2*maxWorkflowBytes) {
			return
		}
		if !upload.Valid(upload.Entry) {
			respond(w, nil, bad)
			return
		}
	case "POST " + v2 + "/admin/workflows/activate", "POST " + v2 + "/admin/workflows/revoke":
		if !readRequest(w, r, &request) {
			return
		}
	default:
		if !readRequest(w, r, nil) {
			return
		}
	}
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		entry := workflowEntry
		var item *workflowRelease
		if r.Pattern == "POST "+v2+"/admin/workflows/activate" || r.Pattern == "POST "+v2+"/admin/workflows/revoke" {
			if len(request.SHA256) != 64 {
				return nil, conflict
			}
			var err error
			item, err = fetchWorkflow(b, request.SHA256)
			if err != nil {
				return nil, err
			}
			entry = item.Entry
		}
		previous := activeWorkflow(b, entry)
		var err error
		switch r.Pattern {
		case "POST " + v2 + "/admin/workflows":
			key := []byte("workflow-version/" + upload.Entry + "/" + upload.Revision)
			if prev := b.Get(key); prev != nil {
				if string(prev) != upload.SHA256 {
					return nil, conflict
				}
				return upload.WorkflowInfo, nil
			}
			if err := save(b, "workflow/"+upload.SHA256, workflowRelease{Workflow: upload}); err != nil {
				return nil, err
			}
			if err := b.Put(key, []byte(upload.SHA256)); err != nil {
				return nil, err
			}
			return upload.WorkflowInfo, writeAudit(b, audit{Time: now, Actor: actor, Action: "workflow_upload", Reason: upload.SHA256})
		case "POST " + v2 + "/admin/workflows/activate":
			if previous != request.Previous || previous == request.SHA256 {
				return nil, conflict
			}
			if err = b.Put([]byte("workflow-active/"+entry), []byte(item.SHA256)); err != nil {
				return nil, err
			}
			if err = b.Put([]byte("workflow-enabled/"+entry), []byte{1}); err != nil {
				return nil, err
			}
			return item.WorkflowInfo, writeAudit(b, audit{Time: now, Actor: actor, Action: "workflow_activate", Reason: previous + " -> " + item.SHA256})
		case "POST " + v2 + "/admin/workflows/revoke":
			if previous != request.Previous {
				return nil, conflict
			}
			item.Revoked = true
			if err = save(b, "workflow/"+item.SHA256, item); err != nil {
				return nil, err
			}
			if previous == item.SHA256 {
				if err = b.Delete([]byte("workflow-active/" + entry)); err != nil {
					return nil, err
				}
			}
			return item.WorkflowInfo, writeAudit(b, audit{Time: now, Actor: actor, Action: "workflow_revoke", Reason: item.SHA256})
		default:
			items, err := list[workflowRelease](b, "workflow/")
			if err != nil {
				return nil, err
			}
			versions := make([]map[string]any, 0, len(items))
			for _, item := range items {
				versions = append(versions, map[string]any{"version": item.WorkflowInfo, "revoked": item.Revoked})
			}
			active := make(map[string]string)
			for _, key := range workflowEntries {
				active[key] = activeWorkflow(b, key)
			}
			return map[string]any{"active": previous, "activeByEntry": active, "versions": versions}, nil
		}
	})
	respond(w, value, err)
}
