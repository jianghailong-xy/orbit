#!/bin/sh
# Sandbox landing step drill (long): reads the mounted tree for 90 s, past the sandbox sweep's minute, then calls a command the image lacks.
i=0; while [ $i -lt 9 ]; do test -f package.json || { echo "tree lost after $((i*10)) s"; exit 2; }; ls >/dev/null; sleep 10; i=$((i+1)); done
echo "tree still readable after 90 s; calling a command the image lacks"; orbit-drill-no-such-tool --version
