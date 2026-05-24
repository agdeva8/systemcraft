"""
term_service.py — In-container WebSocket PTY bridge.

Listens on 127.0.0.1:8765 (reachable via 6PN from the backend on Fly.io,
or via Docker network on local dev).

Protocol:
  1. Client connects and sends JSON: {"cmd": ["psql", "-U", "postgres", ...]}
  2. Service spawns the command in a PTY
  3. All subsequent frames are raw bytes (stdin ↔ stdout/stderr)
  4. Client disconnect → PTY killed

Run directly: python3 term_service.py
Supervisor: see programs/term_service.conf
"""

import asyncio
import fcntl
import json
import os
import pty
import signal
import struct
import termios
import websockets
import websockets.asyncio.server as ws_server


DEFAULT_CMD = ["/bin/sh"]


async def _pty_session(ws):
    # Read init message with command
    try:
        init_raw = await asyncio.wait_for(ws.recv(), timeout=5)
        init = json.loads(init_raw)
        cmd = init.get("cmd", DEFAULT_CMD)
        cols = int(init.get("cols", 80))
        rows = int(init.get("rows", 24))
    except Exception:
        await ws.close()
        return

    # Spawn process in a PTY
    master_fd, slave_fd = pty.openpty()

    # Set terminal size
    fcntl.ioctl(slave_fd, termios.TIOCSWINSZ,
                struct.pack("HHHH", rows, cols, 0, 0))

    pid = os.fork()
    if pid == 0:
        # Child: set up slave as controlling terminal, exec cmd
        os.setsid()
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        for fd in (0, 1, 2):
            os.dup2(slave_fd, fd)
        os.close(master_fd)
        os.close(slave_fd)
        os.execvp(cmd[0], cmd)
        os._exit(1)

    os.close(slave_fd)
    loop = asyncio.get_event_loop()

    async def read_pty():
        while True:
            try:
                data = await loop.run_in_executor(None, os.read, master_fd, 4096)
                if not data:
                    break
                await ws.send(data)
            except OSError:
                break

    async def write_pty():
        async for msg in ws:
            try:
                data = msg if isinstance(msg, bytes) else msg.encode()
                os.write(master_fd, data)
            except OSError:
                break

    reader = asyncio.create_task(read_pty())
    writer = asyncio.create_task(write_pty())

    try:
        await asyncio.wait([reader, writer], return_when=asyncio.FIRST_COMPLETED)
    finally:
        for t in (reader, writer):
            t.cancel()
        try:
            os.kill(pid, signal.SIGTERM)
            os.waitpid(pid, 0)
        except OSError:
            pass
        try:
            os.close(master_fd)
        except OSError:
            pass


async def main():
    async with ws_server.serve(_pty_session, "0.0.0.0", 8765):
        await asyncio.get_running_loop().create_future()  # run forever


if __name__ == "__main__":
    asyncio.run(main())
