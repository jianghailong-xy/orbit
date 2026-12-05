package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"
)

const (
	driveRoute     = "/runner/drive"
	driveChunkSize = 8 * 1024 * 1024
	driveTimeout   = 35 * time.Second
	// The most chunks drive_put sends at once, each in an 8 MiB buffer of its own.
	drivePutInFlight = 4
)

type driveEntry struct {
	ID               string  `json:"id"`
	Kind             string  `json:"kind"`
	Name             string  `json:"name"`
	Path             string  `json:"path"`
	SizeBytes        int64   `json:"sizeBytes"`
	Mtime            *string `json:"mtime"`
	CurrentVersionID string  `json:"currentVersionId,omitempty"`
}

type driveChunk struct {
	Index  int    `json:"idx"`
	Size   int    `json:"size"`
	SHA256 string `json:"sha256"`
}

type driveCommitResult struct {
	EntryID    string `json:"entryId"`
	VersionID  string `json:"versionId"`
	NewVersion bool   `json:"newVersion"`
	SizeBytes  int64  `json:"sizeBytes"`
}

type driveWriter struct {
	SessionID string `json:"sessionId,omitempty"`
}

// driveLink is a Drive file's link for a reply. Transcripts written while Drive was called Drive carry
// orbit-document:<id>, which every client still reads.
func driveLink(id string) string { return "orbit-drive:" + id }

// driveToolAliases are the Drive tools' names while Drive was called Drive. They are still served, so an engine, a
// saved prompt or a schedule that calls documents_put keeps working, and never listed.
var driveToolAliases = map[string]string{
	"documents_put":    "drive_put",
	"documents_get":    "drive_get",
	"documents_list":   "drive_list",
	"documents_move":   "drive_move",
	"documents_delete": "drive_delete",
	"documents_sync":   "drive_sync",
}

// canonicalToolName is the name a call is served under: a Drive tool's Drive name is its Drive one.
func canonicalToolName(name string) string {
	if current, ok := driveToolAliases[name]; ok {
		return current
	}
	return name
}

// driveMountRelative recognizes the spellings of a mounted drive path: ~/Drive, /home/orbit/Drive and the mount; ~/Documents and ~/Files are
// ordinary local paths. Every root's drive/ is the drive whichever one this Pod has.
func driveMountRelative(p string) (string, bool) {
	roots := []string{"~/Drive", driveHomePath, driveMountPath, driveRootPath + "/drive"}
	for _, legacy := range driveLegacyRootPaths {
		roots = append(roots, legacy+"/drive")
	}
	for _, root := range roots {
		if p == root || strings.HasPrefix(p, root+"/") {
			return strings.TrimPrefix(p, root), true
		}
	}
	return p, false
}

func normalizeDrivePath(p string) (string, error) {
	p, _ = driveMountRelative(p)
	for _, part := range strings.Split(p, "/") {
		if part == ".." {
			return "", errors.New("a drive path cannot contain a parent (..) segment")
		}
	}
	return path.Clean("/" + p), nil
}

func (s *mcpServer) callDriveTool(name string, args map[string]interface{}) (map[string]interface{}, bool) {
	switch name {
	case "drive_sync":
		if s.documentsOff {
			return toolResult(documentsOffMessage(name), true), true
		}
		raw, err := startDriveSyncJob(s.t, strings.TrimSpace(s.sessionID), getString(args, "localPath"), getString(args, "path"), getBool(args, "delete"))
		if err != nil {
			return toolResult(err.Error(), true), true
		}
		return toolResult(prettyJSON(raw), false), true
	case "drive_put", "drive_get", "drive_list", "drive_move", "drive_delete":
		if s.documentsOff {
			return toolResult(documentsOffMessage(name), true), true
		}
		progress := sessionDriveProgress(name, s.callToolUseID)
		raw, err := runDriveTool(s.t, fileToolContext{sessionID: strings.TrimSpace(s.sessionID), callTimeout: s.callTimeout, progress: progress}, name, args)
		progress.close()
		if err != nil {
			return toolResult(err.Error(), true), true
		}
		return toolResult(prettyJSON(raw), false), true
	default:
		return nil, false
	}
}

func runDriveTool(t *Transport, tool fileToolContext, name string, args map[string]interface{}) (json.RawMessage, error) {
	ctx, cancel := tool.callContext()
	defer cancel()
	pathArg := "path"
	if name == "drive_move" {
		pathArg = "from"
	}
	value := getString(args, pathArg)
	if value == "" && name != "drive_list" {
		return nil, fmt.Errorf("%s requires %s", name, pathArg)
	}
	p, err := normalizeDrivePath(value)
	if err != nil {
		return nil, err
	}

	writer := driveWriter{SessionID: tool.sessionID}
	var answer interface{}
	switch name {
	case "drive_put":
		answer, err = putDriveFile(ctx, t, tool, getString(args, "localPath"), p, writer)
	case "drive_get":
		answer, err = getDriveFile(ctx, t, tool, p)
	case "drive_list":
		query := url.Values{"path": {p}}
		if cursor := getString(args, "cursor"); cursor != "" {
			query.Set("cursor", cursor)
		}
		page := struct {
			Entries    []driveEntry `json:"entries"`
			NextCursor *string      `json:"nextCursor"`
		}{Entries: []driveEntry{}}
		err = t.do(ctx, http.MethodGet, driveRoute+"/list?"+query.Encode(), nil, &page, driveTimeout)
		answer = page
	case "drive_move":
		value := getString(args, "to")
		if value == "" {
			return nil, errors.New("drive_move requires to")
		}
		to, pathErr := normalizeDrivePath(value)
		if pathErr != nil {
			return nil, pathErr
		}
		// As drive_put does, the destination's folder is made first: the door's rename, which the mount shares,
		// refuses a missing folder as rename(2) does.
		if parent := path.Dir(to); parent != "/" {
			if err := driveWrite(ctx, t, "/mkdir", map[string]interface{}{"path": parent, "parents": true, "writer": writer}, nil); err != nil {
				return nil, err
			}
		}
		var entry json.RawMessage
		err = driveWrite(ctx, t, "/rename", map[string]interface{}{"from": p, "to": to, "noReplace": false, "writer": writer}, &entry)
		answer = entry
	case "drive_delete":
		var deleted json.RawMessage
		err = driveWrite(ctx, t, "/delete", map[string]interface{}{"path": p, "writer": writer}, &deleted)
		answer = deleted
	default:
		return nil, fmt.Errorf("unknown drive tool %q", name)
	}
	if err != nil {
		return nil, driveToolError(name, err)
	}
	return json.Marshal(answer)
}

func driveToolError(name string, err error) error {
	if documentsDisabledByServer(err) {
		return errors.New(documentsOffMessage(name))
	}
	if failure := driveDoorFailure(err); failure.Message != "" {
		return fmt.Errorf("%s: %s", name, failure.Message)
	}
	return fmt.Errorf("%s: %w", name, err)
}

func driveDoorFailure(err error) (failure struct{ Code, Message string }) {
	if httpErr, ok := err.(*transportHTTPError); ok {
		_ = json.Unmarshal([]byte(httpErr.body), &failure)
	}
	return failure
}

func drivePathQuery(route, p string) string {
	return driveRoute + route + "?" + url.Values{"path": {p}}.Encode()
}

func driveStat(ctx context.Context, t *Transport, p string) (driveEntry, error) {
	var entry driveEntry
	err := t.do(ctx, http.MethodGet, drivePathQuery("/stat", p), nil, &entry, driveTimeout)
	return entry, err
}

func driveWrite(ctx context.Context, t *Transport, route string, body map[string]interface{}, out interface{}) error {
	return t.do(ctx, http.MethodPost, driveRoute+route, body, out, driveTimeout)
}

func putDriveFile(ctx context.Context, t *Transport, tool fileToolContext, localPath, p string, writer driveWriter) (interface{}, error) {
	sessionID, err := fileSessionOf(tool, "drive_put")
	if err != nil {
		return nil, err
	}
	if localPath == "" {
		return nil, errors.New("localPath is required")
	}
	file, info, err := newSessionFileScope(sessionID).openRegular(absPath(localPath), false)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if tool.progress != nil {
		tool.progress.setSize(info.Size())
	}
	result, entryPath, err := sendDriveFile(ctx, t, file, p, writer, tool.progress)
	if err != nil {
		return nil, err
	}
	return struct {
		ID         string `json:"id"`
		Path       string `json:"path"`
		Link       string `json:"link"`
		SizeBytes  int64  `json:"sizeBytes"`
		VersionID  string `json:"versionId"`
		NewVersion bool   `json:"newVersion"`
	}{result.EntryID, entryPath, driveLink(result.EntryID), result.SizeBytes, result.VersionID, result.NewVersion}, nil
}

// sendDriveFile writes an open local file to Drive path p, which drive_put and drive_sync share: the
// folder made first, the file created or overwritten (the previous version kept), its 8 MiB chunks hashed, the ones the
// account does not hold staged, one commit naming them all. The file is hashed a run of chunks ahead of the ones being
// sent, by a reader of its own: its first bytes go up at once, and it is not held for the time a core takes to hash all
// of it. A non-nil progress counts the bytes as they go up, and a chunk that need not be sent as sent. It answers the
// commit and the entry's Drive path.
func sendDriveFile(ctx context.Context, t *Transport, file io.ReaderAt, p string, writer driveWriter, progress *driveProgress) (driveCommitResult, string, error) {
	handleID, err := randomUUID()
	if err != nil {
		return driveCommitResult{}, "", err
	}
	commitID, err := randomUUID()
	if err != nil {
		return driveCommitResult{}, "", err
	}
	if parent := path.Dir(p); parent != "/" {
		if err := driveWrite(ctx, t, "/mkdir", map[string]interface{}{"path": parent, "parents": true, "writer": writer}, nil); err != nil {
			return driveCommitResult{}, "", err
		}
	}
	entry, err := driveStat(ctx, t, p)
	mode := "OVERWRITE"
	if isTransportHTTPStatus(err, http.StatusNotFound) {
		err = driveWrite(ctx, t, "/create", map[string]interface{}{"path": p, "handleId": handleID, "writer": writer}, &entry)
		mode = "CONTINUE"
	}
	if err != nil {
		return driveCommitResult{}, "", err
	}
	if entry.Kind == "FOLDER" {
		return driveCommitResult{}, "", fmt.Errorf("%s is a folder", p)
	}
	var staging struct{ ID string }
	if err := driveWrite(ctx, t, "/stagings", map[string]interface{}{"entryId": entry.ID}, &staging); err != nil {
		return driveCommitResult{}, "", err
	}
	hashing, stopHashing := context.WithCancel(ctx)
	hashed := make(chan driveHashedRun, 1)
	go hashDriveChunks(hashing, file, hashed)
	defer func() {
		// The file is the caller's to close: nothing reads it after this.
		stopHashing()
		for range hashed {
		}
	}()
	chunks, skipped := []driveChunk{}, []driveChunk(nil)
	queued := map[string]bool{}
	askHeld := true
	// The next run's chunks to send: the ones the account does not hold, each content once. A server without the held
	// question is sent them all.
	next := func() ([]driveChunk, error) {
		run, more := <-hashed
		if !more {
			return nil, io.EOF
		}
		if run.err != nil {
			return nil, run.err
		}
		var held map[string]bool
		if askHeld {
			var err error
			if held, err = driveHeld(ctx, t, run.chunks); isTransportHTTPStatus(err, http.StatusNotFound) {
				askHeld, err = false, nil
			}
			if err != nil {
				return nil, err
			}
		}
		chunks = append(chunks, run.chunks...)
		var send []driveChunk
		for _, chunk := range run.chunks {
			switch {
			case queued[chunk.SHA256]:
				// The same bytes again: already going up, or counted as held.
			case held[chunk.SHA256]:
				skipped = append(skipped, chunk)
			default:
				send = append(send, chunk)
				queued[chunk.SHA256] = true
				continue
			}
			queued[chunk.SHA256] = true
			if progress != nil {
				progress.add(int64(chunk.Size))
			}
		}
		return send, nil
	}
	if err := putDriveChunks(ctx, t, file, staging.ID, next, progress); err != nil {
		return driveCommitResult{}, "", err
	}
	body := map[string]interface{}{
		"commitId": commitID, "entryId": entry.ID, "handleId": handleID, "mode": mode,
		"chunks": chunks, "stagingId": staging.ID, "writer": writer,
	}
	if mode == "CONTINUE" {
		body["baseVersionId"] = entry.CurrentVersionID
	}
	result, err := commitDriveFile(ctx, t, commitID, body)
	if driveDoorFailure(err).Code == "DRIVE_CHUNK_NOT_HELD" && len(skipped) > 0 {
		// Swept between the question and the commit: send what was skipped (already counted) and commit again.
		if err := putDriveChunks(ctx, t, file, staging.ID, driveChunkRuns(skipped), nil); err != nil {
			return driveCommitResult{}, "", err
		}
		result, err = commitDriveFile(ctx, t, commitID, body)
	}
	if err != nil {
		return driveCommitResult{}, "", err
	}
	return result, entry.Path, nil
}

// driveHashedRun is the next run of a file's chunks with their hashes, or why the file could not be read further.
type driveHashedRun struct {
	chunks []driveChunk
	err    error
}

// hashDriveChunks reads a file once, in order, for its 8 MiB chunks' hashes, and hands them over a run at a time. It
// closes runs when it ends: at the file's end, after a read that failed (handed over as the last run), or when ctx is
// done.
func hashDriveChunks(ctx context.Context, file io.ReaderAt, runs chan<- driveHashedRun) {
	defer close(runs)
	hand := func(run driveHashedRun) bool {
		select {
		case runs <- run:
			return true
		case <-ctx.Done():
			return false
		}
	}
	buf := make([]byte, driveChunkSize)
	var run []driveChunk
	for index := 0; ctx.Err() == nil; index++ {
		n, err := file.ReadAt(buf, int64(index)*driveChunkSize)
		if err != nil && err != io.EOF {
			hand(driveHashedRun{err: err})
			return
		}
		if n > 0 {
			digest := sha256.Sum256(buf[:n])
			run = append(run, driveChunk{Index: index, Size: n, SHA256: hex.EncodeToString(digest[:])})
		}
		if n < len(buf) {
			if len(run) > 0 {
				hand(driveHashedRun{chunks: run})
			}
			return
		}
		if len(run) == driveGrantRun {
			if !hand(driveHashedRun{chunks: run}) {
				return
			}
			run = nil
		}
	}
}

// driveChunkRuns hands these chunks over a run at a time, as putDriveChunks takes them.
func driveChunkRuns(chunks []driveChunk) func() ([]driveChunk, error) {
	return func() ([]driveChunk, error) {
		if len(chunks) == 0 {
			return nil, io.EOF
		}
		run := chunks[:min(driveGrantRun, len(chunks))]
		chunks = chunks[len(run):]
		return run, nil
	}
}

// errDriveFileChanged is a local file whose bytes are no longer the ones drive_put hashed.
var errDriveFileChanged = errors.New("the file changed while it was being sent")

// putDriveChunks stages chunks of a file as next names them, a run at a time until it answers io.EOF, up to
// drivePutInFlight at once, each sender reading into a buffer of its own. A run of chunks is granted, then each goes
// where its grant says: nowhere when the account holds it, straight to the bucket, or through the door, which also
// takes whatever the direct way did not deliver. Direct PUTs are confirmed as they finish, apart from the senders, so a
// confirm does not hold a sender up. The first failure stops the rest.
func putDriveChunks(parent context.Context, t *Transport, file io.ReaderAt, stagingID string, next func() ([]driveChunk, error), progress *driveProgress) error {
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	failed := make(chan error, 1)
	fail := func(err error) {
		select {
		case failed <- err:
		default:
		}
		cancel()
	}
	// The bytes are read a second time here; they must still be the ones that were hashed.
	read := func(buf []byte, chunk driveChunk) ([]byte, error) {
		n, _ := file.ReadAt(buf[:chunk.Size], int64(chunk.Index)*driveChunkSize)
		if digest := sha256.Sum256(buf[:n]); n != chunk.Size || hex.EncodeToString(digest[:]) != chunk.SHA256 {
			return nil, errDriveFileChanged
		}
		return buf[:n], nil
	}
	jobs := make(chan driveGranted)
	sent := make(chan driveGranted, driveGrantRun)
	var senders, confirmers sync.WaitGroup
	for i := 0; i < drivePutInFlight; i++ {
		senders.Add(1)
		go func() {
			defer senders.Done()
			var buf []byte
			for job := range jobs {
				if job.grant.Status == "HELD" {
					if progress != nil {
						progress.add(int64(job.chunk.Size))
					}
					continue
				}
				if buf == nil {
					buf = make([]byte, driveChunkSize)
				}
				data, err := read(buf, job.chunk)
				if err == nil && job.grant.Status == "DIRECT" {
					if took, err := t.putDriveChunkDirect(ctx, stagingID, job, data, progress); err == nil {
						if took.Status == "DIRECT" {
							select {
							case sent <- driveGranted{job.chunk, took}:
							case <-ctx.Done():
							}
						}
						continue
					}
				}
				if err == nil {
					err = t.putDriveChunkDoor(ctx, stagingID, job.chunk, data, progress)
				}
				if err != nil {
					fail(err)
					return
				}
			}
		}()
		confirmers.Add(1)
		go func() {
			defer confirmers.Done()
			var buf []byte
			for job := range sent {
				batch := []driveGranted{job}
			gather:
				for len(batch) < driveGrantRun {
					select {
					case more, open := <-sent:
						if !open {
							break gather
						}
						batch = append(batch, more)
					default:
						break gather
					}
				}
				// What the door did not keep goes through the door; its bytes were counted when they went to the bucket.
				for _, again := range t.driveConfirm(ctx, stagingID, batch) {
					if buf == nil {
						buf = make([]byte, driveChunkSize)
					}
					data, err := read(buf, again.chunk)
					if err == nil {
						err = t.putDriveChunkDoor(ctx, stagingID, again.chunk, data, nil)
					}
					if err != nil {
						fail(err)
					}
				}
			}
		}()
	}
dispatch:
	for ctx.Err() == nil {
		run, err := next()
		if err != nil {
			if err != io.EOF {
				fail(err)
			}
			break
		}
		for i, grant := range t.driveGrants(ctx, stagingID, run) {
			select {
			case jobs <- driveGranted{run[i], grant}:
			case <-ctx.Done():
				break dispatch
			}
		}
	}
	close(jobs)
	senders.Wait()
	close(sent)
	confirmers.Wait()
	select {
	case err := <-failed:
		return err
	default:
		return ctx.Err()
	}
}

func commitDriveFile(ctx context.Context, t *Transport, commitID string, body map[string]interface{}) (driveCommitResult, error) {
	var result driveCommitResult
	attempts, uncertain := 0, false
	err := retryIdempotentWhile(ctx, func(ctx context.Context) error {
		attempts++
		result = driveCommitResult{}
		err := driveWrite(ctx, t, "/commit", body, &result)
		if err == nil && result.EntryID == "" {
			return errors.New("the drive returned an empty commit answer")
		}
		return err
	}, func(err error) bool {
		var refusal *transportHTTPError
		transient := !errors.As(err, &refusal) || refusal.statusCode >= http.StatusInternalServerError
		uncertain = uncertain || transient
		return transient && attempts < 4
	})
	if err == nil || !uncertain {
		return result, err
	}

	var receipt struct {
		Applied bool              `json:"applied"`
		Result  driveCommitResult `json:"result"`
	}
	if statusErr := t.do(ctx, http.MethodGet, driveRoute+"/commits/"+commitID, nil, &receipt, driveTimeout); statusErr == nil {
		if receipt.Applied {
			return receipt.Result, nil
		}
		return result, err
	}
	return result, fmt.Errorf("could not confirm whether commit %s applied: %w", commitID, err)
}

func getDriveFile(ctx context.Context, t *Transport, tool fileToolContext, p string) (interface{}, error) {
	sessionID, err := fileSessionOf(tool, "drive_get")
	if err != nil {
		return nil, err
	}
	var manifest struct {
		EntryID   string `json:"entryId"`
		SizeBytes int64  `json:"sizeBytes"`
		Chunks    []struct {
			driveChunk
			Offset int64 `json:"offset"`
		} `json:"chunks"`
	}
	if err := t.do(ctx, http.MethodGet, drivePathQuery("/manifest", p), nil, &manifest, driveTimeout); err != nil {
		if driveDoorFailure(err).Code == "DRIVE_NOT_A_FILE" {
			return nil, fmt.Errorf("%s is a folder. Use drive_list to see its entries", p)
		}
		return nil, err
	}
	if err := validatePathSegmentID(manifest.EntryID); err != nil {
		return nil, fmt.Errorf("drive entry %w", err)
	}

	if tool.progress != nil {
		tool.progress.setSize(manifest.SizeBytes)
	}
	filename := uploadFileName(path.Base(p), manifest.EntryID)
	dest, err := saveLocalFile(uploadsRootDir(), []string{decodeSessionID(sessionID), "drive", manifest.EntryID}, filename, func(w io.Writer) error {
		var size int64
		for i, chunk := range manifest.Chunks {
			digest, err := hex.DecodeString(chunk.SHA256)
			if err != nil || len(digest) != sha256.Size || chunk.Size <= 0 || chunk.Size > driveChunkSize ||
				chunk.Index != i || chunk.Offset != size {
				return fmt.Errorf("invalid drive manifest chunk %d", i)
			}
			data, err := t.driveChunkGet(ctx, chunk.SHA256, chunk.Size, tool.progress)
			if err != nil {
				return err
			}
			actual := sha256.Sum256(data)
			if !bytes.Equal(actual[:], digest) || len(data) != chunk.Size {
				return fmt.Errorf("drive chunk %d failed its sha256 or size check", i)
			}
			if _, err := w.Write(data); err != nil {
				return err
			}
			size += int64(len(data))
		}
		if size != manifest.SizeBytes {
			return fmt.Errorf("downloaded %d bytes but the drive manifest said %d", size, manifest.SizeBytes)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return struct {
		Path      string `json:"path"`
		SizeBytes int64  `json:"sizeBytes"`
	}{dest, manifest.SizeBytes}, nil
}

// driveChunkCall uses the same runner authentication as the file tools' raw transfers. A non-nil progress counts
// the bytes as they go up or come down.
func (t *Transport) driveChunkCall(parent context.Context, method, route string, data []byte, digest string, size int, progress *driveProgress) ([]byte, error) {
	got, _, err := t.driveChunkDo(parent, method, route, data, digest, size, progress, false)
	return got, err
}

// driveChunkDo is driveChunkCall which, with direct, asks a read for the bucket's own address (design §3.2): a door
// that has one answers it as location instead of the bytes. The redirect is not followed, since following it would
// hand the bucket the runner's headers.
func (t *Transport) driveChunkDo(parent context.Context, method, route string, data []byte, digest string, size int, progress *driveProgress, direct bool) (_ []byte, location string, err error) {
	noteTransportAttempt()
	defer func() { noteTransportResult(method, err) }()
	ctx, cancel := context.WithTimeout(parent, fileCallTimeout)
	defer cancel()
	route = driveRoute + route
	var body io.Reader = bytes.NewReader(data)
	if progress != nil && method == http.MethodPut {
		body = countingReader{r: body, add: progress.add}
	}
	req, err := http.NewRequestWithContext(ctx, method, t.baseURL+"/api"+route, body)
	if err != nil {
		return nil, "", err
	}
	// A wrapped body hides its length from net/http; say it, so the chunk still goes up in one request.
	req.ContentLength = int64(len(data))
	if method == http.MethodPut {
		req.Header.Set("Content-Type", "application/octet-stream")
		req.Header.Set("X-Orbit-Chunk-Sha256", digest)
	}
	t.authorizeFileCall(req)
	client := t.client
	if direct {
		req.Header.Set(driveDirectHeader, "1")
		stopAtDirect := *t.client
		stopAtDirect.CheckRedirect = func(req *http.Request, via []*http.Request) error {
			if req.Response != nil && req.Response.StatusCode == http.StatusTemporaryRedirect {
				return http.ErrUseLastResponse
			}
			if t.client.CheckRedirect != nil {
				return t.client.CheckRedirect(req, via)
			}
			if len(via) >= 10 {
				return errors.New("stopped after 10 redirects")
			}
			return nil
		}
		client = &stopAtDirect
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer resp.Body.Close()
	if direct && resp.StatusCode == http.StatusTemporaryRedirect && resp.Header.Get("Location") != "" {
		return nil, resp.Header.Get("Location"), nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		return nil, "", &transportHTTPError{method: method, path: route, statusCode: resp.StatusCode, body: string(body)}
	}
	if method == http.MethodPut {
		// Read the acknowledgement so a dropped response is a transfer failure.
		_, err := io.Copy(io.Discard, resp.Body)
		return nil, "", err
	}
	var got io.Reader = io.LimitReader(resp.Body, int64(size)+1)
	if progress != nil {
		got = countingReader{r: got, add: progress.add}
	}
	answer, err := io.ReadAll(got)
	return answer, "", err
}
