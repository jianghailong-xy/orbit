package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// On Windows the cache-root plugin grants the session's uploads directory to the sandbox's write SID
// through dsh's own AclWriteGrant, once per SID, standing, and leaves the command line as dsh built it.
// The shared cache root and Drive folders are not granted: they stay read-only inside the sandbox and the
// plugin says so once. Read-only mode grants nothing. Run against a stand-in for dsh's ACL module, on Node.
func TestDshSandboxPluginGrantsUploadsToTheWindowsSandbox(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("the plugin runs on Node.js")
	}
	dir := t.TempDir()
	log := filepath.Join(dir, "acl.jsonl")
	acl := filepath.Join(dir, "acl.mjs")
	if err := os.WriteFile(acl, []byte(`import { appendFileSync } from 'node:fs';
const note = (call) => appendFileSync(`+"`"+`${process.env.ACL_LOG}`+"`"+`, JSON.stringify(call) + '\n');
export class AclWriteGrant {
  static create(sid) { note({ create: sid }); return new AclWriteGrant(); }
  add(path, standing) { note({ add: path, standing }); }
  dispose() { note({ dispose: true }); }
}
`), 0o600); err != nil {
		t.Fatal(err)
	}
	plugin := filepath.Join(dir, "plugin.mjs")
	if err := os.WriteFile(plugin, []byte(dshSandboxCacheRootPlugin), 0o600); err != nil {
		t.Fatal(err)
	}
	config, _ := json.Marshal(map[string]interface{}{
		"root": `C:\orbit\caches`, "extra": []string{`C:\orbit\uploads\s1`, `C:\Users\u\Drive`},
		"windowsGrant": []string{`C:\orbit\uploads\s1`}, "windowsAcl": dshFileURL(acl),
	})
	script := `
const plugin = await import(process.argv[1]);
const head = ['node', 'runner.js', '--workspace', 'C:\\w', '--temp', 'C:\\t', '--mode', 'workspace-write', '--write-sid', 'S-1-4-7-9', '--temp-write-sid', 'S-1-4-3-4-1'];
const ctx = { sandbox: { confine: async (argv, policy) => ({ argv: [...head, '--', ...argv] }) } };
const warnings = [];
console.warn = (line) => warnings.push(line);
plugin.apply(ctx, JSON.parse(process.argv[2]));
const results = [];
for (const mode of ['workspace-write', 'workspace-write', 'read-only']) {
  results.push((await ctx.sandbox.confine(['cmd', '/c', 'echo'], { mode })).argv);
}
console.log(JSON.stringify({ results, warnings, head }));
`
	cmd := exec.Command(node, "--input-type=module", "-e", script, dshFileURL(plugin), string(config))
	cmd.Env = append(os.Environ(), "ACL_LOG="+log)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node: %v\n%s", err, out)
	}
	var got struct {
		Results  [][]string
		Warnings []string
		Head     []string
	}
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	want := strings.Join(append(append([]string{}, got.Head...), "--", "cmd", "/c", "echo"), " ")
	for i, argv := range got.Results {
		if strings.Join(argv, " ") != want {
			t.Fatalf("call %d argv = %q, want dsh's own %q", i, argv, want)
		}
	}
	calls, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	wantCalls := `{"create":"S-1-4-7-9"}` + "\n" + `{"add":"C:\\orbit\\uploads\\s1","standing":true}` + "\n" + `{"dispose":true}` + "\n"
	if string(calls) != wantCalls {
		t.Fatalf("ACL calls:\n%s\nwant once, for the uploads directory alone:\n%s", calls, wantCalls)
	}
	if len(got.Warnings) != 1 || !strings.Contains(got.Warnings[0], `C:\orbit\caches`) || !strings.Contains(got.Warnings[0], `C:\Users\u\Drive`) ||
		strings.Contains(got.Warnings[0], `uploads`) || !strings.Contains(got.Warnings[0], "read-only") {
		t.Fatalf("warnings = %q, want one naming the cache root and Drive as read-only", got.Warnings)
	}
}

// The plugin's config carries the Windows grant only on Windows: the uploads directory and the file URL of
// dsh's ACL module in this install.
func TestDshSandboxPluginConfigOnWindows(t *testing.T) {
	uploads := t.TempDir()
	for _, goos := range []string{"linux", "darwin", "windows"} {
		previous := dshSandboxGOOS
		dshSandboxGOOS = goos
		patch, err := dshAgentOverlayPatch(t.TempDir(), DshAgentOverlay{Uploads: uploads})
		dshSandboxGOOS = previous
		if err != nil {
			t.Fatal(err)
		}
		var rows []map[string]interface{}
		if err := json.Unmarshal(patch, &rows); err != nil {
			t.Fatal(err)
		}
		var config map[string]interface{}
		for _, row := range rows {
			list, _ := row["insert"].([]interface{})
			for _, raw := range list {
				if insert, _ := raw.(map[string]interface{}); insert["id"] == "orbit-sandbox-cache-root" {
					config, _ = insert["config"].(map[string]interface{})
				}
			}
		}
		grant, _ := config["windowsGrant"].([]interface{})
		module, _ := config["windowsAcl"].(string)
		if goos != "windows" {
			if config["windowsGrant"] != nil || config["windowsAcl"] != nil {
				t.Fatalf("%s carries a Windows grant: %+v", goos, config)
			}
			continue
		}
		wantModule := dshFileURL(filepath.Join(dshVersionDir(), "node_modules", "@deepseek-ai", "dsh-sandbox-windows-acl", "lib", "index.js"))
		if len(grant) != 1 || grant[0] != uploads || module != wantModule || !strings.HasPrefix(module, "file:///") {
			t.Fatalf("windows config = %+v, want windowsGrant [%s] and windowsAcl %s", config, uploads, wantModule)
		}
	}
	if got := dshFileURL(`C:\Users\u\.orbit\engines\x.js`); filepath.Separator == '\\' && got != "file:///C:/Users/u/.orbit/engines/x.js" {
		t.Fatalf("dshFileURL = %s", got)
	}
}
