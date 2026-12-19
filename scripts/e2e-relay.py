#!/usr/bin/env python3
"""Logging TCP relay in front of a private OpenCode server.

The TUI connects to this port instead of the server, and every HTTP request line it sends
is appended to a log file. It exists because the server does not log successful plugin RPC
responses, so the TUI half's `info` / `presence` / `claim` calls would otherwise be
invisible. Bytes are forwarded untouched, so the server's event stream keeps working.

usage: e2e-relay.py <listen port> <server port> <log file>
"""
import re
import socket
import sys
import threading
import time

listen_port = int(sys.argv[1])
target_port = int(sys.argv[2])
log_path = sys.argv[3]

lock = threading.Lock()
request_line = re.compile(rb"^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS) (\S+) HTTP/")


def log(message):
    with lock:
        with open(log_path, "a") as handle:
            handle.write(f"{time.strftime('%H:%M:%S')} {message}\n")


def pump(source, sink, tag):
    buffered = b""
    try:
        while True:
            data = source.recv(65536)
            if not data:
                break
            sink.sendall(data)
            if tag != "request":
                continue
            buffered += data
            while b"\r\n" in buffered:
                line, buffered = buffered.split(b"\r\n", 1)
                match = request_line.match(line)
                if match:
                    log(f"{match.group(1).decode()} {match.group(2).decode()}")
                if line == b"":
                    # End of headers: never parse a request body as request lines.
                    buffered = b""
            if len(buffered) > 1_000_000:
                buffered = b""
    except OSError:
        pass
    finally:
        try:
            sink.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def handle(client):
    try:
        upstream = socket.create_connection(("127.0.0.1", target_port))
    except OSError:
        client.close()
        return
    workers = [
        threading.Thread(target=pump, args=(client, upstream, "request"), daemon=True),
        threading.Thread(target=pump, args=(upstream, client, "response"), daemon=True),
    ]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join()
    client.close()
    upstream.close()


server = socket.socket()
server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
server.bind(("127.0.0.1", listen_port))
server.listen(50)
print(f"relay {listen_port} -> {target_port}", flush=True)
while True:
    connection, _ = server.accept()
    threading.Thread(target=handle, args=(connection,), daemon=True).start()
