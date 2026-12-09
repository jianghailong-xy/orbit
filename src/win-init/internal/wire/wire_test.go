package wire

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
	"testing"
)

func TestRecordRoundTrip(t *testing.T) {
	var b bytes.Buffer
	for _, p := range [][]byte{nil, []byte("hello"), bytes.Repeat([]byte{7}, MaxRecord)} {
		if err := WriteRecord(&b, KindStdout, p); err != nil {
			t.Fatal(err)
		}
	}
	for _, want := range []int{0, 5, MaxRecord} {
		kind, p, err := ReadRecord(&b, MaxClientFrame)
		if err != nil || kind != KindStdout || len(p) != want {
			t.Fatalf("got kind %d, %d bytes, %v; want %d bytes", kind, len(p), err, want)
		}
	}
	if _, _, err := ReadRecord(&b, MaxClientFrame); err != io.EOF {
		t.Fatalf("after the last record: %v", err)
	}
	_ = WriteRecord(&b, KindStdin, make([]byte, 10))
	if _, _, err := ReadRecord(&b, 9); err == nil {
		t.Fatal("a record over the limit was read")
	}
	b.Reset()
	b.Write([]byte{1, 0, 0, 0, 9, 'x'})
	if _, _, err := ReadRecord(&b, 100); err == nil || err == io.EOF {
		t.Fatalf("a short record: %v", err)
	}
}

func TestFrameLimits(t *testing.T) {
	ok := []Frame{
		{0, KindControl, bytes.Repeat([]byte("x"), MaxControlPayload)},
		{7, KindStdout, bytes.Repeat([]byte("y"), MaxDataPayload)},
		{1 << 31, KindStdin, nil},
	}
	var b []byte
	for _, f := range ok {
		b = AppendFrame(b, f)
	}
	r := bytes.NewReader(b)
	for _, want := range ok {
		got, err := ReadFrame(r, MaxControlPayload)
		if err != nil || got.Stream != want.Stream || got.Kind != want.Kind || !bytes.Equal(got.Payload, want.Payload) {
			t.Fatalf("frame %+v: got stream %d kind %d %d bytes, %v", want.Stream, got.Stream, got.Kind, len(got.Payload), err)
		}
	}
	if _, err := ReadFrame(r, MaxControlPayload); err != io.EOF {
		t.Fatalf("after the last frame: %v", err)
	}

	bad := map[string][]byte{
		"control over 16 KiB": header(1, KindControl, MaxControlPayload+1),
		"data over 64 KiB":    header(1, KindStdout, MaxDataPayload+1),
		"unknown kind":        header(1, 4, 0),
		"huge length":         header(1, KindStderr, 0xffffffff),
		"cut header":          {0, 0, 0, 1, 1},
		"cut payload":         append(header(1, KindStdout, 10), 'a'),
	}
	for name, raw := range bad {
		_, err := ReadFrame(bytes.NewReader(raw), MaxControlPayload)
		var fe *FrameError
		if !errors.As(err, &fe) {
			t.Errorf("%s: %v, want a frame error", name, err)
		}
	}

	// The agent takes an open as large as a run request allows, and no larger.
	open := Frame{3, KindControl, bytes.Repeat([]byte("z"), MaxOpenPayload)}
	if got, err := ReadFrame(bytes.NewReader(AppendFrame(nil, open)), MaxOpenPayload); err != nil || len(got.Payload) != MaxOpenPayload {
		t.Fatalf("an open of %d bytes: %d bytes, %v", MaxOpenPayload, len(got.Payload), err)
	}
	var fe *FrameError
	if _, err := ReadFrame(bytes.NewReader(header(3, KindControl, MaxOpenPayload+1)), MaxOpenPayload); !errors.As(err, &fe) {
		t.Fatalf("an open over the limit: %v, want a frame error", err)
	}
}

func header(stream uint32, kind byte, n uint32) []byte {
	b := make([]byte, FrameHeader)
	binary.BigEndian.PutUint32(b[0:4], stream)
	b[4] = kind
	binary.BigEndian.PutUint32(b[5:9], n)
	return b
}

func TestFinal(t *testing.T) {
	for _, m := range []Control{{Exit: &Ended{}}, {Error: "x"}, {Kill: &Killed{}}, {Status: []byte("{}")}, {Closed: true}} {
		if !m.Final() {
			t.Errorf("%+v is not final", m)
		}
	}
	for _, m := range []Control{{Started: &Started{}}, {Credit: 5}, {Resize: &Size{}}, {Close: true}, {Open: &Request{}}} {
		if m.Final() {
			t.Errorf("%+v is final", m)
		}
	}
}

func TestIDs(t *testing.T) {
	for id, want := range map[string]bool{"0123456789abcdef": true, "0123456789ABCDEF": false, "0123456789abcde": false, "0123456789abcdeg": false} {
		if ValidID(id) != want {
			t.Errorf("ValidID(%q) = %v", id, !want)
		}
	}
	if !ValidResetID("0123456789abcdef0123456789abcdef") || ValidResetID("0123456789abcdef") || ValidResetID("0123456789abcdef0123456789abcdeF") {
		t.Error("ValidResetID takes exactly 32 lowercase hex digits")
	}
}
