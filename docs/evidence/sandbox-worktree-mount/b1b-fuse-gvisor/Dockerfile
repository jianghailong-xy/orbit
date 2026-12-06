# Lab-only image for spike B1b: the run Pod's orbit-sandbox-init plus the spike's daemon and probe, on busybox
# so the spike can use a shell through pods/exec (v1's orbit-sandbox-base has only /.orbit/init).
FROM busybox:1.37
COPY bin/init /.orbit/init
COPY bin/b1bfs bin/b1bprobe /.orbit/b1b/
