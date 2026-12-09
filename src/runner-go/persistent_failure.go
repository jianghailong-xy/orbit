package main

import (
	"fmt"
	"sync"
	"time"
)

// persistentFailureInterval is the longest a failure that keeps repeating goes without a log line.
var persistentFailureInterval = time.Minute

// persistentFailureNow and persistentFailureSink are the clock and the log a persistentFailure uses;
// tests replace them.
var (
	persistentFailureNow  = time.Now
	persistentFailureSink = func(line string) { logln(line) }
)

// persistentFailure says so when a retry loop keeps failing with a retryable error (a 5xx, a
// timeout): the first failure at once, then one line per persistentFailureInterval, each with the
// route, the error and the attempts so far. The loop keeps retrying; this only keeps it from
// failing silently.
type persistentFailure struct {
	mu       sync.Mutex
	what     string
	route    string
	attempts int
	started  time.Time
	lastLog  time.Time
}

func newPersistentFailure(what, route string) *persistentFailure {
	return &persistentFailure{what: what, route: route}
}

// note records one failed attempt and logs it when it is the first or the interval has passed.
func (p *persistentFailure) note(err error) {
	if err == nil {
		return
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	now := persistentFailureNow()
	p.attempts++
	if p.attempts == 1 {
		p.started = now
	} else if now.Sub(p.lastLog) < persistentFailureInterval {
		return
	}
	p.lastLog = now
	persistentFailureSink(fmt.Sprintf("%s: %s keeps failing, attempt %d over %s, still retrying: %v",
		p.what, p.route, p.attempts, now.Sub(p.started).Round(time.Second), err))
}
