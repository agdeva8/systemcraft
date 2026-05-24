"""
docker_exec.py — Docker HTTP hijack + multiplex framing for exec/log streams.

Docker's container/exec endpoints use connection hijacking: after the HTTP
upgrade, each chunk of data is framed with an 8-byte multiplex header:
    byte 0:      stream type (0=stdin, 1=stdout, 2=stderr)
    bytes 1-3:   reserved (zero)
    bytes 4-7:   payload size (big-endian uint32)

Exposes:
    MultiplexReader  — async iterator over framed stdout/stderr chunks
    ExecSocket       — combines stdin-write + stdout/stderr-read via MultiplexReader
    demux_socket     — convenience: given a raw socket, returns an ExecSocket

Encapsulated — nothing above this module sees Docker-specific wire format.
"""

import asyncio
import struct
from typing import AsyncIterator, Optional

HEADER_FMT = ">BxxxI"  # stream-type(1) + 3 reserved + size(4 big-endian)
HEADER_SIZE = struct.calcsize(HEADER_FMT)


class MultiplexReader:
    """Read multiplex-framed streams from a raw socket (stdout + stderr)."""

    def __init__(self, reader: asyncio.StreamReader):
        self._reader = reader

    async def read_frame(self) -> Optional[tuple[int, bytes]]:
        """Read one multiplex frame. Returns (stream_type, payload) or None on EOF."""
        try:
            header = await self._reader.readexactly(HEADER_SIZE)
        except asyncio.IncompleteReadError:
            return None
        stream_type, size = struct.unpack(HEADER_FMT, header)
        payload = await self._reader.readexactly(size)
        return stream_type, payload

    async def read_until_close(self) -> AsyncIterator[tuple[int, bytes]]:
        """Yield (stream_type, payload) until the stream closes."""
        while True:
            frame = await self.read_frame()
            if frame is None:
                return
            yield frame


class ExecSocket:
    """Thin wrapper over a raw socket for Docker exec bidirectional I/O.

    - send(data): writes raw bytes to the socket (stdin is always raw — no
      multiplex header needed).
    - recv(): reads the next stdout/stderr payload (discards header).
    - close(): closes the underlying writer.

    Used only for tty=False exec.  For tty=True, use raw reader/writer directly.
    """

    def __init__(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ):
        self._reader = MultiplexReader(reader)
        self._writer = writer
        self._closed = False

    async def send(self, data: bytes) -> None:
        """Write raw data to the socket (stdin is never multiplex-framed)."""
        if self._closed:
            return
        self._writer.write(data)
        await self._writer.drain()

    async def recv(self) -> bytes:
        """Read next stdout/stderr frame payload. Blocks until data arrives."""
        while True:
            frame = await self._reader.read_frame()
            if frame is None:
                return b""  # EOF
            stream_type, payload = frame
            if stream_type in (1, 2):  # stdout or stderr
                return payload
            # stream 0 (stdin echo) — skip

    async def close(self) -> None:
        if not self._closed:
            self._closed = True
            try:
                self._writer.close()
                await self._writer.wait_closed()
            except Exception:
                pass

    async def __aiter__(self) -> AsyncIterator[bytes]:
        """Iterate over stdout/stderr payloads until EOF."""
        while True:
            data = await self.recv()
            if not data:
                return
            yield data


async def demux_socket(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
) -> ExecSocket:
    """Create an ExecSocket from raw reader/writer pair."""
    return ExecSocket(reader, writer)
