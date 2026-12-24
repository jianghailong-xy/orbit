//go:build !windows

package macchannel

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"orbit/vm-init/internal/macvm"
)

const (
	bakeBoot   = 3 * time.Minute  // a cold boot takes about 20 s
	bakeSettle = 30 * time.Second // for the desktop, before the state is saved
	diskEvery  = 2 * time.Second
)

// record says what a clean state is. It is the clean VM's label too: written before the VM is made, without an Instance
// until the state is saved, and the channel replaces no VM that has none.
type record struct {
	Digest   string    `json:"digest"`
	Profile  string    `json:"profile"`
	Instance string    `json:"instance"` // of the guest agent in the saved state
	BakedAt  time.Time `json:"bakedAt"`
}

type bake struct {
	StartedAt time.Time `json:"startedAt"`
	Running   bool      `json:"running"`
	Error     string    `json:"error,omitempty"`
}

// ImageView is a profile's image as /v1/info has it. Baked means that every slot has its clean state.
type ImageView struct {
	Profile string      `json:"profile"`
	Digest  string      `json:"digest"`
	Baked   bool        `json:"baked"`
	Clean   []CleanView `json:"clean"` // by slot
	Bake    *bake       `json:"bake,omitempty"`
}

type CleanView struct {
	Name    string     `json:"name"`
	Present bool       `json:"present"`
	BakedAt *time.Time `json:"bakedAt,omitempty"`
}

func (c *Channel) recordPath(vm string) string {
	return filepath.Join(c.cfg.StateDir, "clean", vm+".json")
}

func (c *Channel) readRecord(vm string) (r record, err error) {
	b, err := os.ReadFile(c.recordPath(vm))
	if err == nil {
		err = json.Unmarshal(b, &r)
	}
	return r, err
}

func (c *Channel) writeRecord(vm string, r record) error {
	path := c.recordPath(vm)
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	b, _ := json.Marshal(r)
	if err := os.WriteFile(path+".new", b, 0o600); err != nil {
		return err
	}
	return os.Rename(path+".new", path)
}

// baked is the record of the slot's clean state, if it is one of this image and its state is there.
func (c *Channel) baked(im Image, slot int) (record, bool) {
	r, err := c.readRecord(im.Clean[slot])
	return r, err == nil && r.Digest == im.Digest && r.Instance != "" && c.driver.HasState(im.Clean[slot])
}

func (c *Channel) Images() []ImageView {
	views := []ImageView{}
	for _, name := range slices.Sorted(maps.Keys(c.cfg.Profiles)) {
		im := c.cfg.Profiles[name]
		v := ImageView{Profile: name, Digest: im.Digest, Baked: true}
		for slot, vm := range im.Clean {
			r, ok := c.baked(im, slot)
			cv := CleanView{Name: vm, Present: ok}
			if ok {
				cv.BakedAt = &r.BakedAt
			}
			v.Clean, v.Baked = append(v.Clean, cv), v.Baked && ok
		}
		c.mu.Lock()
		if b := c.bakes[im.Digest]; b != nil {
			now := *b
			v.Bake = &now
		}
		c.mu.Unlock()
		views = append(views, v)
	}
	return views
}

// Bake starts to fetch the image and save its clean state for every slot, replacing those it has. No machine may run
// meanwhile: a bake runs a VM itself, and replaces what a machine's reset restores. /v1/info says how it goes.
func (c *Channel) Bake(ctx context.Context, digest string) (bake, error) {
	var profile string
	for name, im := range c.cfg.Profiles {
		if im.Digest == digest {
			profile = name
		}
	}
	if profile == "" {
		return bake{}, refuse(404, "IMAGE_UNKNOWN", "No profile of this Mac runs the image %q.", digest)
	}
	c.claim.Lock()
	defer c.claim.Unlock()
	if c.life.Err() != nil {
		return bake{}, refuse(503, "STOPPING", "The channel is stopping.")
	}
	left, err := c.sweep()
	if err != nil {
		return bake{}, refuse(503, "VMS_UNKNOWN", "%v", err)
	}
	running := len(left)
	c.mu.Lock()
	for _, m := range c.machines {
		if m.live() {
			running++
		}
	}
	baking := c.baking
	c.mu.Unlock()
	switch {
	case baking:
		return bake{}, refuse(409, "BAKE_IN_PROGRESS", "An image is being baked on this Mac already.")
	case running > 0:
		return bake{}, refuse(409, "MACHINES_RUNNING", "%d machines run on this Mac. Delete them before an image is baked.", running)
	}
	names, err := c.driver.List()
	if err != nil {
		return bake{}, refuse(503, "VMS_UNKNOWN", "%v", err)
	}
	for _, vm := range names {
		for _, clean := range c.cfg.Profiles[profile].Clean {
			if vm != clean {
				continue
			}
			if _, err := c.readRecord(vm); err != nil {
				return bake{}, refuse(409, "NOT_MANAGED", "A VM named %s exists that this channel did not make.", vm)
			}
		}
	}
	host := c.newHost(profile, macvm.Clean{})
	if locked, err := host.ConsoleLocked(ctx); err != nil || locked {
		return bake{}, refuse(409, macvm.ConsoleLocked, "The Mac's console is locked, or could not be checked. Unlock it, then bake again.")
	}
	b := &bake{StartedAt: time.Now().UTC(), Running: true}
	c.mu.Lock()
	c.baking, c.bakes[digest] = true, b
	started := *b
	c.mu.Unlock()
	c.jobs.Add(1)
	go func() {
		defer c.jobs.Done()
		c.log.Printf("bake %s: started", digest)
		err := c.bake(host, profile)
		c.mu.Lock()
		defer c.mu.Unlock()
		c.baking, b.Running = false, false
		if err != nil {
			b.Error = err.Error()
		}
		c.log.Printf("bake %s: ended after %s: %v", digest, time.Since(b.StartedAt).Round(time.Second), err)
	}()
	return started, nil
}

func (c *Channel) bake(host *macvm.Host, profile string) error {
	im := c.cfg.Profiles[profile]
	ctx, cancel := context.WithCancelCause(c.life)
	defer cancel(nil)
	go watchDisk(ctx, cancel, host)

	image := "orbit-bake-" + strings.TrimPrefix(im.Digest, "sha256:")[:12]
	if err := c.removeVM(image); err != nil { // of a bake that could not remove it
		return err
	}
	if err := c.driver.Pull(ctx, im.Repository, im.Digest, image, im.InsecureRegistry); err != nil {
		return fmt.Errorf("fetching the image: %w", cause(ctx, err))
	}
	defer func() {
		if err := c.removeVM(image); err != nil {
			c.log.Printf("removing %s: %v", image, err)
		}
	}()
	done := map[string]bool{}
	for _, vm := range im.Clean {
		if done[vm] {
			continue
		}
		done[vm] = true
		r := record{Digest: im.Digest, Profile: profile}
		if err := c.writeRecord(vm, r); err != nil {
			return err
		}
		if err := c.removeVM(vm); err != nil {
			return fmt.Errorf("removing the old clean state %s: %w", vm, err)
		}
		clean, err := host.Bake(ctx, image, vm, bakeBoot, c.settle)
		if err != nil {
			return fmt.Errorf("baking %s: %w", vm, cause(ctx, err))
		}
		r.Instance, r.BakedAt = clean.Instance, time.Now().UTC()
		if err := c.writeRecord(vm, r); err != nil {
			return err
		}
	}
	return nil
}

// cause is why ctx was cancelled, when that is what ended a step.
func cause(ctx context.Context, err error) error {
	if ctx.Err() != nil {
		return context.Cause(ctx)
	}
	return err
}

// watchDisk ends a bake that takes the Mac's disk to its floor: an image is about 30 GB.
func watchDisk(ctx context.Context, cancel context.CancelCauseFunc, host *macvm.Host) {
	for {
		if free, err := host.FreeBytes(); err != nil {
			cancel(fmt.Errorf("the Mac's free disk space could not be read: %w", err))
		} else if free < host.MinFreeBytes {
			cancel(fmt.Errorf("the Mac has %d bytes of disk free and keeps %d", free, host.MinFreeBytes))
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(diskEvery):
		}
	}
}

// dropUnfinishedBakes removes the VMs of a bake that an earlier run did not end.
func (c *Channel) dropUnfinishedBakes() error {
	names, err := c.driver.List()
	if err != nil {
		return fmt.Errorf("listing the VMs: %w", err)
	}
	for _, name := range names {
		r, err := c.readRecord(name)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("the record of %s: %w", name, err)
		}
		if scratchName.MatchString(name) || err == nil && r.Instance == "" {
			if err := c.removeVM(name); err != nil {
				return fmt.Errorf("removing %s, of a bake that did not end: %w", name, err)
			}
			c.log.Printf("removed the VM %s, of a bake that did not end", name)
		}
	}
	return nil
}
