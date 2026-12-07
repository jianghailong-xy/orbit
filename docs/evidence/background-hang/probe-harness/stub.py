#!/usr/bin/env python3
# TEMPORARY evidence probe (never merged): the slice of the Orbit API one conversation reads on the iPhone app, for
# the background watchdog kills of TestFlight 0.1.261 (17217). Adapted from docs/evidence/held-cancel-native.
#
#   S1  a RUNNING session with a long transcript (ROUNDS rounds of a question, a tool call and a long markdown
#       answer) that keeps growing: the live stream adds a tool call and an answer every second, as a busy agent's
#       does, so the console keeps updating while the app goes to the background.
#
# POST /__mark and /__stall (from the app's MainStallWatch) and /__host (from the test) append to marks.log beside the
# request log; /__stack (a stall's main-thread samples) appends to stacks.log. Every request is logged; anything not served is a 404. All data is made up.
import json
import os
import sys
import threading
import time
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
LOG = sys.argv[2] if len(sys.argv) > 2 else "requests.log"
MARKS = os.path.join(os.path.dirname(os.path.abspath(LOG)), "marks.log")
ROUNDS = int(os.environ.get("ROUNDS", "300"))
STARTED = datetime.now(timezone.utc).replace(second=0, microsecond=0)
LOCK = threading.Lock()


def ago(minutes, seconds=0):
    t = STARTED - timedelta(minutes=minutes) + timedelta(seconds=seconds)
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}Z"


def now():
    t = datetime.now(timezone.utc)
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + f"{t.microsecond // 1000:03d}Z"


AGENTS = [{"id": "a1", "name": "orbit-develop", "provider": "claude", "lastProvider": "claude", "runnerId": "hpc",
           "enabled": True, "enableWorktree": False, "effort": "", "workDir": "/root/orbit",
           "appendSystemPrompt": "", "workDirExists": True, "workDirIsGit": True}]
CLAUDE_MODELS = [{"value": "claude-opus-5-5", "label": "Opus 5.5", "reasoningLevels": ["low", "medium", "high", "max"]}]


def runner():
    return {"id": "hpc", "name": "HPC", "displayName": "HPC", "hostname": "workstation", "online": True,
            "status": "ONLINE", "version": "0.1.242", "maxConcurrent": 16, "activeSessions": 16,
            "lastHeartbeatAt": now(), "capabilities": [],
            "engines": [{"engine": "claude", "installed": True, "version": "2.1.290", "auth": "yes"}],
            "modelCatalog": {"claude": CLAUDE_MODELS}, "runtimeDefaultModels": {"claude": "claude-opus-5-5"}}


def ev(seq, typ, turn, payload, ts):
    return {"seq": seq, "type": typ, "ts": ts, "turnId": turn, "payload": payload}


def answer(i):
    rows = "\n".join("| step %d.%d | `src/module_%d.swift` | %d ms | ok |" % (i, k, k, 40 + k * 7) for k in range(8))
    code = "\n".join("    let value%d = compute(%d, label: \"row %d\")  // keeps the layout honest" % (k, k, k)
                     for k in range(14))
    return ("## Round %d\n\nI read the **module** and ran the checks. The change keeps `Router.push` where it was, "
            "moves the cache read off the main thread, and leaves the API alone. Details below.\n\n"
            "- the first pass found %d call sites\n- two of them read the cache from a view body\n"
            "- the rest were already async\n\n| step | file | time | result |\n|---|---|---|---|\n%s\n\n"
            "```swift\nfunc round%d() {\n%s\n}\n```\n\nThat is everything for this round; the next one picks up "
            "the remaining modules and the tests that cover them.") % (i, i % 17 + 3, rows, i, code)


def round_events(seq, i, ts):
    turn = "t%d" % i
    out = [ev(seq, "user", turn, {"text": "Round %d: check the next module and report." % i}, ts)]
    call = "c%d" % i
    out.append(ev(seq + 1, "tool_use", turn, {"id": call, "toolCallId": call, "name": "Bash",
                                             "input": {"command": "swift test --filter Module%d" % i}}, ts))
    out.append(ev(seq + 2, "tool_result", turn, {"toolUseId": call, "toolCallId": call, "status": "completed",
                                                "content": "Test Suite passed: %d tests" % (i * 3)}, ts))
    out.append(ev(seq + 3, "assistant", turn, {"text": answer(i), "messageId": "m%d" % i}, ts))
    out.append(ev(seq + 4, "result", turn, {"subtype": "success", "result": "done"}, ts))
    return out


def fresh_state():
    events = []
    for i in range(1, ROUNDS + 1):
        events += round_events(len(events) + 1, i, ago((ROUNDS - i) * 2 + 2))
    return {"events": events, "next": ROUNDS + 1, "grow": False}


STATE = fresh_state()


def grow():
    """A busy agent: one more round every second, while POST /__grow said on."""
    while True:
        time.sleep(1)
        with LOCK:
            if not STATE["grow"]:
                continue
            i = STATE["next"]
            STATE["next"] += 1
            STATE["events"] += round_events(len(STATE["events"]) + 1, i, now())


def session_row():
    return {"id": "S1", "title": "Background hang probe", "status": "RUNNING", "runStatus": "RUNNING",
            "runState": "RUNNING", "sessionState": "RUNNING", "lifecycleState": "OPEN", "filingState": "OPEN",
            "agentId": "a1", "agent": {"id": "a1", "name": "orbit-develop"}, "assignedRunnerId": "hpc",
            "provider": "claude", "model": "claude-opus-5-5", "effort": "high", "permissionMode": "default",
            "taskId": None, "taskTitle": None, "projectId": None, "projectTitle": None, "createdAt": ago(ROUNDS * 2 + 5),
            "updatedAt": now(), "lastTurnAt": now(), "lastAssistantText": "Round in progress.",
            "pendingApprovals": 0, "tags": [], "folderId": None, "source": "USER"}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        with open(LOG, "a") as f:
            f.write("%s %s\n" % (datetime.now().strftime("%H:%M:%S.%f")[:-3], fmt % args))

    def send(self, status, body=None):
        data = b"" if body is None else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        text = raw.decode("utf-8", "replace")
        with open(LOG, "a") as f:
            f.write("    %s %s body: %s\n" % (self.command, urlparse(self.path).path, text))
        try:
            return json.loads(text) if text else {}
        except ValueError:
            return {}

    def do_GET(self):
        url = urlparse(self.path)
        query = parse_qs(url.query)
        parts = [p for p in url.path.split("/") if p]
        if parts == ["api", "agents"]:
            return self.send(200, AGENTS)
        if parts == ["api", "agents", "a1"]:
            return self.send(200, AGENTS[0])
        if parts == ["api", "runners"]:
            return self.send(200, [runner()])
        if parts == ["api", "runners", "hpc"]:
            return self.send(200, runner())
        if parts == ["api", "events"]:
            return self.keepalive()
        if parts in (["api", "providers"], ["api", "providers", "mine"], ["api", "providers", "pools"],
                     ["api", "providers", "shared-pools"], ["api", "session-tags"], ["api", "session-folders"],
                     ["api", "task-lists"], ["api", "watches"], ["api", "share-links"], ["api", "projects"]):
            return self.send(200, [])
        if parts == ["api", "sessions"]:
            view = query.get("view", ["open"])[0]
            return self.send(200, [session_row()] if view == "open" else [])
        if len(parts) >= 3 and parts[:2] == ["api", "sessions"]:
            if parts[2] != "S1":
                return self.send(404, {"error": "not in the probe"})
            rest = parts[3:]
            if rest == []:
                return self.send(200, session_row())
            if rest == ["events"]:
                return self.stream(int(query.get("sinceSeq", ["0"])[0] or 0))
            if rest == ["events", "page"]:
                with LOCK:
                    events = list(STATE["events"])
                return self.send(200, {"events": events, "hasMore": False, "before": None, "after": None})
            if rest == ["turns"]:
                return self.send(200, [])
            if rest == ["approvals"]:
                return self.send(200, [])
            return self.send(404, {"error": "not in the probe"})
        return self.send(404, {"error": "not in the probe"})

    def keepalive(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            while True:
                self.wfile.write(b": ping\n\n")
                self.wfile.flush()
                time.sleep(10)
        except (BrokenPipeError, ConnectionResetError):
            return

    def stream(self, sent):
        """Replay what follows `sinceSeq` (SSE `data:` frames), then keep the stream alive inside the
        clients' 45 s watchdog; new rounds go out as grow() adds them."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        last_ping = time.time()
        try:
            while True:
                with LOCK:
                    events = list(STATE["events"])
                for e in events:
                    if e["seq"] > sent:
                        self.wfile.write(("data: %s\n\n" % json.dumps(e, ensure_ascii=False)).encode())
                        sent = e["seq"]
                if time.time() - last_ping > 10:
                    self.wfile.write(b": ping\n\n")
                    last_ping = time.time()
                self.wfile.flush()
                time.sleep(0.5)
        except (BrokenPipeError, ConnectionResetError):
            return

    def do_POST(self):
        parts = [p for p in urlparse(self.path).path.split("/") if p]
        if parts == ["__stack"]:
            n = int(self.headers.get("Content-Length") or 0)
            text = self.rfile.read(n).decode("utf-8", "replace") if n else ""
            with open(os.path.join(os.path.dirname(MARKS), "stacks.log"), "a") as f:
                f.write("=== %s\n" % text)
            return self.send(200, {"ok": True})
        if parts in (["__mark"], ["__stall"], ["__host"]):
            n = int(self.headers.get("Content-Length") or 0)
            text = self.rfile.read(n).decode("utf-8", "replace") if n else ""
            with open(MARKS, "a") as f:
                f.write("%.3f %s %s\n" % (time.time(), parts[0][2:], text))
            return self.send(200, {"ok": True})
        if parts == ["__grow"]:
            n = int(self.headers.get("Content-Length") or 0)
            on = (self.rfile.read(n).decode() if n else "") == "on"
            with LOCK:
                STATE["grow"] = on
            with open(MARKS, "a") as f:
                f.write("%.3f host %.3f grow-%s\n" % (time.time(), time.time(), "on" if on else "off"))
            return self.send(200, {"ok": True})
        self.body()
        if parts == ["__reset"]:
            STATE.clear()
            STATE.update(fresh_state())
            return self.send(200, {"ok": True})
        return self.send(409, {"statusCode": 409, "code": "PROBE_PRESSES_NOTHING",
                               "message": "the probe does not change anything"})

    def do_PATCH(self):
        self.body()
        return self.send(404, {"error": "not in the probe"})

    def do_DELETE(self):
        self.body()
        return self.send(404, {"error": "not in the probe"})


if __name__ == "__main__":
    class LoopbackServer(ThreadingHTTPServer):
        daemon_threads = True

        # HTTPServer.server_bind resolves its own name (socket.getfqdn), a reverse lookup that on
        # macOS can raise the "find devices on local networks" prompt.
        def server_bind(self):
            import socketserver
            socketserver.TCPServer.server_bind(self)
            self.server_name, self.server_port = "localhost", self.server_address[1]

    threading.Thread(target=grow, daemon=True).start()
    server = LoopbackServer(("127.0.0.1", PORT), Handler)
    print("stub listening on 127.0.0.1:%d (python %s), started %s" % (PORT, sys.version.split()[0], STARTED.isoformat()),
          flush=True)
    server.serve_forever()
