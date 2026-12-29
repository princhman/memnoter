"""Temporary. Stands in for the feedback server, and takes stills and recordings
when the UI test asks: it cannot call simctl from inside the simulator."""
import json
import os
import signal
import socketserver
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

shots = Path(sys.argv[1])
udid = sys.argv[2]
posts = 0


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        return self.rfile.read(int(self.headers["Content-Length"]))

    def do_POST(self):
        global posts
        data = self.body()
        if self.path == "/api/feedback":
            posts += 1
            message = json.loads(data)
            (shots / f"post-{posts}.json").write_bytes(data)
            print("POST", {key: message[key] for key in ("id", "message", "app") if key in message},
                  "screenshot:", message.get("screenshot", {}).get("type"), flush=True)
            time.sleep(0.8)
            self.reply(201, {"ok": True})
        else:
            self.reply(503, {"error": "Try again later."})

    def do_PUT(self):
        data = self.body()
        parts = self.path.strip("/").split("/")
        if len(parts) == 4 and parts[:2] == ["api", "feedback"] and parts[3] == "video":
            (shots / f"upload-{parts[2]}.video").write_bytes(data)
            print("PUT", self.path, self.headers["Content-Type"], len(data), flush=True)
            time.sleep(1.5)
            self.reply(201, {"ok": True})
        else:
            self.reply(404, {"error": "Not found."})


class Server(ThreadingHTTPServer):
    def server_bind(self):
        # HTTPServer looks its own name up here, which stalls on macOS runners.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = "localhost", self.server_address[1]


def watch():
    recorder = None
    while True:
        for request in sorted(shots.glob("*.ask")):
            name, kind = request.stem.rsplit(".", 1)
            simctl = ["xcrun", "simctl", "io", udid]
            if kind == "shot":
                subprocess.run(simctl + ["screenshot", str(shots / f"{name}.png")], check=False)
            elif kind == "start":
                log = open(shots / f"{name}.log", "w")
                recorder = subprocess.Popen(
                    simctl + ["recordVideo", "--codec", "h264", "--force", str(shots / f"{name}.mov")],
                    stderr=log, preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
                for _ in range(100):
                    if "Recording started" in (shots / f"{name}.log").read_text():
                        break
                    time.sleep(0.1)
            elif kind == "stop" and recorder:
                recorder.send_signal(signal.SIGINT)
                recorder.wait(timeout=30)
                recorder = None
            os.remove(request)
        time.sleep(0.1)


threading.Thread(target=watch, daemon=True).start()
server = Server(("127.0.0.1", 8899), Handler)
print("listening", flush=True)
server.serve_forever()
