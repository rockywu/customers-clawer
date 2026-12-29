package control

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type Input struct {
	KeywordWorkflow  bool   `json:"keywordWorkflow,omitempty"`
	PreviousAttempt  string `json:"previousAttempt,omitempty"`
	PreviousSaved    int    `json:"previousSaved,omitempty"`
	Replaces         string `json:"replaces,omitempty"`
	ExpectedWorkflow string `json:"expectedWorkflow,omitempty"`
	Workflow         bool   `json:"workflow,omitempty"`
	Schema           int    `json:"schema,omitempty"`
	RequestID        string `json:"requestId"`
	Platform         string `json:"platform"`
	Mode             string `json:"mode"`
	Target           int    `json:"target"`
	Filter           string `json:"filter"`
}

func (in Input) valid() bool {
	if in.KeywordWorkflow && !in.Workflow {
		return false
	}
	if in.Workflow {
		entry := in.Platform + "." + in.Mode
		if in.Schema != 3 || !validWorkflowEntry(entry) || (!in.KeywordWorkflow && entry != workflowEntry) {
			return false
		}
		// Pre-routing clients can still resume their signed Douyin V2 requests.
		if in.Filter != "semantic" && !(in.KeywordWorkflow && entry == workflowEntry) {
			return false
		}
	}
	fresh := in.Replaces == "" && in.ExpectedWorkflow == "" && in.PreviousAttempt == "" && in.PreviousSaved == 0
	replacement := in.Workflow && validID(in.Replaces) && len(in.ExpectedWorkflow) == 64 &&
		validID(in.PreviousAttempt) && in.PreviousSaved >= 0 && in.PreviousSaved < 10000
	return (fresh || replacement) && (in.Schema == 0 || in.Schema == 3) && validID(in.RequestID) && (in.Platform == "douyin" || in.Platform == "kuaishou" ||
		(in.Platform == "xhs" && in.Mode == "peer" && in.Schema == 3 && in.Filter == "semantic")) &&
		operations[in.Mode] != nil && in.Target >= 1 && in.Target <= 10000 && (in.Filter == "none" || in.Filter == "local_any" || (in.Schema == 3 && in.Filter == "semantic"))
}

type Policy struct {
	Version int   `json:"version"`
	Revoked []int `json:"revoked"`
}

type Step struct {
	Op       string `json:"op"`
	Timeout  int    `json:"timeoutMs"`
	Selector string `json:"selector,omitempty"`
}
type Flow struct {
	Mode  string `json:"mode"`
	Steps []Step `json:"steps"`
}
type Rules struct {
	Platform string            `json:"platform"`
	Keyword  map[string]string `json:"keyword"`
	Peer     map[string]string `json:"peer"`
	Live     map[string]string `json:"live"`
}
type Release struct {
	Version   int              `json:"version"`
	Flows     map[string]Flow  `json:"flows"`
	Platforms map[string]Rules `json:"platforms"`
}
type Scripts struct {
	Flow      Flow              `json:"flow"`
	Selectors map[string]string `json:"selectors"`
}

var operations = map[string][]string{
	"keyword": {"account.verify", "search.submit", "works.list", "work.open", "comments.read", "filter.local", "lead.save"},
	"peer":    {"account.verify", "profile.open", "works.list", "work.open", "comments.read", "filter.local", "lead.save"},
	"live":    {"account.verify", "room.open", "messages.read", "filter.local", "lead.save"},
}

func (r Release) scripts(in Input) Scripts {
	p := r.Platforms[in.Platform]
	selectors := map[string]map[string]string{"keyword": p.Keyword, "peer": p.Peer, "live": p.Live}
	return Scripts{r.Flows[in.Mode], selectors[in.Mode]}
}

func digest(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}
func decode(b []byte, v any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if err := d.Decode(v); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("unexpected trailing data")
	}
	return nil
}
func readJSON(path string, v any) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 65537))
	if err != nil || len(data) > 65536 {
		return errors.New("cannot read config")
	}
	return decode(data, v)
}
func policy(dir string) (Policy, error) {
	var p Policy
	if err := readJSON(filepath.Join(dir, "current.json"), &p); err != nil || p.Version <= 0 || p.Revoked == nil {
		return p, errors.New("invalid publishing policy")
	}
	for _, v := range p.Revoked {
		if v <= 0 {
			return p, errors.New("invalid revoked version")
		}
	}
	return p, nil
}
func validSelectors(m map[string]string, keys ...string) bool {
	if len(m) != len(keys) {
		return false
	}
	for _, k := range keys {
		s := m[k]
		if strings.TrimSpace(s) == "" || len(s) > 512 || strings.ContainsAny(s, "\r\n\x00;{}") || strings.Contains(s, ">>") || strings.Contains(s, "://") {
			return false
		}
	}
	return true
}

// Only a named read-only wait can be inserted before the corresponding operation.
// Required steps cannot be skipped or re-ordered by the publisher.
func validSteps(steps []Step, ops []string) bool {
	i := 0
	for _, op := range ops {
		if i >= len(steps) {
			return false
		}
		if steps[i].Op == "wait.visible" {
			wait := steps[i]
			allowed := map[string]string{"search.submit": "search", "works.list": "cards", "comments.read": "commentButton", "messages.read": "liveRows"}[op]
			if allowed == "" || wait.Selector != allowed || wait.Timeout < 1000 || wait.Timeout > 30000 {
				return false
			}
			i++
		}
		limit := 60000
		if op == "account.verify" {
			limit = 300000
		}
		if i >= len(steps) || steps[i].Op != op || steps[i].Selector != "" || steps[i].Timeout < 1000 || steps[i].Timeout > limit {
			return false
		}
		i++
	}
	return i == len(steps)
}

// ValidFor checks the same restricted instructions on the receiving device.
func (s Scripts) ValidFor(mode string) bool {
	keys := map[string][]string{
		"keyword": {"search", "cards", "commentButton"},
		"peer":    {"cards", "commentButton"},
		"live":    {"liveRows", "liveUser", "liveText"},
	}[mode]
	return len(keys) > 0 && s.Flow.Mode == mode && validSteps(s.Flow.Steps, operations[mode]) && validSelectors(s.Selectors, keys...)
}

func loadRelease(dir string, version int) (Release, error) {
	r := Release{version, map[string]Flow{}, map[string]Rules{}}
	root := filepath.Join(dir, "releases", fmt.Sprint(version))
	for mode, ops := range operations {
		var f Flow
		if err := readJSON(filepath.Join(root, "flows", mode+".json"), &f); err != nil || f.Mode != mode || !validSteps(f.Steps, ops) {
			return r, fmt.Errorf("invalid %s flow", mode)
		}
		r.Flows[mode] = f
	}
	for _, platform := range []string{"douyin", "kuaishou"} {
		var p Rules
		if err := readJSON(filepath.Join(root, "platforms", platform+".json"), &p); err != nil || p.Platform != platform ||
			!validSelectors(p.Keyword, "search", "cards", "commentButton") || !validSelectors(p.Peer, "cards", "commentButton") ||
			!validSelectors(p.Live, "liveRows", "liveUser", "liveText") {
			return r, fmt.Errorf("invalid %s rules", platform)
		}
		r.Platforms[platform] = p
	}
	return r, nil
}
