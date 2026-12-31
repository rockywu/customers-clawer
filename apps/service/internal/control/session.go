package control

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
	"golang.org/x/crypto/argon2"
)

const v2 = "/api/v2"
const sessionTTL = 30 * 60
const lifetime = 7 * 24 * 3600

var (
	controlled = []byte("control-v2")
	denied     = problem{401, "unauthorized"}
	limited    = problem{429, "try_later"}
)

type account struct {
	ID      string `json:"userId"`
	Name    string `json:"username"`
	Enabled bool   `json:"enabled"`
	Version int    `json:"accessVersion"`
	Change  bool   `json:"mustChangePassword"`
}
type user struct {
	account
	Salt, Hash  string
	Development bool `json:"development,omitempty"`
}
type Binding struct {
	User    string `json:"userId"`
	Session string `json:"sessionId"`
	Grant   string `json:"grantId"`
	Thumb   string `json:"keyThumbprint"`
	Version int    `json:"accessVersion"`
}
type sessionInfo struct {
	Binding
	Device     string `json:"deviceId"`
	Started    int64  `json:"startedAt"`
	Issued     int64  `json:"issuedAt"`
	Renewed    int64  `json:"renewedAt"`
	Seen       int64  `json:"lastSeenAt"`
	Until      int64  `json:"sessionUntil"`
	GrantUntil int64  `json:"grantUntil"`
	Revoked    int64  `json:"revokedAt,omitempty"`
	Reason     string `json:"reason,omitempty"`
}
type session struct {
	sessionInfo
	TokenHash, RefreshHash, LastRequest, PublicKey, RotationSalt string
}
type loginResult struct {
	sessionInfo
	Token   string `json:"sessionToken,omitempty"`
	Refresh string `json:"refreshToken,omitempty"`
	Now     int64  `json:"serverTime"`
}

func save(b *bolt.Bucket, key string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return b.Put([]byte(key), data)
}
func load(b *bolt.Bucket, key string, v any) error {
	data := b.Get([]byte(key))
	if data == nil {
		return missing
	}
	return json.Unmarshal(data, v)
}
func header(r *http.Request, key string) string {
	if len(r.Header.Values(key)) != 1 {
		return ""
	}
	return r.Header.Get(key)
}
func bearer(r *http.Request) string {
	token, ok := strings.CutPrefix(header(r, "Authorization"), "Bearer ")
	if !ok || len(token) < 32 || len(token) > 256 {
		return ""
	}
	return token
}
func same(a, b string) bool { return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }
func secret() string        { return newID() + newID() }
func derive(key, label string) string {
	mac := hmac.New(sha256.New, []byte(key))
	mac.Write([]byte(label))
	return hex.EncodeToString(mac.Sum(nil))
}
func (s *Server) enrolled(r *http.Request) (device, bool) {
	token := header(r, "X-Device-Token")
	if len(token) < 32 || len(token) > 256 {
		return device{}, false
	}
	d, ok := s.devices[digest([]byte(token))]
	return d, ok
}

// Re-read inside the same transaction as the operation, including idempotent retries.
func (s *Server) authorize(b *bolt.Bucket, r *http.Request, d *device, now int64, grant bool) (session, error) {
	var ss session
	token := bearer(r)
	id, _, ok := strings.Cut(token, ".")
	if !ok || !validID(id) {
		return ss, denied
	}
	if err := load(b, "session/"+id, &ss); err != nil {
		if errors.Is(err, missing) {
			return ss, denied
		}
		return ss, err
	}
	if !same(ss.TokenHash, digest([]byte(token))) || ss.Device != d.id || ss.Revoked != 0 || now >= ss.Until || now >= ss.GrantUntil || now >= ss.Started+lifetime {
		return ss, denied
	}
	var u user
	if err := load(b, "user/"+ss.User, &u); err != nil {
		return ss, err
	}
	if (u.Development && !s.development()) || !u.Enabled || u.Change || u.Version != ss.Version {
		return ss, denied
	}
	if (grant || len(r.Header.Values("X-Grant-Id")) > 0) && header(r, "X-Grant-Id") != ss.Grant {
		return ss, problem{403, "invalid_grant"}
	}
	key, thumb, err := parseKey(ss.PublicKey)
	if err != nil || thumb != ss.Thumb {
		return ss, errors.New("invalid stored grant")
	}
	d.key = key
	d.auth = &ss
	ss.Seen = now
	return ss, save(b, "session/"+ss.Session, ss)
}

func parseKey(encoded string) (*ecdsa.PublicKey, string, error) {
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		return nil, "", bad
	}
	parsed, err := x509.ParsePKIXPublicKey(raw)
	pub, ok := parsed.(*ecdsa.PublicKey)
	if err != nil || !ok || pub.Curve != elliptic.P256() {
		return nil, "", bad
	}
	canonical, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return nil, "", bad
	}
	return pub, digest(canonical), nil
}

type challenge struct {
	PublicKey, Thumb, Hash string
	Until                  int64
}

func (s *Server) challenge(w http.ResponseWriter, r *http.Request) {
	var in struct {
		PublicKey string `json:"publicKeySpki"`
	}
	s.withDevice(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		pub, thumb, err := parseKey(in.PublicKey)
		if err != nil {
			return nil, err
		}
		for _, registered := range s.devices {
			if registered.key.Equal(pub) {
				return nil, bad
			}
		}
		if b.Get([]byte("used/"+thumb)) != nil {
			return nil, conflict
		}
		proof := secret()
		// Both the pre-enrolled device key and the ephemeral key must be held.
		inner, err := encryptFor(pub, []byte(proof))
		if err != nil {
			return nil, err
		}
		compact, err := encryptFor(d.key, []byte(inner))
		if err != nil {
			return nil, err
		}
		c := challenge{in.PublicKey, thumb, digest([]byte(proof)), now + 120}
		return map[string]any{"challenge": compact, "expiresAt": c.Until, "keyThumbprint": thumb}, save(b, "challenge/"+d.id, c)
	})
}
func bindKey(b *bolt.Bucket, ss *session, proof string, now int64) error {
	var c challenge
	k := "challenge/" + ss.Device
	if err := load(b, k, &c); err != nil {
		if errors.Is(err, missing) {
			return denied
		}
		return err
	}
	if now >= c.Until || !same(c.Hash, digest([]byte(proof))) || b.Get([]byte("used/"+c.Thumb)) != nil {
		return denied
	}
	if err := b.Delete([]byte(k)); err != nil {
		return err
	}
	ss.Grant, ss.Issued, ss.PublicKey, ss.Thumb = newID(), now, c.PublicKey, c.Thumb
	ss.GrantUntil = ss.Until
	return b.Put([]byte("used/"+c.Thumb), []byte{1})
}
func validPassword(p string) bool {
	return utf8.RuneCountInString(strings.TrimSpace(p)) >= 12 && len(p) <= 256
}
func hashPassword(p, salt string) string {
	return hex.EncodeToString(argon2.IDKey([]byte(p), []byte(salt), 3, 64*1024, 1, 32))
}
func setPassword(u *user, p string) {
	var salt [16]byte
	rand.Read(salt[:])
	u.Salt = hex.EncodeToString(salt[:])
	u.Hash = hashPassword(p, u.Salt)
}

type attempts struct {
	Count int
	Until int64
}

// Reserve before hashing so concurrent failures cannot overshoot the cap.
func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	var in struct{ Username, Password, NewPassword, Proof string }
	d, ok := s.enrolled(r)
	if !ok {
		respond(w, nil, denied)
		return
	}
	if !readRequest(w, r, &in) {
		return
	}
	if !validName(in.Username) || len(in.Password) > 256 {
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
	var u user
	limits := []string{"limit/device/" + d.id}
	_, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		if id := b.Get([]byte("name/" + in.Username)); id != nil {
			if err := load(b, "user/"+string(id), &u); err != nil {
				return nil, err
			}
			limits = append(limits, "limit/user/"+u.ID)
		}
		for _, key := range limits {
			var a attempts
			if err := load(b, key, &a); err != nil && !errors.Is(err, missing) {
				return nil, err
			}
			if now >= a.Until {
				a = attempts{Until: now + 60}
			}
			if a.Count >= 5 {
				return nil, limited
			}
			a.Count++
			if err := save(b, key, a); err != nil {
				return nil, err
			}
		}
		return nil, nil
	})
	if err != nil {
		respond(w, nil, err)
		return
	}
	hash := hashPassword(in.Password, u.Salt)
	if u.ID == "" || (u.Development && !s.development()) || !same(hash, u.Hash) {
		respond(w, nil, denied)
		return
	}
	if !u.Enabled {
		respond(w, nil, problem{403, "access_disabled"})
		return
	}
	updated := u
	if u.Change {
		if in.NewPassword == "" {
			respond(w, nil, problem{403, "password_change_required"})
			return
		}
		if !validPassword(in.NewPassword) || in.NewPassword == in.Password {
			respond(w, nil, bad)
			return
		}
		setPassword(&updated, in.NewPassword)
		updated.Change = false
	} else if in.NewPassword != "" {
		respond(w, nil, bad)
		return
	}
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) {
		var current user
		if err := load(b, "user/"+u.ID, &current); err != nil {
			return nil, err
		}
		if current != u {
			return nil, denied
		}
		if u.Change {
			if err := save(b, "user/"+u.ID, updated); err != nil {
				return nil, err
			}
		}
		var ss session
		ss.User, ss.Session, ss.Device, ss.Version = u.ID, newID(), d.id, u.Version
		ss.Started, ss.Seen, ss.Renewed, ss.Until = now, now, now, now+sessionTTL
		if err := bindKey(b, &ss, in.Proof, now); err != nil {
			return nil, err
		}
		token, refresh := ss.Session+"."+secret(), secret()
		ss.TokenHash, ss.RefreshHash = digest([]byte(token)), digest([]byte(refresh))
		for _, key := range limits {
			if err := b.Delete([]byte(key)); err != nil {
				return nil, err
			}
		}
		return loginResult{ss.sessionInfo, token, refresh, now}, save(b, "session/"+ss.Session, ss)
	})
	respond(w, value, err)
}

func (s *Server) sessionRoute(w http.ResponseWriter, r *http.Request) {
	var refresh struct{ RequestID, RefreshToken string }
	var key struct{ Proof string }
	var body any
	switch r.URL.Path {
	case v2 + "/auth/refresh":
		body = &refresh
	case v2 + "/acquisition-grants":
		body = &key
	case v2 + "/auth/logout":
		body = &struct{}{}
	}
	s.withDevice(w, r, body, func(b *bolt.Bucket, d device, now int64) (any, error) {
		ss, err := s.authorize(b, r, &d, now, body == &key)
		if err != nil {
			return nil, err
		}
		var rotated string
		switch body {
		case &refresh:
			if !validID(refresh.RequestID) || len(refresh.RefreshToken) != 64 {
				return nil, bad
			}
			// A lost response can only be recovered for the exact previous request.
			if refresh.RequestID != ss.LastRequest {
				ss.RotationSalt = newID()
			}
			rotated = derive(refresh.RefreshToken, "refresh/"+ss.Session+"/"+refresh.RequestID+"/"+ss.RotationSalt)
			if refresh.RequestID == ss.LastRequest {
				if !same(ss.RefreshHash, digest([]byte(rotated))) {
					return nil, denied
				}
			} else {
				if !same(ss.RefreshHash, digest([]byte(refresh.RefreshToken))) {
					return nil, denied
				}
				ss.RefreshHash, ss.LastRequest = digest([]byte(rotated)), refresh.RequestID
				ss.Renewed, ss.Until = now, min(now+sessionTTL, ss.Started+lifetime)
				ss.GrantUntil = ss.Until
			}
		case &key:
			if _, err := interrupt(b, ss.User, ss.Session); err != nil {
				return nil, err
			}
			if err := bindKey(b, &ss, key.Proof, now); err != nil {
				return nil, err
			}
		case nil:
			return loginResult{sessionInfo: ss.sessionInfo, Now: now}, nil
		default:
			if err := revoke(b, &ss, "主动退出", now); err != nil {
				return nil, err
			}
			return map[string]bool{"loggedOut": true}, nil
		}
		return loginResult{ss.sessionInfo, "", rotated, now}, save(b, "session/"+ss.Session, ss)
	})
}

type transaction func(*bolt.Bucket, int64) (any, error)

func (s *Server) update(fn transaction) (any, error) {
	var v any
	err := s.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(controlled)
		if err != nil {
			return err
		}
		v, err = fn(b, s.now().Unix())
		return err
	})
	return v, err
}
func (s *Server) withDevice(w http.ResponseWriter, r *http.Request, body any, fn operation) {
	d, ok := s.enrolled(r)
	if !ok {
		respond(w, nil, denied)
		return
	}
	if !readRequest(w, r, body) {
		return
	}
	value, err := s.update(func(b *bolt.Bucket, now int64) (any, error) { return fn(b, d, now) })
	respond(w, value, err)
}
