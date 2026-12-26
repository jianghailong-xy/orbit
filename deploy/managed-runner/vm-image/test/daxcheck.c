/* daxcheck: statx(2) a file and say whether the kernel maps it with DAX (STATX_ATTR_DAX).
 * Exit 0 when the flag is set, 1 when it is not or the file cannot be statx'ed.
 * Built static by test-boot.sh, run in the guest against a file on the erofs root. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

#ifndef STATX_ATTR_DAX
#define STATX_ATTR_DAX 0x00200000
#endif

int main(int argc, char **argv)
{
	struct statx st;

	if (argc != 2) {
		fprintf(stderr, "usage: daxcheck FILE\n");
		return 64;
	}
	if (statx(AT_FDCWD, argv[1], 0, STATX_ALL, &st) != 0) {
		perror("statx");
		return 1;
	}
	printf("DAXCHECK file=%s attributes=0x%llx dax=%s\n", argv[1],
	       (unsigned long long)st.stx_attributes,
	       (st.stx_attributes & STATX_ATTR_DAX) ? "yes" : "no");
	return (st.stx_attributes & STATX_ATTR_DAX) ? 0 : 1;
}
