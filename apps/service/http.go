package service

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net/http"
	"regexp"
	"sync"
	"time"
)

type receipt struct {
	digest     [32]byte
	wireDigest [32]byte
	status     int
	response   []byte
	expires    time.Time
}

type server struct {
	model    *MiniMax
	token    string
	mu       sync.Mutex
	receipts map[string]*receipt
	active   int
}

func NewHandler(model *MiniMax, token string) http.Handler {
	s := &server{model: model, token: token, receipts: map[string]*receipt{}}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"status":"ok"}`)
	})
	mux.HandleFunc("POST /api/receipt", s.handle)
	mux.HandleFunc("POST /api/profile", s.handle)
	mux.HandleFunc("POST /api/search", s.handle)
	mux.HandleFunc("POST /api/analyze", s.handle)
	mux.HandleFunc("POST /api/reply", s.handle)
	mux.HandleFunc("POST /api/inbox-reply", s.handle)
	return mux
}

var requestID = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,128}$`)

func failure(w http.ResponseWriter, code int, reason string) {
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(map[string]string{"error": reason})
}

func (s *server) handle(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if s.token == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+s.token)) != 1 {
		failure(w, 401, "unauthorized")
		return
	}
	if media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || media != "application/json" {
		failure(w, 415, "expected_json")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 128<<10))
	if err != nil {
		failure(w, 413, "invalid_body")
		return
	}
	if r.URL.Path == "/api/receipt" {
		s.lookup(w, body, r.Header.Get("X-Model-User"))
		return
	}
	var id, model string
	var work func(context.Context) (any, error)
	var payload any
	if r.URL.Path == "/api/profile" {
		var req profileInput
		if decodeStrict(body, &req) != nil {
			failure(w, 400, "invalid_json")
			return
		}
		id, payload = req.RequestID, req
		work = func(ctx context.Context) (any, error) { return s.model.profile(ctx, req) }
	} else if r.URL.Path == "/api/search" {
		var req searchInput
		if decodeStrict(body, &req) != nil {
			failure(w, 400, "invalid_json")
			return
		}
		id, payload = req.RequestID, req
		work = func(ctx context.Context) (any, error) { return s.model.search(ctx, req) }
	} else if r.URL.Path == "/api/analyze" {
		var req struct {
			LeadInput
			Model string `json:"model"`
		}
		req.Model = MiniMaxFlash
		req.Version = 3
		req.Channel = "manual"
		req.ReplyLimit = 20
		req.Complete = true
		if decodeStrict(body, &req) != nil {
			failure(w, 400, "invalid_json")
			return
		}
		id, model, payload = req.RequestID, req.Model, req
		work = func(ctx context.Context) (any, error) {
			out, err := s.model.Analyze(ctx, model, req.LeadInput)
			if req.Version == 4 {
				return map[string]any{"decisions": out.Decisions}, err
			}
			return out, err
		}
	} else if r.URL.Path == "/api/inbox-reply" {
		var req inboxReplyInput
		if decodeStrict(body, &req) != nil {
			failure(w, 400, "invalid_json")
			return
		}
		id, payload = req.RequestID, req
		work = func(ctx context.Context) (any, error) { return s.model.draftInboxReply(ctx, req.inboxReplyContext) }
	} else {
		var req struct {
			ReplyInput
			Model string `json:"model"`
		}
		req.Model = MiniMaxM4
		if decodeStrict(body, &req) != nil {
			failure(w, 400, "invalid_json")
			return
		}
		id, model, payload = req.RequestID, req.Model, req
		work = func(ctx context.Context) (any, error) { return s.model.DraftReply(ctx, model, req.ReplyInput) }
	}
	if !requestID.MatchString(id) {
		failure(w, 400, "invalid_request_id")
		return
	}
	normalized, err := json.Marshal(payload)
	if err != nil {
		failure(w, 400, "invalid_input")
		return
	}
	key := r.Header.Get("X-Model-User") + r.URL.Path + "/" + id
	digest := sha256.Sum256(normalized)

	// Reserve before invoking the paid API. A lost HTTP response can be read back with the same input.
	s.mu.Lock()
	now := time.Now()
	for k, v := range s.receipts {
		if v.status != 0 && now.After(v.expires) {
			delete(s.receipts, k)
		}
	}
	if previous := s.receipts[key]; previous != nil {
		cached := *previous
		s.mu.Unlock()
		switch {
		case cached.digest != digest:
			failure(w, 409, "request_id_conflict")
		case cached.status == 0:
			failure(w, 409, "in_progress")
		default:
			w.Header().Set("X-Idempotent-Replay", "true")
			w.WriteHeader(cached.status)
			w.Write(cached.response)
		}
		return
	}
	if s.active >= 4 || len(s.receipts) >= 1024 {
		s.mu.Unlock()
		failure(w, 429, "service_busy")
		return
	}
	record := &receipt{digest: digest, wireDigest: sha256.Sum256(body)}
	s.receipts[key] = record
	s.active++
	s.mu.Unlock()

	// A dropped local connection must not discard an already submitted model result.
	// The provider client has its own bounded deadline.
	value, err := work(context.WithoutCancel(r.Context()))
	status := http.StatusOK
	if err != nil {
		switch {
		case errors.Is(err, errInvalid):
			status = 400
		case errors.Is(err, errRate):
			status = 429
		case errors.Is(err, errUnknown):
			status = 504
		default:
			status = 502
		}
		value = map[string]string{"error": err.Error()}
		// These errors originate in the service's fixed error vocabulary. Log
		// no body, request ID, account, prompt, provider response or credential.
		log.Printf("model operation=%s http=%d reason=%s", r.URL.Path, status, err.Error())
	}
	data, marshalErr := json.Marshal(value)
	if marshalErr != nil {
		data = []byte(`{"error":"invalid_model_output"}`)
		status = 502
	}
	s.mu.Lock()
	s.active--
	record.status, record.response, record.expires = status, data, time.Now().Add(15*time.Minute)
	if status == 400 || err == errRate || err == errAuth {
		delete(s.receipts, key)
	}
	s.mu.Unlock()
	w.WriteHeader(status)
	w.Write(data)
}

// A read-only probe cannot reserve a slot or trigger a paid request, even
// after process restart. Bind it to the exact bytes sent by this worker.
func (s *server) lookup(w http.ResponseWriter, body []byte, user string) {
	var probe struct {
		Op     string `json:"op"`
		ID     string `json:"requestId"`
		Digest string `json:"digest"`
	}
	if decodeStrict(body, &probe) != nil || !requestID.MatchString(probe.ID) ||
		(probe.Op != "profile" && probe.Op != "analyze" && probe.Op != "search" && probe.Op != "reply" && probe.Op != "inbox-reply") || len(probe.Digest) != 64 {
		failure(w, 400, "invalid_input")
		return
	}
	s.mu.Lock()
	rec := s.receipts[user+"/api/"+probe.Op+"/"+probe.ID]
	if rec == nil || (rec.status != 0 && !time.Now().Before(rec.expires)) {
		s.mu.Unlock()
		failure(w, 404, "receipt_missing")
		return
	}
	cached := *rec
	s.mu.Unlock()
	if hex.EncodeToString(cached.wireDigest[:]) != probe.Digest {
		failure(w, 409, "request_id_conflict")
	} else if cached.status == 0 {
		failure(w, 409, "in_progress")
	} else {
		w.Header().Set("X-Idempotent-Replay", "true")
		w.WriteHeader(cached.status)
		w.Write(cached.response)
	}
}
