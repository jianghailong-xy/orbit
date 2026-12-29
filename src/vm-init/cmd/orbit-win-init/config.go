//go:build linux

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"orbit/vm-init/internal/probe"
)

// The image's layout and the Pod's paths (docs/windows-sandbox-design.md §2, §4, §6).
const (
	baseDir  = "/opt/orbit/base"
	scratch  = "/scratch"
	termFile = "/dev/termination-log"
)

// paths is where one supervisor keeps its machine. Tests use their own.
type paths struct {
	base    string // read-only: disk.qcow2, clean.state, vars.fd, tpm/, vm.json
	scratch string // the emptyDir
}

func (p paths) run() string         { return filepath.Join(p.scratch, "run") }
func (p paths) control() string     { return filepath.Join(p.run(), "control.sock") }
func (p paths) qmp() string         { return filepath.Join(p.run(), "qmp.sock") }
func (p paths) agent() string       { return filepath.Join(p.run(), "agent.sock") }
func (p paths) passt() string       { return filepath.Join(p.run(), "passt.sock") }
func (p paths) swtpm() string       { return filepath.Join(p.run(), "swtpm.sock") }
func (p paths) tpm() string         { return filepath.Join(p.run(), "tpm") }
func (p paths) serial() string      { return filepath.Join(p.run(), "serial.log") }
func (p paths) overlay() string     { return filepath.Join(p.scratch, "disk.qcow2") }
func (p paths) vars() string        { return filepath.Join(p.scratch, "vars.fd") }
func (p paths) baseDisk() string    { return filepath.Join(p.base, "disk.qcow2") }
func (p paths) baseState() string   { return filepath.Join(p.base, "clean.state") }
func (p paths) baseVars() string    { return filepath.Join(p.base, "vars.fd") }
func (p paths) baseTPM() string     { return filepath.Join(p.base, "tpm") }
func (p paths) imageConfig() string { return filepath.Join(p.base, "vm.json") }

// ofSize is where a size's machine is: 2 cores' at the base itself, any other's in the directory its cores name,
// whose disk.qcow2 is what that capture changed on the 2-core disk.
func (p paths) ofSize(cores string) paths {
	if cores != "" {
		p.base = filepath.Join(p.base, cores)
	}
	return p
}
func (p paths) log(name string) string { return filepath.Join(p.run(), name+".log") }

// image is what the bake recorded about the machine it captured (vm.json). The restore must use the same machine
// type and CPU model, so they come from here, never from the host.
type image struct {
	Profile        string `json:"profile"`
	Machine        string `json:"machine"`
	CPU            string `json:"cpu"`
	CPUs           int    `json:"cpus"`
	MemoryMiB      int    `json:"memoryMiB"`
	BakedFreeBytes uint64 `json:"bakedFreeBytes"`
	AgentVersion   string `json:"agentVersion"`
	CapturedAt     string `json:"capturedAt"`
	ColdBootMs     int64  `json:"coldBootMs"`
}

// profile is what a D2 profile fixes about the machine.
type profile struct {
	secureBoot bool // Secure Boot OVMF with Microsoft keys, SMM, and swtpm for a TPM 2.0
	ovmfCode   string
	ovmfVars   string // the template a bake starts from
}

var profiles = map[string]profile{
	"win11-dev": {secureBoot: true, ovmfCode: "/usr/share/OVMF/OVMF_CODE_4M.secboot.fd", ovmfVars: "/usr/share/OVMF/OVMF_VARS_4M.ms.fd"},
}

// guestSize is a machine's vCPUs and memory.
type guestSize struct{ cpus, memoryMiB int }

// otherSizes are D3's sizes besides 2 cores, by the cores a create asks for (§2; windows-sandbox-profile.ts).
var otherSizes = map[string]guestSize{"4": {8, 14336}}

const (
	guestCPUs      = 4
	guestMemoryMiB = 6144
	diskFullBytes  = 14 << 30 // of the 15 GiB emptyDir (§6 DISK_FULL)
	freeSlack      = 1 << 30  // check 4: C: free space within 1 GiB of the baked value
	maxSkew        = 2 * time.Second
	minEvalDays    = 14
	// check 5's one retry of the public probes: twice their 3 s timeout, so a create still ends well inside §9's 30 s
	publicRetryLimit = 6 * time.Second
)

func readImage(p paths) (image, profile, error) {
	b, err := os.ReadFile(p.imageConfig())
	if err != nil {
		return image{}, profile{}, err
	}
	var img image
	if err := json.Unmarshal(b, &img); err != nil {
		return image{}, profile{}, fmt.Errorf("%s: %w", p.imageConfig(), err)
	}
	prof, ok := profiles[img.Profile]
	if !ok {
		return image{}, profile{}, fmt.Errorf("the image names an unknown profile %q", img.Profile)
	}
	if img.Machine == "" || img.CPU == "" || img.CPUs < 1 || img.MemoryMiB < 256 || img.BakedFreeBytes == 0 {
		return image{}, profile{}, errors.New("the image's vm.json lacks the machine type, the CPU model, the vCPUs, the memory or the baked free space")
	}
	return img, prof, nil
}

// settings are the Pod's environment (§4).
type settings struct {
	network   probe.Network
	bootLimit time.Duration
	cores     string // a size besides 2 cores, a key of otherSizes; empty is 2
	// clockOffset is a lab's stand-in for an image's age: set-time puts the guest this far ahead of the Pod's clock,
	// and the skew is measured against that, so a restore sees the jump a month-old checkpoint would. Production's
	// Pods never set it: admission accepts only the exact Windows template.
	clockOffset time.Duration
}

func readSettings(getenv func(string) string) (settings, error) {
	n, err := probe.Parse(getenv("ORBIT_SANDBOX_PROBE_TARGETS"), getenv("ORBIT_SANDBOX_CLUSTER_DNS"), getenv("ORBIT_SANDBOX_RESOLVERS"))
	if err != nil {
		return settings{}, err
	}
	s := settings{network: n, bootLimit: 60 * time.Second}
	if raw := getenv("ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS"); raw != "" {
		secs, err := strconv.Atoi(raw)
		if err != nil || secs < 1 || secs > 3600 {
			return settings{}, errors.New("ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS must be whole seconds from 1 to 3600")
		}
		s.bootLimit = time.Duration(secs) * time.Second
	}
	if raw := getenv("ORBIT_WINDOWS_CORES"); raw != "" {
		if _, ok := otherSizes[raw]; !ok {
			return settings{}, errors.New("ORBIT_WINDOWS_CORES must be 4, or unset for 2")
		}
		s.cores = raw
	}
	if raw := getenv("ORBIT_WINDOWS_CLOCK_OFFSET_SECONDS"); raw != "" {
		secs, err := strconv.Atoi(raw)
		if err != nil || secs < 0 || secs > 40*86400 {
			return settings{}, errors.New("ORBIT_WINDOWS_CLOCK_OFFSET_SECONDS must be whole seconds from 0 to 40 days")
		}
		s.clockOffset = time.Duration(secs) * time.Second
	}
	return s, nil
}
