package control

import (
	"encoding/json"
	"net/http"
	"path/filepath"
	"slices"
	"strconv"

	bolt "go.etcd.io/bbolt"
)

const platformLoginPath = v2 + "/platform-accounts/claim"

type platformLoginRequest struct {
	Platform  string `json:"platform"`
	Operation string `json:"operation"`
	Nonce     string `json:"nonce"`
	Schema    int    `json:"schema"`
}

func (in platformLoginRequest) valid() bool {
	return (in.Platform == "douyin" || in.Platform == "kuaishou" || (in.Platform == "xhs" && in.Schema == 3)) &&
		(in.Operation == "add" || in.Operation == "verify") && validID(in.Nonce) && (in.Schema == 2 || in.Schema == 3)
}

type PlatformLoginPlan struct {
	Steps []Step `json:"steps"`
}

func (p PlatformLoginPlan) Valid() bool {
	if len(p.Steps) != 2 {
		return false
	}
	open, verify := p.Steps[0], p.Steps[1]
	return open.Op == "account.open_official_login" && open.Selector == "" &&
		open.Timeout >= 1000 && open.Timeout <= 30000 &&
		verify.Op == "account.verify" && verify.Selector == "" &&
		verify.Timeout >= 1000 && verify.Timeout <= 300000
}

type platformLoginRelease struct {
	Version   int                          `json:"version"`
	Platforms map[string]PlatformLoginPlan `json:"platforms"`
}

type PlatformLoginManifest struct {
	Program *Program `json:"program,omitempty"`
	Ticket  string   `json:"ticket,omitempty"`
	Binding
	Kind      string            `json:"kind"`
	Schema    int               `json:"schema"`
	Device    string            `json:"deviceId"`
	Platform  string            `json:"platform"`
	Operation string            `json:"operation"`
	Nonce     string            `json:"nonce"`
	Version   int               `json:"version"`
	Issued    int64             `json:"issuedAt"`
	Expires   int64             `json:"expiresAt"`
	Script    PlatformLoginPlan `json:"script"`
}

type platformLoginResponse struct {
	Version  int    `json:"version"`
	Expires  int64  `json:"expiresAt"`
	Envelope string `json:"envelope"`
}

func (s *Server) platformLogin(w http.ResponseWriter, r *http.Request) {
	var in platformLoginRequest
	s.run(w, r, &in, func(b *bolt.Bucket, d device, now int64) (any, error) {
		if !in.valid() {
			return nil, bad
		}
		if in.Schema == 3 {
			p, err := policy(s.dir)
			if err != nil || slices.Contains(p.Revoked, p.Version) {
				return nil, unavailable
			}
			program, err := s.program(b, p.Version, in.Platform+"."+in.Operation)
			if err != nil {
				return nil, err
			}
			m := PlatformLoginManifest{Binding: d.auth.Binding, Kind: "platform_account_login", Schema: 3, Device: d.id, Platform: in.Platform,
				Operation: in.Operation, Nonce: in.Nonce, Version: p.Version, Issued: now, Expires: min(now+leaseSeconds, d.auth.GrantUntil),
				Program: program, Ticket: newID()}
			envelope, err := s.seal(d, m)
			if err != nil {
				return nil, err
			}
			lease := loginLease{d.auth.Binding, d.id, program.SHA256, p.Version, m.Expires, now + 330}
			if err = save(b, "login-lease/"+m.Ticket, lease); err != nil {
				return nil, err
			}
			if trace := requestTrace(r); trace != nil {
				trace.Program = &program.ProgramInfo
				trace.KeyThumbprint = d.auth.Thumb
			}
			return platformLoginResponse{p.Version, m.Expires, envelope}, nil
		}
		var rel platformLoginRelease
		if err := readJSON(filepath.Join(s.dir, "account-login.json"), &rel); err != nil ||
			rel.Version < 1 || len(rel.Platforms) != 2 || !rel.Platforms["douyin"].Valid() || !rel.Platforms["kuaishou"].Valid() {
			return nil, unavailable
		}
		key := "account-login-version/" + strconv.Itoa(rel.Version)
		data, err := json.Marshal(rel)
		if err != nil {
			return nil, err
		}
		if previous := b.Get([]byte(key)); previous != nil && digest(previous) != digest(data) {
			return nil, problem{409, "version_modified"}
		}
		if err := b.Put([]byte(key), data); err != nil {
			return nil, err
		}
		manifest := PlatformLoginManifest{
			Binding: d.auth.Binding, Kind: "platform_account_login", Schema: 2, Device: d.id,
			Platform: in.Platform, Operation: in.Operation, Nonce: in.Nonce, Version: rel.Version,
			Issued: now, Expires: min(now+90, d.auth.GrantUntil), Script: rel.Platforms[in.Platform],
		}
		envelope, err := s.seal(d, manifest)
		if err != nil {
			return nil, err
		}
		if trace := requestTrace(r); trace != nil {
			trace.Script = manifest.Script
			trace.KeyThumbprint = d.auth.Thumb
		}
		return platformLoginResponse{rel.Version, manifest.Expires, envelope}, nil
	})
}
