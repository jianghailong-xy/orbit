package door

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// Direct chunk transfer (docs/drive-direct-s3-transfer-design.md §3): a chunk's bytes go between the daemon and the
// bucket through a presigned URL the door grants. The bucket is reached by a client of its own, and nothing it does
// touches the door's Health: a dead bucket slows the mount down and never takes it offline (§3.4). Every failure of
// the direct way ends at the door's own routes.
const (
	// DirectMinBytes is the smallest chunk the door grants a direct PUT; a smaller one is not asked about (§3.3).
	DirectMinBytes = 1024 * 1024
	// The breaker: this many direct failures within the window, and the process uses the door for the pause.
	directFailures = 5
	directWindow   = time.Minute
	directPause    = 10 * time.Minute
	directHeader   = "X-Orbit-Direct"
)

// errBadBody is the bucket refusing bytes that do not hash to the granted name: a bad body, not a bucket that is
// failing, so the breaker does not count it.
var errBadBody = errors.New("the bucket refused the chunk's bytes: they do not match its sha256")

// errTaken is the bucket refusing a PUT to a chunk's own name because an object is there already (412): another
// writer's, or bytes the store keeps. The bucket is working, so the breaker does not count it either.
var errTaken = errors.New("the bucket already holds an object at the chunk's name")

// direct is the client's direct transfer: the bucket's HTTP client and the breaker.
type direct struct {
	client *http.Client
	logf   func(format string, args ...interface{})

	mu       sync.Mutex
	failures []time.Time
	paused   time.Time // direct is not tried before this
	absent   bool      // this apiserver has no grant route
	now      func() time.Time
}

func newDirect(logf func(string, ...interface{})) *direct {
	if logf == nil {
		logf = func(string, ...interface{}) {}
	}
	return &direct{
		logf: logf,
		now:  time.Now,
		client: &http.Client{
			Transport: &http.Transport{
				Proxy:               http.ProxyFromEnvironment,
				DialContext:         (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
				MaxIdleConnsPerHost: 16,
				IdleConnTimeout:     90 * time.Second,
				// A chunk is its bytes as stored. The bucket serves whatever Content-Encoding a writer sent with them,
				// and a client that had asked for gzip would try to unpack the chunk.
				DisableCompression: true,
			},
			// A presigned URL is for one host; nothing it answers is followed.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// usable says whether a transfer may try the bucket now.
func (d *direct) usable() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return !d.absent && !d.now().Before(d.paused)
}

// pause sends everything through the door for the breaker's pause: the server keeps large chunks on the door.
func (d *direct) pause() {
	d.mu.Lock()
	d.paused, d.failures = d.now().Add(directPause), nil
	d.mu.Unlock()
}

func (d *direct) noRoute() {
	d.mu.Lock()
	d.absent = true
	d.mu.Unlock()
}

// failed counts one failure of the bucket.
func (d *direct) failed(err error) {
	d.mu.Lock()
	now := d.now()
	kept := d.failures[:0]
	for _, at := range d.failures {
		if now.Sub(at) < directWindow {
			kept = append(kept, at)
		}
	}
	d.failures = append(kept, now)
	tripped := len(d.failures) >= directFailures
	if tripped {
		d.paused, d.failures = now.Add(directPause), nil
	}
	d.mu.Unlock()
	if tripped {
		d.logf("direct chunk transfer failed %d times within %s (last: %v); chunks go through the server for %s",
			directFailures, directWindow, err, directPause)
	}
}

// directError words a failed direct request without its URL: Go's own error prints the whole URL, signature
// included (§3.4).
func directError(method string, err error) error {
	var wrapped *url.Error
	if errors.As(err, &wrapped) {
		err = wrapped.Err
	}
	reason := err.Error()
	if strings.Contains(reason, "://") || strings.Contains(reason, "X-Amz-") {
		reason = "the request failed"
	}
	return fmt.Errorf("direct %s of a chunk: %s", method, reason)
}

// do sends one presigned request and answers its body, within timeout; a read's headers must come within
// headerTimeout (0: no such bound), as the door's must.
func (d *direct) do(parent context.Context, method, address string, headers map[string]string, data []byte, limit int64, timeout, headerTimeout time.Duration) (_ []byte, err error) {
	defer func() {
		// The caller giving up is not the bucket failing, and neither is a PUT the bucket rightly refused.
		if err != nil && parent.Err() == nil && err != errBadBody && err != errTaken {
			d.failed(err)
		}
	}()
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	var body io.Reader
	if method == http.MethodPut {
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, address, body)
	if err != nil {
		return nil, directError(method, err)
	}
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	stopHeaderTimer := func() bool { return true }
	if headerTimeout > 0 {
		stopHeaderTimer = time.AfterFunc(headerTimeout, cancel).Stop
	}
	resp, err := d.client.Do(req)
	// The headers came, or did not: the body has the rest of the timeout.
	stopHeaderTimer()
	if err != nil {
		return nil, directError(method, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		answer, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		if resp.StatusCode == http.StatusBadRequest && bytes.Contains(answer, []byte("<Code>BadDigest</Code>")) {
			return nil, errBadBody
		}
		if method == http.MethodPut && resp.StatusCode == http.StatusPreconditionFailed {
			return nil, errTaken
		}
		return nil, fmt.Errorf("direct %s of a chunk: the bucket answered %d", method, resp.StatusCode)
	}
	answer, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, directError(method, err)
	}
	return answer, nil
}

// directGrant is the door's answer for one chunk: HELD (the staging names it already), or DIRECT with the PUT to make.
type directGrant struct {
	Status  string            `json:"status"`
	Grant   string            `json:"grant"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

// askDirect asks the door what a chunk does next, and answers the grant when it is HELD or DIRECT. Anything else
// sends the chunk through the door.
func (c *Client) askDirect(ctx context.Context, route string, chunk map[string]interface{}) (directGrant, bool) {
	var granted struct {
		Chunks []directGrant `json:"chunks"`
	}
	if err := c.json(ctx, kindMeta, http.MethodPost, route+"/chunk-grants", nil, map[string]interface{}{"chunks": []interface{}{chunk}}, &granted); err != nil {
		// A missing route answers 404 as a missing staging does; only the code tells them apart (§3.4).
		if StatusOf(err) == http.StatusNotFound && CodeOf(err) != CodeStagingNotFound {
			c.direct.noRoute()
		}
		return directGrant{}, false
	}
	if len(granted.Chunks) != 1 {
		return directGrant{}, false
	}
	grant := granted.Chunks[0]
	if grant.Status != "HELD" && (grant.Status != "DIRECT" || grant.URL == "" || grant.Grant == "") {
		// The server keeps a chunk of this size on the door: direct is off there, or its probe has not passed.
		c.direct.pause()
		return directGrant{}, false
	}
	return grant, true
}

// putDirect sends chunk idx of a staging the direct way, and answers whether the staging names it now: the account
// held it, or the bucket took it and the door kept it. False sends it through the door, whatever went wrong.
//
// The granted PUT goes to the chunk's own name in the bucket and can only create it. When the bucket answers that an
// object is there already, the chunk is asked about once more, naming the refused grant: the account holds those bytes
// by now, or the chunk gets a key of its own and is sent there (§3.1).
func (c *Client) putDirect(ctx context.Context, stagingID string, idx int, sha256 string, data []byte) bool {
	chunk := map[string]interface{}{"idx": idx, "sha256": sha256, "size": len(data)}
	route := "/stagings/" + url.PathEscape(stagingID)
	grant, ok := c.askDirect(ctx, route, chunk)
	if !ok {
		return false
	}
	if grant.Status == "HELD" {
		return true
	}
	_, err := c.direct.do(ctx, http.MethodPut, grant.URL, grant.Headers, data, 0, c.cfg.ChunkTimeout, 0)
	if err == errTaken {
		chunk["refused"] = grant.Grant
		grant, ok = c.askDirect(ctx, route, chunk)
		delete(chunk, "refused")
		if !ok {
			return false
		}
		if grant.Status == "HELD" {
			return true
		}
		_, err = c.direct.do(ctx, http.MethodPut, grant.URL, grant.Headers, data, 0, c.cfg.ChunkTimeout, 0)
	}
	if err != nil {
		return false
	}
	chunk["grant"] = grant.Grant
	var confirmed struct {
		Chunks []struct {
			Status string `json:"status"`
		} `json:"chunks"`
	}
	err = c.json(ctx, kindMeta, http.MethodPost, route+"/chunk-confirms", nil, map[string]interface{}{"chunks": []interface{}{chunk}}, &confirmed)
	return err == nil && len(confirmed.Chunks) == 1 && confirmed.Chunks[0].Status == "KEPT"
}

// readDirect fetches a chunk from the address the door redirected a read to, with nothing of the daemon's in the
// request (§3.2).
func (c *Client) readDirect(ctx context.Context, location string, limit int64) ([]byte, error) {
	return c.direct.do(ctx, http.MethodGet, location, nil, nil, limit, c.cfg.ChunkTimeout, c.cfg.ChunkHeaderTimeout)
}
