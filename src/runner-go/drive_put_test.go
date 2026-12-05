package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakePutDrive is the door as one drive_put sees it: it answers the held question from held (nil: a server without the
// route), records each chunk PUT, and refuses the first notHeld commits with DRIVE_CHUNK_NOT_HELD.
type fakePutDrive struct {
	held    []string
	notHeld int
	// onPut runs while a chunk PUT is in flight, after its body is read.
	onPut func()

	mu       sync.Mutex
	asked    []driveChunk
	puts     []int
	putSizes map[int]int
	commits  [][]driveChunk
}

func (d *fakePutDrive) serve(t *testing.T) *Transport {
	srv := newDriveTestServer(t, func(w http.ResponseWriter, r *http.Request) {
		route := strings.TrimPrefix(r.URL.Path, "/api/runner/drive")
		switch {
		case r.Method == "GET" && route == "/stat":
			fmt.Fprint(w, `{"id":"e1","kind":"FILE","path":"/f.bin","currentVersionId":"v0"}`)
		case r.Method == "POST" && route == "/stagings":
			fmt.Fprint(w, `{"id":"s1"}`)
		case r.Method == "POST" && route == "/chunks/held":
			if d.held == nil {
				http.NotFound(w, r)
				return
			}
			var body struct {
				Chunks []struct {
					SHA256 string `json:"sha256"`
					Size   int    `json:"size"`
				} `json:"chunks"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			d.mu.Lock()
			for _, c := range body.Chunks {
				d.asked = append(d.asked, driveChunk{Size: c.Size, SHA256: c.SHA256})
			}
			d.mu.Unlock()
			_ = json.NewEncoder(w).Encode(map[string]interface{}{"held": d.held})
		case r.Method == "PUT" && strings.HasPrefix(route, "/stagings/s1/chunks/"):
			var idx int
			fmt.Sscanf(strings.TrimPrefix(route, "/stagings/s1/chunks/"), "%d", &idx)
			data, _ := io.ReadAll(r.Body)
			if sha256Hex(data) != r.Header.Get("X-Orbit-Chunk-Sha256") {
				t.Errorf("chunk %d arrived with bytes that are not its sha256", idx)
			}
			if d.onPut != nil {
				d.onPut()
			}
			d.mu.Lock()
			d.puts = append(d.puts, idx)
			if d.putSizes == nil {
				d.putSizes = map[int]int{}
			}
			d.putSizes[idx] = len(data)
			d.mu.Unlock()
		case r.Method == "POST" && route == "/commit":
			var body struct {
				Chunks []driveChunk `json:"chunks"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			d.mu.Lock()
			d.commits = append(d.commits, body.Chunks)
			refuse := len(d.commits) <= d.notHeld
			d.mu.Unlock()
			if refuse {
				w.WriteHeader(409)
				fmt.Fprint(w, `{"code":"DRIVE_CHUNK_NOT_HELD","message":"Chunk 1 names content this account has not sent; send the chunk first."}`)
				return
			}
			fmt.Fprint(w, `{"entryId":"e1","versionId":"v1","newVersion":true,"sizeBytes":1}`)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})
	return newCallerTransport(srv.URL, "runner-secret", runnerCallerMCP)
}

func (d *fakePutDrive) sentChunks() []int {
	d.mu.Lock()
	defer d.mu.Unlock()
	sent := append([]int{}, d.puts...)
	sort.Ints(sent)
	return sent
}

// drivePutTestFile is a file of full chunks, each filled with the byte given for it, and a short tail.
func drivePutTestFile(fills string, tail string) ([]byte, []driveChunk) {
	var data []byte
	for _, fill := range []byte(fills) {
		data = append(data, bytes.Repeat([]byte{fill}, driveChunkSize)...)
	}
	data = append(data, tail...)
	var chunks []driveChunk
	for offset := 0; offset < len(data); offset += driveChunkSize {
		end := offset + driveChunkSize
		if end > len(data) {
			end = len(data)
		}
		chunks = append(chunks, driveChunk{Index: len(chunks), Size: end - offset, SHA256: sha256Hex(data[offset:end])})
	}
	return data, chunks
}

func TestDrivePutSendsOnlyChunksTheAccountDoesNotHold(t *testing.T) {
	// Chunk 1 is held, and chunk 3 is chunk 0's bytes again.
	data, chunks := drivePutTestFile("abca", "tail")
	drive := &fakePutDrive{held: []string{chunks[1].SHA256}}
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), drive.serve(t), bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatal(err)
	}
	var asked []driveChunk
	for _, c := range chunks {
		asked = append(asked, driveChunk{Size: c.Size, SHA256: c.SHA256})
	}
	if !reflect.DeepEqual(drive.asked, asked) {
		t.Errorf("the held question named %v, want every chunk %v", drive.asked, asked)
	}
	if sent := drive.sentChunks(); !reflect.DeepEqual(sent, []int{0, 2, 4}) {
		t.Errorf("sent chunks %v, want only 0, 2 and 4", sent)
	}
	if drive.putSizes[4] != 4 {
		t.Errorf("the last chunk went up with %d bytes, want 4", drive.putSizes[4])
	}
	if len(drive.commits) != 1 || !reflect.DeepEqual(drive.commits[0], chunks) {
		t.Errorf("commits named %v, want one naming every chunk %v", drive.commits, chunks)
	}
	if progress.sent != int64(len(data)) {
		t.Errorf("progress counted %d bytes, want the file's %d", progress.sent, len(data))
	}
}

func TestDrivePutSendsEveryChunkToAServerWithoutTheHeldQuestion(t *testing.T) {
	data, chunks := drivePutTestFile("ab", "")
	drive := &fakePutDrive{}
	if _, _, err := sendDriveFile(context.Background(), drive.serve(t), bytes.NewReader(data), "/f.bin", driveWriter{}, nil); err != nil {
		t.Fatal(err)
	}
	if sent := drive.sentChunks(); !reflect.DeepEqual(sent, []int{0, 1}) {
		t.Errorf("sent chunks %v, want both", sent)
	}
	if len(drive.commits) != 1 || !reflect.DeepEqual(drive.commits[0], chunks) {
		t.Errorf("commits named %v, want one naming %v", drive.commits, chunks)
	}
}

func TestDrivePutSendsASkippedChunkTheCommitNoLongerHolds(t *testing.T) {
	data, chunks := drivePutTestFile("ab", "")
	drive := &fakePutDrive{held: []string{chunks[1].SHA256}, notHeld: 1}
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), drive.serve(t), bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(drive.puts, []int{0, 1}) || len(drive.commits) != 2 {
		t.Errorf("sent chunks %v over %d commits, want 0 then 1 and two commits", drive.puts, len(drive.commits))
	}
	if progress.sent != int64(len(data)) {
		t.Errorf("progress counted %d bytes, want the file's %d", progress.sent, len(data))
	}
}

func TestDrivePutKeepsAtMostFourChunksInFlight(t *testing.T) {
	data, chunks := drivePutTestFile("abcdefghi", "")
	var mu sync.Mutex
	inFlight, most := 0, 0
	four := make(chan struct{})
	drive := &fakePutDrive{held: []string{}}
	drive.onPut = func() {
		mu.Lock()
		inFlight++
		if inFlight > most {
			most = inFlight
		}
		if inFlight == drivePutInFlight {
			select {
			case <-four:
			default:
				close(four)
			}
		}
		mu.Unlock()
		// Hold every PUT until four are in flight together, then a moment more so a fifth would show.
		select {
		case <-four:
		case <-time.After(10 * time.Second):
		}
		time.Sleep(50 * time.Millisecond)
		mu.Lock()
		inFlight--
		mu.Unlock()
	}
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), drive.serve(t), bytes.NewReader(data), "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatal(err)
	}
	if most != 4 || drivePutInFlight != 4 {
		t.Errorf("most chunk PUTs in flight = %d, want 4", most)
	}
	if sent := drive.sentChunks(); !reflect.DeepEqual(sent, []int{0, 1, 2, 3, 4, 5, 6, 7, 8}) {
		t.Errorf("sent chunks %v, want all nine once", sent)
	}
	if len(drive.commits) != 1 || !reflect.DeepEqual(drive.commits[0], chunks) {
		t.Errorf("commit named %v, want every chunk in order", drive.commits)
	}
	if progress.sent != int64(len(data)) {
		t.Errorf("progress counted %d bytes, want the file's %d", progress.sent, len(data))
	}
}

func TestDrivePutStopsAtTheFirstChunkThatFails(t *testing.T) {
	data, _ := drivePutTestFile("abcdefghi", "")
	drive := &fakePutDrive{held: []string{}}
	transport := drive.serve(t)
	// The file is shorter than it was hashed: a chunk past its end cannot be read.
	_, _, err := sendDriveFile(context.Background(), transport, &shrinkingReader{data: data, after: 9}, "/f.bin", driveWriter{}, nil)
	if err == nil || !strings.Contains(err.Error(), "changed while it was being sent") {
		t.Fatalf("err = %v, want the file-changed refusal", err)
	}
	if len(drive.commits) != 0 {
		t.Errorf("a file that failed part-way was committed: %v", drive.commits)
	}
}

func TestDrivePutRefusesAChunkWhoseBytesChangedAfterTheyWereHashed(t *testing.T) {
	data, _ := drivePutTestFile("ab", "")
	drive := &fakePutDrive{held: []string{}}
	// Same length, other bytes, from the second pass on.
	_, _, err := sendDriveFile(context.Background(), drive.serve(t), &shrinkingReader{data: data, after: 2, then: bytes.Repeat([]byte{'z'}, len(data))}, "/f.bin", driveWriter{}, nil)
	if !errors.Is(err, errDriveFileChanged) {
		t.Fatalf("err = %v, want the file-changed refusal", err)
	}
	if len(drive.puts) != 0 || len(drive.commits) != 0 {
		t.Errorf("changed bytes were sent (%v) or committed (%v)", drive.puts, drive.commits)
	}
}

// patternFile is a file of `chunks` whole chunks, chunk i filled with byte i, that holds none of its bytes. It records
// what onRead is told: each chunk index as it is first read.
type patternFile struct {
	chunks int
	onRead func(index int)
}

func (f patternFile) ReadAt(p []byte, off int64) (int, error) {
	index := int(off / driveChunkSize)
	if index >= f.chunks {
		return 0, io.EOF
	}
	if f.onRead != nil {
		f.onRead(index)
	}
	for i := range p {
		p[i] = byte(index)
	}
	return len(p), nil
}

// hashedRuns is everything hashDriveChunks hands over for a file.
func hashedRuns(file io.ReaderAt) []driveHashedRun {
	runs := make(chan driveHashedRun)
	go hashDriveChunks(context.Background(), file, runs)
	var got []driveHashedRun
	for run := range runs {
		got = append(got, run)
	}
	return got
}

func TestHashDriveChunksHandsAFileOverARunAtATime(t *testing.T) {
	data, want := drivePutTestFile("abcdefghij", "tail")
	got := hashedRuns(bytes.NewReader(data))
	if len(got) != 2 || !reflect.DeepEqual(got[0].chunks, want[:driveGrantRun]) || !reflect.DeepEqual(got[1].chunks, want[driveGrantRun:]) || got[0].err != nil || got[1].err != nil {
		t.Errorf("a file of ten chunks and a tail came as %v, want a run of %d chunks and a run of 3: %v", got, driveGrantRun, want)
	}
	// A file that ends with a run has no run after it, and an empty file has none at all.
	if got := hashedRuns(patternFile{chunks: 2 * driveGrantRun}); len(got) != 2 || len(got[1].chunks) != driveGrantRun || got[1].chunks[driveGrantRun-1].Index != 2*driveGrantRun-1 {
		t.Errorf("a file of two whole runs came as %v", got)
	}
	if got := hashedRuns(bytes.NewReader(nil)); len(got) != 0 {
		t.Errorf("an empty file came as %v, want no run", got)
	}
}

var errTestRead = errors.New("input/output error")

func TestHashDriveChunksHandsOverAReadThatFailed(t *testing.T) {
	file := &shrinkingReader{data: bytes.Repeat([]byte{'a'}, 2*driveChunkSize), after: 0, fails: errTestRead}
	got := hashedRuns(file)
	if len(got) != 1 || got[0].err != errTestRead || got[0].chunks != nil {
		t.Errorf("a file whose second read fails came as %v, want the read's error alone", got)
	}
	if _, _, err := sendDriveFile(context.Background(), (&fakePutDrive{held: []string{}}).serve(t), &shrinkingReader{data: file.data, after: 0, fails: errTestRead}, "/f.bin", driveWriter{}, nil); !errors.Is(err, errTestRead) {
		t.Errorf("drive put of that file: err = %v, want the read's error", err)
	}
}

func TestHashDriveChunksStopsWhenNobodyTakesItsRuns(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	runs := make(chan driveHashedRun)
	go hashDriveChunks(ctx, patternFile{chunks: 3 * driveGrantRun}, runs)
	<-runs
	cancel()
	select {
	case _, more := <-runs:
		// The run it was holding out may still be taken; the one after is not hashed.
		if more {
			if _, more = <-runs; more {
				t.Error("the reader went on after its context was done")
			}
		}
	case <-time.After(10 * time.Second):
		t.Error("the reader did not end when its context was done")
	}
}

func TestDrivePutSendsAFilesFirstChunksBeforeItHasHashedTheRest(t *testing.T) {
	// Three runs and a chunk. The reader is at most two runs ahead of the senders, so by the time it reads the last
	// chunk the first ones have gone up.
	const chunks = 3*driveGrantRun + 1
	drive := &fakePutDrive{held: []string{}}
	var once sync.Once
	sentBefore := -1
	file := patternFile{chunks: chunks, onRead: func(index int) {
		if index == chunks-1 {
			once.Do(func() { sentBefore = len(drive.sentChunks()) })
		}
	}}
	progress := &driveProgress{}
	if _, _, err := sendDriveFile(context.Background(), drive.serve(t), file, "/f.bin", driveWriter{}, progress); err != nil {
		t.Fatal(err)
	}
	if sentBefore < 1 {
		t.Errorf("%d chunks had gone up when the last chunk was first read, want some: the file was hashed through first", sentBefore)
	}
	if sent := drive.sentChunks(); len(sent) != chunks || sent[0] != 0 || sent[chunks-1] != chunks-1 {
		t.Errorf("sent chunks %v, want all %d once", sent, chunks)
	}
	if len(drive.commits) != 1 || len(drive.commits[0]) != chunks || drive.commits[0][chunks-1].Index != chunks-1 {
		t.Errorf("commits %v, want one naming all %d chunks in order", drive.commits, chunks)
	}
	if progress.sent != chunks*driveChunkSize {
		t.Errorf("progress counted %d bytes, want the file's %d", progress.sent, chunks*driveChunkSize)
	}
}

// shrinkingReader answers its first `after` reads in full, then as `then` (nil: an empty file), or with `fails`.
type shrinkingReader struct {
	mu    sync.Mutex
	data  []byte
	reads int
	after int
	then  []byte
	fails error
}

func (s *shrinkingReader) ReadAt(p []byte, off int64) (int, error) {
	s.mu.Lock()
	s.reads++
	gone := s.reads > s.after+1
	s.mu.Unlock()
	if gone && s.fails != nil {
		return 0, s.fails
	}
	if gone {
		return bytes.NewReader(s.then).ReadAt(p, off)
	}
	return bytes.NewReader(s.data).ReadAt(p, off)
}
