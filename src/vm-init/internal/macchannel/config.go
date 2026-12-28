//go:build !windows

// Package macchannel is the Mac host channel of Orbit's macOS sandboxes (docs/macos-sandbox-plan.md §3): the one process
// on a Mac that starts VMs, and the HTTP and WebSocket service the apiserver reaches it by.
//
// It keeps docker-channel's rules (deploy/managed-runner/docker-channel). It touches only the VMs it named itself. A
// request names identities, never a parameter of Tart. Every request needs a bearer token. And an exec reaches the
// guest agent's ctl verbs, never a shell on the Mac.
package macchannel

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"orbit/vm-init/internal/wire"
)

// Apple's licence and Virtualization.framework both allow two macOS guests on one Mac.
const mostMachines = 2

type Config struct {
	SchemaVersion     int    `json:"schemaVersion"`
	InstanceID        string `json:"instanceId"`
	Listen            Listen `json:"listen"`
	TLS               *TLS   `json:"tls"`
	TokenFile         string `json:"tokenFile"`
	OperatorTokenFile string `json:"operatorTokenFile"` // without one, nobody can bake
	StateDir          string `json:"stateDir"`
	Tart              Tart   `json:"tart"`
	MaxMachines       int    `json:"maxMachines"`
	MinFreeBytes      uint64 `json:"minFreeBytes"`
	// Network is what each guest must and must not reach before it is called ready.
	Network  wire.NetworkCheck `json:"network"`
	Profiles map[string]Image  `json:"profiles"`
}

type Listen struct {
	Host       string   `json:"host"`
	Port       int      `json:"port"`
	AllowPeers []string `json:"allowPeers"`
}

type TLS struct {
	CertFile string `json:"certFile"`
	KeyFile  string `json:"keyFile"`
}

type Tart struct {
	Home      string `json:"home"`      // TART_HOME, of this channel alone
	Bin       string `json:"bin"`       // Tart macvm.TartVersion
	ExecBin   string `json:"execBin"`   // Tart macvm.TartExecVersion
	NetFilter string `json:"netFilter"` // orbit-mac-netfilter
}

// Image is what a profile runs: one image, and the clean state each slot restores.
type Image struct {
	Digest           string `json:"digest"`
	Repository       string `json:"repository"`       // host[:port]/path, without a tag
	InsecureRegistry bool   `json:"insecureRegistry"` // the registry speaks HTTP
	// Clean names one VM for each slot, in order. Two slots may name the same one only where macOS runs two restored
	// clones of one state at once, which is not proven (plan §8, M1c).
	Clean []string `json:"clean"`
}

var (
	instanceID  = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)
	imageDigest = regexp.MustCompile(`^sha256:[0-9a-f]{64}$`)
	repository  = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]*(:[0-9]{1,5})?(/[a-z0-9]+([._-]+[a-z0-9]+)*)+$`)
	profileName = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)
	cleanName   = regexp.MustCompile(`^orbit-[a-z0-9][a-z0-9-]{0,33}$`)
)

// LoadConfig reads and checks a configuration, reporting every problem and not just the first.
func LoadConfig(path string) (*Config, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var c Config
	d := json.NewDecoder(f)
	d.DisallowUnknownFields()
	if err := d.Decode(&c); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if _, err := d.Token(); err != io.EOF {
		return nil, fmt.Errorf("%s: more than one JSON value", path)
	}
	if err := c.check(); err != nil {
		return nil, fmt.Errorf("%s:\n%w", path, err)
	}
	return &c, nil
}

func (c *Config) check() error {
	var problems []error
	need := func(ok bool, format string, a ...any) {
		if !ok {
			problems = append(problems, fmt.Errorf(format, a...))
		}
	}
	need(c.SchemaVersion == 1, "schemaVersion must be 1")
	need(instanceID.MatchString(c.InstanceID), "instanceId must be a DNS label")
	need(c.MaxMachines >= 1 && c.MaxMachines <= mostMachines, "maxMachines must be 1 or 2: a Mac runs at most two macOS guests")
	need(c.MinFreeBytes > 0, "minFreeBytes must say how much disk the Mac keeps free")
	paths := map[string]string{"tokenFile": c.TokenFile, "stateDir": c.StateDir, "tart.home": c.Tart.Home, "tart.bin": c.Tart.Bin,
		"tart.execBin": c.Tart.ExecBin, "tart.netFilter": c.Tart.NetFilter}
	if c.OperatorTokenFile != "" {
		paths["operatorTokenFile"] = c.OperatorTokenFile
	}
	if c.TLS != nil {
		paths["tls.certFile"], paths["tls.keyFile"] = c.TLS.CertFile, c.TLS.KeyFile
	}
	for key, p := range paths {
		need(filepath.IsAbs(p), "%s must be an absolute path", key)
	}
	need(len(c.Network.Blocked) > 0 && len(c.Network.Resolvers) > 0 && c.Network.PublicHost != "" && c.Network.PublicURL != "",
		"network must name blocked targets, resolvers, publicHost and publicUrl: every guest is checked against them")
	problems = append(problems, c.Listen.check()...)

	need(len(c.Profiles) > 0, "profiles must name at least one profile")
	digests, cleans := map[string]string{}, map[string]string{}
	for name, im := range c.Profiles {
		need(profileName.MatchString(name), "profiles: %q is not a profile name", name)
		need(imageDigest.MatchString(im.Digest), "profiles.%s.digest must be sha256:<64 hex>", name)
		need(repository.MatchString(im.Repository), "profiles.%s.repository must be host[:port]/path, without a tag or a digest", name)
		need(len(im.Clean) == c.MaxMachines, "profiles.%s.clean must name one clean state for each of the %d slots", name, c.MaxMachines)
		need(digests[im.Digest] == "", "profiles.%s and profiles.%s have the same digest", name, digests[im.Digest])
		digests[im.Digest] = name
		for _, vm := range im.Clean {
			need(cleanName.MatchString(vm) && !scratchName.MatchString(vm), "profiles.%s.clean: %q must be orbit-<name>, and not orbit-bake-…", name, vm)
			need(cleans[vm] == "" || cleans[vm] == name, "profiles.%s and profiles.%s share the clean state %q", name, cleans[vm], vm)
			cleans[vm] = name
		}
	}
	return errors.Join(problems...)
}

// The private ranges a listener other than loopback may bind and its peers may come from, as docker-channel has them.
var privateRanges = []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8"), netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.168.0.0/16"), netip.MustParsePrefix("100.64.0.0/10")}

func private(s string) bool {
	a, err := netip.ParseAddr(s)
	if err != nil {
		return false
	}
	for _, r := range privateRanges {
		if r.Contains(a) {
			return true
		}
	}
	return false
}

func (l Listen) check() (problems []error) {
	loopback := l.Host == "127.0.0.1"
	if !loopback && !private(l.Host) {
		problems = append(problems, fmt.Errorf("listen.host %q is refused: give 127.0.0.1 or one private IPv4 address of this Mac, never 0.0.0.0 or a public address", l.Host))
	}
	if l.Port < 1 || l.Port > 65535 {
		problems = append(problems, errors.New("listen.port must be from 1 to 65535"))
	}
	if !loopback && len(l.AllowPeers) == 0 {
		problems = append(problems, fmt.Errorf("listen.allowPeers is required with listen.host %q: name the addresses allowed to connect", l.Host))
	}
	for _, p := range l.AllowPeers {
		if p != "127.0.0.1" && !private(p) {
			problems = append(problems, fmt.Errorf("listen.allowPeers: %q is refused: only private IPv4 addresses or 127.0.0.1, and no ranges", p))
		}
	}
	return problems
}

// ReadToken reads a bearer token from a file only its owner can read.
func ReadToken(path string) (string, error) {
	fi, err := os.Stat(path)
	if err != nil {
		return "", err
	}
	if !fi.Mode().IsRegular() || fi.Mode().Perm()&0o077 != 0 {
		return "", fmt.Errorf("%s must be a regular file that only its owner can read (mode 0600 or 0400)", path)
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(b))
	if len(token) < 32 || len(token) > 512 || strings.ContainsFunc(token, func(r rune) bool { return r < '!' || r > '~' }) {
		return "", fmt.Errorf("%s must hold one token of 32 to 512 printable characters", path)
	}
	return token, nil
}
