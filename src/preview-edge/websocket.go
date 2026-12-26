package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	wsCopyChunkSize = 32 * 1024
	wsMaxFrameLen   = 1 << 62
)

var wsPingFrame = []byte{0x89, 0x00} // FIN=1, Opcode=0x9 (Ping), unmasked, empty payload

func isWebSocketUpgrade(r *http.Request) bool {
	if !strings.EqualFold(strings.TrimSpace(r.Header.Get("Upgrade")), "websocket") {
		return false
	}
	return headerContainsToken(r.Header, "Connection", "upgrade")
}

func headerContainsToken(h http.Header, name, token string) bool {
	for _, val := range h.Values(name) {
		for _, part := range strings.Split(val, ",") {
			if strings.EqualFold(strings.TrimSpace(part), token) {
				return true
			}
		}
	}
	return false
}

// handleWebSocket relays an HTTP/1.1 WebSocket upgrade and subsequent bidirectional
// frames over upConn without buffering, injecting RFC 6455 Ping control frames on
// frame boundaries whenever the downstream link has been idle for pingInterval.
func handleWebSocket(w http.ResponseWriter, r *http.Request, upConn net.Conn, pingInterval time.Duration, retryAfter int) {
	defer upConn.Close()

	upReq := r.Clone(r.Context())
	upReq.Proto = "HTTP/1.1"
	upReq.ProtoMajor = 1
	upReq.ProtoMinor = 1
	upReq.RequestURI = ""
	upReq.Header.Del(TargetHeader)

	if err := upReq.Write(upConn); err != nil {
		writeServiceUnavailable(w, retryAfter, "preview upstream closed during WebSocket upgrade")
		return
	}

	upBR := bufio.NewReader(upConn)
	resp, err := http.ReadResponse(upBR, upReq)
	if err != nil {
		writeServiceUnavailable(w, retryAfter, "preview upstream failed to answer WebSocket upgrade")
		return
	}

	if resp.StatusCode != http.StatusSwitchingProtocols {
		defer resp.Body.Close()
		copyHeader(w.Header(), resp.Header)
		w.WriteHeader(resp.StatusCode)
		_, _ = io.Copy(w, resp.Body)
		return
	}

	rc := http.NewResponseController(w)
	clientConn, clientRW, err := rc.Hijack()
	if err != nil {
		_ = resp.Body.Close()
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return
	}
	defer clientConn.Close()

	_ = clientConn.SetDeadline(time.Time{})
	_ = upConn.SetDeadline(time.Time{})

	// Forward the exact 101 Switching Protocols response and headers to the client.
	if err := writeSwitchingProtocols(clientConn, resp); err != nil {
		return
	}

	relayWebSocketStreams(r.Context(), clientConn, clientRW.Reader, upConn, upBR, pingInterval)
}

func writeSwitchingProtocols(w io.Writer, resp *http.Response) error {
	var b strings.Builder
	b.WriteString("HTTP/1.1 101 Switching Protocols\r\n")
	if err := resp.Header.Write(&b); err != nil {
		return err
	}
	b.WriteString("\r\n")
	_, err := io.WriteString(w, b.String())
	return err
}

func relayWebSocketStreams(
	ctx context.Context,
	clientConn net.Conn,
	clientBuf *bufio.Reader,
	upConn net.Conn,
	upBuf *bufio.Reader,
	pingInterval time.Duration,
) {
	streamCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var (
		clientWriteMu   sync.Mutex
		lastClientWrite atomic.Int64
	)
	lastClientWrite.Store(time.Now().UnixNano())

	closeBoth := func() {
		cancel()
		_ = clientConn.Close()
		_ = upConn.Close()
	}

	// Ensure parent context cancellation (e.g. server shutdown) tears down both sockets.
	stopWatch := context.AfterFunc(streamCtx, func() {
		_ = clientConn.Close()
		_ = upConn.Close()
	})
	defer stopWatch()

	var wg sync.WaitGroup

	// Client -> Upstream: unbuffered byte copy (preserving client framing, masking, extensions).
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer closeBoth()
		var src io.Reader = clientConn
		if clientBuf != nil && clientBuf.Buffered() > 0 {
			src = io.MultiReader(io.LimitReader(clientBuf, int64(clientBuf.Buffered())), clientConn)
		}
		buf := make([]byte, wsCopyChunkSize)
		_, _ = io.CopyBuffer(upConn, src, buf)
	}()

	// Upstream -> Client: frame-aware unbuffered stream so idle Ping control frames
	// are only ever written on RFC 6455 frame boundaries.
	wg.Add(1)
	go func() {
		defer wg.Done()
		defer closeBoth()
		_ = relayServerWSFrames(upBuf, clientConn, &clientWriteMu, &lastClientWrite)
	}()

	// Idle WebSocket Ping ticker (default 30s) to keep Cloudflare/proxies alive.
	if pingInterval > 0 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			checkEvery := pingInterval / 4
			if checkEvery < 10*time.Millisecond {
				checkEvery = 10 * time.Millisecond
			}
			if checkEvery > time.Second {
				checkEvery = time.Second
			}
			ticker := time.NewTicker(checkEvery)
			defer ticker.Stop()
			for {
				select {
				case <-streamCtx.Done():
					return
				case now := <-ticker.C:
					last := time.Unix(0, lastClientWrite.Load())
					if now.Sub(last) < pingInterval {
						continue
					}
					clientWriteMu.Lock()
					// Re-check after acquiring lock in case a frame was just sent.
					if time.Since(time.Unix(0, lastClientWrite.Load())) >= pingInterval {
						_, err := clientConn.Write(wsPingFrame)
						if err != nil {
							clientWriteMu.Unlock()
							closeBoth()
							return
						}
						lastClientWrite.Store(time.Now().UnixNano())
					}
					clientWriteMu.Unlock()
				}
			}
		}()
	}

	wg.Wait()
}

// relayServerWSFrames streams RFC 6455 frames from src to dst under writeMu without
// buffering frame payloads, updating lastWrite on every chunk written.
func relayServerWSFrames(src *bufio.Reader, dst io.Writer, writeMu *sync.Mutex, lastWrite *atomic.Int64) error {
	copyBuf := make([]byte, wsCopyChunkSize)
	var hdrBuf [14]byte

	for {
		if _, err := io.ReadFull(src, hdrBuf[:2]); err != nil {
			return err
		}
		hdrLen := 2
		masked := (hdrBuf[1] & 0x80) != 0
		payloadLenCode := hdrBuf[1] & 0x7f
		var payloadLen uint64
		switch payloadLenCode {
		case 126:
			if _, err := io.ReadFull(src, hdrBuf[hdrLen:hdrLen+2]); err != nil {
				return err
			}
			payloadLen = uint64(binary.BigEndian.Uint16(hdrBuf[hdrLen : hdrLen+2]))
			hdrLen += 2
		case 127:
			if _, err := io.ReadFull(src, hdrBuf[hdrLen:hdrLen+8]); err != nil {
				return err
			}
			payloadLen = binary.BigEndian.Uint64(hdrBuf[hdrLen : hdrLen+8])
			if payloadLen > wsMaxFrameLen {
				return errors.New("websocket frame length exceeds RFC 6455 maximum")
			}
			hdrLen += 8
		default:
			payloadLen = uint64(payloadLenCode)
		}
		if masked {
			if _, err := io.ReadFull(src, hdrBuf[hdrLen:hdrLen+4]); err != nil {
				return err
			}
			hdrLen += 4
		}

		writeMu.Lock()
		if _, err := dst.Write(hdrBuf[:hdrLen]); err != nil {
			writeMu.Unlock()
			return err
		}
		lastWrite.Store(time.Now().UnixNano())

		remaining := payloadLen
		for remaining > 0 {
			want := len(copyBuf)
			if uint64(want) > remaining {
				want = int(remaining)
			}
			n, rerr := src.Read(copyBuf[:want])
			if n > 0 {
				if _, werr := dst.Write(copyBuf[:n]); werr != nil {
					writeMu.Unlock()
					return werr
				}
				lastWrite.Store(time.Now().UnixNano())
				remaining -= uint64(n)
			}
			if rerr != nil {
				writeMu.Unlock()
				if rerr == io.EOF && remaining == 0 {
					break
				}
				return rerr
			}
		}
		writeMu.Unlock()
	}
}

func copyHeader(dst, src http.Header) {
	for k, vv := range src {
		for _, v := range vv {
			dst.Add(k, v)
		}
	}
}

func writeServiceUnavailable(w http.ResponseWriter, retryAfter int, msg string) {
	if retryAfter <= 0 {
		retryAfter = 2
	}
	w.Header().Set("Retry-After", fmt.Sprintf("%d", retryAfter))
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusServiceUnavailable)
	_, _ = io.WriteString(w, msg+"\n")
}
