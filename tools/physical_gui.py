"""Serve the built PHASE//SHIFT GUI and its physical runner on localhost."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import subprocess
import sys
from tempfile import mkdtemp
from threading import Lock

ROOT = Path(__file__).resolve().parent.parent


class LocalServer(ThreadingHTTPServer):
    active = None
    lock = Lock()


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def json_response(self, status, body):
        content = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    @property
    def trusted_origin(self):
        return f"http://127.0.0.1:{self.server.server_port}"

    def do_GET(self):
        if self.headers.get("Host") != self.trusted_origin.removeprefix("http://"):
            self.json_response(403, {"message": "Open the GUI at its printed loopback address."})
        elif self.path == "/api/physical":
            self.json_response(200, {"available": True})
        elif self.path.startswith("/api/"):
            self.json_response(404, {"message": "Unknown endpoint."})
        else:
            super().do_GET()

    def do_POST(self):
        if (self.headers.get("Origin") != self.trusted_origin or
                self.headers.get("Host") != self.trusted_origin.removeprefix("http://")):
            self.json_response(403, {"message": "Audio can only be started from the local GUI."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 0 < length <= 16384:
                raise ValueError
            data = json.loads(self.rfile.read(length))
            run_id = data["runId"]
            if not isinstance(run_id, str) or not re.fullmatch(r"[0-9a-f-]{36}", run_id):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            self.close_connection = True
            self.json_response(400, {"message": "Invalid run request."})
            return

        if self.path == "/api/physical/stop":
            with self.server.lock:
                if self.server.active and self.server.active[0] == run_id:
                    self.server.active[1].terminate()
            self.json_response(200, {"stopped": True})
            return

        if self.path == "/api/physical/tool":
            # Feature tabs: tools/feature_<tool>.py validates its own params and
            # prints one JSON event per line, like the multiplier runners.
            tool, params = data.get("tool"), data.get("params", {})
            if (not isinstance(tool, str) or not re.fullmatch(r"[a-z]{1,32}", tool) or
                    not isinstance(params, dict) or not (ROOT / "tools" / f"feature_{tool}.py").is_file()):
                self.json_response(400, {"message": "Unknown feature runner."})
                return
            self.stream_run(run_id, f"feature_{tool}.py", ["--params", json.dumps(params)])
            return

        if self.path != "/api/physical/run":
            self.json_response(404, {"message": "Unknown endpoint."})
            return
        width, carriers = data.get("width", 4), data.get("carriers", 1)
        if (type(width) is not int or width not in range(4, 9) or
                type(carriers) is not int or not 1 <= carriers <= 26):
            self.json_response(400, {"message": "Choose 4–8 bits and 1–26 carriers."})
            return
        operands = [data.get("a"), data.get("b")]
        if any(type(value) is not int or not 0 <= value < 2 ** width for value in operands):
            self.json_response(400, {"message": f"Enter two integers from 0 to {2 ** width - 1}."})
            return
        runner = "run_physical_multiplier.py" if carriers == 1 else "run_multicarrier_multiplier.py"
        flags = ["--stream"] if carriers == 1 else ["--carriers", str(carriers)]
        self.stream_run(run_id, runner, [*map(str, operands), "--width", str(width), *flags])

    def stream_run(self, run_id, runner, arguments):
        with self.server.lock:
            if self.server.active is not None:
                self.json_response(409, {"message": "The microphone is already in use by a circuit run."})
                return
            output = Path(mkdtemp(prefix="phase-shift-gui-")) / "capture"
            process = subprocess.Popen(
                [sys.executable, "-B", str(ROOT / "tools" / runner), *arguments, "--output", str(output)],
                cwd=ROOT, stdout=subprocess.PIPE,
            )
            self.server.active = run_id, process
        self.close_connection = True
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            with process.stdout as stream:
                for line in stream:
                    self.wfile.write(line)
                    self.wfile.flush()
            if process.wait() not in (0, -15):
                self.wfile.write(b'{"event":"error","message":"Python audio runner exited before completion."}\n')
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            if process.poll() is None:
                process.terminate()
            process.wait()
            with self.server.lock:
                self.server.active = None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    if not (ROOT / "dist/index.html").exists():
        parser.error("build the GUI with npm run build first")
    handler = partial(Handler, directory=str(ROOT / "dist"))
    with LocalServer(("127.0.0.1", args.port), handler) as server:
        print(f"PHASE//SHIFT physical GUI: http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            with server.lock:
                if server.active:
                    server.active[1].terminate()


if __name__ == "__main__":
    main()
