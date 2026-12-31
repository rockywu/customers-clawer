// desktop-session is a private, line-framed child of the desktop application.
// It has no listener. Passwords, device credentials and script keys never go on argv.
package main

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"customers-clawer/service/internal/control"
	jose "github.com/go-jose/go-jose/v4"
)

const base = "https://127.0.0.1:17837/api/v2"
const maxHTTPResponse = 4 << 20

var unavailable = errors.New("无法连接本地授权服务，请检查服务状态。")
var revoked = errors.New("软件会话已失效，请重新登录。")
var workflowChanged = errors.New("脚本版本已变化，请确认是否使用当前版本重新执行剩余目标。")
var invalid = errors.New("无法核验获客授权。")

type session struct {
	control.Binding
	DeviceID, SessionToken, RefreshToken string
	SessionUntil, GrantUntil, ServerTime int64
}
type receipt struct {
	control.Status
	Envelope, StopToken string
}
type claimInput struct {
	control.Input
	Account string `json:"account,omitempty"`
}
type run struct {
	receipt
	deadline          time.Time
	progressUncertain bool
}
type client struct {
	http   *http.Client
	token  string
	device *ecdsa.PrivateKey
	signer ed25519.PublicKey
	temp   *ecdsa.PrivateKey
	auth   session
	next   time.Time
	runs   map[string]*run
}

func read(name string) ([]byte, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	return os.ReadFile(filepath.Join(home, ".config", "codex", "secrets", "customers-clawer-"+name))
}
func connect() (*client, error) {
	cert, err := read("tls.crt")
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(cert) {
		return nil, invalid
	}
	token, err := read("desktop-token")
	if err != nil {
		return nil, err
	}
	raw, err := read("desktop.pem")
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil {
		return nil, invalid
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	key, ok := k.(*ecdsa.PrivateKey)
	if !ok || key.Curve != elliptic.P256() {
		return nil, invalid
	}
	pub, err := read("signing.pub")
	if err != nil {
		return nil, err
	}
	block, _ = pem.Decode(pub)
	if block == nil {
		return nil, invalid
	}
	p, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	signer, ok := p.(ed25519.PublicKey)
	if !ok {
		return nil, invalid
	}
	hc := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return &client{http: hc, device: key, token: string(token), signer: signer, runs: make(map[string]*run)}, nil
}

type fields map[string]any

func (c *client) request(path string, body, out any) error {
	method := "GET"
	var data []byte
	if body != nil {
		method = "POST"
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return invalid
		}
		defer clear(data)
		if path == "/platform-accounts/sync" && len(data) > 64<<10 {
			return invalid
		}
	}
	req, err := http.NewRequest(method, base+path, bytes.NewReader(data))
	if err != nil {
		return invalid
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Device-Token", c.token)
	if c.auth.SessionToken != "" {
		req.Header.Set("Authorization", "Bearer "+c.auth.SessionToken)
		req.Header.Set("X-Grant-Id", c.auth.Grant)
	}
	res, err := c.http.Do(req)
	if err != nil {
		if strings.HasPrefix(path, "/inbox/") {
			return errors.New("network_interrupted")
		}
		return unavailable
	}
	defer res.Body.Close()
	dec := json.NewDecoder(io.LimitReader(res.Body, maxHTTPResponse))
	if res.StatusCode != 200 {
		if res.StatusCode == http.StatusConflict && method == "POST" && strings.HasSuffix(path, "/keywords") {
			return keywordConflict
		}
		var reason struct{ Error string }
		if strings.HasPrefix(path, "/inbox/") {
			_ = dec.Decode(&reason)
			return errors.New(inboxErrorCode(res.StatusCode, reason.Error))
		}
		heartbeat := path == "/me" || path == "/auth/refresh" || path == "/platform-accounts/renew" ||
			strings.HasSuffix(path, "/events") || (method == "GET" && strings.HasPrefix(path, "/acquisitions/") && validID(strings.TrimPrefix(path, "/acquisitions/")))
		if dec.Decode(&reason) != nil {
			if !heartbeat {
				return unavailable
			}
			if res.StatusCode == 401 || res.StatusCode == 403 {
				return revoked
			}
			if res.StatusCode < 500 {
				return invalid
			}
			return unavailable
		}
		switch reason.Error {
		case "workflow_changed":
			return workflowChanged
		case "password_change_required":
			return errors.New("首次登录或密码已重置，请设置新密码。")
		case "access_disabled":
			return errors.New("账号已停用，请联系管理员。")
		case "account_paused":
			return errors.New("该账号已被管理员停用")
		case "try_later":
			return errors.New("登录尝试过于频繁，请稍后再试。")
		}
		if path == "/auth/login" {
			return errors.New("请检查账号、密码或新密码格式。")
		}
		if res.StatusCode == 401 || res.StatusCode == 403 {
			return revoked
		}
		if heartbeat && res.StatusCode >= 500 {
			return unavailable
		}
		return invalid
	}
	if err := dec.Decode(out); err != nil {
		if strings.HasPrefix(path, "/inbox/") {
			return errors.New("interrupted")
		}
		return unavailable
	}
	return nil
}
func decrypt(cipher string, key *ecdsa.PrivateKey) ([]byte, error) {
	obj, err := jose.ParseEncryptedCompact(cipher, []jose.KeyAlgorithm{jose.ECDH_ES}, []jose.ContentEncryption{jose.A256GCM})
	if err != nil {
		return nil, invalid
	}
	raw, err := obj.Decrypt(key)
	if err != nil {
		return nil, invalid
	}
	return raw, nil
}
func id() string { var b [16]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func (c *client) login(in command) error {
	if c.auth.SessionToken != "" {
		return invalid
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return invalid
	}
	raw, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		return invalid
	}
	var challenge struct{ Challenge string }
	if err := c.request("/auth/challenge", fields{"publicKeySpki": base64.StdEncoding.EncodeToString(raw)}, &challenge); err != nil {
		return err
	}
	inner, err := decrypt(challenge.Challenge, c.device)
	if err != nil {
		return err
	}
	proof, err := decrypt(string(inner), key)
	if err != nil {
		return err
	}
	defer clear(proof)
	var ss session
	if err := c.request("/auth/login", fields{"username": in.Username, "password": in.Password, "newPassword": in.NewPassword, "proof": string(proof)}, &ss); err != nil {
		return err
	}
	hash := sha256.Sum256(raw)
	if ss.Thumb != hex.EncodeToString(hash[:]) || ss.SessionToken == "" || ss.RefreshToken == "" || ss.GrantUntil <= ss.ServerTime {
		return invalid
	}
	c.temp, c.auth, c.next = key, ss, time.Now().Add(10*time.Minute)
	return nil
}
func (c *client) check() error {
	var ss session
	if time.Now().Before(c.next) {
		if err := c.request("/me", nil, &ss); err != nil {
			return err
		}
		ss.RefreshToken = c.auth.RefreshToken
	} else {
		req := fields{"requestId": id(), "refreshToken": c.auth.RefreshToken}
		err := c.request("/auth/refresh", req, &ss)
		if err == unavailable {
			err = c.request("/auth/refresh", req, &ss)
		}
		if err != nil {
			return err
		}
		c.next = time.Now().Add(10 * time.Minute)
	}
	if ss.Binding != c.auth.Binding || ss.DeviceID != c.auth.DeviceID || ss.RefreshToken == "" || ss.GrantUntil <= ss.ServerTime {
		return revoked
	}
	ss.SessionToken = c.auth.SessionToken
	c.auth = ss
	return nil
}
func (c *client) platformLogin(in command, reply fields) error {
	if (in.Platform != "douyin" && in.Platform != "kuaishou" && in.Platform != "xhs") || (in.Mode != "add" && in.Mode != "verify") {
		return invalid
	}
	nonce := id()
	started := time.Now()
	var response struct {
		Version   int
		ExpiresAt int64
		Envelope  string
	}
	if err := c.request("/platform-accounts/claim", fields{"schema": 3, "platform": in.Platform, "operation": in.Mode, "nonce": nonce}, &response); err != nil {
		return err
	}
	signed, err := jose.ParseSignedCompact(response.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
	if err != nil {
		return invalid
	}
	ciphertext, err := signed.Verify(c.signer)
	if err != nil {
		return invalid
	}
	plaintext, err := decrypt(string(ciphertext), c.temp)
	if err != nil {
		return err
	}
	defer clear(plaintext)
	var manifest control.PlatformLoginManifest
	if json.Unmarshal(plaintext, &manifest) != nil || manifest.Binding != c.auth.Binding || manifest.Device != c.auth.DeviceID ||
		manifest.Kind != "platform_account_login" || manifest.Schema != 3 || manifest.Platform != in.Platform ||
		manifest.Operation != in.Mode || manifest.Nonce != nonce || manifest.Version != response.Version || manifest.Version < 1 ||
		manifest.Expires != response.ExpiresAt || manifest.Expires > c.auth.GrantUntil ||
		manifest.Expires-manifest.Issued > 90 || manifest.Expires <= manifest.Issued || len(manifest.Ticket) != 32 || !manifest.Program.Valid(manifest.Version, in.Platform+"."+in.Mode) {
		return invalid
	}
	deadline := started.Add(time.Duration(manifest.Expires-manifest.Issued-1) * time.Second)
	if !deadline.After(time.Now()) {
		return invalid
	}
	reply["scriptVersion"] = manifest.Version
	reply["leaseMs"] = time.Until(deadline).Milliseconds()
	reply["scripts"] = manifest.Program
	reply["ticket"] = manifest.Ticket
	return nil
}

func (c *client) workflowFor(in command) (control.WorkflowInfo, error) {
	var release struct {
		WorkflowEngine int
		WorkflowActive string
		Workflows      map[string]control.WorkflowInfo
	}
	if err := c.request("/acquisitions/release", nil, &release); err != nil {
		return control.WorkflowInfo{}, err
	}
	entry := in.Platform + "." + in.Mode
	if release.Workflows == nil && entry == "douyin.keyword" {
		return control.WorkflowInfo{Entry: entry, Engine: release.WorkflowEngine, SHA256: release.WorkflowActive}, nil
	}
	route, ok := release.Workflows[entry]
	if ok && (route.Entry != entry || len(route.SHA256) != 64 || (route.Engine != control.KeywordWorkflowEngine && !(entry == "douyin.keyword" && route.Engine == control.WorkflowEngine))) {
		return route, unavailable
	}
	return route, nil
}

func (c *client) claim(in command, reply fields) error {
	if in.Filter != "semantic" || c.runs[in.runKey()] != nil || (in.Account != "" && !validID(in.Account)) {
		return invalid
	}
	input := control.Input{Schema: 3, RequestID: in.RequestID, Platform: in.Platform, Mode: in.Mode, Target: in.Target, Filter: in.Filter}
	if input.RequestID == "" {
		input.RequestID = id()
	}
	var created control.Status
	resuming := in.AcquisitionID != ""
	if in.AllowKeywordWorkflow || in.AllowWorkflow || resuming {
		route, err := c.workflowFor(in)
		if err != nil {
			return err
		}
		input.KeywordWorkflow = in.AllowKeywordWorkflow && route.Engine == control.KeywordWorkflowEngine && route.SHA256 != ""
		input.Workflow = input.KeywordWorkflow || (route.Engine == control.WorkflowEngine && in.AllowWorkflow)
		reply["currentWorkflow"] = route.SHA256
		if (resuming || in.Replaces != "") && (!input.Workflow || route.SHA256 != in.WorkflowSHA) {
			return workflowChanged
		}
		if in.Replaces != "" {
			input.Replaces, input.ExpectedWorkflow = in.Replaces, in.WorkflowSHA
			input.PreviousAttempt, input.PreviousSaved = in.AttemptID, in.PreviousSaved
			if _, err := c.settleStop(in.Replaces, in.AttemptID, ""); err != nil {
				return err
			}
		}
	}
	if resuming {
		if !input.Workflow || len(in.WorkflowSHA) != 64 || len(in.AttemptID) != 32 {
			return invalid
		}
		var err error
		created, err = c.settleStop(in.AcquisitionID, in.AttemptID, in.WorkflowSHA)
		if err != nil {
			return err
		}
	} else {
		if err := c.request("/acquisitions", claimInput{input, in.Account}, &created); err != nil {
			return err
		}
	}
	nonce := in.Nonce
	if nonce == "" {
		nonce = id()
	}
	var job receipt
	start := time.Now()
	body := fields{"schema": 3, "nonce": nonce, "saved": in.Saved}
	if resuming {
		body["previousAttempt"], body["expectedWorkflow"] = in.AttemptID, in.WorkflowSHA
	}
	if err := c.request("/acquisitions/"+created.ID+"/claim", body, &job); err != nil {
		// A lost response may already have committed a new attempt.
		if err != unavailable {
			return err
		}
		if err = c.request("/acquisitions/"+created.ID+"/claim", body, &job); err != nil {
			return err
		}
	}
	signed, err := jose.ParseSignedCompact(job.Envelope, []jose.SignatureAlgorithm{jose.EdDSA})
	if err != nil {
		return invalid
	}
	ciphertext, err := signed.Verify(c.signer)
	if err != nil {
		return invalid
	}
	data, err := decrypt(string(ciphertext), c.temp)
	if err != nil {
		return err
	}
	defer clear(data)
	var m struct {
		control.Manifest
		Input claimInput `json:"input"`
	}
	if json.Unmarshal(data, &m) != nil || m.Binding == nil || *m.Binding != c.auth.Binding || m.Device != c.auth.DeviceID ||
		m.Schema != 3 || m.ID != created.ID || m.ID != job.ID || m.Attempt != job.Attempt || m.Version != created.Version || m.Nonce != nonce ||
		m.Input.Input != input || (m.Input.Account != "" && m.Input.Account != in.Account) || m.Saved != in.Saved ||
		m.Expires != job.Until || m.Expires > c.auth.GrantUntil || m.GrantUntil != c.auth.GrantUntil ||
		m.Expires-m.Issued > 90 || job.StopToken == "" {
		return invalid
	}
	if m.Workflow != nil {
		if !input.Workflow || input.KeywordWorkflow != (m.Workflow.Engine == control.KeywordWorkflowEngine) || m.Program != nil || !m.Workflow.Valid(in.Platform+"."+in.Mode) ||
			m.Workflow.SHA256 != job.WorkflowSHA || m.Workflow.Revision != job.WorkflowRevision ||
			(in.WorkflowSHA != "" && in.WorkflowSHA != m.Workflow.SHA256) {
			return invalid
		}
		reply["scripts"] = m.Workflow
		reply["workflowSha"] = m.Workflow.SHA256
		reply["workflowRevision"] = m.Workflow.Revision
	} else {
		if input.KeywordWorkflow || in.WorkflowSHA != "" || job.WorkflowSHA != "" || !m.Program.Valid(m.Version, in.Platform+"."+in.Mode) {
			return invalid
		}
		reply["scripts"] = m.Program
	}
	deadline := start.Add(time.Duration(m.Expires-m.Issued-1) * time.Second)
	if !deadline.After(time.Now()) {
		return invalid
	}
	job.Envelope = ""
	c.runs[in.runKey()] = &run{receipt: job, deadline: deadline}
	reply["scriptVersion"] = m.Version
	reply["leaseMs"] = time.Until(deadline).Milliseconds()
	reply["acquisitionId"] = job.ID
	reply["attemptId"] = job.Attempt
	return nil
}

func validID(value string) bool {
	raw, err := hex.DecodeString(value)
	return err == nil && len(raw) == 16
}

// A lost claim may already have advanced the attempt. Only a resume with
// the same workflow and original nonce may retry it, never acknowledge it.
func (c *client) settleStop(id, attempt, resumeSHA string) (control.Status, error) {
	var s control.Status
	if !validID(id) || !validID(attempt) {
		return s, invalid
	}
	path := "/acquisitions/" + id
	for read := 0; ; read++ {
		s = control.Status{}
		if err := c.request(path, nil, &s); err != nil {
			return s, err
		}
		if s.ID != id || s.Deleted || (resumeSHA != "" && s.WorkflowSHA != resumeSHA) ||
			(s.Attempt != attempt && (resumeSHA == "" || read != 0)) {
			return s, invalid
		}
		if s.State != "stopping" || s.Attempt != attempt || read != 0 {
			return s, nil
		}
		var ack struct{ Acknowledged bool }
		if err := c.request(path+"/stop-ack", fields{"attemptId": attempt, "type": "stopped"}, &ack); err != nil {
			return s, err
		}
		if !ack.Acknowledged {
			return s, invalid
		}
		// Re-read the authenticated status once, even after a positive ack.
	}
}

func (c *client) reconcileStop(in command, reply fields) error {
	s, err := c.settleStop(in.AcquisitionID, in.AttemptID, "")
	if err != nil {
		return err
	}
	switch s.State {
	case "cancelled", "interrupted", "completed", "failed":
		reply["attemptId"], reply["exitState"], reply["saved"] = s.Attempt, s.State, s.Saved
		return nil
	case "running", "stopping":
		// An active lease is not evidence of a stopped task.
		return nil
	default:
		return invalid
	}
}

func (c *client) event(in command, reply fields) error {
	job := c.runs[in.runKey()]
	if job == nil {
		return invalid
	}
	path := "/acquisitions/" + job.ID
	if in.Op == "finish" {
		defer delete(c.runs, in.runKey())
		if !in.Clean {
			return errors.New("进程停止状态待核对。")
		}
		if in.State == "stopped" && (job.WorkflowSHA == "" || in.Cancel || !time.Now().Before(job.deadline)) {
			if in.Cancel {
				var status control.Status
				if err := c.request(path+"/cancel", fields{}, &status); err != nil && err != revoked {
					return err
				}
			}
			return c.request(path+"/stop-ack", fields{"attemptId": job.Attempt, "type": "stopped", "stopToken": job.StopToken}, &fields{})
		}
	}
	if !time.Now().Before(job.deadline) {
		return invalid
	}
	// A timed-out POST may already have advanced the sequence. A status
	// read never renews the local lease, nor acknowledges a physical stop.
	if job.progressUncertain {
		var current control.Status
		if err := c.request(path, nil, &current); err != nil {
			return err
		}
		if current.ID != job.ID || current.Attempt != job.Attempt || current.Deleted ||
			current.WorkflowSHA != job.WorkflowSHA || current.WorkflowRevision != job.WorkflowRevision || current.Version != job.Version ||
			current.Seq < job.Seq || current.Seq > job.Seq+1 || current.Saved < job.Saved || current.Saved > in.Saved {
			return invalid
		}
		if current.State == "stopping" && in.Op == "progress" {
			reply["stopPending"] = true
			return nil
		}
		if current.State != "running" || !time.Now().Before(job.deadline) {
			return invalid
		}
		job.Status = current
		job.progressUncertain = false
	}
	kind := "progress"
	if in.Op == "finish" {
		kind = "failed"
		if job.WorkflowSHA != "" {
			kind = "interrupted"
		}
		if in.State == "done" {
			kind = "completed"
		}
	}
	var status control.Status
	start := time.Now()
	err := c.request(path+"/events", fields{"attemptId": job.Attempt, "seq": job.Seq + 1, "saved": in.Saved, "platformVerified": in.Verified, "type": kind}, &status)
	if err != nil {
		job.progressUncertain = kind == "progress" && err == unavailable
		return err
	}
	if kind == "progress" && status.ID == job.ID && status.Attempt == job.Attempt &&
		status.Seq == job.Seq && status.State == "stopping" {
		reply["stopPending"] = true
		return nil
	}
	if status.ID != job.ID || status.Attempt != job.Attempt || status.Seq != job.Seq+1 ||
		status.Saved != in.Saved || status.Deleted || status.Version != job.Version ||
		status.WorkflowSHA != job.WorkflowSHA || status.WorkflowRevision != job.WorkflowRevision ||
		(kind == "progress" && (status.State != "running" || !time.Now().Before(job.deadline))) ||
		(kind != "progress" && status.State != kind) {
		return invalid
	}
	if in.Op == "finish" {
		reply["attemptId"], reply["exitState"] = status.Attempt, status.State
	}
	job.Status = status
	// The preceding online check provided an upper bound on server-side time remaining.
	job.deadline = start.Add(time.Duration(min(90, status.Until-c.auth.ServerTime)-1) * time.Second)
	reply["leaseMs"] = time.Until(job.deadline).Milliseconds()
	return nil
}

type command struct {
	Terms                                                              []json.RawMessage
	PreviousSaved                                                      int
	RequestID, Nonce, WorkflowSHA, Replaces                            string
	AllowWorkflow, AllowKeywordWorkflow                                bool
	Batch                                                              control.LeadBatch
	Accounts                                                           []json.RawMessage
	Account                                                            string
	AcquisitionID                                                      string
	AttemptID                                                          string
	Diagnostic                                                         fields
	Ticket, SHA256                                                     string
	Op, Username, Password, NewPassword, Platform, Mode, Filter, State string
	Job                                                                string
	Target, Saved                                                      int
	Verified, Clean, Cancel                                            bool
}

func (in command) runKey() string {
	if in.Job != "" {
		return in.Job
	}
	return in.Platform
}

func (c *client) handle(in command, reply fields) error {
	if in.Op == "login" {
		return c.login(in)
	}
	if c.temp == nil && in.Op != "finish" {
		if in.Op == "inbox_claim" || in.Op == "inbox_renew" || in.Op == "inbox_release" {
			return errors.New("authorization_lost")
		}
		return revoked
	}
	switch in.Op {
	case "check":
		return c.check()
	case "sync_keywords", "keyword_stats":
		return c.keywords(in, reply)
	case "sync_accounts":
		if len(in.Accounts) == 0 || len(in.Accounts) > 50 {
			return invalid
		}
		var out struct {
			Accounts []json.RawMessage
		}
		if err := c.request("/platform-accounts/sync", fields{"accounts": in.Accounts}, &out); err != nil {
			return err
		}
		reply["accounts"] = out.Accounts
		return nil
	case "release":
		var release struct {
			Version int
			XhsPeer bool
		}
		if err := c.request("/acquisitions/release", nil, &release); err != nil {
			return err
		}
		reply["scriptVersion"] = release.Version
		reply["xhsPeer"] = release.XhsPeer
		return nil
	case "archive":
		if !validID(in.AcquisitionID) || len(in.Batch.Leads) == 0 {
			return invalid
		}
		data, err := json.Marshal(in.Batch)
		if err != nil {
			return invalid
		}
		var ack struct{ Digest string }
		path := "/acquisitions/" + in.AcquisitionID + "/leads"
		if err := c.request(path, fields{"attemptId": in.Batch.Attempt, "entry": in.Batch.Entry, "leads": in.Batch.Leads}, &ack); err != nil {
			return err
		}
		if ack.Digest != fmt.Sprintf("%x", sha256.Sum256(data)) {
			return invalid
		}
		// Read back a committed record, not just the POST payload.
		first := in.Batch.Leads[0]
		var saved struct {
			control.Lead
			Entry, Attempt string
		}
		if err := c.request(path+"/"+fmt.Sprintf("%x", sha256.Sum256([]byte(first.Subject))), nil, &saved); err != nil {
			return err
		}
		if saved.Lead != first || saved.Entry != in.Batch.Entry || saved.Attempt != in.Batch.Attempt {
			return invalid
		}
		reply["archived"] = len(in.Batch.Leads)
		return nil
	case "reconcile_stop":
		return c.reconcileStop(in, reply)
	case "interruption":
		if !validID(in.AcquisitionID) || in.Diagnostic == nil {
			return invalid
		}
		var ack struct{ AttemptID string }
		if err := c.request("/acquisitions/"+in.AcquisitionID+"/interruptions", in.Diagnostic, &ack); err != nil {
			return err
		}
		if ack.AttemptID == "" || ack.AttemptID != in.Diagnostic["attemptId"] {
			return invalid
		}
		reply["attemptId"] = ack.AttemptID
		return nil
	case "delete_acquisition":
		if !validID(in.AcquisitionID) || !validID(in.AttemptID) {
			return invalid
		}
		var status control.Status
		if err := c.request("/acquisitions/"+in.AcquisitionID+"/delete", fields{"attemptId": in.AttemptID}, &status); err != nil {
			return err
		}
		if status.ID != in.AcquisitionID || status.Attempt != in.AttemptID || !status.Deleted {
			return invalid
		}
		reply["deleted"] = true
		return nil
	case "account_lease":
		var lease struct{ LeaseMs int64 }
		if err := c.request("/platform-accounts/renew", fields{"ticket": in.Ticket, "sha256": in.SHA256}, &lease); err != nil {
			return err
		}
		if lease.LeaseMs <= 1000 || lease.LeaseMs > 90000 {
			return invalid
		}
		reply["leaseMs"] = lease.LeaseMs - 1000
		return nil
	case "platform_login":
		return c.platformLogin(in, reply)
	case "inbox_claim", "inbox_renew", "inbox_release":
		return c.inbox(in, reply)
	case "workflow_version":
		route, err := c.workflowFor(in)
		if err != nil {
			return err
		}
		reply["workflowSha"] = route.SHA256
		reply["supportsBatchDelivery"] = route.Engine == control.KeywordWorkflowEngine && route.SHA256 != ""
		return nil
	case "claim":
		return c.claim(in, reply)
	case "progress", "finish":
		return c.event(in, reply)
	case "logout":
		err := c.request("/auth/logout", fields{}, &fields{})
		c.temp = nil
		c.auth = session{}
		if err == revoked {
			return nil
		}
		return err
	}
	return invalid
}
func main() {
	c, err := connect()
	if err != nil {
		os.Exit(1)
	}
	scan := bufio.NewScanner(os.Stdin)
	scan.Buffer(make([]byte, 65536), 512<<10)
	enc := json.NewEncoder(os.Stdout)
	for scan.Scan() {
		var in command
		if json.Unmarshal(scan.Bytes(), &in) != nil {
			return
		}
		reply := fields{}
		err = c.handle(in, reply)
		if err != nil {
			reply["error"] = err.Error()
			if err == workflowChanged {
				reply["workflowChanged"] = true
			}
		} else {
			reply["userId"] = c.auth.User
			reply["sessionId"] = c.auth.Session
			reply["remaining"] = c.auth.GrantUntil - c.auth.ServerTime
		}
		if enc.Encode(reply) != nil || (in.Op == "logout" && len(c.runs) == 0) {
			return
		}
	}
	if c.auth.SessionToken != "" {
		_ = c.handle(command{Op: "logout"}, fields{})
	}
}
