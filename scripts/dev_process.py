#!/usr/bin/env python3
"""Run a development command in a PTY with single-key restart controls."""

import errno
import fcntl
import os
import pty
import select
import signal
import sys
import termios
import time
import tty


class StopRequested(Exception):
    def __init__(self, signum):
        self.signum = signum


def write_all(fd, data):
    while data:
        data = data[os.write(fd, data):]


def stop_group(pid):
    """Stop descendants too, including when the command's leader already exited."""
    for signum, timeout in ((signal.SIGINT, 3), (signal.SIGTERM, 2), (signal.SIGKILL, 0)):
        try:
            os.killpg(pid, signum)
        except ProcessLookupError:
            break
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                os.waitpid(pid, os.WNOHANG)
            except ChildProcessError:
                pass
            try:
                os.killpg(pid, 0)
            except ProcessLookupError:
                return
            time.sleep(0.05)
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass


def run_command(command):
    stdin = sys.stdin.fileno()
    stdout = sys.stdout.fileno()
    original_terminal = termios.tcgetattr(stdin)
    pid, terminal = pty.fork()
    if pid == 0:
        try:
            os.execvp(command[0], command)
        except OSError as error:
            print(f"Не удалось запустить {command[0]}: {error.strerror}", file=sys.stderr)
            os._exit(127)

    def resize(_signum=None, _frame=None):
        size = fcntl.ioctl(stdin, termios.TIOCGWINSZ, bytes(8))
        fcntl.ioctl(terminal, termios.TIOCSWINSZ, size)

    def request_stop(signum, _frame):
        raise StopRequested(signum)

    handlers = {}
    pending = b""
    try:
        for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP, signal.SIGWINCH):
            handlers[signum] = signal.signal(
                signum, resize if signum == signal.SIGWINCH else request_stop
            )
        resize()
        tty.setraw(stdin)
        while True:
            ready, _, _ = select.select([stdin, terminal], [], [])
            if terminal in ready:
                try:
                    output = os.read(terminal, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    output = b""
                if not output:
                    _, status = os.waitpid(pid, 0)
                    return False, os.waitstatus_to_exitcode(status)
                write_all(stdout, output)
            if stdin in ready:
                data = os.read(stdin, 1024)
                if not data or b"\x03" in data:
                    return False, 130
                # The Russian key may arrive split across two reads.
                data = pending + data
                pending = b""
                if b"r" in data or "к".encode() in data:
                    return True, 0
                if data.endswith(b"\xd0"):
                    data, pending = data[:-1], data[-1:]
                if data:
                    write_all(terminal, data)
    except StopRequested as stopped:
        if stopped.signum in (signal.SIGHUP, signal.SIGTERM):
            raise SystemExit(128 + stopped.signum) from None
        return False, 130
    finally:
        # Keep stop handlers from interrupting cleanup and leaving children alive.
        for signum in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(signum, signal.SIG_IGN)
        try:
            try:
                termios.tcsetattr(stdin, termios.TCSADRAIN, original_terminal)
            finally:
                stop_group(pid)
        finally:
            os.close(terminal)
            for signum, handler in handlers.items():
                signal.signal(signum, handler)


def main():
    command = sys.argv[1:]
    if not command or not sys.stdin.isatty() or not sys.stdout.isatty():
        print("Использование в терминале: dev_process.py <команда> [аргументы…]", file=sys.stderr)
        return 2
    while True:
        print("r/к — перезапуск · Ctrl+C — shell", flush=True)
        restart, code = run_command(command)
        if not restart:
            print(f"\nПроцесс завершён (код {code}). r/к + Enter — запустить снова.", flush=True)
            return code if code >= 0 else 128 - code
        print("\nПерезапуск…", flush=True)


if __name__ == "__main__":
    sys.exit(main())
