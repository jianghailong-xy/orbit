package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strings"
)

// A repository can say which of its changes can spoil each other's checks (docs/design/parallel-landing-queue.md §1.2,
// §3.9). When the target moves under a checked candidate, that is what decides whether the candidate can be carried
// onto the new tip as it is (landing_fast_carry.go) or has to be checked again. Everything here refuses when in doubt:
// a missing or unreadable file, a path no scope names, a pattern this runner cannot read.

// landingScopesFile is that statement. It is read from the base the candidate was checked on, never from the
// candidate's own tree: a change must not be able to say what may land beside it.
const landingScopesFile = ".orbit/landing-scopes.json"

// landingScopesVersion is the one schema this runner reads.
const landingScopesVersion = 1

// Why a candidate was not carried. The code goes into the job's error detail beside TARGET_MOVED.
const (
	fastCarryScopesUnreadable  = "FAST_CARRY_SCOPES_UNREADABLE"
	fastCarryCollisionDir      = "FAST_CARRY_COLLISION_DIR"
	fastCarryGlobalInvalidator = "FAST_CARRY_GLOBAL_INVALIDATOR"
	fastCarryUnmappedPath      = "FAST_CARRY_UNMAPPED_PATH"
	fastCarryScopeOverlap      = "FAST_CARRY_SCOPE_OVERLAP"
)

// fastCarryRefusal is why a candidate is checked again instead of carried.
type fastCarryRefusal struct {
	Code   string
	Detail string
}

func refuseFastCarry(code, format string, args ...any) *fastCarryRefusal {
	return &fastCarryRefusal{Code: code, Detail: fmt.Sprintf(format, args...)}
}

// landingScopes is a parsed landingScopesFile.
type landingScopes struct {
	globalInvalidators []landingGlob
	// A path under one of these on both sides is an overlap whatever the names: two migrations with different
	// numbers still apply in an order neither was checked in.
	collisionPrefixes []string
	scopes            []landingScope
}

type landingScope struct {
	id             string
	match, exclude []landingGlob
	// needs is the scope itself and every scope it depends on, directly or through another.
	needs map[string]bool
}

type landingGlob struct {
	pattern string
	re      *regexp.Regexp
}

// parseLandingScopes reads a landingScopesFile, and refuses the whole of one it cannot read exactly: an unknown key or
// scope id is a rule somebody wrote that would otherwise go unread.
func parseLandingScopes(raw string) (*landingScopes, error) {
	var file struct {
		Version                    int      `json:"version"`
		Note                       string   `json:"note"`
		GlobalInvalidators         []string `json:"globalInvalidators"`
		DirectoryCollisionPrefixes []string `json:"directoryCollisionPrefixes"`
		Scopes                     []struct {
			ID        string   `json:"id"`
			Note      string   `json:"note"`
			Match     []string `json:"match"`
			Exclude   []string `json:"exclude"`
			DependsOn []string `json:"dependsOn"`
		} `json:"scopes"`
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&file); err != nil {
		return nil, err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errors.New("there is more after the JSON object")
	}
	if file.Version != landingScopesVersion {
		return nil, fmt.Errorf("version %d is not supported; this runner reads version %d", file.Version, landingScopesVersion)
	}
	if len(file.Scopes) == 0 {
		return nil, errors.New("it declares no scopes")
	}

	parsed := &landingScopes{}
	var err error
	if parsed.globalInvalidators, err = landingGlobs(file.GlobalInvalidators); err != nil {
		return nil, fmt.Errorf("globalInvalidators: %w", err)
	}
	for _, prefix := range file.DirectoryCollisionPrefixes {
		if !strings.HasSuffix(prefix, "/") || !isRepositoryPattern(prefix) || strings.Contains(prefix, "*") {
			return nil, fmt.Errorf("directoryCollisionPrefixes: %q is not a repository directory ending in a slash", prefix)
		}
		parsed.collisionPrefixes = append(parsed.collisionPrefixes, prefix)
	}
	dependsOn := map[string][]string{}
	for _, scope := range file.Scopes {
		if scope.ID == "" || len(scope.Match) == 0 {
			return nil, fmt.Errorf("scope %q needs an id and at least one match pattern", scope.ID)
		}
		if _, twice := dependsOn[scope.ID]; twice {
			return nil, fmt.Errorf("scope %q is declared twice", scope.ID)
		}
		dependsOn[scope.ID] = scope.DependsOn
		next := landingScope{id: scope.ID}
		if next.match, err = landingGlobs(scope.Match); err != nil {
			return nil, fmt.Errorf("scope %q: match: %w", scope.ID, err)
		}
		if next.exclude, err = landingGlobs(scope.Exclude); err != nil {
			return nil, fmt.Errorf("scope %q: exclude: %w", scope.ID, err)
		}
		parsed.scopes = append(parsed.scopes, next)
	}
	for i := range parsed.scopes {
		scope := &parsed.scopes[i]
		scope.needs = map[string]bool{scope.id: true}
		for queue := []string{scope.id}; len(queue) > 0; queue = queue[1:] {
			for _, id := range dependsOn[queue[0]] {
				if _, known := dependsOn[id]; !known {
					return nil, fmt.Errorf("scope %q depends on %q, which is not a scope", queue[0], id)
				}
				if !scope.needs[id] {
					scope.needs[id] = true
					queue = append(queue, id)
				}
			}
		}
	}
	return parsed, nil
}

func landingGlobs(patterns []string) ([]landingGlob, error) {
	var globs []landingGlob
	for _, pattern := range patterns {
		glob, err := compileLandingGlob(pattern)
		if err != nil {
			return nil, err
		}
		globs = append(globs, glob)
	}
	return globs, nil
}

// compileLandingGlob reads one pattern over repository paths: `*` is anything within a directory, `**/` any
// directories or none, and `**` anything at all. A pattern that could never match a file, or that uses syntax this
// runner does not read, is an error rather than a rule that silently matches nothing.
func compileLandingGlob(pattern string) (landingGlob, error) {
	if !isRepositoryPattern(pattern) || strings.HasSuffix(pattern, "/") {
		return landingGlob{}, fmt.Errorf("%q is not a pattern this runner reads: name repository files, with only * and **", pattern)
	}
	var re strings.Builder
	re.WriteString(`(?s)^`)
	for rest := pattern; rest != ""; {
		switch {
		case strings.HasPrefix(rest, "**/"):
			re.WriteString(`(?:.*/)?`)
			rest = rest[len("**/"):]
		case strings.HasPrefix(rest, "**"):
			re.WriteString(`.*`)
			rest = rest[len("**"):]
		case rest[0] == '*':
			re.WriteString(`[^/]*`)
			rest = rest[1:]
		default:
			literal, _, _ := strings.Cut(rest, "*")
			re.WriteString(regexp.QuoteMeta(literal))
			rest = rest[len(literal):]
		}
	}
	re.WriteString(`$`)
	compiled, err := regexp.Compile(re.String())
	if err != nil {
		return landingGlob{}, fmt.Errorf("%q: %w", pattern, err)
	}
	return landingGlob{pattern: pattern, re: compiled}, nil
}

// isRepositoryPattern says whether pattern is spelled from the repository's root, without the glob syntax this runner
// does not read.
func isRepositoryPattern(pattern string) bool {
	return pattern != "" && !strings.HasPrefix(pattern, "/") && !strings.HasPrefix(pattern, "./") &&
		!strings.HasPrefix(pattern, "../") && !strings.ContainsAny(pattern, `?[]{}!\`)
}

// matchingGlob is the first pattern that names path, or "" when none does.
func matchingGlob(globs []landingGlob, path string) string {
	for _, glob := range globs {
		if glob.re.MatchString(path) {
			return glob.pattern
		}
	}
	return ""
}

// compare says whether no check of the repository can depend on both changes: the paths a candidate changed since the
// base it was checked on, and the paths the target changed since then. It answers the scopes each side touches, for the
// record, or why the candidate has to be checked again.
//
// A scope depends on a change when it, or anything it depends on, holds one of the changed paths. That is asked of
// every scope and not only of the ones that changed, because a third one may read both: the clients' tests hold a
// design board against a server file.
func (s *landingScopes) compare(candidate, upstream []string) (candidateScopes, upstreamScopes []string, refusal *fastCarryRefusal) {
	for _, prefix := range s.collisionPrefixes {
		under := func(path string) bool { return strings.HasPrefix(path, prefix) }
		ours, theirs := slices.IndexFunc(candidate, under), slices.IndexFunc(upstream, under)
		if ours >= 0 && theirs >= 0 {
			return nil, nil, refuseFastCarry(fastCarryCollisionDir, "both the candidate (%s) and the target (%s) change %s",
				candidate[ours], upstream[theirs], prefix)
		}
	}
	for _, side := range []struct {
		name  string
		paths []string
	}{{"the candidate", candidate}, {"the target", upstream}} {
		for _, path := range side.paths {
			// Whatever the file says of itself: a change to these rules is never carried under them.
			if path == landingScopesFile {
				return nil, nil, refuseFastCarry(fastCarryGlobalInvalidator, "%s changes %s", side.name, path)
			}
			if pattern := matchingGlob(s.globalInvalidators, path); pattern != "" {
				return nil, nil, refuseFastCarry(fastCarryGlobalInvalidator, "%s changes %s, and every check depends on %s",
					side.name, path, pattern)
			}
		}
	}
	candidateScopes, refusal = s.scopesOf("the candidate", candidate)
	if refusal != nil {
		return nil, nil, refusal
	}
	upstreamScopes, refusal = s.scopesOf("the target", upstream)
	if refusal != nil {
		return nil, nil, refusal
	}
	changed := make(map[string]bool, len(candidate))
	for _, path := range candidate {
		changed[path] = true
	}
	for _, path := range upstream {
		if changed[path] {
			return nil, nil, refuseFastCarry(fastCarryScopeOverlap, "both the candidate and the target change %s", path)
		}
	}
	for _, scope := range s.scopes {
		needed := func(id string) bool { return scope.needs[id] }
		ours, theirs := slices.IndexFunc(candidateScopes, needed), slices.IndexFunc(upstreamScopes, needed)
		if ours >= 0 && theirs >= 0 {
			return nil, nil, refuseFastCarry(fastCarryScopeOverlap, "%s depends on both %s, which the candidate changes, and %s, which the target changes",
				scope.id, candidateScopes[ours], upstreamScopes[theirs])
		}
	}
	return candidateScopes, upstreamScopes, nil
}

// scopesOf is every scope that holds one of paths, in the file's order. A path that no scope holds is refused.
func (s *landingScopes) scopesOf(side string, paths []string) ([]string, *fastCarryRefusal) {
	touched := map[string]bool{}
	for _, path := range paths {
		mapped := false
		for _, scope := range s.scopes {
			if matchingGlob(scope.match, path) != "" && matchingGlob(scope.exclude, path) == "" {
				touched[scope.id], mapped = true, true
			}
		}
		if !mapped {
			return nil, refuseFastCarry(fastCarryUnmappedPath, "%s changes %s, which no scope names", side, path)
		}
	}
	ids := []string{}
	for _, scope := range s.scopes {
		if touched[scope.id] {
			ids = append(ids, scope.id)
		}
	}
	return ids, nil
}
