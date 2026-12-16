#!/usr/bin/env python3
"""Print the header of every Intel microcode update in the given files.

Header layout (Intel SDM vol. 3A, 10.11.1): header version, update revision, date (0xMMDDYYYY in BCD),
processor signature, checksum, loader revision, processor flags, data size, total size, 12 reserved bytes.
An extended signature table follows the data when total size > data size + 48.
"""
import struct
import sys


def updates(blob):
    off = 0
    while off + 48 <= len(blob):
        hv, rev, date, sig, _ck, _ldr, pf, dsize, tsize = struct.unpack_from("<9I", blob, off)
        if hv != 1:
            break
        dsize = dsize or 2000
        tsize = tsize or 2048
        sigs = [(sig, pf)]
        ext = off + 48 + dsize
        if tsize > dsize + 48:
            count = struct.unpack_from("<I", blob, ext)[0]
            for i in range(count):
                esig, epf, _ = struct.unpack_from("<3I", blob, ext + 20 + 12 * i)
                sigs.append((esig, epf))
        yield rev, date, sigs
        off += tsize


for path in sys.argv[1:]:
    with open(path, "rb") as f:
        blob = f.read()
    for rev, date, sigs in updates(blob):
        d = f"{date:08x}"
        print(f"{path}: revision 0x{rev:x}, date {d[4:]}-{d[0:2]}-{d[2:4]}, "
              + ", ".join(f"signature 0x{s:x} platforms 0x{p:x}" for s, p in sigs))
