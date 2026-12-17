//go:build linux

package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A managed runner's start reads its run directories and secret ledger beside the link (startStartupReads), and
// while those reads are held back nothing acts on a checkout or a job: the worktree sweep is not due and makes no room,
// the startup reclaim and a session's checkout wait, and the job a self-update handed on is not in the pool yet.
// Released, the job is adopted and keeps its checkout through the sweep, and the leftover Antigravity sign-in copy and
// the expired owner secret are gone by the time the reclaim, and every session start after it, may go.
func TestAManagedStartAdoptsALiveJobBesideTheLinkAndNothingActsOnItsCheckoutFirst(t *testing.T) {
	withManagedInstance(t, "4", testManagedPodUID)
	f := newGCFixture(t)
	held := f.checkout(t, "sess-adopted")
	stranger := f.checkout(t, "sess-stranger")
	child := startRecordedChild(t, "sess-adopted", "bgj_00000000a1a1", 1, held)
	token := antigravityTokenFile(filepath.Join(runDir("sess-agy"), "antigravity"))
	must(t, os.MkdirAll(filepath.Dir(token), 0o700))
	must(t, os.WriteFile(token, []byte(`{"token":"left"}`), 0o600))
	secret := filepath.Join(t.TempDir(), "expired.txt")
	must(t, os.WriteFile(secret, []byte("expired"), 0o600))
	var st syscall.Stat_t
	must(t, syscall.Stat(secret, &st))
	ledger, err := json.Marshal(secretLedgerFile{Version: 1, Entries: []secretLedgerEntry{{
		GrantID: "grant-expired", Path: secret, Dev: uint64(st.Dev), Ino: st.Ino, Written: true, Acked: true,
		ExpiresAt: time.Now().Add(-time.Hour),
	}}})
	must(t, err)
	must(t, os.MkdirAll(filepath.Dir(secretLedgerPath()), 0o700))
	must(t, os.WriteFile(secretLedgerPath(), ledger, 0o600))
	release := holdStartupVolumeWork(t)

	pool := newSessionPool(1)
	api := newFakeSecretAPI()
	logs := captureLogs(t, func() {
		began := time.Now()
		reads := startStartupReads(pool, newSecretStore(api, secretLedgerPath()))
		if took := time.Since(began); took > time.Second {
			t.Errorf("the start waited %s for its reads of the volume", took)
		}

		// What the reclaim, and every session start after it, sees once it may go.
		type seen struct{ token, secret bool }
		reclaimSaw := make(chan seen, 1)
		go func() {
			awaitStartupReads(context.Background(), reads, "the startup reclaim")
			reclaimSaw <- seen{onDisk(token), onDisk(secret)}
		}()
		job := &ClaimedSession{SessionID: "sess-new", Branch: "orbit/sess-new", AutoInitGit: true}
		made := make(chan string, 1)
		// A session's checkout no longer waits for the adoption itself (awaitVolumeCheck): it is made only by a start,
		// and every start comes after the startup reclaim, which does.
		go func() {
			awaitStartupReads(context.Background(), reads, "a session start")
			made <- setupWorktree(job, f.repo)
		}()

		sweeper := worktreeSweeper{interval: time.Hour, armed: true}
		if sweeper.due(time.Now()) {
			t.Error("the worktree sweep is due while the adoption is held back")
		}
		sweeper.makeRoom(f.transport, pool, diskUnderTheFloor())
		select {
		case <-reclaimSaw:
			t.Fatal("the startup reclaim went before the adoption had ended")
		case dir := <-made:
			t.Fatalf("a session's checkout was made before the adoption had ended: %q", dir)
		case <-time.After(300 * time.Millisecond):
		}
		if pool.hasAdoptedJobs("sess-adopted") || !onDisk(token) || !onDisk(secret) {
			t.Fatal("the start's reads ran although they were held back")
		}
		requireCheckoutOnDisk(t, held, "nothing may act on a checkout before the adoption has ended")
		requireCheckoutOnDisk(t, stranger, "nothing may act on a checkout before the adoption has ended")

		release()
		select {
		case got := <-reclaimSaw:
			if got.token || got.secret {
				t.Errorf("the reclaim went with the Antigravity sign-in copy on disk %v, the expired secret on disk %v", got.token, got.secret)
			}
		case <-time.After(30 * time.Second):
			t.Fatal("the startup reclaim did not go once the start's reads had ended")
		}
		select {
		case dir := <-made:
			if dir == "" {
				t.Error("the session's checkout was not made once the start's reads had ended")
			}
		case <-time.After(30 * time.Second):
			t.Fatal("the session's checkout was not made once the start's reads had ended")
		}
	})

	if !pool.hasAdoptedJobs("sess-adopted") {
		t.Fatal("the job handed on was not adopted")
	}
	gcWorktrees(f.transport, pool, diskUnderTheFloor())
	requireCheckoutOnDisk(t, held, "a job adopted beside the link is still running in it")
	requireRunning(t, child.pid, "the adopted job")
	requireCheckoutReclaimed(t, stranger, "the sweep runs as before once the adoption has ended")
	adopt := strings.Index(logs, "startup: adopting the background jobs the image before handed on took ")
	agy := strings.Index(logs, "startup: removing leftover Antigravity sign-in copies took ")
	secrets := strings.Index(logs, "startup: removing expired owner secrets took ")
	reclaim := strings.Index(logs, "the startup reclaim waited ")
	if adopt < 0 || agy < adopt || secrets < agy || reclaim < secrets {
		t.Errorf("the log does not say the start's reads, timed, before the reclaim went:\n%s", logs)
	}
}

// A self-managed runner's start reads as it always has: before it returns, and so before the link.
func TestASelfManagedStartReadsBeforeItGoesOn(t *testing.T) {
	withoutManagedInstance(t)
	t.Setenv("ORBIT_HOME", t.TempDir())
	token := antigravityTokenFile(filepath.Join(runDir("sess-agy"), "antigravity"))
	must(t, os.MkdirAll(filepath.Dir(token), 0o700))
	must(t, os.WriteFile(token, []byte(`{"token":"left"}`), 0o600))
	release := holdStartupVolumeWork(t)
	defer release()
	startStartupReads(newSessionPool(1), newSecretStore(newFakeSecretAPI(), secretLedgerPath()))
	if onDisk(token) {
		t.Fatal("a self-managed runner's start went on before removing the leftover Antigravity sign-in copy")
	}
	if !startupVolume.ready() {
		t.Fatal("a self-managed runner's start left work on the startup volume gate")
	}
}
