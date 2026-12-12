package main

import (
	"encoding/json"
	"io"
	"net"
	"os"
	"strings"
	"sync"
	"time"
)

// autoEscapeAuthSupported says whether this platform can authenticate the grant
// broker's caller from the kernel (Linux SO_PEERCRED + /proc, macOS
// LOCAL_PEERPID + proc_info). Without it, Auto must not enable the sandbox.
func autoEscapeAuthSupported() bool {
	return cursorEscapeAuthPlatform == "linux" || cursorEscapeAuthPlatform == "darwin"
}

func autoProcessStartIdentity(pid int) string {
	return cursorShellStartIdentity(pid)
}

func autoShellSocketPath(path string) (string, func(), error) {
	return cursorShellSocketPath(path)
}

type autoGrantKey struct{ Conversation, Cwd, Command string }

type autoGrant struct {
	key     autoGrantKey
	expires time.Time
}

// autoPeerAuthenticator verifies a Unix-socket caller via kernel peer identity
// before the broker trusts any JSON fields. When command is non-empty (direct
// argv helpers such as PI), the broker also requires the requested command to
// match the kernel-observed argv.
type autoPeerAuthenticator func(net.Conn, *autoGrantBroker) (cwd, conversation, command string, ok bool)

// The ledger lives in the runner, never in a workspace, env variable, or file.
type autoGrantBroker struct {
	authenticate autoPeerAuthenticator
	mu           sync.Mutex
	listener     net.Listener
	grants       map[string]autoGrant
	seen         map[string]bool
	cliPID       int
	helper       string
	cliDir       string
	closed       bool
	configPath   string
	socketPath   string
	cliStart     string
}

func newAutoGrantLedger() *autoGrantBroker {
	return &autoGrantBroker{
		grants: map[string]autoGrant{},
		seen:   map[string]bool{},
	}
}

// pinProcess binds the broker to a single live engine process generation.
// Call before serve().
func (b *autoGrantBroker) pinProcess(pid int) {
	b.mu.Lock()
	b.cliPID = pid
	b.cliStart = autoProcessStartIdentity(pid)
	b.mu.Unlock()
}

func (b *autoGrantBroker) add(request string, key autoGrantKey) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed || request == "" || b.seen[request] || key.Conversation == "" || key.Cwd == "" || key.Command == "" || strings.ContainsRune(key.Command, 0) {
		return
	}
	b.seen[request] = true
	b.grants[request] = autoGrant{key, time.Now().Add(time.Minute)}
}

func (b *autoGrantBroker) consume(key autoGrantKey) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return false
	}
	for id, grant := range b.grants {
		if !time.Now().Before(grant.expires) {
			delete(b.grants, id)
			continue
		}
		if grant.key == key {
			delete(b.grants, id)
			return true
		}
	}
	return false
}

func (b *autoGrantBroker) revoke() {
	b.mu.Lock()
	b.grants = map[string]autoGrant{}
	b.mu.Unlock()
}

func (b *autoGrantBroker) close() {
	b.mu.Lock()
	b.closed = true
	b.grants = map[string]autoGrant{}
	b.mu.Unlock()
	if b.listener != nil {
		_ = b.listener.Close()
	}
	if b.socketPath != "" {
		_ = os.Remove(b.socketPath)
	}
}

// startAutoGrantBroker prepares a broker for engines (such as PI) that spawn
// the direct Auto bash helper as a direct child of the pinned engine process.
// Call pinProcess(pid) before serve(), and revoke() at each turn boundary.
func startAutoGrantBroker(configPath string) (*autoGrantBroker, error) {
	return listenAutoGrantBroker(configPath, "", autoDirectPeer)
}

func listenAutoGrantBroker(configPath, cliDir string, authenticate autoPeerAuthenticator) (*autoGrantBroker, error) {
	var config autoShellConfig
	data, err := os.ReadFile(configPath)
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(data, &config); err != nil {
		return nil, err
	}
	_ = os.Remove(config.Socket) // A new process generation has an empty ledger.
	socketPath, release, err := autoShellSocketPath(config.Socket)
	if err != nil {
		return nil, err
	}
	defer release()
	listener, err := net.Listen("unix", socketPath)
	if err != nil {
		return nil, err
	}
	listener.(*net.UnixListener).SetUnlinkOnClose(false)
	b := &autoGrantBroker{
		authenticate: authenticate,
		listener:     listener,
		grants:       map[string]autoGrant{},
		seen:         map[string]bool{},
		helper:       config.Helper,
		cliDir:       cliDir,
		configPath:   configPath,
		socketPath:   config.Socket,
	}
	return b, nil
}

func (b *autoGrantBroker) serve() {
	for {
		conn, err := b.listener.Accept()
		if err != nil {
			return
		}
		go func() {
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
			// Check kernel identity before trusting any client-supplied fields.
			cwd, conversation, command, ok := b.authenticate(conn, b)
			if !ok {
				return
			}
			var key autoGrantKey
			if json.NewDecoder(io.LimitReader(conn, 1<<20)).Decode(&key) != nil ||
				key.Cwd != cwd || key.Conversation != conversation || (command != "" && key.Command != command) {
				return
			}
			allowed := b.consume(key)
			// Lost responses consume the grant too; they are never rolled back.
			_ = json.NewEncoder(conn).Encode(allowed)
		}()
	}
}

func autoEscapeAllowed(socket string, key autoGrantKey) bool {
	// Refuse escapes without a verified peer/process authentication backend,
	// even if a substituted broker answers true.
	if !autoEscapeAuthSupported() {
		return false
	}
	path, release, err := autoShellSocketPath(socket)
	if err != nil {
		return false
	}
	conn, err := net.DialTimeout("unix", path, time.Second)
	release()
	if err != nil {
		return false
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	var allowed bool
	return json.NewEncoder(conn).Encode(key) == nil && json.NewDecoder(conn).Decode(&allowed) == nil && allowed
}

func autoDirectArgs(argv []string, configPath string) bool {
	return len(argv) == 5 && argv[1] == autoBashCommand && argv[2] == configPath && argv[3] != "" && argv[4] != ""
}
