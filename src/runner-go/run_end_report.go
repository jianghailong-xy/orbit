package main

import "time"

const (
	// runEndTries is how many times the end of a run is sent before its caller goes on without the answer.
	runEndTries = 5
	// runEndRetryMax caps the wait between tries, in runEndRetryUnit.
	runEndRetryMax = 60
)

// runEndRetryUnit is the wait after the first failed try, which each later wait grows by. A variable for the tests.
var runEndRetryUnit = time.Second

// reportRunEnd sends the end of a SubAgent or workflow run (what names it in the log) until the control plane answers.
// The caller waits for the first runEndTries; past them the report goes on in the background for as long as this process
// lives, and reportRunEnd returns the last error. It is never given up on while asking again can help: the control plane
// ends a run itself only when its runner is replaced or lost, so one whose end a deploy swallowed would read as running
// for good, and its parent would never be woken. A repeated report is applied once.
func reportRunEnd(what string, send func() error) error {
	var err error
	for attempt := 1; attempt <= runEndTries; attempt++ {
		if err = send(); err == nil {
			return nil
		}
		if !isRetryableTransportError(err) {
			logln("could not report the end of", what+":", err)
			return err
		}
		if attempt < runEndTries {
			time.Sleep(time.Duration(attempt) * runEndRetryUnit)
		}
	}
	logln("could not report the end of", what, "yet, still trying:", err)
	go func() {
		for attempt := runEndTries; ; attempt++ {
			time.Sleep(time.Duration(min(attempt, runEndRetryMax)) * runEndRetryUnit)
			err := send()
			if err == nil {
				logln("reported the end of", what, "after", attempt+1, "tries")
				return
			}
			if !isRetryableTransportError(err) {
				logln("could not report the end of", what+":", err)
				return
			}
		}
	}()
	return err
}
