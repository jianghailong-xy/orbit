package door

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// The signature every URL the fake door grants carries: no error or log may ever show it.
const fakeSignature = "X-Amz-Signature=5ecre7"

// directDoor is a door with direct transfer and the bucket behind it: it grants a presigned PUT to the chunk's own
// name, files/<sha256>, that can only create it and carries the grant as metadata, and a PUT to incoming/<grant> to a
// chunk asked about again after the bucket refused the first. It keeps a confirmed chunk only when the bucket holds the
// granted bytes under that grant, and redirects a read that asks for it. The bucket refuses a body that does not match
// its signed checksum, and then a PUT to a name it holds, as RGW does.
type directDoor struct {
	t      *testing.T
	door   *httptest.Server
	bucket *httptest.Server

	noGrants    bool   // the grant route is not there
	noStaging   bool   // the staging is not there
	grantStatus string // "" for DIRECT
	again       string // what a chunk asked about again is answered, "" for DIRECT
	resend      bool   // confirms answer RESEND
	doorFails   int    // what the door's own chunk routes answer, or 0
	bucketFails int    // what the bucket answers, with the request's whole URL in the body, or 0
	bucketHangs time.Duration
	badDigest   bool
	blob        []byte          // what reads serve
	encoding    string          // the Content-Encoding the bucket serves a chunk with, as a writer may have set
	taken       map[string]bool // the names the bucket holds an object at

	mu         sync.Mutex
	grantCalls int
	askedAgain int      // the grants asked naming the one the bucket refused
	confirms   []string // the grant each confirm named
	doorPuts   int
	doorReads  int
	bucketPuts map[string][]byte
	bucketGets int
}

func newDirectDoor(t *testing.T) *directDoor {
	d := &directDoor{t: t, bucketPuts: map[string][]byte{}, taken: map[string]bool{}}
	d.bucket = httptest.NewServer(http.HandlerFunc(d.serveBucket))
	d.door = httptest.NewServer(http.HandlerFunc(d.serveDoor))
	t.Cleanup(d.bucket.Close)
	t.Cleanup(d.door.Close)
	return d
}

func (d *directDoor) client(cfg Config) *Client {
	cfg.BaseURL, cfg.Token, cfg.Generation, cfg.PodUID = d.door.URL, "orbit_drive_mount_x", "4", "pod-1"
	return New(cfg)
}

func (d *directDoor) serveBucket(w http.ResponseWriter, r *http.Request) {
	for _, name := range []string{"Authorization", generationHeader, podUIDHeader, instanceCapabilityHeader, directHeader, chunkSHA256Header} {
		if r.Header.Get(name) != "" {
			d.t.Errorf("the bucket was sent the mount's %s header", name)
		}
	}
	if asked := r.Header.Get("Accept-Encoding"); asked != "" {
		d.t.Errorf("the bucket was asked for an encoding of a chunk: %s", asked)
	}
	body, _ := io.ReadAll(r.Body)
	if d.bucketHangs > 0 {
		select {
		case <-time.After(d.bucketHangs):
		case <-r.Context().Done():
		}
	}
	if d.bucketFails != 0 {
		w.WriteHeader(d.bucketFails)
		fmt.Fprintf(w, "<Error><Code>InternalError</Code><Resource>%s</Resource></Error>", r.URL.String())
		return
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	switch r.Method {
	case http.MethodPut:
		digest := sha256.Sum256(body)
		if d.badDigest || r.Header.Get("x-amz-checksum-sha256") != base64.StdEncoding.EncodeToString(digest[:]) ||
			r.Header.Get("x-amz-sdk-checksum-algorithm") != "SHA256" {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, "<?xml version=\"1.0\"?><Error><Code>BadDigest</Code></Error>")
			return
		}
		// The grant signs the ACL that lets the bucket's owner read what the signer wrote (design §4.1); a PUT without it
		// breaks the signature, as every header the grant names does.
		if r.Header.Get("x-amz-acl") != "bucket-owner-full-control" {
			d.t.Errorf("a PUT to %s without the x-amz-acl header its grant signed", r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			fmt.Fprint(w, "<?xml version=\"1.0\"?><Error><Code>SignatureDoesNotMatch</Code></Error>")
			return
		}
		grant := strings.TrimPrefix(r.URL.Path, "/bucket/incoming/")
		if name, own := strings.CutPrefix(r.URL.Path, "/bucket/files/"); own {
			grant = r.Header.Get("x-amz-meta-orbit-grant")
			if grant == "" || r.Header.Get("If-None-Match") != "*" {
				d.t.Errorf("a PUT to a chunk's own name without the condition and the grant its URL signed")
			}
			if d.taken[name] {
				w.WriteHeader(http.StatusPreconditionFailed)
				fmt.Fprint(w, "<?xml version=\"1.0\"?><Error><Code>PreconditionFailed</Code></Error>")
				return
			}
			d.taken[name] = true
		}
		d.bucketPuts[grant] = body
	case http.MethodGet:
		d.bucketGets++
		if d.encoding != "" {
			w.Header().Set("Content-Encoding", d.encoding)
		}
		_, _ = w.Write(d.blob)
	}
}

func (d *directDoor) serveDoor(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer orbit_drive_mount_x" || r.Header.Get(podUIDHeader) != "pod-1" {
		d.t.Errorf("%s %s did not carry the mount credential and instance", r.Method, r.URL.Path)
	}
	route := strings.TrimPrefix(r.URL.Path, "/api/runner/drive")
	d.mu.Lock()
	defer d.mu.Unlock()
	reply := func(v interface{}) { _ = json.NewEncoder(w).Encode(v) }
	var body struct {
		Chunks []struct {
			Idx     int    `json:"idx"`
			SHA256  string `json:"sha256"`
			Size    int    `json:"size"`
			Grant   string `json:"grant"`
			Refused string `json:"refused"`
		} `json:"chunks"`
	}
	if r.Method == http.MethodPost {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}
	if d.noStaging && strings.HasPrefix(route, "/stagings/") {
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprintf(w, `{"code":%q,"message":"No such staging."}`, CodeStagingNotFound)
		return
	}
	switch {
	case route == "/changes":
		reply(map[string]interface{}{"changes": []interface{}{}, "cursor": "1"})
	case r.Method == http.MethodPost && route == "/stagings/s1/chunk-grants":
		d.grantCalls++
		if d.noGrants {
			http.NotFound(w, r)
			return
		}
		c := body.Chunks[0]
		if c.Size < DirectMinBytes {
			d.t.Errorf("a chunk of %d bytes was asked a grant", c.Size)
		}
		raw, _ := hex.DecodeString(c.SHA256)
		headers := map[string]string{
			"x-amz-checksum-sha256": base64.StdEncoding.EncodeToString(raw), "x-amz-sdk-checksum-algorithm": "SHA256",
			"x-amz-acl": "bucket-owner-full-control",
		}
		status, grant, key := d.grantStatus, fmt.Sprintf("grant-%d", c.Idx), "files/"+c.SHA256
		if c.Refused != "" {
			// Asked again: the grant the bucket refused is named, and the chunk gets a key of its own.
			if c.Refused != grant {
				d.t.Errorf("chunk %d was asked about again naming grant %q, want %q", c.Idx, c.Refused, grant)
			}
			d.askedAgain++
			status, grant = d.again, fmt.Sprintf("again-%d", c.Idx)
			key = "incoming/" + grant
		} else {
			headers["if-none-match"], headers["x-amz-meta-orbit-grant"] = "*", grant
		}
		if status != "" {
			reply(map[string]interface{}{"chunks": []interface{}{map[string]interface{}{"idx": c.Idx, "status": status}}})
			return
		}
		reply(map[string]interface{}{"chunks": []interface{}{map[string]interface{}{
			"idx": c.Idx, "status": "DIRECT", "grant": grant, "headers": headers,
			"url": d.bucket.URL + "/bucket/" + key + "?X-Amz-Algorithm=AWS4-HMAC-SHA256&" + fakeSignature,
		}}})
	case r.Method == http.MethodPost && route == "/stagings/s1/chunk-confirms":
		c := body.Chunks[0]
		d.confirms = append(d.confirms, c.Grant)
		status := "RESEND"
		if sent, ok := d.bucketPuts[c.Grant]; ok && len(sent) == c.Size && !d.resend {
			status = "KEPT"
		}
		reply(map[string]interface{}{"chunks": []interface{}{map[string]interface{}{"idx": c.Idx, "status": status}}})
	case r.Method == http.MethodPut && strings.HasPrefix(route, "/stagings/s1/chunks/"):
		_, _ = io.Copy(io.Discard, r.Body)
		if d.doorFails != 0 {
			w.WriteHeader(d.doorFails)
			return
		}
		d.doorPuts++
		reply(map[string]bool{"ok": true})
	case r.Method == http.MethodGet && strings.HasPrefix(route, "/chunks/"):
		if r.Header.Get(directHeader) == "1" {
			w.Header().Set("Location", d.bucket.URL+"/bucket/files/x?"+fakeSignature)
			w.WriteHeader(http.StatusTemporaryRedirect)
			return
		}
		if d.doorFails != 0 {
			w.WriteHeader(d.doorFails)
			return
		}
		d.doorReads++
		_, _ = w.Write(d.blob)
	default:
		d.t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	}
}

func hexOf(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func bigChunk(fill byte) []byte { return bytes.Repeat([]byte{fill}, DirectMinBytes+17) }

func TestALargeChunkGoesStraightToTheBucket(t *testing.T) {
	d := newDirectDoor(t)
	c := d.client(Config{})
	data := bigChunk('a')
	if err := c.PutChunk(context.Background(), "s1", 3, hexOf(data), data); err != nil {
		t.Fatal(err)
	}
	// Granted, sent to the bucket with nothing of the mount's in the request (serveBucket checks), confirmed by its grant.
	if !bytes.Equal(d.bucketPuts["grant-3"], data) || len(d.confirms) != 1 || d.confirms[0] != "grant-3" || d.doorPuts != 0 {
		t.Fatalf("bucket holds %d bytes, confirms %v, %d door PUTs", len(d.bucketPuts["grant-3"]), d.confirms, d.doorPuts)
	}
	// A chunk under 1 MiB asks nothing and goes through the door.
	small := []byte("small")
	if err := c.PutChunk(context.Background(), "s1", 4, hexOf(small), small); err != nil {
		t.Fatal(err)
	}
	if d.grantCalls != 1 || d.doorPuts != 1 {
		t.Fatalf("the small chunk: %d grant calls, %d door PUTs", d.grantCalls, d.doorPuts)
	}
}

func TestAHeldChunkIsNotSent(t *testing.T) {
	d := newDirectDoor(t)
	d.grantStatus = "HELD"
	c := d.client(Config{})
	data := bigChunk('a')
	if err := c.PutChunk(context.Background(), "s1", 0, hexOf(data), data); err != nil {
		t.Fatal(err)
	}
	if len(d.bucketPuts) != 0 || d.doorPuts != 0 || len(d.confirms) != 0 {
		t.Fatalf("a held chunk was sent: %d to the bucket, %d through the door, %d confirms", len(d.bucketPuts), d.doorPuts, len(d.confirms))
	}
}

// The bucket holds an object at the chunk's name already (another writer's, or bytes the store keeps): the PUT is
// refused with 412, and the chunk is asked about once more, naming the refused grant.
func TestAChunkWhoseNameTheBucketHoldsIsAskedAboutAgain(t *testing.T) {
	data := bigChunk('a')
	for name, again := range map[string]string{"a key of its own": "", "held by now": "HELD", "the door": "DOOR"} {
		t.Run(name, func(t *testing.T) {
			d := newDirectDoor(t)
			d.taken[hexOf(data)], d.again = true, again
			c := d.client(Config{})
			// More chunks than failures open the breaker: a bucket that refuses a name it holds is working.
			sent := 2 * directFailures
			if name == "the door" {
				sent = 1 // a door that answers DOOR has direct off, and is not asked for a while
			}
			for i := 0; i < sent; i++ {
				if err := c.PutChunk(context.Background(), "s1", i, hexOf(data), data); err != nil {
					t.Fatal(err)
				}
			}
			wantConfirms, wantDoor := 0, 0
			switch name {
			case "a key of its own":
				wantConfirms = sent
				for i := 0; i < sent && i < len(d.confirms); i++ {
					if grant := fmt.Sprintf("again-%d", i); !bytes.Equal(d.bucketPuts[grant], data) || d.confirms[i] != grant {
						t.Errorf("chunk %d: the bucket holds %d bytes under %s, and the confirm named %q", i, len(d.bucketPuts[grant]), grant, d.confirms[i])
					}
				}
			case "the door":
				wantDoor = 1
			}
			if d.askedAgain != sent || len(d.confirms) != wantConfirms || d.doorPuts != wantDoor {
				t.Fatalf("asked again %d times (want %d), %d confirms (want %d), %d door PUTs (want %d)",
					d.askedAgain, sent, len(d.confirms), wantConfirms, d.doorPuts, wantDoor)
			}
			if len(c.direct.failures) != 0 || (name != "the door" && !c.direct.usable()) {
				t.Fatalf("a 412 counted toward the breaker: %d failures", len(c.direct.failures))
			}
		})
	}
}

// The bucket's failures are not the door's: they never reach Health, so a dead bucket cannot take the mount offline
// (design §3.4). After five of them within a minute the breaker sends everything through the door for ten minutes.
func TestTheBucketsFailuresNeverChangeTheDoorsHealth(t *testing.T) {
	for _, bucket := range []string{"answers 503", "refuses connections", "answers nothing"} {
		t.Run(bucket, func(t *testing.T) {
			d := newDirectDoor(t)
			var logged []string
			c := d.client(Config{ChunkTimeout: 300 * time.Millisecond, Logf: func(format string, args ...interface{}) {
				logged = append(logged, fmt.Sprintf(format, args...))
			}})
			wentOffline := false
			c.Health().OnChange(func(online bool, _ time.Time) { wentOffline = wentOffline || !online })
			switch bucket {
			case "answers 503":
				d.bucketFails = http.StatusServiceUnavailable
			case "refuses connections":
				d.bucket.Close()
			case "answers nothing":
				d.bucketHangs = 5 * time.Second
			}
			data := bigChunk('a')
			for i := 0; i < 8; i++ {
				if err := c.PutChunk(context.Background(), "s1", i, hexOf(data), data); err != nil {
					t.Fatalf("chunk %d with a bucket that %s: %v", i, bucket, err)
				}
			}
			if d.doorPuts != 8 {
				t.Errorf("%d chunks went through the door, want all 8", d.doorPuts)
			}
			if d.grantCalls != directFailures {
				t.Errorf("%d grants were asked, want %d: after that many failures the door is used without asking", d.grantCalls, directFailures)
			}
			if wentOffline || c.Health().Offline() || len(c.health.failures) != 0 {
				t.Errorf("the bucket's failures reached the door's health: offline %v, %d failures counted", wentOffline, len(c.health.failures))
			}
			// The breaker says so once, without the URL; and a read does not ask for the bucket while it is open.
			if len(logged) != 1 || strings.Contains(logged[0], "X-Amz-Signature") || strings.Contains(logged[0], "5ecre7") || strings.Contains(logged[0], "http://") {
				t.Errorf("the breaker's log: %q", logged)
			}
			d.blob = []byte("bytes")
			if got, err := c.Chunk(context.Background(), "x", 5); err != nil || string(got) != "bytes" || d.doorReads != 1 {
				t.Errorf("a read while the breaker is open: %q, %v, %d door reads", got, err, d.doorReads)
			}
			// Ten minutes later the bucket is tried again.
			c.direct.now = func() time.Time { return time.Now().Add(directPause + time.Second) }
			if !c.direct.usable() {
				t.Error("direct transfer is not tried again after the pause")
			}
		})
	}
}

func TestABodyTheBucketRefusesGoesThroughTheDoorAndIsNotAFailure(t *testing.T) {
	d := newDirectDoor(t)
	d.badDigest = true
	c := d.client(Config{})
	data := bigChunk('a')
	for i := 0; i < 2*directFailures; i++ {
		if err := c.PutChunk(context.Background(), "s1", i, hexOf(data), data); err != nil {
			t.Fatal(err)
		}
	}
	if d.doorPuts != 2*directFailures || d.grantCalls != 2*directFailures || len(c.direct.failures) != 0 {
		t.Fatalf("%d door PUTs, %d grants asked, %d failures counted: BadDigest is a bad body, not a failing bucket",
			d.doorPuts, d.grantCalls, len(c.direct.failures))
	}
}

func TestAChunkTheConfirmDidNotKeepGoesThroughTheDoor(t *testing.T) {
	d := newDirectDoor(t)
	d.resend = true
	c := d.client(Config{})
	data := bigChunk('a')
	if err := c.PutChunk(context.Background(), "s1", 0, hexOf(data), data); err != nil {
		t.Fatal(err)
	}
	if len(d.bucketPuts) != 1 || d.doorPuts != 1 {
		t.Fatalf("%d bucket PUTs, %d door PUTs", len(d.bucketPuts), d.doorPuts)
	}
}

func TestA404WithoutTheStagingCodeMeansNoDirectTransferOnThisServer(t *testing.T) {
	d := newDirectDoor(t)
	d.noGrants = true
	c := d.client(Config{})
	data := bigChunk('a')
	for i := 0; i < 3; i++ {
		if err := c.PutChunk(context.Background(), "s1", i, hexOf(data), data); err != nil {
			t.Fatal(err)
		}
	}
	if d.grantCalls != 1 || d.doorPuts != 3 {
		t.Fatalf("the missing route was asked %d times (want once), %d door PUTs", d.grantCalls, d.doorPuts)
	}
	c.direct.now = func() time.Time { return time.Now().Add(directPause + time.Second) }
	if c.direct.usable() {
		t.Fatal("a server without the grant route is asked again later")
	}

	// A missing staging answers 404 too, with its code: that is not a server without direct transfer.
	d = newDirectDoor(t)
	d.noStaging = true
	c = d.client(Config{})
	if err := c.PutChunk(context.Background(), "s1", 0, hexOf(data), data); CodeOf(err) != CodeStagingNotFound {
		t.Fatalf("a missing staging: %v", err)
	}
	if !c.direct.usable() {
		t.Fatal("a missing staging turned direct transfer off")
	}
}

func TestADoorWithDirectOffIsNotAskedForAWhile(t *testing.T) {
	d := newDirectDoor(t)
	d.grantStatus = "DOOR"
	c := d.client(Config{})
	data := bigChunk('a')
	for i := 0; i < 3; i++ {
		if err := c.PutChunk(context.Background(), "s1", i, hexOf(data), data); err != nil {
			t.Fatal(err)
		}
	}
	if d.grantCalls != 1 || d.doorPuts != 3 {
		t.Fatalf("%d grants asked (want one), %d door PUTs", d.grantCalls, d.doorPuts)
	}
}

func TestAReadComesFromTheBucketAndFromTheDoorWhenThatFails(t *testing.T) {
	d := newDirectDoor(t)
	d.blob = []byte("the chunk's bytes")
	c := d.client(Config{ChunkHeaderTimeout: 200 * time.Millisecond})
	read := func() string {
		t.Helper()
		got, err := c.Chunk(context.Background(), "x", int64(len(d.blob)))
		if err != nil {
			t.Fatal(err)
		}
		return string(got)
	}
	if got := read(); got != string(d.blob) || d.bucketGets != 1 || d.doorReads != 0 {
		t.Fatalf("read %q with %d bucket reads and %d door reads", got, d.bucketGets, d.doorReads)
	}
	// A chunk is its bytes as stored, whatever encoding its writer told the bucket they are in.
	d.encoding = "gzip"
	if got := read(); got != string(d.blob) || d.bucketGets != 2 || d.doorReads != 0 {
		t.Fatalf("read %q with %d bucket reads and %d door reads of a chunk served as gzip", got, d.bucketGets, d.doorReads)
	}
	d.encoding = ""
	// The bucket refusing: the door's bytes, and one failure for the breaker, none for the door's health.
	d.bucketFails = http.StatusForbidden
	if got := read(); got != string(d.blob) || d.doorReads != 1 {
		t.Fatalf("read %q with %d door reads while the bucket refused", got, d.doorReads)
	}
	// The bucket answering nothing: the read falls back once its headers are late, not after the whole chunk deadline.
	d.bucketFails, d.bucketHangs = 0, 5*time.Second
	start := time.Now()
	if got := read(); got != string(d.blob) || d.doorReads != 2 {
		t.Fatalf("read %q with %d door reads while the bucket hung", got, d.doorReads)
	}
	if waited := time.Since(start); waited > 2*time.Second {
		t.Fatalf("a read waited %s for a bucket that answered nothing", waited)
	}
	if len(c.direct.failures) != 2 || len(c.health.failures) != 0 || c.Health().Offline() {
		t.Fatalf("%d direct failures (want 2), %d door failures (want 0)", len(c.direct.failures), len(c.health.failures))
	}
}

// No signed URL in any error (design §3.4, §4.2): Go's own error prints the whole URL, and a bucket may repeat it.
func TestNoErrorShowsASignedURL(t *testing.T) {
	shown := func(what string, err error) {
		t.Helper()
		if err == nil {
			t.Fatalf("%s: no error", what)
		}
		if text := err.Error(); strings.Contains(text, "X-Amz-Signature") || strings.Contains(text, "5ecre7") {
			t.Errorf("%s shows a signed URL: %s", what, text)
		}
	}
	for _, bucket := range []string{"answers 500", "is gone"} {
		d := newDirectDoor(t)
		d.doorFails, d.bucketFails = http.StatusBadGateway, http.StatusInternalServerError
		if bucket == "is gone" {
			d.bucket.Close()
		}
		c := d.client(Config{})
		data := bigChunk('a')
		// Both ways fail, so the caller has an error to show.
		shown("PutChunk's error when the bucket "+bucket, c.PutChunk(context.Background(), "s1", 0, hexOf(data), data))
		_, err := c.Chunk(context.Background(), "x", 5)
		shown("Chunk's error when the bucket "+bucket, err)
		_, err = c.direct.do(context.Background(), http.MethodPut, d.bucket.URL+"/bucket/incoming/g?"+fakeSignature, nil, data, 0, time.Second, 0)
		shown("the direct PUT's error when the bucket "+bucket, err)
		_, err = c.readDirect(context.Background(), d.bucket.URL+"/bucket/files/x?"+fakeSignature, 5)
		shown("the direct GET's error when the bucket "+bucket, err)
	}
	_, err := newDirect(nil).do(context.Background(), http.MethodPut, "http://bucket.invalid/%zz?"+fakeSignature, nil, []byte("x"), 0, time.Second, 0)
	shown("the error of an unparsable URL", err)
}
