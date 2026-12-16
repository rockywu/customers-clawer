package control

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"os"
	"sync"
	"time"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

// Desktop authentication and the configured administrator token stay separate.
const DevAdminAddr = "127.0.0.1:17839"

var adminAccounts = []byte("admin-accounts-v1")

type adminPassword struct {
	Salt, Hash string
}

type devAdmin struct {
	mu       sync.Mutex
	db       *bolt.DB
	failures attempts
	sessions map[string]int64
}

// EnableDevAdmin is called only at startup, before either listener starts.
func (s *Server) EnableDevAdmin(path string) (http.Handler, error) {
	if s.legacy || s.dev != nil {
		return nil, errors.New("invalid development admin mode")
	}
	password, err := privatePassword(path, 8)
	if err != nil {
		return nil, err
	}
	defer clear(password)
	// Bootstrap the local administrator only. Software users remain in control-v2.
	if err := s.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(adminAccounts)
		if err != nil {
			return err
		}
		if b.Get([]byte("admin")) != nil {
			var stored adminPassword
			if err := load(b, "admin", &stored); err != nil {
				return err
			}
			if !same(stored.Hash, hashPassword(string(password), stored.Salt)) {
				return errors.New("local administrator password does not match the configured account")
			}
			return nil
		}
		var salt [16]byte
		if _, err := rand.Read(salt[:]); err != nil {
			return err
		}
		record := adminPassword{Salt: hex.EncodeToString(salt[:])}
		record.Hash = hashPassword(string(password), record.Salt)
		return save(b, "admin", record)
	}); err != nil {
		return nil, err
	}
	s.dev = &devAdmin{db: s.db, sessions: make(map[string]int64)}
	s.mux.HandleFunc("POST "+v2+"/admin/login", s.devLogin)
	s.mux.HandleFunc("POST "+v2+"/admin/logout", s.devLogout)

	// Never expose device, software login or acquisition endpoints over HTTP.
	web := http.NewServeMux()
	web.Handle("/admin/", s.mux)
	web.Handle(v2+"/admin/", s.mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		setResponseHeaders(w)
		if r.TLS != nil || !devOrigin(r) {
			respond(w, nil, problem{403, "admin_required"})
			return
		}
		web.ServeHTTP(w, r)
	}), nil
}

func devOrigin(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || host != "127.0.0.1" {
		return false
	}
	scheme, addr := "http://", DevAdminAddr
	if r.TLS != nil {
		scheme, addr = "https://", "127.0.0.1:17837"
	}
	origins := r.Header.Values("Origin")
	return r.Host == addr && (len(origins) == 0 || len(origins) == 1 && origins[0] == scheme+addr)
}

func (s *Server) devLogin(w http.ResponseWriter, r *http.Request) {
	if !devOrigin(r) {
		respond(w, nil, problem{403, "admin_required"})
		return
	}
	var in struct{ Username, Password string }
	if !readRequest(w, r, &in) {
		return
	}
	token, err := s.dev.login(in.Username, in.Password, s.now().Unix())
	respond(w, map[string]string{"token": token}, err)
}

func (d *devAdmin) login(name, password string, now int64) (string, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if now >= d.failures.Until {
		d.failures = attempts{Until: now + 60}
	}
	if d.failures.Count >= 5 {
		return "", limited
	}
	var account adminPassword
	if err := d.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(adminAccounts)
		if b == nil {
			return missing
		}
		return load(b, "admin", &account)
	}); err != nil {
		return "", err
	}
	if !same(account.Hash, hashPassword(password, account.Salt)) || name != "admin" {
		d.failures.Count++
		return "", problem{401, "invalid_admin_login"}
	}
	d.failures = attempts{}
	for key, until := range d.sessions {
		if now >= until {
			delete(d.sessions, key)
		}
	}
	token := secret()
	d.sessions[digest([]byte(token))] = now + int64(8*time.Hour/time.Second)
	return token, nil
}

func (s *Server) devSession(r *http.Request, revoke bool) bool {
	d := s.dev
	if d == nil || !devOrigin(r) || bearer(r) == "" {
		return false
	}
	key := digest([]byte(bearer(r)))
	d.mu.Lock()
	defer d.mu.Unlock()
	until, ok := d.sessions[key]
	valid := ok && s.now().Unix() < until
	if revoke || !valid {
		delete(d.sessions, key)
	}
	return valid
}

func (s *Server) devLogout(w http.ResponseWriter, r *http.Request) {
	if !readRequest(w, r, nil) {
		return
	}
	if !s.devSession(r, true) {
		respond(w, nil, problem{403, "admin_required"})
		return
	}
	respond(w, struct{}{}, nil)
}

func privatePassword(path string, minimum int) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 258 {
		return nil, errors.New("development password requires a private file (0600)")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	defer clear(raw)
	password := bytes.TrimSuffix(bytes.TrimSuffix(raw, []byte("\n")), []byte("\r"))
	if len(password) < minimum || len(password) > 256 || !utf8.Valid(password) || bytes.ContainsAny(password, "\r\n") {
		return nil, errors.New("invalid development password file")
	}
	return bytes.Clone(password), nil
}

func (s *Server) EnsureDevUser(path string) error {
	if s.dev == nil {
		return errors.New("development mode required")
	}
	password, err := privatePassword(path, 7)
	if err != nil {
		return err
	}
	defer clear(password)
	const name = "user"
	_, err = s.update(func(b *bolt.Bucket, now int64) (any, error) {
		key := []byte("name/" + name)
		if id := b.Get(key); id != nil {
			var existing user
			if err := load(b, "user/"+string(id), &existing); err != nil {
				return nil, err
			}
			if !existing.Development || existing.Name != name || existing.ID != string(id) {
				return nil, errors.New("development username is already assigned")
			}
			return nil, nil
		}
		// One-time rename of the previous development seed, never a regular account.
		oldKey := []byte("name/User")
		if id := b.Get(oldKey); id != nil {
			var old user
			if err := load(b, "user/"+string(id), &old); err != nil {
				return nil, err
			}
			if old.Development {
				if old.ID != string(id) || old.Name != "User" || old.Change {
					return nil, conflict
				}
				a := audit{Time: now, Actor: "development", Action: "reset", User: old.ID, Before: old.Version, Reason: "开发账号和密码调整为小写"}
				old.Name = name
				old.Version++
				a.After = old.Version
				setPassword(&old, string(password))
				if err := b.Put(key, []byte(old.ID)); err != nil {
					return nil, err
				}
				if err := b.Delete(oldKey); err != nil {
					return nil, err
				}
				if err := save(b, "user/"+old.ID, old); err != nil {
					return nil, err
				}
				sessions, err := list[session](b, "session/")
				if err != nil {
					return nil, err
				}
				for _, ss := range sessions {
					if ss.User == old.ID && ss.Revoked == 0 {
						ss.disable(a.Reason, now)
						if err := save(b, "session/"+ss.Session, ss); err != nil {
							return nil, err
						}
					}
				}
				a.Affected, err = interrupt(b, old.ID, "")
				if err != nil {
					return nil, err
				}
				return nil, writeAudit(b, a)
			}
		}
		u := user{account: account{ID: newID(), Name: name, Enabled: true, Version: 1}, Development: true}
		setPassword(&u, string(password))
		if err := b.Put(key, []byte(u.ID)); err != nil {
			return nil, err
		}
		if err := save(b, "user/"+u.ID, u); err != nil {
			return nil, err
		}
		return nil, writeAudit(b, audit{Time: now, Actor: "development", Action: "create", User: u.ID, After: 1, Reason: "初始化开发环境桌面账号"})
	})
	return err
}
