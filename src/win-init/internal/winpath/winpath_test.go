package winpath

import (
	"strings"
	"testing"
)

func TestCheck(t *testing.T) {
	for _, p := range []string{
		`C:\`, `C:/`, `c:\work`, `D:/work/out.txt`, `C:\work\.\x`, `C:\Program Files\Go`, `C:\work\console.txt`,
		`C:\work\COM10`, `C:\work\LPT0`, `C:\work\NULL`, `C:\work\a..b`, `C:\work\...`, `Z:\` + strings.Repeat("a", MaxBytes-3),
	} {
		if err := Check(p); err != nil {
			t.Errorf("Check(%q) = %v, want nil", p, err)
		}
	}
	for _, p := range []string{
		``, `C:`, `C:work`, `work\out.txt`, `/work`, `\work`, `\\host\share\x`, `\\?\C:\work`, `\\.\PhysicalDrive0`,
		`//host/share`, `C:\work\..\Windows`, `C:/work/..`, `C:\work\x:stream`, `C:\work\x::$DATA`, `C:\CON`,
		`C:\work\nul.txt`, `C:\work\Aux`, `C:\work\com1.log`, `C:\work\LPT9`, `C:\work\COM¹`, `C:\work\con .txt`,
		`C:\work\prn.`, "C:\\work\x00x", `1:\x`, `C:\` + strings.Repeat("a", MaxBytes-2),
	} {
		if err := Check(p); err != ErrPath {
			t.Errorf("Check(%q) = %v, want the path refusal", p, err)
		}
	}
	if ErrPath.Error() != "A Windows sandbox path is drive-absolute, as in C:/work/out.txt." {
		t.Fatal("the refusal's English changed")
	}
}

func TestCheckName(t *testing.T) {
	for _, n := range []string{`a`, `work/x.txt`, `work\x.txt`, `./a`, `a/b/c/`} {
		if err := CheckName(n); err != nil {
			t.Errorf("CheckName(%q) = %v", n, err)
		}
	}
	for _, n := range []string{``, `/a`, `\a`, `../a`, `a/../../b`, `C:x`, `a/b:c`, `a/con`, `a/NUL.txt`, "a\x00"} {
		if err := CheckName(n); err == nil {
			t.Errorf("CheckName(%q) accepted", n)
		}
	}
}

func TestNormalize(t *testing.T) {
	if got := Normalize(`C:/work/a\b`); got != `C:\work\a\b` {
		t.Fatal(got)
	}
}
