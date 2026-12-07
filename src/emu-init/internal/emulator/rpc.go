package emulator

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image/png"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"time"

	"google.golang.org/grpc"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/protobuf/proto"
)

const (
	ScreenshotMethod = "/android.emulation.control.EmulatorController/getScreenshot"
	LoadMethod       = "/android.emulation.control.SnapshotService/LoadSnapshot"
	listMethod       = "/android.emulation.control.SnapshotService/ListSnapshots"
	MaxPNG           = 32 << 20
	issuer           = "orbit-emu-init"
)

var encode = base64.RawURLEncoding.EncodeToString

type Client struct {
	conn *grpc.ClientConn
	key  *ecdsa.PrivateKey
	kid  string
}

func New() (*Client, error) {
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	id := make([]byte, 16)
	if _, err = rand.Read(id); err != nil {
		return nil, err
	}
	conn, err := grpc.NewClient("passthrough:///127.0.0.1:8554", grpc.WithTransportCredentials(insecure.NewCredentials()), grpc.WithDefaultCallOptions(grpc.MaxCallRecvMsgSize(MaxPNG+4096)))
	if err != nil {
		return nil, err
	}
	return &Client{conn, key, encode(id)}, nil
}
func (c *Client) Close()      { c.conn.Close() }
func coord(v *big.Int) string { return encode(v.FillBytes(make([]byte, 32))) }

// Install only the public key set. The emulator watches grpc.jwks from its
// per-instance discovery file. Link the completed file: the SDK watches IN_CREATE but not IN_MOVED_TO.
func (c *Client) InstallJWK(ctx context.Context, run string) error {
	data, err := json.Marshal(map[string]any{"keys": []any{map[string]string{"kty": "EC", "crv": "P-256", "alg": "ES256", "use": "sig", "kid": c.kid, "x": coord(c.key.X), "y": coord(c.key.Y)}}})
	if err != nil {
		return err
	}
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		paths, _ := filepath.Glob(filepath.Join(run, "avd/running/pid_*.ini"))
		for _, p := range paths {
			b, err := os.ReadFile(p)
			if err != nil {
				continue
			}
			for _, line := range strings.Split(string(b), "\n") {
				k, v, ok := strings.Cut(line, "=")
				if !ok || strings.TrimSpace(k) != "grpc.jwks" {
					continue
				}
				dir, err := filepath.EvalSymlinks(strings.TrimSpace(v))
				if err != nil {
					continue
				}
				rel, err := filepath.Rel(run, dir)
				if err != nil || !filepath.IsLocal(rel) {
					return errors.New("invalid emulator JWK directory")
				}
				tmp := filepath.Join(dir, c.kid+".tmp")
				if err = os.WriteFile(tmp, data, 0600); err != nil {
					return err
				}
				defer os.Remove(tmp)
				return os.Link(tmp, filepath.Join(dir, c.kid+".jwk"))
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-tick.C:
		}
	}
}

func (c *Client) token(method string, now time.Time) (string, error) {
	header, _ := json.Marshal(map[string]string{"alg": "ES256", "kid": c.kid})
	payload, _ := json.Marshal(map[string]any{"iss": issuer, "aud": []string{method}, "iat": now.Unix() - 1, "exp": now.Unix() + 59})
	message := encode(header) + "." + encode(payload)
	digest := sha256.Sum256([]byte(message))
	r, s, err := ecdsa.Sign(rand.Reader, c.key, digest[:])
	if err != nil {
		return "", err
	}
	sig := make([]byte, 64)
	r.FillBytes(sig[:32])
	s.FillBytes(sig[32:])
	return message + "." + encode(sig), nil
}
func (c *Client) invoke(ctx context.Context, method string, in, out proto.Message) error {
	token, err := c.token(method, time.Now())
	if err != nil {
		return err
	}
	return c.conn.Invoke(metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+token), method, in, out)
}
func (c *Client) Loaded(ctx context.Context) (bool, error) {
	var out SnapshotList
	if err := c.invoke(ctx, listMethod, &SnapshotFilter{}, &out); err != nil {
		return false, err
	}
	for _, s := range out.Snapshots {
		if s.SnapshotId == "clean" && s.Status == SnapshotDetails_Loaded {
			return true, nil
		}
	}
	return false, nil
}
func (c *Client) Load(ctx context.Context) error {
	var out SnapshotPackage
	if err := c.invoke(ctx, LoadMethod, &SnapshotPackage{SnapshotId: "clean"}, &out); err != nil {
		return err
	}
	if !out.Success {
		return errors.New("emulator refused to load clean")
	}
	return nil
}
func (c *Client) Screenshot(ctx context.Context) ([]byte, error) {
	var out Image
	if err := c.invoke(ctx, ScreenshotMethod, &ImageFormat{}, &out); err != nil {
		return nil, err
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(out.Image))
	if err != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 4096 || cfg.Height > 4096 || len(out.Image) > MaxPNG {
		return nil, errors.New("invalid emulator PNG")
	}
	if _, err = png.Decode(bytes.NewReader(out.Image)); err != nil {
		return nil, fmt.Errorf("incomplete emulator PNG: %w", err)
	}
	return out.Image, nil
}
