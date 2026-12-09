#!/bin/sh
# The baker and PID 1 must use identical virtual hardware and disk paths.
exec /opt/android-sdk/emulator/emulator @orbit -accel on -port 5554 -grpc 8554 -grpc-use-jwt \
  -gpu swiftshader_indirect -no-window -no-audio -no-boot-anim -no-metrics \
  -no-snapshot-save -feature -Vulkan -feature -WiFiPacketStream -feature -ModemSimulator "$@"
