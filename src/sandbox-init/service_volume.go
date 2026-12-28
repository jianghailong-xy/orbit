package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/sys/unix"
)

// A hosted service's volume (docs/cloud-services-design.md §9.7):
//
//	releases/<id>/  one component's root filesystem: the ones that run, and the ones of the release before
//	rootfs/         the same, for a release from before this layout; it stays where it is until it is no longer kept
//	data/<name>/    one folder the App keeps, bind-mounted at the path the App gives it
//	orbit/          the supervisor's own files
//
// A deploy adds a release and removes the ones no longer kept. It never writes to or removes anything under data/ but
// to fill a folder that is not there yet. Folders are named across the App and each has an owner of its own, and
// belongs to one component: no other mounts it.

const dataDir = "data"

var (
	serviceRootRe   = regexp.MustCompile(`^(rootfs|releases/[0-9a-f-]{36})$`)
	serviceFolderRe = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}$`)
)

// errFolderRefused marks a folder that cannot be kept at its path. Its text is shown to the App's owner.
var errFolderRefused = errors.New("FOLDER_REFUSED")

type keptFolder struct {
	name, path string
	// image: the image declares it and nobody listed it. One that cannot be kept is then left out and reported.
	image bool
}

// serviceVolume is one component's part of the App's volume.
type serviceVolume struct {
	vol       string
	component string
	root      string   // the component's root filesystem, relative to vol
	previous  string   // its root filesystem in the release this one replaces, or ""
	keep      []string // the roots of the App's other components, and of the previous release
	drop      bool     // remove the previous root before unpacking, because both do not fit
	folders   []keptFolder
	skipped   []string // why each folder of the image's own was left out
}

// parseServiceComponents reads what the run Pod mounts: for each component, --component NAME followed by its
// --root and --folder. Without --component it is the form from before components, one root at the front.
func parseServiceComponents(vol string, args []string) ([]*serviceVolume, []string, error) {
	var parts [][]string
	rest := args
	for i := len(args) - 1; i >= 0; i-- {
		if args[i] == "--component" {
			parts = append([][]string{rest[i+1:]}, parts...)
			rest = rest[:i]
		}
	}
	legacy, rest, err := parseServiceVolume(vol, rest)
	if err != nil {
		return nil, nil, err
	}
	if len(parts) == 0 {
		if legacy.root == "" {
			return nil, rest, nil
		}
		legacy.component = legacyServiceComponent
		return []*serviceVolume{legacy}, rest, nil
	}
	if legacy.root != "" {
		return nil, nil, errors.New("--root belongs after its --component")
	}
	seen := map[string]bool{}
	var all []*serviceVolume
	for _, part := range parts {
		if len(part) == 0 || !serviceComponentRe.MatchString(part[0]) {
			return nil, nil, errors.New("--component needs a component's name")
		}
		v, left, err := parseServiceVolume(vol, part[1:])
		if err != nil {
			return nil, nil, err
		}
		if len(left) > 0 || v.root == "" || v.previous != "" {
			return nil, nil, fmt.Errorf("component %s needs one --root and its --folder arguments only", part[0])
		}
		v.component = part[0]
		names := []string{"component " + v.component, v.root}
		for _, f := range v.folders {
			names = append(names, "folder "+f.name)
		}
		for _, name := range names {
			if seen[name] {
				return nil, nil, fmt.Errorf("%s is named twice", name)
			}
			seen[name] = true
		}
		all = append(all, v)
	}
	return all, rest, nil
}

// parseServiceVolume reads --root ROOT [--previous-root ROOT [--drop-previous]] [--keep-root ROOT]...
// [--folder NAME=PATH]... [--image-folder NAME=PATH]... and returns the other arguments.
func parseServiceVolume(vol string, args []string) (*serviceVolume, []string, error) {
	v := &serviceVolume{vol: vol}
	var rest []string
	for i := 0; i < len(args); i++ {
		if args[i] == "--drop-previous" {
			v.drop = true
			continue
		}
		if (args[i] != "--root" && args[i] != "--previous-root" && args[i] != "--keep-root" && args[i] != "--folder" && args[i] != "--image-folder") || i+1 == len(args) {
			rest = append(rest, args[i])
			continue
		}
		flag, value := args[i], args[i+1]
		i++
		if flag == "--folder" || flag == "--image-folder" {
			name, path, _ := strings.Cut(value, "=")
			if !serviceFolderRe.MatchString(name) || !keepablePath(path) {
				return nil, nil, fmt.Errorf("%s cannot be a kept folder", value)
			}
			v.folders = append(v.folders, keptFolder{name, path, flag == "--image-folder"})
			continue
		}
		if !serviceRootRe.MatchString(value) {
			return nil, nil, fmt.Errorf("%s is not a release's root", value)
		}
		switch flag {
		case "--root":
			v.root = value
		case "--previous-root":
			v.previous = value
		default:
			v.keep = append(v.keep, value)
		}
	}
	if v.drop && v.previous == "" {
		return nil, nil, errors.New("--drop-previous needs --previous-root")
	}
	if v.root == "" && (v.previous != "" || len(v.keep) > 0 || len(v.folders) > 0) {
		return nil, nil, errors.New("--root is required")
	}
	return v, rest, nil
}

// keepablePath refuses what the supervisor itself mounts. The apiserver refuses more, in service-folders.ts.
func keepablePath(path string) bool {
	if !filepath.IsAbs(path) || path == "/" || filepath.Clean(path) != path {
		return false
	}
	switch top, _, _ := strings.Cut(path[1:], "/"); top {
	case "proc", "sys", "dev", "run", ".orbit":
		return false
	}
	return true
}

func (v *serviceVolume) rootfs() string           { return filepath.Join(v.vol, v.root) }
func (v *serviceVolume) data(f keptFolder) string { return filepath.Join(v.vol, dataDir, f.name) }

// populate makes the release's root filesystem with unpack and fills the folders listed for the first time. It can be
// run again after any interruption: each step is one rename, and a step already done is not done again.
func (v *serviceVolume) populate(unpack func(to string) error) error {
	for _, dir := range []string{"releases", dataDir} {
		if err := os.MkdirAll(filepath.Join(v.vol, dir), 0o711); err != nil {
			return err
		}
	}
	if err := v.prune(); err != nil {
		return err
	}
	// The App's own files first: once they are in data/, the previous root may be removed for room.
	if v.previous != "" {
		if err := v.fill(filepath.Join(v.vol, v.previous), false); err != nil {
			return err
		}
		if v.drop {
			if err := v.removeRoot(v.previous); err != nil {
				return err
			}
		}
	}
	to := v.rootfs()
	if _, err := os.Lstat(to); os.IsNotExist(err) {
		if err := unpack(to); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	if err := v.fill(to, true); err != nil {
		return err
	}
	for _, f := range v.folders {
		if _, err := os.Lstat(v.data(f)); os.IsNotExist(err) {
			continue // left out by fill
		}
		if _, err := folderIn(to, f, true); err != nil {
			return err
		}
	}
	return nil
}

// prune removes every root filesystem but the component's own, the one it replaces and the ones it was told to keep.
func (v *serviceVolume) prune() error {
	kept := map[string]bool{v.root: true, v.previous: true}
	for _, root := range v.keep {
		kept[root] = true
	}
	roots := []string{"rootfs", "rootfs.unpacking"}
	ents, err := os.ReadDir(filepath.Join(v.vol, "releases"))
	if err != nil {
		return err
	}
	for _, e := range ents {
		roots = append(roots, "releases/"+e.Name())
	}
	for _, root := range roots {
		if kept[root] {
			continue
		}
		if err := v.removeRoot(root); err != nil {
			return err
		}
	}
	return nil
}

// removeRoot renames a root out of the way first, so that one half removed is never taken for a whole one.
func (v *serviceVolume) removeRoot(root string) error {
	from, to := filepath.Join(v.vol, root), filepath.Join(v.vol, "releases", filepath.Base(root)+".removing")
	if strings.HasSuffix(root, ".removing") {
		return os.RemoveAll(from)
	}
	if err := os.RemoveAll(to); err != nil {
		return err
	}
	if err := os.Rename(from, to); err != nil && !os.IsNotExist(err) {
		return err
	}
	return os.RemoveAll(to)
}

// fill moves root's files at each folder's path into the data area, for the folders that are not there yet. An empty
// folder in the previous release counts as none; last also makes the folders no release has files for. A folder that
// only the image declares, and that has no data yet, is left out where it cannot be kept.
func (v *serviceVolume) fill(root string, last bool) error {
	for _, f := range v.folders {
		data := v.data(f)
		if _, err := os.Lstat(data); err == nil {
			continue
		} else if !os.IsNotExist(err) {
			return err
		}
		src, err := folderIn(root, f, false)
		if f.image && errors.Is(err, errFolderRefused) {
			if last {
				v.skipped = append(v.skipped, strings.TrimPrefix(err.Error(), errFolderRefused.Error()+": "))
			}
			continue
		}
		if err != nil {
			return err
		}
		if src != "" && !last {
			ents, err := os.ReadDir(src)
			if err != nil {
				return err
			}
			if len(ents) == 0 {
				src = ""
			}
		}
		switch {
		case src != "":
			err = os.Rename(src, data)
		case last:
			err = os.Mkdir(data, 0o755)
		}
		if err != nil {
			return err
		}
	}
	return nil
}

// folderIn returns the folder's place below root, reached through real directories only: a symbolic link could lead
// the mount anywhere on the volume. With create, what is missing is made; otherwise a missing folder is "".
func folderIn(root string, f keptFolder, create bool) (string, error) {
	cur, at := root, ""
	for _, name := range strings.Split(f.path[1:], "/") {
		cur, at = filepath.Join(cur, name), at+"/"+name
		var st unix.Stat_t
		err := unix.Lstat(cur, &st)
		switch {
		case err == unix.ENOENT && !create:
			return "", nil
		case err == unix.ENOENT:
			if err := os.Mkdir(cur, 0o755); err != nil {
				return "", err
			}
		case err != nil:
			return "", fmt.Errorf("%s: %w", cur, err)
		case st.Mode&unix.S_IFMT == unix.S_IFLNK:
			return "", fmt.Errorf("%w: %s (%s): %s is a symbolic link. List the folder it leads to", errFolderRefused, f.name, f.path, at)
		case st.Mode&unix.S_IFMT != unix.S_IFDIR:
			return "", fmt.Errorf("%w: %s (%s): %s is not a folder", errFolderRefused, f.name, f.path, at)
		}
	}
	return cur, nil
}

// setupServiceMounts makes each component's root ready, with its own kept folders and every component's name in its
// /etc/hosts. The components share the Pod's network, so each name is this Pod's loopback address.
func setupServiceMounts(volumes []*serviceVolume) error {
	if err := os.MkdirAll(serviceRunDir, 0o700); err != nil {
		return err
	}
	if err := unix.Mount("tmpfs", serviceRunDir, "tmpfs", unix.MS_NOSUID|unix.MS_NODEV|unix.MS_NOEXEC, "mode=700"); err != nil {
		return fmt.Errorf("mounting %s: %w", serviceRunDir, err)
	}
	hosts, err := os.ReadFile("/etc/hosts")
	if err != nil {
		return err
	}
	hostsFile := filepath.Join(serviceRunDir, "hosts")
	if err := os.WriteFile(hostsFile, componentHosts(hosts, volumes), 0o644); err != nil {
		return err
	}
	for _, v := range volumes {
		dirs := runDirs(v.rootfs())
		if err := setupMounts(v.rootfs(), hostsFile); err != nil {
			return err
		}
		if err := makeRunDirs(v.rootfs(), dirs); err != nil {
			return err
		}
		if len(volumes) > 1 {
			// /dev is the Pod's. Shared memory is each component's own.
			shm := filepath.Join(v.rootfs(), "dev/shm")
			if err := unix.Mount("tmpfs", shm, "tmpfs", unix.MS_NOSUID|unix.MS_NODEV|unix.MS_NOEXEC, "mode=1777,size=64m"); err != nil {
				return fmt.Errorf("mounting %s: %w", shm, err)
			}
		}
		if err := v.mountFolders(); err != nil {
			return err
		}
	}
	return nil
}

func componentHosts(hosts []byte, volumes []*serviceVolume) []byte {
	out := strings.TrimRight(string(hosts), "\n") + "\n"
	for _, v := range volumes {
		out += "127.0.0.1\t" + v.component + "\n"
	}
	return []byte(out)
}

type runDir struct {
	path string // below /run
	st   unix.Stat_t
}

// runDirs lists the folders an image has in /run. The tmpfs mounted there starts with the same ones: a program that
// does not run as root cannot make /run/postgresql itself.
func runDirs(root string) []runDir {
	var dirs []runDir
	base := filepath.Join(root, "run")
	_ = filepath.WalkDir(base, func(path string, d fs.DirEntry, err error) error {
		if err != nil || len(dirs) == 256 {
			return fs.SkipAll
		}
		if path == base || !d.IsDir() {
			return nil
		}
		dir := runDir{path: path[len(base)+1:]}
		if err := unix.Lstat(path, &dir.st); err != nil {
			return fs.SkipAll
		}
		dirs = append(dirs, dir)
		return nil
	})
	return dirs
}

func makeRunDirs(root string, dirs []runDir) error {
	for _, d := range dirs {
		path := filepath.Join(root, "run", d.path)
		if err := os.Mkdir(path, 0o755); err != nil {
			return err
		}
		if err := os.Lchown(path, int(d.st.Uid), int(d.st.Gid)); err != nil {
			return err
		}
		if err := unix.Chmod(path, d.st.Mode&0o7777); err != nil {
			return err
		}
	}
	return nil
}

// mountFolders binds each kept folder at its path. A folder missing from the data area is refused: starting the App
// on an empty one would look like lost data.
func (v *serviceVolume) mountFolders() error {
	for _, f := range v.folders {
		var st unix.Stat_t
		if err := unix.Lstat(v.data(f), &st); err != nil || st.Mode&unix.S_IFMT != unix.S_IFDIR {
			return fmt.Errorf("FOLDER_MISSING: %s has no folder %s", v.vol, f.name)
		}
		dst, err := folderIn(v.rootfs(), f, true)
		if err != nil {
			return err
		}
		if err := unix.Mount(v.data(f), dst, "", unix.MS_BIND, ""); err != nil {
			return fmt.Errorf("mounting the folder %s on %s: %w", f.name, f.path, err)
		}
	}
	return nil
}

// roots lists the whole root filesystems on the volume, so the manager knows whether the previous one is still there.
func (v *serviceVolume) roots() []string {
	found := []string{}
	if fi, err := os.Lstat(filepath.Join(v.vol, "rootfs")); err == nil && fi.IsDir() {
		found = append(found, "rootfs")
	}
	ents, _ := os.ReadDir(filepath.Join(v.vol, "releases"))
	for _, e := range ents {
		if root := "releases/" + e.Name(); serviceRootRe.MatchString(root) {
			found = append(found, root)
		}
	}
	return found
}

const serviceVolumeUsage = "--root ROOT [--previous-root ROOT [--drop-previous]] [--keep-root ROOT]... [--folder NAME=PATH]... [--image-folder NAME=PATH]..."

// unpackReleaseMain is a service's unpack Pod: the image's filesystem becomes the release's root. When it does not fit
// beside the previous one, the previous one gives way; the clone made before the deploy still has it.
func unpackReleaseMain(args []string) int {
	v, rest, err := parseServiceVolume("/target", args)
	if err != nil || len(rest) > 0 || v.root == "" {
		fmt.Fprintln(os.Stderr, "usage: init unpack-release "+serviceVolumeUsage)
		return 2
	}
	exe, err := os.Executable()
	if err != nil {
		return fatal(1, "UNPACK_FAILED: cannot find this binary: "+err.Error())
	}
	copyImage := func(to string) error {
		_, err := unpack(unpackOptions{src: "/", to: to, mountinfo: "/proc/self/mountinfo", exe: exe})
		return err
	}
	code := releaseExit(v.populate(func(to string) error {
		err := copyImage(to)
		if errors.Is(err, errImageTooLarge) && v.previous != "" {
			if err := v.removeRoot(v.previous); err != nil {
				return err
			}
			err = copyImage(to)
		}
		return err
	}))
	if code == 0 {
		v.reportSkipped()
	}
	return code
}

// reportSkipped names the image's folders that were left out, a line for each, where a refusal would be. A Pod's
// termination message holds 4 KiB, and every one of 16 folders must be named in it.
func (v *serviceVolume) reportSkipped() {
	lines := make([]string, 0, len(v.skipped))
	for _, why := range v.skipped {
		lines = append(lines, "FOLDER_SKIPPED: "+why[:min(len(why), 220)])
	}
	if len(lines) > 0 {
		fatal(0, strings.Join(lines, "\n"))
	}
}

// releaseExit reports how a release's filesystem was made: 3 says it did not fit, 4 that a folder was refused.
func releaseExit(err error) int {
	switch {
	case err == nil:
		return 0
	case errors.Is(err, errImageTooLarge):
		return fatal(3, "IMAGE_TOO_LARGE: "+err.Error())
	case errors.Is(err, errFolderRefused):
		return fatal(4, err.Error())
	default:
		return fatal(1, "UNPACK_FAILED: "+err.Error())
	}
}
