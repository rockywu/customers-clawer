package control

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"

	bolt "go.etcd.io/bbolt"
)

const requestHistoryLimit = 200

type traceKey struct{}

type scriptEnvelopeInfo struct {
	Format       string            `json:"format"`
	Signature    map[string]string `json:"signature"`
	Encryption   map[string]string `json:"encryption"`
	Bytes        int               `json:"bytes"`
	SHA256       string            `json:"sha256"`
	CipherSample string            `json:"cipherSample"`
}

type clientRequest struct {
	Workflow      *WorkflowInfo       `json:"workflow,omitempty"`
	Program       *ProgramInfo        `json:"program,omitempty"`
	ID            string              `json:"id"`
	Time          int64               `json:"time"`
	Kind          string              `json:"kind"`
	Method        string              `json:"method"`
	Path          string              `json:"path"`
	User          string              `json:"userId"`
	Device        string              `json:"deviceId"`
	Status        int                 `json:"status"`
	Request       any                 `json:"request"`
	Response      any                 `json:"response"`
	Script        any                 `json:"script,omitempty"`
	KeyThumbprint string              `json:"keyThumbprint,omitempty"`
	Envelope      *scriptEnvelopeInfo `json:"envelope,omitempty"`
}

func traceContext(r *http.Request) *http.Request {
	path := r.URL.Path
	if r.Method == http.MethodPost && (path == platformLoginPath || path == v2+"/acquisitions" ||
		(strings.HasPrefix(path, v2+"/acquisitions/") && strings.HasSuffix(path, "/claim"))) {
		return r.WithContext(context.WithValue(r.Context(), traceKey{}, &clientRequest{}))
	}
	return r
}
func requestTrace(r *http.Request) *clientRequest {
	trace, _ := r.Context().Value(traceKey{}).(*clientRequest)
	return trace
}

func beginClientRequest(r *http.Request, body any, d device, now int64) *clientRequest {
	var kind, path string
	switch in := body.(type) {
	case *platformLoginRequest:
		kind, path = "platform_account", platformLoginPath
		if !in.valid() {
			body = nil
		}
	case *createRequest:
		kind, path = "acquisition_create", v2+"/acquisitions"
		if !in.valid() {
			body = nil
		} else {
			body = in.Input
		}
	case *claimRequest:
		id := r.PathValue("id")
		if !validID(id) {
			return nil
		}
		kind, path = "acquisition_claim", v2+"/acquisitions/"+id+"/claim"
		if !validID(in.Nonce) || (in.Schema != 2 && in.Schema != 3) || in.Saved == nil || *in.Saved < 0 || *in.Saved > 10000 {
			body = nil
		}
	default:
		return nil
	}
	if body == nil {
		body = map[string]string{"notice": "请求参数无效，未记录请求正文"}
	}
	return &clientRequest{ID: newID(), Time: now, Kind: kind, Method: r.Method, Path: path, Device: d.id, Request: body}
}

func (entry *clientRequest) success(reply any) {
	entry.Status = http.StatusOK
	switch result := reply.(type) {
	case platformLoginResponse:
		entry.Response = map[string]any{"version": result.Version, "expiresAt": result.Expires, "envelope": "已签发"}
		entry.Envelope = describeEnvelope(result.Envelope)
	case claimResponse:
		entry.Response = struct {
			Status
			Envelope  string `json:"envelope"`
			StopUntil int64  `json:"stopTokenUntil,omitempty"`
		}{result.Status, "已签发", result.StopUntil}
		entry.Envelope = describeEnvelope(result.Envelope)
	case Status:
		entry.Response = result
	}
}

func describeEnvelope(compact string) *scriptEnvelopeInfo {
	outer := strings.Split(compact, ".")
	if len(outer) != 3 {
		return nil
	}
	headerRaw, err := base64.RawURLEncoding.DecodeString(outer[0])
	if err != nil {
		return nil
	}
	var signature struct{ Alg, Kid, Typ string }
	if json.Unmarshal(headerRaw, &signature) != nil {
		return nil
	}
	payload, err := base64.RawURLEncoding.DecodeString(outer[1])
	if err != nil {
		return nil
	}
	inner := strings.Split(string(payload), ".")
	if len(inner) != 5 {
		return nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(inner[0])
	if err != nil {
		return nil
	}
	var encryption struct {
		Alg, Enc string
		EPK      struct{ Crv string }
	}
	if json.Unmarshal(raw, &encryption) != nil {
		return nil
	}
	return &scriptEnvelopeInfo{
		Format: "JWS Compact / JWE Compact", Signature: map[string]string{"alg": signature.Alg, "typ": signature.Typ, "kid": signature.Kid},
		Encryption: map[string]string{"alg": encryption.Alg, "enc": encryption.Enc, "crv": encryption.EPK.Crv},
		Bytes:      len(compact), SHA256: digest([]byte(compact)), CipherSample: inner[3][:min(len(inner[3]), 48)] + "…",
	}
}

func storeClientRequest(b *bolt.Bucket, entry *clientRequest) error {
	history, err := b.CreateBucketIfNotExists([]byte("client-requests"))
	if err != nil {
		return err
	}
	sequence, err := history.NextSequence()
	if err != nil {
		return err
	}
	var key [8]byte
	binary.BigEndian.PutUint64(key[:], sequence)
	data, err := json.Marshal(entry)
	if err != nil {
		return err
	}
	if err = history.Put(key[:], data); err != nil {
		return err
	}
	c := history.Cursor()
	first, _ := c.First()
	if first != nil {
		if len(first) != 8 {
			return errors.New("invalid client request sequence")
		}
		oldest := binary.BigEndian.Uint64(first)
		if history.Sequence()-oldest >= requestHistoryLimit {
			return c.Delete()
		}
	}
	return nil
}

func listClientRequests(b *bolt.Bucket) ([]clientRequest, error) {
	list := []clientRequest{}
	history := b.Bucket([]byte("client-requests"))
	if history == nil {
		return list, nil
	}
	c := history.Cursor()
	for key, data := c.Last(); key != nil; key, data = c.Prev() {
		if len(key) != 8 {
			return nil, errors.New("invalid client request sequence")
		}
		var entry clientRequest
		if err := json.Unmarshal(data, &entry); err != nil {
			return nil, err
		}
		if entry.Envelope != nil && entry.Envelope.Bytes == 0 {
			// Normalize records written by the first local preview.
			var previous struct {
				Envelope struct {
					Bytes int `json:"encoding/binary"`
				}
			}
			if err := json.Unmarshal(data, &previous); err != nil {
				return nil, err
			}
			entry.Envelope.Bytes = previous.Envelope.Bytes
		}
		list = append(list, entry)
		if len(list) >= requestHistoryLimit {
			break
		}
	}
	return list, nil
}

func (s *Server) runClientRequest(w http.ResponseWriter, r *http.Request, body any, op operation) {
	d, ok := s.enrolled(r)
	if !ok {
		respond(w, nil, denied)
		return
	}
	if !readRequest(w, r, body) {
		return
	}
	trace := beginClientRequest(r, body, d, s.now().Unix())
	if trace != nil {
		placeholder := requestTrace(r)
		if placeholder != nil {
			*placeholder = *trace
			trace = placeholder
		}
	}
	reply, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		if _, err := s.authorize(b, r, &d, now, true); err != nil {
			return nil, err
		}
		if trace != nil {
			trace.User = d.userID()
		}
		value, err := op(b, d, now)
		if err == nil && trace != nil {
			trace.success(value)
			err = storeClientRequest(b, trace)
		}
		return value, err
	})
	if trace != nil {
		w.Header().Set("X-Request-Id", trace.ID)
		if err != nil {
			p := problem{500, "internal_error"}
			errors.As(err, &p)
			trace.Status = p.status
			trace.Response = map[string]string{"error": p.code}
			trace.Script, trace.Envelope, trace.KeyThumbprint, trace.Program = nil, nil, "", nil
			if _, writeErr := s.update(func(b *bolt.Bucket, _ int64) (any, error) { return nil, storeClientRequest(b, trace) }); writeErr != nil {
				log.Print("could not record a failed client request")
			}
		}
	}
	respond(w, reply, err)
}
