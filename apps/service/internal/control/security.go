package control

import (
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/http"
	"os"
	"strings"

	jose "github.com/go-jose/go-jose/v4"
)

type registration struct {
	DeviceID  string `json:"deviceId"`
	TokenHash string `json:"tokenSha256"`
	Key       string `json:"publicKeySpki"`
}
type device struct {
	auth *session
	id   string
	key  *ecdsa.PublicKey
}
type credentials struct {
	signer  jose.Signer
	devices map[string]device
}

func newID() string { var b [16]byte; rand.Read(b[:]); return hex.EncodeToString(b[:]) }
func validID(s string) bool {
	if len(s) != 32 || strings.ToLower(s) != s {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

func loadCredentials(signerPath, registryPath string) (credentials, error) {
	var c credentials
	data, err := os.ReadFile(signerPath)
	if err != nil {
		return c, err
	}
	block, _ := pem.Decode(data)
	if block == nil || block.Type != "PRIVATE KEY" {
		return c, errors.New("expected PKCS8 PEM")
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return c, errors.New("invalid signing key")
	}
	private, ok := key.(ed25519.PrivateKey)
	if !ok {
		return c, errors.New("expected Ed25519")
	}
	opts := new(jose.SignerOptions).WithType("clawer-script+jws").WithHeader("kid", digest(private.Public().(ed25519.PublicKey)))
	c.signer, err = jose.NewSigner(jose.SigningKey{Algorithm: jose.EdDSA, Key: private}, opts)
	if err != nil {
		return c, err
	}

	var registrations []registration
	if err = readJSON(registryPath, &registrations); err != nil || len(registrations) == 0 {
		return c, errors.New("invalid device registry")
	}
	ids, keys := map[string]bool{}, map[string]bool{}
	c.devices = map[string]device{}
	for _, r := range registrations {
		raw, e := base64.StdEncoding.DecodeString(r.Key)
		if e != nil {
			return c, errors.New("invalid public key encoding")
		}
		parsed, e := x509.ParsePKIXPublicKey(raw)
		pub, ok := parsed.(*ecdsa.PublicKey)
		if e != nil || !ok || pub.Curve != elliptic.P256() {
			return c, errors.New("device requires P-256 public key")
		}
		hash, e := hex.DecodeString(r.TokenHash)
		_, exists := c.devices[r.TokenHash]
		keyID := digest(raw)
		if !validID(r.DeviceID) || ids[r.DeviceID] || keys[keyID] || e != nil || len(hash) != 32 || hex.EncodeToString(hash) != r.TokenHash || exists {
			return c, errors.New("invalid or duplicate device identity")
		}
		ids[r.DeviceID], keys[keyID] = true, true
		c.devices[r.TokenHash] = device{id: r.DeviceID, key: pub}
	}
	return c, nil
}

func (c credentials) authenticate(r *http.Request) (device, bool) {
	values := r.Header.Values("Authorization")
	if len(values) != 1 {
		return device{}, false
	}
	token, ok := strings.CutPrefix(values[0], "Bearer ")
	if !ok || len(token) < 32 || len(token) > 256 {
		return device{}, false
	}
	d, ok := c.devices[digest([]byte(token))]
	return d, ok
}

type Manifest struct {
	Workflow *Workflow `json:"workflow,omitempty"`
	Program  *Program  `json:"program,omitempty"`
	*Binding
	GrantUntil int64   `json:"grantUntil,omitempty"`
	Saved      int     `json:"saved"`
	Schema     int     `json:"schema"`
	ID         string  `json:"acquisitionId"`
	Attempt    string  `json:"attemptId"`
	Device     string  `json:"deviceId"`
	Nonce      string  `json:"nonce"`
	Issued     int64   `json:"issuedAt"`
	Expires    int64   `json:"expiresAt"`
	Version    int     `json:"version"`
	Input      Input   `json:"input"`
	Scripts    Scripts `json:"scripts"`
}

func encryptFor(pub *ecdsa.PublicKey, data []byte) (string, error) {
	enc, err := jose.NewEncrypter(jose.A256GCM, jose.Recipient{Algorithm: jose.ECDH_ES, Key: pub}, nil)
	if err != nil {
		return "", err
	}
	obj, err := enc.Encrypt(data)
	if err != nil {
		return "", err
	}
	return obj.CompactSerialize()
}

func (c credentials) seal(d device, m any) (string, error) {
	data, err := json.Marshal(m)
	if err != nil {
		return "", err
	}
	defer clear(data)
	compact, err := encryptFor(d.key, data)
	if err != nil {
		return "", err
	}
	signed, err := c.signer.Sign([]byte(compact))
	if err != nil {
		return "", err
	}
	return signed.CompactSerialize()
}
