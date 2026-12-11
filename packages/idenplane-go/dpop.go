package idenplane

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-jose/go-jose/v4"
)

const defaultDPoPMaxAge = time.Minute

var dpopAlgorithms = []jose.SignatureAlgorithm{jose.ES256, jose.ES384, jose.EdDSA, jose.RS256, jose.PS256}

var dpopAlgs = func() string {
	names := make([]string, len(dpopAlgorithms))
	for i, alg := range dpopAlgorithms {
		names[i] = string(alg)
	}
	return `algs="` + strings.Join(names, " ") + `"`
}()

// DPoPReplayCache is a store for DPoP proof IDs. Claim must atomically record
// (thumbprint, jti) until expiresAt and return true only for a new claim.
// Implementations must be safe for concurrent use.
type DPoPReplayCache interface {
	Claim(ctx context.Context, thumbprint, jti string, expiresAt time.Time) (bool, error)
}

// MemoryDPoPReplayCache stores proof IDs in a single process. Its zero value
// is ready for use.
type MemoryDPoPReplayCache struct {
	mu          sync.Mutex
	entries     map[[2]string]time.Time
	nextCleanup time.Time
}

// Claim implements DPoPReplayCache.
func (c *MemoryDPoPReplayCache) Claim(_ context.Context, thumbprint, jti string, expiresAt time.Time) (bool, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if !now.Before(c.nextCleanup) {
		for key, until := range c.entries {
			if !now.Before(until) {
				delete(c.entries, key)
			}
		}
		c.nextCleanup = now.Add(time.Second)
	}
	key := [2]string{thumbprint, jti}
	if !now.Before(expiresAt) || now.Before(c.entries[key]) {
		return false, nil
	}
	if c.entries == nil {
		c.entries = make(map[[2]string]time.Time)
	}
	c.entries[key] = expiresAt
	return true, nil
}

// DPoPConfig controls verification of DPoP requests.
type DPoPConfig struct {
	// MaxAge is the maximum proof age and future clock skew. Zero uses one minute.
	MaxAge time.Duration
	// ReplayCache defaults to a per-verifier MemoryDPoPReplayCache.
	ReplayCache DPoPReplayCache
	// RequestURL optionally supplies the client-facing absolute URL to
	// Middleware. Use trusted proxy configuration when setting this.
	RequestURL func(*http.Request) string
}

// WithDPoP enables DPoP alongside Bearer authentication.
func WithDPoP(config DPoPConfig) VerifierOption {
	return func(o *verifierOptions) {
		copied := config
		o.dpop = &copied
	}
}

type dpopPresentation struct {
	method string
	url    string
	proofs []string
}

// WithDPoPProof supplies the request method, absolute URL, and all DPoP header
// values for a token presented with the DPoP authorization scheme. It requires
// WithDPoP. Middleware supplies it automatically.
func WithDPoPProof(method, requestURL string, proofs ...string) VerifyOption {
	return func(o *verifyOptions) {
		o.dpop = &dpopPresentation{method: method, url: requestURL, proofs: proofs}
	}
}

type dpopTokenError struct {
	code        string
	description string
}

func (e *dpopTokenError) Error() string { return e.code + ": " + e.description }

func (e *dpopTokenError) Unwrap() error { return ErrInvalidToken(e.description) }

// dpopBinding returns the binding and whether it is present. A malformed jkt
// still requires DPoP and cannot turn a bound token into a bearer credential.
func dpopBinding(claims map[string]any) (string, bool) {
	cnf, _ := claims["cnf"].(map[string]any)
	value, present := cnf["jkt"]
	jkt, _ := value.(string)
	return jkt, present
}

func (v *Verifier) checkDPoP(ctx context.Context, claims *Claims, token string, presentation *dpopPresentation) error {
	binding, bound := dpopBinding(claims.Raw)
	if presentation == nil {
		if bound {
			return &dpopTokenError{"invalid_token", "The access token requires the DPoP authorization scheme"}
		}
		return nil
	}
	if v.opts.dpop == nil {
		return ErrInvalidConfig("WithDPoPProof requires WithDPoP")
	}
	if binding == "" {
		return &dpopTokenError{"invalid_token", "The access token is missing a valid DPoP binding"}
	}
	proof, err := verifyDPoPProof(presentation, token, v.now(), v.opts.dpop.MaxAge)
	if err != nil {
		return &dpopTokenError{"invalid_dpop_proof", err.Error()}
	}
	if subtle.ConstantTimeCompare([]byte(proof.thumbprint), []byte(binding)) != 1 {
		return &dpopTokenError{"invalid_token", "The access token is bound to another DPoP key"}
	}
	claimed, err := v.opts.dpop.ReplayCache.Claim(ctx, proof.thumbprint, proof.id, proof.expiresAt)
	if err != nil {
		return requestError(ctx, "DPoP replay cache is unavailable", err)
	}
	if !claimed {
		return &dpopTokenError{"invalid_dpop_proof", "The DPoP proof has already been used"}
	}
	return nil
}

type verifiedDPoPProof struct {
	thumbprint string
	id         string
	expiresAt  time.Time
}

func verifyDPoPProof(p *dpopPresentation, token string, now time.Time, maxAge time.Duration) (*verifiedDPoPProof, error) {
	if len(p.proofs) != 1 || strings.TrimSpace(p.proofs[0]) == "" {
		return nil, errors.New("Send exactly one DPoP proof")
	}
	proof := strings.TrimSpace(p.proofs[0])
	if len(proof) > 8192 || strings.ContainsAny(proof, ", \t\r\n") {
		return nil, errors.New("The DPoP proof is malformed")
	}
	signed, err := jose.ParseSignedCompact(proof, dpopAlgorithms)
	if err != nil {
		return nil, errors.New("The DPoP proof is malformed or uses an unsupported algorithm")
	}
	header := signed.Signatures[0].Protected
	if !strings.EqualFold(headerString(header, "typ"), "dpop+jwt") {
		return nil, errors.New("The DPoP proof typ must be dpop+jwt")
	}
	_, critical := header.ExtraHeaders["crit"]
	_, unencoded := header.ExtraHeaders["b64"]
	if critical || unencoded {
		return nil, errors.New("The DPoP proof uses unsupported JOSE extensions")
	}
	key := header.JSONWebKey
	if key == nil || !key.IsPublic() || !keyFitsAlgorithm(key, jose.SignatureAlgorithm(header.Algorithm)) {
		return nil, errors.New("The DPoP proof must carry a supported public JWK")
	}
	// Check the original JWK for private members the parser may have ignored.
	if !publicDPoPJWK(proof) {
		return nil, errors.New("The DPoP proof must carry a supported public JWK")
	}
	if rsaKey, ok := key.Key.(*rsa.PublicKey); ok && rsaKey.N.BitLen() < 2048 {
		return nil, errors.New("The DPoP RSA key must be at least 2048 bits")
	}
	payload, err := signed.Verify(key.Key)
	if err != nil {
		return nil, errors.New("The DPoP proof signature is invalid")
	}
	var claims map[string]any
	if err := json.Unmarshal(payload, &claims); err != nil {
		return nil, errors.New("The DPoP proof claims are malformed")
	}
	jti, _ := claims["jti"].(string)
	if jti == "" || len(jti) > 256 {
		return nil, errors.New("The DPoP proof must carry a valid jti")
	}
	htm, _ := claims["htm"].(string)
	if htm == "" || htm != p.method {
		return nil, errors.New("The DPoP proof htm does not match the request method")
	}
	htu, _ := claims["htu"].(string)
	if target := dpopHTU(htu); target == "" || target != dpopHTU(p.url) {
		return nil, errors.New("The DPoP proof htu does not match the request URI")
	}
	nowSeconds := float64(now.Unix()) + float64(now.Nanosecond())/float64(time.Second)
	iat, ok := claims["iat"].(float64)
	if !ok || iat <= nowSeconds-maxAge.Seconds() || iat > nowSeconds+maxAge.Seconds() {
		return nil, errors.New("The DPoP proof iat is outside the accepted window")
	}
	ath, _ := claims["ath"].(string)
	hash := sha256.Sum256([]byte(token))
	if !isB64Token(token) || subtle.ConstantTimeCompare([]byte(ath), []byte(base64.RawURLEncoding.EncodeToString(hash[:]))) != 1 {
		return nil, errors.New("The DPoP proof ath does not match the access token")
	}
	thumbprint, err := key.Thumbprint(crypto.SHA256)
	if err != nil {
		return nil, errors.New("The DPoP proof JWK has no thumbprint")
	}
	seconds, fraction := math.Modf(iat)
	expiresAt := time.Unix(int64(seconds), int64(fraction*float64(time.Second))).Add(maxAge)
	return &verifiedDPoPProof{
		thumbprint: base64.RawURLEncoding.EncodeToString(thumbprint),
		id:         jti,
		expiresAt:  expiresAt,
	}, nil
}

func publicDPoPJWK(proof string) bool {
	protected, _, _ := strings.Cut(proof, ".")
	data, err := base64.RawURLEncoding.DecodeString(protected)
	if err != nil {
		return false
	}
	var header map[string]json.RawMessage
	var jwk map[string]json.RawMessage
	if json.Unmarshal(data, &header) != nil || json.Unmarshal(header["jwk"], &jwk) != nil {
		return false
	}
	for _, name := range []string{"d", "p", "q", "dp", "dq", "qi", "oth", "k"} {
		if _, exists := jwk[name]; exists {
			return false
		}
	}
	return jwk != nil
}

func dpopHTU(uri string) string {
	u, err := url.Parse(uri)
	if err != nil || u.Hostname() == "" || u.User != nil {
		return ""
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	port := u.Port()
	if port != "" && !(scheme == "http" && port == "80") && !(scheme == "https" && port == "443") {
		host += ":" + port
	}

	path := u.EscapedPath()
	if path == "" {
		path = "/"
	}
	var normalized strings.Builder
	for i := 0; i < len(path); i++ {
		if path[i] != '%' {
			normalized.WriteByte(path[i])
			continue
		}
		// EscapedPath guarantees well-formed percent escapes.
		value, _ := strconv.ParseUint(path[i+1:i+3], 16, 8)
		c := byte(value)
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', strings.ContainsRune("-._~", rune(c)):
			normalized.WriteByte(c)
		default:
			normalized.WriteString(strings.ToUpper(path[i : i+3]))
		}
		i += 2
	}
	return scheme + "://" + host + normalized.String()
}
