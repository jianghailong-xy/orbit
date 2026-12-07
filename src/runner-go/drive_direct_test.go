package main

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
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// The signature every URL the fake door grants carries: no error, log or tool result may ever show it.
const fakeSignature = "X-Amz-Signature=5ecre7"

// fakeDirectDrive is a door with direct transfer and the bucket behind it. The door grants each chunk of 1 MiB and more a
// presigned PUT to the chunk's own name, files/<sha256>, that can only create it and carries the grant as metadata; a
// chunk asked about again after the bucket refused that PUT gets a PUT to incoming/<grant>. The door keeps a confirmed
// chunk only when the bucket holds the granted bytes under that grant, and redirects a read that asks for it to the
// bucket. The bucket refuses a body that does not match its signed checksum, and then a PUT to a name it holds, as RGW
// does.
type fakeDirectDrive struct {
	t      *testing.T
	door   *httptest.Server
	bucket *httptest.Server

	// What the door answers.
	noGrants    bool                 // the grant route is not there
	grantStatus func(idx int) string // "" for DIRECT
	again       map[int]string       // what a chunk asked about again is answered, "" for DIRECT
	resend      map[int]bool         // confirms answered RESEND
	doorFails   int                  // the status every chunk PUT through the door answers, or 0
	chunks      map[string][]byte    // what reads serve, by sha256
	bucketBytes map[string][]byte    // what the bucket serves instead for a sha256
	taken       map[string]bool      // the names the bucket holds an object at
	encoding    string               // the Content-Encoding the bucket serves a chunk with, as a writer may have set
	// What the bucket answers instead of taking a request, or 0; with it the request's whole URL, as a careless server might.
	bucketFails int
	badDigest   bool

	mu         sync.Mutex
	grantCalls int
	askedAgain []int          // the chunks asked about again, naming the grant the bucket refused
	confirmed  map[int]string // idx → the grant its confirm named
	doorPuts   []int
	bucketPuts map[string][]byte // grant → bytes
	bucketGets int
	doorReads  int
	inFlight   int
	mostFlight int
	commits    [][]driveChunk
}

func newFakeDirectDrive(t *testing.T) *fakeDirectDrive {
	d := &fakeDirectDrive{t: t, confirmed: map[int]string{}, bucketPuts: map[string][]byte{}, chunks: map[string][]byte{}, taken: map[string]bool{}}
	d.bucket = httptest.NewServer(http.HandlerFunc(d.serveBucket))
	d.door = httptest.NewServer(http.HandlerFunc(d.serveDoor))
	t.Cleanup(d.bucket.Close)
	t.Cleanup(d.door.Close)
	return d
}

func (d *fakeDirectDrive) transport() *Transport {
	tr := NewTransport(d.door.URL, "runner-secret")
	tr.caller = runnerCallerMCP
	return tr
}

func (d *fakeDirectDrive) serveBucket(w http.ResponseWriter, r *http.Request) {
	for _, name := range []string{"Authorization", runnerCallerHeader, driveDirectHeader, "X-Orbit-Chunk-Sha256"} {
		if r.Header.Get(name) != "" {
			d.t.Errorf("the bucket was sent the runner's %s header", name)
		}
	}
	if asked := r.Header.Get("Accept-Encoding"); asked != "" {
		d.t.Errorf("the bucket was asked for an encoding of a chunk: %s", asked)
	}
	if !strings.Contains(r.URL.RawQuery, fakeSignature) {
		d.t.Errorf("a bucket request without the granted signature: %s", r.URL.Path)
	}
	d.mu.Lock()
	d.inFlight++
	if d.inFlight > d.mostFlight {
		d.mostFlight = d.inFlight
	}
	fails, badDigest := d.bucketFails, d.badDigest
	d.mu.Unlock()
	defer func() {
		d.mu.Lock()
		d.inFlight--
		d.mu.Unlock()
	}()
	body, _ := io.ReadAll(r.Body)
	if fails != 0 {
		w.WriteHeader(fails)
		fmt.Fprintf(w, "<Error><Code>InternalError</Code><Resource>%s</Resource></Error>", r.URL.String())
		return
	}
	switch r.Method {
	case http.MethodPut:
		digest := sha256.Sum256(body)
		if badDigest || r.Header.Get("x-amz-checksum-sha256") != base64.StdEncoding.EncodeToString(digest[:]) ||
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
		d.mu.Lock()
		defer d.mu.Unlock()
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
		d.mu.Lock()
		d.bucketGets++
		sum := strings.TrimPrefix(r.URL.Path, "/bucket/files/")
		data, ok := d.chunks[sum]
		if other, changed := d.bucketBytes[sum]; changed {
			data = other
		}
		d.mu.Unlock()
		if !ok {
			http.NotFound(w, r)
			return
		}
		if d.encoding != "" {
			w.Header().Set("Content-Encoding", d.encoding)
		}
		_, _ = w.Write(data)
	}
}

func (d *fakeDirectDrive) serveDoor(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("Authorization") != "Bearer runner-secret" {
		d.t.Errorf("%s %s did not carry the runner credential", r.Method, r.URL.Path)
	}
	route := strings.TrimPrefix(r.URL.Path, "/api/runner/drive")
	switch {
	case r.Method == "GET" && route == "/stat":
		fmt.Fprint(w, `{"id":"e1","kind":"FILE","path":"/f.bin","currentVersionId":"v0"}`)
	case r.Method == "POST" && route == "/stagings":
		fmt.Fprint(w, `{"id":"s1"}`)
	case r.Method == "POST" && route == "/chunks/held":
		fmt.Fprint(w, `{"held":[]}`)
	case r.Method == "POST" && route == "/stagings/s1/chunk-grants":
		d.mu.Lock()
		d.grantCalls++
		d.mu.Unlock()
		if d.noGrants {
			http.NotFound(w, r)
			return
		}
		var body struct {
			Chunks []struct {
				driveChunk
				Refused string `json:"refused"`
			} `json:"chunks"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		answers := []map[string]interface{}{}
		for _, c := range body.Chunks {
			if c.Size < driveDirectMinBytes {
				d.t.Errorf("chunk %d of %d bytes was asked a grant", c.Index, c.Size)
			}
			status := ""
			if d.grantStatus != nil {
				status = d.grantStatus(c.Index)
			}
			raw, _ := hex.DecodeString(c.SHA256)
			headers := map[string]string{
				"x-amz-checksum-sha256": base64.StdEncoding.EncodeToString(raw), "x-amz-sdk-checksum-algorithm": "SHA256",
				"x-amz-acl": "bucket-owner-full-control",
			}
			grant := fmt.Sprintf("grant-%d", c.Index)
			key := "files/" + c.SHA256
			if c.Refused != "" {
				// Asked again: the grant the bucket refused is named, and the chunk gets a key of its own.
				if c.Refused != grant {
					d.t.Errorf("chunk %d was asked about again naming grant %q, want %q", c.Index, c.Refused, grant)
				}
				d.mu.Lock()
				d.askedAgain = append(d.askedAgain, c.Index)
				d.mu.Unlock()
				status = d.again[c.Index]
				grant = fmt.Sprintf("again-%d", c.Index)
				key = "incoming/" + grant
			} else {
				headers["if-none-match"] = "*"
				headers["x-amz-meta-orbit-grant"] = grant
			}
			if status != "" {
				answers = append(answers, map[string]interface{}{"idx": c.Index, "status": status})
				continue
			}
			answers = append(answers, map[string]interface{}{
				"idx": c.Index, "status": "DIRECT", "grant": grant, "headers": headers,
				"url": d.bucket.URL + "/bucket/" + key + "?X-Amz-Algorithm=AWS4-HMAC-SHA256&" + fakeSignature,
			})
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"chunks": answers})
	case r.Method == "POST" && route == "/stagings/s1/chunk-confirms":
		var body struct {
			Chunks []struct {
				driveChunk
				Grant string `json:"grant"`
			} `json:"chunks"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if len(body.Chunks) == 0 || len(body.Chunks) > driveGrantRun {
			d.t.Errorf("a confirm of %d chunks", len(body.Chunks))
		}
		answers := []map[string]interface{}{}
		d.mu.Lock()
		for _, c := range body.Chunks {
			status := "RESEND"
			if sent, ok := d.bucketPuts[c.Grant]; ok && sha256Hex(sent) == c.SHA256 && len(sent) == c.Size && !d.resend[c.Index] {
				status = "KEPT"
				d.confirmed[c.Index] = c.Grant
			}
			answers = append(answers, map[string]interface{}{"idx": c.Index, "status": status})
		}
		d.mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"chunks": answers})
	case r.Method == "PUT" && strings.HasPrefix(route, "/stagings/s1/chunks/"):
		var idx int
		fmt.Sscanf(strings.TrimPrefix(route, "/stagings/s1/chunks/"), "%d", &idx)
		data, _ := io.ReadAll(r.Body)
		if d.doorFails != 0 {
			w.WriteHeader(d.doorFails)
			fmt.Fprint(w, `{"message":"the store is not answering"}`)
			return
		}
		if sha256Hex(data) != r.Header.Get("X-Orbit-Chunk-Sha256") {
			d.t.Errorf("chunk %d arrived at the door with bytes that are not its sha256", idx)
		}
		d.mu.Lock()
		d.doorPuts = append(d.doorPuts, idx)
		d.mu.Unlock()
	case r.Method == "POST" && route == "/commit":
		var body struct {
			Chunks []driveChunk `json:"chunks"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		d.mu.Lock()
		d.commits = append(d.commits, body.Chunks)
		d.mu.Unlock()
		fmt.Fprint(w, `{"entryId":"e1","versionId":"v1","newVersion":true,"sizeBytes":1}`)
	case r.Method == "GET" && route == "/manifest":
		var sums []string
		for sum := range d.chunks {
			sums = append(sums, sum)
		}
		sort.Strings(sums)
		chunks, offset := []map[string]interface{}{}, 0
		for i, sum := range sums {
			chunks = append(chunks, map[string]interface{}{"idx": i, "offset": offset, "size": len(d.chunks[sum]), "sha256": sum})
			offset += len(d.chunks[sum])
		}
		_ = json.NewEncoder(w).Encode(map[string]interface{}{"entryId": "e1", "sizeBytes": offset, "chunks": chunks})
	case r.Method == "GET" && strings.HasPrefix(route, "/chunks/"):
		sum := strings.TrimPrefix(route, "/chunks/")
		if r.Header.Get(driveDirectHeader) == "1" {
			w.Header().Set("Location", d.bucket.URL+"/bucket/files/"+sum+"?"+fakeSignature)
			w.WriteHeader(http.StatusTemporaryRedirect)
			return
		}
		d.mu.Lock()
		d.doorReads++
		d.mu.Unlock()
		_, _ = w.Write(d.chunks[sum])
	default:
		d.t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
		http.NotFound(w, r)
	}
}

func (d *fakeDirectDrive) sentThroughTheDoor() []int {
	d.mu.Lock()
	defer d.mu.Unlock()
	sent := append([]int{}, d.doorPuts...)
	sort.Ints(sent)
	return sent
}

func TestDrivePutSendsLargeChunksStraightToTheBucket(t *testing.T) {
	data, chunks := drivePutTestFile("abcdef", "tail")
	drive := newFakeDirectDrive(t)
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), drive.transport(), bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatal(err)
	}
	// The six full chunks went to the bucket, each under its own grant and confirmed by it; the tail went through the door.
	for idx := 0; idx < 6; idx++ {
		grant := fmt.Sprintf("grant-%d", idx)
		if sent := drive.bucketPuts[grant]; sha256Hex(sent) != chunks[idx].SHA256 {
			t.Errorf("the bucket holds %d bytes under %s, not chunk %d", len(sent), grant, idx)
		}
		if drive.confirmed[idx] != grant {
			t.Errorf("chunk %d was confirmed with grant %q, want %q", idx, drive.confirmed[idx], grant)
		}
	}
	if sent := drive.sentThroughTheDoor(); !reflect.DeepEqual(sent, []int{6}) {
		t.Errorf("chunks sent through the door = %v, want only the tail [6]", sent)
	}
	if drive.mostFlight > drivePutInFlight {
		t.Errorf("%d PUTs were in flight at the bucket, more than %d", drive.mostFlight, drivePutInFlight)
	}
	if len(drive.commits) != 1 || !reflect.DeepEqual(drive.commits[0], chunks) {
		t.Errorf("commits = %v, want one naming all 7 chunks", drive.commits)
	}
	if progress.sent != int64(len(data)) {
		t.Errorf("progress counted %d bytes of %d", progress.sent, len(data))
	}
}

func TestDrivePutGoesThroughTheDoorWhenTheBucketFailsAndThenStopsTryingIt(t *testing.T) {
	data, _ := drivePutTestFile("abcdef", "tail")
	drive := newFakeDirectDrive(t)
	drive.bucketFails = http.StatusServiceUnavailable
	transport := drive.transport()
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), transport, bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatalf("a failing bucket failed the put: %v", err)
	}
	if sent := drive.sentThroughTheDoor(); !reflect.DeepEqual(sent, []int{0, 1, 2, 3, 4, 5, 6}) {
		t.Errorf("chunks sent through the door = %v, want every chunk", sent)
	}
	if progress.sent != int64(len(data)) {
		t.Errorf("progress counted %d bytes of %d: bytes the bucket did not take must not count twice", progress.sent, len(data))
	}
	// Six failures within a minute: the breaker is open, and the next file asks for no grant.
	if transport.direct.usable() {
		t.Error("direct transfer is still tried after six failures in a row")
	}
	asked := drive.grantCalls
	if _, _, err := sendDriveFile(context.Background(), transport, bytes.NewReader(data), "/f.bin", driveWriter{}, nil); err != nil {
		t.Fatal(err)
	}
	if drive.grantCalls != asked {
		t.Errorf("a grant was asked while the breaker was open")
	}
	// Ten minutes later it is tried again.
	transport.direct.now = func() time.Time { return time.Now().Add(driveDirectPause + time.Second) }
	if !transport.direct.usable() {
		t.Error("direct transfer is not tried again after the pause")
	}
}

func TestDrivePutCountsOnlyFailuresWithinAMinute(t *testing.T) {
	var d driveDirect
	at := time.Now()
	d.now = func() time.Time { return at }
	for i := 0; i < driveDirectFailures-1; i++ {
		d.failed()
	}
	at = at.Add(driveDirectWindow + time.Second)
	d.failed()
	if !d.usable() {
		t.Fatal("four failures and a fifth more than a minute later opened the breaker")
	}
	for i := 0; i < driveDirectFailures-1; i++ {
		d.failed()
	}
	if d.usable() {
		t.Fatal("five failures within a minute did not open the breaker")
	}
}

func TestDrivePutSendsABodyTheBucketRefusesThroughTheDoorWithoutCountingAFailure(t *testing.T) {
	data, _ := drivePutTestFile("abcdef", "")
	drive := newFakeDirectDrive(t)
	drive.badDigest = true
	transport := drive.transport()
	if _, _, err := sendDriveFile(context.Background(), transport, bytes.NewReader(data), "/f.bin", driveWriter{}, nil); err != nil {
		t.Fatal(err)
	}
	if sent := drive.sentThroughTheDoor(); !reflect.DeepEqual(sent, []int{0, 1, 2, 3, 4, 5}) {
		t.Errorf("chunks sent through the door = %v, want every chunk", sent)
	}
	if !transport.direct.usable() || len(transport.direct.failures) != 0 {
		t.Errorf("BadDigest counted toward the breaker: %d failures", len(transport.direct.failures))
	}
}

func TestDrivePutSendsAgainThroughTheDoorWhatAConfirmDidNotKeep(t *testing.T) {
	data, _ := drivePutTestFile("abc", "")
	drive := newFakeDirectDrive(t)
	drive.resend = map[int]bool{1: true}
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), drive.transport(), bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatal(err)
	}
	if sent := drive.sentThroughTheDoor(); !reflect.DeepEqual(sent, []int{1}) {
		t.Errorf("chunks sent through the door = %v, want [1]", sent)
	}
	if progress.sent != int64(len(data)) {
		t.Errorf("progress counted %d bytes of %d", progress.sent, len(data))
	}
}

func TestDrivePutUsesTheDoorForGoodOnAServerWithoutGrants(t *testing.T) {
	data, _ := drivePutTestFile("ab", "")
	drive := newFakeDirectDrive(t)
	drive.noGrants = true
	transport := drive.transport()
	for i := 0; i < 2; i++ {
		if _, _, err := sendDriveFile(context.Background(), transport, bytes.NewReader(data), "/f.bin", driveWriter{}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if drive.grantCalls != 1 {
		t.Errorf("the missing grant route was asked %d times, want once", drive.grantCalls)
	}
	if sent := drive.sentThroughTheDoor(); !reflect.DeepEqual(sent, []int{0, 0, 1, 1}) {
		t.Errorf("chunks sent through the door = %v", sent)
	}
	// Ten minutes do not bring the route back.
	transport.direct.now = func() time.Time { return time.Now().Add(driveDirectPause + time.Second) }
	if transport.direct.usable() {
		t.Error("a server without the grant route is asked again later")
	}
}

func TestDrivePutFollowsTheGrantOfEachChunk(t *testing.T) {
	data, _ := drivePutTestFile("abc", "")
	drive := newFakeDirectDrive(t)
	drive.grantStatus = func(idx int) string { return map[int]string{0: "HELD", 1: "", 2: "DOOR"}[idx] }
	transport := drive.transport()
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), transport, bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatal(err)
	}
	if len(drive.bucketPuts) != 1 || drive.confirmed[1] != "grant-1" {
		t.Errorf("the bucket took %d chunks and chunk 1 was confirmed with %q", len(drive.bucketPuts), drive.confirmed[1])
	}
	if sent := drive.sentThroughTheDoor(); !reflect.DeepEqual(sent, []int{2}) {
		t.Errorf("chunks sent through the door = %v, want [2]", sent)
	}
	if progress.sent != int64(len(data)) {
		t.Errorf("progress counted %d bytes of %d", progress.sent, len(data))
	}
	// A server that keeps a large chunk on the door has direct transfer off: it is not asked again for a while.
	if transport.direct.usable() {
		t.Error("a DOOR answer for a large chunk did not pause direct transfer")
	}
}

// The bucket holds an object at a chunk's name already (another writer's, or bytes the store keeps): the PUT is
// refused with 412, and the chunk is asked about again.
func TestDrivePutAsksAgainAboutAChunkWhoseNameTheBucketHolds(t *testing.T) {
	data, chunks := drivePutTestFile("abcd", "")
	for name, again := range map[string]map[int]string{
		"a key of its own": {},
		"held by now":      {1: "HELD", 2: "HELD"},
		"the door":         {1: "DOOR", 2: "DOOR"},
	} {
		t.Run(name, func(t *testing.T) {
			drive := newFakeDirectDrive(t)
			drive.taken[chunks[1].SHA256], drive.taken[chunks[2].SHA256] = true, true
			drive.again = again
			transport := drive.transport()
			progress := &driveProgress{}
			if _, _, err := sendDriveFile(context.Background(), transport, bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
				t.Fatal(err)
			}
			sort.Ints(drive.askedAgain)
			if !reflect.DeepEqual(drive.askedAgain, []int{1, 2}) {
				t.Errorf("chunks asked about again = %v, want [1 2]", drive.askedAgain)
			}
			// Chunks 0 and 3 went to their names; 1 and 2 as the second answer said.
			wantConfirmed := map[int]string{0: "grant-0", 3: "grant-3"}
			var wantDoor []int
			switch name {
			case "a key of its own":
				wantConfirmed[1], wantConfirmed[2] = "again-1", "again-2"
				for _, idx := range []int{1, 2} {
					if sent := drive.bucketPuts[fmt.Sprintf("again-%d", idx)]; sha256Hex(sent) != chunks[idx].SHA256 {
						t.Errorf("the bucket holds %d bytes under chunk %d's second grant, not the chunk", len(sent), idx)
					}
				}
			case "the door":
				wantDoor = []int{1, 2}
			}
			if !reflect.DeepEqual(drive.confirmed, wantConfirmed) {
				t.Errorf("confirmed = %v, want %v", drive.confirmed, wantConfirmed)
			}
			if sent := drive.sentThroughTheDoor(); !reflect.DeepEqual(sent, append([]int{}, wantDoor...)) {
				t.Errorf("chunks sent through the door = %v, want %v", sent, wantDoor)
			}
			if len(drive.commits) != 1 || !reflect.DeepEqual(drive.commits[0], chunks) {
				t.Errorf("commits = %v, want one naming all 4 chunks", drive.commits)
			}
			if progress.sent != int64(len(data)) {
				t.Errorf("progress counted %d bytes of %d: a refused PUT's bytes must not count", progress.sent, len(data))
			}
			// A bucket that refuses a name it holds is working: nothing counts toward the breaker.
			if !transport.direct.usable() || len(transport.direct.failures) != 0 {
				t.Errorf("a 412 counted toward the breaker: %d failures", len(transport.direct.failures))
			}
		})
	}
}

func TestDriveSyncAsksAgainAboutAChunkWhoseNameTheBucketHolds(t *testing.T) {
	data, chunks := drivePutTestFile("a", "")
	for name, again := range map[string]string{"a key of its own": "", "held by now": "HELD", "the door": "DOOR"} {
		t.Run(name, func(t *testing.T) {
			drive := newFakeDirectDrive(t)
			drive.taken[chunks[0].SHA256] = true
			drive.again = map[int]string{0: again}
			counter := &driveProgress{}
			if err := drive.transport().stageDriveChunk(context.Background(), "s1", chunks[0], data, counter); err != nil {
				t.Fatal(err)
			}
			wantConfirmed, wantDoor := map[int]string{}, []int{}
			switch name {
			case "a key of its own":
				wantConfirmed[0] = "again-0"
			case "the door":
				wantDoor = []int{0}
			}
			if !reflect.DeepEqual(drive.confirmed, wantConfirmed) || !reflect.DeepEqual(drive.sentThroughTheDoor(), wantDoor) {
				t.Errorf("confirmed %v and door PUTs %v, want %v and %v", drive.confirmed, drive.doorPuts, wantConfirmed, wantDoor)
			}
			if !reflect.DeepEqual(drive.askedAgain, []int{0}) || counter.sent != int64(len(data)) {
				t.Errorf("asked again %v, %d bytes counted of %d", drive.askedAgain, counter.sent, len(data))
			}
		})
	}
}

func TestDriveSyncStagesAChunkStraightToTheBucket(t *testing.T) {
	data, chunks := drivePutTestFile("a", "")
	drive := newFakeDirectDrive(t)
	transport := drive.transport()
	counter := &driveProgress{}
	if err := transport.stageDriveChunk(context.Background(), "s1", chunks[0], data, counter); err != nil {
		t.Fatal(err)
	}
	if drive.confirmed[0] != "grant-0" || len(drive.doorPuts) != 0 || counter.sent != int64(len(data)) {
		t.Errorf("confirmed %q, %d door PUTs, %d bytes counted", drive.confirmed[0], len(drive.doorPuts), counter.sent)
	}
	// A small chunk asks nothing and goes through the door.
	small := []byte("small")
	asked := drive.grantCalls
	if err := transport.stageDriveChunk(context.Background(), "s1", driveChunk{Index: 1, Size: len(small), SHA256: sha256Hex(small)}, small, counter); err != nil {
		t.Fatal(err)
	}
	if drive.grantCalls != asked || !reflect.DeepEqual(drive.sentThroughTheDoor(), []int{1}) {
		t.Errorf("the small chunk: %d grant calls more, door PUTs %v", drive.grantCalls-asked, drive.doorPuts)
	}
	// The bucket down: the door takes it, and the count is the chunk's once.
	drive.bucketFails = http.StatusInternalServerError
	counter = &driveProgress{}
	if err := transport.stageDriveChunk(context.Background(), "s1", driveChunk{Index: 2, Size: len(data), SHA256: chunks[0].SHA256}, data, counter); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(drive.sentThroughTheDoor(), []int{1, 2}) || counter.sent != int64(len(data)) {
		t.Errorf("door PUTs %v, %d bytes counted", drive.doorPuts, counter.sent)
	}
}

// No signed URL may reach an error, a tool result or the progress line (design §3.4, §4.2): the URL a grant or a
// redirect carries is a credential for five minutes.
func TestDriveDirectNeverShowsASignedURL(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	shown := func(what, text string) {
		t.Helper()
		if strings.Contains(text, "X-Amz-Signature") || strings.Contains(text, "5ecre7") {
			t.Errorf("%s shows a signed URL: %s", what, text)
		}
	}
	data, _ := drivePutTestFile("ab", "")
	local := writeTestFile(t, filepath.Join(uploadsDir(fileTestSession), "f.bin"), string(data))

	// The bucket answers an error that repeats the URL, then nothing at all (Go's own error prints the URL); each time
	// the door fails too, so the tool has an error to show.
	for _, bucket := range []string{"answers 500", "is gone"} {
		drive := newFakeDirectDrive(t)
		drive.doorFails = http.StatusBadGateway
		drive.bucketFails = http.StatusInternalServerError
		if bucket == "is gone" {
			drive.bucket.Close()
		}
		transport := drive.transport()
		s := &mcpServer{sessionID: fileTestSession, t: transport}
		shown("drive_put's error when the bucket "+bucket, fileToolText(t, s, "drive_put", map[string]interface{}{"localPath": local, "path": "/f.bin"}, true))
		_, err := transport.direct.do(context.Background(), http.MethodPut, drive.bucket.URL+"/bucket/incoming/g?"+fakeSignature, nil, []byte("x"), 0, nil)
		if err == nil {
			t.Fatalf("a PUT to a bucket that %s succeeded", bucket)
		}
		shown("the direct PUT's error when the bucket "+bucket, err.Error())
		_, err = transport.direct.do(context.Background(), http.MethodGet, drive.bucket.URL+"/bucket/files/x?"+fakeSignature, nil, nil, 1, nil)
		if err == nil {
			t.Fatalf("a GET from a bucket that %s succeeded", bucket)
		}
		shown("the direct GET's error when the bucket "+bucket, err.Error())
	}
	// A URL that cannot even be parsed is not echoed either.
	var direct driveDirect
	_, err := direct.do(context.Background(), http.MethodPut, "http://bucket.invalid/%zz?"+fakeSignature, nil, []byte("x"), 0, nil)
	if err == nil {
		t.Fatal("an unparsable URL was sent")
	}
	shown("the error of an unparsable URL", err.Error())

	// What a transfer that worked answers.
	drive := newFakeDirectDrive(t)
	drive.chunks[sha256Hex(data[:driveChunkSize])] = data[:driveChunkSize]
	s := &mcpServer{sessionID: fileTestSession, t: drive.transport()}
	shown("drive_put's result", fileToolText(t, s, "drive_put", map[string]interface{}{"localPath": local, "path": "/f.bin"}, false))
	if len(drive.bucketPuts) != 2 {
		t.Fatalf("drive_put sent %d chunks to the bucket, want 2", len(drive.bucketPuts))
	}
	shown("drive_get's result", fileToolText(t, s, "drive_get", map[string]interface{}{"path": "/f.bin"}, false))
	if drive.bucketGets != 1 {
		t.Fatalf("drive_get read %d chunks from the bucket, want 1", drive.bucketGets)
	}
}

func TestDriveGetReadsFromTheBucketAndFromTheDoorWhenThatFails(t *testing.T) {
	t.Setenv("ORBIT_HOME", t.TempDir())
	content := []byte("the chunk's bytes")
	sum := sha256Hex(content)
	drive := newFakeDirectDrive(t)
	drive.chunks[sum] = content
	transport := drive.transport()
	s := &mcpServer{sessionID: fileTestSession, t: transport}
	read := func() string {
		t.Helper()
		var answer struct{ Path string }
		if err := json.Unmarshal([]byte(fileToolText(t, s, "drive_get", map[string]interface{}{"path": "/f.bin"}, false)), &answer); err != nil {
			t.Fatal(err)
		}
		got, err := os.ReadFile(answer.Path)
		if err != nil {
			t.Fatal(err)
		}
		return string(got)
	}
	// From the bucket, with nothing of the runner's in the request (serveBucket checks), and not through the door.
	if got := read(); got != string(content) || drive.bucketGets != 1 || drive.doorReads != 0 {
		t.Fatalf("read %q with %d bucket reads and %d door reads", got, drive.bucketGets, drive.doorReads)
	}
	// A chunk is its bytes as stored, whatever encoding its writer told the bucket they are in.
	drive.encoding = "gzip"
	if got := read(); got != string(content) || drive.bucketGets != 2 || drive.doorReads != 0 {
		t.Fatalf("read %q with %d bucket reads and %d door reads of a chunk served as gzip", got, drive.bucketGets, drive.doorReads)
	}
	drive.encoding = ""
	// The bucket failing: the same bytes through the door, and a failure counted.
	drive.bucketFails = http.StatusForbidden
	if got := read(); got != string(content) || drive.doorReads != 1 {
		t.Fatalf("read %q with %d door reads while the bucket failed", got, drive.doorReads)
	}
	if len(transport.direct.failures) != 1 {
		t.Errorf("the failed bucket read counted %d failures, want 1", len(transport.direct.failures))
	}
	// The bucket answering other bytes than the chunk's: the door's are used.
	drive.bucketFails = 0
	drive.bucketBytes = map[string][]byte{sum: []byte("other bytes than these")}
	if got := read(); got != string(content) || drive.doorReads != 2 {
		t.Fatalf("read %q with %d door reads while the bucket served other bytes", got, drive.doorReads)
	}
	drive.bucketBytes = nil
	// With the breaker open, the read does not ask for the bucket at all.
	transport.direct.pause()
	gets := drive.bucketGets
	if got := read(); got != string(content) || drive.bucketGets != gets {
		t.Fatalf("read %q with %d more bucket reads while the breaker was open", got, drive.bucketGets-gets)
	}
}
