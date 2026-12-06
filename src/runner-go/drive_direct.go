package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Direct chunk transfer (docs/drive-direct-s3-transfer-design.md §3): a chunk's bytes go between this process and the
// bucket through a presigned URL the door grants, and the door only decides. Every failure of it ends at the door's own
// routes, so nothing here is ever the reason a transfer fails.
const (
	// A smaller chunk is always answered DOOR, so it is not asked about.
	driveDirectMinBytes = 1024 * 1024
	// How many chunks one grant request asks about, and the most one confirm takes. Grants are asked a run at a time,
	// shortly before their PUTs, because a granted URL opens for five minutes.
	driveGrantRun = 8
	// The breaker: this many direct failures within the window, and the process uses the door for the pause.
	driveDirectFailures = 5
	driveDirectWindow   = time.Minute
	driveDirectPause    = 10 * time.Minute
	driveDirectHeader   = "X-Orbit-Direct"
)

// driveGrant is the door's answer for one chunk: HELD (the staging names it already), DOOR, or DIRECT with the PUT to
// make. A DIRECT PUT goes to the chunk's own name in the bucket and can only create it; when the bucket answers that an
// object is there already, the chunk is asked about again and gets a key of its own (driveGrantAgain).
type driveGrant struct {
	Index   int               `json:"idx"`
	Status  string            `json:"status"`
	Grant   string            `json:"grant"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

// driveGranted is a chunk with what the door granted it.
type driveGranted struct {
	chunk driveChunk
	grant driveGrant
}

// errDriveDirectBadBody is the bucket refusing bytes that do not hash to the granted name: a bad body, not a bucket
// that is failing, so the breaker does not count it.
var errDriveDirectBadBody = errors.New("the bucket refused the chunk's bytes: they do not match its sha256")

// errDriveDirectTaken is the bucket refusing a PUT to a chunk's own name because an object is there already (412):
// another writer's, or bytes the store keeps. The bucket is working, so the breaker does not count it either.
var errDriveDirectTaken = errors.New("the bucket already holds an object at the chunk's name")

// driveDirect is this process's direct transfer: its own HTTP client, so a presigned request carries none of the
// runner's headers, and the breaker. The zero value is ready.
type driveDirect struct {
	mu       sync.Mutex
	client   *http.Client
	failures []time.Time
	paused   time.Time // direct is not tried before this
	absent   bool      // this apiserver has no grant route
	now      func() time.Time
}

func (d *driveDirect) clock() time.Time {
	if d.now != nil {
		return d.now()
	}
	return time.Now()
}

// usable says whether a transfer may try the bucket now.
func (d *driveDirect) usable() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return !d.absent && !d.clock().Before(d.paused)
}

// pause sends everything through the door for the breaker's pause.
func (d *driveDirect) pause() {
	d.mu.Lock()
	d.paused, d.failures = d.clock().Add(driveDirectPause), nil
	d.mu.Unlock()
}

// failed counts one failure of the bucket.
func (d *driveDirect) failed() {
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.clock()
	kept := d.failures[:0]
	for _, at := range d.failures {
		if now.Sub(at) < driveDirectWindow {
			kept = append(kept, at)
		}
	}
	d.failures = append(kept, now)
	if len(d.failures) >= driveDirectFailures {
		d.paused, d.failures = now.Add(driveDirectPause), nil
	}
}

func (d *driveDirect) http() *http.Client {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.client == nil {
		d.client = &http.Client{
			Transport: &http.Transport{
				Proxy:               http.ProxyFromEnvironment,
				DialContext:         (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
				MaxIdleConnsPerHost: 2 * drivePutInFlight,
				IdleConnTimeout:     90 * time.Second,
				// A chunk is its bytes as stored. The bucket serves whatever Content-Encoding a writer sent with them,
				// and a client that had asked for gzip would try to unpack the chunk.
				DisableCompression: true,
			},
			// A presigned URL is for one host; nothing it answers is followed.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}
	}
	return d.client
}

// driveDirectError words a failed direct request without its URL: Go's own error prints the whole URL, signature
// included (design §3.4).
func driveDirectError(method string, err error) error {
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

// do sends one presigned request and answers its body. Bytes counted into progress are taken back when it fails,
// since the door then carries them again.
func (d *driveDirect) do(parent context.Context, method, address string, headers map[string]string, data []byte, limit int, progress *driveProgress) (_ []byte, err error) {
	var counted atomic.Int64
	count := func(n int64) {
		counted.Add(n)
		progress.add(n)
	}
	defer func() {
		if err == nil {
			return
		}
		if progress != nil {
			progress.add(-counted.Load())
		}
		// The caller giving up is not the bucket failing, and neither is a PUT the bucket rightly refused.
		if parent.Err() == nil && err != errDriveDirectBadBody && err != errDriveDirectTaken {
			d.failed()
		}
	}()
	ctx, cancel := context.WithTimeout(parent, fileCallTimeout)
	defer cancel()
	var body io.Reader
	if method == http.MethodPut {
		body = bytes.NewReader(data)
		if progress != nil {
			body = countingReader{r: body, add: count}
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, address, body)
	if err != nil {
		return nil, driveDirectError(method, err)
	}
	req.ContentLength = int64(len(data))
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := d.http().Do(req)
	if err != nil {
		return nil, driveDirectError(method, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		answer, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		if resp.StatusCode == http.StatusBadRequest && bytes.Contains(answer, []byte("<Code>BadDigest</Code>")) {
			return nil, errDriveDirectBadBody
		}
		if method == http.MethodPut && resp.StatusCode == http.StatusPreconditionFailed {
			return nil, errDriveDirectTaken
		}
		return nil, fmt.Errorf("direct %s of a chunk: the bucket answered %d", method, resp.StatusCode)
	}
	var got io.Reader = io.LimitReader(resp.Body, int64(limit)+1)
	if progress != nil && method == http.MethodGet {
		got = countingReader{r: got, add: count}
	}
	answer, err := io.ReadAll(got)
	if err != nil {
		return nil, driveDirectError(method, err)
	}
	return answer, nil
}

// driveGrants asks the door what each chunk of a run does next, answering one grant per chunk in the run's order. A
// chunk nobody asked about, and every chunk when the question fails, is DOOR: the door's own answer to the chunk then
// says what is wrong.
func (t *Transport) driveGrants(ctx context.Context, stagingID string, run []driveChunk) []driveGrant {
	grants := make([]driveGrant, len(run))
	var ask []driveChunk
	for i, chunk := range run {
		grants[i] = driveGrant{Index: chunk.Index, Status: "DOOR"}
		if chunk.Size >= driveDirectMinBytes {
			ask = append(ask, chunk)
		}
	}
	if len(ask) == 0 || !t.direct.usable() {
		return grants
	}
	var answer struct {
		Chunks []driveGrant `json:"chunks"`
	}
	err := driveWrite(ctx, t, "/stagings/"+url.PathEscape(stagingID)+"/chunk-grants", map[string]interface{}{"chunks": ask}, &answer)
	if err != nil {
		// A missing route answers 404 as a missing staging does; only the code tells them apart.
		if isTransportHTTPStatus(err, http.StatusNotFound) && driveDoorFailure(err).Code != "DRIVE_STAGING_NOT_FOUND" {
			t.direct.mu.Lock()
			t.direct.absent = true
			t.direct.mu.Unlock()
		}
		return grants
	}
	byIndex := map[int]driveGrant{}
	for _, grant := range answer.Chunks {
		byIndex[grant.Index] = grant
	}
	for i, chunk := range run {
		grant, answered := byIndex[chunk.Index]
		if !answered || chunk.Size < driveDirectMinBytes {
			continue
		}
		switch {
		case grant.Status == "HELD", grant.Status == "DIRECT" && grant.URL != "" && grant.Grant != "":
			grants[i] = grant
		default:
			// The server keeps chunks of this size on the door: direct is off there, or its probe has not passed.
			t.direct.pause()
		}
	}
	return grants
}

// driveGrantAgain asks about a chunk whose PUT to its own name the bucket refused because an object is there. The door
// answers HELD when the account holds those bytes by now, or DIRECT with a key of the new grant's own, where the chunk
// is sent again. Anything else is DOOR.
func (t *Transport) driveGrantAgain(ctx context.Context, stagingID string, refused driveGranted) driveGrant {
	door := driveGrant{Index: refused.chunk.Index, Status: "DOOR"}
	ask := map[string]interface{}{
		"idx": refused.chunk.Index, "sha256": refused.chunk.SHA256, "size": refused.chunk.Size, "refused": refused.grant.Grant,
	}
	var answer struct {
		Chunks []driveGrant `json:"chunks"`
	}
	err := driveWrite(ctx, t, "/stagings/"+url.PathEscape(stagingID)+"/chunk-grants", map[string]interface{}{"chunks": []interface{}{ask}}, &answer)
	if err != nil || len(answer.Chunks) != 1 {
		return door
	}
	if grant := answer.Chunks[0]; grant.Status == "HELD" || grant.Status == "DIRECT" && grant.URL != "" && grant.Grant != "" {
		return grant
	}
	return door
}

// putDriveChunkDirect sends a chunk to the bucket as its DIRECT grant says, and answers the grant that holds it now:
// DIRECT, the one whose PUT the bucket took, to be confirmed; or HELD, when the bucket had an object at the chunk's name
// and the account turned out to hold those bytes. An error sends the chunk through the door.
func (t *Transport) putDriveChunkDirect(ctx context.Context, stagingID string, job driveGranted, data []byte, progress *driveProgress) (driveGrant, error) {
	_, err := t.direct.do(ctx, http.MethodPut, job.grant.URL, job.grant.Headers, data, 0, progress)
	if err != errDriveDirectTaken {
		return job.grant, err
	}
	again := t.driveGrantAgain(ctx, stagingID, job)
	switch again.Status {
	case "HELD":
		if progress != nil {
			progress.add(int64(job.chunk.Size))
		}
		return again, nil
	case "DIRECT":
		_, err = t.direct.do(ctx, http.MethodPut, again.URL, again.Headers, data, 0, progress)
	}
	return again, err
}

// driveConfirm tells the door these chunks' direct PUTs finished, and answers the ones it did not keep: they go
// through the door.
func (t *Transport) driveConfirm(ctx context.Context, stagingID string, sent []driveGranted) []driveGranted {
	refs := make([]map[string]interface{}, 0, len(sent))
	for _, s := range sent {
		refs = append(refs, map[string]interface{}{"idx": s.chunk.Index, "sha256": s.chunk.SHA256, "size": s.chunk.Size, "grant": s.grant.Grant})
	}
	var answer struct {
		Chunks []struct {
			Index  int    `json:"idx"`
			Status string `json:"status"`
		} `json:"chunks"`
	}
	if err := driveWrite(ctx, t, "/stagings/"+url.PathEscape(stagingID)+"/chunk-confirms", map[string]interface{}{"chunks": refs}, &answer); err != nil {
		return sent
	}
	kept := map[int]bool{}
	for _, chunk := range answer.Chunks {
		kept[chunk.Index] = chunk.Status == "KEPT"
	}
	var resend []driveGranted
	for _, s := range sent {
		if !kept[s.chunk.Index] {
			resend = append(resend, s)
		}
	}
	return resend
}

// putDriveChunkDoor stages a chunk through the door's own route.
func (t *Transport) putDriveChunkDoor(ctx context.Context, stagingID string, chunk driveChunk, data []byte, progress *driveProgress) error {
	route := fmt.Sprintf("/stagings/%s/chunks/%d", url.PathEscape(stagingID), chunk.Index)
	_, err := t.driveChunkCall(ctx, http.MethodPut, route, data, chunk.SHA256, 0, progress)
	return err
}

// stageDriveChunk stages one chunk whose bytes are in hand: straight to the bucket when the door grants it, through
// the door otherwise and whenever the direct way fails.
func (t *Transport) stageDriveChunk(ctx context.Context, stagingID string, chunk driveChunk, data []byte, progress *driveProgress) error {
	grant := t.driveGrants(ctx, stagingID, []driveChunk{chunk})[0]
	switch grant.Status {
	case "HELD":
		if progress != nil {
			progress.add(int64(chunk.Size))
		}
		return nil
	case "DIRECT":
		if took, err := t.putDriveChunkDirect(ctx, stagingID, driveGranted{chunk, grant}, data, progress); err == nil {
			if took.Status == "HELD" || len(t.driveConfirm(ctx, stagingID, []driveGranted{{chunk, took}})) == 0 {
				return nil
			}
			progress = nil // counted once already
		}
	}
	return t.putDriveChunkDoor(ctx, stagingID, chunk, data, progress)
}

// driveChunkGet reads a chunk this account names. It asks the door for a direct address; given one, it fetches that
// with the direct client and nothing of the runner's in the request, and on any failure there reads through the door.
func (t *Transport) driveChunkGet(ctx context.Context, sha256Hex string, size int, progress *driveProgress) ([]byte, error) {
	route := "/chunks/" + sha256Hex
	data, location, err := t.driveChunkDo(ctx, http.MethodGet, route, nil, "", size, progress, t.direct.usable())
	if err != nil || location == "" {
		return data, err
	}
	data, err = t.direct.do(ctx, http.MethodGet, location, nil, nil, size, progress)
	if err == nil {
		if digest := sha256.Sum256(data); len(data) == size && hex.EncodeToString(digest[:]) == sha256Hex {
			return data, nil
		}
		// Other bytes than the chunk's: the door's copy decides.
		if progress != nil {
			progress.add(-int64(len(data)))
		}
		t.direct.failed()
	}
	return t.driveChunkCall(ctx, http.MethodGet, route, nil, "", size, progress)
}
