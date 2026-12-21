//go:build linux

package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

const (
	configDevice = "/dev/vdb"
	runnerID     = 10001 // the runner's uid and gid
)

// config is what the read-only config disk carries (the contract §4).
type config struct {
	token, driveToken  string // driveToken is empty where the deployment has no Drive
	generation, podUID string
	env                []string
	hosts              string // the Pod's hostAliases, as lines of /etc/hosts; most deployments have none
}

var (
	generationPattern = regexp.MustCompile(`^[1-9][0-9]*$`)
	uuidPattern       = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	tokenPattern      = regexp.MustCompile(`^[!-~]+$`)
	hostsPattern      = regexp.MustCompile(`^[0-9.]+(\t[a-z0-9.-]+)+(\n[0-9.]+(\t[a-z0-9.-]+)+)*$`)
	configEnv         = []string{"ORBIT_RUNNER_SERVER_URL", "ORBIT_RUNNER_NAME", "ORBIT_RUNNER_MAX_CONCURRENT", "ORBIT_RUNNER_EXPECTED_ID"}
)

// readConfigDisk mounts the disk readable by root alone, reads it and unmounts it. The disk itself stays attached, as
// a device node of mode 0600.
func readConfigDisk() (*config, error) {
	const dir = "/run/orbit-config"
	if err := waitFor(configDevice); err != nil {
		return nil, failure("config-disk", "missing: %v", err)
	}
	if err := os.Mkdir(dir, 0o700); err != nil {
		return nil, failure("config-disk", "%v", err)
	}
	if err := syscall.Mount(configDevice, dir, "vfat", syscall.MS_RDONLY|syscall.MS_NOSUID|syscall.MS_NODEV|syscall.MS_NOEXEC,
		"uid=0,gid=0,fmask=0077,dmask=0077"); err != nil {
		return nil, failure("config-disk", "mount: %v", err)
	}
	cfg, err := parseConfig(os.DirFS(dir))
	if e := syscall.Unmount(dir, 0); err == nil && e != nil {
		err = e
	}
	os.Remove(dir)
	if err != nil {
		return nil, failure("config-disk", "%v", err)
	}
	return cfg, nil
}

// parseConfig reads and checks the disk's files. Its errors name files and keys, never what is in them.
func parseConfig(disk fs.FS) (*config, error) {
	var firstErr error
	read := func(name string, valid *regexp.Regexp) string {
		data, err := fs.ReadFile(disk, name)
		text := strings.TrimSpace(string(data))
		if err == nil && !valid.MatchString(text) {
			err = fmt.Errorf("/%s is empty or malformed", name)
		}
		if err != nil && firstErr == nil {
			firstErr = err
		}
		return text
	}
	cfg := &config{
		token:      read("bootstrap/token", tokenPattern),
		generation: read("instance/generation", generationPattern),
		podUID:     read("instance/pod-uid", uuidPattern),
	}
	issuedFor := read("bootstrap/generation", generationPattern)
	if _, err := fs.Stat(disk, "drive/token"); !errors.Is(err, fs.ErrNotExist) {
		cfg.driveToken = read("drive/token", tokenPattern)
	}
	if _, err := fs.Stat(disk, "hosts"); !errors.Is(err, fs.ErrNotExist) {
		cfg.hosts = read("hosts", hostsPattern)
	}
	if firstErr != nil {
		return nil, firstErr
	}
	if issuedFor != cfg.generation {
		return nil, fmt.Errorf("the credential was issued for generation %s, this Pod is generation %s", issuedFor, cfg.generation)
	}

	data, err := fs.ReadFile(disk, "env")
	if err != nil {
		return nil, err
	}
	// Exactly the four keys: the runner starts with these in its environment, so nothing else may ride along.
	want := map[string]bool{}
	for _, key := range configEnv {
		want[key] = true
	}
	for _, line := range strings.Split(strings.TrimRight(string(data), "\n"), "\n") {
		key, value, _ := strings.Cut(line, "=")
		if !want[key] || strings.TrimSpace(value) == "" || strings.ContainsRune(value, 0) {
			return nil, fmt.Errorf("/env has an unknown, repeated or empty key %q", key)
		}
		delete(want, key)
		cfg.env = append(cfg.env, line)
	}
	for _, key := range configEnv {
		if want[key] {
			return nil, fmt.Errorf("/env has no %s", key)
		}
	}
	return cfg, nil
}

// install writes the credentials below run: the runner's where its entrypoint looks for it, readable by the runner
// alone, and the Drive's readable by root alone (the runner must not read it, §8.1 of the evaluation).
func (c *config) install(run string, owner int) error {
	write := func(name, text string, uid int) error {
		path := filepath.Join(run, name)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			return err
		}
		f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o400)
		if err != nil {
			return err
		}
		defer f.Close()
		if _, err := f.WriteString(text + "\n"); err != nil {
			return err
		}
		return f.Chown(uid, uid)
	}
	if err := write("orbit-bootstrap/token", c.token, owner); err != nil {
		return err
	}
	if err := write("orbit-bootstrap/generation", c.generation, owner); err != nil {
		return err
	}
	if c.driveToken == "" {
		logf("the config disk has no Drive credential")
		return nil
	}
	return write("orbit-drive/token", c.driveToken, os.Getuid())
}

// addHosts puts the Pod's hostAliases below the root's own /etc/hosts, which is read-only.
func (c *config) addHosts() error {
	if c.hosts == "" {
		return nil
	}
	own, err := os.ReadFile("/etc/hosts")
	if err != nil {
		return err
	}
	if err := os.WriteFile("/run/hosts", []byte(string(own)+c.hosts+"\n"), 0o644); err != nil {
		return err
	}
	return syscall.Mount("/run/hosts", "/etc/hosts", "", syscall.MS_BIND, "")
}

// runnerEnv is the runner's whole environment: its image's own (which a container runtime would give it), the config
// disk's, and which instance this is.
func (c *config) runnerEnv(image string) []string {
	return append(append(strings.Fields(image), c.env...),
		"ORBIT_RUNNER_CREDENTIAL_FILE=/run/orbit-bootstrap/token",
		"ORBIT_MANAGED_RUNNER_GENERATION="+c.generation,
		"ORBIT_MANAGED_RUNNER_POD_UID="+c.podUID)
}
