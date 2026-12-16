package control

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"strings"

	bolt "go.etcd.io/bbolt"
)

// This vocabulary is shared with the desktop. Never accept page text, URLs,
// exception messages, stack contents or script-authored free text as log fields.
//
//go:embed diagnostic-codes.json
var diagnosticJSON []byte
var diagnosticCodes = func() map[string][]string {
	var values map[string][]string
	if err := json.Unmarshal(diagnosticJSON, &values); err != nil {
		panic(err)
	}
	return values
}()

type logStep struct {
	Stage string `json:"stage"`
	Ms    int64  `json:"ms"`
}
type interruption struct {
	Attempt    string    `json:"attemptId"`
	Code       string    `json:"code"`
	Reads      int       `json:"reads"`
	Saved      int       `json:"saved"`
	Verified   bool      `json:"verified"`
	Backfill   bool      `json:"backfill"`
	Steps      []logStep `json:"steps,omitempty"`
	Rule       string    `json:"rule,omitempty"`
	Inspection string    `json:"inspection,omitempty"`
	Source     string    `json:"source,omitempty"`
	Line       int       `json:"line,omitempty"`
}
type interruptionInfo struct {
	interruption
	ID       string `json:"acquisitionId"`
	User     string `json:"userId"`
	Device   string `json:"deviceId"`
	Entry    string `json:"entry"`
	Version  int    `json:"version"`
	Started  int64  `json:"startedAt"`
	Received int64  `json:"receivedAt"`
	State    string `json:"state"`
}

func (in interruption) valid() bool {
	if !validID(in.Attempt) || !slices.Contains(diagnosticCodes["code"], in.Code) ||
		in.Reads < 0 || in.Reads > 100000000 || in.Saved < 0 || in.Line < 0 || in.Line > 524288 || len(in.Steps) > 32 {
		return false
	}
	for key, v := range map[string]string{"rule": in.Rule, "inspection": in.Inspection, "source": in.Source} {
		if v != "" && !slices.Contains(diagnosticCodes[key], v) {
			return false
		}
	}
	var last int64
	for _, step := range in.Steps {
		if step.Ms < last || step.Ms > 86400000 || !slices.Contains(diagnosticCodes["stage"], step.Stage) {
			return false
		}
		last = step.Ms
	}
	return true
}

// A receipt is independent of the job event sequence. A later login on the
// same device can deliver a pending receipt without renewing or resuming a job.
func (s *Server) reportInterruption(w http.ResponseWriter, r *http.Request) {
	var in interruption
	s.run(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		id := r.PathValue("id")
		if !validID(id) || !in.valid() {
			return nil, bad
		}
		var rec record
		if err := load(b, "job/"+id, &rec); err != nil {
			return nil, err
		}
		if rec.Owner != d.id || rec.User != d.userID() {
			return nil, missing
		}
		ack := map[string]string{"attemptId": in.Attempt}
		key := "interruption-receipt/" + id + "/" + in.Attempt
		if ref := b.Get([]byte(key)); ref != nil {
			var existing interruptionInfo
			if err := load(b, string(ref), &existing); err != nil {
				return nil, err
			}
			if !reflect.DeepEqual(existing.interruption, in) {
				return nil, conflict
			}
			return ack, nil
		}
		if in.Saved > rec.Input.Target {
			return nil, bad
		}
		recovered := in.Code == "VERIFICATION_RECOVERED"
		if recovered && (!in.Verified || in.Saved != rec.Input.Target ||
			in.Rule == "" || len(in.Steps) == 0) {
			return nil, bad
		}
		if rec.Attempt != in.Attempt || ((rec.State == "completed") != recovered) {
			return nil, conflict
		}
		seq, err := b.NextSequence()
		if err != nil {
			return nil, err
		}
		path := fmt.Sprintf("interruption/%020d", seq)
		info := interruptionInfo{in, id, rec.User, rec.Owner, rec.Input.Platform + "." + rec.Input.Mode, rec.Version, rec.Issued, now, rec.State}
		if err = save(b, path, info); err != nil {
			return nil, err
		}
		return ack, b.Put([]byte(key), []byte(path))
	})
}

func recentInterruptions(b *bolt.Bucket) ([]interruptionInfo, error) {
	out := []interruptionInfo{}
	c := b.Cursor()
	c.Seek([]byte("interruption0"))
	for k, v := c.Prev(); strings.HasPrefix(string(k), "interruption/") && len(out) < 200; k, v = c.Prev() {
		var row interruptionInfo
		if err := json.Unmarshal(v, &row); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	return out, nil
}
