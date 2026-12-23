//go:build !windows

package macchannel

import (
	"context"
	"errors"
	"fmt"
	"log"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"orbit/vm-init/internal/macvm"
)

// Driver is the VM manager, with what the channel needs beside a machine's own life.
type Driver interface {
	macvm.VmDriver
	// List is the names of every bundle the manager has, whoever made it.
	List() ([]string, error)
	HasState(name string) bool
	Pull(ctx context.Context, repository, digest, name string, insecure bool) error
}

// Refused is a request the channel does not carry out: an HTTP status, a stable code and an English message.
type Refused struct {
	Status  int
	Code    string
	Message string
}

func (r *Refused) Error() string { return r.Code + ": " + r.Message }

func refuse(status int, code, format string, a ...any) *Refused {
	return &Refused{status, code, fmt.Sprintf(format, a...)}
}

const (
	stopLimit    = 90 * time.Second
	phaseStarted = "starting" // beside macvm's phases: the create has not ended
)

// A VM of this channel is ms-<row UUID>. The name is its label: Tart keeps none, so the channel stops and deletes only
// VMs with such a name, in a Tart home it holds the lock of. It also makes a second machine for one row impossible.
var (
	rowID       = regexp.MustCompile(`^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	machineName = regexp.MustCompile(`^ms-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)
	scratchName = regexp.MustCompile(`^orbit-bake-[0-9a-f]{12}$`) // an image while it is baked
)

type Channel struct {
	cfg    *Config
	driver Driver
	log    *log.Logger
	life   context.Context // of creates and bakes
	end    context.CancelFunc

	// newHost has a Mac's limits and checks for one clean state; the tests put their own in.
	newHost func(profile string, clean macvm.Clean) *macvm.Host
	settle  time.Duration // of a guest before its state is saved

	claim sync.Mutex // held while a slot is given out or stray VMs are swept, so that neither sees half of the other

	mu       sync.Mutex
	machines map[string]*machine
	bakes    map[string]*bake // by digest: the last one of each
	baking   bool
	jobs     sync.WaitGroup // creates and bakes
}

type machine struct {
	name, uid, profile string
	digest             string
	slot               int
	startedAt          time.Time
	cancel             context.CancelFunc

	made chan struct{} // closed once the create ended; vm and err are set by then
	vm   *macvm.Machine
	err  error
}

// live reports whether the machine may have a VM, and so holds its slot.
func (m *machine) live() bool {
	select {
	case <-m.made:
	default:
		return true
	}
	if m.vm == nil {
		return false
	}
	select {
	case <-m.vm.Done():
		return false
	default:
		return true
	}
}

// New is a channel over d. Start it before it serves.
func New(cfg *Config, d Driver, logger *log.Logger) *Channel {
	c := &Channel{cfg: cfg, driver: d, log: logger, machines: map[string]*machine{}, bakes: map[string]*bake{}, settle: bakeSettle}
	c.life, c.end = context.WithCancel(context.Background())
	c.newHost = func(profile string, clean macvm.Clean) *macvm.Host {
		h := macvm.NewHost(d, profile, clean, cfg.Tart.Home, logger)
		h.MinFreeBytes, h.Network = cfg.MinFreeBytes, cfg.Network
		return h
	}
	return c
}

// Start removes what an earlier run left: its machines are lost with it, and a bake it did not finish is not clean.
func (c *Channel) Start() error {
	c.claim.Lock()
	defer c.claim.Unlock()
	if err := c.dropUnfinishedBakes(); err != nil {
		return err
	}
	left, err := c.sweep()
	if len(left) > 0 {
		c.log.Printf("VMs of an earlier run that could not be removed, and hold their slots: %v", left)
	}
	return err
}

// Stop ends every create, bake and machine, and returns once their VMs are gone or ctx ends.
func (c *Channel) Stop(ctx context.Context) {
	c.end()
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.claim.Lock() // whoever holds it now may still start one; nobody does after
		c.claim.Unlock()
		c.jobs.Wait()
		c.mu.Lock()
		defer c.mu.Unlock()
		var wg sync.WaitGroup
		for _, m := range c.machines {
			wg.Add(1)
			go func() { defer wg.Done(); _ = m.vm.Stop(ctx) }()
		}
		wg.Wait()
	}()
	select {
	case <-done:
	case <-ctx.Done():
	}
}

// sweep stops and deletes the VMs with a machine's name that no live machine has, and returns those that stayed. The caller
// holds claim.
func (c *Channel) sweep() (left []string, err error) {
	names, err := c.driver.List()
	if err != nil {
		return nil, fmt.Errorf("listing the VMs: %w", err)
	}
	for _, name := range names {
		if !machineName.MatchString(name) {
			continue
		}
		c.mu.Lock()
		m := c.machines[name]
		c.mu.Unlock()
		if m != nil && m.live() {
			continue
		}
		if err := c.removeVM(name); err != nil {
			c.log.Printf("removing the VM %s: %v", name, err)
			left = append(left, name)
		} else {
			c.log.Printf("removed the VM %s, which no machine had", name)
		}
	}
	return left, nil
}

func (c *Channel) removeVM(name string) error {
	ctx, cancel := context.WithTimeout(context.Background(), stopLimit)
	defer cancel()
	if err := c.driver.Stop(ctx, name); err != nil {
		return err
	}
	return c.driver.Delete(ctx, name)
}

// Create makes the row's machine once: the same request again waits for it, or returns it in whatever state it is. It
// goes on when its caller leaves. After an error nothing is left of it.
func (c *Channel) Create(ctx context.Context, name, uid, profile string) (view View, created bool, err error) {
	m, created, err := c.reserve(name, uid, profile)
	if err != nil {
		return View{}, false, err
	}
	select {
	case <-m.made:
	case <-ctx.Done():
		return View{}, false, ctx.Err()
	}
	if m.err != nil {
		return View{}, false, createError(m.err)
	}
	return c.view(m), created, nil
}

func createError(err error) error {
	var f *macvm.Failure
	if !errors.As(err, &f) {
		return refuse(409, "MACHINE_DELETED", "The machine was deleted, or the channel stopped, while it was being created.")
	}
	status := 502 // the VM or its guest
	switch f.Reason {
	case macvm.ConsoleLocked:
		status = 409
	case macvm.DiskFull:
		status = 503
	}
	return &Refused{status, f.Reason, f.Message}
}

func (c *Channel) reserve(name, uid, profile string) (*machine, bool, error) {
	im, ok := c.cfg.Profiles[profile]
	if !ok {
		return nil, false, refuse(400, "PROFILE_UNKNOWN", "This Mac has no profile %q.", profile)
	}
	if name != "ms-"+uid {
		return nil, false, refuse(400, "NAME_REFUSED", "The machine of row %s is named ms-%s.", uid, uid)
	}
	c.claim.Lock()
	defer c.claim.Unlock()
	c.mu.Lock()
	m, baking := c.machines[name], c.baking
	c.mu.Unlock()
	switch {
	case m != nil && m.profile != profile:
		return nil, false, refuse(409, "MACHINE_CONFLICT", "%s exists with the profile %s.", name, m.profile)
	case m != nil:
		return m, false, nil
	case c.life.Err() != nil:
		return nil, false, refuse(503, "STOPPING", "The channel is stopping.")
	case baking:
		return nil, false, refuse(409, "BAKE_IN_PROGRESS", "An image is being baked on this Mac. Create the machine again once that has ended.")
	}
	left, err := c.sweep()
	if err != nil {
		return nil, false, refuse(503, "VMS_UNKNOWN", "%v", err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	used := len(left)
	taken := make([]bool, c.cfg.MaxMachines)
	for _, o := range c.machines {
		if o.live() {
			taken[o.slot] = true
			used++
		} else if slices.Contains(left, o.name) { // counted already
			taken[o.slot] = true
		}
	}
	if used >= c.cfg.MaxMachines {
		return nil, false, refuse(429, "MACHINE_LIMIT", "This Mac runs %d of at most %d machines. Another is made once one of them is deleted.", used, c.cfg.MaxMachines)
	}
	slot := 0
	for taken[slot] {
		slot++
	}
	rec, ok := c.baked(im, slot)
	if !ok {
		return nil, false, refuse(412, "IMAGE_NOT_BAKED", "The image %s of the profile %s has no clean state on this Mac. An operator bakes it first.", im.Digest, profile)
	}
	ctx, cancel := context.WithCancel(c.life)
	m = &machine{name: name, uid: uid, profile: profile, digest: im.Digest, slot: slot, startedAt: time.Now().UTC(), cancel: cancel, made: make(chan struct{})}
	c.machines[name] = m
	host := c.newHost(profile, macvm.Clean{Name: im.Clean[slot], Instance: rec.Instance})
	c.jobs.Add(1)
	go func() {
		defer c.jobs.Done()
		vm, err := host.Create(ctx, name)
		if err == nil && ctx.Err() != nil { // it was ready just as it was given up
			_ = vm.Stop(context.Background())
			vm, err = nil, ctx.Err()
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if m.vm, m.err = vm, err; err != nil {
			c.log.Printf("create %s: %v", name, err)
			delete(c.machines, name)
		}
		close(m.made)
	}()
	return m, true, nil
}

// Delete stops the machine, whatever state it is in, and returns once its VM is gone. It goes on when its caller leaves.
func (c *Channel) Delete(ctx context.Context, name, uid string) error {
	m, err := c.find(name)
	if m != nil && m.uid != uid {
		return refuse(409, "UID_MISMATCH", "%s is not the machine of row %s.", name, uid)
	}
	if m == nil && name != "ms-"+uid {
		return err
	}
	done := make(chan error, 1)
	go func() {
		if m != nil {
			done <- c.remove(m)
		} else if found, rerr := c.removeStray(name); found || rerr != nil {
			done <- rerr
		} else {
			done <- err
		}
	}()
	select {
	case err := <-done:
		return err
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Channel) remove(m *machine) error {
	m.cancel()
	<-m.made
	if m.vm == nil {
		_, err := c.removeStray(m.name) // the create took its VM down itself, and only logs one that would not go
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), stopLimit)
	defer cancel()
	err := m.vm.Stop(ctx)
	if err == nil {
		// The machine only logs a VM that would not go. Asking again finds nothing to do, or says why.
		err = c.removeVM(m.name)
	}
	if err != nil {
		return notRemoved(m.name, err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.machines[m.name] == m {
		delete(c.machines, m.name)
	}
	return nil
}

func notRemoved(name string, err error) error {
	return refuse(502, "VM_NOT_REMOVED", "The VM of %s could not be removed: %v", name, err)
}

// removeStray removes the VM a failed create left, and reports whether there was one.
func (c *Channel) removeStray(name string) (found bool, err error) {
	c.claim.Lock() // no create of the same name begins meanwhile
	defer c.claim.Unlock()
	if m, _ := c.find(name); m != nil {
		return false, nil // the row was created again, which swept the VM
	}
	names, err := c.driver.List()
	if err != nil {
		return false, refuse(503, "VMS_UNKNOWN", "listing the VMs: %v", err)
	}
	if !slices.Contains(names, name) {
		return false, nil
	}
	if err := c.removeVM(name); err != nil {
		return true, notRemoved(name, err)
	}
	return true, nil
}

func (c *Channel) find(name string) (*machine, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if m := c.machines[name]; m != nil {
		return m, nil
	}
	return nil, refuse(404, "NOT_FOUND", "This channel has no machine %q.", name)
}

// callable is the machine's VM, for an exec. A reset may be asked for while one runs: the same one again waits for it.
func (c *Channel) callable(name string, reset bool) (*macvm.Machine, error) {
	m, err := c.find(name)
	if err != nil {
		return nil, err
	}
	if v := c.view(m); !v.Ready && !(reset && v.Phase == macvm.PhaseResetting) {
		return nil, refuse(409, "MACHINE_NOT_READY", "%s is not ready: it is %s.", name, v.Phase)
	}
	return m.vm, nil
}

// View is a machine as a request reads it.
type View struct {
	Name      string         `json:"name"`
	UID       string         `json:"uid"`
	Profile   string         `json:"profile"`
	Image     string         `json:"image"`
	StartedAt time.Time      `json:"startedAt"`
	Phase     string         `json:"phase"`
	Ready     bool           `json:"ready"`
	ResetID   string         `json:"resetId,omitempty"`
	LastProbe *time.Time     `json:"lastProbeAt,omitempty"`
	Failure   *macvm.Failure `json:"failure,omitempty"`
}

func (c *Channel) view(m *machine) View {
	v := View{Name: m.name, UID: m.uid, Profile: m.profile, Image: m.digest, StartedAt: m.startedAt, Phase: phaseStarted}
	select {
	case <-m.made:
	default:
		return v
	}
	if m.vm != nil {
		s := m.vm.State()
		v.Phase, v.Ready, v.ResetID, v.LastProbe, v.Failure = s.Phase, s.Ready, s.ResetID, &s.LastProbeAt, s.Failure
	}
	return v
}

func (c *Channel) Machine(name string) (View, error) {
	m, err := c.find(name)
	if err != nil {
		return View{}, err
	}
	return c.view(m), nil
}

func (c *Channel) Machines() []View {
	c.mu.Lock()
	defer c.mu.Unlock()
	views := []View{}
	for _, m := range c.machines {
		views = append(views, c.view(m))
	}
	slices.SortFunc(views, func(a, b View) int { return strings.Compare(a.Name, b.Name) })
	return views
}
