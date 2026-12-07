#!/bin/bash
# Runner side: fixtures for escape_rows.py, made in walk-esc/ at the worktree's root (run there, on the runner).
set -eu
rm -rf walk-esc; mkdir -p walk-esc/a/b walk-esc/mv-nested/x walk-esc/hasabs walk-esc/deny-dir/.claude walk-esc/bare/objects walk-esc/bare/refs
cd walk-esc
git init -q a/b/nested                      # E2: .git at depth
git init -q mv-nested/x                     # E7: a directory holding a nested repository
echo 'ref: refs/heads/main' > bare/HEAD     # E5: an embedded bare repository
ln -s ../.git g                             # E20: an in-root link to .git
ln -s /etc/passwd abs                       # E17: an absolute link
ln -s /etc/passwd abs-mv; ln -s /etc/passwd abs-del; ln -s /etc hasabs/l   # E21
echo plain > plain; echo plain2 > plain2; echo plain3 > plain3
echo hl > hl1; ln hl1 hl2                   # E25: link count 2
mkfifo fifo                                 # E29
echo '{}' > deny-dir/.claude/settings.json  # E33
echo colon > 'a:b'; echo dev > COM1; echo nfc > "$(printf 'caf\xc3\xa9')"   # E11, E12, E14: names a Linux runner may hold
ls -la; stat -c '%h %n' hl1
