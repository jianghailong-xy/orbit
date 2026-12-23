package main

import "testing"

func TestFailedOnAHeldFile(t *testing.T) {
	const (
		cleanup = "    testing.go:1619: TempDir RemoveAll cleanup: unlinkat C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\TestX1\\001\\secret-grants: The directory is not empty.\n"
		run     = "=== RUN   TestX\n[orbit-runner 2026-12-23T09:26:09.252Z] secret grants: grant g removed from this runner\n"
		end     = "--- FAIL: TestX (0.22s)\n"
	)
	for name, c := range map[string]struct {
		output string
		want   bool
	}{
		"only the temporary directory's removal failed": {run + cleanup + end, true},
		"git could not write a file":                    {run + "    x_test.go:9: error: unable to write file .git/objects/ab: Permission denied\n" + end, true},
		"a check failed too":                            {run + "    x_test.go:9: got 1, want 2\n" + cleanup + end, false},
		"a check failed":                                {run + "    x_test.go:9: got 1, want 2\n" + end, false},
		"the removal failed for another reason":         {run + "    testing.go:1619: TempDir RemoveAll cleanup: unlinkat C:\\x: Access is denied.\n" + end, false},
		"it panicked":                                   {run + cleanup + "panic: boom\n" + end, false},
		"it said nothing":                               {run + end, false},
	} {
		if got := failedOnAHeldFile(c.output); got != c.want {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
	}
}
