package main

import (
	"bytes"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// testApp is a supervisor with quick timings and the test binary's own command for a component.
func testApp(t *testing.T) (*supervisor, string, func(args ...any) []string) {
	t.Helper()
	s, addr := testSupervisor(t, func(s *supervisor) {
		s.rootfs = "/"
		quickService(s)
	})
	exe := openExe(t)
	return s, addr, func(args ...any) []string {
		argv := []string{exe, "__service-test"}
		for _, a := range args {
			argv = append(argv, fmt.Sprint(a))
		}
		return argv
	}
}

// openDir is a temporary folder every user may use.
func openDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for path, mode := range map[string]os.FileMode{dir: 0o777, filepath.Dir(dir): 0o755} {
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// openExe is a copy of the test binary every user may run.
func openExe(t *testing.T) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	to := filepath.Join(openDir(t), "app")
	if err := copyFileData(exe, to); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(to, 0o755); err != nil {
		t.Fatal(err)
	}
	return to
}

func quickService(s *supervisor) {
	s.service.healthInterval = 25 * time.Millisecond
	s.service.backoffInitial = 50 * time.Millisecond
	s.service.stopGrace = 2 * time.Second
}

func mustConfigure(t *testing.T, addr string, cfg serviceConfig) *configureServiceResult {
	t.Helper()
	code, res, msg := callConfigureService(t, addr, "", cfg)
	if code != 0 {
		t.Fatalf("configure-service: %d %s", code, msg)
	}
	return res
}

func component(st *serviceStatus, name string) componentStatus {
	if st != nil {
		for _, c := range st.Components {
			if c.Name == name {
				return c
			}
		}
	}
	return componentStatus{}
}

func waitHealthy(t *testing.T, addr string) *serviceStatus {
	t.Helper()
	var st *serviceStatus
	for deadline := time.Now().Add(20 * time.Second); st == nil || st.Health != "healthy"; time.Sleep(20 * time.Millisecond) {
		if st = ctlStatus(t, addr).Service; time.Now().After(deadline) {
			t.Fatalf("timed out waiting for every component to be healthy: %+v", st)
		}
	}
	return st
}

// Users that own nothing here. Outside a root-run test they are only names: the processes run as the test's own user.
const (
	webUser = "610001:610001"
	dbUser  = "610002:610002"
)

func TestComponentsStartInOrderAfterHealthAndStopInReverseWithTheirSignals(t *testing.T) {
	s, addr, run := testApp(t)
	events := filepath.Join(openDir(t), "events")
	writeFile(t, events, "", 0o666)
	if err := os.Chmod(events, 0o666); err != nil {
		t.Fatal(err)
	}
	startDB := filepath.Join(openDir(t), "start-db")
	webPort, apiPort, dbPort := freeTCPPort(t), freeTCPPort(t), freeTCPPort(t)
	mustConfigure(t, addr, serviceConfig{Public: "web", Components: []componentConfig{
		{Name: "web", User: webUser, Port: webPort, Command: run("peer", "web", webPort, events), DependsOn: []string{"api"}},
		{Name: "api", User: "610003:610003", Port: apiPort, Command: run("peer", "api", apiPort, events), DependsOn: []string{"db"}, StopSignal: "SIGQUIT"},
		{Name: "db", User: dbUser, Port: dbPort, Command: []string{"/bin/sh", "-c", "until [ -e " + startDB + " ]; do sleep 0.02; done; exec " + strings.Join(run("peer", "db", dbPort, events), " ")}, StopSignal: "SIGINT"},
	}})
	var st *serviceStatus
	waitFor(t, "web says what it waits for", func() bool {
		st = ctlStatus(t, addr).Service
		return component(st, "web").HealthDetail != ""
	})
	if web := component(st, "web"); web.State != "waiting" || web.Pid != 0 || web.HealthDetail != "waiting for api" {
		t.Fatalf("web starts only once what it depends on is healthy: %+v", web)
	}
	if st.Health == "healthy" {
		t.Fatalf("an App is not healthy while a component waits: %+v", st)
	}
	writeFile(t, startDB, "", 0o644)
	st = waitHealthy(t, addr)
	web, api, db := component(st, "web"), component(st, "api"), component(st, "db")
	if !(db.HealthySince <= api.StartedAt && api.HealthySince <= web.StartedAt) {
		t.Fatalf("start order: db healthy %s, api started %s, healthy %s, web started %s", db.HealthySince, api.StartedAt, api.HealthySince, web.StartedAt)
	}
	s.service.close()
	if got, want := contents(t, events), "web SIGTERM\napi SIGQUIT\ndb SIGINT\n"; got != want {
		t.Fatalf("stop order and signals = %q, want %q", got, want)
	}
}

func TestOneComponentCrashesAlone(t *testing.T) {
	_, addr, run := testApp(t)
	webPort, dbPort := freeTCPPort(t), freeTCPPort(t)
	mustConfigure(t, addr, serviceConfig{Public: "web", Components: []componentConfig{
		{Name: "web", User: webUser, Port: webPort, Command: run("tcp", webPort, 0), DependsOn: []string{"db"}},
		{Name: "db", User: dbUser, Port: dbPort, Command: run("tcp", dbPort, 0)},
	}})
	before := waitHealthy(t, addr)
	for _, name := range []string{"db", "web"} {
		other := map[string]string{"db": "web", "web": "db"}[name]
		if err := unix.Kill(component(before, name).Pid, unix.SIGKILL); err != nil {
			t.Fatal(err)
		}
		waitFor(t, name+" is started again", func() bool {
			st := ctlStatus(t, addr).Service
			c := component(st, name)
			return st.Health == "healthy" && c.Restarts == 1 && c.Pid != component(before, name).Pid
		})
		after := ctlStatus(t, addr).Service
		if o := component(after, other); o.Pid != component(before, other).Pid || o.Restarts != component(before, other).Restarts {
			t.Fatalf("a crash of %s restarted %s: %+v", name, other, o)
		}
		if exit := component(after, name).LastExit; exit == nil || exit.Signal != int(unix.SIGKILL) {
			t.Fatalf("%s's last exit: %+v", name, exit)
		}
		before = after
	}
}

func TestAComponentGetsOnlyItsOwnEnvironmentAndItsLogHidesEverySecret(t *testing.T) {
	s, addr, run := testApp(t)
	events := filepath.Join(openDir(t), "events")
	webPort, dbPort := freeTCPPort(t), freeTCPPort(t)
	dbSecret := "db-secret-4f9a1c"
	mustConfigure(t, addr, serviceConfig{Public: "web", Components: []componentConfig{
		{Name: "web", User: webUser, Port: webPort,
			Command:     []string{"/bin/sh", "-c", "echo guessed " + dbSecret + "; exec " + strings.Join(run("peer", "web", webPort, events), " ")},
			Env:         []string{"A=image", "B=image", "C=image", "PATH=/image/bin:" + defaultPath, "HOME=/image"},
			Environment: map[string]string{"B": "variable", "C": "variable", "WEB_ONLY": "1", "HOME": "/chosen"},
			Secrets:     map[string]string{"C": "web-secret-77d0"}},
		{Name: "db", User: dbUser, Port: dbPort, Command: run("peer", "db", dbPort, events), Secrets: map[string]string{"DB_PASSWORD": dbSecret}},
	}})
	waitHealthy(t, addr)
	env := func(name string) map[string]string {
		out := map[string]string{}
		for _, line := range strings.Split(contents(t, events+"."+name+".env"), "\n") {
			k, v, _ := strings.Cut(line, "=")
			out[k] = v
		}
		delete(out, "PWD")
		delete(out, "SHLVL")
		delete(out, "OLDPWD")
		delete(out, "_")
		return out
	}
	if got, want := env("web"), (map[string]string{"A": "image", "B": "variable", "C": "web-secret-77d0", "WEB_ONLY": "1", "HOME": "/chosen", "PATH": "/image/bin:" + defaultPath}); !reflect.DeepEqual(got, want) {
		t.Fatalf("web's environment = %v, want %v", got, want)
	}
	if got, want := env("db"), (map[string]string{"DB_PASSWORD": dbSecret, "HOME": "/tmp", "PATH": defaultPath}); !reflect.DeepEqual(got, want) {
		t.Fatalf("db's environment = %v, want %v", got, want)
	}
	_, logs, msg := callServiceLogs(t, addr, serviceLogsRequest{Component: "web"})
	if logs == nil || logs.Data != "guessed [REDACTED]\n" {
		t.Fatalf("web's log: %+v %s", logs, msg)
	}
	if _, logs, _ = callServiceLogs(t, addr, serviceLogsRequest{}); logs.Data != "guessed [REDACTED]\n" {
		t.Fatalf("without a name, the public component's log is read: %q", logs.Data)
	}
	if _, logs, _ = callServiceLogs(t, addr, serviceLogsRequest{Component: "db"}); logs.Data != "" {
		t.Fatalf("db's log holds web's output: %q", logs.Data)
	}
	if code, _, msg := callServiceLogs(t, addr, serviceLogsRequest{Component: "cache"}); code == 0 || !strings.Contains(msg, "no component named cache") {
		t.Fatalf("an unknown component's log: %d %q", code, msg)
	}
	assertNoSecretOnDisk(t, s.vol, map[string]string{"a": dbSecret, "b": "web-secret-77d0"})
	var status bytes.Buffer
	ctlQuery(addr, ctlRequest{Op: "status"}, &status, io.Discard)
	if strings.Contains(status.String(), dbSecret) || strings.Contains(status.String(), "web-secret-77d0") {
		t.Fatal("ctl status returned a secret")
	}
}

func TestOnlyThePublicComponentIsReachableThroughTheIngress(t *testing.T) {
	_, addr, edgePub, edgePriv := testIngressSetup(t, func(s *supervisor) {
		s.rootfs = "/"
		quickService(s)
	})
	exe := openExe(t)
	webPort, dbPort := freeTCPPort(t), freeTCPPort(t)
	cfg := serviceConfig{Release: "one", EdgeKey: hex.EncodeToString(edgePub), Public: "web", Components: []componentConfig{
		{Name: "db", User: dbUser, Port: dbPort, Command: []string{exe, "__service-test", "tcp", strconv.Itoa(dbPort), "0"}},
		{Name: "web", User: webUser, Port: webPort, Command: []string{exe, "__service-test", "tcp", strconv.Itoa(webPort), "0"}},
	}}
	res := mustConfigure(t, addr, cfg)
	if res.Port != webPort || res.Ingress == nil || res.State != "healthy" {
		t.Fatalf("configure answered %+v", res)
	}
	reply := func(port int) string {
		c, _, reply, err := openIngressTunnel(t, res.Ingress.ListenPort, edgePriv, mustDecodePubKey(t, res.Ingress.PubKey), fmt.Sprintf("PORT %d owner\n", port))
		if err != nil {
			t.Fatal(err)
		}
		_ = c.Close()
		return reply
	}
	if got := reply(webPort); got != "OK" {
		t.Fatalf("the public port: %q", got)
	}
	if got := reply(dbPort); got != "ERR port not allowed" {
		t.Fatalf("the database's port: %q", got)
	}
	cfg.Release, cfg.Public = "two", ""
	if again := mustConfigure(t, addr, cfg); again.Port != 0 || again.Ingress != nil {
		t.Fatalf("an App with no public component is exposed: %+v", again)
	}
	if got := reply(webPort); got != "ERR port not allowed" {
		t.Fatalf("an App with no public component answers on %d: %q", webPort, got)
	}
}

func TestAnAppsConfigurationIsRefusedAsAWhole(t *testing.T) {
	_, addr, _ := testApp(t)
	c := func(name, user string, port int, dependsOn ...string) componentConfig {
		return componentConfig{Name: name, User: user, Port: port, Command: []string{"true"}, DependsOn: dependsOn}
	}
	bad := c("db", dbUser, 2)
	bad.StopSignal = "SIGKILL"
	for want, components := range map[string][]componentConfig{
		"two components are named web":                    {c("web", webUser, 1), c("web", dbUser, 2)},
		"both use port 1":                                 {c("web", webUser, 1), c("db", dbUser, 1)},
		"depends on itself":                               {c("web", webUser, 1, "db"), c("db", dbUser, 2, "web")},
		"depends on cache, which is not a component":      {c("web", webUser, 1, "cache")},
		`"localhost" cannot be a component's name`:        {c("localhost", webUser, 1)},
		`"../web" cannot be a component's name`:           {c("../web", webUser, 1)},
		"component db runs as root":                       {c("web", webUser, 1), c("db", "", 2)},
		"both run as user 610001":                         {c("web", webUser, 1), c("db", "610001:5", 2)},
		"no user nobody-here":                             {c("web", "nobody-here", 1)},
		`component db: unknown stop signal "SIGKILL"`:     {c("web", webUser, 1), bad},
		"component db: port 7421 is reserved":             {c("web", webUser, 1), c("db", dbUser, ingressPort)},
		"an App has at most 8 components":                 make([]componentConfig, 9),
		"component db: configure-service needs a command": {c("web", webUser, 1), {Name: "db", Port: 2}},
		"no component is named web":                       {c("db", dbUser, 1)},
	} {
		code, _, msg := callConfigureService(t, addr, "", serviceConfig{Public: "web", Components: components})
		if code != exitRefused || !strings.Contains(msg, want) {
			t.Errorf("%q: got %d %q", want, code, msg)
		}
	}
	if st := ctlStatus(t, addr).Service; st != nil {
		t.Fatalf("a refused configuration started something: %+v", st)
	}
}

func TestServeReadsEachComponentsRootAndFolders(t *testing.T) {
	all, rest, err := parseServiceComponents("/vol", []string{
		"--reprobe-every", "5s",
		"--component", "web", "--root", releaseA, "--folder", "uploads=/app/uploads",
		"--component", "db", "--root", releaseB, "--folder", "db-data=/var/lib/postgresql/data",
	})
	if err != nil || !reflect.DeepEqual(rest, []string{"--reprobe-every", "5s"}) || len(all) != 2 {
		t.Fatalf("%v %v %v", all, rest, err)
	}
	if all[1].component != "db" || all[1].root != releaseB || !reflect.DeepEqual(all[1].folders, []keptFolder{{name: "db-data", path: "/var/lib/postgresql/data"}}) {
		t.Fatalf("db: %+v", all[1])
	}
	legacy, _, err := parseServiceComponents("/vol", []string{"--root", "rootfs", "--folder", "uploads=/app/uploads"})
	if err != nil || len(legacy) != 1 || legacy[0].component != "web" || legacy[0].root != "rootfs" || len(legacy[0].folders) != 1 {
		t.Fatalf("a service from before components: %+v %v", legacy, err)
	}
	if none, _, err := parseServiceComponents("/vol", []string{"--probe", "10.0.0.1:1"}); err != nil || none != nil {
		t.Fatalf("a sandbox: %v %v", none, err)
	}
	for _, bad := range [][]string{
		{"--component", "web"},
		{"--component", "--root", releaseA},
		{"--component", "web", "--root", releaseA, "--probe", "x"},
		{"--root", releaseA, "--component", "web", "--root", releaseB},
		{"--component", "web", "--root", releaseA, "--component", "db", "--root", releaseA},
		{"--component", "web", "--root", releaseA, "--component", "web", "--root", releaseB},
		{"--component", "web", "--root", releaseA, "--folder", "d=/a", "--component", "db", "--root", releaseB, "--folder", "d=/b"},
	} {
		if _, _, err := parseServiceComponents("/vol", bad); err == nil {
			t.Errorf("%v was accepted", bad)
		}
	}
}

func TestUnpackingOneComponentKeepsTheOthersRoots(t *testing.T) {
	vol := t.TempDir()
	if err := testVolume(t, vol, "--root", releaseA).populate(image(t, map[string]string{"main": "db"})); err != nil {
		t.Fatal(err)
	}
	web := testVolume(t, vol, "--root", releaseC, "--previous-root", releaseB, "--keep-root", releaseA)
	if err := web.populate(image(t, map[string]string{"main": "web"})); err != nil {
		t.Fatal(err)
	}
	if got := web.roots(); !reflect.DeepEqual(got, []string{releaseA, releaseC}) {
		t.Fatalf("roots: %v", got)
	}
}

func TestEveryComponentIsNamedInHosts(t *testing.T) {
	got := string(componentHosts([]byte("127.0.0.1\tlocalhost\n10.0.0.7\tsvc-run\n\n"), []*serviceVolume{{component: "web"}, {component: "db"}}))
	if want := "127.0.0.1\tlocalhost\n10.0.0.7\tsvc-run\n127.0.0.1\tweb\n127.0.0.1\tdb\n"; got != want {
		t.Fatalf("hosts = %q", got)
	}
}

func TestTheFoldersAnImageHasInRunAreMadeAgain(t *testing.T) {
	root, fresh := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "run/postgresql/inner"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(root, "run/postgresql"), 0o2775); err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(root, "run/left.pid"), "7", 0o644)
	if err := unix.Chmod(filepath.Join(root, "run/postgresql"), 0o2775); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(fresh, "run"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := makeRunDirs(fresh, runDirs(root)); err != nil {
		t.Fatal(err)
	}
	if st := lstat(t, filepath.Join(fresh, "run/postgresql")); st.Mode&0o7777 != 0o2775 {
		t.Fatalf("mode %o", st.Mode&0o7777)
	}
	if _, err := os.Stat(filepath.Join(fresh, "run/postgresql/inner")); err != nil {
		t.Fatal(err)
	}
	if got := contents(t, filepath.Join(fresh, "run/left.pid")); got != "(none)" {
		t.Fatalf("a file left in /run came back: %q", got)
	}
}

func TestAUserIsLookedUpInItsOwnRoot(t *testing.T) {
	root := t.TempDir()
	writeFile(t, filepath.Join(root, "etc/passwd"), "root:x:0:0:root:/root:/bin/sh\nnode:x:1000:1001::/home/node:/bin/sh\nbroken\n", 0o644)
	writeFile(t, filepath.Join(root, "etc/group"), "root:x:0:\nstaff:x:50:\n", 0o644)
	for spec, want := range map[string]processUser{
		"":           {0, 0, "/root"},
		"root":       {0, 0, "/root"},
		"0":          {0, 0, "/root"},
		"node":       {1000, 1001, "/home/node"},
		"1000":       {1000, 1001, "/home/node"},
		"node:staff": {1000, 50, "/home/node"},
		"1000:7":     {1000, 7, "/home/node"},
		"4242":       {4242, 0, "/tmp"},
		"4242:4242":  {4242, 4242, "/tmp"},
	} {
		if got, err := resolveUser(root, spec); err != nil || got != want {
			t.Errorf("%q = %+v %v, want %+v", spec, got, err, want)
		}
	}
	for _, spec := range []string{"nobody", "node:nobody", "-1", "4294967295"} {
		if got, err := resolveUser(root, spec); err == nil {
			t.Errorf("%q was accepted as %+v", spec, got)
		}
	}
	outside := filepath.Join(t.TempDir(), "passwd")
	writeFile(t, outside, "evil:x:0:0::/:/bin/sh\n", 0o644)
	if err := os.Remove(filepath.Join(root, "etc/passwd")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(root, "etc/passwd")); err != nil {
		t.Fatal(err)
	}
	if got, err := resolveUser(root, "evil"); err == nil {
		t.Fatalf("a passwd outside the root was read: %+v", got)
	}
}

func TestAnEarlierLogGoesToTheOneComponentOfACarriedOverService(t *testing.T) {
	s, addr, run := testApp(t)
	writeFile(t, filepath.Join(s.service.logDir, fmt.Sprintf("%020d.log", 100)), "written before components\n", 0o600)
	if _, logs, msg := callServiceLogs(t, addr, serviceLogsRequest{}); logs == nil || logs.Data != "written before components\n" {
		t.Fatalf("before the App is started: %+v %s", logs, msg)
	}
	port := freeTCPPort(t)
	mustConfigure(t, addr, serviceConfig{Public: "web", Components: []componentConfig{{Name: "web", Port: port, Command: run("tcp", port, 0)}}})
	waitFor(t, "the new line", func() bool {
		_, logs, _ := callServiceLogs(t, addr, serviceLogsRequest{})
		return logs.StartOffset == 100 && logs.Data == fmt.Sprintf("written before components\ntcp-listening port=%d\n", port)
	})
}

func TestPostgresIsHealthyOnceItAuthenticates(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	asked := make(chan []byte, 2)
	go func() {
		for _, answer := range []string{"E\x00\x00\x00\x40", "R\x00\x00\x00\x17"} {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			buf := make([]byte, 256)
			n, _ := c.Read(buf)
			asked <- buf[:n]
			_, _ = io.WriteString(c, answer)
			_ = c.Close()
		}
	}()
	if ok, detail := probePostgres(t.Context(), ln.Addr().String(), time.Second); ok || detail != "postgres does not take connections yet" {
		t.Fatalf("a server that is starting: %v %s", ok, detail)
	}
	if ok, detail := probePostgres(t.Context(), ln.Addr().String(), time.Second); !ok {
		t.Fatalf("a server that asks for a password: %s", detail)
	}
	if got, want := string(<-asked), "\x00\x00\x00\x1f\x00\x03\x00\x00user\x00app\x00database\x00app\x00\x00"; got != want {
		t.Fatalf("startup packet %q, want %q", got, want)
	}
}

// componentRoot makes a root filesystem that holds the test binary and what it is linked with.
func componentRoot(t *testing.T, dir string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{exe: "/app"}
	linked, _ := exec.Command("ldd", exe).Output()
	for _, m := range regexp.MustCompile(`(/\S+) \(0x`).FindAllStringSubmatch(string(linked), -1) {
		files[m[1]] = m[1]
	}
	for from, to := range files {
		b, err := os.ReadFile(from)
		if err != nil {
			t.Fatal(err)
		}
		writeFile(t, filepath.Join(dir, to), string(b), 0o755)
	}
	for _, sub := range []string{"proc", "dev", "tmp", "etc", "run"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestAComponentCannotReachAnothersFilesProcessOrEnvironment(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("needs root: each component has a root filesystem and a user of its own")
	}
	s, addr := testSupervisor(t, quickService)
	// The way to the volume is a private temporary folder; only root goes through it, before it enters a root.
	web := testVolume(t, s.vol, "--root", releaseA, "--folder", "uploads=/uploads")
	db := testVolume(t, s.vol, "--root", releaseB, "--folder", "db-data=/data")
	web.component, db.component = "web", "db"
	s.volumes = []*serviceVolume{web, db}
	for _, v := range s.volumes {
		componentRoot(t, v.rootfs())
		if err := unix.Mount("proc", filepath.Join(v.rootfs(), "proc"), "proc", 0, ""); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = unix.Unmount(filepath.Join(v.rootfs(), "proc"), unix.MNT_DETACH) })
		writeFile(t, filepath.Join(v.data(v.folders[0]), "inner/file"), "kept", 0o600)
	}
	webPort, dbPort := freeTCPPort(t), freeTCPPort(t)
	configure := func(pid int) {
		mustConfigure(t, addr, serviceConfig{Public: "web", Components: []componentConfig{
			{Name: "web", User: webUser, Port: webPort, Command: []string{"/app", "__service-test", "spy", strconv.Itoa(webPort), strconv.Itoa(pid), db.data(db.folders[0])}},
			{Name: "db", User: dbUser, Port: dbPort, Command: []string{"/app", "__service-test", "tcp", strconv.Itoa(dbPort), "0"}, Secrets: map[string]string{"DB_PASSWORD": "db-secret-4f9a1c"}},
		}})
	}
	configure(1)
	st := waitHealthy(t, addr)
	// The same command once more by hand, as web, now that db's process id is known.
	pid := component(st, "db").Pid
	spy := exec.Command("/proc/self/exe", execHelperArg, web.rootfs(), "/", webUser, "--", "/app", "__service-test", "spy", "none", strconv.Itoa(pid), db.data(db.folders[0]))
	spy.Env = []string{"PATH=/"}
	got, _ := spy.Output()
	want := "environment: refused\nroot: refused\nfiles: refused\nsignal: refused\nchroot: refused\nroot user: refused\nuid 610001 gid 610001\nSPY_DONE\n"
	if !strings.HasPrefix(string(got), want) {
		t.Fatalf("web on db's process:\n%s\nwant\n%s", got, want)
	}
	for _, v := range s.volumes {
		c := map[string]uint32{"web": 610001, "db": 610002}[v.component]
		for _, path := range []string{"", "inner", "inner/file"} {
			if st := lstat(t, filepath.Join(v.data(v.folders[0]), path)); st.Uid != c || st.Gid != c {
				t.Fatalf("%s/%s belongs to %d:%d, not to %s", v.folders[0].name, path, st.Uid, st.Gid, v.component)
			}
		}
	}
	// A component that still runs as the same user is not walked again: what the App did inside stays.
	odd := filepath.Join(db.data(db.folders[0]), "inner/file")
	if err := os.Lchown(odd, 7, 7); err != nil {
		t.Fatal(err)
	}
	configure(1)
	waitHealthy(t, addr)
	if st := lstat(t, odd); st.Uid != 7 {
		t.Fatalf("a restart changed the owner of a file: %d", st.Uid)
	}
}
