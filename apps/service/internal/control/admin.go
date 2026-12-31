package control

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

type administrator struct {
	Name string `json:"name"`
	Hash string `json:"tokenSha256"`
}

func validName(v string) bool {
	return v != "" && len(v) <= 80 && strings.TrimSpace(v) == v && !strings.ContainsFunc(v, unicode.IsControl)
}
func (s *Server) configureAdmin(path string) error {
	if err := readJSON(path, &s.admin); err != nil {
		return errors.New("cannot read administrator file")
	}
	val, err := hex.DecodeString(s.admin.Hash)
	_, used := s.devices[s.admin.Hash]
	if !validName(s.admin.Name) || err != nil || len(val) != 32 || hex.EncodeToString(val) != s.admin.Hash || used {
		return errors.New("invalid administrator or reused device credential")
	}
	return nil
}

type audit struct {
	Time       int64    `json:"time"`
	Actor      string   `json:"actor"`
	Action     string   `json:"action"`
	User       string   `json:"userId"`
	Session    string   `json:"sessionId,omitempty"`
	Account    string   `json:"account,omitempty"`
	Reason     string   `json:"reason"`
	Before     int      `json:"before"`
	After      int      `json:"after"`
	Affected   []string `json:"affectedTasks,omitempty"`
	KeywordIDs []string `json:"keywordIds,omitempty"`
	Added      *int     `json:"added,omitempty"`
	Skipped    *int     `json:"skipped,omitempty"`
}

func writeAudit(b *bolt.Bucket, a audit) error {
	seq, err := b.NextSequence()
	if err != nil {
		return err
	}
	return save(b, fmt.Sprintf("audit/%020d", seq), a)
}

// Collect before modifying the bucket. A write may invalidate the cursor.
func list[T any](b *bolt.Bucket, prefix string) ([]T, error) {
	c := b.Cursor()
	p := []byte(prefix)
	out := []T{}
	for k, v := c.Seek(p); bytes.HasPrefix(k, p); k, v = c.Next() {
		var item T
		if err := json.Unmarshal(v, &item); err != nil {
			return nil, err
		}
		out = append(out, item)
	}
	return out, nil
}
func interrupt(b *bolt.Bucket, userID, sessionID string) ([]string, error) {
	return interruptMatching(b, userID, func(rec record) bool { return sessionID == "" || rec.Binding.Session == sessionID })
}
func interruptMatching(b *bolt.Bucket, userID string, matches func(record) bool) ([]string, error) {
	var affected []string
	jobs, err := list[record](b, "job/")
	if err != nil {
		return nil, err
	}
	for _, rec := range jobs {
		if rec.User == userID && rec.Binding != nil && rec.State == "running" && matches(rec) {
			rec.pending()
			affected = append(affected, rec.ID)
			if err := put(b, rec); err != nil {
				return nil, err
			}
		}
	}
	return affected, nil
}
func (ss *session) disable(reason string, now int64) {
	ss.Revoked, ss.Reason = now, reason
	ss.TokenHash, ss.RefreshHash, ss.PublicKey = "", "", ""
	ss.GrantUntil = min(ss.GrantUntil, now)
	ss.Until = min(ss.Until, now)
}
func revoke(b *bolt.Bucket, ss *session, reason string, now int64) error {
	if _, err := interrupt(b, ss.User, ss.Session); err != nil {
		return err
	}
	ss.disable(reason, now)
	return save(b, "session/"+ss.Session, ss)
}
func (s *Server) adminRoute(w http.ResponseWriter, r *http.Request) {
	token := bearer(r)
	actor := s.admin.Name
	if s.adminSession(r, false) {
		actor = "admin"
	} else if s.admin.Hash == "" || r.TLS == nil || token == "" || !same(s.admin.Hash, digest([]byte(token))) {
		respond(w, nil, problem{403, "admin_required"})
		return
	}
	var create struct{ Username, Password string }
	var reset struct{ Password, Reason string }
	var access struct {
		Enabled *bool
		Reason  string
	}
	var kick struct{ Reason string }
	var body any
	var action, reason string
	switch r.Pattern {
	case "GET " + adminPlatformAccountsPath, "PUT " + adminPlatformAccountsPath + "/{id}":
		s.adminPlatformAccounts(w, r, actor)
		return
	case "GET " + adminKeywordsPath, "POST " + adminKeywordsPath, "PUT " + adminKeywordsPath + "/{id}":
		s.adminKeywords(w, r, actor)
		return
	case "GET " + adminKeywordStatsPath:
		if !readRequest(w, r, nil) {
			return
		}
		value, err := s.update(listKeywordStats)
		respond(w, value, err)
		return
	case "GET " + v2 + "/admin/programs/{hash}":
		if !readRequest(w, r, nil) {
			return
		}
		value, err := s.update(func(b *bolt.Bucket, _ int64) (any, error) { return s.adminProgram(b, r) })
		respond(w, value, err)
		return
	case "GET " + v2 + "/admin/users":
	case "POST " + v2 + "/admin/users":
		body = &create
		action = "create"
	case "POST " + v2 + "/admin/users/{id}/reset-password":
		body = &reset
		action = "reset"
	case "PUT " + v2 + "/admin/users/{id}/acquisition-access":
		body = &access
		action = "access"
	case "POST " + v2 + "/admin/sessions/{id}/revoke":
		body = &kick
		action = "revoke"
	default:
		respond(w, nil, missing)
		return
	}
	if !readRequest(w, r, body) {
		return
	}
	id := r.PathValue("id")
	var password user
	switch action {
	case "create":
		if !validName(create.Username) {
			respond(w, nil, bad)
			return
		}
		reason = "后台开户"
	case "reset":
		reason = reset.Reason
	case "access":
		if access.Enabled == nil {
			respond(w, nil, bad)
			return
		}
		reason = access.Reason
	case "revoke":
		reason = kick.Reason
	}
	reason = strings.TrimSpace(reason)
	if action != "" && (reason == "" || utf8.RuneCountInString(reason) > 160 || (action != "create" && !validID(id))) {
		respond(w, nil, bad)
		return
	}
	if action == "reset" || action == "create" {
		p := create.Password
		if action == "reset" {
			p = reset.Password
		}
		if !validPassword(p) {
			respond(w, nil, bad)
			return
		}
		select {
		case s.hashSlots <- struct{}{}:
			defer func() { <-s.hashSlots }()
		default:
			respond(w, nil, limited)
			return
		}
		setPassword(&password, p)
	}
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		if action == "" {
			return s.dashboard(b, now)
		}
		a := audit{Time: now, Actor: actor, Action: action, Reason: reason, User: id}
		var u user
		var ss session
		if action == "revoke" {
			if err := load(b, "session/"+id, &ss); err != nil {
				return nil, err
			}
			if ss.Revoked != 0 {
				return ss.sessionInfo, nil
			}
			a.User, a.Session = ss.User, id
		}
		if action != "create" {
			if err := load(b, "user/"+a.User, &u); err != nil {
				return nil, err
			}
			a.Before = u.Version
		}
		switch action {
		case "create":
			key := []byte("name/" + create.Username)
			if b.Get(key) != nil {
				return nil, problem{409, "username_taken"}
			}
			u = password
			u.account = account{newID(), create.Username, true, 1, true}
			a.User = u.ID
			if err := b.Put(key, []byte(u.ID)); err != nil {
				return nil, err
			}
		case "access", "reset":
			if action == "access" {
				if u.Enabled == *access.Enabled {
					return u.account, nil
				}
				u.Enabled = *access.Enabled
				a.Action = map[bool]string{true: "enable", false: "disable"}[u.Enabled]
			} else {
				u.Salt, u.Hash, u.Change = password.Salt, password.Hash, true
			}
			u.Version++
			sessions, err := list[session](b, "session/")
			if err != nil {
				return nil, err
			}
			for _, item := range sessions {
				if item.User == u.ID && item.Revoked == 0 && item.Until > now {
					item.disable(reason, now)
					if err := save(b, "session/"+item.Session, item); err != nil {
						return nil, err
					}
				}
			}
		case "revoke":
			ss.disable(reason, now)
			if err := save(b, "session/"+id, ss); err != nil {
				return nil, err
			}
		}
		if action != "create" && a.Action != "enable" {
			var err error
			a.Affected, err = interrupt(b, u.ID, a.Session)
			if err != nil {
				return nil, err
			}
		}
		a.After = u.Version
		if err := writeAudit(b, a); err != nil {
			return nil, err
		}
		if action == "revoke" {
			return ss.sessionInfo, nil
		}
		return u.account, save(b, "user/"+u.ID, u)
	})
	respond(w, value, err)
}

type taskInfo struct {
	Verified bool `json:"platformVerified"`
	Status
	User      string `json:"userId"`
	Device    string `json:"deviceId"`
	Session   string `json:"sessionId,omitempty"`
	Platform  string `json:"platform"`
	Account   string `json:"account,omitempty"`
	Target    int    `json:"target"`
	LastEvent int64  `json:"lastEventAt"`
}

func (s *Server) dashboard(b *bolt.Bucket, now int64) (any, error) {
	users, err := list[account](b, "user/")
	if err != nil {
		return nil, err
	}
	sessions, err := list[sessionInfo](b, "session/")
	if err != nil {
		return nil, err
	}
	jobs, err := list[record](b, "job/")
	if err != nil {
		return nil, err
	}
	tasks := []taskInfo{}
	p, policyErr := policy(s.dir)
	for _, job := range jobs {
		if job.State == "running" && policyErr == nil && slices.Contains(p.Revoked, job.Version) {
			job.cancel()
			if err := put(b, job); err != nil {
				return nil, err
			}
		}
		if job.State == "running" && now >= job.Until {
			job.pending()
			if err := put(b, job); err != nil {
				return nil, err
			}
		}
		if job.State != "running" && job.State != "stopping" {
			continue
		}
		tasks = append(tasks, taskInfo{Status: job.Status, User: job.User, Device: job.Owner, Session: job.Binding.Session, Platform: job.Input.Platform, Account: job.Account, Target: job.Input.Target, LastEvent: job.LastEvent, Verified: job.Last.Verified})
	}
	history := []audit{}
	c := b.Cursor()
	c.Seek([]byte("audit0"))
	for k, v := c.Prev(); bytes.HasPrefix(k, []byte("audit/")) && len(history) < 100; k, v = c.Prev() {
		var a audit
		if err := json.Unmarshal(v, &a); err != nil {
			return nil, err
		}
		history = append(history, a)
	}
	requests, err := listClientRequests(b)
	if err != nil {
		return nil, err
	}
	interruptions, err := recentInterruptions(b)
	if err != nil {
		return nil, err
	}
	var programs []ProgramInfo
	if policyErr == nil && !slices.Contains(p.Revoked, p.Version) {
		programs, _ = s.programIndex(b, p.Version)
	}
	return map[string]any{"interruptions": interruptions, "programs": programs, "users": users, "sessions": sessions, "tasks": tasks, "audit": history, "requests": requests, "serverTime": now}, nil
}
