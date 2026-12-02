package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Orbit never invents a git identity. Every runner write that makes a commit asks git first whether it
// has a name and email for the repository (requireGitIdentity), and refuses with gitIdentityMissingCode,
// naming the repository, before it writes anything. A write that fails part way on git's own identity
// error is classified the same way (classifyGitIdentity). The person's answer is saved by setGitIdentity
// to that repository's own .git/config, never to the global config.

// gitIdentityMissingCode is the one code every write path reports a missing identity with: a main-checkout
// action's refusal code, a session commit's or merge's code, and an integration job's errorCode.
const gitIdentityMissingCode = "GIT_IDENTITY_MISSING"

// gitIdentityCapabilityV1 is declared by a runner that reports gitIdentityMissingCode and does the
// main-checkout set_identity action. Without it the control plane has nothing to send the answer to.
const gitIdentityCapabilityV1 = "git-identity/v1"

// gitIdentityError is a write refused because git has no name or email for Root, the repository whose
// .git/config setGitIdentity would write.
type gitIdentityError struct{ Root string }

func (e *gitIdentityError) Error() string {
	return fmt.Sprintf("%s: git has no user name or email for %s; nothing was committed. Set user.name and user.email for that repository.",
		gitIdentityMissingCode, e.Root)
}

// asGitIdentityError is the gitIdentityError err carries, or nil.
func asGitIdentityError(err error) *gitIdentityError {
	var ie *gitIdentityError
	if errors.As(err, &ie) {
		return ie
	}
	return nil
}

// gitIdentityFailureMarks are git's own words when it has no usable identity (git var, commit,
// commit-tree, merge, rebase). git runs here in the C locale for the up-front check; a write that
// fails part way may speak another language, and is then reported as the failure it is.
var gitIdentityFailureMarks = []string{
	"identity unknown", // "Author identity unknown", "Committer identity unknown"
	"Please tell me who you are",
	"auto-detection is disabled", // user.useConfigOnly with no name or email
	"unable to auto-detect email address",
	"empty ident name",
	gitIdentityMissingCode, // a gitIdentityError's own text, carried up through a wrapping layer
}

// gitIdentityFailure reports whether git's output says it has no identity to commit with.
func gitIdentityFailure(text string) bool {
	for _, mark := range gitIdentityFailureMarks {
		if strings.Contains(text, mark) {
			return true
		}
	}
	return false
}

// gitIdentityMissing reports whether git, run in dir, has no author or committer identity: `git var`
// honours the repository's and the global config, GIT_* environment and user.useConfigOnly exactly as a
// commit does. A dir git cannot run in at all is not reported as a missing identity.
func gitIdentityMissing(dir string) bool {
	env := append(os.Environ(), "LC_ALL=C")
	for _, ident := range []string{"GIT_COMMITTER_IDENT", "GIT_AUTHOR_IDENT"} {
		if _, err := gitEnv(dir, env, "var", ident); err != nil && gitIdentityFailure(gitStderr(err)) {
			return true
		}
	}
	return false
}

// gitIdentityRoot is the repository whose .git/config holds dir's identity: the main checkout for a linked
// worktree (they share one config), the bare repository itself, else dir's top level.
func gitIdentityRoot(dir string) string {
	if common, err := git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"); err == nil && common != "" {
		if filepath.Base(common) == ".git" {
			return filepath.Dir(common)
		}
		return common
	}
	if top, err := git(dir, "rev-parse", "--show-toplevel"); err == nil && top != "" {
		return top
	}
	return dir
}

// requireGitIdentity is nil when git has an identity in dir, else the gitIdentityError naming its repository.
func requireGitIdentity(dir string) error {
	if gitIdentityMissing(dir) {
		return &gitIdentityError{Root: gitIdentityRoot(dir)}
	}
	return nil
}

// classifyGitIdentity is err as a gitIdentityError when git refused for want of an identity, else err.
func classifyGitIdentity(dir string, err error) error {
	if err == nil || asGitIdentityError(err) != nil {
		return err
	}
	if gitIdentityFailure(gitStderr(err)) || gitIdentityFailure(err.Error()) {
		return &gitIdentityError{Root: gitIdentityRoot(dir)}
	}
	return err
}

// validGitIdentityValue refuses what git config could not hold as one identity field: a blank value, or
// more than one line.
func validGitIdentityValue(what, v string) error {
	if strings.TrimSpace(v) == "" {
		return fmt.Errorf("the git %s is blank", what)
	}
	if strings.ContainsAny(v, "\r\n\x00") {
		return fmt.Errorf("the git %s must be one line", what)
	}
	return nil
}

// setGitIdentity writes name and email to the repository-local config of the repository at root
// (`git config --local`), and nothing else: never the global config. Values already there are not
// written again, so a repeat changes nothing.
func setGitIdentity(root, name, email string) error {
	if err := validGitIdentityValue("name", name); err != nil {
		return err
	}
	if err := validGitIdentityValue("email", email); err != nil {
		return err
	}
	name, email = strings.TrimSpace(name), strings.TrimSpace(email)
	if _, err := git(root, "rev-parse", "--git-dir"); err != nil {
		return fmt.Errorf("%s is not a git repository on this machine", root)
	}
	for _, kv := range [][2]string{{"user.name", name}, {"user.email", email}} {
		if got, _ := git(root, "config", "--local", "--get", kv[0]); got == kv[1] {
			continue
		}
		if _, err := git(root, "config", "--local", kv[0], kv[1]); err != nil {
			return fmt.Errorf("could not set %s: %s", kv[0], gitStderr(err))
		}
	}
	return nil
}
