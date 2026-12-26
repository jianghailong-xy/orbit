//go:build linux

package main

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// configFile is one file of the config disk (the contract §4).
type configFile struct {
	path string
	data []byte
}

// configFiles gathers the disk's files. Its errors name files and keys, never what is in them. Guest init checks the
// values; what is missing here is a Pod that was built wrong.
func (l *launcher) configFiles(getenv func(string) string) ([]configFile, error) {
	var files []configFile
	for _, f := range []struct {
		path, key string
		optional  bool
	}{
		{"bootstrap/token", "token", false},
		{"bootstrap/generation", "generation", false},
		{"drive/token", "drive-token", true}, // a deployment with no Drive has none
	} {
		data, err := os.ReadFile(filepath.Join(l.bootstrap, f.key))
		if f.optional && errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, ended(exitSpec, "pod-spec", "%v", err)
		}
		files = append(files, configFile{f.path, data})
	}
	var missing error
	value := func(key string) string {
		v := getenv(key)
		if (strings.TrimSpace(v) == "" || strings.ContainsAny(v, "\r\n")) && missing == nil {
			missing = ended(exitSpec, "pod-spec", "%s is empty or has a line break", key)
		}
		return v
	}
	files = append(files,
		configFile{"instance/generation", []byte(value("ORBIT_MANAGED_RUNNER_GENERATION"))},
		configFile{"instance/pod-uid", []byte(value("ORBIT_MANAGED_RUNNER_POD_UID"))})
	var env bytes.Buffer
	for _, key := range []string{"ORBIT_RUNNER_SERVER_URL", "ORBIT_RUNNER_NAME", "ORBIT_RUNNER_MAX_CONCURRENT", "ORBIT_RUNNER_EXPECTED_ID"} {
		fmt.Fprintf(&env, "%s=%s\n", key, value(key))
	}
	files = append(files, configFile{"env", env.Bytes()})
	hosts, err := os.ReadFile(l.hosts)
	if err != nil {
		return nil, ended(exitSpec, "pod-spec", "%v", err)
	}
	// The kubelet writes the Pod's hostAliases below this line, the last of its file. The guest asks the Pod's resolver,
	// which does not know them; the lines above are the Pod's own names, which are not the guest's.
	if _, aliases, _ := bytes.Cut(hosts, []byte("# Entries added by HostAliases.\n")); len(aliases) > 0 {
		files = append(files, configFile{"hosts", aliases})
	}
	return files, missing
}

// buildConfigDisk writes the FAT12 image, readable by this uid alone (main's umask). The values reach mcopy on its
// standard input: they are never an argument, a log line or a second file.
func buildConfigDisk(image string, files []configFile) error {
	if err := os.Remove(image); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if err := tool(nil, "/usr/sbin/mkfs.vfat", "-F", "12", "-C", image, "1024"); err != nil {
		return err
	}
	made := map[string]bool{".": true}
	for _, f := range files {
		if dir := filepath.Dir(f.path); !made[dir] {
			made[dir] = true
			if err := tool(nil, "/usr/bin/mmd", "-i", image, "::/"+dir); err != nil {
				return err
			}
		}
		if err := tool(f.data, "/usr/bin/mcopy", "-i", image, "-", "::/"+f.path); err != nil {
			return err
		}
		logf("config disk: /%s, %d bytes", f.path, len(f.data))
	}
	return nil
}

func tool(input []byte, name string, args ...string) error {
	cmd := exec.Command(name, args...)
	cmd.Stdin = bytes.NewReader(input)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("%s: %v: %s", filepath.Base(name), err, bytes.TrimSpace(out))
	}
	return nil
}
