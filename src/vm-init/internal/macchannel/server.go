//go:build !windows

package macchannel

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"orbit/vm-init/internal/macvm"
)

const maxBody = 64 << 10

// Server answers the channel's requests.
type Server struct {
	c        *Channel
	log      *log.Logger
	token    [32]byte // SHA-256, so that a comparison takes the same time whatever was sent
	operator *[32]byte
}

// NewServer takes the apiserver's token and the operator's, which is empty where nobody may bake.
func NewServer(c *Channel, token, operator string, logger *log.Logger) (*Server, error) {
	s := &Server{c: c, log: logger, token: sha256.Sum256([]byte(token))}
	if operator != "" {
		if operator == token {
			return nil, errors.New("the operator's token must not be the apiserver's")
		}
		sum := sha256.Sum256([]byte(operator))
		s.operator = &sum
	}
	return s, nil
}

// HTTP is the server to run. HTTP/2 stays off, because an exec takes its connection over.
func (s *Server) HTTP() *http.Server {
	return &http.Server{Handler: s, ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 2 * time.Minute, MaxHeaderBytes: 64 << 10,
		ErrorLog: s.log, TLSNextProto: map[string]func(*http.Server, *tls.Conn, http.Handler){}}
}

// Peers is l without the connections from an address outside allowed: they are closed before a byte of them is read.
func Peers(l net.Listener, allowed []string, logger *log.Logger) net.Listener {
	if len(allowed) == 0 {
		return l
	}
	return &peers{l, allowed, logger}
}

type peers struct {
	net.Listener
	allowed []string
	log     *log.Logger
}

func (p *peers) Accept() (net.Conn, error) {
	for {
		conn, err := p.Listener.Accept()
		if err != nil {
			return nil, err
		}
		host, _, _ := net.SplitHostPort(conn.RemoteAddr().String())
		if slices.Contains(p.allowed, host) {
			return conn, nil
		}
		p.log.Printf("refused a connection from %s: not in listen.allowPeers", host)
		conn.Close()
	}
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	status, answer, err := s.route(w, r)
	if err != nil {
		var ref *Refused
		switch {
		case errors.As(err, &ref):
		case r.Context().Err() != nil:
			s.log.Printf("%s %s: the caller left", r.Method, r.URL.Path)
			return
		default:
			s.log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
			ref = refuse(500, "INTERNAL", "The channel failed. Its log says why.")
		}
		s.log.Printf("%s %s -> %d %s", r.Method, r.URL.Path, ref.Status, ref.Code)
		reply(w, ref.Status, map[string]string{"code": ref.Code, "message": ref.Message})
		return
	}
	if status == 0 {
		return // an exec, which answered on its own
	}
	s.log.Printf("%s %s -> %d", r.Method, r.URL.Path, status)
	reply(w, status, answer)
}

func reply(w http.ResponseWriter, status int, v any) {
	if v == nil {
		w.WriteHeader(status)
		return
	}
	b, _ := json.Marshal(v)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.WriteHeader(status)
	_, _ = w.Write(b)
}

// authorize reports whether the bearer may do what the operator does.
func (s *Server) authorize(r *http.Request) (operator bool, err error) {
	scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	sum := sha256.Sum256([]byte(token))
	if strings.EqualFold(scheme, "Bearer") {
		if s.operator != nil && subtle.ConstantTimeCompare(sum[:], s.operator[:]) == 1 {
			return true, nil
		}
		if subtle.ConstantTimeCompare(sum[:], s.token[:]) == 1 {
			return false, nil
		}
	}
	return false, refuse(401, "UNAUTHENTICATED", "This channel answers its configured bearer tokens only.")
}

// route answers one request. Nothing is read of one without a token, not even whether its path exists.
func (s *Server) route(w http.ResponseWriter, r *http.Request) (int, any, error) {
	operator, err := s.authorize(r)
	if err != nil {
		return 0, nil, err
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return 0, nil, refuse(400, "PARAMETER_REFUSED", "The query cannot be parsed.")
	}
	path := strings.Split(strings.TrimPrefix(r.URL.Path, "/v1/"), "/")
	is := func(want ...string) bool {
		return strings.HasPrefix(r.URL.Path, "/v1/") && slices.EqualFunc(path, want, func(p, w string) bool { return w == "*" && p != "" || w == p })
	}
	var routes map[string]func() (int, any, error) // by method
	params := []string{}
	switch {
	case is("info"):
		routes = map[string]func() (int, any, error){"GET": func() (int, any, error) { return 200, s.c.Info(r.Context()), nil }}
	case is("machines"):
		routes = map[string]func() (int, any, error){"GET": func() (int, any, error) {
			return 200, map[string]any{"instanceId": s.c.cfg.InstanceID, "machines": s.c.Machines()}, nil
		}}
	case is("machines", "*"):
		name := path[1]
		if r.Method == "DELETE" {
			params = []string{"uid"}
		}
		routes = map[string]func() (int, any, error){
			"GET": func() (int, any, error) {
				v, err := s.c.Machine(name)
				return 200, v, err
			},
			"PUT": func() (int, any, error) { return s.create(r, name) },
			"DELETE": func() (int, any, error) {
				if uid := query["uid"]; len(uid) != 1 || !rowID.MatchString(uid[0]) {
					return 0, nil, refuse(400, "PARAMETER_REFUSED", "uid must name the machine's row, by its canonical UUID.")
				}
				return 204, nil, s.c.Delete(r.Context(), name, query.Get("uid"))
			},
		}
	case is("machines", "*", "exec"):
		params = []string{"command", "stdin", "stdout", "stderr"}
		routes = map[string]func() (int, any, error){"GET": func() (int, any, error) { return 0, nil, s.exec(w, r, path[1], query) }}
	case is("images", "*", "bake"):
		routes = map[string]func() (int, any, error){"POST": func() (int, any, error) {
			if !operator {
				return 0, nil, refuse(403, "OPERATOR_ONLY", "Only this Mac's operator bakes an image.")
			}
			b, err := s.c.Bake(r.Context(), path[1])
			return 202, b, err
		}}
	default:
		return 0, nil, refuse(404, "NOT_FOUND", "There is no such route: %s", r.URL.Path)
	}
	do := routes[r.Method]
	if do == nil {
		return 0, nil, refuse(405, "METHOD_REFUSED", "%s is not served at %s.", r.Method, r.URL.Path)
	}
	for key := range query {
		if !slices.Contains(params, key) {
			return 0, nil, refuse(400, "PARAMETER_REFUSED", "This request takes no %q parameter.", key)
		}
	}
	if r.Method != "PUT" && r.ContentLength != 0 {
		return 0, nil, refuse(400, "BODY_REFUSED", "This request takes no body.")
	}
	return do()
}

// create reads the two things a create names. Anything else in it is refused by name: an image, a size, a path or any
// other parameter of the VM is the Mac's configuration.
func (s *Server) create(r *http.Request, name string) (int, any, error) {
	b, err := io.ReadAll(io.LimitReader(r.Body, maxBody+1))
	if err != nil {
		return 0, nil, refuse(400, "BODY_REFUSED", "The body could not be read.")
	}
	if len(b) > maxBody {
		return 0, nil, refuse(413, "BODY_REFUSED", "A body is at most %d bytes.", maxBody)
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(b, &fields) != nil || fields == nil {
		return 0, nil, refuse(400, "BODY_REFUSED", "This request needs a JSON object.")
	}
	var uid, profile string
	for key, v := range fields {
		var into *string
		switch key {
		case "uid":
			into = &uid
		case "profile":
			into = &profile
		default:
			return 0, nil, refuse(400, "PARAMETER_REFUSED", "A machine is created from uid and profile alone, not %q.", key)
		}
		if json.Unmarshal(v, into) != nil {
			return 0, nil, refuse(400, "PARAMETER_REFUSED", "%s must be a string.", key)
		}
	}
	if !rowID.MatchString(uid) {
		return 0, nil, refuse(400, "PARAMETER_REFUSED", "uid must name the machine's row, by its canonical UUID.")
	}
	v, created, err := s.c.Create(r.Context(), name, uid, profile)
	if created {
		return 201, v, err
	}
	return 200, v, err
}

type HostFacts struct {
	Model       string `json:"model"`
	MacOS       string `json:"macos"`
	CPUs        int    `json:"cpus"`
	MemoryBytes uint64 `json:"memoryBytes"`
	FreeBytes   uint64 `json:"freeBytes"` // of the disk the VMs are on
}

type Info struct {
	SchemaVersion int       `json:"schemaVersion"`
	InstanceID    string    `json:"instanceId"`
	Host          HostFacts `json:"host"`
	MinFreeBytes  uint64    `json:"minFreeBytes"`
	MaxMachines   int       `json:"maxMachines"`
	// ConsoleLocked is null when the Mac would not say. Nothing is created then, as when it is true.
	ConsoleLocked *bool       `json:"consoleLocked"`
	Images        []ImageView `json:"images"`
}

func (c *Channel) Info(ctx context.Context) Info {
	in := Info{SchemaVersion: 1, InstanceID: c.cfg.InstanceID, Host: hostFacts(), MinFreeBytes: c.cfg.MinFreeBytes,
		MaxMachines: c.cfg.MaxMachines, Images: c.Images()}
	h := c.newHost("", macvm.Clean{})
	if free, err := h.FreeBytes(); err == nil {
		in.Host.FreeBytes = free
	}
	if locked, err := h.ConsoleLocked(ctx); err == nil {
		in.ConsoleLocked = &locked
	}
	return in
}
