#!/bin/sh
# Sandbox landing step drill (missing): the project's landing policy runs this in an Orbit sandbox.
echo "calling a command the image lacks"; orbit-drill-no-such-tool --version
