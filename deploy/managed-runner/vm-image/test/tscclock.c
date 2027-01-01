/* tscclock MARK MS: every MS milliseconds print "MARK TSC NANOSECONDS", the time of day and the CPU's counter at that moment.
 * KVM gives a guest the host's counter plus a fixed offset, so a line of the guest's and two of the host's tell how far
 * apart their clocks are, however late a line is read. Built static by test-init.py, run on the host and in the guest. */
#include <stdio.h>
#include <stdlib.h>
#include <time.h>
#include <x86intrin.h>

int main(int argc, char **argv)
{
	if (argc != 3) {
		fprintf(stderr, "usage: tscclock MARK MS\n");
		return 64;
	}
	long ms = atol(argv[2]);
	struct timespec pause = {ms / 1000, ms % 1000 * 1000000}, now;

	setvbuf(stdout, NULL, _IOLBF, 0);
	for (;;) {
		unsigned long long before, after;
		unsigned cpu;

		do { /* again if something came in between: 50,000 cycles are some 20 microseconds */
			before = __rdtscp(&cpu);
			clock_gettime(CLOCK_REALTIME, &now);
			after = __rdtscp(&cpu);
		} while (after - before > 50000);
		printf("%s %llu %lld%09ld\n", argv[1], before + (after - before) / 2, (long long)now.tv_sec, now.tv_nsec);
		nanosleep(&pause, NULL);
	}
}
