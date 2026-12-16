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
	"time"

	bolt "go.etcd.io/bbolt"
)

const root = "/api/v1/acquisitions"
const leaseSeconds = 90

var bucket = []byte("control-v1")

type Server struct {
	db  *bolt.DB
	dir string
	credentials
	mux *http.ServeMux
	now func() time.Time
}

type Status struct {
	ID      string `json:"acquisitionId"`
	Version int    `json:"version"`
	State   string `json:"state"`
	Attempt string `json:"attemptId,omitempty"`
	Until   int64  `json:"leaseUntil,omitempty"`
	Seq     int    `json:"seq"`
	Saved   int    `json:"saved"`
}
type record struct {
	Status
	Input  Input
	Owner  string
	Nonce  string
	Issued int64
	Last   Event
}
type Event struct {
	Attempt string `json:"attemptId"`
	Seq     int    `json:"seq"`
	Type    string `json:"type"`
	Saved   *int   `json:"saved"`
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

func Open(dir, path, signer, devices string) (*Server, error) {
	creds, err := loadCredentials(signer, devices)
	if err != nil {
		return nil, err
	}
	db, err := bolt.Open(path, 0600, &bolt.Options{Timeout: time.Second})
	if err != nil {
		return nil, err
	}
	s := &Server{db: db, dir: dir, credentials: creds, mux: http.NewServeMux(), now: time.Now}
	s.mux.HandleFunc("GET "+root+"/release", s.release)
	s.mux.HandleFunc("POST "+root, s.create)
	s.mux.HandleFunc("GET "+root+"/{id}", s.status)
	s.mux.HandleFunc("POST "+root+"/{id}/claim", s.claim)
	s.mux.HandleFunc("POST "+root+"/{id}/events", s.events)
	s.mux.HandleFunc("POST "+root+"/{id}/cancel", s.cancel)
	return s, nil
}
func (s *Server) Close() error { return s.db.Close() }
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	s.mux.ServeHTTP(w, r)
}

type operation func(*bolt.Bucket, device, int64) (any, error)

func (s *Server) run(w http.ResponseWriter, r *http.Request, body any, op operation) {
	d, ok := s.authenticate(r)
	if !ok {
		respond(w, nil, problem{401, "unauthorized"})
		return
	}
	if r.URL.RawQuery != "" {
		respond(w, nil, bad)
		return
	}
	if body != nil {
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if media != "application/json" {
			respond(w, nil, problem{415, "expected_json"})
			return
		}
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
		if err != nil || !bytes.HasPrefix(bytes.TrimSpace(data), []byte("{")) || decode(data, body) != nil {
			respond(w, nil, bad)
			return
		}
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
func (s *Server) release(w http.ResponseWriter, r *http.Request) {
	s.run(w, r, nil, func(b *bolt.Bucket, d device, now int64) (any, error) {
		v, err := s.current(b)
		return map[string]int{"version": v, "schema": 1}, err
	})
}
func (s *Server) create(w http.ResponseWriter, r *http.Request) {
	var in Input
	s.run(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		if !in.valid() {
			return nil, bad
		}
		key := []byte("request/" + d.id + "/" + in.RequestID)
		if id := b.Get(key); id != nil {
			rec, err := s.get(b, d, string(id), now, false)
			if err != nil {
				return nil, err
			}
			if rec.Input != in {
				return nil, problem{409, "request_id_conflict"}
			}
			return rec.Status, put(b, rec)
		}
		v, err := s.current(b)
		if err != nil {
			return nil, err
		}
		rec := record{Status: Status{ID: newID(), Version: v, State: "ready"}, Input: in, Owner: d.id}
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
func (s *Server) get(b *bolt.Bucket, d device, id string, now int64, stopping bool) (record, error) {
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
	if rec.Owner != d.id {
		return rec, missing
	}
	if rec.State == "running" && now >= rec.Until {
		rec.State = "expired"
	}
	if !stopping && (rec.State == "ready" || rec.State == "running" || rec.State == "expired" || rec.State == "interrupted") {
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
func (rec *record) cancel() {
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

type change func(*bolt.Bucket, device, int64, *record) (any, error)

func (s *Server) job(w http.ResponseWriter, r *http.Request, body any, fn change) {
	s.run(w, r, body, func(b *bolt.Bucket, d device, now int64) (any, error) {
		// Stopping must be possible even when the current release file is unavailable.
		_, cancel := body.(*struct{})
		event, isEvent := body.(*Event)
		rec, err := s.get(b, d, r.PathValue("id"), now, cancel || (isEvent && event.Type == "stopped"))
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

func (s *Server) claim(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Nonce  string `json:"nonce"`
		Schema int    `json:"schema"`
	}
	s.job(w, r, &req, func(b *bolt.Bucket, d device, now int64, rec *record) (any, error) {
		if !validID(req.Nonce) || req.Schema != 1 {
			return nil, bad
		}
		key := []byte("nonce/" + rec.ID + "/" + req.Nonce)
		switch rec.State {
		case "ready", "interrupted", "expired":
			if b.Get(key) != nil {
				return nil, problem{409, "nonce_reused"}
			}
			if err := b.Put(key, []byte{1}); err != nil {
				return nil, err
			}
			rec.State, rec.Attempt, rec.Seq = "running", newID(), 0
			rec.Issued, rec.Until, rec.Nonce = now, now+leaseSeconds, req.Nonce
			rec.Last = Event{}
		case "running":
			if req.Nonce != rec.Nonce || rec.Seq != 0 {
				return nil, conflict
			}
		default:
			return nil, conflict
		}
		var rel Release
		if err := decode(b.Get(versionKey(rec.Version)), &rel); err != nil {
			return nil, err
		}
		m := Manifest{
			Schema: 1, ID: rec.ID, Attempt: rec.Attempt, Device: d.id, Nonce: req.Nonce,
			Issued: rec.Issued, Expires: rec.Until, Version: rec.Version, Saved: rec.Saved,
			Input: rec.Input, Scripts: rel.scripts(rec.Input),
		}
		token, err := s.seal(d, m)
		if err != nil {
			return nil, err
		}
		return struct {
			Status
			Envelope string `json:"envelope"`
		}{rec.Status, token}, nil
	})
}

func (s *Server) events(w http.ResponseWriter, r *http.Request) {
	var e Event
	s.job(w, r, &e, func(_ *bolt.Bucket, _ device, now int64, rec *record) (any, error) {
		if !validID(e.Attempt) || e.Seq < 1 || e.Saved == nil || *e.Saved < 0 || *e.Saved > rec.Input.Target {
			return nil, bad
		}
		if e.Attempt != rec.Attempt {
			return nil, conflict
		}
		if e.Seq == rec.Seq && rec.Last.Type == e.Type && *e.Saved == rec.Saved {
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
		return nil, nil
	})
}
