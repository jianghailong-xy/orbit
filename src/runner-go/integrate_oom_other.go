//go:build !linux

package main

import "time"

func defaultIntegrationCgroupOOMKills() (uint64, bool) { return 0, false }

type integrationProcessTracker struct {
	rootPID int
}

func startIntegrationProcessTracker(rootPID int) *integrationProcessTracker {
	return &integrationProcessTracker{rootPID: rootPID}
}

func (t *integrationProcessTracker) stop() map[int]struct{} {
	if t.rootPID <= 0 {
		return nil
	}
	return map[int]struct{}{t.rootPID: {}}
}

func defaultFindIntegrationKernelLogOOMKill(time.Time, map[int]struct{}) (int, string, bool) {
	return 0, "", false
}
