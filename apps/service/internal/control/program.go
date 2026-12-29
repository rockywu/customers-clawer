package control

import (
	"bytes"
	"crypto/ed25519"
	"crypto/x509"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	bolt "go.etcd.io/bbolt"
)

// The release key is independent from the online envelope signer.
//
//go:embed publisher.pub
var publisherPEM []byte

type ProgramInfo struct {
	Version   int      `json:"version"`
	Entry     string   `json:"entry"`
	SHA256    string   `json:"sha256"`
	Signature string   `json:"signature"`
	Bytes     int      `json:"bytes"`
	Modules   []string `json:"modules"`
}
type Program struct {
	ProgramInfo
	Code string `json:"code"`
}

func (p ProgramInfo) authentic() bool {
	block, _ := pem.Decode(publisherPEM)
	if block == nil || p.Version < 2 || p.Bytes <= 0 || p.Bytes > 512*1024 || len(p.SHA256) != 64 {
		return false
	}
	pub, err := x509.ParsePKIXPublicKey(block.Bytes)
	key, ok := pub.(ed25519.PublicKey)
	if err != nil || !ok {
		return false
	}
	sig, err := base64.StdEncoding.DecodeString(p.Signature)
	body := fmt.Sprintf("clawer-program-v1\n%d\n%s\n%s", p.Version, p.Entry, p.SHA256)
	return err == nil && ed25519.Verify(key, []byte(body), sig)
}

func (p *Program) Valid(version int, entry string) bool {
	return p != nil && p.Version == version && p.Entry == entry && p.authentic() &&
		len(p.Code) == p.Bytes && digest([]byte(p.Code)) == p.SHA256
}

func (s *Server) programIndex(b *bolt.Bucket, version int) ([]ProgramInfo, error) {
	var index []ProgramInfo
	dir := filepath.Join(s.dir, "releases", strconv.Itoa(version), "programs")
	if readJSON(filepath.Join(dir, "index.json"), &index) != nil || (len(index) != 10 && len(index) != 13) {
		return nil, unavailable
	}
	seen := map[string]bool{}
	for _, p := range index {
		platform, op, _ := strings.Cut(p.Entry, ".")
		xhs := len(index) == 13 && platform == "xhs" && (op == "add" || op == "verify" || op == "peer")
		if p.Version != version || !p.authentic() || seen[p.Entry] || (!xhs && platform != "douyin" && platform != "kuaishou") ||
			(op != "add" && op != "verify" && operations[op] == nil) {
			return nil, unavailable
		}
		seen[p.Entry] = true
	}
	raw, err := json.Marshal(index)
	if err != nil {
		return nil, err
	}
	k := []byte("program-version/" + strconv.Itoa(version))
	if prev := b.Get(k); prev != nil {
		if !bytes.Equal(prev, raw) {
			return nil, problem{409, "version_modified"}
		}
	} else if err = b.Put(k, raw); err != nil {
		return nil, err
	}
	return index, nil
}

// Only use an authenticated index entry for path resolution. History keeps a
// content-addressed copy so later activation cannot change what the admin sees.
func (s *Server) program(b *bolt.Bucket, version int, entry string) (*Program, error) {
	index, err := s.programIndex(b, version)
	if err != nil {
		return nil, err
	}
	for _, info := range index {
		if info.Entry != entry {
			continue
		}
		path := filepath.Join(s.dir, "releases", strconv.Itoa(version), "programs", entry+".js")
		f, err := os.Open(path)
		if err != nil {
			return nil, unavailable
		}
		defer f.Close()
		raw, err := io.ReadAll(io.LimitReader(f, int64(info.Bytes+1)))
		p := &Program{info, string(raw)}
		if err != nil || !p.Valid(version, entry) {
			return nil, unavailable
		}
		key := "program/" + info.SHA256
		if b.Get([]byte(key)) == nil {
			if err = save(b, key, p); err != nil {
				return nil, err
			}
		}
		return p, nil
	}
	return nil, missing
}

func (s *Server) adminProgram(b *bolt.Bucket, r *http.Request) (any, error) {
	hash := r.PathValue("hash")
	if len(hash) != 64 {
		return nil, missing
	}
	var p Program
	if err := load(b, "program/"+hash, &p); err == nil {
		if p.SHA256 != hash || !p.Valid(p.Version, p.Entry) {
			return nil, unavailable
		}
		return p, nil
	} else if err != missing {
		return nil, err
	}
	pol, err := policy(s.dir)
	if err != nil || slices.Contains(pol.Revoked, pol.Version) {
		return nil, unavailable
	}
	index, err := s.programIndex(b, pol.Version)
	if err != nil {
		return nil, err
	}
	for _, info := range index {
		if info.SHA256 == hash {
			return s.program(b, pol.Version, info.Entry)
		}
	}
	return nil, missing
}

type loginLease struct {
	Binding
	Device, Hash    string
	Version         int
	Until, Deadline int64
}

func (s *Server) renewLogin(w http.ResponseWriter, r *http.Request) {
	var in struct{ Ticket, SHA256 string }
	s.run(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		if !validID(in.Ticket) {
			return nil, bad
		}
		key := "login-lease/" + in.Ticket
		var lease loginLease
		if err := load(b, key, &lease); err != nil {
			return nil, err
		}
		if lease.Binding != d.auth.Binding || lease.Device != d.id || lease.Hash != in.SHA256 ||
			now >= lease.Until || now >= lease.Deadline {
			return nil, denied
		}
		pol, err := policy(s.dir)
		if err != nil || slices.Contains(pol.Revoked, lease.Version) {
			return nil, denied
		}
		lease.Until = min(now+leaseSeconds, d.auth.GrantUntil, lease.Deadline)
		return map[string]int64{"leaseMs": (lease.Until - now) * 1000}, save(b, key, lease)
	})
}
