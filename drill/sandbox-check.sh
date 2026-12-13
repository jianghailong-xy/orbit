#!/bin/sh
# Sandbox landing step drill (pass): the project's landing policy runs this in an Orbit sandbox.
echo "uname: $(uname -a)"; echo "whoami: $(id -un)"; echo "files at the root: $(ls | wc -l)"; test -f package.json && echo "drill check passed"
