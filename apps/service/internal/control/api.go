// Package control serves versioned, declarative collection jobs. No browser or AI access.
package control

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"unicode/utf8"

	"time"

	bolt "go.etcd.io/bbolt"
)

const root = "/api/v1/acquisitions"
const leaseSeconds = 90

var bucket = []byte("control-v1")

type Server struct {
	db        *bolt.DB
	admin     administrator
	web       *webAdmin
	hashSlots chan struct{}
	legacy    bool
	dir       string
	credentials
	mux *http.ServeMux
	now func() time.Time
}

type Status struct {
	WorkflowSHA      string `json:"workflowSha,omitempty"`
	WorkflowRevision string `json:"workflowRevision,omitempty"`
	ID               string `json:"acquisitionId"`
	Version          int    `json:"version"`
	State            string `json:"state"`
	Attempt          string `json:"attemptId,omitempty"`
	Until            int64  `json:"leaseUntil,omitempty"`
	Seq              int    `json:"seq"`
	Saved            int    `json:"saved"`
	Deleted          bool   `json:"deleted,omitempty"`
}
type record struct {
	Status
	User                 string
	Binding              *Binding
	StopHash             string
	StopUntil, LastEvent int64
	Interrupted          bool
	Input                Input
	Account              string `json:"account,omitempty"`
	Owner                string
	Nonce                string
	Issued               int64
	Last                 Event
}
type Event struct {
	Verified bool   `json:"platformVerified,omitempty"`
	Attempt  string `json:"attemptId"`
	Seq      int    `json:"seq"`
	Type     string `json:"type"`
	Saved    *int   `json:"saved"`
}
type problem struct {
	status int
	code   string
}

func (p problem) Error() string { return p.code }

var (
	bad         = problem{400, "invalid_request"}
	conflict    = problem{409, "state_conflict"}
	missing     = problem{404, "not_found"}
	unavailable = problem{503, "release_unavailable"}
)

func Open(dir, path, signer, devices, admin string) (*Server, error) {
	return openServer(dir, path, signer, devices, admin, "", false)
}

// OpenProduction enables only password sessions for the single administrator.
func OpenProduction(dir, path, signer, devices, password, host string) (*Server, error) {
	if host == "" || password == "" {
		return nil, errors.New("administrator host and password file required")
	}
	return openServer(dir, path, signer, devices, password, host, false)
}

func OpenLegacy(dir, path, signer, devices string) (*Server, error) {
	return openServer(dir, path, signer, devices, "", "", true)
}
func openServer(dir, path, signer, devices, admin, adminHost string, legacy bool) (*Server, error) {
	creds, err := loadCredentials(signer, devices)
	if err != nil {
		return nil, err
	}
	db, err := bolt.Open(path, 0600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		return nil, err
	}
	s := &Server{db: db, dir: dir, credentials: creds, mux: http.NewServeMux(), now: time.Now}
	s.legacy = legacy
	routes := root
	if !legacy {
		if adminHost != "" {
			err = s.enablePassword(admin, adminHost)
		} else {
			err = s.configureAdmin(admin)
		}
		if err != nil {
			db.Close()
			return nil, err
		}
		s.hashSlots = make(chan struct{}, 4)
		routes = v2 + "/acquisitions"
		s.mux.HandleFunc("POST "+v2+"/auth/challenge", s.challenge)
		s.mux.HandleFunc("POST "+v2+"/auth/login", s.login)
		for _, p := range []string{"GET " + v2 + "/me", "POST " + v2 + "/auth/refresh", "POST " + v2 + "/auth/logout", "POST " + v2 + "/acquisition-grants"} {
			s.mux.HandleFunc(p, s.sessionRoute)
		}
		for _, p := range []string{"GET " + v2 + "/admin/programs/{hash}", "GET " + v2 + "/admin/users", "POST " + v2 + "/admin/users", "POST " + v2 + "/admin/users/{id}/reset-password", "PUT " + v2 + "/admin/users/{id}/acquisition-access", "POST " + v2 + "/admin/sessions/{id}/revoke"} {
			s.mux.HandleFunc(p, s.adminRoute)
		}
		s.mux.HandleFunc("GET "+adminPlatformAccountsPath, s.adminRoute)
		s.mux.HandleFunc("PUT "+adminPlatformAccountsPath+"/{id}", s.adminRoute)
		s.mux.HandleFunc("GET "+adminKeywordsPath, s.adminRoute)
		s.mux.HandleFunc("POST "+adminKeywordsPath, s.adminRoute)
		s.mux.HandleFunc("PUT "+adminKeywordsPath+"/{id}", s.adminRoute)
		s.mux.HandleFunc("GET "+adminKeywordStatsPath, s.adminRoute)
		s.mux.HandleFunc("GET "+v2+"/keywords", s.syncKeywords)
		s.mux.HandleFunc("POST "+routes+"/{id}/keywords", s.reportKeywords)
		s.mux.HandleFunc("POST "+routes+"/{id}/stop-ack", s.stopAck)
		s.mux.HandleFunc("POST "+routes+"/{id}/delete", s.deleteAcquisition)
		s.mux.HandleFunc("POST "+routes+"/{id}/interruptions", s.reportInterruption)
		s.mux.HandleFunc("POST "+routes+"/{id}/leads", s.leads)
		s.mux.HandleFunc("GET "+routes+"/{id}/leads/{key}", s.leads)
		s.mux.HandleFunc("POST "+platformLoginPath, s.platformLogin)
		s.mux.HandleFunc("POST "+v2+"/platform-accounts/renew", s.renewLogin)
		s.mux.HandleFunc("POST "+v2+"/platform-accounts/sync", s.syncPlatformAccounts)
		s.mux.HandleFunc("POST "+inboxPath+"/claim", s.claimInbox)
		s.mux.HandleFunc("POST "+inboxPath+"/renew", s.changeInboxLease)
		s.mux.HandleFunc("POST "+inboxPath+"/release", s.changeInboxLease)
		for _, path := range []string{"GET " + v2 + "/admin/workflows", "POST " + v2 + "/admin/workflows", "POST " + v2 + "/admin/workflows/activate", "POST " + v2 + "/admin/workflows/revoke"} {
			s.mux.HandleFunc(path, s.adminWorkflow)
		}
		s.mountUI()
		if adminHost != "" {
			// Nginx auth_request checks the same live device, session and grant as task APIs.
			s.mux.HandleFunc("GET /internal/model-auth", func(w http.ResponseWriter, r *http.Request) {
				s.withDevice(w, r, nil, func(b *bolt.Bucket, d device, now int64) (any, error) {
					ss, err := s.authorize(b, r, &d, now, true)
					if err != nil {
						return nil, err
					}
					w.Header().Set("X-Model-User", ss.User)
					return struct{}{}, nil
				})
			})
		}
	}
	s.mux.HandleFunc("GET "+routes+"/release", s.release)
	s.mux.HandleFunc("POST "+routes, s.create)
	s.mux.HandleFunc("GET "+routes+"/{id}", s.status)
	s.mux.HandleFunc("POST "+routes+"/{id}/claim", s.claim)
	s.mux.HandleFunc("POST "+routes+"/{id}/events", s.events)
	s.mux.HandleFunc("POST "+routes+"/{id}/cancel", s.cancel)
	return s, nil
}
func (s *Server) Close() error { return s.db.Close() }
func setResponseHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Content-Type-Options", "nosniff")
}
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	setResponseHeaders(w)
	if !s.legacy && r.TLS == nil {
		respond(w, nil, problem{426, "https_required"})
		return
	}
	s.mux.ServeHTTP(w, traceContext(r))
}

type operation func(*bolt.Bucket, device, int64) (any, error)

func readRequest(w http.ResponseWriter, r *http.Request, body any) bool {
	return readLimited(w, r, body, 4096)
}
func readLimited(w http.ResponseWriter, r *http.Request, body any, limit int64) bool {
	if r.URL.RawQuery != "" {
		respond(w, nil, bad)
		return false
	}
	if body != nil {
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if media != "application/json" {
			respond(w, nil, problem{415, "expected_json"})
			return false
		}
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if err != nil || !utf8.Valid(data) || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) || decode(data, body) != nil {
			respond(w, nil, bad)
			return false
		}
	}

	if body == nil && (r.ContentLength != 0 || len(r.TransferEncoding) > 0) {
		respond(w, nil, bad)
		return false
	}
	return true
}
func (s *Server) run(w http.ResponseWriter, r *http.Request, body any, op operation) {
	if !s.legacy {
		s.runClientRequest(w, r, body, op)
		return
	}
	d, ok := s.authenticate(r)
	if !ok {
		respond(w, nil, problem{401, "unauthorized"})
		return
	}
	if !readRequest(w, r, body) {
		return
	}
	var value any
	err := s.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(bucket)
		if err != nil {
			return err
		}
		value, err = op(b, d, s.now().Unix())
		return err
	})
	respond(w, value, err)
}
func respond(w http.ResponseWriter, value any, err error) {
	if err != nil {
		p := problem{500, "internal_error"}
		errors.As(err, &p)
		w.WriteHeader(p.status)
		value = map[string]string{"error": p.code}
	}
	_ = json.NewEncoder(w).Encode(value)
}

func versionKey(v int) []byte { return []byte("version/" + strconv.Itoa(v)) }

// Resolve once per creation. Never let the same version number name different scripts.
func (s *Server) current(b *bolt.Bucket) (int, error) {
	p, err := policy(s.dir)
	if err != nil || slices.Contains(p.Revoked, p.Version) {
		return 0, unavailable
	}
	rel, err := loadRelease(s.dir, p.Version)
	if err != nil {
		return 0, unavailable
	}
	data, err := json.Marshal(rel)
	if err != nil {
		return 0, err
	}
	k := versionKey(p.Version)
	if prev := b.Get(k); prev == nil {
		if err = b.Put(k, data); err != nil {
			return 0, err
		}
	} else if !bytes.Equal(prev, data) {
		return 0, problem{409, "version_modified"}
	}
	return p.Version, nil
}
func (d device) userID() string {
	if d.auth == nil {
		return ""
	}
	return d.auth.User
}
func (d device) schema() int {
	if d.auth == nil {
		return 1
	}
	return 2
}
func (s *Server) release(w http.ResponseWriter, r *http.Request) {
	s.run(w, r, nil, func(b *bolt.Bucket, d device, now int64) (any, error) {
		v, err := s.current(b)
		routes := make(map[string]WorkflowInfo)
		for _, entry := range workflowEntries {
			sha := activeWorkflow(b, entry)
			if sha == "" {
				if b.Get([]byte("workflow-enabled/"+entry)) != nil {
					// A revoked route is unavailable, not a request to fall back to JS.
					routes[entry] = WorkflowInfo{Entry: entry}
				}
				continue
			}
			item, fetchErr := fetchWorkflow(b, sha)
			if fetchErr != nil || item.Entry != entry {
				return nil, unavailable
			}
			routes[entry] = item.WorkflowInfo
		}
		legacy := routes[workflowEntry]
		if legacy.Engine == 0 {
			legacy.Engine = WorkflowEngine
		}
		response := map[string]any{"version": v, "schema": d.schema(), "workflowEngine": legacy.Engine, "workflowActive": legacy.SHA256, "workflows": routes}
		if err == nil && d.auth != nil && v >= 2 {
			// An unavailable program catalog disables the optional platform.
			// Legacy workflow routes do not depend on this catalog.
			index, _ := s.programIndex(b, v)
			for _, item := range index {
				if item.Entry == "xhs.peer" && (routes[item.Entry].SHA256 != "" || b.Get([]byte("workflow-enabled/"+item.Entry)) == nil) {
					response["xhsPeer"] = true
				}
			}
		}
		return response, err
	})
}

type createRequest struct {
	Input
	Account json.RawMessage `json:"account"`
}

func (s *Server) create(w http.ResponseWriter, r *http.Request) {
	var in createRequest
	s.run(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		if !in.valid() || (in.Schema == 3 && d.auth == nil) {
			return nil, bad
		}
		var accountID string
		if in.Account != nil {
			if err := json.Unmarshal(in.Account, &accountID); err != nil {
				return nil, missing
			}
			if err := checkPlatformAccount(b, d.userID(), in.Platform, accountID); err != nil {
				return nil, err
			}
		}
		owner := d.id
		if d.auth != nil {
			owner = d.userID() + "/" + owner
		}
		key := []byte("request/" + owner + "/" + in.RequestID)
		if id := b.Get(key); id != nil {
			rec, err := s.get(b, d, string(id), now, readJob)
			if err != nil {
				return nil, err
			}
			if rec.Input != in.Input || rec.Account != accountID {
				return nil, problem{409, "request_id_conflict"}
			}
			return rec.Status, put(b, rec)
		}
		v, err := s.current(b)
		if err != nil {
			return nil, err
		}
		if in.Schema == 3 && (!in.Workflow || in.Platform == "xhs") {
			if _, err := s.program(b, v, in.Platform+"."+in.Mode); err != nil {
				return nil, err
			}
		}
		rec := record{Status: Status{ID: newID(), Version: v, State: "ready"}, Input: in.Input, Account: accountID, Owner: d.id, User: d.userID()}
		if err = b.Put(key, []byte(rec.ID)); err != nil {
			return nil, err
		}
		return rec.Status, put(b, rec)
	})
}
func put(b *bolt.Bucket, rec record) error {
	data, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	return b.Put([]byte("job/"+rec.ID), data)
}

type jobReadMode int

const (
	readJob jobReadMode = iota
	readJobForStop
	readJobForClaim
)

func (s *Server) get(b *bolt.Bucket, d device, id string, now int64, mode jobReadMode) (record, error) {
	var rec record
	if !validID(id) {
		return rec, missing
	}
	data := b.Get([]byte("job/" + id))
	if data == nil {
		return rec, missing
	}
	if err := json.Unmarshal(data, &rec); err != nil {
		return rec, err
	}
	if rec.Owner != d.id || rec.User != d.userID() {
		return rec, missing
	}
	if mode == readJobForClaim && rec.Account != "" {
		if err := checkPlatformAccount(b, d.userID(), rec.Input.Platform, rec.Account); err != nil {
			return rec, err
		}
	}
	if rec.State == "running" && now >= rec.Until {
		if d.auth == nil {
			rec.State = "expired"
		} else {
			rec.pending()
		}
	}
	if mode != readJobForStop && rec.WorkflowSHA != "" && rec.State == "running" {
		var item workflowRelease
		if err := load(b, "workflow/"+rec.WorkflowSHA, &item); err != nil || item.Revoked {
			rec.cancel()
		}
	}
	if mode != readJobForStop && !rec.Deleted && rec.WorkflowSHA == "" && (rec.State == "ready" || rec.State == "running" || rec.State == "expired" || rec.State == "interrupted" || rec.Interrupted) {
		p, err := policy(s.dir)
		if err != nil {
			return rec, unavailable
		}
		if slices.Contains(p.Revoked, rec.Version) {
			rec.cancel()
		}
	}
	return rec, nil
}
func (rec *record) pending() {
	rec.State = "stopping"
	rec.Interrupted = true
}
func (rec *record) cancel() {
	rec.Interrupted = false
	switch rec.State {
	case "running", "expired":
		rec.State = "stopping"
	case "ready", "interrupted":
		rec.State = "cancelled"
	}
}
func (s *Server) status(w http.ResponseWriter, r *http.Request) { s.job(w, r, nil, nil) }
func (s *Server) cancel(w http.ResponseWriter, r *http.Request) {
	s.job(w, r, &struct{}{}, func(_ *bolt.Bucket, _ device, _ int64, rec *record) (any, error) { rec.cancel(); return nil, nil })
}

type deletionRequest struct {
	Attempt string `json:"attemptId"`
}

func (s *Server) deleteAcquisition(w http.ResponseWriter, r *http.Request) {
	var in deletionRequest
	s.job(w, r, &in, func(_ *bolt.Bucket, _ device, _ int64, rec *record) (any, error) {
		if !validID(in.Attempt) {
			return nil, bad
		}
		if rec.Attempt != in.Attempt || rec.State == "running" || rec.State == "completed" {
			return nil, conflict
		}
		// Preserve the observed execution state and permit late archive and stop receipts.
		rec.Deleted = true
		return nil, nil
	})
}

type change func(*bolt.Bucket, device, int64, *record) (any, error)

func (s *Server) job(w http.ResponseWriter, r *http.Request, body any, fn change) {
	s.run(w, r, body, func(b *bolt.Bucket, d device, now int64) (any, error) {
		// Stopping must be possible even when the current release file is unavailable.
		_, cancel := body.(*struct{})
		_, deleting := body.(*deletionRequest)
		event, isEvent := body.(*Event)
		_, claiming := body.(*claimRequest)
		mode := readJob
		if cancel || deleting || (isEvent && event.Type == "stopped") {
			mode = readJobForStop
		} else if claiming {
			mode = readJobForClaim
		}
		rec, err := s.get(b, d, r.PathValue("id"), now, mode)
		if err != nil {
			return nil, err
		}
		var value any
		if fn != nil {
			value, err = fn(b, d, now, &rec)
			if err != nil {
				return nil, err
			}
		}
		if value == nil {
			value = rec.Status
		}
		return value, put(b, rec)
	})
}

type claimRequest struct {
	PreviousAttempt  string `json:"previousAttempt,omitempty"`
	ExpectedWorkflow string `json:"expectedWorkflow,omitempty"`
	Nonce            string `json:"nonce"`
	Schema           int    `json:"schema"`
	Saved            *int   `json:"saved"`
}

type claimResponse struct {
	Status
	Envelope  string `json:"envelope"`
	StopToken string `json:"stopToken,omitempty"`
	StopUntil int64  `json:"stopTokenUntil,omitempty"`
}

func (s *Server) claim(w http.ResponseWriter, r *http.Request) {
	var req claimRequest
	s.job(w, r, &req, func(b *bolt.Bucket, d device, now int64, rec *record) (any, error) {
		if rec.Deleted {
			return nil, conflict
		}
		schema := d.schema()
		if rec.Input.Schema == 3 && d.auth != nil {
			schema = 3
		}
		if !validID(req.Nonce) || req.Schema != schema || (d.auth == nil && req.Saved != nil) ||
			(d.auth != nil && (req.Saved == nil || *req.Saved < rec.Saved || *req.Saved > rec.Input.Target)) {
			return nil, bad
		}
		if d.auth != nil && *req.Saved != rec.Saved {
			if rec.WorkflowSHA == "" || rec.State != "interrupted" || req.PreviousAttempt != rec.Attempt ||
				req.ExpectedWorkflow != rec.WorkflowSHA {
				return nil, bad
			}
			rec.Saved = *req.Saved
		}
		entry := rec.Input.Platform + "." + rec.Input.Mode
		key := []byte("nonce/" + rec.ID + "/" + req.Nonce)
		switch rec.State {
		case "ready", "interrupted", "expired":
			if rec.State == "ready" && rec.Input.Workflow {
				if active := activeWorkflow(b, entry); active != "" {
					item, err := fetchWorkflow(b, active)
					if err != nil {
						return nil, err
					}
					if item.Entry != entry || rec.Input.KeywordWorkflow != (item.Engine == KeywordWorkflowEngine) {
						return nil, problem{409, "workflow_changed"}
					}
					rec.WorkflowSHA, rec.WorkflowRevision = item.SHA256, item.Revision
				} else if rec.Input.KeywordWorkflow || b.Get([]byte("workflow-enabled/"+entry)) != nil {
					return nil, unavailable
				}
			}
			if rec.State == "ready" && rec.Input.Replaces != "" {
				old, err := s.get(b, d, rec.Input.Replaces, now, readJobForStop)
				if err != nil {
					return nil, err
				}
				if old.Deleted || old.WorkflowSHA == "" || (old.State != "interrupted" && old.State != "failed") ||
					old.Input.Platform != rec.Input.Platform || old.Input.Mode != rec.Input.Mode ||
					old.Attempt != rec.Input.PreviousAttempt || rec.Input.PreviousSaved < old.Saved ||
					rec.Input.Target != old.Input.Target-rec.Input.PreviousSaved || old.WorkflowSHA == rec.WorkflowSHA ||
					rec.WorkflowSHA != rec.Input.ExpectedWorkflow {
					return nil, problem{409, "workflow_changed"}
				}
				old.Deleted = true
				old.Saved = rec.Input.PreviousSaved
				if err = put(b, old); err != nil {
					return nil, err
				}
			}
			if rec.WorkflowSHA != "" && rec.State != "ready" {
				if req.PreviousAttempt != rec.Attempt || req.ExpectedWorkflow != rec.WorkflowSHA {
					return nil, conflict
				}
				if activeWorkflow(b, entry) != rec.WorkflowSHA {
					return nil, problem{409, "workflow_changed"}
				}
			}
			if b.Get(key) != nil {
				return nil, problem{409, "nonce_reused"}
			}
			if err := b.Put(key, []byte{1}); err != nil {
				return nil, err
			}
			rec.State, rec.Attempt, rec.Seq = "running", newID(), 0
			rec.Issued, rec.Until, rec.Nonce = now, now+leaseSeconds, req.Nonce
			rec.Last = Event{}
			if d.auth != nil {
				rec.Binding = &d.auth.Binding
				rec.Until = min(rec.Until, d.auth.GrantUntil)
				rec.LastEvent = now
				rec.StopUntil = now + lifetime
			}
		case "running":
			if req.Nonce != rec.Nonce || rec.Seq != 0 || (d.auth != nil && (rec.Binding == nil || *rec.Binding != d.auth.Binding)) {
				return nil, conflict
			}
		default:
			return nil, conflict
		}
		var rel Release
		if rec.WorkflowSHA == "" {
			if err := decode(b.Get(versionKey(rec.Version)), &rel); err != nil {
				return nil, err
			}
		} else if err := b.Put([]byte("workflow-attempt/"+rec.ID+"/"+rec.Attempt), []byte{1}); err != nil {
			return nil, err
		}
		m := Manifest{
			Schema: schema, ID: rec.ID, Attempt: rec.Attempt, Device: d.id, Nonce: req.Nonce,
			Issued: rec.Issued, Expires: rec.Until, Version: rec.Version, Saved: rec.Saved,
			Input: rec.Input, Scripts: rel.scripts(rec.Input),
		}
		if rec.WorkflowSHA != "" {
			item, err := fetchWorkflow(b, rec.WorkflowSHA)
			if err != nil {
				return nil, err
			}
			if item.Entry != entry {
				return nil, unavailable
			}
			m.Workflow = &item.Workflow
			m.Scripts = Scripts{}
		} else if schema == 3 {
			prog, err := s.program(b, rec.Version, rec.Input.Platform+"."+rec.Input.Mode)
			if err != nil {
				return nil, err
			}
			m.Program = prog
		}
		var stopToken string
		if d.auth != nil {
			m.Binding = rec.Binding
			m.GrantUntil = d.auth.GrantUntil
			stopToken = derive(bearer(r), "stop/"+rec.ID+"/"+rec.Attempt)
			rec.StopHash = digest([]byte(stopToken))
		}
		token, err := s.seal(d, m)
		if err != nil {
			return nil, err
		}
		if trace := requestTrace(r); trace != nil {
			trace.Script = m.Scripts
			if m.Program != nil {
				trace.Program = &m.Program.ProgramInfo
			}
			if m.Workflow != nil {
				trace.Workflow = &m.Workflow.WorkflowInfo
			}
			trace.KeyThumbprint = d.auth.Thumb
		}
		return claimResponse{rec.Status, token, stopToken, rec.StopUntil}, nil
	})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	var e Event
	s.job(w, r, &e, func(_ *bolt.Bucket, d device, now int64, rec *record) (any, error) {
		if (d.auth == nil && e.Verified) || !validID(e.Attempt) || e.Seq < 1 || e.Saved == nil || *e.Saved < 0 || *e.Saved > rec.Input.Target {
			return nil, bad
		}
		if d.auth != nil && (rec.Binding == nil || *rec.Binding != d.auth.Binding || e.Type == "stopped") {
			return nil, conflict
		}
		if e.Attempt != rec.Attempt {
			return nil, conflict
		}
		if e.Seq == rec.Seq && rec.Last.Type == e.Type && rec.Last.Verified == e.Verified && *e.Saved == rec.Saved {
			return nil, nil
		}
		if e.Seq != rec.Seq+1 || *e.Saved < rec.Saved {
			return nil, conflict
		}
		if rec.State == "stopping" && e.Type != "stopped" {
			// Never extend the lease, consume sequence or claim physical stop.
			return nil, nil
		}
		if rec.State != "running" && rec.State != "stopping" && !(rec.State == "expired" && e.Type == "stopped") {
			return nil, conflict
		}
		switch e.Type {
		case "progress":
			rec.Until = now + leaseSeconds
			if d.auth != nil {
				rec.Until = min(rec.Until, d.auth.GrantUntil)
			}
		case "completed":
			if *e.Saved != rec.Input.Target {
				return nil, conflict
			}
			rec.State = "completed"
		case "failed", "interrupted":
			rec.State = e.Type
		case "stopped":
			rec.State = "cancelled"
		default:
			return nil, bad
		}
		rec.Last, rec.Seq, rec.Saved = e, e.Seq, *e.Saved
		rec.LastEvent = now
		return nil, nil
	})
}

// A receipt can only confirm a pending stop. It never returns job data.
func (s *Server) stopAck(w http.ResponseWriter, r *http.Request) {
	var in struct{ AttemptID, Type, StopToken string }
	s.withDevice(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		id := r.PathValue("id")
		if !validID(id) || !validID(in.AttemptID) || in.Type != "stopped" {
			return nil, bad
		}
		var rec record
		if err := load(b, "job/"+id, &rec); err != nil {
			return nil, err
		}
		if rec.Owner != d.id || in.AttemptID != rec.Attempt {
			return nil, denied
		}
		if in.StopToken != "" {
			if now >= rec.StopUntil || !same(rec.StopHash, digest([]byte(in.StopToken))) {
				return nil, denied
			}
		} else {
			if _, err := s.authorize(b, r, &d, now, true); err != nil {
				return nil, err
			}
			if rec.User != d.userID() {
				return nil, denied
			}
		}
		ok := map[string]bool{"acknowledged": true}
		if rec.State == "running" && now >= rec.Until {
			rec.pending()
		}
		if rec.State == "running" {
			if p, err := policy(s.dir); err == nil && slices.Contains(p.Revoked, rec.Version) {
				rec.cancel()
			}
		}
		if rec.State == "cancelled" || rec.State == "interrupted" {
			return ok, nil
		}
		if rec.State != "stopping" {
			return nil, conflict
		}
		rec.State = "cancelled"
		if rec.Interrupted {
			rec.State = "interrupted"
			if p, err := policy(s.dir); err == nil && slices.Contains(p.Revoked, rec.Version) {
				rec.cancel()
			}
		}
		rec.Interrupted = false
		rec.LastEvent = now
		return ok, put(b, rec)
	})
}
