package main

// What a machine switch (docs/session-folders-move-design.md §5.8) means for the conversation here. A handoff engine is
// told by the claim's seed (session_handoff.go). Claude has none: its conversation is rebuilt from Orbit's record, and
// this machine has to know two things the claim does not say by then. A conversation it holds from before the switch is
// missing the turns the session had elsewhere, so it must not be resumed. And the branch came along, so the note a
// rebuild opens with must not say it was left behind.

import (
	"os"
	"path/filepath"
)

// Both are empty files in the session's run dir. A fetch is confirmed before the server reassigns the session, and the
// switch can still fail then, so it counts only once a claim carrying the sync ref follows it.
const (
	machineMoveFetchedFile = "machine-move-fetched"
	machineMoveArrivedFile = "machine-move-arrived"
)

// recordMachineMove records a checkout setupMovedCheckout made: fetched for the server's confirmation (preflight), or
// claimed. A repeated claim finds nothing left to turn into an arrival, so a conversation continued here stays.
func recordMachineMove(sessionID string, preflight, received bool) error {
	dir := runDir(sessionID)
	fetched, arrived := filepath.Join(dir, machineMoveFetchedFile), filepath.Join(dir, machineMoveArrivedFile)
	if received {
		if err := os.Rename(fetched, arrived); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	if preflight {
		return os.WriteFile(fetched, nil, 0o644)
	}
	return os.WriteFile(arrived, nil, 0o644)
}

// arrivedByMachineMove reports whether the session was switched to this machine and no Claude conversation has been
// rebuilt or opened here since.
func arrivedByMachineMove(sessionID string) bool {
	_, err := os.Stat(filepath.Join(runDir(sessionID), machineMoveArrivedFile))
	return err == nil
}

func settleMachineMoveArrival(sessionID string) {
	_ = os.Remove(filepath.Join(runDir(sessionID), machineMoveArrivedFile))
	_ = os.Remove(filepath.Join(runDir(sessionID), conversationElsewhereFile))
}

// movedBranchNote says what a machine switch brought along, for the note an agent's conversation opens with after one.
func movedBranchNote(branch string) string {
	return "The session's branch " + branch + " came along and is checked out here, with any changes that were " +
		"uncommitted on the other machine now committed on it. Files git ignores were left on the other machine"
}

// A session moved to another runner's workspace and back brings no branch and no sync ref, so nothing above marks its
// return. The claim says so instead (ClaimedSession.RanElsewhere), and stops saying so once this machine has stored a
// message of the session, which can be before its conversation is rebuilt: it is kept in a file beside the others.
const conversationElsewhereFile = "conversation-ran-elsewhere"

// noteConversationRanElsewhere records what the claim says, once: the job outlives the rebuild it asks for.
func noteConversationRanElsewhere(job *ClaimedSession) {
	if !job.RanElsewhere {
		return
	}
	job.RanElsewhere = false
	dir := runDir(job.SessionID)
	err := os.MkdirAll(dir, 0o755)
	if err == nil {
		err = os.WriteFile(filepath.Join(dir, conversationElsewhereFile), nil, 0o644)
	}
	if err != nil {
		logln("session", job.SessionID, "— could not record that its conversation last ran on another machine:", err)
	}
}

// conversationRanElsewhere reports whether the session's last turns were on another machine and no Claude conversation
// has been rebuilt or opened here since.
func conversationRanElsewhere(sessionID string) bool {
	_, err := os.Stat(filepath.Join(runDir(sessionID), conversationElsewhereFile))
	return err == nil
}
