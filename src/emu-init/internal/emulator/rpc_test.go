package emulator

import (
	"context"
	"crypto/ecdsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestMethodJWTAndDiscovery(t *testing.T) {
	c, e := New()
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	now := time.Unix(1000, 0)
	token, e := c.token(LoadMethod, now)
	if e != nil {
		t.Fatal(e)
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatal("invalid JWT")
	}
	b, _ := base64.RawURLEncoding.DecodeString(parts[1])
	var claims struct {
		Iss      string
		Aud      []string
		Iat, Exp int64
	}
	if e = json.Unmarshal(b, &claims); e != nil || claims.Iss != issuer || len(claims.Aud) != 1 || claims.Aud[0] != LoadMethod || claims.Exp-claims.Iat != 60 {
		t.Fatalf("bad method claims: %s", b)
	}
	digest := sha256.Sum256([]byte(strings.Join(parts[:2], ".")))
	sig, e := base64.RawURLEncoding.DecodeString(parts[2])
	if e != nil || len(sig) != 64 || !ecdsa.Verify(&c.key.PublicKey, digest[:], new(big.Int).SetBytes(sig[:32]), new(big.Int).SetBytes(sig[32:])) {
		t.Fatal("invalid ES256 signature")
	}
	run := t.TempDir()
	dir := filepath.Join(run, "avd/running/3/jwks/uuid")
	if e = os.MkdirAll(dir, 0700); e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(filepath.Join(run, "avd/running/pid_3.ini"), []byte("grpc.jwks="+dir+"\n"), 0600); e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if e = c.InstallJWK(ctx, run); e != nil {
		t.Fatal(e)
	}
	b, e = os.ReadFile(filepath.Join(dir, c.kid+".jwk"))
	if e != nil {
		t.Fatal(e)
	}
	var set struct{ Keys []map[string]string }
	if e = json.Unmarshal(b, &set); e != nil || len(set.Keys) != 1 || set.Keys[0]["d"] != "" || set.Keys[0]["x"] != coord(c.key.X) || set.Keys[0]["kid"] != c.kid {
		t.Fatal("incorrect public JWK set")
	}
}
