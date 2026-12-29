package control

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"customers-clawer/service/internal/portrait"
	bolt "go.etcd.io/bbolt"
)

// Business records must not go through the admin request or diagnostic logs.
type LeadDetail struct {
	Fit       portrait.Fit `json:"fit,omitzero"`
	Title     string       `json:"title"`
	ContentID string       `json:"contentId"`
	Observed  int64        `json:"observed"`
	Reason    string       `json:"reason"`
	Demand    string       `json:"demand"`
	Scenario  string       `json:"scenario"`
	Score     int          `json:"score"`
	Draft     string       `json:"draft"`
	Channel   string       `json:"channel"`
	Delivery  string       `json:"delivery"`
	Receipt   string       `json:"receipt"`
}
type Lead struct {
	Subject   string     `json:"subject"`
	Name      string     `json:"name"`
	Profile   string     `json:"profile"`
	Source    string     `json:"source"`
	CommentID string     `json:"commentId"`
	Comment   string     `json:"comment"`
	Published string     `json:"published"`
	Detail    LeadDetail `json:"detail"`
}
type LeadBatch struct {
	Attempt string `json:"attemptId"`
	Entry   string `json:"entry"`
	Leads   []Lead `json:"leads"`
}
type archivedLead struct {
	Lead
	Entry, Platform, Mode, Attempt, User, Device string
	Version                                      int
	Stored                                       int64
}

func platformLink(raw, platform string) bool {
	u, err := url.Parse(raw)
	if platform == "xhs" {
		return err == nil && len(raw) <= 8192 && u.Scheme == "https" && u.User == nil &&
			u.Host == "www.xiaohongshu.com" && !strings.ContainsAny(raw, "?#") &&
			(strings.HasPrefix(u.Path, "/user/profile/") || strings.HasPrefix(u.Path, "/explore/"))
	}
	return err == nil && len(raw) <= 8192 && u.Scheme == "https" && u.User == nil && u.Fragment == "" &&
		(u.Host == "www."+platform+".com" || u.Host == "live."+platform+".com")
}
func (v Lead) valid(platform string) bool {
	d := v.Detail
	if platform == "xhs" && (d.ContentID == "" || strings.ContainsAny(v.Subject+d.ContentID, "/%?#\\") ||
		v.Profile != "https://www.xiaohongshu.com/user/profile/"+v.Subject ||
		v.Source != "https://www.xiaohongshu.com/explore/"+d.ContentID ||
		d.Receipt != "" || d.Delivery == "unknown" || d.Delivery == "verified") {
		return false
	}
	if d.Fit != (portrait.Fit{}) && (d.Score == 0 || !d.Fit.Qualifies(v.Comment)) {
		return false
	}
	for _, s := range []string{v.Subject, v.CommentID} {
		if strings.TrimSpace(s) == "" || len(s) > 1024 || strings.ContainsRune(s, 0) {
			return false
		}
	}
	if !platformLink(v.Source, platform) || !platformLink(v.Profile, platform) ||
		len(v.Name) > 4096 || len(v.Published) > 128 || len(v.Comment) > 65536 || len(d.Title) > 8192 || len(d.ContentID) > 1024 ||
		d.Score < 0 || d.Score > 3 || len(d.Demand) > 2048 || len(d.Scenario) > 2048 || len(d.Reason) > 2048 || len(d.Draft) > 2048 || len(d.Receipt) > 1024 {
		return false
	}
	if d.Score > 0 && (strings.TrimSpace(d.Reason) == "" || strings.TrimSpace(d.Demand) == "") {
		return false
	}
	if d.Draft == "" {
		return (d.Delivery == "" || (d.Delivery == "blocked" && d.Score > 0)) && d.Receipt == "" && d.Channel == ""
	}
	return (d.Channel == "comment_reply" || d.Channel == "private_message") &&
		((d.Delivery == "verified" && d.Receipt != "") || ((d.Delivery == "draft" || d.Delivery == "unknown") && d.Receipt == ""))
}
func leadKey(id, subject string) string { return "lead/" + id + "/" + digest([]byte(subject)) }

func archiveBatch(b *bolt.Bucket, rec record, in LeadBatch, now int64) (any, error) {
	if rec.Attempt == "" || (!validID(in.Attempt) || (in.Attempt != rec.Attempt && b.Get([]byte("workflow-attempt/"+rec.ID+"/"+in.Attempt)) == nil)) || len(in.Leads) < 1 || len(in.Leads) > 20 ||
		strings.TrimSpace(in.Entry) == "" || utf8.RuneCountInString(in.Entry) > 2048 {
		return nil, bad
	}
	countKey := "lead-count/" + rec.ID
	var count int
	if b.Get([]byte(countKey)) != nil {
		if err := load(b, countKey, &count); err != nil {
			return nil, err
		}
	}
	for _, v := range in.Leads {
		if !v.valid(rec.Input.Platform) {
			return nil, bad
		}
		key := leadKey(rec.ID, v.Subject)
		if b.Get([]byte(key)) != nil {
			var old archivedLead
			if err := load(b, key, &old); err != nil {
				return nil, err
			}
			if old.Lead != v || old.Entry != in.Entry || old.Attempt != in.Attempt {
				return nil, conflict
			}
			continue
		}
		count++
		if count > rec.Input.Target {
			return nil, conflict
		}
		if err := save(b, key, archivedLead{v, in.Entry, rec.Input.Platform, rec.Input.Mode, in.Attempt, rec.User, rec.Owner, rec.Version, now}); err != nil {
			return nil, err
		}
	}
	if err := save(b, countKey, count); err != nil {
		return nil, err
	}
	data, err := json.Marshal(in)
	return map[string]string{"digest": digest(data)}, err
}
func (s *Server) leads(w http.ResponseWriter, r *http.Request) {
	d, ok := s.enrolled(r)
	if !ok {
		respond(w, nil, denied)
		return
	}
	var in LeadBatch
	var body any
	if r.Method == "POST" {
		body = &in
	}
	if !readLimited(w, r, body, 512<<10) {
		return
	}
	id := r.PathValue("id")
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		if _, e := s.authorize(b, r, &d, now, true); e != nil {
			return nil, e
		}
		rec, e := s.get(b, d, id, now, readJobForStop)
		if e != nil {
			return nil, e
		}
		if r.Method == "POST" {
			return archiveBatch(b, rec, in, now)
		}
		key := r.PathValue("key")
		if len(key) != 64 || strings.Contains(key, "/") {
			return nil, bad
		}
		var row archivedLead
		if e := load(b, "lead/"+id+"/"+key, &row); e != nil {
			return nil, e
		}
		if row.User != rec.User || row.Device != rec.Owner {
			return nil, missing
		}
		return row, nil
	})
	respond(w, value, err)
}
