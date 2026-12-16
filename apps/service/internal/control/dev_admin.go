package control

import (
	"bytes"
	"errors"
	"net"
	"net/http"
	"os"
	"sync"
	"time"
	"unicode/utf8"
)

// Desktop authentication and the configured administrator token stay separate.
const DevAdminAddr = "127.0.0.1:17839"

type devAdmin struct {
	mu       sync.Mutex
	password user
	failures attempts
	sessions map[string]int64
}

// EnableDevAdmin is called only at startup, before either listener starts.
func (s *Server) EnableDevAdmin(path string) (http.Handler, error) {
	if s.legacy || s.dev != nil {
		return nil, errors.New("invalid development admin mode")
	}
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 258 {
		return nil, errors.New("development admin password requires a private file (0600)")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	defer clear(raw)
	password := bytes.TrimSuffix(bytes.TrimSuffix(raw, []byte("\n")), []byte("\r"))
	if len(password) < 8 || len(password) > 256 || !utf8.Valid(password) || bytes.ContainsAny(password, "\r\n") {
		return nil, errors.New("invalid development admin password file")
	}
	s.dev = &devAdmin{sessions: make(map[string]int64)}
	setPassword(&s.dev.password, string(password))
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
	if !same(d.password.Hash, hashPassword(password, d.password.Salt)) || name != "admin" {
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
